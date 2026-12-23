import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta } from './ajuda.ts'
import { invalidarEscritorio } from '../src/auth/cache-perfil.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { sessaoDaExtensao } from '../src/timesheet.ts'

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
  const c = await chamar('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }, sessao)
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
    const durante = new Date().toISOString()
    const pausado = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', em: durante, portal: 'px-1', metodo_deteccao: 'nenhum' }, d.token)
    expect(pausado.corpo.dados).toMatchObject({ recebidos: 0, descartados: { pausada: 1 } })
    // Pausar é direito da pessoa: não vai para a linha do tempo que a equipe lê.
    const [{ n }] = await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and ferramenta = 'extensao.pausar' and resultado = 'ok'`
    expect(n).toBe(0)

    // Retomar fecha a pausa, e o pulso guardado na fila durante ela continua recusado.
    const pausas = async () => (await banco()`select pausas from vinculo_extensao where escritorio_id = ${ESC} and usuario_id = 'u7'`)[0].pausas as { ate: string | null }[]
    await chamar('/v1/ferramentas/extensao.pausar', { versao_extensao: '1.0.0', ate: 'religar' }, d.token)
    await chamar('/v1/ferramentas/extensao.pausar', { versao_extensao: '1.0.0', ate: 'retomar' }, d.token)
    expect((await pausas()).every((p) => p.ate && Date.parse(p.ate) <= Date.now())).toBe(true)
    // Outro dispositivo, para não bater no limite de chamadas deste.
    const outro = await vincular(rafael)
    const atrasado = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', em: durante, portal: 'px-1', metodo_deteccao: 'nenhum' }, outro.token)
    expect(atrasado.corpo.dados).toMatchObject({ recebidos: 0, descartados: { pausada: 1 } })

    const renovado = await chamar('/v1/extensao/token', { renovacao: d.renovacao, versao_extensao: '1.0.0' })
    expect(renovado.status, JSON.stringify(renovado.corpo)).toBe(200)
    expect((await ferramenta(app, ana, 'extensao.revogar', { dispositivo_id: d.dispositivo_id })).status).toBe(422)
    expect((await ferramenta(app, rafael, 'extensao.revogar', { dispositivo_id: d.dispositivo_id })).status).toBe(200)
    expect((await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, renovado.corpo.dados.token)).status).toBe(401)
    expect((await chamar('/v1/extensao/token', { renovacao: d.renovacao, versao_extensao: '1.0.0' })).status).toBe(401)
  })

  it('o lote responde item a item; CNPJ alfanumérico e inscrição estadual acham o cliente', async () => {
    await banco()`insert into cliente
      select (jsonb_populate_record(null::cliente, to_jsonb(c) || ${banco().json({ id: 'c-alfa', codigo: 'ALFA', nome: 'Cliente alfanumérico', documento: '12.ABC.345/01DE-35', extras: { inscricoes_estaduais: [{ uf: 'SP', numero: '110.042.490.114' }] } })})).*
      from cliente c where c.escritorio_id = ${ESC} and c.id = 'c1'`
    const d = await vincular(rafael)
    const em = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const antes = em(5)
    const r = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', pulsos: [{ em: antes, portal: 'px-1', cnpj_detectado: '12abc34501de35', metodo_deteccao: 'url' }, { em: em(4), portal: 'px-1', inscricao_detectada: '110042490114', metodo_deteccao: 'identificacao' }, { em: antes, portal: 'px-1', metodo_deteccao: 'nenhum' }, { em: em(-60), portal: 'px-1', metodo_deteccao: 'nenhum' }] }, d.token)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados.itens).toEqual([{ indice: 0, resultado: 'aceito' }, { indice: 1, resultado: 'aceito' }, { indice: 2, resultado: 'repetido' }, { indice: 3, resultado: 'recusado', codigo: 'futuro' }])
    const linhas = await banco()`select cliente_id from atividade_pulso where dispositivo_id = ${d.dispositivo_id} order by minuto`
    expect(linhas.map((l) => l.cliente_id)).toEqual(['c-alfa', 'c-alfa'])
    // Reenviar o mesmo lote (outra chave de idempotência) não duplica: a trava é do banco.
    const outra = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', pulsos: [{ em: antes, portal: 'px-1', metodo_deteccao: 'nenhum' }] }, d.token)
    expect(outra.corpo.dados.itens).toEqual([{ indice: 0, resultado: 'repetido' }])
  })

  it('CPF não entra como inscrição; identificador de fora fica só como marca; os domínios vão um a um', async () => {
    const d = await vincular(rafael)
    const em = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const r = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', pulsos: [{ em: em(3), portal: 'px-1', inscricao_detectada: '52998224725', metodo_deteccao: 'url' }, { em: em(2), portal: 'px-1', cnpj_detectado: '11.222.333/0001-81', metodo_deteccao: 'url' }] }, d.token)
    expect(r.corpo.dados.itens, JSON.stringify(r.corpo)).toEqual([{ indice: 0, resultado: 'recusado', codigo: 'invalido' }, { indice: 1, resultado: 'aceito' }])
    const linhas = await banco()`select * from atividade_pulso where dispositivo_id = ${d.dispositivo_id}`
    expect(linhas.map((l) => [l.cliente_id, l.cliente_nao_resolvido])).toEqual([[null, true]])
    expect(JSON.stringify(linhas)).not.toMatch(/11222333|52998224725/)

    const cfg = await chamar('/v1/ferramentas/extensao.configuracao?versao_extensao=1.0.0', null, d.token, 'GET')
    const sefaz = (cfg.corpo.dados.portais as { portal: string; dominios: string[] }[]).find((p) => p.portal.startsWith('SEFAZ'))!
    expect(sefaz.dominios).toEqual(expect.arrayContaining(['portal.fazenda.sp.gov.br', '*.fazenda.mg.gov.br', '*.fazenda.pr.gov.br', '*.sef.sc.gov.br', '*.sefaz.rs.gov.br']))
    expect(sefaz.dominios.join(' ')).not.toContain('outros')
  })

  it('a renovação é limitada por token, não pelo endereço que várias extensões dividem', async () => {
    const tentar = (renovacao: string) => chamar('/v1/extensao/token', { renovacao, versao_extensao: '1.0.0' })
    const um = 'token-que-nao-existe-numero-um'
    let ultimo = 0
    for (let i = 0; i < 31; i++) ultimo = (await tentar(um)).status
    expect(ultimo).toBe(429)
    expect((await tentar('token-que-nao-existe-numero-dois')).status).toBe(401)
  })

  it('um item inválido é recusado sozinho: o resto do lote entra e a fila da extensão anda', async () => {
    const d = await vincular(rafael)
    const em = new Date(Date.now() - 60_000).toISOString()
    const r = await chamar('/v1/ferramentas/extensao.pulso', { versao_extensao: '1.0.0', pulsos: [{ em: 'ontem', portal: 'px-1', metodo_deteccao: 'url' }, { em, portal: 'px-1', metodo_deteccao: 'url', url: 'https://exemplo.gov.br/x' }, { em, portal: 'px-1', metodo_deteccao: 'nenhum' }, null] }, d.token)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toMatchObject({ recebidos: 1, descartados: { invalido: 3 } })
    expect(r.corpo.dados.itens).toEqual([{ indice: 0, resultado: 'recusado', codigo: 'invalido' }, { indice: 1, resultado: 'recusado', codigo: 'invalido' }, { indice: 2, resultado: 'aceito' }, { indice: 3, resultado: 'recusado', codigo: 'invalido' }])
  })

  it('a versão vem no cabeçalho; desvincular é idempotente e grava um evento só', async () => {
    const d = await vincular(rafael)
    const comCabecalho = (versao: string, nome: string) => app.inject({ method: 'POST', url: `/v1/ferramentas/${nome}`, payload: {}, headers: { authorization: `Bearer ${d.token}`, 'x-heild-extensao-versao': versao, 'idempotency-key': chave('ext') } })
    expect((await comCabecalho('0.0.9', 'timesheet.contexto_atual')).statusCode).toBe(409)
    expect((await comCabecalho('1.0.0', 'timesheet.contexto_atual')).statusCode).toBe(200)
    const eventos = async () => (await banco()`select count(*)::int as n from evento where ferramenta = 'extensao.revogar' and resultado_ref = ${d.dispositivo_id}`)[0].n
    const um = await comCabecalho('1.0.0', 'extensao.desvincular')
    expect(um.statusCode, um.body).toBe(200)
    expect((await comCabecalho('1.0.0', 'extensao.desvincular')).statusCode).toBe(200)
    expect(await eventos()).toBe(1)
    expect((await comCabecalho('1.0.0', 'timesheet.contexto_atual')).statusCode).toBe(401)
  })

  it('o "sair" da plataforma desliga todos os dispositivos da pessoa, só dela', async () => {
    const [a, b, outro] = [await vincular(rafael), await vincular(rafael), await vincular(ana)]
    expect((await ferramenta(app, rafael, 'extensao.revogar', {})).status).toBe(200)
    const contexto = async (t: string) => (await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, t)).status
    expect([await contexto(a.token), await contexto(b.token), await contexto(outro.token)]).toEqual([401, 401, 200])
  })

  it('duas trocas do mesmo código ao mesmo tempo: só um dispositivo nasce', async () => {
    const c = await chamar('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'edge' }, ana)
    const contar = async () => (await banco()`select count(*)::int as n from extensao_dispositivo where usuario_id = 'u3'`)[0].n as number
    const antes = await contar()
    const trocar = () => chamar('/v1/ferramentas/extensao.vincular', { codigo: c.corpo.dados.codigo, versao_extensao: '1.0.0' })
    const r = await Promise.all([trocar(), trocar()])
    expect(r.map((x) => x.status).sort()).toEqual([200, 401])
    expect(await contar()).toBe(antes + 1)
    // O termo do vínculo é o vigente, não um texto qualquer.
    expect((await chamar('/v1/ferramentas/extensao.vincular', { termo_versao: 'qualquer', navegador: 'edge' }, ana)).status).toBe(422)
  })

  it('há teto de dispositivos por pessoa: vincular além dele desliga o usado há mais tempo', async () => {
    await ferramenta(app, rafael, 'extensao.revogar', {})
    const feitos = []
    for (let i = 0; i < 6; i++) feitos.push(await vincular(rafael))
    const vivos = await banco()`select id from extensao_dispositivo where escritorio_id = ${ESC} and usuario_id = 'u7' and revogado_em is null`
    expect(vivos.map((v) => v.id).sort()).toEqual(feitos.slice(1).map((f) => f.dispositivo_id).sort())
    const [primeiro] = await banco()`select revogado_por from extensao_dispositivo where id = ${feitos[0].dispositivo_id}`
    expect(primeiro.revogado_por).toBe('teto_de_dispositivos')
  })

  it('desativar a conta desliga os dispositivos; reativar não os traz de volta', async () => {
    const d = await vincular(ana)
    await banco()`update usuario set situacao = 'desativado' where escritorio_id = ${ESC} and id = 'u3'`
    await banco()`update usuario set situacao = 'ativo' where escritorio_id = ${ESC} and id = 'u3'`
    invalidarEscritorio(ESC)
    const [linha] = await banco()`select revogado_por from extensao_dispositivo where id = ${d.dispositivo_id}`
    expect(linha.revogado_por).toBe('conta_inativa')
    expect((await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, d.token)).status).toBe(401)
    expect((await chamar('/v1/extensao/token', { renovacao: d.renovacao, versao_extensao: '1.0.0' })).status).toBe(401)
  })

  it('cliente fora da carteira não se descobre por CNPJ, sinal nem contexto', async () => {
    await banco()`update escritorio set carteira_ligada = true where id = ${ESC}`
    await banco()`delete from carteira_cliente where escritorio_id = ${ESC} and usuario_id = 'u3'`
    await banco()`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${ESC}, 'u3', 'c2')`
    invalidarEscritorio(ESC)
    try {
      const d = await vincular(ana)
      // c1 está fora da carteira de Ana: o CNPJ dele chega no pulso e nada se resolve.
      const r = await pulso(d.token)
      expect(r.corpo.dados.recebidos, JSON.stringify(r.corpo)).toBe(1)
      const [p] = await banco()`select cliente_id from atividade_pulso where dispositivo_id = ${d.dispositivo_id}`
      expect(p.cliente_id).toBeNull()
      const fora = await ferramenta(app, ana, 'atividade.pulso', { tela: 'crm', cliente_id: 'c1' })
      expect(fora.status, JSON.stringify(fora.corpo)).toBe(403)
      const inexistente = await ferramenta(app, ana, 'atividade.pulso', { tela: 'crm', cliente_id: 'c-nao-existe' })
      expect(inexistente.corpo.mensagem).toBe(fora.corpo.mensagem)
      expect((await ferramenta(app, ana, 'atividade.pulso', { tela: 'crm', cliente_id: 'c2' })).status).toBe(200)
      // O sinal antigo (de quando tinha o cliente) não devolve o nome depois de sair da carteira.
      await banco()`update atividade_pulso set cliente_id = 'c1' where escritorio_id = ${ESC} and usuario_id = 'u3' and fonte = 'plataforma'`
      const contexto = await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, d.token)
      expect(contexto.corpo.dados.cliente, JSON.stringify(contexto.corpo)).toBeNull()
    } finally {
      await banco()`update escritorio set carteira_ligada = false where id = ${ESC}`
      invalidarEscritorio(ESC)
    }
  })

  it('o token do dispositivo só chega a documento.* com a captura ligada, a ciência dada e sem pausa', async () => {
    const adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
    const d = await vincular(rafael)
    // Como a rota de outra trilha chama (BE-E2): pela função exportada.
    const tentar = async () => {
      const req = { headers: { authorization: `Bearer ${d.token}`, 'x-heild-extensao-versao': '1.0.0' } }
      try {
        const quem = await sessaoDaExtensao(sqlApi(), req as never, 'documento.registrar', async () => {
          throw new Error('não é sessão de pessoa')
        })
        return quem.s.ctx.origem
      } catch (e) {
        return `${(e as { codigo?: string }).codigo}: ${(e as Error).message}`
      }
    }
    await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: false })
    expect(await tentar()).toContain('desligada no escritório')
    await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: true })
    await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: false })
    expect(await tentar()).toContain('ciência')
    await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: true })
    await chamar('/v1/ferramentas/extensao.pausar', { versao_extensao: '1.0.0', ate: 'religar' }, d.token)
    expect(await tentar()).toContain('pausada')
    await chamar('/v1/ferramentas/extensao.pausar', { versao_extensao: '1.0.0', ate: 'retomar' }, d.token)
    expect(await tentar()).toBe('extensao')
    // E o que nasce do dispositivo sai com a origem da extensão.
    await app.inject({ method: 'POST', url: '/v1/ferramentas/extensao.desvincular', payload: {}, headers: { authorization: `Bearer ${d.token}`, 'x-heild-extensao-versao': '1.0.0', 'idempotency-key': chave('ext') } })
    const [ev] = await banco()`select origem from evento where ferramenta = 'extensao.revogar' and resultado_ref = ${d.dispositivo_id}`
    expect(ev.origem).toBe('extensao')
    // O próximo teste parte do padrão.
    await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: false })
    await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: false })
  })

  it('a captura de downloads nasce desligada; o Administrador liga e cada pessoa dá a sua ciência', async () => {
    const adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
    const d = await vincular(rafael)
    const captura = async () => (await chamar('/v1/ferramentas/extensao.configuracao?versao_extensao=1.0.0', null, d.token, 'GET')).corpo.dados.captura_downloads
    expect(await captura()).toEqual({ ligada: false, termo_versao: '1', ciencia_aceita_em: null })
    expect((await ferramenta(app, rafael, 'timesheet.configurar', { captura_downloads: true })).status).toBe(403)
    expect((await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: true })).status).toBe(200)
    expect((await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '0', aceita: true })).status).toBe(422)
    const aceite = await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: true })
    expect(aceite.status, JSON.stringify(aceite.corpo)).toBe(200)
    expect(await captura()).toMatchObject({ ligada: true, ciencia_aceita_em: expect.any(String) })
    // A extensão não aceita o termo por si, nem chama o que não é dela.
    expect((await chamar('/v1/ferramentas/extensao.captura.consentir', { termo_versao: '1', aceita: false }, d.token)).status).toBe(401)
    expect((await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: false })).status).toBe(200)
    expect((await captura()).ciencia_aceita_em).toBeNull()
  })
})

describe('busca de clientes pela extensão', () => {
  it('só com a captura valendo, dentro da carteira, por nome sem acento ou raiz do CNPJ, com teto e sem CPF', async () => {
    const adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
    const d = await vincular(rafael)
    const buscar = (busca: string, token = d.token) => chamar('/v1/ferramentas/extensao.clientes', { versao_extensao: '1.0.0', busca }, token)
    await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: false })
    expect((await buscar('padaria')).status).toBe(403)
    await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: true })
    await ferramenta(app, rafael, 'extensao.captura.consentir', { termo_versao: '1', aceita: true })
    try {
      const [c1] = await banco()`select nome, documento from cliente where escritorio_id = ${ESC} and id = 'c1'`
      await banco()`update cliente set nome = 'Padaria São João' where escritorio_id = ${ESC} and id = 'c1'`
      try {
        const porNome = await buscar('sao joao')
        expect(porNome.status, JSON.stringify(porNome.corpo)).toBe(200)
        expect(porNome.corpo.dados.linhas).toEqual([{ id: 'c1', nome: 'Padaria São João', documento: c1.documento }])
        const porRaiz = await buscar(String(c1.documento).replace(/[./\s-]/g, '').slice(0, 8))
        expect(porRaiz.corpo.dados.linhas.map((l: { id: string }) => l.id)).toContain('c1')
      } finally {
        await banco()`update cliente set nome = ${c1.nome} where escritorio_id = ${ESC} and id = 'c1'`
      }
      expect((await buscar('ab')).status).toBe(400)
      // Com a sessão da pessoa não vale: a tela tem a lista de clientes dela.
      expect((await buscar('padaria', rafael)).status).toBe(403)

      // Teto de 10 e aviso de que há mais; documento que não é CNPJ não volta.
      await banco()`insert into cliente select (jsonb_populate_record(null::cliente, to_jsonb(c) || jsonb_build_object('id', 'cb-' || g, 'codigo', 'CB' || g, 'nome', 'Zzbusca ' || lpad(g::text, 2, '0'), 'documento', '529982247' || lpad(g::text, 2, '0')))).*
        from cliente c, generate_series(1, 12) g where c.escritorio_id = ${ESC} and c.id = 'c1'`
      try {
        const muitos = await buscar('zzbusca')
        expect([muitos.corpo.dados.linhas.length, muitos.corpo.dados.tem_mais]).toEqual([10, true])
        expect([...new Set(muitos.corpo.dados.linhas.map((l: { documento: unknown }) => l.documento))]).toEqual([null])
        await banco()`update escritorio set carteira_ligada = true where id = ${ESC}`
        await banco()`delete from carteira_cliente where escritorio_id = ${ESC} and usuario_id = 'u7'`
        await banco()`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${ESC}, 'u7', 'cb-3')`
        invalidarEscritorio(ESC)
        try {
          expect((await buscar('zzbusca')).corpo.dados).toEqual({ linhas: [{ id: 'cb-3', nome: 'Zzbusca 03', documento: null }], tem_mais: false })
        } finally {
          await banco()`delete from carteira_cliente where escritorio_id = ${ESC} and usuario_id = 'u7'`
          await banco()`update escritorio set carteira_ligada = false where id = ${ESC}`
          invalidarEscritorio(ESC)
        }
      } finally {
        // Cliente não se apaga (Fundações R7): aqui é limpeza de dado de teste, sem os gatilhos.
        await banco().begin(async (tx) => {
          await tx`set local session_replication_role = replica`
          await tx`delete from cliente where escritorio_id = ${ESC} and id like 'cb-%'`
        })
      }

      // O limite é por pessoa: outro dispositivo não dá consultas novas.
      let ultimo = 0
      for (let i = 0; i < 12; i++) ultimo = (await buscar('padaria')).status
      expect(ultimo).toBe(429)
      expect((await buscar('padaria', (await vincular(rafael)).token)).status).toBe(429)

      // E há o teto do dia, guardado no banco: passada a janela do minuto, ele ainda vale.
      await banco()`update extensao_busca set minuto = now() - interval '2 minutes' where escritorio_id = ${ESC} and usuario_id = 'u7'`
      process.env.HEILD_LIMITE_CLIENTES_EXTENSAO_DIA = '1'
      try {
        const r = await buscar('padaria', (await vincular(rafael)).token)
        expect([r.status, r.corpo.mensagem]).toEqual([429, expect.stringContaining('de hoje')])
      } finally {
        delete process.env.HEILD_LIMITE_CLIENTES_EXTENSAO_DIA
      }
    } finally {
      await ferramenta(app, adm, 'timesheet.configurar', { captura_downloads: false })
    }
  })
})

describe('giro do token de renovação', () => {
  const renovar = (renovacao: string, url = '/v1/ferramentas/extensao.renovar') => chamar(url, { renovacao, versao_extensao: '1.0.0' })
  const hash = (t: string) => createHash('sha256').update(t).digest('hex')
  const linha = async (id: string) => (await banco()`select refresh_hash, refresh_anterior_hash, revogado_em, revogado_por from extensao_dispositivo where id = ${id}`)[0]
  const passaramSegundos = (id: string) => banco()`update extensao_dispositivo set girado_em = girado_em - interval '10 seconds' where id = ${id}`

  it('uso normal gira; a resposta perdida se recupera com o anterior; reuso depois do sucessor usado revoga', async () => {
    const d = await vincular(rafael)
    const um = await renovar(d.renovacao)
    expect(um.status, JSON.stringify(um.corpo)).toBe(200)
    const B = um.corpo.dados.renovacao as string
    expect(B).not.toBe(d.renovacao)
    expect((await linha(d.dispositivo_id)).refresh_hash).toBe(hash(B))

    // Logo em seguida, o mesmo anterior é renovação em paralelo: não gira nem derruba.
    const paralela = await renovar(d.renovacao)
    expect([paralela.status, paralela.corpo.codigo]).toEqual([409, 'RENOVACAO_EM_ANDAMENTO'])
    expect((await linha(d.dispositivo_id)).refresh_hash).toBe(hash(B))

    // A extensão não recebeu B: passados os segundos, renova com o anterior, e B é trocado.
    await passaramSegundos(d.dispositivo_id)
    const dois = await renovar(d.renovacao)
    expect(dois.status).toBe(200)
    const C = dois.corpo.dados.renovacao as string
    expect(await linha(d.dispositivo_id)).toMatchObject({ refresh_hash: hash(C), refresh_anterior_hash: hash(d.renovacao), revogado_em: null })

    // Primeiro uso do sucessor (pelo caminho antigo, que continua): o original morre.
    const tres = await renovar(C, '/v1/extensao/token')
    expect(tres.status).toBe(200)
    expect((await renovar(d.renovacao)).status).toBe(401)
    expect(await linha(d.dispositivo_id)).toMatchObject({ revogado_por: 'reuso_de_token' })
    const [e] = await banco()`select ator_tipo, texto from evento where ferramenta = 'extensao.revogar' and resultado_ref = ${d.dispositivo_id}`
    expect(e).toMatchObject({ ator_tipo: 'sistema' })
    // Revogado: nem o token mais novo nem o de acesso passam.
    expect((await renovar(tres.corpo.dados.renovacao)).status).toBe(401)
    expect((await chamar('/v1/ferramentas/timesheet.contexto_atual', { versao_extensao: '1.0.0' }, tres.corpo.dados.token)).status).toBe(401)
  })

  it('duas renovações ao mesmo tempo com o mesmo token deixam um só sucessor vivo', async () => {
    const d = await vincular(rafael)
    const [a, b] = await Promise.all([renovar(d.renovacao), renovar(d.renovacao)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const [venceu] = [a, b].filter((x) => x.status === 200)
    const atual = await linha(d.dispositivo_id)
    expect(atual.refresh_hash).toBe(hash(venceu.corpo.dados.renovacao))
    const mortos = await banco()`select hash from extensao_token_morto where dispositivo_id = ${d.dispositivo_id}`
    expect(mortos).toHaveLength(0)
    // O token de quem venceu continua valendo: a segunda chamada não matou o sucessor.
    expect((await renovar(venceu.corpo.dados.renovacao)).status).toBe(200)
    // Só o hash é guardado.
    const [{ n }] = await banco()`select count(*)::int as n from extensao_dispositivo where refresh_hash = ${d.renovacao}`
    expect(n).toBe(0)
  })
})

describe('sinal da plataforma', () => {
  it('o sinal da própria plataforma entra pela sessão da pessoa', async () => {
    const r = await ferramenta(app, rafael, 'atividade.pulso', { tela: 'crm', cliente_id: 'c1' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [p] = await banco()`select fonte, tela, cliente_id from atividade_pulso where escritorio_id = ${ESC} and usuario_id = 'u7' and dispositivo_id = 'web' order by em desc limit 1`
    expect(p).toMatchObject({ fonte: 'plataforma', tela: 'crm', cliente_id: 'c1' })
  })
})
