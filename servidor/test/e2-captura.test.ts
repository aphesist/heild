import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lerDocumento, regrasDeCors, type Base } from '@heild/arquivos'
import { banco, chave, entrar, ferramenta } from './ajuda.ts'
import { convidarEAceitar, enviar, esperar, montarMundo, pdfCom, sha, type Mundo } from './e2-ajuda.ts'

/**
 * Quando o arquivo capturado pela extensão aparece ao cliente (EXTENSAO.md, adendo de 23/12/2026): sozinho,
 * só a guia que o portal identifica pelo CNPJ; o resto espera uma pessoa; folha e holerite, sempre.
 */
const ESC = 'esc-andrade'
const ORIGEM = `chrome-extension://${'e'.repeat(32)}`
const nota = Buffer.from('<?xml version="1.0"?><nfeProc><NFe><infNFe><emit><CNPJ>12ABC34501DE35</CNPJ></emit></infNFe></NFe></nfeProc>')
let m: Mundo
let adm: string
let portal: string
const tokens: string[] = []
let vez = 0
const certo = async (r: Promise<{ status: number; corpo: Record<string, any> }>) => {
  const x = await r
  expect(x.status, JSON.stringify(x.corpo)).toBe(200)
  return x.corpo.dados
}
/** Um dispositivo por captura, para o limite de chamadas por minuto não entrar no teste. */
const daExtensao = async (nome: string, entrada: object) => {
  const r = await m.app.inject({ method: 'POST', url: `/v1/ferramentas/${nome}`, payload: entrada, headers: { authorization: `Bearer ${tokens[vez % tokens.length]}`, 'idempotency-key': chave('cap'), 'x-heild-extensao-versao': '1.0.0' } })
  return { status: r.statusCode, corpo: r.json() as Record<string, any> }
}
const avisos = async (id: string) => (await banco()`select 1 from notificacao where escritorio_id = ${ESC} and id = ${`nt-captura-${id}`}`).length
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>

beforeAll(async () => {
  m = await montarMundo()
  await m.objetos.objetos.definirCors(regrasDeCors({ HEILD_ORIGENS_EXTENSAO: ORIGEM } as NodeJS.ProcessEnv))
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  portal = String((await banco()`select id from portal_extensao where escritorio_id = ${ESC} and situacao = 'ativo' order by id limit 1`)[0]!.id)
  await certo(ferramenta(m.app, adm, 'timesheet.configurar', { captura_downloads: true }))
  for (const u of ['u1', 'u1', 'u7']) {
    const pessoa = await entrar(m.app, { escritorio_id: ESC, usuario_id: u })
    const { codigo } = await certo(ferramenta(m.app, pessoa, 'extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }))
    const r = await m.app.inject({ method: 'POST', url: '/v1/ferramentas/extensao.vincular', payload: { codigo, versao_extensao: '1.0.0', nome: `dsp-${tokens.length}` } })
    expect(r.statusCode, r.body).toBe(200)
    tokens.push(r.json().dados.token)
    await certo(ferramenta(m.app, pessoa, 'extensao.captura.consentir', { termo_versao: '1', aceita: true }))
  }
})
afterAll(() => m?.parar())

async function capturar(bytes: Buffer, identificacao: object | undefined, mais: { tipo?: string; cliente_id?: string } = {}) {
  vez++
  const png = bytes[0] === 0x89
  const xml = bytes === nota
  const { envio_id, url, cabecalhos } = (await daExtensao('documento.preparar_envio', { cliente_id: mais.cliente_id ?? 'c2', nome_arquivo: `arquivo.${png ? 'png' : xml ? 'xml' : 'pdf'}`, tipo_conteudo: png ? 'image/png' : xml ? 'application/xml' : 'application/pdf', tamanho_bytes: bytes.length, sha256: sha(bytes) })).corpo.dados
  const { 'content-length': _n, ...h } = cabecalhos
  void _n
  expect((await fetch(url, { method: 'PUT', body: bytes as BodyInit, headers: { ...h, origin: ORIGEM } })).status).toBe(200)
  const r = await certo(daExtensao('documento.registrar', { envio_id, tipo: mais.tipo ?? 'guia', origem_portal: portal, ...(identificacao ? { identificacao } : {}) }))
  const d = await esperar(() => doc(r.documento_id), (x) => x.arq.estado === 'disponivel' && x.arq.leitura_estado !== 'pendente')
  return { d, ao_cliente: r.ao_cliente as string }
}

describe('o que o portal identifica', () => {
  const CNPJ = '12.345.678/0001-95' // O da guia dos exemplos.
  let antes: string
  let guia: Buffer
  let holerite: Buffer
  const cadastro = (cnpj: string) => banco()`update cliente set documento = ${cnpj} where escritorio_id = ${ESC} and id = 'c2'`
  beforeAll(async () => {
    antes = String((await banco()`select documento from cliente where escritorio_id = ${ESC} and id = 'c2'`)[0]!.documento)
    guia = await readFile(path.join(m.exemplos, 'das-10-2026.pdf'))
    holerite = await readFile(path.join(m.exemplos, 'holerite-foto.png'))
    await cadastro(CNPJ)
  })
  afterAll(() => cadastro(antes))
  const DO_PORTAL = { como: 'portal', cnpj: '12345678000195' }
  const espera = { visivel_ao_cliente: false, arq: { conferencia: 'captura', visibilidade_forcada: false } }

  it('a guia com o CNPJ do portal igual ao do cadastro aparece sozinha, depois de lida', async () => {
    const { d, ao_cliente } = await capturar(guia, DO_PORTAL)
    expect(ao_cliente).toBe('apos_conferencia')
    expect(d).toMatchObject({ cliente_id: 'c2', tipo: 'guia', visivel_ao_cliente: true, extras: { area: 'guias' }, arq: { conferencia: null, visibilidade_forcada: null } })
    const evs = await banco()`select nome, argumentos_resumo as a from evento where escritorio_id = ${ESC} and resultado_ref = ${d.id}`
    expect(evs.find((x) => x.nome === 'documento.conferido')!.a).toMatchObject({ visivel_ao_cliente: false })
    expect(evs.find((x) => x.nome === 'documento.registrar_leitura')!.a).toMatchObject({ captura: expect.stringContaining('CNPJ do portal'), visivel_ao_cliente: true })
  })

  it('escolhido pela pessoa, sem o campo, ou com outro CNPJ: espera', async () => {
    for (const i of [{ como: 'pessoa' }, undefined, { como: 'portal', cnpj: '11222333000181' }, { como: 'portal', cnpj: 'x'.repeat(14) }]) {
      const { d, ao_cliente } = await capturar(guia, i)
      expect(ao_cliente, JSON.stringify(i)).toBe('espera_confirmacao')
      expect(d, JSON.stringify(i)).toMatchObject({ ...espera, arq: { ...espera.arq, conferencia_detalhe: { cliente_sugerido: 'c2', identificacao: { como: i?.como ?? 'pessoa', confere: false } } } })
    }
  })

  it('o cliente errado no clique não vê: o CNPJ da página é de outro', async () => {
    const { d, ao_cliente } = await capturar(guia, DO_PORTAL, { cliente_id: 'c3' })
    expect(ao_cliente).toBe('espera_confirmacao')
    expect(d).toMatchObject({ cliente_id: 'c3', ...espera })
    // A equipe é avisada: a guia só traz o CNPJ de outra empresa.
    expect(await avisos(d.id)).toBe(1)
    const c3 = await convidarEAceitar(m, adm, { cliente_id: 'c3', nome: 'Carla Fictícia', email: 'carla.ext@exemplo.test', papel: 'socio' })
    expect((await ferramenta(m.app, c3.token, 'documento.obter', { documento_id: d.id }, { chave: null })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect(JSON.stringify((await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${c3.token}` } })).json())).not.toContain(d.id)
  })

  it('o registrado como outro tipo espera, e o que uma pessoa escondeu antes da leitura fica escondido', async () => {
    const { d, ao_cliente } = await capturar(guia, DO_PORTAL, { tipo: 'contrato' })
    expect(ao_cliente).not.toBe('apos_conferencia')
    expect(d).toMatchObject({ tipo: 'contrato', ...espera })
    // De volta ao instante entre a conferência e a leitura.
    const { d: g } = await capturar(guia, { como: 'pessoa' })
    const antesDeLer = async (por: string, tipo: string | null = 'guia') => {
      await banco()`update documento_arquivo set leitura_estado = 'pendente', visibilidade_por = ${por}, conferencia_detalhe = ${banco().json({ identificacao: { ...DO_PORTAL, confere: true, ...(tipo ? { tipo } : {}) } })} where escritorio_id = ${ESC} and id = ${g.id}`
      await lerDocumento({ ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base, { escritorio_id: ESC, documento_id: g.id })
      return doc(g.id)
    }
    expect(await antesDeLer('u1')).toMatchObject(espera)
    // O tipo que vale é o que a extensão disse ao registrar, e o arquivo é o que ela mesma enviou.
    for (const tipo of [null, 'contrato']) expect(await antesDeLer('sistema', tipo), String(tipo)).toMatchObject(espera)
    const envio = (dispositivo: string | null) => banco()`update envio_arquivo set dispositivo_id = ${dispositivo} where escritorio_id = ${ESC} and documento_id = ${g.id}`
    const [dele] = await banco()`select dispositivo_id from envio_arquivo where escritorio_id = ${ESC} and documento_id = ${g.id}`
    await envio(null)
    expect(await antesDeLer('sistema')).toMatchObject(espera)
    await envio(String(dele!.dispositivo_id))
    expect(await antesDeLer('sistema')).toMatchObject({ visivel_ao_cliente: true, arq: { conferencia: null } })
  })

  it('folha e holerite esperam sempre, mesmo ditos guia; e o que o leitor não reconhece como guia também', async () => {
    expect((await capturar(holerite, DO_PORTAL, { tipo: 'holerite' })).ao_cliente).not.toBe('apos_conferencia')
    const { d } = await capturar(holerite, DO_PORTAL)
    expect(d).toMatchObject({ ...espera, extras: { tipo_sugerido: 'holerite', triar: true } })
    // Confirmado o cliente, ele ainda é só de quem tem a área de folha.
    await certo(ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: d.id, cliente_id: 'c2' }))
    const f = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Fausto Fictício', email: 'fausto.ext@exemplo.test', papel: 'financeiro' })
    const s = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Sara Fictícia', email: 'sara.ext@exemplo.test', papel: 'socio' })
    const ve = async (t: string) => (await ferramenta(m.app, t, 'documento.obter', { documento_id: d.id }, { chave: null })).status === 200
    expect([await ve(f.token), await ve(s.token)]).toEqual([false, true])
    expect((await capturar(nota, DO_PORTAL)).d).toMatchObject(espera)
  })

  it('o CNPJ do portal confere, mas a guia é de outra empresa: espera; e só a extensão manda o campo', async () => {
    await cadastro('11.222.333/0001-81')
    const { d, ao_cliente } = await capturar(guia, { como: 'portal', cnpj: '11222333000181' })
    await cadastro(CNPJ)
    expect(ao_cliente).toBe('apos_conferencia')
    expect(d).toMatchObject({ ...espera, arq: { ...espera.arq, conferencia_detalhe: { cnpj_de_outro: 'empresa' } } })
    expect(await avisos(d.id)).toBe(1)
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id: 'env-x', identificacao: DO_PORTAL })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await daExtensao('documento.registrar', { envio_id: 'env-x', origem_portal: portal, identificacao: { ...DO_PORTAL, confirmado: true } })).corpo.codigo).toBe('ENTRADA_INVALIDA')
  })

  it('sem o CNPJ do cliente dentro do arquivo, espera: a página sozinha não basta', async () => {
    const muda = path.join(m.exemplos, 'das-sem-cnpj.pdf')
    execFileSync('python3', ['-c', "import sys; sys.path.insert(0, sys.argv[1]); from exemplos import pdf; open(sys.argv[2], 'wb').write(pdf(['Documento de Arrecadacao do Simples Nacional - DAS', 'Periodo de Apuracao: Outubro/2026', 'Data de Vencimento: 20/11/2026', 'Valor Total do Documento 1.234,56']))", path.resolve(import.meta.dirname, '../../trabalhadores/documentos/testes'), muda])
    const { d } = await capturar(await readFile(muda), DO_PORTAL)
    expect(d).toMatchObject({ tipo: 'guia', ...espera, arq: { ...espera.arq, leitura: { tipo: 'guia' } } })
    expect(d.arq.conferencia_detalhe.cnpj_de_outro).toBeUndefined()
  })

  it('a guia que se soltaria sozinha espera, se um integrante suspeitou que é de outro cliente antes da leitura', async () => {
    const base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
    for (const suspeita of [false, true]) {
      const { d } = await capturar(guia, { como: 'pessoa' })
      if (suspeita) expect((await certo(ferramenta(m.app, adm, 'documento.mover', { documento_id: d.id, cliente_id: 'c3' }, { integrante: 'i-atendimento' }))).visivel_ao_cliente).toBe(false)
      expect((await doc(d.id)).arq.conferencia).toBe('captura')
      // Volta ao instante entre a conferência e a leitura, com o portal tendo identificado a guia.
      await banco()`update documento_arquivo set leitura_estado = 'pendente', conferencia_detalhe = ${banco().json({ cliente_sugerido: 'c2', identificacao: { ...DO_PORTAL, confere: true, tipo: 'guia' } })} where escritorio_id = ${ESC} and id = ${d.id}`
      await lerDocumento(base, { escritorio_id: ESC, documento_id: d.id })
      expect(await doc(d.id), String(suspeita)).toMatchObject(suspeita ? { ...espera, arq: { ...espera.arq, leitura_estado: 'lida' } } : { visivel_ao_cliente: true, arq: { conferencia: null } })
    }
  })

  it('o que não foi lido, o CPF ou o CNPJ de outro cliente em qualquer grafia e o sinal de pessoal: espera', async () => {
    const G = ['Documento de Arrecadacao do Simples Nacional - DAS', `CNPJ: ${CNPJ}`, 'Periodo de Apuracao: Outubro/2026', 'Data de Vencimento: 20/11/2026', 'Valor Total do Documento 1.234,56']
    const [c3] = await banco()`select documento from cliente where escritorio_id = ${ESC} and id = 'c3'`
    const doC3 = (x: string) => banco()`update cliente set documento = ${x} where escritorio_id = ${ESC} and id = 'c3'`
    const linhas = (n: number) => Array.from({ length: 30 }, (_x, i) => `Linha ${n} da guia, sem nada de mais ${i}`)
    try {
      await doC3('11.222.333/0001-81')
      // A guia de duas páginas, toda lida e sem ninguém mais no meio, aparece: os casos abaixo caem pelo que têm a mais.
      expect((await capturar(pdfCom(G, linhas(1)), DO_PORTAL)).d).toMatchObject({ visivel_ao_cliente: true, arq: { conferencia: null } })
      const casos: [string, Buffer, object][] = [
        ['página digitalizada no meio', pdfCom(G, null, linhas(1)), { espera: ['pagina_sem_texto'] }],
        ['mais páginas do que se lê', pdfCom(G, ...Array.from({ length: 300 }, () => linhas(1).slice(0, 3))), { espera: ['paginas'] }],
        ['CNPJ do outro com espaços', pdfCom(G, [...linhas(1), 'Tomador 1 1 . 2 2 2 . 3 3 3 / 0 0 0 1 - 8 1']), { cnpj_de_outro: 'cliente' }],
        ['CNPJ do outro com letra no lugar do zero', pdfCom(G, [...linhas(1), 'Tomador 11.222.333/OOO1-81']), { cnpj_de_outro: 'cliente' }],
        ['CNPJ do outro partido em duas linhas', pdfCom(G, [...linhas(1), 'Tomador 11.222.333/', '0001-81']), { cnpj_de_outro: 'cliente' }],
        ['matrícula e salário na página 2', pdfCom(G, ['Matricula 00123 JOAO DA SILVA', 'Salario base 2.500,00']), { espera: ['pessoal'] }],
      ]
      for (const [nome, bytes, detalhe] of casos) {
        const { d } = await capturar(bytes, DO_PORTAL)
        expect(d, nome).toMatchObject({ tipo: 'guia', ...espera, arq: { ...espera.arq, conferencia_detalhe: detalhe } })
        expect(await avisos(d.id), nome).toBe('cnpj_de_outro' in detalhe ? 1 : 0)
        expect((await certo(ferramenta(m.app, adm, 'documento.obter', { documento_id: d.id }, { chave: null }))).espera, nome).toEqual('espera' in detalhe ? detalhe.espera : ['cnpj_de_outro'])
      }
      // O cliente que é pessoa física, pelo CPF.
      await doC3('529.982.247-25')
      for (const cpf of ['529.982.247-25', '52998224725', '529 982 247 25']) expect((await capturar(pdfCom(G, [...linhas(1), `Socio ${cpf}`]), DO_PORTAL)).d, cpf).toMatchObject({ ...espera, arq: { ...espera.arq, conferencia_detalhe: { cnpj_de_outro: 'cliente' } } })
      expect((await capturar(pdfCom(G, [...linhas(1), 'Socio 111.444.777-35']), DO_PORTAL)).d, 'CPF que não é de cliente').toMatchObject({ visivel_ao_cliente: true })
      // Bem depois dos 200 mil caracteres de onde o leitor tira os campos.
      await doC3('11.222.333/0001-81')
      const cheias = Array.from({ length: 120 }, (_x, p) => Array.from({ length: 30 }, (_y, i) => `${p}.${i} ${'texto comum da guia '.repeat(4)}`))
      const longa = await capturar(pdfCom(G, ...cheias, [...linhas(1), 'Tomador 11.222.333/0001-81']), DO_PORTAL)
      expect(longa.d).toMatchObject({ ...espera, arq: { ...espera.arq, conferencia_detalhe: { cnpj_de_outro: 'cliente' }, leitura: { campos: { cnpjs: ['12345678000195'] }, faltou: [] } } })
      expect((await capturar(pdfCom(G, ...cheias, linhas(1)), DO_PORTAL)).d).toMatchObject({ visivel_ao_cliente: true })
    } finally {
      await doC3(String(c3!.documento))
    }
  }, 240_000)

  it('a versão nova de uma guia capturada não herda a identificação: espera uma pessoa', async () => {
    const { d } = await capturar(guia, { como: 'pessoa' })
    // O instante em que o portal a identificou e ela ainda não foi lida.
    await banco()`update documento_arquivo set conferencia_detalhe = ${banco().json({ cliente_sugerido: 'c2', identificacao: { ...DO_PORTAL, confere: true, tipo: 'guia' } })} where escritorio_id = ${ESC} and id = ${d.id}`
    const nova = async (o: { integrante?: string } = {}) => {
      const x = await enviar(m, adm, 'das-10-2026.pdf', { cliente_id: 'c2', ...o })
      return ferramenta(m.app, adm, 'documento.registrar', { envio_id: x.envio_id, versao_de: d.id }, o)
    }
    expect((await nova({ integrante: 'i-atendimento' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await doc(d.id)).arquivado_em).toBeNull()
    const { documento_id } = await certo(nova())
    const v = await esperar(() => doc(documento_id), (x) => x.arq.estado === 'disponivel' && x.arq.leitura_estado !== 'pendente')
    expect(v).toMatchObject({ versao: 2, tipo: 'guia', ...espera, arq: { ...espera.arq, conferencia_detalhe: { cliente_sugerido: 'c2' } } })
    expect(v.arq.conferencia_detalhe.identificacao).toBeUndefined()
  })

  it('matriz e filial: a guia de uma nunca aparece sozinha à outra', async () => {
    const FILIAL = '12.345.678/0002-76'
    const guiaCom = (nome: string, ...cnpjs: string[]) => {
      const arq = path.join(m.exemplos, nome)
      execFileSync('python3', ['-c', "import sys; sys.path.insert(0, sys.argv[1]); from exemplos import pdf; open(sys.argv[2], 'wb').write(pdf(['Documento de Arrecadacao do Simples Nacional - DAS', *['CNPJ: ' + c for c in sys.argv[3:]], 'Periodo de Apuracao: Outubro/2026', 'Data de Vencimento: 20/11/2026', 'Valor Total do Documento 1.234,56']))", path.resolve(import.meta.dirname, '../../trabalhadores/documentos/testes'), arq, ...cnpjs])
      return readFile(arq)
    }
    const daFilial = await guiaCom('das-filial.pdf', FILIAL)
    const dasDuas = await guiaCom('das-duas.pdf', CNPJ, FILIAL)
    const [c3] = await banco()`select documento from cliente where escritorio_id = ${ESC} and id = 'c3'`
    const doC3 = (cnpj: string) => banco()`update cliente set documento = ${cnpj} where escritorio_id = ${ESC} and id = 'c3'`
    const de = (cnpj_de_outro: string) => ({ ...espera, arq: { ...espera.arq, conferencia_detalhe: { cnpj_de_outro } } })
    // A filial não é cliente do escritório: a raiz igual não prova que é do mesmo cliente.
    const { d: sozinha } = await capturar(daFilial, DO_PORTAL)
    expect(sozinha).toMatchObject(de('empresa'))
    // Com o CNPJ do cadastro ao lado, e sem outro cliente no meio, aparece.
    expect((await capturar(dasDuas, DO_PORTAL)).d).toMatchObject({ tipo: 'guia', visivel_ao_cliente: true })
    try {
      await doC3(FILIAL)
      const { d: errada } = await capturar(daFilial, DO_PORTAL)
      const { d: citada } = await capturar(dasDuas, DO_PORTAL)
      const { d: matriz } = await capturar(guia, { como: 'portal', cnpj: '12345678000276' }, { cliente_id: 'c3' })
      for (const d of [errada, citada, matriz]) {
        expect(d).toMatchObject(de('cliente'))
        expect(await avisos(d.id)).toBe(1)
      }
      // Cada uma no seu cliente aparece.
      expect((await capturar(daFilial, { como: 'portal', cnpj: '12345678000276' }, { cliente_id: 'c3' })).d).toMatchObject({ cliente_id: 'c3', visivel_ao_cliente: true })
      expect((await capturar(guia, DO_PORTAL)).d).toMatchObject({ cliente_id: 'c2', visivel_ao_cliente: true })
    } finally {
      await doC3(String(c3!.documento))
    }
  })
})

it('o capturado fica fora da vista do cliente até uma pessoa confirmar, na plataforma, de quem é', async () => {
  const { d } = await capturar(nota, undefined)
  expect(d).toMatchObject({ visivel_ao_cliente: false, arq: { conferencia: 'captura', visibilidade_forcada: false, visibilidade_por: 'sistema', conferencia_detalhe: { cliente_sugerido: 'c2' } } })
  const [conferido] = await banco()`select argumentos_resumo from evento where escritorio_id = ${ESC} and nome = 'documento.conferido' and resultado_ref = ${d.id}`
  expect(conferido!.argumentos_resumo).toMatchObject({ visivel_ao_cliente: false })
  // Enquanto espera, nada mostra: nem integrante, nem mudar de pasta, nem enviar sem confirmar.
  const confirmar = (cliente_id: string, o = {}) => ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: d.id, cliente_id }, o)
  expect((await confirmar('c2', { integrante: 'i-atendimento' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  await certo(ferramenta(m.app, adm, 'documento.mover', { documento_id: d.id, pasta: 'Entregáveis' }))
  expect((await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: d.id })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: d.id, visivel: true, motivo: 'sem confirmar' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  expect((await doc(d.id)).visivel_ao_cliente).toBe(false)
  // Está na lista do que espera conferência.
  const lista = await certo(ferramenta(m.app, adm, 'documento.listar', { conferencia: 'captura' }, { chave: null }))
  expect(JSON.stringify(lista)).toContain(d.id)
  // A pessoa vê que era de outro cliente e corrige: aparece só para o certo.
  await certo(confirmar('c3'))
  expect(await doc(d.id)).toMatchObject({ cliente_id: 'c3', visivel_ao_cliente: true, arq: { conferencia: null, visibilidade_forcada: null, visibilidade_por: null, dono_confirmado: true } })
  // Quem confirma o dono não desfaz o que outra pessoa escondeu.
  const { d: outro } = await capturar(nota, undefined)
  await certo(ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: outro.id, visivel: false, motivo: 'Guia errada' }))
  await certo(ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: outro.id, cliente_id: 'c2' }))
  expect(await doc(outro.id)).toMatchObject({ visivel_ao_cliente: false, arq: { conferencia: null, visibilidade_forcada: false, visibilidade_motivo: 'Guia errada' } })
})
