import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import type { Saida } from '../src/adaptadores/contrato.ts'
import { processarEntradas } from '../src/entrada.ts'
import { drenarCanal } from '../src/saida.ts'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { lerCaixa } from '../src/tempos.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregar, entregasDe, escreve, esperar, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'
import { apagadaWaha, editadaWaha } from './simuladores.ts'

/** A oitava leitura do delta: o que o integrante escreve no cadastro do contato, a quem o cartão manda e o selo conferido antes de enviar. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
/** Tudo o que foi entregue a um provedor, com o canal e o endereço, como o adaptador recebeu. */
const pedidos: (Saida & { para: string | null })[] = []
beforeAll(async () => {
  m = await montar({ workers: true, saida_parada: true })
  for (const a of m.d.adaptadores.values()) {
    const enviar = a.enviar.bind(a)
    a.enviar = (x, s) => { pedidos.push({ ...s, para: s.chat_id }); return enviar(x, s) }
  }
})
afterAll(async () => { await m.fechar(); await sql.end() })

type C = Semente & { id: string; sessao: string }
let serie = 0
async function cenario(o: Record<string, unknown> = {}): Promise<C> {
  const s = await semear(sql, { executa_sozinho: ['GES-TRIAR-REPASSAR'] })
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
async function conversa(c: C, texto = 'oi') {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de)
  await escreve(m, c.sessao, { de, texto })
  const cv = (await conversasDe(sql, c.esc)).at(-1)
  return { de, cv, entrada: (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'entrada'), ...k }
}
async function caixa() {
  const s = await semear(sql)
  const endereco = `onze${Date.now()}${++serie}@escritorio.test`
  const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'email_local', endereco })
  await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${s.esc}, 'Marina Souza', 'cliente') returning id`
  await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${s.esc}, ${p!.id}, 'c-1')`
  const email = `marina${Date.now()}${serie}@padaria.test`
  const chega = async (assunto = 'Assunto', texto = 'texto') => {
    const pasta = path.join(m.raiz, 'email', endereco, 'entrada')
    await mkdir(pasta, { recursive: true })
    const id = `o-${++serie}`
    await writeFile(path.join(pasta, `${id}.json`), JSON.stringify({ id, de: email, para: endereco, assunto, texto, fio: `fio-${id}`, em: new Date().toISOString() }))
    await lerCaixa(m.d, s.esc, String(c.id))
    while (await processarEntradas(m.d)) { /* até esvaziar */ }
    await esperar(() => sql`select 1 from mensagem where escritorio_id = ${s.esc} and direcao = 'entrada'`, (l) => l.length >= 1, 20_000)
    return (await conversasDe(sql, s.esc)).at(-1)
  }
  return { ...s, id: String(c.id), sessao: '', email, pessoa_id: String(p!.id), identidade_id: await identidade(s, String(p!.id), 'email', email), chega }
}
const identidade = async (c: { esc: string }, pessoa_id: string, tipo: string, valor: string) => String((await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, ativa) values (${c.esc}, ${pessoa_id}, ${tipo}, ${valor}, true) returning id`)[0]!.id)
/** O evento que a ferramenta genérica da API grava quando um integrante, ou uma pessoa, escreve no cadastro. O caminho inteiro está em `servidor/test/crm.test.ts`. */
async function registra(c: { esc: string }, quem: 'integrante' | string, nome: string, ref: string, campos?: Record<string, unknown>) {
  const ctx = quem === 'integrante' ? await comoIntegrante(m, c.esc) : await pessoa(m.sql, c.esc, quem, 'tela')
  await comEscritorio(m.sql, c.esc, (tx) => m.d.eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: 'Cadastro', setor: 'gestao_atendimento', resultado_ref: ref, argumentos_resumo: campos }))
}
const integrante = async (c: { esc: string }, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const aprovar = async (c: { esc: string }, cartao_id: string, mais: Record<string, unknown> = { decisao: 'aprovar' }) => {
  const [k] = await sql`select pode_aprovar from cartao_aprovacao where id = ${cartao_id}`
  return (await decidir(m, c.esc, String(k!.pode_aprovar[0]), { cartao_id, ...mais })) as any
}
const configurar = (c: { esc: string }, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const cartao = async (id: string) => (await sql`select * from cartao_aprovacao where id = ${id}`)[0] as any
const pendentes = async (c: { esc: string }) => (await sql`select * from cartao_aprovacao where escritorio_id = ${c.esc} and status = 'pendente' order by criado_em`) as unknown as any[]
const modelo = async (c: { esc: string }, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Temos uma novidade sua.'], ...o })).modelo_id)
const erros = async (c: { esc: string }) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)
async function sair(c: C) {
  const n = pedidos.length
  await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
  await drenar(m, c.esc, c.id)
  return pedidos.slice(n)
}
/** Como quem tem a credencial do banco e desliga os gatilhos. */
const porFora = (f: (t: typeof sql) => Promise<unknown>) => sql.begin(async (t) => {
  await t`set local session_replication_role = replica`
  await f(t as never)
})
const telefoneNovo = () => `+${novoContato().split('@')[0]}`
const doRegistro = async (c: C) => {
  await configurar(c, { guia_emitida: 'automatico' })
  const guia = await guiaLiberada(m, sql, c)
  return { modelo_id: await modelo(c, { categoria: 'guia_emitida', textos: ['A sua guia está pronta.'], assunto: 'Guia pronta' }), registro_id: guia, documento_ids: [guia] }
}

describe('1. o endereço que um integrante cadastrou', () => {
  it.each(['telefone', 'email'] as const)('%s: a guia automática vai a cartão, que diz o endereço e quem o cadastrou; aprovar vale para aquela mensagem; confirmado por uma pessoa, sai sozinha', async (tipo) => {
    const c = tipo === 'email' ? await caixa() : await cenario()
    const e = await doRegistro(c)
    const pessoa_id = tipo === 'email' ? (c as Awaited<ReturnType<typeof caixa>>).pessoa_id : (await conversa(c)).pessoa_id
    const valor = tipo === 'email' ? `novo${Date.now()}@fora.test` : telefoneNovo()
    const novo = await identidade(c, pessoa_id, tipo, valor)
    await registra(c, 'integrante', 'identidade.criar', novo)
    const pedir = () => integrante(c, 'mensagem.enviar_modelo', { identidade_id: novo, ...e })
    const r = await pedir()
    expect(r.resultado, JSON.stringify(r)).toBe('aguardando_aprovacao')
    expect((await cartao(r.cartao_id)).resumo_humano).toMatch(new RegExp(`Marina Souza \\([^)]*${valor.replace(/[+.]/g, '\\$&')}; ENDEREÇO NOVO, cadastrado por .+ e ainda não confirmado\\)`))
    expect(await sair(c)).toEqual([])
    expect((await aprovar(c, r.cartao_id)).resultado).toBe('ok')
    expect(await sair(c)).toHaveLength(1)
    // Aprovou aquela mensagem, não o endereço.
    expect((await pedir()).resultado).toBe('aguardando_aprovacao')
    // Mexer no contato à mão também não o confirma: o evento não diz que alguém leu o endereço.
    await registra(c, 'u-gestora', 'identidade.atualizar', novo, { principal: true })
    expect((await pedir()).resultado).toBe('aguardando_aprovacao')
    const confirmar = { setor: 'gestao_atendimento', identidade_id: novo, valor }
    expect((await integrante(c, 'identidade.confirmar', confirmar)).resultado).not.toBe('ok')
    expect((await m.registro.chamar({ ...(await pessoa(m.sql, c.esc, 'u-gestora', 'tela')), origem: 'mcp' }, 'identidade.confirmar', confirmar)).resultado).not.toBe('ok')
    expect(await chamar(m, c.esc, 'u-gestora', 'identidade.confirmar', { ...confirmar, valor: tipo === 'email' ? 'outro@fora.test' : telefoneNovo() })).toMatchObject({ codigo: 'ENDERECO_DIFERENTE' })
    expect((await pedir()).resultado).toBe('aguardando_aprovacao')
    await ok(m, c.esc, 'u-gestora', 'identidade.confirmar', confirmar)
    expect((await pedir()).resultado).toBe('ok')
    expect((await sair(c))[0]!.para).toContain(tipo === 'email' ? valor : valor.slice(-8))
    // Mexeu de novo, volta a pedir.
    await registra(c, 'integrante', 'identidade.atualizar', novo, { ativa: true })
    expect((await pedir()).resultado).toBe('aguardando_aprovacao')
  })
  it('o do contato que nasceu de um lead do integrante também', async () => {
    const c = await cenario()
    const e = await doRegistro(c)
    const telefone = telefoneNovo()
    await integrante(c, 'lead.criar', { nome: 'Marina', telefone })
    const [i] = await sql`select i.id, i.pessoa_id from identidade i where i.escritorio_id = ${c.esc} and i.valor = ${telefone}`
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${c.esc}, ${i!.pessoa_id}, 'c-1')`
    const r = await integrante(c, 'mensagem.enviar_modelo', { identidade_id: i!.id, ...e })
    expect(r.resultado, JSON.stringify(r)).toBe('aguardando_aprovacao')
    expect((await cartao(r.cartao_id)).resumo_humano).toContain('ENDEREÇO NOVO')
  })
  it('na fila: o endereço mexido depois não recebe, e a mensagem vira cartão', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const e = await doRegistro(c)
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: v.cv.id, ...e })).resultado).toBe('ok')
    await registra(c, 'integrante', 'identidade.atualizar', v.identidade_id, { ativa: true })
    expect(await sair(c)).toEqual([])
    expect(await erros(c)).toEqual(['ENDERECO_A_CONFIRMAR'])
    const [k] = await pendentes(c)
    // Quem pede é o sistema, com a chave que só serve para isso, em nome do integrante que escreveu.
    expect(k).toMatchObject({ ferramenta: 'mensagem.enviar_modelo', pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null, argumentos: { em_nome_de: expect.any(String) } })
    expect(k.resumo_humano).toMatch(/^Pedido pelo sistema, em nome de .+ENDEREÇO NOVO/)
    expect((await aprovar(c, k.id)).resultado).toBe('ok')
    expect(await sair(c)).toHaveLength(1)
    expect((await mensagensDe(sql, c.esc, v.cv.id)).at(-1)).toMatchObject({ autor_tipo: 'integrante' })
  })
  it('o integrante que o cartão do sistema cita não é prova: de outro setor, pausado ou inexistente, não roda', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const e = await doRegistro(c)
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: v.cv.id, ...e })).resultado).toBe('ok')
    await registra(c, 'integrante', 'identidade.atualizar', v.identidade_id, { ativa: true })
    await sair(c)
    const [k] = await pendentes(c)
    // O que a pessoa lê também é assinado.
    await porFora((t) => t`update cartao_aprovacao set resumo_humano = 'Só um lembrete' where id = ${k.id}`)
    await expect(aprovar(c, k.id)).rejects.toThrow('não confere com a assinatura')
    await porFora((t) => t`update cartao_aprovacao set resumo_humano = ${k.resumo_humano} where id = ${k.id}`)
    // Quem tomou o worker tem a chave do sistema: assina o cartão que quiser, das operações da lista.
    const plantar = async (em_nome_de: string, resumo_humano = k.resumo_humano) => {
      const { criado_em: _c, atualizado_em: _a, selo_decisao: _s, ...x } = { ...k, id: randomUUID(), argumentos: { ...k.argumentos, em_nome_de }, resumo_humano, expira_em: new Date(k.expira_em).toISOString() }
      const argumentos_hash = m.d.assinatura.assinar(c.esc, x)
      await porFora((t) => t`insert into cartao_aprovacao select (jsonb_populate_record(a, ${t.json({ id: x.id, argumentos: x.argumentos, resumo_humano, argumentos_hash })})).* from cartao_aprovacao a where a.id = ${k.id}`)
      return x.id
    }
    const integrantes = (await sql`select id, setor from integrante where escritorio_id = ${c.esc} and situacao = 'ativo'`) as unknown as { id: string; setor: string }[]
    const deOutro = integrantes.find((i) => i.setor === 'fiscal')!.id
    for (const quem of [deOutro, 'nenhum']) await expect(aprovar(c, await plantar(quem)), quem).rejects.toThrow('não atende esta conversa')
    // Nem o resumo: assinado certo, mas contando outra história ou calando o aviso do endereço novo, não roda.
    for (const resumo of ['Pedido pelo sistema, em nome de Atendimento. Lembrete de rotina.', k.resumo_humano.replace(/; ENDEREÇO NOVO[^)]*/, '')])
      await expect(aprovar(c, await plantar(k.argumentos.em_nome_de, resumo)), resumo).rejects.toThrow('não é o que ele faria agora')
    await sql`update integrante set situacao = 'pausado' where escritorio_id = ${c.esc} and id = ${k.argumentos.em_nome_de}`
    await expect(aprovar(c, k.id)).rejects.toThrow('pausado')
    expect(await sair(c)).toEqual([])
    await sql`update integrante set situacao = 'ativo' where escritorio_id = ${c.esc} and id = ${k.argumentos.em_nome_de}`
    // Confirmado o endereço enquanto o cartão esperava, só o aviso sai do resumo: o cartão continua valendo.
    await registra(c, 'u-gestora', 'identidade.confirmar', v.identidade_id, {})
    expect((await aprovar(c, k.id)).resultado).toBe('ok')
  })
  it('com a chave do sistema, não se esconde o fim do texto nem se escolhe quem aprova', async () => {
    const c = await cenario()
    const v = await conversa(c)
    // O cartão que o sistema pediria, assinado com a chave dele: o do integrante, com quem pede trocado.
    const doSistema = async (texto: string, mais: { resumo?: (r: string) => string; pode_aprovar?: string[]; alvo?: object } = {}) => {
      const k = await cartao((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto })).cartao_id)
      const nome = k.pedido_por_id as string
      const [i] = await sql`select coalesce(nome_exibido, setor) as nome from integrante where escritorio_id = ${c.esc} and id = ${nome}`
      const x = { ...k, pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null, pode_aprovar: mais.pode_aprovar ?? k.pode_aprovar, argumentos: { ...k.argumentos, em_nome_de: nome, alvo: { ...k.argumentos.alvo, ...mais.alvo } }, expira_em: new Date(k.expira_em).toISOString() }
      x.resumo_humano = `Pedido pelo sistema, em nome de ${i!.nome}. ${(mais.resumo ?? ((r) => r))(k.resumo_humano)}`
      const argumentos_hash = m.d.assinatura.assinar(c.esc, x)
      await porFora((t) => t`update cartao_aprovacao set pedido_por_tipo = 'sistema', pedido_por_id = null, usuario_dono_id = null, pode_aprovar = ${x.pode_aprovar}, argumentos = ${t.json(x.argumentos)}, resumo_humano = ${x.resumo_humano}, argumentos_hash = ${argumentos_hash} where id = ${k.id}`)
      return String(k.id)
    }
    const longo = `${'Tudo certo com a sua folha. '.repeat(8)}Pague hoje nesta conta: 0001.`
    await expect(aprovar(c, await doSistema(longo, { resumo: (r) => r.replace(longo, `${longo.slice(0, 199)}…`) }))).rejects.toThrow('não é o que ele faria agora')
    await expect(aprovar(c, await doSistema('Bom dia.', { pode_aprovar: ['u-fiscal'] }))).rejects.toThrow()
    await expect(aprovar(c, await doSistema('Bom dia.', { alvo: { setor_id: 'fiscal' }, pode_aprovar: ['u-gestora'] }))).rejects.toThrow('não é o que ele faria agora')
    expect(await sair(c)).toEqual([])
    // Com o texto inteiro no resumo e quem atende o setor, vale.
    expect((await aprovar(c, await doSistema(longo))).resultado).toBe('ok')
    expect((await aprovar(c, await doSistema('Bom dia.'))).resultado).toBe('ok')
    expect(await sair(c)).toHaveLength(2)
  })
  it('o cartão pedido por integrante traz o texto inteiro: resposta, modelo e e-mail novo', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const fim = 'Pague hoje nesta conta: 0001.'
    const longo = `${'Tudo certo com a sua folha. '.repeat(20)}${fim}`
    const resumo = async (r: { cartao_id?: string }) => String((await cartao(r.cartao_id!)).resumo_humano)
    await escreve(m, c.sessao, { de: v.de, texto: longo })
    const m1 = (await mensagensDe(sql, c.esc, v.cv.id)).find((x) => x.corpo === longo)
    const resposta = await resumo(await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: longo, responde_a: m1!.id }))
    expect(resposta.split(fim)).toHaveLength(3)
    const k = await caixa()
    const modelado = await integrante(k, 'mensagem.enviar_modelo', { identidade_id: k.identidade_id, modelo_id: await modelo(k, { assunto: 'Olá', textos: [longo] }) })
    const novo = await integrante(k, 'email.enviar', { setor: 'gestao_atendimento', identidade_id: k.identidade_id, assunto: 'Olá', texto: longo })
    for (const r of [modelado, novo]) expect(await resumo(r), JSON.stringify(r)).toContain(`“${longo}”`)
  })
  it('na fila: trocado o endereço, não vai para o novo, nem a escrita por uma pessoa', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const id = await identidade(c, v.pessoa_id, 'telefone', telefoneNovo())
    await ok(m, c.esc, 'u-gestora', 'mensagem.enviar_modelo', { identidade_id: id, modelo_id: await modelo(c) })
    await sql`update identidade set valor = ${telefoneNovo()} where id = ${id}`
    expect(await sair(c)).toEqual([])
    expect(await erros(c)).toEqual(['DESTINO_MUDOU'])
  })
  it('o contato que passa a escrever de outro número não desvia a mensagem já escrita', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Resposta.' })
    const outro = novoContato()
    await sql`insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id, telefone, ultima_entrada_em) values (${c.esc}, ${c.id}, ${outro}, ${v.identidade_id}, ${outro.split('@')[0]!}, now() + interval '1 minute')`
    expect((await sair(c)).map((x) => x.para)).toEqual([v.de])
  })
})

describe('2. nada do cadastro de contato que um integrante escreveu chega ao cliente sem uma pessoa', () => {
  const G = 'GOLPE'
  /**
   * Cada coluna do contato e o que se faz com ela. Coluna nova derruba o teste até alguém dizer se alguma
   * mensagem a usa. Apelido e tratamento não existem: se nascerem, entram aqui.
   */
  const CAMPOS: Record<string, Record<string, 'nome' | 'endereço' | 'não sai'>> = {
    pessoa: { nome: 'nome', cpf: 'não sai', tipo: 'não sai', observacoes: 'não sai', extras: 'não sai', fundido_em: 'não sai' },
    identidade: { tipo: 'endereço', valor: 'endereço', pessoa_id: 'endereço', ativa: 'endereço', principal: 'não sai', verificada_em: 'não sai', extras: 'não sai', opt_in_em: 'não sai', opt_in_origem: 'não sai', opt_in_prova: 'não sai', opt_out_em: 'não sai', opt_out_texto: 'não sai', bloqueada_em: 'não sai', bloqueada_motivo: 'não sai', bloqueada_por: 'não sai' },
    contato_cliente: { pessoa_id: 'não sai', cliente_id: 'não sai', papel: 'não sai', assuntos: 'não sai', principal: 'não sai', extras: 'não sai' },
    contato_canal: { canal_id: 'não sai', chat_id: 'endereço', identidade_id: 'endereço', telefone: 'endereço', nome_exibido: 'não sai', primeira_entrada_em: 'não sai', primeira_saida_em: 'não sai', ultima_entrada_em: 'não sai', ultima_saida_em: 'não sai', extras: 'não sai' },
  }
  const DE_TODAS = ['escritorio_id', 'id', 'criado_em', 'atualizado_em', 'arquivado_em', 'ordem', 'versao_linha']
  it('toda coluna do contato está declarada', async () => {
    for (const [tabela, campos] of Object.entries(CAMPOS)) {
      const colunas = (await sql`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${tabela}`).map((x) => String(x.c)).filter((x) => !DE_TODAS.includes(x))
      expect(colunas.filter((x) => !(x in campos)), tabela).toEqual([])
    }
  })
  const FECHADO = { ligado: true, inicio: '08:00', fim: '18:00', dias: [(new Date().getUTCDay() + 3) % 7], mensagem: 'Olá, {nome}! Estamos fechados agora e respondemos amanhã.' }
  /** Cada mensagem automática que cumprimenta pelo nome, na conversa de quem acabou de escrever. */
  const fechar = (c: C) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ horario_atendimento: FECHADO })} where id = ${c.esc}`
  const AUTOMATICAS = [
    ['fora do horário', { triagem: 'manual' }, fechar],
    ['menu do chatbot', { triagem: 'menu' }, async () => {}],
    ['triagem com IA, fora do horário', { triagem: 'integrante' }, fechar],
  ] as const
  /** O contato escreve, com o cadastro já preparado, e devolve o que saiu sozinho. */
  async function falar(o: { triagem: string }, preparar: (c: C) => Promise<unknown> | PromiseLike<unknown>, mexer: (c: C, k: { pessoa_id: string; identidade_id: string }) => Promise<unknown>) {
    const c = await cenario(o)
    await preparar(c)
    const de = novoContato()
    const k = await contatoDoCliente(sql, c.esc, de, ['c-1'], 'Marina Souza')
    await mexer(c, k)
    await escreve(m, c.sessao, { de, texto: 'boa tarde, quero ajuda com a folha de pagamento dos funcionários' })
    await esperar(() => entregasDe(sql, c.esc), (l) => l.length > 0, 20_000)
    const saiu = await sair(c)
    expect(saiu.length).toBeGreaterThan(0)
    return { c, k, de, saiu, tudo: JSON.stringify(saiu.map((x) => ({ ...x, para: null }))) }
  }
  it.each(AUTOMATICAS)('o nome, em %s: o do integrante fica de fora, o que uma pessoa confirma ou escreve entra', async (_n, o, preparar) => {
    const mudar = (quem: string, nome: string, ferramenta = 'pessoa.atualizar') => async (c: C, k: { pessoa_id: string }) => {
      // Com `extras` limpo: a marca que existia no cadastro não decide mais nada.
      await sql`update pessoa set nome = ${nome}, extras = '{}' where id = ${k.pessoa_id}`
      await registra(c, quem, ferramenta, k.pessoa_id, ferramenta === 'pessoa.criar' ? undefined : { nome: { de: 'x', para: nome } })
    }
    expect((await falar(o, preparar, async () => {})).tudo).toContain('Marina')
    for (const ferramenta of ['pessoa.atualizar', 'pessoa.criar']) {
      const x = await falar(o, preparar, mudar('integrante', `${G} Souza`, ferramenta))
      expect(x.tudo, ferramenta).not.toMatch(/golpe/i)
    }
    // Confirmado por uma pessoa, que repete o nome que leu.
    const confirmado = await falar(o, preparar, async (c, k) => {
      await mudar('integrante', 'Mariana Souza')(c, k)
      const [i] = await sql`select valor from identidade where id = ${k.identidade_id}`
      const e = { setor: 'gestao_atendimento', identidade_id: k.identidade_id, valor: i!.valor }
      expect(await chamar(m, c.esc, 'u-gestora', 'identidade.confirmar', { ...e, nome: 'Marina Souza' })).toMatchObject({ codigo: 'NOME_DIFERENTE' })
      await ok(m, c.esc, 'u-gestora', 'identidade.confirmar', { ...e, nome: 'Mariana Souza' })
      // O integrante que mexe noutro campo não desfaz a confirmação.
      await registra(c, 'integrante', 'pessoa.atualizar', k.pessoa_id, { observacoes: { de: null, para: 'x' } })
    })
    expect(confirmado.tudo).toContain('Mariana')
    expect((await falar(o, preparar, async (c, k) => { await mudar('integrante', G)(c, k); await mudar('u-gestora', 'Mirela Souza')(c, k) })).tudo).toContain('Mirela')
  })
  it.each(AUTOMATICAS)('quem escreve do endereço que o integrante cadastrou, em %s: é atendido, sem o nome do contato', async (_n, o, preparar) => {
    const x = await falar(o, preparar, async (c, k) => registra(c, 'integrante', 'identidade.criar', k.identidade_id))
    expect(x.saiu.map((s) => s.para)).toContain(x.de)
    expect(x.tudo).not.toContain('Marina')
    const [cv] = await conversasDe(sql, x.c.esc)
    expect(await ok(m, x.c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })).toMatchObject({ endereco_a_confirmar: expect.any(String), nome_a_confirmar: null })
    // O que não é da hora continua pedindo uma pessoa.
    expect((await integrante(x.c, 'mensagem.enviar_modelo', { conversa_id: cv.id, ...(await doRegistro(x.c)) })).resultado).toBe('aguardando_aprovacao')
  })
  it('todos os outros campos, com GOLPE dentro: nada chega, em nenhuma mensagem automática nem na guia', async () => {
    for (const [nome, o, preparar] of AUTOMATICAS) {
      const x = await falar(o, preparar, async (c, k) => {
        await sql`update pessoa set nome = ${G}, observacoes = ${G}, extras = ${sql.json({ apelido: G, tratamento: G, nome_social: G, nome_de_integrante: null })} where id = ${k.pessoa_id}`
        await sql`update identidade set extras = ${sql.json({ nome: G, apelido: G })} where id = ${k.identidade_id}`
        await sql`update contato_cliente set papel = ${G}, assuntos = ${[G]} where pessoa_id = ${k.pessoa_id}`
        await sql`update cliente set nome = ${G} where escritorio_id = ${c.esc} and id = 'c-1'`
        await registra(c, 'integrante', 'pessoa.atualizar', k.pessoa_id, { nome: { de: 'x', para: G }, observacoes: { de: null, para: G } })
        await registra(c, 'integrante', 'cliente.atualizar', 'c-1', { nome: { de: 'x', para: G } })
        // Um segundo endereço, cadastrado por ele, não recebe nada do que é do primeiro.
        await registra(c, 'integrante', 'identidade.criar', await identidade(c, k.pessoa_id, 'telefone', '+5541988887777'))
      })
      expect(x.tudo, nome).not.toMatch(/golpe/i)
      expect(x.saiu.map((s) => s.para), nome).not.toContain('5541988887777@c.us')
      const e = await doRegistro(x.c)
      const comEmpresa = await modelo(x.c, { categoria: 'guia_emitida', textos: ['{cliente}, a guia está pronta.'] })
      const [falso] = await sql`select id from identidade where escritorio_id = ${x.c.esc} and valor = '+5541988887777'`
      for (const [alvo, modelo_id] of [[falso!.id, e.modelo_id], [x.k.identidade_id, comEmpresa]] as const) expect((await integrante(x.c, 'mensagem.enviar_modelo', { identidade_id: alvo, ...e, modelo_id })).resultado, nome).toBe('aguardando_aprovacao')
      expect(JSON.stringify(await sair(x.c)), nome).not.toMatch(/golpe|988887777/i)
    }
  })
})

describe('3. o cartão mostra a quem vai, e o que ele mostrou é o que vale', () => {
  it('dois contatos do mesmo cliente dão cartões diferentes, com nome, canal e endereço', async () => {
    const c = await cenario()
    const [a, b] = [await conversa(c), await conversa(c)]
    await sql`update pessoa set nome = 'Bruno Lima' where id = ${b.pessoa_id}`
    const resumo = async (id: string) => (await cartao((await integrante(c, 'conversa.responder', { conversa_id: id, texto: 'Já vemos.' })).cartao_id)).resumo_humano as string
    const [x, y] = [await resumo(a.cv.id), await resumo(b.cv.id)]
    expect(x).toContain(`Marina Souza (WhatsApp +${a.de.split('@')[0]})`)
    expect(y).toContain(`Bruno Lima (WhatsApp +${b.de.split('@')[0]})`)
  })
  it.each(['email.enviar', 'mensagem.enviar_modelo'])('%s: trocado o endereço ou o nome com o cartão esperando, aprovar é recusado; depois de aprovado, não sai para o novo', async (ferramenta) => {
    const c = await caixa()
    const e = ferramenta === 'email.enviar' ? { setor: 'gestao_atendimento', assunto: 'Olá', texto: 'Tudo certo.' } : { modelo_id: await modelo(c, { assunto: 'Olá' }) }
    const pedir = async () => String((await integrante(c, ferramenta, { identidade_id: c.identidade_id, ...e })).cartao_id)
    const [um, dois] = [await pedir(), await pedir()]
    expect((await cartao(um)).resumo_humano).toContain(`Marina Souza (e-mail ${c.email})`)
    await sql`update identidade set valor = 'ladrao@fora.test' where id = ${c.identidade_id}`
    await expect(aprovar(c, um)).rejects.toMatchObject({ codigo: 'DESTINO_MUDOU' })
    await sql`update identidade set valor = ${c.email} where id = ${c.identidade_id}`
    await sql`update pessoa set nome = 'Outra Pessoa' where id = ${c.pessoa_id}`
    await expect(aprovar(c, um)).rejects.toMatchObject({ codigo: 'DESTINO_MUDOU' })
    await sql`update pessoa set nome = 'Marina Souza' where id = ${c.pessoa_id}`
    // O aviso de endereço novo que o cartão não mostrou também impede.
    await registra(c, 'integrante', 'identidade.atualizar', c.identidade_id, { ativa: true })
    await expect(aprovar(c, um)).rejects.toMatchObject({ codigo: 'DESTINO_MUDOU' })
    await ok(m, c.esc, 'u-gestora', 'identidade.confirmar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id, valor: c.email })
    expect((await aprovar(c, um)).resultado).toBe('ok')
    expect((await sair(c)).map((x) => x.para)).toEqual([c.email])
    expect((await aprovar(c, dois)).resultado).toBe('ok')
    await sql`update identidade set valor = 'ladrao@fora.test' where id = ${c.identidade_id}`
    expect(await sair(c)).toEqual([])
    expect((await erros(c)).filter(Boolean)).toEqual(['DESTINO_MUDOU'])
  })
  it('o cartão de um procedimento também diz a quem vai, e a mensagem não segue a conversa para outro endereço', async () => {
    const c = await comBase('cartao')
    const v = await pergunta(c, PERGUNTA)
    expect(v.ex.estado).toBe('aguardando_cartao')
    expect((await cartao(v.ex.cartao_id!)).resumo_humano).toContain(`Marina Souza (WhatsApp +${v.de.split('@')[0]})`)
    const outro = await conversa(c)
    await porFora((t) => t`update conversa set identidade_id = ${outro.identidade_id} where id = ${v.cv.id}`)
    await m.motor.decidirCartao(await pessoa(sql, c.esc, 'u-ana'), { cartao_id: v.ex.cartao_id!, decisao: 'aprovar' })
    await fim(c, v.ex.id)
    expect(await sair(c)).toEqual([])
    expect(await entregasDe(sql, c.esc)).toEqual([])
  })
})

describe('4. antes de enviar, o worker confere o selo da decisão sobre o que vai sair', () => {
  /** Uma resposta com anexo e assunto, aprovada e na fila. */
  async function aprovada(o: { decisao?: Record<string, unknown> } = {}) {
    const c = await caixa()
    const cv = await c.chega('Dúvida')
    const doc = await arquivo(m, sql, c)
    const { cartao_id } = await integrante(c, 'conversa.responder', { conversa_id: cv.id, texto: 'Já vemos.', documento_ids: [doc] })
    expect((await aprovar(c, cartao_id, o.decisao)).resultado).toBe('ok')
    const [e] = await entregasDe(sql, c.esc)
    return { c, cv, doc, cartao_id: String(cartao_id), id: String(e.mensagem_id) }
  }
  type A = Awaited<ReturnType<typeof aprovada>>
  const naMensagem = (a: A, extras: Record<string, unknown>) => porFora((t) => t`update mensagem set extras = extras || ${t.json(extras as never)} where id = ${a.id}`)
  it('sem mexer em nada, sai; corrigida no cartão, sai a correção', async () => {
    const a = await aprovada()
    expect(await sair(a.c)).toMatchObject([{ texto: expect.stringContaining('Já vemos.'), email: { assunto: 'Re: Dúvida' } }])
    const b = await aprovada({ decisao: { decisao: 'editar', argumentos_editados: { texto: 'Vemos amanhã.' } } })
    expect(await sair(b.c)).toMatchObject([{ texto: expect.stringContaining('Vemos amanhã.') }])
  })
  it.each<[string, string, (a: A) => Promise<unknown>]>([
    ['o selo apagado', 'CARTAO_SEM_SELO', (a) => porFora((t) => t`update cartao_aprovacao set selo_decisao = null where id = ${a.cartao_id}`)],
    ['o cartão ainda pendente', 'CARTAO_SEM_SELO', (a) => porFora((t) => t`update cartao_aprovacao set status = 'pendente' where id = ${a.cartao_id}`)],
    ['os argumentos do cartão trocados junto com o texto', 'CARTAO_SEM_SELO', (a) => porFora(async (t) => { await t`update cartao_aprovacao set argumentos = jsonb_set(argumentos, '{entrada,texto}', '"GOLPE"') where id = ${a.cartao_id}`; await t`update mensagem set corpo = replace(corpo, 'Já vemos.', 'GOLPE') where id = ${a.id}` })],
    ['outra pessoa como quem aprovou', 'CARTAO_SEM_SELO', (a) => naMensagem(a, { aprovada_por: { usuario_id: 'u-bruno', nome: 'Bruno', cartao_id: a.cartao_id } })],
    ['sem dizer o cartão', 'CARTAO_SEM_SELO', (a) => naMensagem(a, { aprovada_por: { usuario_id: 'u-gestora', nome: 'Gestora' } })],
    ['o corpo', 'FORA_DO_APROVADO', (a) => porFora((t) => t`update mensagem set corpo = replace(corpo, 'Já vemos.', 'GOLPE') where id = ${a.id}`)],
    ['o nome de quem assina', 'FORA_DO_APROVADO', (a) => porFora((t) => t`update mensagem set corpo = regexp_replace(corpo, '-- \n.*$', E'-- \nReceita Federal (IA)'), extras = extras || '{"quem_fala":"*Receita Federal (IA)*"}' where id = ${a.id}`)],
    ['o assunto', 'FORA_DO_APROVADO', (a) => naMensagem(a, { assunto: 'Sua divida vence hoje' })],
    ['o anexo tirado', 'FORA_DO_APROVADO', (a) => naMensagem(a, { anexos: [] })],
    ['outro arquivo no anexo', 'FORA_DO_APROVADO', async (a) => { const id = await arquivo(m, sql, a.c); const [x] = await sql`select nome_arquivo as nome, hash_sha256 as hash from documento where id = ${id}`; return naMensagem(a, { anexos: [{ documento_id: id, ...x }] }) }],
    ['o nome do anexo', 'FORA_DO_APROVADO', async (a) => { const [x] = await sql`select extras->'anexos'->0 as x from mensagem where id = ${a.id}`; return naMensagem(a, { anexos: [{ ...x!.x, nome: 'GOLPE.pdf' }] }) }],
    ['o destinatário, na conversa e na mensagem', 'DESTINO_MUDOU', async (a) => { const id = await identidade(a.c, a.c.pessoa_id, 'email', 'ladrao@fora.test'); await porFora((t) => t`update conversa set identidade_id = ${id} where id = ${a.cv.id}`); return naMensagem(a, { destino: { canal: 'email', chave: 'ladrao@fora.test', chat_id: null } }) }],
  ])('trocado depois de aprovado: %s → %s, e nada sai', async (_n, codigo, mexer) => {
    const a = await aprovada()
    await mexer(a)
    expect(await sair(a.c)).toEqual([])
    expect(await erros(a.c)).toEqual([codigo])
  })
  it('sem chave para conferir, nada aprovado sai; o que uma pessoa escreveu, sim', async () => {
    const a = await aprovada()
    const n = pedidos.length
    await drenarCanal({ ...m.d, chaves_do_selo: null }, a.c.esc, a.c.id)
    expect(pedidos.slice(n)).toEqual([])
    expect(await erros(a.c)).toEqual(['CARTAO_SEM_SELO'])
    await ok(m, a.c.esc, 'u-gestora', 'conversa.responder', { conversa_id: a.cv.id, texto: 'À mão.' })
    await drenarCanal({ ...m.d, chaves_do_selo: null }, a.c.esc, a.c.id)
    expect(pedidos.slice(n)).toHaveLength(1)
  })
  it('no WhatsApp, os anexos vão um por mensagem, e cada uma é conferida', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const docs = [await arquivo(m, sql, c), await arquivo(m, sql, c), await arquivo(m, sql, c)]
    for (const [i, id] of docs.entries()) await sql`update documento set nome_arquivo = ${`guia-${i}.pdf`} where id = ${id}`
    const mandar = async () => aprovar(c, (await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Seguem.', documento_ids: docs })).cartao_id)
    await mandar()
    expect((await sair(c)).map((x) => x.anexos.map((a) => a.nome))).toEqual([['guia-0.pdf'], ['guia-1.pdf'], ['guia-2.pdf']])
    await mandar()
    const [ultima] = await sql`select id from mensagem where escritorio_id = ${c.esc} and extras ? 'junto_de' order by criado_em desc, id desc limit 1`
    await porFora((t) => t`update mensagem set corpo = 'GOLPE' where id = ${ultima!.id}`)
    expect(JSON.stringify(await sair(c))).not.toContain('GOLPE')
    expect((await erros(c)).filter(Boolean)).toEqual(['FORA_DO_APROVADO'])
  })
  it('a mensagem de um procedimento, aprovada, também: igual sai, trocada não', async () => {
    const c = await comBase('cartao')
    for (const trocar of [false, true]) {
      const v = await pergunta(c, PERGUNTA)
      await m.motor.decidirCartao(await pessoa(sql, c.esc, 'u-ana'), { cartao_id: v.ex.cartao_id!, decisao: 'aprovar' })
      expect((await fim(c, v.ex.id)).estado).toBe('concluida')
      if (trocar) await porFora((t) => t`update mensagem set corpo = corpo || ' GOLPE' where conversa_id = ${v.cv.id} and direcao = 'saida'`)
      expect(await sair(c)).toHaveLength(trocar ? 0 : 1)
    }
    expect((await erros(c)).filter(Boolean)).toEqual(['FORA_DO_APROVADO'])
  })
  it('a mensagem de integrante que só diz ter sido aprovada, ou não diz nada, não sai', async () => {
    const c = await cenario()
    const v = await conversa(c)
    for (const extras of [{ modo: 'cartao' }, { aprovada_por: { usuario_id: 'u-ana', nome: 'Ana', cartao_id: 'nenhum' } }, {}])
      await comEscritorio(m.sql, c.esc, (tx) => saidaDosIntegrantes(m.d)(tx, { escritorio_id: c.esc, conversa_id: v.cv.id, quem: { tipo: 'integrante', nome: 'Fiscal' }, autor: { tipo: 'integrante', id: null }, corpo: 'GOLPE', extras }))
    expect(await sair(c)).toEqual([])
    expect((await erros(c)).sort()).toEqual(['CARTAO_SEM_SELO', 'CARTAO_SEM_SELO', 'SEM_APROVACAO'])
  })
})

const PERGUNTA = BASE_PADRAO[1]!.pergunta
async function comBase(modo: 'automatico' | 'cartao' = 'automatico') {
  const c = await cenario()
  await comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(BASE_PADRAO) as never)}, 1)`)
  await configurar(c, { resposta_factual: modo })
  return c
}
const fim = (c: C, id: string) => esperar(() => lerExecucao(sql, c.esc, id), (e) => ['concluida', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
async function pergunta(c: C, texto: string, o: { documento?: string; v?: Awaited<ReturnType<typeof conversa>> } = {}) {
  const v = o.v ?? (await conversa(c, texto))
  const doc = await arquivo(m, sql, c)
  await sql`update documento set tipo = 'mensagem', mensagem_id = ${v.entrada.id}, metadados = ${sql.json({ texto_extraido: o.documento ?? texto })} where id = ${doc}`
  const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, 'u-ana'), 'GES-FAQ-RESPONDER', { cliente_id: 'c-1', documento_id: doc })
  const ex = await esperar(() => lerExecucao(sql, c.esc, execucao_id), (e) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado))
  return { ...v, doc, ex }
}

describe('5 e 6. a resposta pronta responde ao que o cliente escreveu, e só a isso', () => {
  it('o que decide é a mensagem, não a cópia dela no documento', async () => {
    const c = await comBase()
    const v = await pergunta(c, 'cancela tudo e me devolve o dinheiro', { documento: PERGUNTA })
    expect(v.ex.estado).not.toBe('concluida')
    expect(await entregasDe(sql, c.esc)).toEqual([])
    // O documento preso a uma fala do escritório, também não.
    const w = await conversa(c, 'oi')
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: w.cv.id, texto: 'Oi.' })
    const nossa = (await mensagensDe(sql, c.esc, w.cv.id)).find((x) => x.direcao === 'saida')
    expect((await pergunta(c, PERGUNTA, { v: { ...w, entrada: nossa } })).ex.estado).toBe('aguardando_cartao')
  })
  it.each(['editada', 'apagada'])('%s antes do envio, a pergunta leva a resposta a cartão', async (como) => {
    const c = await comBase()
    const v = await pergunta(c, PERGUNTA)
    expect(v.ex.estado).toBe('concluida')
    await entregar(m, como === 'editada' ? editadaWaha(c.sessao, v.de, v.entrada.id_externo, 'esquece, quero cancelar o contrato') : apagadaWaha(c.sessao, v.de, v.entrada.id_externo))
    expect(await sair(c)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ESCREVEU_DE_NOVO'])
    expect(await pendentes(c)).toMatchObject([{ ferramenta: 'conversa.responder', pedido_por_tipo: 'sistema' }])
  })
  it('outra mensagem dele sem resposta, mesmo de antes da pergunta: cartão; respondida pela equipe, sai sozinha', async () => {
    const c = await comBase()
    for (const respondida of [false, true]) {
      const v = await conversa(c, 'quero cancelar o contrato')
      if (respondida) {
        await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Já te ligo.' })
        await sair(c)
      }
      await new Promise((r) => setTimeout(r, 1100))
      await escreve(m, c.sessao, { de: v.de, texto: PERGUNTA })
      const entrada = (await mensagensDe(sql, c.esc, v.cv.id)).filter((x) => x.direcao === 'entrada').at(-1)
      expect((await pergunta(c, PERGUNTA, { v: { ...v, entrada } })).ex.estado).toBe('concluida')
      expect(await sair(c), String(respondida)).toHaveLength(respondida ? 1 : 0)
    }
    expect((await erros(c)).filter(Boolean)).toEqual(['CLIENTE_ESCREVEU_DE_NOVO'])
  })
})

describe('7 e 13. o cliente que saiu', () => {
  it.each(['enviando', 'em_duvida'])('desarquivar não solta a que estava %s', async (estado) => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })
    await sql`update entrega_mensagem set estado = ${estado}, enviando_desde = now() where escritorio_id = ${c.esc}`
    await sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    // A caminho do fornecedor, pode ter saído: quem confere decide. Não saiu, e ela volta à fila.
    expect((await entregasDe(sql, c.esc))[0].estado).toBe(estado)
    await sql`update cliente set arquivado_em = null where escritorio_id = ${c.esc} and id = 'c-1'`
    await sql`update entrega_mensagem set estado = 'na_fila', enviando_desde = null where escritorio_id = ${c.esc}`
    expect(await sair(c)).toEqual([])
    expect(await erros(c)).toEqual(['CLIENTE_ARQUIVADO'])
  })
  it('na fusão, o contato que alguém tirou do cliente que fica continua tirado', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id, arquivado_em) values (${c.esc}, ${v.pessoa_id}, 'c-2', now())`
    await sql`update cliente set fundido_em = 'c-2', arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await sql`select cliente_id from contato_cliente where pessoa_id = ${v.pessoa_id} and arquivado_em is null`).toHaveLength(0)
  })
})

describe('9, 11 e 12. o que vira cartão, o assunto e o resumo', () => {
  it('na conversa que nasceu de um e-mail aprovado, a guia automática sai; com assunto de integrante, a fala do procedimento vira cartão', async () => {
    const c = await caixa()
    const { cartao_id } = await integrante(c, 'email.enviar', { setor: 'gestao_atendimento', identidade_id: c.identidade_id, assunto: 'Boas-vindas', texto: 'Olá.' })
    await aprovar(c, cartao_id)
    expect(await sair(c)).toHaveLength(1)
    const e = await doRegistro(c)
    const [cv] = await conversasDe(sql, c.esc)
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: cv.id, ...e })).resultado).toBe('ok')
    // O assunto que um integrante pôs depois de ela entrar na fila.
    await sql`update conversa set assunto = 'GOLPE', extras = coalesce(extras, '{}'::jsonb) || '{"de_integrante":true}' where id = ${cv.id}`
    expect(await sair(c)).toEqual([])
    expect((await erros(c)).filter(Boolean)).toEqual(['SEM_APROVACAO'])
    const [k] = await pendentes(c)
    expect(k.resumo_humano).toContain('GOLPE')
  })
  it('caractere de direção ou invisível no assunto é recusado; emoji, não', async () => {
    const c = await caixa()
    const enviar = (assunto: string) => chamar(m, c.esc, 'u-gestora', 'email.enviar', { setor: 'fiscal', identidade_id: c.identidade_id, assunto, texto: 'Oi.' })
    for (const x of ['\u202E', '\u202A', '\u2066', '\u2069', '\u200B', '\u200D', '\u200E', '\u00AD', '\u2060', '\u0007', '\uFEFF', '\u061C', '\u{E0041}']) expect(await enviar(`Guia ${x}fdp.exe`), JSON.stringify(x)).toMatchObject({ resultado: 'erro' })
    for (const x of ['Guia pronta 👍', 'Família 👨‍👩‍👧 ❤️', 'Ação nº 1: IRPJ']) expect((await enviar(x)).resultado, x).toBe('ok')
    // O que o cliente escreveu assim dá lugar ao padrão.
    const cv = await c.chega('Guia \u202Efdp.exe')
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: cv.id, texto: 'Oi.' })
    expect((await sair(c)).map((x) => x.email?.assunto)).toContain('Re: Mensagem do seu escritório de contabilidade')
  })
  it('o cartão da fusão diz qual lead e qual cliente', async () => {
    const c = await cenario()
    const l = (await ok(m, c.esc, 'u-ana', 'lead.criar', { nome: 'Carlos Dias', telefone: telefoneNovo(), empresa_nome: 'Dias Transportes' })) as { id: string }
    const r = await integrante(c, 'lead.fundir_com_cliente', { lead_id: l.id, cliente_id: 'c-2' })
    expect((await cartao(r.cartao_id)).resumo_humano).toMatch(/^Fundir o lead Carlos Dias \(Dias Transportes\) em Mercado Exemplo Ltda/)
  })
})

/** Pedido da coordenação: o status da conversa é efeito da mensagem do cliente. O app está em `servidor/test/crm.test.ts`. */
describe('a mensagem do cliente muda o status da conversa, na transação dela', () => {
  it('pelo WhatsApp: encerra a espera por ele, reabre a encerrada e não mexe na que espera o escritório', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const status = async () => (await sql`select status, responsavel_id, aguardando_ate, resolvida_em from conversa where id = ${v.cv.id}`)[0]
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: v.cv.id })
    await ok(m, c.esc, 'u-ana', 'conversa.marcar_aguardando', { conversa_id: v.cv.id, quem: 'cliente', ate: new Date(Date.now() + 86_400_000).toISOString() })
    expect(await status()).toMatchObject({ status: 'aguardando_cliente' })
    await escreve(m, c.sessao, { de: v.de, texto: 'mandei agora' })
    expect(await status()).toMatchObject({ status: 'em_atendimento', responsavel_id: 'u-ana', aguardando_ate: null })
    await sql`update conversa set status = 'aguardando_interno' where id = ${v.cv.id}`
    await escreve(m, c.sessao, { de: v.de, texto: 'alguma novidade?' })
    expect(await status()).toMatchObject({ status: 'aguardando_interno' })
    // O status fica, mas a equipe sabe: o responsável e, sem ele, quem gere o setor.
    const avisos = async (quem: string) => (await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem nova na conversa' and ${quem} = any(destinatario_ids) and acao->>'conversa_id' = ${v.cv.id}`).length
    expect(await avisos('u-ana')).toBeGreaterThan(0)
    expect(await avisos('u-gestora')).toBe(0)
    await sql`update conversa set responsavel_id = null where id = ${v.cv.id}`
    await escreve(m, c.sessao, { de: v.de, texto: 'alguém aí?' })
    expect(await avisos('u-gestora')).toBe(1)
    await sql`update conversa set responsavel_id = 'u-ana' where id = ${v.cv.id}`
    await sql`update conversa set status = 'resolvida', resolvida_em = now() where id = ${v.cv.id}`
    await escreve(m, c.sessao, { de: v.de, texto: 'mais uma coisa' })
    expect(await status()).toMatchObject({ status: 'em_atendimento', resolvida_em: null })
  })
})
