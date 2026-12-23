import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { avisarLeiturasParadas, LeitorForaDoAr, LeituraFalhou, lerDocumento, type Base } from '@heild/arquivos'
import { marcaDaLinha } from '../src/executor/sincronizar.ts'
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

const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
const conferido = (id: string) => esperar(() => doc(id), (d) => d.arq.estado !== 'aguardando_conferencia')
const terminou = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente')
async function registrar(nome: string, e: L = {}, o: { t?: string } = {}) {
  const bytes = Buffer.concat([await readFile(path.join(m.exemplos, nome)), Buffer.from(`\n%${++vez}`)])
  const t = o.t ?? adm
  const x = await enviar(m, t, nome, { ...(o.t ? {} : { cliente_id: 'c2' }), bytes })
  const r = await ferramenta(m.app, t, 'documento.registrar', { envio_id: x.envio_id, nome_arquivo: `arquivo-${vez}.${nome.split('.').pop()}`, competencia: '2026-10', ...e })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  const id = r.corpo.dados.documento_id as string
  await conferido(id)
  return id
}
const ler = (t: string, nome: string, e: L, o: L = {}) => ferramenta(m.app, t, nome, e, { chave: null, ...o })
/** Por onde a pessoa do cliente chega ao documento. Todas dizem o mesmo, ou o teste cai. */
async function ve(t: string, id: string) {
  const s = await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })
  const portas = {
    obter: (await ler(t, 'documento.obter', { documento_id: id })).status === 200,
    link: (await ler(t, 'documento.obter_link', { documento_id: id })).status === 200,
    listar: JSON.stringify((await ler(t, 'documento.listar_no_app', { limite: 100 })).corpo).includes(id),
    sincronizar: JSON.stringify(s.json().tabelas.documento ?? []).includes(id),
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

beforeAll(async () => {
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

it('formato que o leitor não lê segue o tipo dito', async () => {
  const id = await registrar('das-10-2026.pdf', { tipo: 'guia', pasta: 'Entregáveis' })
  await terminou(id)
  await banco()`update documento set mime = 'application/zip', extras = extras || '{"leitura":"pendente"}' where escritorio_id = ${ESC} and id = ${id}`
  await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${id}`
  expect(await ve(socio.token, id)).toBe(false)
  await lerDocumento(base, { escritorio_id: ESC, documento_id: id })
  expect((await doc(id)).extras.leitura).toBe('sem_leitor')
  expect(await ve(socio.token, id)).toBe(true)
})
