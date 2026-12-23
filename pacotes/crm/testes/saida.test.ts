import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolverPresas } from '../src/tempos.ts'
import { conferirSaude } from '../src/canal.ts'
import { estadoWaha, mensagemWaha } from './simuladores.ts'
import { aceitar, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, documento, drenar, entregar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, novoNumero, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}, aquecer = false) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o }, aquecer)) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, texto = 'oi') {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  return { de, cv, ...k }
}
const enviadas = (chat: string) => m.sim.waha.filter((x) => x.chat === chat)
const modelo = async (c: C, o: Record<string, unknown> = {}) => {
  const r = await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: `Guia ${Math.random()}`, textos: ['Olá, {nome}. Sua guia está pronta.'], ...o })
  return String(r.modelo_id ?? r.id)
}
/** Um contato para quem o escritório vai iniciar conversa (nunca escreveu). */
async function frio(c: C) {
  const de = novoContato()
  return { de, ...(await contatoDoCliente(sql, c.esc, de)) }
}
const iniciar = (c: C, identidade_id: string, modelo_id: string, extra: Record<string, unknown> = {}) => chamar(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { identidade_id, modelo_id, variaveis: { nome: 'Marina' }, ...extra })

describe('aceite do risco', () => {
  it('sem aceite o número não liga; só o Administrador aceita; o registro guarda versão, texto, IP e navegador', async () => {
    const s = await semear(sql)
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Número', conector: 'whatsapp_web', endereco: novoNumero() })
    const antes = m.sim.chamadas.length
    expect(await chamar(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })).toMatchObject({ resultado: 'erro', codigo: 'SEM_ACEITE' })
    expect(m.sim.chamadas).toHaveLength(antes)
    const cl = await ok(m, s.esc, 'u-admin', 'whatsapp_web.clausula_risco')
    expect((await chamar(m, s.esc, 'u-gestora', 'whatsapp_web.aceitar_risco', { versao: cl.versao, hash: cl.hash, li_e_aceito: true })).resultado).not.toBe('ok')
    expect(await chamar(m, s.esc, 'u-admin', 'whatsapp_web.aceitar_risco', { versao: cl.versao, hash: '0'.repeat(64), li_e_aceito: true })).toMatchObject({ codigo: 'CLAUSULA_MUDOU' })
    await aceitar(m, s.esc)
    const [a] = await sql`select * from aceite_risco_whatsapp where escritorio_id = ${s.esc}`
    expect(a).toMatchObject({ clausula_versao: cl.versao, clausula_hash: cl.hash, usuario_id: 'u-admin', ip: '203.0.113.7', agente_navegador: 'Navegador de Teste/1.0' })
    await expect(sql`update aceite_risco_whatsapp set usuario_id = 'x' where escritorio_id = ${s.esc}`).rejects.toThrow()
    expect(await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })).toMatchObject({ situacao: 'conectando' })
    const ultima = [...m.sim.sessoes.values()].at(-1)!
    ultima.status = 'SCAN_QR_CODE'
    expect((await ok(m, s.esc, 'u-admin', 'canal.qr', { canal_id: c.id })).qr).toMatchObject({ mime: 'image/png' })
    expect((await chamar(m, s.esc, 'u-gestora', 'canal.qr', { canal_id: c.id })).resultado).not.toBe('ok')
  })

  it('aceite de texto antigo: 30 dias com o número no ar, depois pausa e a fila espera', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
        await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update aceite_risco_whatsapp set clausula_versao = 0, clausula_hash = ${'a'.repeat(64)} where escritorio_id = ${c.esc}`
    })
    try {
      m.relogio.agora = new Date(Date.now() + 3650 * 86_400_000)
      await conferirSaude(m.d, c.esc, c.id)
      expect((await sql`select situacao from canal where escritorio_id = ${c.esc}`)[0]!.situacao).toBe('pausado')
      await drenar(m, c.esc, c.id)
      expect(enviadas(de)).toHaveLength(0)
      expect((await entregasDe(sql, c.esc))[0].estado).toBe('na_fila')
    } finally { m.relogio.agora = null }
  })

  it('o mesmo número não fica ligado em dois escritórios; desconectar apaga a sessão no gateway', async () => {
    const a = await cenario()
    const s = await semear(sql)
    await aceitar(m, s.esc)
    const b = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Número', conector: 'whatsapp_web', endereco: a.endereco })
    const r = await chamar(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: b.id })
    expect(r).toMatchObject({ resultado: 'erro', codigo: 'CANAL_EM_USO' })
    expect(JSON.stringify(r)).not.toContain(a.esc)
    // Correndo por fora: os dois pareiam o mesmo número. Só o primeiro que provou fica no ar.
    await sql`update canal set situacao = 'conectando' where escritorio_id = ${s.esc}`
    const [k] = await sql`select ref_externa from canal where escritorio_id = ${s.esc}`
    m.sim.sessoes.set(k!.ref_externa, { status: 'STARTING', me: null, config: {} })
    m.sim.parear(k!.ref_externa, a.endereco)
    await entregar(m, estadoWaha(k!.ref_externa, 'WORKING'))
    expect((await sql`select situacao, conectado_em from canal where escritorio_id = ${s.esc}`)[0]).toMatchObject({ situacao: 'desligado', conectado_em: null })
    await ok(m, a.esc, 'u-admin', 'canal.desconectar', { canal_id: a.id })
    expect(m.sim.sessoes.has(a.sessao)).toBe(false)
  })
})

describe('número da sessão', () => {
  it('QR lido com o celular de outro número: o canal não liga e nada entra por ele', async () => {
    const s = await semear(sql)
    await aceitar(m, s.esc)
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Número', conector: 'whatsapp_web', endereco: novoNumero(), triagem: 'manual' })
    await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
    const [k] = await sql`select ref_externa from canal where escritorio_id = ${s.esc}`
    m.sim.parear(k!.ref_externa, novoNumero())
    await entregar(m, estadoWaha(k!.ref_externa, 'WORKING'))
    await escreve(m, k!.ref_externa, { de: novoContato(), texto: 'conversa pessoal' })
    await conferirSaude(m.d, s.esc, c.id)
    expect((await ok(m, s.esc, 'u-admin', 'canal.saude')).linhas[0]).toMatchObject({ situacao: 'desligado', situacao_motivo: expect.stringContaining('outro número') })
    expect(await conversasDe(sql, s.esc)).toHaveLength(0)
  })
})

describe('envio', () => {
  it('sai identificada com quem fala; quem responde assume; as em sequência saem na ordem', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    for (const t of ['um', 'dois', 'três']) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: t })
    await drenar(m, c.esc, c.id)
    const l = enviadas(de)
    expect(l.map((x) => x.texto.split('\n').at(-1))).toEqual(['um', 'dois', 'três'])
    expect(l[0]!.texto).toContain('Ana')
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ responsavel_id: 'u-ana', status: 'em_atendimento' })
  })

  it('um arquivo por mensagem no WhatsApp, só do cliente da conversa', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    const d1 = await documento(sql, c, 'guia', {}), d2 = await documento(sql, c, 'guia', {})
    for (const id of [d1, d2]) {
      const g = await m.d.armazem.guardar({ escritorio_id: c.esc, documento_id: id, bytes: Buffer.from(`pdf ${id}`) })
      await sql`update documento set caminho = ${typeof g === 'string' ? g : (g as { caminho: string }).caminho} where escritorio_id = ${c.esc} and id = ${id}`
    }
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Seguem as guias', documento_ids: [d1, d2] })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de).map((x) => [x.tipo, x.arquivo?.nome, x.arquivo?.bytes.toString()])).toEqual([['arquivo', `${d1}.pdf`, `pdf ${d1}`], ['arquivo', `${d2}.pdf`, `pdf ${d2}`]])
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${c.esc}, 'c-2', 'pj', '002', '11222333000181', 'Outra Ltda', 'ativo', '2024-01-01', 'simples')`
    await sql`update documento set cliente_id = 'c-2' where escritorio_id = ${c.esc} and id = ${d1}`
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'guia', documento_ids: [d1] })).toMatchObject({ resultado: 'erro', codigo: 'DOCUMENTO_DE_OUTRO_CLIENTE' })
  })

  it('texto com lacuna ou link encurtado não sai', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá, {{nome}}' })).toMatchObject({ codigo: 'TEXTO_COM_LACUNA' })
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Veja https://bit.ly/abc' })).toMatchObject({ codigo: 'LINK_RECUSADO' })
  })

  it('a resposta se perdeu depois de enviada: confere no gateway e não manda de novo', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    m.sim.falhar(/POST \/api\/sendText/, 'cai_depois')
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    await drenar(m, c.esc, c.id)
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1)).toMatchObject({ status_entrega: 'enviada' })
  })

  it('caiu antes de sair: volta para a fila e sai uma vez', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    m.sim.falhar(/POST \/api\/sendText/, 'cai_antes')
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
  })

  it('arquivo em dúvida, sem confirmação em 15 min: não repete, avisa quem escreveu', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const id = await documento(sql, c, 'guia', {})
    const g = await m.d.armazem.guardar({ escritorio_id: c.esc, documento_id: id, bytes: Buffer.from('x') })
    await sql`update documento set caminho = ${typeof g === 'string' ? g : (g as { caminho: string }).caminho} where escritorio_id = ${c.esc} and id = ${id}`
    m.sim.falhar(/POST \/api\/sendFile/, 'cai_depois')
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Segue', documento_ids: [id] })
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0].estado).toBe('em_duvida')
    await sql`update entrega_mensagem set enviando_desde = now() - interval '16 minutes' where escritorio_id = ${c.esc}`
    await resolverPresas(m.d)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'AMBIGUO' })
    expect(enviadas(de)).toHaveLength(1)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem não entregue' and destinatario_ids = ${['u-ana']}`).toHaveLength(1)
  })

  it('dois workers no mesmo número não mandam em dobro', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    for (let i = 0; i < 6; i++) await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: `m${i}` })
    await Promise.all(Array.from({ length: 6 }, () => drenar(m, c.esc, c.id)))
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(6)
    expect(new Set(enviadas(de).map((x) => x.id)).size).toBe(6)
  })

  it('a repetição da mesma chamada com a mesma chave não cria outra mensagem', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const e = { conversa_id: cv.id, texto: 'Olá!' }
    const [a, b] = [await chamar(m, c.esc, 'u-ana', 'conversa.responder', e, 'chave-de-teste-1'), await chamar(m, c.esc, 'u-ana', 'conversa.responder', e, 'chave-de-teste-1')]
    expect(b.dados.mensagem_id).toBe(a.dados.mensagem_id)
    expect(await entregasDe(sql, c.esc)).toHaveLength(1)
  })
})

describe('opt-out', () => {
  it('SAIR para o que o escritório inicia; quem escreve de novo ainda é respondido', async () => {
    const c = await cenario()
    const { de, cv, identidade_id } = await conversa(c)
    const mod = await modelo(c, { setor: 'gestao_atendimento' })
    await escreve(m, c.sessao, { de, texto: 'SAIR', em: new Date(Date.now() + 1000) })
    expect(await iniciar(c, identidade_id, mod, { setor: 'gestao_atendimento' })).toMatchObject({ resultado: 'erro', codigo: 'OPT_OUT' })
    expect(await chamar(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Mas veja só' })).toMatchObject({ codigo: 'OPT_OUT' })
    await escreve(m, c.sessao, { de, texto: 'na verdade, preciso da guia', em: new Date(Date.now() + 3000) })
    expect(await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Claro, já mando.' })).toMatchObject({ entrega: 'na_fila' })
  })
  it('o descadastro que chega com o aviso já na fila também o segura', async () => {
    const c = await cenario()
    const f = await frio(c)
    expect((await iniciar(c, f.identidade_id, await modelo(c))).resultado).toBe('ok')
    await escreve(m, c.sessao, { de: f.de, texto: 'parar' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(f.de)).toHaveLength(0)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'OPT_OUT' })
  })
  it('em lote, só quem autorizou', async () => {
    const c = await cenario()
    const f = await frio(c)
    const mod = await modelo(c)
    expect(await iniciar(c, f.identidade_id, mod, { em_lote: true })).toMatchObject({ codigo: 'SEM_OPT_IN' })
  })
})

describe('ritmo', () => {
  it('iniciadas saem espaçadas; a resposta passa na frente', async () => {
    const r = await montar({ config: { intervalo_iniciadas_s: [30, 60] } })
    try {
      const s = await semear(sql)
      const c = { ...s, ...(await ligarNumero(r, sql, s.esc, { triagem: 'manual' })) }
      const mod = await ok(r, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'fiscal', nome: 'Guia', textos: ['Sua guia está pronta.'] })
      for (let i = 0; i < 3; i++) {
        const de = novoContato()
        const k = await contatoDoCliente(sql, c.esc, de)
        await ok(r, c.esc, 'u-ana', 'mensagem.enviar_modelo', { identidade_id: k.identidade_id, modelo_id: mod.modelo_id ?? mod.id })
      }
      await drenar(r, c.esc, c.id)
      expect(r.sim.waha).toHaveLength(1)
      const [k] = await sql`select extract(epoch from proxima_iniciada_em - now()) as s from ritmo_canal where escritorio_id = ${c.esc}`
      expect(Number(k!.s)).toBeGreaterThan(20)
      expect(Number(k!.s)).toBeLessThanOrEqual(60)
      const de = novoContato()
      await escreve(r, c.sessao, { de, texto: 'oi' })
      const cv = (await conversasDe(sql, c.esc)).at(-1)
      await ok(r, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
      await drenar(r, c.esc, c.id)
      expect(r.sim.waha).toHaveLength(2)
      expect(r.sim.waha[1]!.chat).toBe(de)
    } finally { await r.fechar() }
  })

  it('teto do dia estourado: a próxima espera o dia seguinte, não some', async () => {
    const c = await cenario()
    const mod = await modelo(c)
    const [a, b] = [await frio(c), await frio(c)]
    await iniciar(c, a.identidade_id, mod)
    await iniciar(c, b.identidade_id, mod)
    await sql`insert into ritmo_canal (escritorio_id, canal_id, dia, novos_no_dia) values (${c.esc}, ${c.id}, (now() at time zone 'America/Sao_Paulo')::date, ${m.d.config.novos_por_dia - 1})
              on conflict (escritorio_id, canal_id) do update set dia = excluded.dia, novos_no_dia = excluded.novos_no_dia`
    await drenar(m, c.esc, c.id)
    expect(enviadas(a.de).length + enviadas(b.de).length).toBe(1)
    const l = await entregasDe(sql, c.esc)
    expect(l.map((x) => x.estado).sort()).toEqual(['enviada', 'na_fila'])
    expect(new Date(l.find((x) => x.estado === 'na_fila').sair_em).getTime()).toBeGreaterThan(Date.now())
  })

  it('número em aquecimento só responde; restrito (463 no envio) para contatos novos e avisa', async () => {
    const c = await cenario({}, true)
    const mod = await modelo(c)
    const f = await frio(c)
    expect(await iniciar(c, f.identidade_id, mod)).toMatchObject({ codigo: 'NUMERO_EM_AQUECIMENTO' })
    const { cv, de } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    await sql`update canal set aquecimento_ate = null where escritorio_id = ${c.esc}`
    await iniciar(c, f.identidade_id, mod)
    m.sim.falhar(/POST \/api\/sendText/, { status: 500, corpo: { statusCode: 500, exception: { message: 'server returned error 463' } } })
    await sql`update entrega_mensagem set sair_em = now() + interval '1 hour' where escritorio_id = ${c.esc} and natureza = 'resposta'`
    await drenar(m, c.esc, c.id)
    expect((await sql`select restrito_codigo from canal where escritorio_id = ${c.esc}`)[0]!.restrito_codigo).toBe('463')
    expect((await entregasDe(sql, c.esc)).find((x) => x.natureza === 'iniciada')).toMatchObject({ estado: 'na_fila' })
    expect(await iniciar(c, (await frio(c)).identidade_id, mod)).toMatchObject({ codigo: 'NUMERO_RESTRITO' })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and natureza = 'resposta'`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
    expect(await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo like '%contatos novos pausados'`).not.toHaveLength(0)
    // Nunca reiniciar nem parear de novo por causa da restrição.
    expect(m.sim.chamadas.filter((x) => /\/(restart|start|logout)$/.test(x.url.pathname) && x.url.pathname.includes(c.sessao))).toHaveLength(0)
  })

  it('número sem WhatsApp: falha com o motivo e avisa', async () => {
    const c = await cenario()
    const f = await frio(c)
    m.sim.semWhatsapp.add(f.de.split('@')[0]!)
    await iniciar(c, f.identidade_id, await modelo(c))
    await drenar(m, c.esc, c.id)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'falhou', erro_codigo: 'SEM_WHATSAPP' })
  })
})

describe('integrante: cartão, automático ou desligado', () => {
  it('responder vira cartão com quem atende; aprovado, sai identificado como integrante', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: cv.id })
    const ctx = await comoIntegrante(m, c.esc)
    const r = (await m.registro.chamar(ctx, 'conversa.responder', { conversa_id: cv.id, texto: 'Sua guia vence dia 20.' })) as any
    expect(r.resultado).toBe('aguardando_aprovacao')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    const [k] = await sql`select * from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente'`
    await expect(decidir(m, c.esc, 'u-dp', { cartao_id: k!.id, decisao: 'aprovar' })).rejects.toThrow('não é para você')
    expect(await decidir(m, c.esc, 'u-ana', { cartao_id: k!.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    // Segundo clique: a mesma resposta, sem mandar de novo.
    expect(await decidir(m, c.esc, 'u-ana', { cartao_id: k!.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
    expect((await mensagensDe(sql, c.esc, cv.id)).at(-1)).toMatchObject({ autor_tipo: 'integrante' })
  })
  it('modelo segue o modo da categoria do escritório', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    const mod = await modelo(c, { setor: 'gestao_atendimento', categoria: 'guia_emitida', textos: ['Sua guia está pronta.'] })
    const ctx = await comoIntegrante(m, c.esc)
    const e = { conversa_id: cv.id, modelo_id: mod }
    expect(((await m.registro.chamar(ctx, 'mensagem.enviar_modelo', e)) as any).resultado).toBe('aguardando_aprovacao')
    const modo = (v: string) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: { guia_emitida: v }, envio_pilotos: ['c-1'] })} where id = ${c.esc}`
    await modo('desligado')
    expect(await m.registro.chamar(ctx, 'mensagem.enviar_modelo', e)).toMatchObject({ resultado: 'erro', codigo: 'ENVIO_DESLIGADO' })
    await modo('automatico')
    expect(await m.registro.chamar(ctx, 'mensagem.enviar_modelo', e)).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
  })
})

describe('desduplicação do eco', () => {
  it('o eco do que mandamos não vira mensagem nova', async () => {
    const c = await cenario()
    const { de, cv } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá!' })
    await drenar(m, c.esc, c.id)
    const x = enviadas(de)[0]!
    await entregar(m, mensagemWaha(c.sessao, { de, de_mim: true, source: 'api', texto: x.texto, id: x.id }))
    expect(await mensagensDe(sql, c.esc, cv.id)).toHaveLength(2)
  })
})
