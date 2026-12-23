import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lerDocumento, type Base } from '@heild/arquivos'
import { TipoDocumentoEsquema } from '../../pacotes/arquivos/src/regras.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, pdfCom, type Mundo } from './e2-ajuda.ts'

/**
 * Dado de pessoal gruda (coordenação, 23/12/2026): folha, holerite ou sinal deles no arquivo fecham o documento
 * seja qual for o tipo dito e seja quem for que disse, até uma pessoa do DP dizer que não é.
 */
const ESC = 'esc-andrade'
const INTEGRANTE = { integrante: 'i-atendimento' }
type L = Record<string, any>
let m: Mundo
let adm: string
let dp: string
let fiscal: string
let gestora: string
let foto: Buffer
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
const lido = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado !== 'aguardando_conferencia')
let vez = 0
/** Os mesmos bytes não entram duas vezes: o PNG e o PDF aceitam sobra no fim. */
const outra = (b: Buffer) => Buffer.concat([b, Buffer.from(`\n%${++vez}`)])
async function registrar(bytes: Buffer, e: L = {}, o: { t?: string; integrante?: string; nome?: string } = {}) {
  const x = await enviar(m, o.t ?? adm, o.nome ?? (bytes[0] === 0x89 ? 'papel.png' : 'papel.pdf'), { cliente_id: 'c2', bytes: outra(bytes), integrante: o.integrante })
  const r = await ferramenta(m.app, o.t ?? adm, 'documento.registrar', { envio_id: x.envio_id, ...e }, { integrante: o.integrante })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados.documento_id as string
}
const subir = async (...a: Parameters<typeof registrar>) => lido(await registrar(...a))
const sincroniza = async (t: string) => (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).json().tabelas as Record<string, L[]>
/** Vê por alguma porta? As portas concordam, ou o teste cai. */
async function ve(t: string, id: string) {
  const ler = (nome: string, e: L) => ferramenta(m.app, t, nome, e, { chave: null })
  const portas = {
    obter: (await ler('documento.obter', { documento_id: id, texto: true })).status === 200,
    link: (await ler('documento.obter_link', { documento_id: id })).status === 200,
    listar: JSON.stringify((await ler('documento.listar', { cliente_id: 'c2', limite: 100 })).corpo).includes(id),
    sincronizar: JSON.stringify((await sincroniza(t)).documento ?? []).includes(id),
  }
  expect(new Set(Object.values(portas)).size, JSON.stringify(portas)).toBe(1)
  return portas.obter
}
const avisos = async (id?: string) => (await banco()`select * from notificacao where escritorio_id = ${ESC} and titulo = 'Documento pode ser de pessoal' ${id ? banco()`and id = ${`nt-pessoal-${id}`}` : banco()``} order by criado_em desc`) as unknown as L[]

async function conta(id: string, papel: string, setores: [string, string][]) {
  const sql = banco()
  const b = { escritorio_id: ESC, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString() }
  await sql`insert into pessoa ${sql({ ...b, id: `pe-${id}`, nome: `${id} Fictícia`, tipo: 'equipe' })}`
  await sql`insert into usuario ${sql({ ...b, id, pessoa_id: `pe-${id}`, nome: `${id} Fictícia`, papel, email_login: `${id}@exemplo.test`, situacao: 'ativo', segundo_fator: false, preferencias: sql.json({}) } as never)}`
  for (const [setor_id, modo] of setores) await sql`insert into vinculo_setor ${sql({ ...b, id: `vs-${id}-${setor_id}`, usuario_id: id, setor_id, modo, vigente_de: '2026-01-01' })}`
  return entrar(m.app, { escritorio_id: ESC, usuario_id: id })
}

const FOLHA_NO_BANCO = [['Banco X S.A.', 'Agencia 1234 Conta 12345-6', 'Extrato de Pagamentos - Folha de Pagamento 10/2026', '05/10/2026 JOAO DA SILVA 2.500,00', '05/10/2026 MARIA SOUZA 3.100,00', '05/10/2026 PEDRO LIMA 1.900,00']]
const EXTRATO = [['Banco X S.A.', 'Extrato de conta corrente', 'Agencia 1234 Conta 12345-6', 'Periodo: 01/10/2026 a 31/10/2026', '05/10/2026 DARF 100,00 D', '07/10/2026 TARIFA 5,00 D']]

beforeAll(async () => {
  m = await montarMundo()
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  dp = await conta('u-pes-dp', 'colaborador', [['dp', 'execucao']])
  fiscal = await conta('u-pes-fiscal', 'colaborador', [['fiscal', 'execucao'], ['contabil', 'execucao']])
  gestora = await conta('u-pes-gestora', 'gestor', [['fiscal', 'gestao'], ['contabil', 'gestao']])
  foto = await readFile(path.join(m.exemplos, 'holerite-foto.png'))
})
afterAll(() => m?.parar())

describe('o que o leitor acha vale contra o tipo dito', () => {
  it('o relatório da folha do banco não vira extrato de todo mundo', async () => {
    for (const [e, o] of [[{}, {}], [{ tipo: 'extrato' }, {}], [{ tipo: 'extrato' }, INTEGRANTE], [{ tipo: 'extrato' }, { t: fiscal }]] as [L, L][]) {
      const d = await subir(pdfCom(...FOLHA_NO_BANCO), e, o)
      const caso = JSON.stringify([e, Object.keys(o)])
      expect(d.tipo === 'folha' || d.extras.tipo_sugerido === 'folha', `${caso} ${d.tipo} ${JSON.stringify(d.extras)}`).toBe(true)
      expect(JSON.stringify(d.metadados), caso).not.toMatch(/JOAO|2\.500/)
      for (const t of [fiscal, gestora]) expect(await ve(t, d.id), caso).toBe(false)
      for (const t of [dp, adm]) expect(await ve(t, d.id), caso).toBe(true)
      // Os lançamentos foram lidos, e só quem pode os lê.
      expect(d.arq.leitura.extrato.lancamentos, caso).toHaveLength(3)
      expect(JSON.stringify((await ferramenta(m.app, dp, 'documento.obter', { documento_id: d.id, texto: true }, { chave: null })).corpo), caso).toContain('JOAO DA SILVA')
      const evs = await banco()`select setor_id, texto from evento where escritorio_id = ${ESC} and resultado_ref = ${d.id} and nome = 'documento.registrar_leitura'`
      expect(evs.map((x) => x.setor_id), caso).toEqual(['dp'])
    }
    const comum = await subir(pdfCom(...EXTRATO), { tipo: 'extrato' })
    expect(await ve(fiscal, comum.id)).toBe(true)
    expect(comum.metadados.texto_extraido).toContain('DARF')
  }, 120_000)

  it('o holerite registrado como qualquer outro tipo, por quem for, fecha e avisa o DP', async () => {
    const outros = TipoDocumentoEsquema.options.filter((t) => t !== 'holerite' && t !== 'folha')
    expect(outros).toEqual(expect.arrayContaining(['guia', 'extrato', 'contrato', 'outro']))
    for (const o of [INTEGRANTE, {}, { t: fiscal }] as L[]) for (const tipo of o === INTEGRANTE ? outros : ['guia', 'outro']) {
      const d = await subir(foto, { tipo }, o)
      const caso = `${tipo} ${Object.keys(o)}`
      expect(d.tipo === 'holerite' || (d.tipo === tipo && d.extras.tipo_sugerido === 'holerite' && d.extras.triar === true), `${caso} ${d.tipo} ${JSON.stringify(d.extras)}`).toBe(true)
      expect(d.metadados?.texto_extraido, caso).toBeUndefined()
      expect([await ve(fiscal, d.id), await ve(gestora, d.id), await ve(dp, d.id)], caso).toEqual([false, false, true])
      if (d.tipo === 'holerite') continue
      const [a] = await avisos(d.id)
      expect(a!.destinatario_ids, caso).toContain('u-pes-dp')
      expect(a!.destinatario_ids, caso).not.toContain('u-pes-fiscal')
      expect(JSON.stringify(a), caso).not.toContain('papel')
    }
  }, 240_000)

  it('o cliente sem a área de folha também não vê, e o arquivo com nome de holerite nasce fechado', async () => {
    const guias = (await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Gil Fictício', email: 'gil.pes@exemplo.test', papel: 'financeiro', areas: ['guias'] })).token
    const d = await subir(foto, { tipo: 'guia', pasta: 'Entregáveis' })
    expect((await ferramenta(m.app, guias, 'documento.obter', { documento_id: d.id }, { chave: null })).status).toBe(404)
    const id = await registrar(foto, { tipo: 'guia' }, { ...INTEGRANTE, nome: 'holerite joao 10-2026.png' })
    // Antes ou depois da leitura, dá no mesmo.
    expect((await doc(id)).extras.tipo_sugerido).toBe('holerite')
    expect(await ve(fiscal, id)).toBe(false)
    await lido(id)
    const evs = await banco()`select setor_id from evento where escritorio_id = ${ESC} and texto like '%holerite joao 10-2026%'`
    expect(evs.every((x) => x.setor_id === 'dp')).toBe(true)
  })
})

it('holerite dito guia não sai por link: nem o link novo, nem o que já existia', async () => {
  const { token } = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Sol Fictícia', email: 'sol.pes@exemplo.test', papel: 'socio' })
  const guia = await subir(await readFile(path.join(m.exemplos, 'das-10-2026.pdf')), { tipo: 'guia', pasta: 'Entregáveis' })
  const compartilhar = (documento_id: string) => ferramenta(m.app, token, 'documento.compartilhar', { documento_ids: [documento_id], destinatario_nome: 'Banco Fictício' })
  const l = await compartilhar(guia.id)
  expect(l.status, JSON.stringify(l.corpo)).toBe(200)
  const abrir = async () => (await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: String(l.corpo.dados.url).split('#')[1] } })).body
  expect(await abrir()).toContain(guia.nome_arquivo)
  await ferramenta(m.app, adm, 'documento.classificar', { documento_id: guia.id, tipo: 'holerite' }, INTEGRANTE)
  expect(await abrir()).not.toContain(guia.nome_arquivo)
  // Quem tem a área de folha vê o documento, mas não o manda para fora.
  expect((await ferramenta(m.app, token, 'documento.obter', { documento_id: guia.id }, { chave: null })).status).toBe(200)
  expect((await compartilhar(guia.id)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'Holerite não se compartilha por link.' })
})

describe('só o DP diz que não é', () => {
  it('quem não é do DP não tira a suspeita; o DP tira, e a leitura do mesmo arquivo não a põe de volta', async () => {
    const d = await subir(foto, { tipo: 'guia' })
    const classificar = (t: string, tipo: string, o: L = {}) => ferramenta(m.app, t, 'documento.classificar', { documento_id: d.id, tipo }, o)
    for (const t of [fiscal, gestora]) expect((await classificar(t, 'guia')).corpo.codigo).toBe('NAO_ENCONTRADO')
    // Integrante, nem dizendo o tipo que já está.
    for (const tipo of ['guia', 'outro', 'recibo']) {
      await classificar(adm, tipo, INTEGRANTE)
      expect((await doc(d.id)).extras.tipo_sugerido, tipo).toBe('holerite')
    }
    expect(await ve(fiscal, d.id)).toBe(false)
    // O DP não precisa ser do Fiscal para dizer que a guia é guia; para mudar para o tipo de outro setor, precisa.
    expect((await classificar(dp, 'contrato')).status).toBe(403)
    const r = await classificar(dp, 'guia')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect((await doc(d.id)).extras).toMatchObject({ tipo_sugerido: null, triar: false, nao_e_pessoal: 'u-pes-dp' })
    expect(await ve(fiscal, d.id)).toBe(true)
    const reler = async () => {
      await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${d.id}`
      await lerDocumento({ ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base, { escritorio_id: ESC, documento_id: d.id })
    }
    await reler()
    expect((await doc(d.id)).arq.leitura).toMatchObject({ pessoal: 'holerite' })
    expect(await ve(fiscal, d.id)).toBe(true)
    // Uma suspeita nova fecha de novo.
    expect((await classificar(adm, 'holerite', INTEGRANTE)).status).toBe(200)
    await reler()
    expect(await ve(fiscal, d.id)).toBe(false)
  })

  it('confirmar o cliente não tira a suspeita, e com o tipo pede o DP; a versão nova a herda', async () => {
    const d = await subir(foto, { tipo: 'guia' })
    await banco()`update documento_arquivo set conferencia = 'cliente_desconhecido', dono_confirmado = false where escritorio_id = ${ESC} and id = ${d.id}`
    expect((await ferramenta(m.app, dp, 'documento.confirmar_origem', { documento_id: d.id, cliente_id: 'c2' })).status).toBe(200)
    expect((await doc(d.id)).extras.tipo_sugerido).toBe('holerite')
    const x = await enviar(m, dp, 'das-10-2026.pdf', { cliente_id: 'c2' })
    const nova = await ferramenta(m.app, dp, 'documento.registrar', { envio_id: x.envio_id, versao_de: d.id })
    expect(nova.status, JSON.stringify(nova.corpo)).toBe(200)
    const v = await lido(nova.corpo.dados.documento_id)
    expect(v).toMatchObject({ versao: 2, tipo: 'guia', extras: { tipo_sugerido: 'holerite' }, arq: { leitura: { pessoal: null } } })
    expect(await ve(fiscal, v.id)).toBe(false)
  })

  it('o trecho e o valor lidos saem de onde os integrantes leem quando alguém diz, ou sugere, que é de pessoal', async () => {
    for (const quem of [undefined, INTEGRANTE]) {
      const d = await subir(await readFile(path.join(m.exemplos, 'das-10-2026.pdf')), { tipo: 'guia' })
      const lidos = async () => (await banco()`select metadados from documento where escritorio_id = ${ESC} and id = ${d.id}`)[0]!.metadados
      expect(await lidos()).toMatchObject({ valor_centavos: 123456, texto_extraido: expect.any(String) })
      expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: d.id, tipo: 'holerite' }, quem)).status).toBe(200)
      for (const campo of ['valor_centavos', 'texto_extraido']) expect(await lidos(), quem ? 'sugestão' : 'pessoa').not.toHaveProperty(campo)
    }
  })

  it('a sugestão de folha ou de holerite, de integrante, esconde na hora e avisa o DP uma vez', async () => {
    for (const tipo of ['folha', 'holerite']) {
      const d = await subir(pdfCom(...EXTRATO), { tipo: 'extrato' })
      expect(await ve(fiscal, d.id), tipo).toBe(true)
      const antes = (await avisos()).length
      for (let i = 0; i < 2; i++) expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: d.id, tipo }, INTEGRANTE)).status, tipo).toBe(200)
      expect(await ve(fiscal, d.id), tipo).toBe(false)
      const depois = await avisos()
      expect(depois, tipo).toHaveLength(antes + 1)
      expect(depois[0]!.destinatario_ids, tipo).toContain('u-pes-dp')
      expect(depois[0]!.destinatario_ids, tipo).not.toContain('u-pes-gestora')
      expect(depois[0]!.corpo, tipo).not.toContain('papel')
      // Pela porta genérica, uma pessoa de fora do DP também não a tira.
      expect((await operacao(m.app, fiscal, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [d.id, { extras: {} }] })).status, tipo).toBeGreaterThanOrEqual(400)
      expect(await ve(fiscal, d.id), tipo).toBe(false)
    }
  })
})

describe('o cartão de envio ao cliente', () => {
  const resumo = async (cartao_id: string) => String((await banco()`select resumo_humano from cartao_aprovacao where escritorio_id = ${ESC} and id = ${cartao_id}`)[0]!.resumo_humano)
  const pedir = async (documento_id: string) => {
    const r = await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id, avisar_por_email: false }, INTEGRANTE)
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    return r.corpo.cartao_id as string
  }

  it('diz o arquivo, o tipo dito, o que o leitor achou e o cliente', async () => {
    const [c] = await banco()`select nome from cliente where escritorio_id = ${ESC} and id = 'c2'`
    const guia = await subir(await readFile(path.join(m.exemplos, 'das-10-2026.pdf')), { tipo: 'guia', pasta: 'Interno', nome_arquivo: 'das de outubro.pdf' })
    expect(await resumo(await pedir(guia.id))).toMatch(new RegExp(`“das de outubro\\.pdf”, registrado como guia, o leitor achou guia; cliente ${c!.nome}`))
    const trocado = await subir(pdfCom(...EXTRATO), { tipo: 'contrato', pasta: 'Interno' })
    expect(await resumo(await pedir(trocado.id))).toMatch(/registrado como contrato, o leitor achou extrato;/)
    // O cartão é da carteira toda: o de pessoal diz que é, sem o nome do arquivo.
    const h = await subir(foto, { tipo: 'guia', pasta: 'Interno', nome_arquivo: 'joao da silva.png' })
    const texto = await resumo(await pedir(h.id))
    expect(texto).toMatch(/um documento de pessoal, registrado como guia, o leitor achou holerite;/)
    expect(texto).not.toContain('joao')
  })

  it('se a leitura muda o que se sabe do documento depois do pedido, o cartão antigo não vale', async () => {
    const id = await registrar(foto, { tipo: 'guia', pasta: 'Interno' })
    await lido(id)
    // De volta ao instante antes da leitura.
    await banco()`update documento set extras = extras - 'tipo_sugerido' - 'triar' where escritorio_id = ${ESC} and id = ${id}`
    await banco()`update documento_arquivo set leitura_estado = 'pendente', leitura = null where escritorio_id = ${ESC} and id = ${id}`
    const cartao_id = await pedir(id)
    expect(await resumo(cartao_id)).toContain('o leitor ainda não leu')
    await lerDocumento({ ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base, { escritorio_id: ESC, documento_id: id })
    const r = await ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
    expect(r.corpo.codigo, JSON.stringify(r.corpo)).toBe('VERSAO_DESATUALIZADA')
    expect(await resumo(r.corpo.detalhes.cartao_novo)).toContain('o leitor achou holerite')
    expect((await doc(id)).visivel_ao_cliente).toBe(false)
  })
})

it('o alerta da conta do BPO é nota interna: não vai ao cliente', async () => {
  const [c] = await banco()`select cliente_id from bpo_conta where escritorio_id = ${ESC} order by id limit 1`
  await banco()`update bpo_conta set alerta = 'desconfio do fornecedor' where escritorio_id = ${ESC} and cliente_id = ${c!.cliente_id}`
  const { token } = await convidarEAceitar(m, adm, { cliente_id: String(c!.cliente_id), nome: 'Bia Fictícia', email: 'bia.pes@exemplo.test', papel: 'socio', servico: 'bpo_financeiro' })
  const contas = (await sincroniza(token)).bpo_conta!
  expect(contas.length).toBeGreaterThan(0)
  for (const x of contas) expect(x).toHaveProperty('valor')
  expect(JSON.stringify(contas)).not.toMatch(/alerta|desconfio/)
})
