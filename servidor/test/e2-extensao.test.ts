import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ligarDispositivos } from '../src/dispositivo.ts'
import { abrirSessao } from '../src/auth/sessao.ts'
import { regrasDeCors } from '@heild/arquivos'
import { banco, entrar, ferramenta } from './ajuda.ts'
import { esperar, montarMundo, sha, type Mundo } from './e2-ajuda.ts'

/**
 * A captura de downloads da extensão (EXTENSAO.md, 2.1) nas duas ferramentas da E2. O token é do
 * Timesheet; aqui a porta faz de conta que ele já foi conferido e o resto é de verdade.
 */
const ESC = 'esc-andrade'
const ORIGEM = `chrome-extension://${'e'.repeat(32)}`
const nota = Buffer.from('<?xml version="1.0"?><nfeProc><NFe><infNFe><emit><CNPJ>12ABC34501DE35</CNPJ></emit></infNFe></NFe></nfeProc>')

let m: Mundo
let adm: string
let portal: string
let captura = { ligada: true, ciencia_aceita_em: new Date().toISOString() as string | null }
beforeAll(async () => {
  m = await montarMundo()
  await m.objetos.objetos.definirCors(regrasDeCors({ HEILD_ORIGENS_EXTENSAO: ORIGEM } as NodeJS.ProcessEnv))
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  portal = String((await banco()`select id from portal_extensao where escritorio_id = ${ESC} and situacao = 'ativo' order by id limit 1`)[0]!.id)
  ligarDispositivos({
    async sessao(sql, req, _nome, comum) {
      const [, dispositivo_id, usuario_id] = /^Bearer ext:([^:]+):(.+)$/.exec(req.headers.authorization ?? '') ?? []
      if (!dispositivo_id) return { s: await comum(req) }
      const d = { dispositivo_id, usuario_id: usuario_id!, escritorio_id: ESC }
      return { s: await abrirSessao(sql, { sub: d.usuario_id, escritorio_id: d.escritorio_id, tipo: 'equipe', sid: `disp:${dispositivo_id}`, aal: 'aal2' } as never), dispositivo: d }
    },
    captura: async () => captura,
  })
})
afterAll(async () => {
  ligarDispositivos(null)
  await m.parar()
})

const deAna = 'ext:dsp-ana:u1'
const pedido = (mais: object = {}) => ({ cliente_id: 'c2', nome_arquivo: 'das 10-2026.xml', tipo_conteudo: 'application/xml', tamanho_bytes: nota.length, sha256: sha(nota), ...mais })
const preparar = (token = deAna, mais: object = {}) => ferramenta(m.app, token, 'documento.preparar_envio', pedido(mais), { chave: null })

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
    expect((await ferramenta(m.app, 'ext:dsp-outro:u1', 'documento.registrar', { envio_id, origem_portal: portal })).corpo.codigo).toBe('NAO_ENCONTRADO')

    const r = await ferramenta(m.app, deAna, 'documento.registrar', { envio_id, competencia: '2026-10', origem_portal: portal })
    expect(r.status).toBe(200)
    const id = String(r.corpo.dados.documento_id)
    const [ev] = await banco()`select origem, ator_tipo, argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${id} and nome = 'documento.registrar'`
    expect(ev).toMatchObject({ origem: 'api_externa', argumentos_resumo: { origem: 'extensao', dispositivo_id: 'dsp-ana', portal } })
    const o = await esperar(() => ferramenta(m.app, adm, 'documento.obter', { documento_id: id }, { chave: null }), (x) => x.corpo.dados?.leitura === 'lida' || x.corpo.dados?.estado === 'recusado')
    expect(o.corpo.dados).toMatchObject({ estado: 'disponivel', campos: { cnpjs: ['12ABC34501DE35'] } })
    const [d] = await banco()`select origem, cliente_id, hash_sha256 from documento where escritorio_id = ${ESC} and id = ${id}`
    expect(d).toMatchObject({ origem: 'captura_governo', cliente_id: 'c2', hash_sha256: sha(nota) })
  })

  it('exige cliente, hash e portal da lista, e não aceita o que é da plataforma', async () => {
    expect((await preparar(deAna, { cliente_id: undefined })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await preparar(deAna, { sha256: undefined })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    const envio_id = (await preparar()).corpo.dados.envio_id
    for (const mais of [{}, { origem_portal: 'nao-existe' }, { origem_portal: portal, pasta: 'Entregáveis' }]) expect((await ferramenta(m.app, deAna, 'documento.registrar', { envio_id, ...mais })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    const comum = (await preparar(adm)).corpo.dados.envio_id
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id: comum, origem_portal: portal })).corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect((await ferramenta(m.app, deAna, 'documento.registrar', { envio_id: comum, origem_portal: portal })).corpo.codigo).toBe('NAO_ENCONTRADO')
  })

  it('a pessoa só guarda em cliente que ela enxerga', async () => {
    expect((await preparar(deAna, { cliente_id: 'h-c1' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    const [fora] = await banco()`select id from cliente c where escritorio_id = ${ESC} and arquivado_em is null and not exists (select 1 from carteira_cliente k where k.escritorio_id = c.escritorio_id and k.cliente_id = c.id and k.usuario_id = 'u7') order by id limit 1`
    const ligar = (v: boolean) => banco()`update escritorio set carteira_ligada = ${v} where id = ${ESC}`
    await ligar(true)
    try {
      expect((await preparar('ext:dsp-u7:u7', { cliente_id: fora!.id })).status).toBe(403)
    } finally {
      await ligar(false)
    }
    expect((await preparar('ext:dsp-u7:u7', { cliente_id: fora!.id })).status).toBe(200)
  })

  it('só com a captura ligada e o termo aceito', async () => {
    const antes = captura
    try {
      for (const c of [{ ligada: false, ciencia_aceita_em: antes.ciencia_aceita_em }, { ligada: true, ciencia_aceita_em: null }]) {
        captura = c
        expect((await preparar()).status).toBe(403)
      }
    } finally {
      captura = antes
    }
  })

  it('o token não serve em nenhuma outra ferramenta, nem sem o Timesheet ligado', async () => {
    for (const nome of ['documento.obter', 'documento.listar', 'documento.obter_link', 'documento.arquivar', 'cliente.listar']) expect((await ferramenta(m.app, deAna, nome, {})).status, nome).toBe(401)
  })
})
