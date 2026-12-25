import { generateKeyPairSync, sign } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APROVACAO_A_CONFERIR, APROVACAO_INCERTA_A_CONFERIR, canonico, colunasDaDecisao, comEscritorio, hashDe, naDecisaoDoCartao, seloConfere, type DecisaoDoCartao } from '../src/index.ts'
import { documentoEcd, esperar, montar, pessoa, semear, sqlAdmin } from './ambiente.ts'

/** O selo da decisão no motor: quem decide assina, e nada sai de um cartão que a API não decidiu. */
const { publicKey: publica, privateKey: privada } = generateKeyPairSync('ed25519')
// Como no meio de uma troca do par: a pública nova na frente, e a do cartão ainda na lista.
const publicas = [generateKeyPairSync('ed25519').publicKey, publica]
let h: Awaited<ReturnType<typeof montar>>
const admin = sqlAdmin()

beforeAll(async () => {
  h = await montar({ selo: { privada, publicas } })
})
afterAll(async () => {
  await h.parar()
  await admin.end()
})

const estado = (esc: string, id: string) => comEscritorio(admin, esc, async (tx) => (await tx`select * from execucao where id = ${id}`)[0]!)
const admins = async (esc: string) => (await admin`select id from usuario where escritorio_id = ${esc} and papel = 'administrador' and situacao = 'ativo' and arquivado_em is null order by id`).map((u) => u.id as string)
/** Onde se lê que alguém aprovou, e a marca que cada lugar leva: o cartão, a entrega, a saída da execução. */
const marcas = async (x: { s: { esc: string }; execucao_id: string; cartao_id: string }) => [
  (await admin`select aprovacao_a_conferir as m from cartao_aprovacao where id = ${x.cartao_id}`)[0]!.m,
  (await admin`select aprovacao_a_conferir as m from entrega_obrigacao where escritorio_id = ${x.s.esc}`)[0]?.m,
  (await estado(x.s.esc, x.execucao_id)).saida?.aprovacao_a_conferir,
]
async function comCartao(s?: Awaited<ReturnType<typeof semear>>, quem = 'u-ana') {
  s ??= await semear(admin)
  const ctx = await pessoa(admin, s.esc, quem)
  const env = (await h.registro.chamar(ctx, 'contabil.ecd.conferir_e_transmitir', { cliente_id: 'c-1', exercicio: '2025', documento_id: await documentoEcd(admin, s) })) as { execucao_id: string }
  const ex = await esperar(() => estado(s.esc, env.execucao_id), (e) => e.estado === 'aguardando_cartao')
  const cartao_id = ex.cartao_id as string
  const decisao = async () => (await comEscritorio(admin, s.esc, (tx) => tx`select ${colunasDaDecisao(tx)} from cartao_aprovacao c where c.id = ${cartao_id}`))[0] as unknown as DecisaoDoCartao & { selo: string | null }
  return { s, ctx, execucao_id: env.execucao_id, cartao_id, decisao }
}

describe('selo da decisão', () => {
  it('quem decide assina, e o que confere com uma das públicas da lista sai', async () => {
    const x = await comCartao()
    expect((await x.decisao()).selo).toBe(null)
    expect((await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })).resultado).toBe('ok')
    await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'concluida')
    const c = await x.decisao()
    expect(seloConfere(c, c.selo, publica)).toBe(true)
    // Com o selo em ordem, nada muda no que se lê, e ninguém é incomodado.
    expect(await admin`select 1 from notificacao where escritorio_id = ${x.s.esc} and id like 'aprovacao-a-conferir:%'`).toHaveLength(0)
    expect(await admin`select 1 from evento where execucao_id = ${x.execucao_id} and texto like '%não confere com nenhuma chave%'`).toHaveLength(0)
    expect(await marcas(x)).toEqual([null, null, undefined])
    // Em milissegundos no banco: o que se lê é o que foi assinado.
    expect((await admin`select decidido_em = date_trunc('milliseconds', decidido_em) as ms from cartao_aprovacao where id = ${x.cartao_id}`)[0]!.ms).toBe(true)
  })

  it('o cartão selado antes de haver prazo na decisão continua conferindo', async () => {
    const x = await comCartao()
    await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })
    const c = await x.decisao()
    // A mensagem como era, campo a campo: se o selo mudar de forma sem querer, este teste cai.
    const antiga = canonico({
      finalidade: 'heild.cartao.decisao.v1', escritorio_id: c.escritorio_id, id: c.id, execucao_id: c.execucao_id, tipo: c.tipo, ferramenta: c.ferramenta,
      argumentos_hash: c.argumentos_hash, pedido: hashDe(c.argumentos), executa: hashDe(c.argumentos), status: c.status, decidido_por: c.decidido_por,
      decidido_em: new Date(c.decidido_em!).toISOString(), expira_em: new Date(c.expira_em!).toISOString(),
    })
    expect(seloConfere(c, sign(null, Buffer.from(antiga), privada).toString('base64'), publica)).toBe(true)
  })

  it('a recusa também é assinada', async () => {
    const x = await comCartao()
    await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'recusar' })
    const c = await x.decisao()
    expect([c.status, seloConfere(c, c.selo, publica)]).toEqual(['recusado', true])
  })

  it('aprovado direto no banco, com tudo certo menos a assinatura, não sai', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    await admin.begin((tx) => naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'aprovado', decidido_por = 'u-ana', decidido_em = now() where id = ${x.cartao_id}`))
    const [c] = await admin`select argumentos from cartao_aprovacao where id = ${x.cartao_id}`
    await admin`update passo_execucao set estado = 'concluido', fim = now(), saida = ${admin.json({ cartao_id: x.cartao_id, decisao: 'aprovado', argumentos: c!.argumentos, decidido_por: 'u-ana' } as never)} where execucao_id = ${x.execucao_id} and ordem = 5 and estado = 'aguardando'`
    await admin`update execucao set estado = 'executando', passo_atual = 6, tentativa_passo = 0, cartao_id = null where id = ${x.execucao_id}`
    await h.boss.send('procedimento.passo', { escritorio_id: x.s.esc, execucao_id: x.execucao_id, ordem: 6, tentativa: 0 })
    expect((await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'falhou')).erro.codigo).toBe('CARTAO_SEM_SELO')
    expect(h.sped.envios).toBe(envios)
    // Ninguém garante que foi Ana: o aviso não diz a ela que aprovou.
    const avisos = await admin`select titulo, corpo from notificacao where escritorio_id = ${x.s.esc} and 'u-ana' = any(destinatario_ids) and id like 'parou:%'`
    expect([...avisos]).toEqual([{ titulo: expect.stringMatching(/ parou, com uma aprovação registrada em seu nome$/), corpo: expect.stringMatching(/não tem selo que confira/) }])
    expect(JSON.stringify(await admin`select titulo, corpo from notificacao where escritorio_id = ${x.s.esc}`)).not.toMatch(/sua aprovação|você aprovou/)
  })

  it('o órgão não diz de qual pedido é: a aprovação de cada um que pode ser é conferida, e o aviso diz que não se sabe', async () => {
    const x = await comCartao()
    const executar = h.sped.executar
    h.sped.semMarca = true
    h.sped.executar = async (...a) => {
      h.sped.executar = executar
      await admin.begin(async (tx) => {
        await tx`set local session_replication_role = replica`
        await tx`update cartao_aprovacao set selo_decisao = 'AAAA' where id = ${x.cartao_id}`
      })
      // Um pedido de antes deste foi dado como não enviado: o que o órgão tem pode ser o dele.
      await admin`update efeito_externo set resultado = jsonb_set(resultado, '{desistidos}', ${admin.json([{ execucao_id: 'ex-de-antes', cartao_id: null, argumentos_hash: 'outro' }] as never)}) where escritorio_id = ${x.s.esc} and execucao_id = ${x.execucao_id}`
      await executar.apply(h.sped, a)
      throw new Error('Tempo esgotado.')
    }
    try {
      await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })
      await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'concluida')
    } finally {
      h.sped.semMarca = false
    }
    expect((await admin`select resultado from efeito_externo where escritorio_id = ${x.s.esc} and execucao_id = ${x.execucao_id}`)[0]!.resultado).toMatchObject({ sem_autor: true, de_fora: false })
    const avisos = await admin`select id, prioridade, corpo from notificacao where escritorio_id = ${x.s.esc} and id like 'aprovacao-a-conferir:%'`
    expect([...avisos]).toEqual([{ id: `aprovacao-a-conferir:${x.cartao_id}`, prioridade: 'alta', corpo: expect.stringMatching(/sem dizer de qual envio ele é\. Um dos que podem ser saiu com uma aprovação cujo selo não confere.*quem aprovou foi Ana/) }])
    expect(await marcas(x)).toEqual([APROVACAO_A_CONFERIR, undefined, APROVACAO_INCERTA_A_CONFERIR])
    // Quem diz de quem é a entrega vê a marca no candidato, e a entrega atestada a leva: a palavra é sobre o envio, e não sobre a aprovação.
    const { dados } = (await h.registro.chamar(x.ctx, 'obrigacao.autorias_a_confirmar', {})) as unknown as { dados: { entregas: { entrega_id: string; candidatos: { execucao_id: string; aprovou: string; aprovacao_a_conferir: string | null }[] }[] } }
    expect(dados.entregas[0]!.candidatos).toEqual(expect.arrayContaining([expect.objectContaining({ execucao_id: x.execucao_id, aprovou: 'Ana', aprovacao_a_conferir: APROVACAO_A_CONFERIR })]))
    expect((await h.registro.chamar(x.ctx, 'obrigacao.confirmar_autoria', { entrega_id: dados.entregas[0]!.entrega_id, execucao_id: x.execucao_id })).resultado).toBe('ok')
    expect((await marcas(x))[1]).toBe(APROVACAO_A_CONFERIR)
  })

  it('o par trocado com um envio parado: pergunta ao órgão pela chave; se chegou, conclui; se não, para sem enviar', async () => {
    for (const chegou of [true, false]) {
      const x = await comCartao()
      const [envios, consultas] = [h.sped.envios, h.sped.consultas]
      // Estraga o selo no meio do envio, como a pública que saiu da lista.
      const executar = h.sped.executar
      h.sped.executar = async (...a) => {
        h.sped.executar = executar
        await admin.begin(async (tx) => {
          await tx`set local session_replication_role = replica`
          await tx`update cartao_aprovacao set selo_decisao = 'AAAA' where id = ${x.cartao_id}`
        })
        if (chegou) await executar.apply(h.sped, a)
        throw new Error('Tempo esgotado.')
      }
      await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })
      const fim = await esperar(() => estado(x.s.esc, x.execucao_id), (e) => ['concluida', 'falhou'].includes(e.estado))
      expect(fim).toMatchObject(chegou ? { estado: 'concluida' } : { estado: 'falhou', erro: { codigo: 'CARTAO_SEM_SELO' } })
      expect([h.sped.envios - envios, h.sped.consultas - consultas]).toEqual([chegou ? 1 : 0, 1])
      // O que chegou se registra, e nunca como um aprovado comum: ninguém garante quem aprovou. O que não chegou não avisa.
      const avisos = await admin`select destinatario_ids, prioridade, corpo from notificacao where escritorio_id = ${x.s.esc} and id like 'aprovacao-a-conferir:%'`
      const textos = (await admin`select texto from evento where execucao_id = ${x.execucao_id}`).map((e) => e.texto as string)
      const [item] = await admin`select resumo from item_fila where execucao_id = ${x.execucao_id} and resumo ->> 'estado' = 'concluida'`
      if (!chegou) {
        expect([avisos.length, item]).toEqual([0, undefined])
        expect(await marcas(x)).toEqual([null, undefined, undefined])
        continue
      }
      expect([...avisos]).toEqual([{ destinatario_ids: await admins(x.s.esc), prioridade: 'alta', corpo: expect.stringMatching(/o órgão tem o envio \(REC-\w+\), e o selo da aprovação não confere com nenhuma chave em uso.*O cartão diz que quem aprovou foi Ana.*se a aprovação foi legítima/) }])
      expect(textos).toEqual(expect.arrayContaining([expect.stringMatching(/^contabil\.ecd_ecf\.transmitir: registrado por consulta ao órgão; o selo da aprovação não confere/), expect.stringMatching(/^Recibo da ECD 2025 anexado .*; o selo da aprovação não confere/), expect.stringMatching(/concluído; o selo da aprovação não confere/)]))
      expect(textos.filter((t) => /feito com aprovação/.test(t))).toEqual([])
      expect(await marcas(x)).toEqual(Array(3).fill(APROVACAO_A_CONFERIR))
      await expect(comEscritorio(admin, x.s.esc, (tx) => tx`update cartao_aprovacao set aprovacao_a_conferir = null where id = ${x.cartao_id}`)).rejects.toThrow(/essa marca não se tira/)
      expect(item!.resumo).toMatchObject({ titulo: 'ECD transmitida, com a aprovação a conferir', dados: { aprovacao_a_conferir: APROVACAO_A_CONFERIR }, cartoes: expect.arrayContaining([expect.objectContaining({ titulo: 'A aprovação precisa ser conferida' })]) })
    }
  })

  it('a palavra e a chegada de um envio cuja aprovação não confere: o aviso não diz à pessoa que ela aprovou', async () => {
    const x = await comCartao()
    const [executar, consultar] = [h.sped.executar, h.sped.consultar]
    const estragar = () => admin.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update cartao_aprovacao set selo_decisao = 'AAAA' where id = ${x.cartao_id}`
    })
    // Chegou, a resposta se perdeu, e o órgão ainda não o mostra.
    h.sped.executar = async (...a) => {
      h.sped.executar = executar
      await estragar()
      await executar.apply(h.sped, a)
      throw new Error('Tempo esgotado.')
    }
    h.sped.consultar = async () => null
    try {
      await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })
      await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'falhou')
      const gestora = await pessoa(admin, x.s.esc, 'u-gestora')
      expect((await h.registro.chamar(gestora, 'execucao.retomar', { execucao_id: x.execucao_id, confirmo_que_nao_saiu: true })).resultado).toBe('em_execucao')
      await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'falhou')
    } finally {
      h.sped.consultar = consultar
    }
    // Outro pedido pergunta, e o órgão mostra o de Ana.
    const y = await comCartao(x.s, 'u-bruno')
    await h.registro.chamar(y.ctx, 'aprovacao.decidir', { cartao_id: y.cartao_id, decisao: 'aprovar' })
    await esperar(() => estado(x.s.esc, y.execucao_id), (e) => e.estado === 'concluida')
    const avisos = await admin`select id, titulo from notificacao where escritorio_id = ${x.s.esc} and 'u-ana' = any(destinatario_ids)`
    const titulo = (de: string) => avisos.find((a) => String(a.id).startsWith(`${de}:`))?.titulo
    expect([titulo('nao-chegou'), titulo('entrega')]).toEqual(['Disseram que não chegou ao órgão um ato com a aprovação registrada em seu nome', 'Chegou uma ECD com o pedido ou a aprovação em seu nome'])
    expect(JSON.stringify(avisos)).not.toMatch(/sua aprovação|você (pediu ou )?aprovou/)
    // A entrega é a de Ana, com a marca; e a saída de Bruno diz que o ato que está lá tem a aprovação a conferir.
    expect(await marcas(x)).toEqual([APROVACAO_A_CONFERIR, APROVACAO_A_CONFERIR, undefined])
    expect((await marcas(y)).map((m, i) => (i === 1 ? '' : m))).toEqual([null, '', APROVACAO_A_CONFERIR])
  })

  it('troca do par fora de ordem: a execução para, e com a pública certa de volta a mesma decisão sai ao retomar', async () => {
    const x = await comCartao()
    const envios = h.sped.envios
    publicas.pop()
    try {
      await h.registro.chamar(x.ctx, 'aprovacao.decidir', { cartao_id: x.cartao_id, decisao: 'aprovar' })
      expect((await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'falhou')).erro.codigo).toBe('CARTAO_SEM_SELO')
      expect(h.sped.envios).toBe(envios)
    } finally {
      publicas.push(publica)
    }
    // A mesma recusa é também o sinal de cartão adulterado: nada tenta de novo sozinho. Não sobrou trabalho na
    // fila, e outra execução, que começa e termina depois, não a acorda.
    const naFila = () => admin`select name from pgboss.job where state in ('created', 'retry', 'active') and data ->> 'execucao_id' = ${x.execucao_id}`
    expect(await naFila()).toHaveLength(0)
    const y = await comCartao()
    await h.registro.chamar(y.ctx, 'aprovacao.decidir', { cartao_id: y.cartao_id, decisao: 'aprovar' })
    await esperar(() => estado(y.s.esc, y.execucao_id), (e) => e.estado === 'concluida')
    expect([await naFila(), (await estado(x.s.esc, x.execucao_id)).estado, h.sped.envios]).toEqual([[], 'falhou', envios + 1])
    expect((await h.registro.chamar(x.ctx, 'execucao.retomar', { execucao_id: x.execucao_id })).resultado).toBe('em_execucao')
    await esperar(() => estado(x.s.esc, x.execucao_id), (e) => e.estado === 'concluida')
    expect(h.sped.envios).toBe(envios + 2)
    expect(await admin`select id from cartao_aprovacao where execucao_id = ${x.execucao_id}`).toHaveLength(1)
  })
})
