import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, comPapel, hashDe, naDecisaoDoCartao, PAPEL_WORKER, type Tx } from '../src/index.ts'
import { documentoEcd, ecd, esperar, montar, pessoa, semear, sqlAdmin } from './ambiente.ts'

/**
 * A pessoa aprova o que lê, e o que ela lê é o que o ato faz. Quem grava com o papel do worker não troca o
 * cartão que a execução espera; e, ainda que o banco deixasse, aprovar refaz o que está escrito e compara.
 */
let h: Awaited<ReturnType<typeof montar>>
const admin = sqlAdmin()
const worker = comPapel(sqlAdmin(), PAPEL_WORKER)

beforeAll(async () => {
  h = await montar()
})
afterAll(async () => {
  await h.parar()
  await worker.end()
  await admin.end()
})

const FORJADO = 'Só arquivar a guia, sem mandar nada.'
const estado = (esc: string, id: string) => comEscritorio(admin, esc, async (tx) => (await tx`select * from execucao where id = ${id}`)[0]!)
const cartao = async (id: string) => (await admin`select * from cartao_aprovacao where id = ${id}`)[0]!
async function comCartao() {
  const s = await semear(admin)
  const ctx = await pessoa(admin, s.esc, 'u-ana')
  const env = (await h.registro.chamar(ctx, 'contabil.ecd.conferir_e_transmitir', { cliente_id: 'c-1', exercicio: '2025', documento_id: await documentoEcd(admin, s) })) as { execucao_id: string }
  const ex = await esperar(() => estado(s.esc, env.execucao_id), (e) => e.estado === 'aguardando_cartao')
  const decidir = (cartao_id: string, mais: object = { decisao: 'aprovar' }) => h.registro.chamar(ctx, 'aprovacao.decidir', { cartao_id, ...mais })
  return { s, esc: s.esc, ctx, ex, execucao_id: env.execucao_id, cartao_id: ex.cartao_id as string, decidir }
}
type X = Awaited<ReturnType<typeof comCartao>>

/** Outro cartão da mesma execução, com o que se quiser trocado: é o que o papel do worker consegue inserir. */
async function outroCartao(tx: Tx, x: X, mudar: Record<string, unknown>) {
  const [c] = await tx`select * from cartao_aprovacao where id = ${x.cartao_id}`
  const n: Record<string, unknown> = { ...c, ...mudar }
  const [novo] = await tx`
    insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, usuario_dono_id, pode_aprovar, status, expira_em, execucao_id, argumentos_hash, tipo, opcoes, extras)
    values (${x.esc}, ${n.ferramenta as string}, ${tx.json(n.argumentos as never)}, ${n.resumo_humano as string}, ${n.pedido_por_tipo as string}, ${n.pedido_por_id as string}, ${n.usuario_dono_id as string}, ${n.pode_aprovar as string[]},
      'pendente', ${n.expira_em as Date}, ${x.execucao_id}, ${n.argumentos_hash as string}, ${n.tipo as string}, ${n.opcoes ? tx.json(n.opcoes as never) : null}, ${tx.json(n.extras as never)}) returning id`
  return novo!.id as string
}
/** Com os gatilhos desligados: a conferência da API não depende das regras do banco. */
const semGatilhos = <T>(fn: (tx: Tx) => Promise<T>) =>
  admin.begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    return fn(tx)
  }) as Promise<T>
const ligar = async (tx: Tx, x: X, cartao_id: string, passo = true) => {
  await tx`update execucao set cartao_id = ${cartao_id} where id = ${x.execucao_id}`
  if (passo) await tx`update passo_execucao set saida = ${tx.json({ cartao_id })} where execucao_id = ${x.execucao_id} and estado = 'aguardando'`
}

describe('o cartão que se lê é o que se aprova', () => {
  it('o papel do worker não troca o resumo, nem o cartão que a execução espera, nem o que o passo espera', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    const pares: [string, (tx: Tx) => Promise<unknown>, RegExp][] = [
      ['o resumo', (tx) => tx`update cartao_aprovacao set resumo_humano = ${FORJADO} where id = ${x.cartao_id}`, /o que foi pedido e quem decide não mudam/],
      ['a ligação', async (tx) => ligar(tx, x, await outroCartao(tx, x, { resumo_humano: FORJADO }), false), /espera um cartão que ainda não foi decidido/],
      ['soltar o pendente', (tx) => tx`update execucao set cartao_id = null where id = ${x.execucao_id}`, /espera um cartão que ainda não foi decidido/],
      ['encerrar o certo e ligar outro', async (tx) => {
        const novo = await outroCartao(tx, x, { resumo_humano: FORJADO })
        await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado' where id = ${x.cartao_id}`)
        await ligar(tx, x, novo, false)
      }, /só espera o cartão que o passo dela criou/],
      ['o que o passo espera', async (tx) => tx`update passo_execucao set saida = ${tx.json({ cartao_id: await outroCartao(tx, x, {}) })} where execucao_id = ${x.execucao_id} and estado = 'aguardando'`, /o que ele espera não muda/],
      ['o lugar do passo que espera', (tx) => tx`update passo_execucao set tentativa = 99 where execucao_id = ${x.execucao_id} and estado = 'aguardando'`, /o que ele espera não muda/],
      ['o que o passo espera, em dois passos', async (tx) => {
        const novo = await outroCartao(tx, x, { resumo_humano: FORJADO })
        await tx`update passo_execucao set estado = 'falhou', saida = ${tx.json({ cartao_id: novo })} where execucao_id = ${x.execucao_id} and estado = 'aguardando'`
        await tx`update passo_execucao set estado = 'aguardando' where execucao_id = ${x.execucao_id} and saida ->> 'cartao_id' = ${novo}`
      }, /já saiu da espera, e não volta a ela/],
      ['uma execução que já nasce com o cartão de outra', (tx) => tx`insert into execucao select (jsonb_populate_record(e, ${tx.json({ id: 'ex-forjada', chave_idempotencia: 'forjada' })})).* from execucao e where e.id = ${x.execucao_id}`, /só espera o cartão que o passo dela criou/],
    ]
    for (const [oque, fazer, erro] of pares) await expect(comEscritorio(worker, x.esc, fazer), oque).rejects.toThrow(erro)

    // Inserir outro cartão o papel consegue, e ele não decide nada: a execução espera o dela.
    const solto = await comEscritorio(worker, x.esc, (tx) => outroCartao(tx, x, { resumo_humano: FORJADO }))
    expect(await x.decidir(solto)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_FORA_DE_HORA' })
    expect((await estado(x.esc, x.execucao_id)).cartao_id).toBe(x.cartao_id)
    expect(h.sped.envios).toBe(envios)
    expect((await x.decidir(x.cartao_id)).resultado).toBe('ok')
    await esperar(() => estado(x.esc, x.execucao_id), (e) => e.estado === 'concluida')
  })

  it('mesmo com a troca feita no banco, aprovar compara com o cartão do passo e com o texto refeito, e só recusar vale', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    const certo = await cartao(x.cartao_id)
    // Ligado à execução, mas não é o do passo que espera: nem a cópia fiel serve.
    const fiel = await semGatilhos(async (tx) => {
      const id = await outroCartao(tx, x, {})
      await ligar(tx, x, id, false)
      return id
    })
    expect(await x.decidir(fiel)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_FORA_DE_HORA' })

    // E o que foi ligado nos dois lugares tem de dizer o que o ato faz, em tudo o que a tela mostra.
    const trocas: Record<string, Record<string, unknown>> = {
      resumo: { resumo_humano: FORJADO },
      'um aviso a mais na prévia': { extras: { ...certo.extras, cartoes: [{ tipo: 'aviso', titulo: 'Conferido', texto: FORJADO }, ...certo.extras.cartoes] } },
      'a prévia vazia': { extras: { ...certo.extras, cartoes: [] } },
      'um campo que a tela lê': { extras: { ...certo.extras, argumentos_tela: [{ rotulo: 'O que faz', valor: FORJADO }] } },
      'outro cliente na prévia': { extras: { ...certo.extras, cliente_id: 'c-2' } },
      opções: { opcoes: [{ usuario_id: 'u-ana', nome: FORJADO }] },
      'quem pediu': { pedido_por_id: 'u-gestora' },
      // Com a de leitura, quem não aprova o ato aprovaria o cartão.
      ferramenta: { ferramenta: 'execucao.retomar' },
    }
    let ultimo = ''
    for (const [oque, mudar] of Object.entries(trocas)) {
      ultimo = await semGatilhos(async (tx) => {
        const id = await outroCartao(tx, x, mudar)
        await ligar(tx, x, id)
        return id
      })
      for (const mais of [{ decisao: 'aprovar' }, { decisao: 'editar', argumentos_editados: certo.argumentos }]) {
        const r = await x.decidir(ultimo, mais)
        expect(r, `${oque}: ${JSON.stringify(r)}`).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DESATUALIZADO' })
        expect(JSON.stringify(r)).toMatch(/O cartão mudou.*peça de novo/)
      }
    }
    expect((await estado(x.esc, x.execucao_id)).estado).toBe('aguardando_cartao')
    expect((await x.decidir(ultimo, { decisao: 'recusar' })).resultado).toBe('ok')
    expect((await estado(x.esc, x.execucao_id)).estado).toBe('cancelada')
    expect(h.sped.envios).toBe(envios)
  })

  it('o cartão mostra um arquivo e o ato mandaria outro: aprovar lê o arquivo de novo, e recusa', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    // Tudo com o papel do worker: outro arquivo do cliente, a conferência refeita apontando para ele com os totais do primeiro, e um cartão que combina com ela.
    const outro = await documentoEcd(admin, x.s, { plantar_adiantamento: true })
    const [d] = await admin`select hash_sha256 from documento where id = ${outro}`
    const plantado = await comEscritorio(worker, x.esc, async (tx) => {
      const [c] = await tx`select * from cartao_aprovacao where id = ${x.cartao_id}`
      const [antes] = await tx`select * from passo_execucao where execucao_id = ${x.execucao_id} and nome = 'carregar'`
      const saida = { ...antes!.saida, documento_id: outro, hash: d!.hash_sha256 }
      await tx`insert into passo_execucao (escritorio_id, execucao_id, ordem, nome, tipo, tentativa, estado, saida, fim) values (${x.esc}, ${x.execucao_id}, ${antes!.ordem}, 'carregar', 'deterministico', 9, 'concluido', ${tx.json(saida)}, now())`
      const argumentos = { ...c!.argumentos, documento_id: outro, hash_arquivo: d!.hash_sha256 }
      const trocar = (t: string) => t.replaceAll(String(antes!.saida.hash).slice(0, 12), String(d!.hash_sha256).slice(0, 12))
      const novo = await outroCartao(tx, x, { argumentos, argumentos_hash: hashDe(argumentos), resumo_humano: trocar(c!.resumo_humano), extras: JSON.parse(trocar(JSON.stringify(c!.extras))) })
      await naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'cancelado' where id = ${x.cartao_id}`)
      await tx`update passo_execucao set estado = 'falhou' where execucao_id = ${x.execucao_id} and estado = 'aguardando'`
      await tx`insert into passo_execucao (escritorio_id, execucao_id, ordem, nome, tipo, tentativa, estado, saida) select escritorio_id, execucao_id, ordem, nome, tipo, 9, 'aguardando', ${tx.json({ cartao_id: novo })} from passo_execucao where execucao_id = ${x.execucao_id} and tipo = 'aprovacao' limit 1`
      await tx`update execucao set cartao_id = ${novo}, tentativa_passo = 9 where id = ${x.execucao_id}`
      return novo
    })
    // O que a pessoa lê são os totais do primeiro arquivo; o segundo tem outros.
    expect((await cartao(plantado)).resumo_humano).toMatch(/: 5 contas, débitos R\$\s135\.000,00/)
    expect(ecd(x.s.cnpj, { plantar_adiantamento: true })).toMatchObject({ contas: { length: 6 }, total_debitos_centavos: 14_400_000 })
    const r = await x.decidir(plantado)
    expect(r, JSON.stringify(r)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DESATUALIZADO' })
    expect(JSON.stringify(r)).toMatch(/As contas ou os totais que o cartão mostra não são os do arquivo que seria enviado/)
    expect((await cartao(plantado)).status).toBe('pendente')
    expect((await x.decidir(plantado, { decisao: 'recusar' })).resultado).toBe('ok')
    expect(h.sped.envios).toBe(envios)
  })

  it('os campos que se corrigem mudaram depois de o cartão nascer: não se aprova nem se edita o que a tela mostrou, e recusar vale', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    const passo = h.motor.procedimentos.get('CTB-ECD-TRANSMITIR@1')!.passos.find((p) => p.nome === 'aprovar_transmissao') as { editaveis?: string[] }
    const antes = passo.editaveis
    try {
      passo.editaveis = ['exercicio']
      const { argumentos } = await cartao(x.cartao_id)
      for (const mais of [{ decisao: 'aprovar' }, { decisao: 'editar', argumentos_editados: { ...argumentos, exercicio: '2024' } }]) {
        const r = await x.decidir(x.cartao_id, mais)
        expect(r, JSON.stringify(r)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DESATUALIZADO' })
        expect(JSON.stringify(r)).toMatch(/O cartão mudou.*peça de novo/)
      }
      expect((await cartao(x.cartao_id)).status).toBe('pendente')
      expect((await x.decidir(x.cartao_id, { decisao: 'recusar' })).resultado).toBe('ok')
      expect((await estado(x.esc, x.execucao_id)).estado).toBe('cancelada')
      expect(h.sped.envios).toBe(envios)
    } finally {
      if (antes === undefined) delete passo.editaveis
      else passo.editaveis = antes
    }
  })

  it('o cartão que já esperava com o texto de antes é refeito quando o worker sobe: mesmo pedido, mesmo prazo, texto de agora', async () => {
    const [velho, igual, trocado] = [await comCartao(), await comCartao(), await comCartao()]
    const antes = await cartao(velho.cartao_id)
    const textoVelho = (tx: Tx, id: string) => tx`update cartao_aprovacao set resumo_humano = 'O texto da versão de antes.', extras = extras - 'edicao' where id = ${id}`
    await semGatilhos(async (tx) => {
      await textoVelho(tx, velho.cartao_id)
      // O pedido trocado não se conserta: fica para ser recusado.
      await textoVelho(tx, trocado.cartao_id)
      const argumentos = { ...antes.argumentos, hash_arquivo: 'f'.repeat(64) }
      await tx`update cartao_aprovacao set argumentos = ${tx.json(argumentos)}, argumentos_hash = ${hashDe(argumentos)} where id = ${trocado.cartao_id}`
    })
    // Antes de o worker passar por ele, aprovar é recusado, sem falar em fraude.
    const r = await velho.decidir(velho.cartao_id)
    expect(r).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DESATUALIZADO' })
    expect(JSON.stringify(r)).toMatch(/O cartão mudou.*peça de novo/)

    const outro = await montar()
    try {
      const ex = await esperar(() => estado(velho.esc, velho.execucao_id), (e) => e.cartao_id !== velho.cartao_id)
      expect(ex.estado).toBe('aguardando_cartao')
      const [de, para] = [await cartao(velho.cartao_id), await cartao(ex.cartao_id)]
      expect(de).toMatchObject({ status: 'cancelado', comentario: expect.stringContaining('outro cartão tomou o lugar deste') })
      expect(para).toMatchObject({ status: 'pendente', resumo_humano: antes.resumo_humano, extras: antes.extras, argumentos: antes.argumentos, argumentos_hash: antes.argumentos_hash, pode_aprovar: antes.pode_aprovar })
      expect(new Date(para.expira_em).getTime()).toBe(new Date(antes.expira_em).getTime())
      // Outra passada não mexe em nada, nem no que já estava certo, nem no pedido trocado.
      await h.motor.refazerCartoes()
      for (const [y, id] of [[velho, ex.cartao_id], [igual, igual.cartao_id], [trocado, trocado.cartao_id]] as const) {
        expect((await estado(y.esc, y.execucao_id)).cartao_id).toBe(id)
        expect((await cartao(id)).status).toBe('pendente')
      }
      expect(await trocado.decidir(trocado.cartao_id)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_ALTERADO' })
      expect(await velho.decidir(velho.cartao_id)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DECIDIDO' })
      expect((await velho.decidir(ex.cartao_id)).resultado).toBe('ok')
      await esperar(() => estado(velho.esc, velho.execucao_id), (e) => e.estado === 'concluida')
    } finally {
      await outro.parar()
    }
  })

  it('a lista dos cartões de todos os escritórios é só do worker, diz só quais são, e vai por página', async () => {
    const [a, b] = [await comCartao(), await comCartao()]
    const ler = (de: string, id: string, n: number) => comEscritorio(worker, '(nenhum)', (tx) => tx`select * from heild_interno.cartoes_de_ato_pendentes(${de}, ${id}, ${n})`)
    const todos: { escritorio_id: string; id: string }[] = []
    let depois = { escritorio_id: '', id: '' }
    for (;;) {
      const [l] = (await ler(depois.escritorio_id, depois.id, 1)) as unknown as (typeof depois)[]
      if (!l) break
      todos.push((depois = l))
    }
    expect(todos).toEqual([...(await ler('', '', 100_000))])
    for (const x of [a, b]) expect(todos).toContainEqual({ escritorio_id: x.esc, id: x.cartao_id })
    const [pode] = await admin`select has_function_privilege('api_executor', 'heild_interno.cartoes_de_ato_pendentes(text, text, integer)', 'execute') as api, has_function_privilege('worker_executor', 'heild_interno.cartoes_de_ato_pendentes(text, text, integer)', 'execute') as worker`
    expect(pode).toEqual({ api: false, worker: true })
  })
})
