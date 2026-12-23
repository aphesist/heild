import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, type Processos } from '@heild/processos'
import { agora, andarRegua, cobrarAvisos, definirRelogio, emitir, extensaoFinanceiro, hashDeSegredo, portaLocal, processarAviso, provedores, type Base } from '@heild/financeiro'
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
 *   I1 o caixa é a soma dos movimentos reais conhecidos, menos as devoluções;
 *   I2 cobrança coberta por pagamentos de pé não reabre nem recebe régua;
 *   I3 o crédito do cliente é o que ele pagou a mais, nunca negativo, e sempre se abate ou se devolve;
 *   I4 com dúvida aberta não sai aviso formal, 2ª via, acordo nem perda;
 *   I5 o que está em dúvida fica fora do caixa e à vista no fechamento.
 * Quando a pessoa declara ou responde errado, o caixa pode divergir: aí se exige que o sistema avise ou pergunte.
 *
 * Repetir uma falha: `HEILD_MODELO_SEMENTE=<semente> HEILD_MODELO_ROTEIRO=<n> npx vitest run test/financeiro-modelo.test.ts`.
 */
const SEMENTE = Number(process.env.HEILD_MODELO_SEMENTE ?? 20261223)
const ROTEIROS = Number(process.env.HEILD_MODELO_ROTEIROS ?? 200)
const SO = process.env.HEILD_MODELO_ROTEIRO ? Number(process.env.HEILD_MODELO_ROTEIRO) : null

const ESC = 'esc-andrade'
const HOJE = '2026-11-23T15:00:00Z'
const VENCIDA = '2026-12-15T15:00:00Z'
const TARIFA = 199
const adm = sqlAdmin()
const SEGREDO = 'segredo-do-modelo'
const asaas = new AsaasSimulado()
let dono: Processos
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
async function comAprovacao(nome: string, e: Record<string, unknown>): Promise<Chamada> {
  const r = await f(fabia, nome, e)
  return r.status === 202 ? f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }) : r
}
const em = async <T>(quando: string, fazer: () => Promise<T>): Promise<T> => {
  definirRelogio(() => new Date(quando))
  try {
    return await fazer()
  } finally {
    definirRelogio(() => new Date(HOJE))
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
const caixa = async () => (await adm`select financeiro_resultado(${ESC}, '2026-11') as r`)[0]!.r.recebido_centavos as number

beforeAll(async () => {
  LIMITES.equipe.porMinuto = 1_000_000
  inicio = (await adm`select now() as t`)[0]!.t as Date
  definirRelogio(() => new Date(HOJE))
  definirRelogioDosCartoes(agora)
  dono = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao() })
  p = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, processos: p, relogios: false })
  await extensaoFinanceiro().criarFilas!({ boss: dono.boss } as never)
  base = { sql: p.sql, boss: p.boss, eventos: p.eventos, conectores: portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => asaas.http(r) }), notas: null, cartoes: cartoesDoSistema('Financeiro') }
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
  /** Devolvido pelo provedor, e não pelo escritório. */
  estornado?: boolean
}
type Erro = 'origem_do_direto' | 'origem_do_boleto' | 'resposta_do_extrato' | 'resposta_da_duvida' | 'repasse_sem_nome' | 'linha_trocada' | 'cruzado'

async function roteiro(n: number, trilha: string[]) {
  const s = sorteio(SEMENTE * 1000 + n)
  const nome = `Zx${String(n).padStart(4, '0')} Modelo`
  const cliente = `cli-modelo-${n}`
  await adm`insert into cliente select (jsonb_populate_record(c, ${adm.json({ id: cliente, codigo: `MOD-${n}`, nome, documento: cnpj(n) })})).* from cliente c where escritorio_id = ${ESC} and id = 'c2'`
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

  const P: Movimento = { valor: V, dia: s.um(['2026-11-16', '2026-11-18', '2026-11-20']), baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0 }
  const D: Movimento = { valor: s.um([V, V, V - TARIFA, Math.round(V * 0.9), Math.round(V / 2)]), dia: s.um(['2026-11-03', '2026-11-16', '2026-11-19']), baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0 }
  // O boleto da segunda cobrança, pago junto em alguns roteiros: o repasse soma os dois.
  const P2: Movimento | null = s.chance(0.3) ? { valor: segunda.valor, dia: P.dia, baixa: null, aviso: false, extrato: null, linha: null, devolvido: false, em_parte: 0 } : null
  const erros = new Set<Erro>()
  /** O extrato que não diz de quem é o crédito. */
  const mudo = { D: s.chance(0.15), P: s.chance(0.15) }
  trilha.push(`cobrança de ${V}; direto de ${D.valor} em ${D.dia}; boleto em ${P.dia}${P2 ? ', e o da segunda junto' : ''}${mudo.D ? '; direto sem nome no extrato' : ''}${mudo.P ? '; repasse sem nome no extrato' : ''}`)

  const recebimentos = () => adm`select * from recebimento where escritorio_id = ${ESC} and cliente_id = ${cliente} and arquivado_em is null order by criado_em, id`
  const cobranca = async (id: string) => (await adm`select situacao, valor_pago from cobranca where escritorio_id = ${ESC} and id = ${id}`)[0]!
  const alertas = async () => (await adm`select id from notificacao where escritorio_id = ${ESC} and cliente_id = ${cliente} and id like 'fin-%'`).length
  const esperando = async () => (await recebimentos()).find((r) => r.talvez_igual_a)
  const passos = async (id: string) => (await adm`select count(*)::int as n from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${id}`)[0]!.n as number
  const avisar = async (event: string, chave: string, dia: string) => {
    const r = await app.inject({ method: 'POST', url: caminho, payload: asaas.evento(event, chave, { pago_em: dia, id: `evt_${event}_${chave}_${trilha.length}` }), headers: { 'content-type': 'application/json', 'asaas-access-token': SEGREDO } })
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
      if (!novo && valor === sabido(m) && velha?.situacao !== 'estornado') expect(r.status, `aceitou o mesmo dinheiro duas vezes: ${mensagem(r)}`).toBe(422)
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
      m.linha ??= await importar(`M${n}${tag}`, m.dia === '2026-11-20' ? '2026-11-21' : m.dia, tag === 'P' ? m.valor - TARIFA : m.valor, mudo[tag] ? 'CREDITO EM CONTA' : tag === 'P' ? 'TED ASAAS GESTAO FINANCEIRA' : `TED ${nome.toUpperCase()}`)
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
      if (!P.devolvido) P.aviso = true
      if (erros.has('resposta_do_extrato') || (erros.size && (await esperando()))) erros.add('cruzado')
    } },
    { nome: 'aviso do boleto da segunda', pode: () => !!P2 && !P2.aviso, fazer: async () => {
      await avisar('PAYMENT_RECEIVED', segunda.chave, P2!.dia)
      P2!.aviso = true
    } },
    { nome: 'repasse somado', pode: () => !!P2 && P2.extrato === null && !P.devolvido, fazer: async () => {
      P2!.linha ??= await importar(`M${n}S`, '2026-11-21', P.valor + P2!.valor - 2 * TARIFA, 'TED ASAAS GESTAO FINANCEIRA')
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
    { nome: 'devolução do boleto pelo provedor', pode: () => !P.devolvido && (P.aviso || !!P.baixa || P.extrato !== null || s.chance(0.3)), fazer: async () => {
      // O repasse sem nome já conciliado: se era este dinheiro, só uma pessoa sabe. O sistema avisa.
      if (mudo.P && P.extrato !== null) erros.add('repasse_sem_nome')
      await avisar('PAYMENT_REFUNDED', c.chave, P.dia)
      P.aviso = true
      P.devolvido = true
      P.estornado = true
    } },
    { nome: 'devolução do crédito direto, pelo escritório', pode: () => conhecido(D) && !D.devolvido && erros.size === 0, fazer: async () => {
      const rs = await recebimentos()
      const r = rs.find((x) => x.lancamento_id === D.linha && D.extrato !== null) ?? rs.find((x) => x.id === D.baixa?.id)
      if (!r) throw new Error('o crédito direto sumiu')
      const q = await comAprovacao('recebimento.estornar', { recebimento_id: r.id, motivo: 'Devolvido ao cliente' })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      D.devolvido = true
    } },
    { nome: 'resposta da dúvida', pode: () => true, fazer: async () => {
      const r = await esperando()
      if (!r) return void trilha.push('  não há dúvida')
      // A baixa é mesmo do boleto? Só se a pessoa a registrou como P, ou se o repasse conciliado é ela.
      const certa = r.talvez_igual_a === P.baixa?.id || (P.extrato !== null && (await recebimentos()).some((x) => x.id === r.talvez_igual_a && x.lancamento_id === P.linha)) ? 'mesmo' : 'outro'
      const resposta = s.chance(0.8) ? certa : certa === 'mesmo' ? 'outro' : 'mesmo'
      trilha.push(`  ${resposta}${resposta === certa ? '' : ' (errada)'}`)
      const q = await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: r.id, resposta })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      if (resposta !== certa) erros.add('resposta_da_duvida')
    } },
    { nome: 'desfazer a conciliação do crédito direto', pode: () => D.extrato !== null && !D.devolvido, fazer: async () => {
      const q = await comAprovacao('conciliacao.desfazer', { lancamento_id: D.linha, motivo: 'Resposta errada' })
      if (q.status !== 200) return void trilha.push(`  recusou: ${mensagem(q).slice(0, 110)}`)
      D.extrato = null
      if (D.baixa?.origem === 'provedor') erros.add('origem_do_direto')
      if (!erros.has('cruzado')) erros.delete('resposta_do_extrato')
    } },
    { nome: 'abater o crédito na segunda cobrança', pode: () => true, fazer: () => usarCredito('abater') },
    { nome: 'devolver o crédito', pode: () => true, fazer: () => usarCredito('devolver') },
    { nome: 'régua, com a cobrança vencida', pode: () => true, fazer: regua },
  ]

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
    ok(await comAprovacao('recebimento.estornar', { recebimento_id: r.id, motivo: 'Crédito devolvido' }))
    trilha.push(`  ${centavos(r.valor)} de volta ao cliente`)
    expect(await cobranca(c.id), 'devolver o crédito mexeu na cobrança paga').toEqual(antes)
    // O dinheiro que voltou é de um dos movimentos: inteiro (o crédito era ele) ou só a parte que sobrou.
    const dono = await donoDe(r.parte_de ?? r.id)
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
    const rs = await recebimentos()
    // O que abateu a segunda não paga esta.
    const naSegunda = Math.max(0, centavos((await cobranca(segunda.id)).valor_pago) - (P2 && conhecido(P2) && !P2.devolvido ? P2.valor : 0))
    const pagou = rs.some((r) => r.talvez_igual_a || (r.cobranca_id === c.id && r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && r.situacao === 'confirmado')) || dePe() - naSegunda >= V
    await em(VENCIDA, () => andarRegua(base, { escritorio_id: ESC }))
    const andou = (await passos(c.id)) - antes
    trilha.push(`  ${andou} passo(s)`)
    if (pagou && !erros.size) expect(andou, 'I2: a régua cobrou quem pagou, ou quem espera resposta').toBe(0)
  }
  const dePe = () => [P, D, P2].reduce((t, m) => t + (m && m !== P2 && conhecido(m) && !m.devolvido ? sabido(m) - m.em_parte : 0), 0)

  let divergia = false
  async function conferir(alertasAntes: number) {
    const rs = await recebimentos()
    const duvida = rs.find((r) => r.talvez_igual_a)
    const esperaAviso = rs.some((r) => r.entrou_por === 'provedor' && !r.id_externo && !r.parte_de && r.situacao === 'confirmado')
    // O boleto em dúvida só conta pela baixa que já existia, se ela é dele (I5).
    const real = (m: Movimento | null) => {
      if (!m || !conhecido(m)) return 0
      // O escritório devolve só o que ainda estava aqui; o provedor devolve tudo, mesmo o que já tinha voltado.
      if (m.devolvido) return m.estornado ? -m.em_parte : 0
      if (m === P && duvida && duvida.id_externo) return (m.baixa?.valor ?? m.extrato ?? 0) - m.em_parte
      return sabido(m) - m.em_parte
    }
    const esperado = real(P) + real(D) + real(P2)
    const tem = (await caixa()) - caixaAntes
    const pago = centavos((await cobranca(c.id)).valor_pago) + centavos((await cobranca(segunda.id)).valor_pago)
    const saldo = await credito()
    // O crédito que voltou ao cliente e depois saiu de novo, no estorno do boleto inteiro: é prejuízo, não crédito negativo.
    const orfaos = await adm`select coalesce(sum(x.valor), 0) as v from recebimento x join recebimento o on o.escritorio_id = x.escritorio_id and o.id = x.parte_de where x.escritorio_id = ${ESC} and x.cliente_id = ${cliente} and x.situacao = 'estornado' and o.situacao = 'estornado' and o.valor_estornado is null`
    const prejuizo = centavos(orfaos[0]!.v)
    const [principal, outra] = [await cobranca(c.id), await cobranca(segunda.id)]
    expect(saldo, 'I3: crédito negativo').toBeGreaterThanOrEqual(0)
    expect(saldo, 'I3: o crédito não é o que entrou menos o que pagou cobrança').toBe(tem - pago + prejuizo)
    // Só o crédito nascido desta cobrança a cobre sozinho; o de outra, uma pessoa abate.
    const dela = rs.some((r) => !r.talvez_igual_a && ((r.situacao === 'nao_localizado' && r.sugestao_cobranca_id === c.id) || (r.situacao === 'confirmado' && r.cobranca_id === c.id && Number(r.excedente) > 0)))
    if (dela) expect(principal.situacao, 'I2: há crédito, e a cobrança ficou em aberto').toBe('paga')
    expect(centavos(principal.valor_pago), 'pagou mais que a cobrança').toBeLessThanOrEqual(V)
    expect(centavos(outra.valor_pago)).toBeLessThanOrEqual(segunda.valor)
    if (!erros.size) {
      expect(tem, 'I1: o caixa não é a soma dos movimentos reais').toBe(esperado)
    } else if (tem !== esperado && !divergia) {
      // Errado por causa da pessoa: o sistema tem de avisar ou perguntar no passo em que a conta divergiu.
      const solta = [D, P].some((m) => m.linha && m.extrato === null)
      // O que não dá para ver: TED dita do provedor, no mesmo valor e semana do boleto, até o extrato dela chegar.
      // E o contrário: o boleto dito "por fora", com uma TED igual no extrato, até o aviso dele chegar.
      const invisivel = (erros.has('origem_do_direto') && P.aviso && (D.linha === null || mudo.D)) || (erros.has('origem_do_boleto') && !P.aviso && D.extrato !== null) || (erros.has('linha_trocada') && !P.aviso && !(D.linha && P.linha))
      if (!invisivel) {
        expect((await alertas()) > alertasAntes || !!duvida || esperaAviso || solta || trilha.some((x) => x.includes('(errada)')) && erros.has('resposta_do_extrato'), `errou calado: ${[...erros].join(', ')}, caixa ${tem}, verdade ${esperado}`).toBe(true)
        divergia = true
      }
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
  for (let i = 0; i < passosDoRoteiro; i++) {
    const possiveis = tabela.filter((x) => x.pode())
    const passo = s.um(possiveis)
    trilha.push(`${i + 1}. ${passo.nome}`)
    const antes = await alertas()
    await passo.fazer()
    await conferir(antes)
  }
  // O fim: a origem que ficou errada, e a baixa que o provedor nunca avisou, têm de estar à vista em dias.
  await em('2026-12-04T15:00:00Z', () => cobrarAvisos(base, { escritorio_id: ESC }))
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
  // A dúvida deste roteiro não pode travar a conta do próximo.
  await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and cliente_id = ${cliente} and talvez_igual_a is not null`
  return trilha.some((x) => x.includes('(errada)'))
}

describe('teste por modelo: o dinheiro que entra', () => {
  it(`${ROTEIROS} roteiros sorteados, semente ${SEMENTE}`, async () => {
    const falhas: string[] = []
    let comErro = 0
    for (let n = SO ?? 0; n < (SO === null ? ROTEIROS : SO + 1); n++) {
      const trilha: string[] = []
      try {
        comErro += (await roteiro(n, trilha)) ? 1 : 0
      } catch (e) {
        // Impressa na hora: um tempo estourado não esconde a semente.
        console.error(`falhou: semente ${SEMENTE}, roteiro ${n}`)
        falhas.push(`semente ${SEMENTE}, roteiro ${n}: ${e instanceof Error ? e.message.split('\n').slice(0, 6).join('\n') : String(e)}\n${trilha.join('\n')}`)
        definirRelogio(() => new Date(HOJE))
        await adm`update cobranca set regua_pausada_ate = '2027-12-31' where escritorio_id = ${ESC}`
        await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and cliente_id = ${`cli-modelo-${n}`} and talvez_igual_a is not null and arquivado_em is null`
        if (falhas.length >= 5) break
      }
    }
    expect(falhas.join('\n\n'), `${falhas.length} roteiro(s) falharam`).toBe('')
    // O sorteio tem de exercitar os dois lados: gente que acerta e gente que erra.
    if (SO === null && ROTEIROS >= 100) {
      expect(comErro).toBeGreaterThan(ROTEIROS * 0.15)
      expect(comErro).toBeLessThan(ROTEIROS * 0.85)
    }
  }, 600_000)
})
