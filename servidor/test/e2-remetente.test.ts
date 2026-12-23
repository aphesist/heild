import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { varrer, type Base } from '@heild/arquivos'
import { comEscritorio, contextoDePessoa } from '@heild/processos'
import { banco } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, sha, type Mundo } from './e2-ajuda.ts'

/** O anexo de um e-mail sem remetente confirmado não volta ao cliente como arquivo solto (remetente.ts). */
const ESC = 'esc-andrade'
let m: Mundo
let base: Base
let adm: string
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
const conferido = (id: string) => esperar(() => doc(id), (d) => d.arq.estado !== 'aguardando_conferencia')
const obter = async (t: string, id: string) => (await ferramenta(m.app, t, 'documento.obter', { documento_id: id }, { chave: null })).corpo.dados
const trilha = async (id: string) => (await banco()`select nome, texto, argumentos_resumo from evento where escritorio_id = ${ESC} and resultado_ref = ${id} order by criado_em, id`) as unknown as { nome: string; texto: string; argumentos_resumo: Record<string, any> }[]
const csv = () => Buffer.from(`data;historico;valor\n01/10/2026;${randomUUID()};-10,00\n`)
const RECUSA = { codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('remetente não confirmado') }
const AVISO = (conversa_id: string) => ({ codigo: 'IGUAL_A_EMAIL_NAO_CONFIRMADO', conversa_id, mensagem: expect.any(String) })

/** Um e-mail na conversa, com o anexo guardado como a BE-E6 guarda: sem cliente, ligado à mensagem. */
async function email(bytes: Uint8Array, confirmado = false) {
  const id = randomUUID()
  await banco()`insert into conversa (escritorio_id, id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, ${`cv-${id}`}, 'gestao_atendimento', 'nova', 'email', now())`
  await banco()`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo, extras) values (${ESC}, ${`ms-${id}`}, ${`cv-${id}`}, 'entrada', 'email', 'pessoa', 'segue', ${banco().json(confirmado ? {} : { remetente_nao_confirmado: true })})`
  await banco()`insert into documento (escritorio_id, id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, mensagem_id)
    values (${ESC}, ${`dc-${id}`}, 'outro', 'anexo.csv', 'text/csv', ${bytes.length}, ${sha(bytes)}, 'email', 'pessoa', 'crm:teste', 'anexo.csv', ${`ms-${id}`})`
  return { conversa_id: `cv-${id}`, mensagem_id: `ms-${id}`, documento_id: `dc-${id}`, // Como a ferramenta do CRM: a marca é a que o gatilho dele pede.
    confirmar: () => banco().begin(async (tx) => {
      await tx`select set_config('heild.mensagem_do_crm', ${`ms-${id}`}, true)`
      await tx`update mensagem set extras = extras || '{"remetente_confirmado": {"por": "teste"}}' where escritorio_id = ${ESC} and id = ${`ms-${id}`}`
    }) }
}
const preparar = (bytes: Uint8Array, o: { integrante?: string; sha256?: string; cliente_id?: string | null } = {}) =>
  ferramenta(m.app, adm, 'documento.preparar_envio', { nome_arquivo: 'x.csv', tipo_conteudo: 'text/csv', tamanho_bytes: bytes.length, ...(o.cliente_id === null ? {} : { cliente_id: o.cliente_id ?? 'c2' }), ...(o.sha256 ? { sha256: o.sha256 } : {}) }, { chave: null, integrante: o.integrante })
const por = async (r: { corpo: any }, bytes: Uint8Array) => {
  const { 'content-length': _n, ...cabecalhos } = r.corpo.dados.cabecalhos
  void _n
  expect((await fetch(r.corpo.dados.url, { method: 'PUT', headers: cabecalhos, body: bytes as BodyInit })).status).toBe(200)
  return r.corpo.dados.envio_id as string
}
const registrar = (envio_id: string, e: Record<string, unknown> = {}, integrante?: string) => ferramenta(m.app, adm, 'documento.registrar', { envio_id, ...e }, { integrante })

beforeAll(async () => {
  // O gatilho da BE-E6 (20261222130000_e6_crm.sql), com o mesmo comportamento. Com ela no `backend`, este trecho sai.
  await banco().unsafe(`
    create or replace function public.documento_de_remetente_provado() returns trigger language plpgsql security definer set search_path = '' as $$
    declare soltou boolean := tg_op = 'UPDATE' and new.mensagem_id is distinct from old.mensagem_id;
    begin
      if tg_op = 'UPDATE' and not soltou and new.cliente_id is not distinct from old.cliente_id then return new; end if;
      if exists (select 1 from public.mensagem m where m.escritorio_id = new.escritorio_id
        and ((new.cliente_id is not null and m.id = new.mensagem_id) or (soltou and m.id = old.mensagem_id))
        and m.extras ? 'remetente_nao_confirmado' and not m.extras ? 'remetente_confirmado') then
        raise exception 'o remetente do e-mail não foi confirmado' using errcode = 'restrict_violation';
      end if;
      return new;
    end $$;
    create or replace trigger remetente_provado before insert or update of cliente_id, mensagem_id on public.documento for each row execute function public.documento_de_remetente_provado();`)
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
})
afterAll(() => m?.parar())

describe('integrante e automação', () => {
  it('com o hash declarado, a recusa vem antes de o arquivo subir', async () => {
    const bytes = csv()
    await email(bytes)
    const r = await preparar(bytes, { integrante: 'i-atendimento', sha256: sha(bytes) })
    expect(r.status, JSON.stringify(r.corpo)).toBeGreaterThanOrEqual(400)
    expect(r.corpo).toMatchObject(RECUSA)
  })

  it('sem declarar, a conferência acha pelos bytes: recusado, sem hash e sem aparecer ao cliente', async () => {
    const bytes = csv()
    const e = await email(bytes)
    const envio = await por(await preparar(bytes, { integrante: 'i-atendimento' }), bytes)
    const r = await registrar(envio, {}, 'i-atendimento')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const d = await conferido(r.corpo.dados.documento_id)
    expect(d).toMatchObject({ hash_sha256: 'recusado', visivel_ao_cliente: false, arq: { estado: 'recusado', gravacao: 'nao_pedida', motivo_recusa: RECUSA.mensagem } })
    expect(d.arquivado_em).not.toBeNull()
    expect((await trilha(d.id)).at(-1)).toMatchObject({ nome: 'documento.recusado', argumentos_resumo: { igual_a_email_nao_confirmado: { conversa_id: e.conversa_id, mensagem_id: e.mensagem_id } } })
  })

  it('pedir a URL pelo MCP e registrar pela tela não passa por pessoa', async () => {
    const bytes = csv()
    await email(bytes)
    const id = JSON.parse(Buffer.from(adm.split('.')[1]!, 'base64url').toString()).sub as string
    const ctx = await comEscritorio(m.worker.sql, ESC, (tx) => contextoDePessoa(tx, ESC, id, 'mcp'))
    const p = await m.api.registro.chamar(ctx, 'documento.preparar_envio', { nome_arquivo: 'x.csv', tipo_conteudo: 'text/csv', tamanho_bytes: bytes.length, cliente_id: 'c2' })
    const envio = await por({ corpo: p }, bytes)
    const d = await conferido((await registrar(envio)).corpo.dados.documento_id)
    expect(d.arq.estado).toBe('recusado')
  })

  it('não põe no cliente o que uma pessoa enviou sem cliente; a pessoa põe', async () => {
    const bytes = csv()
    await email(bytes)
    const envio = await por(await preparar(bytes, { cliente_id: null }), bytes)
    const { documento_id } = (await registrar(envio)).corpo.dados
    expect((await conferido(documento_id)).arq.estado).toBe('disponivel')
    const i = await ferramenta(m.app, adm, 'documento.mover', { documento_id, cliente_id: 'c2' }, { integrante: 'i-atendimento' })
    expect(i.corpo).toMatchObject(RECUSA)
    expect((await doc(documento_id)).cliente_id).toBeNull()
    expect((await ferramenta(m.app, adm, 'documento.mover', { documento_id, cliente_id: 'c2' })).status).toBe(200)
    expect((await doc(documento_id)).cliente_id).toBe('c2')
  })
})

describe('pessoa', () => {
  it('é avisada em cada resposta, fica na trilha, e o aviso some quando o remetente é confirmado', async () => {
    const bytes = csv()
    const e = await email(bytes)
    const p = await preparar(bytes, { sha256: sha(bytes) })
    expect(p.corpo.dados.aviso).toEqual(AVISO(e.conversa_id))
    const r = await registrar(await por(p, bytes))
    expect(r.corpo.dados.aviso).toEqual(AVISO(e.conversa_id))
    const d = await conferido(r.corpo.dados.documento_id)
    expect(d).toMatchObject({ cliente_id: 'c2', hash_sha256: sha(bytes), arq: { estado: 'disponivel' } })
    expect((await obter(adm, d.id)).aviso).toEqual(AVISO(e.conversa_id))
    const t = await trilha(d.id)
    for (const nome of ['documento.registrar', 'documento.conferido']) expect(t.find((x) => x.nome === nome)?.texto, nome).toContain(`igual ao anexo do e-mail não confirmado da conversa ${e.conversa_id}`)
    await e.confirmar()
    expect((await obter(adm, d.id)).aviso).toBeUndefined()
    expect((await preparar(bytes, { sha256: sha(bytes) })).corpo.dados.aviso).toBeUndefined()
    expect((await preparar(bytes, { sha256: sha(bytes), integrante: 'i-atendimento' })).status).toBe(200)
  })

  it('o cliente manda pelo app: entra, a equipe vê o aviso e ele não', async () => {
    const socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Remo Fictício', email: 'remo.rem@exemplo.test', papel: 'socio' })
    const bytes = csv()
    const e = await email(bytes)
    const x = await enviar(m, socio.token, 'extrato.csv', { bytes })
    const r = await ferramenta(m.app, socio.token, 'documento.registrar', { envio_id: x.envio_id })
    const d = await conferido(r.corpo.dados.documento_id)
    expect(d.arq.estado).toBe('disponivel')
    expect((await obter(adm, d.id)).aviso).toEqual(AVISO(e.conversa_id))
    const dele = await obter(socio.token, d.id)
    const sinc = (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${socio.token}` } })).body
    for (const v of [JSON.stringify(r.corpo), JSON.stringify(dele), sinc]) expect(v).not.toMatch(new RegExp(`${e.conversa_id}|NAO_CONFIRMADO|não confirmado`))
  })

  it('anexo de e-mail com remetente provado não muda nada, nem para integrante', async () => {
    const bytes = csv()
    await email(bytes, true)
    const p = await preparar(bytes, { sha256: sha(bytes), integrante: 'i-atendimento' })
    expect(p.corpo.dados.aviso).toBeUndefined()
    const r = await registrar(await por(p, bytes), {}, 'i-atendimento')
    expect((await conferido(r.corpo.dados.documento_id)).arq.estado).toBe('disponivel')
  })
})

describe('o gatilho e os outros caminhos', () => {
  it('a versão nova de um anexo continua sendo daquele e-mail', async () => {
    const e = await email(csv())
    const bytes = csv()
    const r = await registrar(await por(await preparar(bytes, { cliente_id: null }), bytes), { versao_de: e.documento_id })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const d = await conferido(r.corpo.dados.documento_id)
    expect(d).toMatchObject({ versao: 2, mensagem_id: e.mensagem_id, cliente_id: null })
  })

  it('na varredura, a recusa de um documento não derruba a página; confirmado, ele entra', async () => {
    const raiz_id = await ligarPasta()
    const passar = () => varrer(base, { escritorio_id: ESC, raiz_id })
    const donos = async () => Object.fromEntries((await banco()`select d.nome_arquivo, d.cliente_id, a.conferencia from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and a.caminho_origem like 'Em lote/%'`).map((d) => [d.nome_arquivo, [d.cliente_id, d.conferencia]]))
    const fora = [null, 'cliente_desconhecido']
    await naPasta('Em lote', { 'a.csv': csv(), 'b.csv': csv(), 'c.csv': csv() })
    await passar()
    expect(await donos()).toEqual({ 'a.csv': fora, 'b.csv': fora, 'c.csv': fora })
    const e = await email(csv())
    await banco()`update documento set mensagem_id = ${e.mensagem_id} where escritorio_id = ${ESC} and nome_arquivo = 'b.csv' and backend_id = ${`arq:${raiz_id}`}`
    expect((await ferramenta(m.app, adm, 'raiox.decidir', { raiz_id, pasta: 'Em lote', cliente_id: 'c2' })).status).toBe(200)
    await passar()
    expect(await donos()).toEqual({ 'a.csv': ['c2', null], 'b.csv': fora, 'c.csv': ['c2', null] })
    await e.confirmar()
    await passar()
    expect((await donos())['b.csv']).toEqual(['c2', null])
  })

  it('o arquivo que já está na pasta do escritório não é recusado, mas a equipe é avisada', async () => {
    const raiz_id = await ligarPasta()
    const bytes = csv()
    const e = await email(bytes)
    await naPasta('Igual', { 'igual.csv': bytes })
    expect((await ferramenta(m.app, adm, 'raiox.decidir', { raiz_id, pasta: 'Igual', cliente_id: 'c2' })).status).toBe(200)
    await varrer(base, { escritorio_id: ESC, raiz_id })
    const d = await esperar(async () => (await banco()`select id, hash_sha256 from documento where escritorio_id = ${ESC} and nome_arquivo = 'igual.csv'`)[0], (x) => x?.hash_sha256 === sha(bytes), 20_000)
    expect((await obter(adm, d!.id)).aviso).toEqual(AVISO(e.conversa_id))
    expect((await trilha(d!.id)).map((x) => x.texto).join()).toContain(e.conversa_id)
  })
})

async function ligarPasta(): Promise<string> {
  const [ja] = await banco()`select id from raiz_armazenamento where escritorio_id = ${ESC} and localizacao = 'Contabilidade'`
  if (ja) return String(ja.id)
  await mkdir(path.join(m.pasta, ESC, 'Contabilidade'), { recursive: true })
  const r = await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: 'Contabilidade' }] })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados.raizes[0]
}
async function naPasta(pasta: string, arquivos: Record<string, Uint8Array>) {
  const p = path.join(m.pasta, ESC, 'Contabilidade', pasta)
  await mkdir(p, { recursive: true })
  for (const [n, b] of Object.entries(arquivos)) await writeFile(path.join(p, n), b)
}
