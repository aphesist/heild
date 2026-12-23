import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * A pessoa do cliente só mexe no que é da empresa dela e só recebe de volta o que pode ler; o cartão só
 * chega a quem é dele; a conversa com o Assistente, só a quem escreveu (BE-SYNC, revisão independente).
 */
const ESC = 'esc-andrade'
const app = api()
let adm: string, ana: string, rafael: string, c1: string
const op = (t: string, nome: string, ...argumentos: unknown[]) => operacao(app, t, { tipo: 'operacao', operacao: nome, argumentos })
const linhas = (t: string, gravar: object[], remover: object[] = []) => operacao(app, t, { tipo: 'linhas', gravar, remover } as never)
const linhaDe = async (tabela: string, id: string) => (await banco()`select * from ${banco()(tabela)} where escritorio_id = ${ESC} and id = ${id}`)[0]
const recebe = async (t: string, tabela: string) => {
  const r = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })
  expect(r.statusCode).toBe(200)
  return r.json().tabelas[tabela] as Record<string, any>[]
}

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' }) // DP
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' }) // Fiscal e Notas
  c1 = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
})
afterAll(() => app.close())

describe('a pessoa do cliente', () => {
  it('não mexe na tarefa de outro cliente, por ferramenta, operação ou linha, nem cria uma para ele', async () => {
    const antes = await linhaDe('tarefa', 'tb1') // do c2
    expect(antes.cliente_id).toBe('c2')
    for (const r of [
      await ferramenta(app, c1, 'tarefa.atualizar', { tarefa_id: 'tb1', campos: { titulo: 'Do c1' } }),
      await ferramenta(app, c1, 'tarefa.criar', { cliente_id: 'c2', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'No c2' }),
      await linhas(c1, [{ tabela: 'tarefa', linha: { id: 'tb1', titulo: 'Do c1' } }]),
    ]) {
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
      expect(r.corpo.linhas).toBeUndefined()
    }
    expect(await linhaDe('tarefa', 'tb1')).toEqual(antes)
  })

  it('não escreve na conversa de outro cliente nem liga a ela um registro seu', async () => {
    const [dela] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c2' limit 1`
    const [minha] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c1' limit 1`
    const msg = (id: string, conversa_id: string) => op(c1, 'mensagens.criar', { id, conversa_id, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi' })
    const r = await msg('m-teste-alheia', dela.id)
    expect([r.status, r.corpo.codigo, r.corpo.campo]).toEqual([403, 'NEGADO', 'mensagem.conversa_id'])
    const t = await ferramenta(app, c1, 'tarefa.criar', { id: 'tk-teste-ligada', cliente_id: 'c1', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Pedido', conversa_id: dela.id })
    expect([t.corpo.codigo, t.corpo.campo], JSON.stringify(t.corpo)).toEqual(['NEGADO', 'tarefa.conversa_id'])
    expect(await linhaDe('mensagem', 'm-teste-alheia')).toBeUndefined()
    expect(await linhaDe('tarefa', 'tk-teste-ligada')).toBeUndefined()
    // Na própria, escreve; e a resposta não traz o que o app dela não lê (mensagem e evento).
    const ok = await msg('m-teste-minha', minha.id)
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200)
    expect(ok.corpo.linhas).toEqual({})
    expect(await linhaDe('mensagem', 'm-teste-minha')).toBeDefined()
  })

  it('só aprova o lote da empresa dela, em nome próprio e se o cartão a nomeia', async () => {
    const antes = [await linhaDe('bpo_lote', 'lt2'), await linhaDe('cartao_aprovacao', 'ca-lt2')] // c4, Dra. Lívia Mendes
    const outroCliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', nome: 'Dra. Lívia Mendes' })
    const semLista = await entrar(app, { escritorio_id: ESC, cliente_id: 'c4', nome: 'Recepção' })
    const livia = await entrar(app, { escritorio_id: ESC, cliente_id: 'c4', nome: 'Dra. Lívia Mendes' })
    for (const [t, nome] of [[outroCliente, 'Dra. Lívia Mendes'], [semLista, 'Recepção'], [semLista, 'Dra. Lívia Mendes']] as const)
      for (const r of [await op(t, 'bpo.lotes.aprovar', 'lt2', nome), await op(t, 'bpo.lotes.recusar', 'lt2', nome, 'não')]) expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
    expect([await linhaDe('bpo_lote', 'lt2'), await linhaDe('cartao_aprovacao', 'ca-lt2')]).toEqual(antes)
    const r = await op(livia, 'bpo.lotes.aprovar', 'lt2', 'Dra. Lívia Mendes')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.linhas.cartao_aprovacao).toBeUndefined()
    expect(r.corpo.linhas.evento).toBeUndefined()
    expect(await linhaDe('cartao_aprovacao', 'ca-lt2')).toMatchObject({ status: 'aprovado', decidido_por: 'Dra. Lívia Mendes' })
  })
})

describe('o cartão na sincronização', () => {
  const novo = (id: string, extras: object, pode: string[] = [], pedido = 'i-dp') =>
    banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values (${ESC}, ${id}, 'tarefa.concluir', '{"salario":"5000"}', 'Do DP', ${pedido.startsWith('i-') ? 'integrante' : 'usuario'}, ${pedido}, ${pode}, 'pendente', ${banco().json(extras as never)})`
  it('chega a quem tem o setor, a quem decide e a quem pediu; aos outros, não', async () => {
    await novo('ca-ver-dp', { setor: 'dp' })
    await novo('ca-ver-nomeado', { setor: 'dp' }, ['u7'])
    await novo('ca-ver-pediu', { setor: 'dp' }, ['u1'], 'u7')
    await novo('ca-ver-sem-setor', {})
    const ve = async (t: string) => (await recebe(t, 'cartao_aprovacao')).map((c) => c.id).filter((id) => id.startsWith('ca-ver-')).sort()
    expect(await ve(rafael)).toEqual(['ca-ver-nomeado', 'ca-ver-pediu'])
    expect(await ve(ana)).toEqual(['ca-ver-dp', 'ca-ver-nomeado', 'ca-ver-pediu'])
    expect(await ve(adm)).toEqual(['ca-ver-dp', 'ca-ver-nomeado', 'ca-ver-pediu', 'ca-ver-sem-setor'])
    const lista = (await ferramenta(app, rafael, 'aprovacao.listar', {})).corpo.dados.linhas.map((c: { id: string }) => c.id)
    expect(lista).not.toContain('ca-ver-dp')
  })

  it('a resposta guardada da decisão nunca sai do servidor', async () => {
    const pedido = await operacao(app, adm, { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [{ conversa_id: 'cv2', direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo: 'Resposta que não sai.' }] }, { integrante: 'i-atendimento' })
    expect(pedido.status, JSON.stringify(pedido.corpo)).toBe(202)
    const id = pedido.corpo.cartao_id as string
    const r = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.linhas.cartao_aprovacao[0]).not.toHaveProperty('resposta')
    expect((await linhaDe('cartao_aprovacao', id)).resposta).not.toBeNull()
    const linha = (await recebe(adm, 'cartao_aprovacao')).find((c) => c.id === id)!
    expect(linha.status).toBe('aprovado')
    expect(linha).not.toHaveProperty('resposta')
    const completa = await ferramenta(app, adm, 'aprovacao.listar', { status: ['aprovado'], visao: 'tela' })
    for (const c of completa.corpo.dados.linhas) expect(c).not.toHaveProperty('resposta')
  })
})

describe('a tabela interna do servidor', () => {
  it('sai pela ferramenta própria, para quem ela autoriza, e por nenhum outro caminho', async () => {
    await banco()`insert into dispositivo_agente (escritorio_id, id, nome, sistema, arquitetura, versao_agente, chave_publica, pareado_por) values (${ESC}, 'da-teste', 'Servidor da sala', 'linux', 'amd64', '0.1.0', ${'x'.repeat(44)}, 'u1')`
    const saude = async (t: string) => ferramenta(app, t, 'agente.saude', {})
    expect((await saude(adm)).corpo.dados.linhas.map((l: { id: string }) => l.id)).toContain('da-teste')
    for (const t of [rafael, c1]) expect((await saude(t)).status).toBe(403)
    expect(await recebe(adm, 'dispositivo_agente')).toBeUndefined()
  })
})

describe('a conversa com os integrantes', () => {
  const mensagem = (id: string, sessao_chave: string, extras: object = {}) => ({ tabela: 'mensagem_integrante', linha: { id, sessao_chave, autor_tipo: 'usuario', autor_id: 'Ana', corpo: 'Particular', extras } })
  it('com o Assistente, só quem escreveu lê, e ninguém escreve em nome de outra pessoa', async () => {
    expect((await linhas(ana, [mensagem('mi-teste-ana', 'assistente:conversa-1')])).status).toBe(200)
    expect((await linhas(rafael, [mensagem('mi-teste-rafael', 'assistente:conversa-1', { dono_id: 'u3' })])).status).toBe(200)
    const ve = async (t: string) => (await recebe(t, 'mensagem_integrante')).map((m) => m.id).filter((id) => id.startsWith('mi-teste-')).sort()
    expect(await ve(ana)).toEqual(['mi-teste-ana'])
    expect(await ve(rafael)).toEqual(['mi-teste-rafael'])
    expect(await ve(adm)).toEqual([])
    const r = await linhas(rafael, [{ tabela: 'mensagem_integrante', linha: { id: 'mi-teste-ana', corpo: 'Trocada', extras: { dono_id: 'u7' } } }])
    expect([r.status, r.corpo.codigo]).toEqual([422, 'NAO_ENCONTRADO'])
    expect(await linhaDe('mensagem_integrante', 'mi-teste-ana')).toMatchObject({ corpo: 'Particular', extras: { dono_id: 'u3' } })
  })

  it('a cópia que a tela guarda da conversa também é só da pessoa', async () => {
    expect((await ferramenta(app, ana, 'tela.lembrar', { chave: 's01:assistente:u3', valor: { geral: 'segredo' } })).status).toBe(200)
    expect((await recebe(ana, 'registro_tela')).map((x) => x.id)).toContain('s01:assistente:u3')
    for (const t of [rafael, adm]) expect((await recebe(t, 'registro_tela')).map((x) => x.id)).not.toContain('s01:assistente:u3')
  })

  it('a do time segue o setor do integrante; a dos que atendem todos, toda a equipe', async () => {
    const chaves = async (t: string) => new Set((await recebe(t, 'mensagem_integrante')).map((m) => m.sessao_chave as string))
    const doRafael = await chaves(rafael)
    expect([...doRafael].filter((c) => c.startsWith('time:')).sort()).toEqual(['time:i-consultor', 'time:i-fiscal', 'time:i-geral', 'time:i-notas'])
    expect((await chaves(adm)).has('time:i-dp')).toBe(true)
  })
})
