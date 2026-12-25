import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { banco, chave, contarEventos } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, sha, tokenDoConvite, type Mundo } from './e2-ajuda.ts'

const ESC = 'esc-andrade'
let m: Mundo
let adm: string
let colaborador: string
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.gravacao !== 'pendente')
const abrir = (t: string, documento_id: string, mais = {}) => ferramenta(m.app, t, 'documento.obter_link', { documento_id, ...mais }, { chave: null })

beforeAll(async () => {
  m = await montarMundo()
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  colaborador = await entrar(m.app, { escritorio_id: ESC, usuario_id: 'u7' })
  await mkdir(path.join(m.pasta, ESC, 'Clientes'), { recursive: true })
  const r = await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor do escritório', raizes: [{ localizacao: 'Clientes' }] })
  expect(r.corpo).toMatchObject({ resultado: 'ok' })
})
afterAll(() => m?.parar())

describe('do envio à entrega', () => {
  let guia: string

  it('sobe por URL pré-assinada, confere, lê e grava o original na pasta do escritório', async () => {
    const e = await enviar(m, adm, 'das-10-2026.pdf', { cliente_id: 'c2' })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id })
    expect(r.status).toBe(200)
    guia = r.corpo.dados.documento_id
    // A resposta não carrega a parte interna (chave do objeto).
    expect(Object.keys(r.corpo.linhas)).not.toContain('documento_arquivo')
    expect(JSON.stringify(r.corpo)).not.toContain('tmp/')
    const d = await pronto(guia)
    expect(d).toMatchObject({ hash_sha256: sha(e.bytes), tipo: 'guia', competencia: '10/2026', cliente_id: 'c2' })
    expect(d.arq).toMatchObject({ estado: 'disponivel', leitura_estado: 'lida', gravacao: 'gravado' })
    expect(d.arq.leitura.campos).toMatchObject({ valor_centavos: 123456, vencimento: '2026-11-20', cnpjs: ['12345678000195'] })
    // O arquivo está na pasta do escritório, com os mesmos bytes.
    const noDisco = path.join(m.pasta, ESC, 'Clientes', d.arq.caminho_origem)
    expect(d.arq.caminho_origem).toMatch(/^Heild\/Entregáveis\//)
    expect(sha(await readFile(noDisco))).toBe(sha(e.bytes))
  })

  it('abre por URL de 5 minutos, com os mesmos bytes e o nome do arquivo', async () => {
    const r = await abrir(adm, guia)
    expect(r.status).toBe(200)
    const g = await fetch(r.corpo.dados.url)
    expect(g.status).toBe(200)
    expect(g.headers.get('content-disposition')).toContain('das-10-2026.pdf')
    expect(sha(new Uint8Array(await g.arrayBuffer()))).toBe(r.corpo.dados.sha256)
    // Vencida, não serve.
    m.objetos.definirAgora(() => new Date(Date.now() + 301_000))
    expect((await fetch(r.corpo.dados.url)).status).toBe(403)
    m.objetos.definirAgora(null)
  })

  it('devolve campos, texto e miniatura; e acha pelo texto lido', async () => {
    const r = await ferramenta(m.app, adm, 'documento.obter', { documento_id: guia, texto: true }, { chave: null })
    expect(r.corpo.dados.campos.valor_centavos).toBe(123456)
    expect(r.corpo.dados.texto.trecho).toContain('Padaria Exemplo')
    expect((await fetch(r.corpo.dados.miniatura)).headers.get('content-type')).toBe('image/webp')
    const l = await ferramenta(m.app, adm, 'documento.listar', { cliente_id: 'c2', busca: 'arrecadação simples' }, { chave: null })
    expect(l.corpo.dados.documentos.map((x: { id: string }) => x.id)).toContain(guia)
  })

  it('a mesma chave devolve a mesma resposta e o envio vira um documento só', async () => {
    const e = await enviar(m, adm, 'extrato.ofx', { cliente_id: 'c2' })
    const k = chave('registrar')
    const a = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id }, { chave: k })
    const b = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id }, { chave: k })
    expect(b.corpo.dados).toEqual(a.corpo.dados)
    expect(b.cabecalhos['idempotent-replayed']).toBe('true')
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id })).corpo.codigo).toBe('ID_EM_USO')
    const d = await pronto(a.corpo.dados.documento_id)
    expect(d.tipo).toBe('extrato')
    const o = await ferramenta(m.app, adm, 'documento.obter', { documento_id: d.id }, { chave: null })
    expect(o.corpo.dados.extrato).toMatchObject({ formato: 'ofx', total_lancamentos: 2, saldo_final_centavos: 146410 })
  })

  it('OCR em português de uma foto devolve os campos', async () => {
    const e = await enviar(m, adm, 'holerite-foto.png', { cliente_id: 'c2' })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id, nome_arquivo: 'foto do papel.png' })
    const d = await pronto(r.corpo.dados.documento_id)
    expect(d.tipo).toBe('holerite')
    expect(d.arq.leitura).toMatchObject({ origem_texto: 'ocr', campos: { valor_centavos: 228735, cpfs: ['52998224725'] } })
  })

  it('conteúdo que não é o que o nome diz é recusado e nunca sai', async () => {
    const e = await enviar(m, adm, 'falso.pdf', { cliente_id: 'c2', bytes: Buffer.from('MZ isto não é um PDF') })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id })
    const d = await esperar(() => doc(r.corpo.dados.documento_id), (x) => x.arq.estado !== 'aguardando_conferencia')
    expect(d.arq.estado).toBe('recusado')
    expect(d.arquivado_em).not.toBeNull()
    expect((await abrir(adm, d.id)).status).toBe(422)
    // O estado continua à vista, com o motivo, para a tela dizer o que houve.
    const o = await ferramenta(m.app, adm, 'documento.obter', { documento_id: d.id }, { chave: null })
    expect(o.corpo.dados).toMatchObject({ estado: 'recusado', motivo_recusa: expect.stringMatching(/\w/), miniatura: null })
  })

  it('o que a API recusa antes de assinar', async () => {
    const p = (x: object) => ferramenta(m.app, adm, 'documento.preparar_envio', { nome_arquivo: 'a.pdf', tipo_conteudo: 'application/pdf', tamanho_bytes: 10, ...x }, { chave: null })
    expect((await p({ tamanho_bytes: 51 * 1024 * 1024 })).status).toBe(400)
    expect((await p({ nome_arquivo: 'a.exe', tipo_conteudo: 'application/octet-stream' })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await p({ cliente_id: 'nao-existe' })).status).toBe(404)
  })

  it('sem a cópia, busca o original na pasta; com a pasta fora do ar, diz e não inventa', async () => {
    const d = await doc(guia)
    await banco()`update documento_arquivo set chave_processamento = null, chave_entrega = null where escritorio_id = ${ESC} and id = ${guia}`
    const r = await abrir(adm, guia)
    expect(r.status).toBe(200)
    expect(sha(new Uint8Array(await (await fetch(r.corpo.dados.url)).arrayBuffer()))).toBe(d.hash_sha256)
    expect((await doc(guia)).arq.chave_entrega).toMatch(/^tmp\/entrega\/esc-andrade\//)
    // O arquivo mudou na origem: o conteúdo novo não é servido como se fosse o antigo.
    await banco()`update documento_arquivo set chave_entrega = null where escritorio_id = ${ESC} and id = ${guia}`
    const arquivo = path.join(m.pasta, ESC, 'Clientes', d.arq.caminho_origem)
    const original = await readFile(arquivo)
    await writeFile(arquivo, Buffer.from('%PDF-1.4 outro conteúdo'))
    const f = await abrir(adm, guia)
    expect(f.status).toBe(503)
    expect(f.corpo.codigo).toBe('ORIGEM_INDISPONIVEL')
    // A tela ainda tem o que mostrar: a miniatura vem junto.
    expect((await fetch(f.corpo.acao_sugerida.miniatura)).status).toBe(200)
    await writeFile(arquivo, original)
  })
})

describe('visibilidade e app do cliente', () => {
  let socio: { token: string; login_id: string; convite: string }
  let rh: { token: string; login_id: string }
  let holerite: string

  it('convite chega na caixa de saída, vale uma vez e abre a sessão', async () => {
    const antes = await contarEventos(ESC)
    socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Sofia Fictícia', email: 'sofia@exemplo.test', papel: 'socio' })
    rh = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Rui Fictício', email: 'rui@exemplo.test', papel: 'rh' })
    expect(await contarEventos(ESC)).toBeGreaterThan(antes)
    const caixa = (await m.email.caixa()).filter((x) => x.para === 'sofia@exemplo.test')
    expect(caixa).toHaveLength(1)
    // O banco e a idempotência não guardam o link.
    const [n] = await banco()`select count(*)::int as n from idempotencia where resposta::text like ${`%${socio.convite}%`}`
    expect(n.n).toBe(0)
    const de_novo = await m.app.inject({ method: 'POST', url: '/v1/app-cliente/convite/aceitar', payload: { token: socio.convite, senha: 'outra-senha-9' } })
    expect(de_novo.statusCode).toBe(401)
    expect((await m.app.inject({ method: 'GET', url: '/v1/sessao', headers: { authorization: `Bearer ${socio.token}` } })).statusCode).toBe(200)
  })

  it('reenviar o convite derruba o anterior; vencido não serve', async () => {
    const c = await ferramenta(m.app, adm, 'conta_cliente.convidar', { cliente_id: 'c2', nome: 'Caio Fictício', email: 'caio@exemplo.test', papel: 'financeiro' })
    const velho = await tokenDoConvite(m, 'caio@exemplo.test')
    await ferramenta(m.app, adm, 'conta_cliente.reenviar_convite', { login_id: c.corpo.dados.login_id, cliente_id: 'c2' })
    const novo = await tokenDoConvite(m, 'caio@exemplo.test', 2)
    const ver = (token: string) => m.app.inject({ method: 'POST', url: '/v1/app-cliente/convite/ver', payload: { token } })
    expect((await ver(velho)).statusCode).toBe(401)
    expect((await ver(novo)).json().dados).toMatchObject({ nome: 'Caio Fictício', email: 'caio@exemplo.test' })
    await banco()`update convite_cliente set expira_em = now() - interval '1 minute' where login_id = ${c.corpo.dados.login_id}`
    expect((await ver(novo)).statusCode).toBe(401)
  })

  it('o cliente só vê o que está em pasta visível, na área dele', async () => {
    const e = await enviar(m, adm, 'holerite-foto.png', { cliente_id: 'c2' })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id, nome_arquivo: 'holerite maria.png', tipo: 'holerite', competencia: '2026-10' })
    holerite = r.corpo.dados.documento_id
    await pronto(holerite)
    const lista = async (t: string) => (await ferramenta(m.app, t, 'documento.listar_no_app', { limite: 100 }, { chave: null })).corpo.dados.documentos.map((d: { id: string }) => d.id) as string[]
    const sinc = async (t: string) => (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).json().tabelas.documento.map((d: { id: string }) => d.id) as string[]
    // Entregável com pasta visível: o RH vê o holerite; a guia não é da área dele.
    expect(await lista(rh.token)).toContain(holerite)
    const guias = (await banco()`select id from documento where escritorio_id = ${ESC} and cliente_id = 'c2' and tipo = 'guia'`).map((x) => String(x.id))
    expect((await lista(rh.token)).filter((id) => guias.includes(id))).toEqual([])
    expect((await sinc(rh.token)).sort()).toEqual((await lista(rh.token)).sort())
    for (const g of guias) expect((await abrir(rh.token, g)).status).toBe(404)
    // Escondido pela equipe com motivo: some da lista, da sincronização e da URL.
    expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: holerite, visivel: false, motivo: 'Refazer antes de mostrar' })).status).toBe(200)
    expect(await lista(rh.token)).not.toContain(holerite)
    expect(await sinc(rh.token)).not.toContain(holerite)
    expect((await abrir(rh.token, holerite)).status).toBe(404)
    await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: holerite, visivel: null, motivo: 'Corrigido' })
    expect((await abrir(rh.token, holerite)).status).toBe(200)
  })

  it('a marca da pasta vale para o que já existe', async () => {
    const pasta = (await doc(holerite)).arq.pasta
    expect((await ferramenta(m.app, adm, 'pasta.definir_visibilidade', { cliente_id: 'c2', pasta, visivel: false })).status).toBe(200)
    await esperar(() => doc(holerite), (d) => d.visivel_ao_cliente === false)
    expect((await abrir(rh.token, holerite)).status).toBe(404)
    await ferramenta(m.app, adm, 'pasta.definir_visibilidade', { cliente_id: 'c2', pasta, visivel: true })
    await esperar(() => doc(holerite), (d) => d.visivel_ao_cliente === true)
  })

  it('abrir pelo app deixa o registro de entrega com o hash do momento', async () => {
    await abrir(rh.token, holerite, { baixar: true })
    const r = await ferramenta(m.app, adm, 'documento.listar_entregas', { documento_id: holerite }, { chave: null })
    expect(r.corpo.dados.entregas[0]).toMatchObject({ acao: 'baixado', nome: 'Rui Fictício', hash_no_momento: (await doc(holerite)).hash_sha256 })
    const c1 = await ferramenta(m.app, rh.token, 'documento.assinar_ciencia', { documento_id: holerite })
    const c2 = await ferramenta(m.app, rh.token, 'documento.assinar_ciencia', { documento_id: holerite })
    expect(c1.status).toBe(200)
    expect(c2.corpo.dados.entrega_id).toBe(c1.corpo.dados.entrega_id)
  })

  it('a pessoa do cliente anota visto, baixado e recebi, e lê só o que ela mesma fez', async () => {
    const socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Outra Pessoa', email: 'outra.entrega@exemplo.test', papel: 'financeiro' })
    const { token: outra } = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Quem Abriu', email: 'quem.abriu@exemplo.test', papel: 'financeiro' })
    const listados = async (t: string) => (await ferramenta(m.app, t, 'documento.listar_no_app', { limite: 100 }, { chave: null })).corpo.dados.documentos as { id: string; tipo: string; minha_entrega: Record<string, string | null> }[]
    const guia = (await listados(outra)).find((d) => d.tipo === 'guia')!.id
    const meu = async (t: string) => (await listados(t)).find((d) => d.id === guia)!.minha_entrega
    expect(await meu(outra)).toEqual({ visto: null, baixado: null, confirmado: null })
    for (const acao of ['visto', 'baixado', 'confirmado']) expect((await ferramenta(m.app, outra, 'documento.registrar_entrega', { documento_id: guia, acao })).status, acao).toBe(200)
    expect(await meu(outra)).toEqual({ visto: expect.any(String), baixado: expect.any(String), confirmado: expect.any(String) })
    const linhas = async (t: string) => (await ferramenta(m.app, t, 'documento.listar_entregas', { documento_id: guia }, { chave: null })).corpo.dados.entregas as { acao: string; nome: string; ciencia: boolean }[]
    expect((await linhas(outra)).map((x) => x.acao).sort()).toEqual(['baixado', 'confirmado', 'visto'])
    // O "recebi" não vale como ciência.
    expect((await linhas(outra)).some((x) => x.ciencia)).toBe(false)
    // Outra pessoa da mesma empresa não fica sabendo; o escritório vê todas.
    expect(await linhas(socio.token)).toEqual([])
    expect(await meu(socio.token)).toEqual({ visto: null, baixado: null, confirmado: null })
    expect((await linhas(adm)).filter((x) => x.nome === 'Quem Abriu')).toHaveLength(3)
    // Só a equipe diz que mandou, e ninguém anota em nome de outra pessoa.
    for (const e of [{ acao: 'enviado_email' }, { acao: 'enviado_whatsapp' }, { acao: 'visto', pessoa_id: 'p1' }]) expect((await ferramenta(m.app, outra, 'documento.registrar_entrega', { documento_id: guia, ...e })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    // Fora da área dela, o documento não existe para nenhuma das quatro.
    for (const [nome, e] of [['documento.registrar_entrega', { acao: 'confirmado' }], ['documento.registrar_entrega', { acao: 'visto' }], ['documento.assinar_ciencia', {}], ['documento.listar_entregas', {}]] as const) expect((await ferramenta(m.app, outra, nome, { documento_id: holerite, ...e })).corpo.codigo, nome).toBe('NAO_ENCONTRADO')
  })

  it('o escritório pede a ciência, a pessoa recusa com motivo, e pode declarar depois', async () => {
    const pessoa = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Célia Fictícia', email: 'celia.ciencia@exemplo.test', papel: 'financeiro' })
    const outra = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Colega Fictícia', email: 'colega.ciencia@exemplo.test', papel: 'financeiro' })
    type D = { id: string; tipo: string; ciencia: Record<string, unknown> | null }
    const listar = async (t: string, e = {}) => (await ferramenta(m.app, t, 'documento.listar_no_app', { limite: 100, ...e }, { chave: null })).corpo.dados.documentos as D[]
    const id = (await listar(pessoa.token)).find((d) => d.tipo === 'guia')!.id
    const ciencia = async (t: string) => (await ferramenta(m.app, t, 'documento.obter', { documento_id: id }, { chave: null })).corpo.dados.ciencia
    const espera = async (t: string) => (await listar(t, { ciencia: 'aguardando' })).map((d) => d.id)
    const recusar = (t: string, motivo = 'Os números não conferem') => ferramenta(m.app, t, 'documento.recusar_ciencia', { documento_id: id, motivo })
    const pedir = () => ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id, avisar_por_email: false, pedir_ciencia: { prazo: '2030-01-31' } })
    // Sem pedido não há o que recusar.
    expect(await ciencia(pessoa.token)).toBeNull()
    expect((await recusar(pessoa.token)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await pedir()).status).toBe(200)
    expect(await ciencia(pessoa.token)).toEqual({ situacao: 'aguardando', pedida_em: expect.any(String), prazo: '2030-01-31', respondida_em: null, motivo: null })
    expect(await espera(pessoa.token)).toEqual([id])
    const r = await recusar(pessoa.token)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toMatchObject({ ja_recusada: false, motivo: 'Os números não conferem' })
    // De novo, com outro motivo: fica o primeiro, e a resposta diz isso.
    const { em, entrega_id, hash } = r.corpo.dados
    expect(Object.fromEntries(Object.entries((await recusar(pessoa.token, 'Outro motivo')).corpo.dados).filter(([k]) => k !== 'em'))).toEqual({ entrega_id, hash, ja_recusada: true, motivo: 'Os números não conferem', aviso: expect.stringContaining('vale o motivo dado da primeira vez') })
    expect((await recusar(pessoa.token)).corpo.dados).not.toHaveProperty('aviso')
    expect(em).toEqual(expect.any(String))
    expect(await ciencia(pessoa.token)).toMatchObject({ situacao: 'recusada', motivo: 'Os números não conferem', respondida_em: expect.any(String) })
    expect(await espera(pessoa.token)).toEqual([])
    // Cada pessoa responde por si, e a resposta de uma não chega à outra.
    expect(await ciencia(outra.token)).toMatchObject({ situacao: 'aguardando', motivo: null })
    expect(await espera(outra.token)).toEqual([id])
    // O escritório fica sabendo, com o motivo no registro.
    const linhas = (await ferramenta(m.app, adm, 'documento.listar_entregas', { documento_id: id }, { chave: null })).corpo.dados.entregas as Record<string, unknown>[]
    expect(linhas.find((x) => x.acao === 'ciencia_recusada')).toMatchObject({ nome: 'Célia Fictícia', motivo: 'Os números não conferem', ciencia: false })
    const [nt] = await banco()`select corpo from notificacao where escritorio_id = ${ESC} and titulo = 'Ciência recusada pelo cliente'`
    expect(nt!.corpo).toContain('Célia Fictícia')
    // Pedida de novo, volta a esperar; declarada, não se recusa mais.
    expect((await pedir()).status).toBe(200)
    expect(await ciencia(pessoa.token)).toMatchObject({ situacao: 'aguardando', motivo: null })
    expect((await recusar(pessoa.token)).corpo.dados.entrega_id).not.toBe(r.corpo.dados.entrega_id)
    expect((await ferramenta(m.app, pessoa.token, 'documento.assinar_ciencia', { documento_id: id })).status).toBe(200)
    expect(await ciencia(pessoa.token)).toMatchObject({ situacao: 'declarada', motivo: null })
    expect((await recusar(pessoa.token)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    // Fora da área dela, o documento não existe; e a equipe não responde pelo cliente.
    expect((await ferramenta(m.app, pessoa.token, 'documento.recusar_ciencia', { documento_id: holerite, motivo: 'não quero' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await recusar(adm)).corpo.codigo).toBe('NEGADO')
  })

  it('muitas mudanças ao mesmo tempo no mesmo documento: nenhuma trava a outra', async () => {
    const pasta = (await doc(holerite)).arq.pasta as string
    const rs = await Promise.all(
      Array.from({ length: 24 }, (_x, i) =>
        i % 4 === 0 ? ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: holerite, visivel: i % 8 === 0 ? true : null, motivo: 'Teste de concorrência' })
        : i % 4 === 1 ? abrir(rh.token, holerite)
        : i % 4 === 2 ? ferramenta(m.app, adm, 'documento.mover', { documento_id: holerite, pasta })
        : ferramenta(m.app, adm, 'pasta.definir_visibilidade', { cliente_id: 'c2', pasta, visivel: true })),
    )
    expect(rs.filter((x) => x.status !== 200).map((x) => [x.status, x.corpo.codigo])).toEqual([])
    await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: holerite, visivel: null, motivo: 'Fim do teste' })
    await esperar(() => doc(holerite), (d) => d.visivel_ao_cliente === true)
  })

  it('responde a pendência com arquivo: recibo, tarefa volta ao escritório e o arquivo fica em Recebidos', async () => {
    const [t] = await banco()`select id from tarefa where escritorio_id = ${ESC} and cliente_id = 'c2' order by id limit 1`
    await banco()`update tarefa set status = 'aguardando_cliente', setor_id = 'contabil', aguardando_detalhe = ${banco().json({ itens: ['Extrato de outubro', 'Contrato novo'] })} where escritorio_id = ${ESC} and id = ${t.id}`
    const ps = await ferramenta(m.app, socio.token, 'pendencia.listar', {}, { chave: null })
    expect(JSON.stringify(ps.corpo)).toContain('Extrato de outubro')
    const e = await enviar(m, socio.token, 'extrato.csv')
    const r = await ferramenta(m.app, socio.token, 'pendencia.enviar', { tarefa_id: t.id, item: 'Extrato de outubro', envios: [{ envio_id: e.envio_id }] })
    expect(r.corpo).toMatchObject({ resultado: 'ok', dados: { faltam: 1, tarefa_status: 'aguardando_cliente' } })
    expect(r.corpo.dados.protocolo).toBeTruthy()
    const n = await ferramenta(m.app, socio.token, 'pendencia.nao_tenho', { tarefa_id: t.id, item: 'Contrato novo', justificativa: 'Ainda não assinamos' })
    expect(n.corpo.dados).toMatchObject({ faltam: 0, tarefa_status: 'em_andamento' })
    const d = await pronto(r.corpo.dados.documentos[0])
    expect(d).toMatchObject({ origem: 'upload_cliente_app', tarefa_id: t.id, cliente_id: 'c2' })
    expect(d.arq.caminho_origem).toMatch(/^Heild\/Recebidos\//)
    // Devolvida com motivo: volta a esperar o cliente.
    const v = await ferramenta(m.app, adm, 'pendencia.conferir', { tarefa_id: t.id, item: 'Extrato de outubro', decisao: 'devolver', motivo: 'Faltou a segunda quinzena' })
    expect(v.status).toBe(200)
    expect((await banco()`select status from tarefa where escritorio_id = ${ESC} and id = ${t.id}`)[0].status).toBe('aguardando_cliente')
  })

  it('abre pedido, cancela antes de começar, conversa com anexo e informa pagamento', async () => {
    const p = await ferramenta(m.app, socio.token, 'pedido.abrir', { tipo: 'certidao', campos: { qual: 'CND federal' } })
    expect(p.status).toBe(200)
    expect((await ferramenta(m.app, rh.token, 'pedido.abrir', { tipo: 'certidao', campos: { qual: 'CND' } })).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
    expect((await ferramenta(m.app, socio.token, 'pedido.listar', {}, { chave: null })).corpo.dados.pedidos.map((x: { id: string }) => x.id)).toContain(p.corpo.dados.pedido_id)
    expect((await ferramenta(m.app, socio.token, 'pedido.cancelar', { pedido_id: p.corpo.dados.pedido_id, motivo: 'Não precisa mais' })).status).toBe(200)
    const e = await enviar(m, socio.token, 'nota.xml')
    const c = await ferramenta(m.app, socio.token, 'conversa.escrever_no_app', { corpo: 'Segue a nota', envios: [{ envio_id: e.envio_id }] })
    expect(c.status).toBe(200)
    expect(await pronto(c.corpo.dados.documentos[0])).toMatchObject({ mensagem_id: c.corpo.dados.mensagem_id, tipo: 'nfse' })
    const [g] = await banco()`select id from documento where escritorio_id = ${ESC} and cliente_id = 'c2' and tipo = 'guia' and backend_id like 'arq:%' and arquivado_em is null and visivel_ao_cliente limit 1`
    const pg = await ferramenta(m.app, socio.token, 'guia.informar_pagamento', { documento_id: g.id, pago_em: '2026-11-19', valor_centavos: 123456 })
    expect(pg.status).toBe(200)
    expect((await doc(String(g.id))).extras.pagamento_informado).toMatchObject({ valor_centavos: 123456, por: 'Sofia Fictícia' })
  })

  it('escreve sobre o pedido: a primeira mensagem abre a conversa no setor dele e a liga à tarefa', async () => {
    const pedir = (t: string, tipo: string, campos: object) => ferramenta(m.app, t, 'pedido.abrir', { tipo, campos })
    const dizer = (t: string, e: object) => ferramenta(m.app, t, 'conversa.escrever_no_app', { corpo: 'Tudo certo?', ...e })
    const pedido_id = (await pedir(socio.token, 'certidao', { qual: 'CND estadual' })).corpo.dados.pedido_id
    const tarefa = async (id: string) => (await banco()`select * from tarefa where escritorio_id = ${ESC} and id = ${id}`)[0]!
    expect((await tarefa(pedido_id)).conversa_id).toBeNull()
    const a = await dizer(socio.token, { pedido_id })
    expect(a.status, JSON.stringify(a.corpo)).toBe(200)
    const { conversa_id } = a.corpo.dados
    expect((await tarefa(pedido_id)).conversa_id).toBe(conversa_id)
    expect((await banco()`select setor_id, tarefa_id, status from conversa where escritorio_id = ${ESC} and id = ${conversa_id}`)[0]).toMatchObject({ setor_id: 'fiscal', tarefa_id: pedido_id, status: 'nova' })
    // A segunda vai para a mesma, e vale também com o pedido cancelado.
    expect((await dizer(socio.token, { pedido_id })).corpo.dados.conversa_id).toBe(conversa_id)
    expect((await ferramenta(m.app, socio.token, 'pedido.cancelar', { pedido_id, motivo: 'Não precisa mais' })).status).toBe(200)
    expect((await dizer(socio.token, { pedido_id })).corpo.dados.conversa_id).toBe(conversa_id)
    // Cancelado antes da primeira mensagem: ainda dá para escrever sobre ele.
    const outro = (await pedir(socio.token, 'certidao', { qual: 'CND municipal' })).corpo.dados.pedido_id
    await ferramenta(m.app, socio.token, 'pedido.cancelar', { pedido_id: outro, motivo: 'Não precisa mais' })
    const o = await dizer(socio.token, { pedido_id: outro })
    expect(o.status, JSON.stringify(o.corpo)).toBe(200)
    expect((await tarefa(outro)).conversa_id).toBe(o.corpo.dados.conversa_id)
    // Quem não vê o setor não acha o pedido nem abre conversa lá; dois destinos ao mesmo tempo é engano.
    expect((await dizer(rh.token, { pedido_id })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await dizer(rh.token, { setor: 'fiscal' })).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
    expect((await dizer(socio.token, { pedido_id, setor: 'fiscal' })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await dizer(socio.token, { setor: 'qualidade' })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    const d = await dizer(rh.token, { setor: 'dp' })
    expect((await banco()`select setor_id from conversa where escritorio_id = ${ESC} and id = ${d.corpo.dados.conversa_id}`)[0]!.setor_id).toBe('dp')
  })

  it('só o sócio pede acesso novo ou a retirada de um, e o colega não fica sabendo', async () => {
    const pedir = (t: string, tipo: string, campos: object) => ferramenta(m.app, t, 'pedido.abrir', { tipo, campos })
    const campos = { nome: 'Rita Fictícia', motivo: 'Saiu da empresa' }
    expect((await pedir(rh.token, 'acesso_retirar', campos)).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
    expect((await pedir(socio.token, 'acesso_novo', { nome: 'Novo Fictício' })).corpo.codigo).toBe('CAMPO_OBRIGATORIO')
    const r = await pedir(socio.token, 'acesso_retirar', campos)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const pedido_id = r.corpo.dados.pedido_id as string
    // A equipe recebe a tarefa com quem e por quê; o acesso em si não mudou.
    expect((await banco()`select titulo, descricao, setor_id, atividade_id from tarefa where escritorio_id = ${ESC} and id = ${pedido_id}`)[0]).toMatchObject({ titulo: 'Retirar acesso ao app', descricao: expect.stringContaining('Rita Fictícia'), setor_id: 'gestao_atendimento', atividade_id: 'GES-041' })
    const listar = async (t: string) => (await ferramenta(m.app, t, 'pedido.listar', {}, { chave: null })).corpo.dados.pedidos.map((x: { id: string }) => x.id)
    const tudo = async (t: string) => (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).body
    expect(await listar(socio.token)).toContain(pedido_id)
    expect(await tudo(socio.token)).toContain(pedido_id)
    expect(await listar(rh.token)).not.toContain(pedido_id)
    expect(await tudo(rh.token)).not.toContain(pedido_id)
    expect(await tudo(rh.token)).not.toContain('Retirar acesso')
    expect((await ferramenta(m.app, rh.token, 'pedido.cancelar', { pedido_id, motivo: 'não quero' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    // Se a equipe devolve uma pendência nele, o colega também não a vê.
    await banco()`update tarefa set status = 'aguardando_cliente', aguardando_detalhe = '{"itens":["Data da saída"]}' where escritorio_id = ${ESC} and id = ${pedido_id}`
    const pend = async (t: string) => (await ferramenta(m.app, t, 'pendencia.listar', {}, { chave: null })).corpo.dados.itens.map((x: { tarefa_id: string }) => x.tarefa_id)
    expect(await pend(socio.token)).toContain(pedido_id)
    expect(await pend(rh.token)).not.toContain(pedido_id)
    expect(await tudo(rh.token)).not.toContain(pedido_id)
    expect((await ferramenta(m.app, rh.token, 'pendencia.nao_tenho', { tarefa_id: pedido_id, item: 'Data da saída', justificativa: 'Não sei dizer' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    // A conversa é da empresa inteira: sobre isso não há.
    expect((await ferramenta(m.app, socio.token, 'conversa.escrever_no_app', { pedido_id, corpo: 'E aí?' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await ferramenta(m.app, rh.token, 'conversa.escrever_no_app', { pedido_id, corpo: 'E aí?' })).corpo.codigo).toBe('NAO_ENCONTRADO')
  })

  it('recusa o serviço avulso, uma vez, e só quem decide pela empresa', async () => {
    const id = 'sa-recusa'
    await banco()`insert into servico_avulso (escritorio_id, id, cliente_id, descricao, valor, origem, situacao) values (${ESC}, ${id}, 'c2', 'Declaração avulsa', 350, 'manual', 'proposto')`
    const recusar = (t: string, e: object = {}) => ferramenta(m.app, t, 'servico_avulso.recusar', { servico_avulso_id: id, ...e })
    expect((await recusar(rh.token)).corpo.codigo).toBe('NAO_ENCONTRADO')
    // O financeiro o vê, mas quem decide é o sócio.
    const { token: fin } = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Félix Fictício', email: 'felix.avulso@exemplo.test', papel: 'financeiro' })
    for (const t of ['servico_avulso.recusar', 'servico_avulso.autorizar']) expect((await ferramenta(m.app, fin, t, { servico_avulso_id: id, ...(t.endsWith('autorizar') ? { valor_centavos: 35000 } : {}) })).corpo.codigo, t).toBe('FORA_DO_APP_CLIENTE')
    const r = await recusar(socio.token, { motivo: 'Está caro' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await banco()`select situacao, motivo, extras from servico_avulso where escritorio_id = ${ESC} and id = ${id}`)[0]).toMatchObject({ situacao: 'cancelado', motivo: 'Está caro', extras: { recusa: { por: 'Sofia Fictícia', login_id: expect.any(String) } } })
    expect((await recusar(socio.token)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await ferramenta(m.app, socio.token, 'servico_avulso.autorizar', { servico_avulso_id: id, valor_centavos: 35000 })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  })

  it('o avulso autorizado começa o pedido que esperava por ele, e nenhum outro', async () => {
    const casos = [['a_fazer', 'pedido_cliente', 'em_andamento'], ['aguardando_cliente', 'pedido_cliente', 'em_andamento'], ['aguardando_terceiro', 'pedido_cliente', 'aguardando_terceiro'], ['em_revisao', 'pedido_cliente', 'em_revisao'], ['a_fazer', 'pessoa', 'a_fazer']] as const
    for (const [i, [status, origem, depois]] of casos.entries()) {
      await banco()`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, risco, checklist, extras) values (${ESC}, ${`tk-av${i}`}, 'c2', 'fiscal', 'FIS-036', 'Declaração', ${origem}, 'agente_prepara_pessoa_conclui', ${status}, now(), 'normal', false, '[]', '{}')`
      await banco()`insert into servico_avulso (escritorio_id, id, cliente_id, descricao, valor, origem, situacao, tarefa_id) values (${ESC}, ${`sa-av${i}`}, 'c2', 'Declaração avulsa', 350, 'pedido_app', 'proposto', ${`tk-av${i}`})`
      const r = await ferramenta(m.app, socio.token, 'servico_avulso.autorizar', { servico_avulso_id: `sa-av${i}`, valor_centavos: 35000 })
      expect(r.corpo.dados, JSON.stringify(r.corpo)).toMatchObject({ situacao: 'aceito', pedido_iniciado: status !== depois })
      expect((await banco()`select status from tarefa where escritorio_id = ${ESC} and id = ${`tk-av${i}`}`)[0].status, `${status} ${origem}`).toBe(depois)
    }
  })

  it('o contato de duas empresas só mexe na que está aberta', async () => {
    const dupla = { nome: 'Duda Fictícia', email: 'duda.dupla@exemplo.test', papel: 'socio' as const }
    const { token } = await convidarEAceitar(m, adm, { cliente_id: 'c2', ...dupla })
    expect((await ferramenta(m.app, adm, 'conta_cliente.convidar', { cliente_id: 'c5', ...dupla })).status).toBe(200)
    // Na outra empresa dela: um pedido, a conversa dele e um avulso à espera.
    await banco()`insert into conversa (escritorio_id, id, cliente_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em, etiquetas) values (${ESC}, 'cv-dupla', 'c5', 'fiscal', 'nova', 'chat_app', now(), '{}')`
    await banco()`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, risco, checklist, conversa_id, extras) values (${ESC}, 'tk-dupla', 'c5', 'fiscal', 'FIS-036', 'Certidão', 'pedido_cliente', 'agente_prepara_pessoa_conclui', 'a_fazer', now(), 'normal', false, '[]', 'cv-dupla', '{"pedido":{"tipo":"certidao"}}')`
    await banco()`insert into servico_avulso (escritorio_id, id, cliente_id, descricao, valor, origem, situacao) values (${ESC}, 'sa-dupla', 'c5', 'Avulso da outra', 100, 'manual', 'proposto')`
    const d5 = (await enviar(m, adm, 'das-10-2026.pdf', { cliente_id: 'c5' })).envio_id
    const documento_id = (await ferramenta(m.app, adm, 'documento.registrar', { envio_id: d5 })).corpo.dados.documento_id
    await pronto(documento_id)
    expect((await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id, avisar_por_email: false, pedir_ciencia: {} })).status).toBe(200)
    const tentar = async (t: string) => {
      const r: Record<string, string> = {}
      for (const [k, nome, e] of [
        ['pedido', 'conversa.escrever_no_app', { pedido_id: 'tk-dupla', corpo: 'Oi' }], ['conversa', 'conversa.escrever_no_app', { conversa_id: 'cv-dupla', corpo: 'Oi' }],
        ['ciencia', 'documento.recusar_ciencia', { documento_id, motivo: 'não quero' }], ['avulso', 'servico_avulso.recusar', { servico_avulso_id: 'sa-dupla' }],
      ] as const) { const x = (await ferramenta(m.app, t, nome, e)).corpo; r[k] = x.codigo ?? x.resultado }
      return r
    }
    const nada = { pedido: 'NAO_ENCONTRADO', conversa: 'NAO_ENCONTRADO', ciencia: 'NAO_ENCONTRADO', avulso: 'NAO_ENCONTRADO' }
    expect(await tentar(token)).toEqual(nada)
    // Quem não tem nada com a outra empresa também não acha.
    expect(await tentar(rh.token)).toEqual(nada)
    // Trocando de empresa, vale: a recusa acima era da empresa, não da ferramenta.
    const troca = await ferramenta(m.app, token, 'sessao.trocar_empresa', { cliente_id: 'c5' })
    expect(troca.status).toBe(200)
    expect(await tentar(troca.corpo.dados.token)).toEqual({ pedido: 'ok', conversa: 'ok', ciencia: 'ok', avulso: 'ok' })
  })

  it('baixa o mês num zip com manifesto', async () => {
    const r = await esperar(() => ferramenta(m.app, socio.token, 'documento.baixar_mes', { competencia: '2026-10' }, { chave: null }), (x) => x.status !== 202)
    expect(r.status).toBe(200)
    const z = Buffer.from(await (await fetch(r.corpo.dados.url)).arrayBuffer())
    expect(z.subarray(0, 2).toString()).toBe('PK')
    expect(z.includes('das-10-2026.pdf')).toBe(true)
  })

  it('link compartilhado: abre sem conta, conta o acesso e morre ao revogar; holerite nunca', async () => {
    const [g] = await banco()`select id, hash_sha256 from documento where escritorio_id = ${ESC} and cliente_id = 'c2' and tipo = 'guia' and backend_id like 'arq:%' and arquivado_em is null and visivel_ao_cliente limit 1`
    expect((await ferramenta(m.app, socio.token, 'documento.compartilhar', { documento_ids: [holerite], destinatario_nome: 'Banco' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    const k = chave('link')
    const r = await ferramenta(m.app, socio.token, 'documento.compartilhar', { documento_ids: [g.id], destinatario_nome: 'Gerente do banco' }, { chave: k })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const token = /#(.+)$/.exec(r.corpo.dados.url)![1]!
    expect((await ferramenta(m.app, socio.token, 'documento.compartilhar', { documento_ids: [g.id], destinatario_nome: 'Gerente do banco' }, { chave: k })).corpo.dados.url).toBe(r.corpo.dados.url)
    expect((await banco()`select count(*)::int as n from idempotencia where resposta::text like ${`%${token}%`}`)[0].n).toBe(0)
    const abre = (t: string) => m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: t } })
    const a = await abre(token)
    expect(a.statusCode).toBe(200)
    expect(sha(new Uint8Array(await (await fetch(a.json().dados.documentos[0].url)).arrayBuffer()))).toBe(g.hash_sha256)
    expect((await ferramenta(m.app, socio.token, 'documento.listar_links', {}, { chave: null })).corpo.dados.links[0]).toMatchObject({ acessos: 1, destinatario_nome: 'Gerente do banco' })
    expect((await ferramenta(m.app, rh.token, 'documento.revogar_link', { link_id: r.corpo.dados.link_id })).status).toBe(422)
    expect((await ferramenta(m.app, socio.token, 'documento.revogar_link', { link_id: r.corpo.dados.link_id })).status).toBe(200)
    const morto = await abre(token)
    expect(morto.json()).toMatchObject({ resultado: 'erro', codigo: 'NAO_ENCONTRADO' })
    // Link que nunca existiu responde igual ao desligado.
    expect((await abre('x'.repeat(43))).body).toBe(morto.body)
  })

  it('duas empresas no mesmo login: troca a ativa e nunca vê a outra sem conta', async () => {
    await ferramenta(m.app, adm, 'conta_cliente.convidar', { cliente_id: 'c3', nome: 'Sofia Fictícia', email: 'sofia@exemplo.test', papel: 'financeiro' })
    const t = await ferramenta(m.app, socio.token, 'sessao.trocar_empresa', { cliente_id: 'c3' })
    expect(t.status).toBe(200)
    const sessao = async (token: string) => (await m.app.inject({ method: 'GET', url: '/v1/sessao', headers: { authorization: `Bearer ${token}` } })).json()
    expect((await sessao(t.corpo.dados.token)).ator).toMatchObject({ cliente_id: 'c3', login_id: socio.login_id })
    expect((await ferramenta(m.app, socio.token, 'sessao.trocar_empresa', { cliente_id: 'c1' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await ferramenta(m.app, socio.token, 'sessao.empresas', {}, { chave: null })).corpo.dados.empresas).toHaveLength(2)
  })

  it('revogar vale no pedido seguinte', async () => {
    const x = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Bia Fictícia', email: 'bia@exemplo.test', papel: 'financeiro' })
    expect((await ferramenta(m.app, x.token, 'documento.listar_no_app', {}, { chave: null })).status).toBe(200)
    expect((await ferramenta(m.app, adm, 'conta_cliente.revogar', { login_id: x.login_id, motivo: 'Saiu da empresa' })).status).toBe(200)
    const r = await ferramenta(m.app, x.token, 'documento.listar_no_app', {}, { chave: null })
    expect(r.status).toBe(403)
    expect(r.corpo.codigo).toBe('CONTA_INATIVA')
  })

  it('colaborador não convida nem muda a árvore; integrante que envia ao cliente vira cartão', async () => {
    expect((await ferramenta(m.app, colaborador, 'conta_cliente.convidar', { cliente_id: 'c2', nome: 'X Y', email: 'x@exemplo.test', papel: 'rh' })).status).toBe(403)
    expect((await ferramenta(m.app, colaborador, 'pasta.definir_visibilidade', { pasta: 'Entregáveis', visivel: false })).status).toBe(403)
    const r = await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: holerite }, { integrante: 'i-dp' })
    expect([202, 403]).toContain(r.status)
  })

  it('a cadeia de eventos confere no fim de tudo', async () => {
    const r = await ferramenta(m.app, adm, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(r.corpo.dados.ok).toBe(true)
    expect(existsSync(path.join(m.pasta, ESC, 'Clientes', 'Heild'))).toBe(true)
    expect((await readdir(path.join(m.pasta))).sort()).toEqual([ESC])
  })
})
