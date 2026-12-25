import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, comPapel, desistirDaExecucaoParada, naDecisaoDoCartao, PAPEL_WORKER, PortaEventos, type ContextoExec } from '../src/index.ts'
import { integrante, montar, pessoa, semear, sqlAdmin, type Semente } from './ambiente.ts'

/**
 * `desistirDaExecucaoParada`: solta o envio que uma execução parada segurava, e só quando a marca do
 * conector diz que nada saiu. A posse do envio de verdade, do lado do conector, está em
 * `pacotes/conectores/testes/chamada.test.ts`.
 */
const admin = sqlAdmin()
let h: Awaited<ReturnType<typeof montar>>
let s: Semente
let gestora: ContextoExec
const FERRAMENTA = 'contabil.ecd_ecf.transmitir'

beforeAll(async () => {
  h = await montar({ workers: false })
  await admin`insert into conector ${admin({ id: 'envio-de-teste', nome: 'x', familia: 'x', perfil: 'x', setor: 'contabil', versao_adaptador: '1', versao_api_externa: '1', risco_mudanca: 'x', modo_teste: 'x', credenciais_aceitas: [], capacidades: admin.json([{ nome: 'enviar', ferramenta: FERRAMENTA }]) } as never)} on conflict (id) do nothing`
})
afterAll(async () => {
  await h.parar()
  await admin.end()
})
beforeEach(async () => {
  s = await semear(admin)
  gestora = await pessoa(admin, s.esc, 'u-gestora', 'tela')
})

/** Uma execução parada com o envio reservado e, se pedido, o que o conector registrou dele. */
async function parada(o: { estado?: string; ferramenta?: string; envio?: { situacao: string; pode_ter_saido: boolean }; efeito?: string; cartao?: boolean } = {}) {
  const id = `ex-${randomUUID().slice(0, 8)}`
  const chave = `${id}:envio`
  const [c] = o.cartao ? await admin`insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, execucao_id, tipo) values (${s.esc}, 'execucao.orcamento', '{}', 'x', 'x', 'usuario', 'u-ana', '{u-admin}', 'pendente', ${id}, 'orcamento') returning id` : []
  await admin`insert into execucao (escritorio_id, id, procedimento_id, versao, setor, cliente_id, entrada, hash_entrada, estado, ator_tipo, origem, prioridade, pagador_tipo, orcamento_centavos, orcamento_tokens, chave_idempotencia, cartao_id)
    values (${s.esc}, ${id}, 'CTB-ECD-TRANSMITIR', 1, 'contabil', ${s.cliente}, '{}', 'x', ${o.estado ?? 'falhou'}, 'pessoa', 'tela', 1, 'bolsa_setor', 0, 0, ${id}, ${c?.id ?? null})`
  await admin`insert into efeito_externo (escritorio_id, chave, execucao_id, ferramenta, argumentos_hash, estado) values (${s.esc}, ${chave}, ${id}, ${o.ferramenta ?? FERRAMENTA}, 'x', ${o.efeito ?? 'reservado'})`
  if (o.envio) {
    await admin`insert into conexao (escritorio_id, id, conector_id) values (${s.esc}, 'cx', 'envio-de-teste') on conflict do nothing`
    await admin`insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, versao_adaptador, chave, situacao, pode_ter_saido) values (${s.esc}, 'cx', 'envio-de-teste', 'enviar', 'envio', '1', ${chave}, ${o.envio.situacao}, ${o.envio.pode_ter_saido})`
  }
  return { id, chave, cartao_id: c?.id as string | undefined }
}
const desistir = (execucao_id: string, ctx: ContextoExec = gestora, motivo = 'a justificativa saiu errada') => comEscritorio(admin, s.esc, (tx) => desistirDaExecucaoParada(tx, new PortaEventos(h.boss), ctx, { execucao_id, motivo }))
const como = async (x: { id: string; chave: string }) => {
  const [r] = await admin`select e.estado, e.erro ->> 'codigo' as codigo, f.estado as efeito from execucao e join efeito_externo f on f.escritorio_id = e.escritorio_id and f.execucao_id = e.id where e.id = ${x.id}`
  return { ...r }
}
const INTACTA = { estado: 'falhou', codigo: null, efeito: 'reservado' }

describe('desistir da execução parada', () => {
  it('sem ter saído, solta o envio, cancela o cartão pendente e deixa o evento; ela não se retoma', async () => {
    for (const envio of [undefined, { situacao: 'falhou', pode_ter_saido: false }, { situacao: 'morta', pode_ter_saido: false }]) {
      const x = await parada({ envio, cartao: true })
      const { evento_id } = await desistir(x.id)
      expect(await como(x)).toEqual({ estado: 'cancelada', codigo: 'DESISTIU', efeito: 'falhou' })
      expect((await admin`select status, comentario, decidido_por from cartao_aprovacao where id = ${x.cartao_id!}`)[0]).toEqual({ status: 'cancelado', comentario: 'a justificativa saiu errada', decidido_por: null })
      expect((await admin`select nome, ferramenta, setor_id, cliente_id, ator_id, execucao_id, texto from evento where id = ${evento_id}`)[0]).toMatchObject({ nome: 'execucao.desistir', ferramenta: FERRAMENTA, setor_id: 'contabil', cliente_id: s.cliente, ator_id: 'u-gestora', execucao_id: x.id, texto: expect.stringContaining('a justificativa saiu errada') })
      // O envio parado se encerra junto: ninguém o devolve à fila depois.
      expect((await admin`select situacao from conexao_execucao where chave = ${x.chave}`).map((l) => l.situacao)).toEqual(envio ? ['falhou'] : [])
      await expect(h.motor.retomar(gestora, x.id)).rejects.toMatchObject({ codigo: 'EXECUCAO_NAO_RETOMAVEL' })
      await expect(desistir(x.id)).rejects.toMatchObject({ codigo: 'EXECUCAO_NAO_PARADA' })
    }
  })

  it('a chave que veio de outro pedido guarda a origem do envio dele; o efeito que já falhou não se desiste', async () => {
    const anterior = { execucao_id: 'ex-a', cartao_id: 'c-a', argumentos_hash: 'h-a' }
    const x = await parada()
    await admin`update efeito_externo set resultado = ${admin.json({ anterior })} where chave = ${x.chave}`
    await desistir(x.id)
    expect((await admin`select resultado from efeito_externo where chave = ${x.chave}`)[0]!.resultado).toMatchObject({ codigo: 'DESISTIU', envios: [anterior, { execucao_id: x.id }], desistidos: [{ execucao_id: x.id }] })
    const y = await parada({ efeito: 'falhou' })
    await admin`update efeito_externo set resultado = ${admin.json({ codigo: 'X', anterior })} where chave = ${y.chave}`
    await expect(desistir(y.id)).rejects.toMatchObject({ codigo: 'NADA_RESERVADO' })
    expect((await admin`select resultado from efeito_externo where chave = ${y.chave}`)[0]!.resultado).toEqual({ codigo: 'X', anterior })
  })

  it('se pode ter saído, está saindo ou não se sabe, recusa e manda retomar', async () => {
    for (const o of [
      { envio: { situacao: 'falhou', pode_ter_saido: true } },
      { envio: { situacao: 'morta', pode_ter_saido: true } },
      { envio: { situacao: 'em_duvida', pode_ter_saido: true } },
      { envio: { situacao: 'em_andamento', pode_ter_saido: true } },
      { envio: { situacao: 'na_fila', pode_ter_saido: false } },
      { envio: { situacao: 'ok', pode_ter_saido: false } },
      // Um conector que não passa pela estrutura não deixa marca nenhuma.
      { ferramenta: 'sem.marca' },
    ]) {
      const x = await parada(o)
      await expect(desistir(x.id), JSON.stringify(o)).rejects.toMatchObject({ codigo: 'PODE_TER_SAIDO', acao_sugerida: { ferramenta: 'execucao.retomar', argumentos: { execucao_id: x.id } } })
      expect(await como(x), JSON.stringify(o)).toEqual(INTACTA)
    }
  })

  it('só o que parou, só o que segura um envio, só uma pessoa do setor e só com motivo', async () => {
    for (const estado of ['aguardando_externo', 'executando', 'aguardando_cartao', 'concluida']) await expect(desistir((await parada({ estado })).id), estado).rejects.toMatchObject({ codigo: 'EXECUCAO_NAO_PARADA' })
    for (const efeito of ['confirmado', 'falhou']) await expect(desistir((await parada({ efeito })).id), efeito).rejects.toMatchObject({ codigo: 'NADA_RESERVADO' })
    const x = await parada()
    await expect(desistir(x.id, await integrante(admin, s.esc, 'u-gestora'))).rejects.toMatchObject({ codigo: 'SO_PESSOA' })
    await expect(desistir(x.id, await pessoa(admin, s.esc, 'u-fiscal', 'tela'))).rejects.toMatchObject({ codigo: 'NEGADO' })
    await expect(desistir(x.id, gestora, '  ')).rejects.toMatchObject({ codigo: 'MOTIVO_OBRIGATORIO' })
    await expect(desistir('outra')).rejects.toMatchObject({ codigo: 'EXECUCAO_INEXISTENTE' })
    // A de outro escritório não existe para este.
    const daqui = s
    s = await semear(admin)
    const la = await parada()
    s = daqui
    await expect(desistir(la.id)).rejects.toMatchObject({ codigo: 'EXECUCAO_INEXISTENTE' })
    expect(await como(x)).toEqual(INTACTA)
  })

  it('a mesma regra de retomar: quem pediu, quem responde por ela ou a gestão; colega do setor não', async () => {
    const [ana, bruno] = [await pessoa(admin, s.esc, 'u-ana', 'tela'), await pessoa(admin, s.esc, 'u-bruno', 'tela')]
    for (const coluna of ['solicitante_id', 'responsavel_id']) {
      const x = await parada()
      await admin`update execucao set ${admin(coluna)} = 'u-ana' where id = ${x.id}`
      await expect(desistir(x.id, bruno), coluna).rejects.toMatchObject({ codigo: 'NEGADO' })
      await expect(h.motor.retomar(bruno, x.id), coluna).rejects.toMatchObject({ codigo: 'NEGADO' })
      expect(await como(x), coluna).toEqual(INTACTA)
      await desistir(x.id, ana)
      expect((await como(x)).estado, coluna).toBe('cancelada')
    }
  })

  it('quem aprovou o ato é avisado, e só ele; se é quem desiste, ninguém avisa', async () => {
    const avisos = (id: string) => admin`select destinatario_tipo, destinatario_ids, cliente_id, setor_id, corpo from notificacao where escritorio_id = ${s.esc} and id like ${`desistencia:${id}:%`}`
    for (const [decidiu, avisa] of [['u-ana', true], ['u-gestora', false]] as const) {
      const x = await parada()
      const [c] = await admin`insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, execucao_id, tipo) values (${s.esc}, ${FERRAMENTA}, '{}', 'x', 'Transmitir a ECD de 2025', 'usuario', 'u-ana', '{u-ana,u-gestora}', 'pendente', ${x.id}, 'aprovacao') returning id`
      await admin.begin((tx) => naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'aprovado', decidido_por = ${decidiu}, decidido_em = now() where id = ${c!.id}`))
      await admin`update efeito_externo set cartao_id = ${c!.id} where chave = ${x.chave}`
      await desistir(x.id)
      const linhas = await avisos(x.id)
      expect(linhas, decidiu).toHaveLength(avisa ? 1 : 0)
      if (avisa) expect(linhas[0]).toEqual({ destinatario_tipo: 'usuario', destinatario_ids: ['u-ana'], cliente_id: s.cliente, setor_id: 'contabil', corpo: expect.stringMatching(/desistiu antes de sair: a justificativa saiu errada.*Transmitir a ECD de 2025/) })
    }
  })

  it('num setor criado pelo escritório, o aviso e o evento guardam o identificador dele, e não o código', async () => {
    await admin`insert into setor (escritorio_id, id, codigo, nome_padrao, nome_exibido, tem_equipe) values (${s.esc}, 'st-pericia', 'pericia', 'Perícia', 'Perícia', true)`
    await admin`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${s.esc}, 'u-gestora', 'st-pericia', 'gestao', current_date - 1)`
    const x = await parada()
    const [c] = await admin`insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, execucao_id, tipo) values (${s.esc}, ${FERRAMENTA}, '{}', 'x', 'Entregar o laudo', 'usuario', 'u-ana', '{u-ana,u-gestora}', 'pendente', ${x.id}, 'aprovacao') returning id`
    await admin.begin((tx) => naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set status = 'aprovado', decidido_por = 'u-ana', decidido_em = now() where id = ${c!.id}`))
    await admin`update efeito_externo set cartao_id = ${c!.id} where chave = ${x.chave}`
    await admin`update execucao set setor = 'pericia' where id = ${x.id}`
    const { evento_id } = await desistir(x.id, await pessoa(admin, s.esc, 'u-gestora', 'tela'))
    expect((await admin`select setor_id from evento where id = ${evento_id}`)[0]!.setor_id).toBe('st-pericia')
    expect((await admin`select destinatario_ids, setor_id from notificacao where escritorio_id = ${s.esc} and id like ${`desistencia:${x.id}:%`}`).map((l) => ({ ...l }))).toEqual([{ destinatario_ids: ['u-ana'], setor_id: 'st-pericia' }])
  })

  it('o worker que ainda está vivo gravou a marca no mesmo instante: quem desiste espera por ele, e vê', async () => {
    const x = await parada({ envio: { situacao: 'falhou', pode_ter_saido: false } })
    let soltar!: () => void
    const segurar = new Promise<void>((r) => (soltar = r))
    let presa!: () => void
    const pronta = new Promise<void>((r) => (presa = r))
    // A posse do envio: prende a linha dele, depois o efeito, grava a marca e confirma.
    const worker = comEscritorio(comPapel(admin, PAPEL_WORKER), s.esc, async (tx) => {
      await tx`select 1 from conexao_execucao where chave = ${x.chave} for update`
      await tx`select 1 from efeito_externo where chave = ${x.chave} and execucao_id = ${x.id} and estado = 'reservado' for update`
      await tx`update conexao_execucao set situacao = 'em_andamento', pode_ter_saido = true where chave = ${x.chave}`
      presa()
      await segurar
    })
    await pronta
    let acabou = false
    const pessoaDesiste = desistir(x.id).then(() => 'desistiu', (e: { codigo: string }) => e.codigo).finally(() => (acabou = true))
    await new Promise((r) => setTimeout(r, 300))
    expect(acabou).toBe(false)
    soltar()
    await worker
    expect(await pessoaDesiste).toBe('PODE_TER_SAIDO')
    expect(await como(x)).toEqual(INTACTA)
  })
})
