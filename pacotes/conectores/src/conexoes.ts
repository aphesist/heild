import { randomBytes } from 'node:crypto'
import { exigirPessoa, type PoliticaConector } from '@heild/cofre'
import { ErroHeild, ErroRegra, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { comEscritorio, contexto, mesDe, traduzirErro, type Dependencias, type Linha } from './base.ts'
import { ErroConector, type Captura, type DefinicaoConector } from './contrato.ts'
import { anotarFalha, anotarSucesso } from './saude.ts'

const pago = (def: DefinicaoConector) => Object.values(def.capacidades).some((c) => c.custo)
/**
 * Conexão que nasce sozinha: governo sem custo e fonte pública não têm fornecedor nem termo a
 * aceitar, então ninguém precisa configurar nada (13.4). O resto passa por `conector.habilitar`.
 */
export const nasceSozinha = (def: DefinicaoConector) => def.escopo === 'global' || (!pago(def) && (def.credenciais_aceitas.length === 0 || ['governo_federal', 'estadual', 'municipal'].includes(def.familia)))

/** A política do cofre sai das definições: o mesmo código que declara o host é o que libera. */
export const politicasDoCofre = (conectores: Iterable<DefinicaoConector>): Map<string, PoliticaConector> => new Map([...conectores].map((d) => [d.id, { hosts: [...d.hosts, ...(d.hosts_teste ?? [])], tipos: d.credenciais_aceitas }]))

const FRASE: Record<string, string> = {
  nao_habilitada: 'ainda não foi habilitado',
  aguardando_credencial: 'está esperando a credencial',
  teste_pendente: 'ainda não passou no teste',
  pausada: 'está pausado',
  desligada: 'está desligado',
}

/** O conector global não tem linha em `conexao`: esta faz as vezes dela numa chamada. */
const conexaoGlobal = (def: DefinicaoConector, escritorio_id: string): Linha => ({ id: null, escritorio_id, conector_id: def.id, situacao: 'ativa', ambiente: 'producao', configuracao: {}, credencial_id: null, teto_centavos: def.teto_padrao_centavos ?? null })

/** Habilitar, testar, configurar e pausar não existem para fonte pública. */
const recusarGlobal = (def: DefinicaoConector) => {
  if (def.escopo === 'global') throw new ErroRegra('FONTE_PUBLICA', `${def.nome} é uma fonte pública: já funciona e não tem o que configurar.`, 'conector')
}

export async function garantirConexao(tx: Tx, def: DefinicaoConector, escritorio_id: string): Promise<Linha> {
  await tx`insert into conexao (escritorio_id, conector_id, situacao, teto_centavos) values (${escritorio_id}, ${def.id}, 'ativa', ${def.teto_padrao_centavos ?? null}) on conflict (escritorio_id, conector_id, apelido) do nothing`
  const [l] = await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal'`
  return l!
}

export async function acharConexao(_d: Dependencias, tx: Tx, def: DefinicaoConector, escritorio_id: string, conexao_id?: string, paraTeste = false): Promise<Linha> {
  if (def.escopo === 'global') return conexaoGlobal(def, escritorio_id)
  let [l] = conexao_id ? await tx`select * from conexao where id = ${conexao_id} and conector_id = ${def.id}` : await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal'`
  if (!l && !conexao_id && nasceSozinha(def)) l = (await garantirConexao(tx, def, escritorio_id)) as typeof l
  const situacao = (l?.situacao as string | undefined) ?? 'nao_habilitada'
  if (!l || (FRASE[situacao] && !(paraTeste && situacao === 'teste_pendente'))) throw new ErroConector('CONEXAO_INATIVA', `${def.nome} ${FRASE[situacao]}.`)
  return l
}

/* ---------- Administração (sempre uma pessoa) ---------- */

async function conexaoParaMudar(d: Dependencias, tx: Tx, e: { conector: string; conexao_id?: string }) {
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const [l] = e.conexao_id ? await tx`select * from conexao where id = ${e.conexao_id} and conector_id = ${def.id} for update` : await tx`select * from conexao where conector_id = ${def.id} and apelido = 'principal' for update`
  if (!l) throw new ErroHeild('NAO_ENCONTRADO', `${def.nome} ainda não foi habilitado.`, 'conector', { ferramenta: 'conector.habilitar', argumentos: { conector: def.id } })
  return { def, l: l as Linha }
}

const configuracao = (def: DefinicaoConector, bruta: Record<string, unknown>) => {
  if (!def.configuracao) {
    if (Object.keys(bruta).length) throw new ErroHeild('ENTRADA_INVALIDA', `${def.nome} não tem o que configurar.`, 'configuracao')
    return {}
  }
  const v = def.configuracao.safeParse(bruta)
  if (!v.success) throw new ErroHeild('ENTRADA_INVALIDA', v.error.issues.map((i) => `${i.path.join('.') || 'configuracao'}: ${i.message}`).join('; '), 'configuracao')
  return v.data as Record<string, unknown>
}

const gravar = (d: Dependencias, tx: Tx, ctx: ContextoExec, nome: string, texto: string, l: Linha, resumo: Record<string, unknown>) =>
  d.eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: `${nomeDoAtor(ctx.ator)} ${texto}`, resultado_ref: l.id, argumentos_resumo: { conexao_id: l.id, conector: l.conector_id, ...resumo } })

/** O que a tela e o agente veem de uma conexão. */
export const conexaoPublica = (l: Linha) => ({
  id: l.id as string,
  conector: l.conector_id as string,
  apelido: l.apelido as string,
  situacao: l.situacao as string,
  ambiente: l.ambiente as string,
  configuracao: l.configuracao as Record<string, unknown>,
  credencial_id: l.credencial_id as string | null,
  teto_centavos: l.teto_centavos as number | null,
  saude: { ultimo_sucesso_em: l.ultimo_sucesso_em, ultima_falha_em: l.ultima_falha_em, codigo: l.ultima_falha_codigo, texto: l.ultima_falha_texto, falhas_seguidas: l.falhas_seguidas },
})

/** Habilita um fornecedor: registra o aceite do termo dele e, se a credencial já está no cofre, liga. */
export async function habilitar(d: Dependencias, ctx: ContextoExec, e: { conector: string; apelido?: string; configuracao?: Record<string, unknown>; ambiente?: 'producao' | 'teste'; aceita_termo: true }) {
  exigirPessoa(ctx, 'conector.habilitar')
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const conf = configuracao(def, e.configuracao ?? {})
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const apelido = e.apelido ?? 'principal'
    const [novo] = await tx`
      insert into conexao (escritorio_id, conector_id, apelido, situacao, ambiente, configuracao, teto_centavos, termo_aceito_em, termo_aceito_por, webhook_chave)
      values (${ctx.escritorio_id}, ${def.id}, ${apelido}, 'nao_habilitada', ${e.ambiente ?? 'producao'}, ${tx.json(conf as never)}, ${def.teto_padrao_centavos ?? null}, ${d.agora()}, ${nomeDoAtor(ctx.ator)}, ${def.webhook ? randomBytes(24).toString('base64url') : null})
      on conflict (escritorio_id, conector_id, apelido) do nothing returning *`
    const [l] = await tx`select * from conexao where conector_id = ${def.id} and apelido = ${apelido} for update`
    // Repetir com a conexão já de pé não muda nada; desligada ou nunca ligada, liga de novo.
    if (!novo && l!.situacao !== 'desligada' && l!.situacao !== 'nao_habilitada') return conexaoPublica(l!)
    const atual = await ligar(d, tx, def, l!)
    await gravar(d, tx, ctx, 'conector.habilitar', `habilitou ${def.nome}`, atual, { apelido, situacao: atual.situacao })
    return { ...conexaoPublica(atual), ...(def.webhook ? { webhook: `/v1/webhooks/${def.id}/${atual.webhook_chave}` } : {}) }
  })
}

/** Decide em que pé a conexão fica, pelo que ela precisa e pelo que o cofre já tem. */
async function ligar(d: Dependencias, tx: Tx, def: DefinicaoConector, l: Linha): Promise<Linha> {
  let credencial_id = l.credencial_id as string | null
  const doEscritorio = def.credenciais_aceitas.filter((t) => t !== 'a1_cliente')
  if (def.credenciais_aceitas.length && !nasceSozinha(def)) {
    const [c] = await tx`select id from credencial where situacao = 'ativa' and titular_tipo <> 'cliente' and tipo = any(${doEscritorio}) and (destino = ${def.id} or destino is null) order by criado_em desc limit 1`
    credencial_id = c?.id ?? null
    if (!c && doEscritorio.length) {
      const [n] = await tx`update conexao set situacao = 'aguardando_credencial', credencial_id = null where id = ${l.id} returning *`
      return n!
    }
  }
  const [n] = await tx`update conexao set situacao = ${def.testar ? 'teste_pendente' : 'ativa'}, credencial_id = ${credencial_id}, falhas_seguidas = 0 where id = ${l.id} returning *`
  if (n!.situacao === 'ativa') await ligarCursoresDaConexao(d, tx, def, n!)
  return n!
}

export async function configurar(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string; configuracao: Record<string, unknown> }) {
  exigirPessoa(ctx, 'conector.configurar')
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const { def, l } = await conexaoParaMudar(d, tx, e)
    const [n] = await tx`update conexao set configuracao = ${tx.json(configuracao(def, e.configuracao) as never)} where id = ${l.id} returning *`
    await gravar(d, tx, ctx, 'conector.configurar', `mudou a configuração de ${def.nome}`, l, { campos: Object.keys(e.configuracao) })
    return conexaoPublica(n!)
  })
}

export async function mudarTeto(d: Dependencias, ctx: ContextoExec, e: { conector?: string; conexao_id?: string; teto_centavos: number | null }) {
  exigirPessoa(ctx, 'conector.teto')
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const valor = e.teto_centavos === null ? 'sem teto' : `${(e.teto_centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} por mês`
    if (!e.conector) {
      await tx`insert into conector_teto (escritorio_id, teto_centavos) values (${ctx.escritorio_id}, ${e.teto_centavos}) on conflict (escritorio_id) do update set teto_centavos = excluded.teto_centavos, avisos = '{}'`
      await gravar(d, tx, ctx, 'conector.teto', `mudou o teto de gasto do escritório: ${valor}`, { id: ctx.escritorio_id, conector_id: null }, { teto_centavos: e.teto_centavos })
      return { escopo: 'escritorio' as const, teto_centavos: e.teto_centavos }
    }
    const { def, l } = await conexaoParaMudar(d, tx, { conector: e.conector, conexao_id: e.conexao_id })
    if (!pago(def)) throw new ErroRegra('SEM_CUSTO', `${def.nome} não tem custo por chamada.`, 'conector')
    await tx`update conexao set teto_centavos = ${e.teto_centavos} where id = ${l.id}`
    // Teto novo, avisos novos.
    await tx`update conector_teto set avisos = (select coalesce(array_agg(a), '{}') from unnest(avisos) a where a not like ${`%:${l.id}:%`})`
    await gravar(d, tx, ctx, 'conector.teto', `mudou o teto de ${def.nome}: ${valor}`, l, { teto_centavos: e.teto_centavos })
    return { escopo: 'conexao' as const, conexao_id: l.id as string, teto_centavos: e.teto_centavos }
  })
}

export async function mudarSituacao(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string; acao: 'pausar' | 'retomar' | 'desligar'; motivo?: string }) {
  exigirPessoa(ctx, 'conector.pausar')
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const { def, l } = await conexaoParaMudar(d, tx, e)
    const alvo = e.acao === 'pausar' ? 'pausada' : e.acao === 'desligar' ? 'desligada' : null
    if (alvo && l.situacao === alvo) return conexaoPublica(l)
    if (e.acao === 'retomar' && l.situacao !== 'pausada') {
      if (l.situacao === 'desligada') throw new ErroRegra('CONEXAO_DESLIGADA', `${def.nome} está desligado. Habilite de novo.`, 'conector')
      return conexaoPublica(l)
    }
    // Pausar guarda o cursor; retomar continua de onde parou.
    const n = alvo ? (await tx`update conexao set situacao = ${alvo}, motivo = ${e.motivo ?? null} where id = ${l.id} returning *`)[0]! : await ligar(d, tx, def, l)
    if (e.acao === 'retomar') await tx`update conexao_cursor set proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${l.id} and situacao <> 'pausado'`
    await gravar(d, tx, ctx, `conector.${e.acao}`, `${e.acao === 'pausar' ? 'pausou' : e.acao === 'desligar' ? 'desligou' : 'retomou'} ${def.nome}`, l, { motivo: e.motivo ?? null })
    return conexaoPublica(n)
  })
}

/** Prova barata de que a conexão funciona. Passou: ativa e começa a capturar. */
export async function testar(d: Dependencias, ctx: ContextoExec, e: { conector: string; conexao_id?: string }) {
  exigirPessoa(ctx, 'conector.testar')
  const def = d.conectores.get(e.conector)
  if (!def) throw new ErroHeild('NAO_ENCONTRADO', 'Este conector não existe.', 'conector')
  recusarGlobal(def)
  const { conexao, credencial } = await comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const l = await acharConexao(d, tx, def, ctx.escritorio_id, e.conexao_id, true)
    const [c] = l.credencial_id ? await tx`select id, titular_nome, titular_documento from credencial where id = ${l.credencial_id}` : []
    return { conexao: l, credencial: c ? { id: c.id as string, nome: c.titular_nome as string | null, documento: c.titular_documento as string | null } : null }
  })
  if (!def.testar) return { ok: true, detalhe: 'Este conector não tem teste próprio: a primeira execução confirma.', situacao: conexao.situacao as string }
  const cap = { ...Object.values(def.capacidades)[0]!, nome: 'testar', custo: undefined }
  let falha: ErroConector | null = null
  let detalhe = ''
  try {
    detalhe = (await def.testar(contexto(d, { def, cap, conexao, execucao_id: 'teste', cliente: null, credencial, tempo_ms: 30_000 }))).detalhe
  } catch (x) {
    falha = traduzirErro(x)
    detalhe = falha.message
  }
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    if (falha) {
      if (falha.codigo === 'CREDENCIAL') await tx`update conexao set situacao = 'erro_credencial' where id = ${conexao.id} and situacao in ('ativa', 'teste_pendente', 'erro_fornecedor')`
      await anotarFalha(d, tx, def, conexao, falha)
    } else {
      await tx`update conexao set situacao = 'ativa' where id = ${conexao.id} and situacao = 'teste_pendente'`
      await anotarSucesso(d, tx, def, conexao)
      await ligarCursoresDaConexao(d, tx, def, conexao)
    }
    const [l] = await tx`select * from conexao where id = ${conexao.id}`
    await gravar(d, tx, ctx, 'conector.testar', `testou ${def.nome}: ${falha ? 'não passou' : 'passou'}`, l!, { ok: !falha, codigo: falha?.codigo ?? null })
    return { ok: !falha, detalhe, codigo: falha?.codigo ?? null, situacao: l!.situacao as string }
  })
}

/* ---------- Cursores ---------- */

const capturas = (def: DefinicaoConector) => Object.values(def.capacidades).filter((c): c is Captura => c.tipo === 'captura')

/** Cursor único da conexão (as capturas `por: 'conexao'`). */
async function ligarCursoresDaConexao(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha) {
  for (const c of capturas(def).filter((c) => c.por === 'conexao')) await criarCursor(d, tx, conexao, c, null)
}

async function criarCursor(d: Dependencias, tx: Tx, conexao: Linha, cap: Captura, cliente_id: string | null, pausado = false) {
  await tx`
    insert into conexao_cursor (escritorio_id, conexao_id, capacidade, alvo, cliente_id, cursor, proxima_em, situacao, motivo)
    values (${conexao.escritorio_id}, ${conexao.id}, ${cap.nome}, ${cliente_id ?? ''}, ${cliente_id}, ${tx.json(cap.cursor_inicial as never)}, ${d.agora()}, ${pausado ? 'pausado' : 'ativo'}, ${pausado ? 'escritorio' : null})
    on conflict (escritorio_id, conexao_id, capacidade, alvo) do nothing`
}

/**
 * Chegou credencial: liga sozinho tudo o que ela permite. Para o A1 de um cliente, um cursor por
 * captura autorizada no termo, no mesmo dia (a SEFAZ só guarda documentos a partir do primeiro
 * acesso). O que a pessoa pausou continua pausado. Idempotente: o evento pode chegar duas vezes.
 */
export async function ligarPelaCredencial(d: Dependencias, escritorio_id: string, credencial_id: string): Promise<number> {
  return comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [c] = await tx`select id, tipo, titular_tipo, cliente_id, destino, servicos_autorizados from credencial where id = ${credencial_id} and situacao = 'ativa'`
    if (!c) return 0
    let n = 0
    for (const def of d.conectores.values()) {
      if (!def.credenciais_aceitas.includes(c.tipo) || (c.destino && c.destino !== def.id)) continue
      if (c.titular_tipo === 'cliente') {
        const caps = capturas(def).filter((k) => k.por === 'cliente' && k.credencial?.includes(c.tipo) && (c.servicos_autorizados as string[]).includes(k.servico))
        if (!caps.length || !nasceSozinha(def)) continue
        const conexao = await garantirConexao(tx, def, escritorio_id)
        for (const k of caps) {
          await criarCursor(d, tx, conexao, k, c.cliente_id)
          const r = await tx`
            update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de)
            where conexao_id = ${conexao.id} and capacidade = ${k.nome} and alvo = ${c.cliente_id} and (motivo = 'credencial' or (situacao = 'morta' and ultima_falha_codigo = 'CREDENCIAL')) returning 1`
          n += r.length || 1
        }
        continue
      }
      if (nasceSozinha(def)) {
        const caps = capturas(def).filter((k) => k.por === 'conexao' && k.credencial?.includes(c.tipo) && (c.servicos_autorizados as string[]).includes(k.servico))
        if (!caps.length) continue
        const conexao = await garantirConexao(tx, def, escritorio_id)
        for (const k of caps) {
          await criarCursor(d, tx, conexao, k, null)
          await tx`update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${conexao.id} and capacidade = ${k.nome} and alvo = '' and motivo = 'credencial'`
          n++
        }
        continue
      }
      // Fornecedor já habilitado e esperando (ou em erro de) credencial.
      for (const l of await tx`select * from conexao where conector_id = ${def.id} and situacao in ('aguardando_credencial', 'erro_credencial', 'ativa', 'erro_fornecedor', 'teste_pendente') for update`) {
        await tx`update conexao set credencial_id = ${c.id} where id = ${l.id}`
        if (l.situacao === 'aguardando_credencial' || l.situacao === 'erro_credencial') await ligar(d, tx, def, l)
        await tx`update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${l.id} and motivo = 'credencial'`
        n++
      }
    }
    return n
  })
}

/** Credencial revogada ou vencida: para só o que dependia dela (08, 2.2 e 3.2, regra 7). */
export async function pausarPelaCredencial(d: Dependencias, escritorio_id: string, credencial_id: string): Promise<number> {
  return comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [c] = await tx`select id, tipo, titular_tipo, cliente_id, destino from credencial where id = ${credencial_id}`
    if (!c) return 0
    // Se outra já ocupou o lugar, não há o que parar.
    const [outra] = await tx`select 1 from credencial where situacao = 'ativa' and tipo = ${c.tipo} and coalesce(cliente_id, '') = ${c.cliente_id ?? ''} and coalesce(destino, '') = ${c.destino ?? ''}`
    if (outra) return 0
    const caps = [...d.conectores.values()].flatMap((def) => capturas(def).filter((k) => k.credencial?.includes(c.tipo)).map((k) => `${def.id}|${k.nome}`))
    const parados = await tx`
      update conexao_cursor k set situacao = 'pausado', motivo = 'credencial', ultima_falha_codigo = 'CREDENCIAL', ultima_falha_texto = 'A credencial foi revogada ou venceu.'
      from conexao x where x.id = k.conexao_id and x.escritorio_id = k.escritorio_id and k.situacao <> 'pausado' and (x.conector_id || '|' || k.capacidade) = any(${caps})
        and ${c.titular_tipo === 'cliente' ? tx`k.cliente_id = ${c.cliente_id}` : tx`(k.alvo = '' or x.credencial_id = ${c.id})`} returning 1`
    if (c.titular_tipo !== 'cliente') await tx`update conexao set situacao = 'aguardando_credencial', credencial_id = null where credencial_id = ${c.id} and situacao not in ('desligada', 'pausada')`
    return parados.length
  })
}

/** Liga ou desliga capturas de um cliente, por decisão do escritório. */
export async function definirCapturaDoCliente(d: Dependencias, tx: Tx, e: { escritorio_id: string; cliente_id: string; conector: string; capacidade: string; ativa: boolean }): Promise<boolean> {
  const def = d.conectores.get(e.conector)
  const cap = def?.capacidades[e.capacidade]
  if (!def || cap?.tipo !== 'captura' || cap.por !== 'cliente') throw new ErroHeild('NAO_ENCONTRADO', 'Esta captura não existe.')
  const conexao = await garantirConexao(tx, def, e.escritorio_id)
  await criarCursor(d, tx, conexao, cap, e.cliente_id, !e.ativa)
  const r = e.ativa
    ? await tx`update conexao_cursor set situacao = 'ativo', motivo = null, tentativas = 0, proxima_em = greatest(least(proxima_em, ${d.agora()}), nao_antes_de) where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${e.cliente_id} and situacao = 'pausado' returning 1`
    : await tx`update conexao_cursor set situacao = 'pausado', motivo = 'escritorio' where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and alvo = ${e.cliente_id} and motivo is distinct from 'escritorio' returning 1`
  return r.length > 0
}

/* ---------- Leitura ---------- */

/** O retrato de Configurações, Conectores: situação, saúde, custo do mês e o que está parado. */
export async function verConexoes(d: Dependencias, ctx: ContextoExec, f: { conector?: string } = {}) {
  const mes = mesDe(d.agora())
  return comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
    const linhas = await tx`
      select x.*, coalesce(g.centavos, 0) as gasto, coalesce(g.chamadas, 0)::int as chamadas,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id) as cursores,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id and k.situacao = 'pausado') as pausados,
        (select count(*)::int from conexao_cursor k where k.escritorio_id = x.escritorio_id and k.conexao_id = x.id and k.situacao = 'morta') as parados
      from conexao x
      left join lateral (select sum(centavos) as centavos, sum(chamadas) as chamadas from conexao_consumo c where c.escritorio_id = x.escritorio_id and c.conector_id = x.conector_id and c.conexao_id = x.id and c.mes = ${mes}) g on true
      where (${f.conector ?? null}::text is null or x.conector_id = ${f.conector ?? null}) order by x.conector_id, x.apelido limit 200`
    const [t] = await tx`select teto_centavos from conector_teto`
    const globais = new Map((await tx`select conector_id, sum(centavos) as centavos from conexao_consumo where mes = ${mes} and conexao_id is null group by 1`).map((l) => [l.conector_id as string, Number(l.centavos)]))
    const porConector = new Map<string, Linha[]>()
    for (const l of linhas) porConector.set(l.conector_id, [...(porConector.get(l.conector_id) ?? []), l])
    return {
      mes,
      teto_do_escritorio_centavos: (t?.teto_centavos as number | null | undefined) ?? null,
      gasto_do_escritorio_centavos: linhas.reduce((n, l) => n + Number(l.gasto), 0) + [...globais.values()].reduce((n, c) => n + c, 0),
      conectores: [...d.conectores.values()]
        .filter((def) => !f.conector || def.id === f.conector)
        .map((def) => ({
          id: def.id, nome: def.nome, familia: def.familia, setor: def.setor, versao_api_externa: def.versao_api_externa, risco_mudanca: def.risco_mudanca, credenciais_aceitas: def.credenciais_aceitas, automatico: nasceSozinha(def), escopo: def.escopo ?? ('escritorio' as const), ...(def.escopo === 'global' ? { custo_no_mes_centavos: globais.get(def.id) ?? 0 } : {}),
          capacidades: Object.values(def.capacidades).map((c) => ({ nome: c.nome, tipo: c.tipo, nivel: c.nivel, descricao: c.descricao, irreversivel: Boolean(c.irreversivel), da_ciencia: Boolean(c.da_ciencia), custo_centavos: c.custo?.centavos ?? 0, ...(c.custo ? { tabela: c.custo.tabela_ref } : {}) })),
          conexoes: (porConector.get(def.id) ?? []).map((l) => ({ ...conexaoPublica(l), custo_no_mes_centavos: Number(l.gasto), chamadas_pagas_no_mes: l.chamadas, clientes: l.cursores, clientes_pausados: l.pausados, clientes_parados: l.parados })),
        })),
    }
  })
}
