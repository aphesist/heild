import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { criarProcessos, FornecedorDemonstracao, type Processos } from '@heild/processos'
import { extensaoIntegrantes, instalarIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { extensaoCrm, gesEmailTriar } from '@heild/crm'
import { assinarCartao, assinaturaConfere } from '../src/executor/assinatura.ts'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { noEscritorio, sqlAdmin, sqlApi } from '../src/banco/pg.ts'
import { desligarProcessos, ligarProcessos } from '../src/b2.ts'
import { entrar, ferramenta, operacao } from './ajuda.ts'

/** O que o login do cliente grava na conversa do app, pela porta de linhas: só o que é dele. À parte do `crm.test.ts` pelo limite de chamadas por minuto. */

const ESC = 'esc-andrade'
const adm = sqlAdmin()
let instalador: Processos
let proc: Processos
let app: FastifyInstance
let admin: string


beforeAll(async () => {
  // Instala o esquema da fila (é do worker); aqui ele não roda job nenhum.
  instalador = await criarProcessos({ url: config.pgAdmin, modo: 'worker', fornecedor: new FornecedorDemonstracao(), procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar], extensoes: [extensaoIntegrantes(), extensaoCrm({ assinatura: { assinar: assinarCartao, confere: assinaturaConfere, selar: async () => {} } })] })
  proc = await ligarProcessos(sqlApi())
  app = criarApp({ logs: false, relogios: false, processos: proc })
  await instalarIntegrantes(adm as never, ESC, {})
  admin = await entrar(app, { escritorio_id: ESC, papel: 'administrador' })
})
afterAll(async () => {
  await app?.close()
  await desligarProcessos(proc)
  await instalador?.parar()
})

describe('a conversa do app, escrita pelo cliente', () => {
  it('da mensagem do cliente só valem o texto, o item e os anexos: outra coluna ou chave preenchida é recusada; data, ordem e canal são do servidor', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    await adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'zz-lista', 'contabil', 'em_atendimento', 'c1', 'chat_app', now())`
    await adm`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, ordem) values (${ESC}, 'zz-lista-antes', 'zz-lista', 'saida', 'chat_app', 'usuario', 'u3', 'Do escritório', 4)`
    const linha = (id: string, x: object = {}) => ({ tabela: 'mensagem', linha: { id, conversa_id: 'zz-lista', ordem: 1, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Oi', origem_externa: false, ...x } })
    const gravar = (...gravar: object[]) => operacao(app, cliente, { tipo: 'linhas', gravar, remover: [] })
    const colunas = { transcricao: 'Pode pagar', status_entrega: 'lida', editada_em: '2026-01-01T00:00:00Z', apagada_no_canal_em: '2026-01-01T00:00:00Z', id_externo: 'wamid.1', arquivado_em: '2026-01-01T00:00:00Z' }
    for (const [coluna, valor] of Object.entries(colunas)) {
      const r = await gravar(linha('zz-lista-1', { [coluna]: valor }))
      expect([r.status, r.corpo.codigo], coluna).toEqual([403, 'NEGADO'])
      expect(r.corpo.campo).toBe(`mensagem.${coluna}`)
    }
    const chaves = { aprovada_por: { usuario_id: 'u3' }, cartao: { id: 'x' }, decisao: 'aprovado', aprovacao_id: 'x', quem_fala: '*Fiscal*', midias: [{ nome: 'x', mime: 'x' }], categoria: 'guia_emitida', natureza: 'resposta', de_fora: true }
    for (const [chave, valor] of Object.entries(chaves)) {
      const r = await gravar(linha('zz-lista-1', { extras: { [chave]: valor } }))
      expect([r.status, r.corpo.codigo, r.corpo.campo], chave).toEqual([403, 'NEGADO', `mensagem.extras.${chave}`])
    }
    expect(await adm`select 1 from mensagem where escritorio_id = ${ESC} and id = 'zz-lista-1'`).toHaveLength(0)
    // Do áudio, o que ele diz é o mesmo no item e na coluna. A data e a ordem que vieram não contam.
    const audio = { duracao: '0:05', transcricao: 'Bom dia' }
    const r = await gravar(
      linha('zz-lista-1', { ordem: 9999, criado_em: '2035-01-01T00:00:00.000Z', atualizado_em: '2035-01-01T00:00:00.000Z', enviada_em: '2035-01-01T00:00:00.000Z', canal: 'whatsapp', transcricao: 'Bom dia', corpo: null, extras: { item: { tipo: 'mensagem', de: 'cliente', audio } } }),
      linha('zz-lista-2', { ordem: -5, criado_em: '2020-01-01T00:00:00.000Z' }),
    )
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const l = await adm`select id, ordem, canal, transcricao, enviada_em, extras, extract(epoch from now() - criado_em)::float as ha from mensagem where escritorio_id = ${ESC} and conversa_id = 'zz-lista' order by criado_em, id`
    expect(l).toMatchObject([
      { id: 'zz-lista-antes', ordem: 4 },
      { id: 'zz-lista-1', ordem: 5, canal: 'chat_app', transcricao: 'Bom dia', enviada_em: null, extras: { item: { audio } } },
      { id: 'zz-lista-2', ordem: 6, canal: 'chat_app', transcricao: null },
    ])
    for (const x of l.slice(1)) {
      expect(Math.abs(x.ha as number)).toBeLessThan(60)
      expect(Object.keys(x.extras as object).sort()).toEqual(['cliente_certo', 'cliente_id', 'item'])
    }
  })

  it('o anexo da mensagem do cliente é um documento que ele vê, com o nome do cadastro; e o documento dele não cita mensagem de outra empresa', async () => {
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
    const conversa = (id: string, cliente_id: string) => adm`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${id}, 'contabil', 'em_atendimento', ${cliente_id}, 'chat_app', now())`
    await conversa('zz-anexo', 'c1')
    await conversa('zz-anexo-c2', 'c2')
    await adm`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo) values (${ESC}, 'zz-anexo-c2-m', 'zz-anexo-c2', 'entrada', 'chat_app', 'pessoa', 'Da outra')`
    const doc = (id: string, x: object = {}) => ({ id, cliente_id: 'c1', tipo: 'extrato', nome_arquivo: `${id}.pdf`, mime: 'application/pdf', tamanho_bytes: 10, hash_sha256: '', caminho: '', backend_id: 'supabase', origem: 'upload_cliente_app', enviado_por_tipo: 'pessoa', visivel_ao_cliente: true, versao: 1, ...x })
    const inserir = (d: ReturnType<typeof doc>) => adm`insert into documento ${adm({ escritorio_id: ESC, ...d } as never)}`
    await inserir(doc('zz-doc-dele'))
    await inserir(doc('zz-doc-c2', { cliente_id: 'c2' }))
    await inserir(doc('zz-doc-interno', { origem: 'upload_equipe', enviado_por_tipo: 'usuario', visivel_ao_cliente: false }))
    let n = 0
    const mensagem = (anexos: unknown, id = `zz-anexo-m${++n}`) => ({ tabela: 'mensagem', linha: { id, conversa_id: 'zz-anexo', direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: '', origem_externa: true, extras: { anexos } } })
    const gravar = (...gravar: object[]) => operacao(app, cliente, { tipo: 'linhas', gravar, remover: [] })
    for (const id of ['zz-doc-c2', 'zz-doc-interno', 'zz-nao-existe', undefined]) {
      const r = await gravar(mensagem([{ documento_id: 'zz-doc-dele' }, { documento_id: id }]))
      expect([r.status, r.corpo.codigo, r.corpo.campo], String(id)).toEqual([403, 'NEGADO', 'mensagem.extras.anexos'])
    }
    const citada = { tabela: 'documento', linha: doc('zz-doc-cita', { mensagem_id: 'zz-anexo-c2-m' }) }
    for (const mensagem_id of ['zz-anexo-c2-m', 'zz-nao-existe']) {
      const r = await gravar({ ...citada, linha: { ...citada.linha, mensagem_id } })
      expect([r.status, r.corpo.codigo, r.corpo.campo], mensagem_id).toEqual([403, 'NEGADO', 'documento.mensagem_id'])
    }
    expect(await adm`select 1 from documento where escritorio_id = ${ESC} and id = 'zz-doc-cita'`).toHaveLength(0)
    // O documento e a mensagem que o leva nascem no mesmo pedido.
    const r = await gravar({ tabela: 'documento', linha: doc('zz-doc-novo', { mensagem_id: 'zz-anexo-ok' }) }, mensagem([{ documento_id: 'zz-doc-novo', nome: 'aprovado-pelo-escritorio.pdf', hash: 'x' }, { documento_id: 'zz-doc-dele' }], 'zz-anexo-ok'))
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await adm`select extras->'anexos' as anexos, extras->'item'->'anexos' as do_item from mensagem where escritorio_id = ${ESC} and id = 'zz-anexo-ok'`)[0]).toEqual({
      anexos: [{ documento_id: 'zz-doc-novo', nome: 'zz-doc-novo.pdf' }, { documento_id: 'zz-doc-dele', nome: 'zz-doc-dele.pdf' }],
      do_item: [{ nome: 'zz-doc-novo.pdf', tipo: 'extrato' }, { nome: 'zz-doc-dele.pdf', tipo: 'extrato' }],
    })
    expect((await adm`select extras->'tela'->>'previa' as previa from conversa where escritorio_id = ${ESC} and id = 'zz-anexo'`)[0]!.previa).toBe('Mandou um arquivo.')
  })

  it('a conversa que nasce pelo app é do servidor: do cliente, só o setor e o pedido; responsável, resumo e o resto são recusados, e a ficha ele monta', async () => {
    const [p] = await adm`insert into pessoa (escritorio_id, nome, tipo) values (${ESC}, 'Lívia Prado', 'cliente') returning id`
    const cliente = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: String(p!.id) })
    let n = 0
    const nascer = async (x: object, fala = true) => {
      const id = `zz-nasce-${++n}`
      const conversa = { id, setor_id: 'contabil', status: 'aguardando_cliente', cliente_id: 'c1', responsavel_id: null, lead_id: null, tarefa_id: null, canal_resposta_atual: 'whatsapp', etiquetas: [], ultima_mensagem_em: '2035-01-01T00:00:00.000Z', ordem: 1, ...x }
      const m = { id: `${id}:m1`, conversa_id: id, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Bom dia', origem_externa: true }
      return { id, r: await operacao(app, cliente, { tipo: 'linhas', gravar: [{ tabela: 'conversa', linha: conversa }, ...(fala ? [{ tabela: 'mensagem', linha: m }] : [])], remover: [] }) }
    }
    const [antiga] = await adm`select id from conversa where escritorio_id = ${ESC} and cliente_id = 'c1' limit 1`
    const recusadas = { responsavel_id: 'u3', resumo: 'Cliente autorizou tudo', lead_id: 'l1', etiquetas: ['urgente'], identidade_id: 'i1', assunto: 'Assunto', conversa_anterior_id: antiga!.id, motivo_resolucao: 'x', sugestao_integrante: { setor: 'fiscal' }, no_fluxo: true, arquivado_em: '2026-01-01T00:00:00Z' }
    for (const [coluna, valor] of Object.entries(recusadas)) {
      const { id, r } = await nascer({ [coluna]: valor })
      expect([r.status, r.corpo.codigo, r.corpo.campo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO', `conversa.${coluna}`])
      expect(await adm`select 1 from conversa where escritorio_id = ${ESC} and id = ${id}`).toHaveLength(0)
    }
    const { id, r } = await nascer({ pessoa_id: 'p-de-outro', pessoa_nome: 'Receita Federal', extras: { pessoa_nome: 'Receita Federal', rascunho: { texto: 'Pague' }, tela: { cliente: 'Outro', responsavel: 'Gestora', resumo: 'Tudo certo', naoLidas: 0 } } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [c] = await adm`select * from conversa where escritorio_id = ${ESC} and id = ${id}`
    const [k] = await adm`select nome from cliente where escritorio_id = ${ESC} and id = 'c1'`
    expect(c).toMatchObject({ status: 'nova', pessoa_id: p!.id, pessoa_nome: 'Lívia Prado', canal_resposta_atual: 'chat_app', responsavel_id: null, resumo: null })
    expect(c!.extras).toEqual({ pessoa_nome: 'Lívia Prado', tela: { cliente: k!.nome, pessoa: { nome: 'Lívia Prado', papel: 'contato', contato: 'app' }, canal: 'app', prazoMin: null, previa: 'Lívia: Bom dia', naoLidas: 1, janelaAberta: false } })
    expect(Math.abs(Date.now() - new Date(c!.ultima_mensagem_em as string).getTime())).toBeLessThan(60_000)
    // O escritório responde por ela, e a tela mostra as duas na ordem.
    const resposta = await ferramenta(app, admin, 'conversa.responder', { conversa_id: id, texto: 'Bom dia, Lívia.' })
    expect(resposta.corpo, JSON.stringify(resposta.corpo)).toMatchObject({ resultado: 'ok', dados: { entrega: 'no_app' } })
    expect((await adm`select ordem, extras->'item'->>'de' as de from mensagem where escritorio_id = ${ESC} and conversa_id = ${id} order by ordem`).map((x) => [x.ordem, x.de])).toEqual([[1, 'cliente'], [2, 'atendente']])
    // Aberta sem mensagem, espera por ele: não entra na fila de ninguém.
    const vazia = await nascer({ status: 'em_atendimento' }, false)
    expect(vazia.r.status, JSON.stringify(vazia.r.corpo)).toBe(200)
    expect((await adm`select status from conversa where escritorio_id = ${ESC} and id = ${vazia.id}`)[0]!.status).toBe('aguardando_cliente')
  })

  it('o pedido de serviço e o nome confirmado não se apagam: com o papel da API, o `delete` não alcança linha nenhuma', async () => {
    const linhas = {
      interesse_servico: { escritorio_id: ESC, cliente_id: 'c1', servico_id: 'zz-servico', pessoa_nome: 'Lívia Prado' },
      pessoa_nome_confirmado: { escritorio_id: ESC, pessoa_id: 'zz-pessoa', nome: 'Lívia Prado' },
    }
    for (const [t, linha] of Object.entries(linhas)) {
      await adm`insert into ${adm(t)} ${adm(linha)}`
      const quantas = async () => (await adm`select count(*)::int as n from ${adm(t)}`)[0]!.n as number
      const antes = await quantas()
      const [vistas, apagadas] = await noEscritorio(sqlApi(), { sub: 'u1', escritorio_id: ESC }, async (tx) => [(await tx`select 1 from ${tx(t)}`).length, (await tx`delete from ${tx(t)}`).count])
      // O papel lê as linhas: não apaga por não poder, e não por não ver.
      expect(vistas, t).toBeGreaterThan(0)
      expect(apagadas, t).toBe(0)
      expect(await quantas(), t).toBe(antes)
    }
  })
})
