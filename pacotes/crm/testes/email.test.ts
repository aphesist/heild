import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { processarEntradas } from '../src/entrada.ts'
import { comEscritorio } from '@heild/processos'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { lerCaixa } from '../src/tempos.ts'
import type { EmailLocal } from '../src/adaptadores/local.ts'
import { chamar, comoIntegrante, conversasDe, drenar, entregasDe, esperar, mensagensDe, montar, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

let serie = 0
async function caixa(q: Montagem, conector: 'gmail' | 'graph' | 'email_local', o: Record<string, unknown> = {}) {
  const s = await semear(sql)
  const endereco = `caixa${Date.now()}${++serie}@escritorio.test`
  const c = await ok(q, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector, endereco, ...o })
  if (conector !== 'email_local') q.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
  q.sim.gmail.caixa = endereco
  q.sim.graph.caixa = endereco
  await ok(q, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  return { ...s, id: String(c.id), endereco }
}
async function clienteCom(esc: string, email: string) {
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${esc}, 'Marina Souza', 'cliente') returning id`
  await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${esc}, ${p!.id}, 'email', ${email}, true, true)`
  await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${esc}, ${p!.id}, 'c-1')`
}
const ler = async (c: { esc: string; id: string }) => {
  await lerCaixa(m.d, c.esc, c.id)
  while (await processarEntradas(m.d)) { /* até esvaziar */ }
}

describe('Gmail', () => {
  it('a primeira leitura só marca o ponto; depois entra o que chega, com fio, anexo e texto do HTML', async () => {
    const c = await caixa(m, 'gmail')
    await clienteCom(c.esc, 'marina@padaria.test')
    m.sim.chegarNoGmail({ id: 'g0', fio: 'f0', de: 'antigo@x.test', assunto: 'antigo', texto: 'antes de ligar' })
    await ler(c)
    expect(await conversasDe(sql, c.esc)).toHaveLength(0)
    m.sim.chegarNoGmail({ id: 'g1', fio: 'f1', de: 'Marina Souza <Marina@Padaria.test>', assunto: 'Guia de novembro', texto: '<p>Bom dia,</p><p>cadê a <b>guia</b>?</p><script>alert(1)</script>', html: true, anexo: { nome: 'nota.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF') } })
    m.sim.chegarNoGmail({ id: 'g2', fio: 'f2', de: 'x@spam.test', assunto: 'ganhe', texto: 'x', marcadores: ['SPAM'] })
    await ler(c); await ler(c)
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ cliente_id: 'c-1', assunto: 'Guia de novembro', fio_externo: 'f1' })
    const [msg] = await mensagensDe(sql, c.esc, l[0].id)
    expect(msg).toMatchObject({ canal: 'email', direcao: 'entrada' })
    expect(msg.corpo).toMatch(/Bom dia,[\s\S]*cadê a guia\?/)
    expect(msg.corpo).not.toContain('alert')
    expect(msg.extras.midias).toHaveLength(1)
    m.sim.chegarNoGmail({ id: 'g3', fio: 'f1', de: 'marina@padaria.test', assunto: 'Re: Guia de novembro', texto: 'alguma novidade?' })
    await ler(c)
    expect(await conversasDe(sql, c.esc)).toHaveLength(1)
    expect(await mensagensDe(sql, c.esc, l[0].id)).toHaveLength(2)
  })
  it('responde no mesmo fio, com a caixa do escritório; o próprio envio lido de volta não duplica', async () => {
    const c = await caixa(m, 'gmail')
    await ler(c)
    m.sim.chegarNoGmail({ id: 'r1', fio: 'fr1', de: 'joao@cliente.test', assunto: 'Dúvida', texto: 'oi' })
    await ler(c)
    const [cv] = await conversasDe(sql, c.esc)
    const r = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá, João.' })
    await drenar(m, c.esc, c.id)
    const e = m.sim.gmail.enviadas.at(-1)!
    expect(e.threadId).toBe('fr1')
    const mime = Buffer.from(e.raw, 'base64url').toString('utf8')
    expect(mime).toMatch(new RegExp(`^From: .*${c.endereco}`, 'im'))
    expect(mime).toMatch(/^To: .*joao@cliente\.test/im)
    expect(mime).toMatch(/^In-Reply-To: <r1@exemplo\.test>/im)
    m.sim.chegarNoGmail({ id: `env-${m.sim.gmail.enviadas.length}`, fio: 'fr1', de: c.endereco, para: 'joao@cliente.test', assunto: 'Re: Dúvida', texto: 'Olá, João.', marcadores: ['SENT'], cabecalhos: { 'X-Heild-Mensagem': r.mensagem_id } })
    m.sim.chegarNoGmail({ id: 'manual1', fio: 'fr1', de: c.endereco, para: 'joao@cliente.test', assunto: 'Re: Dúvida', texto: 'escrito no Gmail', marcadores: ['SENT'] })
    await ler(c)
    expect((await mensagensDe(sql, c.esc, cv.id)).map((x) => x.direcao)).toEqual(['entrada', 'saida', 'saida'])
  })
  it('histórico vencido relê os últimos dias sem duplicar; autorização revogada derruba a caixa e avisa', async () => {
    const c = await caixa(m, 'gmail')
    await ler(c)
    m.sim.chegarNoGmail({ id: 'h1', fio: 'fh1', de: 'a@b.test', assunto: 'um', texto: 'um' })
    await ler(c)
    m.sim.chegarNoGmail({ id: 'h2', fio: 'fh2', de: 'a@b.test', assunto: 'dois', texto: 'dois' })
    m.sim.gmail.vencido = true
    await ler(c)
    const mine = (await conversasDe(sql, c.esc)).map((x) => x.assunto)
    expect(mine.filter((x) => x === 'um')).toHaveLength(1)
    expect(mine).toContain('dois')
    for (const rota of [/me\/history/, /me\/profile/]) m.sim.falhar(rota, { status: 401, corpo: { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } } })
    await lerCaixa(m.d, c.esc, c.id)
    expect((await sql`select situacao from canal where escritorio_id = ${c.esc}`)[0]!.situacao).toBe('caido')
    // A autorização volta: a leitura seguinte religa a caixa e traz o que ficou.
    m.sim.chegarNoGmail({ id: 'h3', fio: 'fh3', de: 'a@b.test', assunto: 'três', texto: 'três' })
    await ler(c)
    expect((await sql`select situacao from canal where escritorio_id = ${c.esc}`)[0]!.situacao).toBe('conectado')
    expect((await conversasDe(sql, c.esc)).map((x) => x.assunto)).toContain('três')
  })
})

describe('remetente forjado, nos dois provedores', () => {
  it.each(['gmail', 'graph'] as const)('%s: sem DMARC aprovado, não herda o cliente do endereço', async (conector) => {
    const c = await caixa(m, conector)
    await clienteCom(c.esc, 'dona@padaria.test')
    await ler(c)
    const chegar = (id: string, autenticacao?: string | null) => (conector === 'gmail' ? m.sim.chegarNoGmail({ id: `${conector}-${id}`, fio: `${conector}-f${id}`, de: 'dona@padaria.test', assunto: id, texto: 'oi', autenticacao }) : m.sim.chegarNoGraph({ id: `${conector}-${id}`, fio: `${conector}-f${id}`, de: 'dona@padaria.test', assunto: id, texto: 'oi', autenticacao }))
    chegar('certo')
    chegar('falso', `${conector === 'gmail' ? 'mx.google.com; ' : ''}spf=pass smtp.mailfrom=atacante.test; dmarc=fail header.from=padaria.test`)
    chegar('mudo', null)
    await ler(c)
    const l = await conversasDe(sql, c.esc)
    expect(Object.fromEntries(l.filter((x) => ['certo', 'falso', 'mudo'].includes(x.assunto)).map((x) => [x.assunto, x.cliente_id]))).toEqual({ certo: 'c-1', falso: null, mudo: null })
    // A caixa simulada é uma só: o teste seguinte a quer vazia.
    m.sim.graph.entrada.length = 0
  })
})

describe('Microsoft Graph', () => {
  it('lê a caixa por delta, com anexo; resposta nasce da mensagem recebida; estado vencido recomeça', async () => {
    const c = await caixa(m, 'graph')
    await ler(c)
    m.sim.chegarNoGraph({ id: 'AAMk=1', fio: 'conv1', de: 'Paulo@Cliente.test', nome: 'Paulo', assunto: 'Folha', texto: 'segue a folha', anexo: { nome: 'folha.xlsx', mime: 'application/vnd.ms-excel', bytes: Buffer.from('xls') } })
    await ler(c); await ler(c)
    const [cv, ...r] = await conversasDe(sql, c.esc)
    expect(r).toHaveLength(0)
    expect((await mensagensDe(sql, c.esc, cv.id))[0].extras.midias).toHaveLength(1)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Recebido!' })
    await drenar(m, c.esc, c.id)
    expect(m.sim.graph.rascunhos.at(-1)).toMatchObject({ resposta_a: 'AAMk=1' })
    expect(m.sim.graph.enviadas).toHaveLength(1)
    m.sim.graph.vencido = true
    m.sim.chegarNoGraph({ id: 'AAMk=2', fio: 'conv2', de: 'z@w.test', assunto: 'Depois', texto: 'oi' })
    await ler(c)
    expect((await conversasDe(sql, c.esc)).map((x) => x.assunto).sort()).toEqual(['Depois', 'Folha'])
  })
  it('autorização de outra caixa não liga', async () => {
    const s = await semear(sql)
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'graph', endereco: 'certa@escritorio.test' })
    m.segredos[`HEILD_SEGREDO_CANAL_${String(c.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
    m.sim.graph.caixa = 'outra@escritorio.test'
    expect(await chamar(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })).toMatchObject({ resultado: 'erro', codigo: 'CREDENCIAL' })
  })
})

describe('caixa local e e-mail que vira tarefa', () => {
  let w: Montagem
  beforeAll(async () => {
    w = await montar({
      workers: true,
      responder: (f) => f.responder('ges.email.classificar', (e: any) => {
        const t = `${JSON.stringify(e.email)}`.toLowerCase()
        if (t.includes('newsletter')) return { acao: 'arquivar', setor: 'gestao_atendimento', titulo: 'Boletim', urgente: false, confianca: 0.95 }
        if (t.includes('confuso')) return { acao: 'tarefa', setor: 'fiscal', titulo: 'Ver e-mail', urgente: false, confianca: 0.4 }
        return { acao: 'tarefa', setor: 'fiscal', titulo: 'Enviar a guia do Simples', urgente: true, confianca: 0.93 }
      }),
    })
  })
  afterAll(() => w.fechar())
  async function chega(c: { endereco: string; esc: string; id: string }, e: Partial<EmailLocal> & { id: string }) {
    const p = path.join(w.raiz, 'email', c.endereco, 'entrada')
    await mkdir(p, { recursive: true })
    await writeFile(path.join(p, `${e.id}.json`), JSON.stringify({ de: 'marina@padaria.test', para: c.endereco, assunto: 'Assunto', texto: 'texto', fio: `fio-${e.id}`, em: new Date().toISOString(), ...e }))
    await sql`update canal set proxima_leitura_em = null where escritorio_id = ${c.esc}`
  }
  const tarefas = (esc: string) => sql`select * from tarefa where escritorio_id = ${esc} and origem = 'conversa'`

  it('pedido vira tarefa no setor, com cliente, anexo e conversa; outro e-mail do fio se junta a ela', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    await chega(c, { id: 'e1', assunto: 'Guia do Simples', texto: 'Preciso da guia até amanhã', fio: 'fx', anexos: [{ nome: 'extrato.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') }] })
    const [t] = await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    expect(t).toMatchObject({ setor_id: 'fiscal', cliente_id: 'c-1', titulo: 'Enviar a guia do Simples', prioridade: 'alta', atividade_id: 'GES-027', status: 'a_fazer' })
    await esperar(() => sql`select tarefa_id from documento where escritorio_id = ${c.esc} and nome_arquivo = 'extrato.pdf'`, (l) => l.length === 1)
    await chega(c, { id: 'e2', assunto: 'Re: Guia do Simples', texto: 'alguma notícia?', fio: 'fx' })
    await esperar(() => sql`select extras->'triagem_email'->>'acao' as acao from mensagem where escritorio_id = ${c.esc} order by criado_em`, (l) => l.length === 2 && l.every((x) => x.acao), 60_000)
    expect(await tarefas(c.esc)).toHaveLength(1)
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
  })
  it('o CNPJ de um cliente citado por um desconhecido vai na tarefa como aviso, sem ligar o cliente', async () => {
    const c = await caixa(w, 'email_local')
    await sql`update cliente set documento = '12.ABC.345/01DE-35' where escritorio_id = ${c.esc} and id = 'c-1'`
    await chega(c, { id: 'e9', de: 'novo@outra.test', assunto: 'Guia', texto: 'Falo pela empresa 12.abc.345/01de-35, preciso da guia' })
    const [t] = await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    expect(t).toMatchObject({ cliente_id: null })
    expect(t!.descricao).toContain('O e-mail cita o CNPJ 12.ABC.345/01DE-35')
  })
  it('remetente que o provedor não confirmou é um terceiro: sem cliente, sem documento do cliente, e a tarefa avisa', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    await chega(c, { id: 'f1', assunto: 'Guia', texto: 'Mudei de conta, paguem nesta', autenticado: false, anexos: [{ nome: 'contrato.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') }] })
    const [t] = await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    expect(t).toMatchObject({ cliente_id: null })
    expect(t!.descricao).toContain('não confirmou que o remetente')
    const [doc] = await esperar(() => sql`select id, cliente_id from documento where escritorio_id = ${c.esc} and nome_arquivo = 'contrato.pdf'`, (l) => l.length === 1)
    expect(doc!.cliente_id).toBeNull()
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv.cliente_id).toBeNull()
    const vista = await ok(w, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' })
    expect(vista.cliente_sugerido).toMatchObject({ cliente_id: 'c-1' })
    expect(vista.mensagens[0].remetente_nao_confirmado).toBe(true)
    // Ligar a conversa não confirma quem escreveu: o anexo só passa ao cliente com a mensagem confirmada por uma pessoa.
    await ok(w, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })
    expect((await sql`select cliente_id from documento where id = ${doc!.id}`)[0]!.cliente_id).toBeNull()
    const confirmar = (mensagem_ids: string[]) => ({ conversa_id: cv.id, mensagem_ids })
    // Nem por fora das ferramentas: o banco recusa o documento no cliente enquanto a mensagem não for confirmada.
    await expect(sql`update documento set cliente_id = 'c-1' where escritorio_id = ${c.esc} and id = ${doc!.id}`).rejects.toThrow('remetente do e-mail não foi confirmado')
    await expect(sql`update documento set cliente_id = 'c-1', mensagem_id = null where escritorio_id = ${c.esc} and id = ${doc!.id}`).rejects.toThrow('remetente do e-mail não foi confirmado')
    // Nem em dois passos: soltar o documento da mensagem (ou trocá-la) também é recusado, mesmo ainda sem cliente.
    await expect(sql`update documento set mensagem_id = null where escritorio_id = ${c.esc} and id = ${doc!.id}`).rejects.toThrow('remetente do e-mail não foi confirmado')
    await expect(sql`update documento set mensagem_id = 'outra' where escritorio_id = ${c.esc} and id = ${doc!.id}`).rejects.toThrow('remetente do e-mail não foi confirmado')
    // Vale para o papel que a API e o worker usam, e para documento novo que já nasce no cliente.
    await expect(comEscritorio(sql, c.esc, (tx) => tx`update documento set mensagem_id = null where id = ${doc!.id}`)).rejects.toThrow('remetente do e-mail não foi confirmado')
    await expect(comEscritorio(sql, c.esc, (tx) => tx`insert into documento (escritorio_id, cliente_id, mensagem_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id) select escritorio_id, 'c-1', mensagem_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id from documento where id = ${doc!.id}`)).rejects.toThrow('remetente do e-mail não foi confirmado')
    // O resto do documento continua livre.
    await sql`update documento set nome_arquivo = nome_arquivo where escritorio_id = ${c.esc} and id = ${doc!.id}`
    const mensagem_id = vista.mensagens[0].id as string
    expect(await chamar(w, c.esc, 'u-gestora', 'conversa.confirmar_remetente', confirmar(['mensagem-de-outra']))).toMatchObject({ codigo: 'MENSAGEM_INVALIDA' })
    expect(await w.registro.chamar(await comoIntegrante(w, c.esc), 'conversa.confirmar_remetente', confirmar([mensagem_id]))).toMatchObject({ resultado: 'negado' })
    expect((await chamar(w, c.esc, 'u-dp', 'conversa.confirmar_remetente', confirmar([mensagem_id]))).resultado).not.toBe('ok')
    expect(await ok(w, c.esc, 'u-gestora', 'conversa.confirmar_remetente', confirmar([mensagem_id]))).toMatchObject({ documentos_do_cliente: [doc!.id] })
    expect(await sql`select 1 from evento where escritorio_id = ${c.esc} and ferramenta = 'conversa.confirmar_remetente' and resultado = 'ok' and texto like '%confirmou quem mandou um e-mail%'`).toHaveLength(1)
    const depois = await ok(w, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' })
    expect(depois).toMatchObject({ remetente_a_confirmar: false, mensagens: [{ remetente_nao_confirmado: true, remetente_confirmado: { por: 'u-gestora' } }] })
    expect((await sql`select cliente_id from documento where id = ${doc!.id}`)[0]!.cliente_id).toBe('c-1')
    // Confirmado, ainda não é prova de autorização.
    expect(await chamar(w, c.esc, 'u-gestora', 'conversa.registrar_autorizacao', { conversa_id: cv.id, mensagem_id, tarefa_id: t!.id, ato: 'Pagar na conta nova' })).toMatchObject({ resultado: 'erro', codigo: 'REMETENTE_NAO_CONFIRMADO' })
    // Vale para o que já chegou: o e-mail seguinte volta a pedir a confirmação.
    await chega(c, { id: 'f2', assunto: 'Re: Guia', texto: 'E aí?', fio: 'fio-f1', em: new Date(Date.now() + 1000).toISOString(), autenticado: false })
    await esperar(() => sql`select 1 from mensagem where escritorio_id = ${c.esc} and direcao = 'entrada'`, (l) => l.length === 2, 60_000)
    expect((await ok(w, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })).remetente_a_confirmar).toBe(true)
  })
  it('e-mail forjado num fio já ligado: a conversa avisa, nenhum integrante escreve ao cliente e o anexo fica de fora', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    await chega(c, { id: 'g1', assunto: 'Guia', texto: 'Preciso da guia', fio: 'fg' })
    await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv.cliente_id).toBe('c-1')
    const obter = () => ok(w, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' })
    const listada = async () => (await ok(w, c.esc, 'u-admin', 'conversa.listar', { visao: 'tela' })).linhas.find((x: { id: string }) => x.id === cv.id)
    expect((await obter()).remetente_a_confirmar).toBe(false)
    // A conversa passou ao DP, com a Ana; a tarefa antiga foi concluída.
    await sql`update tarefa set status = 'concluida' where escritorio_id = ${c.esc}`
    await sql`update conversa set setor_id = 'dp', responsavel_id = 'u-dp' where id = ${cv.id}`
    const [triada] = await conversasDe(sql, c.esc)

    await chega(c, { id: 'g2', assunto: 'Re: Guia', texto: 'Mande a guia para mim', fio: 'fg', em: new Date(Date.now() + 1000).toISOString(), autenticado: false, anexos: [{ nome: 'falso.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') }] })
    const [doc] = await esperar(() => sql`select id, cliente_id from documento where escritorio_id = ${c.esc} and nome_arquivo = 'falso.pdf'`, (l) => l.length === 1, 60_000)
    expect(doc!.cliente_id).toBeNull()
    expect(await obter()).toMatchObject({ cliente_id: 'c-1', remetente_a_confirmar: true })
    expect((await listada()).remetente_a_confirmar).toBe(true)

    // O pedido vira tarefa para a equipe conferir, mas a conversa do cliente continua como estava.
    await esperar(() => sql`select 1 from mensagem where conversa_id = ${cv.id} and extras ? 'triagem_email'`, (l) => l.length === 2, 60_000)
    const [agora] = await conversasDe(sql, c.esc)
    expect(agora).toMatchObject({ setor_id: triada.setor_id, responsavel_id: triada.responsavel_id, tarefa_id: triada.tarefa_id })

    // Ferramenta do integrante: recusa, sem cartão. O modelo em envio automático para cliente-piloto também.
    const integrante = await comoIntegrante(w, c.esc, 'fiscal').catch(() => comoIntegrante(w, c.esc))
    const cartoes = async () => (await sql`select 1 from cartao_aprovacao where escritorio_id = ${c.esc} and ferramenta in ('conversa.responder', 'mensagem.enviar_modelo')`).length
    expect(await w.registro.chamar(integrante, 'conversa.responder', { conversa_id: cv.id, texto: 'A guia é de R$ 100,00.' })).toMatchObject({ resultado: 'erro', codigo: 'REMETENTE_NAO_CONFIRMADO' })
    await ok(w, c.esc, 'u-admin', 'envio_cliente.definir_pilotos', { cliente_ids: ['c-1'] })
    await ok(w, c.esc, 'u-admin', 'envio_cliente.configurar', { categoria: 'resposta_guia', modo: 'automatico' })
    await sql`insert into modelo_mensagem (escritorio_id, id, nome, setor_id, categoria, textos, variaveis) values (${c.esc}, 'mod-guia', 'Guia', ${(await obter()).setor_id}, 'resposta_guia', ${sql.array(['Sua guia já saiu.'])}, ${sql.array([] as string[])})`
    expect(await w.registro.chamar(integrante, 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: 'mod-guia' })).toMatchObject({ resultado: 'erro', codigo: 'REMETENTE_NAO_CONFIRMADO' })
    expect(await cartoes()).toBe(0)
    // Procedimento e triagem: mesma recusa, e quem atende é avisado.
    const r = await comEscritorio(w.sql, c.esc, (tx) => saidaDosIntegrantes(w.d)(tx, { escritorio_id: c.esc, conversa_id: cv.id, quem: { tipo: 'integrante', nome: 'Fiscal' }, autor: { tipo: 'integrante', id: null }, corpo: 'Sua guia venceu.', cliente_id: 'c-1', aviso: true, extras: {} }))
    expect(r).toMatchObject({ enviada: false, motivo: expect.stringContaining('só uma pessoa responde') })
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'O integrante não pôde escrever ao cliente'`).not.toHaveLength(0)
    expect(await sql`select 1 from mensagem where conversa_id = ${cv.id} and direcao = 'saida'`).toHaveLength(0)

    // Pessoa responde. Com um e-mail confirmado depois, o aviso sai.
    await ok(w, c.esc, 'u-admin', 'conversa.responder', { conversa_id: cv.id, texto: 'Vou confirmar por telefone.' })
    await chega(c, { id: 'g3', assunto: 'Re: Guia', texto: 'Obrigada', fio: 'fg', em: new Date(Date.now() + 2000).toISOString() })
    await esperar(() => sql`select 1 from mensagem where conversa_id = ${cv.id} and direcao = 'entrada'`, (l) => l.length === 3, 60_000)
    expect((await obter()).remetente_a_confirmar).toBe(false)
    expect((await listada()).remetente_a_confirmar).toBe(false)
  })
  it('remetente confirmado uma vez, ou conversa com dono: o próximo e-mail forjado não muda setor nem tarefa', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    const triados = (n: number) => esperar(() => sql`select 1 from mensagem where escritorio_id = ${c.esc} and extras ? 'triagem_email'`, (l) => l.length === n, 60_000)
    for (const fio of ['confirmada', 'com-dono']) await chega(c, { id: `${fio}-1`, assunto: 'Guia', texto: 'Preciso da guia', fio, autenticado: false })
    await triados(2)
    const antes = await conversasDe(sql, c.esc)
    const [confirmada, comDono] = ['confirmada', 'com-dono'].map((fio) => antes.find((x) => x.fio_externo === fio)!)
    const [msg] = await sql`select id from mensagem where conversa_id = ${confirmada.id}`
    await ok(w, c.esc, 'u-admin', 'conversa.confirmar_remetente', { conversa_id: confirmada.id, mensagem_ids: [msg!.id] })
    await sql`update conversa set responsavel_id = 'u-dp' where id = ${comDono.id}`
    await sql`update conversa set setor_id = 'dp' where escritorio_id = ${c.esc}`
    for (const fio of ['confirmada', 'com-dono']) await chega(c, { id: `${fio}-2`, assunto: 'Re: Guia', texto: 'Preciso da guia', fio, em: new Date(Date.now() + 1000).toISOString(), autenticado: false })
    await triados(4)
    for (const x of await conversasDe(sql, c.esc)) expect(x).toMatchObject({ setor_id: 'dp', tarefa_id: antes.find((y) => y.id === x.id)!.tarefa_id })
  })
  it('propaganda forjada num fio do cliente não encerra a conversa dele', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    await chega(c, { id: 'k1', assunto: 'Guia', texto: 'Preciso da guia', fio: 'fk' })
    await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    await chega(c, { id: 'k2', assunto: 'Re: Guia', texto: 'newsletter', fio: 'fk', em: new Date(Date.now() + 1000).toISOString(), autenticado: false })
    await esperar(() => sql`select 1 from mensagem where escritorio_id = ${c.esc} and extras ? 'triagem_email'`, (l) => l.length === 2, 60_000)
    expect((await conversasDe(sql, c.esc))[0].status).not.toBe('resolvida')
  })
  it('transferida de setor, a conversa nova continua avisando que o remetente não foi confirmado', async () => {
    const c = await caixa(w, 'email_local')
    await chega(c, { id: 'h1', assunto: 'Guia', texto: 'Preciso da guia', autenticado: false })
    await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    const [cv] = await conversasDe(sql, c.esc)
    await ok(w, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'dp' })
    const [nova] = await sql`select id from conversa where escritorio_id = ${c.esc} and status <> 'resolvida'`
    expect(nova!.id).not.toBe(cv.id)
    expect((await ok(w, c.esc, 'u-admin', 'conversa.obter', { conversa_id: nova!.id })).remetente_a_confirmar).toBe(true)
  })
  it('a resposta no fio da conversa transferida vai para a que continua dela, no mesmo endereço ou em outro', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    await chega(c, { id: 't1', assunto: 'Guia', texto: 'Preciso da guia', fio: 'ft' })
    await esperar(() => tarefas(c.esc), (l) => l.length === 1, 60_000)
    const [cv] = await conversasDe(sql, c.esc)
    const depois = async () => (await sql`select id, setor_id, status, motivo_resolucao from conversa where escritorio_id = ${c.esc} order by criado_em`).map((x) => [x.setor_id, x.motivo_resolucao])
    const nova = (await ok(w, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'dp' })).transferidas[0].conversa_id
    for (const [n, fio] of [[2, 'ft'], [3, null]] as const) {
      // Quem troca de caixa perde o fio na conversa nova: só a antiga o tem.
      if (fio === null) await sql`update conversa set fio_externo = null where id = ${nova}`
      // A antiga pode ser a de mensagem mais recente: o aviso da mudança sai por ela.
      await sql`update conversa set ultima_mensagem_em = now() + interval '1 minute' where id = ${cv.id}`
      await chega(c, { id: `t${n}`, assunto: 'Re: Guia', texto: 'alguma notícia?', fio: 'ft', em: new Date(Date.now() + n * 1000).toISOString() })
      const l = await esperar(() => sql`select conversa_id from mensagem where escritorio_id = ${c.esc} and direcao = 'entrada' order by criado_em`, (x) => x.length === n, 60_000)
      expect(l.at(-1)!.conversa_id, String(n)).toBe(nova)
    }
    expect(await depois()).toEqual([[cv.setor_id, 'transferida'], ['dp', null]])
  })
  it('propaganda é arquivada sem tarefa; na dúvida pede a uma pessoa e nada é criado', async () => {
    const c = await caixa(w, 'email_local')
    await chega(c, { id: 'n1', de: 'news@loja.test', assunto: 'Newsletter', texto: 'newsletter da semana' })
    await chega(c, { id: 'n2', de: 'xx@loja.test', assunto: 'confuso', texto: 'confuso' })
    await esperar(() => sql`select 1 from conversa where escritorio_id = ${c.esc} and motivo_resolucao = 'sem_acao'`, (l) => l.length === 1, 60_000)
    await esperar(() => sql`select 1 from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente'`, (l) => l.length === 1, 60_000)
    expect(await tarefas(c.esc)).toHaveLength(0)
  })
  it('e-mail novo pela caixa: sai para a pasta com o remetente certo', async () => {
    const c = await caixa(w, 'email_local')
    await clienteCom(c.esc, 'marina@padaria.test')
    const [i] = await sql`select id from identidade where escritorio_id = ${c.esc} and tipo = 'email'`
    const r = await ok(w, c.esc, 'u-ana', 'email.enviar', { setor: 'fiscal', identidade_id: i!.id, assunto: 'Documentos do mês', texto: 'Olá, Marina.' })
    const p = path.join(w.raiz, 'email', c.endereco, 'saida')
    await esperar(() => readdir(p).catch(() => []), (l) => l.length === 1)
    expect(JSON.parse(await readFile(path.join(p, `${r.mensagem_id}.json`), 'utf8'))).toMatchObject({ de: c.endereco, para: 'marina@padaria.test', assunto: 'Documentos do mês' })
  })
})
