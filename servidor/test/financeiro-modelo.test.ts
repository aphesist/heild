import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, type Processos } from '@heild/processos'
import { agora, andarRegua, cobrarAvisos, definirRelogio, emitir, emReais, extensaoFinanceiro, hashDeSegredo, portaLocal, processarAviso, provedores, type Base } from '@heild/financeiro'
import { AsaasSimulado } from '../../pacotes/financeiro/testes/simuladores.ts'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { cartoesDoSistema } from '../src/cartoes-do-sistema.ts'
import { definirRelogioDosCartoes } from '../src/executor/relogio.ts'
import { LIMITES } from '../src/limites.ts'
import { entrar, ferramenta, type Chamada } from './ajuda.ts'

/**
 * Teste por modelo do dinheiro que entra. O modelo é a verdade mínima: os movimentos reais (o boleto
 * pago no provedor, o crédito direto no banco, a devolução de cada um) e o que o sistema já soube de
 * cada um. O sorteio, com semente fixa, conta essa verdade ao sistema em ordens e atrasos diferentes,
 * com origens e respostas certas e erradas, e depois de cada passo confere:
 *   I1 o caixa de cada mês é a soma dos movimentos reais conhecidos, menos as devoluções feitas nele;
 *   I2 cobrança coberta por pagamentos de pé não reabre nem recebe régua;
 *   I3 o crédito do cliente é o que o razão diz que ele pagou a mais, nunca negativo, e sempre se abate ou se devolve;
 *   I4 com dúvida aberta não sai aviso formal, 2ª via, acordo nem perda;
 *   I5 o que está em dúvida fica fora do caixa e à vista no fechamento.
 * Quando a pessoa declara ou responde errado, o caixa pode divergir: aí se exige que o sistema avise ou pergunte.
 *
 * Metade dos roteiros vira o mês no meio: o que se faz depois cai em dezembro. Os roteiros de `FIXOS` já acharam
 * defeito, e correm sempre, com o sorteio de quando foram achados.
 *
 * Repetir uma falha: `HEILD_MODELO_SEMENTE=<semente> HEILD_MODELO_ROTEIRO=<n> npx vitest run test/financeiro-modelo.test.ts`.
 */
const SEMENTE = Number(process.env.HEILD_MODELO_SEMENTE ?? 20261223)
const ROTEIROS = Number(process.env.HEILD_MODELO_ROTEIROS ?? 100)
/** Um teste por parte: um tempo estourado mostra onde, e nenhum chega perto do teto. */
const PARTES = 4
const FIXOS: [semente: number, roteiro: number][] = [[20261217, 185], [20261586, 42], [20262200, 49], [20262776, 141]]
/** Os da marca: a baixa que saía da cobrança renegociada, a que voltava pela metade, a sobra usada acima do que o provedor avisou, e o que já tinha voltado inteiro. */
const FIXOS_DA_MARCA: [semente: number, roteiro: number][] = [[80, 16], [80, 60], [83, 145], [88, 41]]
const SO = process.env.HEILD_MODELO_ROTEIRO ? Number(process.env.HEILD_MODELO_ROTEIRO) : null

const ESC = 'esc-andrade'
const HOJE = '2026-11-23T15:00:00Z'
const DEZEMBRO = '2026-12-02T15:00:00Z'
let relogio = HOJE
let nAviso = 0
const VENCIDA = '2026-12-15T15:00:00Z'
const TARIFA = 199
const adm = sqlAdmin()
const SEGREDO = 'segredo-do-modelo'
const asaas = new AsaasSimulado()
let dono: Processos
let trabalhador: Processos
let p: Processos
let app: FastifyInstance
let base: Base
let fernanda: string
let fabia: string
let caminho: string
let inicio: Date

/** mulberry32: pequeno, e igual em qualquer máquina. */
const sorteio = (semente: number) => {
  let a = semente >>> 0
  const n = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { chance: (x: number) => n() < x, um: <T>(xs: readonly T[]): T => xs[Math.floor(n() * xs.length)]! }
}
const f = (t: string, nome: string, e: Record<string, unknown>) => ferramenta(app, t, nome, e)
const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
const ok = (r: Chamada) => {
  if (r.status !== 200) throw new Error(`${r.status}: ${mensagem(r)}`)
  return r.corpo.dados
}
/** Faz e, se virar cartão, outra pessoa aprova. */
async function comAprovacao(nome: string, e: Record<string, unknown>, quem = fabia): Promise<Chamada> {
  const r = await f(quem, nome, e)
  return r.status === 202 ? f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }) : r
}
const em = async <T>(quando: string, fazer: () => Promise<T>): Promise<T> => {
  definirRelogio(() => new Date(quando))
  try {
    return await fazer()
  } finally {
    definirRelogio(() => new Date(relogio))
  }
}
/** Um CNPJ válido por roteiro: o provedor confere os dígitos. */
const cnpj = (n: number) => {
  let d = `${String(20_000_000 + n)}0001`
  for (const pesos of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const r = pesos.reduce((s, x, i) => s + x * Number(d[i]), 0) % 11
    d += r < 2 ? 0 : 11 - r
  }
  return d
}
const centavos = (v: unknown) => Math.round(Number(v) * 100)
type Meses = { '2026-11': number; '2026-12': number }
const mesDeAgora = () => relogio.slice(0, 7) as keyof Meses
const caixa = async (): Promise<Meses> => {
  const [r] = await adm`select financeiro_resultado(${ESC}, '2026-11') as a, financeiro_resultado(${ESC}, '2026-12') as b`
  return { '2026-11': r!.a.recebido_centavos, '2026-12': r!.b.recebido_centavos }
}

beforeAll(async () => {
  LIMITES.equipe.porMinuto = 1_000_000
  // O cliente entra em cada roteiro que contesta: numa máquina folgada, passa de 30 por minuto.
  LIMITES.login.porMinuto = 1_000_000
  inicio = (await adm`select now() as t`)[0]!.t as Date
  definirRelogio(() => new Date(HOJE))
  definirRelogioDosCartoes(agora)
  dono = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), extensoes: [extensaoFinanceiro()] })
  // O worker como fica no ar: com o login dele, que não é dono de nada.
  trabalhador = await criarProcessos({ url: config.pgWorker, modo: 'worker', publicado: true, fornecedor: new FornecedorDemonstracao() })
  p = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, processos: p, relogios: false })
  base = { sql: trabalhador.sql, boss: trabalhador.boss, eventos: trabalhador.eventos, conectores: portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => asaas.http(r) }), notas: null, cartoes: cartoesDoSistema('Financeiro') }
  fernanda = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${fernanda}` } })
  await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-fabia', 'p-fabia', 'Fábia Lima', 'gestor', 'fabia@teste.invalid', 'ativo') on conflict do nothing`
  await adm`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) select ${ESC}, 'u-fabia', id, 'gestao', '2026-01-01' from setor where escritorio_id = ${ESC} and codigo = 'financeiro_escritorio'`
  fabia = await entrar(app, { escritorio_id: ESC, usuario_id: 'u-fabia' })
  ok(await f(fernanda, 'conexao_cobranca.configurar', { provedor: 'asaas', nome: 'Asaas do modelo', ambiente: 'teste', situacao: 'ativa', conexao_ref: 'cx-m', webhook_segredo_hash: hashDeSegredo(SEGREDO) }))
  caminho = ok(await f(fernanda, 'conexao_cobranca.listar', {}))[0].webhook_caminho
  ok(await f(fernanda, 'financeiro.configurar', { aprovar_regua: true, motivo: 'Régua conferida' }))
  // Só os clientes do modelo andam na régua.
  await adm`update cobranca set regua_pausada_ate = '2027-12-31' where escritorio_id = ${ESC}`
})
afterAll(async () => {
  definirRelogio()
  definirRelogioDosCartoes()
  const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${fernanda}` } })
  await adm`delete from cliente where escritorio_id = ${ESC} and id like 'cli-modelo-%'`
  await adm`delete from vinculo_setor where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
  await adm`delete from usuario where escritorio_id = ${ESC} and id = 'u-fabia'`
  // Os jobs daqui não têm worker: sem isto, o despachante do próximo arquivo começa atrasado.
  await adm`delete from pgboss.job where state = 'created' and created_on >= ${inicio} and (name = 'evento.despachar' or name like 'financeiro.%')`
  await app.close()
  await desligarProcessos(p)
  await trabalhador.parar()
  await dono.parar()
  expect(r.statusCode).toBe(200)
})

/** O que o sistema já soube de um movimento, e por onde. */
interface Movimento {
  valor: number
  dia: string
  baixa: { id: string; origem: 'provedor' | 'fora'; valor: number } | null
  aviso: boolean
  /** Conciliado, pelo valor que o banco mostrou; a linha importada e ainda solta fica em `linha`. */
  extrato: number | null
  linha: string | null
  devolvido: boolean
  /** O que sobrou dele e já voltou ao cliente, sozinho. */
  em_parte: number
  /** O que saiu, no mês em que saiu. A do provedor espera a resposta, se o pagamento está em dúvida. */
  saidas: { valor: number; mes: keyof Meses; provedor?: boolean }[]
  /** Devolvido pelo provedor (também). */
  estornado?: boolean
}
type Erro = 'origem_do_direto' | 'origem_do_boleto' | 'resposta_do_extrato' | 'resposta_da_duvida' | 'linha_trocada' | 'cruzado'

async function roteiro(semente: number, n: number, trilha: string[]) {
  const fixo = FIXOS.some(([x, y]) => x === semente && y === n)
  const s = sorteio(semente * 1000 + n)
  // Sorteio à parte: o que veio depois não muda os roteiros fixos.
  const outro = sorteio(semente * 1000 + n + 500_000_000)
  const marca = `${fixo ? 'Zy' : 'Zx'}${String(n).padStart(4, '0')}`
  const nome = `${marca} Modelo`
  const cliente = `cli-modelo-${marca}`
  relogio = HOJE
  definirRelogio(() => new Date(relogio))
  await adm`insert into cliente select (jsonb_populate_record(c, ${adm.json({ id: cliente, codigo: `MOD-${marca}`, nome, documento: cnpj(fixo ? 50_000 + n : n) })})).* from cliente c where escritorio_id = ${ESC} and id = 'c2'`
  const V = 100_000 + n * 10
  const cobrar = async (valor: number) => {
    const r = ok(await comAprovacao('cobranca.criar', { cliente_id: cliente, competencia: '2026-11', vencimento: '2026-12-10', meio: 'boleto', linhas: [{ descricao: `Serviço ${n} de ${valor}`, valor_centavos: valor }] })).executado
    const [e] = await adm`select id, chave from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${r.id}`
    await emitir(base, { escritorio_id: ESC, emissao_id: e!.id })
    return { id: r.id as string, chave: e!.chave as string, valor }
  }
  const c = await cobrar(V)
  const segunda = await cobrar(30_000 + n)
  const caixaAntes = await caixa()

  const P: Movimento = { valor: V, dia: s.um(['2026-11-16', '2026-11-18', '2026-11-20']), baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0, saidas: [] }
  const D: Movimento = { valor: s.um([V, V, V - TARIFA, Math.round(V * 0.9), Math.round(V / 2)]), dia: s.um(['2026-11-03', '2026-11-16', '2026-11-19']), baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0, saidas: [] }
  // O boleto da segunda cobrança, pago junto em alguns roteiros: o repasse soma os dois.
  const P2: Movimento | null = s.chance(0.3) ? { valor: segunda.valor, dia: P.dia, baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0, saidas: [] } : null
  const erros = new Set<Erro>()
  /** A última resposta dada a uma dúvida: a errada se troca. */
  let respondida: { aviso: string; baixa: string; dada: 'mesmo' | 'outro'; certa: 'mesmo' | 'outro' } | null = null
  /** O extrato que não diz de quem é o crédito. */
  const semNome = fixo ? 0.15 : 0.4
  const mudo = { D: s.chance(semNome), P: s.chance(semNome) }
  trilha.push(`cobrança de ${V}; direto de ${D.valor} em ${D.dia}; boleto em ${P.dia}${P2 ? ', e o da segunda junto' : ''}${mudo.D ? '; direto sem nome no extrato' : ''}${mudo.P ? '; repasse sem nome no extrato' : ''}`)

  const recebimentos = () => adm`select * from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and arquivado_em is null order by criado_em, id`
  const cobranca = async (id: string) => (await adm`select situacao, valor_pago from cobranca where escritorio_id = ${ESC} and id = ${id}`)[0]!
  const alertas = async () => (await adm`select id from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and id like 'fin-%'`).length
  const esperando = async () => (await recebimentos()).find((r) => r.talvez_igual_a)
  const passos = async (id: string) => (await adm`select count(*)::int as n from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${id}`)[0]!.n as number
  const avisar = async (event: string, chave: string, dia: string, em_dinheiro = false, quando?: string) => {
    const r = await app.inject({ method: 'POST', url: caminho, payload: asaas.evento(event, chave, { pago_em: dia, em_dinheiro, quando, id: `evt_${event}_${chave}_${++nAviso}` }), headers: { 'content-type': 'application/json', 'asaas-access-token': SEGREDO } })
    expect(r.statusCode).toBe(200)
    for (const e of await adm`select id from evento_provedor where escritorio_id = ${ESC} and situacao = 'recebido' order by criado_em`) await processarAviso(base, { escritorio_id: ESC, evento_id: e.id })
  }
  const importar = async (id: string, dia: string, v: number, memo: string) => {
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${dia.replaceAll('-', '')}<TRNAMT>${(v / 100).toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>` }))
    return (await adm`select id from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)[0]!.id as string
  }
  /** De que movimento é este recebimento, pela prova que ele tem. */
  const donoDe = async (id: string): Promise<Movimento> => {
    const [r] = await adm`select r.id, r.lancamento_id, r.id_externo, e.cobranca_id as via from recebimento r left join emissao_cobranca e on e.escritorio_id = r.escritorio_id and e.id = r.emissao_id where r.escritorio_id = ${ESC} and r.id = ${id}`
    if (r!.via === segunda.id) return P2!
    if (r!.via === c.id) return P
    return r!.id === D.baixa?.id || (D.linha && r!.lancamento_id === D.linha) ? D : P
  }
  const conhecido = (m: Movimento) => m.aviso || !!m.baixa || m.extrato !== null
  /** Pelo que se sabe: o aviso traz o bruto; antes dele, o que a pessoa ou o banco disse. */
  const sabido = (m: Movimento) => (m.aviso ? m.valor : (m.baixa?.valor ?? m.extrato ?? 0))

  const conciliar = async (m: Movimento, tag: 'D' | 'P', linha: string): Promise<boolean> => {
    const pedir = (x: object = {}) => f(fabia, 'conciliacao.confirmar', { lancamento_id: linha, vinculo: { tipo: 'cobranca', id: c.id }, ...x })
    const valor = tag === 'P' ? m.valor - TARIFA : m.valor
    let r = await pedir()
    if (r.status === 422 && mensagem(r).includes('mesmo_dinheiro')) {
      const certa = conhecido(m)
      const resposta = s.chance(0.8) ? certa : !certa
      trilha.push(`  pergunta: é o mesmo dinheiro? ${resposta}${resposta === certa ? '' : ' (errada)'}`)
      r = await pedir({ mesmo_dinheiro: resposta })
      if (r.status === 200 && resposta !== certa) {
        erros.add('resposta_do_extrato')
        // Só a linha do crédito direto se desfaz nos roteiros: a do repasse fica errada até o fim.
        if (tag === 'P') erros.add('cruzado')
      }
    }
    if (r.status === 422) {
      trilha.push(`  recusou: ${mensagem(r).slice(0, 110)}`)
      return false
    }
    ok(r)
    m.extrato = valor
    // O extrato em nome do cliente corrige a origem que a pessoa tinha dito errado.
    if (mudo[tag]) {
      // Mesmo valor, e o extrato não diz de quem é: a linha de um movimento pode ficar na baixa do outro até o outro aparecer.
      const [x] = await adm`select id from recebimento where escritorio_id = ${ESC} and lancamento_id = ${linha}`
      if (x && x.id === (tag === 'P' ? D : P).baixa?.id) erros.add('linha_trocada')
    }
    if (tag === 'D') {
      const [b] = D.baixa ? await adm`select lancamento_id, id_externo from recebimento where escritorio_id = ${ESC} and id = ${D.baixa.id}` : []
      // O aviso do boleto já tinha levado a baixa do direto, e a baixa do boleto ficou esperando: só a cobrança do aviso mostra.
      if (b && b.id_externo && P.baixa) erros.add('cruzado')
      // Sem nome no extrato, a linha não prova de quem é: a origem errada continua lá.
      if (!mudo.D && (!b || b.lancamento_id === linha || b.id_externo)) erros.delete('origem_do_direto')
    }
    return true
  }

  type Passo = { nome: string; pode: () => boolean; fazer: () => Promise<void> }
  const baixar = (m: Movimento, tag: 'D' | 'P'): Passo => ({
    nome: `baixa manual de ${tag}`,
    pode: () => !m.devolvido,
    fazer: async () => {
      const certa = tag === 'P' ? 'provedor' : 'fora'
      const entrou_por = s.chance(0.75) ? certa : tag === 'P' ? 'fora' : 'provedor'
      const valor = tag === 'P' && s.chance(0.4) ? m.valor - TARIFA : m.valor
      const novo = !conhecido(m)
      trilha.push(`  ${valor} em ${m.dia}, ${entrou_por}${entrou_por === certa ? '' : ' (errada)'}${novo ? '' : ', de novo'}`)
      const antes = new Set((await recebimentos()).map((r) => r.id))
      const r = await f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos: valor, pago_em: m.dia, meio: 'TED', pagador: nome, comprovante: 'c.pdf', entrou_por, ...(novo ? { confirmar_outro: 'É outro pagamento' } : {}) })
      const velha = m.baixa && (await adm`select situacao from recebimento where escritorio_id = ${ESC} and id = ${m.baixa.id}`)[0]
      // O que já entrou só entra de novo se a pessoa confirmar que é outro: aqui ela não confirma.
      // Ligada a linha errada, o sistema não sabe deste dinheiro: aí não tem como recusar.
      if (!novo && valor === sabido(m) && velha?.situacao !== 'estornado' && !erros.has('resposta_do_extrato') && !erros.has('resposta_da_duvida') && !erros.has('cruzado')) expect(r.status, `aceitou o mesmo dinheiro duas vezes: ${mensagem(r)}`).toBe(422)
      if (r.status !== 200) return void trilha.push(`  recusou: ${mensagem(r).slice(0, 110)}`)
      // A baixa com a origem errada foi levada pelo estorno do boleto: esta é a que vale agora.
      if (!novo && velha?.situacao !== 'estornado') return void erros.add('cruzado')
      erros.delete(tag === 'P' ? 'origem_do_boleto' : 'origem_do_direto')
      m.baixa = { id: (await recebimentos()).find((x) => !antes.has(x.id))!.id, origem: entrou_por, valor }
      if (entrou_por !== certa) erros.add(tag === 'P' ? 'origem_do_boleto' : 'origem_do_direto')
    },
  })
  const extrato = (m: Movimento, tag: 'D' | 'P'): Passo => ({
    nome: `extrato de ${tag}`,
    pode: () => m.extrato === null && !m.devolvido && !(tag === 'P' && P2),
    fazer: async () => {
      m.linha ??= await importar(`${marca}${tag}`, m.dia === '2026-11-20' ? '2026-11-21' : m.dia, tag === 'P' ? m.valor - TARIFA : m.valor, mudo[tag] ? 'CREDITO EM CONTA' : tag === 'P' ? 'TED ASAAS GESTAO FINANCEIRA' : `TED ${nome.toUpperCase()}`)
      await conciliar(m, tag, m.linha)
    },
  })
  const tabela: Passo[] = [
    baixar(D, 'D'),
    baixar(P, 'P'),
    extrato(D, 'D'),
    extrato(P, 'P'),
    { nome: 'aviso do boleto', pode: () => true, fazer: async () => {
      // Repetido, não muda nada. Depois da devolução, também não.
      await avisar('PAYMENT_RECEIVED', c.chave, P.dia)
      P.aviso = true
      if (erros.has('resposta_do_extrato') || (erros.size && (await esperando()))) erros.add('cruzado')
    } },
    { nome: 'aviso do boleto da segunda', pode: () => !!P2 && !P2.aviso, fazer: async () => {
      await avisar('PAYMENT_RECEIVED', segunda.chave, P2!.dia)
      P2!.aviso = true
    } },
    { nome: 'repasse somado', pode: () => !!P2 && P2.extrato === null && !P.devolvido, fazer: async () => {
      P2!.linha ??= await importar(`${marca}S`, '2026-11-21', P.valor + P2!.valor - 2 * TARIFA, 'TED ASAAS GESTAO FINANCEIRA')
      if (s.chance(0.3)) {
        // Ligar o repasse inteiro a uma cobrança só: nunca vira crédito do cliente.
        const r = await f(fabia, 'conciliacao.confirmar', { lancamento_id: P2!.linha, vinculo: { tipo: 'cobranca', id: c.id } })
        expect(r.status, 'o repasse somado virou crédito').toBe(422)
        return void trilha.push(`  recusou: ${mensagem(r).slice(0, 110)}`)
      }
      const rs = (await recebimentos()).filter((r) => r.id_externo && !r.parte_de)
      if (rs.length < 2 || rs.some((r) => r.lancamento_id)) return void trilha.push('  ainda não há os dois avisos')
      const r = await f(fabia, 'conciliacao.confirmar', { lancamento_id: P2!.linha, vinculo: { tipo: 'repasse', recebimento_ids: rs.map((x) => x.id) } })
      if (await esperando()) expect(r.status).toBe(422)
      else ok(r)
      if (r.status === 200) P2!.extrato = P2!.valor - TARIFA
    } },
    { nome: 'devolução do boleto pelo provedor', pode: () => !(fixo ? P.devolvido : P.estornado) && (P.aviso || !!P.baixa || P.extrato !== null || s.chance(0.3)), fazer: async () => {
      await avisar('PAYMENT_REFUNDED', c.chave, P.dia)
      P.aviso = true
      // Já devolvido pelo escritório: é a mesma devolução, e não sai outra vez.
      if (!P.devolvido) P.saidas.push({ valor: P.valor, mes: mesDeAgora(), provedor: true })
      P.devolvido = true
      P.estornado = true
      // A baixa do direto, dita do provedor por engano, foi levada pela devolução: a linha do boleto fica como crédito.
      if (erros.has('origem_do_direto') && P.extrato !== null && (await recebimentos()).some((r) => r.id === D.baixa?.id && r.id_externo)) erros.add('cruzado')
    } },
    { nome: 'devolução do crédito direto, pelo escritório', pode: () => conhecido(D) && !D.devolvido && (!fixo || erros.size === 0), fazer: async () => {
      const rs = await recebimentos()
      const r = rs.find((x) => x.lancamento_id === D.linha && D.extrato !== null) ?? rs.find((x) => x.id === D.baixa?.id)
      if (!r && erros.size) return void trilha.push('  a baixa dele já foi levada por engano')
      if (!r) throw new Error('o crédito direto sumiu')
      const errado = erros.size > 0
      const q = await comAprovacao('recebimento.estornar', { recebimento_id: r.id, motivo: 'Devolvido ao cliente' })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      // Depois de um erro, o que sai é o que o registro tinha.
      const [saiu] = errado ? await adm`select coalesce(valor_estornado, valor) as v from recebimento where escritorio_id = ${ESC} and id = ${r.id}` : []
      D.saidas.push({ valor: saiu ? centavos(saiu.v) : sabido(D) - D.em_parte, mes: mesDeAgora() })
      D.devolvido = true
      // A baixa do direto, dita do provedor por engano, já era o boleto: foi ele que o escritório devolveu.
      if (errado && r.id_externo) erros.add('cruzado')
    } },
    { nome: 'resposta da dúvida', pode: () => true, fazer: async () => {
      const r = await esperando()
      if (!r) return void trilha.push('  não há dúvida')
      // A baixa é mesmo do boleto? Só se a pessoa a registrou como P, ou se o repasse conciliado é ela.
      const certa = r.talvez_igual_a === P.baixa?.id || (P.extrato !== null && (await recebimentos()).some((x) => x.id === r.talvez_igual_a && x.lancamento_id === P.linha)) ? 'mesmo' : 'outro'
      const devolvida = (await recebimentos()).some((x) => x.id === r.talvez_igual_a && x.situacao === 'estornado')
      const resposta = s.chance(0.8) ? certa : certa === 'mesmo' ? 'outro' : 'mesmo'
      trilha.push(`  ${resposta}${resposta === certa ? '' : ' (errada)'}`)
      const q = await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: r.id, resposta })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      respondida = resposta !== certa && erros.has('resposta_da_duvida') ? null : { aviso: r.id, baixa: r.talvez_igual_a, dada: resposta, certa }
      if (resposta !== certa) erros.add('resposta_da_duvida')
      // O escritório anotou a devolução pelo líquido, e o provedor a fez inteira: saiu tudo.
      const doEscritorio = P.saidas.find((x) => !x.provedor && P.devolvido)
      if (resposta === 'mesmo' && r.situacao === 'estornado' && devolvida && doEscritorio) doEscritorio.valor = P.valor - P.saidas.filter((x) => x !== doEscritorio).reduce((t, x) => t + x.valor, 0)
    } },
    { nome: 'desfazer a conciliação do crédito direto', pode: () => D.extrato !== null && !D.devolvido, fazer: async () => {
      const q = await comAprovacao('conciliacao.desfazer', { lancamento_id: D.linha, motivo: 'Resposta errada' })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      D.extrato = null
      if (D.baixa?.origem === 'provedor') erros.add('origem_do_direto')
      if (!erros.has('cruzado')) erros.delete('resposta_do_extrato')
    } },
    ...(fixo ? [] : [{ nome: 'trocar a resposta da dúvida', pode: () => !!respondida && !erros.has('cruzado'), fazer: async () => {
      const { aviso, baixa, dada, certa } = respondida!
      if (await esperando()) return void trilha.push('  ainda há pergunta')
      const outra = dada === 'mesmo' ? 'outro' : 'mesmo'
      const trocar = (de: string, para: string) => f(fabia, 'recebimento.trocar_resposta', { recebimento_id: de === 'mesmo' ? baixa : aviso, resposta: para, motivo: 'Resposta errada' })
      const antes = [await caixa(), await credito(), (await cobranca(c.id)).valor_pago]
      const q = await trocar(dada, outra)
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      trilha.push(`  de ${dada} para ${outra}`)
      if (dada !== certa) {
        erros.delete('resposta_da_duvida')
        respondida = null
        return
      }
      // Estava certa: a pessoa volta atrás, e tudo fica como estava.
      if (await esperando()) {
        erros.add('resposta_da_duvida')
        respondida = null
        return
      }
      ok(await trocar(outra, dada))
      trilha.push('  e de volta')
      expect([await caixa(), await credito(), (await cobranca(c.id)).valor_pago], 'trocada e destrocada, e a conta mudou').toEqual(antes)
    } }, { nome: 'marcado em dinheiro, desmarcado e pago pelo boleto, com os avisos fora de ordem', pode: () => !P.aviso, fazer: async () => {
      // A hora é a do painel: marcaram, desmarcaram, e o boleto foi pago. A chegada é que troca.
      const horas = { dinheiro: asaas.hora(), desfeito: asaas.hora(), boleto: asaas.hora() } as Record<string, string>
      const ordem = outro.um([['dinheiro', 'boleto', 'desfeito'], ['boleto', 'dinheiro', 'desfeito'], ['boleto', 'desfeito'], ['desfeito', 'dinheiro', 'boleto'], ['dinheiro', 'desfeito', 'boleto'], ['desfeito', 'boleto', 'dinheiro']])
      trilha.push(`  ${ordem.join(', ')}`)
      for (const x of ordem) {
        await avisar(x === 'desfeito' ? 'PAYMENT_RECEIVED_IN_CASH_UNDONE' : 'PAYMENT_RECEIVED', c.chave, P.dia, x === 'dinheiro', horas[x])
        if (x === 'dinheiro' && x === ordem[0]) await responderAMarca()
      }
      P.aviso = true
      if (erros.has('resposta_do_extrato') || (erros.size && (await esperando()))) erros.add('cruzado')
    } }, { nome: 'recebida em dinheiro no painel do provedor, e desfeita', pode: () => !P.aviso, fazer: async () => {
      // Nenhum dinheiro entrou nem saiu: tudo volta ao que era, e o boleto ainda pode ser pago.
      const [antes, cobrada] = [await caixa(), await cobranca(c.id)]
      const duvida = (await esperando())?.id
      await avisar('PAYMENT_RECEIVED', c.chave, P.dia, true)
      if (!duvida) await responderAMarca()
      trilha.push('  desfeita')
      await avisar('PAYMENT_RECEIVED_IN_CASH_UNDONE', c.chave, P.dia, true)
      expect(await caixa(), 'desfeito, e o caixa mudou').toEqual(antes)
      expect(await cobranca(c.id), 'desfeito, e a cobrança mudou').toEqual(cobrada)
      expect((await esperando())?.id).toBe(duvida)
    } }] satisfies Passo[]),
    { nome: 'abater o crédito na segunda cobrança', pode: () => true, fazer: () => usarCredito('abater') },
    { nome: 'devolver o crédito', pode: () => true, fazer: () => usarCredito('devolver') },
    { nome: 'régua, com a cobrança vencida', pode: () => true, fazer: regua },
  ]

  /** Enquanto a marca vale, alguém pode responder qualquer coisa sobre ela: desfeita, nada disso fica. */
  async function responderAMarca() {
    for (let r = await esperando(); r && outro.chance(0.7); r = await esperando()) {
      const resposta = outro.um(['mesmo', 'outro'] as const)
      const q = await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: r.id, resposta })
      trilha.push(`  sobre a marca: ${resposta}${q.status === 200 ? '' : `, recusou: ${mensagem(q).slice(0, 90)}`}`)
      if (q.status !== 200) return
    }
  }
  async function usarCredito(como: 'abater' | 'devolver') {
    const saldo = await credito()
    if (saldo <= 0) return void trilha.push('  não há crédito')
    let r = (await recebimentos()).find((x) => !x.talvez_igual_a && (x.situacao === 'nao_localizado' || (x.situacao === 'confirmado' && Number(x.excedente) > 0)))!
    if (r.situacao === 'confirmado') {
      const q = await f(fabia, 'recebimento.separar_excedente', { recebimento_id: r.id })
      if (q.status === 422 && (await esperando())) return void trilha.push('  espera a resposta')
      const { id } = ok(q)
      r = (await recebimentos()).find((x) => x.id === id)!
    }
    if (como === 'abater' && ['emitida', 'paga_parcial'].includes((await cobranca(segunda.id)).situacao)) {
      ok(await f(fabia, 'recebimento.vincular', { recebimento_id: r.id, cobranca_id: segunda.id }))
      trilha.push(`  ${centavos(r.valor)} na segunda`)
      return
    }
    const antes = await cobranca(c.id)
    const volta = await comAprovacao('recebimento.estornar', { recebimento_id: r.id, motivo: 'Crédito devolvido' })
    // O crédito que pode ser o aviso não volta antes da resposta.
    if (volta.status === 422 && (await esperando())?.talvez_igual_a === r.id) return void trilha.push('  espera a resposta')
    ok(volta)
    trilha.push(`  ${centavos(r.valor)} de volta ao cliente`)
    expect(await cobranca(c.id), 'devolver o crédito mexeu na cobrança paga').toEqual(antes)
    // O dinheiro que voltou é de um dos movimentos: inteiro (o crédito era ele) ou só a parte que sobrou.
    const dono = await donoDe(r.parte_de ?? r.id)
    dono.saidas.push({ valor: centavos(r.valor), mes: mesDeAgora() })
    if (r.parte_de) dono.em_parte += centavos(r.valor)
    else dono.devolvido = true
  }
  async function credito(): Promise<number> {
    const i = ok(await f(fabia, 'credito_cliente.listar', { cliente_id: cliente })).itens[0]
    return i?.credito_centavos ?? 0
  }
  /** Quem deve de verdade pode ser cobrado; quem já pagou, ou espera resposta ou aviso, não. */
  async function regua() {
    const antes = await passos(c.id)
    const temCredito = (await credito()) > 0
    const rs = await recebimentos()
    // O que abateu a segunda não paga esta.
    // O boleto dela que chegou com ela já abatida é crédito, e não é ele que a paga.
    const dela = await adm`select coalesce(sum(valor - coalesce(excedente, 0)), 0) as v from recebimento where escritorio_id = ${ESC} and cobranca_id = ${segunda.id} and situacao = 'confirmado' and arquivado_em is null and id_externo is not null and parte_de is null and coalesce(extras->>'veio_de', '') <> ${c.id}`
    const naSegunda = Math.max(0, centavos((await cobranca(segunda.id)).valor_pago) - centavos(dela[0]!.v))
    const pagou = rs.some((r) => r.talvez_igual_a || (r.cobranca_id === c.id && r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && r.situacao === 'confirmado')) || dePe() - naSegunda >= V
    await em(VENCIDA, () => andarRegua(base, { escritorio_id: ESC }))
    const andou = (await passos(c.id)) - antes
    trilha.push(`  ${andou} passo(s)`)
    if (temCredito) expect(andou, 'I2: a régua cobrou quem tem crédito no escritório').toBe(0)
    if (pagou && !erros.size) expect(andou, 'I2: a régua cobrou quem pagou, ou quem espera resposta').toBe(0)
  }
  const dePe = () => [P, D, P2].reduce((t, m) => t + (m && m !== P2 && conhecido(m) && !m.devolvido ? sabido(m) - m.em_parte : 0), 0)

  let divergia = false
  async function conferir(alertasAntes: number) {
    const rs = await recebimentos()
    const duvida = rs.find((r) => r.talvez_igual_a)
    const esperaAviso = rs.some((r) => r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && r.situacao === 'confirmado')
    const movimentos = [P, D, P2].filter((m): m is Movimento => !!m && conhecido(m))
    // O boleto em dúvida só conta pela baixa que já existia, se ela é dele, e a devolução dele pelo provedor espera junto (I5).
    const emDuvida = (m: Movimento) => m === P && !!duvida?.id_externo
    const entrou = (m: Movimento) => (emDuvida(m) ? (m.baixa?.valor ?? m.extrato ?? 0) : sabido(m))
    const saiu = (m: Movimento, mes?: keyof Meses) => m.saidas.filter((x) => (!mes || x.mes === mes) && !(x.provedor && emDuvida(m))).reduce((t, x) => t + x.valor, 0)
    // Tudo entra em novembro; o que sai conta no mês em que saiu.
    const razao: Meses = { '2026-11': movimentos.reduce((t, m) => t + entrou(m) - saiu(m, '2026-11'), 0), '2026-12': 0 - movimentos.reduce((t, m) => t + saiu(m, '2026-12'), 0) }
    const esperado = razao['2026-11'] + razao['2026-12']
    const caixas = await caixa()
    const doRoteiro: Meses = { '2026-11': caixas['2026-11'] - caixaAntes['2026-11'], '2026-12': caixas['2026-12'] - caixaAntes['2026-12'] }
    const tem = doRoteiro['2026-11'] + doRoteiro['2026-12']
    if (tem !== esperado) trilha.push(`  = caixa ${tem}, razão ${esperado}`)
    const pago = centavos((await cobranca(c.id)).valor_pago) + centavos((await cobranca(segunda.id)).valor_pago)
    const saldo = await credito()
    // Do livro do roteiro: o que voltou a mais do que entrou (o crédito devolvido, e depois o boleto inteiro) é prejuízo, e não crédito negativo; o que ficou de um devolvido pelo líquido é a tarifa, que é do provedor. Se só voltou uma parte, e a devolução do provedor ainda espera resposta, não há tarifa.
    const doLivro = movimentos.reduce((t, m) => t + Math.max(0, saiu(m) - entrou(m)) - (m.devolvido && saiu(m) > m.em_parte ? Math.max(0, entrou(m) - saiu(m)) : 0), 0)
    // Depois de um erro da pessoa, o sistema pode ter ligado o dinheiro ao movimento errado, e o livro não diz em que registro ele está: aí, e só aí, a mesma diferença se lê do sistema (DECLARADO em BE-E7B.md, seção 23).
    const [doSistema] = !erros.size ? [] : await adm`select
      (select coalesce(sum(x.valor), 0) from recebimento x join recebimento o on o.escritorio_id = x.escritorio_id and o.id = x.parte_de where x.escritorio_id = ${ESC} and x.cliente_id = ${cliente} and x.arquivado_em is null and x.situacao = 'estornado' and o.situacao = 'estornado' and o.valor_estornado is null)
      - (select coalesce(sum(r.valor - r.valor_estornado - (select coalesce(sum(x.valor), 0) from recebimento x where x.escritorio_id = r.escritorio_id and x.parte_de = r.id and x.arquivado_em is null)), 0) from recebimento r where r.escritorio_id = ${ESC} and r.cliente_id = ${cliente} and r.situacao = 'estornado' and r.arquivado_em is null and r.talvez_igual_a is null and r.valor_estornado is not null) as v`
    const prejuizo = doSistema ? centavos(doSistema.v) : doLivro
    const [principal, outra] = [await cobranca(c.id), await cobranca(segunda.id)]
    expect(saldo, 'I3: crédito negativo').toBeGreaterThanOrEqual(0)
    expect(saldo, 'I3: o crédito não é o que entrou menos o que pagou cobrança').toBe(tem - pago + prejuizo)
    // Só o crédito nascido desta cobrança a cobre sozinho; o de outra, uma pessoa abate.
    const dela = rs.some((r) => !r.talvez_igual_a && ((r.situacao === 'nao_localizado' && r.sugestao_cobranca_id === c.id) || (r.situacao === 'confirmado' && r.cobranca_id === c.id && Number(r.excedente) > 0)))
    if (dela) expect(principal.situacao, 'I2: há crédito, e a cobrança ficou em aberto').toBe('paga')
    expect(centavos(principal.valor_pago), 'pagou mais que a cobrança').toBeLessThanOrEqual(V)
    expect(centavos(outra.valor_pago)).toBeLessThanOrEqual(segunda.valor)
    if (!erros.size) {
      expect(doRoteiro, 'I1: o caixa não é a soma dos movimentos reais, mês a mês').toEqual(razao)
      // Pelo razão, e não pelo que o sistema gravou: de pé está só o que não voltou.
      const naConta = movimentos.reduce((t, m) => t + (m.devolvido && !(emDuvida(m) && m.estornado && !m.saidas.some((x) => !x.provedor && x.valor === entrou(m))) ? 0 : entrou(m) - m.em_parte), 0)
      expect(saldo, 'I3: o crédito não é o que o razão diz que o cliente pagou a mais').toBe(naConta - pago)
    } else if (tem !== esperado && !divergia) {
      // Errado por causa da pessoa: o sistema tem de avisar ou perguntar no passo em que a conta divergiu.
      const solta = [D, P].some((m) => m.linha && m.extrato === null)
      // O que não dá para ver: TED dita do provedor, no mesmo valor e semana do boleto, até o extrato dela chegar.
      // E o contrário: o boleto dito "por fora", com uma TED igual no extrato, até o aviso dele chegar.
      // Perguntado, e respondido errado: só a linha do outro, no extrato, desmente. Com as duas ali, falta no máximo a tarifa.
      const invisivel = (erros.has('resposta_da_duvida') && (!(D.linha && P.linha) || Math.abs(tem - esperado) === TARIFA)) || (erros.has('origem_do_direto') && P.aviso && (D.linha === null || mudo.D)) || (erros.has('origem_do_boleto') && !P.aviso && D.extrato !== null) || (erros.has('linha_trocada') && !P.aviso && !(D.linha && P.linha))
      const avisou = (await alertas()) > alertasAntes || !!duvida || esperaAviso || solta || trilha.some((x) => x.includes('(errada)')) && erros.has('resposta_do_extrato')
      if (avisou) divergia = true
      else expect(invisivel, `errou calado: ${[...erros].join(', ')}, caixa ${tem}, verdade ${esperado}`).toBe(true)
    }
    if (tem === esperado) divergia = false
    if (duvida) {
      const conf = ok(await f(fabia, 'fechamento.conferir', { competencia: '2026-11' }))
      expect(conf.a_confirmar.map((x: { recebimento_id: string }) => x.recebimento_id), 'I5: a dúvida não aparece no fechamento').toContain(duvida.id)
      expect((await f(fernanda, 'fechamento.fechar', { competencia: '2026-11' })).status, 'I5: fechou o mês com dúvida').toBe(422)
      if (['emitida', 'paga_parcial'].includes(principal.situacao)) await em(VENCIDA, async () => {
        for (const [nome, e] of [['suspensao.aplicar', { medida: 'aviso_formal' }], ['cobranca.segunda_via', { pagar_em: '2026-12-18' }], ['cobranca.propor_acordo', { parcelas: 2, primeiro_vencimento: '2027-01-11' }], ['cobranca.baixar_perda', { motivo: 'Modelo' }]] as const) {
          const r = await f(fernanda, nome, { cobranca_id: c.id, ...e })
          expect(r.status, `I4: ${nome} passou com dúvida aberta`).toBe(422)
          expect(mensagem(r)).toContain('esperando resposta')
        }
      })
    }
  }

  const passosDoRoteiro = s.um([4, 6, 8, 10])
  const vira = !fixo && outro.chance(0.5) ? Math.floor(passosDoRoteiro / 2) : null
  for (let i = 0; i < passosDoRoteiro; i++) {
    if (i === vira) {
      relogio = DEZEMBRO
      trilha.push('-- vira o mês: hoje é 02/12')
    }
    const possiveis = tabela.filter((x) => x.pode())
    const passo = s.um(possiveis)
    trilha.push(`${i + 1}. ${passo.nome}`)
    const antes = await alertas()
    await passo.fazer()
    await conferir(antes)
  }
  // O fim: a origem que ficou errada, e a baixa que o provedor nunca avisou, têm de estar à vista em dias.
  await em('2026-12-09T15:00:00Z', () => cobrarAvisos(base, { escritorio_id: ESC }))
  for (const r of await recebimentos()) {
    if (r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && r.situacao === 'confirmado') expect(await adm`select 1 from notificacao where escritorio_id = ${ESC} and id = ${`fin-sem-aviso-${r.id}`}`, 'o provedor não avisou, e ninguém soube').toHaveLength(1)
  }
  // I3: todo crédito que sobrou tem saída.
  trilha.push('fim. todo o crédito tem saída')
  if (!(await esperando())) {
    for (let i = 0; i < 8 && (await credito()) > 0; i++) await usarCredito(s.um(['abater', 'devolver'] as const))
    expect(await credito(), 'I3: crédito sem saída').toBe(0)
  }
  await adm`update cobranca set regua_pausada_ate = '2027-12-31' where escritorio_id = ${ESC} and cliente_id = ${cliente}`
  relogio = HOJE
  // A dúvida deste roteiro não pode travar a conta do próximo.
  await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and cliente_id = ${cliente} and talvez_igual_a is not null`
  return trilha.some((x) => x.includes('(errada)'))
}

/**
 * Segundo modelo, só da marca em dinheiro do provedor. Entre a resposta sobre a marca e o desfazer dela acontece o que acontece
 * num escritório: o saldo vira acordo ou perda, o mês fecha e reabre, o crédito e a sobra pagam outra cobrança ou voltam ao cliente,
 * o cliente diz que pagou, alguém combina uma pausa, a régua anda, e a marca é corrigida por outra, com avisos em qualquer ordem.
 * Depois de cada passo:
 *   M1 cada recebimento se explica: o que paga, o que sobra e o que já se separou dele somam o valor dele;
 *   M2 a cobrança que ainda se refaz tem pago o que os recebimentos dela pagam, e as parcelas dela também;
 *   M3 o caixa de cada mês e o crédito são os do livro do roteiro (`livro`): o que o provedor diz ou a pessoa escreveu que entrou, menos o que voltou; o crédito é o que disso nenhuma cobrança levou, menos o retido;
 *   M15 a cobrança em aberto tem pago o dinheiro que o roteiro pôs nela, até o valor dela;
 *   M16 só não dá para voltar ao de antes da marca quando o roteiro sabe por quê: o mês fechou, a cobrança já saiu do contas a receber, ou a sobra foi usada;
 *   M4 desfeita a marca, cada baixa volta ao valor que a pessoa escreveu; se não dá para voltar, a gestão é avisada, e a baixa fica idêntica, menos a ligação com o provedor, que sai;
 *   M5 a baixa que paga cobrança que não se refaz mais continua nela;
 *   M6 no fim, devolvido tudo, não sobra crédito nem cobrança paga;
 *   M7 a resposta guardada é sempre sobre o aviso que está ligado à baixa, com o valor da marca que vale, e o de antes é o que a pessoa escreveu;
 *   M8 a régua não pede para cobrar quem pagou, quem informou que pagou, quem tem crédito ou dúvida, nem quem está em pausa, e segurar derruba o que ela já tinha pedido;
 *   M9 de várias marcas, vale o valor da última;
 *   M10 cada recebimento tem o valor do dinheiro que o roteiro fez entrar, e só o que o roteiro devolveu está devolvido;
 *   M12 o cliente vê a contestação que está em análise, e só ela; e substituir a cobrança leva para a nova tudo o que segurava a régua;
 *   M17 voltou ao cliente mais do que entrou, pelo livro: a gestão leu quanto;
 *   M18 a cobrança que já saiu do contas a receber não muda mais o que tem como pago;
 *   M11 a cobrança que já saiu do contas a receber tem pago o que os recebimentos dela pagam, mais o que ficou sem recebimento, e isso se cobre antes de virar crédito.
 * O livro nunca lê valor, devolução ou crédito do sistema. Dele só vem a ligação: em que registro está o que o provedor disse, e qual espera resposta.
 * Os roteiros fixos correm como quando foram achados, sem o que veio depois.
 */
const feitos = new Map<string, number>()
const feito = (nome: string) => feitos.set(nome, (feitos.get(nome) ?? 0) + 1)
async function roteiroDaMarca(semente: number, n: number, trilha: string[]) {
  const s = sorteio(semente * 1000 + n + 700_000_000)
  const fixo = FIXOS_DA_MARCA.some(([x, y]) => x === semente && y === n)
  const marca = `${fixo ? 'Zf' : 'Zm'}${String(n).padStart(4, '0')}`
  const cliente = `cli-modelo-${marca}`
  relogio = HOJE
  definirRelogio(() => new Date(relogio))
  await adm`insert into cliente select (jsonb_populate_record(c, ${adm.json({ id: cliente, codigo: `MOD-${marca}`, nome: `${marca} Modelo`, documento: cnpj((fixo ? 80_000 : 90_000) + n) })})).* from cliente c where escritorio_id = ${ESC} and id = 'c2'`
  const cobrar = async (valor: number, vencimento = '2026-12-10') => {
    const { id } = ok(await comAprovacao('cobranca.criar', { cliente_id: cliente, competencia: '2026-11', vencimento, meio: 'boleto', linhas: [{ descricao: `Marca ${n} de ${valor}`, valor_centavos: valor }] })).executado
    const [e] = await adm`select id, chave from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${id}`
    await emitir(base, { escritorio_id: ESC, emissao_id: e!.id })
    return { id: id as string, chave: e!.chave as string, emissao: e!.id as string, valor }
  }
  const V = 100_000 + n * 10
  const [c, segunda] = [await cobrar(V), await cobrar(s.um([30_000 + n, V + 5]))]
  // A terceira é a do cliente que diz que pagou e da pausa combinada: vence antes, para a régua ter o que pedir.
  let terceira = fixo ? null : await cobrar(47_000 + n, '2026-11-25')
  if (!fixo) await adm`insert into conversa select (jsonb_populate_record(v, ${adm.json({ id: `cv-${cliente}`, cliente_id: cliente })})).* from conversa v where escritorio_id = ${ESC} and id = (select min(id) from conversa where escritorio_id = ${ESC} and cliente_id not like 'cli-modelo-%' and arquivado_em is null)`
  const zero = await caixa()
  const escrito = new Map<string, number>()
  let fechado = false
  let marcada = false
  let boleto = false
  /** O que o modelo sabe das pausas, sem ler o sistema: até quando, por cobrança; e a dúvida da marca, que é do cliente inteiro. */
  const combinada = new Map<string, string>()
  const informada = new Map<string, string>()
  /** As contestadas de pé: sem resposta, ou aceitas depois de pagas ou em acordo. Só a gestão as tira daqui. */
  const contestada = new Map<string, 'aberta' | 'aceita'>()
  let duvida = false
  /** O dinheiro de verdade, contado pelo roteiro e nunca lido do sistema: o que o provedor diz agora da primeira, o que não deu para voltar, o que ele devolveu e o que nunca entrou. */
  let provedor: number | null = null
  /** Se o que ele diz é uma marca em dinheiro, ou o dinheiro mesmo. */
  let porMarca = false
  /** De cada baixa, quanto do que ela vale só uma marca que caiu disse: é o que tem de estar à espera da gestão. */
  const retidoCerto = new Map<string, number>()
  const presa = new Map<string, number>()
  /** Tudo o que voltou ao cliente, por recebimento de origem, com o valor e o mês, anotado quando o roteiro devolve. `inteira`: o escritório devolveu tudo o que restava. */
  const saidas = new Map<string, { valor: number; mes: keyof Meses; inteira: boolean }[]>()
  const voltaram = (id: string) => (saidas.get(id) ?? []).reduce((t, x) => t + x.valor, 0)
  const inteiras = (id: string) => (saidas.get(id) ?? []).some((x) => x.inteira)
  /** O mês em que o próprio provedor devolveu o pagamento da primeira. */
  let reembolsado: keyof Meses | null = null
  /** O que era do provedor e caiu, mas já tinha voltado ao cliente (ou o mês já tinha fechado): entrou e saiu pelo mesmo valor. */
  const fosseis = new Map<string, number>()
  /** O que a gestão disse que nunca entrou, por baixa: contou no mês dela. */
  const naoEntrou = new Map<string, number>()
  /** De que recebimento a sobra já pagou outra cobrança. */
  const usados = new Map<string, number>()
  /** Os que pagam a outra cobrança inteiros, e não com uma sobra separada: pagam com o que valem, até o que lhe falta. */
  const inteirosNaOutra = new Set<string>()
  const nunca: Meses = { '2026-11': 0, '2026-12': 0 }
  /** O que já estava devolvido quando cada cobrança deixou de se refazer: isso já tinha saído dela. */
  const trancadaCom = new Map<string, Set<string>>()
  /** O que cada cobrança tinha como pago ao deixar de se refazer, por quem pagava: a baixa, ou o pagamento do provedor. Dali em diante é do livro: o que o dinheiro de pé não cobre é falta, e não crédito. */
  const levouAoSair = new Map<string, Map<string, number>>()
  /** Por onde a pessoa disse que entrou, e o mês em que cada dinheiro entrou e saiu. */
  const origem = new Map<string, string | null>()
  const entrouEm = new Map<string, keyof Meses>()
  const baixadaEm = new Map<string, string>()
  let minuto = 0
  const hora = () => `2026-11-23 ${String(9 + Math.floor(++minuto / 60)).padStart(2, '0')}:${String(minuto % 60).padStart(2, '0')}:00`
  const maisDias = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10)

  const recebimentos = () => adm`select * from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and arquivado_em is null order by criado_em, id`
  const cobrancas = () => adm`select id, valor, valor_pago, situacao, sucessora_id from cobranca where escritorio_id = ${ESC} and cliente_id = ${cliente} and arquivado_em is null order by id`
  const refaz = (x: Record<string, any>) => !x.sucessora_id && ['emitida', 'paga_parcial', 'paga', 'em_acordo'].includes(x.situacao)
  const dinheiro = (r: Record<string, any>) => ({ id: r.id, valor: centavos(r.valor), tarifa: centavos(r.tarifa), excedente: centavos(r.excedente), devolvido: r.valor_estornado, situacao: r.situacao, cobranca: r.cobranca_id, parcela: r.parcela_id, parte_de: r.parte_de, alocacao: r.extras?.alocacao, encargos: r.extras?.encargos_centavos, retido: r.credito_retido, emissao: r.emissao_id, pergunta: r.talvez_igual_a, respondido: r.extras?.respondido, entrou_por: r.entrou_por, id_externo: r.id_externo, lancamento: r.lancamento_id, em_dinheiro: r.extras?.em_dinheiro, cobriu_antes: r.extras?.cobriu_antes, nao_entrou: r.nao_entrou })
  const semVolta = async () => (await adm`select id from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and corpo like '%não deu para voltar ao de antes%'`).length
  /** Perto da baixa, o que pode ser ela; longe, não. */
  const diaPago = () => (fixo ? '2026-11-18' : s.um(['2026-11-18', '2026-11-18', '2026-11-16', '2026-11-20', '2026-11-03']))
  const avisar = async (event: string, o: { em_dinheiro?: boolean; valor?: number; quando?: string | null; de?: { chave: string } } = {}) => {
    const r = await app.inject({ method: 'POST', url: caminho, payload: asaas.evento(event, (o.de ?? c).chave, { pago_em: diaPago(), id: `evt_m_${c.chave}_${++nAviso}`, em_dinheiro: o.em_dinheiro, quando: o.quando === undefined ? hora() : o.quando, ...(o.valor ? { valor: o.valor / 100 } : {}) }), headers: { 'content-type': 'application/json', 'asaas-access-token': SEGREDO } })
    expect(r.statusCode).toBe(200)
    for (const e of await adm`select id from evento_provedor where escritorio_id = ${ESC} and situacao = 'recebido' order by criado_em`) await processarAviso(base, { escritorio_id: ESC, evento_id: e.id })
  }
  const tentar = async (r: Chamada) => {
    if (r.status !== 200) trilha.push(`  recusou: ${mensagem(r).slice(0, 130)}`)
    expect(r.status, mensagem(r)).toBeLessThan(500)
    return r.status === 200
  }

  /** Hoje ou em `d`, o que o modelo sabe que segura a régua desta cobrança. */
  const segura = (id: string, d: string) => duvida || (combinada.get(id) ?? '') >= d || (informada.get(id) ?? '') >= d || contestada.has(id)
  const passos = () => adm`select id, cobranca_id, situacao, cartao_id from passo_regua where escritorio_id = ${ESC} and cliente_id = ${cliente} order by criado_em, id`
  /** O dia em que a régua fez cada pedido: ela anda adiante do relógio, e a pausa que já tinha acabado naquele dia não o impede. */
  const pedidoEm = new Map<string, string>()
  const nenhumPedido = async () => {
    const estado = new Map((await cobrancas()).map((x) => [x.id as string, x.situacao as string]))
    for (const x of await passos()) if (x.situacao === 'cartao') expect(segura(x.cobranca_id, pedidoEm.get(x.id) ?? relogio.slice(0, 10)) || !['emitida', 'paga_parcial'].includes(estado.get(x.cobranca_id)!), `M8: há lembrete esperando aprovação para ${x.cobranca_id}, que não se cobra`).toBe(false)
  }

  type Regs = Record<string, any>[]
  /** Em que registro está o que o provedor diz agora da primeira, e se ele ainda espera resposta. É a única coisa que o livro lê daqui. */
  const onde = (rs: Regs) => rs.find((r) => r.id_externo && r.emissao_id === emissaoDaPrimeira && !r.parte_de)
  /** O livro do roteiro: de cada dinheiro, quanto entrou e quanto voltou, em que mês. */
  const livro = (rs: Regs) => {
    const P = onde(rs)
    const contas = new Map<string, { entrou: number; mes: keyof Meses; voltou: { valor: number; mes: keyof Meses }[]; em: string | null }>()
    const conta = (id: string, entrou: number, em: string | null) => contas.set(id, { entrou, mes: entrouEm.get(id)!, voltou: [...(saidas.get(id) ?? [])], em })
    for (const id of escrito.keys()) conta(id, P?.id === id ? provedor! : (presa.get(id) ?? escrito.get(id)!), baixadaEm.get(id)!)
    if (P && !P.talvez_igual_a && !escrito.has(P.id)) conta(P.id, provedor!, c.id)
    // O que caiu e já tinha voltado; se o provedor o confirma de novo, vale o que ele diz agora.
    for (const [id, valor] of fosseis) if (id !== P?.id) conta(id, valor, null)
    for (const r of rs) if (!r.parte_de && r.origem === 'webhook' && r.emissao_id && r.emissao_id !== emissaoDaPrimeira && !r.talvez_igual_a) conta(r.id, r.emissao_id === segunda.emissao ? segunda.valor : terceira!.valor, r.emissao_id === segunda.emissao ? segunda.id : terceira!.id)
    // O provedor devolve o pagamento inteiro, mesmo que uma parte já tenha voltado. Se o escritório já tinha anotado a devolução inteira, é a mesma.
    const dele = P && !P.talvez_igual_a && reembolsado ? contas.get(P.id) : undefined
    if (dele) {
      if (!inteiras(P!.id)) dele.voltou.push({ valor: provedor!, mes: reembolsado! })
      else if (provedor! > voltaram(P!.id)) dele.voltou.push({ valor: provedor! - voltaram(P!.id), mes: reembolsado! })
    }
    return contas
  }
  /** O escritório devolve: o que sai é o valor da parte, ou o que resta do recebimento inteiro. */
  const devolver = async (r: Record<string, any>, motivo: string) => {
    const raiz = (r.parte_de ?? r.id) as string
    const valor = r.parte_de ? centavos(r.valor) : livro(await recebimentos()).get(raiz)!.entrou - voltaram(raiz)
    const q = await comAprovacao('recebimento.estornar', { recebimento_id: r.id, motivo })
    if (q.status !== 200) return q
    saidas.set(raiz, [...(saidas.get(raiz) ?? []), { valor, mes: mesDeAgora(), inteira: !r.parte_de }])
    // A parte que tinha pago a segunda volta: a segunda reabre, e ela deixa de estar usada.
    if (r.parte_de && r.cobranca_id === segunda.id) usados.set(raiz, (usados.get(raiz) ?? 0) - valor)
    // A baixa inteira volta: nada dela paga a segunda, e nada dela espera a gestão.
    if (!r.parte_de) for (const m of [usados, retidoCerto]) m.delete(raiz)
    return q
  }

  async function conferir() {
    const rs = ((await recebimentos()) as Record<string, any>[]).filter((r) => r.situacao !== 'informado')
    for (const r of rs) {
      // O mês em que entrou é o que estava aberto quando se soube dele; o em que saiu, o de quando se devolveu.
      if (!entrouEm.has(r.id)) entrouEm.set(r.id, fechado ? '2026-12' : '2026-11')
      const dada = r.extras?.respondido as { aviso?: string } | undefined
      if (!dada?.aviso || !r.id_externo) continue
      const [a] = await adm`select id_externo, valor, extras from recebimento where escritorio_id = ${ESC} and id = ${dada.aviso}`
      expect([a?.id_externo, !!a?.extras?.em_dinheiro], `M7: a resposta guardada em ${r.id} é sobre outro aviso`).toEqual([r.id_externo, !!r.extras?.em_dinheiro])
      if (r.emissao_id !== emissaoDaPrimeira) continue
      if (a?.extras?.em_dinheiro) expect(centavos(a.valor), `M7: a resposta guardada em ${r.id} é sobre outra marca`).toBe(provedor)
      const antes = r.extras.respondido.antes
      if (antes && escrito.has(r.id) && antes.situacao !== 'estornado') expect(centavos(antes.valor), `M7: o valor de antes de ${r.id} não é o que a pessoa escreveu`).toBe(escrito.get(r.id))
    }
    const contas = livro(rs)
    for (const id of inteirosNaOutra) {
      const x = contas.get(id)
      if (!x || !usados.get(id)) inteirosNaOutra.delete(id)
      else usados.set(id, Math.min(x.entrou - voltaram(id), segunda.valor - [...usados].reduce((t, [y, v]) => t + (y === id ? 0 : v), 0)))
    }
    const P = onde(rs)
    if (P && reembolsado && !P.talvez_igual_a) for (const m of [usados, retidoCerto]) m.delete(P.id)
    for (const r of rs) {
      if (r.parte_de || r.talvez_igual_a) continue
      const certo = contas.get(r.id)
      expect(!!certo, `M10: ${r.id} é um dinheiro que o roteiro não fez entrar`).toBe(true)
      expect(centavos(r.valor), `M10: ${r.id} não tem o valor que o provedor diz, nem o que a pessoa escreveu`).toBe(certo!.entrou)
      expect(r.situacao === 'estornado', `M10: ${r.id} está devolvido ou não, ao contrário do roteiro`).toBe(inteiras(r.id) || fosseis.has(r.id) || (r.id === P?.id && !!reembolsado))
    }
    // Nenhum dinheiro some, nem aparece duas vezes: cada baixa que a pessoa fez, e um só recebimento do que o provedor diz.
    for (const id of escrito.keys()) expect(rs.some((r) => r.id === id), `M13: a baixa ${id} sumiu`).toBe(true)
    const doProvedor = rs.filter((r) => r.id_externo && r.emissao_id === emissaoDaPrimeira && !r.parte_de)
    expect(doProvedor.length, 'M13: o que o provedor diz da primeira cobrança está num recebimento só').toBe(provedor === null ? 0 : 1)
    // Retido é só o que uma marca somou à baixa que a pessoa fez: a conta sai do roteiro, e o que o provedor confirmou nunca espera.
    for (const r of rs.filter((x) => !x.parte_de)) {
      const partes_ = rs.filter((x) => x.parte_de === r.id && x.situacao !== 'estornado')
      if (r.situacao !== 'estornado' && r.id_externo && retidoCerto.has(r.id)) {
        const cobriu = partes_.filter((x) => x.extras?.cobriu_antes).reduce((t, x) => t + centavos(x.valor), 0)
        // E nunca passa do que ainda está livre.
        const livre = centavos(r.situacao === 'nao_localizado' ? r.valor : r.excedente) + partes_.filter((x) => x.situacao === 'nao_localizado').reduce((t, x) => t + centavos(x.valor), 0)
        retidoCerto.set(r.id, porMarca ? Math.min(livre, retidoCerto.get(r.id)!, Math.max(0, provedor! - cobriu - escrito.get(r.id)!)) : 0)
      }
      const la = [...(r.situacao === 'estornado' ? [] : [r]), ...partes_].reduce((t, x) => t + centavos(x.credito_retido), 0)
      expect(la, `M14: o que está retido em ${r.id}`).toBe(retidoCerto.get(r.id) ?? 0)
    }
    for (const x of await adm`select id, contestacao from cobranca where escritorio_id = ${ESC} and cliente_id = ${cliente}`) expect(x.contestacao && !x.contestacao.resposta ? 'aberta' : contestada.get(x.id) === 'aceita' ? x.contestacao?.resposta?.decisao : undefined, `M12: a contestação de ${x.id} que o cliente vê`).toBe(contestada.get(x.id))
    // E a pausa dela está de pé: é o que a régua lê.
    const abertas = await adm`select cobranca_id from pausa_regua where escritorio_id = ${ESC} and cliente_id = ${cliente} and dono = 'contestada' and encerrada_em is null order by cobranca_id`
    expect(abertas.map((x) => x.cobranca_id), 'M12: a contestação que segura a régua').toEqual([...contestada.keys()].sort())
    if (duvida && (await cobrancas()).find((x) => x.id === segunda.id)!.situacao === 'paga') duvida = false
    await nenhumPedido()
    const vivos = rs.filter((r) => !r.talvez_igual_a)
    const partes = (id: string) => rs.filter((x) => x.parte_de === id).reduce((t, x) => t + centavos(x.valor), 0)
    const paga = (r: Record<string, any>) => ((r.extras?.alocacao as { centavos: number }[] | undefined) ?? []).reduce((t, a) => t + a.centavos, 0)
    const depe = vivos.filter((r) => r.situacao === 'confirmado')
    for (const r of depe) {
      const explicado = paga(r) + Number(r.extras?.encargos_centavos ?? 0) + centavos(r.excedente) + partes(r.id)
      // O provedor avisou menos do que a baixa, e a sobra dela já tinha sido usada: a diferença é de uma pessoa decidir, e ela foi avisada.
      // Ou a cobrança já tinha saído do contas a receber, e não se refaz com o valor menor.
      const faltou = explicado > centavos(r.valor) && (await adm`select 1 from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and id like ${`fin-faltou-${r.id}-${centavos(r.valor)}%`}`).length > 0
      const avisada = faltou || explicado > centavos(r.valor) && partes(r.id) > 0 && (await adm`select 1 from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and (id like ${`fin-credito-a-mais-${r.cobranca_id}%`} or id like ${`fin-credito-a-mais-${r.id}%`})`).length > 0
      if (!avisada) expect(explicado, `M1: ${r.id} de ${r.valor} não se explica`).toBe(centavos(r.valor))
    }
    // Da já devolvida, o crédito que ficou cabe no que entrou e não voltou.
    for (const r of rs.filter((x) => x.situacao === 'estornado' && !x.parte_de && contas.has(x.id))) {
      const x = contas.get(r.id)!
      const passou = rs.filter((y) => y.parte_de === r.id && y.situacao !== 'estornado').reduce((t, y) => t + centavos(y.valor), 0) - Math.max(0, x.entrou - x.voltou.reduce((t, y) => t + y.valor, 0))
      if (passou <= 0) continue
      expect((await adm`select 1 from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and (id like ${`fin-credito-a-mais-${r.id}%`} or id like ${`fin-devolvido-a-mais-${r.id}%`})`).length, `M1: o crédito de ${r.id}, já devolvida, passa ${passou} do que ficou, e ninguém foi avisado`).toBeGreaterThan(0)
    }
    // Voltou ao cliente mais do que entrou, contado só pelo livro: a gestão leu o valor. Sem isto, um crédito já devolvido podia nascer de novo.
    for (const [id, x] of contas) {
      const passou = x.voltou.reduce((t, y) => t + y.valor, 0) - x.entrou
      if (passou <= 0) continue
      feito('voltou mais do que entrou')
      const avisos = await adm`select id, corpo from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente}`
      if (process.env.HEILD_MODELO_ROTEIRO) console.log('voltou a mais', id, passou, avisos.map((y) => `${y.id}: ${y.corpo}`))
      const lido = avisos.some((y) => (String(y.id).startsWith('fin-credito-a-mais-') || ['devolvido-a-mais', 'devolucao-dupla', 'desfeito', 'marca', 'outra-marca', 'estorno'].some((qual) => String(y.id).startsWith(`fin-${qual}-${id}`))) && String(y.corpo).includes(emReais(passou)))
      expect(lido, `M17: de ${id} voltaram ${passou} a mais do que entrou, e ninguém foi avisado`).toBe(true)
    }
    const ficou = await adm`select cobranca_id, extras->'ficou_pago' as f from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and extras ? 'ficou_pago'`
    const buracos = ficou.map((x) => ({ cobranca: x.cobranca_id as string, centavos: (x.f.alocacao as { centavos: number }[]).reduce((t, a) => t + a.centavos, 0) + Number(x.f.encargos) }))
    // A marca que caiu com o mês dela fechado fica estornada, sem a ligação com o provedor: o que ela pagava é o que ficou sem recebimento, e não se conta duas vezes.
    const caiu = (r: Record<string, any>) => {
      const raiz = r.parte_de ? rs.find((y) => y.id === r.parte_de) : r
      return raiz?.origem === 'webhook' && !raiz.id_externo
    }
    for (const x of await cobrancas()) {
      if (!refaz(x)) {
        if (!trancadaCom.has(x.id)) {
          trancadaCom.set(x.id, new Set(rs.filter((r) => r.situacao === 'estornado').map((r) => r.id)))
          // Lido uma vez, no passo em que ela sai: quem pagava o quê. O total já foi conferido com o livro enquanto ela se refazia (M15).
          const por = new Map<string, number>()
          for (const r of depe.filter((y) => y.cobranca_id === x.id)) {
            const raiz = (r.parte_de ?? r.id) as string
            const dono = escrito.has(raiz) ? raiz : 'provedor'
            por.set(dono, (por.get(dono) ?? 0) + paga(r))
          }
          levouAoSair.set(x.id, por)
        }
        expect(centavos(x.valor_pago), `M18: ${x.id} já saiu do contas a receber, e o pago dela mudou`).toBe([...levouAoSair.get(x.id)!.values()].reduce((t, v) => t + v, 0))
        const semRecebimento = ficou.filter((b) => b.cobranca_id === x.id).reduce((t, b) => t + (b.f.alocacao as { centavos: number }[]).reduce((u, a) => u + a.centavos, 0), 0)
        const dela = vivos.filter((r) => r.cobranca_id === x.id && (r.situacao === 'confirmado' || (r.situacao === 'estornado' && !trancadaCom.get(x.id)!.has(r.id) && !caiu(r))))
        expect(centavos(x.valor_pago), `M11: ${x.id} não se refaz, e tem pago o que nenhum recebimento explica`).toBe(dela.reduce((t, r) => t + paga(r), 0) + semRecebimento)
        if (semRecebimento) feito('ficou pago sem recebimento')
        continue
      }
      expect(centavos(x.valor_pago), `M2: ${x.id} não tem pago o que os recebimentos dela pagam`).toBe(depe.filter((r) => r.cobranca_id === x.id).reduce((t, r) => t + paga(r), 0))
      const [p] = await adm`select coalesce(sum(valor_pago), 0) as v from parcela where escritorio_id = ${ESC} and cobranca_id = ${x.id} and situacao <> 'cancelada'`
      expect(centavos(p!.v), `M2: as parcelas de ${x.id}`).toBe(centavos(x.valor_pago))
      expect(centavos(x.valor_pago)).toBeLessThanOrEqual(centavos(x.valor))
    }
    // Com buraco aberto, o pagamento que devia cobri-lo não deixa sobra.
    if (buracos.length && provedor !== null)
      for (const r of vivos.filter((y) => y.emissao_id === emissaoDaPrimeira && y.id_externo && y.situacao !== 'estornado')) {
        const sobra = centavos(r.situacao === 'confirmado' ? r.excedente : r.valor) + vivos.filter((x) => x.parte_de === r.id && x.situacao === 'nao_localizado').reduce((t, x) => t + centavos(x.valor), 0)
        expect(sobra, 'M11: sobrou crédito antes de cobrir o que já constava como pago').toBe(0)
      }
    const agoraNoCaixa = await caixa()
    const certo: Meses = { '2026-11': 0 - nunca['2026-11'], '2026-12': 0 - nunca['2026-12'] }
    for (const [id, x] of contas) {
      certo[x.mes] += x.entrou + (naoEntrou.get(id) ?? 0)
      for (const y of x.voltou) certo[y.mes] -= y.valor
    }
    expect({ '2026-11': agoraNoCaixa['2026-11'] - zero['2026-11'], '2026-12': agoraNoCaixa['2026-12'] - zero['2026-12'] }, 'M3: o caixa de cada mês').toEqual(certo)
    // O crédito que nasceu, menos o que se usou e o que voltou: é o dinheiro que ficou e nenhuma cobrança levou. O que voltou a mais do que entrou não vira crédito negativo: é dívida, e a gestão é avisada.
    const credito = (ok(await f(fabia, 'credito_cliente.listar', { cliente_id: cliente })).itens[0]?.credito_centavos ?? 0) as number
    const retido = [...retidoCerto].reduce((t, [, v]) => t + v, 0)
    const quadro = await cobrancas()
    /** De cada dinheiro, o que está aqui e ainda pode ser de alguma cobrança: entrou, menos o que voltou, o que já paga a segunda e o que espera a gestão. */
    const livre = (id: string) => {
      const x = contas.get(id)
      return x ? Math.max(0, x.entrou - x.voltou.reduce((t, y) => t + y.valor, 0) - (usados.get(id) ?? 0) - (retidoCerto.get(id) ?? 0)) : 0
    }
    // O que as que já saíram levam do dinheiro que está aqui. Do que era do provedor, leva o pagamento dele, em que registro estiver agora.
    const daFechada = new Map<string, number>()
    for (const por of levouAoSair.values())
      for (const [quem, valor] of por) {
        const id = quem === 'provedor' ? P?.id : quem
        if (id) daFechada.set(id, (daFechada.get(id) ?? 0) + valor)
      }
    const resta = (id: string) => Math.max(0, livre(id) - (daFechada.get(id) ?? 0))
    const naSegunda = [...usados.values()].reduce((t, v) => t + v, 0)
    // DECLARADO (BE-E7B.md, seção 23): das que ainda se refazem, quanto cada uma levou se lê do `valor_pago`, e o M15, logo abaixo, o limita pelo livro.
    const nasAbertas = quadro.filter(refaz).reduce((t, x) => t + centavos(x.valor_pago), 0) - naSegunda
    if (process.env.HEILD_MODELO_ROTEIRO) console.log(JSON.stringify({ trilha: trilha.at(-1), credito, retido, nasAbertas, naSegunda, fechadas: [...levouAoSair].map(([id, m]) => [id.slice(0, 7), ...m]), contas: [...contas].map(([id, x]) => [id.slice(0, 7), x.entrou, x.voltou.map((y) => y.valor), usados.get(id)]), rs: rs.map((r) => [r.id.slice(0, 7), r.parte_de?.slice(0, 7), r.situacao, centavos(r.valor), centavos(r.excedente), r.cobranca_id?.slice(0, 7), paga(r), r.talvez_igual_a ? '?' : '']), cob: quadro.map((x) => [x.id.slice(0, 7), x.situacao, centavos(x.valor), centavos(x.valor_pago)]) }))
    expect(credito, 'M3: o crédito não é o que entrou, menos o que voltou e o que as cobranças levaram').toBe([...contas.keys()].reduce((t, id) => t + resta(id), 0) - nasAbertas)
    // E o que cada cobrança em aberto levou é o que o roteiro pôs nela.
    for (const x of quadro.filter((y) => refaz(y) && !trancadaCom.has(y.id) && (y.id === c.id || y.id === segunda.id || y.id === terceira?.id))) {
      const nela = [...contas].filter(([, y]) => y.em === x.id).reduce((t, [id]) => t + resta(id), 0) + (x.id === segunda.id ? naSegunda : 0)
      // O crédito já separado não volta sozinho para a cobrança que reabriu: uma pessoa abate, e até lá ninguém é cobrado (M8).
      const falta = Math.min(centavos(x.valor), nela) - centavos(x.valor_pago)
      expect(falta >= 0 && falta <= credito, `M15: ${x.id} tem pago ${x.valor_pago}, e o roteiro pôs ${nela} nela`).toBe(true)
    }
    await quitadas()
    return { credito, retido }
  }

  // O que é raro no sorteio vem por rodízio, para nenhuma execução ficar sem: as seis ordens da correção, o acordo e a perda.
  const rodizio = fixo ? null : n % 5 < 2 ? { ordem: 2 * Math.floor(n / 5) + (n % 5) } : n % 10 === 3 ? 'o saldo vira acordo' : n % 10 === 8 ? 'o saldo é dado por perdido' : null
  const emParte = typeof rodizio === 'string'
  /** Também por rodízio: a marca que não dá para voltar, e a gestão diz se o que ela somou entrou. */
  const comRetido = !fixo && n % 10 === 2
  /** E os três caminhos em que o dinheiro já ficou errado sem o sorteio passar por eles (décima leitura). */
  const trajeto = fixo ? null : n % 20 === 14 || n % 20 === 19 ? 'a baixa já devolvida, e a resposta trocada' : ({ 4: 'a baixa parecida com o que falta', 7: 'a sobra usada, e a resposta trocada', 9: 'a mesma marca duas vezes' } as Record<number, string>)[n % 10] ?? null
  const baixar = async () => {
    const valor = comRetido ? V : emParte ? Math.round(V / 2) : s.um([V, Math.round(V * 0.9), Math.round(V / 2), V + 20_000])
    await baixarEm(c.id, valor)
  }
  const baixarEm = async (cobranca_id: string, valor: number, parcela_id?: string, por?: 'fora' | 'provedor' | null) => {
    const entrou_por = por === undefined ? s.um(['fora', 'provedor', null] as const) : por
    const antes = new Set((await recebimentos()).map((r) => r.id))
    trilha.push(`baixa de ${valor}, ${entrou_por ?? 'sem origem'}`)
    if (!(await tentar(await f(fabia, 'recebimento.baixar', { cobranca_id, ...(parcela_id ? { parcela_id } : {}), valor_centavos: valor, pago_em: diaPago(), meio: 'TED', pagador: 'Cliente', comprovante: 'c.pdf', entrou_por: entrou_por ?? 'fora', confirmar_outro: 'É outro pagamento' })))) return
    const id = (await recebimentos()).find((r) => !antes.has(r.id))!.id as string
    if (!entrou_por) await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${id}`
    escrito.set(id, valor)
    baixadaEm.set(id, cobranca_id)
    origem.set(id, entrou_por)
    feito('baixa')
  }
  /** Paga, a cobrança encerra o que o cliente informou. A contestação dele, não. */
  const quitadas = async () => {
    for (const x of await cobrancas()) if (x.situacao === 'paga') informada.delete(x.id)
  }
  const responder = async (qual?: 'mesmo' | 'outro') => {
    for (let i = 0; i < 4; i++) {
      const r = (await recebimentos()).find((x) => x.talvez_igual_a)
      if (!r || (!qual && s.chance(0.1))) return
      const resposta = qual ?? s.um(['mesmo', 'mesmo', 'outro'] as const)
      trilha.push(`  responde ${resposta}`)
      if (!(await tentar(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: r.id, resposta })))) return
      feito(`responder ${resposta}`)
      // Às vezes a pessoa se corrige na hora.
      if (!fixo && !qual && s.chance(0.15)) await trocar()
    }
  }
  const usarSobra = async (como: 'outra' | 'cliente') => {
    let r = (await recebimentos()).find((x) => !x.talvez_igual_a && !Number(x.credito_retido) && (x.situacao === 'nao_localizado' || (x.situacao === 'confirmado' && Number(x.excedente) > 0)))
    if (!r) return void trilha.push('  não há crédito')
    if (r.situacao === 'confirmado') {
      const q = await f(fabia, 'recebimento.separar_excedente', { recebimento_id: r.id })
      if (!(await tentar(q))) return
      r = (await recebimentos()).find((x) => x.id === q.corpo.dados.id)!
    }
    // Devolvida a sobra, o que se devolveu é ela.
    // A segunda leva até o que lhe falta; o resto continua crédito.
    const [raiz, falta] = [(r.parte_de ?? r.id) as string, await adm`select valor, valor_pago from cobranca where escritorio_id = ${ESC} and id = ${segunda.id}`.then(([x]) => centavos(x!.valor) - centavos(x!.valor_pago))]
    const valor = Math.min(centavos(r.valor), falta)
    if (await tentar(como === 'outra' ? await f(fabia, 'recebimento.vincular', { recebimento_id: r.id, cobranca_id: segunda.id }) : await devolver(r, 'Crédito devolvido'))) {
      usados.set(raiz, (usados.get(raiz) ?? 0) + (como === 'outra' ? valor : 0))
      if (como === 'outra' && !r.parte_de) inteirosNaOutra.add(raiz)
      feito(`crédito: ${como}`)
    }
  }
  const fechar = async () => {
    relogio = DEZEMBRO
    if (await tentar(await comAprovacao('fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Modelo' }, fixo ? fabia : fernanda))) {
      fechado = true
      feito('fechar o mês')
    }
  }
  const reabrir = async () => {
    ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Modelo' }))
    fechado = false
    feito('reabrir o mês')
  }
  /** Segurar derruba o que a régua já tinha pedido: nem o cartão visto antes serve. */
  const segurando = async (fazer: () => Promise<boolean>) => {
    const hoje = relogio.slice(0, 10)
    const abertos = (await passos()).filter((x) => x.situacao === 'cartao' && !segura(x.cobranca_id, hoje))
    if (!(await fazer())) return
    for (const x of abertos) {
      if (!segura(x.cobranca_id, hoje)) continue
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovado' })).status, `M8: o lembrete pedido antes ainda saiu para ${x.cobranca_id}`).not.toBe(200)
      feito('lembrete derrubado')
    }
  }
  const alvo = () => s.um([c, segunda, terceira!, terceira!])
  const informar = () => {
    const x = alvo()
    return segurando(async () => {
      if (!(await tentar(await f(fabia, 'recebimento.informar', { cobranca_id: x.id, pago_em: '2026-11-18', meio: 'TED', pagador: 'Cliente' })))) return false
      // São dias úteis de espera: dois corridos cabem sempre.
      informada.set(x.id, maisDias(relogio.slice(0, 10), 2))
      feito('informar pagamento')
      return true
    })
  }
  const pausar = () => {
    const [x, ate] = [alvo(), s.um(['2026-12-05', '2027-01-10'])]
    return segurando(async () => {
      if (!(await tentar(await f(fabia, 'cobranca.pausar_regua', { cobranca_id: x.id, ate, motivo: 'Combinado' })))) return false
      combinada.set(x.id, ate)
      feito('pausar')
      return true
    })
  }
  /** Retomar a régua sem dizer que pausa sai: sai a mais longa da equipe, nunca a contestação. */
  const retomar = async () => {
    // A dúvida da marca sem hora é do cliente inteiro, e é ela que sairia.
    if (duvida) return
    const x = alvo()
    const pode = (await tentar(await f(fabia, 'cobranca.pausar_regua', { cobranca_id: x.id, ate: null, motivo: 'Retomar' })))
    const [a, b] = [combinada.get(x.id) ?? '', informada.get(x.id) ?? '']
    const valem = [a, b].filter((d) => d >= relogio.slice(0, 10))
    if (!pode) return expect(valem.length && refaz((await cobrancas()).find((y) => y.id === x.id)!) && (await adm`select situacao from cobranca where escritorio_id = ${ESC} and id = ${x.id}`)[0]!.situacao !== 'paga', `M8: a pausa de ${x.id} podia sair`).toBeFalsy()
    if (valem.length) (a >= b ? combinada : informada).delete(x.id)
    feito('retomar a régua')
  }
  /** O próprio cliente, pelo app dele. */
  const contestar = (x: { id: string } = alvo()) => {
    return segurando(async () => {
      if (!(await tentar(await f(await entrar(app, { escritorio_id: ESC, cliente_id: cliente }), 'cobranca.contestar', { cobranca_id: x.id, motivo: 'Valor errado' })))) return false
      contestada.set(x.id, 'aberta')
      feito('contestar')
      return true
    })
  }
  /** A gestão responde: recusa, e a régua volta. Aceita depois de paga ou em acordo, a régua fica parada até a cobrança sair, com o desfecho ou sem ele. */
  const responderContestacao = async (qual?: string, dito?: 'aceita' | 'recusada') => {
    const [id, como] = [...contestada].find(([y]) => !qual || y === qual) ?? []
    if (!id) return void trilha.push('  não há contestação')
    if (como === 'aceita') return void ((await tentar(await f(fernanda, 'cobranca.registrar_desfecho', { cobranca_id: id, desfecho: 'nada_a_devolver', texto: 'Conferimos' }))) && feito('desfecho da contestação'))
    const x = (await cobrancas()).find((y) => y.id === id)!
    const resposta = dito ?? s.um(['aceita', 'recusada'])
    if (!(await tentar(await f(fernanda, 'cobranca.responder_contestacao', { cobranca_id: id, resposta, texto: 'Conferimos' })))) return
    const guarda = !['emitida', 'paga_parcial'].includes(x.situacao) && (x.situacao === 'em_acordo' || Number(x.valor_pago) > 0)
    if (resposta === 'aceita' && guarda) contestada.set(id, 'aceita')
    else contestada.delete(id)
    feito(resposta === 'aceita' ? 'aceitar a contestação' : 'responder à contestação')
  }
  /** O saldo da primeira virou acordo: a contestação sem resposta segue para ele. */
  const seguiuParaOAcordo = async () => {
    const [x] = await adm`select sucessora_id from cobranca where escritorio_id = ${ESC} and id = ${c.id} and situacao = 'em_acordo'`
    const era = contestada.get(c.id)
    if (!x?.sucessora_id || !era) return
    contestada.delete(c.id)
    contestada.set(x.sucessora_id, era)
  }
  /** Vencidas as parcelas, o acordo se quebra, e a contestação segue para a cobrança do saldo. */
  const quebrar = async () => {
    const [x] = await adm`select id from cobranca where escritorio_id = ${ESC} and cliente_id = ${cliente} and origem = 'acordo' and situacao = 'em_acordo' and sucessora_id is null`
    if (!x) return void trilha.push('  não há acordo')
    const antes = relogio
    let nova: string | null = null
    await em('2027-02-20T15:00:00Z', async () => {
      const r = await comAprovacao('acordo.quebrar', { cobranca_id: x.id, vencimento: '2027-02-26', motivo: 'Modelo' })
      if (await tentar(r)) nova = r.corpo.dados.executado.id
    })
    relogio = antes
    if (!nova) return
    if (contestada.get(x.id)) contestada.set(nova, contestada.get(x.id)!)
    contestada.delete(x.id)
    feito(contestada.has(nova) ? 'quebrar o acordo contestado' : 'quebrar o acordo')
  }
  /** A nova toma o lugar da terceira, com o que segurava a régua dela. */
  const substituir = async () => {
    const velha = terceira!.id
    const segurada = segura(velha, relogio.slice(0, 10)) && !duvida
    const r = await comAprovacao('cobranca.substituir', { cobranca_id: velha, motivo: 'Modelo', vencimento: relogio.slice(0, 10) })
    if (!(await tentar(r))) return
    const id = r.corpo.dados.executado.id as string
    const [e] = await adm`select id, chave from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${id}`
    await emitir(base, { escritorio_id: ESC, emissao_id: e!.id })
    for (const m of [combinada, informada]) if (m.has(velha)) m.set(id, m.get(velha)!)
    // Já aceita, sair daqui é o que faltava.
    if (contestada.get(velha) === 'aberta') contestada.set(id, 'aberta')
    contestada.delete(velha)
    terceira = { id, chave: e!.chave as string, emissao: e!.id as string, valor: terceira!.valor }
    feito(segurada ? 'substituir com a régua parada' : 'substituir')
  }
  /** Na segunda, marcaram e desmarcaram, sem dizer a hora. */
  const duvidar = async () => {
    const x = (await cobrancas()).find((y) => y.id === segunda.id)!
    if (duvida || !['emitida', 'paga_parcial'].includes(x.situacao) || (await adm`select 1 from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and talvez_igual_a is not null and arquivado_em is null`).length) return
    await segurando(async () => {
      const ordem = s.um([['PAYMENT_RECEIVED', 'PAYMENT_RECEIVED_IN_CASH_UNDONE'], ['PAYMENT_RECEIVED_IN_CASH_UNDONE', 'PAYMENT_RECEIVED']])
      for (const y of ordem) await avisar(y, { em_dinheiro: y === 'PAYMENT_RECEIVED', quando: null, de: segunda })
      // Marcada primeiro, ficou paga por um momento: o pagamento encerra o que o cliente tinha informado.
      if (ordem[0] === 'PAYMENT_RECEIVED') informada.delete(segunda.id)
      duvida = true
      // Se a marca chegou primeiro e uma baixa parecida já existia, a pergunta sai com ela.
      feito('marca sem hora')
      return true
    })
  }
  const pagarBoleto = async (de: { id: string; chave: string }) => {
    if ((await adm`select 1 from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and id_externo like 'asaas:%' and emissao_id = (select id from emissao_cobranca where escritorio_id = ${ESC} and chave = ${de.chave})`).length) return
    await avisar('PAYMENT_RECEIVED', { de })
    if (de === segunda) duvida = false
    feito('boleto de outra cobrança')
    await responder()
  }
  /** A régua anda num dia adiante. O que ela pede, e o que não pede. */
  const andar = async () => {
    const hoje = relogio.slice(0, 10)
    const d = s.um([maisDias(hoje, 2), '2026-12-15'])
    const antes = new Set((await passos()).map((x) => x.id))
    const { credito } = await conferir()
    const quadro = new Map((await cobrancas()).map((x) => [x.id as string, x]))
    const comPergunta = new Set((await recebimentos()).filter((r) => r.talvez_igual_a).map((r) => r.sugestao_cobranca_id))
    await em(`${d}T15:00:00Z`, () => andarRegua(base, { escritorio_id: ESC }))
    const novos = (await passos()).filter((x) => !antes.has(x.id))
    for (const x of novos) {
      const q = quadro.get(x.cobranca_id)!
      expect({ pausa: segura(x.cobranca_id, d), aberta: ['emitida', 'paga_parcial'].includes(q.situacao), credito, pergunta: comPergunta.has(x.cobranca_id) }, `M8: a régua cobrou ${x.cobranca_id} em ${d}`).toEqual({ pausa: false, aberta: true, credito: 0, pergunta: false })
    }
    for (const x of novos) pedidoEm.set(x.id, d)
    trilha.push(`  a régua andou em ${d}: ${novos.length} passo(s)`)
    if (novos.length) feito('a régua pediu')
    if ([...quadro.values()].some((q) => ['emitida', 'paga_parcial'].includes(q.situacao) && segura(q.id, d))) feito('a régua segurou')
    const cartao = novos.find((x) => x.situacao === 'cartao')
    // O aviso formal é do Administrador; o lembrete, do Financeiro.
    if (cartao && s.chance(0.3) && (await em(`${d}T16:00:00Z`, () => f(fernanda, 'aprovacao.decidir', { cartao_id: cartao.cartao_id, decisao: 'aprovado' }))).status === 200) feito('lembrete enviado')
  }
  const marcar = async (qual?: 'mesmo' | 'outro', quanto?: number) => {
    const valor = quanto ?? (qual ? V + 20_000 : emParte && !provedorJaDisse ? Math.round(V * 0.6) : s.um([V, V, Math.round(V * 0.6), V + 20_000]))
    if (fechadas()) feito('marca em cobrança que não se refaz')
    const era = provedor
    provedor = valor
    porMarca = true
    provedorJaDisse = true
    // Se já havia outra, esta a troca: a de antes cai, com volta ou sem ela.
    const [antes, cobradas, doCaixa, avisados] = [((await recebimentos()) as Record<string, any>[]).map(dinheiro), await cobrancas(), await caixa(), await semVolta()]
    await avisar('PAYMENT_RECEIVED', { em_dinheiro: true, valor })
    if ((await semVolta()) > avisados) await naoVoltou(antes, cobradas, doCaixa, era)
    else await voltou(antes)
    await largou(antes, era)
    marcada = true
    await responder(qual)
  }
  let provedorJaDisse = false
  const fechadas = () => trancadaCom.has(c.id)
  /** A marca errada, o desfazer dela e a marca certa, chegando em qualquer ordem, com respostas no meio. */
  const corrigir = async (qual?: number) => {
    const valores = [V, Math.round(V * 0.6), V + 20_000, Math.round(V * 0.3)]
    const certa = s.um(valores)
    const errada = s.um(valores.filter((x) => x !== certa))
    const avisos = [{ nome: 'errada', valor: errada, quando: hora() }, { nome: 'desfeito', valor: errada, quando: hora() }, { nome: 'certa', valor: certa, quando: hora() }]
    const ordens = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    const ordem = (qual === undefined ? s.um(ordens) : ordens[qual % 6]!).map((i) => avisos[i]!)
    trilha.push(`marca de ${errada} corrigida para ${certa}: chegam ${ordem.map((x) => x.nome).join(', ')}`)
    if (fechadas()) feito('marca em cobrança que não se refaz')
    provedorJaDisse = true
    const chegaram = new Set<string>()
    for (const x of ordem) {
      chegaram.add(x.nome)
      const era = provedor
      provedor = chegaram.has('certa') ? certa : chegaram.has('desfeito') ? null : errada
      porMarca = true
      const [antes, cobradas, doCaixa, avisados] = [((await recebimentos()) as Record<string, any>[]).map(dinheiro), await cobrancas(), await caixa(), await semVolta()]
      await avisar(x.nome === 'desfeito' ? 'PAYMENT_RECEIVED_IN_CASH_UNDONE' : 'PAYMENT_RECEIVED', { em_dinheiro: x.nome !== 'desfeito', valor: x.valor, quando: x.quando })
      if ((await semVolta()) > avisados) await naoVoltou(antes, cobradas, doCaixa, era)
      else await voltou(antes)
      await largou(antes, era)
      await conferir()
      await responder()
      await conferir()
    }
    const dela = (await recebimentos()).filter((r) => r.id_externo && r.extras?.em_dinheiro && r.emissao_id && r.emissao_id === emissaoDaPrimeira)
    expect(dela.map((r) => centavos(r.valor)), 'M9: não vale o valor da última marca').toEqual([certa])
    marcada = true
    feito(`corrigir: ${ordem.map((x) => x.nome).join(', ')}`)
  }
  const [{ id: emissaoDaPrimeira }] = (await adm`select id from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${c.id}`) as unknown as [{ id: string }]
  /** Não deu para voltar: a conta não se mexe, e a baixa fica idêntica. Exceções: sai a ligação com o provedor, a origem volta à que a pessoa disse, e o crédito que só a marca criou fica retido. */
  const naoVoltou = async (antes: ReturnType<typeof dinheiro>[], cobradas: unknown, doCaixa: Meses, era: number | null) => {
    trilha.push('  não deu para voltar')
    feito('não deu para voltar')
    // Só o que a marca cobria de cobrança já fora do contas a receber sai do caixa, com o mês aberto: isso não entrou.
    const saiu = new Map(antes.filter((x) => escrito.has(x.id) && x.id_externo && x.em_dinheiro).map((x) => [x.id as string, cobertoPor(antes, x.id)]))
    const certo = { ...doCaixa }
    for (const [id, valor] of saiu) certo[entrouEm.get(id)!] -= valor
    // A marca que a trocou, se não pode ser baixa nenhuma, já entrou, pelo valor que o provedor diz: o que ela paga, M1, M2 e M11 conferem.
    const novas = (await recebimentos()).filter((x) => x.id_externo && x.emissao_id === emissaoDaPrimeira && !x.parte_de && !x.talvez_igual_a && !antes.some((y) => y.id === x.id))
    if (novas.length) certo[fechado ? '2026-12' : '2026-11'] += provedor!
    expect([novas.length ? cobradas : await cobrancas(), await caixa()], 'M4: não deu para voltar, e a conta mudou').toEqual([cobradas, certo])
    const depois = new Map(((await recebimentos()) as Record<string, any>[]).map((r) => [r.id, dinheiro(r)]))
    for (const r of antes.filter((x) => (escrito.has(x.id) || escrito.has(x.parte_de)) && !(x.cobriu_antes && saiu.get(x.parte_de)))) {
      const agora_ = depois.get(r.id)!
      const daMarca_ = r.id_externo && r.em_dinheiro
      expect(agora_, 'M4: não deu para voltar, e a baixa mudou').toEqual({ ...r, valor: r.valor - (saiu.get(r.id) ?? 0), retido: agora_.retido, entrou_por: agora_.entrou_por, ...(daMarca_ ? { id_externo: null, emissao: null, em_dinheiro: agora_.em_dinheiro } : {}) })
      // Também a baixa de que se disse "outro" sobre a marca volta à origem de antes.
      if (escrito.has(r.id)) expect(daMarca_ ? [origem.get(r.id)] : [origem.get(r.id), r.entrou_por], 'M4: não deu para voltar, e a origem ficou a da marca').toContain(agora_.entrou_por)
    }
    prender(antes, era)
    if ([...depois.values()].some((r) => Number(r.retido) > 0)) feito('crédito retido')
  }
  /** O que a marca cobria de cobrança já fora do contas a receber sai com ela, a não ser que o mês dela já tenha fechado. */
  const cobertoPor = (antes: ReturnType<typeof dinheiro>[], id: string) => (fechado && entrouEm.get(id) === '2026-11' ? 0 : antes.filter((x) => x.parte_de === id && x.cobriu_antes).reduce((t, x) => t + x.valor, 0))
  /** A baixa ligada à marca que caiu, e não voltou, continua com o que a marca disse; e o que ela somou, e ninguém usou, espera a gestão. */
  const prender = (antes: ReturnType<typeof dinheiro>[], era: number | null) => {
    for (const r of antes) {
      if (!escrito.has(r.id) || !r.id_externo || !r.em_dinheiro) continue
      const cobriu = cobertoPor(antes, r.id)
      const [mesFechou, usada] = [fechado && entrouEm.get(r.id) === '2026-11', (usados.get(r.id) ?? 0) > 0]
      if (era! - cobriu !== escrito.get(r.id)) expect(mesFechou || usada || fechadas() || (voltaram(r.id) > 0 && !inteiras(r.id)), `M16: ${r.id} não voltou ao de antes da marca, e o roteiro não sabe por quê`).toBe(true)
      presa.set(r.id, era! - cobriu)
      // Com o mês dela fechado, o que a marca cobria de cobrança já fora do contas a receber fica nesta baixa: quem leva é ela, e não mais o provedor.
      if (mesFechou) {
        let cobria = era!
        for (const por of levouAoSair.values()) {
          const passa = Math.min(cobria, por.get('provedor') ?? 0)
          if (!passa) continue
          por.set('provedor', por.get('provedor')! - passa)
          por.set(r.id, (por.get(r.id) ?? 0) + passa)
          cobria -= passa
        }
      }
      // A baixa que ainda não pagou nada está livre inteira; da já devolvida, só o crédito que a marca criou.
      const livre = (r.situacao === 'estornado' ? 0 : r.situacao === 'nao_localizado' ? r.valor : r.excedente) + antes.filter((x) => x.parte_de === r.id && x.situacao === 'nao_localizado').reduce((t, x) => t + x.valor, 0)
      retidoCerto.set(r.id, Math.min(livre, Math.max(0, era! - cobriu - escrito.get(r.id)!)))
    }
  }
  /** A baixa que a marca largou, e voltou, é a que a pessoa escreveu, também a já devolvida: o que voltou ao cliente está em `saidas`, e não muda. */
  const voltou = async (antes: ReturnType<typeof dinheiro>[]) => {
    const ligadas = new Set((await recebimentos()).filter((r) => r.id_externo).map((r) => r.id))
    for (const r of antes) if (escrito.has(r.id) && r.id_externo && !ligadas.has(r.id)) for (const m of [presa, retidoCerto]) m.delete(r.id)
  }
  /** O recebimento que só existia pelo aviso caiu. O que já tinha voltado ao cliente saiu mesmo; com o mês fechado, ele sai no de agora. */
  const largou = async (antes: ReturnType<typeof dinheiro>[], era: number | null) => {
    const x = antes.find((r) => r.id_externo && r.emissao === emissaoDaPrimeira && !r.parte_de)
    if (!x || escrito.has(x.id) || x.pergunta || onde((await recebimentos()) as Regs)?.id === x.id) return
    usados.delete(x.id)
    // O que já tinha caído uma vez continua valendo o que valia: a marca que veio depois também saiu.
    if (inteiras(x.id)) fosseis.set(x.id, fosseis.get(x.id) ?? era!)
    else if (fechado && entrouEm.get(x.id) === '2026-11') {
      fosseis.set(x.id, era!)
      saidas.set(x.id, [...(saidas.get(x.id) ?? []), { valor: era!, mes: mesDeAgora(), inteira: true }])
    } else if (voltaram(x.id)) fosseis.set(x.id, 0)
  }
  /** Quem respondeu errado troca a resposta: a baixa volta a ser a que a pessoa escreveu, e o que o provedor disse volta a ser outro, ou o contrário. */
  const trocar = async () => {
    const r = (await recebimentos()).find((x) => x.extras?.respondido && x.id_externo && !x.talvez_igual_a)
    if (!r) return void trilha.push('  não há resposta')
    const resposta = r.extras.respondido.resposta === 'mesmo' ? 'outro' : 'mesmo'
    // O provedor devolveu o pagamento: o que dele tinha pago a segunda já caiu.
    if (reembolsado) for (const m of [usados, retidoCerto]) m.delete(r.id)
    trilha.push(`  troca a resposta para ${resposta}`)
    const antes = ((await recebimentos()) as Record<string, any>[]).map(dinheiro)
    if (!(await tentar(await f(fabia, 'recebimento.trocar_resposta', { recebimento_id: r.id, resposta, motivo: 'Modelo' })))) return
    await voltou(antes)
    // Juntado à baixa, o que já voltou deste pagamento é dela; a cobrança que ele tinha pago sozinho reabre, porque a baixa paga a dela.
    const agora_ = onde((await recebimentos()) as Regs)?.id as string | undefined
    if (resposta === 'mesmo' && agora_ && agora_ !== r.id) {
      if (saidas.has(r.id)) saidas.set(agora_, [...(saidas.get(agora_) ?? []), ...saidas.get(r.id)!])
      for (const m of [usados, saidas]) m.delete(r.id)
    }
    feito(`trocar para ${resposta}`)
  }
  /** Um dinheiro lançado à mão numa parcela do acordo. */
  const baixarNoAcordo = async () => {
    const [p] = await adm`select p.id, p.cobranca_id, p.valor from parcela p join cobranca x on x.escritorio_id = p.escritorio_id and x.id = p.cobranca_id where p.escritorio_id = ${ESC} and x.cliente_id = ${cliente} and x.situacao = 'em_acordo' and x.sucessora_id is null and p.situacao = 'aberta' order by p.numero limit 1`
    if (!p) return void trilha.push('  não há acordo')
    await baixarEm(p.cobranca_id, s.um([centavos(p.valor), Math.round(centavos(p.valor) / 2)]), p.id)
    feito('baixa no acordo')
  }
  const decidirRetido = async (dito?: boolean) => {
    const r = (await recebimentos()).find((x) => Number(x.credito_retido) > 0 && x.situacao !== 'estornado')
    if (!r) return
    const entrou = dito ?? (comRetido ? n % 20 === 2 : s.chance(0.5))
    trilha.push(`  o retido ${entrou ? 'entrou' : 'nunca entrou'}`)
    if (!(await tentar(await f(fernanda, 'recebimento.decidir_retido', { recebimento_id: r.id, entrou, motivo: 'Modelo' })))) return
    feito(`retido: ${entrou ? 'entrou' : 'não entrou'}`)
    // Entrou: é da baixa, como se a pessoa a tivesse escrito assim. Nunca entrou: sai do valor dela, e do caixa de hoje.
    // Quanto há de retido na baixa inteira já se conferiu com o roteiro (M14): aqui se decide a parte que está neste registro.
    const [id, valor] = [(r.parte_de ?? r.id) as string, Math.min(centavos(r.credito_retido), r.situacao === 'confirmado' ? centavos(r.excedente) : centavos(r.valor))]
    retidoCerto.set(id, retidoCerto.get(id)! - valor)
    if (entrou) escrito.set(id, escrito.get(id)! + valor)
    else {
      expect(!!r.id_externo && provedor !== null, 'M14: "nunca entrou" do que o provedor diz agora que entrou').toBe(false)
      presa.set(id, presa.get(id)! - valor)
      naoEntrou.set(id, (naoEntrou.get(id) ?? 0) + valor)
      nunca[mesDeAgora()] += valor
    }
  }
  /** A marca sai: pelo desfazer, ou porque o boleto foi pago (ou pago e devolvido). */
  const tirar = async (como: 'desfeito' | 'boleto' | 'devolvido', quanto = V, qual?: 'mesmo') => {
    const antes = ((await recebimentos()) as Record<string, any>[]).map(dinheiro)
    const ligadas = new Set(antes.filter((r) => r.id_externo).map((r) => r.id))
    const cobradas = await cobrancas()
    const [avisos, doCaixa] = [await semVolta(), await caixa()]
    const trancadas = new Set(cobradas.filter((x) => !refaz(x)).map((x) => x.id as string))
    const era = provedor
    provedor = como === 'desfeito' ? null : quanto
    porMarca = como === 'desfeito'
    if (como === 'devolvido') reembolsado = mesDeAgora()
    await avisar(como === 'desfeito' ? 'PAYMENT_RECEIVED_IN_CASH_UNDONE' : como === 'boleto' ? 'PAYMENT_RECEIVED' : 'PAYMENT_REFUNDED', como === 'boleto' && quanto !== V ? { valor: quanto } : {})
    if (como !== 'desfeito') boleto = true
    // O boleto pagou a cobrança inteira antes de ser devolvido, no mesmo aviso: ela encerrou o que o cliente informou. A contestação dele continua.
    if (como === 'devolvido' && !trancadas.has(c.id) && !onde((await recebimentos()) as Regs)?.talvez_igual_a) informada.delete(c.id)
    const depois = new Map(((await recebimentos()) as Record<string, any>[]).map((r) => [r.id, dinheiro(r)]))
    const naoDeu = (await semVolta()) > avisos
    for (const r of antes) if (escrito.has(r.id) && r.cobranca && trancadas.has(r.cobranca)) expect(depois.get(r.id)?.cobranca, 'M5: a baixa saiu da cobrança que não se refaz').toBe(r.cobranca)
    if (naoDeu && como === 'desfeito') {
      // O boleto pago ou devolvido pode ser, em seguida, a própria baixa: aí ela muda por ele.
      await naoVoltou(antes, cobradas, doCaixa, era)
    } else if (naoDeu) {
      prender(antes, era)
      trilha.push('  não deu para voltar')
      feito('não deu para voltar')
    } else if (marcada && como === 'desfeito') {
      for (const [id, valor] of escrito) {
        const r = depois.get(id)
        // A que uma marca anterior deixou sem volta não é assunto desta.
        if (r) expect([r.valor === presa.get(id) && !ligadas.has(id) ? valor : r.valor, r.entrou_por, r.id_externo, ligadas.has(id) && r.respondido?.aviso ? 'com resposta' : 'sem resposta'], 'M4: a baixa não voltou ao que a pessoa escreveu, e ninguém foi avisado').toEqual([valor, origem.get(id) ?? null, null, 'sem resposta'])
      }
    }
    feito(`tirar a marca: ${como}`)
    if (!naoDeu) await voltou(antes)
    await largou(antes, era)
    marcada = false
    await conferir()
    await responder(qual)
  }

  if (trajeto === 'a baixa parecida com o que falta') {
    trilha.push(trajeto)
    // A baixa e a marca são dois dinheiros; o resto sai do contas a receber; e chega outro aviso, que pode ser a baixa.
    await baixarEm(c.id, Math.round(V / 2), undefined, s.um(['provedor', null]))
    await marcar('outro', Math.round(V * 0.3))
    await conferir()
    const saida = s.um(['cobranca.propor_acordo', 'cobranca.baixar_perda'] as const)
    trilha.push(`  ${saida}`)
    if (await tentar(await comAprovacao(saida, saida === 'cobranca.propor_acordo' ? { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2027-01-11' } : { cobranca_id: c.id, motivo: 'Modelo' }))) feito(trajeto)
    await conferir()
    if (s.chance(0.5)) await marcar(undefined, V)
    else await tirar('boleto')
    await conferir()
  } else if (trajeto === 'a sobra usada, e a resposta trocada') {
    trilha.push(trajeto)
    await baixarEm(c.id, V + 20_000)
    // Igual à baixa, ou um pouco maior: aí a troca muda o valor dela.
    await marcar('mesmo', s.um([V + 20_000, V + 20_000, V + 30_000]))
    await conferir()
    await usarSobra(s.um(['outra', 'cliente'] as const))
    await conferir()
    await trocar()
    feito(trajeto)
    await conferir()
    // E de volta: a pessoa se enganou ao trocar.
    if (n % 20 === 17) {
      await trocar()
      await conferir()
    }
  } else if (trajeto === 'a baixa já devolvida, e a resposta trocada') {
    trilha.push(trajeto)
    const valor = s.um([V, Math.round(V / 2), V + 20_000])
    await baixarEm(c.id, valor, undefined, 'provedor')
    const id = [...escrito.keys()][0]!
    ok(await devolver((await recebimentos()).find((r) => r.id === id)!, 'Devolvido'))
    await conferir()
    // Com outra TED pagando a cobrança, o que a resposta cria é crédito livre; sem ela, paga a cobrança que reabriu.
    // Metade destes roteiros vai certo ao caso que importa, o crédito já devolvido; a outra metade sorteia.
    const certo = n % 20 === 14
    if (s.chance(0.7) || certo) await baixarEm(c.id, V, undefined, 'fora')
    await tirar('boleto', valor + s.um([20_000, 35_000]), 'mesmo')
    await conferir()
    const ligada = () => recebimentos().then((rs) => (onde(rs as Regs)?.id === id ? 'ligada' : 'solta'))
    if ((await ligada()) === 'ligada') {
      const saidaDela = certo ? 'cliente' : s.um(['cliente', 'outra', null] as const)
      if (saidaDela) await usarSobra(saidaDela)
      await conferir()
      const usou = voltaram(id) > valor ? 'o crédito já devolvido' : (usados.get(id) ?? 0) > 0 ? 'o crédito já abatido' : 'o crédito livre'
      await trocar()
      // Se o crédito que a resposta criou já saiu, a resposta não se troca mais: ele nasceria outra vez.
      feito(`baixa já devolvida, ${usou}: a troca ${(await ligada()) === 'ligada' ? 'não vale' : 'vale'}`)
      await conferir()
    }
  } else if (trajeto === 'a mesma marca duas vezes') {
    trilha.push(trajeto)
    await baixarEm(c.id, V + 20_000)
    for (const fecha of [true, s.chance(0.5)]) {
      await marcar('mesmo', V + 30_000)
      await conferir()
      // Com outra marca ligada, "nunca entrou" do que ficou da primeira é recusado.
      if (!fecha || s.chance(0.5)) await decidirRetido(false)
      await conferir()
      if (fecha) await fechar()
      await tirar('desfeito')
      if (fechado) await reabrir()
      await conferir()
      if (s.chance(0.3)) await decidirRetido()
      await conferir()
    }
    feito(trajeto)
  }
  // Contestada antes de tudo: a marca paga, cai e troca, e só a gestão a encerra. Sem isto, o sorteio quase nunca a faz ser paga.
  const virarAcordo = async () => {
    if (!(await tentar(await comAprovacao('cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2027-01-11' })))) return
    feito('acordo')
    await seguiuParaOAcordo()
    if (!fixo && s.chance(0.6)) await baixarNoAcordo()
    if (!fixo && n % 20 === 3) await quebrar()
  }
  if (!fixo && (n % 10 < 2 || n % 20 === 3)) await contestar(c)
  // A contestação que segue o acordo e a quebra dele não fica por conta do sorteio: numa parte, antes de qualquer pagamento.
  if (!fixo && n % 20 === 14) {
    trilha.push('a equipe pausa e retoma')
    await pausar()
    await retomar()
    await conferir()
  }
  if (!fixo && n % 40 === 3) {
    trilha.push('o saldo contestado vira acordo')
    await virarAcordo()
    await conferir()
  }
  // Sem baixa nenhuma, é a marca que paga a parte que fica quando o saldo vira acordo ou perda.
  if (!trajeto && (!emParte || n % 20 < 10)) await baixar()
  if (!emParte && s.chance(0.3) && !comRetido) await baixar()
  if (!comRetido && !emParte && s.chance(0.15) && escrito.size) {
    trilha.push('a baixa é devolvida')
    await tentar(await devolver((await recebimentos()).find((r) => r.id === [...escrito.keys()][0])!, 'Devolvido'))
  }
  await conferir()
  // Depois do acordo e da perda vem sempre outra marca, ou o boleto: é ela que encontra a cobrança que não se refaz.
  const voltas = emParte ? 2 : s.um([1, 1, 2])
  if (comRetido) {
    trilha.push('marca a mais, o mês fecha, e ela é desfeita')
    await marcar('mesmo')
    await conferir()
    await fechar()
    await tirar('desfeito')
    if (fechado) await reabrir()
    if (n % 40 === 12) {
      // O boleto vem com o que a marca tinha somado, e é a baixa: o provedor confirmou, e "nunca entrou" não o tira.
      await tirar('boleto', V + 20_000, 'mesmo')
      await conferir()
      feito('boleto por cima do retido')
    }
    await decidirRetido()
    await conferir()
  }
  for (let v = 0; v < voltas && !boleto; v++) {
    const de_vez = v === 0 && typeof rodizio === 'object' ? rodizio?.ordem : undefined
    if (de_vez !== undefined || (v > 0 && !fixo && s.chance(0.4))) await corrigir(de_vez)
    else {
      trilha.push('marcada em dinheiro')
      await marcar()
    }
    await conferir()
    const entre: Record<string, () => Promise<unknown>> = {
      'o saldo vira acordo': virarAcordo,
      'o saldo é dado por perdido': async () => tentar(await comAprovacao('cobranca.baixar_perda', { cobranca_id: c.id, motivo: 'Modelo' })).then((x) => x && feito('perda')),
      'o mês fecha': async () => (fechado ? undefined : fechar()),
      'o mês reabre': async () => (fechado ? reabrir() : undefined),
      'o crédito paga a segunda': () => usarSobra('outra'),
      'o crédito volta ao cliente': () => usarSobra('cliente'),
      ...(fixo
        ? {}
        : {
            'o cliente informa um pagamento': informar,
            'alguém combina uma pausa': pausar,
            'o cliente contesta': () => contestar(),
            'a equipe retoma a régua': retomar,
            'o acordo é quebrado': quebrar,
            'a gestão responde à contestação': () => responderContestacao(),
            'a terceira é substituída': substituir,
            'a segunda é marcada e desmarcada, sem hora': duvidar,
            'o boleto da segunda é pago': () => pagarBoleto(segunda),
            'o boleto da terceira é pago': () => pagarBoleto(terceira!),
            'a régua anda': andar,
            'a régua anda de novo': andar,
            'a gestão decide o retido': () => decidirRetido(),
            'a resposta é trocada': trocar,
            'uma parcela do acordo recebe baixa': baixarNoAcordo,
            'a marca é corrigida': () => corrigir(),
          }),
    }
    let primeiro = true
    for (let i = Math.max(emParte ? 1 : 0, s.um(fixo ? [0, 1, 2, 3] : [0, 2, 3, 4, 6])); i > 0; i--) {
      const nome = v === 0 && emParte && primeiro ? rodizio : s.um(Object.keys(entre))
      primeiro = false
      trilha.push(`entre: ${nome}`)
      await entre[nome]!()
      await conferir()
    }
    const como = emParte && v === 0 ? 'desfeito' : s.um(['desfeito', 'desfeito', 'boleto', 'devolvido'] as const)
    // Aceita com a cobrança paga, e só então o dinheiro volta: a régua não pode cobrar quem tinha razão. Algumas ficam sem resposta.
    const dito = n % 10 === 1 ? 'aceita' : n % 10 === 0 && n % 20 < 10 ? 'recusada' : null
    if (!fixo && dito && contestada.get(c.id) === 'aberta') await responderContestacao(c.id, dito)
    trilha.push(`tira a marca: ${como}`)
    await tirar(como)
    await conferir()
    if (!fixo) {
      if (s.chance(0.5)) await decidirRetido()
      await conferir()
      await andar()
      await conferir()
    }
  }
  if (fechado) {
    trilha.push('o mês reabre')
    await reabrir()
  }
  if (!boleto && s.chance(0.5)) {
    trilha.push('o boleto é pago')
    if (fechadas()) feito('marca em cobrança que não se refaz')
    const era = provedor
    provedor = V
    porMarca = false
    const antes = ((await recebimentos()) as Record<string, any>[]).map(dinheiro)
    await avisar('PAYMENT_RECEIVED')
    await voltou(antes)
    await largou(antes, era)
    await conferir()
    await responder()
    await conferir()
  }
  // E o provedor devolve o boleto depois, com o que dele já se usou ou já voltou.
  if (!fixo && provedor !== null && !porMarca && !reembolsado && n % 3 === 0) {
    trilha.push('o provedor devolve o boleto')
    if (inteiras(onde((await recebimentos()) as Regs)?.id)) feito('devolvido aqui e no provedor')
    reembolsado = mesDeAgora()
    await avisar('PAYMENT_REFUNDED', { valor: provedor })
    await conferir()
    feito('o provedor devolve o boleto')
    if (n % 2) {
      await trocar()
      await conferir()
    }
  }
  trilha.push('fim: tudo volta ao cliente')
  for (let i = 0; i < 4 && (await recebimentos()).some((x) => Number(x.credito_retido) > 0 && x.situacao !== 'estornado'); i++) await decidirRetido()
  for (let i = 0; i < 6; i++) {
    const r = (await recebimentos()).find((x) => x.talvez_igual_a)
    if (!r) break
    const pedir = (resposta: string) => f(fabia, 'recebimento.resolver_duvida', { recebimento_id: r.id, resposta })
    if ((await pedir('mesmo')).status !== 200) ok(await pedir('outro'))
    await conferir()
  }
  // Já voltou mais do que o provedor disse que entrou: a gestão foi avisada (M1), e não há o que devolver.
  const semNada = new Set<string>()
  for (let i = 0; i < 12; i++) {
    // As partes primeiro: o que sobrou de um pagamento, e já se usou, segura a devolução dele.
    const rs = (await recebimentos()).filter((x) => (x.situacao === 'confirmado' || x.situacao === 'nao_localizado') && !semNada.has(x.id))
    const r = rs.find((x) => x.parte_de) ?? rs[0]
    if (!r) break
    const q = await devolver(r, 'Fim do modelo')
    if (q.status === 422 && mensagem(q).includes('não há mais o que estornar')) {
      semNada.add(r.id)
      trilha.push('  já tinha voltado tudo')
    } else {
      ok(q)
    }
  }
  const { credito, retido } = await conferir()
  expect([credito, retido], 'M6: devolvido tudo, e sobrou crédito').toEqual([0, 0])
  for (const x of await cobrancas()) if (refaz(x) && !semNada.size) expect(centavos(x.valor_pago), `M6: devolvido tudo, e ${x.id} ainda tem pagamento`).toBe(0)
  await adm`update cobranca set regua_pausada_ate = '2027-12-31' where escritorio_id = ${ESC} and cliente_id = ${cliente}`
  relogio = HOJE
  return trilha.some((x) => x.includes('não deu para voltar'))
}

describe('teste por modelo: o dinheiro que entra', () => {
  /** Corre os roteiros e devolve quantos tiveram alguém errando. */
  async function correr(roteiros: [semente: number, n: number][], qual = roteiro): Promise<number> {
    const falhas: string[] = []
    let comErro = 0
    for (const [semente, n] of roteiros) {
      const trilha: string[] = []
      try {
        comErro += (await qual(semente, n, trilha)) ? 1 : 0
      } catch (e) {
        // Impressa na hora: um tempo estourado não esconde a semente.
        console.error(`falhou: semente ${semente}, roteiro ${n}`)
        falhas.push(`semente ${semente}, roteiro ${n}: ${e instanceof Error ? e.message.split('\n').slice(0, 12).join('\n') : String(e)}\n${trilha.join('\n')}`)
        relogio = DEZEMBRO
        definirRelogio(() => new Date(relogio))
        await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'O roteiro falhou com o mês fechado' })
        relogio = HOJE
        await adm`update cobranca set regua_pausada_ate = '2027-12-31' where escritorio_id = ${ESC}`
        await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and cliente_id like 'cli-modelo-%' and talvez_igual_a is not null and arquivado_em is null`
        if (falhas.length >= 5) break
      }
    }
    expect(falhas.join('\n\n'), `${falhas.length} roteiro(s) falharam`).toBe('')
    return comErro
  }
  if (SO !== null && process.env.HEILD_MODELO_MARCA) {
    it(`marca em dinheiro, roteiro ${SO}, semente ${SEMENTE}`, async () => void (await correr([[SEMENTE, SO]], roteiroDaMarca)), 120_000)
    return
  }
  if (SO !== null) {
    it(`roteiro ${SO}, semente ${SEMENTE}`, async () => void (await correr([[SEMENTE, SO]])), 120_000)
    return
  }
  it('os roteiros que já acharam defeito', async () => void (await correr(FIXOS)), 120_000)
  let comErro = 0
  const cada = Math.ceil(ROTEIROS / PARTES)
  it.each(Array.from({ length: PARTES }, (_, i) => [i + 1]))(`roteiros sorteados, semente ${SEMENTE}, parte %i de ${PARTES}`, async (parte) => {
    comErro += await correr(Array.from({ length: Math.min(cada, ROTEIROS - (parte - 1) * cada) }, (_, i) => [SEMENTE, (parte - 1) * cada + i]))
  }, 300_000)
  it('os roteiros da marca que já acharam defeito', async () => void (await correr(FIXOS_DA_MARCA, roteiroDaMarca)), 120_000)
  let semVolta = 0
  const daMarca = Math.ceil(ROTEIROS / 2)
  it.each([1, 2])(`a marca em dinheiro e o que acontece antes de ela ser desfeita, semente ${SEMENTE}, parte %i de 2`, async (parte) => {
    semVolta += await correr(Array.from({ length: daMarca }, (_, i) => [SEMENTE, i]).filter(([, i]) => i! % 2 === parte - 1) as [number, number][], roteiroDaMarca)
  }, 300_000)
  it('o sorteio da marca passa pelo caso em que não dá para voltar', () => {
    if (ROTEIROS >= 100) expect(semVolta).toBeGreaterThan(0)
  })
  // Um passo que o sistema recusa sempre não confere nada: cada um tem de dar certo um mínimo de vezes.
  it('cada passo do roteiro da marca deu certo vezes bastantes, o mês fechou, e a régua pediu e segurou', () => {
    const passos = ['baixa', 'responder mesmo', 'responder outro', 'crédito: outra', 'crédito: cliente', 'fechar o mês', 'reabrir o mês', 'acordo', 'perda', 'informar pagamento', 'pausar', 'retomar a régua', 'quebrar o acordo contestado', 'boleto por cima do retido', 'o provedor devolve o boleto', 'contestar', 'responder à contestação', 'aceitar a contestação', 'marca sem hora', 'a baixa parecida com o que falta', 'a sobra usada, e a resposta trocada', 'a mesma marca duas vezes', 'baixa já devolvida, o crédito já devolvido: a troca não vale', 'voltou mais do que entrou', 'baixa no acordo', 'trocar para outro', 'trocar para mesmo', 'boleto de outra cobrança', 'a régua pediu', 'a régua segurou', 'lembrete enviado', 'não deu para voltar', 'crédito retido', 'retido: entrou', 'retido: não entrou', 'ficou pago sem recebimento', 'marca em cobrança que não se refaz', 'tirar a marca: desfeito', 'tirar a marca: boleto', 'tirar a marca: devolvido', ...['errada, desfeito, certa', 'errada, certa, desfeito', 'desfeito, errada, certa', 'desfeito, certa, errada', 'certa, errada, desfeito', 'certa, desfeito, errada'].map((x) => `corrigir: ${x}`)]
    if (process.env.HEILD_MODELO_CONTAGEM) console.log(JSON.stringify(Object.fromEntries([...feitos].sort())))
    if (ROTEIROS < 100) return
    const minimo = Math.max(1, Math.floor(ROTEIROS / 100))
    expect(passos.filter((x) => (feitos.get(x) ?? 0) < minimo), `menos de ${minimo}: ${JSON.stringify(Object.fromEntries(feitos))}`).toEqual([])
  })
  it('o sorteio exercita os dois lados: gente que acerta e gente que erra', () => {
    if (ROTEIROS < 100) return
    expect(comErro).toBeGreaterThan(ROTEIROS * 0.15)
    expect(comErro).toBeLessThan(ROTEIROS * 0.85)
  })
})
