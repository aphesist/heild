import { repos, contextoAtual, ErroRegra, autorizar, ErroPermissao, type Registro } from '@heild/dominio'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'
import { escritorioDoTimesheet, type Tx } from './base.ts'
import type { OperacaoTimesheet, Preparo } from './operacoes.ts'
import { diaLocal, somarDias } from './tempo.ts'

/**
 * A entrada da extensão de navegador (EXTENSAO.md e 05, 3): vínculo por código de 60 s, token
 * de dispositivo revogável (15 min de acesso, 30 dias de renovação) e o pulso, que só leva o
 * identificador do que se trabalha. Tudo o que o plano manda não capturar nem chega a ter campo.
 */

export const VALIDADE_CODIGO_MS = 60_000
export const VALIDADE_ACESSO_S = 15 * 60
export const VALIDADE_RENOVACAO_MS = 30 * 86_400_000
/** O buffer local de 24 h (05, 3.6): pulso mais velho é descartado. */
export const PULSO_MAIS_ANTIGO_MS = 24 * 3600_000
const PULSO_MAIS_NOVO_MS = 2 * 60_000

const EMISSOR = 'heild-extensao'

export const hashDoSegredo = (s: string) => createHash('sha256').update(s).digest('hex')
export const novoSegredo = () => randomBytes(32).toString('base64url')

/** A chave dos tokens de dispositivo sai do segredo do servidor, separada da dos outros tokens. */
const chaveDe = (segredo: string) => createHmac('sha256', segredo).update('heild:extensao').digest()

export interface Dispositivo {
  dispositivo_id: string
  usuario_id: string
  escritorio_id: string
}

export async function assinarAcesso(d: Dispositivo, segredo: string): Promise<{ token: string; expira_em: string }> {
  const exp = Math.floor(Date.now() / 1000) + VALIDADE_ACESSO_S
  const token = await new SignJWT({ escritorio_id: d.escritorio_id, dsp: d.dispositivo_id, escopo: 'extensao' })
    .setProtectedHeader({ alg: 'HS256', typ: 'ext+jwt' })
    .setSubject(d.usuario_id)
    .setIssuer(EMISSOR)
    .setAudience('extensao')
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(chaveDe(segredo))
  return { token, expira_em: new Date(exp * 1000).toISOString() }
}

export async function lerAcesso(token: string, segredo: string): Promise<Dispositivo | null> {
  try {
    const { payload } = await jwtVerify(token, chaveDe(segredo), { issuer: EMISSOR, audience: 'extensao', algorithms: ['HS256'] })
    if (!payload.sub || typeof payload.escritorio_id !== 'string' || typeof payload.dsp !== 'string') return null
    return { dispositivo_id: payload.dsp, usuario_id: payload.sub, escritorio_id: payload.escritorio_id }
  } catch {
    return null
  }
}

/** `a` é menor que `b`? (versões `x.y.z`). */
export function versaoAbaixo(a: string, b: string): boolean {
  const n = (v: string) => v.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

/* ---------- vínculo e revogação (operações do executor) ---------- */

export interface Vinculo {
  codigo_hash: string
  dispositivo_id: string
  refresh_hash: string
  nome?: string
  versao_extensao: string
}

const preparado = new WeakMap<object, { navegador: 'chrome' | 'edge'; termo_versao: string }>()

export const operacoesDaExtensao: OperacaoTimesheet[] = [
  {
    nome: 'vincular_dispositivo',
    preparar: async (p: Preparo) => {
      const a = p.argumentos[0] as Vinculo
      // O código vale uma vez: a trava da linha decide quem o trocou.
      const [c] = await p.tx`
        update extensao_codigo set usado_em = now()
        where codigo_hash = ${a.codigo_hash} and usuario_id = ${p.usuarioId} and usado_em is null and expira_em > now()
        returning navegador, termo_versao`
      p.bs.carregarTabela('vinculo_extensao', p.usuarioId ? ((await p.tx`select * from vinculo_extensao where usuario_id = ${p.usuarioId} for update`) as unknown as Registro[]) : [])
      if (!c) return
      await p.tx`
        insert into extensao_dispositivo (escritorio_id, id, usuario_id, nome, navegador, versao_extensao, refresh_hash, refresh_expira)
        select public.escritorio_atual(), ${a.dispositivo_id}, ${p.usuarioId}, ${a.nome ?? null}, ${c.navegador as string}, ${a.versao_extensao}, ${a.refresh_hash}, ${new Date(Date.now() + VALIDADE_RENOVACAO_MS).toISOString()}`
      preparado.set(a, { navegador: c.navegador as 'chrome' | 'edge', termo_versao: String(c.termo_versao) })
    },
    executar: (a: Vinculo) => {
      const c = preparado.get(a)
      if (!c) throw new ErroRegra('Código de vínculo inválido ou vencido: gere outro em Minha conta.')
      const ctx = contextoAtual()
      const u = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : ''
      const quando = new Date().toISOString()
      const v = repos.vinculosExtensao.listar((x) => x.usuario_id === u)[0]
      const dados = { termo_versao: c.termo_versao, termo_aceito_em: quando, navegador: c.navegador, vinculada_em: quando }
      if (v) repos.vinculosExtensao.atualizar(v.id, dados, { ferramenta: 'extensao.vincular', texto: 'Extensão vinculada' })
      else repos.vinculosExtensao.criar({ usuario_id: u, ...dados, pausas: [] }, { ferramenta: 'extensao.vincular', texto: 'Extensão vinculada' })
      return { id: a.dispositivo_id }
    },
  },
  {
    nome: 'revogar_dispositivo',
    preparar: async (p: Preparo) => {
      const a = p.argumentos[0] as { dispositivo_id: string }
      const [d] = await p.tx`select usuario_id from extensao_dispositivo where id = ${a.dispositivo_id} for update`
      const perfil = p.ctx.ator.tipo === 'pessoa' ? p.ctx.ator.perfil : null
      const pode = !!d && !!perfil && (String(d.usuario_id) === perfil.usuario_id || perfil.papel === 'administrador')
      if (pode && !p.validarApenas) await p.tx`update extensao_dispositivo set revogado_em = coalesce(revogado_em, now()), revogado_por = ${perfil!.usuario_id} where id = ${a.dispositivo_id}`
      preparadoRevogar.set(a, pode)
    },
    executar: (a: { dispositivo_id: string }) => {
      const ctx = contextoAtual()
      const d = autorizar(ctx, 'extensao.vincular')
      if (!d.permitido) throw new ErroPermissao('extensao.vincular', d.motivo)
      if (!preparadoRevogar.get(a)) throw new ErroRegra(`Não encontrei o dispositivo ${a.dispositivo_id}.`)
      return { id: a.dispositivo_id }
    },
  },
]
const preparadoRevogar = new WeakMap<object, boolean>()

/* ---------- configuração, contexto e pulsos ---------- */

export interface PortalConfigurado {
  id: string
  portal: string
  dominio: string
  leitura: string
}

/** A lista de portais como dado versionado (MV3: nunca código). */
export async function configuracaoDaExtensao(tx: Tx) {
  const e = await escritorioDoTimesheet(tx)
  const portais = (await tx`select id, portal, dominio, leitura, versao from portal_extensao where situacao = 'ativo' order by id`) as unknown as (PortalConfigurado & { versao: number })[]
  const lista = portais.map((p) => ({ id: p.id, portal: p.portal, dominio: p.dominio, leitura: p.leitura }))
  const corpo = { ligada: e.cfg.extensao, pulso_segundos: 60, entrada_recente_segundos: 60, inatividade_min: e.inatividadeMs / 60_000, portais: lista }
  return { ...corpo, versao: portais.reduce((s, p) => s + Number(p.versao), 0), hash: hashDoSegredo(JSON.stringify(corpo)).slice(0, 16) }
}

export interface PulsoExtensao {
  em: string
  portal: string
  cnpj_detectado?: string | null
  metodo_deteccao: 'url' | 'titulo' | 'identificacao' | 'nenhum'
}

export type Descarte = 'extensao_desligada' | 'pausada' | 'portal_fora_da_lista' | 'antigo' | 'futuro' | 'repetido'

export async function receberPulsos(tx: Tx, d: Dispositivo, pulsos: PulsoExtensao[], agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  const descartados: Partial<Record<Descarte, number>> = {}
  const descartar = (m: Descarte) => (descartados[m] = (descartados[m] ?? 0) + 1)
  const portais = await tx`select id, portal from portal_extensao where situacao = 'ativo'`
  const nomePortal = new Map(portais.flatMap((p) => [[String(p.id), String(p.portal)], [String(p.portal), String(p.portal)]]))
  const [v] = await tx`select pausada_ate, pausas from vinculo_extensao where usuario_id = ${d.usuario_id}`
  const pausas = ((v?.pausas ?? []) as { de: string; ate?: string | null }[]).map((p) => ({ de: Date.parse(p.de), ate: p.ate ? Date.parse(p.ate) : Number.POSITIVE_INFINITY }))

  // O CNPJ só serve para achar o cliente do escritório; o que não é de cliente não fica guardado.
  const digitos = [...new Set(pulsos.map((p) => (p.cnpj_detectado ?? '').replace(/\D/g, '')).filter((x) => x.length === 14))]
  const clientes = digitos.length ? await tx`select id, regexp_replace(documento, '[^0-9]', '', 'g') as doc from cliente where regexp_replace(documento, '[^0-9]', '', 'g') in ${tx(digitos)} and fundido_em is null` : []
  const porDoc = new Map(clientes.map((c) => [String(c.doc), String(c.id)]))

  const linhas: Record<string, string | null>[] = []
  const minutos = new Set<string>()
  const dias = new Set<string>()
  for (const p of pulsos) {
    const t = Date.parse(p.em)
    const portal = nomePortal.get(p.portal)
    if (!e.cfg.extensao) descartar('extensao_desligada')
    else if (t < agora - PULSO_MAIS_ANTIGO_MS) descartar('antigo')
    else if (t > agora + PULSO_MAIS_NOVO_MS) descartar('futuro')
    else if (!portal) descartar('portal_fora_da_lista')
    else if (pausas.some((x) => t >= x.de && t < x.ate)) descartar('pausada')
    else {
      const minuto = new Date(Math.floor(t / 60_000) * 60_000).toISOString()
      if (minutos.has(minuto)) {
        descartar('repetido')
        continue
      }
      minutos.add(minuto)
      linhas.push({ escritorio_id: e.id, usuario_id: d.usuario_id, dispositivo_id: d.dispositivo_id, minuto, em: new Date(t).toISOString(), fonte: 'extensao', portal, cliente_id: porDoc.get((p.cnpj_detectado ?? '').replace(/\D/g, '')) ?? null, metodo: p.metodo_deteccao })
    }
  }
  let recebidos = 0
  if (linhas.length) {
    const novas = await tx`insert into atividade_pulso ${tx(linhas)} on conflict do nothing returning em`
    recebidos = novas.length
    if (linhas.length > novas.length) descartados.repetido = (descartados.repetido ?? 0) + linhas.length - novas.length
    for (const n of novas) dias.add(diaLocal(Date.parse(String(n.em)), e.fuso))
  }
  await marcarPendente(tx, e.id, d.usuario_id, [...dias])
  await tx`update extensao_dispositivo set ultimo_uso = now() where id = ${d.dispositivo_id}`
  return { recebidos, descartados, pausada_ate: (v?.pausada_ate as string | null) ?? null }
}

export async function marcarPendente(tx: Tx, escritorioId: string, usuarioId: string, dias: string[]) {
  if (!dias.length) return
  await tx`
    insert into derivacao_pendente ${tx(dias.map((dia) => ({ escritorio_id: escritorioId, usuario_id: usuarioId, dia })))}
    on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now()`
}

export interface SinalDaPlataforma {
  tela: string
  cliente_id?: string
  tarefa_id?: string
  conversa_id?: string
}

/** O sinal de presença da própria plataforma (`atividade.pulso`), nas telas em que o tempo conta. */
export async function receberSinal(tx: Tx, usuarioId: string, s: SinalDaPlataforma, agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  const minuto = new Date(Math.floor(agora / 60_000) * 60_000).toISOString()
  // O último sinal do minuto vale: é o contexto mais recente.
  await tx`
    insert into atividade_pulso (escritorio_id, usuario_id, dispositivo_id, minuto, em, fonte, tela, cliente_id, tarefa_id, conversa_id)
    values (${e.id}, ${usuarioId}, 'web', ${minuto}, ${new Date(agora).toISOString()}, 'plataforma', ${s.tela}, ${s.cliente_id ?? null}, ${s.tarefa_id ?? null}, ${s.conversa_id ?? null})
    on conflict (escritorio_id, usuario_id, dispositivo_id, minuto) do update set em = excluded.em, tela = excluded.tela, cliente_id = excluded.cliente_id, tarefa_id = excluded.tarefa_id, conversa_id = excluded.conversa_id`
  await marcarPendente(tx, e.id, usuarioId, [diaLocal(agora, e.fuso)])
  return { recebido: true }
}

/** A tarefa e o cliente em que a pessoa está (a extensão usa para confirmar o portal; 05, 3.3). */
export async function contextoAtualDaPessoa(tx: Tx, usuarioId: string, agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  const desde = new Date(agora - 12 * 3600_000).toISOString()
  const [t] = await tx`
    select t.id, t.titulo, t.cliente_id, t.atividade_id, t.setor_id from evento ev
    join tarefa t on t.id = ev.resultado_ref
    where ev.ator_tipo = 'pessoa' and ev.ator_id = ${usuarioId} and ev.ferramenta = 'tarefa.iniciar' and ev.resultado = 'ok'
      and ev.criado_em >= ${desde} and t.status = 'em_andamento'
    order by ev.criado_em desc limit 1`
  let clienteId = (t?.cliente_id as string | null) ?? null
  if (!t) {
    const [s] = await tx`select cliente_id from atividade_pulso where usuario_id = ${usuarioId} and fonte = 'plataforma' and em >= ${new Date(agora - e.inatividadeMs).toISOString()} order by em desc limit 1`
    clienteId = (s?.cliente_id as string | null) ?? null
  }
  const [c] = clienteId ? await tx`select id, nome, documento from cliente where id = ${clienteId}` : []
  return {
    tarefa: t ? { id: String(t.id), titulo: String(t.titulo), atividade_id: (t.atividade_id as string | null) ?? null, setor_id: String(t.setor_id) } : null,
    cliente: c ? { id: String(c.id), nome: String(c.nome), documento: String(c.documento) } : null,
    hoje: diaLocal(agora, e.fuso),
    proxima_virada: somarDias(diaLocal(agora, e.fuso), 1),
  }
}

/** Retenção (05, 10.5): o pulso cru some em 90 dias (o agregado por portal fica); item sem resposta vence em 7. */
export async function limparTimesheet(tx: Tx, agora = Date.now()) {
  const pulsos = await tx`delete from atividade_pulso where em < ${new Date(agora - 90 * 86_400_000).toISOString()} returning 1`
  const codigos = await tx`delete from extensao_codigo where expira_em < ${new Date(agora - 86_400_000).toISOString()} returning 1`
  const vencidos = await tx`
    update item_confirmacao set situacao = 'expirado'
    where situacao in ('pendente', 'marcado') and expira_em < ${new Date(agora).toISOString()} returning 1`
  return { pulsos: pulsos.length, codigos: codigos.length, expirados: vencidos.length }
}
