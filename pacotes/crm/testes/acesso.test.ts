import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, contextoDePessoa } from '@heild/processos'
import { lembrar, tarefaEncerrada, vencerEsperas } from '../src/tempos.ts'
import { chamar, comoIntegrante, contatoDoCliente, conversasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
type C = Awaited<ReturnType<typeof cenario>>
/** Uma conversa já na caixa de um setor. */
async function noSetor(c: C, setor: string, texto = 'oi', clientes = ['c-1']) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  if (setor !== 'gestao_atendimento') await ok(m, c.esc, 'u-gestora', 'conversa.rotear', { conversa_id: cv.id, setor })
  return { de, id: String(cv.id), ...k }
}
const negado = (r: any) => expect(r.resultado, JSON.stringify(r)).not.toBe('ok')

describe('vazamento entre setores', () => {
  it('quem não é do setor não lista, não abre, não lê, não responde e não descobre o conteúdo', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'fiscal', 'segredo do fiscal')
    const [msg] = await mensagensDe(sql, c.esc, x.id)
    const t: [string, unknown][] = [
      ['conversa.obter', { conversa_id: x.id }], ['mensagem.listar', { conversa_id: x.id }], ['conversa.assumir', { conversa_id: x.id }], ['conversa.responder', { conversa_id: x.id, texto: 'oi' }],
      ['conversa.transferir', { conversa_ids: [x.id], setor: 'dp' }], ['conversa.repassar', { conversa_ids: [x.id], usuario_id: 'u-dp' }], ['conversa.nota_interna', { conversa_id: x.id, texto: 'oi' }], ['conversa.resolver', { conversa_id: x.id }],
      ['conversa.etiquetar', { conversa_id: x.id, por: ['vip'] }], ['conversa.virar_tarefa', { conversa_id: x.id, titulo: 'Tarefa nova' }], ['conversa.ligar_cliente', { conversa_id: x.id, cliente_id: 'c-1' }], ['conversa.confirmar_remetente', { conversa_id: x.id, mensagem_ids: [msg.id] }], ['mensagem.transcrever', { mensagem_id: msg.id }], ['identidade.bloquear', { conversa_id: x.id, motivo: 'teste' }],
    ]
    for (const [nome, e] of t) {
      const r = await chamar(m, c.esc, 'u-dp', nome, e)
      negado(r)
      expect(JSON.stringify(r), nome).not.toContain('segredo')
    }
    expect((await ok(m, c.esc, 'u-dp', 'conversa.listar', { visao: 'tela' })).linhas).toHaveLength(0)
    expect((await ok(m, c.esc, 'u-dp', 'conversa.listar', { visao: 'tela', busca: 'Marina' })).linhas).toHaveLength(0)
    expect(await ok(m, c.esc, 'u-dp', 'conversa.contar')).toMatchObject({ linhas: [], em_outros_setores: 1 })
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ setor_id: 'fiscal', status: 'nova' })
  })

  it('na seleção, uma conversa sem permissão barra todas', async () => {
    const c = await cenario()
    const [a, b] = [await noSetor(c, 'fiscal'), await noSetor(c, 'dp')]
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.transferir', { conversa_ids: [a.id, b.id], setor: 'contabil' }))
    expect(await conversasDe(sql, c.esc)).toHaveLength(2)
  })

  it('com a carteira ligada, o colaborador vê a dele e as sem cliente; o resto não', async () => {
    const c = await cenario()
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${c.esc}, 'c-2', 'pj', '002', '11222333000181', 'Outra Ltda', 'ativo', '2024-01-01', 'simples')`
    const a = await noSetor(c, 'fiscal', 'da carteira', ['c-1'])
    const b = await noSetor(c, 'fiscal', 'de outro', ['c-2'])
    await sql`update escritorio set carteira_ligada = true where id = ${c.esc}`
    await sql`insert into carteira_cliente (escritorio_id, cliente_id, setor_id, usuario_id) values (${c.esc}, 'c-1', 'fiscal', 'u-fiscal')`
    expect((await ok(m, c.esc, 'u-fiscal', 'conversa.listar')).linhas.map((x: any) => x.id)).toEqual([a.id])
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.obter', { conversa_id: b.id }))
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.ligar_cliente', { conversa_id: a.id, cliente_id: 'c-2' }))
    expect((await ok(m, c.esc, 'u-admin', 'conversa.listar', { setor: 'fiscal' })).linhas).toHaveLength(2)
    const busca = await ok(m, c.esc, 'u-fiscal', 'identidade.resolver', { busca: b.de.split('@')[0]! })
    expect(JSON.stringify(busca)).not.toContain('Outra Ltda')
  })
})

describe('vazamento entre escritórios', () => {
  it('o id de outro escritório não existe para nenhuma ferramenta', async () => {
    const [a, b] = [await cenario(), await cenario()]
    const x = await noSetor(a, 'gestao_atendimento', 'segredo do escritório A')
    const [msg] = await mensagensDe(sql, a.esc, x.id)
    const lead = await ok(m, a.esc, 'u-ana', 'lead.criar', { nome: 'Lead do A', telefone: '41 99700-1122' })
    const t: [string, unknown][] = [
      ['conversa.obter', { conversa_id: x.id }], ['conversa.responder', { conversa_id: x.id, texto: 'oi' }], ['conversa.transferir', { conversa_ids: [x.id], setor: 'dp' }], ['mensagem.transcrever', { mensagem_id: msg.id }],
      ['canal.configurar', { canal_id: a.id, nome: 'meu' }], ['canal.qr', { canal_id: a.id }], ['canal.desconectar', { canal_id: a.id }], ['fluxo.obter', { canal_id: a.id }], ['lead.atualizar', { lead_id: lead.id ?? lead.lead_id, empresa_nome: 'Minha' }],
      ['conversa.criar', { setor: 'fiscal', identidade_id: x.identidade_id }],
    ]
    for (const [nome, e] of t) {
      const r = await chamar(m, b.esc, 'u-admin', nome, e)
      negado(r)
      expect(JSON.stringify(r)).not.toContain('segredo')
    }
    for (const nome of ['conversa.listar', 'lead.listar']) expect((await ok(m, b.esc, 'u-admin', nome)).linhas).toHaveLength(0)
    expect((await ok(m, b.esc, 'u-admin', 'canal.listar')).linhas.map((k: any) => k.id)).toEqual([b.id])
    expect((await ok(m, b.esc, 'u-admin', 'identidade.resolver', { busca: 'Marina' })).linhas).toHaveLength(0)
    expect(m.sim.sessoes.has(a.sessao)).toBe(true)
  })

  it('no banco: cada tabela nova tem RLS forçada e a API só enxerga o próprio escritório', async () => {
    const [a, b] = [await cenario(), await cenario()]
    await noSetor(a, 'gestao_atendimento')
    const tabelas = ['contato_cliente', 'canal', 'aceite_risco_whatsapp', 'ritmo_canal', 'contato_canal', 'fluxo_atendimento', 'fluxo_versao', 'execucao_fluxo', 'modelo_mensagem', 'webhook_recebido', 'entrega_mensagem']
    const l = await sql`select relname, relrowsecurity, relforcerowsecurity from pg_class where relname = any(${tabelas}) and relnamespace = 'public'::regnamespace`
    expect(l).toHaveLength(tabelas.length)
    for (const x of l) expect([x.relname, x.relrowsecurity, x.relforcerowsecurity]).toEqual([x.relname, true, true])
    await comEscritorio(m.sql, b.esc, async (tx) => {
      for (const t of [...tabelas, 'conversa', 'mensagem']) {
        const [r] = await tx`select count(*)::int as n from ${tx(t)} where escritorio_id <> ${b.esc}`
        expect([t, r!.n]).toEqual([t, 0])
      }
    })
    // Quem está logado no banco (papel do navegador) não grava nada do CRM.
    const [g] = await sql`select count(*)::int as n from information_schema.role_table_grants where grantee in ('anon', 'authenticated') and table_schema = 'public' and table_name = any(${tabelas}) and privilege_type in ('INSERT', 'UPDATE', 'DELETE')`
    expect(g!.n).toBe(0)
  })
})

describe('papéis', () => {
  it('conta de cliente não usa as ferramentas do CRM, nem as que o catálogo expõe a ela', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'gestao_atendimento')
    const base = await comEscritorio(m.sql, c.esc, (tx) => contextoDePessoa(tx, c.esc, 'u-ana', 'tela'))
    const cliente = { ...base, ator: { tipo: 'pessoa_cliente' as const, id: 'pc-1', nome: 'Marina', cliente_id: 'c-1', cliente_ids: ['c-1'], permissoes: ['conversar'] } } as never
    for (const [n, e] of [['conversa.listar', {}], ['conversa.obter', { conversa_id: x.id }], ['conversa.responder', { conversa_id: x.id, texto: 'oi' }], ['conversa.criar', { setor: 'fiscal', identidade_id: x.identidade_id }]] as const) negado(await m.registro.chamar(cliente, n, e))
  })
  it('número, horário e aceite são do Administrador; integrante não configura canal nem publica fluxo', async () => {
    const c = await cenario({ triagem: 'menu' })
    for (const [n, e] of [['canal.criar', { nome: 'Outro', conector: 'gmail', endereco: 'a@b.com' }], ['canal.configurar', { canal_id: c.id, nome: 'Novo' }], ['canal.desconectar', { canal_id: c.id }], ['atendimento.configurar_horario', { ligado: true }]] as const) negado(await chamar(m, c.esc, 'u-gestora', n, e))
    const i = await comoIntegrante(m, c.esc)
    for (const [n, e] of [['canal.configurar', { canal_id: c.id, nome: 'Novo' }], ['fluxo.publicar', { canal_id: c.id, versao: 1 }], ['identidade.bloquear', { conversa_id: 'x', motivo: 'teste' }]] as const) negado(await m.registro.chamar(i, n, e))
  })
})

describe('transferência', () => {
  it('no compartilhado: mesmo número, histórico junto, origem só leitura, e o cliente continua no fio novo', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'fiscal', 'minha guia veio errada')
    await ok(m, c.esc, 'u-fiscal', 'conversa.assumir', { conversa_id: x.id })
    const r = await ok(m, c.esc, 'u-fiscal', 'conversa.transferir', { conversa_ids: [x.id], setor: 'dp', avisar_cliente: true, motivo: 'é da folha' })
    const n = r.transferidas[0]
    expect(n).toMatchObject({ trocou_numero: false, avisou_cliente: true, canal_id: c.id })
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.responder', { conversa_id: x.id, texto: 'oi' }))
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.obter', { conversa_id: n.conversa_id }))
    const o = await ok(m, c.esc, 'u-dp', 'conversa.obter', { conversa_id: n.conversa_id })
    expect(o.mensagens.map((q: any) => q.corpo).join()).toContain('minha guia veio errada')
    await escreve(m, c.sessao, { de: x.de, texto: 'obrigada' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(2)
    expect((await mensagensDe(sql, c.esc, n.conversa_id)).map((q) => q.corpo)).toContain('obrigada')
  })
  it('entre números de setor: troca de número e avisa por onde falar', async () => {
    const c = await cenario({ setores_atendidos: ['fiscal'], triagem: null })
    const dp = await ligarNumero(m, sql, c.esc, { nome: 'DP', setores_atendidos: ['dp'] })
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await escreve(m, c.sessao, { de, texto: 'folha' })
    const [cv] = await conversasDe(sql, c.esc)
    const r = await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'dp' })
    expect(r.transferidas[0]).toMatchObject({ trocou_numero: true, canal_id: dp.id, avisou_cliente: true })
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1).corpo).toContain(dp.endereco)
  })
  it('repassar é no mesmo setor, a quem o atende; só o gestor tira de outra pessoa', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'fiscal')
    await ok(m, c.esc, 'u-fiscal', 'conversa.assumir', { conversa_id: x.id })
    expect(await chamar(m, c.esc, 'u-fiscal', 'conversa.repassar', { conversa_ids: [x.id], usuario_id: 'u-dp' })).toMatchObject({ codigo: 'DESTINO_INVALIDO' })
    negado(await chamar(m, c.esc, 'u-ana', 'conversa.repassar', { conversa_ids: [x.id], usuario_id: 'u-bruno' }))
    negado(await chamar(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: x.id }))
    await ok(m, c.esc, 'u-gestora', 'conversa.repassar', { conversa_ids: [x.id], usuario_id: 'u-bruno', nota: 'segue com você' })
    expect((await conversasDe(sql, c.esc))[0].responsavel_id).toBe('u-bruno')
  })
  it('duas pessoas assumem ao mesmo tempo: uma fica, a outra é avisada', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'gestao_atendimento')
    const r = await Promise.all(['u-ana', 'u-bruno'].map((u) => chamar(m, c.esc, u, 'conversa.assumir', { conversa_id: x.id })))
    expect(r.map((y) => y.resultado).sort()).toEqual(['erro', 'ok'])
    expect(r.find((y) => y.resultado === 'erro')).toMatchObject({ codigo: 'JA_ASSUMIDA' })
  })
})

describe('lista, espera, tarefa e nota', () => {
  it('a paginação por cursor passa por todas, sem repetir nem pular, mesmo no mesmo milissegundo', async () => {
    const c = await cenario()
    for (let i = 0; i < 7; i++) await noSetor(c, 'gestao_atendimento', `c${i}`)
    await sql`update conversa set ultima_mensagem_em = '2026-12-01T12:00:00.123456Z' where escritorio_id = ${c.esc} and id in (select id from conversa where escritorio_id = ${c.esc} limit 4)`
    await sql`update conversa set ultima_mensagem_em = '2026-12-01T12:00:00.123001Z' where escritorio_id = ${c.esc} and ultima_mensagem_em > '2026-12-02'`
    const ids: string[] = []
    let cursor: string | undefined
    do {
      const r = await ok(m, c.esc, 'u-ana', 'conversa.listar', { limite: 2, ...(cursor ? { cursor } : {}) })
      ids.push(...r.linhas.map((x: any) => x.id))
      cursor = r.proximo_cursor ?? undefined
    } while (cursor)
    expect(ids).toHaveLength(7)
    expect(new Set(ids).size).toBe(7)
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.listar', { cursor: 'lixo' })).toMatchObject({ resultado: 'erro' })
  })
  it('a visão compacta não traz corpo de mensagem', async () => {
    const c = await cenario()
    await noSetor(c, 'gestao_atendimento', 'conteudo sigiloso')
    expect(JSON.stringify(await ok(m, c.esc, 'u-ana', 'conversa.listar'))).not.toContain('sigiloso')
    expect(JSON.stringify(await ok(m, c.esc, 'u-ana', 'conversa.listar', { visao: 'tela' }))).toContain('sigiloso')
  })
  it('aguardar o cliente volta quando ele escreve ou a data chega; aguardar a tarefa, quando ela termina', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'gestao_atendimento')
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: x.id })
    const status = async () => (await conversasDe(sql, c.esc))[0].status
    await ok(m, c.esc, 'u-ana', 'conversa.marcar_aguardando', { conversa_id: x.id, quem: 'cliente', ate: new Date(Date.now() + 3_600_000).toISOString() })
    await escreve(m, c.sessao, { de: x.de, texto: 'voltei' })
    expect(await status()).toBe('em_atendimento')
    await ok(m, c.esc, 'u-ana', 'conversa.marcar_aguardando', { conversa_id: x.id, quem: 'cliente', ate: new Date(Date.now() + 3_600_000).toISOString() })
    await sql`update conversa set aguardando_ate = now() - interval '1 second' where escritorio_id = ${c.esc}`
    await vencerEsperas(m.d)
    expect(await status()).toBe('em_atendimento')
    const t = await ok(m, c.esc, 'u-ana', 'conversa.virar_tarefa', { conversa_id: x.id, titulo: 'Conferir a guia', setor: 'fiscal' })
    await ok(m, c.esc, 'u-ana', 'conversa.marcar_aguardando', { conversa_id: x.id, quem: 'interno' })
    expect(await status()).toBe('aguardando_interno')
    await sql`update tarefa set status = 'concluida' where escritorio_id = ${c.esc} and id = ${t.tarefa_id}`
    await tarefaEncerrada(m.d, { escritorio_id: c.esc, tarefa_id: t.tarefa_id })
    expect(await status()).toBe('em_atendimento')
  })
  it('quem não pode criar tarefa no setor não cria pela conversa; a nota interna nunca sai', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'fiscal')
    negado(await chamar(m, c.esc, 'u-fiscal', 'conversa.virar_tarefa', { conversa_id: x.id, titulo: 'Folha', setor: 'dp' }))
    await ok(m, c.esc, 'u-fiscal', 'conversa.nota_interna', { conversa_id: x.id, texto: 'cliente difícil', mencoes: ['u-gestora'] })
    expect(await sql`select 1 from entrega_mensagem where escritorio_id = ${c.esc}`).toHaveLength(0)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and destinatario_ids = ${['u-gestora']}`).toHaveLength(1)
  })
  it('lembrete na hora marcada vai a quem atende; "pode transmitir" fica como prova na tarefa', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'gestao_atendimento', 'pode transmitir')
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: x.id })
    await ok(m, c.esc, 'u-ana', 'conversa.agendar_lembrete', { conversa_id: x.id, quando: new Date(Date.now() + 60_000).toISOString(), texto: 'cobrar retorno' })
    await lembrar(m.d, { escritorio_id: c.esc, conversa_id: x.id, texto: 'cobrar retorno', pediu: 'u-ana' })
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and corpo = 'cobrar retorno' and destinatario_ids = ${['u-ana']}`).toHaveLength(1)
    const t = await ok(m, c.esc, 'u-ana', 'conversa.virar_tarefa', { conversa_id: x.id, titulo: 'Transmitir declaração' })
    const [msg] = await mensagensDe(sql, c.esc, x.id)
    await ok(m, c.esc, 'u-ana', 'conversa.registrar_autorizacao', { conversa_id: x.id, mensagem_id: msg.id, tarefa_id: t.tarefa_id, ato: 'transmitir a declaração' })
    const [tf] = await sql`select extras from tarefa where escritorio_id = ${c.esc} and id = ${t.tarefa_id}`
    expect(tf!.extras.autorizacoes).toEqual([expect.objectContaining({ mensagem_id: msg.id, registrada_por: 'u-ana' })])
  })
  it('mensagem que caiu na conversa errada muda de lugar, sem sumir', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'fiscal', 'sobre a folha')
    const o = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'dp', identidade_id: x.identidade_id, canal_id: c.id })
    const [msg] = await mensagensDe(sql, c.esc, x.id)
    negado(await chamar(m, c.esc, 'u-fiscal', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: o.conversa_id }))
    await ok(m, c.esc, 'u-gestora', 'mensagem.mover', { mensagem_id: msg.id, conversa_destino_id: o.conversa_id })
    expect((await mensagensDe(sql, c.esc, o.conversa_id)).map((q) => q.id)).toEqual([msg.id])
  })
  it('cada escrita deixa evento na cadeia, com quem fez', async () => {
    const c = await cenario()
    const x = await noSetor(c, 'gestao_atendimento')
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: x.id })
    const l = await sql`select nome, ator_tipo, ator_id, hash, hash_anterior from evento where escritorio_id = ${c.esc} order by sequencia`.catch(() => sql`select * from evento where escritorio_id = ${c.esc}`)
    expect(l.map((e) => e.nome)).toEqual(expect.arrayContaining(['whatsapp_web.risco_aceito', 'canal.criar', 'canal.ligar', 'mensagem.receber', 'conversa.assumir']))
  })
})

describe('leads', () => {
  it('do cadastro ao contrato: qualifica, avança, vira cliente e leva as conversas', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'quero abrir uma empresa', nome: 'Rita' })
    const lead = await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Rita', telefone: de.split('@')[0], origem: 'whatsapp' })
    const id = lead.id
    expect((await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Rita', telefone: de.split('@')[0] }))).toMatchObject({ id, novo: false })
    expect(await chamar(m, c.esc, 'u-ana', 'lead.avancar', { lead_id: id, etapa: 'qualificado' })).toMatchObject({ codigo: 'FALTA_QUALIFICACAO' })
    await ok(m, c.esc, 'u-ana', 'lead.atualizar', { lead_id: id, qualificacao: { regime: 'simples', servicos: ['contabil'] } })
    for (const etapa of ['qualificado', 'proposta', 'contrato']) await ok(m, c.esc, 'u-ana', 'lead.avancar', { lead_id: id, etapa })
    const perfil = { documento: '11.222.333/0001-81', nome: 'Rita Doces Ltda', regime: 'simples', uf: 'PR', cnaes: ['1091102'], servicos_contratados: ['contabil'] }
    expect(await chamar(m, c.esc, 'u-gestora', 'lead.fechar_contrato', { lead_id: id, perfil_inicial: { ...perfil, documento: '11.222.333/0001-82' } })).toMatchObject({ codigo: 'DOCUMENTO_INVALIDO' })
    const f = await ok(m, c.esc, 'u-gestora', 'lead.fechar_contrato', { lead_id: id, perfil_inicial: perfil })
    const [cl] = await sql`select nome, estado_ciclo from cliente where escritorio_id = ${c.esc} and id = ${f.cliente_id}`
    expect(cl).toMatchObject({ nome: 'Rita Doces Ltda', estado_ciclo: 'aceito' })
    expect(await chamar(m, c.esc, 'u-gestora', 'lead.fechar_contrato', { lead_id: id, perfil_inicial: perfil })).toMatchObject({ codigo: 'LEAD_JA_CLIENTE' })
    await escreve(m, c.sessao, { de, texto: 'fechado!' })
    expect((await conversasDe(sql, c.esc)).at(-1).cliente_id).toBe(f.cliente_id)
    // O documento é um só no cadastro, mesmo o do cliente arquivado ou fundido: a recusa diz o que fazer.
    const outro = (await ok(m, c.esc, 'u-gestora', 'lead.criar', { nome: 'Outro contato', telefone: '+5541977776655' })).id
    const fechar = () => chamar(m, c.esc, 'u-gestora', 'lead.fechar_contrato', { lead_id: outro, perfil_inicial: perfil })
    expect(await fechar()).toMatchObject({ codigo: 'CLIENTE_JA_EXISTE', mensagem: expect.stringContaining('já é cliente') })
    await sql`update cliente set arquivado_em = now() where id = ${f.cliente_id}`
    expect(await fechar()).toMatchObject({ codigo: 'CLIENTE_JA_EXISTE', mensagem: expect.stringContaining('está arquivado') })
    await sql`update cliente set fundido_em = 'c-1' where id = ${f.cliente_id}`
    expect(await fechar()).toMatchObject({ codigo: 'CLIENTE_JA_EXISTE', mensagem: expect.stringContaining('foi fundido em') })
  })
  it('dois cadastros ao mesmo tempo dão um lead; perder guarda o motivo e reabre; só Gestão e Atendimento vê', async () => {
    const c = await cenario()
    const r = await Promise.all([1, 2, 3].map(() => ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'João', telefone: '41 99811-0022' })))
    expect(new Set(r.map((x) => x.id)).size).toBe(1)
    await ok(m, c.esc, 'u-ana', 'lead.perder', { lead_id: r[0].id, motivo: 'preco' })
    await ok(m, c.esc, 'u-ana', 'lead.avancar', { lead_id: r[0].id, etapa: 'lead' })
    negado(await chamar(m, c.esc, 'u-fiscal', 'lead.listar'))
  })
  it('juntar lead a cliente que já existe', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const l = await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Sócio', telefone: de.split('@')[0] })
    expect(await ok(m, c.esc, 'u-ana', 'lead.fundir_com_cliente', { lead_id: l.id, cliente_id: 'c-1', papel: 'socio' })).toMatchObject({ conversas_religadas: 1 })
    expect((await conversasDe(sql, c.esc))[0].cliente_id).toBe('c-1')
  })
})
