import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RESPOSTAS_SIMULADAS } from '../../integrantes/testes/ambiente.ts'
import { contatoDoCliente, conversasDe, entregasDe, esperar, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'
import { receberWebhook } from '../src/entrada.ts'
import { mensagemWaha, pedidoWaha } from './simuladores.ts'

/** De ponta a ponta, com os workers de verdade no ar: aviso do WAHA → triagem conversando (B3) → envio. */
const sql = sqlAdmin()
let m: Montagem
/** O que acontece enquanto o modelo pensa, por texto do cliente. */
const durante = new Map<string, () => Promise<unknown>>()
beforeAll(async () => {
  m = await montar({
    workers: true,
    responder: (f) => f.responder('ges.triagem.conversar', async (e: any) => {
      const texto = JSON.stringify(e.conversa)
      for (const [t, fn] of durante) if (texto.includes(t)) await fn()
      return RESPOSTAS_SIMULADAS['ges.triagem.conversar']!(e)
    }),
  })
})
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
  return { ...s, ...(await ligarNumero(m, sql, s.esc, o)) }
}
const manda = (c: { sessao: string }, de: string, texto: string) => receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha(c.sessao, { de, texto })))
const enviadas = (chat: string) => m.sim.waha.filter((x) => x.chat === chat)

describe('triagem conversando no número compartilhado', () => {
  it('pergunta, entende a resposta e passa ao setor, sem menu e identificada', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length === 1, 60_000)
    expect(enviadas(de)[0]!.texto).not.toMatch(/\b1[.)]/)
    await manda(c, de, 'preciso da guia do imposto')
    const [cv] = await esperar(() => conversasDe(sql, c.esc), (l) => l[0]?.setor_id === 'fiscal', 60_000)
    expect(cv.etiquetas).toContain('triada')
    await esperar(async () => enviadas(de), (l) => l.length === 2, 60_000)
    const saidas = (await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'saida')
    expect(saidas.every((x) => x.autor_tipo === 'integrante')).toBe(true)
    // Depois de triada, a mensagem seguinte é do setor: o integrante não volta a falar.
    await manda(c, de, 'obrigado')
    await esperar(() => mensagensDe(sql, c.esc, cv.id), (l) => l.some((x) => x.corpo === 'obrigado'))
    await new Promise((r) => setTimeout(r, 3000))
    expect(enviadas(de)).toHaveLength(2)
  })
  it('escritório sem integrante usa o fluxo de menu como reserva', async () => {
    const c = await cenario()
    await sql`update integrante set situacao = 'pausado' where escritorio_id = ${c.esc}`
    const de = novoContato()
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length >= 1, 60_000)
    expect(enviadas(de).at(-1)!.texto).toMatch(/1/)
    expect((await conversasDe(sql, c.esc))[0].no_fluxo).toBe(true)
  })
  it('quem assume no meio da triagem fica com a conversa: o integrante se cala', async () => {
    const c = await cenario()
    const de = novoContato()
    await manda(c, de, 'oi')
    await esperar(async () => enviadas(de), (l) => l.length === 1, 60_000)
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: cv.id })
    await manda(c, de, 'preciso da guia do imposto')
    await new Promise((r) => setTimeout(r, 4000))
    expect(enviadas(de)).toHaveLength(1)
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ setor_id: 'gestao_atendimento', responsavel_id: 'u-ana' })
    expect((await entregasDe(sql, c.esc)).every((e) => e.estado === 'enviada')).toBe(true)
  })

  it.each([['perguntaria', 'bom dia, assunto alfa'], ['repassaria', 'preciso da minha guia beta']])('quem assume enquanto o modelo pensa fica com a conversa (o integrante %s)', async (_, texto) => {
    const c = await cenario()
    const de = novoContato()
    durante.set(texto, async () => {
      durante.delete(texto)
      const [cv] = await conversasDe(sql, c.esc)
      await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: cv.id })
    })
    await manda(c, de, texto)
    await esperar(() => sql`select estado from execucao where escritorio_id = ${c.esc} and procedimento_id = 'GES-TRIAR-REPASSAR'`, (l) => l.length === 1 && l[0]!.estado === 'concluida', 60_000)
    await new Promise((r) => setTimeout(r, 1000))
    expect(durante.has(texto)).toBe(false)
    expect(enviadas(de)).toHaveLength(0)
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv).toMatchObject({ setor_id: 'gestao_atendimento', responsavel_id: 'u-ana', status: 'em_atendimento' })
    expect(cv.etiquetas).not.toContain('triada')
    expect(await sql`select 1 from item_fila where escritorio_id = ${c.esc} and tipo = 'conversa_repassada'`).toHaveLength(0)
  })
  it.each([['fora do horário', 'ler_conversa', 'boa noite'], ['o aviso do repasse', 'repassar', 'preciso da guia']])('quem assume logo antes da mensagem automática cala %s', async (_, passo, texto) => {
    const c = await cenario()
    if (passo === 'ler_conversa') {
      // Aberto só num dia que não é hoje nem o vizinho.
      const dia = (new Date().getUTCDay() + 3) % 7
      await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ horario_atendimento: { ligado: true, inicio: '08:00', fim: '18:00', dias: [dia] } })} where id = ${c.esc}`
    }
    const nome = `assume_${passo}_${Date.now()}`
    await sql.unsafe(`create function ${nome}() returns trigger language plpgsql as $$ begin
      update conversa set responsavel_id = 'u-ana', status = 'em_atendimento', assumida_em = now() where escritorio_id = new.escritorio_id; return new; end $$;
      create trigger ${nome} after insert or update on passo_execucao for each row when (new.escritorio_id = '${c.esc}' and new.nome = '${passo}' and new.estado = 'concluido') execute function ${nome}()`)
    try {
      const de = novoContato()
      await manda(c, de, texto)
      await esperar(() => sql`select estado from execucao where escritorio_id = ${c.esc} and procedimento_id = 'GES-TRIAR-REPASSAR'`, (l) => l.length === 1 && l[0]!.estado === 'concluida', 60_000)
      await new Promise((r) => setTimeout(r, 1000))
      expect(enviadas(de)).toHaveLength(0)
      expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ responsavel_id: 'u-ana', status: 'em_atendimento' })
    } finally { await sql.unsafe(`drop trigger ${nome} on passo_execucao; drop function ${nome}()`) }
  })
})
