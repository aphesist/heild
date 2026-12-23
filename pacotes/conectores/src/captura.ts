import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { avisar } from '@heild/cofre'
import type { Tx } from '@heild/processos'
import { acharCapacidade, comEscritorio, contexto, ctxSistema, ESPERAS_SEGUNDOS, escolherCredencial, facilidades, FILAS_CONECTORES, lerCliente, mais, traduzirErro, type Dependencias, type Linha } from './base.ts'
import { ErroConector, RESPOSTAS_DE_NEGOCIO, type Captura, type Cliente, type DefinicaoConector, type ItemBruto, type ItemGuardado, type PaginaCaptura, type PedidoWebhook, type ResultadoProcessamento } from './contrato.ts'
import { pedirNaFila } from './chamada.ts'
import { cobrado, consumirRitmo, devolverCusto, reservarCusto } from './limites.ts'
import { anotarFalha, anotarSucesso, avisarFilaMorta } from './saude.ts'

export interface AlvoCaptura {
  escritorio_id: string
  conexao_id: string
  capacidade: string
  alvo: string
}

export interface ResultadoCaptura {
  situacao: 'ok' | 'esperando' | 'falhou' | 'pausada' | 'morta' | 'ocupada'
  paginas: number
  novos: number
  repetidos: number
  proxima_em: Date | null
  codigo?: string
  /** Frase para a pessoa quando não deu tudo certo. */
  mensagem?: string
}

const MAX_ITEM_BYTES = 20 * 1024 * 1024

/** Outro processo pegou o cursor (este demorou além do prazo): o que ele leu não vale. */
class PossePerdida extends Error {}

/** Grava os itens como chegaram. Repetido (mesmo id externo) é contado e não entra. */
async function guardarItens(d: Dependencias, tx: Tx, a: AlvoCaptura, cliente_id: string | null, itens: ItemBruto[]): Promise<{ novos: number; repetidos: number }> {
  let novos = 0
  const vistos = new Map(itens.map((i) => [i.id_externo, i]))
  const unicos = [...vistos.values()]
  for (let i = 0; i < unicos.length; i += 100) {
    const linhas = unicos.slice(i, i + 100).map((x) => {
      const conteudo = Buffer.from(x.conteudo as string)
      if (conteudo.length > MAX_ITEM_BYTES) throw new ErroConector('ESQUEMA_EXTERNO', `O item ${x.id_externo} passou do tamanho aceito.`)
      return { escritorio_id: a.escritorio_id, id: randomUUID(), conexao_id: a.conexao_id, capacidade: a.capacidade, alvo: a.alvo, cliente_id, id_externo: x.id_externo, tipo: x.tipo, conteudo_gz: gzipSync(conteudo), hash_sha256: createHash('sha256').update(conteudo).digest('hex'), metadados: tx.json((x.metadados ?? {}) as never), recebido_em: d.agora(), proxima_em: d.agora() }
    })
    const r = await tx`insert into conexao_item ${tx(linhas as never)} on conflict (escritorio_id, conexao_id, capacidade, alvo, id_externo) do nothing returning id`
    novos += r.length
  }
  return { novos, repetidos: itens.length - novos }
}

/** Uma rodada de captura de um cursor. Pega a posse, lê páginas, grava item e cursor juntos, solta. */
export async function executarCaptura(d: Dependencias, a: AlvoCaptura, o: { pedido_por?: string } = {}): Promise<ResultadoCaptura> {
  const vazio = { paginas: 0, novos: 0, repetidos: 0, proxima_em: null }
  const execucao_id = randomUUID()
  const inicio = Date.now()
  const posse = await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
    const [k] = await tx`select * from conexao_cursor where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo} for update skip locked`
    if (!k) return null
    const agora = d.agora()
    if (k.em_execucao_ate && k.em_execucao_ate > agora) return null
    if (k.situacao === 'pausado') return { parada: 'pausada' as const, proxima_em: null, codigo: k.motivo === 'credencial' ? 'CREDENCIAL' : 'CONEXAO_INATIVA', mensagem: k.motivo === 'credencial' ? 'A captura está parada: falta um certificado ativo.' : 'A captura deste cliente está desligada.' }
    // O órgão pediu para esperar: nem o pedido da pessoa passa por cima (consultar antes zera a contagem dele).
    if (k.nao_antes_de && k.nao_antes_de > agora) {
      await tx`update conexao_cursor set proxima_em = nao_antes_de where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
      return { parada: 'esperando' as const, proxima_em: k.nao_antes_de as Date, codigo: 'LIMITE_EXTERNO', mensagem: (k.ultima_falha_texto as string | null) ?? 'O órgão pediu para esperar antes da próxima consulta.' }
    }
    const [conexao] = await tx`select * from conexao where id = ${a.conexao_id}`
    if (!conexao || (conexao.situacao !== 'ativa' && conexao.situacao !== 'erro_fornecedor')) return { parada: 'pausada' as const, proxima_em: null, codigo: 'CONEXAO_INATIVA', mensagem: 'A conexão não está ativa.' }
    const { def, cap } = acharCapacidade(d, conexao.conector_id, a.capacidade)
    if (cap.tipo !== 'captura') throw new ErroConector('CONECTOR_DESCONHECIDO', `${a.capacidade} não é captura.`)
    await tx`update conexao_cursor set execucao_id = ${execucao_id}, em_execucao_ate = ${mais(agora, prazo(cap))} where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
    await tx`
      insert into conexao_execucao (escritorio_id, id, criado_em, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, situacao, tentativas, pedido_por)
      values (${a.escritorio_id}, ${execucao_id}, ${agora}, ${a.conexao_id}, ${def.id}, ${cap.nome}, 'captura', ${def.versao_adaptador}, ${k.cliente_id}, 'em_andamento', ${Number(k.tentativas) + 1}, ${o.pedido_por ?? 'Agenda'})`
    return { k: k as Linha, conexao: conexao as Linha, def, cap }
  })
  if (!posse) return { ...vazio, situacao: 'ocupada' }
  if ('parada' in posse) return { ...vazio, situacao: posse.parada!, proxima_em: posse.proxima_em ?? null, codigo: posse.codigo, mensagem: posse.mensagem }

  const { k, conexao, def, cap } = posse
  const onde = (tx: Tx) => tx`conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo} and execucao_id = ${execucao_id}`
  let cursor = k.cursor as Record<string, unknown>
  const r = { paginas: 0, novos: 0, repetidos: 0 }
  let custoTotal = 0
  let aviso: { codigo: string; texto: string } | null = null
  let cliente: Cliente | null = null
  try {
    let proxima_em: Date | null = null
    let continua: Date | null = null
    const max = cap.max_paginas ?? 20
    for (;;) {
      const preparo = await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
        cliente = await lerCliente(tx, k.cliente_id)
        const credencial = await escolherCredencial(d, tx, def, cap, conexao, cliente?.id ?? null)
        let custo: number
        try {
          custo = await reservarCusto(d, tx, def, cap, conexao, cliente?.id ?? null, false)
        } catch (e) {
          // O aviso do teto grava; o erro sobe depois.
          if (e instanceof ErroConector && e.codigo === 'TETO_CUSTO') return { recusa: e }
          throw e
        }
        await consumirRitmo(d, tx, def, cap, conexao, cliente)
        return { credencial, custo }
      })
      if ('recusa' in preparo) throw preparo.recusa
      let pagina: PaginaCaptura
      try {
        pagina = await cap.buscar(cursor, contexto(d, { def, cap, conexao, execucao_id, cliente, credencial: preparo.credencial!, tempo_ms: cap.tempo_ms ?? 60_000 }))
      } catch (e) {
        const erro = traduzirErro(e)
        // A fonte atendeu e não há o que trazer: é uma página vazia, com o cursor onde estava.
        if (!RESPOSTAS_DE_NEGOCIO.has(erro.codigo)) {
          if (preparo.custo && !cobrado(erro)) await comEscritorio(d.sql, a.escritorio_id, async (tx) => void (await devolverCusto(d, tx, def, conexao, k.cliente_id, preparo.custo)))
          else custoTotal += preparo.custo
          throw erro
        }
        pagina = { itens: [], cursor: erro.cursor ?? cursor, ha_mais: false, proxima_em: erro.tentar_de_novo_em, aviso: { codigo: erro.codigo, texto: erro.message } }
      }
      custoTotal += preparo.custo
      const g = await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
        const [meu] = await tx`select 1 from conexao_cursor where ${onde(tx)} for update`
        if (!meu) throw new PossePerdida()
        const g = await guardarItens(d, tx, a, k.cliente_id, pagina.itens)
        await tx`update conexao_cursor set cursor = ${tx.json(pagina.cursor as never)}, itens_total = itens_total + ${g.novos}, em_execucao_ate = ${mais(d.agora(), prazo(cap))} where ${onde(tx)}`
        if (g.novos) await d.enfileirar(tx, FILAS_CONECTORES.processar, a, { singleton: chaveDe(a) })
        return g
      })
      cursor = pagina.cursor
      r.paginas++
      r.novos += g.novos
      r.repetidos += g.repetidos
      if (pagina.aviso) aviso = pagina.aviso
      proxima_em = pagina.proxima_em ?? null
      if (!pagina.ha_mais) break
      // Teto por rodada: solta o worker e continua já na próxima.
      if (r.paginas >= max) {
        continua = mais(d.agora(), 60)
        break
      }
    }
    const em = proxima_em ?? continua ?? mais(d.agora(), cap.frequencia_segundos)
    await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
      const [meu] = await tx`
        update conexao_cursor set execucao_id = null, em_execucao_ate = null, tentativas = 0, situacao = 'ativo', motivo = null, ultimo_sucesso_em = ${d.agora()}, ultima_falha_codigo = null, ultima_falha_texto = null, proxima_em = ${em}, nao_antes_de = ${proxima_em}
        where ${onde(tx)} and situacao <> 'pausado' returning 1`
      // Pausado no meio da rodada: solta, sem religar.
      if (!meu) await tx`update conexao_cursor set execucao_id = null, em_execucao_ate = null where ${onde(tx)}`
      await tx`update conexao_execucao set situacao = 'ok', paginas = ${r.paginas}, itens_novos = ${r.novos}, itens_repetidos = ${r.repetidos}, custo_centavos = ${custoTotal}, tabela_ref = ${cap.custo?.tabela_ref ?? null}, codigo_externo = ${aviso?.codigo ?? null}, motivo = ${aviso?.texto ?? null}, duracao_ms = ${Date.now() - inicio}, terminado_em = ${d.agora()} where id = ${execucao_id}`
      await anotarSucesso(d, tx, def, conexao)
    })
    return { ...r, situacao: 'ok', proxima_em: em, ...(aviso ? { codigo: aviso.codigo, mensagem: aviso.texto } : {}) }
  } catch (e) {
    if (e instanceof PossePerdida) {
      await comEscritorio(d.sql, a.escritorio_id, (tx) => tx`update conexao_execucao set situacao = 'falhou', erro_codigo = 'INDISPONIVEL', erro_texto = 'A rodada passou do prazo e outra assumiu.', terminado_em = ${d.agora()} where id = ${execucao_id}`)
      return { ...r, situacao: 'ocupada', proxima_em: null }
    }
    const erro = traduzirErro(e)
    d.registrar({ conector: def.id, capacidade: cap.nome, codigo: erro.codigo, externo: erro.codigo_externo, nome: e instanceof Error ? e.name : typeof e })
    return falharCaptura(d, a, { def, cap, conexao, cliente, execucao_id, tentativas: Number(k.tentativas), erro, r, custoTotal, inicio })
  }
}

async function falharCaptura(d: Dependencias, a: AlvoCaptura, x: { def: DefinicaoConector; cap: Captura; conexao: Linha; cliente: Cliente | null; execucao_id: string; tentativas: number; erro: ErroConector; r: { paginas: number; novos: number; repetidos: number }; custoTotal: number; inicio: number }): Promise<ResultadoCaptura> {
  const { erro, def, conexao } = x
  const agora = d.agora()
  let situacao: ResultadoCaptura['situacao']
  let cursor: 'ativo' | 'pausado' | 'morta' = 'ativo'
  let tentativas = x.tentativas + 1
  let proxima_em: Date | null
  if (erro.codigo === 'LIMITE_EXTERNO' || erro.codigo === 'TETO_CUSTO') {
    situacao = 'esperando'
    tentativas = x.tentativas
    proxima_em = erro.tentar_de_novo_em ?? mais(agora, erro.codigo === 'TETO_CUSTO' ? 6 * 3600 : 3600)
  } else if (erro.codigo === 'CREDENCIAL') {
    // Só este cliente para. Os outros seguem.
    situacao = 'pausada'
    cursor = 'pausado'
    proxima_em = null
  } else {
    const espera = erro.codigo === 'INDISPONIVEL' ? ESPERAS_SEGUNDOS[x.tentativas] : undefined
    situacao = espera ? 'falhou' : 'morta'
    if (!espera) cursor = 'morta'
    // Fila morta de captura ainda sonda uma vez por dia: parar de vez faria a SEFAZ interromper o NSU.
    proxima_em = mais(agora, espera ?? 24 * 3600)
  }
  await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
    const [antes] = await tx`select situacao, motivo from conexao_cursor where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo} and execucao_id = ${x.execucao_id} for update`
    if (antes) {
      const manter = antes.situacao === 'pausado'
      await tx`
        update conexao_cursor set execucao_id = null, em_execucao_ate = null, tentativas = ${tentativas}, situacao = ${manter ? 'pausado' : cursor}, motivo = ${manter ? antes.motivo : cursor === 'pausado' ? 'credencial' : null},
          proxima_em = coalesce(${proxima_em}, proxima_em), nao_antes_de = ${erro.codigo === 'LIMITE_EXTERNO' ? proxima_em : null}, ultima_falha_codigo = ${erro.codigo}, ultima_falha_texto = ${erro.message}, cursor = coalesce(${erro.cursor ? tx.json(erro.cursor as never) : null}::jsonb, cursor)
        where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
    }
    await tx`
      update conexao_execucao set situacao = ${situacao === 'esperando' && x.r.paginas > 0 ? 'ok' : 'falhou'}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo}, paginas = ${x.r.paginas},
        itens_novos = ${x.r.novos}, itens_repetidos = ${x.r.repetidos}, custo_centavos = ${x.custoTotal}, duracao_ms = ${Date.now() - x.inicio}, terminado_em = ${agora} where id = ${x.execucao_id}`
    if (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'ESQUEMA_EXTERNO') await anotarFalha(d, tx, def, conexao, erro)
    if (antes && antes.situacao !== 'morta' && cursor === 'morta') await avisarFilaMorta(d, tx, def, conexao, { chave: `${a.conexao_id}:${a.capacidade}:${a.alvo}:${agora.toISOString().slice(0, 10)}`, oque: `a captura${x.cliente ? ` de ${x.cliente.nome}` : ''}`, erro: erro.message, cliente_id: x.cliente?.id ?? null })
    if (antes && antes.situacao !== 'pausado' && cursor === 'pausado') {
      await d.eventos.gravar(tx, ctxSistema(a.escritorio_id, 'Conectores'), { nome: 'conector.pausar', ferramenta: 'conector.pausar', nivel: 'executar', resultado: 'ok', texto: `${def.nome} parou${x.cliente ? ` para ${x.cliente.nome}` : ''}: ${erro.message}`, cliente_id: x.cliente?.id ?? null, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, capacidade: a.capacidade, codigo: erro.codigo, codigo_externo: erro.codigo_externo } })
      await avisar(tx, { chave: `captura-parada:${a.conexao_id}:${a.alvo}:${agora.toISOString().slice(0, 10)}`, prioridade: 'alta', categoria: 'conectores', cliente_id: x.cliente?.id ?? null, setor_id: null, titulo: `Captura parada${x.cliente ? `: ${x.cliente.nome}` : `: ${def.nome}`}`, corpo: `${erro.message} Volta sozinha quando chegar uma credencial válida.` })
    }
  })
  return { ...x.r, situacao, proxima_em, codigo: erro.codigo, mensagem: erro.message }
}

/** Prazo da posse: o tempo de uma página, com folga. Renovado a cada página. */
const prazo = (cap: Captura) => (cap.tempo_ms ?? 60_000) / 1000 + 60
export const chaveDe = (a: AlvoCaptura) => [a.escritorio_id, a.conexao_id, a.capacidade, a.alvo].join(':')

/* ---------- Processamento ---------- */

export interface ResultadoLote {
  processados: number
  novos: number
  duplicados: number
  ignorados: number
  falhas: number
  mortas: number
  /** Ficou item para outra volta. */
  resta: boolean
}

/**
 * Transforma o bruto em dado, na ordem de chegada. Cada item num ponto de retorno: um que falha não
 * leva os outros. Item, dado e evento gravam na mesma transação; pode rodar de novo sem duplicar.
 */
export async function processarPendentes(d: Dependencias, a: AlvoCaptura, o: { limite?: number } = {}): Promise<ResultadoLote> {
  const limite = Math.min(o.limite ?? 50, 200)
  return comEscritorio(d.sql, a.escritorio_id, async (tx) => {
    const res: ResultadoLote = { processados: 0, novos: 0, duplicados: 0, ignorados: 0, falhas: 0, mortas: 0, resta: false }
    const [conexao] = await tx`select * from conexao where id = ${a.conexao_id}`
    if (!conexao) return res
    const { def, cap } = acharCapacidade(d, conexao.conector_id, a.capacidade)
    if (cap.tipo !== 'captura') return res
    const linhas = await tx`
      select * from conexao_item where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo} and situacao = 'recebido' and proxima_em <= ${d.agora()}
      order by ordem limit ${limite + 1} for update skip locked`
    res.resta = linhas.length > limite
    const cliente_id = (linhas[0]?.cliente_id as string | null | undefined) ?? null
    const doLote = (t: Tx) =>
      facilidades(d, t, { escritorio_id: a.escritorio_id, def, cliente_id, pedir: (p) => pedirNaFila(d, t, { escritorio_id: a.escritorio_id, conexao_id: a.conexao_id, conector: def.id, capacidade: p.capacidade, entrada: p.entrada, cliente_id: p.cliente_id === undefined ? cliente_id : p.cliente_id, depois: p.depois }) })
    const feitos: (ResultadoProcessamento & { item: ItemGuardado })[] = []
    for (const l of linhas.slice(0, limite)) {
      const item: ItemGuardado = { id: l.id, escritorio_id: l.escritorio_id, conexao_id: l.conexao_id, cliente_id: l.cliente_id, id_externo: l.id_externo, tipo: l.tipo, metadados: l.metadados, conteudo: gunzipSync(l.conteudo_gz, { maxOutputLength: MAX_ITEM_BYTES }), recebido_em: l.recebido_em }
      try {
        const r = await (tx as unknown as { savepoint: <T>(f: (t: Tx) => Promise<T>) => Promise<T> }).savepoint((t) => cap.processar(item, doLote(t)))
        await tx`update conexao_item set situacao = ${r.situacao === 'novo' ? 'processado' : r.situacao}, ref = ${r.ref ?? null}, processado_em = ${d.agora()}, erro_codigo = null, erro_texto = null, tentativas = tentativas + 1 where id = ${l.id}`
        res.processados++
        res[r.situacao === 'novo' ? 'novos' : r.situacao === 'duplicado' ? 'duplicados' : 'ignorados']++
        feitos.push({ ...r, item })
      } catch (e) {
        res.falhas++
        // Conteúdo fora do esquema não melhora esperando: vai direto à fila morta. O resto tenta de novo.
        const erro = e instanceof ErroConector ? e : traduzirErro(e)
        const espera = erro.codigo === 'ESQUEMA_EXTERNO' ? undefined : ESPERAS_SEGUNDOS[l.tentativas]
        d.registrar({ conector: def.id, capacidade: cap.nome, etapa: 'processar', codigo: erro.codigo, nome: e instanceof Error ? e.name : typeof e })
        await tx`update conexao_item set situacao = ${espera ? 'recebido' : 'morta'}, tentativas = tentativas + 1, proxima_em = ${mais(d.agora(), espera ?? 0)}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message} where id = ${l.id}`
        if (!espera) {
          res.mortas++
          await avisarFilaMorta(d, tx, def, conexao, { chave: `${a.conexao_id}:${a.alvo}:itens:${d.agora().toISOString().slice(0, 10)}`, oque: 'a leitura de um documento', erro: erro.message, cliente_id: l.cliente_id })
        }
      }
    }
    if (feitos.length && cap.aoConcluirLote) await cap.aoConcluirLote({ cliente_id, resultados: feitos }, doLote(tx))
    if (res.resta) await d.enfileirar(tx, FILAS_CONECTORES.processar, a, { singleton: chaveDe(a) })
    return res
  })
}

/* ---------- Webhook ---------- */

export type RespostaWebhook = { status: 200 | 401 | 404; novos: number }

/** O que chega empurrado pelo fornecedor entra na MESMA fila, com a mesma deduplicação. */
export async function receberWebhook(d: Dependencias, conector: string, chave: string, p: PedidoWebhook): Promise<RespostaWebhook> {
  const def = d.conectores.get(conector)
  if (!def?.webhook || !/^[A-Za-z0-9_-]{16,80}$/.test(chave)) return { status: 404, novos: 0 }
  const [onde] = await d.sql.begin(async (tx) => {
    await tx`select set_config('role', 'api_executor', true)`
    return tx`select escritorio_id, conexao_id from heild_interno.conexao_do_webhook(${conector}, ${chave})`
  })
  if (!onde) return { status: 404, novos: 0 }
  const escritorio_id = onde.escritorio_id as string
  const conexao_id = onde.conexao_id as string
  const w = def.webhook
  const cap = def.capacidades[w.capacidade] as Captura
  const conexao = await comEscritorio(d.sql, escritorio_id, async (tx) => (await tx`select * from conexao where id = ${conexao_id}`)[0]!)
  let confere = false
  try {
    confere = await w.verificar(p, {
      hmac: async (o) => {
        const credencial = await comEscritorio(d.sql, escritorio_id, (tx) => escolherCredencial(d, tx, def, { ...cap, credencial: cap.credencial ?? def.credenciais_aceitas }, conexao, null))
        if (!credencial) return false
        const r = await d.cofre.usar({ escritorio_id, credencial_id: credencial.id, conector: def.id, capacidade: w.capacidade, servico: cap.servico, cliente_id: null, uso: { tipo: 'verificar_hmac', ...o } })
        return (r as { confere: boolean }).confere
      },
    })
  } catch (e) {
    d.registrar({ conector: def.id, etapa: 'webhook', codigo: traduzirErro(e).codigo })
  }
  if (!confere) return { status: 401, novos: 0 }
  const porCliente = new Map<string, ItemBruto[]>()
  for (const { cliente_id, ...i } of w.extrair(p)) porCliente.set(cliente_id ?? '', [...(porCliente.get(cliente_id ?? '') ?? []), i])
  const novos = await comEscritorio(d.sql, escritorio_id, async (tx) => {
    let n = 0
    for (const [alvo, itens] of porCliente) {
      const a = { escritorio_id, conexao_id, capacidade: w.capacidade, alvo }
      const g = await guardarItens(d, tx, a, alvo || null, itens)
      n += g.novos
      if (g.novos) await d.enfileirar(tx, FILAS_CONECTORES.processar, a, { singleton: chaveDe(a) })
    }
    return n
  })
  return { status: 200, novos }
}
