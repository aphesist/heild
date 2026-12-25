import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { digitosDoCnpj } from '@heild/dominio'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { colunasDaDecisao, comEscritorio, criarProcessos, FornecedorDemonstracao, prazoDoPedido, seloConfere, type DecisaoDoCartao, type Processos } from '@heild/processos'
import { emReais, agora as agoraDoFinanceiro, andarRegua, avisarAcordosVencidos, lembrarContestacoes, cancelarSobras, cobrarAvisos, cobrarRespostas, chaveDeEmissao, definirDemonstracao, definirRelogio, emitir, extensaoFinanceiro, faturarLote, hashDeSegredo, portaLocal, processarAviso, provedores, tratarNota, varrerEscritorio, vencerCartoes, type Base, type PortaNotas } from '@heild/financeiro'
import { ErroConector } from '@heild/conectores'
import { LIMITES } from '../src/limites.ts'
import { AsaasSimulado, EfiSimulado, InterSimulado } from '../../pacotes/financeiro/testes/simuladores.ts'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { comPrazoDoPedido, sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { assinarCartao } from '../src/executor/assinatura.ts'
import { naDecisaoDoCartao } from '../src/executor/cartao.ts'
import { definirRelogioDosCartoes } from '../src/executor/relogio.ts'
import { cartoesDoSistema } from '../src/cartoes-do-sistema.ts'
import { chave, entrar, ferramenta, operacao, type Chamada } from './ajuda.ts'

/**
 * O Financeiro do escritório de ponta a ponta (E7-B), contra Postgres real: a pessoa pede pela
 * API, o cartão decide, o passo da fila fala com o provedor (Asaas simulado, no formato da
 * documentação) e o webhook entra pela rota pública. Os passos da fila são chamados à mão, para a
 * ordem ser sempre a mesma; o worker de verdade é testado em pacotes/financeiro/testes/fila.test.ts.
 */
const ESC = 'esc-andrade'
const adm = sqlAdmin()
const SEGREDO = 'segredo-do-webhook-de-teste'
const asaas = new AsaasSimulado()
let dono: Processos
/** O worker como fica no ar: com o login dele (`app_worker`), que não é dono de nada. */
let trabalhador: Processos
let p: Processos
let app: FastifyInstance
let base: Base
let fernanda: string // Administradora
let joao: string // Gestor, sem o Financeiro
let fabia: string // Gestora do Financeiro
let conexao: { id: string; caminho: string }
let inicio: Date

const f = (t: string, nome: string, e: Record<string, unknown>, o?: Parameters<typeof ferramenta>[4]) => ferramenta(app, t, nome, e, o)
const ok = (r: Chamada) => {
  if (r.status !== 200) throw new Error(`${r.status}: ${JSON.stringify(r.corpo).slice(0, 900)}`)
  return r.corpo.dados
}
/** O crédito que outros testes deixaram: quem tem crédito não é cobrado. */
async function zerarCreditos() {
  await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and situacao = 'nao_localizado' and talvez_igual_a is null and arquivado_em is null`
  await adm`update recebimento set excedente = 0 where escritorio_id = ${ESC} and situacao = 'confirmado' and excedente > 0`
}
/** Pede (tem de virar cartão) e decide. Devolve o retorno da ferramenta. */
async function comCartao(quemPede: string, nome: string, e: Record<string, unknown>, quemDecide = fernanda) {
  const r = await f(quemPede, nome, e)
  if (r.status !== 202) throw new Error(`esperava cartão: ${r.status} ${JSON.stringify(r.corpo).slice(0, 900)}`)
  return ok(await f(quemDecide, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).executado as Record<string, any>
}
const um = async (q: Promise<readonly Record<string, any>[]>) => (await q)[0]!
const cobranca = (id: string) => um(adm`select * from cobranca where escritorio_id = ${ESC} and id = ${id}`)
const emissoes = (id: string) => adm`select * from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${id} order by via, criado_em`
const rodarEmissao = async (id: string) => {
  for (const e of await emissoes(id)) await emitir(base, { escritorio_id: ESC, emissao_id: e.id }).catch(() => undefined)
}
/** A chamada que ficou sem resposta passou do prazo dela: agora "não achei" vale. */
const passouOPrazo = (id: string) => adm`update emissao_cobranca set reivindicada_em = now() - interval '91 seconds' where escritorio_id = ${ESC} and cobranca_id = ${id} and reivindicada_em is not null`
const maisTarde = async (id: string) => {
  await passouOPrazo(id)
  await rodarEmissao(id)
}
async function webhook(corpo: string, o: { segredo?: string | null; caminho?: string } = {}) {
  const r = await app.inject({ method: 'POST', url: o.caminho ?? conexao.caminho, payload: corpo, headers: { 'content-type': 'application/json', ...(o.segredo === null ? {} : { 'asaas-access-token': o.segredo ?? SEGREDO }) } })
  return r.statusCode
}
/** Entrega e processa. */
async function aviso(corpo: string) {
  expect(await webhook(corpo)).toBe(200)
  await processarCaixa()
}
async function processarCaixa() {
  for (const e of await adm`select id from evento_provedor where escritorio_id = ${ESC} and situacao = 'recebido' order by criado_em`) await processarAviso(base, { escritorio_id: ESC, evento_id: e.id })
}
/** Uma cobrança avulsa aprovada e emitida no provedor. */
async function cobrar(o: { cliente_id?: string; valor?: number; vencimento?: string; meio?: string; emitir?: boolean } = {}) {
  const { id } = await comCartao(fabia, 'cobranca.criar', { cliente_id: o.cliente_id ?? 'c1', competencia: '2026-11', vencimento: o.vencimento ?? '2026-12-10', meio: o.meio ?? 'boleto', linhas: [{ descricao: `Serviço ${chave('s')}`, valor_centavos: o.valor ?? 100_000 }] })
  const c = await um(adm`select * from cobranca where escritorio_id = ${ESC} and id = ${id}`)
  if (o.emitir !== false) await rodarEmissao(c.id)
  const [e] = await emissoes(c.id)
  return { id: c.id as string, numero: c.numero as string, chave: e!.chave as string, emissao: e!.id as string }
}

beforeAll(async () => {
  // São centenas de chamadas da mesma pessoa em segundos: o limite por pessoa é de outro arquivo.
  LIMITES.equipe.porMinuto = 100_000
  inicio = (await um(adm`select now() as t`)).t as Date
  definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
  definirRelogioDosCartoes(agoraDoFinanceiro)
  dono = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), extensoes: [extensaoFinanceiro()] })
  trabalhador = await criarProcessos({ url: config.pgWorker, modo: 'worker', publicado: true, fornecedor: new FornecedorDemonstracao() })
  p = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, processos: p, relogios: false })
  base = { sql: trabalhador.sql, boss: trabalhador.boss, eventos: trabalhador.eventos, conectores: portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => asaas.http(r) }), notas: null, cartoes: cartoesDoSistema('Financeiro') }
  fernanda = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${fernanda}` } })
  await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-fabia', 'p-fabia', 'Fábia Lima', 'gestor', 'fabia@teste.invalid', 'ativo')`
  await adm`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) select ${ESC}, 'u-fabia', id, 'gestao', '2026-01-01' from setor where escritorio_id = ${ESC} and codigo = 'financeiro_escritorio'`
  joao = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
  fabia = await entrar(app, { escritorio_id: ESC, usuario_id: 'u-fabia' })
  const c = ok(await f(fernanda, 'conexao_cobranca.configurar', { provedor: 'asaas', nome: 'Asaas teste', ambiente: 'teste', situacao: 'ativa', conexao_ref: 'cx-1', webhook_segredo_hash: hashDeSegredo(SEGREDO) }))
  const [l] = ok(await f(fernanda, 'conexao_cobranca.listar', {}))
  conexao = { id: c.id, caminho: l.webhook_caminho }
})
afterAll(async () => {
  definirRelogio()
  definirRelogioDosCartoes()
  // Deixa a demonstração como estava: também prova que a restauração passa pelas travas novas.
  const r = await app.inject({ method: 'POST', url: '/v1/demonstracao/restaurar', headers: { authorization: `Bearer ${fernanda}` } })
  await adm`delete from cliente where escritorio_id = ${ESC} and id like 'cli-quinta-%'`
  await adm`delete from vinculo_setor where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
  await adm`delete from usuario where escritorio_id = ${ESC} and id in ('u-fabia', 'u-adm2')`
  // Os jobs daqui não têm worker: sem isto, o despachante do próximo arquivo começa atrasado.
  await adm`delete from pgboss.job where state = 'created' and created_on >= ${inicio} and (name = 'evento.despachar' or name like 'financeiro.%')`
  await app.close()
  await desligarProcessos(p)
  await trabalhador.parar()
  await dono.parar()
  expect(r.statusCode).toBe(200)
})

describe('quem pode', () => {
  it('Colaborador e Gestor de outro setor não veem nem mexem; resultado é só do Administrador', async () => {
    const ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
    for (const t of [ana, joao]) {
      expect((await f(t, 'cobranca.listar', {})).status).toBe(403)
      expect((await f(t, 'cobranca.criar', { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-10', meio: 'pix', linhas: [{ descricao: 'x', valor_centavos: 100 }] })).status).toBe(403)
    }
    expect((await f(fabia, 'cobranca.listar', {})).status).toBe(200)
    // Resultado: Gestor do Financeiro lê; o custo-hora é só do Administrador (09, 10.6).
    for (const n of ['resultado.apurar', 'custo_hora.apurar', 'rentabilidade.listar', 'orcamento.comparar']) {
      expect((await f(fabia, n, { competencia: '2026-10' })).status, n).toBe(n === 'custo_hora.apurar' ? 403 : 200)
      expect((await f(fernanda, n, { competencia: '2026-10' })).status, n).toBe(200)
    }
  })

  /** Cada leitura do pacote, na aba dela. `geral` junta abas; `resultado` e `custo` não se liberam por exceção. */
  const mes = { competencia: '2026-10' }
  const ABAS: Record<string, Record<string, Record<string, unknown>>> = {
    contratos: { 'contrato_honorarios.listar': {}, 'contrato.honorario_na_competencia': { cliente_id: 'c1', ...mes }, 'despesa.listar_pendentes': {}, 'repasse_custo.listar': {} },
    cobrancas: { 'cobranca.listar': {}, 'cobranca.obter': { cobranca_id: 'cb-c5-11' }, 'emissao_cobranca.listar_paradas': {}, 'recebimento.listar': {}, 'credito_cliente.listar': {}, 'cobranca.simular_acordo': { cobranca_id: 'cb-c5-11', parcelas: 2 }, 'inadimplencia.apurar': {}, 'lote_faturamento.obter': { lote_id: 'nao-existe' } },
    contas_pagar: { 'conta_pagar.listar': {} },
    conciliacao: { 'lancamento.listar': {} },
    geral: { 'contrato.conferir_cobranca': mes, 'caixa.projetar': {}, 'financeiro.conferir_alcada': {}, 'fechamento.conferir': mes },
    resultado: { 'resultado.apurar': mes, 'rentabilidade.listar': mes, 'orcamento.comparar': mes },
    custo: { 'custo_hora.apurar': mes },
    conexao: { 'conexao_cobranca.listar': {} },
  }
  /** As abas que a conta lê. Só o 403 conta como negado: 422 é o registro que não existe. */
  const abasQueLe = async (t: string) => {
    const le: string[] = []
    for (const [a, leituras] of Object.entries(ABAS)) {
      const r = await Promise.all(Object.entries(leituras).map(async ([n, e]) => [n, (await f(t, n, e)).status] as const))
      const abertas = r.filter(([, s]) => s !== 403)
      expect([0, r.length], `${a}: ${JSON.stringify(r)}`).toContain(abertas.length)
      for (const [n, s] of r) expect([200, 403, 422], n).toContain(s)
      if (abertas.length) le.push(a)
    }
    return le
  }
  it('sigilo: a lista acima tem todas as leituras do pacote', () => {
    const leituras = extensaoFinanceiro().ferramentas!({} as never).filter((d) => d.meta.nivel === 'ler').map((d) => d.nome)
    expect(Object.values(ABAS).flatMap((x) => Object.keys(x)).sort()).toEqual(leituras.sort())
  })
  it('sigilo: cada papel lê só o que o plano deixa', async () => {
    const tudo = Object.keys(ABAS)
    expect(await abasQueLe(fernanda)).toEqual(tudo)
    expect(await abasQueLe(fabia)).toEqual(tudo.filter((a) => a !== 'custo' && a !== 'conexao'))
    // Colaborador sem o Financeiro e Gestora de outro setor.
    for (const u of ['u7', 'u8']) expect(await abasQueLe(await entrar(app, { escritorio_id: ESC, usuario_id: u })), u).toEqual([])
    expect(await abasQueLe(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' }))).toEqual([])
  })
  it('sigilo: vínculo só de execução não lê; a exceção por tela libera a aba dela e nenhuma outra', async () => {
    const u7 = () => entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
    await adm`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-sigilo-fin', 'u7', 'financeiro_escritorio', 'execucao', '2026-01-01')`
    try {
      expect(await abasQueLe(await u7())).toEqual([])
    } finally {
      await adm`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-sigilo-fin'`
    }
    for (const [tela, abre] of [['contratos', ['contratos']], ['cobrancas', ['cobrancas']], ['contas_pagar', ['contas_pagar']], ['conciliacao', ['conciliacao']], ['resultado', []]] as const) {
      await adm`insert into excecao_tela (escritorio_id, id, usuario_id, tela_ou_ferramenta, efeito, nivel_max, motivo, vigente_de) values (${ESC}, 'x-sigilo-fin', 'u7', ${`aba.financeiro.${tela}`}, 'liberar', 'ler', 'teste', '2026-01-01')`
      try {
        expect(await abasQueLe(await u7()), tela).toEqual(abre)
      } finally {
        await adm`delete from excecao_tela where escritorio_id = ${ESC} and id = 'x-sigilo-fin'`
      }
    }
  })
  it('avisa quando a equipe de agora não cumpre a alçada configurada', async () => {
    expect(ok(await f(fabia, 'financeiro.conferir_alcada', {}))).toMatchObject({ cumprida: false, administradores: 1, gestores: 1, avisos: expect.arrayContaining([expect.objectContaining({ impede: true, acima_de_centavos: 1_000_000 })]) })
    await adm`update vinculo_setor set modo = 'execucao' where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
    try {
      const r = ok(await f(fernanda, 'financeiro.conferir_alcada', {}))
      expect(r).toMatchObject({ cumprida: false, gestores: 0 })
      expect(r.avisos[0]).toMatchObject({ impede: true, acima_de_centavos: r.limite_dois_aprovadores_centavos })
    } finally {
      await adm`update vinculo_setor set modo = 'gestao' where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
    }
  })
  it('as operações do pacote só entram pela ferramenta tipada; com a porta fechada, as genéricas também não', async () => {
    const r = await operacao(app, fernanda, { tipo: 'operacao', operacao: 'financeiro.cobranca.criar', argumentos: [{}] })
    expect(r.corpo.erro?.codigo ?? r.corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    const era = config.portaGenericaFechada
    config.portaGenericaFechada = true
    try {
      for (const c of [{ tipo: 'operacao', operacao: 'cobrancas.atualizar', argumentos: ['cb-c5-11', { valor: 1 }] }, { tipo: 'linhas', gravar: [{ tabela: 'recebimento', linha: { id: 'x' } }], remover: [] }]) {
        const x = await operacao(app, fernanda, c)
        expect(x.corpo.erro?.codigo ?? x.corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
      }
    } finally {
      config.portaGenericaFechada = era
    }
  })
})

describe('emissão', () => {
  it('cobrança passa por cartão e sai uma vez só, com a linha digitável na parcela', async () => {
    const c = await cobrar({ valor: 123_456 })
    const [e] = await emissoes(c.id)
    expect(e).toMatchObject({ situacao: 'emitida', via: 1, chave: chaveDeEmissao(ESC, e!.parcela_id, 1) })
    expect((await um(adm`select linha_digitavel from parcela where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)).linha_digitavel).toContain('00190')
    await rodarEmissao(c.id)
    await Promise.all([1, 2, 3].map(() => emitir(base, { escritorio_id: ESC, emissao_id: c.emissao })))
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    expect(asaas.vivas(c.chave)[0]!.value).toBe(1234.56)
  })
  it('cliente com CNPJ alfanumérico é cobrado, e o documento chega inteiro ao provedor', async () => {
    await adm`update cliente set documento = '12.ABC.345/01DE-35' where escritorio_id = ${ESC} and id = 'c4'`
    const c = await cobrar({ cliente_id: 'c4' })
    expect((await emissoes(c.id))[0]!.situacao).toBe('emitida')
    expect([...asaas.clientes.values()].map((x) => x.cpfCnpj)).toContain('12ABC34501DE35')
  })
  it('o mesmo pedido com a mesma chave não cria outra; aprovar duas vezes também não', async () => {
    const k = chave('igual')
    const e = { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-10', meio: 'pix', linhas: [{ descricao: 'Pedido repetido', valor_centavos: 5000 }] }
    const a = await f(fabia, 'cobranca.criar', e, { chave: k })
    const b = await f(fabia, 'cobranca.criar', e, { chave: k })
    expect([a.status, b.status, b.corpo.cartao_id]).toEqual([202, 202, a.corpo.cartao_id])
    const r = await Promise.all([1, 2].map(() => f(fernanda, 'aprovacao.decidir', { cartao_id: a.corpo.cartao_id, decisao: 'aprovado' })))
    // A segunda resposta é a da primeira, repetida.
    expect(r.map((x) => x.status)).toEqual([200, 200])
    expect(r[0]!.corpo.dados).toEqual(r[1]!.corpo.dados)
    expect(await um(adm`select count(*)::int as n from cobranca where escritorio_id = ${ESC} and linhas->0->>'descricao' = 'Pedido repetido'`)).toEqual({ n: 1 })
  })
  it('caiu depois de criar no provedor: procura pela chave e não cobra de novo', async () => {
    asaas.falhas.push('cair_depois')
    const c = await cobrar()
    expect((await emissoes(c.id))[0]!.situacao).toBe('em_duvida')
    await maisTarde(c.id)
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'emitida', id_externo: asaas.vivas(c.chave)[0]!.id })
    expect(asaas.vivas(c.chave)).toHaveLength(1)
  })
  it('caiu antes: não achou, emite. Caiu lendo o boleto: a cobrança existe e é ela que vale', async () => {
    asaas.falhas.push('cair_antes')
    const a = await cobrar()
    await maisTarde(a.id)
    asaas.falhas.push('cair_no_boleto')
    const b = await cobrar()
    expect((await emissoes(b.id))[0]!.situacao).toBe('em_duvida')
    await maisTarde(b.id)
    for (const c of [a, b]) {
      expect((await emissoes(c.id))[0]!.situacao).toBe('emitida')
      expect(asaas.vivas(c.chave)).toHaveLength(1)
    }
  })
  it('a consulta falhou: segue em dúvida, ninguém reemite nem com outra chave, e resolve quando o provedor responde', async () => {
    for (const falha of ['limite', 'credencial', 'cair_antes'] as const) {
      asaas.falhas.push('cair_depois')
      const c = await cobrar()
      for (let i = 0; i < 2; i++) {
        asaas.naConsulta.push(falha)
        await maisTarde(c.id)
        expect((await emissoes(c.id))[0], falha).toMatchObject({ situacao: 'em_duvida', erro_codigo: 'CONSULTA_FALHOU' })
      }
      const r = await f(fabia, 'cobranca.resolver_emissao', { emissao_id: c.emissao, saiu: false })
      expect(r.status).toBe(422)
      expect(r.corpo.mensagem).toContain('ainda não respondeu')
      expect(await emissoes(c.id)).toHaveLength(1)
      await rodarEmissao(c.id)
      expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'emitida', erro_codigo: null })
      expect(asaas.vivas(c.chave)).toHaveLength(1)
    }
  })
  it('cancelar com a consulta falhando não dá a cobrança por inexistente', async () => {
    asaas.falhas.push('cair_depois')
    const c = await cobrar()
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
    asaas.naConsulta.push('credencial')
    await maisTarde(c.id)
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelar', erro_codigo: 'CONSULTA_FALHOU' })
    expect((await f(fabia, 'cobranca.resolver_emissao', { emissao_id: c.emissao, saiu: false })).status).toBe(422)
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('recusada pelo provedor: para, avisa, e a pessoa manda de novo com outra chave', async () => {
    asaas.falhas.push('recusar')
    const c = await cobrar()
    const [e] = await emissoes(c.id)
    expect(e).toMatchObject({ situacao: 'falhou', erro_codigo: 'RECUSADO' })
    expect(e!.erro).toContain('O vencimento não pode ser anterior a hoje')
    expect(ok(await f(fabia, 'emissao_cobranca.listar_paradas', {})).itens.map((x: { id: string }) => x.id)).toContain(e!.id)
    ok(await f(fabia, 'cobranca.resolver_emissao', { emissao_id: e!.id, saiu: false }))
    // A anterior é procurada (e cancelada, se existir) antes de a nova sair.
    await rodarEmissao(c.id)
    await rodarEmissao(c.id)
    expect((await emissoes(c.id)).map((x) => [x.via, x.situacao])).toEqual([[1, 'cancelada'], [2, 'emitida']])
  })
  it('sem conexão ativa, fica pendente e à vista; a varredura não perde nada', async () => {
    await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC}`
    const c = await cobrar()
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'pendente', erro_codigo: 'SEM_CONEXAO' })
    await adm`update conexao_cobranca set situacao = 'ativa' where escritorio_id = ${ESC}`
    await varrerEscritorio(base, { escritorio_id: ESC })
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('emitida')
  })
  it('cancelar com a emissão em dúvida procura no provedor e cancela lá', async () => {
    asaas.falhas.push('cair_depois')
    const c = await cobrar()
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
    await maisTarde(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('2ª via: a nova só sai depois que a anterior cai, com multa e juros da política', async () => {
    const c = await cobrar({ vencimento: '2026-11-24' })
    definirRelogio(() => new Date('2026-12-04T15:00:00Z'))
    try {
      const v = ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-12-24' }))
      expect(v).toMatchObject({ principal_centavos: 100_000, multa_centavos: 2000, juros_centavos: 1000 })
      expect((await emissoes(c.id)).map((e) => e.situacao)).toEqual(['cancelar'])
      expect((await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-12-24' })).status).toBe(422)
      await rodarEmissao(c.id)
      await rodarEmissao(c.id)
      const es = await emissoes(c.id)
      expect(es.map((e) => [e.via, e.situacao, Number(e.valor_centavos)])).toEqual([[1, 'cancelada', 100_000], [2, 'emitida', 103_000]])
      expect(asaas.vivas(es[0]!.chave)).toHaveLength(0)
      expect(asaas.vivas(es[1]!.chave)).toHaveLength(1)
    } finally {
      definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
    }
  })
})

describe('conexão', () => {
  it('segredo não entra; adaptador ainda não conferido por inteiro não ativa em produção; uma ativa por vez', async () => {
    const e = { nome: 'Outra', ambiente: 'teste', situacao: 'pausada', conexao_ref: 'cx-9' }
    expect((await f(fernanda, 'conexao_cobranca.configurar', { ...e, provedor: 'efi', configuracao: { client_secret: 'x' } })).status).toBe(400)
    for (const provedor of ['efi', 'inter']) expect((await f(fernanda, 'conexao_cobranca.configurar', { ...e, provedor, ambiente: 'producao', situacao: 'ativa' })).corpo.mensagem).toContain('não ativa em produção')
    expect((await f(fernanda, 'conexao_cobranca.configurar', { ...e, provedor: 'inter', situacao: 'ativa' })).corpo.mensagem).toContain('já está ativa')
    expect((await f(fabia, 'conexao_cobranca.configurar', { ...e, provedor: 'inter' })).status).toBe(403)
  })
})

describe('webhook', () => {
  it('sem o segredo certo, sem endereço certo ou fora do formato: recusa sem gravar nada', async () => {
    const c = await cobrar()
    const antes = await um(adm`select count(*)::int as n from evento_provedor`)
    const corpo = asaas.evento('PAYMENT_RECEIVED', c.chave)
    expect(await webhook(corpo, { segredo: null })).toBe(401)
    expect(await webhook(corpo, { segredo: 'outro' })).toBe(401)
    expect(await webhook(corpo, { caminho: `/v1/webhooks/cobranca/${'0'.repeat(64)}` })).toBe(401)
    expect(await webhook(corpo, { caminho: '/v1/webhooks/cobranca/x' })).toBe(401)
    expect(await webhook('{"nada":1}')).toBe(400)
    expect(await webhook('x'.repeat(300_000))).toBe(400)
    expect(await um(adm`select count(*)::int as n from evento_provedor`)).toEqual(antes)
    expect((await cobranca(c.id)).situacao).toBe('emitida')
  })
  it('paga uma vez só: aviso repetido, outro id do mesmo pagamento e processamento em paralelo', async () => {
    const c = await cobrar()
    const corpo = asaas.evento('PAYMENT_RECEIVED', c.chave)
    expect(await Promise.all([webhook(corpo), webhook(corpo), webhook(asaas.evento('PAYMENT_RECEIVED', c.chave, { id: 'evt_outro_id' }))])).toEqual([200, 200, 200])
    const es = await adm`select id, vezes from evento_provedor where escritorio_id = ${ESC} and situacao = 'recebido'`
    expect(es).toHaveLength(2)
    await Promise.all(es.flatMap((e) => [1, 2].map(() => processarAviso(base, { escritorio_id: ESC, evento_id: e.id }))))
    const rs = await adm`select * from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ situacao: 'confirmado', origem: 'webhook' })
    expect(Number(rs[0]!.tarifa)).toBe(1.99)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
    expect((await emissoes(c.id))[0]!.situacao).toBe('paga')
  })
  it('fora de ordem: confirmado depois de recebido não muda nada; estorno antes do pagamento não baixa', async () => {
    const a = await cobrar()
    await aviso(asaas.evento('PAYMENT_RECEIVED', a.chave))
    await aviso(asaas.evento('PAYMENT_CONFIRMED', a.chave))
    expect((await cobranca(a.id)).situacao).toBe('paga')
    const b = await cobrar()
    await aviso(asaas.evento('PAYMENT_REFUNDED', b.chave))
    await aviso(asaas.evento('PAYMENT_RECEIVED', b.chave))
    expect(await cobranca(b.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await adm`select situacao from recebimento where escritorio_id = ${ESC} and id_externo = ${`asaas:${asaas.vivas(b.chave)[0]!.id}`}`).toEqual([{ situacao: 'estornado' }])
  })
  it('parcial, a maior e estorno: o saldo e o excedente ficam à vista', async () => {
    const a = await cobrar()
    await aviso(asaas.evento('PAYMENT_RECEIVED', a.chave, { valor: 400 }))
    expect(await cobranca(a.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 400 })
    const b = await cobrar()
    await aviso(asaas.evento('PAYMENT_RECEIVED', b.chave, { valor: 1100 }))
    expect(await cobranca(b.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    const [r] = await adm`select id, excedente from recebimento where escritorio_id = ${ESC} and cobranca_id = ${b.id}`
    expect(r!.excedente).toBe(100)
    expect(await adm`select titulo from notificacao where escritorio_id = ${ESC} and id = ${`fin-excedente-${r!.id}`}`).toEqual([{ titulo: 'Pagamento a mais' }])
    await aviso(asaas.evento('PAYMENT_REFUNDED', b.chave, { valor: 1100 }))
    await aviso(asaas.evento('PAYMENT_REFUNDED', b.chave, { valor: 1100, id: 'evt_estorno_de_novo' }))
    expect(await cobranca(b.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0, paga_em: null })
    expect((await emissoes(b.id))[0]).toMatchObject({ situacao: 'falhou', erro_codigo: 'ESTORNADA' })
  })
  it('devolução parcial, contestação e cobrança apagada no painel vão para uma pessoa; a apagada por nós, não', async () => {
    const c = await cobrar()
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    await aviso(asaas.evento('PAYMENT_PARTIALLY_REFUNDED', c.chave))
    await aviso(asaas.evento('PAYMENT_DELETED', c.chave))
    expect((await cobranca(c.id)).situacao).toBe('paga')
    expect(await adm`select id from notificacao where escritorio_id = ${ESC} and id like ${`fin-conferir-${c.emissao}%`}`).toEqual([{ id: `fin-conferir-${c.emissao}-PAYMENT_PARTIALLY_REFUNDED` }])
  })
  it('dinheiro sem cobrança (ou de cobrança já paga) vira recebimento solto, que uma pessoa liga', async () => {
    const a = await cobrar()
    const b = await cobrar()
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: a.id, motivo: 'Cliente desistiu' })
    await aviso(asaas.evento('PAYMENT_RECEIVED', a.chave))
    const [solto] = await adm`select * from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${a.id}`
    expect(solto).toMatchObject({ situacao: 'nao_localizado', cobranca_id: null })
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: solto!.id, cobranca_id: b.id }))
    expect((await cobranca(b.id)).situacao).toBe('paga')
    // A via que ficou no provedor cai: o cliente não paga de novo.
    await rodarEmissao(b.id)
    expect(asaas.vivas(b.chave)).toHaveLength(0)
    expect((await f(fabia, 'recebimento.vincular', { recebimento_id: solto!.id, cobranca_id: b.id })).status).toBe(422)
  })
  it('informar pagamento não baixa: pausa a régua, e o aviso do banco confirma um registro só', async () => {
    const c = await cobrar()
    ok(await f(fabia, 'recebimento.informar', { cobranca_id: c.id, pago_em: '2026-11-23', meio: 'Pix', pagador: 'Ricardo' }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', regua_pausa_motivo: 'pagamento informado' })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect((await cobranca(c.id)).situacao).toBe('paga')
    expect(await adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`).toHaveLength(1)
  })
})

describe('acordo e baixa manual', () => {
  it('acordo dentro da política é do Financeiro; acima, só do Administrador; as parcelas fecham no centavo', async () => {
    const c = await cobrar({ valor: 100_001 })
    const fora = await f(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10', desconto_pct: 50 })
    expect(fora.status).toBe(202)
    expect((await f(fabia, 'aprovacao.decidir', { cartao_id: fora.corpo.cartao_id, decisao: 'aprovado' })).status).toBe(403)
    ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: fora.corpo.cartao_id, decisao: 'recusado', comentario: 'Desconto alto' }))
    const { id: nova } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10' }, fabia)
    const parcelas = (id: string) => adm`select valor, situacao from parcela where escritorio_id = ${ESC} and cobranca_id = ${id} order by numero`
    expect((await parcelas(c.id)).map((x) => [x.situacao, x.valor])).toEqual([['cancelada', 1000.01]])
    expect((await parcelas(nova)).map((x) => [x.situacao, x.valor])).toEqual([['aberta', 333.34], ['aberta', 333.34], ['aberta', 333.33]])
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
    await rodarEmissao(nova)
    const seg = (await emissoes(nova)).filter((e) => e.situacao === 'emitida')
    expect(seg).toHaveLength(3)
    const paga = seg.find((e) => Number(e.valor_centavos) === 33_333)!
    await aviso(asaas.evento('PAYMENT_RECEIVED', paga.chave))
    expect(await cobranca(nova)).toMatchObject({ situacao: 'em_acordo', valor_pago: 333.33 })
  })
  it('baixa manual e estorno: o estorno é por cartão e reabre a cobrança', async () => {
    const c = await cobrar()
    ok(await f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos: 100_000, pago_em: '2026-11-23', meio: 'TED', pagador: 'Ricardo', comprovante: 'ted.pdf', entrou_por: 'fora', confirmar_outro: 'Outro pagamento' }))
    expect((await cobranca(c.id)).situacao).toBe('paga')
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
    const [rc] = await adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: rc!.id, motivo: 'TED devolvida' })
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
  })
  it('mudou depois do cartão: aprovar não executa o que a pessoa não viu', async () => {
    const c = await cobrar()
    const r = await f(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const d = await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })
    expect(d.status).not.toBe(200)
    expect((await cobranca(c.id)).situacao).toBe('paga')
  })
})

describe('contas a pagar: alçada e segregação', () => {
  const lancar = async (t: string, valor: number) => {
    return ok(await f(t, 'conta_pagar.capturar', { fornecedor: `Fornecedor ${chave('f')}`, valor_centavos: valor, vencimento: '2026-12-05', competencia: '2026-11', categoria: 'Software' })).id as string
  }
  const conta = (id: string) => um(adm`select situacao, aprovador_id, primeiro_aprovador_id from conta_pagar where escritorio_id = ${ESC} and id = ${id}`)
  it('quem lança não aprova: vira cartão de outra pessoa', async () => {
    const id = await lancar(fabia, 100_000)
    const r = await f(fabia, 'conta_pagar.aprovar', { conta_id: id })
    expect(r.status).toBe(202)
    expect((await um(adm`select pode_aprovar from cartao_aprovacao where id = ${r.corpo.cartao_id}`)).pode_aprovar).toEqual(['u1'])
    expect((await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).status).toBe(403)
    ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
    expect(await conta(id)).toMatchObject({ situacao: 'aprovada', aprovador_id: 'u1' })
  })
  it('acima da alçada do Gestor, só o Administrador; sem aprovação não há baixa', async () => {
    const id = await lancar(fernanda, 600_000)
    expect((await f(fabia, 'conta_pagar.baixar', { conta_id: id, pago_em: '2026-11-23', comprovante: 'x.pdf' })).status).toBe(422)
    // Quem lançou é a única Administradora: passa, com a exceção registrada no evento.
    ok(await f(fernanda, 'conta_pagar.aprovar', { conta_id: id }))
    const [ev] = await adm`select argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${id} and nome = 'conta_pagar.aprovar'`
    expect(JSON.stringify(ev)).toContain('excecao_segregacao')
  })
  it('acima do segundo limite com uma Administradora só: ela não aprova duas vezes, e o banco também recusa', async () => {
    const id = await lancar(fabia, 1_500_000)
    ok(await f(fernanda, 'conta_pagar.aprovar', { conta_id: id }))
    expect(await conta(id)).toMatchObject({ situacao: 'aguardando_aprovacao', primeiro_aprovador_id: 'u1' })
    expect((await f(fernanda, 'conta_pagar.aprovar', { conta_id: id })).status).toBe(422)
    await expect(adm`update conta_pagar set situacao = 'aprovada', aprovador_id = 'u1' where escritorio_id = ${ESC} and id = ${id}`).rejects.toThrow(/dois_aprovadores/)
    const menor = await lancar(fabia, 100_000)
    ok(await f(fernanda, 'conta_pagar.aprovar', { conta_id: menor }))
    // Aprovada, o valor não muda nem por fora da ferramenta.
    await expect(adm`update conta_pagar set valor = 1 where escritorio_id = ${ESC} and id = ${menor}`).rejects.toThrow()
  })
  it('conta repetida pede confirmação com motivo', async () => {
    const e = { fornecedor: 'Energisa', valor_centavos: 81_240, vencimento: '2026-12-09', competencia: '2026-11' }
    ok(await f(fabia, 'conta_pagar.capturar', e))
    expect((await f(fabia, 'conta_pagar.capturar', e)).status).toBe(422)
    ok(await f(fabia, 'conta_pagar.capturar', { ...e, confirmar_duplicada: 'São duas unidades' }))
  })
})

describe('faturamento do mês e notas', () => {
  it('prepara, aprova, emite uma por cliente e não repete nem com o job caindo no meio', async () => {
    const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2026-12' }))
    expect(l.quantidade).toBeGreaterThan(3)
    const de_novo = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2026-12' }))
    expect([de_novo.lote_id, de_novo.total_centavos]).toEqual([l.lote_id, l.total_centavos])
    await comCartao(fabia, 'faturamento.aprovar_lote', { lote_id: l.lote_id })
    await Promise.all([faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id }), faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id })])
    await faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id })
    const cs = await adm`select cliente_id, sum(valor) as v, count(*)::int as n from cobranca where escritorio_id = ${ESC} and lote_id = ${l.lote_id} group by 1`
    expect(cs).toHaveLength(l.quantidade)
    expect(cs.every((c) => c.n === 1)).toBe(true)
    expect(Math.round(cs.reduce((s, c) => s + Number(c.v), 0) * 100)).toBe(l.total_centavos)
    const v = ok(await f(fabia, 'lote_faturamento.obter', { lote_id: l.lote_id, limite: 2 }))
    expect(v.itens).toHaveLength(2)
    expect(v.proximo).toBeTruthy()
    expect(ok(await f(fabia, 'contrato.conferir_cobranca', { competencia: '2026-12' })).diferentes).toEqual([])
    // Outro lote do mesmo mês não cobra de novo quem já foi cobrado.
    expect(ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2026-12' })).quantidade).toBe(0)
  })
  it('contrato que mudou depois da aprovação do lote fica de fora, com o motivo', async () => {
    const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-01' }))
    await comCartao(fabia, 'faturamento.aprovar_lote', { lote_id: l.lote_id })
    await adm`update item_contrato set valor = valor + 10 where escritorio_id = ${ESC} and contrato_id = 'ch-c5' and vigente_ate is null`
    await faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id })
    expect(await adm`select situacao, motivo from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c5'`).toEqual([{ situacao: 'excecao', motivo: expect.stringContaining('O valor mudou') }])
    expect((await um(adm`select situacao from lote_faturamento where escritorio_id = ${ESC} and id = ${l.lote_id}`)).situacao).toBe('parcial')
  })
  it('NFS-e: em dúvida consulta antes de emitir; rejeitada avisa; o reembolso não entra', async () => {
    const emitidas = new Map<string, number>()
    const tomadores = new Set<string>()
    let cair = true
    const notas: PortaNotas = {
      emitir: async (n) => {
        emitidas.set(n.chave, (emitidas.get(n.chave) ?? 0) + 1)
        tomadores.add(n.tomador.documento)
        if (cair) {
          cair = false
          throw new Error('ETIMEDOUT')
        }
        return { numero: `2026/${emitidas.size}`, id_externo: `n-${n.chave}` }
      },
      consultar: async ({ chave: k }) => (emitidas.has(k) ? { numero: '2026/77', id_externo: `n-${k}` } : null),
      cancelar: async () => undefined,
    }
    await adm`update cliente set documento = '12.ABC.345/01DE-35' where escritorio_id = ${ESC} and id = 'c4'`
    const c = await cobrar({ cliente_id: 'c4' })
    const [n] = await adm`select id, chave_emissao from nota_servico_escritorio where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    const b = { ...base, notas }
    await tratarNota(b, { escritorio_id: ESC, nota_id: n!.id }).catch(() => undefined)
    await tratarNota(b, { escritorio_id: ESC, nota_id: n!.id })
    await tratarNota(b, { escritorio_id: ESC, nota_id: n!.id })
    expect(emitidas.get(n!.chave_emissao)).toBe(1)
    expect([...tomadores]).toEqual(['12ABC34501DE35'])
    expect(await um(adm`select numero, situacao from nota_servico_escritorio where escritorio_id = ${ESC} and id = ${n!.id}`)).toEqual({ numero: '2026/77', situacao: 'emitida' })
    expect((await f(fabia, 'nfse.escritorio.emitir', { cobranca_id: c.id })).status).not.toBe(200)
    await comCartao(fabia, 'nfse.escritorio.cancelar', { nota_id: n!.id, motivo: 'Tomador errado' })
    await tratarNota(b, { escritorio_id: ESC, nota_id: n!.id })
    expect((await um(adm`select situacao from nota_servico_escritorio where escritorio_id = ${ESC} and id = ${n!.id}`)).situacao).toBe('cancelada')
  })
})

describe('régua', () => {
  it('não age sem aprovação; aprovada, pede cartão, e só envia quando a pessoa aprova', async () => {
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    await andarRegua(base, { escritorio_id: ESC })
    expect(await adm`select id from passo_regua where escritorio_id = ${ESC}`).toHaveLength(0)
    ok(await f(fernanda, 'financeiro.configurar', { aprovar_regua: true, motivo: 'Régua conferida' }))
    await andarRegua(base, { escritorio_id: ESC })
    await andarRegua(base, { escritorio_id: ESC })
    const ps = await adm`select * from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    expect(ps).toHaveLength(1)
    expect(ps[0]).toMatchObject({ situacao: 'cartao', dias: 0 })
    const antes = await um(adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)
    ok(await f(fabia, 'aprovacao.decidir', { cartao_id: ps[0]!.cartao_id, decisao: 'aprovado' }))
    const [m] = await adm`select m.* from mensagem m join passo_regua r on r.escritorio_id = m.escritorio_id and r.mensagem_id = m.id where r.id = ${ps[0]!.id}`
    expect(m!.corpo).toContain('Boleto: 00190')
    expect((await um(adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)).n).toBe(antes.n + 1)
  })
  it('com o CRM: sozinha, só para o cliente-piloto; na conversa de WhatsApp ou e-mail ela não envia nem pede cartão, e a gestão é avisada', async () => {
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    const { configuracao } = await um(adm`select configuracao from escritorio where id = ${ESC}`)
    const modo = (pilotos: string[]) => adm`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${adm.json({ envio_ao_cliente: { cobranca_honorarios: 'automatico' }, envio_pilotos: pilotos })} where id = ${ESC}`
    await zerarCreditos()
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'crm', dias: 0, canal: 'whatsapp', tom: 'cordial', texto: 'Oi, {{contato}}', quem: 'automatico', ativo: true }])} where escritorio_id = ${ESC}`
    const passo = async (cobranca_id: string) => (await adm`select situacao, cartao_id, mensagem_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${cobranca_id}`)[0]
    const aviso_ = (numero: string) => adm`select corpo from notificacao where escritorio_id = ${ESC} and id like 'fin-regua-%' and corpo like ${`${numero}:%`}`
    const [cv] = await adm`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c2' and arquivado_em is null order by ultima_mensagem_em desc, id limit 1`
    try {
      // Automático no escritório, e o cliente fora da lista: vale o cartão.
      await modo(['c1'])
      const a = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      await andarRegua(base, { escritorio_id: ESC })
      expect(await passo(a.id)).toMatchObject({ situacao: 'cartao', mensagem_id: null })
      // Na lista, sai sozinha.
      await modo(['c2'])
      const b = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      await andarRegua(base, { escritorio_id: ESC })
      expect(await passo(b.id)).toMatchObject({ situacao: 'enviado', cartao_id: null, mensagem_id: expect.any(String) })

      // A conversa passa a ser por um canal de verdade: o cartão que já existia não envia, e a régua não quebra nem diz que enviou.
      await adm`insert into canal (escritorio_id, id, conector, nome, endereco, ref_externa, situacao, setores_atendidos, conectado_em) values (${ESC}, 'canal-fin', 'whatsapp_web', 'Financeiro', '554133330077', 'sessao-fin', 'conectado', '{gestao_atendimento}', now())`
      await adm`update conversa set canal_id = 'canal-fin' where escritorio_id = ${ESC} and id = ${cv!.id}`
      const antes = (await um(adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)).n
      const r = await f(fabia, 'aprovacao.decidir', { cartao_id: (await passo(a.id))!.cartao_id, decisao: 'aprovado' })
      expect(r.status, JSON.stringify(r.corpo)).toBe(422)
      expect(r.corpo.mensagem).toContain('escreva ao cliente pela conversa')
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      for (const pilotos of [['c2'], ['c1']]) {
        await modo(pilotos)
        await andarRegua(base, { escritorio_id: ESC })
      }
      expect(await passo(c.id)).toMatchObject({ situacao: 'a_escrever', cartao_id: null, mensagem_id: null })
      expect((await aviso_(c.numero)).map((x) => x.corpo).join()).toContain('escreva ao cliente pela conversa')
      // O aviso formal continua valendo: quem o aprova sabe que tem de entregá-lo, e nada entra na conversa.
      await adm`update cobranca set vencimento = '2026-10-05' where escritorio_id = ${ESC} and id = ${c.id}`
      const formal = await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' })
      expect(formal.status, JSON.stringify(formal.corpo)).toBe(202)
      expect((await um(adm`select resumo_humano from cartao_aprovacao where escritorio_id = ${ESC} and id = ${formal.corpo.cartao_id}`)).resumo_humano).toContain('quem aprova entrega pela conversa')
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: formal.corpo.cartao_id, decisao: 'aprovado' }))
      // Aprovado não é entregue: sem a entrega, não há outro aviso nem pausa parcial.
      const quando = async () => (await um(adm`select aviso_formal_em from cobranca where escritorio_id = ${ESC} and id = ${c.id}`)).aviso_formal_em
      expect(await quando()).toBeNull()
      for (const medida of ['aviso_formal', 'pausa_parcial']) expect((await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida })).status, medida).toBe(422)
      // Nem a régua propõe em cima dele: avisa que falta entregar.
      await adm`update politica_financeira set regua = ${adm.json([{ id: 'crm-pausa', dias: 45, canal: 'whatsapp', tom: 'pausa', texto: 'x', quem: 'administrador', ativo: true }])} where escritorio_id = ${ESC}`
      await andarRegua(base, { escritorio_id: ESC })
      expect(await adm`select id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} and passo = 'crm-pausa'`).toEqual([])
      expect(await adm`select id from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-formal-${c.id}-%`}`).toHaveLength(1)
      const lista = async () => ok(await f(fabia, 'cobranca.obter', { cobranca_id: c.id })).lembretes_a_escrever as Record<string, any>[]
      const entrega = (await lista()).find((x) => x.tipo === 'aviso_formal')!
      expect(entrega.texto).toContain('Aviso formal de débito')
      ok(await f(fabia, 'cobranca.resolver_lembrete', { cobranca_id: c.id, passo_id: entrega.passo_id, desfecho: 'escrito' }))
      expect(await quando()).not.toBeNull()
      // O lembrete é outro ato: continua por escrever.
      expect((await lista()).map((x) => x.tipo)).toEqual(['lembrete'])
      expect((await um(adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)).n).toBe(antes)
    } finally {
      await adm`update conversa set canal_id = null where escritorio_id = ${ESC} and id = ${cv!.id}`
      await adm`delete from canal where escritorio_id = ${ESC} and id = 'canal-fin'`
      await adm`update escritorio set configuracao = ${configuracao ? adm.json(configuracao) : null} where id = ${ESC}`
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
      await adm`update cobranca set situacao = 'cancelada', motivo = 'Fim do teste' where escritorio_id = ${ESC} and id in (select cobranca_id from passo_regua where escritorio_id = ${ESC} and passo = 'crm')`
    }
  })
  it('cliente só com WhatsApp: três passos da régua, nenhum conta como enviado, um aviso por passo, e nada se perde', async () => {
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    const { configuracao } = await um(adm`select configuracao from escritorio where id = ${ESC}`)
    const naHora = async (d: string) => {
      definirRelogio(() => new Date(`${d}T15:00:00Z`))
      try {
        return await andarRegua(base, { escritorio_id: ESC })
      } finally {
        definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
      }
    }
    await zerarCreditos()
    await adm`update politica_financeira set regua = ${adm.json([0, 3, 7].map((dias) => ({ id: `w${dias}`, dias, canal: 'whatsapp', tom: 'cordial', texto: `Oi, {{contato}}: passo ${dias}`, quem: 'automatico', ativo: true })))} where escritorio_id = ${ESC}`
    await adm`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${adm.json({ envio_ao_cliente: { cobranca_honorarios: 'automatico' }, envio_pilotos: ['c2'] })} where id = ${ESC}`
    await adm`insert into canal (escritorio_id, id, conector, nome, endereco, ref_externa, situacao, setores_atendidos, conectado_em) values (${ESC}, 'canal-w', 'whatsapp_web', 'Financeiro', '554133330078', 'sessao-w', 'conectado', '{gestao_atendimento}', now())`
    const antigas = await adm`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c2' and arquivado_em is null and canal_id is null`
    await adm`update conversa set canal_id = 'canal-w' where escritorio_id = ${ESC} and id = any(${antigas.map((x) => x.id)})`
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    const passos = () => adm`select id, passo, situacao, mensagem_id, extras->>'texto' as texto from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} order by dias`
    const ler = async () => ok(await f(fabia, 'cobranca.obter', { cobranca_id: c.id }))
    const naLista = async () => (ok(await f(fabia, 'cobranca.listar', { cliente_id: 'c2', limite: 100 })).itens as Record<string, any>[]).find((x) => x.id === c.id)!.lembretes_a_escrever as Record<string, any>[]
    const mensagens = async () => (await um(adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)).n
    const antes = await mensagens()
    try {
      for (const d of ['2026-11-23', '2026-11-26', '2026-11-30', '2026-11-30']) await naHora(d)
      const ps = await passos()
      expect(ps.map((p) => [p.passo, p.situacao, p.mensagem_id])).toEqual(['w0', 'w3', 'w7'].map((p) => [p, 'a_escrever', null]))
      expect(await mensagens()).toBe(antes)
      // Um aviso à gestão por passo, e só um.
      for (const p of ps) {
        const avisos = await adm`select corpo from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-${p.id}%`}`
        expect(avisos.map((x) => x.corpo.includes('escreva ao cliente pela conversa')), p.passo).toEqual([true])
      }
      // O texto de cada passo fica guardado, e a cobrança o mostra pronto, com o boleto de agora.
      expect(ps.every((p) => /passo \d/.test(p.texto))).toBe(true)
      expect((await naLista()).map((x) => x.dias_do_passo)).toEqual([7, 3, 0])
      const cheia = await ler()
      expect(cheia.lembretes_a_escrever[0].texto).toContain('Boleto: 00190')
      expect(JSON.stringify(cheia.historico)).not.toContain('mensagem enviada')

      const resolver = (t: string, passo_id: string, mais: Record<string, unknown>) => f(t, 'cobranca.resolver_lembrete', { cobranca_id: c.id, passo_id, ...mais })
      expect((await resolver(fabia, ps[0]!.id, { desfecho: 'dispensado' })).status).toBe(422)
      ok(await resolver(fabia, ps[0]!.id, { desfecho: 'dispensado', motivo: 'Falei por telefone' }))
      expect((await resolver(fabia, ps[0]!.id, { desfecho: 'escrito' })).corpo.codigo).toBe('JA_DECIDIDO')
      // Pausada, não se manda escrever; tirada a pausa, volta.
      await adm`update cobranca set regua_pausada_ate = '2026-12-31' where escritorio_id = ${ESC} and id = ${c.id}`
      expect(await naLista()).toEqual([])
      await adm`update cobranca set regua_pausada_ate = null where escritorio_id = ${ESC} and id = ${c.id}`
      expect(await naLista()).toHaveLength(2)
      // Escrito o último, o anterior não se deve mais, e não conta como escrito.
      ok(await resolver(fabia, ps[2]!.id, { desfecho: 'escrito' }))
      expect((await passos()).map((p) => p.situacao)).toEqual(['dispensado', 'dispensado', 'escrito'])
      expect(await naLista()).toEqual([])
      expect(await mensagens()).toBe(antes)
    } finally {
      await adm`update conversa set canal_id = null where escritorio_id = ${ESC} and canal_id = 'canal-w'`
      await adm`delete from canal where escritorio_id = ${ESC} and id = 'canal-w'`
      await adm`update escritorio set configuracao = ${configuracao ? adm.json(configuracao) : null} where id = ${ESC}`
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
      await adm`update cobranca set situacao = 'cancelada', motivo = 'Fim do teste' where escritorio_id = ${ESC} and id = ${c.id}`
    }
  })
  it('pagou: o cartão da régua cai sozinho', async () => {
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    await andarRegua(base, { escritorio_id: ESC })
    const [passo] = await adm`select cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect((await um(adm`select status from cartao_aprovacao where id = ${passo!.cartao_id}`)).status).toBe('cancelado')
    expect((await f(fabia, 'aprovacao.decidir', { cartao_id: passo!.cartao_id, decisao: 'aprovado' })).status).not.toBe(200)
  })
  it('o cartão nasce pelo executor, em nome do sistema, também com a conexão do worker', async () => {
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    await andarRegua({ ...base, sql: dono.sql, boss: dono.boss, eventos: dono.eventos }, { escritorio_id: ESC })
    const [k] = await adm`select k.* from cartao_aprovacao k join passo_regua r on r.escritorio_id = k.escritorio_id and r.cartao_id = k.id where r.cobranca_id = ${c.id}`
    expect(k).toMatchObject({ status: 'pendente', pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null, ferramenta: 'cobranca.pausar_regua' })
    expect([...k!.pode_aprovar].sort()).toEqual(['u-fabia', 'u1'])
    expect(k!.argumentos).toMatchObject({ rotulo: 'cobranca.enviar_lembrete', executa_como: 'decisor', alcada: { papel_minimo: 'gestor', fora: [] } })
    expect(k!.resumo_humano).toContain(c.numero)
    // A cobrança cancelada por uma pessoa derruba o cartão do sistema, pelo executor.
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' })
    expect((await um(adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${k!.id}`)).status).toBe('cancelado')
    // O pedido e o cancelamento ficam na trilha, lidos por quem lê o cartão: o setor, o cliente e a ferramenta dele.
    const trilha = await adm`select nome, setor_id, cliente_id, ferramenta, ator_tipo, texto from evento where escritorio_id = ${ESC} and (aprovacao_id = ${k!.id} or resultado_ref = ${k!.id}) order by seq`
    expect(trilha.map((x) => x.nome)).toContain('aprovacao.cancelar')
    expect(trilha.length).toBeGreaterThan(1)
    for (const x of trilha) expect(x).toMatchObject({ setor_id: 'financeiro_escritorio', cliente_id: 'c2', ferramenta: 'cobranca.pausar_regua', ator_tipo: 'sistema' })
    expect(trilha[0]!.texto).not.toContain(c.numero)
  })
  it('a exceção não abre para cartão sem ação, e abre para quem só cobra', async () => {
    const e = { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-10', meio: 'pix', linhas: [{ descricao: `Serviço ${chave('x')}`, valor_centavos: 5000 }] }
    const r = await f(fabia, 'cobranca.criar', e)
    ok(await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
    // Um cartão sem ação, com a alçada escrita à mão: vale a regra geral.
    const id = chave('ca')
    await adm`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status)
      values (${ESC}, ${id}, 'cobranca.criar', ${adm.json({ alvo: { setor_id: 'financeiro_escritorio' }, alcada: { papel_minimo: 'gestor', fora: [] } })}, 'À mão', 'usuario', 'u-fabia', ${['u-fabia']}, 'pendente')`
    const x = await f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    expect([x.status, x.corpo.mensagem]).toEqual([403, expect.stringContaining('Quem pediu não decide')])
    expect((await um(adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)).status).toBe('pendente')
  })
  it('fechar o mês, cancelar NFS-e e pausar o cliente: quem pediu só decide se for o único com alçada', async () => {
    const c = await cobrar({ cliente_id: 'c2' })
    await adm`update cobranca set vencimento = '2026-10-05', aviso_formal_em = '2026-11-05' where escritorio_id = ${ESC} and id = ${c.id}`
    const n = await um(adm`select id from nota_servico_escritorio where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
    const pausa = ['suspensao.aplicar', { cobranca_id: c.id, medida: 'pausa_parcial' }] as const
    const formal = ['suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' }] as const
    const nota = ['nfse.escritorio.cancelar', { nota_id: n.id, motivo: 'Tomador errado' }] as const
    const mes = ['fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' }] as const
    const erro = (r: { corpo: { mensagem?: string } }) => String(r.corpo.mensagem)
    const pedir = async (t: string, [nome, e]: readonly [string, Record<string, unknown>]) => {
      // O mês só se fecha depois de terminar.
      if (nome === 'fechamento.fechar') definirRelogio(() => new Date('2026-12-02T15:00:00Z'))
      const r = await f(t, nome, e).finally(() => definirRelogio(() => new Date('2026-11-23T15:00:00Z')))
      expect(r.status, `${nome}: ${JSON.stringify(r.corpo)}`).toBe(202)
      const k = await um(adm`select pode_aprovar, argumentos -> 'alcada' as alcada from cartao_aprovacao where escritorio_id = ${ESC} and id = ${r.corpo.cartao_id}`)
      return { id: r.corpo.cartao_id as string, podem: k.pode_aprovar as string[], alcada: k.alcada as Record<string, unknown> }
    }
    const decidir = (t: string, id: string, decisao = 'aprovado') => f(t, 'aprovacao.decidir', { cartao_id: id, decisao })
    // Uma Administradora só: é ela quem decide, e isso está escrito no cartão.
    for (const x of [pausa, mes]) expect(await pedir(fernanda, x), x[0]).toMatchObject({ podem: ['u1'], alcada: { fora: [], quem_pede_decide: true } })
    const sozinha = await pedir(fernanda, pausa)
    await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-segunda', 'p-segunda', 'Segunda Administradora', 'administrador', 'segunda@teste.invalid', 'ativo')`
    try {
      for (const [t, eu, x] of [[fernanda, 'u1', pausa], [fernanda, 'u1', mes], [fernanda, 'u1', nota], [fabia, 'u-fabia', nota]] as const) {
        const k = await pedir(t, x)
        expect(k.podem, x[0]).toContain('u-segunda')
        expect(k.podem, x[0]).not.toContain(eu)
        expect(k.alcada, x[0]).toMatchObject({ fora: [eu] })
        expect(k.alcada, x[0]).not.toHaveProperty('quem_pede_decide')
        expect((await decidir(t, k.id)).status, x[0]).toBe(403)
      }
      // O cartão de quando ela era a única não vale depois que há outra.
      expect((await decidir(fernanda, sozinha.id)).status).toBe(403)
      // O aviso formal fica como estava: quem pediu decide.
      expect(await pedir(fernanda, formal)).toMatchObject({ podem: expect.arrayContaining(['u1', 'u-segunda']), alcada: { fora: [], quem_pede_decide: true } })
      // Pôr o campo à mão não adianta: o banco não deixa mudar a alçada, e a assinatura a cobre.
      const k = await pedir(fernanda, pausa)
      const mudada = (tx: typeof adm) => tx`update cartao_aprovacao set pode_aprovar = ${['u1']}, argumentos = jsonb_set(argumentos, '{alcada}', '{"papel_minimo":"administrador","fora":[],"quem_pede_decide":true}') where escritorio_id = ${ESC} and id = ${k.id}`
      await expect(mudada(adm)).rejects.toThrow('quem decide não mudam')
      await adm.begin(async (tx) => {
        await tx`set local session_replication_role = replica`
        await mudada(tx as never)
      })
      const r = await decidir(fernanda, k.id)
      expect([r.status, erro(r)]).toEqual([422, expect.stringContaining('assinatura')])
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-segunda'`
    }
    ok(await decidir(fernanda, sozinha.id))
    expect((await cobranca(c.id)).pausa_parcial_em).not.toBeNull()
    expect(JSON.stringify(await um(adm`select argumentos_resumo from evento where escritorio_id = ${ESC} and nome = 'suspensao.pausa_parcial' and resultado_ref = ${c.id}`))).toContain('excecao_segregacao')
  })
  it('o selo da decisão cobre a exceção: mudar `quem_pede_decide` depois de decidido o desfaz', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const antes = config.chaveDoCartao
    config.chaveDoCartao = privateKey
    try {
      // Fábia pede e decide: só pode porque a alçada diz.
      const r = await f(fabia, 'cobranca.criar', { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-10', meio: 'pix', linhas: [{ descricao: `Serviço ${chave('x')}`, valor_centavos: 5000 }] })
      ok(await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
      const c = (await um(adm`select ${colunasDaDecisao(adm as never)} from cartao_aprovacao c where c.escritorio_id = ${ESC} and c.id = ${r.corpo.cartao_id}`)) as DecisaoDoCartao & { selo: string }
      const a = c.argumentos as { alcada: Record<string, unknown> }
      expect([c.status, c.decidido_por, a.alcada.quem_pede_decide]).toEqual(['aprovado', 'u-fabia', true])
      expect(seloConfere(c, c.selo, publicKey)).toBe(true)
      const { quem_pede_decide: _, ...semExcecao } = a.alcada
      for (const alcada of [semExcecao, { ...a.alcada, fora: ['u-fabia'] }]) expect(seloConfere({ ...c, argumentos: { ...a, alcada } }, c.selo, publicKey)).toBe(false)
    } finally {
      config.chaveDoCartao = antes
    }
  })
  it('pelo integrante, na operação em que quem pede decide, o dono continua podendo decidir', async () => {
    const r = await f(fabia, 'cobranca.criar', { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-10', meio: 'pix', linhas: [{ descricao: `Serviço ${chave('x')}`, valor_centavos: 5000 }] }, { integrante: 'i-financeiro' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    ok(await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
  })
  it.each(['integrantes', 'notas'])('o worker de %s só precisa, fora do ambiente local, do segredo dos cartões do sistema: nem o das pessoas, nem o do token', (pacote) => {
    const { HEILD_SEGREDO_CARTAO: _, HEILD_SEGREDO_CARTAO_SISTEMA: _s, HEILD_SEGREDO_TOKEN: _t, ...env } = process.env
    const HEILD_CARTAO_CHAVE_PUBLICA = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const banco = 'postgres://ninguem@10.255.255.1:1/nada'
    const subir = (mais: Record<string, string>, timeout: number) => spawnSync(process.execPath, ['--import', 'tsx', `../pacotes/${pacote}/scripts/worker.ts`], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...env, HEILD_CARTAO_CHAVE_PUBLICA, HEILD_DEMONSTRACAO: '0', DATABASE_URL: banco, HEILD_PG_URL_WORKER: banco, HEILD_PG_URL_API: banco, NODE_ENV: 'production', ...mais }, encoding: 'utf8', timeout })
    const r = subir({}, 25_000)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('HEILD_SEGREDO_CARTAO_SISTEMA')
    // Com ele, passa das conferências: para na espera do banco, que não existe, e não por falta de segredo.
    expect(subir({ HEILD_SEGREDO_CARTAO_SISTEMA: 's'.repeat(40) }, 12_000).stderr).not.toContain('Defina HEILD_')
    // E não sobe com o que é só da API: o segredo dos cartões de pessoa e a chave que assina a decisão.
    const privada = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    for (const [nome, valor] of [['HEILD_SEGREDO_CARTAO', 'p'.repeat(40)], ['HEILD_CARTAO_CHAVE_PRIVADA', privada]] as const) {
      const dela = subir({ HEILD_SEGREDO_CARTAO_SISTEMA: 's'.repeat(40), [nome]: valor }, 25_000)
      expect([dela.status, dela.stderr]).toEqual([1, expect.stringContaining(`Tire ${nome} d`)])
      expect(dela.stderr).not.toContain(valor)
    }
  })
  it('preparar o lote e importar o extrato param no prazo do pedido: se ele acaba no meio, nada fica gravado', async () => {
    const conta = async () => (await sqlAdmin()`select (select count(*)::int from lote_faturamento where escritorio_id = ${ESC} and competencia = '2028-03') as lotes, (select count(*)::int from lancamento where escritorio_id = ${ESC}) as linhas`)[0]
    const antes = await conta()
    // O tempo acaba na última gravação da transação, antes de confirmar.
    const eventos = { gravar: async () => void (prazoDoPedido()!.ate = 0) }
    const defs = extensaoFinanceiro().ferramentas!({ sql: sqlApi(), eventos } as never)
    const ctx = { escritorio_id: ESC, ator: { tipo: 'sistema', nome: 'Teste' }, origem: 'tela' }
    for (const [nome, e] of [['faturamento.preparar_lote', { competencia: '2028-03' }], ['extrato.importar', { conta_id: 'bc-inter', ofx: `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>20261120<TRNAMT>12.34<FITID>${chave('prazo')}<MEMO>Prazo</STMTTRN></BANKTRANLIST></OFX>` }]] as const) {
      const d = defs.find((x) => x.nome === nome)!
      const erro = await new Promise((ok) => comPrazoDoPedido({ inicio: Date.now(), livre: () => false }, () => void Promise.resolve(d.executar(e as never, ctx as never)).then(() => ok('gravou'), ok)))
      expect(erro, nome).toMatchObject({ codigo: 'SERVICO_INDISPONIVEL' })
      expect(await conta(), nome).toEqual(antes)
    }
  })
  it('pelo integrante, o cartão segue a mesma alçada: o dono, que é quem pede, fica de fora', async () => {
    const pelaFabia = { integrante: 'i-financeiro' }
    const c = await cobrar({ cliente_id: 'c2' })
    const conta = ok(await f(fabia, 'conta_pagar.capturar', { fornecedor: `Fornecedor ${chave('i')}`, valor_centavos: 100_000, vencimento: '2026-12-05', competencia: '2026-11', categoria: 'Software' }, pelaFabia)).id
    for (const [nome, e] of [['cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' }], ['conta_pagar.aprovar', { conta_id: conta }]] as const) {
      const r = await f(fabia, nome, e, pelaFabia)
      expect(r.status, JSON.stringify(r.corpo)).toBe(202)
      const k = await um(adm`select pode_aprovar, pedido_por_tipo, usuario_dono_id from cartao_aprovacao where escritorio_id = ${ESC} and id = ${r.corpo.cartao_id}`)
      expect(k, nome).toMatchObject({ pedido_por_tipo: 'integrante', usuario_dono_id: 'u-fabia', pode_aprovar: ['u1'] })
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).status, nome).toBe(403)
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
    }
    // A dona aprova direto a conta que o integrante dela lançou? Não: lançar por ele é lançar.
    const outra = ok(await f(fabia, 'conta_pagar.capturar', { fornecedor: `Fornecedor ${chave('i')}`, valor_centavos: 100_000, vencimento: '2026-12-05', competencia: '2026-11', categoria: 'Software' }, pelaFabia)).id
    expect((await f(fabia, 'conta_pagar.aprovar', { conta_id: outra })).status).toBe(202)
  })
  it('com a porta genérica fechada, a pessoa pede, outra decide, e o cartão não se mexe por fora', async () => {
    const era = config.portaGenericaFechada
    config.portaGenericaFechada = true
    try {
      const c = await cobrar({ cliente_id: 'c2' })
      const r = await f(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' })
      expect(r.status).toBe(202)
      const id = r.corpo.cartao_id
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })).status).toBe(403)
      for (const [op, args] of [['cartoes.decidir', [id, 'aprovado', {}]], ['cartoes.atualizar', [id, { pode_aprovar: ['u-fabia'] }]]] as const) expect((await operacao(app, fabia, { tipo: 'operacao', operacao: op, argumentos: args })).status, op).toBeGreaterThanOrEqual(400)
      expect(await um(adm`select status, pode_aprovar from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)).toMatchObject({ status: 'pendente', pode_aprovar: expect.not.arrayContaining(['u-fabia']) })
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' }))
    } finally {
      config.portaGenericaFechada = era
    }
  })
  it('o sistema só cancela cartão que ele pediu, e só no próprio escritório', async () => {
    const c = await cobrar()
    const r = await f(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' })
    await comEscritorio(dono.sql, ESC, (tx) => cartoesDoSistema('Financeiro').cancelar(tx, ESC, [r.corpo.cartao_id], 'Não devia'))
    expect((await um(adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${r.corpo.cartao_id}`)).status).toBe('pendente')
  })
  it('cobrança que a regra recusa não deixa passo gravado nem para as outras', async () => {
    const ruim = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    const boa = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
    const cartoes = cartoesDoSistema('Financeiro')
    const recusa: Base = { ...base, cartoes: { ...cartoes, pedir: async (tx, esc, o, e) => (e.cobranca_id === ruim.id ? { recusa: 'Não há quem decida.', codigo: 'SEM_APROVADOR' } : cartoes.pedir(tx, esc, o, e)) } }
    await andarRegua(recusa, { escritorio_id: ESC })
    const passos = (id: string) => adm`select situacao from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${id}`
    expect(await passos(ruim.id)).toEqual([])
    expect(await passos(boa.id)).toEqual([{ situacao: 'cartao' }])
    expect(await adm`select corpo from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-recusada-${ruim.id}-%`}`).toHaveLength(1)
    await andarRegua(base, { escritorio_id: ESC })
    expect(await passos(ruim.id)).toEqual([{ situacao: 'cartao' }])
  })
})

describe('extrato, fechamento e gestão', () => {
  const ofx = (ls: [string, string, number, string][]) => `<OFX><BANKTRANLIST>${ls.map(([id, d, v, m]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${v.toFixed(2)}<FITID>${id}<MEMO>${m}</STMTTRN>`).join('')}</BANKTRANLIST></OFX>`
  it('importa sem repetir, sugere o par e a pessoa confirma: a cobrança baixa', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 77_777 })
    const arquivo = ofx([['X1', '20261123', 777.77, 'PIX REC PADARIA PAO QUENTE'], ['X2', '20261123', -12.5, 'TARIFA QUALQUER'], ['X3', '20261005', 10, 'MES FECHADO']])
    expect(ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: arquivo }))).toMatchObject({ importados: 2, repetidos: 0, em_mes_fechado: 1, sugeridos: 1 })
    expect(ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: arquivo }))).toMatchObject({ importados: 0, repetidos: 2 })
    const [l] = await adm`select id, vinculo from lancamento where escritorio_id = ${ESC} and id_externo = 'X1'`
    expect(l!.vinculo).toEqual({ tipo: 'cobranca', id: c.id })
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: l!.id, vinculo: l!.vinculo }))
    expect((await cobranca(c.id)).situacao).toBe('paga')
    // O crédito estava em nome do cliente: o aviso do provedor que chega depois é outro pagamento, e vira crédito dele.
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect((await cobranca(c.id)).valor_pago).toBe(777.77)
  })
  it('mês fechado não muda: nem pela ferramenta, nem por fora dela; reabrir é do Administrador', async () => {
    definirRelogio(() => new Date('2026-12-02T15:00:00Z'))
    try {
      const r = await f(fernanda, 'fechamento.fechar', { competencia: '2026-11' })
      expect(r.status).toBe(422)
      expect((await f(fabia, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })).status).toBe(403)
      const antes = ok(await f(fernanda, 'resultado.apurar', { competencia: '2026-11' }))
      expect(antes.situacao).toBe('aberto')
      await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })
      const fechado = ok(await f(fernanda, 'resultado.apurar', { competencia: '2026-11' }))
      expect(fechado).toMatchObject({ situacao: 'fechado', receita_centavos: antes.receita_centavos, resultado_centavos: antes.resultado_centavos })
      const cr = await f(fabia, 'cobranca.criar', { cliente_id: 'c1', competencia: '2026-11', vencimento: '2026-12-20', meio: 'pix', linhas: [{ descricao: 'Tarde demais', valor_centavos: 100 }] })
      expect(cr.corpo.erro?.codigo ?? cr.corpo.codigo).toBe('COMPETENCIA_FECHADA')
      await expect(adm`update conta_pagar set valor = valor + 1 where escritorio_id = ${ESC} and fornecedor = 'Energisa' and competencia = '2026-11' and situacao = 'capturada'`).rejects.toThrow(/fechada/)
      await expect(adm`insert into lancamento (escritorio_id, id, titular_tipo, conta_id, data, valor, descricao_extrato, origem, situacao) values (${ESC}, 'x-fechado', 'escritorio', 'bc-inter', '2026-11-10', 1, 'x', 'manual', 'nao_conciliado')`).rejects.toThrow(/fechada/)
      ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Nota esquecida' }))
      expect(ok(await f(fernanda, 'resultado.apurar', { competencia: '2026-11' })).situacao).toBe('reaberto')
    } finally {
      definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
    }
  })
  it('a conta de mês fechado que a busca traz não se perde: vira pendência no mês aberto, avisa a gestão, e uma pessoa diz em que mês fica', async () => {
    const retrato = async () => (await adm`select to_jsonb(f) as f, (select jsonb_agg(to_jsonb(p) order by p.id) from conta_pagar p where p.escritorio_id = f.escritorio_id and p.competencia = '2026-10') as contas from fechamento_financeiro f where f.escritorio_id = ${ESC} and f.competencia = '2026-10'`)[0]
    const antes = await retrato()
    expect((antes!.f as { situacao: string }).situacao).toBe('fechado')
    const conta = { fornecedor: `Água ${chave('dda')}`, valor_centavos: 31_240, vencimento: '2026-11-30', competencia: '2026-10', origem: 'dda', categoria: 'Ocupação' }
    const avisos = (id: string) => adm`select titulo, corpo, destinatario_ids, prioridade from notificacao where escritorio_id = ${ESC} and acao->>'conta_id' = ${id}`
    // A pessoa que lança à mão está na tela: lê o que aconteceu e o que fazer.
    const amao = await f(fabia, 'conta_pagar.capturar', { ...conta, origem: 'manual' })
    expect(amao.status).toBe(422)
    expect(JSON.stringify(amao.corpo)).toMatch(/2026-10 está fechada\. Lance a conta em 2026-11, o mês aberto, ou reabra 2026-10 com motivo/)
    // O integrante a trouxe do DDA.
    const pelaBusca = { integrante: 'i-financeiro' }
    const r = ok(await f(fabia, 'conta_pagar.capturar', conta, pelaBusca))
    const id = r.id as string
    expect((await adm`select situacao, competencia, competencia_fechada, categoria from conta_pagar where escritorio_id = ${ESC} and id = ${id}`)[0]).toEqual({ situacao: 'capturada', competencia: '2026-11', competencia_fechada: '2026-10', categoria: 'Ocupação' })
    const [sino, ...resto] = await avisos(id)
    expect(resto).toHaveLength(0)
    expect(sino).toMatchObject({ titulo: 'Chegou conta de mês fechado', prioridade: 'alta' })
    expect(sino!.corpo).toMatch(/Nada mudou no mês fechado\. Reabra-o, ou classifique a conta em 2026-11/)
    expect((sino!.destinatario_ids as string[]).length).toBeGreaterThan(0)
    const lista = ok(await f(fernanda, 'conta_pagar.listar', { situacao: 'capturada', competencia: '2026-11' })).itens as { id: string; competencia_fechada: string; alerta: string }[]
    expect(lista.find((x) => x.id === id)).toMatchObject({ competencia_fechada: '2026-10', alerta: expect.stringContaining('reabra o mês ou lance no mês aberto') })
    // A busca de amanhã a encontra: nem outra conta, nem outro aviso.
    expect((await f(fabia, 'conta_pagar.capturar', conta, pelaBusca)).status).toBe(422)
    expect(await adm`select id from conta_pagar where escritorio_id = ${ESC} and fornecedor = ${conta.fornecedor}`).toHaveLength(1)
    expect(await avisos(id)).toHaveLength(1)
    // Quem confere o mês vê a conta que impede fechar.
    const naConferencia = async () => (ok(await f(fabia, 'fechamento.conferir', { competencia: '2026-11' })).contas_a_decidir as { conta_id: string }[]).find((x) => x.conta_id === id)
    expect(await naConferencia()).toEqual({ conta_id: id, fornecedor: conta.fornecedor, valor_centavos: 31_240, moeda: 'BRL', vencimento: '2026-11-30', situacao: 'capturada', competencia_fechada: '2026-10' })
    // Sem a decisão ela não se aprova, o integrante não decide, e quem decide diz o mês.
    expect((await f(fernanda, 'conta_pagar.aprovar', { conta_id: id })).status).toBe(422)
    const doIntegrante = await f(fabia, 'conta_pagar.classificar', { conta_id: id, categoria: 'Ocupação', competencia: '2026-11' }, pelaBusca)
    expect(doIntegrante.corpo.erro?.codigo ?? doIntegrante.corpo.codigo).toBe('SO_PESSOA_DECIDE')
    expect(JSON.stringify((await f(fabia, 'conta_pagar.classificar', { conta_id: id, categoria: 'Ocupação' })).corpo)).toMatch(/Diga em `competencia` em que mês ela fica/)
    expect((await f(fabia, 'conta_pagar.classificar', { conta_id: id, categoria: 'Ocupação', competencia: '2026-10' })).status).toBe(422)
    // O mês aberto também não fecha com ela esperando.
    definirRelogio(() => new Date('2026-12-02T15:00:00Z'))
    try {
      const naoFecha = async () => expect(JSON.stringify((await f(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })).corpo)).toMatch(/conta a pagar de mês já fechado esperando em 2026-11/)
      await naoFecha()
      // Contestada, ela continua sem mês decidido.
      ok(await f(fabia, 'conta_pagar.contestar', { conta_id: id, motivo: 'Valor acima do contrato' }))
      await naoFecha()
      expect(await naConferencia()).toMatchObject({ situacao: 'contestada' })
    } finally {
      definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
    }
    expect(await retrato()).toEqual(antes)
    ok(await f(fabia, 'conta_pagar.classificar', { conta_id: id, categoria: 'Ocupação', competencia: '2026-11' }))
    expect((await adm`select situacao, competencia, competencia_fechada, alerta from conta_pagar where escritorio_id = ${ESC} and id = ${id}`)[0]).toEqual({ situacao: 'aguardando_aprovacao', competencia: '2026-11', competencia_fechada: null, alerta: null })
  })
  it('a conta descartada não volta a cada busca; à mão, uma pessoa pode lançar de novo', async () => {
    const conta = { fornecedor: `Gás ${chave('dda')}`, valor_centavos: 5_500, vencimento: '2026-11-29', competencia: '2026-10', origem: 'dda' }
    const pelaBusca = { integrante: 'i-financeiro' }
    const id = ok(await f(fabia, 'conta_pagar.capturar', conta, pelaBusca)).id as string
    ok(await f(fabia, 'conta_pagar.cancelar', { conta_id: id, motivo: 'Não é do escritório' }))
    for (const r of [await f(fabia, 'conta_pagar.capturar', conta, pelaBusca), await f(fabia, 'conta_pagar.capturar', { ...conta, competencia: '2026-11' }, pelaBusca), await f(fabia, 'conta_pagar.capturar', conta)]) {
      expect(r.status).toBe(422)
      expect(JSON.stringify(r.corpo)).toContain('já chegou e foi descartada: Não é do escritório')
    }
    expect(await adm`select id from conta_pagar where escritorio_id = ${ESC} and fornecedor = ${conta.fornecedor}`).toHaveLength(1)
    expect(await adm`select id from notificacao where escritorio_id = ${ESC} and titulo = 'Chegou conta de mês fechado' and corpo like ${`${conta.fornecedor}%`}`).toHaveLength(1)
    const nova = ok(await f(fabia, 'conta_pagar.capturar', { ...conta, competencia: '2026-11', origem: 'manual' })).id as string
    ok(await f(fabia, 'conta_pagar.cancelar', { conta_id: nova, motivo: 'Teste' }))
  })
  it('a conta de mês fechado também pode voltar ao mês dela, depois de reaberto', async () => {
    const conta = { fornecedor: `Luz ${chave('dda')}`, valor_centavos: 9_900, vencimento: '2026-11-28', competencia: '2026-10', origem: 'email' }
    const id = ok(await f(fabia, 'conta_pagar.capturar', conta, { integrante: 'i-financeiro' })).id as string
    ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-10', motivo: 'Chegou a conta de luz' }))
    try {
      ok(await f(fabia, 'conta_pagar.classificar', { conta_id: id, categoria: 'Ocupação', competencia: '2026-10' }))
      expect((await adm`select situacao, competencia, competencia_fechada from conta_pagar where escritorio_id = ${ESC} and id = ${id}`)[0]).toEqual({ situacao: 'aguardando_aprovacao', competencia: '2026-10', competencia_fechada: null })
    } finally {
      await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-10', aceitar_pendencias: 'Conferido à mão' })
    }
  })
  it('o login da API, com a marca da restauração ligada à mão, não mexe em mês fechado nem apaga', async () => {
    const claims = JSON.stringify({ escritorio_id: ESC, sub: 'u1', app_metadata: { escritorio_id: ESC } })
    const tentar = (sql: string) =>
      sqlApi().begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${claims}, true), set_config('heild.restaurando', 'sim', true)`
        await tx`set local role api_executor`
        const r = await tx.unsafe(sql)
        return [r.count, r[0]] as const
      })
    const fechado = await um(adm`select situacao from fechamento_financeiro where escritorio_id = ${ESC} and competencia = '2026-10'`)
    expect(fechado.situacao).toBe('fechado')
    const recusa = { code: '42501', message: expect.stringMatching(/^A competência 2026-10 está fechada\. Lance no mês aberto, ou reabra este com motivo\.$/) }
    const inserir = (t: string, resto: string) => `insert into ${t} (escritorio_id, id, titular_tipo, ${resto}`
    await expect(tentar("update cobranca set valor = valor + 1 where competencia = '2026-10'")).rejects.toMatchObject(recusa)
    await expect(tentar(`${inserir('conta_pagar', 'fornecedor, valor, vencimento, competencia, origem, categoria, situacao')}) values ('${ESC}', 'cp-marca', 'escritorio', 'X', 1, '2026-10-20', '2026-10', 'manual', 'Software', 'capturada')`)).rejects.toMatchObject(recusa)
    await expect(tentar(`${inserir('lancamento', 'conta_id, data, valor, descricao_extrato, origem, situacao')}) values ('${ESC}', 'lc-marca', 'escritorio', 'bc-inter', '2026-10-10', 1, 'x', 'manual', 'nao_conciliado')`)).rejects.toMatchObject(recusa)
    // O dinheiro que chega não se recusa: vai para o primeiro mês aberto, também com a marca.
    const [, r] = await tentar(`insert into recebimento (escritorio_id, id, valor, pago_em, meio, tarifa, pagador, origem, situacao) values ('${ESC}', 'rc-marca-${chave('m')}', 1, '2026-10-10', 'pix', 0, 'X', 'manual', 'nao_localizado') returning competencia_caixa`)
    expect(r!.competencia_caixa).toBe('2026-11')
    await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and id like 'rc-marca-%'`
    await expect(tentar('delete from emissao_cobranca')).rejects.toMatchObject({ code: '42501' })
    // Nem na migração: a troca automática no fim de `migrar` não é o que protege.
    expect(readFileSync(new URL('../../app/supabase/migrations/20261225100000_e7b_financeiro.sql', import.meta.url), 'utf8')).not.toContain('heild.restaurando')
  })
  it('as leituras de gestão respondem, e o orçado diz por que ainda não liga', async () => {
    const cx = ok(await f(fabia, 'caixa.projetar', {}))
    expect(cx.semanas).toHaveLength(13)
    ok(await f(fabia, 'caixa.salvar_cenario', { nome: 'Sem o maior cliente', ajuste_entradas_pct: -50, ajuste_saidas_pct: 0 }))
    const [cen] = await adm`select id from cenario_caixa where escritorio_id = ${ESC} and nome = 'Sem o maior cliente'`
    const pior = ok(await f(fabia, 'caixa.projetar', { cenario_id: cen!.id }))
    expect(pior.semanas.at(-1).saldo_centavos).toBeLessThan(cx.semanas.at(-1).saldo_centavos)
    expect(ok(await f(fabia, 'inadimplencia.apurar', {}))).toHaveProperty('faixas')
    expect(ok(await f(fernanda, 'orcamento.comparar', { competencia: '2026-10' }))).toMatchObject({ disponivel: false, motivo: expect.stringContaining('6 meses fechados') })
    expect((await f(fernanda, 'orcamento.salvar', { ano: 2027, linhas: [{ competencia: '2027-01', categoria: 'Aluguel', valor_centavos: 1 }] })).status).toBe(422)
    const rent = ok(await f(fernanda, 'rentabilidade.listar', { competencia: '2026-10' }))
    expect(rent.itens.length).toBeGreaterThan(0)
    expect(rent.itens.some((i: { pelo_faturado: unknown }) => i.pelo_faturado)).toBe(true)
    expect(ok(await f(fernanda, 'custo_hora.apurar', { competencia: '2026-10' })).apurado_centavos).toBeGreaterThan(0)
  })
  it('NFS-e em dúvida com a consulta recusada não vira rejeitada nem sai de novo', async () => {
    let emissoesFeitas = 0
    let consulta: 'recusa' | 'acha' = 'recusa'
    const notas: PortaNotas = {
      emitir: async () => {
        emissoesFeitas++
        throw new Error('ETIMEDOUT')
      },
      consultar: async () => {
        if (consulta === 'recusa') throw new ErroConector('RECUSADO', 'O emissor recusou a consulta.')
        return { numero: '2026/90', id_externo: 'n-90' }
      },
      cancelar: async () => undefined,
    }
    const c = await cobrar()
    const [n] = await adm`select id from nota_servico_escritorio where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    const passo = () => tratarNota({ ...base, notas }, { escritorio_id: ESC, nota_id: n!.id }).catch(() => undefined)
    const nota = () => um(adm`select emissao, situacao from nota_servico_escritorio where escritorio_id = ${ESC} and id = ${n!.id}`)
    await passo()
    await passo()
    expect(await nota()).toMatchObject({ emissao: 'em_duvida' })
    consulta = 'acha'
    await passo()
    expect(await nota()).toEqual({ emissao: 'emitida', situacao: 'emitida' })
    expect(emissoesFeitas).toBe(1)
  })
  it('repasse de custo vira avulso, que só entra na fatura com o aceite', async () => {
    ok(await f(fabia, 'repasse_custo.registrar', { cliente_id: 'c4', competencia: '2026-11', origem: 'certidoes', descricao: 'Certidões', valor_centavos: 4500 }))
    const [r] = ok(await f(fabia, 'repasse_custo.listar', { decisao: 'pendente' })).itens
    ok(await f(fabia, 'repasse_custo.decidir', { repasse_id: r.id, decisao: 'repassar' }))
    expect(await um(adm`select a.situacao, a.valor from repasse_custo r join servico_avulso a on a.escritorio_id = r.escritorio_id and a.id = r.avulso_id where r.id = ${r.id}`)).toEqual({ situacao: 'proposto', valor: 45 })
  })
  it('a lista anda por cursor sem repetir nem pular', async () => {
    const todas: string[] = []
    let cursor: string | undefined
    do {
      const r = ok(await f(fabia, 'cobranca.listar', { limite: 7, ...(cursor ? { cursor } : {}) }))
      todas.push(...r.itens.map((i: { id: string }) => i.id))
      cursor = r.proximo ?? undefined
    } while (cursor)
    expect(new Set(todas).size).toBe(todas.length)
    expect(todas.length).toBe((await um(adm`select count(*)::int as n from cobranca where escritorio_id = ${ESC} and arquivado_em is null`)).n)
    expect((await f(fabia, 'cobranca.listar', { cursor: 'xx' })).corpo.codigo).toBe('CURSOR_INVALIDO')
  })
})

/** Um cenário por achado da revisão independente do PR (docs/backend/entregas/BE-E7B.md). */
describe('revisão independente: um cenário por achado', () => {
  const HOJE = '2026-11-23T15:00:00Z'
  const em = async (quando: string, fazer: () => Promise<void>) => {
    definirRelogio(() => new Date(quando))
    try {
      await fazer()
    } finally {
      definirRelogio(() => new Date(HOJE))
    }
  }
  const criar = (e: Record<string, unknown>) => ({ cliente_id: 'c2', competencia: '2026-12', vencimento: '2026-12-10', meio: 'boleto', linhas: [{ descricao: `Serviço ${chave('r')}`, valor_centavos: 50_000 }], ...e })
  const ofx = (id: string, d: string, v: number, memo: string) => `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${d}<TRNAMT>${v.toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>`
  const lancamento = (id: string) => um(adm`select * from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)
  const caixaDe = async (m: string) => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r as Record<string, number>
  const eventoDe = (nome: string, ref: string) => um(adm`select argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${ref} and nome = ${nome} order by criado_em desc limit 1`)
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))

  it('1. o crédito que o aviso já baixou não baixa a cobrança do mês seguinte', async () => {
    const nov = await cobrar({ cliente_id: 'c2', valor: 50_000 })
    await aviso(asaas.evento('PAYMENT_RECEIVED', nov.chave, { pago_em: '2026-11-10' }))
    const dez = await comCartao(fabia, 'cobranca.criar', criar({}))
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: ofx('R1', '20261110', 500, 'TED ASAAS GESTAO FINANCEIRA') }))
    const l = await lancamento('R1')
    expect(l.vinculo).toEqual({ tipo: 'cobranca', id: nov.id })
    // Mesmo que a pessoa escolha dezembro, o dinheiro já entrou.
    const errado = await f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: { tipo: 'cobranca', id: dez.id } })
    expect(errado.status).toBe(422)
    expect(mensagem(errado)).toContain('já entrou')
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: l.vinculo }))
    expect(await cobranca(dez.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await adm`select lancamento_id, valor from recebimento where escritorio_id = ${ESC} and cobranca_id = ${nov.id}`).toEqual([{ lancamento_id: l.id, valor: 500 }])
  })
  it('1. pelo id do pagamento, mesmo com o crédito líquido de tarifa, concilia sozinho', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 61_000 })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const [r] = await adm`select id, id_fonte from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: ofx('R2', '20261123', 608.01, `CRED ${r!.id_fonte}`) }))
    const l = await lancamento('R2')
    expect(l.situacao).toBe('conciliado')
    expect((await um(adm`select lancamento_id from recebimento where escritorio_id = ${ESC} and id = ${r!.id}`)).lancamento_id).toBe(l.id)
  })
  it('2. em dúvida com o provedor fora: segue em dúvida, na conexão de origem, e não sai de novo', async () => {
    asaas.falhas.push('cair_depois')
    const c = await cobrar()
    asaas.naConsulta.push('limite')
    await maisTarde(c.id)
    expect(await um(adm`select situacao, conexao_id from emissao_cobranca where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)).toEqual({ situacao: 'em_duvida', conexao_id: conexao.id })
    await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC}`
    await adm`insert into conexao_cobranca (escritorio_id, id, provedor, nome, ambiente, situacao, conexao_ref) values (${ESC}, 'cx-outra', 'asaas', 'Outra', 'teste', 'ativa', 'outra')`
    try {
      await rodarEmissao(c.id)
      expect((await emissoes(c.id))[0]!.conexao_id).toBe(conexao.id)
      expect(asaas.vivas(c.chave)).toHaveLength(1)
    } finally {
      await adm`update conexao_cobranca set situacao = 'desligada' where escritorio_id = ${ESC} and id = 'cx-outra'`
      await adm`update conexao_cobranca set situacao = 'ativa' where escritorio_id = ${ESC} and id = ${conexao.id}`
    }
    await rodarEmissao(c.id)
    expect(await emissoes(c.id)).toMatchObject([{ situacao: 'emitida', conexao_id: conexao.id }])
    expect(asaas.vivas(c.chave)).toHaveLength(1)
  })
  it('3. lote aprovado e emitido depois do vencimento: todo boleto sai com cinco dias ou mais', async () => {
    let lote = ''
    await em('2027-03-02T15:00:00Z', async () => {
      lote = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-03' })).lote_id
    })
    await em('2027-03-12T15:00:00Z', async () => {
      await comCartao(fabia, 'faturamento.aprovar_lote', { lote_id: lote })
      const [i] = await adm`select min(vencimento)::text as v from lote_item where escritorio_id = ${ESC} and lote_id = ${lote} and situacao = 'incluido'`
      expect(i!.v >= '2027-03-17').toBe(true)
    })
    await em('2027-03-20T15:00:00Z', async () => {
      await faturarLote(base, { escritorio_id: ESC, lote_id: lote })
      const [c] = await adm`select min(vencimento)::text as v, count(*)::int as n from cobranca where escritorio_id = ${ESC} and lote_id = ${lote}`
      expect(c!.n).toBeGreaterThan(3)
      expect(c!.v >= '2027-03-25').toBe(true)
    })
    // A fila ainda ficou parada: o que sai no dia 24 também tem cinco dias.
    await em('2027-03-24T15:00:00Z', async () => {
      const cs = await adm`select id from cobranca where escritorio_id = ${ESC} and lote_id = ${lote} and cliente_id in (select id from cliente where escritorio_id = ${ESC} and documento is not null)`
      await rodarEmissao(cs[0]!.id)
      const [e] = await adm`select e.situacao, e.erro, e.chave, e.vencimento::text as via, p.vencimento::text as parcela, c.vencimento::text as cobranca from emissao_cobranca e join parcela p on p.escritorio_id = e.escritorio_id and p.id = e.parcela_id join cobranca c on c.escritorio_id = e.escritorio_id and c.id = e.cobranca_id where e.escritorio_id = ${ESC} and e.cobranca_id = ${cs[0]!.id}`
      expect(e).toMatchObject({ situacao: 'emitida', via: '2027-03-29', parcela: '2027-03-29', cobranca: '2027-03-29' })
      expect(asaas.vivas(e!.chave)[0]).toMatchObject({ dueDate: '2027-03-29' })
    })
  })
  it.each([
    // Escolhida por uma pessoa: a data dela vale até o próprio dia. Passou, saem cinco dias.
    ['dois dias antes dela', '2027-04-05T15:00:00Z', '2027-04-07'], ['no próprio dia', '2027-04-07T15:00:00Z', '2027-04-07'], ['depois da data', '2027-04-09T15:00:00Z', '2027-04-14'],
  ] as const)('11ª. o vencimento do cartão da cobrança avulsa é o que vai no pedido ao provedor: emitida %s', async (_n, quando, sai) => {
    let c!: { id: string }
    await em('2027-04-05T15:00:00Z', async () => {
      const r = await f(fabia, 'cobranca.criar', { cliente_id: 'c1', competencia: '2027-04', vencimento: '2027-04-07', meio: 'boleto', linhas: [{ descricao: `Serviço ${chave('s')}`, valor_centavos: 10_000 }] })
      expect((await um(adm`select resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)).resumo_humano).toContain('vencimento 07/04/2027 (se o boleto sair depois desse dia, vence 5 dias depois de sair)')
      c = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).executado as { id: string }
    })
    await em(quando, async () => {
      await rodarEmissao(c.id)
      expect(asaas.vivas((await emissoes(c.id))[0]!.chave as string)).toMatchObject([{ dueDate: sai }])
    })
  })
  it('11ª. o vencimento do cartão do lote, cliente por cliente, é o que vai no pedido ao provedor, e a emissão atrasada segue a regra que ele diz', async () => {
    let lote = ''
    let cs: Record<string, any>[] = []
    const enviado = async (c: Record<string, any>) => asaas.vivas((await emissoes(c.id))[0]!.chave as string)[0]!.dueDate as string
    await em('2027-06-02T15:00:00Z', async () => {
      lote = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-06' })).lote_id
    })
    // Aprovado dias depois de preparado: o cartão já diz a data empurrada, e não a do lote.
    await em('2027-06-12T15:00:00Z', async () => {
      const r = await f(fabia, 'faturamento.aprovar_lote', { lote_id: lote })
      const { resumo_humano } = await um(adm`select resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)
      expect(resumo_humano).toContain('Boleto que sair a menos de 5 dias do vencimento vence 5 dias depois de sair')
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
      await faturarLote(base, { escritorio_id: ESC, lote_id: lote })
      cs = [...(await adm`select c.id, k.nome, k.documento from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id where c.escritorio_id = ${ESC} and c.lote_id = ${lote} and k.documento is not null order by c.id`)]
      expect(cs.length).toBeGreaterThan(1)
      for (const c of cs.slice(1)) {
        await rodarEmissao(c.id)
        const [a, m, d] = (await enviado(c)).split('-')
        expect(resumo_humano.split('; ').find((x: string) => x.includes(`${c.nome}, `)), c.nome).toContain(`vence ${d}/${m}/${a}`)
      }
      expect(resumo_humano).toContain('17/06/2027')
    })
    // A que substitui uma do lote segue a regra do lote, e o cartão mostra a data que sai, e não a pedida.
    await em('2027-06-12T15:00:00Z', async () => {
      const r = await f(fabia, 'cobranca.substituir', { cobranca_id: cs[1]!.id, vencimento: '2027-06-13', motivo: 'Data errada' })
      expect((await um(adm`select resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)).resumo_humano).toContain('vencimento 17/06/2027 (se o boleto sair depois de 12/06/2027, vence 5 dias depois de sair)')
      const nova = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).executado as { id: string }
      await rodarEmissao(cs[1]!.id)
      await rodarEmissao(nova.id)
      expect(await enviado(nova)).toBe('2027-06-17')
    })
    await em('2027-06-28T15:00:00Z', async () => {
      await rodarEmissao(cs[0]!.id)
      expect(await enviado(cs[0]!)).toBe('2027-07-03')
    })
  })
  it('13ª, 6. o que já estava pago antes da coluna fica com o valor pago de verdade, na migração e na semente', async () => {
    const ler = async (sql: any) => ({
      cobrancas: await sql`select id, valor_pago::float8 as pago from cobranca where escritorio_id = ${ESC} and id in ('cb-c1-10','cb-c2-10','cb-c3-10','cb-c5-10','cb-c8-11','cb-c1-11') order by id`,
      parcelas: await sql`select id, valor_pago::float8 as pago from parcela where escritorio_id = ${ESC} and id like 'pc-c2-10-%' order by id`,
    })
    const certo = {
      cobrancas: [['cb-c1-10', 7500], ['cb-c1-11', 0], ['cb-c2-10', 1675], ['cb-c3-10', 5780], ['cb-c5-10', 14800], ['cb-c8-11', 3200]].map(([id, pago]) => ({ id, pago })),
      parcelas: [{ id: 'pc-c2-10-1', pago: 1675 }, { id: 'pc-c2-10-2', pago: 0 }],
    }
    const texto = readFileSync(new URL('../../app/supabase/migrations/20261225100000_e7b_financeiro.sql', import.meta.url), 'utf8')
    const [de, ate] = [texto.indexOf('-- O que já estava pago antes desta coluna'), texto.indexOf('-- Fim do valor pago.')]
    expect(de > 0 && ate > de && ate < texto.indexOf('create trigger mes_aberto before insert or update on public.cobranca')).toBe(true)
    class Voltar extends Error {}
    await adm.begin(async (tx) => {
      // Como estava antes dela: a semente do app, sem a coluna preenchida.
      const { semearEscritorio } = await import('../src/banco/semear.ts')
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: 'semente', role: 'authenticated', app_metadata: { escritorio_id: ESC } })}, true)`
      await semearEscritorio(tx as never, ESC)
      expect(await ler(tx)).toEqual(certo)
      await tx`update cobranca set valor_pago = 0 where escritorio_id = ${ESC}`
      await tx`update parcela set valor_pago = 0 where escritorio_id = ${ESC}`
      await tx.unsafe(texto.slice(de, ate))
      expect(await ler(tx)).toEqual(certo)
      throw new Voltar()
    }).catch((e: unknown) => {
      if (!(e instanceof Voltar)) throw e
    })
  })
  it('5. acima do limite do Gestor só contam Administradores, nas duas aprovações', async () => {
    await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-adm2', 'p-adm2', 'Rui Prado', 'administrador', 'rui@teste.invalid', 'ativo')`
    try {
      const rui = await entrar(app, { escritorio_id: ESC, usuario_id: 'u-adm2' })
      const { id } = ok(await f(fabia, 'conta_pagar.capturar', { fornecedor: 'Reforma da sede', valor_centavos: 5_000_000, vencimento: '2026-12-05', competencia: '2026-11', categoria: 'Ocupação' }))
      const conta = () => um(adm`select situacao, primeiro_aprovador_id, aprovador_id from conta_pagar where escritorio_id = ${ESC} and id = ${id}`)
      const pedido = await f(fabia, 'conta_pagar.aprovar', { conta_id: id })
      expect(pedido.status).toBe(202)
      expect((await um(adm`select pode_aprovar from cartao_aprovacao where id = ${pedido.corpo.cartao_id}`)).pode_aprovar.sort()).toEqual(['u-adm2', 'u1'])
      ok(await f(fernanda, 'conta_pagar.aprovar', { conta_id: id }))
      expect(await conta()).toMatchObject({ situacao: 'aguardando_aprovacao', primeiro_aprovador_id: 'u1' })
      expect((await f(fernanda, 'conta_pagar.aprovar', { conta_id: id })).status).toBe(202)
      expect((await f(fabia, 'conta_pagar.aprovar', { conta_id: id })).status).toBe(202)
      expect((await conta()).situacao).toBe('aguardando_aprovacao')
      ok(await f(rui, 'conta_pagar.aprovar', { conta_id: id }))
      expect(await conta()).toMatchObject({ situacao: 'aprovada', aprovador_id: 'u-adm2' })
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-adm2'`
    }
  })
  it('dividir a conta em duas não foge da alçada', async () => {
    const lancar = async (valor: number, fornecedor: string) => ok(await f(fernanda, 'conta_pagar.capturar', { fornecedor, valor_centavos: valor, vencimento: '2026-12-07', competencia: '2026-11', categoria: 'Ocupação' })).id as string
    const a = await lancar(400_000, 'Móveis Sul Ltda')
    await lancar(390_000, 'MOVEIS SUL LTDA.')
    const r = await f(fabia, 'conta_pagar.aprovar', { conta_id: a })
    expect(r.status).toBe(202)
    const k = await um(adm`select pode_aprovar, resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)
    expect(k.pode_aprovar).toEqual(['u1'])
    expect(k.resumo_humano).toContain('7.900,00')
  })
  it('2.10 dividir por nome e por data também não foge: o documento e a janela de dias somam', async () => {
    const lancar = async (e: Record<string, unknown>) => ok(await f(fernanda, 'conta_pagar.capturar', { fornecedor: 'Obra', valor_centavos: 300_000, vencimento: '2027-02-05', competencia: '2027-02', categoria: 'Ocupação', ...e })).id as string
    const doc = '12345678000195'
    const a = await lancar({ fornecedor: 'Reforma Prado', fornecedor_documento: doc })
    const sozinha = await lancar({ fornecedor: 'Pintura Avulsa' })
    ok(await f(fabia, 'conta_pagar.aprovar', { conta_id: sozinha }))
    await lancar({ fornecedor: 'Prado Obras e Serviços', fornecedor_documento: doc, vencimento: '2027-02-15' })
    // No mês seguinte é outra conta.
    await lancar({ fornecedor: 'Reforma Prado', fornecedor_documento: doc, vencimento: '2027-03-05' })
    const r = await f(fabia, 'conta_pagar.aprovar', { conta_id: a })
    expect(r.status).toBe(202)
    const k = await um(adm`select pode_aprovar, resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)
    expect(k.pode_aprovar).toEqual(['u1'])
    expect(k.resumo_humano).toContain('6.000,00')
  })
  it('6. em mês fechado: cancelar não dá, o acordo dá, no mês aberto, e a antiga fica como estava', async () => {
    const c = await cobrar({ valor: 90_000, vencimento: '2026-11-24' })
    const antes = await cobranca(c.id)
    await em('2026-12-04T15:00:00Z', async () => {
      await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })
      try {
        const receita = (await caixaDe('2026-11')).receita_centavos
        for (const n of ['cobranca.cancelar', 'cobranca.substituir']) {
          const r = await f(fabia, n, { cobranca_id: c.id, motivo: 'Erro no valor', ...(n === 'cobranca.substituir' ? { vencimento: '2026-12-20' } : {}) })
          expect(r.status, n).toBe(422)
          expect(mensagem(r)).toMatch(/acordo/)
        }
        const { id: nova } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-10', cobrar_encargos: true }, fabia)
        const depois = await cobranca(c.id)
        expect(depois).toMatchObject({ situacao: 'em_acordo', sucessora_id: nova, valor: antes.valor, linhas: antes.linhas, competencia: '2026-11' })
        expect((await caixaDe('2026-11')).receita_centavos).toBe(receita)
        // 10 dias: multa de 18,00 e juros de 3,00. Só os encargos são receita nova.
        expect(await cobranca(nova)).toMatchObject({ origem: 'acordo', competencia: '2026-12', substitui_id: c.id, valor: 921 })
        await rodarEmissao(c.id)
        await rodarEmissao(nova)
        // 10. O cliente paga o boleto antigo: o dinheiro é do acordo.
        await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-12-04' }))
        expect(await cobranca(nova)).toMatchObject({ valor_pago: 900 })
        expect(await cobranca(c.id)).toMatchObject({ valor_pago: 0 })
        const vencidas = ok(await f(fabia, 'cobranca.listar', { cliente_id: 'c1', limite: 100 })).itens as { id: string; vencida: boolean }[]
        expect(vencidas.find((x) => x.id === c.id)?.vencida).toBe(false)
      } finally {
        ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Teste' }))
      }
    })
  })
  it('6. acordo quitado: a nota que espera o pagamento é a da cobrança de origem, mesmo de mês fechado', async () => {
    const nfse = (await um(adm`select nfse from politica_financeira where escritorio_id = ${ESC}`)).nfse
    await adm`update politica_financeira set nfse = ${adm.json({ ...nfse, envio: 'apos_liquidacao' })} where escritorio_id = ${ESC}`
    try {
      const c = await cobrar({ valor: 80_000 })
      const notas = (id: string) => adm`select valor, competencia from nota_servico_escritorio where escritorio_id = ${ESC} and cobranca_id = ${id}`
      await em('2026-12-02T15:00:00Z', async () => {
        await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })
        try {
          const { id: nova } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 1, primeiro_vencimento: '2026-12-15', desconto_pct: 5 })
          await rodarEmissao(c.id)
          await rodarEmissao(nova)
          expect((await f(fabia, 'nfse.escritorio.emitir', { cobranca_id: nova })).status).toBe(422)
          await aviso(asaas.evento('PAYMENT_RECEIVED', (await emissoes(nova))[0]!.chave, { pago_em: '2026-12-02' }))
          expect(await cobranca(nova)).toMatchObject({ situacao: 'paga', valor: 760 })
          expect(await notas(nova)).toEqual([])
          expect(await notas(c.id)).toEqual([{ valor: 800, competencia: '2026-11' }])
        } finally {
          ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Teste' }))
        }
      })
    } finally {
      await adm`update politica_financeira set nfse = ${adm.json(nfse)} where escritorio_id = ${ESC}`
    }
  })
  it('7. o fechamento conta milhares de movimentos no banco, sem os do BPO nem os de outro mês', async () => {
    await em('2026-12-02T15:00:00Z', async () => {
      const conta = async () => Number(/Há (\d+) /.exec(mensagem(await f(fernanda, 'fechamento.fechar', { competencia: '2026-11' })))?.[1] ?? 0)
      const antes = await conta()
      const por = (pre: string, titular: string, data: string, n: number) => adm`insert into lancamento (escritorio_id, id, titular_tipo, titular_cliente_id, conta_id, data, valor, descricao_extrato, origem, situacao) select ${ESC}, ${pre} || i, ${titular}, ${titular === 'empresa' ? 'c1' : null}, 'bc-inter', ${data}, 1, 'x', 'manual', 'nao_conciliado' from generate_series(1, ${n}::int) i`
      try {
        await por('m-esc-', 'escritorio', '2026-11-12', 2500)
        await por('m-bpo-', 'empresa', '2026-11-12', 2500)
        await por('m-out-', 'escritorio', '2026-12-01', 30)
        expect(await conta()).toBe(antes + 2500)
      } finally {
        await adm`update lancamento set situacao = 'ignorado' where escritorio_id = ${ESC} and id like 'm-%'`
      }
    })
  })
  it('8. dinheiro sem cobrança é caixa do mês em que entrou, ligado ou não', async () => {
    const morta = await cobrar({ valor: 50_000 })
    const viva = await cobrar({ valor: 50_000 })
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: morta.id, motivo: 'Cliente desistiu' })
    const zero = await caixaDe('2026-11')
    await aviso(asaas.evento('PAYMENT_RECEIVED', morta.chave, { pago_em: '2026-11-20' }))
    const entrou = await caixaDe('2026-11')
    expect([entrou.recebido_centavos! - zero.recebido_centavos!, entrou.nao_identificado_centavos! - zero.nao_identificado_centavos!]).toEqual([50_000, 50_000])
    const [solto] = await adm`select id from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${morta.id}`
    await em('2026-12-10T15:00:00Z', async () => {
      await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })
      try {
        const dezembro = (await caixaDe('2026-12')).recebido_centavos
        ok(await f(fabia, 'recebimento.vincular', { recebimento_id: solto!.id, cobranca_id: viva.id }))
        expect((await cobranca(viva.id)).situacao).toBe('paga')
        expect((await caixaDe('2026-11')).recebido_centavos).toBe(entrou.recebido_centavos)
        expect((await caixaDe('2026-12')).recebido_centavos).toBe(dezembro)
      } finally {
        ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Teste' }))
      }
    })
  })
  it('9. dois contratos no mesmo mês: o novo não entra; se já existem, o lote separa o cliente e segue', async () => {
    await adm`update contrato_honorarios set situacao = 'encerrado', vigente_ate = '2027-08' where escritorio_id = ${ESC} and cliente_id = 'c5'`
    const e = { cliente_id: 'c5', vigente_de: '2027-05', dia_vencimento: 10, meio_pagamento: 'boleto', indice: 'IPCA', data_base: 1, politica_13o: 'nenhum', itens: [{ servico: 'contabil', descricao: 'Contabilidade', valor_centavos: 100_000 }] }
    const r = await f(fabia, 'contrato.criar', e)
    expect(r.status).toBe(422)
    expect(mensagem(r)).toContain('2027-08')
    await adm`insert into contrato_honorarios (escritorio_id, id, cliente_id, numero, vigente_de, situacao, dia_vencimento, meio_pagamento, indice, politica_13o) values (${ESC}, 'ch-dois', 'c5', 'H-DOIS', '2027-05', 'ativo', 10, 'boleto', 'IPCA', 'nenhum')`
    await adm`insert into item_contrato (escritorio_id, id, contrato_id, servico, descricao, setor_id, valor, tipo_cobranca, vigente_de) select ${ESC}, 'ic-dois', 'ch-dois', servico, descricao, setor_id, 100, tipo_cobranca, '2027-05' from item_contrato where escritorio_id = ${ESC} and contrato_id = 'ch-c5' limit 1`
    const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-05' }))
    expect(l.quantidade).toBeGreaterThan(3)
    expect(await adm`select situacao, motivo from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c5'`).toEqual([{ situacao: 'excecao', motivo: expect.stringContaining('2 contratos valendo') }])
  })
  it('11. venceu no sábado: na segunda não há encargo, nem na 2ª via para hoje', async () => {
    const c = await cobrar({ emitir: false })
    for (const t of ['cobranca', 'parcela'] as const) await adm`update ${adm(t)} set vencimento = '2026-11-21' where escritorio_id = ${ESC} and ${t === 'cobranca' ? adm`id = ${c.id}` : adm`cobranca_id = ${c.id}`}`
    const v = ok(await f(fabia, 'cobranca.obter', { cobranca_id: c.id }))
    expect(JSON.stringify(v)).toContain('"vencida":false')
    expect(ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-11-23' }))).toMatchObject({ multa_centavos: 0, juros_centavos: 0 })
    const s = ok(await f(fabia, 'cobranca.simular_acordo', { cobranca_id: c.id, parcelas: 2, cobrar_encargos: true }))
    expect(s).toMatchObject({ encargos_centavos: 0 })
  })
  it('12. a 2ª via já traz multa e juros: o provedor não soma de novo, e pagar antes não vira troco', async () => {
    const c = await cobrar({ vencimento: '2026-11-24' })
    await em('2026-12-04T15:00:00Z', async () => {
      ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-12-24' }))
      await rodarEmissao(c.id)
      await rodarEmissao(c.id)
      const nova = (await emissoes(c.id))[1]!
      expect(asaas.vivas(nova.chave)).toMatchObject([{ value: 1030, fine: { value: 0 }, interest: { value: 0 } }])
      await aviso(asaas.evento('PAYMENT_RECEIVED', nova.chave, { pago_em: '2026-12-05' }))
      expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
      expect(await um(adm`select excedente from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)).toEqual({ excedente: 0 })
    })
  })
  it('13. a pessoa diz que não saiu, mas saiu: a via antiga cai no provedor antes de a nova valer', async () => {
    const c = await cobrar()
    // Como ficaria se o provedor tivesse recusado na resposta e criado assim mesmo.
    await adm`update emissao_cobranca set situacao = 'falhou', id_externo = null, erro_codigo = 'RECUSADO', erro = 'x' where escritorio_id = ${ESC} and id = ${c.emissao}`
    ok(await f(fabia, 'cobranca.resolver_emissao', { emissao_id: c.emissao, saiu: false }))
    expect((await emissoes(c.id)).map((e) => e.situacao)).toEqual(['cancelar'])
    await rodarEmissao(c.id)
    await rodarEmissao(c.id)
    const es = await emissoes(c.id)
    expect(es.map((e) => [e.via, e.situacao])).toEqual([[1, 'cancelada'], [2, 'emitida']])
    expect(es.map((e) => asaas.vivas(e.chave).length)).toEqual([0, 1])
  })
  it('14. o acordo aprovado quase dois dias depois (o cartão vale 48 horas) sai com o total que a pessoa viu', async () => {
    const c = await cobrar({ vencimento: '2026-11-24' })
    let cartao = ''
    let resumo = ''
    await em('2026-12-04T15:00:00Z', async () => {
      const r = await f(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-15', cobrar_encargos: true })
      cartao = r.corpo.cartao_id
      resumo = (await um(adm`select resumo_humano from cartao_aprovacao where id = ${cartao}`)).resumo_humano
      expect(resumo).toContain('1.023,33')
    })
    // O cartão de uma pessoa vale 48 horas: dois dias depois é o limite.
    await em('2026-12-06T14:00:00Z', async () => {
      const { id } = ok(await f(fabia, 'aprovacao.decidir', { cartao_id: cartao, decisao: 'aprovado' })).executado
      expect((await cobranca(id)).valor).toBe(1023.33)
    })
  })
  it('14. a mesma cobrança pedida duas vezes com chaves diferentes: a segunda pede confirmação', async () => {
    const e = criar({ linhas: [{ descricao: 'Abertura de filial', valor_centavos: 120_000 }] })
    await comCartao(fabia, 'cobranca.criar', e)
    const r = await f(fabia, 'cobranca.criar', e)
    expect(r.status).toBe(422)
    expect(mensagem(r)).toContain('mesmas linhas')
    await comCartao(fabia, 'cobranca.criar', { ...e, confirmar_duplicada: 'São duas filiais' })
  })
  it('15. régua: feriado não roda, e passo do Administrador sem Administrador ativo não fica preso', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-10' })
    await em('2026-12-25T15:00:00Z', async () => expect(await andarRegua(base, { escritorio_id: ESC })).toBe(0))
    const passos = () => adm`select situacao from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'so-adm', dias: 10, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'administrador', ativo: true }])} where escritorio_id = ${ESC}`
    await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and papel = 'administrador'`
    try {
      await em('2026-12-21T15:00:00Z', async () => {
        await andarRegua(base, { escritorio_id: ESC })
        expect(await passos()).toEqual([])
        await adm`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u1'`
        await andarRegua(base, { escritorio_id: ESC })
        expect(await passos()).toEqual([{ situacao: 'cartao' }])
      })
    } finally {
      await adm`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u1'`
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('extrato com data inválida é erro de entrada, não do banco', async () => {
    const r = await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: ofx('D1', '20261399', 10, 'x') })
    expect([400, 422]).toContain(r.status)
    expect(mensagem(r)).toMatch(/data/i)
  })
  it('quem pede não aprova o que reduz a dívida ou mexe no caixa; sozinho, passa com a exceção no evento', async () => {
    const c = await cobrar()
    const paga = await cobrar()
    ok(await f(fabia, 'recebimento.baixar', { cobranca_id: paga.id, valor_centavos: 100_000, pago_em: '2026-11-23', meio: 'TED', pagador: 'Ricardo', comprovante: 'ted.pdf', entrou_por: 'fora', confirmar_outro: 'Outro pagamento' }))
    const [rc] = await adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${paga.id}`
    const pedidos: [string, Record<string, unknown>][] = [
      ['cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' }],
      ['cobranca.substituir', { cobranca_id: c.id, motivo: 'Erro no valor', vencimento: '2026-12-20' }],
      ['cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-10', desconto_pct: 5 }],
      ['recebimento.estornar', { recebimento_id: rc!.id, motivo: 'TED devolvida' }],
    ]
    for (const [n, e] of pedidos) {
      const r = await f(fabia, n, e)
      expect(r.status, n).toBe(202)
      expect((await um(adm`select pode_aprovar from cartao_aprovacao where id = ${r.corpo.cartao_id}`)).pode_aprovar, n).toEqual(['u1'])
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).status, n).toBe(403)
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'recusado', comentario: 'Só teste' }))
    }
    await adm`update vinculo_setor set modo = 'execucao' where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
    try {
      await comCartao(fernanda, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Erro no valor' })
    } finally {
      await adm`update vinculo_setor set modo = 'gestao' where escritorio_id = ${ESC} and usuario_id = 'u-fabia'`
    }
    expect(JSON.stringify(await eventoDe('cobranca.cancelar', c.id))).toContain('excecao_segregacao')
  })
  it('sem segredo no aviso (Inter), só baixa o que o provedor confirma', async () => {
    const inter = new InterSimulado()
    const b: Base = { ...base, conectores: portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => inter.http(r) }) }
    const endereco = 'cd'.repeat(32)
    await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC}`
    await adm`insert into conexao_cobranca (escritorio_id, id, provedor, nome, ambiente, situacao, conexao_ref, webhook_endereco) values (${ESC}, 'cx-inter', 'inter', 'Inter', 'teste', 'ativa', 'i', ${endereco})`
    try {
      const c = await cobrar({ emitir: false })
      await emitir(b, { escritorio_id: ESC, emissao_id: c.emissao })
      const sol = (await emissoes(c.id))[0]!.id_externo as string
      const forjado = JSON.stringify([{ codigoSolicitacao: sol, situacao: 'RECEBIDO', valorTotalRecebido: '1000.00', dataHoraSituacao: '2026-11-23T10:00:00-03:00' }])
      expect(await webhook(forjado, { segredo: null, caminho: conexao.caminho.replace(/[0-9a-f]{64}/, endereco) })).toBe(200)
      const eventos = () => adm`select id, situacao from evento_provedor where escritorio_id = ${ESC} and conexao_id = 'cx-inter'`
      const [ev] = await eventos()
      await processarAviso(b, { escritorio_id: ESC, evento_id: ev!.id }).catch(() => undefined)
      expect((await cobranca(c.id)).valor_pago).toBe(0)
      expect((await eventos())[0]!.situacao).not.toBe('processado')
      // Um dia depois ninguém mais pergunta.
      await adm`update evento_provedor set criado_em = now() - interval '25 hours' where escritorio_id = ${ESC} and id = ${ev!.id}`
      await processarAviso(b, { escritorio_id: ESC, evento_id: ev!.id }).catch(() => undefined)
      expect((await eventos())[0]!.situacao).toBe('ignorado')
      await adm`update evento_provedor set situacao = 'falhou' where escritorio_id = ${ESC} and id = ${ev!.id}`
      inter.pagar(sol, '1000.00', '2026-11-23T10:00:00-03:00')
      await processarAviso(b, { escritorio_id: ESC, evento_id: ev!.id })
      expect((await cobranca(c.id)).situacao).toBe('paga')
    } finally {
      await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC} and id = 'cx-inter'`
      await adm`update conexao_cobranca set situacao = 'ativa' where escritorio_id = ${ESC} and id = ${conexao.id}`
    }
  })
  it('13. Pix da Efí que "não saiu": volta com o mesmo txid, na mesma via, e existe um só', async () => {
    const efi = new EfiSimulado()
    const b: Base = { ...base, conectores: portaLocal({ conectores: Object.values(provedores).map((x) => x.conector), http: (r) => efi.http(r) }) }
    await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC}`
    await adm`insert into conexao_cobranca (escritorio_id, id, provedor, nome, ambiente, situacao, conexao_ref, configuracao) values (${ESC}, 'cx-efi', 'efi', 'Efí', 'teste', 'ativa', 'e', ${adm.json({ chave_pix: 'fin@exemplo.com' })})`
    try {
      const c = await cobrar({ meio: 'pix', emitir: false })
      efi.cair = 'depois'
      await emitir(b, { escritorio_id: ESC, emissao_id: c.emissao }).catch(() => undefined)
      expect(efi.pix.size).toBe(1)
      await adm`update emissao_cobranca set situacao = 'falhou', erro_codigo = 'RECUSADO', erro = 'x' where escritorio_id = ${ESC} and id = ${c.emissao}`
      ok(await f(fabia, 'cobranca.resolver_emissao', { emissao_id: c.emissao, saiu: false }))
      await passouOPrazo(c.id)
      await emitir(b, { escritorio_id: ESC, emissao_id: c.emissao })
      expect(await emissoes(c.id)).toMatchObject([{ via: 1, situacao: 'emitida', chave: c.chave }])
      expect([...efi.pix.keys()]).toEqual([c.chave])
    } finally {
      await adm`update conexao_cobranca set situacao = 'pausada' where escritorio_id = ${ESC} and id = 'cx-efi'`
      await adm`update conexao_cobranca set situacao = 'ativa' where escritorio_id = ${ESC} and id = ${conexao.id}`
    }
  })
  it('10. pagar o boleto da cobrança substituída baixa a que ficou no lugar', async () => {
    const c = await cobrar()
    const { id: nova } = await comCartao(fabia, 'cobranca.substituir', { cobranca_id: c.id, motivo: 'Vencimento errado', vencimento: '2026-12-20' })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect((await cobranca(nova)).situacao).toBe('paga')
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'substituida', valor_pago: 0, sucessora_id: nova })
  })
  it('o limite do webhook é de cada endereço: um que estoura não para os outros', async () => {
    const antes = LIMITES.webhook.porMinuto
    LIMITES.webhook.porMinuto = 20
    const outro = conexao.caminho.replace(/[0-9a-f]{64}/, 'ef'.repeat(32))
    try {
      const rs = await Promise.all(Array.from({ length: 25 }, () => webhook('{}', { caminho: outro })))
      expect([401, 429].map((s) => rs.filter((r) => r === s).length)).toEqual([20, 5])
    } finally {
      LIMITES.webhook.porMinuto = antes
    }
    expect(await webhook('{}', { segredo: 'errado' })).toBe(401)
  })
  it('o teto por IP conta só quem errou o endereço ou o segredo: o aviso legítimo nunca o gasta', async () => {
    const antes = LIMITES.webhookErrado.porMinuto
    const c = await cobrar()
    const de = (ip: string, segredo: string, corpo = '{}', caminho = conexao.caminho) => app.inject({ method: 'POST', url: caminho, remoteAddress: ip, payload: corpo, headers: { 'content-type': 'application/json', 'asaas-access-token': segredo } }).then((r) => r.statusCode)
    LIMITES.webhookErrado.porMinuto = 5
    try {
      // Muito mais avisos certos do que o teto: nenhum é parado.
      for (let i = 0; i < 12; i++) expect(await de('203.0.113.7', SEGREDO, asaas.evento('PAYMENT_CONFIRMED', c.chave, { id: `evt_ip_${i}` }))).toBe(200)
      // Quem sorteia endereços para no teto, e só o IP dele.
      const sorteio = []
      for (let i = 0; i < 8; i++) sorteio.push(await de('203.0.113.8', 'x', '{}', conexao.caminho.replace(/[0-9a-f]{64}/, String(i).repeat(64))))
      expect(sorteio).toEqual([401, 401, 401, 401, 401, 429, 429, 429])
      expect(await de('203.0.113.7', SEGREDO, asaas.evento('PAYMENT_CONFIRMED', c.chave, { id: 'evt_ip_fim' }))).toBe(200)
      // Do IP já parado, o aviso com o segredo certo entra: o provedor manda os de todos os clientes dele pelos mesmos IPs.
      expect(await de('203.0.113.8', SEGREDO, asaas.evento('PAYMENT_CONFIRMED', c.chave, { id: 'evt_ip_dividido' }))).toBe(200)
      expect(await de('203.0.113.8', 'x')).toBe(429)
      await processarCaixa()
    } finally {
      LIMITES.webhookErrado.porMinuto = antes
    }
  })
  it('fora da demonstração: conexão de teste não emite nem baixa, e CNPJ inválido não entra', async () => {
    const paga = await cobrar()
    definirDemonstracao(false)
    try {
      expect(await webhook(asaas.evento('PAYMENT_RECEIVED', paga.chave))).toBe(401)
      const c = await cobrar({ emitir: false })
      await rodarEmissao(c.id)
      expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'pendente', erro_codigo: 'SEM_CONEXAO' })
      const r = await f(fernanda, 'conexao_cobranca.configurar', { provedor: 'asaas', nome: 'Asaas teste', ambiente: 'teste', situacao: 'ativa', conexao_ref: 'cx-1', webhook_segredo_hash: hashDeSegredo(SEGREDO) })
      expect(r.status).toBe(422)
    } finally {
      definirDemonstracao(true)
    }
  })
  it('o Gestor do Financeiro lê o Resultado sem distribuição, remuneração nem custo-hora', async () => {
    for (const [i, categoria] of ['Distribuição de lucros', 'Pró-labore', 'Salários e encargos', 'Software'].entries())
      await adm`insert into conta_pagar (escritorio_id, id, titular_tipo, fornecedor, valor, vencimento, competencia, origem, categoria, situacao, pago_em) values (${ESC}, ${`cp-sig-${i}`}, 'escritorio', ${`Sigilo ${i}`}, ${1000 + i}, '2026-12-05', '2026-12', 'manual', ${categoria}, 'classificada', null)`
    const mes = { competencia: '2026-12' }
    const doAdm = ok(await f(fernanda, 'resultado.apurar', mes))
    const doGestor = ok(await f(fabia, 'resultado.apurar', mes))
    expect(doAdm.por_categoria).toMatchObject({ 'Pró-labore': 100_100, 'Distribuição de lucros': 100_000 })
    expect(JSON.stringify(doGestor)).not.toMatch(/Pró-labore|Distribuição de lucros|Salários|custo_hora/)
    expect(doGestor.por_natureza).not.toHaveProperty('distribuicao')
    expect(doGestor.por_categoria.Pessoal).toBe(doAdm.por_categoria['Pró-labore'] + doAdm.por_categoria['Salários e encargos'])
    expect(JSON.stringify(ok(await f(fabia, 'orcamento.comparar', mes)))).not.toMatch(/Pró-labore|Distribuição de lucros|Salários/)
    // Com as horas ao lado do custo, o custo-hora sairia numa divisão.
    for (const i of ok(await f(fabia, 'rentabilidade.listar', { competencia: '2026-10' })).itens) expect(i).not.toHaveProperty('horas')
    expect(ok(await f(fernanda, 'rentabilidade.listar', { competencia: '2026-10' })).itens[0]).toHaveProperty('horas')
  })
})

describe('segunda revisão: um cenário por achado', () => {
  const em = async (quando: string, fazer: () => Promise<void>) => {
    definirRelogio(() => new Date(quando))
    try {
      await fazer()
    } finally {
      definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
    }
  }
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
  const cartaoDe = (id: string) => um(adm`select pode_aprovar, resumo_humano, status from cartao_aprovacao where id = ${id}`)
  const caixaDe = async (m: string) => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r as Record<string, number>
  // Os clientes dos testes repetem valores: a confirmação do valor parecido tem teste próprio.
  const baixar = (cobranca_id: string, valor_centavos: number, pago_em = '2026-11-23', mais: Record<string, unknown> = {}) => f(fabia, 'recebimento.baixar', { cobranca_id, valor_centavos, pago_em, meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', confirmar_outro: 'Outro pagamento', ...mais })
  /** Começa a emitir e para com o pedido no provedor, sem resposta. `soltar` deixa o provedor criar e responder. */
  async function noAr(c: { id: string; emissao: string }) {
    let soltar!: () => void
    asaas.segurar = new Promise((r) => (soltar = r))
    const antes = asaas.pedidos.filter((x) => x === 'POST /payments').length
    const voo = emitir(base, { escritorio_id: ESC, emissao_id: c.emissao })
    while (asaas.pedidos.filter((x) => x === 'POST /payments').length === antes) await new Promise((r) => setTimeout(r, 5))
    return async () => {
      soltar()
      asaas.segurar = null
      await voo
    }
  }

  it.each([
    ['cancelar', async (id: string) => void (await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: id, motivo: 'Lançada por engano' }))],
    ['substituir', async (id: string) => void (await comCartao(fabia, 'cobranca.substituir', { cobranca_id: id, motivo: 'Vencimento errado', vencimento: '2026-12-20' }))],
    ['acordo', async (id: string) => void (await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: id, parcelas: 2, primeiro_vencimento: '2026-12-10' }))],
    ['baixa manual', async (id: string) => void ok(await baixar(id, 100_000))],
  ])('1.1 %s com a emissão no ar: outro trabalhador espera, e o boleto que nasce cai no provedor', async (_nome, encerrar) => {
    const c = await cobrar({ emitir: false })
    const soltar = await noAr(c)
    try {
      await encerrar(c.id)
      expect((await emissoes(c.id))[0]!.situacao).toBe('cancelar')
      // Outro trabalhador pega o cancelamento agora: o provedor ainda não criou, e "não achei" não é resposta.
      await rodarEmissao(c.id)
      await varrerEscritorio(base, { escritorio_id: ESC })
      expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelar', id_externo: null })
    } finally {
      await soltar()
    }
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelar', id_externo: expect.stringMatching(/^pay_/) })
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('1.1 o boleto que chega depois de a via ter sido encerrada também cai', async () => {
    const c = await cobrar({ emitir: false })
    const soltar = await noAr(c)
    try {
      await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
      // O provedor passou dos 90 segundos: a procura não acha e encerra.
      await adm`update emissao_cobranca set reivindicada_em = now() - interval '2 minutes' where escritorio_id = ${ESC} and id = ${c.emissao}`
      await rodarEmissao(c.id)
      expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    } finally {
      await soltar()
    }
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelar', id_externo: expect.stringMatching(/^pay_/) })
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('1.2 o honorário do lote cobrado de novo à mão pede confirmação', async () => {
    await em('2027-07-02T15:00:00Z', async () => {
      const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-07' }))
      await comCartao(fabia, 'faturamento.aprovar_lote', { lote_id: l.lote_id })
      await faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id })
      const doLote = await um(adm`select numero, linhas from cobranca where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c2'`)
      const linhas = doLote.linhas.filter((x: { tipo: string }) => x.tipo === 'item').map((x: { descricao: string; valor: number }) => ({ descricao: x.descricao.toLowerCase(), valor_centavos: Math.round(x.valor * 100) }))
      const e = { cliente_id: 'c2', competencia: '2027-07', vencimento: '2027-07-20', meio: 'boleto', linhas }
      for (const x of [e, { ...e, linhas: linhas.slice(0, 1) }]) {
        const r = await f(fabia, 'cobranca.criar', x)
        expect(r.status).toBe(422)
        expect(mensagem(r)).toContain(doLote.numero)
      }
      // Outro serviço, no mesmo mês, entra sem pergunta.
      expect((await f(fabia, 'cobranca.criar', { ...e, linhas: [{ descricao: 'Abertura de filial', valor_centavos: 77_700 }] })).status).toBe(202)
    })
  })
  it('1.2 na ordem inversa: a cobrança com o honorário tira o cliente do lote; com outro honorário, o lote avisa', async () => {
    await em('2027-08-02T15:00:00Z', async () => {
      const item = async (contrato: string) => um(adm`select descricao, (valor * 100)::int as valor_centavos from item_contrato where escritorio_id = ${ESC} and contrato_id = ${contrato} and vigente_ate is null order by id limit 1`)
      const e = { competencia: '2027-08', vencimento: '2027-08-20', meio: 'boleto' }
      const igual = await comCartao(fabia, 'cobranca.criar', { ...e, cliente_id: 'c2', linhas: [await item('ch-c2')] })
      const outra = await comCartao(fabia, 'cobranca.criar', { ...e, cliente_id: 'c4', linhas: [{ descricao: 'Consultoria do mês', valor_centavos: 12_300 }] })
      const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-08' }))
      const numero = async (x: Record<string, any>) => (await cobranca(x.id)).numero as string
      const de = (cliente: string) => um(adm`select situacao, motivo from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = ${cliente}`)
      expect(await de('c2')).toEqual({ situacao: 'excecao', motivo: expect.stringContaining(await numero(igual)) })
      expect(await de('c4')).toEqual({ situacao: 'incluido', motivo: expect.stringContaining(await numero(outra)) })
      expect(l.avisos).toEqual([{ cliente_id: 'c4', texto: expect.stringContaining(await numero(outra)) }])
    })
  })
  it('1.3 quem aprova não edita registro, valor nem desconto: recusa, e nada muda', async () => {
    const pequena = await cobrar({ valor: 5_000 })
    const grande = await cobrar({ valor: 1_000_000 })
    const paga = await cobrar()
    ok(await baixar(paga.id, 100_000))
    const [rc] = await adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${paga.id}`
    const outroRc = await cobrar()
    ok(await baixar(outroRc.id, 100_000))
    const [rc2] = await adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${outroRc.id}`
    const casos: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ['cobranca.cancelar', { cobranca_id: pequena.id, motivo: 'Erro no valor' }, { cobranca_id: grande.id }],
      ['cobranca.substituir', { cobranca_id: pequena.id, motivo: 'Erro no valor', vencimento: '2026-12-20' }, { cobranca_id: grande.id }],
      ['cobranca.baixar_perda', { cobranca_id: pequena.id, motivo: 'Cliente fechou' }, { cobranca_id: grande.id }],
      ['cobranca.propor_acordo', { cobranca_id: pequena.id, parcelas: 2, primeiro_vencimento: '2026-12-10', desconto_pct: 0, cobrar_encargos: false }, { desconto_pct: 10 }],
      ['recebimento.estornar', { recebimento_id: rc!.id, motivo: 'TED devolvida' }, { recebimento_id: rc2!.id }],
      ['cobranca.substituir', { cobranca_id: pequena.id, motivo: 'Erro no valor', vencimento: '2026-12-20', linhas: [{ descricao: 'Certo', valor_centavos: 5_000 }] }, { linhas: [{ descricao: 'Certo', valor_centavos: 500 }] }],
    ]
    const retrato = () => adm`select id, situacao, valor, valor_pago from cobranca where escritorio_id = ${ESC} and id in ${adm([pequena.id, grande.id, paga.id, outroRc.id])} order by id`
    const antes = await retrato()
    for (const [n, e, editado] of casos) {
      const r = await f(fabia, n, e)
      expect(r.status, n).toBe(202)
      const d = await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'editado_e_aprovado', argumentos_editados: editado })
      expect(d.status, n).toBe(422)
      expect(mensagem(d), n).toContain('Quem aprova não muda')
      expect((await cartaoDe(r.corpo.cartao_id)).status, n).toBe('pendente')
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'recusado', comentario: 'Peça de novo' }))
    }
    expect(await retrato()).toEqual(antes)
    // Sem mudar nada, vale a aprovação comum.
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: pequena.id, motivo: 'Erro no valor' })
  })
  it('1.4 com boleto valendo ou em dúvida, a conexão não troca de credencial nem de ambiente', async () => {
    const id = await um(adm`select * from conexao_cobranca where escritorio_id = ${ESC} and id = ${conexao.id}`)
    const mudar = (e: Record<string, unknown>) => f(fernanda, 'conexao_cobranca.configurar', { conexao_id: conexao.id, provedor: 'asaas', nome: id.nome, ambiente: 'teste', situacao: 'pausada', ...e })
    asaas.falhas.push('cair_depois')
    const c = await cobrar()
    expect((await emissoes(c.id))[0]!.situacao).toBe('em_duvida')
    for (const e of [{ conexao_ref: 'conta-nova' }, { ambiente: 'producao' }]) {
      const r = await mudar(e)
      expect(r.status).toBe(422)
      expect(mensagem(r)).toContain('crie uma conexão nova')
    }
    expect(await um(adm`select conexao_ref, ambiente, situacao from conexao_cobranca where escritorio_id = ${ESC} and id = ${conexao.id}`)).toEqual({ conexao_ref: id.conexao_ref, ambiente: 'teste', situacao: 'ativa' })
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    // Conexão sem nada valendo troca; e o que não é credencial muda sempre.
    const nova = ok(await f(fernanda, 'conexao_cobranca.configurar', { provedor: 'asaas', nome: 'Vazia', ambiente: 'teste', situacao: 'teste_pendente', conexao_ref: 'a' }))
    ok(await f(fernanda, 'conexao_cobranca.configurar', { conexao_id: nova.id, provedor: 'asaas', nome: 'Vazia', ambiente: 'teste', situacao: 'desligada', conexao_ref: 'b' }))
    ok(await mudar({ situacao: 'ativa', nome: `${id.nome} (principal)`, conexao_ref: id.conexao_ref }))
  })
  it('2.1 baixa manual e depois o aviso do provedor: o dinheiro conta uma vez', async () => {
    const c = await cobrar({ valor: 100_000 })
    const antes = (await caixaDe('2026-11')).recebido_centavos!
    ok(await baixar(c.id, 100_000, '2026-11-20', { entrou_por: 'provedor' }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { id: 'evt_de_novo_manual' }))
    expect((await caixaDe('2026-11')).recebido_centavos! - antes).toBe(100_000)
    const rs = await adm`select origem, situacao, id_externo, emissao_id from recebimento where escritorio_id = ${ESC} and (cobranca_id = ${c.id} or emissao_id = ${c.emissao})`
    expect(rs).toEqual([{ origem: 'manual', situacao: 'confirmado', id_externo: expect.any(String), emissao_id: c.emissao }])
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
  })
  it('2.1 num acordo, o aviso da parcela já baixada à mão não paga a parcela seguinte', async () => {
    const c = await cobrar({ valor: 90_000 })
    const { id } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10' })
    await rodarEmissao(id)
    const [primeira] = await adm`select e.id, e.chave, p.id as parcela_id from emissao_cobranca e join parcela p on p.escritorio_id = e.escritorio_id and p.id = e.parcela_id where e.escritorio_id = ${ESC} and e.cobranca_id = ${id} order by p.numero limit 1`
    ok(await baixar(id, 30_000, '2026-11-23', { parcela_id: primeira!.parcela_id, entrou_por: 'provedor' }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', primeira!.chave))
    expect(await cobranca(id)).toMatchObject({ situacao: 'em_acordo', valor_pago: 300 })
    expect((await adm`select situacao from parcela where escritorio_id = ${ESC} and cobranca_id = ${id} order by numero`).map((p) => p.situacao)).toEqual(['paga', 'aberta', 'aberta'])
    expect(await adm`select origem, emissao_id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${id}`).toEqual([{ origem: 'manual', emissao_id: primeira!.id }])
  })
  it('2.1 baixa por fora é outro dinheiro, com qualquer valor ou data: o aviso vira crédito do cliente', async () => {
    for (const [pago, quando] of [[100_000, '2026-11-01'], [100_000, '2026-11-13'], [100_000, '2026-11-23'], [99_801, '2026-11-23'], [90_000, '2026-11-23']] as const) {
      const c = await cobrar({ valor: pago })
      ok(await baixar(c.id, pago, quando))
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { valor: 1000 }))
      expect(await adm`select cobranca_id, cliente_id, sugestao_cobranca_id, talvez_igual_a, situacao from recebimento where escritorio_id = ${ESC} and emissao_id = ${c.emissao}`).toEqual([{ cobranca_id: null, cliente_id: 'c1', sugestao_cobranca_id: c.id, talvez_igual_a: null, situacao: 'nao_localizado' }])
    }
  })
  it('2.2 o avulso que entrou em outra cobrança durante a emissão não é cobrado de novo: a do cliente é desfeita inteira', async () => {
    await em('2027-09-02T15:00:00Z', async () => {
      const a = ok(await f(fabia, 'avulso.registrar', { cliente_id: 'c2', descricao: 'Parcelamento', valor_centavos: 30_000, aceite_ref: 'email' }))
      const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-09' }))
      await comCartao(fabia, 'faturamento.aprovar_lote', { lote_id: l.lote_id })
      // Outra cobrança leva a linha entre a leitura e a gravação do lote.
      const leva = await cobrar({ cliente_id: 'c2', emitir: false, vencimento: '2027-09-20' })
      await adm.unsafe(`create function teste_leva() returns trigger language plpgsql as $f$ begin if new.lote_id = '${l.lote_id}' and new.cliente_id = 'c2' then update servico_avulso set situacao = 'faturado', cobranca_id = '${leva.id}' where escritorio_id = '${ESC}' and id = '${a.id}'; end if; return new; end $f$; create trigger teste_leva after insert on cobranca for each row execute function teste_leva()`)
      try {
        await faturarLote(base, { escritorio_id: ESC, lote_id: l.lote_id })
      } finally {
        await adm.unsafe('drop trigger teste_leva on cobranca; drop function teste_leva()')
      }
      expect(await adm`select id from cobranca where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c2'`).toHaveLength(0)
      expect(await um(adm`select situacao, motivo from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c2'`)).toEqual({ situacao: 'excecao', motivo: expect.stringContaining('outra cobrança') })
      expect((await um(adm`select count(*)::int as n from cobranca where escritorio_id = ${ESC} and lote_id = ${l.lote_id}`)).n).toBeGreaterThan(2)
      await adm`update servico_avulso set situacao = 'cancelado', cobranca_id = null where escritorio_id = ${ESC} and id = ${a.id}`
    })
  })
  it('2.4 parcela de acordo vencida avisa a gestão uma vez; quebrar é de uma pessoa, outra aprova, e o desconto deixa de valer', async () => {
    const c = await cobrar({ valor: 100_000 })
    const acordo = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10', desconto_pct: 10 })
    const ps = await adm`select id, vencimento::text as v from parcela where escritorio_id = ${ESC} and cobranca_id = ${acordo.id} order by numero`
    ok(await baixar(acordo.id, 30_000, '2026-11-23', { parcela_id: ps[0]!.id }))
    const e = { cobranca_id: acordo.id, vencimento: '2027-01-29', motivo: 'Não pagou a segunda' }
    expect(mensagem(await f(fabia, 'acordo.quebrar', e))).toContain('em dia')
    await em('2027-01-20T15:00:00Z', async () => {
      await avisarAcordosVencidos(base, { escritorio_id: ESC })
      await avisarAcordosVencidos(base, { escritorio_id: ESC })
      expect(await adm`select id from notificacao where escritorio_id = ${ESC} and id in ${adm(ps.map((x) => `fin-acordo-${x.id}`))}`).toEqual([{ id: `fin-acordo-${ps[1]!.id}` }])
      // Nada se quebra sozinho.
      expect((await cobranca(acordo.id)).situacao).toBe('em_acordo')
      const r = await f(fabia, 'acordo.quebrar', e)
      expect(r.status).toBe(202)
      const k = await cartaoDe(r.corpo.cartao_id)
      expect(k.pode_aprovar).toEqual(['u1'])
      expect(k.resumo_humano).toContain('700,00')
      const q = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).executado
      const nova = await cobranca(q.id)
      expect(nova).toMatchObject({ valor: 700, situacao: 'emitida', origem: 'acordo', substitui_id: acordo.id })
      expect(nova.linhas.map((l: { tipo: string; valor: number }) => [l.tipo, l.valor])).toEqual([['acordo', 600], ['desconto', 100]])
      expect((await cobranca(acordo.id)).sucessora_id).toBe(q.id)
      // Só a nova tem boleto que sai.
      for (const id of [acordo.id, q.id]) await rodarEmissao(id)
      expect((await emissoes(acordo.id)).every((x) => ['cancelada', 'paga'].includes(x.situacao))).toBe(true)
      expect(await emissoes(q.id)).toMatchObject([{ situacao: 'emitida', valor_centavos: expect.anything() }])
      // Baixa inteira na nova: é dívida comum, sem nota em dobro.
      ok(await baixar(q.id, 70_000, '2027-01-20'))
      expect((await cobranca(q.id)).situacao).toBe('paga')
    })
  })
  it('2.5 a 2ª via tira o boleto antigo da parcela, e o lembrete com o antigo não sai: nasce outro cartão, com o que vale', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'dia-25', dias: 0, canal: 'whatsapp', tom: 'cordial', texto: 'Oi, {{contato}}', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      const antigo = (await emissoes(c.id))[0]!.linha_digitavel as string
      await andarRegua(base, { escritorio_id: ESC })
      const passo = () => um(adm`select id, cartao_id, situacao, mensagem_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      const { cartao_id } = await passo()
      expect(JSON.stringify(await um(adm`select argumentos, resumo_humano from cartao_aprovacao where id = ${cartao_id}`))).toContain(antigo)
      ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-11-30' }))
      const parcela = () => um(adm`select linha_digitavel, pix_copia_cola from parcela where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      expect(await parcela()).toEqual({ linha_digitavel: null, pix_copia_cola: null })
      const cedo = await f(fabia, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
      expect(cedo.status).toBe(422)
      await rodarEmissao(c.id)
      await rodarEmissao(c.id)
      const novo = (await emissoes(c.id))[1]!.linha_digitavel as string
      expect(novo).not.toBe(antigo)
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })).status).toBe(409)
      expect((await passo()).cartao_id).not.toBe(cartao_id)
      ok(await f(fabia, 'aprovacao.decidir', { cartao_id: (await passo()).cartao_id, decisao: 'aprovado' }))
      const m = await um(adm`select corpo from mensagem where escritorio_id = ${ESC} and id = ${(await passo()).mensagem_id}`)
      expect(m.corpo).toContain(novo)
      expect(m.corpo).not.toContain(antigo)
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('2.6 perdoar despesa e cancelar avulso são de outra pessoa', async () => {
    const d = ok(await f(fabia, 'despesa.registrar', { cliente_id: 'c4', tipo: 'taxa', descricao: 'Taxa da Junta', valor_centavos: 20_000, pago_em: '2026-11-20', comprovante: 'taxa.pdf' }))
    const a = ok(await f(fabia, 'avulso.registrar', { cliente_id: 'c4', descricao: 'Parecer', valor_centavos: 90_000 }))
    for (const [n, e, tabela, id, fim] of [
      ['despesa.perdoar', { despesa_id: d.id, motivo: 'Cortesia' }, 'despesa_adiantada', d.id, 'perdoada'],
      ['avulso.decidir', { avulso_id: a.id, decisao: 'cancelado', motivo: 'Desistiu' }, 'servico_avulso', a.id, 'cancelado'],
    ] as const) {
      const r = await f(fabia, n, e)
      expect(r.status, n).toBe(202)
      expect((await cartaoDe(r.corpo.cartao_id)).pode_aprovar, n).toEqual(['u1'])
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).status, n).toBe(403)
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
      expect((await um(adm`select situacao from ${adm(tabela)} where escritorio_id = ${ESC} and id = ${id}`)).situacao, n).toBe(fim)
    }
  })
  it('2.6 aditivo de desconto: quem pede não aprova; acima do percentual da política, só o Administrador', async () => {
    await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-ges2', 'p-ges2', 'Lia Couto', 'gestor', 'lia@teste.invalid', 'ativo')`
    await adm`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'u-ges2', 'financeiro_escritorio', 'gestao', '2026-01-01')`
    try {
      const max = Number((await um(adm`select acordo_desconto_max as v from politica_financeira where escritorio_id = ${ESC}`)).v)
      const pedir = async (pct: number) => {
        const a = ok(await f(fabia, 'contrato.aditar', { contrato_id: 'ch-c10', tipo: 'desconto', vigente_de: '2028-01', resumo: `Desconto de ${pct}%`, alterar: [{ item_id: 'ch-c10-i1', valor_centavos: Math.round(110_000 * (1 - pct / 100)) }] }))
        const r = await f(fabia, 'contrato.enviar_aditivo', { aditivo_id: a.id })
        expect(r.status).toBe(202)
        await adm`update aditivo set situacao = 'recusado' where escritorio_id = ${ESC} and id = ${a.id}`
        return (await cartaoDe(r.corpo.cartao_id)).pode_aprovar.sort()
      }
      expect(await pedir(max)).toEqual(['u-ges2', 'u1'])
      expect(await pedir(max + 1)).toEqual(['u1'])
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-ges2'`
    }
  })
  it('2.7 cancelamento sem conexão para perguntar não vira "não saiu"', async () => {
    const c = await cobrar()
    await adm`update emissao_cobranca set situacao = 'cancelar', id_externo = null, erro_codigo = 'SEM_CONEXAO', erro = 'x' where escritorio_id = ${ESC} and id = ${c.emissao}`
    const r = await f(fabia, 'cobranca.resolver_emissao', { emissao_id: c.emissao, saiu: false })
    expect(r.status).toBe(422)
    expect(mensagem(r)).toContain('ainda não respondeu')
    // Com a conexão de volta, a procura acha e cancela.
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('2.8 o acordo de uma fatura antiga não trava o aditivo do mês', async () => {
    const c = await cobrar({ cliente_id: 'c9' })
    await adm`update cobranca set contrato_id = 'ch-c9' where escritorio_id = ${ESC} and id = ${c.id}`
    const { id } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-10' })
    const acordo = await cobranca(id)
    expect(acordo).toMatchObject({ contrato_id: 'ch-c9', origem: 'acordo' })
    // As faturas de verdade saem do caminho (a de origem e as dos lotes dos outros testes): sobra só o acordo.
    await adm`update cobranca set contrato_id = null where escritorio_id = ${ESC} and cliente_id = 'c9' and origem <> 'acordo'`
    const a = ok(await f(fabia, 'contrato.aditar', { contrato_id: 'ch-c9', tipo: 'escopo', vigente_de: acordo.competencia, resumo: 'Inclui a folha', incluir: [{ servico: 'dp', descricao: 'Folha', valor_centavos: 30_000 }] }))
    await comCartao(fabia, 'contrato.enviar_aditivo', { aditivo_id: a.id })
    ok(await f(fabia, 'contrato.registrar_aceite', { aditivo_id: a.id, aceito: true, aceite_ref: 'assinado.pdf' }))
    expect(await adm`select vigente_de from item_contrato where escritorio_id = ${ESC} and contrato_id = 'ch-c9' and servico = 'dp'`).toEqual([{ vigente_de: acordo.competencia }])
  })
  it('2.9 reajuste fora do aniversário ou antes de doze meses pede motivo e outra pessoa', async () => {
    const pedir = (vigente_de: string, motivo?: string) => f(fernanda, 'reajuste.comunicar', { contrato_id: 'ch-c8', percentual: 4.5, vigente_de, ...(motivo ? { motivo } : {}) })
    const cedo = await pedir('2027-03')
    expect(cedo.status).toBe(422)
    expect(mensagem(cedo)).toMatch(/data-base.*doze meses/)
    await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-adm3', 'p-adm3', 'Caio Reis', 'administrador', 'caio@teste.invalid', 'ativo')`
    try {
      const r = await pedir('2027-03', 'Mudou o porte')
      expect(r.status).toBe(202)
      expect((await cartaoDe(r.corpo.cartao_id)).pode_aprovar).toEqual(['u-adm3'])
      expect((await cartaoDe(r.corpo.cartao_id)).resumo_humano).toContain('Mudou o porte')
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-adm3'`
    }
    // No aniversário, sem motivo: a Administradora aprova o próprio pedido, como sempre.
    const certo = await pedir('2027-09')
    expect(certo.status).toBe(202)
    ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: certo.corpo.cartao_id, decisao: 'aprovado' }))
  })
  it('desconto acumulado de acordo sobre acordo conta para a alçada', async () => {
    const max = Number((await um(adm`select acordo_desconto_max as v from politica_financeira where escritorio_id = ${ESC}`)).v)
    const c = await cobrar({ valor: 1_000_000 })
    const e = { parcelas: 2, primeiro_vencimento: '2026-12-10', desconto_pct: max }
    const primeiro = await comCartao(fabia, 'cobranca.propor_acordo', { ...e, cobranca_id: c.id })
    await adm`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u-ges2'`
    try {
      const r = await f(fabia, 'cobranca.propor_acordo', { ...e, cobranca_id: primeiro.id })
      expect(r.status).toBe(202)
      const k = await cartaoDe(r.corpo.cartao_id)
      expect(k.pode_aprovar).toEqual(['u1'])
      expect(k.resumo_humano).toContain('acordos anteriores')
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-ges2'`
    }
  })
  it('2ª via paga depois da data dela: quita, guarda o que faltou e avisa', async () => {
    await zerarCreditos()
    const c = await cobrar({ vencimento: '2026-11-24' })
    await em('2026-12-04T15:00:00Z', async () => {
      ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-12-24' }))
      await rodarEmissao(c.id)
      await rodarEmissao(c.id)
    })
    await em('2027-01-03T15:00:00Z', async () => {
      await aviso(asaas.evento('PAYMENT_RECEIVED', (await emissoes(c.id))[1]!.chave, { pago_em: '2027-01-03' }))
      const r = await um(adm`select id, extras from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      expect((await cobranca(c.id)).situacao).toBe('paga')
      expect(r.extras.encargos_faltando_centavos).toBe(333)
      expect(await adm`select id from notificacao where escritorio_id = ${ESC} and id = ${`fin-encargos-${r.id}`}`).toHaveLength(1)
    })
  })
  it('aviso do provedor que passou de sete dias sem tratamento avisa a gestão, uma vez', async () => {
    const c = await cobrar()
    expect(await webhook(asaas.evento('PAYMENT_RECEIVED', c.chave))).toBe(200)
    const [ev] = await adm`update evento_provedor set situacao = 'falhou', resultado = 'x', criado_em = now() - interval '8 days' where escritorio_id = ${ESC} and situacao = 'recebido' returning id`
    await varrerEscritorio(base, { escritorio_id: ESC })
    await varrerEscritorio(base, { escritorio_id: ESC })
    expect(await adm`select id from notificacao where escritorio_id = ${ESC} and id = ${`fin-aviso-parado-${ev!.id}`}`).toHaveLength(1)
    await processarAviso(base, { escritorio_id: ESC, evento_id: ev!.id })
  })
})

/** Terceira leitura do PR: um cenário por item, A a O (docs/backend/entregas/BE-E7B.md, seção 12). */
describe('terceira leitura: um cenário por item', () => {
  const em = async (quando: string, fazer: () => Promise<void>) => {
    definirRelogio(() => new Date(quando))
    try {
      await fazer()
    } finally {
      definirRelogio(() => new Date('2026-11-23T15:00:00Z'))
    }
  }
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
  const cartaoDe = (id: string) => um(adm`select pode_aprovar, resumo_humano, status, argumentos from cartao_aprovacao where id = ${id}`)
  const caixaDe = async (m = '2026-11') => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r as Record<string, number>
  const baixa = (cobranca_id: string, valor_centavos: number, pago_em: string, mais: Record<string, unknown> = {}) => f(fabia, 'recebimento.baixar', { cobranca_id, valor_centavos, pago_em, meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', confirmar_outro: 'Outro pagamento', ...mais })
  const recebimentos = (c: { id: string }) => adm`select * from recebimento where escritorio_id = ${ESC} and (cobranca_id = ${c.id} or sugestao_cobranca_id = ${c.id}) and arquivado_em is null order by criado_em, id`
  const avisos = (id: string) => adm`select prioridade, destinatario_ids, corpo from notificacao where escritorio_id = ${ESC} and id = ${id}`
  const avisosComo = (id: string) => adm`select prioridade, corpo from notificacao where escritorio_id = ${ESC} and id like ${id}`
  const ofx = (id: string, d: string, v: number, memo: string) => `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${d}<TRNAMT>${v.toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>`
  const importar = async (id: string, d: string, v: number, memo: string) => {
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: ofx(id, d, v, memo) }))
    return um(adm`select * from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)
  }
  beforeAll(async () => {
    ok(await f(fernanda, 'financeiro.configurar', { aprovar_regua: true, motivo: 'Régua conferida' }))
  })
  /** Outra Gestora do Financeiro ativa: sem ela, a segregação já mandaria tudo ao Administrador. */
  const comOutraGestora = async (fazer: () => Promise<void>) => {
    await adm`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${ESC}, 'u-ges3', 'p-ges3', 'Rosa Dias', 'gestor', 'rosa@teste.invalid', 'ativo') on conflict do nothing`
    await adm`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u-ges3'`
    await adm`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) select ${ESC}, 'u-ges3', 'financeiro_escritorio', 'gestao', '2026-01-01' where not exists (select 1 from vinculo_setor where usuario_id = 'u-ges3')`
    try {
      await fazer()
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-ges3'`
    }
  }

  it('A. TED e boleto são dois pagamentos: os dois contam, e estornar um não cobra quem pagou', async () => {
    const c = await cobrar()
    const antes = (await caixaDe()).recebido_centavos!
    const caixa = async () => (await caixaDe()).recebido_centavos! - antes
    ok(await baixa(c.id, 100_000, '2026-11-16'))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect(await caixa()).toBe(200_000)
    const [ted, boleto] = await recebimentos(c)
    expect(ted).toMatchObject({ cobranca_id: c.id, situacao: 'confirmado', entrou_por: 'fora', id_externo: null })
    expect(boleto).toMatchObject({ cobranca_id: null, cliente_id: 'c1', situacao: 'nao_localizado', entrou_por: 'provedor' })
    expect(await avisos(`fin-solto-${boleto!.id}`)).toMatchObject([{ prioridade: 'alta', destinatario_ids: expect.arrayContaining(['u1', 'u-fabia']), corpo: expect.stringContaining('crédito do cliente') }])
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await caixa()).toBe(100_000)
  })
  it('A. devolvida a TED, o boleto fica no lugar dela; devolvido também, aí sim reabre', async () => {
    const c = await cobrar()
    const antes = (await caixaDe()).recebido_centavos!
    ok(await baixa(c.id, 100_000, '2026-11-16'))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const [ted, boleto] = await recebimentos(c)
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: ted!.id, motivo: 'TED devolvida' })
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect((await recebimentos(c)).find((r) => r.id === boleto!.id)).toMatchObject({ situacao: 'confirmado', cobranca_id: c.id })
    expect((await caixaDe()).recebido_centavos! - antes).toBe(100_000)
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect((await caixaDe()).recebido_centavos! - antes).toBe(0)
  })
  it('A. o Pix já conciliado com o extrato não se junta ao boleto pago sete dias depois, nem na baixa antiga', async () => {
    for (const antiga of [false, true]) {
      const c = await cobrar({ cliente_id: 'c2', valor: antiga ? 123_500 : 123_400 })
      const v = antiga ? 1235 : 1234
      const l = await importar(`A3${antiga}`, '20261116', v, 'PIX REC PADARIA PAO QUENTE')
      ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: { tipo: 'cobranca', id: c.id } }))
      if (antiga) await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      const antes = (await caixaDe()).recebido_centavos!
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
      expect((await caixaDe()).recebido_centavos! - antes).toBe(v * 100)
      expect((await recebimentos(c)).map((r) => [r.situacao, r.talvez_igual_a])).toEqual([['confirmado', null], ['nao_localizado', null]])
    }
  })
  it('B. a baixa pelo líquido, dita do provedor, é o mesmo dinheiro: vale o bruto, com a tarifa, e quita', async () => {
    const c = await cobrar()
    const antes = await caixaDe()
    ok(await baixa(c.id, 99_801, '2026-11-20', { entrou_por: 'provedor' }))
    expect((await cobranca(c.id)).situacao).toBe('paga_parcial')
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { id: 'evt_b_de_novo' }))
    const depois = await caixaDe()
    expect(depois.recebido_centavos! - antes.recebido_centavos!).toBe(100_000)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await recebimentos(c)).toMatchObject([{ valor: 1000, tarifa: 1.99, excedente: 0, origem: 'manual', id_externo: expect.any(String), emissao_id: c.emissao }])
  })
  it('B. a baixa antiga, sem dizer por onde entrou, pergunta: fora do caixa e sem cobrar ninguém até a resposta', async () => {
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    const abrir = async () => {
      const c = await cobrar({ vencimento: '2026-11-23' })
      ok(await baixa(c.id, 99_801, '2026-11-20'))
      await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      const antes = await caixaDe()
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
      const [manual, pendente] = await recebimentos(c)
      expect(pendente).toMatchObject({ situacao: 'nao_localizado', talvez_igual_a: manual!.id })
      const depois = await caixaDe()
      expect(depois.recebido_centavos).toBe(antes.recebido_centavos)
      expect(depois.a_confirmar_centavos! - antes.a_confirmar_centavos!).toBe(100_000)
      expect(await avisos(`fin-duvida-${pendente!.id}`)).toMatchObject([{ prioridade: 'alta' }])
      return { c, manual: manual!, pendente: pendente!, antes: antes.recebido_centavos! }
    }
    const a = await abrir()
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'duvida', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      await andarRegua(base, { escritorio_id: ESC })
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
    expect(await adm`select id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${a.c.id}`).toEqual([])
    for (const [n, e] of [['recebimento.estornar', { recebimento_id: a.manual.id, motivo: 'Devolvida' }], ['recebimento.vincular', { recebimento_id: a.pendente.id, cobranca_id: a.c.id }], ['recebimento.baixar', { cobranca_id: a.c.id, valor_centavos: 199, pago_em: '2026-11-23', meio: 'TED', pagador: 'x', comprovante: 'x', entrou_por: 'fora' }]] as const) expect(mensagem(await f(fabia, n, e)), n).toContain('respon')
    await em('2026-12-02T15:00:00Z', async () => expect(mensagem(await f(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido' }))).toContain('ser a baixa manual já feita'))
    // Prazo e dono: na chegada, a gestão; dois dias úteis depois (segunda para quarta), o Administrador, uma vez por dia útil.
    const cobrancas = () => adm`select id, prioridade, destinatario_ids, corpo from notificacao where escritorio_id = ${ESC} and id like 'fin-duvidas-%' order by id`
    for (const d of ['24', '25', '25', '26', '28']) await em(`2026-11-${d}T15:00:00Z`, async () => void (await cobrarRespostas(base, { escritorio_id: ESC })))
    const pedidos = await cobrancas()
    expect(pedidos.map((x) => x.id)).toEqual(['fin-duvidas-2026-11-25', 'fin-duvidas-2026-11-26'])
    for (const x of pedidos) expect(x).toMatchObject({ prioridade: 'alta', corpo: expect.stringContaining(a.pendente.id) })
    for (const x of pedidos) expect(x.destinatario_ids).toEqual(['u1'])
    // O fechamento diz o que falta antes de tentar, e o erro traz com que responder.
    const falta = ok(await f(fabia, 'fechamento.conferir', { competencia: '2026-11' }))
    expect(falta).toMatchObject({ pagamentos_a_confirmar: 1, a_confirmar: [{ recebimento_id: a.pendente.id, cliente_id: 'c1', valor_centavos: 100_000, pago_em: '2026-11-23', espera_desde: '2026-11-23' }] })
    await em('2026-12-02T15:00:00Z', async () => {
      const r = await f(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido' })
      expect(r.status).toBe(422)
      for (const x of [a.pendente.id, falta.a_confirmar[0].cliente, '1.000,00', '23/11/2026']) expect(mensagem(r)).toContain(x)
      expect((r.corpo.erro?.detalhes ?? r.corpo.detalhes).a_confirmar).toMatchObject([{ recebimento_id: a.pendente.id, valor_centavos: 100_000 }])
      // Quem não fecha o mês não lê a lista pelo erro.
      const alheio = await f(joao, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido' })
      expect(alheio.status).toBe(403)
      expect(JSON.stringify(alheio.corpo)).not.toContain(a.pendente.id)
    })
    ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: a.pendente.id, resposta: 'mesmo' }))
    expect((await caixaDe()).recebido_centavos! - a.antes).toBe(199)
    expect(ok(await f(fabia, 'fechamento.conferir', { competencia: '2026-11' })).pagamentos_a_confirmar).toBe(0)
    await em('2026-11-27T15:00:00Z', async () => expect(await cobrarRespostas(base, { escritorio_id: ESC })).toBe(0))
    expect(await cobranca(a.c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await recebimentos(a.c)).toMatchObject([{ id: a.manual.id, valor: 1000, tarifa: 1.99, entrou_por: 'provedor', id_externo: a.pendente.id_externo }])
    // O provedor devolve depois: é a baixa que cai, e a cobrança reabre.
    await aviso(asaas.evento('PAYMENT_REFUNDED', a.c.chave))
    expect(await cobranca(a.c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })

    const b = await abrir()
    ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: b.pendente.id, resposta: 'outro' }))
    expect((await caixaDe()).recebido_centavos! - b.antes).toBe(100_000)
    const rs = await recebimentos(b.c)
    expect(rs.filter((r) => !r.parte_de).map((r) => [r.id, r.entrou_por, r.talvez_igual_a])).toEqual([[b.manual.id, 'fora', null], [b.pendente.id, 'provedor', null]])
    expect(await cobranca(b.c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    // O que sobrou já nasce como crédito próprio.
    expect(rs.filter((r) => r.parte_de)).toMatchObject([{ parte_de: b.pendente.id, valor: 998.01, situacao: 'nao_localizado' }])
    expect((await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: b.pendente.id, resposta: 'mesmo' })).status).toBe(422)
  })
  it('C. resposta perdida e cancelamento: "não achei" só vale depois do prazo, e o boleto que nasce tarde cai', async () => {
    const c = await cobrar({ emitir: false })
    asaas.falhas.push('criar_tarde')
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'em_duvida', id_externo: null, reivindicada_em: expect.anything() })
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
    await rodarEmissao(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelar')
    asaas.criarTarde()
    await maisTarde(c.id)
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelada')
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('C. resposta perdida sem cancelar: a repetição espera o prazo e acha a primeira, sem emitir outra', async () => {
    const c = await cobrar({ emitir: false })
    asaas.falhas.push('criar_tarde')
    await rodarEmissao(c.id)
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
    asaas.criarTarde()
    await maisTarde(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    expect((await emissoes(c.id))[0]!.situacao).toBe('emitida')
  })
  it('D. o honorário cobrado à mão como avulso avisa no lote, e o aviso está no cartão de quem aprova', async () => {
    await em('2028-03-02T15:00:00Z', async () => {
      const e = { competencia: '2028-03', vencimento: '2028-03-20', meio: 'boleto' }
      const bpo = await comCartao(fabia, 'cobranca.criar', { ...e, cliente_id: 'c2', linhas: [{ tipo: 'avulso', descricao: 'BPO financeiro', valor_centavos: 145_000 }] })
      const total = Number((await um(adm`select sum(valor) * 100 as v from item_contrato where escritorio_id = ${ESC} and contrato_id = 'ch-c4' and vigente_de <= '2028-03' and (vigente_ate is null or vigente_ate > '2028-03')`)).v)
      const mes = await comCartao(fabia, 'cobranca.criar', { ...e, cliente_id: 'c4', linhas: [{ tipo: 'avulso', descricao: 'Honorários de março', valor_centavos: total }] })
      const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2028-03' }))
      const numeros = [(await cobranca(bpo.id)).numero, (await cobranca(mes.id)).numero]
      const item = (cliente: string) => um(adm`select situacao, motivo from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = ${cliente}`)
      // A mesma linha do contrato tira o cliente do lote, seja qual for o tipo digitado.
      expect(await item('c2')).toEqual({ situacao: 'excecao', motivo: expect.stringContaining(numeros[0]) })
      const r = await f(fabia, 'faturamento.aprovar_lote', { lote_id: l.lote_id })
      expect(r.status).toBe(202)
      const { resumo_humano } = await cartaoDe(r.corpo.cartao_id)
      expect(resumo_humano).toContain('Atenção')
      // Só o valor do mês com outro nome: segue no lote, e quem aprova lê o aviso.
      expect(await item('c4')).toEqual({ situacao: 'incluido', motivo: expect.stringContaining(numeros[1]) })
      expect(resumo_humano).toContain(numeros[1])
    })
  })
  it('E. no acordo a baixa manual diz a parcela, e um valor igual em data próxima pede confirmação', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 93_000 })
    const { id } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10' })
    await rodarEmissao(id)
    const ps = await adm`select e.chave, p.id from emissao_cobranca e join parcela p on p.escritorio_id = e.escritorio_id and p.id = e.parcela_id where e.escritorio_id = ${ESC} and e.cobranca_id = ${id} order by p.numero`
    await aviso(asaas.evento('PAYMENT_RECEIVED', ps[1]!.chave))
    const pedir = (mais: Record<string, unknown>) => baixa(id, 31_000, '2026-11-23', { confirmar_outro: undefined, ...mais })
    expect(mensagem(await pedir({}))).toContain('qual parcela')
    for (const pago_em of ['2026-11-13', '2026-11-23']) expect(mensagem(await pedir({ pago_em, parcela_id: ps[0]!.id }))).toContain('confirme')
    expect(mensagem(await pedir({ valor_centavos: 30_801, parcela_id: ps[0]!.id }))).toContain('confirme')
    expect(await cobranca(id)).toMatchObject({ valor_pago: 310 })
    // Onze dias depois, ou com o motivo, entra.
    ok(await pedir({ pago_em: '2026-11-12', parcela_id: ps[0]!.id }))
    ok(await pedir({ confirmar_outro: 'Pagou as duas no mesmo dia', parcela_id: ps[2]!.id }))
    expect(await cobranca(id)).toMatchObject({ situacao: 'paga', valor_pago: 930 })
  })
  it('E. o aviso da parcela 2 com a baixa do provedor na parcela 1 pergunta, e a resposta põe na parcela certa', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 96_000 })
    const { id } = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 3, primeiro_vencimento: '2026-12-10' })
    await rodarEmissao(id)
    const ps = await adm`select e.chave, p.id from emissao_cobranca e join parcela p on p.escritorio_id = e.escritorio_id and p.id = e.parcela_id where e.escritorio_id = ${ESC} and e.cobranca_id = ${id} order by p.numero`
    ok(await baixa(id, 32_000, '2026-11-23', { parcela_id: ps[0]!.id, entrou_por: 'provedor' }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', ps[1]!.chave))
    const pendente = (await recebimentos({ id })).find((r) => r.talvez_igual_a)!
    ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: pendente.id, resposta: 'mesmo' }))
    expect(await cobranca(id)).toMatchObject({ situacao: 'em_acordo', valor_pago: 320 })
    expect((await adm`select situacao from parcela where escritorio_id = ${ESC} and cobranca_id = ${id} order by numero`).map((p) => p.situacao)).toEqual(['aberta', 'paga', 'aberta'])
  })
  it('F. o Pix em nome do cliente não é o boleto pago na semana anterior; o repasse do provedor é', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 124_400 })
    const antes = (await caixaDe()).recebido_centavos!
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-13' }))
    const pix = await importar('F1', '20261120', 1244, 'PIX REC PADARIA PAO QUENTE')
    expect(pix.situacao).not.toBe('conciliado')
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: pix.id, vinculo: { tipo: 'cobranca', id: c.id } }))
    expect((await caixaDe()).recebido_centavos! - antes).toBe(248_800)
    const credito = await um(adm`select * from recebimento where escritorio_id = ${ESC} and lancamento_id = ${pix.id}`)
    expect(credito).toMatchObject({ situacao: 'nao_localizado', cliente_id: 'c2', sugestao_cobranca_id: c.id, entrou_por: 'fora' })
    expect(await avisosComo(`fin-credito-${credito.id}-%`)).toMatchObject([{ prioridade: 'alta' }])
    // O repasse, pelo líquido, é o boleto: nada novo entra.
    const repasse = await importar('F2', '20261116', 1242.01, 'TED ASAAS GESTAO FINANCEIRA')
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: repasse.id, vinculo: { tipo: 'cobranca', id: c.id } }))
    expect((await caixaDe()).recebido_centavos! - antes).toBe(248_800)
    expect((await recebimentos(c)).find((r) => r.id_externo)!.lancamento_id).toBe(repasse.id)
  })
  it('F. crédito que não diz de quem é: a pessoa responde se é o mesmo dinheiro', async () => {
    for (const [mesmo, v] of [[true, 1255], [false, 1266]] as const) {
      const c = await cobrar({ cliente_id: 'c2', valor: v * 100 })
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-13' }))
      const antes = (await caixaDe()).recebido_centavos!
      const l = await importar(`F3${v}`, '20261116', v, 'CREDITO EM CONTA')
      const e = { lancamento_id: l.id, vinculo: { tipo: 'cobranca', id: c.id } }
      expect(mensagem(await f(fabia, 'conciliacao.confirmar', e))).toContain('mesmo_dinheiro')
      ok(await f(fabia, 'conciliacao.confirmar', { ...e, mesmo_dinheiro: mesmo }))
      expect((await caixaDe()).recebido_centavos! - antes).toBe(mesmo ? 0 : v * 100)
    }
  })
  it('G. cancelamento que falha no provedor avisa depois de três horas, uma vez, e continua tentando', async () => {
    const c = await cobrar()
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
    const varrer = () => varrerEscritorio(base, { escritorio_id: ESC })
    asaas.semCancelar = true
    try {
      await rodarEmissao(c.id)
      await varrer()
      expect(await avisos(`fin-cancelar-parado-${c.emissao}`)).toEqual([])
      await adm`update emissao_cobranca set cancelar_desde = now() - interval '181 minutes' where escritorio_id = ${ESC} and id = ${c.emissao}`
      await rodarEmissao(c.id)
      await varrer()
      await varrer()
      expect(await avisos(`fin-cancelar-parado-${c.emissao}`)).toMatchObject([{ prioridade: 'alta', corpo: expect.stringContaining('ainda pode estar valendo') }])
    } finally {
      asaas.semCancelar = false
    }
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
    await varrer()
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelada', cancelar_desde: null })
  })
  it('H. o cartão da régua que venceu sai da fila, avisa a gestão, e o último passo é pedido de novo', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'ultimo', dias: -20, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-10' })
      const passos = () => adm`select id, situacao, cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} order by criado_em, id`
      const rotina = async () => {
        const n = await vencerCartoes(base, { escritorio_id: ESC })
        await andarRegua(base, { escritorio_id: ESC })
        return n
      }
      await rotina()
      const [p1] = await passos()
      // No prazo, nada muda.
      await rotina()
      expect(await passos()).toHaveLength(1)
      // Pedido no dia 23 às 12h, com cinco dias: um minuto antes ainda vale, um minuto depois venceu.
      await em('2026-11-28T14:59:00Z', async () => expect(await rotina()).toBe(0))
      expect((await cartaoDe(p1!.cartao_id)).status).toBe('pendente')
      const [avisosAntes] = await adm`select count(*)::int as n from notificacao where escritorio_id = ${ESC} and id like 'fin-regua-expirou-%'`
      let vencidos = 0
      await em('2026-11-28T15:01:00Z', async () => void (vencidos = await rotina()))
      expect(vencidos).toBeGreaterThan(0)
      // Era sábado: o pedido novo sai na segunda.
      await em('2026-11-30T15:00:00Z', async () => void (await rotina()))
      expect((await cartaoDe(p1!.cartao_id)).status).toBe('expirado')
      const ps = await passos()
      expect(ps.map((x) => x.situacao)).toEqual(['expirado', 'cartao'])
      expect(ps[1]!.cartao_id).not.toBe(p1!.cartao_id)
      // Vários vencem no mesmo dia, e a gestão recebe um aviso só, com todos.
      const novos = await adm`select prioridade, titulo from notificacao where escritorio_id = ${ESC} and id like 'fin-regua-expirou-%'`
      expect(novos.length - Number(avisosAntes!.n)).toBe(1)
      expect(novos).toContainEqual({ prioridade: 'alta', titulo: vencidos === 1 ? 'Aprovação da régua venceu sem resposta' : `${vencidos} aprovações da régua venceram sem resposta` })
      expect(await rotina()).toBe(0)
      ok(await f(fabia, 'aprovacao.decidir', { cartao_id: ps[1]!.cartao_id, decisao: 'aprovado' }))
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('I. o 13º do contrato que já existia continua inteiro; por avos é escolha, contada do primeiro contrato', async () => {
    const devido = async () => ok(await f(fernanda, 'contrato.conferir_cobranca', { competencia: '2026-12' })).diferentes.find((i: { cliente_id: string }) => i.cliente_id === 'c5').contrato_centavos as number
    expect((await um(adm`select decimo_na_entrada as v from contrato_honorarios where escritorio_id = ${ESC} and id = 'ch-c5'`)).v).toBe('integral')
    // Os itens de agora: outro teste já aditou este contrato.
    const mes = Number((await um(adm`select sum(valor * 100) as v from item_contrato where escritorio_id = ${ESC} and contrato_id = 'ch-c5' and vigente_de <= '2026-12' and (vigente_ate is null or vigente_ate > '2026-12')`)).v)
    expect(await devido()).toBe(2 * mes)
    await adm`update contrato_honorarios set decimo_na_entrada = 'proporcional' where escritorio_id = ${ESC} and id = 'ch-c5'`
    try {
      expect(await devido()).toBe(mes + Math.round((mes * 10) / 12))
      // Renovação: o contrato de março continua o de 2024, e o cliente não entrou agora.
      await adm`insert into contrato_honorarios select (jsonb_populate_record(k, jsonb_build_object('id', 'ch-c5-antigo', 'numero', 'CT-0001', 'situacao', 'encerrado', 'vigente_de', '2024-05', 'vigente_ate', '2026-03'))).* from contrato_honorarios k where escritorio_id = ${ESC} and id = 'ch-c5'`
      expect(await devido()).toBe(2 * mes)
      const l = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2026-12' }))
      expect(Number((await um(adm`select valor_centavos from lote_item where escritorio_id = ${ESC} and lote_id = ${l.lote_id} and cliente_id = 'c5'`)).valor_centavos)).toBe(2 * mes)
    } finally {
      await adm`update contrato_honorarios set arquivado_em = now() where escritorio_id = ${ESC} and id = 'ch-c5-antigo'`
      await adm`update contrato_honorarios set decimo_na_entrada = 'integral' where escritorio_id = ${ESC} and id = 'ch-c5'`
    }
  })
  /** Prende a emissão no provedor e deixa outro trabalhador assumir depois do prazo: nascem duas com a mesma chave. */
  async function duas(c: { id: string; emissao: string }) {
    let soltar!: () => void
    asaas.segurar = new Promise((r) => (soltar = r))
    const antes = asaas.pedidos.filter((x) => x === 'POST /payments').length
    const voo = emitir(base, { escritorio_id: ESC, emissao_id: c.emissao })
    while (asaas.pedidos.filter((x) => x === 'POST /payments').length === antes) await new Promise((r) => setTimeout(r, 5))
    asaas.segurar = null
    await maisTarde(c.id)
    soltar()
    await voo
  }
  it('J. a resposta que chega depois de outro trabalhador ter emitido cancela o segundo boleto na hora', async () => {
    const c = await cobrar({ emitir: false })
    await duas(c)
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'emitida', id_externo: asaas.vivas(c.chave)[0]!.id })
    expect(await avisos(`fin-dois-boletos-${c.emissao}`)).toEqual([])
  })
  it('J. se o segundo não cai, avisa; e cancelar a cobrança procura até não achar nenhum', async () => {
    const c = await cobrar({ emitir: false })
    asaas.semCancelar = true
    try {
      await duas(c)
    } finally {
      asaas.semCancelar = false
    }
    expect(asaas.vivas(c.chave)).toHaveLength(2)
    expect(await avisos(`fin-dois-boletos-${c.emissao}`)).toHaveLength(1)
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('J. a consulta demorada não come o prazo da emissão: a reivindicação é renovada, e cancelada no meio não emite', async () => {
    const lenta = async (cancelar: boolean) => {
      const c = await cobrar({ emitir: false })
      asaas.falhas.push('cair_antes')
      await rodarEmissao(c.id)
      await adm`update emissao_cobranca set reivindicada_em = null where escritorio_id = ${ESC} and id = ${c.emissao}`
      let marca: Date | null = null
      const http = asaas.http
      asaas.http = async (p) => {
        if (p.metodo === 'GET' && p.url.includes('/payments?')) {
          await adm`update emissao_cobranca set reivindicada_em = now() - interval '44 seconds' where escritorio_id = ${ESC} and id = ${c.emissao}`
          if (cancelar) await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Lançada por engano' })
        }
        if (p.metodo === 'POST' && p.url.endsWith('/payments')) marca = new Date((await emissoes(c.id))[0]!.reivindicada_em)
        return http(p)
      }
      try {
        await rodarEmissao(c.id)
      } finally {
        asaas.http = http
      }
      return { c, idade: marca ? Date.now() - (marca as Date).getTime() : null }
    }
    const a = await lenta(false)
    expect(a.idade).toBeLessThan(20_000)
    expect(asaas.vivas(a.c.chave)).toHaveLength(1)
    const b = await lenta(true)
    expect(b.idade).toBeNull()
    expect(asaas.vivas(b.c.chave)).toHaveLength(0)
    await rodarEmissao(b.c.id)
    expect((await emissoes(b.c.id))[0]!.situacao).toBe('cancelada')
  })
  it('K. desconto pequeno de cada vez soma em doze meses: o segundo aditivo já é do Administrador', async () => {
    await comOutraGestora(async () => {
      const max = Number((await um(adm`select acordo_desconto_max as v from politica_financeira where escritorio_id = ${ESC}`)).v)
      const aditar = async (de: number, para: number, vigente_de: string) => {
        const a = ok(await f(fabia, 'contrato.aditar', { contrato_id: 'ch-c10', tipo: 'desconto', vigente_de, resumo: 'Desconto', alterar: [{ item_id: (await um(adm`select id from item_contrato where escritorio_id = ${ESC} and contrato_id = 'ch-c10' and vigente_ate is null and valor = ${de / 100} limit 1`)).id, valor_centavos: para }] }))
        const r = await f(fabia, 'contrato.enviar_aditivo', { aditivo_id: a.id })
        expect(r.status).toBe(202)
        const k = await cartaoDe(r.corpo.cartao_id)
        ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
        return { k, id: a.id as string }
      }
      const segundo = Math.round(110_000 * (1 - max / 100))
      const um1 = await aditar(110_000, segundo, '2029-01')
      expect([...um1.k.pode_aprovar].sort()).toEqual(['u-ges3', 'u1'])
      ok(await f(fabia, 'contrato.registrar_aceite', { aditivo_id: um1.id, aceito: true, aceite_ref: 'a.pdf' }))
      const dois = await aditar(segundo, segundo - 1000, '2029-02')
      expect(dois.k.pode_aprovar).toEqual(['u1'])
      expect(dois.k.resumo_humano).toContain('doze meses')
      // O acordo do mesmo cliente também soma; e a simulação diz o mesmo que o pedido (O).
      const c = await cobrar({ cliente_id: 'c10' })
      const e = { cobranca_id: c.id, parcelas: 2, desconto_pct: 1 }
      expect(ok(await f(fabia, 'cobranca.simular_acordo', e)).quem_aprova).toBe('administrador')
      const r = await f(fabia, 'cobranca.propor_acordo', { ...e, primeiro_vencimento: '2026-12-10' })
      expect((await cartaoDe(r.corpo.cartao_id)).pode_aprovar).toEqual(['u1'])
    })
  })
  it('K. encargo dispensado é desconto, e trocar de serviço para pagar menos exige outra pessoa', async () => {
    await comOutraGestora(async () => {
      const c = await cobrar({ cliente_id: 'c8', vencimento: '2026-11-24' })
      const e = { cobranca_id: c.id, parcelas: 2, desconto_pct: 0 }
      await em('2028-11-24T15:00:00Z', async () => {
        for (const [cobrar_encargos, quem, papel] of [[true, ['u-fabia', 'u-ges3', 'u1'], 'gestor'], [false, ['u1'], 'administrador']] as const) {
          expect(ok(await f(fabia, 'cobranca.simular_acordo', { ...e, cobrar_encargos })).quem_aprova === 'administrador').toBe(papel === 'administrador')
          const r = await f(fabia, 'cobranca.propor_acordo', { ...e, cobrar_encargos, primeiro_vencimento: '2028-12-10' })
          expect(r.status, mensagem(r)).toBe(202)
          expect([...(await cartaoDe(r.corpo.cartao_id)).pode_aprovar].sort()).toEqual(quem)
          ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'recusado', comentario: 'Só teste' }))
        }
      })
      const a = ok(await f(fabia, 'contrato.aditar', { contrato_id: 'ch-c8', tipo: 'escopo', vigente_de: '2029-01', resumo: 'BPO vira consultoria', encerrar_itens: ['ch-c8-i1'], incluir: [{ servico: 'consultoria', descricao: 'Consultoria', valor_centavos: 160_000 }] }))
      const r = await f(fabia, 'contrato.enviar_aditivo', { aditivo_id: a.id })
      expect(r.status).toBe(202)
      expect((await cartaoDe(r.corpo.cartao_id)).pode_aprovar).toEqual(['u1'])
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })).status).toBe(403)
    })
  })
  it('L. a política muda entre o pedido e a aprovação do acordo: vale o que a pessoa viu', async () => {
    const antes = await um(adm`select juros_mes, multa from politica_financeira where escritorio_id = ${ESC}`)
    const c = await cobrar({ vencimento: '2026-11-24' })
    await em('2026-12-24T15:00:00Z', async () => {
      const r = await f(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 1, primeiro_vencimento: '2027-01-11' })
      expect(r.status, mensagem(r)).toBe(202)
      const { congelado } = (await cartaoDe(r.corpo.cartao_id)).argumentos
      expect(congelado).toMatchObject({ juros_mes: Number(antes.juros_mes), multa: Number(antes.multa), total_centavos: 103_000 })
      await adm`update politica_financeira set juros_mes = 0, multa = 0 where escritorio_id = ${ESC}`
      try {
        const { executado } = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' }))
        expect((await cobranca(executado.id)).valor).toBe(1030)
      } finally {
        await adm`update politica_financeira set juros_mes = ${antes.juros_mes}, multa = ${antes.multa} where escritorio_id = ${ESC}`
      }
    })
  })
  it('M. matriz e filial são o mesmo fornecedor, e a divisão soma na alçada', async () => {
    const lancar = async (e: Record<string, unknown>) => ok(await f(fernanda, 'conta_pagar.capturar', { valor_centavos: 400_000, vencimento: '2027-05-05', competencia: '2027-05', categoria: 'Ocupação', ...e })).id as string
    const a = await lancar({ fornecedor: 'Alfa Matriz', fornecedor_documento: '11222333000181' })
    await lancar({ fornecedor: 'Alfa Filial', fornecedor_documento: '11222333000262', vencimento: '2027-05-20' })
    await lancar({ fornecedor: 'Alfa Depósito', fornecedor_documento: '11222333000343', vencimento: '2027-05-21' })
    const r = await f(fabia, 'conta_pagar.aprovar', { conta_id: a })
    expect(r.status, mensagem(r)).toBe(202)
    const k = await cartaoDe(r.corpo.cartao_id)
    expect(k.pode_aprovar).toEqual(['u1'])
    expect(k.resumo_humano).toContain('8.000,00')
  })
  it('N. conexão com boleto valendo não se desliga: o pagamento dele se perderia', async () => {
    await cobrar()
    const cx = await um(adm`select * from conexao_cobranca where escritorio_id = ${ESC} and id = ${conexao.id}`)
    const mudar = (situacao: string) => f(fernanda, 'conexao_cobranca.configurar', { conexao_id: conexao.id, provedor: 'asaas', nome: cx.nome, ambiente: 'teste', situacao, conexao_ref: cx.conexao_ref })
    const r = await mudar('desligada')
    expect(r.status).toBe(422)
    expect(mensagem(r)).toContain('Pause-a')
    ok(await mudar('pausada'))
    const c = await cobrar({ emitir: false })
    expect(await webhook(JSON.stringify({ id: 'evt_n', event: 'PAYMENT_CREATED', payment: { id: 'pay_1' } }))).not.toBe(401)
    ok(await mudar('ativa'))
    await rodarEmissao(c.id)
  })
  it('cartão do sistema: o texto se edita, o alvo não', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'alvo', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      const outra = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-20' })
      await andarRegua(base, { escritorio_id: ESC })
      const p = await um(adm`select cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      const editar = (argumentos_editados: Record<string, unknown>) => f(fabia, 'aprovacao.decidir', { cartao_id: p.cartao_id, decisao: 'editado_e_aprovado', argumentos_editados })
      const { entrada } = (await cartaoDe(p.cartao_id)).argumentos as { entrada?: Record<string, unknown> }
      for (const k of Object.keys(entrada ?? { cobranca_id: 1 }).filter((x) => /(^|_)ids?$/.test(x))) {
        const r = await editar({ [k]: outra.id })
        expect([r.status, r.corpo.codigo ?? r.corpo.erro?.codigo], k).toEqual([422, 'CAMPO_NAO_EDITAVEL'])
      }
      expect((await cartaoDe(p.cartao_id)).status).toBe('pendente')
      ok(await editar({ texto: 'Olá! Segue a cobrança, com o texto corrigido.' }))
      expect(await cartaoDe(p.cartao_id)).toMatchObject({ status: 'editado_e_aprovado' })
      const m = await um(adm`select m.corpo from mensagem m join passo_regua x on x.escritorio_id = m.escritorio_id and x.mensagem_id = m.id where x.escritorio_id = ${ESC} and x.cobranca_id = ${c.id}`)
      expect(m.corpo).toContain('com o texto corrigido')
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('9ª, 4. com a chave do sistema na mão: o cartão não roda outra operação pelo rótulo, nem sai com texto diferente do que mostra', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'forja', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    const erros = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ids: string[] = []
    try {
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      await andarRegua(base, { escritorio_id: ESC })
      const { cartao_id } = await um(adm`select cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      const { criado_em: _c, atualizado_em: _a, versao_linha: _v, ...certo } = (await um(adm`select * from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`)) as Record<string, any>
      const plantar = async (id: string, mais: Record<string, unknown>, depois: Record<string, unknown> = {}) => {
        const x = { ...certo, id: `${id}-${c.id}`, ...mais }
        ids.push(x.id)
        await adm`insert into cartao_aprovacao ${adm({ ...x, argumentos_hash: assinarCartao(ESC, x), ...depois } as never)}`
        return x.id
      }
      const aprovar = (id: string, mais = {}) => f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado', ...mais })
      const recusado = (r: Chamada, trecho: string) => expect([r.status, JSON.stringify(r.corpo)]).toEqual([422, expect.stringContaining(trecho)])
      const linhas = async () => [(await adm`select 1 from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`).length, (await adm`select 1 from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${c.id}`).length]
      // Assinado como lembrete, com o rótulo e a entrada de uma baixa: a edição "igual ao original" remontava a baixa.
      const entrada = { cobranca_id: c.id, valor_centavos: 55_500, pago_em: '2026-11-20', meio: 'TED', pagador: 'Ninguém', comprovante: 'x.pdf', entrou_por: 'fora' }
      const baixa = await plantar('rotulo', { argumentos: { ...certo.argumentos, rotulo: 'recebimento.baixar', entrada } })
      recusado(await aprovar(baixa, { argumentos_editados: entrada }), 'O resumo deste cartão')
      // Resumo benigno, e outro texto no comando.
      const { comando } = certo.argumentos
      const outro = await plantar('texto', { argumentos: { ...certo.argumentos, comando: { ...comando, argumentos: [{ ...comando.argumentos[0], texto: 'Pague nesta outra conta: 123' }] } } })
      recusado(await aprovar(outro), 'O resumo deste cartão')
      // E o resumo trocado depois de assinado.
      const lido = await plantar('resumo', {}, { resumo_humano: 'Nada demais' })
      recusado(await aprovar(lido), 'não confere com a assinatura')
      expect(await linhas()).toEqual([0, 0])
      // O valor em aberto mudou desde o pedido: este não sai, e nasce outro, com o valor que se vai cobrar.
      ok(await f(fabia, 'recebimento.baixar', { ...entrada, valor_centavos: 1_000 }))
      await rodarEmissao(c.id)
      ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-11-30' }))
      for (let i = 0; i < 2; i++) await rodarEmissao(c.id)
      const mudou = await aprovar(cartao_id)
      expect([mudou.status, mudou.corpo.codigo]).toEqual([409, 'VERSAO_DESATUALIZADA'])
      expect(await linhas()).toEqual([1, 0])
      const [velho] = await adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`
      const passo = await um(adm`select cartao_id, situacao from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      expect([velho!.status, passo]).toEqual(['cancelado', { cartao_id: mudou.corpo.detalhes.cartao_novo, situacao: 'cartao' }])
      expect((await um(adm`select resumo_humano from cartao_aprovacao where escritorio_id = ${ESC} and id = ${passo.cartao_id}`)).resumo_humano).toContain((Number((await cobranca(c.id)).valor) - 10).toLocaleString('pt-BR', { minimumFractionDigits: 2 }))
      ok(await aprovar(passo.cartao_id))
      expect(await linhas()).toEqual([1, 1])
    } finally {
      erros.mockRestore()
      await adm.begin((tx) => naDecisaoDoCartao(tx as never, () => tx`update cartao_aprovacao set status = 'cancelado' where id = any(${ids}) and status = 'pendente'`))
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('10ª, 4. o cartão do sistema sai como a pessoa o leu, ou não sai: valor, entrada e cliente são os do comando assinado', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'leu', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    const erros = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ids: string[] = []
    try {
      const [a, b] = [await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' }), await cobrar({ cliente_id: 'c1', vencimento: '2026-11-23' })]
      await andarRegua(base, { escritorio_id: ESC })
      const cartao = async (id: string) => {
        const { cartao_id } = await um(adm`select cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${id}`)
        const { criado_em: _c, atualizado_em: _a, versao_linha: _v, ...x } = (await um(adm`select * from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`)) as Record<string, any>
        return x
      }
      const [deA, deB] = [await cartao(a.id), await cartao(b.id)]
      const plantar = async (nome: string, mais: Record<string, unknown>) => {
        const x = { ...deA, id: `${nome}-${a.id}`, ...mais }
        ids.push(x.id)
        await adm`insert into cartao_aprovacao ${adm({ ...x, argumentos_hash: assinarCartao(ESC, x) } as never)}`
        return x.id
      }
      const aprovar = (id: string, editados?: unknown) => f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado', ...(editados ? { argumentos_editados: editados } : {}) })
      const enviadas = async () => (await adm`select 1 from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' in (${a.id}, ${b.id})`).length
      const arg = deA.argumentos.comando.argumentos[0]
      // O texto cobra R$ 9.999,00, e o cartão mostra R$ 1,00: o texto que sai tem de estar inteiro no que se lê.
      const caro = { ...arg, texto: 'Falta pagar R$ 9.999,00' }
      const comValor = await plantar('valor', { resumo_humano: String(deA.resumo_humano).replace(arg.texto, 'Falta pagar R$ 1,00'), argumentos: { ...deA.argumentos, comando: { ...deA.argumentos.comando, argumentos: [caro] }, entrada: caro } })
      const r = await aprovar(comValor)
      expect([r.status, r.corpo.codigo, await enviadas()]).toEqual([422, 'REGRA_DE_NEGOCIO', 0])
      // A entrada, que a tela mostra e a edição remonta, é de outro cliente: nem com o alvo trocado junto.
      const dele = deB.argumentos.comando.argumentos[0]
      for (const [i, alvo] of [deA.argumentos.alvo, deB.argumentos.alvo].entries())
        for (const [j, editados] of [undefined, dele, { ...dele, texto: `${dele.texto}.` }].entries()) {
          const id = await plantar(`entrada${i}${j}`, { argumentos: { ...deA.argumentos, entrada: dele, alvo } })
          expect([(await aprovar(id, editados)).status, await enviadas()], `${i}${j}`).toEqual([422, 0])
        }
      // Só o alvo trocado, e um argumento a mais que ninguém lê.
      for (const [nome, argumentos] of [['alvo', { ...deA.argumentos, alvo: deB.argumentos.alvo }], ['cliente', { ...deA.argumentos, cliente_id: 'c1' }], ['sobra', { ...deA.argumentos, comando: { ...deA.argumentos.comando, argumentos: [arg, { escondido: true }] } }]] as const)
        expect([(await aprovar(await plantar(nome, { argumentos }))).status, await enviadas()], nome).toEqual([422, 0])
      // O verdadeiro sai, também corrigido por quem aprova.
      await rodarEmissao(a.id)
      ok(await aprovar(deA.id, { ...arg, texto: 'Aviso corrigido' }))
      expect(await adm`select extras->>'cobranca_id' as id from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' in (${a.id}, ${b.id})`).toEqual([{ id: a.id }])
    } finally {
      erros.mockRestore()
      await adm.begin((tx) => naDecisaoDoCartao(tx as never, () => tx`update cartao_aprovacao set status = 'cancelado' where id = any(${ids}) and status = 'pendente'`))
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('10ª, 4. o cartão do sistema mostra a mensagem inteira, o boleto e para quem vai; o que muda até a decisão vira outro cartão, sem alarme', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    // Duas conversas do cliente, com um milissegundo entre elas: a fila e a API escolhem a mesma.
    const [recente] = await adm`update conversa set ultima_mensagem_em = (select max(ultima_mensagem_em) + interval '1 millisecond' from conversa where escritorio_id = ${ESC} and cliente_id = 'c2') where escritorio_id = ${ESC} and id = 'cv9' returning id`
    const longo = `Olá. ${'Segue o lembrete da mensalidade. '.repeat(20)}Confira o valor antes de pagar.`
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'inteiro', dias: 0, canal: 'whatsapp', tom: 'formal', texto: longo, quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    const erros = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ids: string[] = []
    try {
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      await andarRegua(base, { escritorio_id: ESC })
      const passo = () => um(adm`select cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
      const lido = async (id: string) => (await um(adm`select * from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)) as Record<string, any>
      const aprovar = (id: string, quem = fabia) => f(quem, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
      const enviadas = async () => (await adm`select corpo from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${c.id}`).map((x) => x.corpo as string)
      const primeiro = await lido((await passo()).cartao_id)
      const boleto = async () => (await emissoes(c.id)).find((x) => x.situacao === 'emitida')!.linha_digitavel as string
      const antes = await boleto()
      for (const x of [longo, antes, 'na conversa com']) expect(primeiro.resumo_humano).toContain(x)
      expect(primeiro.argumentos.congelado.conversa_id).toBe(recente!.id)
      // O que só a tela leria, fora da assinatura, não acompanha um cartão que sai.
      const { criado_em: _c, atualizado_em: _a, versao_linha: _v, ...certo } = primeiro
      const falso = { ...certo, id: `extras-${c.id}`, extras: { ...certo.extras, argumentos_tela: [{ rotulo: 'Valor', valor: 'R$ 1,00' }] } }
      ids.push(falso.id)
      await adm`insert into cartao_aprovacao ${adm({ ...falso, argumentos_hash: assinarCartao(ESC, falso) } as never)}`
      expect([(await aprovar(falso.id)).status, await enviadas()]).toEqual([422, []])
      // Quem pode aprovar sai da regra de agora, e não da lista que veio no cartão, com a alçada escrita nele ou sem ela.
      for (const [i, alcada] of [certo.argumentos.alcada, undefined, { papel_minimo: 'gestor', fora: [], quem_pede_decide: true }].entries()) {
        const { alcada: _al, ...args } = certo.argumentos
        const lista = { ...certo, id: `lista${i}-${c.id}`, pode_aprovar: ['u3'], argumentos: { ...args, ...(alcada ? { alcada } : {}) } }
        ids.push(lista.id)
        await adm`insert into cartao_aprovacao ${adm({ ...lista, argumentos_hash: assinarCartao(ESC, lista) } as never)}`
        const x = await aprovar(lista.id, await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' }))
        expect([x.status, await enviadas()], String(i)).toEqual([403, []])
      }
      erros.mockClear()
      // A 2ª via troca o boleto: o cartão antigo não sai com ele, e o novo mostra o de agora.
      ok(await f(fabia, 'cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-11-30' }))
      for (let i = 0; i < 2; i++) await rodarEmissao(c.id)
      const agora = await boleto()
      expect(agora).not.toBe(antes)
      const r = await aprovar(primeiro.id)
      expect([r.status, r.corpo.codigo, await enviadas()]).toEqual([409, 'VERSAO_DESATUALIZADA', []])
      expect(erros).not.toHaveBeenCalled()
      const segundo = await lido(r.corpo.detalhes.cartao_novo)
      expect([(await passo()).cartao_id, segundo.resumo_humano.includes(agora), segundo.resumo_humano.includes(antes)]).toEqual([segundo.id, true, false])
      ok(await aprovar(segundo.id))
      const [saiu, ...mais] = await enviadas()
      expect([mais, segundo.resumo_humano.endsWith(`: ${saiu}`)]).toEqual([[], true])
      // Aviso formal: o prazo é o do dia em que o cartão foi escrito. No dia seguinte nasce outro, com o prazo certo, e é esse que sai.
      const velha = await cobrar({ cliente_id: 'c2' })
      await adm`update cobranca set vencimento = '2026-10-10' where escritorio_id = ${ESC} and id = ${velha.id}`
      const p = { cobranca_id: velha.id, medida: 'aviso_formal' }
      const formal = await adm.begin((tx) => cartoesDoSistema('Financeiro').pedir(tx as never, ESC, 'suspensao.aplicar', p) as Promise<{ cartao_id: string }>)
      ids.push(formal.cartao_id)
      const texto = (await lido(formal.cartao_id)).resumo_humano as string
      expect(texto).toContain('Aviso formal de débito. A fatura')
      const ontem = await lido(formal.cartao_id)
      const { criado_em: _c2, atualizado_em: _a2, versao_linha: _v2, ...cf } = ontem
      const prazo = /O prazo para regularizar é (\S+)\. /.exec(texto)![1]!
      const outroDia = JSON.parse(JSON.stringify({ ...cf, id: `ontem-${c.id}` }).replaceAll(prazo, '01/12/2026'))
      ids.push(outroDia.id)
      await adm`insert into cartao_aprovacao ${adm({ ...outroDia, argumentos_hash: assinarCartao(ESC, outroDia) } as never)}`
      const virou = await aprovar(outroDia.id, fernanda)
      expect([virou.status, virou.corpo.codigo, erros.mock.calls.length]).toEqual([409, 'VERSAO_DESATUALIZADA', 0])
      ids.push(virou.corpo.detalhes.cartao_novo)
      ok(await aprovar(virou.corpo.detalhes.cartao_novo, fernanda))
      const [aviso] = await adm`select corpo from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${velha.id}`
      expect([aviso!.corpo.includes(prazo), texto.endsWith(`: ${aviso!.corpo}`)]).toEqual([true, true])
    } finally {
      erros.mockRestore()
      await adm.begin((tx) => naDecisaoDoCartao(tx as never, () => tx`update cartao_aprovacao set status = 'cancelado' where id = any(${ids}) and status = 'pendente'`))
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('substituir a cobrança com a régua pausada: a pausa segue para a nova', async () => {
    for (const [i, dono] of ['pessoa', 'informado'].entries()) {
      const c = await cobrar({ vencimento: `2026-12-1${i}` })
      if (dono === 'pessoa') ok(await f(fabia, 'cobranca.pausar_regua', { cobranca_id: c.id, ate: '2026-12-28', motivo: 'Combinado por telefone' }))
      else ok(await f(fabia, 'recebimento.informar', { cobranca_id: c.id, pago_em: '2026-11-23', meio: 'Pix', pagador: 'Padaria' }))
      const antes = await cobranca(c.id)
      const { id } = await comCartao(fabia, 'cobranca.substituir', { cobranca_id: c.id, motivo: 'Vencimento errado', vencimento: '2026-12-29' })
      expect(await cobranca(id), dono).toMatchObject({ situacao: 'emitida', regua_pausada_ate: antes.regua_pausada_ate, regua_pausa_motivo: antes.regua_pausa_motivo })
      expect(await cobranca(c.id), dono).toMatchObject({ situacao: 'substituida', regua_pausada_ate: null })
    }
  })
  it('o cliente contesta pelo app: só a cobrança dele, a régua para, o lembrete já pedido cai e a gestão é avisada', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'antes', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }, { id: 'depois', dias: 5, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      const [dele, outro] = [await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' }), await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })]
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-11-23' })
      const contestar = (t: string, id = c.id) => f(t, 'cobranca.contestar', { cobranca_id: id, motivo: 'O valor veio duplicado' })
      await andarRegua(base, { escritorio_id: ESC })
      const passos = () => adm`select cartao_id, situacao from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} order by criado_em`
      const [{ cartao_id }] = (await passos()) as unknown as [{ cartao_id: string }]

      // A de outra empresa responde como a que não existe, e nada muda.
      const [alheia, inventada] = [await contestar(outro), await contestar(outro, 'cb-nao-existe')]
      expect([alheia, inventada].map((x) => [x.status, x.corpo.codigo]), JSON.stringify(alheia.corpo)).toEqual([[422, 'NAO_ENCONTRADO'], [422, 'NAO_ENCONTRADO']])
      expect(alheia.corpo.mensagem.replace(c.id, 'X')).toBe(inventada.corpo.mensagem.replace('cb-nao-existe', 'X'))
      const pausas = () => adm`select dono, motivo, cobranca_id from pausa_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} and encerrada_em is null`
      expect(await pausas()).toHaveLength(0)
      // E ele não alcança as outras ferramentas da régua.
      expect((await f(dele, 'cobranca.pausar_regua', { cobranca_id: c.id, ate: '2026-12-20', motivo: 'Quero parar' })).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')

      const r = await contestar(dele)
      expect(ok(r)).toEqual({ id: c.id })
      // O que a contestação mexeu por dentro não volta para ele.
      expect(Object.keys(r.corpo.linhas)).toEqual(['cobranca'])
      expect(r.corpo.linhas.cobranca).toEqual([expect.objectContaining({ id: c.id, historico: [], contestacao: { em: expect.any(String), motivo: 'O valor veio duplicado' } })])
      expect(JSON.stringify(r.corpo)).not.toMatch(/regua/)
      expect(await pausas()).toEqual([{ dono: 'contestada', motivo: 'contestada pelo cliente', cobranca_id: c.id }])
      expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', regua_pausa_motivo: 'contestada pelo cliente' })
      const avisos = await adm`select titulo, corpo, destinatario_ids from notificacao where escritorio_id = ${ESC} and id like ${`fin-contestada-${c.id}%`}`
      expect(avisos).toHaveLength(1)
      expect(avisos[0]!.corpo).toContain('O valor veio duplicado')
      expect(avisos[0]!.destinatario_ids).toContain('u-fabia')
      const again = await contestar(dele)
      expect([again.status, again.corpo.codigo]).toEqual([422, 'JA_DECIDIDO'])

      expect((await cartaoDe(cartao_id)).status).not.toBe('pendente')
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })).status).not.toBe(200)
      const depois = async () => {
        await em('2026-11-30T15:00:00Z', async () => void (await andarRegua(base, { escritorio_id: ESC })))
        return (await passos()).filter((x) => x.situacao === 'cartao').length
      }
      expect(await depois()).toBe(0)
      // Também não sai aviso formal enquanto se confere.
      expect(JSON.stringify((await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' })).corpo)).toContain('responda à contestação')
      // Nem o prazo de 90 dias a encerra, nem retomar a régua: só a resposta, e só da gestão.
      await adm`update pausa_regua set ate = '2026-11-24' where escritorio_id = ${ESC} and cobranca_id = ${c.id} and encerrada_em is null`
      await adm`update cobranca set regua_pausada_ate = '2026-11-24' where escritorio_id = ${ESC} and id = ${c.id}`
      expect(await depois()).toBe(0)
      // Nem chega a pedir: a API recusaria, e a gestão leria um erro que não há.
      expect(await adm`select 1 from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-recusada-${c.id}%`}`).toHaveLength(0)
      expect((await f(fabia, 'cobranca.obter', { cobranca_id: c.id })).corpo.dados.pausas).toEqual([expect.objectContaining({ dono: 'contestada' })])
      expect((await f(fabia, 'cobranca.pausar_regua', { cobranca_id: c.id, ate: null, motivo: 'Retomar' })).corpo.mensagem).toContain('só a resposta a ele')
      const responder = (t: string, resposta: string, id = c.id) => f(t, 'cobranca.responder_contestacao', { cobranca_id: id, resposta, texto: 'O valor é o do contrato' })
      for (const t of [dele, joao]) expect((await responder(t, 'recusada')).status).toBe(403)
      expect((await responder(fabia, 'aceita')).corpo.mensagem).toContain('cancele a cobrança')
      expect(await pausas()).toHaveLength(1)
      ok(await responder(fabia, 'recusada'))
      expect(await pausas()).toHaveLength(0)
      expect((await cobranca(c.id)).contestacao).toMatchObject({ motivo: 'O valor veio duplicado', resposta: { decisao: 'recusada', texto: 'O valor é o do contrato' } })
      expect((await responder(fabia, 'recusada')).corpo.codigo).toBe('JA_DECIDIDO')
      expect(await depois()).toBe(1)

      // Substituída, a contestação segue para a nova. Paga pelo provedor, continua à espera da gestão.
      ok(await contestar(dele))
      const { id: nova } = await comCartao(fabia, 'cobranca.substituir', { cobranca_id: c.id, motivo: 'Linha repetida', vencimento: '2026-12-20' })
      expect((await cobranca(nova)).contestacao).toMatchObject({ motivo: 'O valor veio duplicado' })
      // Na antiga fica só a que já foi respondida.
      expect((await cobranca(c.id)).contestacao).toMatchObject({ resposta: { decisao: 'recusada' } })
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
      expect(await cobranca(nova)).toMatchObject({ situacao: 'paga', regua_pausada_ate: null, contestacao: { motivo: 'O valor veio duplicado' } })
      const aResponder = async () => ((await f(fabia, 'cobranca.listar', { cliente_id: 'c2', a_responder: true, limite: 100 })).corpo.dados.itens as { id: string; contestacao: unknown }[]).map((x) => x.id)
      expect(await aResponder()).toEqual([nova])
      // Paga, e o cliente tinha razão: fica pendente até alguém dizer o que fez com o valor.
      const desfecho = (t: string, id: string) => f(t, 'cobranca.registrar_desfecho', { cobranca_id: id, desfecho: 'nada_a_devolver', texto: 'A nova já saiu com o valor certo' })
      expect((await desfecho(fabia, nova)).corpo.mensagem).toContain('responda antes')
      ok(await responder(fabia, 'aceita', nova))
      expect(await aResponder()).toEqual([nova])
      expect(await adm`select 1 from notificacao where escritorio_id = ${ESC} and titulo = 'Contestação aceita em cobrança paga: decidir o que fazer com o valor' and acao->>'cobranca_id' = ${nova}`).toHaveLength(1)
      for (const t of [dele, joao]) expect((await desfecho(t, nova)).status).toBe(403)
      ok(await desfecho(fabia, nova))
      expect(await aResponder()).toEqual([])
      expect((await cobranca(nova)).contestacao).toMatchObject({ resposta: { decisao: 'aceita' }, valor: { desfecho: 'nada_a_devolver', texto: 'A nova já saiu com o valor certo' } })
      expect((await desfecho(fabia, nova)).corpo.codigo).toBe('JA_DECIDIDO')

      // Cancelar dá razão ao cliente, e ele lê só o fato: o motivo é da equipe.
      const x = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-20' })
      ok(await contestar(dele, x.id))
      await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: x.id, motivo: 'Erro nosso de cadastro' })
      expect((await cobranca(x.id)).contestacao).toMatchObject({ resposta: { decisao: 'aceita', texto: 'O escritório cancelou esta cobrança.' } })

      // O acordo também não responde: a contestação segue para ele.
      const y = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-20' })
      ok(await contestar(dele, y.id))
      await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: y.id, parcelas: 2, primeiro_vencimento: '2027-01-11' })
      expect((await cobranca(y.id)).contestacao).toBeNull()
      expect(await aResponder()).toEqual([(await cobranca(y.id)).sucessora_id])
      // Acordo não se cancela: aceita, fica pendente até o desfecho.
      const acordo = (await cobranca(y.id)).sucessora_id as string
      ok(await responder(fernanda, 'aceita', acordo))
      expect(await aResponder()).toEqual([acordo])
      ok(await desfecho(fernanda, acordo))
      expect(await aResponder()).toEqual([])
      expect(await adm`select 1 from notificacao where escritorio_id = ${ESC} and titulo = 'Contestação aceita em acordo: decidir o que fazer com o valor' and acao->>'cobranca_id' = ${acordo}`).toHaveLength(1)
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('10ª. a contestação não fica esquecida: a gestão é lembrada, e a aceita em cobrança paga só fecha com o desfecho, mesmo que o dinheiro volte', async () => {
    const [dele, outro] = [await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' }), await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })]
    await zerarCreditos()
    const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-10' })
    const responder = (t: string, resposta: string) => f(t, 'cobranca.responder_contestacao', { cobranca_id: c.id, resposta, texto: 'Você tinha razão' })
    const desfecho = (t: string) => f(t, 'cobranca.registrar_desfecho', { cobranca_id: c.id, desfecho: 'devolvido', texto: 'Devolvemos por Pix' })
    const lembretes = async () => (await adm`select n.id, n.titulo, n.corpo, n.destinatario_tipo from notificacao n join pausa_regua p on p.escritorio_id = n.escritorio_id and n.id like 'fin-contestacao-espera-' || p.id || '-%' where n.escritorio_id = ${ESC} and p.cobranca_id = ${c.id} order by n.criado_em, n.id`) as unknown as { id: string; titulo: string; corpo: string; destinatario_tipo: string }[]
    const mensagens = async () => (await adm`select count(*)::int as n from mensagem where escritorio_id = ${ESC}`)[0]!.n
    const lembrar = async (d: string) => {
      const [antes, falas] = [(await lembretes()).map((x) => x.id), await mensagens()]
      await em(`${d}T15:00:00Z`, async () => {
        await lembrarContestacoes(base, { escritorio_id: ESC })
        await lembrarContestacoes(base, { escritorio_id: ESC })
      })
      expect(await mensagens()).toBe(falas)
      const novos = (await lembretes()).filter((x) => !antes.includes(x.id))
      expect(novos.every((x) => x.destinatario_tipo === 'usuario')).toBe(true)
      return novos.map((x) => x.id.split('-').slice(-2).join(' '))
    }
    const espera = async (quando: string) => {
      let v: unknown
      await em(`${quando}T15:00:00Z`, async () => void (v = ((await f(fabia, 'cobranca.listar', { cliente_id: 'c2', a_responder: true, limite: 100 })).corpo.dados.itens as { id: string; contestacao_espera: unknown }[]).find((x) => x.id === c.id)?.contestacao_espera ?? null))
      return v
    }
    const hoje_ = agoraDoFinanceiro().toISOString().slice(0, 10)
    const mais = (n: number) => new Date(Date.parse(`${hoje_}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)

    await em(`${hoje_}T15:00:00Z`, async () => void ok(await f(dele, 'cobranca.contestar', { cobranca_id: c.id, motivo: 'O valor veio duplicado' })))
    // Aos 3, 7 e 15 dias, e depois a cada 15; uma vez em cada.
    const visto: Record<number, string[]> = {}
    for (const n of [2, 3, 6, 7, 14, 15, 29, 30, 46]) visto[n] = await lembrar(mais(n))
    expect(visto).toEqual({ 2: [], 3: ['resposta 3'], 6: [], 7: ['resposta 7'], 14: [], 15: ['resposta 15'], 29: [], 30: ['resposta 30'], 46: ['resposta 45'] })
    expect((await lembretes())[0]!.corpo).toContain('Há 3 dias')
    expect(await espera(mais(4))).toMatchObject({ de: 'resposta', dias: 4 })

    // Paga e aceita: a pendência tem lembrete próprio. O cliente não responde a própria contestação, nem lê a de outro.
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    for (const t of [dele, outro]) for (const x of [await responder(t, 'aceita'), await desfecho(t)]) expect([x.status, x.corpo.codigo]).toEqual([403, 'FORA_DO_APP_CLIENTE'])
    await em(`${hoje_}T15:00:00Z`, async () => void ok(await responder(fabia, 'aceita')))
    expect(await espera(mais(5))).toMatchObject({ de: 'desfecho', dias: 5 })
    expect(await lembrar(mais(3))).toEqual(['desfecho 3'])
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
    ok(await desfecho(fabia))
    expect(await espera(mais(5))).toBeNull()
    expect(await lembrar(mais(8))).toEqual([])
    const ler = async (t: string) => ((await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).body)
    expect(await ler(dele)).toContain('Devolvemos por Pix')
    for (const x of [c.id, 'Devolvemos por Pix', 'O valor veio duplicado']) expect(await ler(outro)).not.toContain(x)

    // O dinheiro volta de fato: a cobrança reabre, a régua continua parada, e a gestão lê que falta cancelar.
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', regua_pausa_motivo: 'contestada pelo cliente' })
    expect(await espera(mais(5))).toMatchObject({ de: 'cancelamento' })
    expect((await adm`select corpo from notificacao where escritorio_id = ${ESC} and id like 'fin-estorno-%' and corpo like ${`%tinha razão na contestação de ${c.numero}%`}`)).toHaveLength(1)
    expect((await f(fabia, 'cobranca.pausar_regua', { cobranca_id: c.id, ate: null, motivo: 'Retomar' })).corpo.mensagem).toContain('tinha razão')
    expect((await desfecho(fabia)).corpo.mensagem).toContain('cancele a cobrança')
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Contestação aceita' })
    expect(await espera(mais(5))).toBeNull()
    // Cancelada, continua valendo o que a gestão tinha escrito.
    expect((await cobranca(c.id)).contestacao).toMatchObject({ resposta: { texto: 'Você tinha razão' }, valor: { desfecho: 'devolvido' } })
    expect(await adm`select 1 from pausa_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} and encerrada_em is null`).toHaveLength(0)
  })
  it('10ª. cancelar a aceita não fecha calado: o provedor devolveu tudo, o desfecho sai sozinho com data e valor; só uma parte, ou sem a palavra dele, a pendência continua', async () => {
    const dele = await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' })
    const aResponder = async (id: string) => ((await f(fabia, 'cobranca.listar', { cliente_id: 'c2', a_responder: true, limite: 100 })).corpo.dados.itens as { id: string; contestacao_espera: { de: string } }[]).find((x) => x.id === id)?.contestacao_espera.de ?? null
    const preparar = async (pagar: (c: { id: string; chave: string }) => Promise<unknown>) => {
      await zerarCreditos()
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-10' })
      ok(await f(dele, 'cobranca.contestar', { cobranca_id: c.id, motivo: 'O valor veio duplicado' }))
      await pagar(c)
      ok(await f(fabia, 'cobranca.responder_contestacao', { cobranca_id: c.id, resposta: 'aceita', texto: 'Você tinha razão' }))
      expect(await aResponder(c.id)).toBe('desfecho')
      return c
    }
    const cancelar = (id: string) => comCartao(fabia, 'cobranca.cancelar', { cobranca_id: id, motivo: 'Contestação aceita' })
    const vivas = (id: string) => adm`select 1 from pausa_regua where escritorio_id = ${ESC} and cobranca_id = ${id} and encerrada_em is null`

    const a = await preparar((c) => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave)))
    await aviso(asaas.evento('PAYMENT_REFUNDED', a.chave))
    await cancelar(a.id)
    const [r] = await adm`select to_char(estornado_em, 'DD/MM') as dia from recebimento where escritorio_id = ${ESC} and cobranca_id = ${a.id}`
    const { valor } = (await cobranca(a.id)).contestacao
    expect(valor).toMatchObject({ desfecho: 'devolvido', automatico: true })
    expect(valor.texto.replace(/\s/g, ' ')).toContain('devolução de R$ 1.000,00')
    expect(valor.texto).toContain(r!.dia)
    expect(await aResponder(a.id)).toBeNull()
    expect(await vivas(a.id)).toHaveLength(0)

    // Metade por fora, metade pelo provedor: ele só devolveu a dele. A outra o escritório devolveu à mão, e quem conta ao cliente é uma pessoa.
    let da_mao = ''
    const b = await preparar(async (c) => {
      da_mao = ok(await f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos: 50_000, pago_em: '2026-11-23', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora' })).id
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { valor: 500 }))
    })
    await aviso(asaas.evento('PAYMENT_REFUNDED', b.chave, { valor: 500 }))
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: da_mao, motivo: 'Voltou ao cliente' })
    await cancelar(b.id)

    // A marca em dinheiro desfeita: ninguém devolveu nada.
    const d = await preparar((c) => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { em_dinheiro: true, quando: '2026-11-23 10:00:00' })))
    await aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', d.chave, { quando: '2026-11-23 11:00:00' }))
    await cancelar(d.id)

    for (const x of [b, d]) {
      expect(await cobranca(x.id)).toMatchObject({ situacao: 'cancelada', contestacao: { resposta: { decisao: 'aceita' } } })
      expect((await cobranca(x.id)).contestacao.valor).toBeUndefined()
      expect(await aResponder(x.id)).toBe('desfecho')
      ok(await f(fabia, 'cobranca.registrar_desfecho', { cobranca_id: x.id, desfecho: 'nada_a_devolver', texto: 'Conferimos o caixa' }))
      expect(await aResponder(x.id)).toBeNull()
      expect((await cobranca(x.id)).contestacao.valor).toMatchObject({ texto: 'Conferimos o caixa' })
      expect(await vivas(x.id)).toHaveLength(0)
    }
  })
  it('10ª. pagamento não encerra a contestação do cliente: se ele volta, a cobrança reabre com ela e a pausa, no mesmo aviso, em avisos separados ou com a marca desfeita', async () => {
    const dele = await entrar(app, { escritorio_id: ESC, cliente_id: 'c2' })
    const contestada = async () => {
      await zerarCreditos()
      const c = await cobrar({ cliente_id: 'c2', vencimento: '2026-12-10' })
      ok(await f(dele, 'cobranca.contestar', { cobranca_id: c.id, motivo: 'O valor veio duplicado' }))
      const pausas = await adm`select id, ate::text as ate, encerrada_em, extras from pausa_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      expect(pausas).toHaveLength(1)
      const como = async (situacao: string) => {
        expect(await cobranca(c.id)).toMatchObject({ situacao, contestacao: { motivo: 'O valor veio duplicado' }, regua_pausa_motivo: situacao === 'paga' ? null : 'contestada pelo cliente' })
        expect(await adm`select id, ate::text as ate, encerrada_em, extras from pausa_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`).toEqual(pausas)
      }
      const avisado = async () => expect((await adm`select corpo from notificacao where escritorio_id = ${ESC} and id like 'fin-estorno-%' and corpo like ${`%O cliente contestou ${c.numero}, e ninguém respondeu ainda%`}`)).toHaveLength(1)
      return { ...c, como, avisado }
    }
    const metade = (id: string, entrou_por: string) => f(fabia, 'recebimento.baixar', { cobranca_id: id, valor_centavos: 50_000, pago_em: '2026-11-23', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por })

    // Mesmo aviso: a devolução chega sem o pagamento, e a baixa de metade é ele. Confirma, quita e devolve numa vez só.
    const a = await contestada()
    ok(await metade(a.id, 'provedor'))
    await aviso(asaas.evento('PAYMENT_REFUNDED', a.chave))
    await a.como('emitida')
    await a.avisado()

    // Mesmo aviso, com o pagamento e a devolução contados juntos (a Efí).
    const b = await contestada()
    const interpretar = provedores.asaas!.interpretar
    const espia = vi.spyOn(provedores.asaas!, 'interpretar').mockImplementationOnce(async (...x) => {
      const [volta] = await interpretar(...x)
      return [{ ...volta!, tipo: 'pago' }, volta!]
    })
    await aviso(asaas.evento('PAYMENT_REFUNDED', b.chave))
    expect(espia).toHaveBeenCalledTimes(1)
    espia.mockRestore()
    await b.como('emitida')
    await b.avisado()

    // Avisos separados.
    const d = await contestada()
    await aviso(asaas.evento('PAYMENT_RECEIVED', d.chave))
    await d.como('paga')
    await aviso(asaas.evento('PAYMENT_REFUNDED', d.chave))
    await d.como('emitida')
    await d.avisado()

    // A marca em dinheiro, desfeita.
    const e = await contestada()
    await aviso(asaas.evento('PAYMENT_RECEIVED', e.chave, { em_dinheiro: true, quando: '2026-11-23 10:00:00' }))
    await e.como('paga')
    await aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', e.chave, { quando: '2026-11-23 11:00:00' }))
    await e.como('emitida')

    // E a baixa feita à mão, devolvida à mão.
    const g = await contestada()
    const { recebimento_id } = { recebimento_id: ok(await f(fabia, 'recebimento.baixar', { cobranca_id: g.id, valor_centavos: 100_000, pago_em: '2026-11-23', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', confirmar_outro: 'Outro' })).id as string }
    await g.como('paga')
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id, motivo: 'Voltou ao cliente' })
    await g.como('emitida')
  })
  it('duas cobranças iguais aprovadas ao mesmo tempo: uma sai, a outra pede confirmação', async () => {
    const e = { cliente_id: 'c4', competencia: '2026-12', vencimento: '2026-12-10', meio: 'boleto', linhas: [{ descricao: 'Parecer simultâneo', valor_centavos: 70_000 }] }
    const [a, b] = [await f(fabia, 'cobranca.criar', e), await f(fabia, 'cobranca.criar', e)]
    expect([a.status, b.status]).toEqual([202, 202])
    const rs = await Promise.all([a, b].map((x) => f(fernanda, 'aprovacao.decidir', { cartao_id: x.corpo.cartao_id, decisao: 'aprovado' })))
    expect(rs.map((r) => r.status).sort()).toEqual([200, 422])
    expect((await um(adm`select count(*)::int as n from cobranca where escritorio_id = ${ESC} and linhas::text like '%Parecer simultâneo%'`)).n).toBe(1)
  })
})

describe('quarta leitura: um cenário por item', () => {
  const HOJE = '2026-11-23T15:00:00Z'
  const em = async (quando: string, fazer: () => Promise<void>) => {
    definirRelogio(() => new Date(quando))
    try {
      await fazer()
    } finally {
      definirRelogio(() => new Date(HOJE))
    }
  }
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
  const recusada = (r: Chamada, trecho: string) => {
    expect(r.status, mensagem(r)).toBe(422)
    expect(mensagem(r)).toContain(trecho)
  }
  const cartaoDe = (id: string) => um(adm`select pode_aprovar, resumo_humano, status from cartao_aprovacao where id = ${id}`)
  const caixaDe = async () => (await um(adm`select financeiro_resultado(${ESC}, '2026-11') as r`)).r.recebido_centavos as number
  const baixa = (c: { id: string }, valor_centavos: number, mais: Record<string, unknown> = {}) => f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos, pago_em: '2026-11-16', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', ...mais })
  const recebimentos = (c: { id: string }) => adm`select * from recebimento where escritorio_id = ${ESC} and (cobranca_id = ${c.id} or sugestao_cobranca_id = ${c.id}) and arquivado_em is null order by criado_em, id`
  const recebimento = (id: string) => um(adm`select * from recebimento where escritorio_id = ${ESC} and id = ${id}`)
  const avisosComo = (id: string) => adm`select titulo, corpo from notificacao where escritorio_id = ${ESC} and id like ${id}`
  const importar = async (id: string, d: string, v: number, memo: string): Promise<{ id: string } & Record<string, any>> => {
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${d}<TRNAMT>${v.toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>` }))
    return (await um(adm`select * from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)) as { id: string }
  }
  const conciliar = (l: { id: string }, c: { id: string }, mais: Record<string, unknown> = {}) => f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: { tipo: 'cobranca', id: c.id }, ...mais })
  const saldo = async (cliente_id: string) => (ok(await f(fabia, 'credito_cliente.listar', { cliente_id })).itens[0]?.credito_centavos ?? 0) as number
  const comOutraGestora = async (fazer: () => Promise<void>) => {
    await adm`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u-ges3'`
    try {
      await fazer()
    } finally {
      await adm`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u-ges3'`
    }
  }

  it('1. repasse conciliado antes do aviso não vira crédito; depois do aviso, é o mesmo dinheiro', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 141_100 })
    const antes = await caixaDe()
    ok(await baixa(c, 141_100))
    const l = await importar('Q1', '20261117', 1409.01, 'TED ASAAS GESTAO FINANCEIRA')
    recusada(await conciliar(l, c), 'repasse do provedor')
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-16' }))
    expect((await caixaDe()) - antes).toBe(282_200)
    ok(await conciliar(l, c))
    expect((await caixaDe()) - antes).toBe(282_200)
    const [, boleto] = await recebimentos(c)
    expect(boleto).toMatchObject({ situacao: 'nao_localizado', lancamento_id: l.id, tarifa: 1.99 })
  })
  it('1. crédito que o extrato não identifica, conciliado antes do aviso: o aviso pergunta, e a resposta junta os dois', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 141_200 })
    const antes = await caixaDe()
    ok(await baixa(c, 141_200))
    const l = await importar('Q1b', '20261117', 1410.01, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-16' }))
    expect((await caixaDe()) - antes).toBe(141_200 + 141_001)
    const espera = (await recebimentos(c)).find((r) => r.talvez_igual_a)!
    ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: espera.id, resposta: 'mesmo' }))
    expect((await caixaDe()) - antes).toBe(282_400)
    expect((await recebimentos(c)).map((r) => [r.situacao, r.valor, r.id_externo !== null]).sort()).toEqual([['confirmado', 1412, false], ['nao_localizado', 1412, true]])
  })
  it('2 e 3. baixa dita do provedor por engano: o extrato pergunta, a resposta corrige a origem, e o boleto pago depois conta', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 138_800 })
    const antes = await caixaDe()
    ok(await baixa(c, 138_800, { entrou_por: 'provedor' }))
    const l = await importar('Q2', '20261116', 1388, 'TED PADARIA PAO QUENTE')
    recusada(await conciliar(l, c), 'mesmo_dinheiro')
    ok(await conciliar(l, c, { mesmo_dinheiro: true }))
    expect((await caixaDe()) - antes).toBe(138_800)
    expect((await recebimentos(c))[0]).toMatchObject({ entrou_por: 'fora', lancamento_id: l.id })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    expect((await caixaDe()) - antes).toBe(277_600)
  })
  it('4. o que sobra vira crédito próprio: abate outra cobrança ou volta, sem cobrar de novo quem pagou', async () => {
    const c = await cobrar({ cliente_id: 'c6' })
    const outra = await cobrar({ cliente_id: 'c6', valor: 30_000 })
    const antes = await caixaDe()
    const livre = await saldo('c6')
    ok(await baixa(c, 90_000))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const boleto = (await recebimentos(c)).find((r) => r.id_externo)!
    expect(boleto).toMatchObject({ situacao: 'confirmado', excedente: 900 })
    recusada(await f(fabia, 'recebimento.vincular', { recebimento_id: boleto.id, cobranca_id: outra.id }), 'Separe')
    const credito = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: boleto.id }))
    expect(await recebimento(credito.id)).toMatchObject({ valor: 900, parte_de: boleto.id, situacao: 'nao_localizado' })
    expect((await caixaDe()) - antes).toBe(190_000)
    expect((await saldo('c6')) - livre).toBe(90_000)
    // Abate R$ 300,00; o que ainda sobra continua crédito, e só isso volta ao cliente.
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: credito.id, cobranca_id: outra.id }))
    expect(await cobranca(outra.id)).toMatchObject({ situacao: 'paga', valor_pago: 300 })
    expect(await avisosComo('fin-excedente-%')).toEqual(expect.arrayContaining([expect.objectContaining({ corpo: expect.stringContaining(outra.numero) })]))
    const resto = (await recebimentos(c)).find((r) => r.situacao === 'nao_localizado') as { id: string }
    expect(resto).toMatchObject({ valor: 600, parte_de: boleto.id })
    recusada(await f(fabia, 'recebimento.estornar', { recebimento_id: boleto.id, motivo: 'Devolver tudo' }), 'estorne antes')
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: resto.id, motivo: 'Devolvido ao cliente' })
    expect((await caixaDe()) - antes).toBe(130_000)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await saldo('c6')).toBe(livre)
    // O provedor estorna o boleto inteiro, e R$ 600,00 dele já tinham voltado: as duas saídas contam, e as duas cobranças voltam a faltar.
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
    expect((await caixaDe()) - antes).toBe(30_000)
    expect(await cobranca(outra.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 900 })
    expect((await avisosComo(`fin-estorno-${boleto.id}%`))[0]!.corpo).toContain('já tinham sido devolvidos')
  })
  it('5. com um pagamento esperando resposta, nada se cobra, renegocia ou perdoa; o cartão da régua cai', async () => {
    await zerarCreditos()
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'q5', dias: 1, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      const c = await cobrar({ cliente_id: 'c2', valor: 155_500, vencimento: '2026-11-23' })
      await em('2026-11-25T15:00:00Z', async () => {
      await andarRegua(base, { escritorio_id: ESC })
      const [p1] = await adm`select id, cartao_id, situacao from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      expect(p1).toMatchObject({ situacao: 'cartao' })
      ok(await baixa(c, 100_000, { confirmar_outro: 'Outro pagamento' }))
      expect((await cartaoDe(p1!.cartao_id)).status).toBe('pendente')
      const formal = await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' })
      expect(formal.status, mensagem(formal)).toBe(202)
      await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
      const espera = (await recebimentos(c)).find((r) => r.talvez_igual_a)!
      expect((await cartaoDe(p1!.cartao_id)).status).toBe('cancelado')
      // O aviso formal pedido antes da dúvida também não sai.
      expect((await f(fernanda, 'aprovacao.decidir', { cartao_id: formal.corpo.cartao_id, decisao: 'aprovado' })).status).toBe(422)
      for (const [n, e] of [
        ['suspensao.aplicar', { medida: 'aviso_formal' }],
        ['suspensao.aplicar', { medida: 'pausa_parcial' }],
        ['cobranca.segunda_via', { pagar_em: '2026-11-30' }],
        ['cobranca.propor_acordo', { parcelas: 2, primeiro_vencimento: '2026-12-10' }],
        ['cobranca.baixar_perda', { motivo: 'Não paga' }],
      ] as const) recusada(await f(fernanda, n, { cobranca_id: c.id, ...e }), 'esperando resposta')
      expect(await andarRegua(base, { escritorio_id: ESC })).toBeDefined()
      expect(await adm`select 1 from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} and situacao = 'cartao'`).toHaveLength(0)
      ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: espera.id, resposta: 'outro' }))
      expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
      })
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
  })
  it('6. encerrar pede outra pessoa, e refazer o contrato por menos é desconto; o aditivo antigo também soma', async () => {
    await comOutraGestora(async () => {
      const k = await um(adm`select k.id, k.cliente_id, (select sum(valor) from item_contrato i where i.escritorio_id = k.escritorio_id and i.contrato_id = k.id and i.vigente_ate is null) as mensal, (select sum(valor) from item_contrato i where i.escritorio_id = k.escritorio_id and i.contrato_id = k.id and i.vigente_ate is null and i.servico not in ('bpo_financeiro', 'emissao_nfse')) as contabil from contrato_honorarios k where k.escritorio_id = ${ESC} and k.situacao = 'ativo' and k.cliente_id = 'c3'`)
      const mensal = Math.round(Number(k.mensal) * 100)
      const centavosDoContabil = Math.round(Number(k.contabil) * 100)
      // O contrato antigo tinha o 13º em dezembro, e o novo não tem: um doze avos dele também é desconto.
      const comDecimo = mensal + Math.round(centavosDoContabil / 12)
      const pedido = await f(fabia, 'contrato.encerrar', { contrato_id: k.id, vigente_ate: '2027-01', motivo: 'Refazer' })
      expect(pedido.status).toBe(202)
      expect((await cartaoDe(pedido.corpo.cartao_id)).pode_aprovar).not.toContain('u-fabia')
      ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: pedido.corpo.cartao_id, decisao: 'aprovado' }))
      const novo = (valor_centavos: number) => ({ cliente_id: 'c3', vigente_de: '2027-01', dia_vencimento: 10, meio_pagamento: 'boleto', indice: 'IPCA', data_base: 1, politica_13o: 'nenhum', itens: [{ servico: 'contabil', descricao: 'Contabilidade', valor_centavos, tipo_cobranca: 'fixo' }] })
      const metade = await f(fabia, 'contrato.criar', novo(Math.round(mensal / 2)))
      expect(metade.status, mensagem(metade)).toBe(202)
      expect(await cartaoDe(metade.corpo.cartao_id)).toMatchObject({ pode_aprovar: ['u1'], resumo_humano: expect.stringContaining('a menos que o anterior') })
      const feito = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: metade.corpo.cartao_id, decisao: 'aprovado' })).executado
      expect((await um(adm`select extras from contrato_honorarios where escritorio_id = ${ESC} and id = ${feito.id}`)).extras.concessao).toMatchObject({ base_centavos: comDecimo, desconto_centavos: comDecimo - Math.round(mensal / 2) })
      // O desconto do contrato novo conta para o aditivo seguinte.
      ok(await f(fabia, 'contrato.registrar_assinatura', { contrato_id: feito.id, assinatura_ref: 'c.pdf' }))
      const [item] = await adm`select id, valor from item_contrato where escritorio_id = ${ESC} and contrato_id = ${feito.id}`
      const ad = ok(await f(fabia, 'contrato.aditar', { contrato_id: feito.id, tipo: 'desconto', vigente_de: '2027-02', resumo: 'Mais um pouco', alterar: [{ item_id: item!.id, valor_centavos: Math.round(Number(item!.valor) * 100) - 100 }] }))
      const env = await f(fabia, 'contrato.enviar_aditivo', { aditivo_id: ad.id })
      expect((await cartaoDe(env.corpo.cartao_id)).pode_aprovar).toEqual(['u1'])
    })
  })
  it('6. contrato novo pelo mesmo valor não pede ninguém; aditivo antigo, sem o desconto anotado, entra na soma pelo que mudou', async () => {
    await comOutraGestora(async () => {
      const [k] = await adm`select k.id, k.cliente_id from contrato_honorarios k where k.escritorio_id = ${ESC} and k.situacao = 'ativo' and k.cliente_id = 'c9'`
      const [item] = await adm`select id, valor from item_contrato where escritorio_id = ${ESC} and contrato_id = ${k!.id} and vigente_ate is null order by id limit 1`
      const v = Math.round(Number(item!.valor) * 100)
      const enviar = async (vigente_de: string) => {
        const a = ok(await f(fabia, 'contrato.aditar', { contrato_id: k!.id, tipo: 'desconto', vigente_de, resumo: 'Pequeno', alterar: [{ item_id: item!.id, valor_centavos: v - 100 }] }))
        const r = await f(fabia, 'contrato.enviar_aditivo', { aditivo_id: a.id })
        return [...(await cartaoDe(r.corpo.cartao_id)).pode_aprovar].sort()
      }
      expect(await enviar('2027-03')).toEqual(['u-ges3', 'u1'])
      for (let i = 0; i < 3; i++) await adm`insert into aditivo (escritorio_id, id, contrato_id, tipo, situacao, vigente_de, resumo, diff, versao_para, comunicado_em) values (${ESC}, ${`ad-velho-${i}`}, ${k!.id}, 'desconto', 'vigente', '2026-10', 'Antigo', ${adm.json([{ campo: 'Item', de: v / 100, para: (v / 100) * 0.9 }])}, ${10 + i}, '2026-09-20T12:00:00Z')`
      expect(await enviar('2027-04')).toEqual(['u1'])
    })
  })
  it('7. o provedor criou dois boletos: o pago vale, o outro é cancelado lá, e a gestão sabe', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 77_700 })
    const [meu] = asaas.vivas(c.chave)
    const outro = { ...meu!, id: 'pay_777000000001' }
    asaas.cobrancas.set(outro.id, outro)
    asaas.semCancelar = true
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { externo: outro.id }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
    const [e] = await emissoes(c.id)
    expect(e).toMatchObject({ situacao: 'paga', id_externo: outro.id, extras: { sobrando: [meu!.id] } })
    expect(await avisosComo(`fin-dois-pagos-${e!.id}`)).toHaveLength(1)
    await expect(cancelarSobras(base, { escritorio_id: ESC, emissao_id: e!.id })).rejects.toThrow()
    expect(await avisosComo(`fin-dois-boletos-${e!.id}-%`)).toHaveLength(1)
    asaas.semCancelar = false
    await cancelarSobras(base, { escritorio_id: ESC, emissao_id: e!.id })
    expect(asaas.vivas(c.chave).map((x) => x.id)).toEqual([outro.id])
    expect((await emissoes(c.id))[0]!.extras?.sobrando).toBeUndefined()
  })
  it('7. criada depois dos 90 segundos, com a via já encerrada: o aviso de criação a encontra e cancela', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 77_800, emitir: false })
    asaas.falhas.push('criar_tarde')
    await rodarEmissao(c.id)
    await comCartao(fabia, 'cobranca.cancelar', { cobranca_id: c.id, motivo: 'Desistiu' })
    await maisTarde(c.id)
    for (let i = 0; i < 3 && (await emissoes(c.id))[0]!.situacao !== 'cancelada'; i++) {
      await adm`update emissao_cobranca set cancelar_desde = now() - interval '4 hours' where escritorio_id = ${ESC} and cobranca_id = ${c.id} and cancelar_desde is not null`
      await maisTarde(c.id)
    }
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'cancelada', id_externo: null })
    asaas.criarTarde()
    expect(asaas.vivas(c.chave)).toHaveLength(1)
    await aviso(asaas.evento('PAYMENT_CREATED', c.chave))
    await cancelarSobras(base, { escritorio_id: ESC, emissao_id: c.emissao })
    expect(asaas.vivas(c.chave)).toHaveLength(0)
  })
  it('7. o aviso de criação do boleto que já conhecemos não muda nada', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 77_900 })
    await aviso(asaas.evento('PAYMENT_CREATED', c.chave))
    expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'emitida' })
    expect(asaas.vivas(c.chave)).toHaveLength(1)
  })
  it('8. dita do provedor, e ele não avisa: três dias úteis depois a gestão sabe, uma vez; até lá nada é cobrado', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 88_100, vencimento: '2026-11-23' })
    ok(await baixa(c, 87_901, { entrou_por: 'provedor' }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga_parcial' })
    recusada(await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' }), 'só a tarifa')
    const [r] = await recebimentos(c)
    await adm`update recebimento set criado_em = '2026-11-23T15:00:00Z' where escritorio_id = ${ESC} and id = ${r!.id}`
    await em('2026-11-25T15:00:00Z', async () => void (await cobrarAvisos(base, { escritorio_id: ESC })))
    expect(await avisosComo(`fin-sem-aviso-${r!.id}`)).toHaveLength(0)
    for (const d of ['2026-11-26', '2026-11-27']) await em(`${d}T15:00:00Z`, async () => void (await cobrarAvisos(base, { escritorio_id: ESC })))
    expect(await avisosComo(`fin-sem-aviso-${r!.id}`)).toHaveLength(1)
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-16' }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 881 })
  })
  it('9. dita do provedor e avisada mais de dez dias depois: junta, e pede para conferir', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 88_200 })
    ok(await baixa(c, 88_200, { entrou_por: 'provedor', pago_em: '2026-11-03' }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const [r, ...mais] = await recebimentos(c)
    expect(mais).toHaveLength(0)
    expect((await avisosComo(`fin-datas-${r!.id}`))[0]!.corpo).toContain('23/11')
  })
  it('10. um repasse de vários boletos se liga a todos de uma vez, se o líquido fecha', async () => {
    const cs = []
    for (let i = 0; i < 3; i++) cs.push(await cobrar({ cliente_id: 'c4', valor: 10_000 + i }))
    for (const c of cs) await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-18' }))
    const ids = (await Promise.all(cs.map(recebimentos))).map(([r]) => r!.id as string)
    const antes = await caixaDe()
    const l = await importar('Q10', '20261119', (30_003 - 3 * 199) / 100, 'TED ASAAS')
    expect(l.divergencia).toContain('repasse do provedor')
    recusada(await conciliar(l, cs[0]!), 'repasse')
    const ligar = (recebimento_ids: string[]) => f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: { tipo: 'repasse', recebimento_ids } })
    recusada(await ligar(ids.slice(1)), 'soma')
    ok(await ligar(ids))
    expect(await caixaDe()).toBe(antes)
    for (const id of ids) expect(await recebimento(id)).toMatchObject({ lancamento_id: l.id, situacao: 'confirmado' })
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: l.id, motivo: 'Repasse errado' })
    for (const id of ids) expect(await recebimento(id)).toMatchObject({ lancamento_id: null, situacao: 'confirmado' })
    expect(await caixaDe()).toBe(antes)
  })
  it('11. o crédito de um cliente não paga a cobrança de outro', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 45_600 })
    ok(await baixa(c, 45_600))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const credito = (await recebimentos(c)).find((r) => r.situacao === 'nao_localizado')!
    const alheia = await cobrar({ cliente_id: 'c2', valor: 45_600 })
    recusada(await f(fabia, 'recebimento.vincular', { recebimento_id: credito.id, cobranca_id: alheia.id }), 'não se paga a cobrança de um com o crédito de outro')
  })
  it('12. conexão desligada continua ouvindo a devolução', async () => {
    const c = await cobrar({ cliente_id: 'c4', valor: 45_700 })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    await adm`update conexao_cobranca set situacao = 'desligada' where escritorio_id = ${ESC} and id = ${conexao.id}`
    try {
      await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
      expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
      expect(await webhook(asaas.evento('PAYMENT_REFUNDED', c.chave), { segredo: 'outro' })).toBe(401)
    } finally {
      await adm`update conexao_cobranca set situacao = 'ativa' where escritorio_id = ${ESC} and id = ${conexao.id}`
    }
  })
  it('13. resposta errada na conciliação se desfaz, com outra pessoa: o que ela criou sai, e a origem de antes volta', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 133_300 })
    const antes = await caixaDe()
    ok(await baixa(c, 133_300, { entrou_por: 'provedor' }))
    const l = await importar('Q13', '20261117', 1333, 'TED PADARIA PAO QUENTE')
    ok(await conciliar(l, c, { mesmo_dinheiro: true }))
    const pedido = await f(fabia, 'conciliacao.desfazer', { lancamento_id: l.id, motivo: 'Eram dois pagamentos' })
    expect(pedido.status, mensagem(pedido)).toBe(202)
    expect((await cartaoDe(pedido.corpo.cartao_id)).pode_aprovar).not.toContain('u-fabia')
    ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: pedido.corpo.cartao_id, decisao: 'aprovado' }))
    expect((await recebimentos(c))[0]).toMatchObject({ entrou_por: 'provedor', lancamento_id: null, situacao: 'confirmado' })
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    expect((await caixaDe()) - antes).toBe(266_600)
    // E o contrário: o crédito criado por engano some do caixa quando se desfaz.
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: l.id, motivo: 'Era um só' })
    expect((await caixaDe()) - antes).toBe(133_300)
    // A baixa que nasceu da conciliação também sai, e a cobrança volta a ficar em aberto.
    const d = await cobrar({ cliente_id: 'c2', valor: 133_400 })
    const m = await importar('Q13b', '20261118', 1334, 'PIX PADARIA PAO QUENTE')
    ok(await conciliar(m, d))
    expect(await cobranca(d.id)).toMatchObject({ situacao: 'paga' })
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: m.id, motivo: 'Cobrança errada' })
    expect(await cobranca(d.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect((await caixaDe()) - antes).toBe(133_300)
  })
  it('13. conta paga e transferência também se desfazem', async () => {
    const conta = ok(await f(fernanda, 'conta_pagar.capturar', { fornecedor: 'Luz SA', valor_centavos: 12_300, vencimento: '2026-11-20', competencia: '2026-11', categoria: 'Ocupação' })).id as string
    await adm`update conta_pagar set situacao = 'aprovada' where escritorio_id = ${ESC} and id = ${conta}`
    const l = await importar('Q13c', '20261120', -123, 'LUZ SA')
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: l.id, vinculo: { tipo: 'conta_pagar', id: conta } }))
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: l.id, motivo: 'Outra conta' })
    expect(await um(adm`select situacao, pago_em, lancamento_id from conta_pagar where escritorio_id = ${ESC} and id = ${conta}`)).toEqual({ situacao: 'aprovada', pago_em: null, lancamento_id: null })
    expect(await um(adm`select situacao, vinculo from lancamento where escritorio_id = ${ESC} and id = ${l.id}`)).toEqual({ situacao: 'nao_conciliado', vinculo: null })
  })
  it('14. crédito em aberto segura a cobrança: régua, aviso formal e 2ª via esperam uma pessoa abater ou devolver', async () => {
    const regua = (await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)).regua
    await zerarCreditos()
    await adm`update politica_financeira set regua = ${adm.json([{ id: 'q14', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Aviso', quem: 'automatico', ativo: true }])} where escritorio_id = ${ESC}`
    try {
      // Um crédito nascido de outra cobrança do cliente: paga pelo boleto, e de novo por TED.
      const paga = await cobrar({ cliente_id: 'c4', valor: 20_100 })
      await aviso(asaas.evento('PAYMENT_RECEIVED', paga.chave))
      ok(await conciliar(await importar('Q14', '20261120', 201, 'CREDITO EM CONTA'), paga, { mesmo_dinheiro: false }))
      expect(await saldo('c4')).toBe(20_100)
      // O de outro cliente não segura ninguém.
      const [c, livre] = [await cobrar({ cliente_id: 'c4', valor: 61_100, vencimento: '2026-11-23' }), await cobrar({ cliente_id: 'c2', valor: 61_200, vencimento: '2026-11-23' })]
      const passos = (id: string) => adm`select situacao, cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${id}`
      await andarRegua(base, { escritorio_id: ESC })
      await andarRegua(base, { escritorio_id: ESC })
      expect(await passos(c.id)).toHaveLength(0)
      expect(await passos(livre.id)).toHaveLength(1)
      const avisos = await adm`select corpo from notificacao where escritorio_id = ${ESC} and id = ${`fin-regua-credito-${c.id}`}`
      expect(avisos).toHaveLength(1)
      expect(avisos[0]!.corpo).toMatch(/201,00 de crédito.*611,00 em aberto/)
      const cobrancas = [['suspensao.aplicar', { cobranca_id: c.id, medida: 'aviso_formal' }], ['cobranca.segunda_via', { cobranca_id: c.id, pagar_em: '2026-11-30' }]] as const
      await em('2026-11-25T15:00:00Z', async () => {
        for (const [nome, e] of cobrancas) {
          const r = await f(fernanda, nome, e)
          expect(r.status, nome).toBe(422)
          expect(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo)).toContain('de crédito no escritório')
        }
      })
      const todos = ok(await f(fabia, 'credito_cliente.listar', { cliente_id: 'c4' }))
      ok(await f(fabia, 'recebimento.vincular', { recebimento_id: todos.itens[0].recebimentos[0].id, cobranca_id: c.id }))
      // Abatido, o que falta se cobra.
      const d = await cobrar({ cliente_id: 'c4', valor: 61_300, vencimento: '2026-11-23' })
      await andarRegua(base, { escritorio_id: ESC })
      expect(await passos(c.id)).toHaveLength(1)
      const [p] = await passos(d.id)
      expect(p).toMatchObject({ situacao: 'cartao' })
      // E o lembrete já pedido não sai se um crédito aparece antes da decisão.
      ok(await conciliar(await importar('Q14b', '20261121', 33, 'CREDITO EM CONTA'), paga, { mesmo_dinheiro: false }))
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: p!.cartao_id, decisao: 'aprovado' })).status).toBe(422)
      // Dois clientes com crédito, para a leitura em páginas.
      const outra = await cobrar({ cliente_id: 'c2', valor: 20_200 })
      await aviso(asaas.evento('PAYMENT_RECEIVED', outra.chave))
      ok(await conciliar(await importar('Q14c', '20261120', 202, 'CREDITO EM CONTA'), outra, { mesmo_dinheiro: false }))
    } finally {
      await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
    }
    const todos = ok(await f(fabia, 'credito_cliente.listar', { limite: 1 }))
    expect(todos.itens).toHaveLength(1)
    expect(ok(await f(fabia, 'credito_cliente.listar', { limite: 1, cursor: todos.proximo })).itens[0].cliente_id).not.toBe(todos.itens[0].cliente_id)
  })
  it('estorno pelo provedor com outro pagamento no lugar: a TED a mais assume, e a cobrança não reabre', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 99_900 })
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave))
    const l = await importar('Q99', '20261120', 999, 'TED PADARIA PAO QUENTE')
    ok(await conciliar(l, c))
    const antes = await caixaDe()
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 999 })
    expect((await caixaDe()) - antes).toBe(-99_900)
    expect((await recebimentos(c)).find((r) => r.lancamento_id)).toMatchObject({ situacao: 'confirmado', cobranca_id: c.id })
  })

  // Achados pelo teste por modelo (`financeiro-modelo.test.ts`), aqui com nome e em ordem fixa.
  it('modelo: a devolução chega sem o pagamento ter chegado; a baixa dita do provedor cai com ela', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 171_100 })
    const antes = await caixaDe()
    ok(await baixa(c, 171_100, { entrou_por: 'provedor' }))
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-16' }))
    expect((await caixaDe()) - antes).toBe(0)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    // O pagamento atrasado não a paga de novo.
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-16' }))
    expect((await caixaDe()) - antes).toBe(0)
  })
  it('modelo: a mesma devolução, com a baixa dita por fora: nada se desfaz sozinho, e a gestão é avisada', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 171_200 })
    ok(await baixa(c, 171_200, { entrou_por: 'fora' }))
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-16' }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
    const [n] = await avisosComo(`fin-estorno-solto-${c.emissao}`)
    expect(n!.corpo).toContain('estorne a baixa também')
  })
  it('modelo: o repasse sem nome, menor só pela tarifa que a baixa ainda não tem, pergunta antes de virar crédito', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 171_300 })
    const antes = await caixaDe()
    ok(await baixa(c, 171_300, { entrou_por: 'provedor' }))
    const l = await importar('M1', '20261117', 1711.01, 'CREDITO EM CONTA')
    recusada(await conciliar(l, c), 'mesmo_dinheiro')
    ok(await conciliar(l, c, { mesmo_dinheiro: true }))
    expect((await caixaDe()) - antes).toBe(171_300)
    // Muito menor não é tarifa: é outro dinheiro, e vira crédito.
    const d = await cobrar({ cliente_id: 'c2', valor: 171_400 })
    ok(await baixa(d, 171_400, { entrou_por: 'provedor' }))
    ok(await conciliar(await importar('M2', '20261117', 1500, 'CREDITO EM CONTA'), d))
    expect((await recebimentos(d)).find((r) => r.situacao === 'nao_localizado')).toMatchObject({ valor: 1500 })
  })
  it('modelo: o crédito que já abateu outra cobrança ainda é achado pelo aviso do boleto de onde veio', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 271_500 })
    const outra = await cobrar({ cliente_id: 'c2', valor: 300_000 })
    ok(await baixa(c, 271_500, { entrou_por: 'fora' }))
    ok(await conciliar(await importar('M3', '20261117', 2713.01, 'CREDITO EM CONTA'), c))
    const credito = (await recebimentos(c)).find((r) => r.situacao === 'nao_localizado')!
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: credito.id, cobranca_id: outra.id }))
    const antes = await caixaDe()
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-16' }))
    expect((await caixaDe()) - antes).toBe(0)
    const espera = (await recebimentos(c)).find((r) => r.talvez_igual_a)!
    expect(espera.talvez_igual_a).toBe(credito.id)
    ok(await f(fabia, 'recebimento.resolver_duvida', { recebimento_id: espera.id, resposta: 'mesmo' }))
    // Só a tarifa que faltava: o dinheiro é um só, e continua pagando a outra.
    expect((await caixaDe()) - antes).toBe(199)
    expect(await cobranca(outra.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 2715 })
  })
  it('modelo: o repasse segue a data do provedor, mesmo quando a baixa manual que ele confirmou tem outra', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 471_700 })
    ok(await baixa(c, 471_700, { entrou_por: 'provedor', pago_em: '2026-11-20' }))
    await aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-13' }))
    const antes = await caixaDe()
    const l = await importar('M5', '20261114', 4715.01, 'TED ASAAS GESTAO FINANCEIRA')
    expect(l).toMatchObject({ situacao: 'sugerido', vinculo: { tipo: 'cobranca', id: c.id } })
    ok(await conciliar(l, c))
    expect(await caixaDe()).toBe(antes)
    expect((await recebimentos(c)).map((r) => r.lancamento_id)).toEqual([l.id])
  })
  it('modelo: devolvida a sobra, e depois o resto, o caixa volta ao que era, sem descontar a sobra duas vezes', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 571_800 })
    const antes = await caixaDe()
    ok(await baixa(c, 600_000, { entrou_por: 'fora' }))
    const [ted] = await recebimentos(c)
    const { id } = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: ted!.id }))
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: id, motivo: 'Sobra devolvida' })
    expect((await caixaDe()) - antes).toBe(571_800)
    await comCartao(fabia, 'recebimento.estornar', { recebimento_id: ted!.id, motivo: 'Resto devolvido' })
    expect((await caixaDe()) - antes).toBe(0)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
  })
  it('modelo: o repasse maior que o que falta na cobrança não vira sobra do cliente', async () => {
    const c = await cobrar({ cliente_id: 'c2', valor: 371_600 })
    ok(await baixa(c, 100_300, { entrou_por: 'fora' }))
    const antes = await caixaDe()
    recusada(await conciliar(await importar('M4', '20261117', 3714.01, 'TED ASAAS GESTAO FINANCEIRA'), c), 'repasse do provedor')
    expect(await caixaDe()).toBe(antes)
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 1003 })
  })
})

describe('quinta leitura: um cenário por item', () => {
  const HOJE = '2026-11-23T15:00:00Z'
  let relogio = HOJE
  const dia = (d: string) => {
    relogio = `${d}T15:00:00Z`
    definirRelogio(() => new Date(relogio))
  }
  afterEach(() => definirRelogio(() => new Date(HOJE)))
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
  const recusada = (r: Chamada, ...trechos: string[]) => {
    expect(r.status, mensagem(r)).toBe(422)
    for (const t of trechos) expect(mensagem(r)).toContain(t)
  }
  const resultado = async (m = '2026-11') => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r as Record<string, number>
  const caixaDe = async (m = '2026-11') => (await resultado(m)).recebido_centavos!
  /** Quanto o caixa de cada mês mudou desde aqui. */
  const marcar = async () => {
    const antes = [await caixaDe(), await caixaDe('2026-12')]
    return async () => [(await caixaDe()) - antes[0]!, (await caixaDe('2026-12')) - antes[1]!]
  }
  let n = 0
  /** Um cliente só deste cenário: o crédito e os valores parecidos não se misturam. */
  const cliente = async (nome = `Quinta ${String.fromCharCode(65 + (n % 26))}${n} Lavanderia`) => {
    const id = `cli-quinta-${++n}`
    const base = `77${String(n).padStart(6, '0')}0001`
    await adm`insert into cliente select (jsonb_populate_record(c, ${adm.json({ id, codigo: `QUI-${n}`, nome, documento: `${base}${digitosDoCnpj(base)}` })})).* from cliente c where escritorio_id = ${ESC} and id = 'c2'`
    return id
  }
  const baixa = (c: { id: string }, valor_centavos: number, mais: Record<string, unknown> = {}) => f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos, pago_em: '2026-11-18', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', ...mais })
  const importar = async (id: string, d: string, v: number, memo: string) => {
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${d}<TRNAMT>${(v / 100).toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>` }))
    return (await um(adm`select id from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)).id as string
  }
  const conciliar = (l: string, c: { id: string }, mais: Record<string, unknown> = {}) => f(fabia, 'conciliacao.confirmar', { lancamento_id: l, vinculo: { tipo: 'cobranca', id: c.id }, ...mais })
  const doLancamento = (l: string) => um(adm`select * from recebimento where escritorio_id = ${ESC} and lancamento_id = ${l} and arquivado_em is null`)
  const estornar = async (id: string) => ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: (await f(fabia, 'recebimento.estornar', { recebimento_id: id, motivo: 'Devolvido ao cliente' })).corpo.cartao_id, decisao: 'aprovado' }))
  const pendente = (c: { id: string }) => um(adm`select * from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${c.id} and talvez_igual_a is not null and arquivado_em is null`)
  const responder = (id: string, resposta: 'mesmo' | 'outro') => f(fabia, 'recebimento.resolver_duvida', { recebimento_id: id, resposta })
  const saldo = async (cliente_id: string) => (ok(await f(fabia, 'credito_cliente.listar', { cliente_id })).itens[0]?.credito_centavos ?? 0) as number
  const avisos = (id: string) => adm`select titulo, corpo from notificacao where escritorio_id = ${ESC} and id like ${id}`
  const pago = (c: { chave: string }, pago_em: string, o: Record<string, unknown> = {}) => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em, id: `evt_quinta_${++n}`, ...o }))

  it('1. TED pagou a cobrança; o repasse sem nome virou crédito e voltou; o aviso do boleto pergunta, e não vira crédito outra vez', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const tarifas = (await resultado()).tarifas_centavos!
    ok(await baixa(c, 100_000))
    const l = await importar('Q1A', '20261120', 99_801, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    await estornar((await doLancamento(l)).id)
    expect(await mudou()).toEqual([100_000, 0])
    await pago(c, '2026-11-20')
    const r = await pendente(c)
    expect((await avisos(`fin-duvida-${r.id}`))[0]).toMatchObject({ titulo: 'É o pagamento que já foi devolvido?', corpo: expect.stringContaining('R$ 998,01') })
    expect([await saldo(k), ...(await mudou())]).toEqual([0, 100_000, 0])
    ok(await responder(r.id, 'mesmo'))
    // Entraram 1.000 + 1.000 e voltaram 998,01: a diferença é a tarifa do provedor, não crédito.
    expect([await saldo(k), ...(await mudou())]).toEqual([0, 100_199, 0])
    expect((await resultado()).tarifas_centavos! - tarifas).toBe(199)
    expect(await doLancamento(l)).toMatchObject({ situacao: 'estornado', valor: 1000, valor_estornado: 998.01, tarifa: 1.99, id_externo: expect.stringContaining('asaas:') })
  })
  it('1. o repasse sem nome pagou a cobrança e voltou; o aviso não a paga de novo sem perguntar', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    const l = await importar('Q1B', '20261120', 99_801, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    await estornar((await doLancamento(l)).id)
    await pago(c, '2026-11-20')
    expect((await cobranca(c.id)).situacao).toBe('emitida')
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await mudou()).toEqual([199, 0])
  })
  it('1. a baixa dita do provedor e devolvida: "mesmo" deixa em aberto; "outro" paga', async () => {
    for (const [resposta, situacao, caixa] of [['mesmo', 'emitida', 0], ['outro', 'paga', 100_000]] as const) {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      const mudou = await marcar()
      await estornar(ok(await baixa(c, 100_000, { entrou_por: 'provedor' })).id)
      await pago(c, '2026-11-20')
      expect((await cobranca(c.id)).situacao).toBe('emitida')
      ok(await responder((await pendente(c)).id, resposta))
      expect((await cobranca(c.id)).situacao).toBe(situacao)
      expect(await mudou()).toEqual([caixa, 0])
    }
  })
  it('1. duas que podem ser: "não é esta" passa a pergunta para a que já foi devolvida', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    ok(await conciliar(await importar('Q1C', '20261118', 100_000, 'CREDITO EM CONTA'), c, { mesmo_dinheiro: false }))
    const l = await importar('Q1D', '20261120', 99_801, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    await estornar((await doLancamento(l)).id)
    await pago(c, '2026-11-20')
    const r = await pendente(c)
    const devolvido = (await doLancamento(l)).id
    expect(r.talvez_igual_a).not.toBe(devolvido)
    ok(await responder(r.id, 'outro'))
    expect(await avisos(`fin-duvida-${r.id}-%`)).toMatchObject([{ titulo: 'É o pagamento que já foi devolvido?', corpo: expect.stringContaining('998,01') }])
    expect((await pendente(c)).talvez_igual_a).toBe(devolvido)
    ok(await responder(r.id, 'mesmo'))
    expect([await saldo(k), ...(await mudou())]).toEqual([0, 100_199, 0])
  })
  it('1. dois créditos sem nome, e a resposta "não é esta" sobre o primeiro: a pergunta passa para o segundo, que está de pé', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    ok(await conciliar(await importar('Q1E', '20261120', 99_801, 'CREDITO EM CONTA'), c, { mesmo_dinheiro: false }))
    const l = await importar('Q1F', '20261123', 99_801, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    await pago(c, '2026-11-20')
    const r = await pendente(c)
    const [certa, errada] = [(await doLancamento(l)).id, r.talvez_igual_a]
    if (errada === certa) throw new Error('o cenário pede que a primeira pergunta seja sobre a outra')
    ok(await responder(r.id, 'outro'))
    expect((await pendente(c)).talvez_igual_a).toBe(certa)
    ok(await responder(r.id, 'mesmo'))
    expect([await saldo(k), ...(await mudou())]).toEqual([99_801, 199_801, 0])
  })
  it('1. devolvido menos do que o provedor avisou: o resto é crédito do cliente, e paga o que está em aberto', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    await estornar(ok(await baixa(c, 90_000, { entrou_por: 'provedor' })).id)
    await pago(c, '2026-11-20')
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 100 })
    expect(await mudou()).toEqual([10_000, 0])
  })

  it('2. recebido em dinheiro no painel, desfeito, e o boleto pago: conta uma vez, e ninguém é cobrado', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    await pago(c, '2026-11-16', { em_dinheiro: true })
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga' })
    await aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', c.chave, { pago_em: '2026-11-16' }))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    // O mesmo boleto volta a valer: a régua e a 2ª via sabem dele.
    expect((await emissoes(c.id)).map((e) => e.situacao)).toEqual(['emitida'])
    expect(await mudou()).toEqual([0, 0])
    await pago(c, '2026-11-20')
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await mudou()).toEqual([100_000, 0])
  })
  it('2. desfeito sem pagamento registrado: nada se guarda, e o pagamento seguinte entra', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    await aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', c.chave))
    expect(await adm`select 1 from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${c.id}`).toHaveLength(0)
    expect(await avisos(`fin-desfeito-${c.emissao}`)).toHaveLength(1)
    await pago(c, '2026-11-20')
    expect((await cobranca(c.id)).situacao).toBe('paga')
  })
  it('2. a baixa em dinheiro e a marca no painel são perguntadas; desfeita a marca, a baixa continua, sem o id', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    const b = ok(await baixa(c, 100_000, { meio: 'Dinheiro' })).id
    await pago(c, '2026-11-18', { em_dinheiro: true })
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await mudou()).toEqual([100_000, 0])
    await aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', c.chave))
    expect(await um(adm`select situacao, id_externo, entrou_por from recebimento where escritorio_id = ${ESC} and id = ${b}`)).toMatchObject({ situacao: 'confirmado', id_externo: null, entrou_por: 'fora' })
    expect((await cobranca(c.id)).situacao).toBe('paga')
    // A cobrança está paga, e o boleto voltou a valer no provedor: ele é cancelado lá.
    await rodarEmissao(c.id)
    expect(asaas.vivas(c.chave)).toHaveLength(0)
    expect((await avisos(`fin-desfeito-${b}`))[0]!.corpo).toContain('continua valendo')
  })
  it('2. pago que encontra o registro estornado avisa a gestão', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    await pago(c, '2026-11-16')
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-16' }))
    expect(await avisos('fin-pago-estornado-%')).not.toContainEqual(expect.objectContaining({ corpo: expect.stringContaining(c.numero) }))
    await pago(c, '2026-11-20')
    expect(await avisos('fin-pago-estornado-%')).toContainEqual(expect.objectContaining({ corpo: expect.stringContaining(c.numero) }))
  })

  it.each(['mesmo', 'outro'] as const)('3. estornado pelo provedor enquanto espera a resposta: trava o mês, e "%s" conta certo', async (resposta) => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    const b = ok(await baixa(c, 100_000, { entrou_por: 'provedor' })).id
    // A baixa antiga, sem dizer por onde entrou: é ela que deixa dúvida.
    await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${b}`
    await pago(c, '2026-11-20')
    dia('2026-12-02')
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-20' }))
    const r = await pendente(c)
    expect(r).toMatchObject({ situacao: 'estornado', talvez_igual_a: b })
    expect(await mudou()).toEqual([100_000, 0])
    recusada(await f(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Sem extrato' }), r.id)
    dia('2026-12-07')
    ok(await responder(r.id, resposta))
    expect(await mudou()).toEqual(resposta === 'mesmo' ? [100_000, -100_000] : [200_000, -100_000])
    expect((await cobranca(c.id)).situacao).toBe(resposta === 'mesmo' ? 'emitida' : 'paga')
    if (resposta === 'mesmo') {
      expect(await um(adm`select situacao, estornado_em::text, id_externo from recebimento where escritorio_id = ${ESC} and id = ${b}`)).toMatchObject({ situacao: 'estornado', estornado_em: '2026-12-02', id_externo: r.id_externo })
      expect((await emissoes(c.id))[0]).toMatchObject({ situacao: 'falhou', erro_codigo: 'ESTORNADA' })
    }
  })
  it('3. a baixa que cai com o estorno leva o crédito que tinha sobrado dela, e a cobrança que ele abateu reabre', async () => {
    const k = await cliente()
    const [c, outra] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 30_000 })]
    const mudou = await marcar()
    const b = ok(await baixa(c, 120_000, { entrou_por: 'provedor' })).id
    await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${b}`
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id, cobranca_id: outra.id }))
    await pago(c, '2026-11-20', { valor: 1200 })
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { valor: 1200 }))
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await cobranca(outra.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect([await saldo(k), ...(await mudou())]).toEqual([0, 0, 0])
  })

  it('3. ligada por engano ao extrato, estornada pelo provedor e depois desligada: a baixa pergunta se é o que voltou', async () => {
    const k = await cliente('Epsilon Quinta Transportes')
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = ok(await baixa(c, 100_000, { entrou_por: 'provedor' })).id
    const l = await importar('Q3C', '20261119', 100_000, 'TED EPSILON QUINTA TRANSPORTES')
    ok(await conciliar(l, c, { mesmo_dinheiro: true }))
    await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-18' }))
    const q = await f(fabia, 'conciliacao.desfazer', { lancamento_id: l, motivo: 'Era outro dinheiro' })
    ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: q.corpo.cartao_id, decisao: 'aprovado' }))
    const r = await pendente(c)
    expect(r).toMatchObject({ talvez_igual_a: b, situacao: 'estornado' })
    ok(await responder(r.id, 'mesmo'))
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'emitida', valor_pago: 0 })
    expect(await mudou()).toEqual([0, 0])
  })
  it('4. baixa em dinheiro e crédito sem nome do mesmo valor: pergunta, e o segundo pagamento conta', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 50_000 })
    const mudou = await marcar()
    ok(await baixa(c, 50_000, { meio: 'Dinheiro', pago_em: '2026-11-17' }))
    const l = await importar('Q4A', '20261118', 50_000, 'DEPOSITO EM CONTA')
    recusada(await conciliar(l, c), 'mesmo_dinheiro', 'Dinheiro')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    expect([await saldo(k), ...(await mudou())]).toEqual([50_000, 100_000, 0])
  })
  it('4. o mesmo valor em outros clientes: a pergunta lista as outras baixas e as cobranças em aberto', async () => {
    const [a, b, d] = [await cobrar({ cliente_id: await cliente('Alfa Quinta Comercial'), valor: 51_300 }), await cobrar({ cliente_id: await cliente('Beta Quinta Comercial'), valor: 51_300 }), await cobrar({ cliente_id: await cliente('Gama Quinta Comercial'), valor: 51_300 })]
    ok(await baixa(a, 51_300))
    ok(await baixa(b, 51_300))
    const l = await importar('Q4B', '20261118', 51_300, 'CREDITO EM CONTA')
    recusada(await conciliar(l, a), 'mesmo_dinheiro', 'Beta Quinta', 'Gama Quinta', d.numero)
    // Nenhuma baixa é de Gama: as dos outros aparecem, e só confirmado ela é paga.
    recusada(await conciliar(l, d), 'Alfa Quinta', 'Beta Quinta')
    ok(await conciliar(l, d, { mesmo_dinheiro: false }))
    expect((await cobranca(d.id)).situacao).toBe('paga')
  })
  it('5. o repasse somado segue o dia do provedor, e não o da baixa manual', async () => {
    const k = await cliente()
    const [a, b] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 50_000 })]
    const m = ok(await baixa(a, 100_000, { entrou_por: 'provedor', pago_em: '2026-11-20' })).id
    await pago(a, '2026-11-16')
    await pago(b, '2026-11-16')
    const l = await importar('Q5', '20261117', 149_602, 'TED ASAAS GESTAO FINANCEIRA')
    const outro = await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${b.id}`)
    ok(await f(fabia, 'conciliacao.confirmar', { lancamento_id: l, vinculo: { tipo: 'repasse', recebimento_ids: [m, outro.id] } }))
  })
  it('6. o aviso de crédito cita a baixa por fora do mesmo valor', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    ok(await baixa(c, 100_000))
    await pago(c, '2026-11-20')
    const r = await um(adm`select id from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${c.id}`)
    expect((await avisos(`fin-solto-${r.id}`))[0]!.corpo).toContain('Se ela era este boleto, estorne a baixa de 18/11')
  })
  it('7. o banco recusa estorno negativo ou zerado, e parte sem o recebimento de origem', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const { id } = ok(await baixa(c, 100_000))
    for (const v of [-1, 0]) await expect(adm`update recebimento set valor_estornado = ${v} where escritorio_id = ${ESC} and id = ${id}`).rejects.toMatchObject({ code: '23514' })
    await expect(adm`insert into recebimento (escritorio_id, id, parte_de, valor, pago_em, meio, pagador, origem, situacao) values (${ESC}, 'rc-orfao', 'rc-que-nao-existe', 1, '2026-11-20', 'TED', 'x', 'manual', 'nao_localizado')`).rejects.toThrow('parte_do_recebimento')
  })
})

describe('sexta leitura: um cenário por item', () => {
  const HOJE = '2026-11-23T15:00:00Z'
  let relogio = HOJE
  const dia = (d: string) => {
    relogio = `${d}T15:00:00Z`
    definirRelogio(() => new Date(relogio))
  }
  afterEach(() => definirRelogio(() => new Date(HOJE)))
  const mensagem = (r: Chamada) => String(r.corpo.erro?.mensagem ?? r.corpo.mensagem ?? JSON.stringify(r.corpo))
  const recusada = (r: Chamada, ...trechos: string[]) => {
    expect(r.status, mensagem(r)).toBe(422)
    for (const t of trechos) expect(mensagem(r)).toContain(t)
  }
  const resultado = async (m = '2026-11') => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r as Record<string, number>
  const marcar = async () => {
    const antes = (await resultado()).recebido_centavos!
    return async () => (await resultado()).recebido_centavos! - antes
  }
  let n = 0
  const cliente = async (nome = `Sexta ${String.fromCharCode(65 + (n % 26))}${n} Padaria`) => {
    const id = `cli-sexta-${++n}`
    const base = `78${String(n).padStart(6, '0')}0001`
    await adm`insert into cliente select (jsonb_populate_record(c, ${adm.json({ id, codigo: `SEX-${n}`, nome, documento: `${base}${digitosDoCnpj(base)}` })})).* from cliente c where escritorio_id = ${ESC} and id = 'c2'`
    return id
  }
  const baixa = async (c: { id: string }, valor_centavos: number, mais: Record<string, unknown> = {}) => ok(await f(fabia, 'recebimento.baixar', { cobranca_id: c.id, valor_centavos, pago_em: '2026-11-18', meio: 'TED', pagador: 'Cliente', comprovante: 'ted.pdf', entrou_por: 'fora', ...mais })).id as string
  const importar = async (id: string, d: string, v: number, memo: string) => {
    ok(await f(fabia, 'extrato.importar', { conta_id: 'bc-inter', ofx: `<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>${d}<TRNAMT>${(v / 100).toFixed(2)}<FITID>${id}<MEMO>${memo}</STMTTRN></BANKTRANLIST></OFX>` }))
    return (await um(adm`select id from lancamento where escritorio_id = ${ESC} and id_externo = ${id}`)).id as string
  }
  const conciliar = (l: string, c: { id: string }, mais: Record<string, unknown> = {}) => f(fabia, 'conciliacao.confirmar', { lancamento_id: l, vinculo: { tipo: 'cobranca', id: c.id }, ...mais })
  const estornar = async (id: string) => ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: (await f(fabia, 'recebimento.estornar', { recebimento_id: id, motivo: 'Devolvido ao cliente' })).corpo.cartao_id, decisao: 'aprovado' }))
  const pendente = (c: { id: string }) => um(adm`select * from recebimento where escritorio_id = ${ESC} and sugestao_cobranca_id = ${c.id} and talvez_igual_a is not null and arquivado_em is null`)
  const responder = (id: string, resposta: 'mesmo' | 'outro', quem = fabia) => f(quem, 'recebimento.resolver_duvida', { recebimento_id: id, resposta })
  const trocar = (id: string, resposta: 'mesmo' | 'outro', quem = fabia) => f(quem, 'recebimento.trocar_resposta', { recebimento_id: id, resposta, motivo: 'Resposta errada' })
  const recebimento = (id: string) => um(adm`select * from recebimento where escritorio_id = ${ESC} and id = ${id}`)
  const saldo = async (cliente_id: string) => (ok(await f(fabia, 'credito_cliente.listar', { cliente_id })).itens[0]?.credito_centavos ?? 0) as number
  const avisos = (id: string) => adm`select titulo, corpo from notificacao where escritorio_id = ${ESC} and id like ${id}`
  const AVISOS = {
    // Na ordem em que aconteceu no painel: marcaram, desmarcaram, e o boleto foi pago. A chegada é que troca.
    dinheiro: (c: { chave: string }, quando: string | null = '2026-11-23 09:00:00', valor?: number, pago_em = '2026-11-16') => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em, em_dinheiro: true, quando, id: `evt_sexta_${++n}`, ...(valor ? { valor: valor / 100 } : {}) })),
    boleto: (c: { chave: string }) => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}` })),
    desfeito: (c: { chave: string }, quando: string | null = '2026-11-23 09:30:00') => aviso(asaas.evento('PAYMENT_RECEIVED_IN_CASH_UNDONE', c.chave, { pago_em: '2026-11-16', quando, id: `evt_sexta_${++n}` })),
    devolvido: (c: { chave: string }) => aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}` })),
  }

  it.each([
    ['dinheiro', 'desfeito', 'boleto'], ['dinheiro', 'boleto', 'desfeito'], ['boleto', 'dinheiro', 'desfeito'], ['boleto', 'desfeito', 'dinheiro'],
    ['desfeito', 'dinheiro', 'boleto'], ['desfeito', 'boleto', 'dinheiro'], ['boleto', 'desfeito'],
  ] as (keyof typeof AVISOS)[][])('1. o boleto pago vale em qualquer ordem dos avisos: %s, %s, %s', async (...ordem) => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    for (const x of ordem.filter(Boolean)) await AVISOS[x](c)
    expect([await mudou(), await saldo(k)]).toEqual([100_000, 0])
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga', valor_pago: 1000 })
    expect(await um(adm`select entrou_por, tarifa, situacao, extras->'em_dinheiro' as marca from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id} and arquivado_em is null`)).toEqual({ entrou_por: 'provedor', tarifa: 1.99, situacao: 'confirmado', marca: null })
    expect(await emissoes(c.id)).toMatchObject([{ situacao: 'paga' }])
  })
  it('1. marcado em dinheiro, pago pelo boleto e devolvido, com a devolução antes do pagamento: nada fica', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    for (const x of ['dinheiro', 'devolvido', 'boleto', 'desfeito'] as const) await AVISOS[x](c)
    expect(await mudou()).toBe(0)
    expect((await cobranca(c.id)).situacao).toBe('emitida')
  })
  it.each([['outro', 200_000, 100_000], ['mesmo', 100_000, 0]] as const)('1. a marca juntada a uma baixa por fora, e o boleto pago: pergunta, e "%s" conta certo', async (resposta, caixa, credito) => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 100_000, { meio: 'Dinheiro' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    await AVISOS.boleto(c)
    const r = await pendente(c)
    expect(r).toMatchObject({ talvez_igual_a: b, entrou_por: 'provedor' })
    expect(await recebimento(b)).toMatchObject({ id_externo: null, entrou_por: 'fora', situacao: 'confirmado' })
    await AVISOS.desfeito(c)
    expect(await mudou()).toBe(100_000)
    ok(await responder(r.id, resposta))
    expect([await mudou(), await saldo(k)]).toEqual([caixa, credito])
  })

  it('2. o mês não fecha com dúvida de mês anterior, e a conferência a mostra', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    await baixa(c, 100_000, { entrou_por: 'fora', meio: 'Dinheiro' })
    await AVISOS.dinheiro(c)
    const r = await pendente(c)
    dia('2027-01-05')
    // O escritório novo, que nunca abriu novembro.
    const era = await adm`select id, competencia from fechamento_financeiro where escritorio_id = ${ESC} and competencia < '2026-12' and situacao <> 'fechado'`
    for (const x of era) await adm`update fechamento_financeiro set competencia = ${`30${x.competencia.slice(2)}`} where escritorio_id = ${ESC} and id = ${x.id}`
    recusada(await f(fernanda, 'fechamento.fechar', { competencia: '2026-12' }), 'até 2026-12', 'Responda')
    for (const x of era) await adm`update fechamento_financeiro set competencia = ${x.competencia} where escritorio_id = ${ESC} and id = ${x.id}`
    expect(ok(await f(fabia, 'fechamento.conferir', { competencia: '2026-12' })).a_confirmar.map((x: { recebimento_id: string }) => x.recebimento_id)).toContain(r.id)
    ok(await responder(r.id, 'mesmo'))
  })
  it('2. a resposta que mudaria um mês fechado é recusada', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    await baixa(c, 100_000, { entrou_por: 'provedor', pago_em: '2026-11-10' })
    const r = await (async () => {
      await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and cobranca_id = ${c.id}`
      await AVISOS.boleto(c)
      await AVISOS.devolvido(c)
      return pendente(c)
    })()
    // Um mês fechado sem passar pela conferência (o banco antigo): a resposta ainda assim não mexe nele.
    await adm`update recebimento set estornado_em = '2025-01-15' where escritorio_id = ${ESC} and id = ${r.id}`
    await adm`insert into fechamento_financeiro (escritorio_id, id, competencia, situacao) values (${ESC}, 'ff-2025', '2025-01', 'fechado')`
    for (const x of ['mesmo', 'outro'] as const) recusada(await responder(r.id, x), 'mês já fechado')
    await adm`update fechamento_financeiro set situacao = 'reaberto', motivo_reabertura = 'Teste' where escritorio_id = ${ESC} and id = 'ff-2025'`
    ok(await responder(r.id, 'mesmo'))
    await adm`update fechamento_financeiro set situacao = 'fechado' where escritorio_id = ${ESC} and id = 'ff-2025'`
  })

  it.each([['em aberto', false], ['já paga', true]] as const)('3. linha sem nome ligada à cobrança %s de outro cliente: pergunta antes de contar duas vezes', async (_, paga) => {
    const [kx, ky] = [await cliente(), await cliente(`Ypsilon ${paga ? 'Dois' : 'Um'} Tecidos`)]
    const v = paga ? 55_700 : 55_500
    const [x, y] = [await cobrar({ cliente_id: kx, valor: v }), await cobrar({ cliente_id: ky, valor: v })]
    if (paga) await AVISOS.boleto(x)
    const mudou = await marcar()
    await baixa(y, v)
    const l = await importar(`S3${paga}`, '20261118', v, 'CREDITO EM CONTA')
    recusada(await conciliar(l, x), 'Ypsilon', 'mesmo_dinheiro')
    expect([await mudou(), await saldo(kx)]).toEqual([v, 0])
    ok(await conciliar(l, y, { mesmo_dinheiro: true }))
    expect(await mudou()).toBe(v)
  })
  it('3. confirmado que é outro dinheiro, a linha paga a cobrança escolhida', async () => {
    const [x, y] = [await cobrar({ cliente_id: await cliente(), valor: 55_900 }), await cobrar({ cliente_id: await cliente(), valor: 55_900 })]
    const mudou = await marcar()
    await baixa(y, 55_900)
    ok(await conciliar(await importar('S3C', '20261118', 55_900, 'CREDITO EM CONTA'), x, { mesmo_dinheiro: false }))
    expect((await cobranca(x.id)).situacao).toBe('paga')
    expect(await mudou()).toBe(111_800)
  })

  it('4. "mesmo" errado: trocada a resposta, contam os dois, e o repasse verdadeiro se concilia', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    await baixa(c, 100_000)
    const l = await importar('S4A', '20261118', 99_801, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    const devolvido = (await um(adm`select id from recebimento where escritorio_id = ${ESC} and lancamento_id = ${l}`)).id
    await estornar(devolvido)
    await AVISOS.boleto(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect([await mudou(), await saldo(k)]).toEqual([100_199, 0])
    const semSetor = await trocar(devolvido, 'outro', joao)
    expect(semSetor.corpo.codigo ?? semSetor.corpo.erro?.codigo).toBe('SEM_SETOR')
    recusada(await trocar(devolvido, 'mesmo'), 'já é')
    const { id } = ok(await trocar(devolvido, 'outro'))
    expect([await mudou(), await saldo(k)]).toEqual([200_000, 100_000])
    expect(await recebimento(devolvido)).toMatchObject({ situacao: 'estornado', valor: 998.01, tarifa: 0, id_externo: null, valor_estornado: null })
    ok(await conciliar(await importar('S4B', '20261121', 99_801, 'TED ASAAS GESTAO FINANCEIRA'), c))
    expect(await recebimento(id)).toMatchObject({ tarifa: 1.99, lancamento_id: expect.any(String) })
    expect(await mudou()).toBe(200_000)
    expect(await adm`select 1 from evento where escritorio_id = ${ESC} and nome = 'recebimento.trocar_resposta' and texto like '%Resposta errada%' and resultado_ref = ${devolvido}`).toHaveLength(1)
    recusada(await trocar(id, 'mesmo'), 'desfaça a conciliação')
  })
  it('4. dúvida de um pagamento devolvido, respondida e trocada várias vezes: cada troca avisa e nenhuma falha', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const mudou = await marcar()
    const l = await importar('S4V', '20261118', 100_000, 'CREDITO EM CONTA')
    ok(await conciliar(l, c, { mesmo_dinheiro: false }))
    const b = (await um(adm`select id from recebimento where escritorio_id = ${ESC} and lancamento_id = ${l}`)).id as string
    await AVISOS.boleto(c)
    const r = (await pendente(c)).id
    await AVISOS.devolvido(c)
    ok(await responder(r, 'outro'))
    for (let i = 0; i < 2; i++) {
      ok(await trocar(r, 'mesmo'))
      expect(await mudou()).toBe(0)
      ok(await trocar(b, 'outro'))
      expect(await mudou()).toBe(100_000)
    }
    expect(await avisos(`fin-estorno-outro-${r}-%`)).toHaveLength(3)
  })
  it('4. ida e volta: a cobrança, o caixa e o crédito são os de quem respondeu certo na primeira', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { meio: 'Dinheiro' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'outro'))
    const r = (await um(adm`select id from recebimento where escritorio_id = ${ESC} and origem = 'webhook' and cliente_id = ${k} and arquivado_em is null and parte_de is null`)).id
    const comoOutro = [190_000, 90_000, 'paga', 1000]
    const comoMesmo = [100_000, 0, 'paga', 1000]
    const agoraEsta = async () => [await mudou(), await saldo(k), (await cobranca(c.id)).situacao, (await cobranca(c.id)).valor_pago]
    expect(await agoraEsta()).toEqual(comoOutro)
    ok(await trocar(r, 'mesmo'))
    expect(await agoraEsta()).toEqual(comoMesmo)
    ok(await trocar(b, 'outro'))
    expect(await agoraEsta()).toEqual(comoOutro)
    expect(await recebimento(b)).toMatchObject({ valor: 900, entrou_por: 'fora', id_externo: null })
  })
  it('4. a devolução do provedor, depois do "mesmo" errado, vai com o pagamento dele: a baixa volta a valer', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 100_000)
    await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${b}`
    await AVISOS.boleto(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    await AVISOS.devolvido(c)
    expect([await mudou(), (await cobranca(c.id)).situacao]).toEqual([0, 'emitida'])
    ok(await trocar(b, 'outro'))
    expect([await mudou(), await saldo(k), (await cobranca(c.id)).situacao]).toEqual([100_000, 0, 'paga'])
  })
  it('4. o que já foi feito por cima impede: crédito usado, devolução e mês fechado', async () => {
    const k = await cliente()
    const [c, d] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 150_000 })]
    await baixa(c, 100_000, { meio: 'Dinheiro' })
    await AVISOS.dinheiro(c)
    const r = (await pendente(c)).id
    ok(await responder(r, 'outro'))
    await estornar(r)
    recusada(await trocar(r, 'mesmo'), 'já devolveu')
    recusada(await trocar(await baixa(d, 1000, { pago_em: '2026-11-01' }), 'mesmo'), 'não há resposta para trocar')
  })

  it.each([1, 2])('5. acordo pago em dinheiro em duas vezes, e a marca na parcela %i: a pergunta começa por ela e passa pela outra', async (qual) => {
    const k = await cliente()
    const c0 = await cobrar({ cliente_id: k, valor: 100_000 })
    const acordo = ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: (await f(fabia, 'cobranca.propor_acordo', { cobranca_id: c0.id, parcelas: 2, primeiro_vencimento: '2026-12-10' })).corpo.cartao_id, decisao: 'aprovado' })).executado.id as string
    const ps = await adm`select p.id, p.numero, p.valor, e.id as emissao, e.chave from parcela p join emissao_cobranca e on e.escritorio_id = p.escritorio_id and e.parcela_id = p.id where p.escritorio_id = ${ESC} and p.cobranca_id = ${acordo} order by p.numero`
    for (const p of ps) await emitir(base, { escritorio_id: ESC, emissao_id: p.emissao })
    const mudou = await marcar()
    const bs: string[] = []
    for (const p of ps) bs.push(await baixa({ id: acordo }, 50_000, { parcela_id: p.id, meio: 'Dinheiro', pago_em: '2026-11-18', ...(p.numero === 2 ? { confirmar_outro: 'Segunda parcela' } : {}) }))
    await AVISOS.dinheiro({ chave: ps[qual - 1]!.chave })
    const r = await pendente({ id: acordo })
    expect(r.talvez_igual_a).toBe(bs[qual - 1])
    ok(await responder(r.id, 'outro'))
    expect((await recebimento(r.id)).talvez_igual_a).toBe(bs[2 - qual])
    ok(await responder(r.id, 'mesmo'))
    expect([await mudou(), await saldo(k)]).toEqual([100_000, 0])
  })
  it('5. a marca juntada a uma baixa de outro valor e origem: desfeita, a baixa volta ao que era', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await recebimento(b)).toMatchObject({ valor: 1000, entrou_por: 'fora' })
    await AVISOS.desfeito(c)
    expect(await recebimento(b)).toMatchObject({ valor: 900, entrou_por: 'provedor', id_externo: null, situacao: 'confirmado' })
    expect(await cobranca(c.id)).toMatchObject({ situacao: 'paga_parcial', valor_pago: 900 })
    expect([await mudou(), await saldo(k)]).toEqual([90_000, 0])
    // Falta 100, e a via é de 1.000: ela não volta a valer.
    expect((await emissoes(c.id))[0]!.situacao).toBe('cancelar')
  })
  it('5. "outro", dito sobre a marca, não fica na baixa depois que ela é desfeita: o boleto pago ainda pergunta, e conta uma vez', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 100_000)
    await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${b}`
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'outro'))
    expect([(await recebimento(b)).entrou_por, await mudou()]).toEqual(['fora', 200_000])
    await AVISOS.desfeito(c)
    expect([(await recebimento(b)).entrou_por, await mudou(), await saldo(k)]).toEqual([null, 100_000, 0])
    await AVISOS.boleto(c)
    expect(await mudou()).toBe(100_000)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect([await mudou(), await saldo(k)]).toEqual([100_000, 0])
  })
  it('5. a marca juntada a uma baixa já devolvida: desfeita, o valor volta e o crédito que nasceu dela sai', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await estornar(b)
    const antes = [await cobranca(c.id), await mudou()]
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await recebimento(b)).toMatchObject({ valor: 1000, valor_estornado: 900 })
    expect((await cobranca(c.id)).valor_pago).toBe(100)
    await AVISOS.desfeito(c)
    expect(await recebimento(b)).toMatchObject({ valor: 900, valor_estornado: null, situacao: 'estornado', id_externo: null, entrou_por: 'provedor' })
    const { historico: _a, atualizado_em: _b, versao_linha: _c, ...era } = antes[0] as Record<string, unknown>
    expect([await cobranca(c.id), await mudou(), await saldo(k)]).toMatchObject([era, antes[1], 0])
  })
  it('5. marcada e desmarcada mais de uma vez, a baixa que virou crédito volta sempre ao valor dela', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const d = await baixa(c, 50_000)
    await baixa(c, 100_000, { confirmar_outro: 'Outro pagamento' })
    for (let vez = 0; vez < 3; vez++) {
      await AVISOS.dinheiro(c, `2026-11-23 1${vez}:00:00`)
      ok(await responder((await pendente(c)).id, 'outro'))
      const r = await pendente(c)
      expect(r.talvez_igual_a).toBe(d)
      ok(await responder(r.id, 'mesmo'))
      expect((await recebimento(d)).valor).toBe(1000)
      await AVISOS.desfeito(c, `2026-11-23 1${vez}:30:00`)
      expect([(await recebimento(d)).valor, await mudou(), await saldo(k)]).toEqual([500, 150_000, 50_000])
    }
  })
  it('5. a sobra da baixa já tinha pago outra cobrança antes da marca: desfeita, só sai o que a marca somou', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const segunda = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    await baixa(c, 99_000, { entrou_por: 'provedor' })
    const d = await baixa(c, 50_000)
    const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: d })).id as string
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: segunda.id }))
    const antes = [await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, (await cobranca(segunda.id)).valor_pago]
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'outro'))
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect((await recebimento(d)).valor).toBe(1000)
    await AVISOS.desfeito(c)
    expect(await recebimento(d)).toMatchObject({ valor: 500, excedente: 0, situacao: 'confirmado', entrou_por: 'fora' })
    expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, (await cobranca(segunda.id)).valor_pago]).toEqual(antes)
  })
  it('5. se o crédito que nasceu da marca já pagou outra cobrança, desfazer não mexe nele e diz isso à gestão', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const segunda = await cobrar({ cliente_id: k, valor: 50_000 })
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await estornar(b)
    await baixa(c, 100_000, { entrou_por: 'fora', meio: 'Dinheiro' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'outro'))
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect(await saldo(k)).toBe(10_000)
    const parte = await um(adm`select id from recebimento where escritorio_id = ${ESC} and parte_de = ${b} and situacao = 'nao_localizado'`)
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte.id, cobranca_id: segunda.id }))
    await AVISOS.desfeito(c)
    expect(await recebimento(b)).toMatchObject({ valor: 1000, valor_estornado: 900, id_externo: null })
    expect((await cobranca(segunda.id)).valor_pago).toBe(100)
    expect((await um(adm`select corpo from notificacao where escritorio_id = ${ESC} and id like ${`fin-desfeito-${b}%`}`)).corpo).toMatch(/não deu para voltar ao de antes/)
  })
  const emDezembro = async (fazer: () => Promise<void>) => {
    dia('2026-12-02')
    await comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })
    try {
      await fazer()
    } finally {
      await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Teste' })
    }
  }
  const dinheiroDe = async (id: string) => {
    const r = await recebimento(id)
    return { valor: r.valor, tarifa: r.tarifa, excedente: r.excedente, situacao: r.situacao, cobranca_id: r.cobranca_id, parcela_id: r.parcela_id, alocacao: r.extras.alocacao, encargos: r.extras.encargos_centavos, respondido: r.extras.respondido }
  }
  const avisoDe = async (b: string) => (await avisos(`fin-%-${b}%`)).map((x) => x.corpo as string).filter((x) => /não deu para voltar ao de antes/.test(x))
  it.each([
    ['o saldo virou acordo', 'acordo'], ['a cobrança foi dada por perdida', 'perda'],
  ])('7ª leitura, 1: desfeita a marca depois que %s, a baixa não vira crédito solto', async (_n, como) => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 50_000)
    await AVISOS.dinheiro(c, undefined, 60_000)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    expect((await cobranca(c.id)).valor_pago).toBe(600)
    if (como === 'acordo') await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-10' })
    else await comCartao(fabia, 'cobranca.baixar_perda', { cobranca_id: c.id, motivo: 'Cliente fechou' })
    const antes = [await dinheiroDe(b), await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]
    await AVISOS.desfeito(c)
    expect([await dinheiroDe(b), await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual(antes)
    expect(await saldo(k)).toBe(0)
    expect(await avisoDe(b)).toHaveLength(1)
    // A resposta guardada é sobre uma marca que não existe mais: trocá-la a traria de volta.
    recusada(await trocar(b, 'outro'), 'já desfez a marca')
  })
  it.each([
    ['o boleto pago', 'boleto'], ['o desfeito, e o boleto pago com o mês reaberto', 'desfeito'],
  ])('7ª leitura, 2: com o mês fechado, chega %s: não nasce crédito, e cada dinheiro conta uma vez', async (_n, primeiro) => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    const antes = [await dinheiroDe(b), await saldo(k), (await cobranca(c.id)).valor_pago]
    await emDezembro(async () => {
      await AVISOS[primeiro as 'boleto' | 'desfeito'](c)
      expect([await dinheiroDe(b), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual(antes)
      expect(await avisoDe(b)).toHaveLength(1)
      if (primeiro === 'boleto') return void ok(await responder((await pendente(c)).id, 'mesmo'))
      ok(await f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Chegou o boleto' }))
      await AVISOS.boleto(c)
    })
    const r = await pendente(c)
    if (r) ok(await responder(r.id, 'mesmo'))
    expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([100_000, 0, 1000])
  })
  it('7ª leitura, 2: desfeito com o mês fechado, reaberto, e a baixa estornada: não sobra pagamento sem dinheiro', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await AVISOS.dinheiro(c)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    await emDezembro(() => AVISOS.desfeito(c))
    dia('2026-11-23')
    await estornar(b)
    expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([0, 0, 0])
  })
  it('7ª leitura, 2: a sobra da marca já pagou outra cobrança; estornados os dois, não resta nada pago', async () => {
    const k = await cliente()
    const [c, segunda] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 50_000 })]
    const mudou = await marcar()
    const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
    await AVISOS.dinheiro(c, undefined, 120_000)
    ok(await responder((await pendente(c)).id, 'mesmo'))
    const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id as string
    ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: segunda.id }))
    const antes = await dinheiroDe(b)
    await AVISOS.desfeito(c)
    expect(await dinheiroDe(b)).toEqual(antes)
    await estornar(parte)
    await estornar(b)
    expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, (await cobranca(segunda.id)).valor_pago]).toEqual([0, 0, 0, 0])
  })
  it('7ª leitura, 3: desfeita a TED ligada ao boleto por engano, o repasse sem nome que virou crédito não passa calado', async () => {
    const k = await cliente()
    const c = await cobrar({ cliente_id: k, valor: 100_000 })
    const mudou = await marcar()
    await AVISOS.boleto(c)
    const boleto = await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
    const ted = await importar(`L7T${n}`, '20261120', 100_000, 'CREDITO EM CONTA')
    let r = await conciliar(ted, c)
    if (r.status === 422) r = await conciliar(ted, c, { mesmo_dinheiro: true })
    ok(r)
    expect((await recebimento(boleto.id)).lancamento_id).toBe(ted)
    const repasse = await importar(`L7R${n}`, '20261121', 99_801, 'CREDITO EM CONTA')
    r = await conciliar(repasse, c)
    if (r.status === 422) r = await conciliar(repasse, c, { mesmo_dinheiro: false })
    ok(r)
    expect(await saldo(k)).toBe(99_801)
    const desfazer = (lancamento_id: string, mais = {}) => f(fabia, 'conciliacao.desfazer', { lancamento_id, motivo: 'Linha errada', ...mais })
    recusada(await desfazer(ted), 'líquido exato', repasse)
    // É o repasse: sai o crédito, sai o engano, e o repasse acha o boleto.
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: repasse, motivo: 'Linha errada' })
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: ted, motivo: 'Linha errada' })
    expect([await saldo(k), await mudou()]).toEqual([0, 100_000])
    r = await conciliar(repasse, c)
    if (r.status === 422) r = await conciliar(repasse, c, { mesmo_dinheiro: true })
    ok(r)
    expect((await recebimento(boleto.id)).lancamento_id).toBe(repasse)
    expect([await saldo(k), await mudou(), (await cobranca(c.id)).situacao]).toEqual([0, 100_000, 'paga'])
    // Na outra resposta, o crédito é mesmo outro dinheiro, e continua.
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: repasse, motivo: 'Teste' })
    ok(await conciliar(ted, c, { mesmo_dinheiro: true }))
    r = await conciliar(repasse, c)
    if (r.status === 422) r = await conciliar(repasse, c, { mesmo_dinheiro: false })
    ok(r)
    await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: ted, motivo: 'Linha errada', mesmo_dinheiro: false })
    expect(await saldo(k)).toBe(99_801)
  })
  it('com muitas cobranças, baixas e dúvidas de clientes diferentes, a recusa sai inteira, e não um erro', async () => {
    const [c, d] = [await cobrar({ cliente_id: await cliente(), valor: 73_700 }), await cobrar({ cliente_id: await cliente(), valor: 73_700 })]
    const b = await baixa(d, 73_700)
    await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${b}`
    const modelo = await cliente()
    // As colunas calculadas pelo banco não se copiam.
    const colunas = Object.fromEntries(await Promise.all(['cobranca', 'recebimento'].map(async (t) => [t, (await adm`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${t} and is_generated = 'NEVER'`).map((x) => x.c as string)]))) as Record<string, string[]>
    const copiar = (tabela: string, id: string, i: number, mais: Record<string, unknown>) => adm`insert into ${adm(tabela)} (${adm(colunas[tabela]!)}) select ${adm(colunas[tabela]!)} from (select (jsonb_populate_record(x, ${adm.json({ id: `muitos-${tabela}-${i}`, cliente_id: `cli-muitos-${i % 100}`, ...mais } as never)})).* from ${adm(tabela)} x where escritorio_id = ${ESC} and id = ${id}) y`
    try {
      for (let i = 0; i < 50; i++) {
        await adm`insert into cliente select (jsonb_populate_record(k, ${adm.json({ id: `cli-muitos-${i}`, codigo: `MUI-${i}`, nome: `Muitos ${i}`, documento: `9${String(i).padStart(13, '0')}` })})).* from cliente k where escritorio_id = ${ESC} and id = ${modelo}`
        if (i < 20) {
          await copiar('cobranca', c.id, i, { numero: `MUI-${i}` })
          await copiar('recebimento', b, i, { cobranca_id: `muitos-cobranca-${i}`, parcela_id: null })
        }
      }
      const l = await importar(`MUI${n}`, '20261118', 73_700, 'CREDITO EM CONTA')
      recusada(await conciliar(l, c), 'Outras baixas deste valor', 'Muitos', 'e outras')
      await adm`update recebimento set arquivado_em = now() where escritorio_id = ${ESC} and id like 'muitos-%'`
      await AVISOS.boleto(d)
      const p = await pendente(d)
      for (let i = 0; i < 50; i++) await copiar('recebimento', p.id, 100 + i, { id_externo: null, emissao_id: null, cobranca_id: null, sugestao_cobranca_id: null, talvez_igual_a: p.talvez_igual_a })
      dia('2026-12-02')
      const r = await f(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido' })
      recusada(r, 'ser a baixa manual já feita', 'e mais')
    } finally {
      // No Financeiro nada se apaga: as cópias saem de cena arquivadas.
      for (const t of ['recebimento', 'cobranca']) await adm`update ${adm(t)} set arquivado_em = now() where escritorio_id = ${ESC} and id like 'muitos-%'`
      dia('2026-11-23')
      const p = await pendente(d)
      if (p) ok(await responder(p.id, 'mesmo'))
    }
  })
  describe('7ª leitura, 4: a marca em dinheiro e o desfazer dela fora de ordem', () => {
    const preparar = async () => {
      const k = await cliente()
      return { k, c: await cobrar({ cliente_id: k, valor: 100_000 }), outra: await cobrar({ cliente_id: k, valor: 30_000 }), mudou: await marcar() }
    }
    const pausa = async (c: { id: string }) => (await um(adm`select regua_pausada_ate::text as ate from cobranca where escritorio_id = ${ESC} and id = ${c.id}`)).ate
    it('o desfeito chega antes da marca: a cobrança não fica paga sem dinheiro', async () => {
      const { k, c, mudou } = await preparar()
      await AVISOS.desfeito(c, '2026-11-23 09:30:00')
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00')
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).situacao, await pausa(c)]).toEqual([0, 0, 'emitida', null])
      expect((await emissoes(c.id))[0]!.situacao).toBe('emitida')
    })
    it('marcada, desmarcada e marcada de novo, com o desfazer por último: vale a última marca, e quem pagou não reabre', async () => {
      const { c, mudou } = await preparar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00')
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00')
      await AVISOS.desfeito(c, '2026-11-23 09:30:00')
      expect([await mudou(), (await cobranca(c.id)).situacao]).toEqual([100_000, 'paga'])
      await AVISOS.desfeito(c, '2026-11-23 11:00:00')
      expect([await mudou(), (await cobranca(c.id)).situacao]).toEqual([0, 'emitida'])
    })
    it.each([
      ['no mesmo segundo, a marca antes', ['dinheiro', 'desfeito'], '2026-11-23 09:00:00'], ['no mesmo segundo, o desfeito antes', ['desfeito', 'dinheiro'], '2026-11-23 09:00:00'],
      ['sem hora, a marca antes', ['dinheiro', 'desfeito'], null], ['sem hora, o desfeito antes', ['desfeito', 'dinheiro'], null],
    ] as const)('%s: não conta, a régua do cliente espera, e a gestão é avisada com prioridade', async (_n, ordem, quando) => {
      const { k, c, outra, mudou } = await preparar()
      for (const x of ordem) await AVISOS[x](c, quando)
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).situacao]).toEqual([0, 0, 'emitida'])
      const a = await adm`select prioridade, corpo from notificacao where escritorio_id = ${ESC} and id = ${`fin-marca-ordem-${c.emissao}`}`
      expect(a).toMatchObject([{ prioridade: 'alta', corpo: expect.stringContaining('não dizem o que veio por último') }])
      expect([await pausa(c), await pausa(outra)]).toEqual(['2027-02-21', '2027-02-21'])
      dia('2026-12-15')
      await andarRegua(base, { escritorio_id: ESC })
      expect(await adm`select 1 from passo_regua where escritorio_id = ${ESC} and cliente_id = ${k}`).toHaveLength(0)
      // O boleto pago encerra a dúvida.
      await AVISOS.boleto(c)
      expect([await mudou(), (await cobranca(c.id)).situacao, await pausa(outra)]).toEqual([100_000, 'paga', null])
    })
  })
  // Rodado sozinho, o teste também precisa da régua conferida pelo Administrador.
  const reguaLigada = async () => ok(await f(fernanda, 'financeiro.configurar', { aprovar_regua: true, motivo: 'Régua conferida' }))
  describe('8ª leitura', () => {
    beforeAll(reguaLigada)
    const pausa = async (c: { id: string }) => {
      const x = await um(adm`select regua_pausada_ate::text as ate, regua_pausa_motivo as motivo from cobranca where escritorio_id = ${ESC} and id = ${c.id}`)
      return [x.ate, x.motivo]
    }
    const passos = (c: { id: string }) => adm`select situacao, cartao_id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id} order by criado_em`
    const andarEm = async (d: string) => {
      dia(d)
      await andarRegua(base, { escritorio_id: ESC })
    }
    const pausar = (c: { id: string }, ate: string | null, mais = {}) => f(fabia, 'cobranca.pausar_regua', { cobranca_id: c.id, ate, motivo: 'Combinado por telefone', ...mais })
    const incerta = async (c: { chave: string }) => {
      await AVISOS.dinheiro(c, null)
      await AVISOS.desfeito(c, null)
    }
    const outrosMeses = async () => (await resultado('2026-11')).recebido_centavos! + (await resultado('2026-12')).recebido_centavos!
    const fecharNovembro = () => comCartao(fernanda, 'fechamento.fechar', { competencia: '2026-11', aceitar_pendencias: 'Conferido à mão' })

    it('1. a resposta dada sobre a marca não vale para o boleto que chegou depois: o repasse concilia nele, e nada conta em dobro', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      await emDezembro(async () => {
        await AVISOS.desfeito(c)
        expect((await recebimento(b)).extras.respondido).toBeTruthy()
        // Enquanto não há aviso ligado à baixa, não há o que trocar, num sentido nem no outro.
        for (const x of ['outro', 'mesmo'] as const) expect((await trocar(b, x)).status, x).toBe(422)
      })
      await AVISOS.boleto(c)
      expect(await pendente(c)).toBeUndefined()
      const r = await recebimento(b)
      expect([r.id_externo !== null, r.extras.respondido ?? null, r.extras.em_dinheiro ?? null, r.tarifa]).toEqual([true, null, null, 1.99])
      expect((await trocar(b, 'outro')).status).toBe(422)
      ok(await conciliar(await importar(`L8A${n}`, '20261121', 99_801, 'TED ASAAS GESTAO FINANCEIRA'), c))
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([100_000, 0, 1000])
      // O desfeito da marca, atrasado, não apaga o boleto.
      await AVISOS.desfeito(c)
      expect([await mudou(), (await cobranca(c.id)).situacao]).toEqual([100_000, 'paga'])
    })
    it('1. ainda que a resposta tenha ficado na baixa, ela não troca o aviso de outro dinheiro', async () => {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      const b = await baixa(c, 90_000, { entrou_por: 'fora', meio: 'Dinheiro' })
      await AVISOS.dinheiro(c)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      await adm`update recebimento set extras = extras - 'em_dinheiro' where escritorio_id = ${ESC} and id = ${b}`
      recusada(await trocar(b, 'outro'), 'sobre outro aviso')
    })

    it.each([
      ['a certa maior', 60_000, 100_000, 'paga'], ['a certa menor', 100_000, 60_000, 'paga_parcial'],
    ] as const)('2. marca errada, desfeita, e a certa, %s: vale a certa em qualquer ordem de chegada', async (_n, errada, certa, situacao) => {
      const chegadas = [['errada', 'certa', 'desfeito'], ['errada', 'desfeito', 'certa'], ['certa', 'errada', 'desfeito'], ['certa', 'desfeito', 'errada'], ['desfeito', 'errada', 'certa'], ['desfeito', 'certa', 'errada']]
      for (const ordem of chegadas) {
        const k = await cliente()
        const c = await cobrar({ cliente_id: k, valor: 100_000 })
        const mudou = await marcar()
        for (const x of ordem) {
          if (x === 'errada') await AVISOS.dinheiro(c, '2026-11-23 09:00:00', errada)
          if (x === 'desfeito') await AVISOS.desfeito(c, '2026-11-23 09:30:00')
          if (x === 'certa') await AVISOS.dinheiro(c, '2026-11-23 10:00:00', certa)
        }
        const q = await cobranca(c.id)
        expect([await mudou(), await saldo(k), q.situacao, q.valor_pago, (await pausa(c))[0]], ordem.join()).toEqual([certa, 0, situacao, certa / 100, null])
        if (ordem[0] === 'errada' && ordem[1] === 'certa') {
          const [a] = await adm`select corpo from notificacao where escritorio_id = ${ESC} and cliente_id = ${k} and id like 'fin-outra-marca-%'`
          expect(a!.corpo).toContain(errada === 60_000 ? '600,00' : '1.000,00')
          expect(a!.corpo).toContain(certa === 60_000 ? '600,00' : '1.000,00')
        }
        await AVISOS.desfeito(c, '2026-11-23 11:00:00')
        expect([await mudou(), (await cobranca(c.id)).situacao], `${ordem.join()}, e desfeita`).toEqual([0, 'emitida'])
      }
    })
    it('2. a segunda marca depois de "é a mesma" sobre a primeira: a baixa volta ao que era, e a nova é perguntada', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 50_000)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 70_000)
      expect((await recebimento(b)).valor).toBe(500)
      const r = await pendente(c)
      expect([r.valor, r.talvez_igual_a]).toEqual([700, b])
      ok(await responder(r.id, 'mesmo'))
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([70_000, 0, 700])
      await AVISOS.desfeito(c, '2026-11-23 09:30:00')
      expect(await mudou()).toBe(70_000)
      await AVISOS.desfeito(c, '2026-11-23 10:30:00')
      expect([await mudou(), (await cobranca(c.id)).valor_pago]).toEqual([50_000, 500])
    })
    it('2. a cobrança já dada por perdida, e a marca seguinte é menor: a gestão sabe quanto faltou; e, se depois vier uma maior, não nasce crédito do que nunca entrou', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 60_000)
      await comCartao(fabia, 'cobranca.baixar_perda', { cobranca_id: c.id, motivo: 'Cliente fechou' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 30_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([30_000, 0, 600])
      const [a, ...mais] = await avisos(`fin-faltou-${b}-30000%`)
      expect([mais.length, a!.corpo]).toEqual([0, expect.stringMatching(/avisou R\$\s300,00.*pagava R\$\s600,00.*Faltam R\$\s300,00/s)])
      // A maior, depois: cobre os 600 que a cobrança tem como pago, e só passa disso o que passar.
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 70_000)
      expect([await mudou(), await saldo(k)]).toEqual([60_000, 0])
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k)]).toEqual([70_000, 10_000])
    })
    it('2. duas marcas diferentes na mesma hora: fica a registrada, a régua espera, e a terceira, mais nova, resolve', async () => {
      const k = await cliente()
      const [c, outra] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 30_000 })]
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 100_000)
      expect([await mudou(), (await pausa(outra))[0]]).toEqual([60_000, '2027-02-21'])
      expect((await avisos(`fin-marca-ordem-${c.emissao}`))[0]!.corpo).toMatch(/mais de uma vez/)
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 100_000)
      expect([await mudou(), (await cobranca(c.id)).situacao, (await pausa(outra))[0]]).toEqual([100_000, 'paga', null])
    })

    it('3. o pagamento informado de X continua segurando X depois que a dúvida em Y vai e volta', async () => {
      const k = await cliente()
      const [x, y] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 })]
      ok(await f(fabia, 'recebimento.informar', { cobranca_id: x.id, pago_em: '2026-11-23', meio: 'TED', pagador: 'Cliente' }))
      const informada = await pausa(x)
      expect(informada[1]).toBe('pagamento informado')
      await incerta(y)
      expect((await pausa(x))[0]).toBe('2027-02-21')
      await AVISOS.boleto(y)
      expect(await pausa(x)).toEqual(informada)
      await adm`update parcela set vencimento = '2026-11-19' where escritorio_id = ${ESC} and cobranca_id = ${x.id}`
      await adm`update cobranca set vencimento = '2026-11-19' where escritorio_id = ${ESC} and id = ${x.id}`
      await andarEm('2026-11-24')
      expect(await passos(x)).toHaveLength(0)
      // Um pagamento em parte não é o informado: a espera continua até a data dela.
      dia('2026-11-23')
      await AVISOS.dinheiro(x, '2026-11-23 09:00:00', 20_000)
      for (let r = await pendente(x); r; r = await pendente(x)) ok(await responder(r.id, 'outro'))
      expect([(await cobranca(x.id)).situacao, await pausa(x)]).toEqual(['paga_parcial', informada])
    })
    it('3. a pausa que a pessoa combinou até 10/01 fica quando a da marca sai, e duas dúvidas do mesmo cliente não se soltam uma à outra', async () => {
      const k = await cliente()
      const [x, a, b] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 }), await cobrar({ cliente_id: k, valor: 50_000 })]
      ok(await pausar(x, '2027-01-10'))
      await incerta(a)
      await incerta(b)
      await AVISOS.boleto(a)
      expect([(await pausa(x))[0], (await pausa(b))[0]]).toEqual(['2027-02-21', '2027-02-21'])
      await AVISOS.boleto(b)
      expect(await pausa(x)).toEqual(['2027-01-10', 'Combinado por telefone'])
      await andarEm('2027-01-05')
      expect(await passos(x)).toHaveLength(0)
      await andarEm('2027-01-12')
      expect((await passos(x)).length).toBeGreaterThan(0)
    })
    it('3. uma pausa que já estava só na cobrança também não se perde', async () => {
      const k = await cliente()
      const [x, y] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 })]
      await adm`update cobranca set regua_pausada_ate = '2027-03-10', regua_pausa_motivo = 'Antiga' where escritorio_id = ${ESC} and id = ${x.id}`
      await incerta(y)
      await AVISOS.boleto(y)
      expect(await pausa(x)).toEqual(['2027-03-10', 'Antiga'])
      await baixa(x, 10_000)
      expect(await pausa(x)).toEqual(['2027-03-10', 'Antiga'])
    })
    it('3. segurar derruba o lembrete que já esperava aprovação, de qualquer cobrança do cliente, e nenhum sai', async () => {
      const k = await cliente()
      const [x, y] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 })]
      const [cv] = await adm`select id from conversa where escritorio_id = ${ESC} and arquivado_em is null order by id limit 1`
      await adm`insert into conversa select (jsonb_populate_record(v, ${adm.json({ id: `cv-${k}`, cliente_id: k })})).* from conversa v where escritorio_id = ${ESC} and id = ${cv!.id}`
      const pedido = async () => (await passos(x)).filter((p) => p.situacao === 'cartao')
      for (const d of ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-18', '2026-12-21']) if (!(await pedido()).length) await andarEm(d)
      const [p] = await pedido()
      expect(p?.cartao_id).toBeTruthy()
      await incerta(y)
      expect((await um(adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${p!.cartao_id}`)).status).toBe('cancelado')
      expect((await f(fabia, 'aprovacao.decidir', { cartao_id: p!.cartao_id, decisao: 'aprovado' })).status).not.toBe(200)
      expect(await pedido()).toHaveLength(0)
      // Cartão que tenha escapado também não manda nada.
      await adm`update passo_regua set situacao = 'cartao' where escritorio_id = ${ESC} and cobranca_id = ${x.id}`
      const mandadas = () => adm`select 1 from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${x.id}`
      const antes = (await mandadas()).length
      const passo = await um(adm`select id from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${x.id} limit 1`)
      const q = await f(fabia, 'cobranca.enviar_lembrete', { cobranca_id: x.id, passo_id: passo.id, texto: 'Lembrete que não pode sair' })
      recusada(q, 'está parada até')
      expect(await mandadas()).toHaveLength(antes)
    })
    it('3. a pausa da marca é do cliente: a cobrança que nasce depois já nasce parada, pela tela e pelo lote', async () => {
      const k = await cliente()
      const y = await cobrar({ cliente_id: k, valor: 40_000 })
      await incerta(y)
      const nova = await cobrar({ cliente_id: k, valor: 70_000 })
      expect((await pausa(nova))[0]).toBe('2027-02-21')
      await andarEm('2026-12-15')
      expect(await passos(nova)).toHaveLength(0)
      dia('2026-11-23')
      // Em parte, por outro caminho, a dúvida continua.
      await baixa(y, 10_000)
      expect((await pausa(nova))[0]).toBe('2027-02-21')
      await AVISOS.boleto(y)
      expect((await pausa(nova))[0]).toBeNull()
    })
    it('3. retomar tira uma pausa por vez, e diz quais ficam', async () => {
      const k = await cliente()
      const [x, y] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 })]
      ok(await pausar(x, '2027-01-10'))
      await incerta(y)
      const pausas = async () => ok(await f(fabia, 'cobranca.obter', { cobranca_id: x.id })).pausas
      expect((await pausas()).map((p: { dono: string }) => p.dono)).toEqual(['marca', 'pessoa'])
      ok(await pausar(x, null))
      const restam = await pausas()
      expect(restam).toMatchObject([{ ate: '2027-01-10', motivo: 'Combinado por telefone', dono: 'pessoa' }])
      expect([await pausa(x), await pausa(y)]).toEqual([['2027-01-10', 'Combinado por telefone'], [null, null]])
      ok(await pausar(x, null, { pausa_id: restam[0].pausa_id }))
      expect(await pausas()).toEqual([])
      recusada(await pausar(x, null, { pausa_id: restam[0].pausa_id }), 'já saiu')
      expect(await pausa(x)).toEqual([null, null])
    })

    /** Baixa de R$ 1.000, marca de R$ 1.200 dita a mesma, mês fechado, desfeito: R$ 200 que nunca entraram. */
    const comRetido = async (antes_de_desfazer?: (b: string, k: string) => Promise<void>) => {
      const k = await cliente()
      const [c, outra] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 50_000 })]
      const doisMeses = await outrosMeses()
      const mudou = async () => (await outrosMeses()) - doisMeses
      const b = await baixa(c, 100_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, undefined, 120_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect(await saldo(k)).toBe(20_000)
      await antes_de_desfazer?.(b, k)
      dia('2026-12-02')
      await fecharNovembro()
      await AVISOS.desfeito(c)
      return { k, c, outra, b, mudou }
    }
    const reabrirNovembro = () => f(fernanda, 'fechamento.reabrir', { competencia: '2026-11', motivo: 'Teste' })
    const decidir = (id: string, entrou: boolean, quem = fernanda) => f(quem, 'recebimento.decidir_retido', { recebimento_id: id, entrou, motivo: 'Conferi no caixa' })
    it.each([['inteiro na baixa', false], ['já separado', true]] as const)('6. o crédito que só a marca criou, %s, fica retido até a gestão decidir; nunca entrou, e sai do caixa', async (_n, separado) => {
      let parte = ''
      const { k, c, outra, b, mudou } = await comRetido(separado ? async (id) => void (parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: id })).id) : undefined)
      try {
        const onde = parte || b
        expect(await saldo(k)).toBe(0)
        expect(ok(await f(fabia, 'credito_cliente.listar', { cliente_id: k })).itens[0].retido_centavos).toBe(20_000)
        expect((await avisoDe(b))[0]).toContain('200,00')
        if (parte) recusada(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: outra.id }), 'só existiam por uma marca')
        else recusada(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b }), 'só existiam por uma marca')
        recusada(await f(fabia, 'recebimento.estornar', { recebimento_id: onde, motivo: 'Devolver' }), 'só existiam por uma marca')
        expect((await decidir(onde, true, joao)).status).toBe(403)
        ok(await decidir(onde, false))
        expect([await saldo(k), await mudou(), (await cobranca(c.id)).valor_pago]).toEqual([0, 100_000, 1000])
        recusada(await decidir(onde, true), 'Não há crédito retido')
      } finally {
        await reabrirNovembro()
      }
    })
    it('6. se o dinheiro entrou mesmo, o crédito volta a valer, e paga outra cobrança', async () => {
      const { k, outra, b, mudou } = await comRetido()
      try {
        ok(await decidir(b, true))
        expect([await saldo(k), await mudou()]).toEqual([20_000, 120_000])
        const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id
        ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: outra.id }))
        expect((await cobranca(outra.id)).valor_pago).toBe(200)
      } finally {
        await reabrirNovembro()
      }
    })
    it('6. o que já tinha voltado ao cliente não se retém: o aviso diz quanto foi', async () => {
      const { k, b } = await comRetido(async (id) => {
        await estornar(ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: id })).id)
      })
      try {
        expect(await saldo(k)).toBe(0)
        expect((await avisoDe(b))[0]).toMatch(/Atenção: R\$\s200,00/)
      } finally {
        await reabrirNovembro()
      }
    })

    const avisosDe = (k: string, id: string) => adm`select corpo from notificacao where escritorio_id = ${ESC} and cliente_id = ${k} and id like ${id}`
    const tirarDaFila = { acordo: (id: string) => comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: id, parcelas: 2, primeiro_vencimento: '2027-01-11' }), perda: (id: string) => comCartao(fabia, 'cobranca.baixar_perda', { cobranca_id: id, motivo: 'Cliente fechou' }) }
    /** O que o cliente pagou de todas as cobranças dele, o crédito, e o que entrou no caixa. */
    const contas = async (k: string) => {
      const cs = await adm`select id, valor_pago, situacao, sucessora_id from cobranca where escritorio_id = ${ESC} and cliente_id = ${k} order by (sucessora_id is null and situacao <> 'baixada_perda'), id`
      return { pago: cs.map((x) => Math.round(Number(x.valor_pago) * 100)), credito: await saldo(k) }
    }
    /** O caminho entre a cobrança sair do contas a receber com R$ 600 da marca e o aviso seguinte. */
    const NONA = [
      ['acordo', 'marca', 100_000, { pago: [60_000, 40_000], credito: 0 }], ['perda', 'marca', 100_000, { pago: [60_000], credito: 40_000 }],
      ['acordo', 'marca', 50_000, { pago: [60_000, 0], credito: 0 }], ['perda', 'marca', 50_000, { pago: [60_000], credito: 0 }],
      ['acordo', 'outro dia', 60_000, { pago: [60_000, 0], credito: 0 }], ['perda', 'outro dia', 60_000, { pago: [60_000], credito: 0 }],
      ['acordo', 'desfeito e marca', 100_000, { pago: [60_000, 40_000], credito: 0 }], ['perda', 'desfeito e marca', 100_000, { pago: [60_000], credito: 40_000 }],
      ['acordo', 'boleto', 100_000, { pago: [60_000, 40_000], credito: 0 }], ['perda', 'boleto', 100_000, { pago: [60_000], credito: 40_000 }],
      ['acordo', 'desfeito e boleto', 100_000, { pago: [60_000, 40_000], credito: 0 }],
    ] as const
    it.each(NONA)('9ª, 1. marca de R$ 600, %s do resto, e depois %s de %i centavos: o que a cobrança já tinha como pago não vira crédito', async (saida, como, valor, certo) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await tirarDaFila[saida](c.id)
      if (como.startsWith('desfeito')) {
        await AVISOS.desfeito(c, '2026-11-23 09:30:00')
        expect([await mudou(), await saldo(k)]).toEqual([0, 0])
      }
      if (como.endsWith('boleto')) await AVISOS.boleto(c)
      else await AVISOS.dinheiro(c, '2026-11-23 10:00:00', valor, como === 'outro dia' ? '2026-11-19' : undefined)
      expect(await contas(k)).toEqual(certo)
      expect(await mudou()).toBe(valor)
      // A gestão sabe: quanto entrou, quanto já estava pago, e o que falta se entrou menos.
      const [a, ...mais] = await avisosDe(k, 'fin-cobriu-%')
      expect([mais.length, a?.corpo]).toEqual([0, expect.stringContaining(emReais(valor))])
      expect(a!.corpo).toContain(emReais(Math.min(valor, 60_000)))
      if (valor < 60_000) expect(a!.corpo).toContain(`Faltam ${emReais(60_000 - valor)}`)
      if (como.endsWith('boleto')) return
      // Desfeita de novo, sai tudo; e a marca que vier depois acha a mesma conta.
      await AVISOS.desfeito(c, '2026-11-23 10:30:00')
      expect([await mudou(), await saldo(k), (await contas(k)).pago.slice(1).every((x) => x === 0)]).toEqual([0, 0, true])
      await AVISOS.dinheiro(c, '2026-11-23 11:00:00', 100_000)
      expect([await mudou(), await contas(k)]).toEqual([100_000, saida === 'acordo' ? { pago: [60_000, 40_000], credito: 0 } : { pago: [60_000], credito: 40_000 }])
    })
    it('9ª, 1. o resto que pode ser uma baixa já feita no acordo espera a resposta, e o que a cobrança antiga tinha como pago se cobre com ela', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await tirarDaFila.acordo(c.id)
      const [novo] = await adm`select sucessora_id as id from cobranca where escritorio_id = ${ESC} and id = ${c.id}`
      const [p] = await adm`select id, valor from parcela where escritorio_id = ${ESC} and cobranca_id = ${novo!.id} order by numero limit 1`
      ok(await f(fabia, 'recebimento.baixar', { cobranca_id: novo!.id, parcela_id: p!.id, valor_centavos: 20_000, pago_em: '2026-11-18', meio: 'TED', pagador: 'Cliente', comprovante: 'c.pdf', entrou_por: 'fora' }))
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 80_000)
      // Enquanto espera, nenhum centavo dele conta; e nada fica retido.
      expect([await contas(k), await mudou()]).toEqual([{ pago: [60_000, 20_000], credito: 0 }, 20_000])
      ok(await responder((await um(adm`select id from recebimento where escritorio_id = ${ESC} and cliente_id = ${k} and talvez_igual_a is not null and arquivado_em is null`)).id, 'mesmo'))
      expect([await contas(k), await mudou()]).toEqual([{ pago: [60_000, 20_000], credito: 0 }, 80_000])
    })

    it('9ª, 2. "nunca entrou" não é dinheiro devolvido: o boleto que chega depois paga a cobrança inteira, a régua não anda, e o estorno dele não conta duas vezes', async () => {
      const { k, c, b, mudou } = await comRetido()
      await reabrirNovembro()
      const dezembro = await resultado('2026-12')
      ok(await decidir(b, false))
      const depois = await resultado('2026-12')
      expect([await mudou(), depois.estornado_centavos! - dezembro.estornado_centavos!, depois.nao_entrou_centavos! - dezembro.nao_entrou_centavos!]).toEqual([100_000, 0, 20_000])
      await AVISOS.boleto(c)
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).situacao, (await cobranca(c.id)).valor_pago]).toEqual([100_000, 0, 'paga', 1000])
      await andarEm('2026-12-21')
      expect(await passos(c)).toHaveLength(0)
      dia('2026-12-02')
      await AVISOS.devolvido(c)
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([0, 0, 0])
      expect((await avisosDe(k, 'fin-estorno-%'))[0]!.corpo).not.toMatch(/já tinham sido devolvidos/)
    })
    it('9ª, 2. depois de "nunca entrou", o escritório devolve o que entrou, e não a mais', async () => {
      const { k, b, mudou } = await comRetido()
      try {
        ok(await decidir(b, false))
        const antes = (await resultado('2026-12')).estornado_centavos!
        await estornar(b)
        expect([await mudou(), await saldo(k), (await resultado('2026-12')).estornado_centavos! - antes]).toEqual([0, 0, 100_000])
      } finally {
        await reabrirNovembro()
      }
    })

    it('9ª, 3. a segunda marca respondida "mesmo" guarda a baixa que a pessoa digitou, e não a que a primeira inflou', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const inicio_ = await outrosMeses()
      const b = await baixa(c, 90_000)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 100_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      dia('2026-12-02')
      await fecharNovembro()
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 120_000)
      await reabrirNovembro()
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect((await outrosMeses()) - inicio_).toBe(120_000)
      await AVISOS.desfeito(c, '2026-11-23 11:00:00')
      expect([(await recebimento(b)).valor, (await cobranca(c.id)).valor_pago, (await cobranca(c.id)).situacao, await saldo(k), (await outrosMeses()) - inicio_]).toEqual([900, 900, 'paga_parcial', 0, 90_000])
    })

    const doCliente = (k: string) => um(adm`select id from recebimento where escritorio_id = ${ESC} and cliente_id = ${k} and talvez_igual_a is not null and arquivado_em is null`)
    const retidos = async (k: string) => Math.round(Number((await um(adm`select coalesce(sum(credito_retido), 0) as t from recebimento where escritorio_id = ${ESC} and cliente_id = ${k} and arquivado_em is null`)).t) * 100)

    /* ---------- Leitura independente do 77c6df3c ---------- */
    /** O boleto pago por outro valor que o cobrado. */
    const boletoDe = (c: { chave: string }, valor: number) => aviso(asaas.evento('PAYMENT_RECEIVED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}`, valor: valor / 100 }))
    it.each([['não voltou', false], ['já voltou', true]] as const)('11ª, A. baixa já devolvida, e o provedor avisa R$ 1.200: o crédito que a resposta criou, e que %s, na troca da resposta', async (_n, voltou) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 100_000, { entrou_por: 'provedor' })
      await estornar(b)
      await baixa(c, 100_000, { confirmar_outro: 'Outra TED' })
      await boletoDe(c, 120_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      // Da devolvida voltaram 1.000: os 200 a mais são do cliente. No caixa ficam a outra TED e eles.
      expect([await mudou(), await saldo(k)]).toEqual([120_000, 20_000])
      const { id } = await um(adm`select id from recebimento where escritorio_id = ${ESC} and parte_de = ${b} and arquivado_em is null`)
      if (voltou) {
        await estornar(id)
        expect([await mudou(), await saldo(k)]).toEqual([100_000, 0])
        recusada(await trocar(b, 'outro'), 'já voltou ao cliente')
        expect([await mudou(), await saldo(k)]).toEqual([100_000, 0])
      } else {
        // Sem devolver, a troca vale: são três pagamentos, um deles já devolvido, e o do provedor inteiro é crédito.
        ok(await trocar(b, 'outro'))
        expect([await mudou(), await saldo(k), (await recebimento(b)).valor]).toEqual([220_000, 120_000, 1000])
      }
    })
    it('11ª, C. entrou o que o provedor confirma, ou o que a pessoa escreveu; saiu o que voltou: devolvido a mais, o caixa mostra a diferença e a gestão é avisada', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 101_070 })
      const mudou = await marcar()
      const b = await baixa(c, 121_070, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 131_070)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k)]).toEqual([131_070, 30_000])
      await estornar(ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id)
      await estornar(b)
      expect([await mudou(), await saldo(k)]).toEqual([0, 0])
      // Trocam a marca por outra, também "a mesma": entrou o que ela diz.
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 60_642)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k)]).toEqual([60_642 - 131_070, 0])
      // Desfeita, sobra o que a pessoa escreveu: entraram 1.210,70 e saíram 1.310,70.
      await AVISOS.desfeito(c, '2026-11-23 11:00:00')
      expect([await mudou(), await saldo(k), (await recebimento(b)).valor]).toEqual([-10_000, 0, 1210.7])
      expect((await avisosDe(k, 'fin-%')).map((x) => x.corpo).filter((x) => /R\$\s100,00 a mais do que entrou/.test(x)).sort((x) => (x.includes('desmarcaram') ? -1 : 1))).toEqual([expect.stringContaining('desmarcaram'), expect.stringContaining('trocaram')])
    })
    it('11ª. a baixa devolvida com crédito já usado, respondida "mesmo" de novo: o crédito usado não nasce outra vez', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 90_000, { entrou_por: 'provedor' })
      await estornar(b)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 120_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      // Voltaram 900: os 300 a mais pagam a cobrança que reabriu, e o resto dela sai por perda.
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([30_000, 0, 300])
      await tirarDaFila.perda(c.id)
      await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      await AVISOS.dinheiro(c, '2026-11-23 11:00:00', 110_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      // Entraram 1.100, voltaram 900 e 300 já tinham pago a cobrança: 100 usados a mais, e a gestão lê.
      expect([await mudou(), await saldo(k)]).toEqual([20_000, 0])
      expect((await avisosDe(k, `fin-credito-a-mais-${b}%`)).map((x) => x.corpo.replace(/\s/g, ' '))).toEqual([expect.stringContaining('R$ 100,00 já foram usados')])
    })
    it.each([['depois da resposta', false], ['antes da resposta', true]] as const)('11ª. o escritório já tinha devolvido a baixa, e o provedor também devolve, %s: o crédito dela que já pagou uma cobrança cai, e ela reabre', async (_n, antes) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 100_000, { entrou_por: 'provedor' })
      await estornar(b)
      if (antes) {
        // Dada por perdida, os 200 a mais da marca, dita a mesma, pagam a outra. No lugar da marca vem o boleto já devolvido, também dito o mesmo.
        const outra = await cobrar({ cliente_id: k, valor: 20_000 })
        await tirarDaFila.perda(c.id)
        await AVISOS.dinheiro(c, undefined, 120_000)
        ok(await responder((await pendente(c)).id, 'mesmo'))
        const { id } = await um(adm`select id from recebimento where escritorio_id = ${ESC} and parte_de = ${b} and arquivado_em is null`)
        ok(await f(fabia, 'recebimento.vincular', { recebimento_id: id, cobranca_id: outra.id }))
        expect([(await cobranca(outra.id)).situacao, await mudou()]).toEqual(['paga', 20_000])
        await AVISOS.devolvido(c)
        ok(await responder((await pendente(c)).id, 'mesmo'))
        expect([await mudou(), await saldo(k), (await cobranca(outra.id)).situacao]).toEqual([0, 0, 'emitida'])
        expect((await avisosDe(k, `fin-devolucao-dupla-${b}%`))[0]!.corpo).toContain(`${outra.numero} (R$`)
      } else {
        await boletoDe(c, 120_000)
        ok(await responder((await pendente(c)).id, 'mesmo'))
        const { id } = await um(adm`select id from recebimento where escritorio_id = ${ESC} and parte_de = ${b} and arquivado_em is null`)
        expect([(await recebimento(id)).cobranca_id, (await cobranca(c.id)).valor_pago, await mudou()]).toEqual([c.id, 200, 20_000])
        await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}`, valor: 1200 }))
        expect([(await cobranca(c.id)).valor_pago, await mudou(), await saldo(k)]).toEqual([0, 0, 0])
        expect((await avisosDe(k, `fin-devolucao-dupla-${b}%`))[0]!.corpo).toContain(`${c.numero} (R$`)
        // O mesmo aviso de novo não muda nada.
        await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}`, valor: 1200 }))
        expect([(await cobranca(c.id)).valor_pago, await mudou(), await avisosDe(k, `fin-devolucao-dupla-${b}%`)]).toEqual([0, 0, [expect.anything()]])
      }
    })
    it.each([['a marca é desfeita', false], ['a resposta é trocada', true]] as const)('11ª. devolvida pelo valor da marca, menor que a baixa, e %s: o que não voltou ao cliente é crédito dele', async (_n, troca) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 100_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      await estornar(b)
      expect([await mudou(), await saldo(k)]).toEqual([0, 0])
      if (troca) ok(await f(fabia, 'recebimento.trocar_resposta', { recebimento_id: b, resposta: 'outro', motivo: 'Eram dois' }))
      else await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      // Entraram 1.000 e voltaram 600: 400 ficaram com o escritório. Na troca, a marca é outro dinheiro, e paga a cobrança que reabriu.
      expect([await mudou(), await saldo(k), (await recebimento(b)).valor_estornado]).toEqual([troca ? 100_000 : 40_000, 40_000, 600])
      expect((await avisosDe(k, 'fin-%')).filter((x) => /R\$\s400,00 (dela )?não voltaram ao cliente/.test(x.corpo))).toHaveLength(1)
    })
    it.each([['o aviso chega devolvido', false, 90_000], ['devolvido depois da resposta', true, 90_000], ['depois da resposta, e no mesmo valor', true, 100_000]] as const)('11ª. o que o provedor devolve além do que o escritório devolveu sai no mês em que saiu, e trocar a resposta não o perde (%s)', async (_n, depois, valor) => {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      const mes = async (m: string) => (await um(adm`select financeiro_resultado(${ESC}, ${m}) as r`)).r.recebido_centavos as number
      const antes = [await mes('2026-11'), await mes('2026-12')]
      const caixa = async () => [(await mes('2026-11')) - antes[0]!, (await mes('2026-12')) - antes[1]!]
      const b = await baixa(c, valor, { entrou_por: 'provedor' })
      await estornar(b)
      const aviso_ = (e: string) => aviso(asaas.evento(e, c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}`, valor: 1000 }))
      if (depois) {
        await aviso_('PAYMENT_RECEIVED')
        ok(await responder((await pendente(c)).id, 'mesmo'))
      }
      dia('2026-12-02')
      await aviso_('PAYMENT_REFUNDED')
      if (!depois) ok(await responder((await pendente(c)).id, 'mesmo'))
      expect((await caixa()).map((x) => x + 0)).toEqual([100_000 - valor, valor - 100_000 + 0])
      // São dois: os do escritório entraram e voltaram em novembro, e os 1.000 do provedor voltaram em dezembro.
      ok(await f(fabia, 'recebimento.trocar_resposta', { recebimento_id: b, resposta: 'outro', motivo: 'Eram dois' }))
      expect(await caixa()).toEqual([100_000, -100_000])
    })
    it('11ª. depois da resposta, a sobra separada cobre a própria cobrança, e a marca cai: a baixa volta ao valor que a pessoa escreveu', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const a = await baixa(c, 60_000)
      const b = await baixa(c, 80_000, { entrou_por: 'provedor', confirmar_outro: 'Outra TED' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 90_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b }))
      await estornar(a)
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago]).toEqual([90_000, 0, 900])
      await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, (await recebimento(b)).valor]).toEqual([80_000, 0, 800, 800])
    })
    it('11ª. a baixa devolvida cobriu uma falta antiga, e o boleto diz menos: a parte que cobriu conta como usada, e a gestão lê o que faltou', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 50_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 30_000)
      ok(await responder((await pendente(c)).id, 'outro'))
      await tirarDaFila.perda(c.id)
      await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      await estornar(b)
      await AVISOS.dinheiro(c, '2026-11-23 11:00:00', 120_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      // Entraram 1.200: 500 já tinham voltado, 300 cobrem a falta antiga, e 400 são crédito.
      expect([await mudou(), await saldo(k)]).toEqual([70_000, 40_000])
      await estornar((await um(adm`select id from recebimento where escritorio_id = ${ESC} and parte_de = ${b} and situacao = 'nao_localizado' and arquivado_em is null`)).id)
      dia('2026-12-02')
      await fecharNovembro()
      await boletoDe(c, 100_000)
      await reabrirNovembro()
      ok(await responder((await pendente(c)).id, 'mesmo'))
      // Entraram 1.000, voltaram 900 e 300 cobriram: faltam 200, e nada disso é crédito.
      expect([await mudou(), await saldo(k)]).toEqual([10_000, 0])
      expect((await avisosDe(k, `fin-credito-a-mais-${b}%`)).map((x) => x.corpo.replace(/\s/g, ' '))).toEqual([expect.stringContaining('R$ 200,00 já foram usados')])
    })
    it.each([90_000, 30_000])('11ª. a sobra da baixa paga a própria cobrança, a marca diz %i centavos, e cai: a conta se refaz inteira, e ela volta ao valor que a pessoa escreveu', async (marca) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const a = await baixa(c, 60_000)
      const b = await baixa(c, 80_000, { entrou_por: 'provedor', confirmar_outro: 'Outra TED' })
      const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id
      await estornar(a)
      const dela = await recebimento(parte)
      if (!dela.cobranca_id) ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: c.id }))
      expect((await cobranca(c.id)).valor_pago).toBe(800)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', marca)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, await avisosDe(k, 'fin-credito-a-mais%')]).toEqual([marca, 0, marca / 100, []])
      await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      expect([await mudou(), await saldo(k), (await cobranca(c.id)).valor_pago, (await recebimento(b)).valor]).toEqual([80_000, 0, 800, 800])
    })
    it.each([60_000, 30_000, 20_000])('11ª. da baixa voltaram R$ 300, e o provedor diz que entraram %i centavos: a cobrança só fica com o que sobrou', async (entrou) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 130_000, { entrou_por: 'provedor' })
      await estornar(ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id)
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', entrou)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      const x = await cobranca(c.id)
      expect([await mudou(), await saldo(k), x.valor_pago, x.situacao]).toEqual([entrou - 30_000, 0, Math.max(0, entrou - 30_000) / 100, entrou > 30_000 ? 'paga_parcial' : 'emitida'])
    })
    it.each([['pela resposta', true], ['pelo aviso', false]] as const)('11ª. o crédito pagou uma cobrança que depois virou acordo, e o pagamento de origem foi devolvido (%s): fica anotado que ela está paga sem dinheiro', async (_n, pergunta) => {
      const k = await cliente()
      const [c, outra] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 50_000 })]
      let b: string
      if (pergunta) {
        b = await baixa(c, 120_000, { entrou_por: 'provedor' })
        await adm`update recebimento set entrou_por = null where id = ${b}`
      } else {
        await boletoDe(c, 120_000)
        b = (await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id} and arquivado_em is null`)).id
      }
      const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id
      ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: outra.id }))
      await tirarDaFila.acordo(outra.id)
      await aviso(asaas.evento('PAYMENT_REFUNDED', c.chave, { pago_em: '2026-11-20', id: `evt_sexta_${++n}`, valor: 1200 }))
      if (pergunta) ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([(await cobranca(c.id)).valor_pago, (await cobranca(outra.id)).valor_pago, ok(await f(fabia, 'cobranca.obter', { cobranca_id: outra.id })).pago_sem_dinheiro_centavos]).toEqual([0, 200, 20_000])
    })
    it('11ª. o provedor devolve o boleto que cobria o que uma cobrança em acordo já tinha como pago: a falta volta a ficar anotada nela', async () => {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await tirarDaFila.acordo(c.id)
      const falta = async () => ok(await f(fabia, 'cobranca.obter', { cobranca_id: c.id })).pago_sem_dinheiro_centavos
      await AVISOS.desfeito(c, '2026-11-23 10:00:00')
      expect(await falta()).toBe(60_000)
      await AVISOS.boleto(c)
      expect(await falta()).toBe(0)
      await AVISOS.devolvido(c)
      expect([await falta(), (await cobranca(c.id)).valor_pago]).toEqual([60_000, 600])
    })
    it.each([['inteiro na baixa', false], ['já separado', true]] as const)('11ª, E. o retido de uma marca antiga (%s), e o boleto de R$ 1.300 que se junta à baixa: o provedor confirmou, nada fica retido, e "nunca entrou" não tira', async (_n, separado) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const antes = await outrosMeses()
      const b = await baixa(c, 100_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, undefined, 130_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      const onde = separado ? (ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id as string) : b
      dia('2026-12-02')
      await fecharNovembro()
      await AVISOS.desfeito(c)
      await reabrirNovembro()
      expect(await retidos(k)).toBe(30_000)
      // O valor é o da baixa, dita do provedor: ele se junta a ela sem pergunta.
      await boletoDe(c, 130_000)
      expect((await recebimento(b)).id_externo).toBeTruthy()
      expect([await retidos(k), await saldo(k), (await outrosMeses()) - antes]).toEqual([0, 30_000, 130_000])
      recusada(await decidir(onde, false), 'Não há crédito retido')
      expect((await outrosMeses()) - antes).toBe(130_000)
    })
    it('11ª, E. "outro" sem sobra não avisa crédito de zero', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      await baixa(c, 50_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, undefined, 50_000)
      ok(await responder((await pendente(c)).id, 'outro'))
      expect([(await cobranca(c.id)).situacao, await saldo(k)]).toEqual(['paga', 0])
      expect((await avisosDe(k, 'fin-%')).filter((x) => /R\$\s0,00/.test(x.corpo))).toEqual([])
    })
    it('11ª, E. o que ficou pago sem dinheiro aparece na cobrança, para quem a abre, e some quando o pagamento chega', async () => {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      const ficha = async () => ok(await f(fabia, 'cobranca.obter', { cobranca_id: c.id }))
      await AVISOS.dinheiro(c, undefined, 60_000)
      await tirarDaFila.perda(c.id)
      expect((await ficha()).pago_sem_dinheiro_centavos).toBe(0)
      await AVISOS.desfeito(c)
      const x = await ficha()
      expect([x.pago_sem_dinheiro_centavos, JSON.stringify((await cobranca(c.id)).historico).replace(/\s/g, ' ')]).toEqual([60_000, expect.stringContaining('R$ 600,00')])
      await AVISOS.boleto(c)
      expect((await ficha()).pago_sem_dinheiro_centavos).toBe(0)
    })

    /** Contestada pelo cliente, no app dele. `segue`: a contestação e a pausa dela estão de pé, e a régua não pede nada. */
    const contestada = async (valor = 100_000) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor })
      ok(await f(await entrar(app, { escritorio_id: ESC, cliente_id: k }), 'cobranca.contestar', { cobranca_id: c.id, motivo: 'O valor veio duplicado' }))
      const segue = async (situacao: string, id = c.id) => {
        expect(await cobranca(id)).toMatchObject({ situacao, contestacao: { motivo: 'O valor veio duplicado' } })
        expect(await adm`select cobranca_id from pausa_regua where escritorio_id = ${ESC} and cliente_id = ${k} and dono = 'contestada' and encerrada_em is null`).toEqual([{ cobranca_id: id }])
        const agora_ = relogio.slice(0, 10)
        await andarEm('2027-01-20')
        dia(agora_)
        expect(await passos({ id })).toHaveLength(0)
      }
      return { k, c, segue }
    }
    it('11ª, B. o crédito abatido quita a contestada: ela segue, e o crédito devolvido a reabre parada', async () => {
      const { k, c, segue } = await contestada()
      const outra = await cobrar({ cliente_id: k, valor: 50_000 })
      const b = await baixa(outra, 150_000)
      const parte = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b })).id as string
      ok(await f(fabia, 'recebimento.vincular', { recebimento_id: parte, cobranca_id: c.id }))
      await segue('paga')
      await estornar(parte)
      await segue('emitida')
    })
    it('11ª, B. a conciliação do extrato quita a contestada: ela segue, e o estorno a reabre parada', async () => {
      const { c, segue } = await contestada(103_700)
      ok(await conciliar(await importar(`S11-${c.id}`, '20261118', 103_700, 'TED CLIENTE CONTESTADA'), c))
      await segue('paga')
      await estornar((await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id} and arquivado_em is null`)).id)
      await segue('emitida')
    })
    it('11ª, B. a resposta à dúvida e a troca dela quitam ou reabrem a contestada: ela segue', async () => {
      const { c, segue } = await contestada()
      const b = await baixa(c, 50_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      await segue('paga')
      ok(await trocar(b, 'outro'))
      await segue('paga')
      await AVISOS.desfeito(c)
      await segue('paga_parcial')
    })
    it('11ª, B. tirar a pausa sem dizer qual nunca tira a contestação, nem com uma pausa mais curta da equipe ao lado', async () => {
      const { c, segue } = await contestada()
      ok(await pausar(c, '2026-12-05'))
      ok(await pausar(c, null))
      await segue('emitida')
      recusada(await pausar(c, null), 'só a resposta a ele')
      await segue('emitida')
    })
    it.each(['aviso_formal', 'pausa_parcial'] as const)('11ª, B. %s pedido antes da contestação não se aprova depois dela, com o cartão já aberto na tela de alguém', async (medida) => {
      const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
      await adm`update cobranca set vencimento = '2026-10-05', aviso_formal_em = ${medida === 'pausa_parcial' ? '2026-11-05' : null} where escritorio_id = ${ESC} and id = ${c.id}`
      const pedido = await f(fernanda, 'suspensao.aplicar', { cobranca_id: c.id, medida })
      expect(pedido.status, JSON.stringify(pedido.corpo)).toBe(202)
      const antes = await cobranca(c.id)
      ok(await f(fabia, 'cobranca.contestar', { cobranca_id: c.id, motivo: 'O valor veio duplicado' }))
      const r = await f(fernanda, 'aprovacao.decidir', { cartao_id: pedido.corpo.cartao_id, decisao: 'aprovado' })
      // Recusado de vez: nem este cartão nem outro no lugar dele.
      expect([r.status, r.corpo.mensagem]).toEqual([422, expect.stringContaining('O cliente contestou')])
      const depois = await cobranca(c.id)
      expect([depois.aviso_formal_em, depois.pausa_parcial_em]).toEqual([antes.aviso_formal_em, antes.pausa_parcial_em])
      expect(await adm`select 1 from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${c.id}`).toHaveLength(0)
      expect((await um(adm`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${pedido.corpo.cartao_id}`)).status).toBe('cancelado')
    })
    it('11ª, B. o acordo herda a contestação, e quebrado o acordo a cobrança nova também', async () => {
      const { c, segue } = await contestada()
      const acordo = await comCartao(fabia, 'cobranca.propor_acordo', { cobranca_id: c.id, parcelas: 2, primeiro_vencimento: '2026-12-10' })
      await segue('em_acordo', acordo.id)
      dia('2027-01-20')
      const nova = (await comCartao(fabia, 'acordo.quebrar', { cobranca_id: acordo.id, vencimento: '2027-01-21', motivo: 'Não pagou' })) as { id: string }
      expect(await adm`select cobranca_id from pausa_regua where escritorio_id = ${ESC} and cliente_id = (select cliente_id from cobranca where escritorio_id = ${ESC} and id = ${c.id}) and dono = 'contestada' and encerrada_em is null`).toEqual([{ cobranca_id: nova.id }])
      expect(await cobranca(nova.id)).toMatchObject({ situacao: 'emitida', contestacao: { motivo: 'O valor veio duplicado' } })
      await andarEm('2027-02-10')
      expect(await passos(nova)).toHaveLength(0)
    })

    it('13ª, 4. o cartão do lote lista os dez maiores por valor, e a lista do lote mostra a data que sai agora', async () => {
      const valor = (i: number) => (i * 7 % 13 + 1) * 1_000_000 + i
      dia('2027-08-02')
      const lote = ok(await f(fabia, 'faturamento.preparar_lote', { competencia: '2027-08' })).lote_id as string
      // Treze clientes a mais, fora da ordem do valor, com o vencimento de quando o lote foi preparado.
      const ks: string[] = []
      for (let i = 0; i < 13; i++) {
        const k = await cliente()
        ks.push(k)
        await adm`update cliente set nome = ${`Lote ${String(i).padStart(2, '0')} ${k}`} where escritorio_id = ${ESC} and id = ${k}`
        await adm`insert into lote_item select (jsonb_populate_record(x, ${adm.json({ id: `li-${k}`, cliente_id: k, valor_centavos: valor(i), vencimento: '2027-08-07' })})).* from lote_item x where escritorio_id = ${ESC} and lote_id = ${lote} and situacao = 'incluido' order by id limit 1`
      }
      try {
        dia('2027-08-12')
        const r = await f(fabia, 'faturamento.aprovar_lote', { lote_id: lote })
        expect(r.status, JSON.stringify(r.corpo)).toBe(202)
        const { resumo_humano } = await um(adm`select resumo_humano from cartao_aprovacao where id = ${r.corpo.cartao_id}`)
        const nomes = [...resumo_humano.matchAll(/(Lote \d\d [^,;]+), R\$/g)].map((m: RegExpMatchArray) => m[1])
        const maiores = ks.map((k, i) => ({ nome: `Lote ${String(i).padStart(2, '0')} ${k}`, v: valor(i) })).sort((a, b) => b.v - a.v).slice(0, 10).map((x) => x.nome)
        expect(nomes).toEqual(maiores)
        expect(resumo_humano).toContain('As 10 maiores: ')
        // A lista que o cartão cita mostra, de cada cliente, o valor e a data que vão ao provedor.
        const itens: Record<string, any>[] = []
        for (let cursor: string | null = null, primeira = true; primeira || cursor; primeira = false) {
          const p: Record<string, any> = ok(await f(fabia, 'lote_faturamento.obter', { lote_id: lote, situacao: 'incluido', limite: 10, ...(cursor ? { cursor } : {}) }))
          itens.push(...p.itens)
          cursor = p.proximo ?? null
        }
        const datas = itens.map((i) => i.vencimento).sort()
        expect(itens.filter((i) => ks.includes(i.cliente_id)).map((i) => [i.valor_centavos, i.vencimento]).sort()).toEqual(ks.map((_k, i) => [valor(i), '2027-08-17']).sort())
        for (const d of new Set(datas)) expect(resumo_humano).toContain(`${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)} (${datas.filter((x) => x === d).length})`)
        ok(await f(fernanda, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'recusado', comentario: 'Só para ler' }))
      } finally {
        await adm`update lote_faturamento set arquivado_em = now() where escritorio_id = ${ESC} and id = ${lote}`
      }
    })

    /** Com um passo que pede cartão no dia do vencimento, e o cliente com as conversas dadas, da mais antiga para a mais nova. */
    const comLembrete = async (nomes: string[], fazer: (x: { k: string; c: Awaited<ReturnType<typeof cobrar>>; conversas: string[]; cartao: () => Promise<Record<string, any>>; aprovar: (id: string) => Promise<Chamada>; saiu: () => Promise<Record<string, any>[]> }) => Promise<void>) => {
      const { regua } = await um(adm`select regua from politica_financeira where escritorio_id = ${ESC}`)
      await adm`update politica_financeira set regua = ${adm.json([{ id: 'onze', dias: 0, canal: 'whatsapp', tom: 'formal', texto: 'Olá, {{contato}}. Segue o lembrete.', quem: 'cartao', ativo: true }])} where escritorio_id = ${ESC}`
      try {
        const k = await cliente()
        const conversas = nomes.map((_, i) => `cv-${k}-${i}`)
        for (const [i, nome] of nomes.entries()) {
          await adm`insert into pessoa select (jsonb_populate_record(p, ${adm.json({ id: `ps-${k}-${i}`, nome })})).* from pessoa p where escritorio_id = ${ESC} and id = (select pessoa_id from conversa where escritorio_id = ${ESC} and id = 'cv9')`
          await adm`insert into conversa select (jsonb_populate_record(v, ${adm.json({ id: conversas[i]!, cliente_id: k, pessoa_id: `ps-${k}-${i}`, ultima_mensagem_em: `2026-11-2${i}T12:00:00Z`, arquivado_em: null })})).* from conversa v where escritorio_id = ${ESC} and id = 'cv9'`
        }
        const c = await cobrar({ cliente_id: k, valor: 100_000, vencimento: '2026-11-23' })
        await fazer({
          k, c, conversas,
          cartao: async () => um(adm`select k.* from cartao_aprovacao k join passo_regua p on p.escritorio_id = k.escritorio_id and p.cartao_id = k.id where p.escritorio_id = ${ESC} and p.cobranca_id = ${c.id}`),
          aprovar: (id) => f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' }),
          saiu: async () => [...(await adm`select conversa_id, corpo from mensagem where escritorio_id = ${ESC} and extras->>'cobranca_id' = ${c.id}`)],
        })
      } finally {
        await adm`update politica_financeira set regua = ${adm.json(regua)} where escritorio_id = ${ESC}`
      }
    }
    it('11ª, D. o lembrete vai à conversa mais recente não arquivada, com o nome do contato dela', async () =>
      comLembrete(['Lucas Prado', 'Marina Reis'], async ({ conversas, cartao, aprovar, saiu }) => {
        await adm`update conversa set arquivado_em = now() where escritorio_id = ${ESC} and id = ${conversas[1]!}`
        await andarEm('2026-11-23')
        const k = await cartao()
        expect([k.argumentos.congelado.conversa_id, k.resumo_humano]).toEqual([conversas[0], expect.stringMatching(/na conversa com Lucas Prado[^]*Olá, Lucas\./)])
        // Já no pedido da fila, e não só no que a operação mostra: na categoria automática não há cartão.
        expect(k.argumentos.entrada.texto).toBe('Olá, Lucas. Segue o lembrete.')
        ok(await aprovar(k.id))
        expect(await saiu()).toEqual([{ conversa_id: conversas[0], corpo: expect.stringContaining('Olá, Lucas.') }])
      }))
    it('11ª, D. a conversa arquivada depois do cartão: ele não sai, e o novo tem a conversa e o nome certos', async () =>
      comLembrete(['Lucas Prado', 'Marina Reis'], async ({ conversas, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        const primeiro = await cartao()
        expect(primeiro.resumo_humano).toContain('Olá, Marina.')
        await adm`update conversa set arquivado_em = now() where escritorio_id = ${ESC} and id = ${conversas[1]!}`
        const r = await aprovar(primeiro.id)
        expect([r.status, r.corpo.codigo, await saiu()]).toEqual([409, 'VERSAO_DESATUALIZADA', []])
        const segundo = await cartao()
        expect([segundo.id, segundo.resumo_humano.includes('Marina'), segundo.resumo_humano]).toEqual([r.corpo.detalhes.cartao_novo, false, expect.stringMatching(/na conversa com Lucas Prado[^]*Olá, Lucas\./)])
        ok(await aprovar(segundo.id))
        expect(await saiu()).toEqual([{ conversa_id: conversas[0], corpo: expect.stringContaining('Olá, Lucas.') }])
      }))
    /** Quem recebe pela conversa passa a ser outra pessoa. */
    const trocarContato = async (conversa: string, k: string, nome: string) => {
      const id = `ps-${k}-${nome}`
      await adm`insert into pessoa select (jsonb_populate_record(p, ${adm.json({ id, nome })})).* from pessoa p where escritorio_id = ${ESC} and id = (select pessoa_id from conversa where escritorio_id = ${ESC} and id = 'cv9')`
      await adm`update conversa set pessoa_id = ${id} where escritorio_id = ${ESC} and id = ${conversa}`
    }
    const editar = (id: string, texto: string) => f(fabia, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado', argumentos_editados: { texto } })
    it('13ª, 1. o que a pessoa aprovou sai letra por letra, também com o nome do contato antigo no texto que ela escreveu', async () =>
      comLembrete(['Lucas Prado'], async ({ k, conversas, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        await trocarContato(conversas[0]!, k, 'Marina Reis')
        const r = await aprovar((await cartao()).id)
        expect(r.status).toBe(409)
        const novo = await cartao()
        expect(novo.argumentos.entrada.texto).toBe('Olá, Marina. Segue o lembrete.')
        const escrito = 'Olá Marina, o Lucas saiu; segue a cobrança'
        ok(await editar(novo.id, escrito))
        const [m] = await saiu()
        expect(m!.corpo.split('\nBoleto:')[0]).toBe(escrito)
      }))
    it('13ª, 1. o contato muda duas vezes antes da aprovação: a saudação de cada cartão é a de quem recebe', async () =>
      comLembrete(['Lucas Prado'], async ({ k, conversas, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        for (const nome of ['Marina Reis', 'Otávio Luz']) {
          await trocarContato(conversas[0]!, k, nome)
          expect((await aprovar((await cartao()).id)).status).toBe(409)
          expect((await cartao()).argumentos.entrada.texto).toBe(`Olá, ${nome.split(' ')[0]}. Segue o lembrete.`)
        }
        ok(await aprovar((await cartao()).id))
        expect((await saiu()).map((m) => m.corpo.split('\n')[0])).toEqual(['Olá, Otávio. Segue o lembrete.'])
      }))
    it.each([['ganhou canal', 'a_escrever'], ['foi arquivada, e era a única', 'sem_conversa']])('13ª, 5. a conversa %s depois do cartão: ele cai com o motivo, o passo fica %s, e a gestão é avisada', async (_caso, situacao) =>
      comLembrete(['Lucas Prado'], async ({ k, c, conversas, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        const { id } = await cartao()
        const canal = `cn-${k}`
        if (situacao === 'a_escrever') {
          await adm`insert into canal (escritorio_id, id, conector, nome, endereco, ref_externa, situacao, setores_atendidos, conectado_em) values (${ESC}, ${canal}, 'whatsapp_web', 'Financeiro', '554133330078', ${canal}, 'conectado', '{gestao_atendimento}', now())`
          await adm`update conversa set canal_id = ${canal} where escritorio_id = ${ESC} and id = ${conversas[0]!}`
        } else await adm`update conversa set arquivado_em = now() where escritorio_id = ${ESC} and id = ${conversas[0]!}`
        const r = await aprovar(id)
        expect([r.status, r.corpo.codigo, r.corpo.mensagem]).toEqual([422, 'REGRA_DE_NEGOCIO', expect.stringMatching(/^Este cartão foi cancelado: /)])
        expect(await um(adm`select status, comentario from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)).toEqual({ status: 'cancelado', comentario: expect.stringContaining('O lembrete não sai mais por aqui') })
        const passo = await um(adm`select id, situacao, extras from passo_regua where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)
        expect(passo.situacao).toBe(situacao)
        if (situacao === 'a_escrever') expect(passo.extras).toMatchObject({ tipo: 'lembrete', texto: 'Olá, Lucas. Segue o lembrete.', porque: expect.stringContaining('WhatsApp ou e-mail') })
        const avisos = await adm`select titulo from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-${passo.id}%`}`
        expect([avisos.length, avisos[0]!.titulo]).toEqual([1, expect.stringContaining('Lembrete de cobrança não enviado')])
        // Decidir de novo não repete nada, e uma pessoa registra o que escreveu.
        expect((await aprovar(id)).status).not.toBe(200)
        expect(await adm`select 1 from notificacao where escritorio_id = ${ESC} and id like ${`fin-regua-${passo.id}%`}`).toHaveLength(1)
        if (situacao === 'a_escrever') ok(await f(fernanda, 'cobranca.resolver_lembrete', { cobranca_id: c.id, passo_id: passo.id, desfecho: 'escrito' }))
        expect(await saiu()).toEqual([])
      }))
    /** Transferida pela ferramenta do CRM. O aviso ao cliente é gravado na antiga, e pode ter hora depois da nova. */
    const transferir = async (id: string) => {
      const { setor_id } = await um(adm`select setor_id from conversa where escritorio_id = ${ESC} and id = ${id}`)
      const { transferidas } = ok(await f(fernanda, 'conversa.transferir', { conversa_ids: [id], setor: setor_id === 'fiscal' ? 'contabil' : 'fiscal' }))
      const nova = transferidas[0].conversa_id as string
      await adm`update conversa set ultima_mensagem_em = (select ultima_mensagem_em + interval '1 second' from conversa where escritorio_id = ${ESC} and id = ${nova}) where escritorio_id = ${ESC} and id = ${id}`
      return nova
    }
    it('12ª. a conversa transferida não recebe o lembrete: ele vai à que continua dela', async () =>
      comLembrete(['Marina Reis'], async ({ conversas, cartao, aprovar, saiu }) => {
        const nova = await transferir(conversas[0]!)
        await andarEm('2026-11-23')
        const k = await cartao()
        expect(k.argumentos.congelado.conversa_id).toBe(nova)
        ok(await aprovar(k.id))
        expect(await saiu()).toEqual([{ conversa_id: nova, corpo: expect.stringContaining('Olá, Marina.') }])
      }))
    it('12ª. transferida, e a que continua dela arquivada: o lembrete vai a outra conversa do cliente, com o nome certo já no pedido', async () =>
      comLembrete(['Lucas Prado', 'Marina Reis'], async ({ conversas, cartao, aprovar, saiu }) => {
        const nova = await transferir(conversas[1]!)
        await adm`update conversa set arquivado_em = now() where escritorio_id = ${ESC} and id = ${nova}`
        await andarEm('2026-11-23')
        const k = await cartao()
        expect([k.argumentos.congelado.conversa_id, k.argumentos.entrada.texto]).toEqual([conversas[0], 'Olá, Lucas. Segue o lembrete.'])
        ok(await aprovar(k.id))
        expect(await saiu()).toEqual([{ conversa_id: conversas[0], corpo: expect.stringContaining('Olá, Lucas.') }])
      }))
    it('12ª. transferida depois do cartão: ele não sai, e o novo mostra e usa a conversa que continua', async () =>
      comLembrete(['Marina Reis'], async ({ conversas, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        const primeiro = await cartao()
        const nova = await transferir(conversas[0]!)
        const r = await aprovar(primeiro.id)
        expect([r.status, r.corpo.codigo, await saiu()]).toEqual([409, 'VERSAO_DESATUALIZADA', []])
        const segundo = await cartao()
        expect([segundo.id, segundo.argumentos.congelado.conversa_id]).toEqual([r.corpo.detalhes.cartao_novo, nova])
        ok(await aprovar(segundo.id))
        expect((await saiu()).map((m) => m.conversa_id)).toEqual([nova])
      }))
    it('12ª. na categoria automática, sem cartão, o lembrete também vai à que continua da transferida', async () =>
      comLembrete(['Marina Reis'], async ({ conversas, k, saiu }) => {
        const { configuracao } = await um(adm`select configuracao from escritorio where id = ${ESC}`)
        await adm`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${adm.json({ envio_ao_cliente: { cobranca_honorarios: 'automatico' }, envio_pilotos: [k] })} where id = ${ESC}`
        try {
          const nova = await transferir(conversas[0]!)
          await andarEm('2026-11-23')
          expect((await saiu()).map((m) => m.conversa_id)).toEqual([nova])
        } finally {
          await adm`update escritorio set configuracao = ${adm.json(configuracao)} where id = ${ESC}`
        }
      }))
    it('11ª, E. um pagamento em parte antes de aprovar não prende o cartão: nasce outro, com o valor de agora e sem o boleto antigo', async () =>
      comLembrete(['Lucas Prado'], async ({ c, cartao, aprovar, saiu }) => {
        await andarEm('2026-11-23')
        const primeiro = await cartao()
        await baixa(c, 40_000)
        for (let i = 0; i < 2; i++) await rodarEmissao(c.id)
        const r = await aprovar(primeiro.id)
        expect([r.status, r.corpo.codigo, await saiu()], JSON.stringify(r.corpo)).toEqual([409, 'VERSAO_DESATUALIZADA', []])
        const segundo = await cartao()
        expect(segundo.resumo_humano.replace(/\s/g, ' ')).toMatch(/R\$ 600,00 em aberto; sem boleto nem Pix valendo/)
        ok(await aprovar(segundo.id))
        expect(await saiu()).toHaveLength(1)
      }))

    it.each([
      ['acordo', 'mesmo', { pago: [80_000, 0], credito: 20_000 }, 100_000], ['acordo', 'outro', { pago: [80_000, 20_000], credito: 50_000 }, 150_000],
      ['perda', 'mesmo', { pago: [80_000], credito: 20_000 }, 100_000], ['perda', 'outro', { pago: [80_000], credito: 70_000 }, 150_000],
    ] as const)('10ª, 1. o boleto pago entra inteiro, e nada dele fica retido: baixa de R$ 500, marca de R$ 300, %s do resto, e a resposta "%s"', async (saida, resposta, certo, entrou) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 50_000, { entrou_por: 'provedor' })
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 30_000)
      ok(await responder((await pendente(c)).id, 'outro'))
      await tirarDaFila[saida](c.id)
      await AVISOS.boleto(c)
      expect([(await contas(k)).pago[0], await retidos(k)]).toEqual([80_000, 0])
      const { id } = await doCliente(k)
      // Nem a gestão reduz o que o provedor confirmou.
      for (const x of [id, b]) expect((await decidir(x, false)).status).toBe(422)
      ok(await responder(id, resposta))
      const agora = await contas(k)
      expect([{ pago: agora.pago, credito: agora.credito }, await mudou(), await retidos(k)]).toEqual([certo, entrou, 0])
    })
    it('10ª, 1. a marca corrigida que pode ser a baixa do acordo: respondida "mesmo", conta uma vez; desfeita, fica só a baixa, e a falta volta a ficar anotada', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await tirarDaFila.acordo(c.id)
      const [novo] = await adm`select sucessora_id as id from cobranca where escritorio_id = ${ESC} and id = ${c.id}`
      const [p] = await adm`select id from parcela where escritorio_id = ${ESC} and cobranca_id = ${novo!.id} order by numero limit 1`
      ok(await f(fabia, 'recebimento.baixar', { cobranca_id: novo!.id, parcela_id: p!.id, valor_centavos: 20_000, pago_em: '2026-11-18', meio: 'TED', pagador: 'Cliente', comprovante: 'c.pdf', entrou_por: 'fora' }))
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 100_000)
      expect(await retidos(k)).toBe(0)
      ok(await responder((await doCliente(k)).id, 'mesmo'))
      expect([await contas(k), await mudou()]).toEqual([{ pago: [60_000, 20_000], credito: 20_000 }, 100_000])
      await AVISOS.desfeito(c, '2026-11-23 11:00:00')
      expect([await contas(k), await mudou(), await retidos(k)]).toEqual([{ pago: [60_000, 20_000], credito: 0 }, 20_000, 0])
      // E o próximo pagamento cobre primeiro o que voltou a faltar. A baixa foi dita "por fora": o boleto não é ela.
      await AVISOS.boleto(c)
      expect([await contas(k), await mudou()]).toEqual([{ pago: [60_000, 40_000], credito: 20_000 }, 120_000])
    })
    it.each([['acordo', 'desfeito'], ['perda', 'desfeito'], ['acordo', 'devolvido'], ['perda', 'devolvido']] as const)('10ª. %s do resto, e o provedor diz "%s": a gestão lê quanto a cobrança tem como pago sem dinheiro', async (saida, como) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 60_000)
      await tirarDaFila[saida](c.id)
      await AVISOS[como](c)
      expect([(await contas(k)).pago[0], await mudou()]).toEqual([60_000, 0])
      expect((await avisosDe(k, 'fin-%')).filter((x) => x.corpo.includes('Faltam R$ 600,00'))).toHaveLength(1)
    })
    it('10ª. a baixa que cobria também uma cobrança com acordo cai com o boleto devolvido: a falta volta a ficar anotada, e a gestão lê quanto', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      // Baixa antiga, sem dizer por onde entrou: a devolução do boleto pergunta se é ela.
      await adm`update recebimento set entrou_por = null where escritorio_id = ${ESC} and id = ${await baixa(c, 50_000)}`
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 30_000)
      ok(await responder((await pendente(c)).id, 'outro'))
      await tirarDaFila.acordo(c.id)
      await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 100_000)
      ok(await responder((await doCliente(k)).id, 'mesmo'))
      expect((await contas(k)).pago[0]).toBe(80_000)
      try {
        dia('2026-12-02')
        await fecharNovembro()
        await AVISOS.devolvido(c)
        ok(await responder((await doCliente(k)).id, 'mesmo'))
        const [falta] = await adm`select sum((a->>'centavos')::int)::int as centavos from recebimento r, jsonb_array_elements(r.extras->'ficou_pago'->'alocacao') a where r.escritorio_id = ${ESC} and r.cliente_id = ${k}`
        expect([(await contas(k)).pago[0], falta!.centavos]).toEqual([80_000, 30_000])
        expect((await avisosDe(k, 'fin-estorno-%')).filter((x) => x.corpo.includes('Faltam R$ 300,00'))).toHaveLength(1)
      } finally {
        await reabrirNovembro()
      }
    })
    it.each([['aberto', false], ['fechado', true]] as const)('10ª, 2. o retido é calculado, e não somado: a segunda marca de R$ 1.300 desfeita, com o mês %s, deixa intacto o que entrou de verdade', async (_n, segundo_fechado) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 120_000)
      const marcaEDesfaz = async (hora: string, fecha: boolean) => {
        dia('2026-11-23')
        await AVISOS.dinheiro(c, `2026-11-23 ${hora}:00:00`, 130_000)
        ok(await responder((await pendente(c)).id, 'mesmo'))
        dia('2026-12-02')
        if (fecha) await fecharNovembro()
        await AVISOS.desfeito(c, `2026-11-23 ${hora}:30:00`)
      }
      try {
        await marcaEDesfaz('09', true)
        expect([await retidos(k), await saldo(k)]).toEqual([10_000, 20_000])
        await reabrirNovembro()
        await marcaEDesfaz('10', segundo_fechado)
        expect([await retidos(k), await saldo(k), (await recebimento(b)).valor]).toEqual(segundo_fechado ? [10_000, 20_000, 1300] : [0, 20_000, 1200])
        const r = await decidir(b, false)
        expect([r.status, await saldo(k), await retidos(k)]).toEqual([segundo_fechado ? 200 : 422, 20_000, 0])
        if (segundo_fechado) await reabrirNovembro()
        else expect(await mudou()).toBe(120_000)
        expect((await recebimento(b)).valor).toBe(1200)
      } finally {
        await reabrirNovembro()
      }
    })
    it('10ª, 2. com outra marca na baixa, "nunca entrou" espera: é o que o provedor diz agora', async () => {
      const { k, c, b } = await comRetido()
      try {
        await reabrirNovembro()
        await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 120_000)
        ok(await responder((await pendente(c)).id, 'mesmo'))
        expect(await retidos(k)).toBe(20_000)
        recusada(await decidir(b, false), 'desfaça a marca no painel')
        ok(await decidir(b, true))
        expect([await saldo(k), (await recebimento(b)).valor]).toEqual([20_000, 1200])
      } finally {
        await reabrirNovembro()
      }
    })
    it.each([['desfeita', false], ['desfeita, com o mês dela já fechado', true], ['trocada por outra', null]] as const)('13ª, 3. a marca sem baixa cria crédito, ele volta ao cliente, e ela é %s: a gestão lê quanto saiu a mais do que entrou', async (_n, fecha) => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      await AVISOS.dinheiro(c, '2026-11-23 09:00:00', 120_000)
      const { id } = await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id} and arquivado_em is null`)
      await estornar(ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: id })).id)
      try {
        if (fecha) {
          dia('2026-12-02')
          await fecharNovembro()
        }
        if (fecha === null) await AVISOS.dinheiro(c, '2026-11-23 10:00:00', 100_000)
        else await AVISOS.desfeito(c, '2026-11-23 09:30:00')
        if (!fecha) expect([await mudou(), await saldo(k)]).toEqual([fecha === null ? 80_000 : -20_000, 0])
        const lidos = (await avisosDe(k, `fin-%desfeito-${id}%`)).concat(await avisosDe(k, `fin-outra-marca-${id}%`))
        expect(lidos.map((x) => x.corpo.replace(/\s/g, ' '))).toEqual([expect.stringContaining('voltaram ao cliente R$ 200,00 a mais do que entrou')])
      } finally {
        if (fecha) await reabrirNovembro()
      }
    })
    it('13ª, 3. o escritório anotou uma devolução maior do que a do provedor, e é a mesma: a gestão lê a diferença', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const b = await baixa(c, 120_000, { entrou_por: 'provedor' })
      await estornar(b)
      await AVISOS.devolvido(c)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      expect([await mudou(), await saldo(k)]).toEqual([-20_000, 0])
      expect((await avisosDe(k, `fin-devolucao-dupla-${b}%`)).map((x) => x.corpo.replace(/\s/g, ' '))).toEqual([expect.stringContaining('R$ 200,00 a mais do que entrou')])
    })
    it('13ª, 2. a baixa volta inteira ao que era antes da marca, e a sobra que ela tinha não vira crédito duas vezes', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      const mudou = await marcar()
      const menor = await baixa(c, 40_000)
      const b = await baixa(c, 120_000, { entrou_por: 'provedor', confirmar_outro: 'É outro pagamento' })
      /** A marca que vale agora é a baixa do provedor. */
      const marcaMesma = async (hora: string, valor: number) => {
        dia('2026-11-23')
        await AVISOS.dinheiro(c, `2026-11-23 ${hora}:00:00`, valor)
        const r = await pendente(c)
        expect(r.talvez_igual_a).toBe(b)
        ok(await responder(r.id, 'mesmo'))
      }
      try {
        await marcaMesma('09', 150_000)
        dia('2026-12-02')
        await fecharNovembro()
        await AVISOS.desfeito(c, '2026-11-23 09:30:00')
        await reabrirNovembro()
        await marcaMesma('10', 160_000)
        const { id: sobra } = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b }))
        await estornar(menor)
        const retido = await um(adm`select id from recebimento where escritorio_id = ${ESC} and (id = ${b} or parte_de = ${b}) and credito_retido > 0 and arquivado_em is null`)
        expect([b, sobra]).toContain(retido.id)
        ok(await decidir(retido.id, true))
        await AVISOS.desfeito(c, '2026-11-23 10:30:00')
        expect([await mudou(), (await cobranca(c.id)).valor_pago, await saldo(k)]).toEqual([150_000, 1000, 50_000])
      } finally {
        await reabrirNovembro()
      }
    })
    it.each([['abatida noutra cobrança', false, 240_000, 120_000], ['devolvida ao cliente', true, 220_000, 120_000]] as const)('10ª, 3. trocar a resposta não cria de novo a sobra que já foi %s', async (_n, devolve, entrou, credito) => {
      const k = await cliente()
      const [c, outra] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 30_000 })]
      const mudou = await marcar()
      const b = await baixa(c, 120_000)
      await AVISOS.dinheiro(c, undefined, 120_000)
      ok(await responder((await pendente(c)).id, 'mesmo'))
      const { id } = ok(await f(fabia, 'recebimento.separar_excedente', { recebimento_id: b }))
      if (devolve) await estornar(id)
      else ok(await f(fabia, 'recebimento.vincular', { recebimento_id: id, cobranca_id: outra.id }))
      ok(await trocar(b, 'outro'))
      expect([await mudou(), await saldo(k), (await recebimento(b)).excedente]).toEqual([entrou, credito, 0])
      expect(await adm`select 1 from evento where escritorio_id = ${ESC} and resultado_ref = ${b} and texto like '%já tinham sido usados%'`).toHaveLength(1)
    })

    it('7. a conciliação errada é desfeita depois de o crédito já ter voltado ao cliente: a gestão é avisada, com o valor', async () => {
      const k = await cliente()
      const c = await cobrar({ cliente_id: k, valor: 100_000 })
      await AVISOS.boleto(c)
      const ted = await importar(`L8T${n}`, '20261120', 100_000, 'CREDITO EM CONTA')
      let r = await conciliar(ted, c)
      if (r.status === 422) r = await conciliar(ted, c, { mesmo_dinheiro: true })
      ok(r)
      const repasse = await importar(`L8R${n}`, '20261121', 99_801, 'CREDITO EM CONTA')
      r = await conciliar(repasse, c)
      if (r.status === 422) r = await conciliar(repasse, c, { mesmo_dinheiro: false })
      ok(r)
      const credito = (await um(adm`select id from recebimento where escritorio_id = ${ESC} and lancamento_id = ${repasse}`)).id
      await estornar(credito)
      await comCartao(fabia, 'conciliacao.desfazer', { lancamento_id: ted, motivo: 'Linha errada' })
      expect(await avisos(`fin-devolvido-boleto-${credito}%`)).toMatchObject([{ corpo: expect.stringContaining('998,01') }])
    })
  })
  it('7. a tarifa continua nas tarifas quando o pagamento é devolvido inteiro', async () => {
    const c = await cobrar({ cliente_id: await cliente(), valor: 100_000 })
    const antes = (await resultado()).tarifas_centavos!
    await AVISOS.boleto(c)
    await estornar((await um(adm`select id from recebimento where escritorio_id = ${ESC} and cobranca_id = ${c.id}`)).id)
    expect((await resultado()).tarifas_centavos! - antes).toBe(199)
  })
  it('8. montar a pergunta não trava o recebimento nem a cobrança dos outros clientes', async () => {
    const [x, y] = [await cobrar({ cliente_id: await cliente(), valor: 56_100 }), await cobrar({ cliente_id: await cliente('Zulmira Um Tecidos'), valor: 56_100 })]
    const by = await baixa(y, 56_100)
    const l = await importar('S8', '20261118', 56_100, 'CREDITO EM CONTA')
    await adm.begin(async (tx) => {
      await tx`select 1 from recebimento where escritorio_id = ${ESC} and id = ${by} for update`
      await tx`select 1 from cobranca where escritorio_id = ${ESC} and id = ${y.id} for update`
      recusada(await conciliar(l, x), 'Zulmira')
    })
  })
  it('o crédito derruba os cartões abertos da régua, avisa uma vez, e a 2ª via o mostra a quem pede', async () => {
    await reguaLigada()
    const k = await cliente()
    const [c, d] = [await cobrar({ cliente_id: k, valor: 100_000 }), await cobrar({ cliente_id: k, valor: 40_000 })]
    await adm`insert into passo_regua (escritorio_id, id, cobranca_id, cliente_id, passo, dias, vencimento, situacao) values (${ESC}, ${`pr-${k}`}, ${c.id}, ${k}, 'D+5', 5, '2026-12-10', 'cartao')`
    await baixa(d, 45_000)
    expect((await um(adm`select situacao from passo_regua where escritorio_id = ${ESC} and id = ${`pr-${k}`}`)).situacao).toBe('expirado')
    await adm`update passo_regua set situacao = 'cartao' where escritorio_id = ${ESC} and id = ${`pr-${k}`}`
    await AVISOS.boleto(d)
    expect((await um(adm`select situacao from passo_regua where escritorio_id = ${ESC} and id = ${`pr-${k}`}`)).situacao).toBe('expirado')
    const via = { cobranca_id: c.id, pagar_em: '2026-12-18' }
    const q = await f(fabia, 'cobranca.segunda_via', via)
    recusada(q, 'de crédito no escritório', 'apesar_do_credito')
    ok(await f(fabia, 'cobranca.segunda_via', { ...via, apesar_do_credito: 'O cliente quer usar o crédito em janeiro' }))
    expect(await adm`select 1 from evento where escritorio_id = ${ESC} and resultado_ref = ${c.id} and texto like '%usar o crédito em janeiro%'`).toHaveLength(1)
    for (const d2 of ['2026-12-15', '2026-12-20', '2026-12-28']) {
      dia(d2)
      await andarRegua(base, { escritorio_id: ESC })
    }
    expect(await avisos(`fin-regua-credito-${c.id}%`)).toHaveLength(1)
  })
})

describe('isolamento entre escritórios', () => {
  it('o outro escritório não lê, não escreve e não recebe aviso deste', async () => {
    const c = await cobrar()
    const outro = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
    expect((await f(outro, 'cobranca.obter', { cobranca_id: c.id })).corpo.resultado).toBe('erro')
    expect(ok(await f(outro, 'cobranca.listar', { limite: 200 })).itens.map((i: { id: string }) => i.id)).not.toContain(c.id)
    for (const [n, e] of [['cobranca.cancelar', { cobranca_id: c.id, motivo: 'Invasão' }], ['recebimento.baixar', { cobranca_id: c.id, valor_centavos: 1, pago_em: '2026-11-23', meio: 'x', pagador: 'x', comprovante: 'x', entrou_por: 'fora' }], ['conexao_cobranca.configurar', { conexao_id: conexao.id, provedor: 'asaas', nome: 'x', ambiente: 'teste', situacao: 'pausada' }]] as const)
      expect((await f(outro, n, e)).corpo, n).toMatchObject({ resultado: 'erro', codigo: 'NAO_ENCONTRADO' })
    // O job com o escritório trocado não acha nada: o recorte é do banco.
    await emitir(base, { escritorio_id: 'esc-horizonte', emissao_id: c.emissao })
    // Um aviso na conexão do outro escritório, com a chave deste, não toca nesta cobrança.
    ok(await f(outro, 'conexao_cobranca.configurar', { provedor: 'asaas', nome: 'Deles', ambiente: 'teste', situacao: 'ativa', conexao_ref: 'cx-2', webhook_segredo_hash: hashDeSegredo('deles') }))
    const [l] = ok(await f(outro, 'conexao_cobranca.listar', {}))
    expect(await webhook(asaas.evento('PAYMENT_RECEIVED', c.chave), { caminho: l.webhook_caminho })).toBe(401)
    expect(await webhook(asaas.evento('PAYMENT_RECEIVED', c.chave), { caminho: l.webhook_caminho, segredo: 'deles' })).toBe(200)
    const [ev] = await adm`select id from evento_provedor where escritorio_id = 'esc-horizonte'`
    await processarAviso(base, { escritorio_id: 'esc-horizonte', evento_id: ev!.id })
    expect((await cobranca(c.id)).situacao).toBe('emitida')
    expect(await adm`select situacao from recebimento where escritorio_id = 'esc-horizonte' and id_externo is not null`).toEqual([{ situacao: 'nao_localizado' }])
  })
  it('a cadeia de eventos confere depois de tudo', async () => {
    const r = await f(fernanda, 'auditoria.verificar_cadeia', {})
    expect(r.corpo.dados).toMatchObject({ ok: true })
  })
})
