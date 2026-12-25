import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buscarOrigem, lerDocumento, regrasDeCors, varrer, type Base } from '@heild/arquivos'
import { LIMITES } from '../src/limites.ts'
import { banco, chave, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, papelDe, pdfCom, sha, type Mundo } from './e2-ajuda.ts'

/**
 * O acesso parcial do cliente (só guias, só financeiro, qualquer um sem a área de folha) vê o documento cujo tipo
 * foi confirmado: o leitor o reconheceu no arquivo, ou uma pessoa da equipe o disse depois da leitura. O papel que
 * ninguém reconheceu pode ser de pessoal, e só aparece a quem pode ver folha (coordenação, 23/12/2026).
 */
const ESC = 'esc-andrade'
const INTEGRANTE = { integrante: 'i-atendimento' }
const ORIGEM = `chrome-extension://${'e'.repeat(32)}`
type L = Record<string, any>
let m: Mundo
let base: Base
let adm: string
let raiz_id: string
let mes: string
let doDispositivo: string
let portal: string
const logins = {} as Record<'guias' | 'financeiro' | 'folha' | 'socio' | 'enviou', string>
const PARCIAIS = ['guias', 'financeiro'] as const
const CHEIOS = ['folha', 'socio'] as const

const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado !== 'aguardando_conferencia')
const certo = (r: { status: number; corpo: L }) => {
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados as L
}
const equipe = async (nome: string, e: L, o: L = {}) => certo(await ferramenta(m.app, adm, nome, e, o))
/** As portas por onde a pessoa do cliente chega ao documento. Todas dizem o mesmo, ou o teste cai. */
async function ve(t: string, id: string) {
  const ler = (nome: string, e: L) => ferramenta(m.app, t, nome, e, { chave: null })
  const s = await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })
  const portas = {
    obter: (await ler('documento.obter', { documento_id: id })).status === 200,
    link: (await ler('documento.obter_link', { documento_id: id })).status === 200,
    listar: (await ler('documento.listar_no_app', { limite: 100 })).corpo.dados.documentos.some((d: L) => d.id === id),
    sincronizar: (s.json().tabelas.documento ?? []).some((d: L) => d.id === id),
    ciencia: (await ferramenta(m.app, t, 'documento.assinar_ciencia', { documento_id: id })).status === 200,
  }
  expect(new Set(Object.values(portas)).size, JSON.stringify(portas)).toBe(1)
  return portas.obter
}
const quemVe = async (id: string) => {
  const r: string[] = []
  for (const [n, t] of Object.entries(logins)) if (await ve(t, id)) r.push(n)
  return r
}

let vez = 0
/**
 * Os três papéis que a revisão achou abertos, com o texto dela (o leitor passou a pô-los em dúvida); o comprovante de um
 * salário, que o leitor ainda não reconhece; e um comunicado de que ele nunca dirá nada.
 */
const PAPEIS: [string, () => Buffer][] = [
  ['lote 0511.csv', () => Buffer.from(`Favorecido;Chave;Valor\nMirtes Quaresma;390.533.447-05;1688,00\nJeova Dantas Lira;111.444.777-35;2011,45\nAdriana Cota Viana;529.982.247-25;${1733 + ++vez},20\n`)],
  ['liquidos.pdf', () => pdfCom(['MERCADINHO SOL NASCENTE LTDA', 'Liquidos a pagar - competencia 10/2026', 'Adriana Cota Viana 1.733,20', 'Jeova Dantas Lira 2.011,45', 'Mirtes Quaresma 1.688,00', 'Total 5.432,65', `Ref ${++vez}`])],
  ['guia reajuste.pdf', () => pdfCom(['Reajuste do dissidio 2026 - 5,2% a partir de maio', 'Nome Atual Novo Diferenca', 'Ivonete Prado 1.900,00 1.998,80 98,80', 'Josias Tome 1.600,00 1.683,20 83,20', `Ref ${++vez}`])],
  ['aviso.pdf', () => pdfCom(['Comunicado', 'Segue o combinado na reuniao de ontem.', `Ref ${++vez}`])],
  ['comprovante.pdf', () => pdfCom(['Comprovante de transferencia Pix', 'Valor R$ 1.688,00', '05/11/2026 09:12', 'Para Mirtes Quaresma CPF ***.533.447-**', 'De MERCADINHO SOL NASCENTE LTDA', 'Descricao: salario outubro', `Ref ${++vez}`])],
]

async function enviado(nome: string, bytes: Buffer | undefined, e: L = {}, o: { t?: string; integrante?: string } = {}) {
  const x = await enviar(m, o.t ?? adm, nome, { ...(o.t ? {} : { cliente_id: 'c2' }), bytes, integrante: o.integrante })
  return (await pronto(certo(await ferramenta(m.app, o.t ?? adm, 'documento.registrar', { envio_id: x.envio_id, ...e }, { integrante: o.integrante })).documento_id)).id as string
}
async function capturado(nome: string, bytes: Buffer) {
  const daExtensao = async (f: string, payload: object) => certo(await m.app.inject({ method: 'POST', url: `/v1/ferramentas/${f}`, payload, headers: { authorization: `Bearer ${doDispositivo}`, 'idempotency-key': chave('tip'), 'x-heild-extensao-versao': '1.0.0' } }).then((r) => ({ status: r.statusCode, corpo: r.json() as L })))
  const { envio_id, url, cabecalhos } = await daExtensao('documento.preparar_envio', { cliente_id: 'c2', nome_arquivo: nome, tipo_conteudo: nome.endsWith('csv') ? 'text/csv' : 'application/pdf', tamanho_bytes: bytes.length, sha256: sha(bytes) })
  const { 'content-length': _n, ...h } = cabecalhos
  void _n
  expect((await fetch(url, { method: 'PUT', body: bytes as BodyInit, headers: { ...h, origin: ORIGEM } })).status).toBe(200)
  return (await pronto((await daExtensao('documento.registrar', { envio_id, tipo: 'guia', origem_portal: portal, identificacao: { como: 'portal', cnpj: '12.345.678/0001-95' } })).documento_id)).id as string
}
const mudo = () => ({ ...base, boss: { send: async () => null, insert: async () => null } }) as unknown as Base
const daPasta = async (nome: string) => (await banco()`select id from documento where escritorio_id = ${ESC} and nome_arquivo = ${nome} and arquivado_em is null order by versao desc`)[0]!.id as string
async function varrido(nome: string, bytes: Buffer) {
  await writeFile(path.join(mes, nome), bytes)
  await varrer(mudo(), { escritorio_id: ESC, raiz_id })
  const id = await daPasta(nome)
  if ((await doc(id)).arq.leitura_estado !== 'pendente') return id
  await lerDocumento(base, { escritorio_id: ESC, documento_id: id })
  return (await pronto(id)).id as string
}

beforeAll(async () => {
  LIMITES.equipe.porMinuto = LIMITES.cliente.porMinuto = 1_000_000
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  await m.objetos.objetos.definirCors(regrasDeCors({ HEILD_ORIGENS_EXTENSAO: ORIGEM } as NodeJS.ProcessEnv))
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  for (const [n, areas] of Object.entries({ guias: ['guias'], financeiro: ['documentos', 'guias', 'financeiro'], folha: ['folha'], socio: undefined, enviou: ['documentos', 'guias', 'societario'] })) {
    logins[n as 'guias'] = (await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: `Login ${n}`, email: `${n}.tipo@exemplo.test`, papel: areas ? 'financeiro' : 'socio', ...(areas ? { areas } : {}) })).token
  }
  // A pasta do cliente, já confirmada por uma pessoa.
  mes = path.join(m.pasta, ESC, 'Tipo', 'Cliente dois', '2026', '2026-10', 'Entregáveis')
  await mkdir(mes, { recursive: true })
  await writeFile(path.join(mes, 'primeiro.csv'), 'a;b\n1;2\n')
  raiz_id = (await equipe('armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: 'Tipo' }] })).raizes[0]
  await esperar(async () => (await banco()`select varrida_em from raiz_armazenamento where escritorio_id = ${ESC} and id = ${raiz_id}`)[0], (x) => Boolean(x?.varrida_em))
  await equipe('raiox.decidir', { raiz_id, pasta: 'Cliente dois', cliente_id: 'c2' })
  await esperar(async () => doc(await daPasta('primeiro.csv')), (d) => d.cliente_id === 'c2' && d.arq.dono_confirmado)
  // A extensão de uma pessoa da equipe.
  portal = String((await banco()`select id from portal_extensao where escritorio_id = ${ESC} and situacao = 'ativo' order by id limit 1`)[0]!.id)
  await equipe('timesheet.configurar', { captura_downloads: true })
  const pessoa = await entrar(m.app, { escritorio_id: ESC, usuario_id: 'u1' })
  const { codigo } = certo(await ferramenta(m.app, pessoa, 'extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' }))
  doDispositivo = (await m.app.inject({ method: 'POST', url: '/v1/ferramentas/extensao.vincular', payload: { codigo, versao_extensao: '1.0.0', nome: 'dsp-tipo' } })).json().dados.token
  certo(await ferramenta(m.app, pessoa, 'extensao.captura.consentir', { termo_versao: '1', aceita: true }))
})
afterAll(() => m?.parar())

describe('o papel que o leitor não reconhece, por cada porta de entrada', () => {
  const triar = async (id: string) => expect((await equipe('documento.obter', { documento_id: id }, { chave: null })), id).toMatchObject({ triar: true, tipo_a_confirmar: true })

  it('achado na pasta já confirmada: vê o sócio e quem cuida da folha, e mais ninguém', async () => {
    for (const [nome, papel] of PAPEIS) {
      const id = await varrido(nome, papel())
      expect((await doc(id)).visivel_ao_cliente, nome).toBe(true)
      expect(await quemVe(id), nome).toEqual(CHEIOS)
      await triar(id)
    }
  })

  it('enviado pelo app: vê também quem enviou, e os outros logins não', async () => {
    for (const [nome, papel] of PAPEIS) for (const e of [{}, { tipo: 'guia' }]) {
      const id = await enviado(nome, papel(), e, { t: logins.enviou })
      expect(await quemVe(id), `${nome} ${JSON.stringify(e)}`).toEqual([...CHEIOS, 'enviou'])
      await triar(id)
      // Quem enviou não o passa adiante por link até o escritório dizer o que é.
      expect((await ferramenta(m.app, logins.enviou, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })).corpo, nome).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO' })
    }
  })

  it('enviado pelo app com nome de pessoal e outro tipo dito: entra, fechado, e o DP é avisado', async () => {
    const avisos = async () => (await banco()`select count(*)::int as n from notificacao where escritorio_id = ${ESC} and titulo = 'Documento pode ser de pessoal'`)[0]!.n as number
    for (const nome of ['holerite maria.pdf', 'FGTS joao rescisao.pdf']) {
      const antes = await avisos()
      const id = await enviado(nome, PAPEIS[3]![1](), { tipo: 'guia' }, { t: logins.enviou })
      expect(await quemVe(id), nome).toEqual([...CHEIOS, 'enviou'])
      expect(await avisos(), nome).toBe(antes + 1)
    }
  })

  it('registrado por uma pessoa da equipe, com o tipo dito antes da leitura ou sem ele', async () => {
    for (const [nome, papel] of PAPEIS) for (const e of [{}, { tipo: 'guia' }]) {
      const id = await enviado(nome, papel(), { pasta: 'Entregáveis', ...e })
      expect(await quemVe(id), `${nome} ${JSON.stringify(e)}`).toEqual(CHEIOS)
      await triar(id)
    }
  })

  it('por integrante ou pela extensão: ninguém do cliente até uma pessoa; mostrado sem dizer o tipo, só quem vê folha', async () => {
    for (const [nome, papel] of PAPEIS) {
      const dele = await enviado(nome, papel(), { pasta: 'Entregáveis', tipo: 'guia' }, INTEGRANTE)
      const daExtensao = await capturado(nome, papel())
      for (const id of [dele, daExtensao]) expect(await quemVe(id), nome).toEqual([])
      await equipe('documento.confirmar_origem', { documento_id: daExtensao, cliente_id: 'c2' })
      for (const id of [dele, daExtensao]) {
        expect(await equipe('documento.forcar_visibilidade', { documento_id: id, visivel: true, motivo: 'mostrar' }), nome).toMatchObject({ tipo_a_confirmar: true })
        expect(await quemVe(id), nome).toEqual(CHEIOS)
        await triar(id)
      }
    }
  })
})

describe('a confirmação do tipo', () => {
  it('o reconhecido pelo leitor segue a área dele, sem passar por ninguém', async () => {
    const ids = [await varrido('das nova.pdf', papelDe('guia')!), await enviado('papel.pdf', papelDe('guia')!, { tipo: 'guia', pasta: 'Entregáveis' }), await enviado('papel.pdf', papelDe('guia')!, {}, { t: logins.enviou })]
    for (const id of ids) {
      expect((await doc(id)).extras, id).toMatchObject({ tipo_confirmado: 'leitor' })
      expect(await quemVe(id), id).toEqual(expect.arrayContaining(['guias', 'financeiro', 'socio', 'enviou']))
    }
    // Uma coisa é o que alguém disse, outra é o que o leitor achou: contrato dito guia não chega a quem só vê guias.
    const outro = await enviado('papel.pdf', papelDe('contrato')!, { tipo: 'guia', pasta: 'Entregáveis' })
    expect(await quemVe(outro)).toEqual(CHEIOS)
  })

  it('com qualquer sinal de pessoa ou de relação de trabalho, o leitor não confirma sozinho; a equipe vê como antes', async () => {
    const de = { recibo: ['RECIBO DE ACERTO FINAL', 'Recebi de MERCADINHO SOL NASCENTE LTDA a quantia de R$ 3.200,00', 'referente ao encerramento das minhas atividades.', 'Mirtes Quaresma CPF 390.533.447-05'],
      guia: ['GUIA DE RECOLHIMENTO - Contribuicao assistencial', 'CNPJ 11.222.333/0001-81', 'Mirtes Quaresma 45,00', 'Jeova Dantas Lira 45,00', 'Adriana Cota Viana 45,00'],
      procuracao: ['PROCURACAO', 'Outorgante MERCADINHO SOL NASCENTE LTDA', 'Outorgo poderes para sacar a verba rescisoria junto ao banco'] }
    for (const [tipo, linhas] of Object.entries(de)) {
      const id = await enviado('papel.pdf', pdfCom([...linhas, `Ref ${++vez}`]), { tipo: tipo as 'guia', pasta: 'Entregáveis' })
      const d = await doc(id)
      // Aberto à equipe, com o tipo que o leitor também achou, e na triagem.
      expect(d, tipo).toMatchObject({ tipo, extras: { tipo_confirmado: null, triar: true }, arq: { leitura: { tipo, pessoal: null, sinal_de_pessoa: expect.any(String) } } })
      expect(d.extras.tipo_sugerido, tipo).toBeUndefined()
      expect(await quemVe(id), tipo).toEqual(CHEIOS)
      await equipe('documento.classificar', { documento_id: id, tipo })
      expect(await quemVe(id), tipo).toEqual(expect.arrayContaining(['socio', 'enviou', ...(tipo === 'guia' ? PARCIAIS : [])]))
    }
    // A guia de tributo da empresa fala de empregados e de salários em bloco, e continua chegando sozinha.
    for (const linhas of [['Documento de Arrecadacao de Receitas Federais', 'CNPJ 11.222.333/0001-81 MERCADINHO SOL NASCENTE LTDA', '1082 CP DESCONTADA SEGURADO - EMPREGADO/AVULSO 1.099,20', 'Totais 1.099,20'], ['GRF - GUIA DE RECOLHIMENTO DO FGTS', 'Razao social MERCADINHO SOL NASCENTE LTDA Competencia 10/2026', 'Qtde trabalhadores 3 Remuneracao 5.432,65 Total a recolher 434,61']]) {
      const id = await enviado('papel.pdf', pdfCom([...linhas, `Ref ${++vez}`]), { tipo: 'guia', pasta: 'Entregáveis' })
      expect(await quemVe(id), linhas[0]).toEqual(['guias', 'financeiro', 'socio', 'enviou'])
    }
  })

  it('o recibo com o CPF colado, com letra de OCR ou pela metade não chega ao login só de guias', async () => {
    const escritas = ['PIX39053344705', 'PIX39O53344705', 'CPF de final 447', 'Ana Beatriz Fontes 1234567890', 'CPF39O53344705', '39O.533.447-O5', 'REF390533447-05', 'TED39053344705', 'CPF final 447-05', 'Ana Beatriz Fontes 1234567890 3.200,00']
    for (const escrita of escritas) {
      const id = await enviado('recibo.pdf', pdfCom(['RECIBO', 'Recebi a quantia de R$ 3.200,00', 'Ana Beatriz Fontes', escrita, `Ref ${++vez}`]), { tipo: 'recibo', pasta: 'Entregáveis' })
      expect(await doc(id), escrita).toMatchObject({ extras: { tipo_confirmado: null, triar: true }, arq: { leitura: { sinal_de_pessoa: 'cpf' } } })
      expect(await quemVe(id), escrita).toEqual(CHEIOS)
    }
  })

  it('a guia lida de uma imagem espera uma pessoa, e o valor dela sai em dúvida', async () => {
    const id = await enviado('guia-digitalizada.pdf', undefined, { tipo: 'guia', pasta: 'Entregáveis' })
    const d = await doc(id)
    expect(d).toMatchObject({ tipo: 'guia', extras: { tipo_confirmado: null, triar: true }, arq: { leitura: { origem_texto: 'ocr', tipo: 'guia', campos: { valor_centavos: 123456, valor_conferir: 'leitura_incerta' } } } })
    // Os integrantes leem `metadados`: o valor em dúvida não vai para lá.
    expect(d.metadados?.valor_centavos).toBeUndefined()
    expect(await quemVe(id)).toEqual(CHEIOS)
    await equipe('documento.classificar', { documento_id: id, tipo: 'guia' })
    expect(await quemVe(id)).toEqual(expect.arrayContaining(['guias', 'financeiro', 'socio', 'enviou']))
  })

  it('só vale a de uma pessoa, da equipe, com o arquivo lido; a leitura refeita não a desfaz', async () => {
    const id = await enviado('aviso.pdf', PAPEIS[3]![1](), { pasta: 'Entregáveis' })
    await equipe('documento.classificar', { documento_id: id, tipo: 'guia' }, INTEGRANTE)
    expect(await quemVe(id)).toEqual(CHEIOS)
    // Nem pela porta genérica, por ninguém.
    for (const o of [{}, INTEGRANTE]) {
      const r = await operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, { extras: { tipo_confirmado: 'pessoa' } }] }, o)
      expect(r.status, JSON.stringify(r.corpo)).toBeGreaterThanOrEqual(400)
    }
    expect((await doc(id)).extras.tipo_confirmado).toBeNull()
    await equipe('documento.classificar', { documento_id: id, tipo: 'guia' })
    expect(await quemVe(id)).toEqual(['guias', 'financeiro', 'socio', 'enviou'])
    expect((await equipe('documento.obter', { documento_id: id }, { chave: null }))).toMatchObject({ triar: false, tipo_a_confirmar: false })
    await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${id}`
    await lerDocumento(base, { escritorio_id: ESC, documento_id: id })
    expect((await pronto(id)).extras).toMatchObject({ leitura: 'lida', tipo_confirmado: 'pessoa' })
    expect(await ve(logins.guias, id)).toBe(true)
  })

  it('a versão nova não herda a confirmação da anterior', async () => {
    const v1 = await enviado('papel.pdf', papelDe('guia')!, { tipo: 'guia', pasta: 'Entregáveis' })
    const v2 = await enviado('aviso.pdf', PAPEIS[3]![1](), { versao_de: v1 })
    expect((await doc(v2)).tipo).toBe('guia')
    expect(await quemVe(v2)).toEqual(CHEIOS)
    for (const n of PARCIAIS) expect(await ve(logins[n], v1), n).toBe(false)
  })
})

describe('o extrato sem saldo', () => {
  it('chega à equipe com o aviso de que a conta não foi conferida, e o cliente não recebe o aviso', async () => {
    const linhas = ['BANCO FICTICIO S.A.', 'Extrato de conta corrente', 'Agencia 1234 Conta 56789-0', 'Periodo 01/10/2026 a 31/10/2026', 'Data Historico Valor', '01/10/2026 TED RECEBIDA ALFA 1.500,00 C', '05/10/2026 PAGAMENTO BOLETO BETA 320,45 D', '09/10/2026 TARIFA PACOTE 45,90 D']
    const id = await enviado('extrato.pdf', pdfCom([...linhas, `Ref ${++vez}`]), { tipo: 'extrato', pasta: 'Entregáveis' })
    const visto = await equipe('documento.obter', { documento_id: id }, { chave: null })
    expect(visto.extrato).toMatchObject({ total_lancamentos: 3, sem_conta: 3, saldo_confere: null })
    expect(visto.avisos).toContain('Este extrato não traz saldo: os valores não puderam ser conferidos pela conta')
    const dele = certo(await ferramenta(m.app, logins.socio, 'documento.obter', { documento_id: id }, { chave: null }))
    expect(dele.avisos).toEqual([])
  })
})

describe('a versão que não toma o lugar da anterior', () => {
  const guia = () => enviado('papel.pdf', papelDe('guia')!, { tipo: 'guia', pasta: 'Entregáveis' })
  /** A nova parada antes da leitura, como fica com a fila cheia. */
  async function comNova(o: { lida: boolean }) {
    const v1 = await guia()
    const v2 = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v1 })
    if (o.lida) return { v1, v2 }
    await banco()`update documento set arquivado_em = null, visivel_ao_cliente = true, extras = (extras - 'substituido_por') || ${banco().json({ versao_nova: v2 })} where escritorio_id = ${ESC} and id = ${v1}`
    await banco()`update documento set extras = extras || '{"leitura": "pendente", "tipo_confirmado": null}' where escritorio_id = ${ESC} and id = ${v2}`
    await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${v2}`
    return { v1, v2 }
  }
  const lerAgora = (id: string) => lerDocumento(base, { escritorio_id: ESC, documento_id: id })

  it('arquivada na resolução do conflito, devolve a anterior, que volta a aceitar mudança', async () => {
    const { v1, v2 } = await comNova({ lida: false })
    await banco()`update documento_arquivo set conferencia = 'conflito' where escritorio_id = ${ESC} and id = ${v2}`
    await equipe('documento.resolver_conflito', { documento_id: v2, decisao: 'arquivar_este', motivo: 'veio repetida' })
    expect((await doc(v1)).extras.versao_nova ?? null).toBeNull()
    expect(await ve(logins.guias, v1)).toBe(true)
    await equipe('documento.forcar_visibilidade', { documento_id: v1, visivel: false, motivo: 'esconder' })
    await enviado('papel.pdf', papelDe('guia')!, { versao_de: v1 })
    expect((await doc(v1)).arquivado_em).not.toBeNull()
  })

  it('suspeita de ser de outro cliente, espera; confirmada no outro, devolve; desfeita, assume', async () => {
    for (const cliente_id of ['c3', 'c2']) {
      const { v1, v2 } = await comNova({ lida: false })
      await equipe('documento.mover', { documento_id: v2, cliente_id: 'c3', motivo: 'o CNPJ é de outra' }, INTEGRANTE)
      await lerAgora(v2)
      expect(await ve(logins.guias, v1), cliente_id).toBe(true)
      expect(await ve(logins.guias, v2), cliente_id).toBe(false)
      await equipe('documento.confirmar_origem', { documento_id: v2, cliente_id })
      expect(await ve(logins.guias, v1), cliente_id).toBe(cliente_id === 'c3')
      expect(await ve(logins.guias, v2), cliente_id).toBe(cliente_id === 'c2')
      if (cliente_id === 'c2') continue
      expect(await doc(v1)).toMatchObject({ arquivado_em: null, cliente_id: 'c2' })
      expect((await doc(v1)).extras).not.toHaveProperty('versao_nova')
      expect(await doc(v2)).toMatchObject({ cliente_id: 'c3', versao: 1, versao_de: null })
    }
  })

  it('que já tinha assumido e muda de cliente, devolve a anterior ao cliente dela', async () => {
    const { v1, v2 } = await comNova({ lida: true })
    const v3 = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v2 })
    expect([await ve(logins.guias, v1), await ve(logins.guias, v2), await ve(logins.guias, v3)]).toEqual([false, false, true])
    await equipe('documento.mover', { documento_id: v3, cliente_id: 'c3' })
    expect([await ve(logins.guias, v1), await ve(logins.guias, v2), await ve(logins.guias, v3)]).toEqual([false, true, false])
    expect((await doc(v2)).extras).not.toHaveProperty('substituido_por')
    // E a de antes dela continua fora: quem a substituiu foi a que voltou.
    await equipe('documento.arquivar', { documento_id: v2, motivo: 'não vale mais' })
    expect(await ve(logins.guias, v1)).toBe(false)
  })

  const vistas = (...ids: string[]) => Promise.all(ids.map((id) => ve(logins.guias, id)))
  const mover = (documento_id: string, cliente_id: string) => equipe('documento.mover', { documento_id, cliente_id })

  it('movida e trazida de volta, o vínculo é refeito: o cliente vê só a nova', async () => {
    const { v1, v2 } = await comNova({ lida: true })
    for (const ida of [['c3'], ['c3', 'c5']]) {
      for (const c of ida) await mover(v2, c)
      expect(await vistas(v1, v2), ida.join()).toEqual([true, false])
      expect(await doc(v2)).toMatchObject({ versao: 1, versao_de: null })
      await mover(v2, 'c2')
      expect(await vistas(v1, v2), ida.join()).toEqual([false, true])
      expect(await doc(v2)).toMatchObject({ cliente_id: 'c2', versao: 2, versao_de: v1, arquivado_em: null })
      expect((await doc(v1)).extras).toMatchObject({ substituido_por: v2 })
      expect((await doc(v2)).extras).not.toHaveProperty('versao_em')
    }
  })

  it('já superada, sai do meio da corrente sem trazer a primeira de volta, e volta para o mesmo lugar', async () => {
    const { v1, v2 } = await comNova({ lida: true })
    const v3 = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v2 })
    await mover(v2, 'c3')
    expect(await vistas(v1, v2, v3)).toEqual([false, false, true])
    expect(await doc(v3)).toMatchObject({ versao_de: v1 })
    expect((await doc(v1)).extras).toMatchObject({ substituido_por: v3 })
    await mover(v2, 'c2')
    expect(await vistas(v1, v2, v3)).toEqual([false, false, true])
    expect([(await doc(v3)).versao_de, (await doc(v2)).versao_de]).toEqual([v2, v1])
    // Sem a do meio, quem volta quando a última sai é a primeira. Com ela de volta, é ela.
    await mover(v3, 'c3')
    expect(await vistas(v1, v2, v3)).toEqual([false, true, false])
    await mover(v3, 'c2')
    await mover(v2, 'c3')
    await mover(v3, 'c3')
    expect(await vistas(v1, v2, v3)).toEqual([true, false, false])
  })

  it('só aparecia por ter sido enviada ao cliente: desfeita a troca, volta a aparecer', async () => {
    // Pasta que o cliente não vê: o que mostra as duas é a decisão de quem enviou.
    const v1 = await enviado('papel.pdf', papelDe('guia')!, { tipo: 'guia', pasta: 'Interno' })
    expect(await ve(logins.guias, v1)).toBe(false)
    await equipe('documento.enviar_cliente', { documento_id: v1, avisar_por_email: false })
    const v2 = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v1 })
    expect(await vistas(v1, v2)).toEqual([false, true])
    const { visibilidade_por: por, visibilidade_motivo: motivo } = (await doc(v2)).arq
    for (const ida of [['c3'], ['c3', 'c5']]) {
      for (const c of ida) await mover(v2, c)
      // No outro cliente, o envio a este não vale.
      expect((await doc(v2)).visivel_ao_cliente).toBe(false)
      expect(await vistas(v1, v2), ida.join()).toEqual([true, false])
      await mover(v2, 'c2')
      expect(await vistas(v1, v2), ida.join()).toEqual([false, true])
      expect((await doc(v2)).arq).toMatchObject({ visibilidade_forcada: true, visibilidade_por: por, visibilidade_motivo: motivo })
      expect((await doc(v2)).extras).not.toHaveProperty('forcada_em')
    }
    // O que alguém escondeu também volta escondido, e quem escolhe a pasta na volta escolhe o que aparece.
    await equipe('documento.forcar_visibilidade', { documento_id: v2, visivel: false, motivo: 'esconder' })
    await mover(v2, 'c3')
    await mover(v2, 'c2')
    expect((await doc(v2)).arq).toMatchObject({ visibilidade_forcada: false, visibilidade_motivo: 'esconder' })
    await mover(v2, 'c3')
    await equipe('documento.mover', { documento_id: v2, cliente_id: 'c2', pasta: 'Entregáveis' })
    expect((await doc(v2)).visivel_ao_cliente).toBe(true)
  })

  it('levadas todas a outro cliente, a vigente primeiro, a corrente se refaz lá', async () => {
    const noTres = async (...ids: string[]) => (await Promise.all(ids.map(doc))).map((d) => d.cliente_id === 'c3' && !d.arquivado_em && d.visivel_ao_cliente)
    const { v1, v2 } = await comNova({ lida: true })
    await mover(v2, 'c3')
    const r = await mover(v1, 'c3')
    expect(await noTres(v1, v2)).toEqual([false, true])
    // A resposta diz como ficou: a que foi agora não aparece.
    expect(r).toMatchObject({ visivel_ao_cliente: false, mudou_visibilidade: true })
    expect(await doc(v2)).toMatchObject({ versao: 2, versao_de: v1 })
    expect((await doc(v1)).extras).toMatchObject({ substituido_por: v2 })
    // E a volta, na mesma ordem, dá no mesmo.
    await mover(v2, 'c2')
    await mover(v1, 'c2')
    expect(await vistas(v1, v2)).toEqual([false, true])
    // Com três, uma de cada vez.
    const v3 = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v2 })
    for (const id of [v3, v2, v1]) await mover(id, 'c3')
    expect(await noTres(v1, v2, v3)).toEqual([false, false, true])
    expect([(await doc(v3)).versao_de, (await doc(v2)).versao_de, (await doc(v3)).versao]).toEqual([v2, v1, 3])
    // A que foi arquivada lá não tira a que chega.
    const outro = await comNova({ lida: true })
    await mover(outro.v2, 'c3')
    await equipe('documento.arquivar', { documento_id: outro.v2, motivo: 'não vale mais' })
    await mover(outro.v1, 'c3')
    expect(await noTres(outro.v1, outro.v2)).toEqual([true, false])
  })

  it('volta quando outra já tomou o lugar: vale a que está lá', async () => {
    const { v1, v2 } = await comNova({ lida: true })
    await mover(v2, 'c3')
    const outra = await enviado('papel.pdf', papelDe('guia')!, { versao_de: v1 })
    await mover(v2, 'c2')
    expect(await vistas(v1, v2, outra)).toEqual([false, false, true])
    expect((await doc(v2)).extras).toMatchObject({ substituido_por: outra })
  })
})

describe('a planilha trocada na pasta depois de uma pessoa responder por ela', () => {
  const zip = (n: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100 + n, n)])
  const hash = async (id: string) => (await doc(id)).hash_sha256 as string

  it('respondeu: o hash do que ela viu é calculado, e o conteúdo novo não sai no lugar dele', async () => {
    const id = await varrido('conta.xlsx', zip(1))
    expect(await hash(id)).toBe('nao_calculado')
    await equipe('documento.classificar', { documento_id: id, tipo: 'guia' })
    await esperar(() => hash(id), (h) => h === sha(zip(1)))
    await writeFile(path.join(mes, 'conta.xlsx'), zip(2))
    await banco()`update documento_arquivo set chave_entrega = null, chave_processamento = null where escritorio_id = ${ESC} and id = ${id}`
    expect(await buscarOrigem(mudo(), { escritorio_id: ESC, documento_id: id, para: 'entrega' })).toBeNull()
    expect((await doc(id)).arq.busca_erro).toBe('CONTEUDO_DIVERGENTE')
  })

  it('trocada antes de o hash existir: a data da pasta denuncia, e a nova vira versão que espera uma pessoa', async () => {
    const id = await varrido('conta dois.xlsx', zip(3))
    // O servidor do escritório estava desligado quando ela respondeu.
    await banco()`update documento set extras = extras || '{"leitura": "conferida", "tipo_confirmado": "pessoa"}' where escritorio_id = ${ESC} and id = ${id}`
    await writeFile(path.join(mes, 'conta dois.xlsx'), zip(4))
    for (const para of ['entrega', 'pacote'] as const) expect(await buscarOrigem(mudo(), { escritorio_id: ESC, documento_id: id, para }), para).toBeNull()
    expect(await doc(id)).toMatchObject({ hash_sha256: 'nao_calculado', arq: { busca_erro: 'CONTEUDO_DIVERGENTE' } })
    await varrer(mudo(), { escritorio_id: ESC, raiz_id })
    const nova = await daPasta('conta dois.xlsx')
    expect(nova).not.toBe(id)
    expect((await doc(nova)).extras).toMatchObject({ leitura: 'a_confirmar', triar: true })
    expect(await ve(logins.socio, nova).catch(() => 'portas diferentes')).toBe(false)
  })
})
