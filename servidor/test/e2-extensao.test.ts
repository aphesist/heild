import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { regrasDeCors } from '@heild/arquivos'
import { banco, chave, entrar, ferramenta } from './ajuda.ts'
import { esperar, montarMundo, sha, type Mundo } from './e2-ajuda.ts'

/**
 * A captura de downloads da extensão (EXTENSAO.md, 2.1) nas duas ferramentas da E2, com o token de
 * dispositivo do Timesheet: a pessoa gera o código e a extensão o troca pelo token.
 */
const ESC = 'esc-andrade'
const ORIGEM = `chrome-extension://${'e'.repeat(32)}`
const nota = Buffer.from('<?xml version="1.0"?><nfeProc><NFe><infNFe><emit><CNPJ>12ABC34501DE35</CNPJ></emit></infNFe></NFe></nfeProc>')

let m: Mundo
let adm: string
let portal: string
const pessoa: Record<string, string> = {}
const token: Record<string, string> = {}
const ANA = 'dsp-ana'
const ANA_2 = 'dsp-ana-2'
const RAFAEL = 'dsp-rafael'

/** Como a extensão chama: o token de dispositivo e a versão no cabeçalho. */
const daExtensao = async (quem: string, nome: string, entrada: object, versao: string | null = '1.0.0') => {
  const r = await m.app.inject({ method: 'POST', url: `/v1/ferramentas/${nome}`, payload: entrada, headers: { authorization: `Bearer ${token[quem]}`, 'idempotency-key': chave('ext'), ...(versao ? { 'x-heild-extensao-versao': versao } : {}) } })
  return { status: r.statusCode, corpo: r.json() as Record<string, any> }
}
const certo = async (r: Promise<{ status: number; corpo: Record<string, any> }>) => {
  const x = await r
  expect(x.status, JSON.stringify(x.corpo)).toBe(200)
  return x.corpo.dados
}
const captura = (ligada: boolean) => certo(ferramenta(m.app, adm, 'timesheet.configurar', { captura_downloads: ligada }))
const ciencia = (usuario: string, aceita: boolean) => certo(ferramenta(m.app, pessoa[usuario]!, 'extensao.captura.consentir', { termo_versao: '1', aceita }))
const ids: Record<string, string> = {}

beforeAll(async () => {
  m = await montarMundo()
  await m.objetos.objetos.definirCors(regrasDeCors({ HEILD_ORIGENS_EXTENSAO: ORIGEM } as NodeJS.ProcessEnv))
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  portal = String((await banco()`select id from portal_extensao where escritorio_id = ${ESC} and situacao = 'ativo' order by id limit 1`)[0]!.id)
  for (const u of ['u1', 'u7']) pessoa[u] = await entrar(m.app, { escritorio_id: ESC, usuario_id: u })
  for (const [nome, u] of [[ANA, 'u1'], [ANA_2, 'u1'], [RAFAEL, 'u7']] as const) {
    const { codigo } = await certo(ferramenta(m.app, pessoa[u]!, 'extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }))
    const r = await m.app.inject({ method: 'POST', url: '/v1/ferramentas/extensao.vincular', payload: { codigo, versao_extensao: '1.0.0', nome } })
    expect(r.statusCode, r.body).toBe(200)
    token[nome] = r.json().dados.token
    ids[nome] = r.json().dados.dispositivo_id
  }
  await captura(true)
  for (const u of ['u1', 'u7']) await ciencia(u, true)
})
afterAll(() => m.parar())

const pedido = (mais: object = {}) => ({ cliente_id: 'c2', nome_arquivo: 'das 10-2026.xml', tipo_conteudo: 'application/xml', tamanho_bytes: nota.length, sha256: sha(nota), ...mais })
const preparar = (quem = ANA, mais: object = {}) => daExtensao(quem, 'documento.preparar_envio', pedido(mais))

describe('captura de downloads pela extensão', () => {
  it('prepara, passa no preflight, envia, registra e o documento é conferido e lido', async () => {
    const p = await preparar()
    expect(p.status).toBe(200)
    const { envio_id, url, cabecalhos } = p.corpo.dados as { envio_id: string; url: string; cabecalhos: Record<string, string> }
    const { 'content-length': _n, ...h } = cabecalhos
    void _n
    expect((await fetch(url, { method: 'OPTIONS', headers: { origin: ORIGEM, 'access-control-request-method': 'PUT', 'access-control-request-headers': Object.keys(h).sort().join(',') } })).status).toBe(200)
    const posto = await fetch(url, { method: 'PUT', body: nota as BodyInit, headers: { ...h, origin: ORIGEM } })
    expect([posto.status, posto.headers.get('access-control-allow-origin')]).toEqual([200, ORIGEM])

    // Nem a própria pessoa pelo app, nem outro dispositivo dela, registra o envio deste dispositivo.
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await daExtensao(ANA_2, 'documento.registrar', { envio_id, origem_portal: portal })).corpo.codigo).toBe('NAO_ENCONTRADO')

    const r = await daExtensao(ANA, 'documento.registrar', { envio_id, competencia: '2026-10', origem_portal: portal })
    expect(r.status).toBe(200)
    const id = String(r.corpo.dados.documento_id)
    const [ev] = await banco()`select origem, ator_tipo, argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${id} and nome = 'documento.registrar'`
    expect(ev).toMatchObject({ origem: 'extensao', argumentos_resumo: { origem: 'extensao', dispositivo_id: ids[ANA], portal } })
    const o = await esperar(() => ferramenta(m.app, adm, 'documento.obter', { documento_id: id }, { chave: null }), (x) => x.corpo.dados?.leitura === 'lida' || x.corpo.dados?.estado === 'recusado')
    expect(o.corpo.dados).toMatchObject({ estado: 'disponivel', campos: { cnpjs: ['12ABC34501DE35'] } })
    const [d] = await banco()`select origem, cliente_id, hash_sha256 from documento where escritorio_id = ${ESC} and id = ${id}`
    expect(d).toMatchObject({ origem: 'captura_governo', cliente_id: 'c2', hash_sha256: sha(nota) })
  })

  it('o capturado fica fora da vista do cliente até uma pessoa confirmar, na plataforma, de quem é', async () => {
    const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
    const capturar = async () => {
      const { envio_id, url, cabecalhos } = (await preparar()).corpo.dados
      const { 'content-length': _n, ...h } = cabecalhos
      void _n
      expect((await fetch(url, { method: 'PUT', body: nota as BodyInit, headers: { ...h, origin: ORIGEM } })).status).toBe(200)
      const { documento_id } = await certo(daExtensao(ANA, 'documento.registrar', { envio_id, tipo: 'guia', origem_portal: portal }))
      return esperar(() => doc(documento_id), (d) => d.arq.estado === 'disponivel' && d.arq.leitura_estado !== 'pendente')
    }
    const d = await capturar()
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
    const outro = await capturar()
    await certo(ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: outro.id, visivel: false, motivo: 'Guia errada' }))
    await certo(ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: outro.id, cliente_id: 'c2' }))
    expect(await doc(outro.id)).toMatchObject({ visivel_ao_cliente: false, arq: { conferencia: null, visibilidade_forcada: false, visibilidade_motivo: 'Guia errada' } })
  })

  it('exige cliente, hash e portal da lista, e não aceita o que é da plataforma', async () => {
    expect((await preparar(ANA, { cliente_id: undefined })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await preparar(ANA, { sha256: undefined })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    const envio_id = (await preparar()).corpo.dados.envio_id
    for (const mais of [{}, { origem_portal: 'nao-existe' }, { origem_portal: portal, pasta: 'Entregáveis' }]) expect((await daExtensao(ANA, 'documento.registrar', { envio_id, ...mais })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    const comum = (await ferramenta(m.app, adm, 'documento.preparar_envio', pedido(), { chave: null })).corpo.dados.envio_id
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id: comum, origem_portal: portal })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await daExtensao(ANA, 'documento.registrar', { envio_id: comum, origem_portal: portal })).corpo.codigo).toBe('NAO_ENCONTRADO')
  })

  it('a pessoa só guarda em cliente que ela enxerga', async () => {
    expect((await preparar(ANA, { cliente_id: 'h-c1' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    const [fora] = await banco()`select id from cliente c where escritorio_id = ${ESC} and arquivado_em is null and not exists (select 1 from carteira_cliente k where k.escritorio_id = c.escritorio_id and k.cliente_id = c.id and k.usuario_id = 'u7') order by id limit 1`
    const ligar = (v: boolean) => banco()`update escritorio set carteira_ligada = ${v} where id = ${ESC}`
    await ligar(true)
    try {
      expect((await preparar(RAFAEL, { cliente_id: fora!.id })).status).toBe(403)
    } finally {
      await ligar(false)
    }
    expect((await preparar(RAFAEL, { cliente_id: fora!.id })).status).toBe(200)
  })

  it('só com a captura ligada, o termo aceito, sem pausa, na versão mínima e com o dispositivo vivo', async () => {
    const recusado = async (motivo: string) => expect((await preparar()).corpo, motivo).toMatchObject({ codigo: 'NEGADO', mensagem: expect.stringContaining(motivo) })
    await captura(false)
    await recusado('desligada')
    await captura(true)
    await ciencia('u1', false)
    await recusado('ciência')
    await ciencia('u1', true)
    await certo(daExtensao(ANA, 'extensao.pausar', { versao_extensao: '1.0.0', ate: 'religar' }))
    await recusado('pausada')
    await certo(daExtensao(ANA, 'extensao.pausar', { versao_extensao: '1.0.0', ate: 'retomar' }))
    expect((await daExtensao(ANA, 'documento.preparar_envio', pedido(), null)).corpo).toMatchObject({ codigo: 'ENTRADA_INVALIDA', campo: 'versao_extensao' })
    expect((await preparar()).status).toBe(200)
    await certo(ferramenta(m.app, pessoa.u1!, 'extensao.revogar', { dispositivo_id: ids[ANA_2]! }))
    expect((await preparar(ANA_2)).status).toBe(401)
  })

  it('o token não serve em nenhuma outra ferramenta, nem em /v1/operacoes', async () => {
    for (const nome of ['documento.obter', 'documento.listar', 'documento.obter_link', 'documento.arquivar', 'cliente.listar']) expect((await daExtensao(ANA, nome, {})).status, nome).toBe(401)
    expect((await m.app.inject({ method: 'POST', url: '/v1/operacoes', payload: { comando: { tipo: 'operacao', operacao: 'documentos.listar', argumentos: [] } }, headers: { authorization: `Bearer ${token[ANA]}`, 'idempotency-key': chave('ext') } })).statusCode).toBe(401)
  })
})
