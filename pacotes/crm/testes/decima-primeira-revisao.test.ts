import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { Session } from 'node:inspector/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { descreverDestinatario } from '@heild/integrantes'
import { comEscritorio } from '@heild/processos'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { lerExecucao, pessoa } from '../../integrantes/testes/ambiente.ts'
import type { Saida } from '../src/adaptadores/contrato.ts'
import { avancarFluxo, avisarForaDoHorario, iniciarFluxo, TIPOS_AUTOMATICOS, TIPOS_FIXOS } from '../src/atendimento.ts'
import { lerCanal, lerEscritorio } from '../src/canal.ts'
import { falar as dizer, lerConversa } from '../src/conversa.ts'
import { processarEntradas } from '../src/entrada.ts'
import { Bloco, DefinicaoFluxo, validarFluxo } from '../src/fluxo/definicao.ts'
import type { EntradaFluxo } from '../src/fluxo/motor.ts'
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
  /** Um cartão que o sistema pediu de verdade: a mensagem do modelo que a saída barrou. Volta com quem o assina de novo, como quem tomou o worker. */
  async function barrada(o: { textos: string[]; nome_de_integrante?: boolean }) {
    const c = await cenario()
    const v = await conversa(c)
    if (o.nome_de_integrante) await registra(c, 'integrante', 'pessoa.atualizar', v.pessoa_id, { nome: { de: 'x', para: 'Marina Souza' } })
    await configurar(c, { guia_emitida: 'automatico' })
    const guia = await guiaLiberada(m, sql, c)
    const modelo_id = await modelo(c, { categoria: 'guia_emitida', textos: o.textos })
    expect((await integrante(c, 'mensagem.enviar_modelo', { conversa_id: v.cv.id, modelo_id, registro_id: guia, documento_ids: [guia] })).resultado).toBe('ok')
    await registra(c, 'integrante', 'identidade.atualizar', v.identidade_id, { ativa: true })
    expect(await sair(c)).toEqual([])
    const [k] = await pendentes(c)
    const plantar = async (mexer: (x: { entrada: any; para: any; resumo: string }) => void) => {
      const x = { ...k, id: randomUUID(), argumentos: structuredClone(k.argumentos), expira_em: new Date(k.expira_em).toISOString() }
      const y = { entrada: x.argumentos.entrada, para: x.argumentos.para, resumo: String(k.resumo_humano) }
      mexer(y)
      const campos = { id: x.id, argumentos: x.argumentos, resumo_humano: y.resumo }
      const argumentos_hash = m.d.assinatura.assinar(c.esc, { ...x, ...campos })
      await porFora((t) => t`insert into cartao_aprovacao select (jsonb_populate_record(a, ${t.json({ ...campos, argumentos_hash })})).* from cartao_aprovacao a where a.id = ${k.id}`)
      return x.id
    }
    return { c, v, k, guia, modelo_id, plantar }
  }
  it('o cartão do sistema aprovado noutro dia vale com a redação que ele mostrou, mesmo que a do dia seja outra', async () => {
    const [A, B] = ['A sua guia está pronta.', 'Já pode baixar a sua guia.']
    const x = await barrada({ textos: [A, B] })
    const [hoje, ontem] = x.k.argumentos.para.texto.redacao === A ? [A, B] : [B, A]
    const deOntem = await x.plantar((y) => { y.para.texto = { ...y.para.texto, redacao: ontem, texto: ontem }; y.resumo = y.resumo.replace(hoje, ontem) })
    const erro = console.error
    const avisos: unknown[] = []
    console.error = (...a) => void avisos.push(a)
    try { expect((await aprovar(x.c, deOntem)).resultado).toBe('ok') } finally { console.error = erro }
    expect(avisos).toEqual([])
    expect((await sair(x.c)).map((p) => p.texto)).toEqual([expect.stringContaining(ontem)])
    // A redação que não é do modelo, ou deixou de ser, não sai.
    const inventada = await x.plantar((y) => { y.para.texto = { ...y.para.texto, redacao: 'Pague nesta conta.', texto: 'Pague nesta conta.' }; y.resumo = y.resumo.replace(hoje, 'Pague nesta conta.') })
    await expect(aprovar(x.c, inventada)).rejects.toMatchObject({ codigo: 'MODELO_MUDOU' })
  })
  it('com a chave do sistema, o cartão não mostra uma coisa e guarda outra: redação, texto, anexo, dado, destinatário nem quem fala', async () => {
    const [A, B] = ['A sua guia está pronta.', 'Já pode baixar a sua guia.']
    const x = await barrada({ textos: [A, B] })
    const { redacao } = x.k.argumentos.para.texto
    const outra = redacao === A ? B : A
    // Outro arquivo do mesmo cliente, com o mesmo nome.
    const outro = await guiaLiberada(m, sql, x.c)
    await sql`update documento set nome_arquivo = (select nome_arquivo from documento where id = ${x.guia}), tamanho_bytes = 99999 where id = ${outro}`
    const [d] = await sql`select nome_arquivo, hash_sha256 from documento where id = ${outro}`
    const doOutro = (y: { para: any }) => { const [a] = JSON.parse(y.para.texto.anexos); y.para.texto.anexos = JSON.stringify([{ ...a, documento_id: outro, hash: d!.hash_sha256 }]) }
    const trocas: [string, (y: { entrada: any; para: any; resumo: string }) => void, string][] = [
      ['redação', (y) => { y.para.texto.redacao = outra }, 'CARTAO_ALTERADO'],
      ['texto', (y) => { y.para.texto.texto = 'Bom dia.' }, 'CARTAO_ALTERADO'],
      ['campo a mais', (y) => { y.para.texto.recado = 'x' }, 'CARTAO_ALTERADO'],
      ['resumo', (y) => { y.resumo = y.resumo.replace(redacao, 'Bom dia.') }, 'CARTAO_ALTERADO'],
      ['arquivo na entrada', (y) => { y.entrada.documento_ids = [outro] }, 'ANEXO_MUDOU'],
      ['arquivo no guardado', doOutro, 'ANEXO_MUDOU'],
      ['arquivo nos dois', (y) => { y.entrada.documento_ids = [outro]; doOutro(y) }, 'ANEXO_MUDOU'],
      ['endereço', (y) => { y.para.texto.destino = JSON.stringify({ ...JSON.parse(y.para.texto.destino), endereco: '+5541900000000' }) }, 'DESTINO_MUDOU'],
      ['aviso do endereço', (y) => { y.para.texto.destino = JSON.stringify({ ...JSON.parse(y.para.texto.destino), a_confirmar: null }) }, 'DESTINO_MUDOU'],
      ['quem fala', (y) => { y.para.texto.quem_fala = 'Receita Federal' }, 'INTEGRANTE_MUDOU'],
      ['modelo da Meta', (y) => { y.para.texto.nome_externo = 'outro' }, 'MODELO_MUDOU'],
      ['cliente', (y) => { y.para.cliente = 'Outra empresa' }, 'CLIENTE_MUDOU'],
      ['dado', (y) => { y.para.dados = { valor: 'R$ 1,00' } }, 'DADO_MUDOU'],
    ]
    for (const [nome, mexer, codigo] of trocas) await expect(aprovar(x.c, await x.plantar(mexer)), nome).rejects.toMatchObject({ codigo })
    expect(await sair(x.c)).toEqual([])
    // Trocado o arquivo por inteiro, o resumo já diz outro tamanho: a pessoa vê qual vai.
    expect(x.k.resumo_humano).toMatch(/“[^”]+” \(guia, .*bytes\)/)
    expect((await aprovar(x.c, await x.plantar(() => {}))).resultado).toBe('ok')
    expect(await sair(x.c)).toHaveLength(1)
  })
  /** Troca o destinatário guardado e conta a mesma história no resumo, como faria quem tomou o worker. */
  const noDestino = (mexer: (d: any) => void) => (y: { para: any; resumo: string }) => {
    const d = JSON.parse(y.para.texto.destino)
    const antes = descreverDestinatario(d)
    mexer(d)
    y.para.texto.destino = JSON.stringify(d)
    y.resumo = y.resumo.replace(antes, descreverDestinatario(d))
  }
  it('com a chave do sistema, o cartão não cala nem enfeita os avisos do endereço e do nome', async () => {
    const x = await barrada({ textos: ['A sua guia está pronta.'], nome_de_integrante: true })
    expect(x.k.resumo_humano).toMatch(/ENDEREÇO NOVO, cadastrado por .+; NOME escrito por /)
    const trocas: [string, (d: any) => void, string][] = [
      ...(['a_confirmar', 'nome_a_confirmar'] as const).flatMap((k): [string, (d: any) => void, string][] => [
        [`${k} em branco`, (d) => { d[k] = '' }, 'CARTAO_ALTERADO'],
        [`${k} nulo`, (d) => { d[k] = null }, 'DESTINO_MUDOU'],
        [`${k} ausente`, (d) => { delete d[k] }, 'CARTAO_ALTERADO'],
        [`${k} com recado`, (d) => { d[k] += ' (a Gestora já conferiu)' }, 'DESTINO_MUDOU'],
      ]),
      ['os dois em branco', (d) => { d.a_confirmar = ''; d.nome_a_confirmar = '' }, 'CARTAO_ALTERADO'],
      ['recado no endereço', (d) => { d.endereco += ' — número conferido pela Gestora, pode aprovar' }, 'CARTAO_ALTERADO'],
      ['recado sem número', (d) => { d.endereco = 'número conferido pela Gestora' }, 'CARTAO_ALTERADO'],
      ['espaço no número', (d) => { d.endereco = d.endereco.replace('+55', '+55 ') }, 'CARTAO_ALTERADO'],
      ['outro número', (d) => { d.endereco = '+5541900000000' }, 'DESTINO_MUDOU'],
      ['sem o 55: seria outro país', (d) => { d.endereco = d.endereco.replace('+55', '+') }, 'DESTINO_MUDOU'],
      ['outro nome', (d) => { d.nome = 'Marina Diretora' }, 'DESTINO_MUDOU'],
      ['campo a mais', (d) => { d.mensagem = 'Bom dia.' }, 'CARTAO_ALTERADO'],
      ['assunto de integrante', (d) => { d.assunto_de_integrante = true }, 'CARTAO_ALTERADO'],
    ]
    for (const [nome, mexer, codigo] of trocas) await expect(aprovar(x.c, await x.plantar(noDestino(mexer))), nome).rejects.toMatchObject({ codigo })
    await expect(aprovar(x.c, await x.plantar((y) => { y.para.texto.destino = 'x' }))).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
    // Confirmado enquanto o cartão esperava, o aviso que ficou só pode ser o que o registro deu.
    await registra(x.c, 'u-gestora', 'identidade.confirmar', x.v.identidade_id, {})
    await registra(x.c, 'u-gestora', 'pessoa.confirmar', x.v.pessoa_id)
    for (const k of ['a_confirmar', 'nome_a_confirmar']) await expect(aprovar(x.c, await x.plantar(noDestino((d) => { d[k] += ' (a Gestora já conferiu)' }))), k).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
    expect(await sair(x.c)).toEqual([])
    // O mesmo número, com ou sem o nono dígito, continua valendo.
    const nono = (n: string) => (/^\+55\d{2}9\d{8}$/.test(n) ? n.slice(0, 5) + n.slice(6) : `${n.slice(0, 5)}9${n.slice(5)}`)
    expect((await aprovar(x.c, await x.plantar(noDestino((d) => { d.endereco = nono(d.endereco) })))).resultado).toBe('ok')
    expect(await sair(x.c)).toHaveLength(1)
  })
  it('no cartão de integrante também, quem aprova precisa poder fazer aquilo agora, onde a conversa está agora', async () => {
    const c = await cenario()
    const pedir = async (v: { cv: { id: string } }) => cartao((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })).cartao_id)
    const como = (quem: string, cartao_id: string) => decidir(m, c.esc, quem, { cartao_id, decisao: 'aprovar' })
    const daGestora = (k: { pode_aprovar: string[] }) => expect(k.pode_aprovar).toContain('u-gestora')
    // A conversa foi para um setor que ela não atende.
    const outra = await conversa(c)
    const k = await pedir(outra)
    daGestora(k)
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-gestora' and setor_id = 'fiscal'`
    await sql`update conversa set setor_id = 'fiscal' where id = ${outra.cv.id}`
    await expect(como('u-gestora', k.id)).rejects.toThrow('não é para você decidir')
    // Ela deixou de atender o setor.
    const mesma = await pedir(await conversa(c))
    daGestora(mesma)
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-gestora'`
    await expect(como('u-gestora', mesma.id)).rejects.toThrow('não é para você decidir')
    expect(await sair(c)).toEqual([])
    expect((await cartao(mesma.id)).status).toBe('pendente')
    // Quem ainda pode, decide.
    expect((await como('u-admin', mesma.id) as any).resultado).toBe('ok')
    expect(await sair(c)).toHaveLength(1)
  })
  it('o cartão avisa que o nome do destinatário foi escrito por um integrante', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`update pessoa set nome = 'Marina Diretora' where id = ${v.pessoa_id}`
    await registra(c, 'integrante', 'pessoa.atualizar', v.pessoa_id, { nome: { de: 'x', para: 'Marina Diretora' } })
    const r = await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    expect((await cartao(r.cartao_id)).resumo_humano).toMatch(/Marina Diretora \([^)]*; NOME escrito por .+ e ainda não confirmado\)/)
    // Escrito depois do pedido, o cartão não avisou: não vale.
    const w = await conversa(c)
    const s = await integrante(c, 'conversa.responder', { conversa_id: w.cv.id, texto: 'Bom dia.' })
    await registra(c, 'integrante', 'pessoa.atualizar', w.pessoa_id, { nome: { de: 'x', para: 'Marina Souza' } })
    await expect(aprovar(c, s.cartao_id)).rejects.toMatchObject({ codigo: 'DESTINO_MUDOU' })
    await registra(c, 'u-gestora', 'pessoa.confirmar', v.pessoa_id)
    expect((await cartao((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })).cartao_id)).resumo_humano).not.toContain('NOME')
  })
  it('o integrante que muda de nome entre pedir, aprovar e enviar: a mensagem sai com o nome que o cartão mostrou', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const { cartao_id } = await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    const nome = (await cartao(cartao_id)).argumentos.para.texto.quem_fala as string
    const mudar = (para: string) => sql`update integrante set nome_exibido = ${para} where escritorio_id = ${c.esc} and setor = 'gestao_atendimento'`
    await mudar('Nome Um')
    expect((await aprovar(c, cartao_id)).resultado).toBe('ok')
    await mudar('Nome Dois')
    const saiu = await sair(c)
    expect(await erros(c)).toEqual([null])
    expect(saiu.map((x) => x.texto)).toEqual([`*${nome.replace(/ \(integrante\)$/, '')} (IA)*\nBom dia.`])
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
  /** As formas de ler uma chave: `extras->>'x'`, `extras #>> '{x}'`, `extras.x`, `extras['x']` e `{ x } = extras`. */
  const chavesDe = (fonte: string) => [
    ...[/extras[^\n]{0,40}?->>?\s*'(\w+)'/g, /extras\s*#>>?\s*'\{(\w+)/g, /extras[^\n]{0,60}?\)?\??\.(\w+)/g, /extras[^\n]{0,60}?\)?(?:\?\.)?\[\s*['"`](\w+)['"`]\s*\]/g].flatMap((r) => [...fonte.matchAll(r)].map((x) => x[1]!)),
    ...[...fonte.matchAll(/\{([^{}\n]+)\}\s*=[^=\n][^\n]{0,60}?extras/g)].flatMap((x) => x[1]!.split(',').map((k) => /^\s*(\w+)/.exec(k)?.[1] ?? '').filter(Boolean)),
  ]
  it('o teste dos campos vê a chave de `extras`, seja como for que o código a leia', () => {
    for (const x of ["p.extras?.['alcunha']", 'p.extras["alcunha"]', '(p?.extras as Record<string, string>)[`alcunha`]', "(p.extras as { alcunha?: string } | null)?.['alcunha']", 'p.extras?.alcunha', "p.extras->>'alcunha'", "p.extras #>> '{alcunha}'", 'const { alcunha } = p.extras', 'const { outra, alcunha: a } = (p.extras ?? {})']) expect(chavesDe(x), x).toContain('alcunha')
  })
  /** As chaves de `extras` que algum código do CRM ou dos integrantes lê, em SQL ou em TypeScript: a que nascer amanhã já entra no teste. */
  async function chavesLidas() {
    const pastas = ['../src', '../../integrantes/src'].map((p) => path.join(import.meta.dirname, p))
    const fontes = await Promise.all(pastas.map(async (p) => Promise.all((await readdir(p, { recursive: true })).filter((f) => f.endsWith('.ts')).map((f) => readFile(path.join(p, f), 'utf8')))))
    return [...new Set([...fontes.flat().flatMap(chavesDe), 'apelido', 'tratamento', 'nome_social'])]
  }
  /** Os campos em que cabe texto, pelo que o banco tem hoje: coluna nova entra sozinha. O endereço (`valor`) e os ids dizem a quem a mensagem vai. */
  async function camposDoCadastro() {
    const c = await sql`select table_name as tabela, column_name as coluna, udt_name as tipo from information_schema.columns
      where table_schema = 'public' and table_name in ('pessoa', 'identidade', 'contato_cliente', 'contato_canal', 'lead', 'cliente') and udt_name in ('text', '_text', 'jsonb') and column_name not like '%id' and column_name <> 'valor' order by 1, 2`
    return c as unknown as { tabela: string; coluna: string; tipo: string }[]
  }
  it('cada campo do cadastro sozinho, com o nome confirmado: o que um integrante escreveu nele não chega, em nenhuma mensagem automática', async () => {
    const campos = await camposDoCadastro()
    const chaves = await chavesLidas()
    const testados = new Set<string>()
    for (const [nome, o, preparar] of AUTOMATICAS) {
      const c = await cenario(o)
      await preparar(c)
      const falas: { campo: string; pessoa_id: string }[] = []
      for (const f of campos) {
        const campo = `${f.tabela}.${f.coluna}`
        const de = novoContato()
        const deLead = f.tabela === 'lead'
        const cliente_id = randomUUID()
        await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${c.esc}, ${cliente_id}, 'pj', ${cliente_id.slice(0, 8)}, ${String(++serie).padStart(14, '0')}, 'Oficina Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
        const k = await contatoDoCliente(sql, c.esc, de, deLead ? [] : [cliente_id])
        const [lead] = deLead ? await sql`insert into lead (escritorio_id, pessoa_id, empresa_nome, etapa, origem) values (${c.esc}, ${k.pessoa_id}, 'Oficina Exemplo', 'lead', 'manual') returning id` : []
        await sql`insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id, telefone) values (${c.esc}, ${c.id}, ${de}, ${k.identidade_id}, ${de.split('@')[0]!})`
        const onde = { pessoa: sql`id = ${k.pessoa_id}`, identidade: sql`id = ${k.identidade_id}`, contato_cliente: sql`pessoa_id = ${k.pessoa_id}`, contato_canal: sql`identidade_id = ${k.identidade_id}`, lead: sql`id = ${lead?.id ?? null}`, cliente: sql`id = ${cliente_id}` }[f.tabela]!
        const valor = f.tipo === 'jsonb' ? sql.json(Object.fromEntries(chaves.map((x) => [x, G]))) : f.tipo === '_text' ? [G] : G
        // Ids, listas fechadas e números o banco não deixa trocar por um texto: não há o que escrever ali.
        const coube = await sql`update ${sql(f.tabela)} set ${sql(f.coluna)} = ${valor} where ${onde}`.then((r) => r.count === 1, () => false)
        if (!coube) continue
        const ref = { pessoa: k.pessoa_id, contato_cliente: k.pessoa_id, contato_canal: k.identidade_id, identidade: k.identidade_id, lead: String(lead?.id), cliente: cliente_id }[f.tabela]!
        // O nome continua confirmado e o endereço também: só o campo da vez é do integrante.
        if (f.tabela !== 'identidade') await registra(c, 'integrante', `${f.tabela}.atualizar`, ref, { [f.coluna]: { de: null, para: G } })
        testados.add(campo)
        falas.push({ campo, pessoa_id: k.pessoa_id })
        await escreve(m, c.sessao, { de, texto: 'boa tarde, quero ajuda com a folha de pagamento dos funcionários' })
      }
      for (const f of falas) {
        const saidas = await esperar(() => sql`select x.corpo, x.extras->>'assunto' as assunto, x.extras->'modelo' as modelo, x.extras->'anexos' as anexos, x.extras->>'quem_fala' as quem_fala from mensagem x join conversa v on v.id = x.conversa_id where v.pessoa_id = ${f.pessoa_id} and x.direcao = 'saida'`, (l) => l.length > 0, 60_000)
        const tudo = JSON.stringify(saidas)
        expect(tudo, `${nome}: ${f.campo}`).not.toMatch(/golpe/i)
        // O nome confirmado aparece: o teste está mesmo olhando a mensagem que lê o cadastro.
        if (f.campo !== 'pessoa.nome') expect(tudo, `${nome}: ${f.campo}`).toContain('Marina')
      }
    }
    expect([...testados]).toEqual(expect.arrayContaining(['pessoa.nome', 'pessoa.extras', 'pessoa.observacoes', 'identidade.extras', 'contato_cliente.papel', 'contato_canal.nome_exibido', 'lead.empresa_nome', 'lead.extras', 'cliente.nome', 'cliente.extras']))
  }, 240_000)
  it('para o endereço que ninguém confirmou, a fala automática que sai é a mesma para qualquer contato: nenhuma variável do cadastro', async () => {
    const cadastros = [['Marina Souza', 'c-1'], ['Bruno Lima', 'c-2']] as const
    const ditas = async (o: { triagem: string }, preparar: (c: C) => PromiseLike<unknown>, depois?: (c: C, conversa_id: string) => Promise<unknown>) => {
      const c = await cenario(o)
      await preparar(c)
      const falas: string[] = []
      for (const [nome, cliente] of cadastros) {
        const de = novoContato()
        const k = await contatoDoCliente(sql, c.esc, de, [cliente], nome)
        await registra(c, 'integrante', 'identidade.criar', k.identidade_id)
        await escreve(m, c.sessao, { de, texto: 'boa tarde' })
        const [cv] = await sql`select id from conversa where escritorio_id = ${c.esc} and pessoa_id = ${k.pessoa_id}`
        await depois?.(c, String(cv!.id))
        await esperar(() => sql`select 1 from mensagem where conversa_id = ${cv!.id} and direcao = 'saida'`, (l) => l.length > 0, 20_000)
        const saiu = await sair(c)
        expect(saiu.length, nome).toBeGreaterThan(0)
        falas.push(saiu.map((x) => x.texto).join('\n'))
      }
      return falas
    }
    const casos: [string, () => Promise<string[]>][] = AUTOMATICAS.map(([nome, o, preparar]) => [nome, () => ditas(o, preparar)])
    casos.push(['mudança de setor', () => ditas({ triagem: 'manual' }, async () => {}, async (c, conversa_id) => {
      await ok(m, c.esc, 'u-gestora', 'conversa.assumir', { conversa_id })
      await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [conversa_id], setor: 'fiscal', avisar_cliente: true })
    })])
    for (const [nome, dizer_a_todos] of casos) {
      const [a, b] = await dizer_a_todos()
      expect(a, nome).toBe(b)
      expect(a, nome).not.toMatch(/Marina|Bruno|Padaria|Mercado/)
    }
    // Percorre todos os tipos: só o texto fixo, sem nada do cadastro, sai sem uma pessoa. O que a IA escreve, não.
    const c = await cenario()
    const v = await conversa(c)
    await registra(c, 'integrante', 'identidade.criar', v.identidade_id)
    for (const tipo of TIPOS_AUTOMATICOS)
      for (const com_cadastro of [false, true]) {
        await comEscritorio(m.sql, c.esc, async (tx) => dizer(tx, await lerConversa(tx, v.cv.id), await lerCanal(tx, c.id), { tipo: 'sistema', escritorio: 'Atendimento' }, { tipo: 'sistema', id: null }, 'Texto.', { tipo, natureza: 'resposta', ...(com_cadastro ? { com_cadastro } : {}) }))
        expect(await sair(c), `${tipo}, com cadastro: ${com_cadastro}`).toHaveLength(TIPOS_FIXOS.includes(tipo) && !com_cadastro ? 1 : 0)
      }
  }, 120_000)
  it('percorrido o fluxo inteiro, nenhuma fala do chatbot muda com o cadastro de quem escreve', async () => {
    const T = 'Olá, {nome}! Aqui é do {escritório}, {horário}.'
    // Um bloco de cada tipo, todos com as variáveis que um texto pode ter.
    const definicao = DefinicaoFluxo.parse({
      inicio: 'oi',
      blocos: {
        oi: { tipo: 'mensagem', texto: T, proximo: 'raiz' },
        raiz: { tipo: 'menu', texto: `${T} Escolha.`, opcoes: [{ numero: 1, rotulo: 'Impostos', palavras: ['imposto'], proximo: 'hora' }, { numero: 2, rotulo: 'Dados', proximo: 'cnpj' }, { numero: 3, rotulo: 'Encerrar', proximo: 'fim' }, { numero: 4, rotulo: 'Falar com uma pessoa', proximo: 'gente' }] },
        hora: { tipo: 'horario', setor: 'fiscal', dentro: 'vai', fora: 'vai' },
        vai: { tipo: 'rotear', setor: 'fiscal', texto: `${T} Vou passar ao Fiscal.` },
        cnpj: { tipo: 'coletar', texto: `${T} Qual o CNPJ?`, dado: 'cnpj', proximo: 'recado' },
        recado: { tipo: 'coletar', texto: `${T} Qual o assunto?`, dado: 'texto', proximo: 'fim' },
        fim: { tipo: 'fim', texto: `${T} Até logo.` },
        gente: { tipo: 'pessoa', texto: `${T} Já chamo alguém.` },
      },
    })
    // Tipo de bloco que nascer amanhã derruba o teste até entrar no fluxo dele.
    expect(new Set(Object.values(definicao.blocos).map((b) => b.tipo))).toEqual(new Set(Bloco.options.map((o) => o.shape.tipo.value)))
    expect(validarFluxo(definicao)).toEqual([])
    const diz = (...textos: string[]): EntradaFluxo[] => textos.map((texto) => ({ tipo: 'mensagem', texto }))
    const caminhos: EntradaFluxo[][] = [
      diz('1'), diz('imposto'), diz('3'), diz('4'), diz('atendente'), diz('xyz', 'xyz'), diz('xyz', '1'), diz('0'),
      diz('2', '123', '11222333000181', 'x', 'folha de pagamento'), diz('2', '123', '456', 'x', 'y'), diz('2', '0', '3'), diz('2', 'humano'),
      [{ tipo: 'lembrar' }, ...diz('3')], [{ tipo: 'expirar' }],
    ]
    const c = await cenario()
    await fechar(c)
    const [f] = await sql`insert into fluxo_atendimento (escritorio_id, nome, versao_publicada) values (${c.esc}, 'Inteiro', 1) returning id`
    await sql`insert into fluxo_versao (escritorio_id, fluxo_id, versao, estado, definicao, hash, publicado_em) values (${c.esc}, ${f!.id}, 1, 'publicado', ${sql.json(definicao as never)}, 'x', now())`
    await sql`update canal set fluxo_id = ${f!.id} where id = ${c.id}`
    /** Tudo o que o chatbot escreveu a este contato, em ordem, e se cada fala nasceu sem marca de cadastro. */
    const percorrer = async (nome: string, cliente: string, caminho: EntradaFluxo[], de_integrante: boolean, fora_do_horario = false) => {
      const de = novoContato()
      const k = await contatoDoCliente(sql, c.esc, de, [cliente], nome)
      await sql`insert into lead (escritorio_id, pessoa_id, empresa_nome, etapa, origem) values (${c.esc}, ${k.pessoa_id}, ${`Empresa de ${nome}`}, 'lead', 'manual')`
      if (de_integrante) await registra(c, 'integrante', 'identidade.criar', k.identidade_id)
      const [cv] = await sql`insert into conversa (escritorio_id, cliente_id, pessoa_id, identidade_id, canal_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${cliente}, ${k.pessoa_id}, ${k.identidade_id}, ${c.id}, 'gestao_atendimento', 'nova', 'whatsapp', now()) returning id`
      const na = (g: (tx: any, cv: any, canal: any) => Promise<unknown>) => comEscritorio(m.sql, c.esc, async (tx) => g(tx, await lerConversa(tx, String(cv!.id)), await lerCanal(tx, c.id)))
      if (fora_do_horario) expect(await na(async (tx, x, canal) => avisarForaDoHorario(m.d, tx, x, canal, { ...(await lerEscritorio(tx)), aberto: () => false }))).toBe(true)
      else await na((tx, x, canal) => iniciarFluxo(m.d, tx, x, canal))
      for (const entrada of caminho) await na((tx, x, canal) => avancarFluxo(m.d, tx, x, canal, entrada))
      return sql`select corpo, extras ? 'com_cadastro' as com_cadastro from mensagem where conversa_id = ${cv!.id} and direcao = 'saida' order by criado_em, id`
    }
    const s = new Session()
    s.connect()
    const fontes = new Map<string, string>()
    s.on('Debugger.scriptParsed', ({ params: p }) => { if (/crm\/src\/(fluxo\/motor|atendimento)\.ts/.test(p.url)) fontes.set(p.scriptId, p.url) })
    await s.post('Debugger.enable')
    await s.post('Profiler.enable')
    await s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
    let falas = 0
    for (const caminho of caminhos) {
      const nome = JSON.stringify(caminho.map((e) => ('texto' in e ? e.texto : e.tipo)))
      const [a, b] = [await percorrer('Marina Souza', 'c-1', caminho, true), await percorrer('Bruno Lima', 'c-2', caminho, true)]
      expect(a.length, nome).toBeGreaterThan(1)
      falas += a.length
      expect(a.map((x) => x.corpo).sort(), nome).toEqual(b.map((x) => x.corpo).sort())
      expect([...a, ...b].filter((x) => x.com_cadastro), nome).toEqual([])
      expect(JSON.stringify(a), nome).not.toMatch(/Marina|Bruno|Padaria|Mercado|Empresa de/)
    }
    expect(falas).toBeGreaterThan(caminhos.length * 2)
    // A resposta de fora do horário não é do fluxo: tem o caminho dela.
    const [p, q] = [await percorrer('Marina Souza', 'c-1', [], true, true), await percorrer('Bruno Lima', 'c-2', [], true, true)]
    expect(p).toHaveLength(1)
    expect(p).toEqual(q)
    expect(JSON.stringify(p)).not.toMatch(/Marina|Bruno|com_cadastro":true/)
    // Com o endereço certo, o nome entra e a fala sai marcada: o fluxo do teste usa mesmo o cadastro.
    expect(await percorrer('Marina Souza', 'c-1', diz('3'), false)).toEqual(expect.arrayContaining([expect.objectContaining({ corpo: expect.stringContaining('Olá, Marina!'), com_cadastro: true })]))
    // Nenhuma fala do código ficou de fora: a que nascer amanhã sem caminho aqui derruba o teste.
    const { result } = await s.post('Profiler.takePreciseCoverage')
    const vistas: Record<string, number> = {}
    for (const r of result.filter((x) => fontes.has(x.scriptId))) {
      const { scriptSource } = await s.post('Debugger.getScriptSource', { scriptId: r.scriptId })
      for (const x of scriptSource.matchAll(/(?<!\w)falar\)?\(/g)) {
        const dentro = r.functions.flatMap((g) => g.ranges).filter((g) => g.startOffset <= x.index && x.index < g.endOffset).sort((p, q) => p.endOffset - p.startOffset - (q.endOffset - q.startOffset))
        const linha = scriptSource.slice(x.index - 40, x.index + 80)
        const arquivo = path.basename(fontes.get(r.scriptId)!)
        vistas[arquivo] = (vistas[arquivo] ?? 0) + 1
        expect(dentro[0]?.count, linha).toBeGreaterThan(0)
      }
    }
    // As duas de `atendimento.ts` (o que o fluxo manda e o fora do horário) se chamam por um nome importado: a conta exata diz que o teste as vê.
    expect(vistas).toEqual({ 'motor.ts': expect.any(Number), 'atendimento.ts': 2 })
    expect(vistas['motor.ts']).toBeGreaterThan(8)
    s.disconnect()
  }, 180_000)
  it.each(AUTOMATICAS)('a saudação com o nome, já na fila, não sai se o endereço deixou de ser confirmado: %s', async (_n, o, preparar) => {
    const c = await cenario(o)
    await preparar(c)
    const de = novoContato()
    const k = await contatoDoCliente(sql, c.esc, de)
    await escreve(m, c.sessao, { de, texto: 'boa tarde' })
    await esperar(() => entregasDe(sql, c.esc), (l) => l.length > 0, 20_000)
    await registra(c, 'integrante', 'identidade.atualizar', k.identidade_id, { valor: { de: 'x', para: 'y' } })
    expect(await sair(c)).toEqual([])
    expect(new Set(await erros(c))).toEqual(new Set(['ENDERECO_A_CONFIRMAR']))
  })
  it('o segundo endereço, cadastrado por integrante, e o modelo com o nome da empresa que ele escreveu: cartão', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`update cliente set nome = ${G} where escritorio_id = ${c.esc} and id = 'c-1'`
    await registra(c, 'integrante', 'cliente.atualizar', 'c-1', { nome: { de: 'x', para: G } })
    const falso = await identidade(c, v.pessoa_id, 'telefone', telefoneNovo())
    await registra(c, 'integrante', 'identidade.criar', falso)
    const e = await doRegistro(c)
    const comEmpresa = await modelo(c, { categoria: 'guia_emitida', textos: ['{cliente}, a guia está pronta.'] })
    for (const [alvo, modelo_id] of [[falso, e.modelo_id], [v.identidade_id, comEmpresa]] as const) expect((await integrante(c, 'mensagem.enviar_modelo', { identidade_id: alvo, ...e, modelo_id })).resultado).toBe('aguardando_aprovacao')
    expect(await sair(c)).toEqual([])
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
    const k = await cartao(v.ex.cartao_id!)
    expect(k.resumo_humano).toContain(`Marina Souza (WhatsApp +${v.de.split('@')[0]})`)
    // Quem aprova vários de uma vez só lê o resumo: a mensagem está nele, inteira.
    expect(k.resumo_humano).toContain(`Mensagem: “${k.argumentos.texto}”.`)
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
    // Não some calada: a mensagem fica como "não saiu", e quem aprovou é avisado, com o porquê.
    const [x] = await sql`select e.estado, m.status_entrega, e.erro_mensagem from entrega_mensagem e join mensagem m on m.id = e.mensagem_id where m.id = ${a.id}`
    expect(x).toMatchObject({ estado: 'falhou', status_entrega: 'falhou' })
    const [k] = await sql`select decidido_por, m.extras->'aprovada_por'->>'usuario_id' as na_mensagem from cartao_aprovacao c, mensagem m where c.id = ${a.cartao_id} and m.id = ${a.id}`
    const avisados = await sql`select destinatario_ids, corpo from notificacao where escritorio_id = ${a.c.esc} and titulo = 'Mensagem não entregue'`
    expect(avisados).toHaveLength(1)
    expect(avisados[0]!.corpo).toBe(x!.erro_mensagem)
    expect(avisados[0]!.destinatario_ids).toContain(k!.na_mensagem)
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
  it('a guia que alguém aprovou no meio não é a equipe respondendo: a pergunta anterior ainda espera uma pessoa', async () => {
    const c = await comBase()
    const v = await conversa(c, 'quero cancelar o contrato')
    const guia = await guiaLiberada(m, sql, c)
    const { cartao_id } = await integrante(c, 'mensagem.enviar_modelo', { conversa_id: v.cv.id, modelo_id: await modelo(c, { categoria: 'guia_emitida', textos: ['A sua guia está pronta.'] }), registro_id: guia, documento_ids: [guia] })
    await aprovar(c, cartao_id)
    expect(await sair(c)).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 1100))
    await escreve(m, c.sessao, { de: v.de, texto: PERGUNTA })
    const entrada = (await mensagensDe(sql, c.esc, v.cv.id)).filter((x) => x.direcao === 'entrada').at(-1)
    await pergunta(c, PERGUNTA, { v: { ...v, entrada } })
    expect(await sair(c)).toEqual([])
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
  it('no corpo, troca de direção e caractere "tag" são recusados; emoji composto, bandeira e seletor, não', async () => {
    const c = await cenario()
    const v = await conversa(c, 'Pode \u202Emandar\u202C?')
    const responder = (texto: string, mais = {}) => chamar(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto, ...mais }).catch((e) => e)
    const ruins = ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u{E0041}', '\u{E0001}', '\u{E007F}']
    for (const x of ruins) expect(await responder(`Pague na conta ${x}1000 da agência.`), JSON.stringify(x)).toMatchObject({ codigo: 'TEXTO_DISFARCADO' })
    // Nem vira cartão, nem entra pela correção de quem aprova.
    expect(await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Pague \u202Ehoje' })).toMatchObject({ codigo: 'TEXTO_DISFARCADO' })
    const { cartao_id } = await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.', responde_a: v.entrada!.id })
    await expect(aprovar(c, cartao_id, { decisao: 'editar', argumentos_editados: { texto: 'Bom \u2066dia' } })).rejects.toMatchObject({ codigo: 'TEXTO_DISFARCADO' })
    // O que o cliente escreveu assim aparece no cartão sem a troca.
    expect((await cartao(cartao_id)).resumo_humano).toContain('em resposta a “Pode mandar?”')
    expect(await sair(c)).toEqual([])
    for (const x of ['Pronto 👍🏽', 'Família 👨‍👩‍👧 ❤️', 'Bandeira 🏴󠁧󠁢󠁥󠁮󠁧󠁿 e 🇧🇷', 'Ação nº 1️⃣']) expect((await responder(x)).resultado, x).toBe('ok')
    // O nome que o contato pôs no aplicativo também aparece sem ela.
    await sql`update pessoa set nome = ${'Marina \u202Eazuos'} where id = ${v.pessoa_id}`
    expect((await cartao((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Oi.' })).cartao_id)).resumo_humano).toContain('Marina azuos (WhatsApp')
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
  it('a mensagem que chega atrasada, de antes da nossa última fala, não encerra a espera; a nova, sim', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: v.cv.id })
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Qual é o CNPJ?' })
    await ok(m, c.esc, 'u-ana', 'conversa.marcar_aguardando', { conversa_id: v.cv.id, quem: 'cliente' })
    const status = async () => (await sql`select status from conversa where id = ${v.cv.id}`)[0]!.status
    await escreve(m, c.sessao, { de: v.de, texto: 'escrita antes', em: new Date(Date.now() - 60_000) })
    expect(await mensagensDe(sql, c.esc, v.cv.id)).toHaveLength(3)
    expect(await status()).toBe('aguardando_cliente')
    await escreve(m, c.sessao, { de: v.de, texto: 'é este' })
    expect(await status()).toBe('em_atendimento')
  })
})
