import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { avisarLeiturasParadas, LeitorForaDoAr, LeituraFalhou, lerDocumento, type Base } from '@heild/arquivos'
import { marcaDaLinha } from '../src/executor/sincronizar.ts'
import { LIMITES } from '../src/limites.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, type Mundo } from './e2-ajuda.ts'

/**
 * A janela entre registrar e o leitor terminar (coordenação, 23/12/2026): até lá o documento não aparece ao
 * cliente, não sai por link nem por envio, e integrante não abre o conteúdo. Leitor parado avisa a gestão.
 */
const ESC = 'esc-andrade'
const INTEGRANTE = { integrante: 'i-atendimento' }
type L = Record<string, any>
let m: Mundo
let base: Base
let adm: string
let socio: { token: string; login_id: string }
let socia: { token: string; login_id: string }
/** O que o leitor faz agora: lê, espera ser solto, está fora do ar ou não consegue. */
let modo: 'le' | 'segura' | 'fora' | 'falha' = 'le'
let vez = 0
let fiscal: string

const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
const conferido = (id: string) => esperar(() => doc(id), (d) => d.arq.estado !== 'aguardando_conferencia')
const terminou = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente')
/** Uma planilha que o leitor não abre: basta o começo de um ZIP. */
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200)])
async function registrar(nome: string, e: L = {}, o: { t?: string; o?: { integrante?: string } } = {}) {
  const bytes = Buffer.concat([/\.(xlsx|docx)$/.test(nome) ? ZIP : await readFile(path.join(m.exemplos, nome)), Buffer.from(`\n%${++vez}`)])
  const t = o.t ?? adm
  const x = await enviar(m, t, nome, { ...(o.t ? {} : { cliente_id: 'c2' }), bytes, integrante: o.o?.integrante })
  const r = await ferramenta(m.app, t, 'documento.registrar', { envio_id: x.envio_id, nome_arquivo: `arquivo-${vez}.${nome.split('.').pop()}`, competencia: '2026-10', ...e }, o.o)
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  const id = r.corpo.dados.documento_id as string
  await conferido(id)
  return id
}
const ler = (t: string, nome: string, e: L, o: L = {}) => ferramenta(m.app, t, nome, e, { chave: null, ...o })
/** Por onde a pessoa do cliente chega ao documento. Todas dizem o mesmo, ou o teste cai. */
async function ve(t: string, id: string) {
  const s = await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })
  expect(s.statusCode, s.body.slice(0, 300)).toBe(200)
  const portas = {
    obter: (await ler(t, 'documento.obter', { documento_id: id })).status === 200,
    link: (await ler(t, 'documento.obter_link', { documento_id: id })).status === 200,
    listar: (await ler(t, 'documento.listar_no_app', { limite: 100 })).corpo.dados.documentos.some((d: L) => d.id === id),
    sincronizar: (s.json().tabelas.documento ?? []).some((d: L) => d.id === id),
    ciencia: (await ferramenta(m.app, t, 'documento.assinar_ciencia', { documento_id: id })).status === 200,
  }
  expect(new Set(Object.values(portas)).size, JSON.stringify(portas)).toBe(1)
  return portas.obter
}
const abrir = async (url: string) => (await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: url.split('#')[1] } })).body
const soltar = async (id: string) => {
  modo = 'le'
  return terminou(id)
}

async function contaFiscal() {
  const sql = banco()
  const b = { escritorio_id: ESC, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString() }
  await sql`insert into pessoa ${sql({ ...b, id: 'pe-jan-fiscal', nome: 'Ana Fictícia', tipo: 'equipe' })}`
  await sql`insert into usuario ${sql({ ...b, id: 'u-jan-fiscal', pessoa_id: 'pe-jan-fiscal', nome: 'Ana Fictícia', papel: 'gestor', email_login: 'ana.jan@exemplo.test', situacao: 'ativo', segundo_fator: false, preferencias: sql.json({}) } as never)}`
  await sql`insert into vinculo_setor ${sql({ ...b, id: 'vs-jan-fiscal', usuario_id: 'u-jan-fiscal', setor_id: 'fiscal', modo: 'gestao', vigente_de: '2026-01-01' })}`
  fiscal = await entrar(m.app, { escritorio_id: ESC, usuario_id: 'u-jan-fiscal' })
}

beforeAll(async () => {
  // Aqui se confere quem vê o quê, porta por porta: são mais chamadas por minuto do que um cliente faz (o limite se testa em `portas`).
  LIMITES.cliente.porMinuto = 2000
  m = await montarMundo({
    leitor: (deVerdade) => ({
      ler: async (p) => {
        while (modo === 'segura') await new Promise((r) => setTimeout(r, 50))
        if (modo === 'fora') throw new LeitorForaDoAr('sem resposta')
        if (modo === 'falha') throw new LeituraFalhou('O arquivo está protegido por senha.')
        return deVerdade.ler(p)
      },
    }),
  })
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  await contaFiscal()
  socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Rui Fictício', email: 'rui.jan@exemplo.test', papel: 'socio' })
  socia = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Eva Fictícia', email: 'eva.jan@exemplo.test', papel: 'socio' })
})
beforeEach(() => void (modo = 'le'))
afterAll(async () => {
  modo = 'le'
  await m?.parar()
})

it('antes de lido, a guia não aparece, não sai, e o integrante não a abre; lida, segue o tipo', async () => {
  modo = 'segura'
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  expect(await ve(socio.token, id)).toBe(false)
  // A equipe vê pelo tipo dito, com a marca.
  expect((await ler(adm, 'documento.obter', { documento_id: id })).corpo.dados).toMatchObject({ tipo: 'guia', leitura: 'pendente', nao_lido: true })
  expect((await ler(adm, 'documento.obter_link', { documento_id: id })).status).toBe(200)
  expect((await ler(adm, 'documento.listar', { cliente_id: 'c2', limite: 100 })).corpo.dados.documentos.find((d: L) => d.id === id)).toMatchObject({ nao_lido: true })
  // Nenhuma escolha da equipe passa na frente da leitura.
  expect((await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id })).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'O documento ainda não foi lido. Tente em instantes.' })
  // O pedido do integrante vira cartão, e aprovar antes da leitura não envia: o cartão continua esperando.
  const { cartao_id } = (await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id }, INTEGRANTE)).corpo
  const aprovar = () => ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
  expect((await aprovar()).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'O documento ainda não foi lido. Tente em instantes.' })
  expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel: true, motivo: 'mostrar já' })).corpo.dados).toMatchObject({ nao_lido: true })
  expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'guia' })).status).toBe(200)
  for (const leitura of ['lida', 'conferida', null]) expect((await operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, { extras: { leitura } }] })).status, String(leitura)).toBeGreaterThanOrEqual(400)
  // Sem a chave, a tela não apaga a marca.
  await operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, { extras: {} }] })
  expect((await doc(id)).extras.leitura).toBe('pendente')
  expect(await ve(socio.token, id)).toBe(false)
  expect((await ler(adm, 'documento.obter_link', { documento_id: id }, INTEGRANTE)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'O documento ainda não foi lido. Tente em instantes.' })
  expect(JSON.stringify((await ler(adm, 'documento.obter', { documento_id: id, texto: true }, INTEGRANTE)).corpo)).not.toContain('SIMPLES')

  expect((await soltar(id)).extras.leitura).toBe('lida')
  expect(await ve(socio.token, id)).toBe(true)
  expect((await ler(adm, 'documento.obter', { documento_id: id })).corpo.dados.nao_lido).toBe(false)
  expect((await ler(adm, 'documento.obter_link', { documento_id: id }, INTEGRANTE)).status).toBe(200)
  // O cartão de antes da leitura cai, e o novo já diz o que o leitor achou.
  const { cartao_novo } = (await aprovar()).corpo.detalhes
  expect((await banco()`select resumo_humano from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_novo}`).map((c) => JSON.stringify(c))[0]).toContain('o leitor achou guia')
  expect((await ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id: cartao_novo, decisao: 'aprovado' })).status).toBe(200)
})

it('o holerite dito guia, com nome neutro, nunca apareceu a quem não tem a folha', async () => {
  const financeiro = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Lia Fictícia', email: 'lia.jan@exemplo.test', papel: 'financeiro' })
  modo = 'segura'
  const id = await registrar('holerite-foto.png', { tipo: 'guia', pasta: 'Entregáveis' })
  expect(await ve(financeiro.token, id)).toBe(false)
  await soltar(id)
  expect((await doc(id)).extras).toMatchObject({ leitura: 'lida', tipo_sugerido: 'holerite' })
  expect(await ve(financeiro.token, id)).toBe(false)
})

it('o holerite que uma pessoa da equipe registrou como guia, sem pasta, não sai por login nenhum do cliente', async () => {
  const login = (nome: string, email: string, o: L) => convidarEAceitar(m, adm, { cliente_id: 'c2', nome, email, ...o } as never)
  const soGuias = await login('Bia Fictícia', 'bia.jan@exemplo.test', { papel: 'financeiro', areas: ['guias'] })
  const financeiro = await login('Leo Fictício', 'leo.jan@exemplo.test', { papel: 'financeiro' })
  const compartilhar = (t: string, id: string) => ferramenta(m.app, t, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })
  modo = 'segura'
  const id = await registrar('holerite-foto.png', { tipo: 'guia' })
  for (const [quem, l] of Object.entries({ soGuias, financeiro, socio })) {
    expect(await ve(l.token, id), quem).toBe(false)
    expect((await compartilhar(l.token, id)).status, quem).toBeGreaterThanOrEqual(400)
  }
  await soltar(id)
  // Lido, vira suspeita: o DP é avisado, e o valor (o que a pessoa ganha) não vai para onde os integrantes leem.
  const d = await doc(id)
  expect(d.extras).toMatchObject({ leitura: 'lida', tipo_sugerido: 'holerite' })
  expect(d.arq.leitura.campos.valor_centavos).toBeGreaterThan(0)
  expect(d.metadados).not.toHaveProperty('valor_centavos')
  expect(d.metadados).not.toHaveProperty('texto_extraido')
  expect(await banco()`select 1 from notificacao where escritorio_id = ${ESC} and id = ${`nt-pessoal-${id}`}`).toHaveLength(1)
  for (const [quem, l] of Object.entries({ soGuias, financeiro })) {
    expect(await ve(l.token, id), quem).toBe(false)
    expect((await compartilhar(l.token, id)).status, quem).toBeGreaterThanOrEqual(400)
  }
})

it('o cartão de integrante aprovado antes da leitura não mostra o holerite, nem depois', async () => {
  const soGuias = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Noa Fictícia', email: 'noa.jan@exemplo.test', papel: 'financeiro', areas: ['guias'] } as never)
  modo = 'segura'
  const id = await registrar('holerite-foto.png', { tipo: 'guia', pasta: 'Entregáveis' }, { o: INTEGRANTE })
  const { cartao_id } = (await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id }, INTEGRANTE)).corpo
  expect(cartao_id).toBeTruthy()
  const aprovar = () => ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
  expect((await aprovar()).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  expect(await ve(soGuias.token, id)).toBe(false)
  await soltar(id)
  await aprovar()
  expect(await ve(soGuias.token, id)).toBe(false)
})

it('o que o cliente envia só quem enviou vê até a leitura, e nem ele manda por link', async () => {
  modo = 'segura'
  const id = await registrar('holerite-foto.png', {}, { t: socio.token })
  expect(await ve(socia.token, id)).toBe(false)
  expect((await ler(socio.token, 'documento.obter', { documento_id: id })).status).toBe(200)
  expect((await ferramenta(m.app, socio.token, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'O documento ainda não foi lido. Tente em instantes.' })
  await soltar(id)
  expect(await ve(socia.token, id)).toBe(true)
})

it('o link e o zip do mês deixam de fora o que voltou para a fila de leitura', async () => {
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  await terminou(id)
  const { nome_arquivo } = await doc(id)
  const l = await ferramenta(m.app, socio.token, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })
  expect(await abrir(l.corpo.dados.url)).toContain(nome_arquivo)
  const zip = async () => Number((await esperar(() => ler(socio.token, 'documento.baixar_mes', { competencia: '2026-10' }), (x) => x.status !== 202)).corpo.dados?.documentos ?? 0)
  const antes = await zip()
  await banco()`update documento set extras = extras || '{"leitura":"pendente"}' where escritorio_id = ${ESC} and id = ${id}`
  expect(await abrir(l.corpo.dados.url)).not.toContain(nome_arquivo)
  expect(await zip()).toBe(antes - 1)
})

it('o aparelho do cliente recebe o documento quando a leitura termina e o perde se ele volta para a fila', async () => {
  const sinc = async (desde: number) => (await m.app.inject({ method: 'GET', url: `/v1/sincronizar?desde=${desde}`, headers: { authorization: `Bearer ${socio.token}` } })).json()
  modo = 'segura'
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel: true, motivo: 'guia do mês' })
  const antes = await sinc(0)
  expect(JSON.stringify(antes.tabelas)).not.toContain(id)
  await soltar(id)
  const chegou = await sinc(antes.versao)
  expect(chegou.tabelas.documento.map((d: L) => d.id)).toContain(id)
  await banco()`update documento set extras = extras || '{"leitura":"pendente"}' where escritorio_id = ${ESC} and id = ${id}`
  const saiu = await sinc(chegou.versao)
  expect(JSON.stringify(saiu.tabelas)).not.toContain(id)
  expect(saiu.removidas).toContainEqual({ tabela: 'documento', marca: marcaDaLinha('documento', id), versao: expect.any(Number) })
})

it('o que o leitor não consegue ler espera uma pessoa dizer o tipo; integrante não vale', async () => {
  modo = 'falha'
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  const d = await terminou(id)
  expect(d.extras).toMatchObject({ leitura: 'falhou', triar: true })
  expect(await ve(socio.token, id)).toBe(false)
  expect((await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  expect((await ler(adm, 'documento.obter_link', { documento_id: id }, INTEGRANTE)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'guia' }, INTEGRANTE)
  expect(await ve(socio.token, id)).toBe(false)
  expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'guia' })).status).toBe(200)
  expect((await doc(id)).extras).toMatchObject({ leitura: 'conferida', triar: false })
  expect(await ve(socio.token, id)).toBe(true)
})

it('com o leitor fora do ar continua fechado, nem uma pessoa abre, e a gestão é avisada uma vez', async () => {
  modo = 'fora'
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  // Passa das tentativas: o leitor continua fora, e o documento continua sem leitura.
  await banco()`update documento_arquivo set leitura_adiada = 11, leitura_ciclo_em = now() where escritorio_id = ${ESC} and id = ${id}`
  await lerDocumento({ ...base, leitor: { ler: async () => Promise.reject(new LeitorForaDoAr('sem resposta')) } }, { escritorio_id: ESC, documento_id: id })
  const d = await terminou(id)
  expect(d.arq).toMatchObject({ leitura_estado: 'falhou', leitura: { indisponivel: true } })
  expect(d.extras.leitura).toBe('pendente')
  await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'guia' })
  expect(await ve(socio.token, id)).toBe(false)

  const avisos = async () => (await banco()`select * from notificacao where escritorio_id = ${ESC} and id like 'nt-leitura-%' order by criado_em`) as unknown as L[]
  const agora = Date.now()
  await avisarLeiturasParadas(base, new Date(agora))
  expect(await avisos()).toHaveLength(0) // ainda não faz dez minutos
  await banco()`update documento_arquivo set criado_em = now() - interval '11 minutes' where escritorio_id = ${ESC} and id = ${id}`
  await avisarLeiturasParadas(base, new Date(agora))
  await avisarLeiturasParadas(base, new Date(agora + 5 * 60_000))
  const [a, ...resto] = await avisos()
  expect(resto).toHaveLength(0)
  expect(a).toMatchObject({ titulo: 'A leitura de documentos está parada', destinatario_tipo: 'usuario' })
  expect(a!.corpo).toContain('1 documento espera a leitura')
  const papeis = (await banco()`select distinct papel from usuario where escritorio_id = ${ESC} and id = any(${a!.destinatario_ids})`).map((x) => x.papel)
  expect(papeis.every((p) => ['administrador', 'gestor'].includes(p))).toBe(true)
  await avisarLeiturasParadas(base, new Date(agora + 4 * 3_600_000))
  expect(await avisos()).toHaveLength(2)

  // O que veio da pasta do escritório só avisa se a fila não anda.
  await banco()`delete from notificacao where escritorio_id = ${ESC} and id like 'nt-leitura-%'`
  await banco()`update documento set origem = 'nuvem_escritorio' where escritorio_id = ${ESC} and id = ${id}`
  await banco()`update documento_arquivo set lida_em = now() where escritorio_id = ${ESC} and leitura_estado = 'lida'`
  await avisarLeiturasParadas(base, new Date(agora))
  expect(await avisos()).toHaveLength(0)
  await banco()`update documento_arquivo set lida_em = now() - interval '1 hour' where escritorio_id = ${ESC} and leitura_estado = 'lida'`
  await avisarLeiturasParadas(base, new Date(agora))
  expect(await avisos()).toHaveLength(1)
})

it('planilha não é lida: vale o tipo que uma pessoa da equipe disse; de integrante, automação ou cliente, espera uma', async () => {
  const leitura = async (id: string) => (await terminou(id)).extras.leitura
  // A pessoa abriu o arquivo e respondeu pelo tipo.
  const dito = await registrar('guia.xlsx', { tipo: 'guia', pasta: 'Entregáveis' })
  expect(await leitura(dito)).toBe('sem_leitor')
  expect(await ve(socio.token, dito)).toBe(true)
  // Sem dizer o tipo, ninguém respondeu.
  const calado = await registrar('guia.xlsx', { pasta: 'Entregáveis' })
  expect(await leitura(calado)).toBe('a_confirmar')
  expect(await ve(socio.token, calado)).toBe(false)
  // O integrante dizer "guia" não basta, nem mostrar depois.
  const dele = await registrar('guia.xlsx', { tipo: 'guia', pasta: 'Entregáveis' }, { o: INTEGRANTE })
  expect((await terminou(dele)).extras).toMatchObject({ leitura: 'a_confirmar', triar: true })
  await ferramenta(m.app, adm, 'documento.classificar', { documento_id: dele, tipo: 'guia' }, INTEGRANTE)
  expect(await ve(socio.token, dele)).toBe(false)
  expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: dele, tipo: 'guia' })).status).toBe(200)
  expect((await doc(dele)).extras).toMatchObject({ leitura: 'conferida', triar: false })
  await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: dele, visivel: true, motivo: 'mostrar' })
  expect(await ve(socio.token, dele)).toBe(true)
  // Mostrar ao cliente, ou enviar, também é responder: a pessoa abriu e decidiu. Esconder não é.
  for (const [f, e] of [['documento.forcar_visibilidade', { visivel: true, motivo: 'mostrar já' }], ['documento.enviar_cliente', { avisar_por_email: false }]] as const) {
    const id = await registrar('guia.xlsx', { tipo: 'guia', pasta: 'Entregáveis' }, { o: INTEGRANTE })
    await terminou(id)
    await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel: false, motivo: 'esconder' })
    expect((await doc(id)).extras.leitura, f).toBe('a_confirmar')
    // Pelo integrante, nem com o cartão aprovado.
    const { cartao_id } = (await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id }, INTEGRANTE)).corpo
    expect((await ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })).corpo.codigo, f).toBe('REGRA_DE_NEGOCIO')
    expect((await ferramenta(m.app, adm, f, { documento_id: id, ...e })).status, f).toBe(200)
    // Mostrar não diz o tipo: a triagem continua, e o acesso parcial espera (`e2-tipo`).
    expect((await doc(id)).extras, f).toMatchObject({ leitura: 'conferida', triar: true })
    expect((await doc(id)).extras.tipo_confirmado ?? null, f).toBeNull()
    expect(await ve(socio.token, id), f).toBe(true)
  }
  // A do cliente aparece a quem enviou; aos outros logins, depois de alguém da equipe olhar.
  const doCliente = await registrar('guia.xlsx', {}, { t: socio.token })
  expect(await leitura(doCliente)).toBe('a_confirmar')
  expect(await ve(socia.token, doCliente)).toBe(false)
  expect((await ler(socio.token, 'documento.obter', { documento_id: doCliente })).status).toBe(200)
})

it('planilha com nome de pessoal é de pessoal, diga quem disser', async () => {
  for (const nome of ['planilha_salarios_10.xlsx', 'DARF e folha 10-2026.xlsx', 'pro-labore socios.docx']) {
    const id = await registrar('guia.xlsx', { tipo: 'guia', pasta: 'Entregáveis', nome_arquivo: nome })
    await terminou(id)
    expect((await doc(id)).extras.tipo_sugerido, nome).toMatch(/^(folha|holerite)$/)
    expect((await ler(fiscal, 'documento.obter', { documento_id: id })).status, nome).toBe(404)
    expect((await ferramenta(m.app, adm, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })).status, nome).toBeGreaterThanOrEqual(400)
  }
})

/** Uma guia lida e à vista, e a versão nova dela com o leitor segurado. */
async function comVersaoNova(e: L = {}, nome = 'das-10-2026.pdf') {
  modo = 'le'
  const v1 = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  await terminou(v1)
  modo = 'segura'
  return { v1, v2: await registrar(nome, { versao_de: v1, ...e }) }
}
const lado = async (v1: string, v2: string) => [await ve(socio.token, v1), await ve(socio.token, v2)]

it('a versão anterior fica à vista até a nova ser lida, e só então troca', async () => {
  const { v1, v2 } = await comVersaoNova()
  expect(await lado(v1, v2)).toEqual([true, false])
  // A equipe vê as duas, e sabe que há uma versão nova ainda não lida.
  const lista = (await ler(adm, 'documento.listar', { cliente_id: 'c2', limite: 100 })).corpo.dados.documentos as L[]
  expect(lista.find((d) => d.id === v1)).toMatchObject({ versao_nova: v2, nao_lido: false })
  expect(lista.find((d) => d.id === v2)).toMatchObject({ versao_nova: null, nao_lido: true, versao: 2 })
  // Quem manda agora é a nova: na anterior nada muda, e a fila de versões não se abre em duas.
  const outra = await enviar(m, adm, 'das-10-2026.pdf', { cliente_id: 'c2', bytes: Buffer.concat([await readFile(path.join(m.exemplos, 'das-10-2026.pdf')), Buffer.from('\n%outra')]) })
  for (const [f, a] of [['documento.forcar_visibilidade', { documento_id: v1, visivel: false, motivo: 'esconder' }], ['documento.classificar', { documento_id: v1, tipo: 'contrato' }], ['documento.arquivar', { documento_id: v1, motivo: 'arquivar' }], ['documento.registrar', { envio_id: outra.envio_id, versao_de: v1 }]] as [string, L][]) {
    expect((await ferramenta(m.app, adm, f, a)).corpo.mensagem, f).toContain('versão nova esperando a leitura')
  }
  await soltar(v2)
  expect(await lado(v1, v2)).toEqual([false, true])
  expect((await doc(v1)).extras).toMatchObject({ substituido_por: v2 })
  expect((await doc(v1)).extras.versao_nova).toBeUndefined()
  expect((await doc(v1)).arquivado_em).not.toBeNull()
})

it('versão nova que o leitor não consegue ler espera uma pessoa, com a anterior à vista', async () => {
  const { v1, v2 } = await comVersaoNova()
  modo = 'falha'
  await terminou(v2)
  expect(await lado(v1, v2)).toEqual([true, false])
  expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: v2, tipo: 'guia' })).status).toBe(200)
  expect(await lado(v1, v2)).toEqual([false, true])
})

it('versão nova com sinal de pessoal não toma o lugar da guia até o DP dizer o que é', async () => {
  const { v1, v2 } = await comVersaoNova({}, 'holerite-foto.png')
  const d = await soltar(v2)
  expect(d).toMatchObject({ tipo: 'guia', extras: { leitura: 'lida', tipo_sugerido: 'holerite', triar: true } })
  expect((await doc(v1)).arquivado_em).toBeNull()
  expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: v2, tipo: 'guia' })).status).toBe(200)
  expect((await doc(v1)).arquivado_em).not.toBeNull()
  expect(await lado(v1, v2)).toEqual([false, true])
})

it('esconder a versão nova esconde o documento; arquivá-la devolve o lugar à anterior', async () => {
  const a = await comVersaoNova()
  expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: a.v2, visivel: false, motivo: 'não é para ele' })).status).toBe(200)
  expect(await lado(a.v1, a.v2)).toEqual([false, false])
  const b = await comVersaoNova()
  expect((await ferramenta(m.app, adm, 'documento.arquivar', { documento_id: b.v2, motivo: 'veio errado' })).status).toBe(200)
  expect(await lado(b.v1, b.v2)).toEqual([true, false])
  expect((await doc(b.v1)).extras.versao_nova).toBeUndefined()
  expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: b.v1, visivel: false, motivo: 'agora sim' })).status).toBe(200)
})

it('a terceira versão, lida, tira as duas de antes', async () => {
  const { v1, v2 } = await comVersaoNova()
  const v3 = await registrar('das-10-2026.pdf', { versao_de: v2 })
  expect([...(await lado(v1, v2)), await ve(socio.token, v3)]).toEqual([true, false, false])
  await soltar(v3)
  await terminou(v2)
  expect([...(await lado(v1, v2)), await ve(socio.token, v3)]).toEqual([false, false, true])
  for (const id of [v1, v2]) expect((await doc(id)).arquivado_em, id).not.toBeNull()
})
