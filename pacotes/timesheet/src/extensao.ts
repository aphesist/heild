import { autorizar, bancoAtual, contextoAtual, ErroPermissao, ErroRegra, nomeDoAtor, normalizarCnpj, registrarEvento, repos, DOMINIO_DA_NFSE, DOMINIOS_DAS_SEFAZ, dominioDePortalAceito, pedacosDoDominio, type Contexto, type Registro } from '@heild/dominio'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'
import { agoraDoTimesheet, escritorioDoTimesheet, podeVerCliente, podeVerTarefa, PULSO_MAIS_ANTIGO_MS, RETENCAO_PULSO_DIAS, travarPessoa, travarPessoas, type Tx } from './base.ts'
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
const PULSO_MAIS_NOVO_MS = 2 * 60_000

const EMISSOR = 'heild-extensao'
const agoraIso = () => new Date().toISOString()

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

/** A versão vigente do termo do vínculo (a mesma que a tela mostra: telas/timesheet/configuracao). */
export const TERMO_EXTENSAO = '2026-11-07'

/** Dispositivos ligados por pessoa: ao passar disto, sai o usado há mais tempo. */
export const MAXIMO_DE_DISPOSITIVOS = 5

/** Logo depois de girar, o mesmo token anterior é outra renovação em paralelo, não resposta perdida. */
export const JANELA_RENOVACAO_MS = 5_000

/** A versão do termo da captura de downloads: mudou o texto, sobe o número e a ciência é pedida de novo. */
export const TERMO_CAPTURA = '1'

/* ---------- renovação do token ---------- */

export type Renovacao =
  | { situacao: 'ok'; dispositivo: Dispositivo; renovacao: string; renovacao_expira_em: string }
  | { situacao: 'reuso'; dispositivo: Dispositivo; nome_da_pessoa: string }
  | { situacao: 'em_andamento' }
  | { situacao: 'invalido' }

/**
 * O token de renovação gira a cada uso. O anterior vale enquanto o sucessor nunca foi usado; no
 * primeiro uso do sucessor, ele morre. Há sempre um só sucessor vivo: renovar de novo com o
 * anterior troca o que não foi usado. Token morto que reaparece revoga o dispositivo. Nos 5 s
 * seguintes a uma rotação o anterior não gira: duas renovações em paralelo não se atropelam.
 * Roda numa transação do escritório; a trava na linha do dispositivo ordena duas renovações.
 */
export async function renovarDispositivo(tx: Tx, escritorioId: string, hash: string, versao: string, agora = Date.now()): Promise<Renovacao> {
  const [achado] = await tx`
    select id from extensao_dispositivo where refresh_hash = ${hash} or refresh_anterior_hash = ${hash}
    union all
    select dispositivo_id from extensao_token_morto where hash = ${hash}
    limit 1`
  if (!achado) return { situacao: 'invalido' }
  const [d] = await tx`
    select d.id, d.usuario_id, d.refresh_hash, d.refresh_anterior_hash, d.refresh_expira, d.girado_em, d.revogado_em, u.situacao, u.nome as pessoa
    from extensao_dispositivo d join usuario u on u.id = d.usuario_id
    where d.id = ${String(achado.id)} for update of d`
  if (!d || d.revogado_em) return { situacao: 'invalido' }
  const dispositivo: Dispositivo = { dispositivo_id: String(d.id), usuario_id: String(d.usuario_id), escritorio_id: escritorioId }
  const atual = d.refresh_hash === hash
  if (!atual && d.refresh_anterior_hash !== hash) {
    await tx`update extensao_dispositivo set revogado_em = ${new Date(agora).toISOString()}, revogado_por = 'reuso_de_token' where id = ${dispositivo.dispositivo_id}`
    return { situacao: 'reuso', dispositivo, nome_da_pessoa: String(d.pessoa) }
  }
  if (Date.parse(String(d.refresh_expira)) <= agora || d.situacao !== 'ativo') return { situacao: 'invalido' }
  if (!atual && d.girado_em && agora - Date.parse(String(d.girado_em)) < JANELA_RENOVACAO_MS) return { situacao: 'em_andamento' }
  const morre = (atual ? d.refresh_anterior_hash : d.refresh_hash) as string | null
  if (morre) await tx`insert into extensao_token_morto (escritorio_id, hash, dispositivo_id) values (${escritorioId}, ${morre}, ${dispositivo.dispositivo_id}) on conflict do nothing`
  const renovacao = novoSegredo()
  const expira = new Date(agora + VALIDADE_RENOVACAO_MS).toISOString()
  await tx`
    update extensao_dispositivo set refresh_hash = ${hashDoSegredo(renovacao)}, refresh_anterior_hash = ${hash},
      refresh_expira = ${expira}, girado_em = ${new Date(agora).toISOString()}, ultimo_uso = ${new Date(agora).toISOString()}, versao_extensao = ${versao}
    where id = ${dispositivo.dispositivo_id}`
  return { situacao: 'ok', dispositivo, renovacao, renovacao_expira_em: expira }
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
      // O código vale uma vez: a trava da linha decide quem o trocou. A conferência só olha.
      const vale = p.tx`codigo_hash = ${a.codigo_hash} and usuario_id = ${p.usuarioId} and usado_em is null and expira_em > now()`
      const [c] = p.validarApenas
        ? await p.tx`select navegador, termo_versao from extensao_codigo where ${vale}`
        : await p.tx`update extensao_codigo set usado_em = now() where ${vale} returning navegador, termo_versao`
      p.bs.carregarTabela('vinculo_extensao', p.usuarioId ? ((await p.tx`select * from vinculo_extensao where usuario_id = ${p.usuarioId} for update`) as unknown as Registro[]) : [])
      if (!c) return
      preparado.set(a, { navegador: c.navegador as 'chrome' | 'edge', termo_versao: String(c.termo_versao) })
      if (p.validarApenas) return
      // Cabe mais um: o excedente é o usado há mais tempo.
      await p.tx`
        update extensao_dispositivo set revogado_em = now(), revogado_por = 'teto_de_dispositivos'
        where id in (select id from extensao_dispositivo where usuario_id = ${p.usuarioId} and revogado_em is null and refresh_expira > now()
          order by coalesce(ultimo_uso, criado_em) desc, id offset ${MAXIMO_DE_DISPOSITIVOS - 1})`
      await p.tx`
        insert into extensao_dispositivo (escritorio_id, id, usuario_id, nome, navegador, versao_extensao, refresh_hash, refresh_expira)
        select public.escritorio_atual(), ${a.dispositivo_id}, ${p.usuarioId}, ${a.nome ?? null}, ${c.navegador as string}, ${a.versao_extensao}, ${a.refresh_hash}, ${new Date(Date.now() + VALIDADE_RENOVACAO_MS).toISOString()}`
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
      else repos.vinculosExtensao.criar({ id: `ve-${randomUUID()}`, usuario_id: u, ...dados, pausas: [] }, { ferramenta: 'extensao.vincular', texto: 'Extensão vinculada' })
      return { id: a.dispositivo_id }
    },
  },
  {
    nome: 'revogar_dispositivo',
    preparar: async (p: Preparo) => {
      const a = p.argumentos[0] as { dispositivo_id?: string }
      const perfil = p.ctx.ator.tipo === 'pessoa' ? p.ctx.ator.perfil : null
      // Sem id: todos os dispositivos da própria pessoa (o "sair" da plataforma).
      const linhas = a.dispositivo_id
        ? await p.tx`select id, usuario_id, revogado_em from extensao_dispositivo where id = ${a.dispositivo_id} for update`
        : await p.tx`select id, usuario_id, revogado_em from extensao_dispositivo where usuario_id = ${perfil?.usuario_id ?? ''} and revogado_em is null for update`
      const pode = !!perfil && (!a.dispositivo_id || (!!linhas[0] && (String(linhas[0].usuario_id) === perfil.usuario_id || perfil.papel === 'administrador')))
      const ids = pode ? linhas.filter((l) => !l.revogado_em).map((l) => String(l.id)) : []
      if (ids.length && !p.validarApenas) await p.tx`update extensao_dispositivo set revogado_em = ${agoraIso()}, revogado_por = ${perfil!.usuario_id} where id in ${p.tx(ids)}`
      preparadoRevogar.set(a, { pode, ids })
    },
    executar: (a: { dispositivo_id?: string }) => {
      const ctx = contextoAtual()
      const d = autorizar(ctx, 'extensao.vincular')
      if (!d.permitido) throw new ErroPermissao('extensao.vincular', d.motivo)
      const x = preparadoRevogar.get(a)
      if (!x?.pode) throw new ErroRegra(`Não encontrei o dispositivo ${a.dispositivo_id}.`)
      if (x.ids.length)
        bancoAtual().transacao((tx) =>
          registrarEvento(tx, ctx, { nome: 'extensao.revogar', ferramenta: 'extensao.revogar', texto: `${nomeDoAtor(ctx.ator)} desligou ${x.ids.length === 1 ? 'um dispositivo' : `${x.ids.length} dispositivos`} da extensão`, resultado_ref: x.ids[0], visivel_na_linha_do_tempo: false }),
        )
      return { ids: x.ids }
    },
  },
]
const preparadoRevogar = new WeakMap<object, { pode: boolean; ids: string[] }>()

/* ---------- ciência da captura de downloads ---------- */

export const operacoesDaCiencia: OperacaoTimesheet[] = [
  {
    // A ciência do Timesheet dada na tela, sem vincular aparelho (o vínculo, com o código, grava a sua).
    nome: 'aceitar_termo',
    preparar: async (p: Preparo) => {
      p.bs.carregarTabela('vinculo_extensao', p.usuarioId ? ((await p.tx`select * from vinculo_extensao where usuario_id = ${p.usuarioId} for update`) as unknown as Registro[]) : [])
    },
    executar: (a: { termo_versao: string }) => {
      const ctx = contextoAtual()
      const d = autorizar(ctx, 'extensao.vincular')
      if (!d.permitido) throw new ErroPermissao('extensao.vincular', d.motivo)
      if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('extensao.vincular', 'A ciência é da própria pessoa.')
      if (a.termo_versao !== TERMO_EXTENSAO) throw new ErroRegra('O termo mudou: abra a página de novo e leia a versão atual.')
      const u = ctx.ator.perfil.usuario_id
      const v = repos.vinculosExtensao.listar((x) => x.usuario_id === u)[0]
      // Aceitar de novo a mesma versão não muda a data: vale a do primeiro aceite, e o evento registra a repetição.
      const antes = v?.termo_versao === a.termo_versao ? v.termo_aceito_em : null
      const dados = { termo_versao: a.termo_versao, termo_aceito_em: antes ?? new Date().toISOString() }
      // No catálogo de permissões a ciência é parte do vincular (a mesma regra: só a própria pessoa).
      const op = { ferramenta: 'extensao.vincular', texto: `${nomeDoAtor(ctx.ator)} ${antes ? 'repetiu o aceite do' : 'aceitou o'} termo de ciência do Timesheet` }
      // O mesmo id que a tela usa na linha provisória.
      if (v) repos.vinculosExtensao.atualizar(v.id, dados, op)
      else repos.vinculosExtensao.criar({ id: `ve-${u}`, usuario_id: u, ...dados, pausas: [] }, op)
      return { termo_versao: a.termo_versao }
    },
  },
  {
    nome: 'consentir_captura',
    preparar: async (p: Preparo) => {
      const a = p.argumentos[0] as { termo_versao: string; aceita: boolean }
      const eu = p.ctx.ator.tipo === 'pessoa' ? p.ctx.ator.perfil.usuario_id : null
      if (!eu || p.validarApenas || a.termo_versao !== TERMO_CAPTURA) return
      const e = await escritorioDoTimesheet(p.tx)
      await p.tx`update extensao_ciencia set retirado_em = ${agoraIso()} where usuario_id = ${eu} and retirado_em is null`
      if (a.aceita) await p.tx`insert into extensao_ciencia (escritorio_id, usuario_id, termo_versao, aceito_em) values (${e.id}, ${eu}, ${a.termo_versao}, ${agoraIso()})`
    },
    executar: (a: { termo_versao: string; aceita: boolean }) => {
      const ctx = contextoAtual()
      const d = autorizar(ctx, 'extensao.vincular')
      if (!d.permitido) throw new ErroPermissao('extensao.vincular', d.motivo)
      if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('extensao.vincular', 'A ciência é da própria pessoa.')
      if (a.termo_versao !== TERMO_CAPTURA) throw new ErroRegra('O termo mudou: abra a página de novo e leia a versão atual.')
      bancoAtual().transacao((tx) =>
        registrarEvento(tx, ctx, { nome: 'extensao.captura.consentir', ferramenta: 'extensao.captura.consentir', texto: `${nomeDoAtor(ctx.ator)} ${a.aceita ? 'aceitou' : 'retirou'} a ciência da captura de downloads`, visivel_na_linha_do_tempo: false }),
      )
      return { aceita: a.aceita, termo_versao: a.termo_versao }
    },
  },
]

/* ---------- configuração, contexto e pulsos ---------- */

export interface PortalConfigurado {
  id: string
  portal: string
  dominio: string
  /** Os endereços, um a um: os escritos pelo Administrador e os das SEFAZ e da NFS-e que o nome cita. */
  dominios: string[]
  leitura: string
}

/**
 * Os endereços que o Administrador escreveu, e só eles. Quando o próprio texto diz que há mais
 * ("e outros", "e lista municipal"), entram os do plano para as SEFAZ e a NFS-e que o nome cita.
 * O que não pode ser portal não sai daqui, mesmo que esteja gravado.
 */
export function dominiosDoPortal(portal: string, texto: string): string[] {
  const { dominios, palavras } = pedacosDoDominio(texto)
  const ufs = /sefaz/i.test(portal) ? Object.entries(DOMINIOS_DAS_SEFAZ).filter(([uf]) => new RegExp(`\\b${uf}\\b`).test(portal)).map(([, d]) => d) : []
  const doPlano = palavras.length ? [...ufs, ...(/nfs-?e/i.test(portal) ? [DOMINIO_DA_NFSE] : [])] : []
  return [...new Set([...dominios, ...doPlano])].filter(dominioDePortalAceito)
}

/** A lista de portais como dado versionado (MV3: nunca código). */
export async function configuracaoDaExtensao(tx: Tx, usuarioId: string) {
  const e = await escritorioDoTimesheet(tx)
  const portais = (await tx`select id, portal, dominio, leitura, versao from portal_extensao where situacao = 'ativo' order by id`) as unknown as (PortalConfigurado & { versao: number })[]
  const lista = portais.map((p) => ({ id: p.id, portal: p.portal, dominio: p.dominio, dominios: dominiosDoPortal(p.portal, p.dominio), leitura: p.leitura }))
  const [ciencia] = await tx`select aceito_em from extensao_ciencia where usuario_id = ${usuarioId} and termo_versao = ${TERMO_CAPTURA} and retirado_em is null order by aceito_em desc limit 1`
  // Desligada por padrão: o Administrador liga no escritório e cada pessoa dá a própria ciência.
  const captura_downloads = { ligada: e.cfg.extensao && (e.cfg as { captura_downloads?: boolean }).captura_downloads === true, termo_versao: TERMO_CAPTURA, ciencia_aceita_em: (ciencia?.aceito_em as string | undefined) ?? null }
  const corpo = { ligada: e.cfg.extensao, pulso_segundos: 60, entrada_recente_segundos: 60, inatividade_min: e.inatividadeMs / 60_000, portais: lista, captura_downloads }
  return { ...corpo, versao: portais.reduce((s, p) => s + Number(p.versao), 0), hash: hashDoSegredo(JSON.stringify(corpo)).slice(0, 16) }
}

export interface PulsoExtensao {
  em: string
  portal: string
  cnpj_detectado?: string | null
  inscricao_detectada?: string | null
  metodo_deteccao: 'url' | 'titulo' | 'identificacao' | 'nenhum'
}

export type Descarte = 'invalido' | 'extensao_desligada' | 'pausada' | 'portal_fora_da_lista' | 'antigo' | 'futuro' | 'repetido'

export interface ItemDoLote {
  indice: number
  resultado: 'aceito' | 'repetido' | 'recusado'
  codigo?: Descarte
}

const soLetrasENumeros = (v: string) => v.replace(/[^0-9A-Za-z]/g, '').toUpperCase()

/** CPF é dado de pessoa: não entra como "inscrição", nem completado com zeros. */
function pareceCpf(inscricao: string): boolean {
  const d = soLetrasENumeros(inscricao)
  if (!/^0*\d{11}$/.test(d)) return false
  const cpf = d.slice(-11)
  if (/^(\d)\1{10}$/.test(cpf)) return false
  const digito = (n: number) => {
    let soma = 0
    for (let i = 0; i < n; i++) soma += Number(cpf[i]) * (n + 1 - i)
    return ((soma * 10) % 11) % 10
  }
  return digito(9) === Number(cpf[9]) && digito(10) === Number(cpf[10])
}

/**
 * Do identificador que o portal mostra ao cliente do escritório: CNPJ pela regra única do
 * domínio; inscrição estadual pelo cadastro (`cliente.extras`). Só dentro do recorte da pessoa:
 * identificador de cliente fora da carteira, de quem não é cliente, ou que serve a dois, não
 * fica guardado (senão um CNPJ qualquer devolveria o nome do cliente).
 */
async function clientesDosPulsos(tx: Tx, pulsos: PulsoExtensao[], ctx: Contexto): Promise<(p: PulsoExtensao) => string | null> {
  const cnpjs = [...new Set(pulsos.map((p) => normalizarCnpj(p.cnpj_detectado)).filter((x): x is string => !!x))]
  const porCnpj = new Map<string, string>()
  if (cnpjs.length) {
    const achados = await tx`select id, upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) as doc from cliente where upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) in ${tx(cnpjs)} and fundido_em is null`
    for (const c of achados) porCnpj.set(String(c.doc), String(c.id))
  }
  const porInscricao = new Map<string, Set<string>>()
  if (pulsos.some((p) => p.inscricao_detectada)) {
    // `cliente.extras.inscricoes_estaduais`: [{ uf, numero }] (um cliente pode ter em mais de um estado).
    const comInscricao = await tx`select id, extras -> 'inscricoes_estaduais' as inscricoes from cliente where jsonb_typeof(extras -> 'inscricoes_estaduais') = 'array' and fundido_em is null`
    for (const c of comInscricao) {
      for (const v of c.inscricoes as { numero?: unknown }[]) {
        const ie = typeof v?.numero === 'string' ? soLetrasENumeros(v.numero) : ''
        if (ie) porInscricao.set(ie, (porInscricao.get(ie) ?? new Set()).add(String(c.id)))
      }
    }
  }
  const meu = (id: string | null) => (id && podeVerCliente(ctx, id) ? id : null)
  return (p) => {
    const cnpj = normalizarCnpj(p.cnpj_detectado)
    if (cnpj) return meu(porCnpj.get(cnpj) ?? null)
    const donos = porInscricao.get(soLetrasENumeros(p.inscricao_detectada ?? ''))
    return donos?.size === 1 ? meu([...donos][0]) : null
  }
}

export async function receberPulsos(tx: Tx, d: Dispositivo, ctx: Contexto, lote: (PulsoExtensao | null)[], agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  const descartados: Partial<Record<Descarte, number>> = {}
  const itens: ItemDoLote[] = []
  const descartar = (indice: number, m: Descarte) => {
    descartados[m] = (descartados[m] ?? 0) + 1
    itens.push(m === 'repetido' ? { indice, resultado: 'repetido' } : { indice, resultado: 'recusado', codigo: m })
  }
  const portais = await tx`select id, portal from portal_extensao where situacao = 'ativo'`
  const nomePortal = new Map(portais.flatMap((p) => [[String(p.id), String(p.portal)], [String(p.portal), String(p.portal)]]))
  const [v] = await tx`select pausada_ate, pausas from vinculo_extensao where usuario_id = ${d.usuario_id}`
  const pausas = ((v?.pausas ?? []) as { de: string; ate?: string | null }[]).map((p) => ({ de: Date.parse(p.de), ate: p.ate ? Date.parse(p.ate) : Number.POSITIVE_INFINITY }))

  const clienteDe = await clientesDosPulsos(tx, lote.filter((p): p is PulsoExtensao => !!p), ctx)

  const linhas: Record<string, string | boolean | null>[] = []
  // Minuto → posição no lote: um pulso por minuto por dispositivo (e o banco garante).
  const minutos = new Map<string, number>()
  const dias = new Set<string>()
  for (const [i, p] of lote.entries()) {
    // Fora do esquema: só o item é recusado (o resto do lote não fica preso na fila).
    if (!p || (p.inscricao_detectada && pareceCpf(p.inscricao_detectada))) {
      descartar(i, 'invalido')
      continue
    }
    const t = Date.parse(p.em)
    const portal = nomePortal.get(p.portal)
    if (!e.cfg.extensao) descartar(i, 'extensao_desligada')
    else if (t < agora - PULSO_MAIS_ANTIGO_MS) descartar(i, 'antigo')
    else if (t > agora + PULSO_MAIS_NOVO_MS) descartar(i, 'futuro')
    else if (!portal) descartar(i, 'portal_fora_da_lista')
    else if (pausas.some((x) => t >= x.de && t < x.ate)) descartar(i, 'pausada')
    else {
      const minuto = new Date(Math.floor(t / 60_000) * 60_000).toISOString()
      if (minutos.has(minuto)) {
        descartar(i, 'repetido')
        continue
      }
      minutos.set(minuto, i)
      const cliente = clienteDe(p)
      const naoResolvido = !cliente && !!(p.cnpj_detectado || p.inscricao_detectada)
      linhas.push({ escritorio_id: e.id, usuario_id: d.usuario_id, dispositivo_id: d.dispositivo_id, minuto, em: new Date(t).toISOString(), fonte: 'extensao', portal, cliente_id: cliente, cliente_nao_resolvido: naoResolvido, metodo: p.metodo_deteccao })
    }
  }
  let recebidos = 0
  if (linhas.length) {
    const novas = await tx`insert into atividade_pulso ${tx(linhas)} on conflict do nothing returning minuto, em`
    recebidos = novas.length
    const gravados = new Set(novas.map((n) => new Date(String(n.minuto)).toISOString()))
    for (const [minuto, i] of minutos) {
      if (gravados.has(minuto)) itens.push({ indice: i, resultado: 'aceito' })
      else descartar(i, 'repetido')
    }
    for (const n of novas) dias.add(diaLocal(Date.parse(String(n.em)), e.fuso))
  }
  itens.sort((x, y) => x.indice - y.indice)
  await marcarPendente(tx, e.id, d.usuario_id, [...dias])
  await tx`update extensao_dispositivo set ultimo_uso = now() where id = ${d.dispositivo_id}`
  return { recebidos, descartados, itens, pausada_ate: (v?.pausada_ate as string | null) ?? null }
}

export async function marcarPendente(tx: Tx, escritorioId: string, usuarioId: string, dias: string[]) {
  if (!dias.length) return
  // A pessoa antes da marca dela, como todo o resto; os dias em ordem.
  await travarPessoa(tx, usuarioId)
  await tx`
    insert into derivacao_pendente ${tx([...dias].sort().map((dia) => ({ escritorio_id: escritorioId, usuario_id: usuarioId, dia })))}
    on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now()`
}

export interface SinalDaPlataforma {
  tela: string
  cliente_id?: string
  tarefa_id?: string
  conversa_id?: string
}

/** O sinal de presença da própria plataforma (`atividade.pulso`), nas telas em que o tempo conta. */
export async function receberSinal(tx: Tx, ctx: Contexto, usuarioId: string, s: SinalDaPlataforma, agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  // Cliente, tarefa e conversa são os do recorte da pessoa; inexistente e proibido respondem igual.
  const recusar = () => {
    throw new ErroPermissao('timesheet.registrar', 'Cliente, tarefa ou conversa que você não acessa.')
  }
  if (s.cliente_id) {
    const [c] = await tx`select id from cliente where id = ${s.cliente_id}`
    if (!c || !podeVerCliente(ctx, s.cliente_id)) recusar()
  }
  if (s.tarefa_id) {
    const [t] = await tx`select setor_id, cliente_id from tarefa where id = ${s.tarefa_id}`
    if (!t || !podeVerTarefa(ctx, t)) recusar()
  }
  if (s.conversa_id) {
    const [c] = await tx`select cliente_id from conversa where id = ${s.conversa_id}`
    if (!c || (c.cliente_id && !podeVerCliente(ctx, String(c.cliente_id)))) recusar()
  }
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
export async function contextoAtualDaPessoa(tx: Tx, ctx: Contexto, usuarioId: string, agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  const desde = new Date(agora - 12 * 3600_000).toISOString()
  const [aberta] = await tx`
    select t.id, t.titulo, t.cliente_id, t.atividade_id, t.setor_id from evento ev
    join tarefa t on t.id = ev.resultado_ref
    where ev.ator_tipo = 'pessoa' and ev.ator_id = ${usuarioId} and ev.ferramenta = 'tarefa.iniciar' and ev.resultado = 'ok'
      and ev.criado_em >= ${desde} and t.status = 'em_andamento'
    order by ev.criado_em desc limit 1`
  const t = aberta && podeVerTarefa(ctx, aberta) ? aberta : null
  let clienteId = (t?.cliente_id as string | null) ?? null
  if (!t) {
    const [s] = await tx`select cliente_id from atividade_pulso where usuario_id = ${usuarioId} and fonte = 'plataforma' and em >= ${new Date(agora - e.inatividadeMs).toISOString()} order by em desc limit 1`
    clienteId = (s?.cliente_id as string | null) ?? null
  }
  const [c] = clienteId && podeVerCliente(ctx, clienteId) ? await tx`select id, nome, documento from cliente where id = ${clienteId}` : []
  return {
    tarefa: t ? { id: String(t.id), titulo: String(t.titulo), atividade_id: (t.atividade_id as string | null) ?? null, setor_id: String(t.setor_id) } : null,
    // CPF é dado de pessoa: só o CNPJ sai para a extensão.
    cliente: c ? { id: String(c.id), nome: String(c.nome), documento: normalizarCnpj(String(c.documento)) ? String(c.documento) : null } : null,
    hoje: diaLocal(agora, e.fuso),
    proxima_virada: somarDias(diaLocal(agora, e.fuso), 1),
  }
}

/** Retenção (05, 10.5): o pulso cru some em 90 dias (o agregado por portal fica); item sem resposta vence em 7. */
export async function limparTimesheet(tx: Tx, agora = Date.now()) {
  const pulsos = await tx`delete from atividade_pulso where em < ${new Date(agora - RETENCAO_PULSO_DIAS * 86_400_000).toISOString()} returning 1`
  const codigos = await tx`delete from extensao_codigo where expira_em < ${new Date(agora - 86_400_000).toISOString()} returning 1`
  await tx`delete from extensao_token_morto where morto_em < ${new Date(agora - 90 * 86_400_000).toISOString()}`
  await tx`delete from extensao_busca where dia < ${new Date(agora - 2 * 86_400_000).toISOString().slice(0, 10)}`
  // Os donos travados antes dos itens deles, como quem escreve. O prazo é do relógio do Timesheet:
  // na demonstração, o da semente, que o relógio real já passou.
  const { fuso } = await escritorioDoTimesheet(tx)
  const aVencer = tx`situacao in ('pendente', 'marcado') and expira_em < ${new Date(agoraDoTimesheet(agora, fuso)).toISOString()}`
  const donos = await tx`select usuario_id from item_confirmacao where ${aVencer} and usuario_id is not null`
  await travarPessoas(tx, donos.map((d) => String(d.usuario_id)))
  const vencidos = await tx`update item_confirmacao set situacao = 'expirado' where ${aVencer} returning 1`
  return { pulsos: pulsos.length, codigos: codigos.length, expirados: vencidos.length }
}

/* ---------- busca de clientes (o destino do arquivo baixado) ---------- */

export const MAX_CLIENTES_NA_BUSCA = 10
/** A busca é para escolher o destino de um arquivo, não para baixar a carteira (por pessoa, somando os dispositivos). */
const BUSCAS_POR_MINUTO = () => Number(process.env.HEILD_LIMITE_CLIENTES_EXTENSAO ?? 10)
const BUSCAS_POR_DIA = () => Number(process.env.HEILD_LIMITE_CLIENTES_EXTENSAO_DIA ?? 100)

/** Conta a busca na própria transação: a que passa do teto volta atrás e não soma. */
export async function contarBusca(tx: Tx, usuarioId: string, agora = Date.now()) {
  const e = await escritorioDoTimesheet(tx)
  // A janela de um minuto começa na primeira busca dela (`minuto`), não na virada do relógio.
  const [n] = await tx`
    insert into extensao_busca (escritorio_id, usuario_id, dia, no_dia, minuto, no_minuto)
    values (${e.id}, ${usuarioId}, ${diaLocal(agora, e.fuso)}, 1, ${new Date(agora).toISOString()}, 1)
    on conflict (escritorio_id, usuario_id, dia) do update set
      no_dia = extensao_busca.no_dia + 1,
      no_minuto = case when extensao_busca.minuto > excluded.minuto - interval '1 minute' then extensao_busca.no_minuto + 1 else 1 end,
      minuto = case when extensao_busca.minuto > excluded.minuto - interval '1 minute' then extensao_busca.minuto else excluded.minuto end
    returning no_dia, no_minuto`
  if (Number(n.no_minuto) > BUSCAS_POR_MINUTO()) throw new ErroRegra('Muitas buscas seguidas: espere um minuto.', 'LIMITE_TAXA')
  if (Number(n.no_dia) > BUSCAS_POR_DIA()) throw new ErroRegra('O limite de buscas de hoje foi atingido: escolha o cliente na plataforma.', 'LIMITE_TAXA')
}

const semAcento = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Os clientes da pessoa (carteira aplicada) por trecho do nome, sem diferença de acento, ou pelo
 * começo do CNPJ (a raiz, 8 posições, ou mais). Só o CNPJ volta como documento: CPF não sai.
 */
export async function buscarClientes(tx: Tx, ctx: Contexto, busca: string) {
  const nome = semAcento(busca.trim())
  const prefixo = busca.replace(/[./\s-]/g, '').toUpperCase()
  const porCnpj = /^[0-9A-Z]{8,14}$/.test(prefixo) && /\d/.test(prefixo)
  const todos = await tx`select id, nome, documento from cliente where fundido_em is null and arquivado_em is null order by nome, id`
  const achados: { id: string; nome: string; documento: string | null }[] = []
  for (const c of todos) {
    const cnpj = normalizarCnpj(String(c.documento))
    if (!semAcento(String(c.nome)).includes(nome) && !(porCnpj && cnpj?.startsWith(prefixo))) continue
    if (!podeVerCliente(ctx, String(c.id))) continue
    achados.push({ id: String(c.id), nome: String(c.nome), documento: cnpj ? String(c.documento) : null })
    if (achados.length > MAX_CLIENTES_NA_BUSCA) break
  }
  return { linhas: achados.slice(0, MAX_CLIENTES_NA_BUSCA), tem_mais: achados.length > MAX_CLIENTES_NA_BUSCA }
}
