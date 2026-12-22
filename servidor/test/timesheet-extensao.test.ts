import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta } from './ajuda.ts'

/**
 * A entrada da extensão (EXTENSAO.md; 05, 3): código de 60 s que vale uma vez, token de
 * dispositivo que só chama o que é dele, pulso sem conteúdo nem URL, descarte do que o plano
 * manda descartar, pausa, revogação e versão mínima.
 */

const ESC = 'esc-andrade'
const app = api()
let rafael: string
let ana: string

beforeAll(async () => {
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
})
afterAll(() => app.close())

const chamar = async (url: string, payload: unknown, token?: string, metodo: 'POST' | 'GET' = 'POST') => {
  const r = await app.inject({ method: metodo, url, ...(metodo === 'POST' ? { payload: payload as object } : {}), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'idempotency-key': chave('ext') } })
  return { status: r.statusCode, corpo: r.json() as Record<string, any> }
}

/** Gera o código com a sessão da pessoa e troca pelos tokens, como a extensão faz. */
async function vincular(sessao: string) {
  const c = await chamar('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-12', navegador: 'chrome' }, sessao)
  expect(c.status, JSON.stringify(c.corpo)).toBe(200)
  const t = await chamar('/v1/ferramentas/extensao.vincular', { codigo: c.corpo.dados.codigo, versao_extensao: '1.0.0', nome: 'Notebook' })
  expect(t.status, JSON.stringify(t.corpo)).toBe(200)
  return { codigo: c.corpo.dados.codigo as string, ...(t.corpo.dados as { dispositivo_id: string; token: string; renovacao: string; usuario_id: string }) }
}

const pulso = (token: string, extra: Record<string, unknown> = {}) => chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', em: new Date().toISOString(), portal: 'px-1', cnpj_detectado: '12.345.678/0001-90', metodo_deteccao: 'url', ...extra }, token)

describe('vínculo e pulso', () => {
  it('o código vale uma vez; o pulso guarda só portal, cliente e método, do dono do token', async () => {
    const d = await vincular(rafael)
    expect(d.usuario_id).toBe('u7')
    const reuso = await chamar('/v1/ferramentas/extensao.vincular', { codigo: d.codigo, versao_extensao: '1.0.0' })
    expect(reuso.status).toBe(401)

    const antigo = new Date(Date.now() - 30 * 3600_000).toISOString()
    const agora = new Date().toISOString()
    const r = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', pulsos: [{ em: agora, portal: 'px-1', cnpj_detectado: '12.345.678/0001-90', metodo_deteccao: 'url' }, { em: agora, portal: 'site-qualquer.com', metodo_deteccao: 'nenhum' }, { em: antigo, portal: 'px-1', metodo_deteccao: 'nenhum' }] }, d.token)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toMatchObject({ recebidos: 1, descartados: { portal_fora_da_lista: 1, antigo: 1 } })
    const linhas = await banco()`select * from atividade_pulso where escritorio_id = ${ESC} and dispositivo_id = ${d.dispositivo_id}`
    expect(linhas).toHaveLength(1)
    expect(linhas[0]).toMatchObject({ usuario_id: 'u7', fonte: 'extensao', cliente_id: 'c1', metodo: 'url' })
    expect(JSON.stringify(linhas[0])).not.toContain('12345678')

    // Não há campo para URL, título nem conteúdo: o esquema é fechado.
    const comUrl = await pulso(d.token, { url: 'https://exemplo.gov.br/x' })
    expect(comUrl.status).toBe(400)
    // Dois pulsos por minuto por dispositivo.
    expect((await pulso(d.token)).status).toBe(429)
  })

  it('o token do dispositivo só chama o que é dele, e o pulso é sempre do dono', async () => {
    const d = await vincular(ana)
    const sinc = await app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${d.token}` } })
    expect(sinc.statusCode).toBe(401)
    expect((await chamar('/v1/ferramentas/timesheet.lancar', { cliente_id: 'c1', cronometro: true }, d.token)).status).toBe(401)
    expect((await chamar('/v1/ferramentas/timesheet.relatorio.cobertura', { de: '2026-12-01', ate: '2026-12-02' }, d.token)).status).toBe(401)
    expect((await pulso(d.token, { usuario_id: 'u7' })).status).toBe(403)
    const contexto = await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, d.token)
    expect(contexto.status, JSON.stringify(contexto.corpo)).toBe(200)
    const cfg = await chamar('/v1/ferramentas/extensao.configuracao?versao_extensao=1.0.0', null, d.token, 'GET')
    expect(cfg.status, JSON.stringify(cfg.corpo)).toBe(200)
    expect(cfg.corpo.dados.portais.map((p: { id: string }) => p.id)).toContain('px-1')
    expect(cfg.corpo.dados.hash).toMatch(/^[0-9a-f]{16}$/)
  })

  it('versão abaixo da mínima pede atualização; pausa descarta; revogado não passa', async () => {
    const d = await vincular(rafael)
    const velha = await pulso(d.token, { versao_extensao: '0.0.9' })
    expect(velha.status).toBe(409)
    expect(velha.corpo.codigo).toBe('VERSAO_DESATUALIZADA')

    const pausa = await chamar('/v1/ferramentas/extensao.pausar', { versao_extensao: '1.0.0', ate: '30min' }, d.token)
    expect(pausa.status, JSON.stringify(pausa.corpo)).toBe(200)
    const pausado = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', em: new Date().toISOString(), portal: 'px-1', metodo_deteccao: 'nenhum' }, d.token)
    expect(pausado.corpo.dados).toMatchObject({ recebidos: 0, descartados: { pausada: 1 } })
    // Pausar é direito da pessoa: não vai para a linha do tempo que a equipe lê.
    const [{ n }] = await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and ferramenta = 'extensao.pausar' and resultado = 'ok'`
    expect(n).toBe(0)

    const renovado = await chamar('/v1/extensao/token', { renovacao: d.renovacao, versao_extensao: '1.0.0' })
    expect(renovado.status, JSON.stringify(renovado.corpo)).toBe(200)
    expect((await ferramenta(app, ana, 'extensao.revogar', { dispositivo_id: d.dispositivo_id })).status).toBe(422)
    expect((await ferramenta(app, rafael, 'extensao.revogar', { dispositivo_id: d.dispositivo_id })).status).toBe(200)
    expect((await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, renovado.corpo.dados.token)).status).toBe(401)
    expect((await chamar('/v1/extensao/token', { renovacao: d.renovacao, versao_extensao: '1.0.0' })).status).toBe(401)
  })

  it('o sinal da própria plataforma entra pela sessão da pessoa', async () => {
    const r = await ferramenta(app, rafael, 'atividade.pulso', { tela: 'crm', cliente_id: 'c1' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [p] = await banco()`select fonte, tela, cliente_id from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u7' and dispositivo_id = 'web' order by em desc limit 1`
    expect(p).toMatchObject({ fonte: 'plataforma', tela: 'crm', cliente_id: 'c1' })
  })
})
