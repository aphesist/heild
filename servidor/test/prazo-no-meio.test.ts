import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, comEscritorioNoPrazo, criarProcessos, FornecedorDemonstracao, prazoDoPedido, type PrazoDoPedido } from '@heild/processos'
import { criarApp } from '../src/app.ts'
import { authAdminMemoria, definirAuthAdmin } from '../src/auth/contas.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { comPrazoDoPedido, noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { traduzir } from '../src/executor/executor.ts'
import { banco, chave, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * A resposta nunca diz "nada foi gravado" com algo gravado. O tempo acaba logo depois da primeira gravação do
 * pedido (ou dentro dela), e cada rota que faz mais de uma transação diz o que ficou; repetir completa.
 */
const ESC = 'esc-andrade'
const NADA = /nada (foi|mudou)/i
type Rota = () => Promise<{ status: number; corpo: Record<string, any> }>

let app: ReturnType<typeof criarApp>
let b2: Awaited<ReturnType<typeof ligarProcessos>>
let adm: string
let ana: string
const auth = authAdminMemoria()
/** O que fazer quando uma transação do pedido confirma. */
let aoGravar: ((p: PrazoDoPedido) => void) | undefined
let gravacoes = 0

beforeAll(async () => {
  definirAuthAdmin(auth)
  // A fila nasce com o dono do banco, como no worker; a API só produz.
  await (await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao() })).parar()
  b2 = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, relogios: false, processos: b2 })
  app.addHook('preHandler', async () => {
    const p = prazoDoPedido()
    if (p) p.aoGravar = (x) => (gravacoes++, aoGravar?.(x))
  })
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
})
afterAll(async () => {
  definirAuthAdmin(undefined)
  await app.close()
  await desligarProcessos(b2)
})

/** O tempo acaba depois da gravação número `n` do pedido. */
async function acabandoDepoisDe(n: number, rota: Rota) {
  gravacoes = 0
  aoGravar = (p) => void (gravacoes >= n && (p.ate = 0))
  try {
    const r = await rota()
    return { ...r, gravacoes, texto: JSON.stringify(r.corpo) }
  } finally {
    aoGravar = undefined
  }
}
const post = async (url: string, corpo: object, token: string | null, k = chave('meio')) => {
  const r = await app.inject({ method: 'POST', url, payload: corpo, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': k } })
  return { status: r.statusCode, corpo: r.json() as Record<string, any> }
}
const conta = async (email: string) => (await banco()`select u.id, a.auth_id from usuario u left join conta_auth a on a.usuario_id = u.id and a.escritorio_id = u.escritorio_id where u.escritorio_id = ${ESC} and u.email_login = ${email}`)[0]

describe('o tempo acaba depois da primeira gravação', () => {
  for (const metodo of ['codigo', 'email'] as const)
    it(`o convite por ${metodo} diz que a conta foi criada, e a mesma chave completa`, async () => {
      const email = `meio.${metodo}@contabilandrade.com.br`
      const k = chave('convite')
      const convidar = () => post('/v1/equipe/convidar', { nome: 'Rita Meio', email, papel: 'colaborador', metodo }, adm, k)
      const r = await acabandoDepoisDe(1, convidar)
      expect(r.gravacoes).toBe(1)
      expect([r.status, r.corpo.codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
      expect(r.texto).not.toMatch(NADA)
      expect(r.corpo.mensagem).toMatch(/A conta de Rita Meio foi criada/)
      const criada = await conta(email)
      expect(criada).toMatchObject({ auth_id: null })
      // Outra chave é outro pedido: diz que a conta existe e o que falta a ela.
      const outro = await post('/v1/equipe/convidar', { nome: 'Rita Meio', email, papel: 'colaborador', metodo }, adm)
      expect([outro.status, outro.corpo.codigo]).toEqual([409, 'ID_EM_USO'])
      expect(outro.corpo.mensagem).toMatch(/Falta o acesso/)
      const depois = await convidar()
      expect(depois.status, JSON.stringify(depois.corpo)).toBe(200)
      expect(depois.corpo.dados.usuario_id).toBe(criada!.id)
      expect(!!depois.corpo.dados.codigo).toBe(metodo === 'codigo')
      expect((await conta(email))!.auth_id).toBeTruthy()
      expect((await banco()`select count(*)::int as n from usuario where escritorio_id = ${ESC} and email_login = ${email}`)[0]!.n).toBe(1)
      // Já estava tudo pronto: repetir não manda outro e-mail.
      expect((await convidar()).status).toBe(200)
      expect(auth.convites.filter((c) => c === email).length).toBe(metodo === 'email' ? 1 : 0)
    })

  it('o vínculo da extensão, a renovação, o acesso novo e a operação recusada nunca afirmam que nada foi gravado', async () => {
    const codigo = async () => (await post('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }, ana)).corpo.dados.codigo as string
    const trocar = async (c: string) => post('/v1/ferramentas/extensao.vincular', { codigo: c, versao_extensao: '1.0.0', nome: 'Notebook' }, null)
    const [c1, c2] = [await codigo(), await codigo()]
    const d = (await trocar(c1)).corpo.dados as { renovacao: string }
    const [cobranca] = await banco()`select id from cobranca where escritorio_id = ${ESC} order by id limit 1`
    const u = await conta('meio.codigo@contabilandrade.com.br')
    const rotas: Record<string, Rota> = {
      'extensao.vincular (gera)': () => post('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }, ana),
      'extensao.vincular (troca)': () => trocar(c2),
      'extensao.renovar': () => post('/v1/ferramentas/extensao.renovar', { renovacao: d.renovacao, versao_extensao: '1.0.0' }, null),
      'equipe/acesso': () => post('/v1/equipe/acesso', { usuario_id: u!.id, metodo: 'codigo' }, adm),
      'operação negada': () => operacao(app, ana, { tipo: 'operacao', operacao: 'cobrancas.cancelar', argumentos: [cobranca!.id, 'Sem poder.'] }),
      'cliente.atualizar': () => ferramenta(app, adm, 'cliente.atualizar', { cliente_id: 'c1', campos: { nome: `Cliente ${randomBytes(2).toString('hex')}` } }),
      'memoria.propor': () => ferramenta(app, adm, 'memoria.propor', { setor: 'contabil', chave: 'fecha_dia', valor: 5, motivo: 'Teste do prazo.' }),
      'demonstracao/restaurar': () => post('/v1/demonstracao/restaurar', {}, adm),
    }
    for (const [nome, rota] of Object.entries(rotas)) {
      const r = await acabandoDepoisDe(1, rota)
      expect(r.gravacoes, `${nome}: ${r.texto}`).toBeGreaterThan(0)
      expect(r.texto, nome).not.toMatch(NADA)
      expect(r.status, `${nome}: ${r.texto}`).not.toBe(500)
    }
  })
})

describe('a frase da demora', () => {
  const claims = { sub: 'u1', escritorio_id: ESC }
  const dentro = (fazer: () => Promise<unknown>) => new Promise<Error>((ok) => comPrazoDoPedido({ inicio: Date.now(), livre: () => false }, () => void fazer().then(() => ok(new Error('passou')), ok)))
  const gravar = (tx: { unsafe: (q: string) => Promise<unknown> }) => tx.unsafe(`update cliente set atualizado_em = now() where id = 'c1'`)

  it('muda depois da primeira gravação, venha ela de onde vier; leitura não conta', async () => {
    for (const [primeira, frase] of [
      [() => noEscritorio(sqlApi(), claims, (tx) => tx`select 1`), NADA],
      [() => noEscritorio(sqlApi(), claims, gravar), /só uma parte ficou gravada/],
      [() => comEscritorio(sqlApi() as never, ESC, gravar), /só uma parte ficou gravada/],
      [() => comEscritorioNoPrazo(sqlApi() as never, ESC, gravar), /só uma parte ficou gravada/],
    ] as [() => Promise<unknown>, RegExp][]) {
      // Acaba o prazo do pedido, ou o banco interrompe a consulta: a frase é a mesma.
      const e = await dentro(async () => (await primeira(), (prazoDoPedido()!.ate = 0), await noEscritorio(sqlApi(), claims, gravar)))
      expect(traduzir(e).message).toMatch(frase)
      const doBanco = await dentro(async () => {
        await primeira()
        await noEscritorio(sqlApi(), claims, (tx) => tx.unsafe(`set local statement_timeout = 20; select pg_sleep(1)`)).catch((x) => {
          throw traduzir(x)
        })
      })
      expect(doBanco.message).toMatch(frase)
    }
  })
})

describe('o tempo acaba dentro da transação', () => {
  /** Uma função que dorme, e a API com 2 s de pedido: a transação tem um terço disso. */
  const dormindo = async (ms: number, gatilho: string, fazer: () => Promise<void>) => {
    const era = { tempoPedidoMs: config.tempoPedidoMs, pgTempoConsultaMs: config.pgTempoConsultaMs }
    await banco().unsafe(`create function teste_dormir() returns trigger language plpgsql as $$ begin perform pg_sleep(${ms / 1000}); return new; end $$; ${gatilho}`)
    Object.assign(config, { tempoPedidoMs: 2_000, pgTempoConsultaMs: 500 })
    try {
      await fazer()
    } finally {
      Object.assign(config, era)
      await banco().unsafe('drop function if exists teste_dormir() cascade')
    }
  }
  const nome = async () => (await banco()`select nome from cliente where escritorio_id = ${ESC} and id = 'c1'`)[0]!.nome

  it('decidir um cartão que envelheceu: ou nasce o cartão novo, ou o antigo continua pendente', async () => {
    const [cb] = await banco()`select id from cobranca where escritorio_id = ${ESC} and situacao not in ('paga', 'cancelada', 'substituida') order by id limit 1`
    const pedido = await operacao(app, adm, { tipo: 'operacao', operacao: 'cobrancas.cancelar', argumentos: [cb!.id, 'O cliente pediu para cancelar.'] }, { integrante: 'i-atendimento' })
    const id = String(pedido.corpo.cartao_id)
    await banco()`update cobranca set atualizado_em = now() where escritorio_id = ${ESC} and id = ${cb!.id}`
    const decidir = () => ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    const status = async () => (await banco()`select status from cartao_aprovacao where escritorio_id = ${ESC} and id = ${id}`)[0]!.status
    // Dorme ao cancelar o cartão antigo: a consulta seguinte, dentro do pedido novo, já é tarde.
    await dormindo(700, 'create trigger teste_lento after update on cartao_aprovacao for each row execute function teste_dormir()', async () => {
      const r = await decidir()
      expect([r.status, r.corpo.codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
      expect(await status()).toBe('pendente')
    })
    const r = await decidir()
    expect([r.status, r.corpo.codigo]).toEqual([409, 'VERSAO_DESATUALIZADA'])
    expect(r.corpo.detalhes.cartao_novo).toBeTruthy()
    expect(await status()).toBe('cancelado')
  })

  it('o gatilho adiado para o commit conta no prazo', async () => {
    const era = await nome()
    await dormindo(1_300, 'create constraint trigger teste_lento after update on cliente deferrable initially deferred for each row execute function teste_dormir()', async () => {
      const r = await ferramenta(app, adm, 'cliente.atualizar', { cliente_id: 'c1', campos: { nome: 'Gravou no commit' } })
      expect([r.status, r.corpo.codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
      expect(r.corpo.mensagem).toMatch(NADA)
      expect(await nome()).toBe(era)
    })
  })

  it('a decisão do cartão do motor também desiste e não grava depois', async () => {
    const [c] = await banco()`insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, argumentos_hash, tipo, extras)
      values (${ESC}, 'memoria.decidir', ${banco().json({ setor: 'contabil', chave: 'prazo_no_meio', valor: 1 })}, 'Mudar a memória do setor contabil', 'sistema', null, ${['u1']}, 'pendente', ${'0'.repeat(64)}, 'memoria', ${banco().json({ setor: 'contabil' })}) returning id`
    const lidos = async () => (await banco()`select status from cartao_aprovacao where id = ${c!.id}`)[0]!.status
    await dormindo(1_300, 'create trigger teste_lento after update on cartao_aprovacao for each row execute function teste_dormir()', async () => {
      const r = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: String(c!.id), decisao: 'aprovado' })
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([503, 'SERVICO_INDISPONIVEL'])
      await new Promise((ok) => setTimeout(ok, 1_000))
      expect(await lidos()).toBe('pendente')
    })
    expect((await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: String(c!.id), decisao: 'aprovado' })).status).toBe(200)
    expect(await lidos()).toBe('aprovado')
  })

  it('mudar o modo de envio ao cliente também desiste e não grava depois', async () => {
    const eventos = async () => (await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and nome = 'envio_cliente.configurar'`)[0]!.n
    const mudar = () => ferramenta(app, adm, 'envio_cliente.configurar', { categoria: 'prazo_chegando', modo: 'desligado' })
    const era = await eventos()
    await dormindo(1_300, `create trigger teste_lento before insert on evento for each row when (new.nome = 'envio_cliente.configurar') execute function teste_dormir()`, async () => {
      const r = await mudar()
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([503, 'SERVICO_INDISPONIVEL'])
      await new Promise((ok) => setTimeout(ok, 1_000))
      expect(await eventos()).toBe(era)
    })
    expect((await mudar()).status).toBe(200)
    expect(await eventos()).toBe(era + 1)
  })

  it('quem engole a desistência não confirma o resto', async () => {
    const claims = { sub: 'u1', escritorio_id: ESC }
    const era = await nome()
    const r = await new Promise((ok) =>
      comPrazoDoPedido({ inicio: Date.now(), livre: () => false }, () =>
        void noEscritorio(sqlApi(), claims, async (tx) => {
          await tx`update cliente set nome = 'Engolido' where id = 'c1'`
          prazoDoPedido()!.ate = 0
          await (async () => tx`select 1`)().catch(() => {})
          prazoDoPedido()!.ate = Date.now() + 60_000
        }).then(ok, ok),
      ),
    )
    expect(r).toMatchObject({ codigo: 'SERVICO_INDISPONIVEL' })
    expect(await nome()).toBe(era)
  })
})

describe('restaurar a demonstração com a tabela presa', () => {
  it('responde 503 com o que fazer, e nada muda', async () => {
    const adminSql = banco()
    let soltar!: () => void
    const solta = new Promise<void>((ok) => (soltar = ok))
    let presa!: () => void
    const pronta = new Promise<void>((ok) => (presa = ok))
    const segura = adminSql.begin(async (tx) => {
      await tx`select id from cliente where escritorio_id = ${ESC} for update`
      presa()
      await solta
    })
    await pronta
    try {
      const r = await post('/v1/demonstracao/restaurar', {}, adm)
      expect([r.status, r.corpo.codigo]).toEqual([503, 'SERVICO_INDISPONIVEL'])
      expect(r.corpo.mensagem).toMatch(NADA)
    } finally {
      soltar()
      await segura
    }
  })
})
