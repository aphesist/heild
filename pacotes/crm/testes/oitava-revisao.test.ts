import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { enderecoEmUso, lerCanal, mudarSituacao } from '../src/canal.ts'
import { avisarFalha, confirmarEntrega } from '../src/entrada.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregar, entregasDe, escreve, esperar, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'
import { estadoWaha } from './simuladores.ts'

/** A quinta leitura do delta: o que ainda chegava errado ao cliente e o que a equipe não ficava sabendo. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true, saida_parada: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario() {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, texto = 'oi') {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  const entrada = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'entrada')
  return { de, cv, entrada, ...k }
}
const textos = (chat: string) => m.sim.waha.filter((x) => x.chat === chat).map((x) => x.texto)
const erros = async (c: C) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo).filter(Boolean)
const configurar = (c: { esc: string }, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const salvar = (c: { esc: string }, o: Record<string, unknown> = {}) => chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Temos uma novidade sua.'], ...o })
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}) => String((await salvar(c, o)).dados.modelo_id)
const enviar = async (c: { esc: string }, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', e)) as any
const avisos = async (c: C, usuario: string) => (await sql`select titulo, corpo from notificacao where escritorio_id = ${c.esc} and ${usuario} = any(destinatario_ids) order by criado_em, id`) as unknown as { titulo: string; corpo: string }[]
const arquivarCliente = (c: C) => sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`

async function rodar(c: C, usuario: string, proc: string, documento_id: string) {
  const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, usuario), proc, { cliente_id: 'c-1', documento_id })
  return esperar(() => lerExecucao(sql, c.esc, execucao_id), (e) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
}
const decidirDoMotor = async (c: C, usuario: string, cartao_id: string, o: object = { decisao: 'aprovar' }) => m.motor.decidirCartao(await pessoa(sql, c.esc, usuario), { cartao_id, ...o } as never)
const fim = (c: C, id: string) => esperar(() => lerExecucao(sql, c.esc, id), (e) => ['concluida', 'falhou', 'cancelada', 'parcial'].includes(e.estado))

const DAS = { texto_extraido: 'DAS do Simples Nacional. Período de apuração: 10/2026.', valor_centavos: 910000, apuracao: { DAS: { '2026-10': 910000 } } }
const REFEITA = { valor_centavos: 870000, apuracao: { DAS: { '2026-10': 870000 } } }
/** A guia sem código de receita, com o cartão esperando. */
async function guiaNoCartao() {
  const c = await cenario()
  const v = await conversa(c, 'minha guia')
  const guia = await guiaLiberada(m, sql, c, DAS)
  await sql`update documento set mensagem_id = ${v.entrada.id} where id = ${guia}`
  const ex = await rodar(c, 'u-fiscal', 'FIS-GUIA-CONFERIR', guia)
  expect(ex.estado).toBe('aguardando_cartao')
  return { c, ...v, guia, ex }
}
type G = Awaited<ReturnType<typeof guiaNoCartao>>
const envioDa = async (g: G) => (await sql`select metadados->'guia_conferida'->'envio' as envio from documento where id = ${g.guia}`)[0]!.envio
/** Aprovada e na fila de saída. */
async function guiaNaFila() {
  const g = await guiaNoCartao()
  await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
  expect((await fim(g.c, g.ex.id)).estado).toBe('concluida')
  expect(await envioDa(g)).toMatchObject({ enviada: true })
  return { ...g, mensagem_id: String((await entregasDe(sql, g.c.esc))[0].mensagem_id) }
}

describe('o cartão da guia mostra a mensagem inteira', () => {
  it('no WhatsApp, junto do destinatário', async () => {
    const g = await guiaNoCartao()
    const k = (await sql`select argumentos, resumo_humano from cartao_aprovacao where id = ${g.ex.cartao_id!}`)[0]! as any
    expect(k.argumentos.para).toMatchObject({ endereco: `+${g.de.split('@')[0]}`, mensagem: expect.stringContaining('DAS') })
    expect(k.resumo_humano).toContain(`Mensagem: “${k.argumentos.para.mensagem}”.`)
    await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
    expect((await fim(g.c, g.ex.id)).estado).toBe('concluida')
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de).join('\n')).toContain(k.argumentos.para.mensagem)
  })
  it('no chat do app, sozinha', async () => {
    const c = await cenario()
    const v = await conversa(c, 'minha guia')
    await sql`update conversa set canal_id = null, canal_resposta_atual = 'app_cliente' where id = ${v.cv.id}`
    const guia = await guiaLiberada(m, sql, c, DAS)
    await sql`update documento set mensagem_id = ${v.entrada.id} where id = ${guia}`
    const ex = await rodar(c, 'u-fiscal', 'FIS-GUIA-CONFERIR', guia)
    const k = (await sql`select argumentos, resumo_humano from cartao_aprovacao where id = ${ex.cartao_id!}`)[0]! as any
    expect(k.argumentos).toMatchObject({ para: null, mensagem: expect.stringContaining('DAS') })
    expect(k.resumo_humano).toContain(`Mensagem: “${k.argumentos.mensagem}”.`)
    await decidirDoMotor(c, 'u-fiscal', ex.cartao_id!)
    expect((await fim(c, ex.id)).estado).toBe('concluida')
    expect((await mensagensDe(sql, c.esc, v.cv.id)).filter((x) => x.direcao === 'saida').map((x) => x.corpo).join('\n')).toContain(k.argumentos.mensagem)
  })
})

describe('B2. o cliente arquivado não recebe mais nada com dado dele', () => {
  it('a guia aprovada e na fila não sai', async () => {
    const g = await guiaNaFila()
    await arquivarCliente(g.c)
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toEqual([])
    expect(await erros(g.c)).toEqual(['CLIENTE_ARQUIVADO'])
  })
  it('no automático, nem o que já estava na fila nem o pedido depois', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await configurar(c, { guia_emitida: 'automatico' })
    const modelo_id = await modelo(c, { categoria: 'guia_emitida', textos: ['O documento {documento} está no app.'] })
    const registro_id = await guiaLiberada(m, sql, c)
    expect((await enviar(c, { conversa_id: cv.id, modelo_id, registro_id })).resultado).toBe('ok')
    await arquivarCliente(c)
    expect(await enviar(c, { conversa_id: cv.id, modelo_id, registro_id })).toMatchObject({ codigo: 'CLIENTE_ARQUIVADO' })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
  })
})

describe('B3. o assunto do e-mail é escrito para o cliente', () => {
  async function comCaixa() {
    const s = await semear(sql)
    const endereco = `caixa${Date.now()}${Math.floor(Math.random() * 1e6)}@escritorio.test`
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'email_local', endereco })
    await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
    const contato = async () => {
      const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${s.esc}, 'Marina Souza', 'cliente') returning id`
      const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${s.esc}, ${p!.id}, 'email', ${`marina${Math.random()}@padaria.test`}, true, true) returning id`
      await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${s.esc}, ${p!.id}, 'c-1')`
      return String(i!.id)
    }
    return { ...s, contato }
  }
  it('o nome do modelo é da equipe e não sai: vai o assunto do modelo ou, sem ele, o da categoria', async () => {
    const c = await comCaixa()
    const assunto = async (o: Record<string, unknown>) => {
      const r = await ok(m, c.esc, 'u-admin', 'mensagem.enviar_modelo', { identidade_id: await c.contato(), modelo_id: await modelo(c, { nome: 'Cobrar cliente enrolado (3a vez)', ...o }) })
      return (await conversasDe(sql, c.esc)).find((x) => x.id === r.conversa_id).assunto
    }
    expect(await assunto({ categoria: 'documento_faltando' })).toBe('Falta um documento')
    expect(await assunto({})).toBe('Mensagem do seu escritório de contabilidade')
    expect(await assunto({ categoria: 'documento_faltando', assunto: 'Precisamos de um documento seu' })).toBe('Precisamos de um documento seu')
  })
  it('o assunto passa pela trava do texto, sem variável e numa linha só', async () => {
    const c = await cenario()
    for (const assunto of ['Guia de {cliente}', 'Guia\nnova', '\u2800\u2800\u2800']) expect(await salvar(c, { assunto }), assunto).toMatchObject({ resultado: 'erro' })
    await configurar(c, { guia_emitida: 'automatico' })
    expect(await salvar(c, { categoria: 'guia_emitida', assunto: 'A guia vence dia 20' })).toMatchObject({ codigo: 'MODELO_COM_NUMERO' })
    // Salvo antes, com a categoria no cartão, ele impede de ligar o automático.
    await configurar(c, {})
    expect(await salvar(c, { categoria: 'guia_emitida', assunto: 'A guia vence dia 20' })).toMatchObject({ resultado: 'ok' })
    expect(await chamar(m, c.esc, 'u-admin', 'envio_cliente.configurar', { categoria: 'guia_emitida', modo: 'automatico' })).toMatchObject({ codigo: 'MODELO_COM_NUMERO' })
  })
  it('o assunto trocado com o cartão esperando: não se aprova', async () => {
    const c = await comCaixa()
    const base = { nome: 'Aviso', setor: 'gestao_atendimento', textos: ['Temos uma novidade sua.'], assunto: 'Uma novidade' }
    const modelo_id = await modelo(c, base)
    const { cartao_id } = await enviar(c, { identidade_id: await c.contato(), modelo_id })
    await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { modelo_id, ...base, assunto: 'Outra novidade' })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'ASSUNTO_MUDOU' })
  })
})

describe('B4. a retificadora que chega solta', () => {
  const retificadora = (g: { c: C }) => guiaLiberada(m, sql, g.c, { ...DAS, ...REFEITA })
  it('com o cartão esperando, a guia antiga não se aprova; aprovada, não sai', async () => {
    const g = await guiaNoCartao()
    await retificadora(g)
    await expect(decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)).rejects.toThrow('Há uma guia mais nova de DAS em 10/2026')
    const f = await guiaNaFila()
    await retificadora(f)
    await drenar(m, f.c.esc, f.c.id)
    expect(textos(f.de)).toEqual([])
    expect(await erros(f.c)).toEqual(['DADO_MUDOU'])
  })
  it('a repetida também barra: a mensagem diz qual é, e basta arquivá-la', async () => {
    const g = await guiaNoCartao()
    const repetida = await guiaLiberada(m, sql, g.c, DAS)
    await sql`update documento set nome_arquivo = 'das-copia.pdf' where id = ${repetida}`
    await expect(decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)).rejects.toThrow('“das-copia.pdf”, do mesmo valor. Se for repetida, basta arquivá-la')
    await sql`update documento set arquivado_em = now() where id = ${repetida}`
    await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
    await fim(g.c, g.ex.id)
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toHaveLength(1)
    // De outro valor, é retificadora: a mensagem não sugere arquivar.
    const h = await guiaNoCartao()
    await retificadora(h)
    await expect(decidirDoMotor(h.c, 'u-fiscal', h.ex.cartao_id!)).rejects.not.toThrow('basta arquivá-la')
  })
  it('a guia de outro tributo, de outro mês, de outro cliente ou mais velha não atrapalha', async () => {
    const g = await guiaNaFila()
    await guiaLiberada(m, sql, g.c, { valor_centavos: 1, apuracao: { ISS: { '2026-10': 1 } } })
    await guiaLiberada(m, sql, g.c, { valor_centavos: 1, apuracao: { DAS: { '2026-11': 1 } } })
    const outro = await retificadora(g)
    await sql`update documento set cliente_id = 'c-2' where id = ${outro}`
    const velha = await retificadora(g)
    await sql`update documento set criado_em = criado_em - interval '1 hour' where id = ${velha}`
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toHaveLength(1)
  })
  it('vale para a guia com código de receita, que sai sozinha', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    await configurar(c, { guia_emitida: 'automatico' })
    const modelo_id = await modelo(c, { categoria: 'guia_emitida', textos: ['O documento {documento} está no app.'] })
    const darf = (v: number) => guiaLiberada(m, sql, c, { codigo_receita: '2089', competencia: '2026-10', valor_centavos: v, apuracao: { IRPJ: { '2026-10': v } } })
    const antiga = await darf(1000)
    expect((await enviar(c, { conversa_id: cv.id, modelo_id, registro_id: antiga })).resultado).toBe('ok')
    await darf(900)
    expect(await enviar(c, { conversa_id: cv.id, modelo_id, registro_id: antiga })).toMatchObject({ codigo: 'REGISTRO_INVALIDO', mensagem: expect.stringContaining('guia mais nova de IRPJ') })
    await drenar(m, c.esc, c.id)
    expect(textos(de)).toEqual([])
  })
})

describe('B5. a falha depois de aprovar chega a quem aprovou, e a guia volta a poder ser conferida', () => {
  it('a guia muda entre a aprovação e o efeito', async () => {
    const g = await guiaNoCartao()
    // Outra pessoa também podia decidir, e não decidiu.
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`update cartao_aprovacao set pode_aprovar = array['u-fiscal', 'u-bruno'] where id = ${g.ex.cartao_id}`
    })
    // O gatilho muda a guia na própria transação da decisão, depois da conferência de quem aprova: sem depender do relógio.
    const nome = `muda_${g.guia.replace(/\W/g, '_')}`
    await sql.unsafe(`create function public.${nome}() returns trigger language plpgsql security definer set search_path = public as $$ begin update documento set metadados = metadados || '${JSON.stringify(REFEITA)}'::jsonb where id = '${g.guia}'; return null; end $$;
      create trigger ${nome} after update on public.cartao_aprovacao for each row when (new.id = '${g.ex.cartao_id}' and new.status = 'aprovado') execute function public.${nome}()`)
    try {
      await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
      expect(await fim(g.c, g.ex.id)).toMatchObject({ estado: 'falhou', erro: { codigo: 'CARTAO_DESATUALIZADO' } })
    } finally {
      await sql.unsafe(`drop trigger ${nome} on public.cartao_aprovacao; drop function public.${nome}()`)
    }
    expect(await entregasDe(sql, g.c.esc)).toHaveLength(0)
    const [a, ...mais] = await avisos(g.c, 'u-fiscal')
    expect(mais).toEqual([])
    expect(a!.titulo).toContain('parou depois da sua aprovação')
    expect(a!.corpo).toMatch(/8\.700,00[\s\S]*Nada foi enviado ao cliente: confira a guia de novo\./)
    expect(a!.corpo).not.toContain('Recuse')
    // Só a quem aprovou, que leu o cartão: mais ninguém recebe o motivo.
    expect((await sql`select destinatario_ids from notificacao where escritorio_id = ${g.c.esc} and titulo like '%parou depois da sua aprovação'`).map((x) => x.destinatario_ids)).toEqual([['u-fiscal']])
    expect((await rodar(g.c, 'u-fiscal', 'FIS-GUIA-CONFERIR', g.guia)).estado).toBe('aguardando_cartao')
  })
  it('a guia muda com a mensagem na fila: o aviso diz o quê, e a guia nova sai pela conferência seguinte', async () => {
    const g = await guiaNaFila()
    // A conversa tem outra pessoa como responsável: as duas ficam sabendo.
    await sql`update conversa set responsavel_id = 'u-bruno' where id = ${g.cv.id}`
    await sql`update documento set metadados = metadados || ${sql.json(REFEITA)} where id = ${g.guia}`
    await drenar(m, g.c.esc, g.c.id)
    for (const quem of ['u-fiscal', 'u-bruno']) {
      const a = (await avisos(g.c, quem)).find((x) => x.titulo === 'Mensagem não entregue')
      expect(a?.corpo, quem).toMatch(/8\.700,00[\s\S]*pode ser conferido de novo/)
    }
    expect(await envioDa(g)).toMatchObject({ enviada: false, motivo: expect.stringContaining('8.700,00') })
    const ex = await rodar(g.c, 'u-fiscal', 'FIS-GUIA-CONFERIR', g.guia)
    expect(ex.estado).toBe('aguardando_cartao')
    await decidirDoMotor(g.c, 'u-fiscal', ex.cartao_id!)
    expect((await fim(g.c, ex.id)).estado).toBe('concluida')
    await drenar(m, g.c.esc, g.c.id)
    expect(textos(g.de)).toEqual([expect.stringContaining('8.700,00')])
    expect(await envioDa(g)).toMatchObject({ enviada: true })
    // Entregue, não se confere de novo.
    expect(await rodar(g.c, 'u-fiscal', 'FIS-GUIA-CONFERIR', g.guia)).toMatchObject({ estado: 'falhou', erro: { codigo: 'JA_FEITO' } })
  })
  it('recusada na hora de escrever, quem aprovou também fica sabendo', async () => {
    const g = await guiaNoCartao()
    await sql`update conversa set cliente_inferido = true, responsavel_id = 'u-bruno' where id = ${g.cv.id}`
    await decidirDoMotor(g.c, 'u-fiscal', g.ex.cartao_id!)
    await fim(g.c, g.ex.id)
    expect((await avisos(g.c, 'u-fiscal')).find((x) => x.titulo === 'O integrante não pôde escrever ao cliente')?.corpo).toContain('pode ser conferido de novo')
    expect((await rodar(g.c, 'u-fiscal', 'FIS-GUIA-CONFERIR', g.guia)).estado).toBe('aguardando_cartao')
  })
  it('sem saber se saiu, a guia segue como enviada; e a que chegou depois de dada como perdida volta a ser', async () => {
    const g = await guiaNaFila()
    const falha = (codigo: string) => comEscritorio(sql, g.c.esc, (tx) => avisarFalha(m.d, tx, g.mensagem_id, { codigo, mensagem: 'Não deu.' }))
    await falha('AMBIGUO')
    // Quem aprovou é avisado, sem o convite a conferir de novo.
    expect((await avisos(g.c, 'u-fiscal')).map((x) => x.corpo)).toEqual(['Não deu.'])
    expect(await envioDa(g)).toMatchObject({ enviada: true })
    await falha('INDISPONIVEL')
    expect(await envioDa(g)).toMatchObject({ enviada: false })
    await sql`update mensagem set status_entrega = 'falhou' where id = ${g.mensagem_id}`
    await comEscritorio(sql, g.c.esc, (tx) => confirmarEntrega(m.d, tx, { mensagem_id: g.mensagem_id, id_externo: `x-${g.mensagem_id}`, situacao: 'entregue', erro: null, em: new Date() }))
    expect(await envioDa(g)).toMatchObject({ enviada: true })
  })
})

describe('B6. o texto do cartão tem de dizer alguma coisa', () => {
  it('invisível, só sinais ou com chave sem preencher: não se aprova, nem entra na base', async () => {
    const c = await cenario()
    await comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(BASE_PADRAO) as never)}, 1)`)
    const v = await conversa(c, 'Como pego a segunda via do boleto?')
    const doc = await arquivo(m, sql, c)
    await sql`update documento set tipo = 'mensagem', mensagem_id = ${v.entrada.id}, metadados = ${sql.json({ texto_extraido: 'Como pego a segunda via do boleto?' })} where id = ${doc}`
    const ex = await rodar(c, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    const [k] = await sql`select argumentos from cartao_aprovacao where id = ${ex.cartao_id}`
    for (const resposta of ['\u200B', '\u2800\u2800', '\u3164', '...', 'Oi, {cliente}! Fica no app.', '{}']) {
      await expect(decidirDoMotor(c, 'u-ana', ex.cartao_id!, { decisao: 'editar', argumentos_editados: { ...k!.argumentos, texto: resposta } }), JSON.stringify(resposta)).rejects.toThrow()
      expect((await chamar(m, c.esc, 'u-gestora', 'base_perguntas.salvar', { pergunta: 'Como mando as notas?', resposta: resposta.padEnd(5, resposta) })).resultado, JSON.stringify(resposta)).toBe('erro')
    }
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    await decidirDoMotor(c, 'u-ana', ex.cartao_id!, { decisao: 'editar', argumentos_editados: { ...k!.argumentos, texto: 'Fica no app (menu Boletos).' } })
    expect((await fim(c, ex.id)).estado).toBe('concluida')
  })
})

describe('B7. a fila do cliente anterior, só do que a pessoa lê', () => {
  it('de conversa de outro setor, quem religa recebe só a conta', async () => {
    const c = await cenario()
    const { cv, identidade_id } = await conversa(c)
    const outra = await ok(m, c.esc, 'u-gestora', 'conversa.criar', { setor: 'fiscal', identidade_id, canal_id: c.id })
    await ok(m, c.esc, 'u-admin', 'conversa.responder', { conversa_id: outra.conversa_id, texto: 'O seu documento está pronto.' })
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-ana' and setor_id = 'fiscal'`
    const r = await ok(m, c.esc, 'u-ana', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })
    expect(r).toMatchObject({ fila_do_anterior: [], fila_do_anterior_oculta: 1 })
    expect(JSON.stringify(r)).not.toContain(outra.conversa_id)
    await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })
    expect(await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })).toMatchObject({ fila_do_anterior: [{ conversa_id: outra.conversa_id }], fila_do_anterior_oculta: 0 })
  })
})

describe('a mensagem que o banco não deixa conferir', () => {
  it('tenta de novo e, no limite, falha com aviso a quem escreveu e à gestão; a seguinte da conversa sai', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const ruim = await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'primeira' })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'segunda' })
    // Um registro malformado: a releitura cai toda vez, como cairia com o banco recusando a consulta.
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`update mensagem set extras = coalesce(extras, '{}'::jsonb) || '{"categoria": "guia_emitida", "registro": {"tipo": "documento", "id": "x", "valores": null}}'::jsonb where id = ${ruim.mensagem_id}`
    })
    const da = async () => (await entregasDe(sql, c.esc)).find((x) => x.mensagem_id === ruim.mensagem_id)
    for (let n = 1; n <= m.d.config.tentativas_envio; n++) {
      // Antes do limite, ela segura a vez, sem aviso.
      expect(textos(de)).toEqual([])
      expect((await avisos(c, 'u-gestora')).filter((x) => x.titulo === 'Uma mensagem não pôde ser conferida')).toEqual([])
      await sql`update entrega_mensagem set sair_em = now() where mensagem_id = ${ruim.mensagem_id}`
      await drenar(m, c.esc, c.id)
      expect(await da()).toMatchObject({ tentativas: n, erro_codigo: 'ERRO_INTERNO', estado: n < m.d.config.tentativas_envio ? 'na_fila' : 'falhou' })
    }
    expect(textos(de)).toEqual([expect.stringContaining('segunda')])
    expect((await avisos(c, 'u-gestora')).filter((x) => x.titulo === 'Uma mensagem não pôde ser conferida')).toHaveLength(1)
    expect((await avisos(c, 'u-ana')).filter((x) => x.titulo === 'Mensagem não entregue')).toHaveLength(1)
  })
})

describe('o canal que muda por dois lados ao mesmo tempo', () => {
  /** Segura a linha do canal, espera o outro lado parar numa trava e só então prova o número, como a conferência de saúde. */
  async function aoMesmoTempo(outro: (c: C) => Promise<unknown>) {
    const c = await cenario()
    await sql`update canal set situacao = 'conectando', conectado_em = null where escritorio_id = ${c.esc} and id = ${c.id}`
    const antes = await conectou(c)
    let doOutro!: Promise<unknown>
    await comEscritorio(m.d.sql, c.esc, async (tx) => {
      const canal = await lerCanal(tx, c.id, true)
      const [eu] = await tx`select pg_backend_pid() as pid`
      doOutro = outro(c).catch((e: Error) => e)
      await esperar(async () => (await sql`select count(*)::int as n from pg_stat_activity where ${eu!.pid} = any(pg_blocking_pids(pid))`)[0]!.n as number, (n) => n > 0)
      await mudarSituacao(m.d, tx, canal, 'conectado', null)
    })
    expect(await doOutro).not.toBeInstanceOf(Error)
    const [k] = await sql`select situacao from canal where escritorio_id = ${c.esc} and id = ${c.id}`
    return { situacao: k!.situacao, vezes: (await conectou(c)) - antes }
  }
  const conectou = async (c: C) => (await sql`select count(*)::int as n from evento where escritorio_id = ${c.esc} and nome = 'canal.conectar'`)[0]!.n as number

  it('o aviso da sessão espera a conferência de saúde, e a trilha diz uma vez que conectou', async () => {
    expect(await aoMesmoTempo((c) => entregar(m, estadoWaha(c.sessao, 'WORKING')))).toEqual({ situacao: 'conectado', vezes: 1 })
  })
  it('quem reserva o número (canal.conectar) trava o canal antes do número: um não espera o outro', async () => {
    const reservar = (c: C) => comEscritorio(m.d.sql, c.esc, async (tx) => {
      expect(await enderecoEmUso(tx, await lerCanal(tx, c.id))).toBe(false)
      await tx`update canal set situacao_motivo = null where id = ${c.id}`
    })
    expect((await aoMesmoTempo(reservar)).situacao).toBe('conectado')
  })
})
