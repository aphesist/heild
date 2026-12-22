import { randomUUID } from 'node:crypto'
import { hashDe, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { acharCapacidade, comEscritorio, contexto, ctxSistema, ESPERAS_SEGUNDOS, escolherCredencial, facilidades, lerCliente, mais, traduzirErro, type Dependencias, type Escolhida, type Linha } from './base.ts'
import { acharConexao } from './conexoes.ts'
import { ErroConector, type Capacidade, type Cliente, type Consulta, type DefinicaoConector, type Envio, type PedidoChamada, type RespostaChamada } from './contrato.ts'
import { cobrado, consumirRitmo, devolverCusto, reservarCusto } from './limites.ts'
import { anotarFalha, anotarSucesso, avisarFilaMorta } from './saude.ts'

interface Preparo {
  def: DefinicaoConector
  cap: Consulta | Envio
  conexao: Linha
  cliente: Cliente | null
  credencial: Escolhida | null
  execucao_id: string
  custo: number
  tentativa: number
}

/** Falha que garante que o efeito NÃO saiu: pode repetir sem perguntar a ninguém. */
const NAO_SAIU = new Set(['CREDENCIAL', 'LIMITE_EXTERNO', 'TETO_CUSTO', 'RECUSADO', 'CAPTCHA', 'DA_CIENCIA', 'CONEXAO_INATIVA', 'ENTRADA_INVALIDA', 'CONECTOR_DESCONHECIDO'])

/** Consulta ou envio, na hora. Captura não passa por aqui: ela tem cursor e fila. */
export async function chamar<S = unknown>(d: Dependencias, p: PedidoChamada, ctx?: ContextoExec): Promise<RespostaChamada<S>> {
  const { def, cap } = acharCapacidade(d, p.conector, p.capacidade)
  if (cap.tipo === 'captura') throw new ErroConector('ENTRADA_INVALIDA', `${cap.nome} é captura: roda pela agenda, não por chamada.`)
  const v = cap.entrada.safeParse(p.entrada)
  if (!v.success) throw new ErroConector('ENTRADA_INVALIDA', v.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '))
  const r = cap.tipo === 'consulta' ? await consultar(d, def, cap, v.data, p, ctx) : await enviar(d, def, cap, v.data, p, ctx)
  return r as RespostaChamada<S>
}

/** Ciência e ato irreversível só com cartão aprovado por uma pessoa, conferido no banco (C7). */
async function exigirCartao(tx: Tx, cap: Capacidade, cartao_id: string | null | undefined) {
  if (!cap.da_ciencia && !cap.irreversivel) return
  const [c] = cartao_id ? await tx`select status from cartao_aprovacao where id = ${cartao_id}` : []
  if (c?.status !== 'aprovado' && c?.status !== 'editado_e_aprovado') throw new ErroConector('DA_CIENCIA', cap.da_ciencia ? 'Esta consulta conta como ciência no órgão e precisa da aprovação de uma pessoa.' : 'Este envio não tem volta e precisa da aprovação de uma pessoa.')
}

const motivoDe = (p: PedidoChamada) => p.acima_do_teto?.motivo ?? p.forcar?.motivo ?? null

async function preparar(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Consulta | Envio, conexao: Linha, p: PedidoChamada, execucao: { id: string; tentativa: number }): Promise<Preparo> {
  await exigirCartao(tx, cap, p.cartao_id)
  const cliente = await lerCliente(tx, p.cliente_id ?? null)
  const credencial = await escolherCredencial(d, tx, def, cap, conexao, cliente?.id ?? null)
  const custo = await reservarCusto(d, tx, def, cap, conexao, cliente?.id ?? null, Boolean(p.acima_do_teto))
  await consumirRitmo(d, tx, def, cap, conexao, cliente)
  return { def, cap, conexao, cliente, credencial, execucao_id: execucao.id, custo, tentativa: execucao.tentativa }
}

const contextoDe = (d: Dependencias, x: Preparo) => contexto(d, { def: x.def, cap: x.cap, conexao: x.conexao, execucao_id: x.execucao_id, cliente: x.cliente, credencial: x.credencial, tempo_ms: x.cap.tempo_ms ?? 60_000 })

/** O teto recusa DEPOIS de gravar o aviso dele: a transação fecha, e só então o erro sobe. */
async function ateOTeto<T>(f: () => Promise<T>): Promise<T | { recusa: ErroConector }> {
  try {
    return await f()
  } catch (e) {
    if (e instanceof ErroConector && e.codigo === 'TETO_CUSTO') return { recusa: e }
    throw e
  }
}

/** Confere a saída contra o esquema: fora dele é mudança do outro lado, nunca dado (08, 2.5). */
function conferirSaida(x: Preparo, bruto: unknown) {
  const v = x.cap.saida.safeParse(bruto)
  if (!v.success) throw new ErroConector('ESQUEMA_EXTERNO', `${x.def.nome} respondeu num formato que não conhecemos (${v.error.issues.slice(0, 3).map((i) => i.path.join('.') || 'resposta').join(', ')}).`)
  return v.data as unknown
}

async function consultar(d: Dependencias, def: DefinicaoConector, cap: Consulta, entrada: Record<string, unknown>, p: PedidoChamada, ctx?: ContextoExec): Promise<RespostaChamada> {
  const chaveCache = hashDe({ v: def.versao_adaptador, c: p.cliente_id ?? null, e: entrada })
  const inicio = Date.now()
  const passo = await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
    const conexao = await acharConexao(d, tx, def, p.escritorio_id, p.conexao_id)
    if (cap.cache_segundos && !p.forcar) {
      const [c] = await tx`select resposta from conexao_cache where conector_id = ${def.id} and capacidade = ${cap.nome} and chave = ${chaveCache} and expira_em > ${d.agora()}`
      if (c) return { cache: c.resposta as { dados: unknown; execucao_id: string } }
    }
    const id = randomUUID()
    const x = await ateOTeto(() => preparar(d, tx, def, cap, conexao, p, { id, tentativa: 1 }))
    if ('recusa' in x) return x
    await tx`
      insert into conexao_execucao (escritorio_id, id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, situacao, tentativas, custo_centavos, tabela_ref, cartao_id, pedido_por, motivo)
      values (${p.escritorio_id}, ${id}, ${d.agora()}, ${conexao.id}, ${def.id}, ${cap.nome}, 'consulta', ${def.versao_adaptador}, ${p.cliente_id ?? null}, 'em_andamento', 1, ${x.custo}, ${cap.custo?.tabela_ref ?? null}, ${p.cartao_id ?? null}, ${ctx ? nomeDoAtor(ctx.ator) : 'Sistema'}, ${motivoDe(p)})`
    return { x }
  })
  if ('recusa' in passo) throw passo.recusa
  if (passo.cache) return { dados: passo.cache.dados, cache: true, repetido: false, custo_centavos: 0, execucao_id: passo.cache.execucao_id }
  const { x } = passo
  try {
    const dados = conferirSaida(x, await cap.executar(entrada as never, contextoDe(d, x)))
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      await tx`update conexao_execucao set situacao = 'ok', duracao_ms = ${Date.now() - inicio}, terminado_em = ${d.agora()} where id = ${x.execucao_id}`
      if (cap.cache_segundos)
        await tx`
          insert into conexao_cache (escritorio_id, conector_id, capacidade, chave, resposta, guardada_em, expira_em)
          values (${p.escritorio_id}, ${def.id}, ${cap.nome}, ${chaveCache}, ${tx.json({ dados, execucao_id: x.execucao_id } as never)}, ${d.agora()}, ${mais(d.agora(), cap.cache_segundos)})
          on conflict (escritorio_id, conector_id, capacidade, chave) do update set resposta = excluded.resposta, guardada_em = excluded.guardada_em, expira_em = excluded.expira_em`
      await anotarSucesso(d, tx, def, x.conexao)
    })
    return { dados, cache: false, repetido: false, custo_centavos: x.custo, execucao_id: x.execucao_id }
  } catch (e) {
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, codigo: erro.codigo, externo: erro.codigo_externo })
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      await fecharComErro(d, tx, x, erro, 'falhou', Date.now() - inicio)
    })
    throw erro
  }
}

async function fecharComErro(d: Dependencias, tx: Tx, x: Preparo, erro: ErroConector, situacao: 'falhou' | 'em_duvida' | 'na_fila' | 'morta', duracao_ms: number, proxima_em: Date | null = null) {
  const devolve = !cobrado(erro)
  if (devolve) await devolverCusto(d, tx, x.conexao, x.cliente?.id ?? null, x.custo)
  await tx`
    update conexao_execucao set situacao = ${situacao}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo}, duracao_ms = ${duracao_ms},
      custo_centavos = ${devolve ? 0 : x.custo}, proxima_em = ${proxima_em}, em_execucao_ate = null, terminado_em = ${situacao === 'na_fila' ? null : d.agora()}
    where id = ${x.execucao_id}`
  if (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'ESQUEMA_EXTERNO') await anotarFalha(d, tx, x.def, x.conexao, erro)
}

type Posse = { recusa: ErroConector } | { pronto: { dados: unknown; execucao_id: string } } | { x: Preparo; conferir: boolean }

/**
 * Envio: a linha da chave natural é a trava. Quem chega com a mesma chave recebe a resposta já dada,
 * ou espera, ou (se o anterior caiu no meio) pergunta ao fornecedor antes de repetir.
 */
async function enviar(d: Dependencias, def: DefinicaoConector, cap: Envio, entrada: Record<string, unknown>, p: PedidoChamada, ctx?: ContextoExec, naFila = false): Promise<RespostaChamada> {
  const chave = cap.chave(entrada as never)
  if (!chave || chave.length > 300) throw new ErroConector('ENTRADA_INVALIDA', 'O envio não tem uma chave válida.')
  const inicio = Date.now()
  const tempo = cap.tempo_ms ?? 60_000
  const posse = await comEscritorio(d.sql, p.escritorio_id, async (tx): Promise<Posse> => {
    const conexao = await acharConexao(d, tx, def, p.escritorio_id, p.conexao_id)
    const agora = d.agora()
    await tx`
      insert into conexao_execucao (escritorio_id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, chave, entrada, situacao, cartao_id, pedido_por, motivo)
      values (${p.escritorio_id}, ${agora}, ${conexao.id}, ${def.id}, ${cap.nome}, 'envio', ${def.versao_adaptador}, ${p.cliente_id ?? null}, ${chave}, ${tx.json(entrada as never)}, 'na_fila', ${p.cartao_id ?? null}, ${ctx ? nomeDoAtor(ctx.ator) : 'Sistema'}, ${motivoDe(p)})
      on conflict (escritorio_id, conexao_id, capacidade, chave) where chave is not null do nothing`
    const [l] = await tx`select * from conexao_execucao where conexao_id = ${conexao.id} and capacidade = ${cap.nome} and chave = ${chave} for update`
    const linha = l!
    if (linha.situacao === 'ok') return { pronto: { dados: linha.resposta, execucao_id: linha.id } }
    if (linha.situacao === 'em_andamento' && linha.em_execucao_ate > agora) throw new ErroConector('INDISPONIVEL', 'Este mesmo envio já está em andamento.', { tentar_de_novo_em: linha.em_execucao_ate, codigo_externo: 'EM_ANDAMENTO' })
    // Em andamento com o prazo vencido: o processo caiu no meio. É dúvida, como o tempo esgotado.
    const duvida = linha.pode_ter_saido as boolean
    if (duvida && !cap.consultar) {
      if (linha.situacao !== 'em_duvida') {
        await tx`update conexao_execucao set situacao = 'em_duvida', em_execucao_ate = null, proxima_em = null where id = ${linha.id}`
        await avisarFilaMorta(d, tx, def, conexao, { chave: linha.id, oque: cap.descricao.toLowerCase(), erro: 'O envio pode ter saído antes de uma queda e não há como conferir daqui.', cliente_id: linha.cliente_id })
      }
      return { pronto: { dados: EM_DUVIDA, execucao_id: linha.id } }
    }
    const x = await ateOTeto(() => preparar(d, tx, def, cap, conexao, p, { id: linha.id, tentativa: Number(linha.tentativas) + 1 }))
    if ('recusa' in x) {
      if (!naFila) await tx`update conexao_execucao set situacao = ${duvida ? 'em_duvida' : 'falhou'}, erro_codigo = ${duvida ? linha.erro_codigo : x.recusa.codigo}, erro_texto = ${x.recusa.message}, terminado_em = ${agora} where id = ${linha.id}`
      return x
    }
    await tx`
      update conexao_execucao set situacao = 'em_andamento', tentativas = tentativas + 1, em_execucao_ate = ${mais(agora, tempo / 1000 + 30)}, custo_centavos = ${x.custo}, tabela_ref = ${cap.custo?.tabela_ref ?? null}, pode_ter_saido = true,
        entrada = ${tx.json(entrada as never)}, cartao_id = coalesce(${p.cartao_id ?? null}, cartao_id), proxima_em = null where id = ${linha.id}`
    return { x, conferir: duvida }
  })
  if ('recusa' in posse) throw posse.recusa
  if ('pronto' in posse) {
    if (posse.pronto.dados === EM_DUVIDA) throw new ErroConector('EM_DUVIDA', `O envio anterior pode ter chegado a ${def.nome} e não há como conferir daqui. Confira lá e decida.`)
    return { dados: posse.pronto.dados, cache: false, repetido: true, custo_centavos: 0, execucao_id: posse.pronto.execucao_id }
  }
  const { x } = posse
  const cc = contextoDe(d, x)
  let enviou = false
  try {
    let bruto: unknown = null
    let jaTinha = false
    if (posse.conferir) {
      bruto = await cap.consultar!(chave, entrada as never, cc)
      jaTinha = bruto !== null
    }
    if (!jaTinha) {
      enviou = true
      bruto = await cap.executar(entrada as never, Object.assign({}, cc, { chave }))
    }
    const dados = conferirSaida(x, bruto)
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      await tx`update conexao_execucao set situacao = 'ok', resposta = ${tx.json(dados as never)}, erro_codigo = null, erro_texto = null, codigo_externo = null, em_execucao_ate = null, duracao_ms = ${Date.now() - inicio}, terminado_em = ${d.agora()} where id = ${x.execucao_id}`
      await cap.aoConcluir?.({ entrada: entrada as never, dados: dados as never, cliente_id: x.cliente?.id ?? null }, facilidades(d, tx, { escritorio_id: p.escritorio_id, def, cliente_id: x.cliente?.id ?? null, pedir: (q) => pedirNaFila(d, tx, { escritorio_id: p.escritorio_id, conexao_id: x.conexao.id, conector: def.id, capacidade: q.capacidade, entrada: q.entrada, cliente_id: q.cliente_id === undefined ? (x.cliente?.id ?? null) : q.cliente_id, depois: q.depois }) }))
      await anotarSucesso(d, tx, def, x.conexao)
    })
    return { dados, cache: false, repetido: jaTinha, custo_centavos: x.custo, execucao_id: x.execucao_id }
  } catch (e) {
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, codigo: erro.codigo, externo: erro.codigo_externo })
    // Só a pergunta falhou: o envio anterior continua em dúvida. O envio falhou sem certeza: idem.
    const incerto = enviou ? !NAO_SAIU.has(erro.codigo) : posse.conferir
    await comEscritorio(d.sql, p.escritorio_id, async (tx) => {
      const r = naFila ? proximaTentativa(d, erro, x.tentativa, incerto && !cap.consultar) : { situacao: incerto ? ('em_duvida' as const) : ('falhou' as const), em: null }
      await fecharComErro(d, tx, x, erro, r.situacao, Date.now() - inicio, r.em)
      await tx`update conexao_execucao set pode_ter_saido = ${incerto} where id = ${x.execucao_id}`
      // Limite do outro lado não gasta tentativa.
      if (r.situacao === 'na_fila' && erro.codigo === 'LIMITE_EXTERNO') await tx`update conexao_execucao set tentativas = tentativas - 1 where id = ${x.execucao_id}`
      if (naFila && (r.situacao === 'morta' || r.situacao === 'em_duvida')) await avisarFilaMorta(d, tx, def, x.conexao, { chave: x.execucao_id, oque: cap.descricao.toLowerCase(), erro: erro.message, cliente_id: x.cliente?.id ?? null })
    })
    throw erro
  }
}

const EM_DUVIDA = Symbol('em dúvida')

/** O que fazer com um pedido da fila que falhou: esperar, tentar de novo com espera crescente, ou parar. */
function proximaTentativa(d: Dependencias, erro: ErroConector, tentativa: number, duvidaSemConferir: boolean): { situacao: 'na_fila' | 'morta' | 'em_duvida'; em: Date | null } {
  if (duvidaSemConferir) return { situacao: 'em_duvida', em: null }
  if (erro.codigo === 'LIMITE_EXTERNO') return { situacao: 'na_fila', em: erro.tentar_de_novo_em ?? mais(d.agora(), 3600) }
  const espera = ESPERAS_SEGUNDOS[tentativa - 1]
  if (erro.codigo === 'INDISPONIVEL' && espera) return { situacao: 'na_fila', em: mais(d.agora(), espera) }
  return { situacao: 'morta', em: null }
}

/** Põe um pedido na fila, na transação de quem pede. Envio repetido (mesma chave) não entra de novo. */
export async function pedirNaFila(d: Dependencias, tx: Tx, p: { escritorio_id: string; conexao_id: string; conector: string; capacidade: string; entrada: Record<string, unknown>; cliente_id: string | null; depois?: Date }) {
  const { def, cap } = acharCapacidade(d, p.conector, p.capacidade)
  if (cap.tipo === 'captura') throw new ErroConector('ENTRADA_INVALIDA', `${cap.nome} é captura: roda pela agenda.`)
  const entrada = cap.entrada.parse(p.entrada)
  const chave = cap.tipo === 'envio' ? cap.chave(entrada as never) : null
  const em = p.depois ?? d.agora()
  const [l] = await tx`
    insert into conexao_execucao (escritorio_id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, chave, entrada, situacao, proxima_em, pedido_por)
    values (${p.escritorio_id}, ${d.agora()}, ${p.conexao_id}, ${def.id}, ${cap.nome}, ${cap.tipo}, ${def.versao_adaptador}, ${p.cliente_id}, ${chave}, ${tx.json(entrada as never)}, 'na_fila', ${em}, 'Sistema')
    on conflict (escritorio_id, conexao_id, capacidade, chave) where chave is not null do nothing returning id`
  if (l) await d.enfileirar(tx, 'conector.pedido', { escritorio_id: p.escritorio_id, execucao_id: l.id }, { depois: em, singleton: l.id })
}

/** Roda um pedido da fila. Devolve a situação em que ele ficou; nunca lança por erro do outro lado. */
export async function executarPedido(d: Dependencias, j: { escritorio_id: string; execucao_id: string }): Promise<string> {
  const l = await comEscritorio(d.sql, j.escritorio_id, async (tx) => (await tx`select * from conexao_execucao where id = ${j.execucao_id} and ((situacao = 'na_fila' and proxima_em <= ${d.agora()}) or (situacao = 'em_andamento' and tipo = 'envio' and em_execucao_ate <= ${d.agora()}))`)[0])
  if (!l) return 'fora_da_vez'
  const { def, cap } = acharCapacidade(d, l.conector_id, l.capacidade)
  const p: PedidoChamada = { escritorio_id: j.escritorio_id, conector: l.conector_id, conexao_id: l.conexao_id, capacidade: l.capacidade, entrada: l.entrada, cliente_id: l.cliente_id, cartao_id: l.cartao_id }
  try {
    if (cap.tipo === 'envio') await enviar(d, def, cap, l.entrada, p, ctxSistema(j.escritorio_id, 'Conectores'), true)
    else {
      await chamar(d, p)
      await comEscritorio(d.sql, j.escritorio_id, (tx) => tx`update conexao_execucao set situacao = 'ok', terminado_em = ${d.agora()} where id = ${l.id}`)
    }
  } catch (e) {
    const erro = traduzirErro(e)
    // O envio que chegou a sair já anotou o próprio destino. O resto (parou antes de sair) anota aqui.
    await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
      const [atual] = await tx`select situacao, proxima_em, em_execucao_ate, tentativas from conexao_execucao where id = ${l.id} for update`
      if (!atual || (atual.situacao !== 'na_fila' && atual.situacao !== 'em_andamento') || (atual.proxima_em ?? atual.em_execucao_ate) > d.agora()) return
      const tentativa = Number(atual.tentativas) + 1
      const r = proximaTentativa(d, erro, tentativa, false)
      await tx`update conexao_execucao set situacao = ${r.situacao}, proxima_em = ${r.em}, em_execucao_ate = null, tentativas = ${erro.codigo === 'LIMITE_EXTERNO' ? tentativa - 1 : tentativa}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo} where id = ${l.id}`
      if (r.situacao === 'morta') await avisarFilaMorta(d, tx, def, { id: l.conexao_id, escritorio_id: j.escritorio_id }, { chave: l.id, oque: cap.descricao.toLowerCase(), erro: erro.message, cliente_id: l.cliente_id })
    })
  }
  return comEscritorio(d.sql, j.escritorio_id, async (tx) => (await tx`select situacao from conexao_execucao where id = ${l.id}`)[0]!.situacao as string)
}
