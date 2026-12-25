import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comBanco, ehEstaPessoa, motivoParaNaoDecidir, podeLerDocumento } from '@heild/dominio'
import { alcadaDe, lerDocumento, LeitorForaDoAr, LeitorOcupado, limpar, recalcular, retomarLeituras, type Base, type Leitor, type Lido } from '@heild/arquivos'
import { abrirSessao } from '../src/auth/sessao.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { config } from '../src/config.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, lerLote, montarMundo, type Mundo } from './e2-ajuda.ts'

/** Os achados da segunda revisão da E2, um a um (docs/backend/entregas/BE-E2.md, "Segunda revisão"). */
const ESC = 'esc-andrade'
let m: Mundo
let base: Base
let adm: string
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado !== 'aguardando_conferencia')
const ler = (t: string, nome: string, e: Record<string, unknown> = {}) => ferramenta(m.app, t, nome, e, { chave: null })
const sinc = async (t: string) => (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).json().tabelas as Record<string, Record<string, any>[]>
const op = (t: string, nome: string, ...argumentos: unknown[]) => operacao(m.app, t, { tipo: 'operacao', operacao: nome, argumentos })
const linha = (t: string, tabela: string, l: object) => operacao(m.app, t, { tipo: 'linhas', gravar: [{ tabela, linha: { criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), escritorio_id: ESC, ...l } }], remover: [] })
async function subir(t: string, nome: string, e: Record<string, unknown> = {}, cliente_id = 'c2') {
  const x = await enviar(m, t, nome, { cliente_id })
  const r = await ferramenta(m.app, t, 'documento.registrar', { envio_id: x.envio_id, ...e })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return pronto(r.corpo.dados.documento_id)
}
/** Um leitor de mentira, para dizer o que o de verdade acharia. */
const leitorQue = (ler: Leitor['ler']): Base => ({ ...base, leitor: { ler } as Leitor })
const LEITURA: Lido['leitura'] = { versao: 1, paginas: 1, paginas_lidas: 1, origem_texto: 'ocr', tipo: null, confianca: 0, pessoal: null, sinal_de_pessoal: null, sinal_de_pessoa: null, faltou: [], campos: { cnpjs: [], cpfs: [], competencia: null, vencimento: null, data_emissao: null, valor_centavos: null, valor_conferir: null, codigo_barras: null, numero: null }, extrato: null, miniatura: false, avisos: [] }

beforeAll(async () => {
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
})
afterAll(() => m?.parar())

describe('folha e holerite no app do cliente pedem a área de folha', () => {
  const l: Record<'financeiro' | 'rh' | 'socio', { token: string; login_id: string }> = {} as never
  const ve = async (t: string, id: string) => ({
    lista: (await ler(t, 'documento.listar_no_app', { limite: 100 })).corpo.dados.documentos.map((d: { id: string }) => d.id).includes(id),
    sincronizar: (await sinc(t)).documento!.some((d) => d.id === id),
    obter: (await ler(t, 'documento.obter', { documento_id: id })).status === 200,
    abrir: (await ler(t, 'documento.obter_link', { documento_id: id })).status === 200,
    ciencia: (await ferramenta(m.app, t, 'documento.assinar_ciencia', { documento_id: id })).corpo.codigo !== 'NAO_ENCONTRADO',
  })
  const tudo = (v: boolean) => ({ lista: v, sincronizar: v, obter: v, abrir: v })
  beforeAll(async () => {
    l.financeiro = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Fina Fictícia', email: 'fina.seg@exemplo.test', papel: 'financeiro' })
    l.rh = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Rui Fictício', email: 'rui.seg@exemplo.test', papel: 'rh' })
    l.socio = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Sol Fictícia', email: 'sol.seg@exemplo.test', papel: 'socio' })
  })

  it('a suspeita do leitor já fecha: o Financeiro da empresa não abre o que o RH mandou', async () => {
    const x = await enviar(m, l.rh.token, 'holerite-foto.png')
    const r = await ferramenta(m.app, l.rh.token, 'documento.registrar', { envio_id: x.envio_id, nome_arquivo: 'img001.png' })
    const id = r.corpo.dados.documento_id as string
    await pronto(id)
    // O leitor de novo, agora só com 60% de certeza.
    await banco()`update documento set tipo = 'outro', extras = extras || '{"tipo_deduzido":true}' where escritorio_id = ${ESC} and id = ${id}`
    await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${id}`
    await lerDocumento(leitorQue(async () => ({ leitura: { ...LEITURA, tipo: 'holerite', confianca: 0.6 }, texto: 'Demonstrativo de pagamento SALÁRIO BASE', miniatura: null })), { escritorio_id: ESC, documento_id: id })
    const d = await doc(id)
    expect(d).toMatchObject({ tipo: 'outro', visivel_ao_cliente: true, extras: { area: 'documentos', tipo_sugerido: 'holerite' } })
    expect(await ve(l.financeiro.token, id)).toEqual({ ...tudo(false), ciencia: false })
    // Quem mandou e quem tem a área veem.
    expect(await ve(l.rh.token, id)).toMatchObject(tudo(true))
    expect(await ve(l.socio.token, id)).toMatchObject(tudo(true))
    // Um palpite de integrante não reabre; a pessoa que classifica, sim.
    await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'recibo', confianca: 0.4 })
    expect((await doc(id)).extras).toMatchObject({ triar: true, tipo_sugerido: 'holerite' })
    await ferramenta(m.app, adm, 'documento.classificar', { documento_id: id, tipo: 'recibo' })
    expect(await ve(l.financeiro.token, id)).toMatchObject(tudo(true))
  })

  // A marca é da pasta inteira, e os outros casos contam com as de antes, em qualquer ordem.
  let marcas: Record<string, unknown>[]
  beforeEach(async () => void (marcas = await banco()`select * from pasta_visivel where escritorio_id = ${ESC}`))
  afterEach(async () => {
    await banco()`delete from pasta_visivel where escritorio_id = ${ESC}`
    if (marcas.length) await banco()`insert into pasta_visivel ${banco()(marcas)}`
  })

  it('a área da pasta não abre a folha', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'folha', nome_arquivo: 'folha de outubro.pdf' })
    const pasta = d.arq.pasta as string
    expect((await ferramenta(m.app, adm, 'pasta.definir_visibilidade', { cliente_id: 'c2', pasta: 'Entregáveis', visivel: true, area: 'documentos' })).status).toBe(200)
    expect((await ferramenta(m.app, adm, 'pasta.definir_visibilidade', { cliente_id: 'c2', pasta, visivel: true, area: 'documentos' })).status).toBe(200)
    expect((await ferramenta(m.app, adm, 'documento.mover', { documento_id: d.id, pasta })).status).toBe(200)
    expect(await doc(d.id)).toMatchObject({ visivel_ao_cliente: true, extras: { area: 'folha' } })
    // Nem com a área errada já gravada de antes.
    await banco()`update documento set extras = extras || '{"area":"documentos"}' where escritorio_id = ${ESC} and id = ${d.id}`
    expect(await ve(l.financeiro.token, d.id)).toEqual({ ...tudo(false), ciencia: false })
    expect(await ve(l.rh.token, d.id)).toMatchObject(tudo(true))
  })

  it('a marca da pasta mudou enquanto o arquivo era conferido: ele não some do app', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia' })
    expect(d.visivel_ao_cliente).toBe(true)
    await banco()`update documento_arquivo set estado = 'aguardando_conferencia' where escritorio_id = ${ESC} and id = ${d.id}`
    await banco()`update documento set visivel_ao_cliente = false where escritorio_id = ${ESC} and id = ${d.id}`
    let soltar = () => {}
    const espera = new Promise<void>((ok) => (soltar = ok))
    let travou = () => {}
    const travado = new Promise<void>((ok) => (travou = ok))
    const conferencia = banco().begin(async (tx) => {
      await tx`select 1 from documento where escritorio_id = ${ESC} and id = ${d.id} for update`
      await tx`update documento_arquivo set estado = 'disponivel' where escritorio_id = ${ESC} and id = ${d.id}`
      await tx`update documento set visivel_ao_cliente = true where escritorio_id = ${ESC} and id = ${d.id}`
      travou()
      await espera
    })
    await travado
    const r = recalcular(base, { escritorio_id: ESC, cliente_id: 'c2' })
    await esperar(async () => (await banco()`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)[0]!.n as number, (n) => n > 0)
    soltar()
    await Promise.all([conferencia, r])
    expect((await doc(d.id)).visivel_ao_cliente).toBe(true)
  })

  it('o nome do holerite não vai à trilha da equipe, nem quando o cliente abre nem pela porta genérica', async () => {
    const d = await subir(adm, 'holerite-foto.png', { tipo: 'holerite', nome_arquivo: 'holerite do joao.png' })
    expect((await ler(l.rh.token, 'documento.obter_link', { documento_id: d.id })).status).toBe(200)
    expect((await op(adm, 'documentos.atualizar', d.id, { competencia: '10/2026' })).status).toBe(200)
    expect((await op(adm, 'documentos.atualizar', d.id, { nome_arquivo: 'holerite do joao 2.png' })).status).toBe(200)
    const evs = await banco()`select ferramenta, setor_id, texto from evento where escritorio_id = ${ESC} and to_jsonb(evento)::text like '%holerite do joao%'`
    expect(new Set(evs.map((e) => e.ferramenta))).toEqual(new Set(['documento.registrar', 'documento.registrar_leitura', 'documento.obter_link', 'documento.atualizar']))
    expect(evs.filter((e) => e.setor_id !== 'dp')).toEqual([])
    // Ainda sem tipo, a porta genérica também não diz o nome.
    await banco()`update documento set tipo = 'outro', extras = '{}' where escritorio_id = ${ESC} and id = ${d.id}`
    const antes = (await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and texto like '%joao%'`)[0]!.n
    expect((await op(adm, 'documentos.atualizar', d.id, { competencia: '11/2026' })).status).toBe(200)
    expect((await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and texto like '%joao%'`)[0]!.n).toBe(antes)
    await banco()`update documento set tipo = 'holerite' where escritorio_id = ${ESC} and id = ${d.id}`
  })

  it('quem não lê holerite não recebe quem o abriu; o texto não fica onde os procedimentos leem', async () => {
    const d = await subir(adm, 'holerite-foto.png', { tipo: 'holerite', nome_arquivo: 'recibo de salario.png' })
    await ler(l.rh.token, 'documento.obter_link', { documento_id: d.id })
    const g = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia' })
    await ler(l.socio.token, 'documento.obter_link', { documento_id: g.id })
    // Colaborador do Fiscal, sem o DP.
    const fiscal = await entrar(m.app, { escritorio_id: ESC, usuario_id: 'u7' })
    const entregas = async (t: string) => (await sinc(t)).registro_entrega!.map((x) => x.documento_id)
    expect(await entregas(adm)).toEqual(expect.arrayContaining([d.id, g.id]))
    expect(await entregas(fiscal)).not.toContain(d.id)
    expect((await doc(d.id)).metadados?.texto_extraido).toBeUndefined()
    expect((await doc(g.id)).metadados.texto_extraido).toBeTruthy()
    expect((await ler(adm, 'documento.obter', { documento_id: d.id, texto: true })).corpo.dados.texto.trecho).toBeTruthy()
    // Virou holerite depois: o trecho sai.
    await ferramenta(m.app, adm, 'documento.classificar', { documento_id: g.id, tipo: 'holerite' })
    expect((await doc(g.id)).metadados.texto_extraido).toBeUndefined()
    // E o Contábil não é chamado a dizer a competência de um holerite.
    expect(await banco()`select 1 from evento where escritorio_id = ${ESC} and nome = 'documento.criar' and resultado_ref = ${d.id}`).toHaveLength(0)
  })

  it('o integrante lê o que o dono lê; sem dono, não lê folha', () => {
    const integrante = (dono: unknown) => ({ ator: { tipo: 'integrante', id: 'i-contabil', nome: 'x', dono }, origem: 'job' }) as never
    const perfil = (papel: string) => ({ papel, vinculos: [], excecoes: [], carteira: [] })
    for (const d of [{ tipo: 'holerite' }, { tipo: 'outro', extras: { tipo_sugerido: 'folha' } }]) expect([undefined, perfil('colaborador'), perfil('administrador')].map((p) => podeLerDocumento(integrante(p), d))).toEqual([false, false, true])
    expect(podeLerDocumento(integrante(undefined), { tipo: 'guia' })).toBe(true)
  })
})

describe('BPO: o cliente aprova o que viu', () => {
  const l: Record<string, { token: string; login_id: string }> = {}
  let n = 0
  const AMANHA = () => new Date(Date.now() + 86_400_000).toISOString()
  /** Um lote de verdade: contas conferidas no banco e o lote montado pela operação da tela. */
  async function novoLote(valores: number[], o: { podeAprovar?: string[]; expiraEm?: string } = {}) {
    const ids = valores.map(() => `bk-${++n}`)
    for (const [i, id] of ids.entries()) await banco()`insert into bpo_conta (escritorio_id, id, criado_em, atualizado_em, cliente_id, tipo, contraparte, categoria, valor, vencimento, origem, etapa, digitado_por_nome, conferencias, lancar_no_erp)
      select escritorio_id, ${id}, now(), now(), cliente_id, tipo, ${`Fornecedor ${id}`}, categoria, ${valores[i]!}, vencimento, origem, 'conferida', digitado_por_nome, conferencias, lancar_no_erp from bpo_conta where escritorio_id = ${ESC} and id = 'mc1'`
    const r = await op(adm, 'bpo.lotes.montarEEnviar', 'c8', ids, { saldo: 100_000, modo: 'M1', expiraEm: o.expiraEm ?? AMANHA(), podeAprovar: o.podeAprovar ?? ['Rogério Almeida', 'Patrícia Almeida'] })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    return { id: r.corpo.linhas.bpo_lote[0].id as string, contas: ids }
  }
  const lote = async (id: string) => (await banco()`select * from bpo_lote where escritorio_id = ${ESC} and id = ${id}`)[0] as Record<string, any>
  const etapas = async (ids: string[]) => (await banco()`select etapa from bpo_conta where escritorio_id = ${ESC} and id = any(${ids}) order by id`).map((x) => x.etapa)
  const aprovar = (t: string, e: Record<string, unknown>) => ferramenta(m.app, t, 'pagamento_lote.aprovar', e)
  const socio = (nome: string, email: string) => convidarEAceitar(m, adm, { cliente_id: 'c8', nome, email, papel: 'socio', servico: 'bpo_financeiro' })
  beforeAll(async () => {
    l.rogerio = await socio('Rogério Almeida', 'rogerio.seg@exemplo.test')
    l.patricia = await socio('Patrícia Almeida', 'patricia.seg@exemplo.test')
  })

  it('valor, contraparte ou versão diferente do que a tela mostrou: recusa', async () => {
    const x = await novoLote([1000.1, 2000.2])
    const visto = await lerLote(m, l.rogerio!.token, x.id)
    expect(visto.total_centavos).toBe(300030)
    // Sem dizer o que viu, não aprova.
    expect((await aprovar(l.rogerio!.token, { lote_id: x.id })).status).toBe(400)
    for (const e of [{ total_centavos: 300031 }, { contas: visto.contas.slice(1) }, { contas: [...visto.contas, { conta_id: 'mc1', versao_linha: 1 }] }, { contas: [visto.contas[0]!, visto.contas[0]!] }, { contas: [{ ...visto.contas[0]!, versao_linha: visto.contas[0]!.versao_linha - 1 }, visto.contas[1]!] }]) {
      const r = await aprovar(l.rogerio!.token, { ...visto, ...e })
      expect([r.status, r.corpo.codigo], JSON.stringify(e)).toEqual([409, 'VERSAO_DESATUALIZADA'])
    }
    // A conta trocada por fora de toda trava, depois de a tela abrir.
    await banco()`update bpo_conta set contraparte = 'Laranja Ltda' where escritorio_id = ${ESC} and id = ${x.contas[0]!}`
    expect((await aprovar(l.rogerio!.token, visto)).corpo.codigo).toBe('VERSAO_DESATUALIZADA')
    expect(await lote(x.id)).toMatchObject({ situacao: 'aguardando', aprovacoes: [] })
    const r = await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, x.id))
    expect(r.corpo.dados, JSON.stringify(r.corpo)).toMatchObject({ situacao: 'aprovado', total_centavos: 300030 })
    expect(Number((await lote(x.id)).total)).toBe(3000.3)
    expect(await etapas(x.contas)).toEqual(['aprovada', 'aprovada'])
  })

  it('conta que foi ao cliente não muda por porta nenhuma, nem para o Administrador', async () => {
    const x = await novoLote([500])
    const id = x.contas[0]!
    const tentar = async () => [
      await op(adm, 'bpo.contas.atualizar', id, { valor: 9000 }), await op(adm, 'bpo.contas.atualizar', id, { contraparte: 'Laranja Ltda' }), await op(adm, 'bpo.contas.atualizar', id, { vencimento: '2027-01-01' }), await op(adm, 'bpo.contas.atualizar', id, { fornecedor_id: 'bf-x' }),
      await op(adm, 'bpo.contas.atualizar', id, { etapa: 'conferida', lote_id: null }), await op(adm, 'bpo.contas.atualizar', id, { etapa: 'liberada' }), await op(adm, 'bpo.contas.tirarDoLote', id), await linha(adm, 'bpo_conta', { id, valor: 9000 }), await linha(adm, 'bpo_conta', { id, etapa: 'paga' }),
    ]
    for (const r of await tentar()) expect(r.corpo.codigo, JSON.stringify(r.corpo)).toBe('REGRA_DE_NEGOCIO')
    // O que não é o pagamento continua editável, e a tela pede para conferir de novo.
    const visto = await lerLote(m, l.rogerio!.token, x.id)
    expect((await op(adm, 'bpo.contas.atualizar', id, { alerta: 'dados bancários confirmados' })).status).toBe(200)
    expect((await aprovar(l.rogerio!.token, visto)).corpo.codigo).toBe('VERSAO_DESATUALIZADA')
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, x.id))).status).toBe(200)
    // Quem recusa é a trava, e não um erro do repositório ou do banco.
    for (const r of await tentar()) expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'REGRA_DE_NEGOCIO'])
    // Aprovada, liberada pelo cliente e só então paga pela conciliação.
    expect((await op(adm, 'bpo.contas.marcarPaga', id)).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await ferramenta(m.app, l.rogerio!.token, 'pagamento.liberar', { lote_id: x.id })).status).toBe(200)
    expect((await op(adm, 'bpo.contas.marcarPaga', id)).status).toBe(200)
    // Uma conta não nasce aprovada.
    expect((await linha(adm, 'bpo_conta', { id: 'bk-forjada', cliente_id: 'c8', tipo: 'pagar', contraparte: 'x', categoria: 'x', valor: 1, vencimento: '2027-01-01', origem: 'manual', etapa: 'aprovada', digitado_por_nome: 'x', conferencias: [], lancar_no_erp: false })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
  })

  it('lote vencido não se aprova, mesmo sem ninguém ter marcado que expirou', async () => {
    const x = await novoLote([700])
    const visto = await lerLote(m, l.rogerio!.token, x.id)
    await banco()`update bpo_lote set expira_em = now() - interval '1 second' where escritorio_id = ${ESC} and id = ${x.id}`
    const r = await aprovar(l.rogerio!.token, visto)
    expect([r.corpo.codigo, r.corpo.mensagem]).toEqual(['REGRA_DE_NEGOCIO', expect.stringContaining('prazo')])
    expect(await lote(x.id)).toMatchObject({ situacao: 'aguardando', aprovacoes: [] })
    // Nem entre a primeira e a segunda aprovação.
    const y = await novoLote([15_000, 15_000])
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, y.id))).corpo.dados.situacao).toBe('parcial')
    await banco()`update bpo_lote set expira_em = now() - interval '1 second' where escritorio_id = ${ESC} and id = ${y.id}`
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, y.id))).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect(await etapas(y.contas)).toEqual(['aguardando_cliente', 'aguardando_cliente'])
  })

  it('as duas pessoas aprovam as mesmas contas: o corte da segunda é recusado, não ignorado', async () => {
    const x = await novoLote([12_000, 12_000, 5_000])
    const [a, b, c] = x.contas as [string, string, string]
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, x.id, [c]))).corpo.dados).toMatchObject({ situacao: 'parcial', total_centavos: 2_400_000 })
    expect(await etapas(x.contas)).toEqual(['aguardando_cliente', 'aguardando_cliente', 'conferida'])
    const r = await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, x.id, [b]))
    expect([r.corpo.codigo, r.corpo.mensagem]).toEqual(['REGRA_DE_NEGOCIO', expect.stringContaining('mesmas contas')])
    expect((await lote(x.id)).aprovacoes).toHaveLength(1)
    // Trocada por fora entre as duas: não é mais o que a primeira aprovou.
    await banco()`update bpo_conta set valor = 12000.01 where escritorio_id = ${ESC} and id = ${a}`
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, x.id))).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('mudou depois da primeira') })
    await banco()`update bpo_conta set valor = 12000 where escritorio_id = ${ESC} and id = ${a}`
    // A conta tirada vai em outro lote; recusar este não mexe nela.
    const y = await op(adm, 'bpo.lotes.montarEEnviar', 'c8', [c], { saldo: 1, modo: 'M1', expiraEm: AMANHA(), podeAprovar: ['Rogério Almeida'] })
    expect(y.status, JSON.stringify(y.corpo)).toBe(200)
    expect((await ferramenta(m.app, l.patricia!.token, 'pagamento_lote.recusar', { lote_id: x.id, motivo: 'Conta suspeita' })).status).toBe(200)
    expect(await etapas(x.contas)).toEqual(['recusada', 'recusada', 'aguardando_cliente'])
    expect((await op(adm, 'bpo.lotes.refazer', x.id)).status).toBe(200)
    expect(await etapas(x.contas)).toEqual(['conferida', 'conferida', 'aguardando_cliente'])
  })

  it('somas em centavos: três vezes 6.666,70 é 20.000,10, e 0,1 + 0,2 não vira 0,30000000000000004', async () => {
    const x = await novoLote([0.1, 0.2])
    expect((await aprovar(l.rogerio!.token, { ...(await lerLote(m, l.rogerio!.token, x.id)), total_centavos: 30 })).status).toBe(200)
    expect(String((await lote(x.id)).total)).toBe('0.3')
    // No limite exato da faixa 2, uma pessoa basta, mesmo com a soma em reais passando por um fio.
    const v = [6666.66, 6666.67, 6666.67]
    const y = await novoLote(v)
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, y.id))).corpo.dados).toMatchObject({ situacao: 'aprovado', total_centavos: 2_000_000, aprovadores_necessarios: 1 })
  })

  it('a equipe não aprova pelo cliente: lote e alçada só andam pelas operações deles', async () => {
    const x = await novoLote([900])
    const [ca] = await banco()`select cartao_id from bpo_lote where escritorio_id = ${ESC} and id = ${x.id}`
    const forjada = [{ nome: 'Rogério Almeida', quando: new Date().toISOString(), canal: 'app' }]
    for (const mud of [{ situacao: 'aprovado' }, { aprovacoes: forjada }, { total: 1 }, { conta_ids: [] }, { removidos: x.contas }, { expira_em: '2030-01-01T00:00:00Z' }, { modo_pagamento: 'M2' }, { cartao_id: 'ca-lt3' }, { cliente_id: 'c2' }, { aprovadores_necessarios: 0 }])
      for (const r of [await op(adm, 'bpo.lotes.atualizar', x.id, mud), await linha(adm, 'bpo_lote', { id: x.id, ...mud })]) expect(r.corpo.codigo, JSON.stringify([mud, r.corpo])).toBe('USE_FERRAMENTA_TIPADA')
    for (const nome of ['bpo.lotes.aprovar', 'bpo.lotes.recusar', 'bpo.lotes.liberar']) expect((await op(adm, nome, x.id, 'Rogério Almeida', 'app')).status, nome).toBeGreaterThanOrEqual(400)
    const copia = { ...(await lote(x.id)), id: 'lt-forjado', situacao: 'aprovado', aprovacoes: forjada }
    expect((await op(adm, 'bpo.lotes.criar', copia)).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await linha(adm, 'bpo_lote', copia)).status).toBeGreaterThanOrEqual(400)
    // O que a tela do escalonamento e da exceção grava continua passando; mais rigor, sim, menos, não.
    expect((await op(adm, 'bpo.lotes.atualizar', x.id, { extras: { s08c_escalonamento: [{ passo: 1 }] } })).status).toBe(200)
    expect((await op(adm, 'bpo.lotes.atualizar', x.id, { aprovadores_necessarios: 2, extras: { s08c_excecao: ['fornecedor novo'] } })).status).toBe(200)
    expect((await op(adm, 'bpo.lotes.atualizar', x.id, { extras: {} })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect(await lote(x.id)).toMatchObject({ situacao: 'aguardando', aprovacoes: [], cartao_id: ca!.cartao_id })
    // A alçada vigente só muda pelo aceite do sócio.
    const [al] = await banco()`select id from bpo_alcada where escritorio_id = ${ESC} and cliente_id = 'c8' and situacao = 'vigente'`
    for (const mud of [{ faixa2: 1_000_000 }, { pessoas: { 'Olga Fictícia': 1_000_000 } }, { situacao: 'retirada' }]) expect((await op(adm, 'bpo.alcadas.atualizar', al!.id, mud)).corpo.codigo, JSON.stringify(mud)).toBe('USE_FERRAMENTA_TIPADA')
    // Nem por um integrante, com o cartão aprovado por uma pessoa: a trava roda na hora de executar.
    const i = await operacao(m.app, adm, { tipo: 'operacao', operacao: 'bpo.alcadas.atualizar', argumentos: [al!.id, { faixa2: 1_000_000 }] }, { integrante: 'i-atendimento' })
    expect(i.status, JSON.stringify(i.corpo)).toBe(202)
    const cartao = (await banco()`select id from cartao_aprovacao where escritorio_id = ${ESC} and ferramenta = 'alcada.alterar' and status = 'pendente'`)[0]!
    expect((await ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id: cartao.id, decisao: 'aprovado' })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect(Number((await banco()`select faixa2 from bpo_alcada where escritorio_id = ${ESC} and id = ${al!.id}`)[0]!.faixa2)).toBe(20_000)
    const p = await op(adm, 'bpo.alcadas.propor', 'c8', { faixa1: 1, faixa2: 1_000_000, janela: 'x', pessoas: { 'Olga Fictícia': 1_000_000 } })
    expect(p.status, JSON.stringify(p.corpo)).toBe(200)
    const pid = p.corpo.linhas.bpo_alcada.find((y: { situacao: string }) => y.situacao === 'proposta').id
    for (const mud of [{ situacao: 'vigente' }, { faixa2: 5 }]) expect((await op(adm, 'bpo.alcadas.atualizar', pid, mud)).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await op(adm, 'bpo.alcadas.retirar', pid)).status).toBe(200)
  })

  it('a alçada é de cada pessoa, conferida aqui, e não só na lista que a tela montou', async () => {
    const olga = await socio('Olga Fictícia', 'olga.seg@exemplo.test')
    const x = await novoLote([900], { podeAprovar: ['Olga Fictícia'] })
    const r = await aprovar(olga.token, await lerLote(m, olga.token, x.id))
    expect([r.corpo.codigo, r.corpo.mensagem]).toEqual(['NEGADO', expect.stringContaining('alçada')])
    // Acima da faixa 2, só quem está na reforçada.
    const y = await novoLote([30_000], { podeAprovar: ['Olga Fictícia', 'Rogério Almeida'] })
    expect((await aprovar(olga.token, await lerLote(m, olga.token, y.id))).corpo.mensagem).toMatch(/reforçada/)
    // A Patrícia aprova até 20.000 sozinha; com exceção no lote, são duas pessoas mesmo abaixo da faixa.
    const z = await novoLote([19_000])
    await op(adm, 'bpo.lotes.atualizar', z.id, { aprovadores_necessarios: 2, extras: { s08c_excecao: ['fornecedor novo'] } })
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, z.id))).corpo.dados).toMatchObject({ situacao: 'parcial', aprovadores_necessarios: 2 })
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, z.id))).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, z.id))).corpo.dados.situacao).toBe('aprovado')
  })

  it('fora da demonstração, só o cadastro da sessão decide: nem o nome igual, nem o papel, nem a alçada escrita com o nome', async () => {
    const [lg] = await banco()`select l.id, l.pessoa_id, k.cliente_id from login_cliente l join conta_cliente k on k.escritorio_id = l.escritorio_id and k.login_id = l.id where l.escritorio_id = ${ESC} and l.id = ${l.rogerio!.login_id}`
    const sessao = () => abrirSessao(sqlApi(), { sub: 'x', escritorio_id: ESC, tipo: 'cliente', cliente_id: String(lg!.cliente_id), login_id: String(lg!.id), sid: 's', aal: 'aal1' } as never)
    const cartao = (...pode_aprovar: string[]) => ({ ferramenta: 'pagamento_lote.aprovar', argumentos: { cliente_id: lg!.cliente_id }, pode_aprovar })
    const id = String(lg!.pessoa_id)
    const decide = async (...lista: string[]) => motivoParaNaoDecidir((await sessao()).ctx, cartao(...lista)) === null
    const alcada = async (pessoas: object) => {
      const { ctx } = await sessao()
      const b = { ler: () => [{ cliente_id: lg!.cliente_id, situacao: 'vigente', pessoas, extras: { reforcada: Object.fromEntries(Object.keys(pessoas).map((x) => [x, true])) } }], obter: () => undefined }
      return comBanco(b as never, () => alcadaDe(ctx.ator as never))
    }
    expect([await decide('Rogério Almeida'), await decide('ROGERIO  almeida'), await decide(id), await decide('Outra Pessoa')]).toEqual([true, true, true, false])
    expect(await alcada({ 'Rogério Almeida': 100 })).toEqual({ limite: 10_000, reforcada: true })
    config.demonstracao = false
    try {
      expect([await decide('Rogério Almeida'), await decide('ROGERIO  almeida'), await decide('administrador'), await decide(id)]).toEqual([false, false, false, true])
      expect(await alcada({ 'Rogério Almeida': 100 })).toEqual({ limite: 0, reforcada: false })
      expect(await alcada({ [id]: 100 })).toEqual({ limite: 10_000, reforcada: true })
      // Trocar o nome no cadastro não tira o poder de quem foi chamado pelo cadastro, nem dá a quem tomou o nome dele.
      await banco()`update login_cliente set nome = 'Rogério de Almeida Neto' where escritorio_id = ${ESC} and id = ${lg!.id}`
      expect((await sessao()).ctx.ator).toMatchObject({ nome: 'Rogério de Almeida Neto', pessoa_id: id })
      expect([await decide(id), await decide('Rogério de Almeida Neto'), await decide('Rogério Almeida')]).toEqual([true, false, false])
      expect(await alcada({ [id]: 100 })).toEqual({ limite: 10_000, reforcada: true })
    } finally {
      await banco()`update login_cliente set nome = 'Rogério Almeida' where escritorio_id = ${ESC} and id = ${lg!.id}`
      config.demonstracao = true
    }
    // Papel na lista não é nome de ninguém, nem na demonstração.
    expect(ehEstaPessoa({ nome: 'Administrador', decide_por_nome: true }, 'administrador')).toBe(false)
  })

  it('um acesso vivo por pessoa: a equipe não liga outro e-mail ao cadastro do sócio, nem convida gente da equipe', async () => {
    const [lg] = await banco()`select pessoa_id from login_cliente where escritorio_id = ${ESC} and id = ${l.rogerio!.login_id}`
    const convidar = (email: string, pessoa_id?: string) => ferramenta(m.app, adm, 'conta_cliente.convidar', { cliente_id: 'c8', nome: 'Rogério Almeida', email, papel: 'socio', servico: 'bpo_financeiro', ...(pessoa_id ? { pessoa_id } : {}) })
    expect((await convidar('eu.mesmo@exemplo.test', String(lg!.pessoa_id))).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('já tem acesso') })
    const [daEquipe] = await banco()`select pessoa_id from usuario where escritorio_id = ${ESC} and id = 'u7'`
    expect((await convidar('eu.mesmo@exemplo.test', String(daEquipe!.pessoa_id))).corpo.codigo).toBe('NAO_ENCONTRADO')
    await expect(banco()`insert into login_cliente (escritorio_id, id, pessoa_id, nome, email) values (${ESC}, 'lc-dobrado', ${lg!.pessoa_id}, 'X', 'dobrado@exemplo.test')`).rejects.toThrow(/login_cliente_pessoa/)
    // Trocou de e-mail: revogado o anterior, o cadastro ganha outro acesso, e o antigo não volta por cima.
    const velho = (await convidar('velho@exemplo.test')).corpo.dados.login_id as string
    const [v] = await banco()`select pessoa_id from login_cliente where escritorio_id = ${ESC} and id = ${velho}`
    expect((await ferramenta(m.app, adm, 'conta_cliente.revogar', { login_id: velho, motivo: 'Trocou de e-mail' })).status).toBe(200)
    expect((await convidar('novo@exemplo.test', String(v!.pessoa_id))).status).toBe(200)
    expect((await convidar('velho@exemplo.test')).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    expect((await convidar('novo@exemplo.test', String(lg!.pessoa_id))).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('outra pessoa') })
  })

  it('quem foi chamado: pelo id da pessoa, ou pelo nome sem acento e caixa, se for um só', async () => {
    const x = await novoLote([100], { podeAprovar: ['ROGERIO  almeida'] })
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, x.id))).status).toBe(200)
    const [lg] = await banco()`select pessoa_id from login_cliente where escritorio_id = ${ESC} and id = ${l.rogerio!.login_id}`
    const y = await novoLote([100], { podeAprovar: [String(lg!.pessoa_id)] })
    expect((await aprovar(l.patricia!.token, await lerLote(m, l.patricia!.token, y.id))).corpo.codigo).toBe('NEGADO')
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, y.id))).status).toBe(200)
    // Dois acessos com o mesmo nome: não dá para saber qual foi chamado.
    const z = await novoLote([100])
    const xara = await socio('Rogerio Almeida', 'xara.seg@exemplo.test')
    for (const t of [xara.token, l.rogerio!.token]) expect((await aprovar(t, await lerLote(m, t, z.id))).corpo).toMatchObject({ codigo: 'NEGADO', mensagem: expect.stringContaining('dois acessos') })
    await ferramenta(m.app, adm, 'conta_cliente.revogar', { login_id: xara.login_id, motivo: 'Cadastro repetido' })
    expect((await aprovar(l.rogerio!.token, await lerLote(m, l.rogerio!.token, z.id))).status).toBe(200)
  })

  it('o item interno da fila não vai ao cliente por porta nenhuma', async () => {
    const [i] = await banco()`select id from bpo_item_fila where escritorio_id = ${ESC} and visibilidade = 'compartilhada' limit 1`
    for (const [id, v] of [['bif-interno', 'interna_bpo'], ['bif-dele', 'compartilhada']] as const) await banco()`insert into bpo_item_fila (escritorio_id, id, criado_em, atualizado_em, cliente_id, departamento, tipo, texto, codigo, canal, prazo, bola, situacao, faltando, sla_inicio, sla_meta_h, visibilidade)
      select escritorio_id, ${id}, now(), now(), 'c8', departamento, tipo, ${`TEXTO-${v}`}, codigo, canal, prazo, bola, situacao, faltando, sla_inicio, sla_meta_h, ${v} from bpo_item_fila where escritorio_id = ${ESC} and id = ${i!.id}`
    const demo = await entrar(m.app, { escritorio_id: ESC, cliente_id: 'c8' })
    for (const t of [l.rogerio!.token, demo]) {
      const s = await sinc(t)
      expect(s.bpo_item_fila!.map((x) => x.id)).toContain('bif-dele')
      expect(JSON.stringify(s)).not.toContain('TEXTO-interna_bpo')
    }
    expect((await sinc(adm)).bpo_item_fila!.map((x) => x.id)).toContain('bif-interno')
  })
})

describe('acesso revogado não volta sozinho', () => {
  it('revogar o login inteiro revoga cada empresa; convidar de novo dá só a do convite', async () => {
    const e = { nome: 'Vera Fictícia', email: 'vera.seg@exemplo.test', papel: 'socio' }
    const v = await convidarEAceitar(m, adm, { ...e, cliente_id: 'c1' })
    for (const cliente_id of ['c2', 'c3']) expect((await ferramenta(m.app, adm, 'conta_cliente.convidar', { ...e, cliente_id })).status).toBe(200)
    const contas = async () => Object.fromEntries((await banco()`select cliente_id, situacao from conta_cliente where escritorio_id = ${ESC} and login_id = ${v.login_id}`).map((x) => [x.cliente_id, x.situacao]))
    expect(await contas()).toEqual({ c1: 'ativa', c2: 'ativa', c3: 'ativa' })
    expect((await ferramenta(m.app, adm, 'conta_cliente.revogar', { login_id: v.login_id, motivo: 'Saiu do grupo' })).status).toBe(200)
    expect(await contas()).toEqual({ c1: 'revogada', c2: 'revogada', c3: 'revogada' })
    // As que ficaram ativas de uma revogação antiga também não voltam.
    await banco()`update conta_cliente set situacao = 'ativa' where escritorio_id = ${ESC} and login_id = ${v.login_id} and cliente_id = 'c3'`
    expect((await ferramenta(m.app, adm, 'conta_cliente.convidar', { ...e, cliente_id: 'c1' })).status).toBe(200)
    expect(await contas()).toEqual({ c1: 'convidada', c2: 'revogada', c3: 'revogada' })
  })
})

describe('nenhuma cópia nem leitura fica esquecida', () => {
  it('o armazenamento falhou ao apagar: a chave continua anotada, e a volta seguinte apaga', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia' })
    const chave = d.arq.chave_processamento as string
    await banco()`update documento_arquivo set gravacao = 'nao_pedida', processamento_expira_em = now() - interval '1 minute' where escritorio_id = ${ESC} and id = ${d.id}`
    const fora: Base = { ...base, objetos: { ...m.recursos.objetos, ler: m.recursos.objetos.ler.bind(m.recursos.objetos), apagar: async () => { throw new Error('fora do ar') } } as Base['objetos'] }
    await limpar(fora)
    expect((await doc(d.id)).arq.chave_processamento).toBe(chave)
    expect(await m.recursos.objetos.cabecalho(chave)).not.toBeNull()
    await limpar(base)
    expect((await doc(d.id)).arq.chave_processamento).toBeNull()
    expect(await m.recursos.objetos.cabecalho(chave)).toBeNull()
  })

  it('leitor ocupado não gasta tentativa; leitura parada é retomada; a que nunca termina para', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia' })
    const j = { escritorio_id: ESC, documento_id: d.id }
    const envelhecer = async (h: number) => {
      await banco()`alter table documento_arquivo disable trigger tocar`
      await banco()`update documento_arquivo set atualizado_em = now() - ${`${h} hours`}::interval where escritorio_id = ${ESC} and id = ${d.id}`
      await banco()`alter table documento_arquivo enable trigger tocar`
    }
    const pendente = async (h = 0, tentativas = 0) => {
      await banco()`update documento_arquivo set leitura_estado = 'pendente', leitura_tentativas = ${tentativas}, leitura_adiada = 0 where escritorio_id = ${ESC} and id = ${d.id}`
      await envelhecer(h)
    }
    await pendente()
    await lerDocumento(leitorQue(async () => { throw new LeitorOcupado('ocupado') }), j)
    expect((await doc(d.id)).arq).toMatchObject({ leitura_estado: 'pendente', leitura_tentativas: 0 })
    // Fora do ar também não gasta, e a espera cresce.
    const fila = async () => (await banco()`select extract(epoch from start_after - now())::int as em from pgboss.job where data->>'documento_id' = ${d.id} and state = 'created'`).map((y) => Number(y.em))
    await banco()`delete from pgboss.job where data->>'documento_id' = ${d.id}`
    const caido = leitorQue(async () => { throw new LeitorForaDoAr('sem resposta') })
    await lerDocumento(caido, j)
    expect((await doc(d.id)).arq).toMatchObject({ leitura_estado: 'pendente', leitura_tentativas: 0, leitura_adiada: 1 })
    expect((await fila())[0]).toBeGreaterThan(30)
    expect((await fila())[0]).toBeLessThanOrEqual(40)
    await banco()`delete from pgboss.job where data->>'documento_id' = ${d.id}`
    // Horas assim: aparece como falha por indisponibilidade, e o relógio devolve a pendente e lê.
    await banco()`update documento_arquivo set leitura_adiada = 11 where escritorio_id = ${ESC} and id = ${d.id}`
    await lerDocumento(caido, j)
    expect((await doc(d.id)).arq).toMatchObject({ leitura_estado: 'falhou', leitura_tentativas: 0, leitura: { indisponivel: true, erro: expect.stringContaining('fora do ar') } })
    expect(await fila()).toEqual([])
    await envelhecer(1)
    await retomarLeituras(base)
    expect((await pronto(d.id)).arq).toMatchObject({ leitura_estado: 'lida', leitura_adiada: 0 })
    // Outro erro conta e volta para a fila.
    await pendente()
    const quebra = leitorQue(async () => { throw new Error('caiu') })
    await expect(lerDocumento(quebra, j)).rejects.toThrow('caiu')
    expect((await doc(d.id)).arq).toMatchObject({ leitura_estado: 'pendente', leitura_tentativas: 1 })
    // O pedido se perdeu: o relógio acha e o worker lê.
    await banco()`delete from pgboss.job where data->>'documento_id' = ${d.id}`
    await pendente(1)
    expect(await retomarLeituras(base)).toBeGreaterThanOrEqual(1)
    expect((await pronto(d.id)).arq.leitura_estado).toBe('lida')
    // Doze vezes sem terminar: segue sem leitura, e não tenta mais.
    await banco()`delete from pgboss.job where data->>'documento_id' = ${d.id}`
    await pendente(0, 11)
    await lerDocumento(quebra, j)
    expect((await doc(d.id)).arq).toMatchObject({ leitura_estado: 'falhou', leitura_tentativas: 12 })
    // Esta falha é do arquivo: o relógio não a traz de volta.
    await envelhecer(1)
    await retomarLeituras(base)
    expect((await doc(d.id)).arq.leitura_estado).toBe('falhou')
  })

  it('byte nulo e metade de par não derrubam a gravação da leitura', async () => {
    const d = await subir(adm, 'extrato.ofx')
    await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${d.id}`
    await m.recursos.objetos.gravar(d.arq.chave_processamento, Buffer.from('<OFX><STMTTRN><DTPOSTED>20261002<TRNAMT>-1.00<NAME>PIX\0 FULANO</STMTTRN></BANKTRANLIST>'), 'application/x-ofx')
    await lerDocumento(base, { escritorio_id: ESC, documento_id: d.id })
    const r = (await ler(adm, 'documento.obter', { documento_id: d.id })).corpo.dados
    expect(r.extrato).toMatchObject({ a_conferir: 0, descartadas: [], lancamentos: [{ descricao: 'PIX FULANO', valor_centavos: -100, conferir: null }] })
    // O corte do trecho cai no meio de um emoji.
    await banco()`update documento_arquivo set leitura_estado = 'pendente' where escritorio_id = ${ESC} and id = ${d.id}`
    await lerDocumento(leitorQue(async () => ({ leitura: LEITURA, texto: `${'a'.repeat(1999)}😀b`, miniatura: null })), { escritorio_id: ESC, documento_id: d.id })
    expect((await doc(d.id)).metadados.texto_extraido).toHaveLength(2000)
  })

  it('extrato com sinal em dúvida e linha descartada: a resposta diz', async () => {
    const x = await enviar(m, adm, 'extrato.csv', { cliente_id: 'c2', bytes: Buffer.from('Data;Histórico;Valor;Tipo\n02/10/2026;a;-10,00;Crédito\n03/10/2026;b;5,00;Débito automático\nontem;c;1,00;D\n') })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: x.envio_id })
    await pronto(r.corpo.dados.documento_id)
    const e = (await ler(adm, 'documento.obter', { documento_id: r.corpo.dados.documento_id })).corpo.dados.extrato
    expect(e).toMatchObject({ total_lancamentos: 2, a_conferir: 1, descartadas: [{ motivo: 'data', linhas: 1, primeiras: [4] }], lancamentos: [{ valor_centavos: -1000, conferir: 'sinal_contraditorio' }, { valor_centavos: -500, conferir: null }] })
  })
})
