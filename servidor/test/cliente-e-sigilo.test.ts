import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ferramentasTipadas, TABELAS_DO_SERVIDOR } from '@heild/dominio'
import { conversaParaTela } from '@/nucleo/mapeadores'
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
      await op(c1, 'tarefas.mudarStatus', 'tb1', 'concluida'),
      await linhas(c1, [{ tabela: 'tarefa', linha: { id: 'tb1', titulo: 'Do c1' } }]),
    ]) {
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
      expect(r.corpo.linhas).toBeUndefined()
    }
    expect(await linhaDe('tarefa', 'tb1')).toEqual(antes)
  })

  it('não muda nem conclui o trabalho interno sobre a empresa dela, e só conclui o que esperam dela', async () => {
    const interna = await linhaDe('tarefa', 't24') // Apurar ISS, do c1
    expect(interna.cliente_id).toBe('c1')
    for (const r of [
      await ferramenta(app, c1, 'tarefa.atualizar', { tarefa_id: 't24', campos: { titulo: 'Trocado', prazo_legal: '2027-01-01' } }),
      await ferramenta(app, c1, 'tarefa.concluir', { tarefa_id: 't24' }),
      await op(c1, 'tarefas.mudarStatus', 't24', 'concluida'),
      await linhas(c1, [{ tabela: 'tarefa', linha: { id: 't24', titulo: 'Trocado' } }]),
      await ferramenta(app, c1, 'tarefa.concluir', { tarefa_id: 't10' }), // pedido dele, nas mãos do escritório
    ])
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
    expect((await ferramenta(app, c1, 'tarefa.iniciar', { tarefa_id: 't24' })).corpo.codigo).toBe('NEGADO')
    expect((await ferramenta(app, c1, 'tarefa.cancelar', { tarefa_id: 't10', motivo: 'Não quero mais' })).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
    expect(await linhaDe('tarefa', 't24')).toEqual(interna)
    expect((await linhaDe('tarefa', 't10')).status).toBe('em_andamento')
    const r = await ferramenta(app, c1, 'tarefa.concluir', { tarefa_id: 't17' }) // aguardando o cliente
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  })

  it('faz andar só o que esperava por ela, e nunca a arquivada', async () => {
    // Cópias de um pedido do c1, cada uma num ponto do caminho.
    const nova = (id: string, status: string, origem: string, arquivado_em: string | null) =>
      banco()`insert into tarefa select (jsonb_populate_record(t, ${banco().json({ id, status, origem, titulo: id, arquivado_em })})).* from tarefa t where escritorio_id = ${ESC} and id = 't10'`
    const casos = [
      ['tk-espera', 'aguardando_cliente', 'obrigacao', 200],
      ['tk-arquivada', 'aguardando_cliente', 'obrigacao', 403],
      // Quem começa o pedido é o escritório: qualquer contato da empresa começaria o do colega.
      ['tk-pedido', 'a_fazer', 'pedido_cliente', 403],
      ['tk-revisao', 'em_revisao', 'pedido_cliente', 403],
      ['tk-feita', 'concluida', 'pedido_cliente', 403],
    ] as const
    for (const [id, status, origem, esperado] of casos)
      for (const porta of ['ferramenta', 'operacao']) {
        const alvo = `${id}-${porta}`
        await nova(alvo, status, origem, id === 'tk-arquivada' ? '2026-11-01T12:00:00Z' : null)
        const r = porta === 'ferramenta' ? await ferramenta(app, c1, 'tarefa.iniciar', { tarefa_id: alvo }) : await op(c1, 'tarefas.mudarStatus', alvo, 'em_andamento')
        expect(r.status, `${alvo}: ${JSON.stringify(r.corpo)}`).toBe(esperado)
        expect((await linhaDe('tarefa', alvo)).status, alvo).toBe(esperado === 200 ? 'em_andamento' : status)
        if (id === 'tk-arquivada') expect((await ferramenta(app, c1, 'tarefa.concluir', { tarefa_id: alvo })).corpo.codigo).toBe('NEGADO')
      }
  })

  it('não liga uma tarefa à de outro cliente, não grava registro sem empresa, e `validar_apenas` já avisa', async () => {
    const nova = { id: 'tk-teste-filha', cliente_id: 'c1', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Filha', origem: 'pedido_cliente', status: 'a_fazer', tarefa_pai_id: 'tb1' }
    const semEmpresa = { ...nova, id: 'tk-teste-orfa', cliente_id: null, tarefa_pai_id: null }
    // A ligação com o que é dele não dispensa dizer de quem é a linha.
    const [minha] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c1' limit 1`
    const ligadas = [{ ...semEmpresa, id: 'tk-teste-orfa-pai', tarefa_pai_id: 't17' }, { ...semEmpresa, id: 'tk-teste-orfa-conversa', conversa_id: minha.id }]
    for (const { id, setor_id, atividade_id, titulo, tarefa_pai_id, ...resto } of ligadas) {
      const conversa_id = 'conversa_id' in resto ? resto.conversa_id : undefined
      const t = await ferramenta(app, c1, 'tarefa.criar', { id, setor_id, atividade_id, titulo, ...(tarefa_pai_id ? { tarefa_pai_id } : {}), ...(conversa_id ? { conversa_id } : {}) })
      expect([t.status, t.corpo.codigo], JSON.stringify(t.corpo)).toEqual([403, 'NEGADO'])
    }
    // E a dele não vira de ninguém.
    const solta = await linhas(c1, [{ tabela: 'tarefa', linha: { id: 't17', cliente_id: null } }])
    expect(solta.status, JSON.stringify(solta.corpo)).not.toBe(200)
    expect((await linhaDe('tarefa', 't17')).cliente_id).toBe('c1')
    for (const linha of [nova, semEmpresa, ...ligadas]) {
      const r = await linhas(c1, [{ tabela: 'tarefa', linha }])
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
      expect(await linhaDe('tarefa', linha.id)).toBeUndefined()
      const v = await operacao(app, c1, { tipo: 'linhas', gravar: [{ tabela: 'tarefa', linha }], remover: [] }, { validar_apenas: true })
      expect(v.corpo).toMatchObject({ resultado: 'validado', erros: [{ codigo: 'NEGADO' }] })
    }
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, pode_aprovar, status, extras) values (${ESC}, 'ca-validar', 'tarefa.concluir', 'Validar', 'integrante', ${['u1']}, 'pendente', '{"setor":"dp"}')`
    const cartao = await operacao(app, adm, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha: { id: 'ca-validar', pode_aprovar: ['u1', 'u7'] } }], remover: [] }, { validar_apenas: true })
    expect(cartao.corpo).toMatchObject({ resultado: 'validado', erros: [{ codigo: 'IMUTAVEL' }] })
  })

  it('não escreve, por operação, na conversa de outro cliente nem liga a ela um registro seu', async () => {
    const [dela] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c2' limit 1`
    const [minha] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c1' limit 1`
    const msg = (id: string, conversa_id: string) => op(c1, 'mensagens.criar', { id, conversa_id, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi' })
    const r = await msg('m-teste-alheia', dela.id)
    expect([r.status, r.corpo.codigo]).toEqual([403, 'NEGADO'])
    const t = await ferramenta(app, c1, 'tarefa.criar', { id: 'tk-teste-ligada', cliente_id: 'c1', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Pedido', conversa_id: dela.id })
    expect([t.corpo.codigo, t.corpo.campo], JSON.stringify(t.corpo)).toEqual(['NEGADO', 'tarefa.conversa_id'])
    expect(await linhaDe('mensagem', 'm-teste-alheia')).toBeUndefined()
    expect(await linhaDe('tarefa', 'tk-teste-ligada')).toBeUndefined()
    // Na própria, escreve; e a resposta não traz o que o app dela não lê (mensagem e evento).
    const ok = await msg('m-teste-minha', minha.id)
    expect(ok.status, JSON.stringify(ok.corpo)).toBe(200)
    // Volta a conversa, que o servidor atualizou, só com o que o cliente lê: sem a ficha, o responsável nem o resumo.
    expect(Object.keys(ok.corpo.linhas)).toEqual(['conversa'])
    expect(ok.corpo.linhas.conversa).toMatchObject([{ id: minha.id, extras: null }])
    for (const k of ['responsavel_id', 'resumo', 'religada', 'cliente_inferido', 'assunto']) expect(ok.corpo.linhas.conversa[0][k] ?? null, k).toBeNull()
    expect([ok.corpo.eventos, ok.corpo.evento_id]).toEqual([[], null])
    expect(await linhaDe('mensagem', 'm-teste-minha')).toBeDefined()
  })

  it('abre conversa nova com a primeira mensagem no mesmo pedido, e só na empresa dela', async () => {
    const pedido = (id: string, cliente_id: string, conversaDaMensagem = id) =>
      linhas(c1, [
        { tabela: 'conversa', linha: { id, cliente_id, setor_id: 'fiscal', status: 'nova', canal_resposta_atual: 'whatsapp', etiquetas: [], ultima_mensagem_em: '2026-11-18T12:00:00.000Z', ordem: -1 } },
        { tabela: 'mensagem', linha: { id: `${id}-m1`, conversa_id: conversaDaMensagem, ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi', origem_externa: false } },
      ])
    const [dela] = await banco()`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c2' limit 1`
    for (const r of [await pedido('cv-teste-c2', 'c2'), await pedido('cv-teste-mista', 'c1', dela.id), await pedido('cv-teste-solta', 'c1', 'cv-que-nao-existe')]) expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
    for (const id of ['cv-teste-c2', 'cv-teste-mista', 'cv-teste-solta']) expect(await linhaDe('conversa', id)).toBeUndefined()
    const r = await pedido('cv-teste-minha', 'c1')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await linhaDe('mensagem', 'cv-teste-minha-m1')).conversa_id).toBe('cv-teste-minha')
  })

  it('recebe a conversa sem a ficha do escritório, e a tela a monta mesmo assim', async () => {
    const minhas = await recebe(c1, 'conversa')
    expect(minhas.length).toBeGreaterThan(0)
    for (const c of minhas) {
      expect(c.extras).toBeNull()
      // De quem é a conversa ninguém da equipe confirmou aqui: vai sem nome, como o contato dela e o resto da ficha.
      expect(c.pessoa_nome).toBeNull()
      expect(conversaParaTela(c as never, [])).toMatchObject({ id: c.id, status: c.status, pessoa: { nome: '', papel: '', contato: '' }, etiquetas: [], previa: '', itens: [] })
    }
  })

  it('o nome que o integrante escreve no cadastro não chega a nenhum login do cliente; o que uma pessoa confirmou, só a quem fala', async () => {
    const [p] = await banco()`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Perfil do WhatsApp', 'cliente') returning id`
    await banco()`insert into conversa (escritorio_id, id, setor_id, status, pessoa_id, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'cv-nome', 'gestao_atendimento', 'em_atendimento', ${p.id}, 'c1', 'whatsapp', now())`
    const dela = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: String(p.id) })
    const colega = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: 'p-colega' })
    const recebido = async (t: string) => {
      const l = await recebe(t, 'conversa')
      return { nome: l.find((c) => c.id === 'cv-nome')!.pessoa_nome, tudo: JSON.stringify(l) }
    }
    const renomear = async (nome: string, o = {}) => {
      const r = await ferramenta(app, adm, 'pessoa.atualizar', { pessoa_id: p.id, campos: { nome } }, o)
      expect([r.status, r.corpo.resultado], JSON.stringify(r.corpo)).toEqual([200, 'ok'])
    }
    // Uma pessoa cadastra o contato e escreve o nome: a própria pessoa o recebe; a colega e o login que não diz quem é, não.
    await banco()`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id, confirmado) values (${ESC}, ${p.id}, 'c1', true)`
    expect((await recebido(dela)).nome).toBeNull()
    await renomear('João Souza')
    expect((await recebido(dela)).nome).toBe('João Souza')
    for (const t of [colega, c1]) expect((await recebido(t)).tudo).not.toContain('João Souza')
    // O plantio da leitura: o integrante de Atendimento muda o nome, sem cartão, e o cliente sincroniza.
    await renomear('João Caloteiro (cobrar antes)', { integrante: 'i-atendimento' })
    expect((await linhaDe('conversa', 'cv-nome')).pessoa_nome).toBe('João Caloteiro (cobrar antes)')
    for (const t of [dela, colega, c1]) {
      const r = await recebido(t)
      expect(r.nome).toBeNull()
      expect(r.tudo).not.toMatch(/Caloteiro|cobrar antes/)
    }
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

  it('o que aconteceu com o cartão só chega a quem lê o cartão', async () => {
    const segredo = 'Demitir Fulano, rescisão R$ 16.762'
    const cartao = (id: string, extras: object) =>
      ferramenta(app, ana, 'cartao.criar', { id, ferramenta: 'dp.rescisao.calcular', argumentos: { valor: '16762' }, resumo_humano: segredo, pedido_por_tipo: 'integrante', pedido_por_id: 'i-dp', pode_aprovar: ['u3'], status: 'pendente', extras })
    for (const [id, extras] of [['ca-ev-dp', { setor: 'dp', cliente_id: 'c1' }], ['ca-ev-solto', {}]] as const) {
      const criado = await cartao(id, extras)
      expect(criado.status, JSON.stringify(criado.corpo)).toBe(200)
      const r = await ferramenta(app, ana, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    }
    const eventos = await banco()`select ferramenta, setor_id, cliente_id from evento where escritorio_id = ${ESC} and resultado_ref = 'ca-ev-dp'`
    expect(eventos).toHaveLength(2)
    for (const e of eventos) expect(e).toMatchObject({ ferramenta: 'dp.rescisao.calcular', setor_id: 'dp', cliente_id: 'c1' })
    const ve = async (t: string) => {
      const lista = await ferramenta(app, t, 'evento.listar', { limite: 100, visao: 'tela' })
      expect(lista.status, JSON.stringify(lista.corpo)).toBe(200)
      return (lista.corpo.dados.linhas as Record<string, unknown>[]).filter((e) => String(e.texto).includes(segredo)).map((e) => String(e.resultado_ref))
    }
    expect(await ve(rafael)).toEqual([])
    for (const t of [ana, adm]) expect([...new Set(await ve(t))].sort()).toEqual(['ca-ev-dp', 'ca-ev-solto'])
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
    // Nenhuma das internas sai pela sincronização, pela porta genérica nem por outra ferramenta de leitura.
    const r = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${adm}` } })
    expect(Object.keys(r.json().tabelas).filter((t) => t in TABELAS_DO_SERVIDOR)).toEqual([])
    for (const tabela of Object.keys(TABELAS_DO_SERVIDOR)) {
      const w = await linhas(adm, [{ tabela, linha: { id: 'x-teste' } }])
      expect([w.status, w.corpo.codigo], `${tabela}: ${JSON.stringify(w.corpo)}`).toEqual(tabela.includes('.') ? [400, 'ENTRADA_INVALIDA'] : [422, 'TABELA_SEM_REGRA'])
    }
    // Quem lê cada interna é a ferramenta dela. Uma nova entra aqui de propósito, com a visão compacta dela.
    const leem = ferramentasTipadas.filter((f) => f.tipo === 'leitura' && String((f as { tabela?: string }).tabela) in TABELAS_DO_SERVIDOR).map((f) => f.nome)
    expect(leem).toEqual(['agente.saude'])
    // Pela tela inteira também só sai o que a visão compacta declara: a linha do servidor não tem recorte por campo.
    const inteira = await ferramenta(app, adm, 'agente.saude', { visao: 'tela' })
    expect(JSON.stringify(inteira.corpo)).not.toContain('x'.repeat(44))
  })
})

describe('a conversa com os integrantes', () => {
  const mensagem = (id: string, sessao_chave: string, extras: object = {}) => ({ tabela: 'mensagem_integrante', linha: { id, sessao_chave, autor_tipo: 'usuario', autor_id: 'Ana', corpo: 'Particular', extras } })
  it('com o time de outro setor, ninguém altera a fala de uma pessoa; a do integrante, só o motor simulado termina', async () => {
    expect((await linhas(ana, [mensagem('mi-time-pessoa', 'time:i-dp')])).status).toBe(200)
    const fala = { tabela: 'mensagem_integrante', linha: { id: 'mi-time-fala', sessao_chave: 'time:i-dp', autor_tipo: 'integrante', autor_id: 'dp', corpo: '', extras: {} } }
    expect((await linhas(ana, [fala])).status).toBe(200)
    const trocar = (id: string) => linhas(rafael, [{ tabela: 'mensagem_integrante', linha: { id, corpo: 'Trocado' } }])
    expect((await trocar('mi-time-pessoa')).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await linhaDe('mensagem_integrante', 'mi-time-pessoa')).corpo).toBe('Particular')
    expect((await trocar('mi-time-fala')).status).toBe(200)
  })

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

  it('a mensagem não muda de conversa: trocar a chave não abre a de ninguém', async () => {
    const r = await linhas(rafael, [{ tabela: 'mensagem_integrante', linha: { id: 'mi-teste-ana', sessao_chave: 'time:i-geral' } }])
    expect([r.status, r.corpo.codigo]).toEqual([422, 'NAO_ENCONTRADO'])
    expect(JSON.stringify(r.corpo)).not.toContain('Particular')
    const dona = await linhas(ana, [{ tabela: 'mensagem_integrante', linha: { id: 'mi-teste-ana', sessao_chave: 'time:i-geral' } }])
    expect([dona.status, dona.corpo.codigo]).toEqual([422, 'IMUTAVEL'])
    expect(await linhaDe('mensagem_integrante', 'mi-teste-ana')).toMatchObject({ corpo: 'Particular', sessao_chave: 'assistente:conversa-1' })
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
