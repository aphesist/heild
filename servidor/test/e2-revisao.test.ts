import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { sha256Hex, canonizar } from '@heild/dominio'
import { avisarGravacoesParadas, TETO_SEM_ARMAZENAMENTO, varrer, type Base } from '@heild/arquivos'
import { criarApp } from '../src/app.ts'
import { config } from '../src/config.ts'
import { CAMPOS_DO_CLIENTE } from '@heild/dominio'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, lerLote, montarMundo, type Mundo } from './e2-ajuda.ts'

/** Os achados da revisão do PR da E2, um a um (docs/backend/entregas/BE-E2.md, "Achado → o que foi feito"). */
const ESC = 'esc-andrade'
let m: Mundo
let base: Base
let adm: string
/** Colaboradores com o c2 na carteira: um do Fiscal, um do DP. */
let fiscal: string
let dp: string
let gestora: string
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as Record<string, any>
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.gravacao !== 'pendente')
const ler = (t: string, nome: string, e: Record<string, unknown> = {}) => ferramenta(m.app, t, nome, e, { chave: null })
const sinc = async (t: string) => (await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })).json().tabelas as Record<string, Record<string, any>[]>
const op = (t: string, nome: string, ...argumentos: unknown[]) => operacao(m.app, t, { tipo: 'operacao', operacao: nome, argumentos })
const linha = (t: string, tabela: string, l: object) => operacao(m.app, t, { tipo: 'linhas', gravar: [{ tabela, linha: { criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), escritorio_id: ESC, ...l } }], remover: [] })
async function subir(t: string, nome: string, e: Record<string, unknown> = {}) {
  const x = await enviar(m, t, nome, { cliente_id: 'c2' })
  const r = await ferramenta(m.app, t, 'documento.registrar', { envio_id: x.envio_id, ...e })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return pronto(r.corpo.dados.documento_id)
}
async function conta(id: string, nome: string, papel: string, setores: [string, string][], carteira: string[]) {
  const sql = banco()
  const b = { escritorio_id: ESC, criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString() }
  await sql`insert into pessoa ${sql({ ...b, id: `pe-${id}`, nome, tipo: 'equipe' })}`
  await sql`insert into usuario ${sql({ ...b, id, pessoa_id: `pe-${id}`, nome, papel, email_login: `${id}@exemplo.test`, situacao: 'ativo', segundo_fator: false, preferencias: sql.json({}) } as never)}`
  for (const [setor_id, modo] of setores) await sql`insert into vinculo_setor ${sql({ ...b, id: `vs-${id}-${setor_id}`, usuario_id: id, setor_id, modo, vigente_de: '2026-01-01' })}`
  for (const c of carteira) await sql`insert into carteira_cliente ${sql({ ...b, id: `cc-${id}-${c}`, usuario_id: id, cliente_id: c })}`
  return entrar(m.app, { escritorio_id: ESC, usuario_id: id })
}

beforeAll(async () => {
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  await banco()`update escritorio set carteira_ligada = true where id = ${ESC}`
  fiscal = await conta('u-rev-fiscal', 'Fábio Fictício', 'colaborador', [['fiscal', 'execucao']], ['c2'])
  dp = await conta('u-rev-dp', 'Dalva Fictícia', 'colaborador', [['dp', 'execucao']], ['c2'])
  gestora = await conta('u-rev-gestora', 'Gilda Fictícia', 'gestor', [['fiscal', 'gestao']], ['c2'])
  await mkdir(path.join(m.pasta, ESC, 'R'), { recursive: true })
  expect((await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: 'R' }] })).status).toBe(200)
})
afterAll(async () => {
  await banco()`update escritorio set carteira_ligada = false where id = ${ESC}`
  await m?.parar()
})

describe('folha e holerite: só quem é do DP e o Administrador', () => {
  let holerite: Record<string, any>
  let guia: Record<string, any>
  beforeAll(async () => {
    holerite = await subir(adm, 'holerite-foto.png', { nome_arquivo: 'papel do joao.png' })
    guia = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia' })
    expect(holerite.tipo).toBe('holerite')
  })

  it('o Colaborador do Fiscal, com o cliente na carteira, não vê por porta nenhuma', async () => {
    const id = holerite.id as string
    for (const e of [{}, { cliente_id: 'c2' }, { busca: 'papel joao' }, { busca: 'salário' }, { tipo: 'holerite' }]) {
      const r = await ler(fiscal, 'documento.listar', { ...e, limite: 100 })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      expect(JSON.stringify(r.corpo), JSON.stringify(e)).not.toMatch(/papel do joao/)
      expect(r.corpo.dados.documentos.map((d: { tipo: string }) => d.tipo)).not.toContain('holerite')
    }
    for (const [nome, e] of [['documento.obter', { texto: true }], ['documento.obter_link', {}], ['documento.listar_entregas', {}]] as const) expect((await ler(fiscal, nome, { documento_id: id, ...e })).corpo.codigo, nome).toBe('NAO_ENCONTRADO')
    for (const [nome, e] of [
      ['documento.atualizar', { nome_arquivo: 'x.pdf' }], ['documento.classificar', { tipo: 'guia' }], ['documento.mover', { pasta: 'Interno' }], ['documento.arquivar', { motivo: 'teste de acesso' }],
      ['documento.registrar_entrega', { acao: 'visto' }], ['documento.enviar_cliente', {}],
    ] as const) expect((await ferramenta(m.app, fiscal, nome, { documento_id: id, ...e })).corpo.codigo, nome).toBe('NAO_ENCONTRADO')
    // Sincronização, resposta das escritas, porta genérica, Assistente e trilha.
    expect((await sinc(fiscal)).documento!.filter((d) => ['holerite', 'folha'].includes(d.tipo))).toEqual([])
    const g = await op(fiscal, 'documentos.atualizar', id, { competencia: '09/2026' })
    expect(g.status).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(g.corpo)).not.toMatch(/papel do joao/)
    const p = await ferramenta(m.app, fiscal, 'assistente.pedir', { texto: 'resuma este documento', anexos: { documento_id: id } })
    expect(p.corpo.codigo).toBe('DOCUMENTO_INEXISTENTE')
    const evs = await banco()`select setor_id from evento where escritorio_id = ${ESC} and texto like '%papel do joao%'`
    expect(evs.length).toBeGreaterThan(0)
    expect(evs.every((e) => e.setor_id === 'dp'), 'antes de saber o tipo, o evento não diz o nome').toBe(true)
    // O que é do trabalho dele continua lá.
    expect((await ler(fiscal, 'documento.obter_link', { documento_id: guia.id })).status).toBe(200)
  })

  it('membro e gestor do DP e o Administrador veem; o Gestor de outro setor, não', async () => {
    const gestorDp = await conta('u-rev-gestor-dp', 'Davi Fictício', 'gestor', [['dp', 'gestao']], ['c2'])
    for (const [quem, t, ve] of [['dp', dp, true], ['gestor do dp', gestorDp, true], ['adm', adm, true], ['gestora do fiscal', gestora, false]] as const) {
      expect((await ler(t, 'documento.listar', { cliente_id: 'c2', limite: 100 })).corpo.dados.documentos.some((d: { id: string }) => d.id === holerite.id), quem).toBe(ve)
      expect((await ler(t, 'documento.obter_link', { documento_id: holerite.id })).status === 200, quem).toBe(ve)
    }
  })

  it('suspeita de holerite, sem certeza, já fecha', async () => {
    await banco()`update documento set tipo = 'outro', extras = coalesce(extras, '{}'::jsonb) || '{"tipo_sugerido":"holerite","area":"documentos"}' where escritorio_id = ${ESC} and id = ${holerite.id}`
    expect((await ler(fiscal, 'documento.obter_link', { documento_id: holerite.id })).corpo.codigo).toBe('NAO_ENCONTRADO')
    await banco()`update documento set tipo = 'holerite' where escritorio_id = ${ESC} and id = ${holerite.id}`
  })
})

describe('quem não atende o cliente', () => {
  it('o Colaborador do mesmo escritório, fora da carteira, não abre nem mexe', async () => {
    const alheio = await conta('u-rev-fora', 'Fausto Fictício', 'colaborador', [['fiscal', 'execucao']], ['c3'])
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia', nome_arquivo: 'guia fora da carteira.pdf' })
    expect((await ler(alheio, 'documento.obter_link', { documento_id: d.id })).status).toBeGreaterThanOrEqual(403)
    expect(JSON.stringify((await ler(alheio, 'documento.listar', { busca: 'fora da carteira' })).corpo)).not.toContain(d.id)
    expect((await sinc(alheio)).documento!.map((x) => x.id)).not.toContain(d.id)
    for (const [nome, e] of [['documento.mover', { pasta: 'Interno' }], ['documento.classificar', { tipo: 'outro' }], ['documento.arquivar', { motivo: 'teste de acesso' }]] as const) expect((await ferramenta(m.app, alheio, nome, { documento_id: d.id, ...e })).status, nome).toBeGreaterThanOrEqual(403)
    expect(await doc(d.id)).toMatchObject({ tipo: 'guia', arquivado_em: null })
  })

  it('classificar pede o setor do tipo que sai e o do que entra', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia', nome_arquivo: 'guia do fiscal.pdf' })
    // O DP não reclassifica a guia do Fiscal, nem dizendo que o setor é o dele.
    for (const e of [{ tipo: 'folha' }, { tipo: 'outro' }, { tipo: 'outro', setor_id: 'dp' }]) expect((await ferramenta(m.app, dp, 'documento.classificar', { documento_id: d.id, ...e })).status, JSON.stringify(e)).toBe(403)
    // O Fiscal não manda para o tipo de outro setor.
    expect((await ferramenta(m.app, fiscal, 'documento.classificar', { documento_id: d.id, tipo: 'folha' })).status).toBe(403)
    expect((await doc(d.id)).tipo).toBe('guia')
    expect((await ferramenta(m.app, fiscal, 'documento.classificar', { documento_id: d.id, tipo: 'outro' })).status).toBe(200)
  })

  it('Gestor de carteira limitada não corta o login inteiro', async () => {
    const x = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Caio Fictício', email: 'caio.rev@exemplo.test', papel: 'financeiro' })
    const r = await ferramenta(m.app, gestora, 'conta_cliente.revogar', { login_id: x.login_id, motivo: 'Saiu da empresa' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(403)
    expect((await banco()`select situacao from login_cliente where escritorio_id = ${ESC} and id = ${x.login_id}`)[0]!.situacao).toBe('ativo')
  })
})

describe('o que torna visível ao cliente é a pessoa', () => {
  it('o leitor acha o tipo, mas a pasta visível fica só como sugestão', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { nome_arquivo: 'arquivo solto.pdf' })
    expect(d).toMatchObject({ tipo: 'guia', visivel_ao_cliente: false, extras: { pasta_sugerida: expect.stringContaining('Entregáveis') } })
    expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: d.id, tipo: 'guia' })).status).toBe(200)
    expect(await doc(d.id)).toMatchObject({ visivel_ao_cliente: true, extras: { pasta_sugerida: null } })
  })

  it('a pasta que a pessoa disse ao registrar fica: a leitura não troca', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { nome_arquivo: 'rascunho.pdf', pasta: 'trabalho interno' })
    expect(d).toMatchObject({ tipo: 'guia', visivel_ao_cliente: false, arq: { pasta: 'trabalho interno', pasta_fixada: true } })
    expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: d.id, tipo: 'guia' })).status).toBe(200)
    expect(await doc(d.id)).toMatchObject({ visivel_ao_cliente: false, arq: { pasta: 'trabalho interno' } })
  })
})

describe('envio', () => {
  it('o mesmo envio duas vezes na chamada não vira dois documentos', async () => {
    const socia = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Dora Fictícia', email: 'dora.rev@exemplo.test', papel: 'socio' })
    const e = await enviar(m, socia.token, 'nota.xml')
    const antes = (await banco()`select count(*)::int as n from documento where escritorio_id = ${ESC}`)[0]!.n
    const r = await ferramenta(m.app, socia.token, 'conversa.escrever_no_app', { corpo: 'Seguem', envios: [{ envio_id: e.envio_id }, { envio_id: e.envio_id }] })
    expect([r.status, r.corpo.codigo]).toEqual([409, 'ID_EM_USO'])
    expect((await banco()`select count(*)::int as n from documento where escritorio_id = ${ESC}`)[0]!.n).toBe(antes)
  })

  it('o worker confere o tamanho nos bytes, sem confiar na assinatura da URL', async () => {
    const e = await enviar(m, adm, 'extrato.ofx', { cliente_id: 'c2' })
    const [x] = await banco()`select chave from envio_arquivo where escritorio_id = ${ESC} and id = ${e.envio_id}`
    // O objeto trocado depois do PUT, por fora da URL assinada.
    await m.recursos.objetos.gravar(String(x!.chave), Buffer.concat([e.bytes, Buffer.from('\n')]), 'application/x-ofx')
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const d = await esperar(() => doc(r.corpo.dados.documento_id), (y) => y.arq.estado !== 'aguardando_conferencia')
    expect(d.arq).toMatchObject({ estado: 'recusado', motivo_recusa: expect.stringContaining('incompleto') })
  })

  it('só quem pediu a URL registra o envio', async () => {
    const e = await enviar(m, fiscal, 'das-10-2026.pdf', { cliente_id: 'c2' })
    expect((await ferramenta(m.app, adm, 'documento.registrar', { envio_id: e.envio_id })).corpo.codigo).toBe('NAO_ENCONTRADO')
    expect((await ferramenta(m.app, fiscal, 'documento.registrar', { envio_id: e.envio_id, tipo: 'guia' })).status).toBe(200)
  })
})

describe('app do cliente: área, BPO e portas', () => {
  const l: Record<string, { token: string; login_id: string }> = {}
  const lote = async () => (await banco()`select situacao, aprovacoes from bpo_lote where escritorio_id = ${ESC} and id = 'lt3'`)[0]!
  beforeAll(async () => {
    const c = (nome: string, email: string, mais: object = {}) => convidarEAceitar(m, adm, { cliente_id: 'c8', nome, email, papel: 'socio', servico: 'bpo_financeiro', ...mais })
    l.rogerio = await c('Rogério Almeida', 'rogerio.rev@exemplo.test')
    l.patricia = await c('Patrícia Almeida', 'patricia.rev@exemplo.test')
    l.outra = await c('Olga Fictícia', 'olga.rev@exemplo.test')
    l.rh = await convidarEAceitar(m, adm, { cliente_id: 'c8', nome: 'Rute Fictícia', email: 'rute.rev@exemplo.test', papel: 'rh', areas: ['folha'] })
  })

  it('a aprovação de duas pessoas pede dois logins, e o nome sai da sessão', async () => {
    await banco()`update bpo_lote set expira_em = now() + interval '1 day' where escritorio_id = ${ESC} and id = 'lt3'`
    const visto = await lerLote(m, l.rogerio!.token, 'lt3')
    const aprovar = (t: string, e: object = {}) => ferramenta(m.app, t, 'pagamento_lote.aprovar', { ...visto, ...e })
    // Pela porta genérica, com o nome de outra pessoa: não passa.
    expect((await op(l.rogerio!.token, 'bpo.lotes.aprovar', 'lt3', 'Patrícia Almeida')).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect((await aprovar(l.rogerio!.token, { nome: 'Patrícia Almeida' })).status).toBe(400)
    // Sem a área, ou sem estar entre os chamados.
    expect((await aprovar(l.rh!.token)).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
    expect((await aprovar(l.outra!.token)).corpo.codigo).toBe('NEGADO')
    const a = await aprovar(l.rogerio!.token)
    expect(a.corpo, JSON.stringify(a.corpo)).toMatchObject({ resultado: 'ok', dados: { situacao: 'parcial', aprovacoes: 1, aprovadores_necessarios: 2 } })
    // O mesmo login, mesmo que o nome dele mude no meio, não é a segunda pessoa.
    const nomes = (r: string, p: string) => banco()`update login_cliente set nome = case id when ${l.rogerio!.login_id} then ${r} else ${p} end where escritorio_id = ${ESC} and id in (${l.rogerio!.login_id}, ${l.patricia!.login_id})`
    await nomes('Patrícia Almeida', 'Patrícia de Outro Nome')
    expect((await aprovar(l.rogerio!.token)).corpo).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('já aprovou') })
    // Com dois acessos de mesmo nome, nenhum dos dois decide.
    await nomes('Patrícia Almeida', 'Patrícia Almeida')
    expect((await aprovar(l.rogerio!.token)).corpo.codigo).toBe('NEGADO')
    await nomes('Rogério Almeida', 'Patrícia Almeida')
    expect((await lote()).situacao).toBe('parcial')
    expect((await aprovar(l.patricia!.token)).corpo.dados).toMatchObject({ situacao: 'aprovado', aprovacoes: 2 })
    expect((await lote()).aprovacoes).toMatchObject([{ nome: 'Rogério Almeida', login_id: l.rogerio!.login_id }, { nome: 'Patrícia Almeida', login_id: l.patricia!.login_id }])
    // A tela recebe quem aprovou, sem o id do login.
    expect((await sinc(l.patricia!.token)).bpo_lote!.find((x) => x.id === 'lt3')!.aprovacoes.every((x: object) => !('login_id' in x))).toBe(true)
    expect((await ferramenta(m.app, l.patricia!.token, 'pagamento.liberar', { lote_id: 'lt3' })).corpo.dados.situacao).toBe('liberado')
  })

  it('o aceite das alçadas é do sócio', async () => {
    const sql = banco()
    await sql`insert into bpo_alcada ${sql({ escritorio_id: ESC, id: 'ba-rev', criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), cliente_id: 'c8', situacao: 'proposta', faixa1: 100, faixa2: 200, janela: 'manhã', pessoas: sql.json({}), proposta_por_id: 'u8', proposta_por_nome: 'Gestor' } as never)}`
    const fin = await convidarEAceitar(m, adm, { cliente_id: 'c8', nome: 'Fina Fictícia', email: 'fina.rev@exemplo.test', papel: 'financeiro', servico: 'bpo_financeiro', areas: ['bpo'] })
    expect((await ferramenta(m.app, fin.token, 'alcada.aceitar', { alcada_id: 'ba-rev', decisao: 'aceitar' })).corpo.codigo).toBe('NEGADO')
    expect((await ferramenta(m.app, l.outra!.token, 'alcada.aceitar', { alcada_id: 'ba-rev', decisao: 'aceitar' })).corpo.dados).toEqual({ alcada_id: 'ba-rev', situacao: 'vigente' })
    // O nome não diz quem é: fica o login, e a pessoa dele.
    expect((await banco()`select extras->'decidida_por' as por from bpo_alcada where escritorio_id = ${ESC} and id = 'ba-rev'`)[0]!.por).toMatchObject({ login_id: l.outra!.login_id, pessoa_id: expect.any(String) })
    expect((await sql`select aceito_por from bpo_alcada where escritorio_id = ${ESC} and id = 'ba-rev'`)[0]!.aceito_por).toBe('Olga Fictícia')
  })

  it('a área do login vale também para escrever', async () => {
    const t = l.rh!.token
    for (const [nome, e] of [['pedido.abrir', { tipo: 'certidao', campos: { qual: 'CND' } }], ['conversa.escrever_no_app', { corpo: 'Oi' }], ['pagamento_lote.recusar', { lote_id: 'lt3', motivo: 'não quero' }], ['pedido.cancelar', { pedido_id: 'x', motivo: 'não quero' }]] as const) {
      const r = await ferramenta(m.app, t, nome, e)
      expect(r.corpo.codigo, nome).toBe('FORA_DO_APP_CLIENTE')
    }
    expect((await ler(t, 'pedido.listar')).status).toBe(403)
  })

  it('pela porta genérica o login não grava nada: cartão, aviso, tela, BPO nem linha própria', async () => {
    const antes = async () => (await banco()`select (select count(*)::int from notificacao) as n, (select count(*)::int from registro_tela) as r, (select md5(string_agg(c::text, '' order by id)) from cartao_aprovacao c where escritorio_id = ${ESC}) as c, (select count(*)::int from evento where escritorio_id = ${ESC} and resultado = 'ok') as e, (select md5(string_agg(b::text, '' order by id)) from bpo_perfil b) as b`)[0]
    const [demo, com] = [await entrar(m.app, { escritorio_id: ESC, cliente_id: 'c8' }), l.rogerio!.token]
    const a = await antes()
    const tentar = (t: string): Promise<{ status: number; corpo: Record<string, any> }>[] => [
      op(t, 'cartoes.decidir', 'ca-lt1', 'aprovado'), op(t, 'cartoes.criar', { ferramenta: 'x', resumo_humano: 'x', pedido_por_tipo: 'usuario', pode_aprovar: [], status: 'pendente' }),
      linha(t, 'registro_tela', { id: 'rt-x', usuario_id: 'u1' }), linha(t, 'cartao_aprovacao', { id: 'ca-lt3', status: 'aprovado' }), linha(t, 'usuario', { id: 'u7', papel: 'administrador' }), linha(t, 'integrante', { id: 'i-fiscal', instrucoes: 'x' }),
    ]
    for (const t of [demo, com]) for (const r of await Promise.all(tentar(t))) expect(r.status, JSON.stringify(r.corpo)).toBeGreaterThanOrEqual(400)
    for (const r of await Promise.all([
      linha(com, 'notificacao', { id: 'nt-x', destinatario_tipo: 'todos', destinatario_ids: [], categoria: 'cliente', prioridade: 'normal', titulo: 'x', publicada_por_tipo: 'usuario', lida_por: [], quando: 'agora' }),
      linha(com, 'evento', { id: 'ev-x', nome: 'x', texto: 'Aprovei', ferramenta: 'conversa.responder' }), op(com, 'bpo.perfis.atualizar', 'bp-c8', { honorario: 1 }), op(com, 'bpo.lotes.atualizar', 'lt3', { situacao: 'aprovado' }),
      ferramenta(m.app, com, 'tarefa.criar', { titulo: 'x', setor_id: 'fiscal', cliente_id: 'c8' }),
    ])) expect(r.status, JSON.stringify(r.corpo)).toBeGreaterThanOrEqual(400)
    expect(await antes()).toEqual(a)
  })

  it('o login recebe só as tabelas e os campos da lista', async () => {
    await banco()`update conversa set etiquetas = ${['INADIMPLENTE']} where escritorio_id = ${ESC} and cliente_id = 'c8'`
    await banco()`update versao_perfil set motivo_versao = 'NOTA-INTERNA' where escritorio_id = ${ESC} and cliente_id = 'c8'`
    await banco()`insert into bpo_fornecedor (escritorio_id, id, cliente_id, nome, banco, risco) values (${ESC}, 'bf-mudou', 'c8', 'FORNECEDOR-EM-EXAME', 'banco novo', 'alterado')`
    for (const t of [l.rogerio!.token, l.rh!.token]) {
      const s = await sinc(t)
      expect(JSON.stringify(s)).not.toMatch(/INADIMPLENTE|NOTA-INTERNA|FORNECEDOR-EM-EXAME|arq:/)
      const extras = new Set(['extras', 'aguardando_detalhe', 'configuracao'])
      for (const [tabela, ls] of Object.entries(s)) {
        if (!ls.length) continue
        const campos = CAMPOS_DO_CLIENTE[tabela as keyof typeof CAMPOS_DO_CLIENTE]
        expect(campos, tabela).toBeTruthy()
        for (const x of ls) expect(Object.keys(x).filter((k) => !campos!.includes(k) && !(Array.isArray(x[k]) && !x[k].length) && !(k === 'extras' || (tabela === (k === 'configuracao' ? 'escritorio' : 'tarefa') && extras.has(k)))), tabela).toEqual([])
      }
      expect(s.usuario!.length).toBeGreaterThan(0)
      expect(s.escritorio![0]!.configuracao).toEqual({})
      // Para o lote dizer "fornecedor recorrente": só o nome, e só dos recorrentes. O banco e a conferência ficam.
      if (t === l.rogerio!.token) expect(s.bpo_fornecedor!.length).toBeGreaterThan(0)
      expect((s.bpo_fornecedor ?? []).every((x) => x.risco === 'recorrente' && !('banco' in x) && !('canal_confirmacao' in x))).toBe(true)
      expect(s.integrante ?? []).toEqual([])
    }
  })
})

describe('link compartilhado confere de novo quem compartilhou', () => {
  it('perdeu a área: o documento sai do link; holerite nunca entra', async () => {
    const x = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Téo Fictício', email: 'teo.rev@exemplo.test', papel: 'socio' })
    const g = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia', nome_arquivo: 'guia do link.pdf' })
    const f = await subir(adm, 'das-10-2026.pdf', { tipo: 'folha', nome_arquivo: 'guia da folha.pdf' })
    expect(f.visivel_ao_cliente).toBe(true)
    const r = await ferramenta(m.app, x.token, 'documento.compartilhar', { documento_ids: [g.id, f.id], destinatario_nome: 'Banco' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const abrir = async () => ((await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: /#(.+)$/.exec(r.corpo.dados.url)![1] } })).json().dados?.documentos ?? []).map((d: { nome_arquivo: string }) => d.nome_arquivo).sort()
    expect(await abrir()).toEqual(['guia da folha.pdf', 'guia do link.pdf'])
    await banco()`update conta_cliente set areas = ${['guias']} where escritorio_id = ${ESC} and login_id = ${x.login_id}`
    expect(await abrir()).toEqual(['guia do link.pdf'])
    await banco()`update documento set tipo = 'holerite' where escritorio_id = ${ESC} and id = ${g.id}`
    expect(await abrir()).toEqual([])
  })
})

describe('cartão que guarda uma ação', () => {
  it('ninguém escreve o próprio cartão para aprovar com o poder de outro', async () => {
    const comando = { tipo: 'operacao', operacao: 'usuarios.atualizar', argumentos: ['u-rev-fiscal', { papel: 'administrador' }], ids: [] }
    const forjado = {
      ferramenta: 'conta.usuario.salvar', argumentos: { rotulo: 'usuarios.atualizar', comando, confiavel: true }, argumentos_hash: sha256Hex(canonizar({ rotulo: 'usuarios.atualizar', comando })), resumo_humano: 'Conferir nota',
      pedido_por_tipo: 'integrante', pedido_por_id: 'i-fiscal', usuario_dono_id: 'u1', pode_aprovar: ['u-rev-fiscal'], status: 'pendente', expira_em: new Date(Date.now() + 3_600_000).toISOString(),
    }
    for (const t of [fiscal, adm]) {
      const r = await linha(t, 'cartao_aprovacao', { id: 'ca-forjado', ...forjado })
      expect([r.corpo.codigo, r.corpo.campo], JSON.stringify(r.corpo)).toEqual(['IMUTAVEL', 'cartao_aprovacao.argumentos_hash'])
    }
    expect((await op(fiscal, 'cartoes.criar', { id: 'ca-forjado', ...forjado })).corpo.codigo).toBe('USE_FERRAMENTA_TIPADA')
    expect(await banco()`select 1 from cartao_aprovacao where id = 'ca-forjado'`).toHaveLength(0)
    // Nem muda o que um cartão de verdade guarda, nem quem decide.
    const sql = banco()
    await sql`insert into cartao_aprovacao ${sql({ escritorio_id: ESC, id: 'ca-real', criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), ...forjado, argumentos: sql.json(forjado.argumentos), pode_aprovar: ['u1'] } as never)}`
    for (const mud of [{ pode_aprovar: ['u-rev-fiscal'] }, { argumentos: {} }, { argumentos_hash: null }, { status: 'aprovado' }]) expect((await linha(fiscal, 'cartao_aprovacao', { id: 'ca-real', ...mud })).status, JSON.stringify(mud)).toBeGreaterThanOrEqual(400)
    expect((await sql`select pode_aprovar, status, argumentos_hash from cartao_aprovacao where id = 'ca-real'`)[0]).toEqual({ pode_aprovar: ['u1'], status: 'pendente', argumentos_hash: forjado.argumentos_hash })
    await sql`delete from cartao_aprovacao where id = 'ca-real'`.catch(() => {})
  })
})

describe('cópias que não venciam', () => {
  it('a gravação que falhou tenta de novo depois de 6 horas, e o Administrador é avisado do que parou', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia', nome_arquivo: 'guia parada.pdf' })
    const [r] = await banco()`select id from raiz_armazenamento where escritorio_id = ${ESC} and localizacao = 'R'`
    const parar = (h: number) => banco()`update documento_arquivo set gravacao = 'falhou', gravacao_falhou_em = now() - ${`${h} hours`}::interval, criado_em = now() - interval '2 days', id_externo = null, caminho_origem = 'Heild/outra.pdf', chave_processamento = coalesce(chave_processamento, ${`tmp/processamento/${ESC}/x`}) where escritorio_id = ${ESC} and id = ${d.id}`
    await parar(1)
    await varrer(base, { escritorio_id: ESC, raiz_id: String(r!.id) })
    expect((await doc(d.id)).arq.gravacao).toBe('falhou')
    expect(await avisarGravacoesParadas(base)).toBe(1)
    // Uma vez por dia.
    expect(await avisarGravacoesParadas(base)).toBe(0)
    const [n] = await banco()`select destinatario_ids, titulo from notificacao where escritorio_id = ${ESC} and id like 'nt-arq-%'`
    expect(n!.destinatario_ids).toContain('u1')
    expect(n!.destinatario_ids).not.toContain('u-rev-fiscal')
    await parar(7)
    await varrer(base, { escritorio_id: ESC, raiz_id: String(r!.id) })
    expect((await pronto(d.id)).arq.gravacao).toBe('gravado')
  })

  it('abrir de novo não estica a vida da cópia de entrega', async () => {
    const d = await subir(adm, 'das-10-2026.pdf', { tipo: 'guia', nome_arquivo: 'guia da entrega.pdf' })
    await banco()`update documento_arquivo set chave_processamento = null where escritorio_id = ${ESC} and id = ${d.id}`
    expect((await ler(adm, 'documento.obter_link', { documento_id: d.id })).status).toBe(200)
    await banco()`update documento_arquivo set entrega_expira_em = now() + interval '2 days' where escritorio_id = ${ESC} and id = ${d.id}`
    const antes = (await doc(d.id)).arq.entrega_expira_em
    expect((await ler(adm, 'documento.obter_link', { documento_id: d.id })).status).toBe(200)
    expect((await doc(d.id)).arq.entrega_expira_em).toBe(antes)
  })

  it('sem armazenamento do escritório há um teto; a tela sabe', async () => {
    const h = await entrar(m.app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
    expect((await ler(h, 'armazenamento.obter')).corpo.dados).toMatchObject({ pronto_para_gravar: false, teto_sem_armazenamento: TETO_SEM_ARMAZENAMENTO })
    expect((await ler(adm, 'armazenamento.obter')).corpo.dados.pronto_para_gravar).toBe(true)
    const p = () => ler(h, 'documento.preparar_envio', { nome_arquivo: 'a.pdf', tipo_conteudo: 'application/pdf', tamanho_bytes: 1000 })
    expect((await p()).status).toBe(200)
    const sql = banco()
    const agora = new Date().toISOString()
    await sql`insert into documento ${sql({ escritorio_id: 'esc-horizonte', id: 'doc-cheio', criado_em: agora, atualizado_em: agora, tipo: 'outro', nome_arquivo: 'g.pdf', mime: 'application/pdf', tamanho_bytes: TETO_SEM_ARMAZENAMENTO.bytes, hash_sha256: 'x', backend_id: '', caminho: '', origem: 'upload_equipe', visivel_ao_cliente: false, versao: 1 } as never)}`
    await sql`insert into documento_arquivo ${sql({ escritorio_id: 'esc-horizonte', id: 'doc-cheio', pasta: 'x', estado: 'disponivel', gravacao: 'pendente' } as never)}`
    const r = await p()
    expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'REGRA_DE_NEGOCIO'])
    await sql`delete from documento_arquivo where id = 'doc-cheio'`
    await sql`update documento set arquivado_em = now() where id = 'doc-cheio'`
  })
})

describe('limite por endereço atrás do balanceador', () => {
  const antes = config.proxiesConfiaveis
  afterEach(() => void (config.proxiesConfiaveis = antes))
  const ver = (app: Mundo['app'], ip: string) => app.inject({ method: 'POST', url: '/v1/app-cliente/convite/ver', payload: { token: 'x'.repeat(43) }, headers: { 'x-forwarded-for': ip }, remoteAddress: '10.9.8.7' })
  async function esgotar(app: Mundo['app'], ip: string) {
    for (let i = 0; i < 500; i++) if ((await ver(app, ip)).json().codigo === 'LIMITE_TAXA') return true
    return false
  }
  it('o X-Forwarded-For só vale vindo de um proxy da lista', async () => {
    config.proxiesConfiaveis = ['10.9.8.0/24']
    const atras = criarApp({ logs: false, relogios: false })
    expect(await esgotar(atras, '203.0.113.1')).toBe(true)
    expect((await ver(atras, '203.0.113.2')).json().codigo).toBe('CODIGO_INVALIDO')
    await atras.close()
    config.proxiesConfiaveis = []
    const direto = criarApp({ logs: false, relogios: false })
    expect(await esgotar(direto, '203.0.113.3')).toBe(true)
    // Sem a lista, forjar o cabeçalho não dá um limite novo.
    expect((await ver(direto, '203.0.113.4')).json().codigo).toBe('LIMITE_TAXA')
    await direto.close()
  })
})
