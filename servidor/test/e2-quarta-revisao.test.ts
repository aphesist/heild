import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { conferirDocumento, lerDocumento, LeitorForaDoAr, recalcular, retomarLeituras, soltarDocumentosDaConversa, varrer, type Base, type Leitor, type Lido } from '@heild/arquivos'
import { comEscritorio, contextoDePessoa } from '@heild/processos'
import { executar } from '../src/executor/executor.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, papelDe, sha, unico, type Mundo } from './e2-ajuda.ts'

/** Os achados da quarta e da quinta leituras da E2 (docs/backend/entregas/BE-E2.md, seções 2.5 e 2.6), e da sexta (2.7). */
const ESC = 'esc-andrade'
const INTEGRANTE = { integrante: 'i-atendimento' }
let m: Mundo
let base: Base
let adm: string
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d left join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado !== 'aguardando_conferencia')
const csv = () => Buffer.from(`data;historico;valor\n01/10/2026;${unico()};-10,00\n`)
const ok = (r: { status: number; corpo: any }) => {
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados
}
async function subir(e: Record<string, unknown> = {}, o: { cliente_id?: string | null; bytes?: Uint8Array; nome?: string } = {}) {
  const papel = o.nome || o.bytes ? undefined : papelDe(e.tipo)
  const x = await enviar(m, adm, o.nome ?? (papel ? 'papel.pdf' : 'extrato.csv'), { ...(o.cliente_id === null ? {} : { cliente_id: o.cliente_id ?? 'c2' }), ...(o.nome ? {} : { bytes: o.bytes ?? papel ?? csv() }) })
  return pronto(ok(await ferramenta(m.app, adm, 'documento.registrar', { envio_id: x.envio_id, ...e })).documento_id)
}
const mover = (id: string, e: Record<string, unknown>, o: { integrante?: string } = {}) => ferramenta(m.app, adm, 'documento.mover', { documento_id: id, ...e }, o)
const confirmar = (id: string, cliente_id: string | null, o: { integrante?: string } = {}) => ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: id, cliente_id }, o)
async function conversa(cliente_id: string | null, extras: object = {}) {
  const id = randomUUID()
  await banco()`insert into conversa (escritorio_id, id, cliente_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${`cv-${id}`}, ${cliente_id}, 'gestao_atendimento', 'nova', 'email', now())`
  await banco()`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo, extras) values (${ESC}, ${`ms-${id}`}, ${`cv-${id}`}, 'entrada', 'email', 'pessoa', 'segue', ${banco().json(extras as never)})`
  return { conversa_id: `cv-${id}`, mensagem_id: `ms-${id}` }
}
/** A sessão de uma pessoa, chamando pelo MCP: o executor recebe a mesma pessoa com a origem `api_externa`. */
async function peloMcp(nome: string, e: Record<string, unknown>) {
  const sub = JSON.parse(Buffer.from(adm.split('.')[1]!, 'base64url').toString()).sub as string
  const ctx = await comEscritorio(m.worker.sql, ESC, (tx) => contextoDePessoa(tx, ESC, sub, 'mcp'))
  const comando = { tipo: 'operacao', operacao: `arquivos.${nome.replace(/[._]([a-z])/g, (_x, l: string) => l.toUpperCase())}`, argumentos: [e], ids: [] }
  return executar(sqlApi(), { sessao: { claims: { sub, escritorio_id: ESC }, ctx: { ...ctx, origem: 'api_externa' } }, comando, rotulo: nome, confiavel: true, chave: randomUUID(), validarApenas: false, entradaOriginal: e } as never) as Promise<{ status: number; corpo: any }>
}
async function raiz() {
  const [ja] = await banco()`select id from raiz_armazenamento where escritorio_id = ${ESC} and localizacao = 'Quarta'`
  if (ja) return String(ja.id)
  await mkdir(path.join(m.pasta, ESC, 'Quarta'), { recursive: true })
  return ok(await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: 'Quarta' }] })).raizes[0] as string
}

const VAZIA: Lido['leitura'] = { versao: 1, paginas: 1, paginas_lidas: 1, origem_texto: 'arquivo', tipo: null, confianca: 0, pessoal: null, sinal_de_pessoal: null, sinal_de_pessoa: null, faltou: [], campos: { cnpjs: [], cpfs: [], competencia: null, vencimento: null, data_emissao: null, valor_centavos: null, valor_conferir: null, codigo_barras: null, numero: null }, avisos: [], extrato: null, miniatura: false } as never

beforeAll(async () => {
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
})
afterAll(() => m?.parar())

describe('integrante não mostra documento ao cliente nem o troca de cliente sem pessoa', () => {
  it('a guia que o cliente vê, movida para outro cliente, some dos dois até uma pessoa mover', async () => {
    const d = await subir({ tipo: 'guia', pasta: 'Entregáveis' })
    expect(d).toMatchObject({ cliente_id: 'c2', visivel_ao_cliente: true })
    expect(ok(await mover(d.id, { cliente_id: 'c3' }, INTEGRANTE))).toMatchObject({ visivel_ao_cliente: false, cliente_sugerido: 'c3' })
    expect(ok(await ferramenta(m.app, adm, 'documento.obter', { documento_id: d.id }, { chave: null }))).toMatchObject({ cliente_sugerido: 'c3', sugerido_por: expect.any(String) })
    expect(await doc(d.id)).toMatchObject({ cliente_id: 'c2', visivel_ao_cliente: false, extras: { cliente_sugerido: 'c3', triar: true, sugerido_por: expect.any(String) }, arq: { conferencia: 'cliente_mudou' } })
    ok(await mover(d.id, { cliente_id: 'c3' }))
    expect(await doc(d.id)).toMatchObject({ cliente_id: 'c3', extras: { triar: false }, arq: { cliente_id: 'c3', dono_confirmado: true } })
    expect((await doc(d.id)).extras).not.toHaveProperty('cliente_sugerido')
  })

  it('a pasta que o cliente vê vira sugestão, e a de dentro do escritório também; a pessoa move', async () => {
    const d = await subir({ pasta: 'Interno' })
    expect(d.visivel_ao_cliente).toBe(false)
    expect(ok(await mover(d.id, { pasta: 'Entregáveis' }, INTEGRANTE))).toMatchObject({ visivel_ao_cliente: false, pasta_sugerida: 'Entregáveis' })
    expect(await doc(d.id)).toMatchObject({ visivel_ao_cliente: false, arq: { pasta: 'Interno' }, extras: { pasta_sugerida: 'Entregáveis' } })
    expect(ok(await mover(d.id, { pasta: 'Interno/Conferir' }, INTEGRANTE)).pasta_sugerida).toBe('Interno/Conferir')
    expect((await doc(d.id)).arq.pasta).toBe('Interno')
    expect(ok(await mover(d.id, { pasta: 'Entregáveis' })).visivel_ao_cliente).toBe(true)
    expect((await doc(d.id)).extras.pasta_sugerida ?? null).toBeNull()
  })

  it('o documento sem cliente ganha cliente e pasta visível de uma vez: nada aparece', async () => {
    const d = await subir({}, { cliente_id: null })
    ok(await mover(d.id, { cliente_id: 'c2', pasta: 'Entregáveis' }, INTEGRANTE))
    expect(await doc(d.id)).toMatchObject({ cliente_id: null, visivel_ao_cliente: false, extras: { pasta_sugerida: 'Entregáveis', cliente_sugerido: 'c2' } })
    // Pôr no cliente não aprova a pasta: ela segue sugestão.
    ok(await mover(d.id, { cliente_id: 'c2', pasta: 'Interno' }))
    ok(await mover(d.id, { pasta: 'Entregáveis' }, INTEGRANTE))
    expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
  })

  it('integrante não força a visibilidade, nem para mostrar nem para esconder', async () => {
    const d = await subir({ pasta: 'Interno' })
    const forcar = (visivel: boolean | null, o = {}) => ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: d.id, visivel, motivo: 'teste da regra' }, o)
    const r = await forcar(true, INTEGRANTE)
    expect(r.corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('documento.enviar_cliente') })
    expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
    expect(ok(await forcar(true)).visivel_ao_cliente).toBe(true)
    expect((await forcar(false, INTEGRANTE)).status).toBe(422)
    expect((await doc(d.id)).visivel_ao_cliente).toBe(true)
    // Soltar o que uma pessoa escondeu também mostraria.
    ok(await mover(d.id, { pasta: 'Entregáveis' }))
    ok(await forcar(false))
    expect((await forcar(null, INTEGRANTE)).status).toBe(422)
    expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
  })

  it('registrar numa pasta visível não publica; a pessoa que move, publica', async () => {
    const bytes = csv()
    const p = ok(await ferramenta(m.app, adm, 'documento.preparar_envio', { nome_arquivo: 'x.csv', tipo_conteudo: 'text/csv', tamanho_bytes: bytes.length, cliente_id: 'c2' }, { chave: null, ...INTEGRANTE }))
    const { 'content-length': _n, ...cabecalhos } = p.cabecalhos
    void _n
    expect((await fetch(p.url, { method: 'PUT', headers: cabecalhos, body: bytes as BodyInit })).status).toBe(200)
    const d = await pronto(ok(await ferramenta(m.app, adm, 'documento.registrar', { envio_id: p.envio_id, tipo: 'guia', pasta: 'Entregáveis' }, INTEGRANTE)).documento_id)
    expect(d).toMatchObject({ visivel_ao_cliente: false, arq: { estado: 'disponivel', visibilidade_forcada: false, visibilidade_por: 'sistema' } })
    // Nem no intervalo entre a conferência e a leitura.
    const [conferido] = await banco()`select argumentos_resumo from evento where escritorio_id = ${ESC} and nome = 'documento.conferido' and resultado_ref = ${d.id}`
    expect(conferido!.argumentos_resumo).toMatchObject({ visivel_ao_cliente: false })
    ok(await ferramenta(m.app, adm, 'documento.classificar', { documento_id: d.id, tipo: 'relatorio', confianca: 0.99 }, INTEGRANTE))
    expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
    expect(ok(await mover(d.id, { pasta: 'Entregáveis' })).visivel_ao_cliente).toBe(true)
  })

  it('o que o cliente não via não aparece por uma mudança qualquer de integrante', async () => {
    const d = await subir({ tipo: 'guia', pasta: 'Entregáveis' })
    // Escondido na linha, com a pasta dizendo que aparece: a regra da pasta mudou e ninguém recalculou.
    await banco()`update documento set visivel_ao_cliente = false where escritorio_id = ${ESC} and id = ${d.id}`
    ok(await mover(d.id, { competencia: '2026-10' }, INTEGRANTE))
    expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
    expect(await doc(d.id)).toMatchObject({ competencia: '10/2026', arq: { visibilidade_forcada: null, pasta: 'Entregáveis' } })
    expect(ok(await mover(d.id, { pasta: 'Entregáveis' })).visivel_ao_cliente).toBe(true)
  })

  it('pelo MCP, a sessão de uma pessoa vale como integrante', async () => {
    const d = await subir({ pasta: 'Interno' })
    expect(ok(await peloMcp('documento.mover', { documento_id: d.id, pasta: 'Entregáveis' }))).toMatchObject({ visivel_ao_cliente: false, pasta_sugerida: 'Entregáveis' })
    expect(await doc(d.id)).toMatchObject({ visivel_ao_cliente: false, extras: { pasta_sugerida: 'Entregáveis' } })
  })
})

describe('antes de o arquivo ser conferido, integrante também não publica', () => {
  const j = (id: string) => ({ escritorio_id: ESC, documento_id: id })
  /** Volta o documento ao instante entre registrar e conferir, para o integrante chegar antes do trabalhador. */
  async function esperando(e: Record<string, unknown>) {
    const d = await subir(e)
    await banco()`update documento_arquivo set estado = 'aguardando_conferencia', pasta_fixada = ${Boolean(e.pasta)} where escritorio_id = ${ESC} and id = ${d.id}`
    await banco()`update documento set visivel_ao_cliente = false, hash_sha256 = 'em_conferencia' where escritorio_id = ${ESC} and id = ${d.id}`
    return d.id as string
  }
  const depois = async (id: string) => {
    await conferirDocumento(base, j(id))
    const d = await doc(id)
    expect(d.arq.estado).toBe('disponivel')
    // O recálculo das pastas também não o solta.
    await recalcular(base, { escritorio_id: ESC, cliente_id: 'c2' })
    expect((await doc(id)).visivel_ao_cliente).toBe(d.visivel_ao_cliente)
    return d
  }
  const forcar = (id: string, visivel: boolean | null, o = {}) => ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel, motivo: 'teste da regra' }, o)

  it('a pessoa registra em pasta interna; o integrante move, classifica ou força, e nada aparece', async () => {
    const movido = await esperando({ pasta: 'trabalho interno' })
    expect(ok(await mover(movido, { pasta: 'Entregáveis' }, INTEGRANTE))).toMatchObject({ pasta_sugerida: 'Entregáveis' })
    const classificado = await esperando({ tipo: 'outro' })
    expect(ok(await ferramenta(m.app, adm, 'documento.classificar', { documento_id: classificado, tipo: 'guia' }, INTEGRANTE)).pasta_sugerida).toContain('Entregáveis')
    const forcado = await esperando({ pasta: 'trabalho interno' })
    expect((await forcar(forcado, true, INTEGRANTE)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('documento.enviar_cliente') })
    const mcp = await esperando({ pasta: 'trabalho interno' })
    expect((await peloMcp('documento.forcar_visibilidade', { documento_id: mcp, visivel: true, motivo: 'pelo MCP' })).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO' })
    for (const id of [movido, classificado, forcado, mcp]) expect((await depois(id)).visivel_ao_cliente, id).toBe(false)
  })

  it('o que o próprio integrante registrou em pasta visível não sai por ele forçar', async () => {
    const id = await esperando({ tipo: 'guia', pasta: 'Entregáveis' })
    await banco()`update envio_arquivo set automatico = true where escritorio_id = ${ESC} and documento_id = ${id}`
    expect((await forcar(id, true, INTEGRANTE)).status).toBe(422)
    expect((await depois(id)).visivel_ao_cliente).toBe(false)
  })

  it('a pessoa decide antes da conferência, e vale: o que ela mostrou aparece', async () => {
    const pasta = await esperando({ tipo: 'guia', pasta: 'Entregáveis' })
    expect((await depois(pasta)).visivel_ao_cliente).toBe(true)
    const movido = await esperando({ pasta: 'trabalho interno' })
    ok(await mover(movido, { pasta: 'Entregáveis' }))
    expect((await depois(movido)).visivel_ao_cliente).toBe(true)
  })

  it('a pasta só fica visível por uma pessoa na tela', async () => {
    const marcar = { pasta: 'trabalho interno/Prévia', visivel: true, cliente_id: 'c2' }
    expect((await peloMcp('pasta.definir_visibilidade', marcar)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO' })
    expect((await peloMcp('pasta.definir_visibilidade', { ...marcar, visivel: false })).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO' })
    ok(await ferramenta(m.app, adm, 'pasta.definir_visibilidade', marcar))
  })
})

describe('a porta genérica não decide quem vê o documento', () => {
  const atualizar = (id: string, e: object, o = {}) => operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, e] }, o)
  const recusado = async (id: string, e: object, campo: string, o = {}) => expect((await atualizar(id, e, o)).corpo, campo).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA', campo: `documento.${campo}` })
  async function doCrm(cliente_id: string | null, mensagem_id: string | null) {
    const id = `dc-${randomUUID()}`
    await banco()`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, mensagem_id)
      values (${ESC}, ${id}, ${cliente_id}, 'outro', 'a.pdf', 'application/pdf', 1, 'x', 'email', 'pessoa', 'crm:teste', 'a.pdf', ${mensagem_id})`
    return id
  }

  it('do índice: login que enviou, área, mensagem, tipo de pessoal e arquivamento', async () => {
    const e = await conversa('c2')
    const d = await subir({ mensagem_id: e.mensagem_id, pasta: 'Interno', tipo: 'guia' })
    for (const o of [{}, INTEGRANTE]) {
      await recusado(d.id, { extras: { ...d.extras, enviado_por_login: 'lc-qualquer' } }, 'extras.enviado_por_login', o)
      await recusado(d.id, { extras: { ...d.extras, area: 'chat' } }, 'extras.area', o)
      await recusado(d.id, { mensagem_id: null }, 'mensagem_id', o)
      await recusado(d.id, { arquivado_em: new Date().toISOString() }, 'arquivado_em', o)
    }
    const h = await subir({ tipo: 'holerite' })
    await recusado(h.id, { tipo: 'outro', extras: { ...h.extras, area: null } }, 'extras.area')
    await banco()`update documento set extras = extras - 'area' where escritorio_id = ${ESC} and id = ${h.id}`
    await recusado(h.id, { tipo: 'outro' }, 'tipo')
    // A tela regrava `extras` sem as chaves que ela não conhece: elas ficam.
    expect((await atualizar(d.id, { extras: { pasta: 'x' } })).status).toBe(200)
    expect((await doc(d.id)).extras).toMatchObject({ area: 'guias', pasta: 'x' })
  })

  it('fora do índice, o anexo do CRM: só pessoa na tela mostra ou troca o cliente, e ninguém solta da mensagem', async () => {
    const e = await conversa('c2')
    const id = await doCrm('c2', e.mensagem_id)
    await recusado(id, { visivel_ao_cliente: true }, 'visivel_ao_cliente', INTEGRANTE)
    await recusado(id, { cliente_id: 'c3' }, 'cliente_id', INTEGRANTE)
    await recusado(id, { extras: { enviado_por_login: 'lc-qualquer' } }, 'extras.enviado_por_login')
    await recusado(id, { extras: { area: 'chat' } }, 'extras.area', INTEGRANTE)
    await recusado(id, { mensagem_id: null }, 'mensagem_id')
    expect(await doc(id)).toMatchObject({ cliente_id: 'c2', visivel_ao_cliente: false, mensagem_id: e.mensagem_id })
    expect((await atualizar(id, { visivel_ao_cliente: true })).status).toBe(200)
    // Nem nasce visível pela mão de integrante.
    const { arq: _a, ...linha } = await doc(id)
    void _a
    const novo = { ...JSON.parse(JSON.stringify(linha)), id: `dc-${randomUUID()}`, mensagem_id: null, visivel_ao_cliente: true }
    expect((await operacao(m.app, adm, { tipo: 'linhas', gravar: [{ tabela: 'documento', linha: novo }], remover: [] }, INTEGRANTE)).corpo.codigo).not.toBeUndefined()
    expect(await doc(novo.id)).toBeUndefined()
  })
})

describe('a mensagem de que o arquivo veio', () => {
  it('tem de existir e ser da conversa do mesmo cliente', async () => {
    const [dele, de_outro, sem_cliente] = [await conversa('c2'), await conversa('c3'), await conversa(null)]
    const tentar = async (mensagem_id: string, cliente_id: string | null = 'c2') => ferramenta(m.app, adm, 'documento.registrar', { envio_id: (await enviar(m, adm, 'extrato.csv', { ...(cliente_id ? { cliente_id } : {}), bytes: csv() })).envio_id, mensagem_id })
    for (const id of [de_outro.mensagem_id, sem_cliente.mensagem_id, 'ms-nao-existe']) expect((await tentar(id)).corpo, id).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    expect((await tentar(dele.mensagem_id, null)).corpo).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    expect((await doc(ok(await tentar(dele.mensagem_id)).documento_id)).mensagem_id).toBe(dele.mensagem_id)
    expect((await doc(ok(await tentar(sem_cliente.mensagem_id, null)).documento_id)).mensagem_id).toBe(sem_cliente.mensagem_id)
  })

  it('o hash é comparado ao confirmar a origem: o anexo não confirmado não entra por integrante', async () => {
    const bytes = csv()
    const e = await conversa(null, { remetente_nao_confirmado: true })
    await banco()`insert into documento (escritorio_id, id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, mensagem_id)
      values (${ESC}, ${`dc-${e.mensagem_id}`}, 'outro', 'anexo.csv', 'text/csv', ${bytes.length}, ${sha(bytes)}, 'email', 'pessoa', 'crm:teste', 'anexo.csv', ${e.mensagem_id})`
    const d = await subir({}, { cliente_id: null, bytes })
    await banco()`update documento_arquivo set conferencia = 'cliente_desconhecido' where escritorio_id = ${ESC} and id = ${d.id}`
    expect((await confirmar(d.id, 'c2', INTEGRANTE)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('remetente não confirmado') })
    expect((await doc(d.id)).cliente_id).toBeNull()
    ok(await confirmar(d.id, 'c2'))
    expect((await doc(d.id)).cliente_id).toBe('c2')
  })
})

describe('documento do escritório', () => {
  const marca = async (id: string) => (await doc(id)).metadados?.do_escritorio
  const marcar = (id: string, do_escritorio = true, o = {}) => ferramenta(m.app, adm, 'documento.marcar_do_escritorio', { documento_id: id, do_escritorio }, o)

  it('só uma pessoa marca, e a marca sai com o cliente', async () => {
    const d = await subir({}, { cliente_id: null })
    expect(await marca(d.id)).toBeUndefined()
    ok(await mover(d.id, { cliente_id: null }, INTEGRANTE))
    expect(await marca(d.id)).toBeUndefined()
    // Tirar o cliente diz que o documento não é daquele cliente, e não que serve a todos.
    ok(await mover(d.id, { cliente_id: null }))
    expect(await marca(d.id)).toBeUndefined()
    expect((await marcar(d.id, true, INTEGRANTE)).status).toBeGreaterThanOrEqual(400)
    ok(await marcar(d.id))
    expect(await marca(d.id)).toBe(true)
    ok(await marcar(d.id, false))
    expect(await marca(d.id)).toBeUndefined()
    ok(await marcar(d.id))
    ok(await mover(d.id, { cliente_id: 'c2' }))
    expect(await marca(d.id)).toBeUndefined()
  })

  it('o que veio de uma mensagem não é do escritório, e a marca não entra pelas outras portas', async () => {
    const e = await conversa(null)
    const anexo = await subir({ mensagem_id: e.mensagem_id }, { cliente_id: null })
    expect((await marcar(anexo.id)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    for (const x of [await subir({}), await subir({ tipo: 'holerite' }, { cliente_id: null })]) expect((await marcar(x.id)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect(await marca(anexo.id)).toBeUndefined()
    const d = await subir({}, { cliente_id: null })
    expect((await ferramenta(m.app, adm, 'documento.atualizar', { documento_id: d.id, metadados: { do_escritorio: 'true' } })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    const { arq: _a, ...linha } = await doc(d.id)
    void _a
    const gravar = (id: string, extra: object) => operacao(m.app, adm, { tipo: 'linhas', gravar: [{ tabela: 'documento', linha: { ...JSON.parse(JSON.stringify(linha)), id, ...extra } }], remover: [] })
    for (const [id, extra] of [[d.id, {}], [randomUUID(), { backend_id: 'app:teste' }]] as const) expect((await gravar(id, { ...extra, metadados: { do_escritorio: true } })).corpo.codigo, id).toBe('USE_FERRAMENTA_TIPADA')
    const r = await operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [d.id, { metadados: { do_escritorio: true } }] })
    expect(r.corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect(await marca(d.id)).toBeUndefined()
  })

  it('na varredura: estar em _escritorio não marca, estar fora não deixa marcar, e sair de lá tira', async () => {
    const raiz_id = await raiz()
    const pasta = path.join(m.pasta, ESC, 'Quarta')
    await mkdir(path.join(pasta, '_escritorio'), { recursive: true })
    await mkdir(path.join(pasta, 'Sem dono'), { recursive: true })
    await writeFile(path.join(pasta, '_escritorio', 'modelo.csv'), csv())
    await writeFile(path.join(pasta, 'Sem dono', 'solto.csv'), csv())
    await varrer(base, { escritorio_id: ESC, raiz_id })
    const achar = async (nome: string) => String((await banco()`select d.id from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and a.raiz_id = ${raiz_id} and d.nome_arquivo = ${nome}`)[0]!.id)
    const [modelo, solto] = [await achar('modelo.csv'), await achar('solto.csv')]
    expect(await marca(modelo)).toBeUndefined()
    ok(await marcar(modelo))
    expect((await marcar(solto)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect([await marca(modelo), await marca(solto)]).toEqual([true, undefined])
    await varrer(base, { escritorio_id: ESC, raiz_id })
    expect(await marca(modelo)).toBe(true)
    await rename(path.join(pasta, '_escritorio', 'modelo.csv'), path.join(pasta, 'Sem dono', 'modelo.csv'))
    await varrer(base, { escritorio_id: ESC, raiz_id })
    expect((await doc(modelo)).arq.caminho_origem).toContain('Sem dono/')
    expect(await marca(modelo)).toBeUndefined()
  })
  it('duas varreduras da mesma pasta ao mesmo tempo (a do relógio e a pedida) não tropeçam uma na outra', async () => {
    const raiz_id = await raiz()
    const pasta = path.join(m.pasta, ESC, 'Quarta', '_escritorio', 'Juntas')
    await mkdir(pasta, { recursive: true })
    for (let i = 0; i < 40; i++) await writeFile(path.join(pasta, `junta-${i}.csv`), csv())
    await Promise.all([1, 2, 3, 4].map(() => varrer(base, { escritorio_id: ESC, raiz_id })))
    const [n] = await banco()`select count(*)::int as n from documento where escritorio_id = ${ESC} and nome_arquivo like 'junta-%'`
    expect(n!.n).toBe(40)
  })
})

describe('a conversa religada a outro cliente solta os documentos dela', () => {
  it('some dos dois, espera uma pessoa, não mexe no que é do cliente novo nem no que o cliente mandou', async () => {
    const e = await conversa('c2')
    const d = await subir({ mensagem_id: e.mensagem_id, tipo: 'guia', pasta: 'Entregáveis' })
    expect(d.visivel_ao_cliente).toBe(true)
    // Como a BE-E6 guarda hoje: sem a parte física.
    const cru = `dc-${randomUUID()}`
    await banco()`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, mensagem_id, visivel_ao_cliente)
      values (${ESC}, ${cru}, 'c2', 'outro', 'a.pdf', 'application/pdf', 1, 'x', 'email', 'pessoa', 'crm:teste', 'a.pdf', ${e.mensagem_id}, true)`
    const link = ok(await ferramenta(m.app, adm, 'documento.obter_link', { documento_id: d.id }, { chave: null }))
    expect(link.url).toBeTruthy()
    const sub = JSON.parse(Buffer.from(adm.split('.')[1]!, 'base64url').toString()).sub as string
    const soltar = (cliente_id: string | null) => comEscritorio(m.worker.sql, ESC, async (tx) => soltarDocumentosDaConversa(base, tx, await contextoDePessoa(tx, ESC, sub, 'tela'), { conversa_id: e.conversa_id, cliente_id }))
    expect(await soltar('c2')).toEqual([])
    expect((await soltar('c3')).sort()).toEqual([d.id, cru].sort())
    for (const id of [d.id, cru]) expect(await doc(id), id).toMatchObject({ cliente_id: 'c2', visivel_ao_cliente: false, arq: { dono_confirmado: false, conferencia: 'cliente_mudou', conferencia_detalhe: { cliente_sugerido: 'c3', conversa_id: e.conversa_id } } })
    // Estavam à vista do cliente anterior: a trilha diz, e a equipe recebe um aviso só, sem o nome dos arquivos.
    const trilha = await banco()`select argumentos_resumo as r from evento where escritorio_id = ${ESC} and nome = 'documento.cliente_mudou' and resultado_ref = ${d.id}`
    expect(trilha[0]!.r).toMatchObject({ estava_visivel: true, ja_aberto: false })
    const avisos = async () => (await banco()`select corpo, destinatario_ids from notificacao where escritorio_id = ${ESC} and id like 'nt-dono-%'`) as unknown as { corpo: string; destinatario_ids: string[] }[]
    expect(await avisos()).toEqual([{ corpo: expect.stringContaining('2 documentos dela estavam à vista do cliente anterior.'), destinatario_ids: expect.arrayContaining([expect.any(String)]) }])
    const eventos = async () => Number((await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and nome = 'documento.cliente_mudou' and resultado_ref = any(${[d.id, cru]})`)[0]!.n)
    expect(await eventos()).toBe(2)
    await soltar('c3')
    expect(await eventos()).toBe(2)
    expect(await avisos()).toHaveLength(1)
    expect((await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: d.id })).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('Confirme primeiro') })
    expect(ok(await confirmar(d.id, 'c3')).visivel_ao_cliente).toBe(true)
    expect((await doc(d.id)).cliente_id).toBe('c3')
    // O já confirmado no novo cliente fica; o que a conta do cliente enviou nunca entra.
    const socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Quel Fictícia', email: 'quel.qua@exemplo.test', papel: 'socio' })
    const x = await enviar(m, socio.token, 'extrato.csv', { bytes: csv() })
    const do_app = await pronto(ok(await ferramenta(m.app, socio.token, 'documento.registrar', { envio_id: x.envio_id })).documento_id)
    await banco()`update documento set mensagem_id = ${e.mensagem_id} where escritorio_id = ${ESC} and id = ${do_app.id}`
    expect(await soltar('c3')).toEqual([cru])
    expect((await doc(do_app.id)).visivel_ao_cliente).toBe(true)
  })
})

describe('o leitor fora do ar', () => {
  const leitorQue = (ler: Leitor['ler']): Base => ({ ...base, leitor: { ler } as Leitor })
  const caido = () => leitorQue(async () => { throw new LeitorForaDoAr('sem resposta') })
  const criados = async (id: string) => Number((await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and nome = 'documento.criar' and resultado_ref = ${id}`)[0]!.n)
  const preparar = async (id: string, adiada: number) => {
    await banco()`delete from pgboss.job where data->>'documento_id' = ${id}`
    await banco()`update documento_arquivo set leitura_estado = 'pendente', leitura_adiada = ${adiada}, leitura_ciclo_em = now() - interval '6 hours' where escritorio_id = ${ESC} and id = ${id}`
  }
  const obter = async (id: string) => ok(await ferramenta(m.app, adm, 'documento.obter', { documento_id: id }, { chave: null }))
  const sozinho = async () => void (await banco()`update documento_arquivo set lida_em = now() - interval '2 days' where leitura_estado = 'lida'`)

  it('o gatilho da classificação espera o texto; o dono vê o motivo e que é passageiro', async () => {
    const d = await subir()
    const antes = await criados(d.id)
    await banco()`update documento set competencia = null where escritorio_id = ${ESC} and id = ${d.id}`
    const j = { escritorio_id: ESC, documento_id: d.id }
    await preparar(d.id, 0)
    await lerDocumento(caido(), j)
    expect(await obter(d.id)).toMatchObject({ leitura: 'pendente', leitura_indisponivel: true, leitura_erro: expect.stringContaining('fora do ar') })
    await sozinho()
    await preparar(d.id, 11)
    await lerDocumento(caido(), j)
    expect(await obter(d.id)).toMatchObject({ leitura: 'falhou', leitura_indisponivel: true, leitura_erro: expect.stringContaining('fora do ar') })
    expect(await criados(d.id)).toBe(antes)
    await preparar(d.id, 0)
    await lerDocumento(leitorQue(async () => ({ leitura: VAZIA, texto: 'texto', miniatura: null })), j)
    expect(await criados(d.id)).toBe(antes + 1)
    expect(await obter(d.id)).toMatchObject({ leitura: 'lida', leitura_indisponivel: false, leitura_erro: null })
  })

  it('o arquivo que derruba o leitor para no segundo ciclo em que os outros foram lidos', async () => {
    const [d, outro] = [await subir(), await subir()]
    const j = { escritorio_id: ESC, documento_id: d.id }
    const ciclo = async (outros: boolean) => {
      await sozinho()
      if (outros) await banco()`update documento_arquivo set leitura_estado = 'lida', lida_em = now() where escritorio_id = ${ESC} and id = ${outro.id}`
      await preparar(d.id, 11)
      await lerDocumento(caido(), j)
      return (await doc(d.id)).arq
    }
    // Leitor caído para todos: quantos ciclos forem, a culpa não é do arquivo.
    for (let i = 0; i < 3; i++) expect(await ciclo(false)).toMatchObject({ leitura_estado: 'falhou', leitura_ciclos: 0, leitura: { indisponivel: true } })
    expect(await ciclo(true)).toMatchObject({ leitura_ciclos: 1, leitura: { indisponivel: true } })
    const fim = await ciclo(true)
    expect(fim).toMatchObject({ leitura_estado: 'falhou', leitura_ciclos: 2, leitura: { erro: expect.stringContaining('cai toda vez') } })
    expect(fim.leitura.indisponivel).toBeUndefined()
    expect(await obter(d.id)).toMatchObject({ leitura_indisponivel: false, leitura_erro: expect.stringContaining('cai toda vez') })
    await retomarLeituras(base, new Date(Date.now() + 3_600_000))
    expect((await doc(d.id)).arq.leitura_estado).toBe('falhou')
  })

  it('a espera dobra até uma hora', async () => {
    const d = await subir()
    const esperas: number[] = []
    for (let n = 0; n < 11; n++) {
      await preparar(d.id, n)
      await lerDocumento(caido(), { escritorio_id: ESC, documento_id: d.id })
      esperas.push(Math.round(Number((await banco()`select extract(epoch from start_after - created_on) as em from pgboss.job where data->>'documento_id' = ${d.id} and state = 'created'`)[0]!.em) / 10) * 10)
    }
    expect(esperas).toEqual([40, 80, 160, 320, 640, 1280, 2560, 3600, 3600, 3600, 3600])
  })

  it('valor em dúvida não vai para onde os integrantes leem; o certo vai', async () => {
    const d = await subir()
    const j = { escritorio_id: ESC, documento_id: d.id }
    const com = (valor_conferir: string | null) => leitorQue(async () => ({ leitura: { ...VAZIA, campos: { ...VAZIA.campos, valor_centavos: 12345, valor_conferir } } as never, texto: 'texto', miniatura: null }))
    await preparar(d.id, 0)
    await lerDocumento(com('mais_de_um_valor'), j)
    const r = await doc(d.id)
    expect(r.metadados.valor_centavos).toBeUndefined()
    expect(r.arq.leitura.campos).toMatchObject({ valor_centavos: 12345, valor_conferir: 'mais_de_um_valor' })
    await preparar(d.id, 0)
    await lerDocumento(com(null), j)
    expect((await doc(d.id)).metadados.valor_centavos).toBe(12345)
  })
})

describe('a cópia que vem da pasta do escritório', () => {
  it('a URL de escrita serve uma vez só', async () => {
    const raiz_id = await raiz()
    await mkdir(path.join(m.pasta, ESC, 'Quarta', 'Copia'), { recursive: true })
    const bytes = csv()
    await writeFile(path.join(m.pasta, ESC, 'Quarta', 'Copia', 'copia.csv'), bytes)
    await varrer(base, { escritorio_id: ESC, raiz_id })
    const [d] = await banco()`select d.id from documento d where d.escritorio_id = ${ESC} and d.nome_arquivo = 'copia.csv'`
    const destinos: { url: string; cabecalhos: Record<string, string> }[] = []
    const espiao = Object.assign(Object.create(Object.getPrototypeOf(m.recursos.objetos)), m.recursos.objetos, {
      assinarPut: async (...a: Parameters<Base['objetos']['assinarPut']>) => {
        const x = await m.recursos.objetos.assinarPut(...a)
        destinos.push(x as never)
        return x
      },
    }) as Base['objetos']
    await esperar(async () => (await doc(d!.id)).arq.leitura_estado, (x) => x !== 'pendente')
    await banco()`update documento_arquivo set chave_processamento = null, processamento_expira_em = null, leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${d!.id}`
    await lerDocumento({ ...base, objetos: espiao }, { escritorio_id: ESC, documento_id: d!.id })
    const chave = (await doc(d!.id)).arq.chave_processamento as string
    expect(chave).toBeTruthy()
    const destino = destinos.find((x) => decodeURIComponent(x.url).includes(chave))!
    const { 'content-length': _n, ...cabecalhos } = destino.cabecalhos
    void _n
    expect((await fetch(destino.url, { method: 'PUT', headers: cabecalhos, body: 'trocado' })).status).toBe(412)
    expect(Buffer.from((await m.recursos.objetos.ler(chave, 1000))!)).toEqual(bytes)
  })
})

describe('sexta leitura', () => {
  const classificar = (id: string, e: Record<string, unknown>, o: { integrante?: string } = {}) => ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, ...e }, o)
  const preso = async (e: Record<string, unknown>) => {
    const d = await subir(e)
    expect(d.visivel_ao_cliente, JSON.stringify(e)).toBe(true)
    return d
  }
  let guias: string
  const ve = async (id: string) => (await ferramenta(m.app, guias, 'documento.obter', { documento_id: id }, { chave: null })).status === 200
  beforeAll(async () => {
    guias = (await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Guida Fictícia', email: 'guida.sexta@exemplo.test', papel: 'financeiro', areas: ['guias'] })).token
  })

  it('integrante não reclassifica o holerite que o cliente vê, nem muda a área de outro documento visível', async () => {
    const h = await preso({ tipo: 'holerite', pasta: 'Entregáveis' })
    expect(await ve(h.id)).toBe(false)
    for (const chamar of [() => classificar(h.id, { tipo: 'guia', confianca: 0.8 }, INTEGRANTE), () => classificar(h.id, { tipo: 'guia' }, INTEGRANTE), () => peloMcp('documento.classificar', { documento_id: h.id, tipo: 'guia' })]) {
      expect(ok(await chamar())).toMatchObject({ triar: true, tipo_sugerido: 'guia' })
      expect(await doc(h.id)).toMatchObject({ tipo: 'holerite', visivel_ao_cliente: true, extras: { area: 'folha', triar: true } })
      expect(await ve(h.id)).toBe(false)
    }
    const c = await preso({ tipo: 'contrato', pasta: 'Entregáveis' })
    ok(await classificar(c.id, { tipo: 'guia', confianca: 0.99 }, INTEGRANTE))
    expect(await doc(c.id)).toMatchObject({ tipo: 'contrato', extras: { area: 'societario', tipo_sugerido: 'guia' } })
    expect(await ve(c.id)).toBe(false)
    // O holerite que ninguém do cliente vê também só deixa de ser de pessoal por uma pessoa.
    const oculto = await subir({ tipo: 'holerite', pasta: 'Interno' })
    ok(await classificar(oculto.id, { tipo: 'guia' }, INTEGRANTE))
    expect((await doc(oculto.id)).tipo).toBe('holerite')
    // Fechar o acesso vale na hora; a pessoa reabre.
    const g = await preso({ tipo: 'guia', pasta: 'Entregáveis' })
    expect(await ve(g.id)).toBe(true)
    ok(await classificar(g.id, { tipo: 'holerite' }, INTEGRANTE))
    expect(await ve(g.id)).toBe(false)
    ok(await classificar(g.id, { tipo: 'guia' }))
    expect(await ve(g.id)).toBe(true)
  })

  it('a leitura do conteúdo também não muda a área do que o cliente já vê', async () => {
    const d = await preso({ tipo: 'outro', pasta: 'Entregáveis' })
    const de_novo = async (tipo: string) => {
      await banco()`update documento set tipo = 'outro' where escritorio_id = ${ESC} and id = ${d.id}`
      await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${d.id}`
      await lerDocumento({ ...base, leitor: { ler: async () => ({ leitura: { ...VAZIA, tipo, confianca: 0.95 } as never, texto: 'texto', miniatura: null }) } as never }, { escritorio_id: ESC, documento_id: d.id })
      return doc(d.id)
    }
    expect(await de_novo('guia')).toMatchObject({ tipo: 'outro', visivel_ao_cliente: true, extras: { area: 'documentos', tipo_sugerido: 'guia', triar: true } })
    // O de pessoal fecha na hora.
    expect(await de_novo('holerite')).toMatchObject({ tipo: 'holerite', extras: { area: 'folha' } })
  })

  it('a versão nova nasce na pasta da anterior e escondida se ela estava', async () => {
    const forcar = (id: string, visivel: boolean | null) => ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel, motivo: 'teste da versão' })
    const g = await preso({ tipo: 'guia' })
    ok(await forcar(g.id, false))
    const v2 = await subir({ versao_de: g.id })
    expect(v2).toMatchObject({ versao: 2, visivel_ao_cliente: false, arq: { pasta: g.arq.pasta, visibilidade_forcada: false, visibilidade_motivo: 'teste da versão' } })
    // Quem mostra é uma pessoa, e a versão seguinte continua à mostra.
    ok(await forcar(v2.id, true))
    expect(await subir({ versao_de: v2.id })).toMatchObject({ versao: 3, visivel_ao_cliente: true })
    const interno = await subir({ tipo: 'guia', pasta: 'Interno' })
    expect(await subir({ versao_de: interno.id })).toMatchObject({ visivel_ao_cliente: false, arq: { pasta: 'Interno', pasta_fixada: true } })
    // O que espera uma pessoa dizer de quem é continua esperando na versão nova.
    const espera = await preso({ tipo: 'guia' })
    await banco()`update documento_arquivo set conferencia = 'cliente_mudou', dono_confirmado = false where escritorio_id = ${ESC} and id = ${espera.id}`
    await banco()`update documento set visivel_ao_cliente = false where escritorio_id = ${ESC} and id = ${espera.id}`
    expect(await subir({ versao_de: espera.id })).toMatchObject({ visivel_ao_cliente: false, arq: { conferencia: 'cliente_mudou', dono_confirmado: false } })
  })

  it('a porta genérica não muda a origem nem tira o tipo de pessoal que a área ainda segura', async () => {
    const atualizar = (id: string, e: object, o = {}) => operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, e] }, o)
    const e = await conversa('c2')
    const crm = `dc-${randomUUID()}`
    await banco()`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, mensagem_id)
      values (${ESC}, ${crm}, 'c2', 'guia', 'a.pdf', 'application/pdf', 1, 'x', 'email', 'pessoa', 'crm:teste', 'a.pdf', ${e.mensagem_id})`
    for (const o of [{}, INTEGRANTE]) expect((await atualizar(crm, { origem: 'upload_cliente_app' }, o)).corpo).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA', campo: 'documento.origem' })
    expect(await ve(crm)).toBe(false)
    const h = await subir({ tipo: 'holerite' })
    for (const o of [{}, INTEGRANTE]) expect((await atualizar(h.id, { tipo: 'guia' }, o)).corpo).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA', campo: 'documento.tipo' })
    // Nem nasce como se o cliente tivesse enviado.
    const { arq: _a, ...linha } = await doc(crm)
    void _a
    const novo = { ...JSON.parse(JSON.stringify(linha)), id: `dc-${randomUUID()}`, mensagem_id: null, origem: 'upload_cliente_app' }
    expect((await operacao(m.app, adm, { tipo: 'linhas', gravar: [{ tabela: 'documento', linha: novo }], remover: [] }, INTEGRANTE)).status).not.toBe(200)
    expect(await doc(novo.id)).toBeUndefined()
  })

  it('o que foi enviado como extrato e não trouxe lançamento avisa', async () => {
    const d = await subir({ tipo: 'extrato' }, { nome: 'das-10-2026.pdf' })
    expect(d).toMatchObject({ tipo: 'extrato', arq: { leitura: { extrato: null, avisos: expect.arrayContaining([expect.stringContaining('enviado como extrato')]) } } })
    expect((await subir({ tipo: 'extrato' })).arq.leitura.avisos.join()).not.toContain('enviado como extrato')
  })
})
