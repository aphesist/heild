import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { avisar, emDia } from '@heild/cofre'
import { papelDe, type Tx } from '@heild/processos'
import { acharCapacidade, comEscritorio, confirmarCredencial, contexto, ctxSistema, ESPERAS_SEGUNDOS, escolherCredencial, facilidades, FILAS_CONECTORES, lerCliente, mais, mesDe, traduzirErro, type Dependencias, type Linha } from './base.ts'
import { ErroConector, RESPOSTAS_DE_NEGOCIO, type Captura, type Cliente, type DefinicaoConector, type ItemBruto, type ItemGuardado, type PaginaCaptura, type PedidoWebhook, type ResultadoProcessamento } from './contrato.ts'
import { pedirNaFila } from './chamada.ts'
import { impedimentoDe, FRASE_IMPEDIMENTO, pedirResposta } from './inicio.ts'
import { abrirLacuna } from './lacuna.ts'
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
export async function guardarItens(d: Dependencias, tx: Tx, a: AlvoCaptura, cliente_id: string | null, itens: ItemBruto[]): Promise<{ novos: number; repetidos: number }> {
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
    if (emDia(k.em_execucao_ate, agora)) return null
    if (k.situacao === 'pausado') return { parada: 'pausada' as const, proxima_em: null, ...PARADA[k.motivo as keyof typeof PARADA] }
    // O órgão pediu para esperar: nem o pedido da pessoa passa por cima (consultar antes zera a contagem dele).
    if (emDia(k.nao_antes_de, agora)) {
      await tx`update conexao_cursor set proxima_em = nao_antes_de where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
      return { parada: 'esperando' as const, proxima_em: new Date(k.nao_antes_de), codigo: 'LIMITE_EXTERNO', mensagem: (k.ultima_falha_texto as string | null) ?? 'O órgão pediu para esperar antes da próxima consulta.' }
    }
    const [conexao] = await tx`select * from conexao where id = ${a.conexao_id}`
    if (!conexao || (conexao.situacao !== 'ativa' && conexao.situacao !== 'erro_fornecedor')) return { parada: 'pausada' as const, proxima_em: null, codigo: 'CONEXAO_INATIVA', mensagem: 'A conexão não está ativa.' }
    const { def, cap } = acharCapacidade(d, conexao.conector_id, a.capacidade)
    if (cap.tipo !== 'captura') throw new ErroConector('CONECTOR_DESCONHECIDO', `${a.capacidade} não é captura.`)
    // Última porta antes de falar com o órgão: formato não ensaiado ou fila dividida não passam, venham de onde vierem.
    const impedimento = await impedimentoDe(d, tx, def, cap, { cliente_id: k.cliente_id, convivencia: k.convivencia })
    if (impedimento) {
      await tx`update conexao_cursor set situacao = 'pausado', motivo = ${impedimento} where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
      if (impedimento === 'outro_sistema') await pedirResposta(tx, def, conexao, cap, k.cliente_id)
      return { parada: 'pausada' as const, proxima_em: null, ...PARADA[impedimento] }
    }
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
  /** Sobrou uma página pedida e não gravada (queda, prazo, posse perdida): a fila do órgão pode ter andado por nossa conta. */
  let em_voo = k.pagina_em_voo as boolean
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
        // Antes de pedir: se esta página se perder, a próxima rodada sabe que foi nossa.
        const [meu] = await tx`update conexao_cursor set pagina_em_voo = true where ${onde(tx)} returning 1`
        if (!meu) throw new PossePerdida()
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
        const [meu] = await tx`select ultima_consulta_em, cliente_id from conexao_cursor where ${onde(tx)} for update`
        if (!meu) throw new PossePerdida()
        const buraco = semConsulta(cap, meu.ultima_consulta_em, d.agora())
        if (buraco) await avisarBuraco(d, tx, def, conexao, a, meu.cliente_id, cliente, buraco)
        const g = await guardarItens(d, tx, a, k.cliente_id, pagina.itens)
        await tx`update conexao_cursor set cursor = ${tx.json(pagina.cursor as never)}, pagina_em_voo = false, bloqueios_seguidos = 0, primeira_consulta_em = coalesce(primeira_consulta_em, ${d.agora()}), ultima_consulta_em = ${d.agora()}, buracos = buracos || ${tx.json((buraco ? [buraco] : []) as never)}, itens_total = itens_total + ${g.novos}, em_execucao_ate = ${mais(d.agora(), prazo(cap))} where ${onde(tx)}`
        if (g.novos) await d.enfileirar(tx, FILAS_CONECTORES.processar, a, { singleton: chaveDe(a) })
        return g
      })
      cursor = pagina.cursor
      em_voo = false
      await confirmarCredencial(d, { escritorio_id: a.escritorio_id, conector: def.id, capacidade: cap.nome, credencial: preparo.credencial! })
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
    return falharCaptura(d, a, { def, cap, conexao, cliente, execucao_id, tentativas: Number(k.tentativas), erro, r, custoTotal, inicio, em_voo, convivencia: k.convivencia, bloqueios: Number(k.bloqueios_seguidos) })
  }
}

async function falharCaptura(d: Dependencias, a: AlvoCaptura, x: { def: DefinicaoConector; cap: Captura; conexao: Linha; cliente: Cliente | null; execucao_id: string; tentativas: number; erro: ErroConector; r: { paginas: number; novos: number; repetidos: number }; custoTotal: number; inicio: number; em_voo: boolean; convivencia: 'exclusiva' | 'compartilhada' | null; bloqueios: number }): Promise<ResultadoCaptura> {
  const { erro, def, conexao } = x
  const agora = d.agora()
  let situacao: ResultadoCaptura['situacao']
  let cursor: 'ativo' | 'pausado' | 'morta' = 'ativo'
  let tentativas = x.tentativas + 1
  let proxima_em: Date | null
  // A fila andou sem gravarmos. Se foi página nossa que se perdeu, ou se a pessoa já disse que divide a
  // fila, o trecho vira lacuna e a captura segue. Se não, há outro sistema: para e pergunta.
  const andou = erro.andou
  const seguir = Boolean(andou && (x.em_voo || !x.cap.fila_unica || x.convivencia === 'compartilhada'))
  // O bloqueio que não diz onde a fila está pode ser só pressa nossa: espera uma vez. No segundo seguido,
  // sem nenhuma consulta boa no meio, para e pergunta. Quem já disse que divide a fila é só avisado.
  const bloqueou = erro.codigo === 'LIMITE_EXTERNO' && !/^(RITMO|HTTP)/.test(erro.codigo_externo ?? 'RITMO')
  const bloqueios = x.bloqueios + (bloqueou ? 1 : 0)
  const insiste = bloqueou && !andou && Boolean(x.cap.fila_unica) && bloqueios >= 2
  const perguntar = (andou && !seguir) || (insiste && x.convivencia !== 'compartilhada')
  if (perguntar) {
    situacao = 'pausada'
    cursor = 'pausado'
    tentativas = x.tentativas
    proxima_em = null
  } else if (erro.codigo === 'LIMITE_EXTERNO' || erro.codigo === 'TETO_CUSTO') {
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
  const motivoNovo = perguntar ? 'outro_sistema' : 'credencial'
  const mensagem = motivoNovo === 'outro_sistema' ? (andou ? FRASE_IMPEDIMENTO.divide : FRASE_IMPEDIMENTO.bloqueio) : erro.message
  // O órgão respondeu: nada ficou no ar. Queda e resposta ilegível podem ter levado uma página.
  const no_ar = erro.codigo === 'INDISPONIVEL' || erro.codigo === 'ESQUEMA_EXTERNO'
  const espera_ate = erro.codigo === 'LIMITE_EXTERNO' ? (erro.tentar_de_novo_em ?? mais(agora, 3600)) : null
  await comEscritorio(d.sql, a.escritorio_id, async (tx) => {
    const [antes] = await tx`select situacao, motivo, cliente_id from conexao_cursor where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo} and execucao_id = ${x.execucao_id} for update`
    if (antes) {
      const manter = antes.situacao === 'pausado'
      await tx`
        update conexao_cursor set execucao_id = null, em_execucao_ate = null, tentativas = ${tentativas}, situacao = ${manter ? 'pausado' : cursor}, motivo = ${manter ? antes.motivo : cursor === 'pausado' ? motivoNovo : null},
          proxima_em = coalesce(${proxima_em}, proxima_em), nao_antes_de = ${espera_ate}, bloqueado_ate = ${bloqueou ? espera_ate : tx`bloqueado_ate`}, bloqueios_seguidos = ${bloqueios}, ultima_falha_codigo = ${erro.codigo}, ultima_falha_texto = ${mensagem}, pagina_em_voo = pagina_em_voo and ${no_ar},
          cursor = coalesce(${seguir ? tx.json(andou!.cursor as never) : null}::jsonb, cursor), cursor_do_orgao = ${andou && !seguir ? tx.json(andou as never) : null}
        where conexao_id = ${a.conexao_id} and capacidade = ${a.capacidade} and alvo = ${a.alvo}`
      if (seguir) await abrirLacuna(d, tx, { ...a, cliente_id: antes.cliente_id, def, de: andou!.de, ate: andou!.ate, motivo: x.em_voo ? 'pagina_perdida' : 'outro_sistema' })
    }
    await tx`
      update conexao_execucao set situacao = ${situacao === 'esperando' && x.r.paginas > 0 ? 'ok' : 'falhou'}, erro_codigo = ${erro.codigo}, erro_texto = ${erro.message}, codigo_externo = ${erro.codigo_externo}, paginas = ${x.r.paginas},
        itens_novos = ${x.r.novos}, itens_repetidos = ${x.r.repetidos}, custo_centavos = ${x.custoTotal}, duracao_ms = ${Date.now() - x.inicio}, terminado_em = ${agora} where id = ${x.execucao_id}`
    if (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'ESQUEMA_EXTERNO') await anotarFalha(d, tx, def, conexao, erro)
    if (antes && antes.situacao !== 'morta' && cursor === 'morta') await avisarFilaMorta(d, tx, def, conexao, { chave: `${a.conexao_id}:${a.capacidade}:${a.alvo}:${agora.toISOString().slice(0, 10)}`, oque: `a captura${x.cliente ? ` de ${x.cliente.nome}` : ''}`, erro: erro.message, cliente_id: x.cliente?.id ?? null })
    if (antes && insiste && !perguntar) await avisar(tx, { chave: `captura-bloqueada:${a.conexao_id}:${a.alvo}:${agora.toISOString().slice(0, 10)}`, prioridade: 'normal', categoria: 'conectores', cliente_id: x.cliente?.id ?? null, setor_id: null, titulo: `${def.nome}: o órgão está bloqueando as consultas${x.cliente ? ` de ${x.cliente.nome}` : ''}`, corpo: `${FRASE_IMPEDIMENTO.bloqueio} A Heild segue tentando a cada hora.` })
    if (antes && antes.situacao !== 'pausado' && cursor === 'pausado') {
      await d.eventos.gravar(tx, ctxSistema(a.escritorio_id, 'Conectores'), { nome: 'conector.pausar', ferramenta: 'conector.pausar', nivel: 'executar', resultado: 'ok', texto: `${def.nome} parou${x.cliente ? ` para ${x.cliente.nome}` : ''}: ${mensagem}`, cliente_id: x.cliente?.id ?? null, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, capacidade: a.capacidade, codigo: erro.codigo, codigo_externo: erro.codigo_externo } })
      await avisar(tx, { chave: `captura-parada:${a.conexao_id}:${a.alvo}:${agora.toISOString().slice(0, 10)}`, prioridade: 'alta', categoria: 'conectores', cliente_id: x.cliente?.id ?? null, setor_id: null, titulo: `Captura parada${x.cliente ? `: ${x.cliente.nome}` : `: ${def.nome}`}`, corpo: motivoNovo === 'outro_sistema' ? `${mensagem} Diga em Notas, Captura, como quer seguir. Nada foi pulado.` : `${mensagem} Volta sozinha quando chegar uma credencial válida.` })
    }
  })
  return { ...x.r, situacao, proxima_em, codigo: erro.codigo, mensagem }
}

export interface SemConsulta {
  de: string
  ate: string
}

/**
 * O que o órgão recebeu e já apagou sem que alguém consultasse: entre a última consulta e o começo da
 * guarda dele. Vale para a captura que voltou e, agora mesmo, para a que segue parada.
 */
export function semConsulta(cap: Pick<Captura, 'guarda_dias'>, ultima: unknown, agora: Date): SemConsulta | null {
  if (!cap.guarda_dias || !ultima) return null
  const de = new Date(ultima as string)
  const ate = new Date(agora.getTime() - cap.guarda_dias * 86_400_000)
  return de < ate ? { de: de.toISOString(), ate: ate.toISOString() } : null
}

/** Os meses que um trecho sem consulta toca, no fuso de Brasília. */
export function mesesDe(b: SemConsulta): string[] {
  const [fim, meses] = [mesDe(new Date(b.ate)), [mesDe(new Date(b.de))]]
  while (meses.at(-1)! < fim) {
    const [ano, mes] = meses.at(-1)!.split('-').map(Number) as [number, number]
    meses.push(mes === 12 ? `${ano + 1}-01` : `${ano}-${String(mes + 1).padStart(2, '0')}`)
  }
  return meses
}

async function avisarBuraco(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha, a: AlvoCaptura, cliente_id: string | null, cliente: Cliente | null, b: SemConsulta) {
  const meses = mesesDe(b).map((m) => m.split('-').reverse().join('/'))
  const texto = `${def.nome}: ficou sem consultar por mais tempo do que o órgão guarda. Podem faltar documentos de ${meses.join(', ')}`
  await d.eventos.gravar(tx, ctxSistema(a.escritorio_id, 'Conectores'), { nome: 'conector.sem_consulta', ferramenta: 'conector.sem_consulta', nivel: 'executar', resultado: 'ok', texto, cliente_id, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, capacidade: a.capacidade, de: b.de, ate: b.ate } })
  await avisar(tx, { chave: `sem-consulta:${a.conexao_id}:${a.capacidade}:${a.alvo}:${b.de}`, prioridade: 'alta', categoria: 'conectores', cliente_id, setor_id: null, titulo: `Podem faltar notas${cliente ? `: ${cliente.nome}` : ''}`, corpo: `${texto}. Peça os XML desses meses ao cliente e confira.` })
}

const PARADA = {
  credencial: { codigo: 'CREDENCIAL', mensagem: 'A captura está parada: falta um certificado ativo.' },
  escritorio: { codigo: 'CONEXAO_INATIVA', mensagem: 'A captura deste cliente está desligada.' },
  outro_sistema: { codigo: 'CONEXAO_INATIVA', mensagem: FRASE_IMPEDIMENTO.outro_sistema },
  ensaio: { codigo: 'AGUARDANDO_ENSAIO', mensagem: FRASE_IMPEDIMENTO.ensaio },
} as const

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

const JANELA_WEBHOOK_MS = 5 * 60_000
export type RespostaWebhook = { status: 200 | 401 | 404; novos: number }

/** O que chega empurrado pelo fornecedor entra na MESMA fila, com a mesma deduplicação. */
export async function receberWebhook(d: Dependencias, conector: string, chave: string, p: PedidoWebhook): Promise<RespostaWebhook> {
  const def = d.conectores.get(conector)
  if (!def?.webhook || !/^[A-Za-z0-9_-]{16,80}$/.test(chave)) return { status: 404, novos: 0 }
  const [onde] = await d.sql.begin(async (tx) => {
    await tx`select set_config('role', ${papelDe(d.sql)}, true)`
    return tx`select escritorio_id, conexao_id from heild_interno.conexao_do_webhook(${conector}, ${chave})`
  })
  if (!onde) return { status: 404, novos: 0 }
  const escritorio_id = onde.escritorio_id as string
  const conexao_id = onde.conexao_id as string
  const w = def.webhook
  const cap = def.capacidades[w.capacidade] as Captura
  const conexao = await comEscritorio(d.sql, escritorio_id, async (tx) => (await tx`select * from conexao where id = ${conexao_id}`)[0]!)
  // Aviso com a hora assinada: velho ou adiantado demais é cópia, e nem chega ao cofre.
  if (w.assinado_em) {
    const em = w.assinado_em(p)
    if (!em || !(Math.abs(p.recebido_em.getTime() - em.getTime()) <= JANELA_WEBHOOK_MS)) return { status: 401, novos: 0 }
  }
  let confere = false
  try {
    confere = await w.verificar(p, {
      hmac: async (o) => {
        const credencial = await comEscritorio(d.sql, escritorio_id, (tx) => escolherCredencial(d, tx, def, { ...cap, credencial: cap.credencial ?? def.credenciais_aceitas }, conexao, null))
        if (!credencial) return false
        const r = await d.cofre.usar({ escritorio_id, credencial_id: credencial.id, conexao_id, conector: def.id, capacidade: w.capacidade, cliente_id: null, uso: { tipo: 'verificar_hmac', ...o } })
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
