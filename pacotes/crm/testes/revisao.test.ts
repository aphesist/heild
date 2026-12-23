import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { definirSaidaAoCliente, falarAoCliente } from '@heild/integrantes'
import { EVENTOS_WAHA } from '../src/adaptadores/waha.ts'
import { remetenteAutenticado } from '../src/adaptadores/mime.ts'
import { conferirSaude } from '../src/canal.ts'
import { processarEntradas, receberWebhook } from '../src/entrada.ts'
import { adaptadoresPadrao } from '../src/index.ts'
import { triarConversa } from '../src/tempos.ts'
import { retomarTriagem } from '../../integrantes/src/extensao.ts'
import { midiaAceita, visitarCanais } from '../src/tempos.ts'
import { editadaWaha, estadoWaha, mensagemWaha, pedidoWaha } from './simuladores.ts'
import { aceitar, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, documento, drenar, entregar, esperar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, novoNumero, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** Os achados da revisão independente do PR #67, um a um (docs/backend/entregas/BE-E6.md). */
const sql = sqlAdmin()
let m: Montagem
// Sem os workers no ar, a porta que eles registram ao subir é registrada aqui.
beforeAll(async () => { m = await montar(); definirSaidaAoCliente(saidaDosIntegrantes(m.d)) })
afterAll(async () => { definirSaidaAoCliente(null); await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
async function conversa(c: { esc: string; sessao: string }, texto = 'oi') {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(m, c.sessao, { de, texto })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
const enviadas = (chat: string) => m.sim.waha.filter((x) => x.chat === chat)
const canalDe = async (esc: string) => (await sql`select * from canal where escritorio_id = ${esc}`)[0] as any
/** Número cadastrado e com a sessão aberta, ainda sem o QR lido. */
async function semQr(endereco = novoNumero()) {
  const s = await semear(sql)
  await aceitar(m, s.esc)
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Número', conector: 'whatsapp_web', endereco, triagem: 'manual' })
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  return { ...s, id: String(c.id), endereco, sessao: String((await canalDe(s.esc)).ref_externa) }
}

describe('1. só o CRM fala com o cliente, e o que foi dito não se reescreve', () => {
  it('o banco recusa mensagem gravada por fora numa conversa com número, diga ela o que disser', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const forjar = (x: { direcao?: string; status?: string | null; externa?: boolean }) => comEscritorio(m.sql, c.esc, (tx) => tx`
      insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, status_entrega, origem_externa)
      values (${c.esc}, ${cv.id}, ${x.direcao ?? 'saida'}, 'whatsapp', 'integrante', 'i-x', 'forjada', ${x.status ?? null}, ${x.externa ?? false})`)
    for (const x of [{}, { status: 'enviada' }, { externa: true }, { direcao: 'entrada' }]) await expect(forjar(x)).rejects.toThrow('só sai pelas ferramentas do CRM')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect(await mensagensDe(sql, c.esc, cv.id)).toHaveLength(1)
  })

  it('o texto, o autor, a direção e a data não mudam por fora; a versão antiga também não', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, 'valor 100')
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Certo.' })
    for (const q of [sql`update mensagem set corpo = 'outro' where conversa_id = ${cv.id}`, sql`update mensagem set autor_id = 'u-bruno' where conversa_id = ${cv.id} and direcao = 'saida'`, sql`update mensagem set autor_tipo = 'sistema' where conversa_id = ${cv.id}`, sql`update mensagem set direcao = 'entrada' where conversa_id = ${cv.id} and direcao = 'saida'`, sql`update mensagem set criado_em = criado_em - interval '1 day' where conversa_id = ${cv.id}`, sql`update mensagem set conversa_id = 'outra' where conversa_id = ${cv.id}`]) await expect(q).rejects.toThrow()
    const [e] = (await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'entrada')
    await entregar(m, editadaWaha(c.sessao, de, e.id_externo, 'valor 200'))
    expect((await mensagensDe(sql, c.esc, cv.id)).find((x) => x.id === e.id).corpo).toBe('valor 200')
    await expect(sql`update mensagem_versao set corpo = 'x' where escritorio_id = ${c.esc}`).rejects.toThrow()
    await expect(sql`delete from mensagem_versao where escritorio_id = ${c.esc}`).rejects.toThrow()
  })

  it('anexo de outro cliente não sai, nem se o cliente do documento mudou com a mensagem na fila', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${c.esc}, 'c-2', 'pj', '002', '11222333000181', 'Outra Ltda', 'ativo', '2020-01-01', 'simples')`
    const doc = await documento(sql, c, 'guia', {})
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue.', documento_ids: [doc] })
    await sql`update documento set cliente_id = 'c-2' where id = ${doc} and escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'DOCUMENTO_DE_OUTRO_CLIENTE' })
  })
})

describe('3. o que os procedimentos mandam passa pelas regras do CRM', () => {
  const avisar = (c: { esc: string }, conversa_id: string, corpo: string, o: Record<string, unknown> = {}) =>
    comEscritorio(m.sql, c.esc, (tx) => falarAoCliente(tx, { escritorio_id: c.esc, conversa_id, quem: { tipo: 'integrante', nome: 'Assistente', setor: 'Fiscal' } as never, autor: { tipo: 'integrante', id: null }, corpo, extras: {}, aviso: true, cliente_id: 'c-1', ...o }))

  it('quem escreveu SAIR não recebe aviso; link estranho e cliente errado também param, e a equipe é avisada', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    expect(await avisar(c, cv.id, 'Sua guia está pronta.')).toMatchObject({ enviada: true })
    expect(await avisar(c, cv.id, 'Pague em http://bit.ly/x')).toMatchObject({ enviada: false })
    expect(await avisar(c, cv.id, 'Guia da outra empresa.', { cliente_id: 'c-9' })).toMatchObject({ enviada: false })
    await drenar(m, c.esc, c.id)
    await escreve(m, c.sessao, { de, texto: 'SAIR' })
    await sql`update contato_canal set ultima_entrada_em = now() - interval '30 days' where escritorio_id = ${c.esc}`
    await sql`update conversa set status = 'resolvida', resolvida_em = now(), motivo_resolucao = 'atendido' where id = ${cv.id}`
    expect(await avisar(c, cv.id, 'Outra guia pronta.')).toMatchObject({ enviada: false, motivo: expect.stringContaining('não receber avisos') })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de).filter((x) => /guia|bit\.ly/i.test(x.texto))).toHaveLength(1)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'O integrante não pôde escrever ao cliente'`).not.toHaveLength(0)
  })

  it('sem dizer a natureza, a mensagem é tratada como iniciada pelo escritório (fecha em vez de abrir)', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    await comEscritorio(m.sql, c.esc, (tx) => tx`
      with marca as materialized (select set_config('heild.mensagem_do_crm', gen_random_uuid()::text, true) as id)
      insert into mensagem (id, escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) select marca.id, ${c.esc}, ${cv.id}, 'saida', 'whatsapp', 'sistema', 'x' from marca`)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ natureza: 'iniciada' })
  })
})

describe('4. teto diário', () => {
  it('às 10h de um dia útil, a mensagem além do teto espera a abertura do dia seguinte e não é repega', async () => {
    const c = await cenario()
    const de = novoContato()
    const k = await contatoDoCliente(sql, c.esc, de)
    const mod = await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: 'Guia', textos: ['Sua guia está pronta.'] })
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { identidade_id: k.identidade_id, modelo_id: mod.modelo_id ?? mod.id })
    // A próxima terça-feira que ainda não passou, contada do relógio de verdade.
    const terca = new Date()
    do terca.setUTCDate(terca.getUTCDate() + 1)
    while (terca.getUTCDay() !== 2)
    const dia = terca.toISOString().slice(0, 10)
    const quarta = new Date(terca.getTime() + 86_400_000).toISOString().slice(0, 10)
    await sql`insert into ritmo_canal (escritorio_id, canal_id, dia, novos_no_dia) values (${c.esc}, ${c.id}, ${dia}, ${m.d.config.novos_por_dia}) on conflict (escritorio_id, canal_id) do update set dia = excluded.dia, novos_no_dia = excluded.novos_no_dia`
    try {
      m.relogio.agora = new Date(`${dia}T10:00:00-03:00`)
      expect(await drenar(m, c.esc, c.id)).toBeLessThanOrEqual(1)
      expect(await drenar(m, c.esc, c.id)).toBe(0)
    } finally { m.relogio.agora = null }
    const [e] = await entregasDe(sql, c.esc)
    expect(e.estado).toBe('na_fila')
    expect(new Date(e.sair_em).toISOString()).toBe(new Date(`${quarta}T${m.d.config.comercial.inicio}:00-03:00`).toISOString())
    expect(enviadas(de)).toHaveLength(0)
  })
})

describe('5. número de outro escritório ou sem prova', () => {
  it('recusado, o canal desliga, a sessão é apagada no gateway e nada do que chega por ela entra', async () => {
    const a = await cenario()
    const b = await semQr(a.endereco).catch(() => null)
    // O cadastro repetido já é recusado ao conectar; aqui a corrida, com a sessão aberta mesmo assim.
    expect(b).toBeNull()
    const x = await semQr()
    await sql`update canal set endereco = ${a.endereco} where escritorio_id = ${x.esc}`
    m.sim.parear(x.sessao, a.endereco)
    await entregar(m, estadoWaha(x.sessao, 'WORKING'))
    expect(await canalDe(x.esc)).toMatchObject({ situacao: 'desligado', conectado_em: null, sessao_a_encerrar: true })
    await escreve(m, x.sessao, { de: novoContato(), texto: 'conversa do outro escritório' })
    expect(await conversasDe(sql, x.esc)).toHaveLength(0)
    await visitarCanais(m.d)
    expect(m.sim.sessoes.has(x.sessao)).toBe(false)
    expect((await canalDe(x.esc)).sessao_a_encerrar).toBe(false)
    expect((await canalDe(a.esc)).situacao).toBe('conectado')
  })

  it('sem número legível não há prova: o canal espera, a mensagem espera, e as duas entram quando o número aparece', async () => {
    const x = await semQr()
    m.sim.parear(x.sessao, x.endereco)
    const de = novoContato()
    const semEu = (e: any, me: unknown) => ({ ...e, me })
    m.sim.sessoes.get(x.sessao)!.me = { id: '777@lid' } as never
    await entregar(m, semEu(estadoWaha(x.sessao, 'WORKING'), null), semEu(mensagemWaha(x.sessao, { de, texto: 'cedo demais' }), { id: '777@lid' }))
    expect(await canalDe(x.esc)).toMatchObject({ situacao: 'conectando', conectado_em: null })
    expect(await conversasDe(sql, x.esc)).toHaveLength(0)
    // O `jid` da sessão traz o número mesmo quando o `id` é interno.
    m.sim.sessoes.get(x.sessao)!.me = { id: '777@lid', jid: `${x.endereco}:12@s.whatsapp.net` } as never
    await conferirSaude(m.d, x.esc, x.id)
    expect(await canalDe(x.esc)).toMatchObject({ situacao: 'conectado', conectado_em: expect.anything() })
    await sql`update webhook_recebido set processar_em = now() where escritorio_id = ${x.esc}`
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
    expect(await conversasDe(sql, x.esc)).toHaveLength(1)
  })
})

describe('6. o que não liga fora de desenvolvimento', () => {
  it('WAHA e caixa de e-mail local só com o ambiente declarado; fora dele o cadastro é recusado e o webhook não existe', async () => {
    const nomes = (env: NodeJS.ProcessEnv) => adaptadoresPadrao(env).map((a) => a.conector)
    for (const env of [{}, { NODE_ENV: 'production' }, { NODE_ENV: 'production', HEILD_DEMONSTRACAO: '0' }, { NODE_ENV: 'production', HEILD_DEMONSTRACAO: '1' }, { NODE_ENV: 'test' }, { HEILD_DEMONSTRACAO: '' }]) expect(nomes(env)).toEqual(['whatsapp_cloud', 'gmail', 'graph'])
    for (const env of [{ HEILD_DEMONSTRACAO: '1' }, { NODE_ENV: 'development' }]) expect(nomes(env)).toEqual(expect.arrayContaining(['whatsapp_web', 'email_local']))
    const s = await semear(sql)
    const todos = new Map(m.d.adaptadores)
    m.d.adaptadores.delete('email_local')
    m.d.adaptadores.delete('whatsapp_web')
    try {
      expect(await chamar(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'email_local', endereco: 'caixa@vizinho.test' })).toMatchObject({ codigo: 'CONECTOR_INDISPONIVEL' })
      await aceitar(m, s.esc)
      expect(await chamar(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Número', conector: 'whatsapp_web', endereco: novoNumero() })).toMatchObject({ codigo: 'CONECTOR_INDISPONIVEL' })
      expect(await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha('s-x', { de: novoContato(), texto: 'oi' })))).toEqual({ situacao: 'desconhecido' })
    } finally { for (const [k, a] of todos) m.d.adaptadores.set(k, a) }
  })
})

describe('7. o cartão', () => {
  it('quem aprova muda o texto, não a quem nem o que vai; categoria desligada depois do cartão não sai', async () => {
    const c = await cenario()
    const um = await conversa(c)
    const outro = await conversa(c)
    const ctx = await comoIntegrante(m, c.esc)
    const pendente = async () => (await sql`select id from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente'`)[0]!.id as string
    await m.registro.chamar(ctx, 'conversa.responder', { conversa_id: um.cv.id, texto: 'Sua guia vence dia 20.' })
    const k = await pendente()
    for (const troca of [{ conversa_id: outro.cv.id }, { documento_ids: ['d-1'] }, { texto: 'ok', conversa_id: outro.cv.id }]) await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: k, decisao: 'aprovar', argumentos_editados: troca })).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL' })
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: k, decisao: 'aprovar', argumentos_editados: { texto: 'Sua guia vence dia 21.' } })).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(outro.de)).toHaveLength(0)
    expect(enviadas(um.de)[0]!.texto).toContain('dia 21')

    const mod = await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: 'Guia', categoria: 'guia_emitida', textos: ['Sua guia está pronta.'] })
    expect(await m.registro.chamar(ctx, 'mensagem.enviar_modelo', { conversa_id: um.cv.id, modelo_id: mod.modelo_id ?? mod.id })).toMatchObject({ resultado: 'aguardando_aprovacao' })
    await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: { guia_emitida: 'desligado' } })} where id = ${c.esc}`
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: await pendente(), decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'ENVIO_DESLIGADO' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(um.de)).toHaveLength(1)
  })
})

describe('9. quem mandou o e-mail', () => {
  it('só vale o resultado do próprio provedor, no topo, com DMARC para o domínio do remetente', () => {
    const ar = (value: string) => ({ name: 'Authentication-Results', value })
    const g = (h: { name: string; value: string }[], de = 'marina@padaria.test') => remetenteAutenticado(h, de, 'mx.google.com')
    expect(g([ar('mx.google.com; spf=pass smtp.mailfrom=x; dmarc=pass (p=NONE) header.from=padaria.test')])).toBe(true)
    expect(g([])).toBe(false)
    expect(g([ar('mx.google.com; spf=pass smtp.mailfrom=atacante.test; dmarc=fail (p=NONE dis=NONE) header.from=padaria.test')])).toBe(false)
    expect(g([ar('mx.google.com; dmarc=pass header.from=atacante.test')])).toBe(false)
    // Forjado pelo remetente: outro servidor, ou abaixo do verdadeiro, ou escondido num comentário.
    expect(g([ar('mx.atacante.test; dmarc=pass header.from=padaria.test')])).toBe(false)
    expect(g([ar('mx.google.com; dmarc=fail header.from=padaria.test'), ar('mx.google.com; dmarc=pass header.from=padaria.test')])).toBe(false)
    expect(g([ar('mx.google.com; spf=fail (; dmarc=pass header.from=padaria.test) smtp.mailfrom=x')])).toBe(false)
    expect(g([ar('mx.google.com; dmarc=pass header.from=padaria.test'), { name: 'From', value: 'a@x' }, { name: 'From', value: 'marina@padaria.test' }])).toBe(false)
    const m365 = 'spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=padaria.test; dkim=pass header.d=padaria.test;dmarc=pass action=none header.from=padaria.test;compauth=pass reason=100'
    expect(remetenteAutenticado([ar(m365)], 'marina@Padaria.test', null)).toBe(true)
    expect(remetenteAutenticado([ar(`mx.atacante.test; ${m365}`)], 'marina@padaria.test', null)).toBe(false)
  })
})

describe('10. os menores', () => {
  it('o número próprio de um setor não abre conversa de outro', async () => {
    const c = await cenario({ modo: 'setor', setores_atendidos: ['fiscal'] })
    await sql`update canal set principal = false where escritorio_id = ${c.esc}`
    const k = await contatoDoCliente(sql, c.esc, novoContato())
    expect(await chamar(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'dp', identidade_id: k.identidade_id, canal_id: c.id })).toMatchObject({ codigo: 'CANAL_DE_OUTRO_SETOR' })
    expect(await chamar(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id: k.identidade_id, canal_id: c.id })).toMatchObject({ resultado: 'ok' })
  })

  it('editar no aparelho o que a equipe mandou não reescreve: fica o original, com o registro', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Vence dia 20.' })
    await drenar(m, c.esc, c.id)
    const s = (await mensagensDe(sql, c.esc, cv.id)).at(-1)
    await entregar(m, editadaWaha(c.sessao, de, s.id_externo, 'Vence dia 30.'))
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1)).toMatchObject({ corpo: s.corpo, extras: { editada_no_aparelho: { texto: 'Vence dia 30.' } } })
    expect(await sql`select 1 from evento where escritorio_id = ${c.esc} and resultado_ref = ${s.id} and texto like '%editada pelo aparelho%'`).toHaveLength(1)
  })

  it('o integrante transfere calado: o aviso ao cliente não sai sem passar por categoria ou cartão', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const r = (await m.registro.chamar(await comoIntegrante(m, c.esc), 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal', avisar_cliente: true })) as any
    expect(r.resultado).toBe('ok')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    // Entre números de setor, em que a pessoa sempre avisa: o integrante mantém o número e continua calado.
    const f = await cenario({ setores_atendidos: ['fiscal'], triagem: null })
    await ligarNumero(m, sql, f.esc, { nome: 'DP', setores_atendidos: ['dp'] })
    const g = await conversa(f)
    const s = (await m.registro.chamar(await comoIntegrante(m, f.esc, 'fiscal'), 'conversa.transferir', { conversa_ids: [g.cv.id], setor: 'dp' })) as any
    expect(s, JSON.stringify(s)).toMatchObject({ resultado: 'ok', dados: { transferidas: [{ trocou_numero: false, avisou_cliente: false }] } })
    await drenar(m, f.esc, f.id)
    expect(enviadas(g.de)).toHaveLength(0)
  })

  it('tipo de arquivo: o que o escritório usa entra; página, desenho com script e programa não', () => {
    for (const [t, n] of [['application/pdf', 'guia.pdf'], ['application/octet-stream', 'cert.pfx'], ['text/xml', 'nota.xml'], ['image/jpeg', null], ['audio/ogg', null], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'folha.xlsx']] as const) expect(midiaAceita(t, n), `${t} ${n}`).toBe(true)
    for (const [t, n] of [['text/html', 'guia.pdf'], ['image/svg+xml', null], ['application/pdf', 'guia.pdf.exe'], ['application/octet-stream', null], ['application/x-msdownload', 'a.zip'], ['application/pdf', 'x.html'], ['application/vnd.android.package-archive', 'a.zip']] as const) expect(midiaAceita(t, n), `${t} ${n}`).toBe(false)
  })
})

describe('P4. uma triagem por vez', () => {
  it('a retomada da abertura e a mensagem nova ao mesmo tempo dão uma pergunta só; e a retomada não fala por cima de quem já respondeu', async () => {
    const w = await montar({ workers: true })
    try {
      const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
      const c = { ...s, ...(await ligarNumero(w, sql, s.esc, { triagem: 'integrante' })) }
      const de = novoContato()
      await escreve(w, c.sessao, { de, texto: 'oi' })
      const [cv] = await conversasDe(sql, c.esc)
      const j = { escritorio_id: c.esc, conversa_id: String(cv.id) }
      await Promise.all([retomarTriagem(w.d as never, j), triarConversa(w.d, j), retomarTriagem(w.d as never, j)])
      const falou = () => w.sim.waha.filter((x) => x.chat === de)
      await esperar(async () => falou(), (l) => l.length >= 1, 60_000)
      await retomarTriagem(w.d as never, j)
      await esperar(() => sql`select 1 from execucao where escritorio_id = ${c.esc} and estado not in ('concluida', 'falhou', 'cancelada', 'parcial')`, (l) => l.length === 0, 60_000)
      await new Promise((r) => setTimeout(r, 1500))
      expect(falou()).toHaveLength(1)
    } finally { await w.fechar(); definirSaidaAoCliente(saidaDosIntegrantes(m.d)) }
  })
})

describe('P1, P5 e P6. o gateway', () => {
  it('a sessão nasce sem webhook próprio, e o compose traz o global, com endereço, eventos e chave', async () => {
    const x = await semQr()
    expect(m.sim.sessoes.get(x.sessao)!.config).not.toHaveProperty('webhooks')
    const compose = readFileSync(path.resolve(import.meta.dirname, '../compose/wa-gateway/compose.yaml'), 'utf8')
    expect(compose).toContain('WHATSAPP_HOOK_URL: ${WAHA_HOOK_URL:-http://api:8787/v1/webhooks/whatsapp_web}')
    expect(compose).toContain('WHATSAPP_HOOK_HMAC_KEY: ${WAHA_HMAC:?')
    expect(/WHATSAPP_HOOK_EVENTS: (.+)/.exec(compose)![1]!.split(',').sort()).toEqual([...EVENTOS_WAHA].sort())
    expect(compose.match(/^\s+image: .+$/gm)!.every((l) => /@sha256:[0-9a-f]{64}$/.test(l))).toBe(true)
  })

  it('mensagem fora do formato é guardada e falha com aviso; a seguinte entra', async () => {
    const c = await cenario()
    const torta = mensagemWaha(c.sessao, { de: novoContato(), texto: 'x' }) as any
    torta.payload = { id: 42, estranho: true }
    expect(await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(torta))).toMatchObject({ situacao: 'ok', recebidos: 1 })
    await escreve(m, c.sessao, { de: novoContato(), texto: 'boa' })
    expect((await sql`select situacao from webhook_recebido where escritorio_id = ${c.esc} and id_externo like 'bruto:%'`)).toMatchObject([{ situacao: 'falhou' }])
    expect(await conversasDe(sql, c.esc)).toHaveLength(1)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc}`).not.toHaveLength(0)
  })

  it('quem chegou pelo id interno e depois pelo telefone é uma pessoa, um lead e uma conversa', async () => {
    const c = await cenario()
    const tel = novoContato()
    const lid = `9${Date.now()}@lid`
    await escreve(m, c.sessao, { de: lid, texto: 'oi' })
    m.sim.lids.set(lid, tel)
    await escreve(m, c.sessao, { de: lid, texto: 'agora com telefone' })
    await escreve(m, c.sessao, { de: tel, texto: 'eu de novo' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(await mensagensDe(sql, c.esc, l[0].id)).toHaveLength(3)
    expect(await sql`select 1 from lead where escritorio_id = ${c.esc} and arquivado_em is null`).toHaveLength(1)
  })

  it('se o telefone já é de um cliente, a conversa do id interno vai para ele, com o SAIR junto', async () => {
    const c = await cenario()
    const tel = novoContato()
    const lid = `8${Date.now()}@lid`
    await escreve(m, c.sessao, { de: lid, texto: 'SAIR' })
    const k = await contatoDoCliente(sql, c.esc, tel)
    m.sim.lids.set(lid, tel)
    await escreve(m, c.sessao, { de: lid, texto: 'sou a Marina' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, cliente_id: 'c-1', lead_id: null })
    expect((await sql`select opt_out_em from identidade where id = ${k.identidade_id}`)[0]!.opt_out_em).not.toBeNull()
    expect(await sql`select 1 from lead where escritorio_id = ${c.esc} and arquivado_em is null`).toHaveLength(0)
  })
})
