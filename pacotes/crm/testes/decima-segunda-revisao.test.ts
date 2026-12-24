import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, hashDaResposta, temBasePropria } from '@heild/processos'
import { projetarLinha, quemPodeAprovar } from '@heild/dominio'
import { pessoa } from '../../integrantes/testes/ambiente.ts'
import { chegouPeloApp } from '../src/chegada.ts'
import { processarEntradas } from '../src/entrada.ts'
import { lembrar, lerCaixa, vencerEsperas } from '../src/tempos.ts'
import { chaveTelefone, comPais } from '../src/texto.ts'
import { chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'

/** A leitura independente da segunda parte: o nome que chega ao cliente, o número de outro país, os cartões e os avisos que se perdiam. Cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar({ workers: true, saida_parada: true }) })
afterAll(async () => { await m.fechar(); await sql.end() })

type C = Semente & { id: string; sessao: string }
async function cenario(): Promise<C> {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
async function conversa(c: C, o: { de?: string; clientes?: string[]; nome?: string } = {}) {
  const de = o.de ?? novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, o.clientes, o.nome)
  await escreve(m, c.sessao, { de, texto: 'oi' })
  return { de, id: String((await conversasDe(sql, c.esc)).at(-1).id), ...k }
}
const lerCv = async (id: string) => (await sql`select * from conversa where id = ${id}`)[0] as any
const integrante = async (c: C, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const cartao = async (id: string) => (await sql`select * from cartao_aprovacao where id = ${id}`)[0] as any
const pedir = async (c: C, conversa_id: string) => cartao((await integrante(c, 'conversa.responder', { conversa_id, texto: 'Bom dia.' })).cartao_id)
const avisos = async (c: C, conversa_id?: string) => (await sql`select titulo, corpo, destinatario_ids, setor_id, acao from notificacao where escritorio_id = ${c.esc} ${conversa_id ? sql`and acao->>'conversa_id' = ${conversa_id}` : sql``} order by criado_em, id`) as unknown as { titulo: string; corpo: string | null; destinatario_ids: string[] }[]
const sairDoSetor = (c: C, quem: string, setor?: string) => sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = ${quem} ${setor ? sql`and setor_id = ${setor}` : sql``}`

describe('1. o nome do contato que chega ao login do cliente', () => {
  type Login = { cliente_id?: string; pessoa_id?: string; papeis?: string[] }
  const le = async (id: string, l: Login = {}) => projetarLinha({ ctx: { ator: { tipo: 'pessoa_cliente', nome: 'Login', cliente_id: 'c-1', ...l }, origem: 'tela' } } as never, 'conversa', await lerCv(id)) as any
  const socio = { papeis: ['socio'] }
  /** Muda o nome no cadastro e deixa o evento, como a ferramenta faz. */
  async function renomear(c: C, quem: 'integrante' | string, pessoa_id: string, nome: string) {
    await sql`update pessoa set nome = ${nome} where id = ${pessoa_id}`
    await registra(c, quem, 'pessoa.atualizar', pessoa_id, { nome })
  }
  async function registra(c: C, quem: 'integrante' | string, nome: string, ref: string, campos?: Record<string, unknown>, origem: 'tela' | 'api_externa' = 'tela') {
    const ctx = quem === 'integrante' ? await comoIntegrante(m, c.esc) : { ...(await pessoa(m.sql, c.esc, quem, 'tela')), origem: origem as 'tela' }
    await comEscritorio(m.sql, c.esc, (tx) => m.d.eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: 'Cadastro', setor: 'gestao_atendimento', resultado_ref: ref, argumentos_resumo: campos }))
  }
  /** Contato que alguém da equipe disse que é do cliente, com o nome que alguém da equipe escreveu. */
  async function confirmada(c: C, o: { clientes?: string[] } = {}) {
    const v = await conversa(c, o)
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.id, cliente_id: 'c-1' })
    await renomear(c, 'u-gestora', v.pessoa_id, 'João Souza')
    return v
  }
  it('confirmado o contato e o nome, vai à própria pessoa e ao sócio; ao colega, e a quem não diz quem é, não', async () => {
    const c = await cenario()
    const v = await confirmada(c)
    expect((await lerCv(v.id)).pessoa_nome_cliente).toBe('João Souza')
    expect((await le(v.id, { pessoa_id: v.pessoa_id })).pessoa_nome).toBe('João Souza')
    expect((await le(v.id, socio)).pessoa_nome).toBe('João Souza')
    for (const l of [{}, { pessoa_id: 'outra' }, { pessoa_id: 'outra', papeis: ['financeiro'] }]) expect((await le(v.id, l)).pessoa_nome, JSON.stringify(l)).toBeNull()
  })
  it('o que o integrante escreve some na hora, para todos, e só volta quando uma pessoa escreve ou confirma', async () => {
    const c = await cenario()
    const v = await confirmada(c)
    await renomear(c, 'integrante', v.pessoa_id, 'João Caloteiro (cobrar antes)')
    expect((await lerCv(v.id)).pessoa_nome).toBe('João Caloteiro (cobrar antes)')
    for (const l of [socio, { pessoa_id: v.pessoa_id }]) {
      expect((await le(v.id, l)).pessoa_nome).toBeNull()
      expect(Object.values(await le(v.id, l)).map(String).join('|')).not.toMatch(/Caloteiro|João Souza/)
    }
    await renomear(c, 'u-ana', v.pessoa_id, 'João S. Souza')
    expect((await le(v.id, socio)).pessoa_nome).toBe('João S. Souza')
    // Quem edita outra coisa do cadastro não confirma o nome que está lá.
    await renomear(c, 'integrante', v.pessoa_id, 'João Caloteiro')
    await registra(c, 'u-ana', 'pessoa.atualizar', v.pessoa_id, { observacoes: 'Liga de manhã' })
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    // Nem o assistente externo de alguém da equipe, que grava em nome dele.
    await registra(c, 'u-ana', 'pessoa.confirmar', v.pessoa_id, undefined, 'api_externa')
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    await registra(c, 'u-ana', 'pessoa.confirmar', v.pessoa_id)
    expect((await le(v.id, socio)).pessoa_nome).toBe('João Caloteiro')
  })
  it('o nome que veio do WhatsApp, e o de quem não é contato confirmado por ninguém, não vai', async () => {
    const c = await cenario()
    const v = await conversa(c)
    expect((await lerCv(v.id)).pessoa_nome).toBe('Marina Souza')
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    // O nome confirmado, mas o vínculo não.
    await registra(c, 'u-gestora', 'pessoa.confirmar', v.pessoa_id)
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.id, cliente_id: 'c-1' })
    expect((await le(v.id, socio)).pessoa_nome).toBe('Marina Souza')
    // Só o vínculo, mas o nome não.
    const w = await conversa(c, { nome: 'Perfil do WhatsApp' })
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: w.id, cliente_id: 'c-1' })
    expect((await le(w.id, socio)).pessoa_nome).toBeNull()
  })
  it('terceiro sem vínculo, contato tirado e cliente por confirmar: nulo', async () => {
    const c = await cenario()
    const v = await confirmada(c)
    const mensagem = await sql`select id from mensagem where conversa_id = ${v.id} limit 1`
    await ok(m, c.esc, 'u-gestora', 'conversa.tirar_contato', { conversa_id: v.id })
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.id, cliente_id: 'c-1' })
    expect((await le(v.id, socio)).pessoa_nome).toBe('João Souza')
    await sql`update conversa set cliente_inferido = true where id = ${v.id}`
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    await sql`update conversa set cliente_inferido = false where id = ${v.id}`
    await sql`update contato_cliente set arquivado_em = now() where escritorio_id = ${c.esc} and pessoa_id = ${v.pessoa_id}`
    expect((await le(v.id, socio)).pessoa_nome).toBeNull()
    await ok(m, c.esc, 'u-gestora', 'conversa.adicionar_contato', { conversa_id: v.id, mensagem_id: mensagem[0]!.id })
    expect((await le(v.id, socio)).pessoa_nome).toBe('João Souza')
  })
  it('o telefone e o e-mail no lugar do nome não vão, nem confirmados', async () => {
    const c = await cenario()
    const v = await confirmada(c)
    for (const nome of ['+55 41 99812-3344', '5541998123344', 'joao@padaria.test', 'João 41 99812-3344']) {
      await renomear(c, 'u-gestora', v.pessoa_id, nome)
      expect((await le(v.id, socio)).pessoa_nome, nome).toBeNull()
    }
    await renomear(c, 'u-gestora', v.pessoa_id, 'João Souza 2')
    expect((await le(v.id, socio)).pessoa_nome).toBe('João Souza 2')
  })
  it('a conversa religada de um cliente a outro não leva o nome ao login do segundo', async () => {
    const c = await cenario()
    const v = await confirmada(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.id, cliente_id: 'c-2' })
    expect(await lerCv(v.id)).toMatchObject({ cliente_id: 'c-2', religada: true, pessoa_nome: 'João Souza', pessoa_nome_cliente: null })
    for (const l of [socio, { pessoa_id: v.pessoa_id }]) expect((await le(v.id, { cliente_id: 'c-2', ...l })).pessoa_nome).toBeNull()
  })
  it('quem grava a linha não escolhe o nome, e a marca de religada e o nome do cadastro não vão', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`update conversa set pessoa_nome_cliente = 'Plantado' where id = ${v.id}`
    expect((await lerCv(v.id)).pessoa_nome_cliente).toBeNull()
    const l = await le(v.id, socio)
    for (const k of ['religada', 'pessoa_nome_cliente', 'cliente_inferido']) expect(l, k).not.toHaveProperty(k)
  })
  it('a migração confirma pelo registro de eventos o que uma pessoa escreveu por último, e só isso', async () => {
    const c = await cenario()
    const [pessoa_, ia_depois, ninguem] = [await confirmada(c), await confirmada(c), await conversa(c)]
    await renomear(c, 'integrante', ia_depois.pessoa_id, 'João Caloteiro')
    const texto = await readFile(new URL('../../../app/supabase/migrations/20261224090000_e6_entrada_unica.sql', import.meta.url), 'utf8')
    const nomes = texto.match(/insert into public\.pessoa_nome_confirmado \(escritorio_id, pessoa_id, nome\)\nselect[\s\S]*?;/)![0]
    const contatos = texto.match(/update public\.contato_cliente k set confirmado = true[\s\S]*?;/)![0]
    await sql.begin(async (t) => {
      await t`delete from pessoa_nome_confirmado where escritorio_id = ${c.esc}`
      await t`update contato_cliente set confirmado = false where escritorio_id = ${c.esc}`
      await t.unsafe(nomes.replace(';', ' on conflict do nothing;'))
      await t.unsafe(contatos)
      expect((await t`select pessoa_id, nome from pessoa_nome_confirmado where escritorio_id = ${c.esc}`).map((x) => [x.pessoa_id, x.nome])).toEqual([[pessoa_.pessoa_id, 'João Souza']])
      const k = await t`select pessoa_id, confirmado from contato_cliente where escritorio_id = ${c.esc}`
      expect(Object.fromEntries(k.map((x) => [x.pessoa_id, x.confirmado]))).toEqual({ [pessoa_.pessoa_id]: true, [ia_depois.pessoa_id]: true, [ninguem.pessoa_id]: false })
    })
  })
})

describe('2. o número de outro país', () => {
  const NUMEROS = [['Chile', '56987654321'], ['Peru', '51987654321'], ['Noruega', '4791234567'], ['Portugal', '351912345678'], ['Estados Unidos', '14155551234'], ['Brasil, com o nono', '5541992774581'], ['Brasil, sem o nono', '554192774582']] as const
  it.each(NUMEROS)('%s: o cartão mostra o número em que o contato fala, e a mensagem vai para ele', async (_pais, n) => {
    const c = await cenario()
    const v = await conversa(c, { de: `${n}@c.us` })
    const k = await pedir(c, v.id)
    expect(JSON.parse(k.argumentos.para.texto.destino).endereco).toBe(`+${n}`)
    expect(k.resumo_humano).toContain(`+${n}`)
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
    await drenar(m, c.esc, c.id)
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ estado: 'enviada', erro_codigo: null }])
  })
  it('o telefone que o WhatsApp revela para um id interno também já vem com o país', async () => {
    const c = await cenario()
    m.sim.lids.set('777666555@lid', '51987654322@c.us')
    await escreve(m, c.sessao, { de: '777666555@lid', texto: 'hola' })
    const k = await pedir(c, String((await conversasDe(sql, c.esc))[0].id))
    expect(JSON.parse(k.argumentos.para.texto.destino).endereco).toBe('+51987654322')
  })
  it('o do Peru não é o celular de Porto Alegre com os mesmos algarismos: a mensagem não cai no contato do outro cliente', async () => {
    const c = await cenario()
    const poa = await contatoDoCliente(sql, c.esc, '5551987654323@c.us', ['c-2'])
    await escreve(m, c.sessao, { de: '51987654323@c.us', texto: 'hola' })
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv.cliente_id).toBeNull()
    expect(cv.pessoa_id).not.toBe(poa.pessoa_id)
  })
  it('o 55 só entra no que alguém digitou sem o país, no código e no banco igual', async () => {
    const casos = [['41 99277-4581', '5541992774581', '554192774581'], ['51987654321', '5551987654321', '555187654321'], ['+51 987 654 321', '51987654321', '51987654321'], ['51987654321@c.us', '51987654321', '51987654321'], ['+4791234567', '4791234567', '4791234567'], ['4791234567@c.us', '4791234567', '4791234567'], ['5541992774581@c.us', '5541992774581', '554192774581'], [' +55 41 99277-4581', '5541992774581', '554192774581']] as const
    for (const [valor, numero, chave] of casos) {
      expect([comPais(valor), chaveTelefone(valor)], valor).toEqual([numero, chave])
      expect((await sql`select identidade_chave('telefone', ${valor}) as chave`)[0]!.chave, valor).toBe(chave)
    }
  })
})

describe('3 e 4. quem falou', () => {
  it('o nome vai sem a marcação do WhatsApp, o de quem assina com setor e o do integrante', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.id, texto: 'Bom dia.' })
    const k = await pedir(c, v.id)
    await decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'aprovar' })
    const saidas = (await mensagensDe(sql, c.esc, v.id)).filter((x) => x.direcao === 'saida')
    expect(saidas).toHaveLength(2)
    for (const x of saidas) {
      expect(x.extras.quem_fala).toContain('*')
      expect(x.autor_nome).toBe(x.extras.quem_fala.replaceAll('*', ''))
    }
    expect(saidas[1].autor_nome).toMatch(/\(IA\)$/)
  })
  it('a migração grava os de antes já limpos, e a prévia do app também não leva a marcação', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const [x] = await sql`select mensagem_quem_fala(q, true) as nome from (select (jsonb_populate_record(null::mensagem, to_jsonb(a) || ${sql.json({ direcao: 'saida', autor_tipo: 'integrante', extras: { quem_fala: '*Atendimento · Ana*' } })})).* from mensagem a where a.conversa_id = ${v.id} limit 1) q`
    expect(x!.nome).toBe('Atendimento · Ana')
    const id = randomUUID()
    await sql`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${id}, 'gestao_atendimento', 'nova', 'c-1', 'chat_app', now())`
    const { anotarNaTela } = await import('../src/conversa.ts')
    await comEscritorio(m.sql, c.esc, (tx) => anotarNaTela(tx, id, '*Atendimento (IA)*', 'Bom dia.'))
    expect((await lerCv(id)).extras.tela.previa).toBe('Atendimento: Bom dia.')
  })
  it('um nome mandado de fora na linha não vale: nem na mensagem do cliente, nem na saída que o CRM não gravou', async () => {
    const c = await cenario()
    const pelo_app = randomUUID()
    await sql`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${pelo_app}, 'gestao_atendimento', 'nova', 'c-1', 'chat_app', now())`
    const extras = { autor_nome: 'Receita Federal', quem_fala: 'Receita Federal', item: { autor: 'Receita Federal' } }
    for (const [direcao, autor_tipo, canal] of [['entrada', 'pessoa', 'chat_app'], ['saida', 'sistema', 'chat_app'], ['saida', 'usuario', 'chat_app']]) {
      const [x] = await sql`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_nome, corpo, extras) values (${c.esc}, ${pelo_app}, ${direcao!}, ${canal!}, ${autor_tipo!}, 'Receita Federal', 'x', ${sql.json(extras)}) returning autor_nome`
      expect(x!.autor_nome, `${direcao} ${autor_tipo}`).toBeNull()
    }
  })
})

describe('5. a marca de religada e a transferência', () => {
  it('a migração marca a cadeia inteira que foi transferida até a religada, e a que nasceu dela', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const passar = async (id: string, setor: string) => String((await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [id], setor })).transferidas[0].conversa_id)
    const dois = await passar(v.id, 'fiscal')
    const tres = await passar(dois, 'gestao_atendimento')
    const outra = await conversa(c)
    await ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: tres, cliente_id: 'c-2' })
    const quatro = await passar(tres, 'fiscal')
    // Com o gatilho no lugar, a que nasce da religada por transferência já nasce marcada.
    expect((await lerCv(quatro)).religada).toBe(true)
    const texto = await readFile(new URL('../../../app/supabase/migrations/20261224090000_e6_entrada_unica.sql', import.meta.url), 'utf8')
    const marcar = texto.match(/with recursive religadas as[\s\S]*?;/)![0]
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`update conversa set religada = false where escritorio_id = ${c.esc}`
      // Antes desta migração, a mensagem que chegava não guardava o cliente: nas transferidas, nada mais diz.
      await t`update mensagem set extras = extras - 'cliente_id' - 'cliente_certo' where escritorio_id = ${c.esc} and direcao = 'entrada'`
      await t.unsafe(marcar)
      const l = await t`select id, religada from conversa where escritorio_id = ${c.esc}`
      expect(Object.fromEntries(l.map((x) => [x.id, x.religada]))).toEqual({ [v.id]: true, [dois]: true, [tres]: true, [quatro]: true, [outra.id]: false })
    })
  })
})

describe('o elo da conversa transferida não depende do motivo, que a reabertura zera', () => {
  const passar = async (c: C, id: string, setor: string) => String((await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [id], setor })).transferidas[0].conversa_id)
  const historico = async (c: C, id: string) => (await ok(m, c.esc, 'u-admin', 'conversa.obter', { conversa_id: id })).conversas as string[]
  it('reaberta a antiga, a que continua dela segue com o histórico inteiro; quem grava a linha não mexe no elo', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const dois = await passar(c, v.id, 'dp')
    const tres = await passar(c, dois, 'fiscal')
    await sql`update conversa set status = 'em_atendimento', motivo_resolucao = null, resolvida_em = null, transferida_de = null where id = any(${[v.id, dois]})`
    expect(await historico(c, tres)).toEqual([tres, dois, v.id])
    expect((await ok(m, c.esc, 'u-admin', 'mensagem.listar', { conversa_id: tres })).linhas.map((x: { corpo: string }) => x.corpo)).toContain('oi')
    await sql`update conversa set transferida_de = ${v.id} where id = ${tres}`
    expect((await lerCv(tres)).transferida_de).toBe(dois)
  })
  it('a mensagem do app escrita na antiga, com o motivo já perdido, vai para a que continua, e a antiga volta a dizer que foi transferida', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const dois = await passar(c, v.id, 'dp')
    await sql`update conversa set status = 'nova', motivo_resolucao = null, resolvida_em = null where id = ${v.id}`
    await comEscritorio(m.sql, c.esc, async (tx) => {
      const id = randomUUID()
      await tx`select set_config('heild.mensagem_do_crm', ${id}, true)`
      await tx`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo) values (${c.esc}, ${id}, ${v.id}, 'entrada', 'chat_app', 'pessoa', 'Continuo por aqui.')`
      expect(await chegouPeloApp(tx, { conversa_id: v.id, mensagem_ids: [id], antes: { status: 'resolvida' } })).toMatchObject({ conversa: { id: dois } })
    })
    expect(await lerCv(v.id)).toMatchObject({ status: 'resolvida', motivo_resolucao: 'transferida' })
    expect(await historico(c, dois)).toEqual([dois, v.id])
    expect((await ok(m, c.esc, 'u-admin', 'mensagem.listar', { conversa_id: dois })).linhas.map((x: { corpo: string }) => x.corpo)).toEqual(['Continuo por aqui.', 'oi'])
  })
  it('a que veio depois de uma encerrada, sem transferência, não puxa o histórico dela', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-admin', 'conversa.resolver', { conversa_id: v.id })
    const id = randomUUID()
    await sql`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, conversa_anterior_id, transferida_de, ultima_mensagem_em) values (${c.esc}, ${id}, 'dp', 'nova', 'c-1', 'whatsapp', ${v.id}, ${v.id}, now())`
    expect((await lerCv(id)).transferida_de).toBeNull()
    expect(await historico(c, id)).toEqual([id])
  })
  it('a migração refaz o elo das de antes, também o que a reabertura já tinha rompido, e só esses', async () => {
    const c = await cenario()
    const [a, b, d] = [await conversa(c), await conversa(c), await conversa(c)]
    const [a2, b2] = [await passar(c, a.id, 'dp'), await passar(c, b.id, 'dp')]
    const d2 = randomUUID()
    const texto = await readFile(new URL('../../../app/supabase/migrations/20261224090000_e6_entrada_unica.sql', import.meta.url), 'utf8')
    const refazer = texto.match(/update public\.conversa c set transferida_de = c\.conversa_anterior_id[\s\S]*?;/)![0]
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, conversa_anterior_id, ultima_mensagem_em) values (${c.esc}, ${d2}, 'dp', 'nova', 'c-1', 'whatsapp', ${d.id}, now())`
      await t`update conversa set transferida_de = null where escritorio_id = ${c.esc}`
      await t`update conversa set status = 'nova', motivo_resolucao = null where id = ${b.id}`
      await t.unsafe(refazer)
      const l = await t`select id, transferida_de from conversa where escritorio_id = ${c.esc} and transferida_de is not null`
      expect(Object.fromEntries(l.map((x) => [x.id, x.transferida_de]))).toEqual({ [a2]: a.id, [b2]: b.id })
    })
  })
})

describe('6. o cartão que ninguém conseguia decidir', () => {
  it('transferida a conversa, o pedido do integrante cai com o motivo, e alguém que abre a nova fica sabendo', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const k = await pedir(c, v.id)
    const { transferidas: [t] } = await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [v.id], setor: 'fiscal' })
    expect(await cartao(k.id)).toMatchObject({ status: 'cancelado', comentario: expect.stringContaining('peça na conversa nova') })
    await expect(decidir(m, c.esc, 'u-admin', { cartao_id: k.id, decisao: 'aprovar' })).rejects.toThrow('já está cancelado')
    const [a] = (await avisos(c, t.conversa_id)).filter((x) => x.titulo.startsWith('Um pedido caiu'))
    expect(a).toMatchObject({ corpo: expect.stringContaining('nada saiu'), setor_id: 'fiscal', acao: { cartao_id: k.id } })
    expect(a!.destinatario_ids.length).toBeGreaterThan(0)
    expect(await sql`select ator_tipo from evento where escritorio_id = ${c.esc} and nome = 'aprovacao.cancelar' and resultado_ref = ${k.id}`).toMatchObject([{ ator_tipo: 'sistema' }])
    expect(await entregasDe(sql, c.esc)).toEqual([])
    // Na conversa nova, o integrante pede de novo e quem é de lá decide.
    const novo = await pedir(c, t.conversa_id)
    expect(novo.status).toBe('pendente')
  })
  it('quem pediu, se abre a conversa nova, é quem recebe o aviso', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const ctx = await comoIntegrante(m, c.esc)
    await sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${c.esc}, 'u-fiscal', 'gestao_atendimento', 'execucao', '2024-01-01') on conflict do nothing`
    const comDono = await pessoa(m.sql, c.esc, 'u-fiscal', 'tela')
    const r = (await m.registro.chamar({ ...ctx, ator: { ...ctx.ator, dono: (comDono.ator as { perfil: unknown }).perfil } } as never, 'conversa.responder', { conversa_id: v.id, texto: 'Bom dia.' })) as any
    const { transferidas: [t] } = await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [v.id], setor: 'fiscal' })
    expect((await cartao(r.cartao_id)).status).toBe('cancelado')
    expect((await avisos(c, t.conversa_id)).filter((x) => x.titulo.startsWith('Um pedido caiu')).map((x) => x.destinatario_ids)).toEqual([['u-fiscal']])
  })
  it('repassada no mesmo setor, quem atende agora decide, e a tela já o mostra; quem atendia, não', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: v.id })
    const k = await pedir(c, v.id)
    expect(k.pode_aprovar).toEqual(expect.arrayContaining(['u-ana', 'u-gestora', 'u-admin']))
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Nova', 'equipe') returning id`
    await sql`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${c.esc}, 'u-nova', ${p!.id}, 'Nova', 'colaborador', ${`nova@${c.esc}.test`}, 'ativo')`
    await sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${c.esc}, 'u-nova', 'gestao_atendimento', 'execucao', '2024-01-01')`
    await ok(m, c.esc, 'u-gestora', 'conversa.repassar', { conversa_ids: [v.id], usuario_id: 'u-nova' })
    const agora = await cartao(k.id)
    expect(agora).toMatchObject({ status: 'pendente', setor_agora: null, pode_aprovar: k.pode_aprovar })
    expect(quemPodeAprovar(agora)).toContain('u-nova')
    expect(quemPodeAprovar(agora)).not.toContain('u-ana')
    await expect(decidir(m, c.esc, 'u-ana', { cartao_id: k.id, decisao: 'aprovar' })).rejects.toThrow('não é para você decidir')
    expect(await decidir(m, c.esc, 'u-nova', { cartao_id: k.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
  })
  it('com quem atendia bloqueado, quem gere o setor decide', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.assumir', { conversa_id: v.id })
    const k = await pedir(c, v.id)
    // O cartão pedido antes desta mudança dizia só quem atendia: a conta de agora vale no lugar da lista dele.
    await sql`update usuario set situacao = 'bloqueado' where escritorio_id = ${c.esc} and id = 'u-ana'`
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
  })
  it('aprovar e transferir ao mesmo tempo não se travam: um espera o outro, e sai no máximo uma mensagem', async () => {
    const c = await cenario()
    for (let n = 0; n < 6; n++) {
      const v = await conversa(c)
      const k = await pedir(c, v.id)
      const [a, b] = await Promise.allSettled([decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'aprovar' }), chamar(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [v.id], setor: 'fiscal' })])
      expect(b.status, JSON.stringify(b)).toBe('fulfilled')
      const { status } = await cartao(k.id)
      expect(status).toBe(a.status === 'fulfilled' ? 'aprovado' : 'cancelado')
      if (a.status === 'rejected') expect(String(a.reason)).not.toMatch(/deadlock/)
    }
  })
})

describe('7 e 10. o mesmo efeito por qualquer canal: status, reabertura e aviso', () => {
  let serie = 0
  async function caixa() {
    const s = await semear(sql)
    const endereco = `caixa-d${Date.now()}${++serie}@escritorio.test`
    const k = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Caixa', conector: 'gmail', endereco })
    m.segredos[`HEILD_SEGREDO_CANAL_${String(k.id).replace(/\W/g, '_').toUpperCase()}_REFRESH_TOKEN`] = 'renovacao-boa'
    m.sim.gmail.caixa = endereco
    await ok(m, s.esc, 'u-admin', 'canal.conectar', { canal_id: k.id })
    await lerCaixa(m.d, s.esc, String(k.id))
    const de = `marina${serie}@padaria.test`
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${s.esc}, 'Marina Souza', 'cliente') returning id`
    await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${s.esc}, ${p!.id}, 'email', ${de}, true, true)`
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${s.esc}, ${p!.id}, 'c-1')`
    let n = 0
    const chega = async () => {
      m.sim.gmail.caixa = endereco
      m.sim.chegarNoGmail({ id: `d${serie}-${++n}`, fio: `fio-${serie}`, de, assunto: 'Guia', texto: 'Preciso da guia.' })
      await lerCaixa(m.d, s.esc, String(k.id))
      while (await processarEntradas(m.d)) { /* até esvaziar */ }
    }
    await chega()
    return { c: s as C, id: String((await conversasDe(sql, s.esc))[0].id), chega }
  }
  async function whatsapp() {
    const c = await cenario()
    const v = await conversa(c)
    return { c, id: v.id, chega: () => escreve(m, c.sessao, { de: v.de, texto: 'Preciso da guia.' }) }
  }
  async function app() {
    const c = (await semear(sql)) as C
    const id = randomUUID()
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Marina Souza', 'cliente') returning id`
    await sql`insert into conversa (escritorio_id, id, pessoa_id, cliente_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${id}, ${p!.id}, 'c-1', 'gestao_atendimento', 'nova', 'chat_app', now())`
    const chega = () => comEscritorio(m.sql, c.esc, async (tx) => {
      const [antes] = await tx`select status from conversa where id = ${id}`
      const [x] = await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo) values (${c.esc}, ${id}, 'entrada', 'chat_app', 'pessoa', ${p!.id}, 'Preciso da guia.') returning id`
      await chegouPeloApp(tx, { conversa_id: id, mensagem_ids: [String(x!.id)], antes: { status: String(antes!.status) } })
    })
    return { c, id, chega }
  }
  type Situacao = { status: string; ana?: 'fora do setor' | 'bloqueada'; depois: { status: string; responsavel_id: string | null }; avisa: string[] }
  const GERE = ['u-admin', 'u-gestora']
  const SITUACOES: [string, Situacao][] = [
    ['aberta', { status: 'em_atendimento', depois: { status: 'em_atendimento', responsavel_id: 'u-ana' }, avisa: ['u-ana'] }],
    ['esperando o cliente', { status: 'aguardando_cliente', depois: { status: 'em_atendimento', responsavel_id: 'u-ana' }, avisa: ['u-ana'] }],
    ['esperando o escritório', { status: 'aguardando_interno', depois: { status: 'aguardando_interno', responsavel_id: 'u-ana' }, avisa: ['u-ana'] }],
    ['encerrada', { status: 'resolvida', depois: { status: 'em_atendimento', responsavel_id: 'u-ana' }, avisa: ['u-ana'] }],
    ['aberta, com quem atende fora do setor', { status: 'em_atendimento', ana: 'fora do setor', depois: { status: 'em_atendimento', responsavel_id: 'u-ana' }, avisa: GERE }],
    ['encerrada, com quem atendia fora do setor', { status: 'resolvida', ana: 'fora do setor', depois: { status: 'nova', responsavel_id: null }, avisa: GERE }],
    ['encerrada, com quem atendia bloqueado', { status: 'resolvida', ana: 'bloqueada', depois: { status: 'nova', responsavel_id: null }, avisa: GERE }],
  ]
  describe.each([['whatsapp', whatsapp], ['email', caixa], ['app', app]] as const)('%s', (_canal, montarCanal) => {
    it.each(SITUACOES)('%s', async (_nome, s) => {
      const { c, id, chega } = await montarCanal()
      await sql`update conversa set status = ${s.status}, responsavel_id = 'u-ana', etiquetas = '{triada}', resolvida_em = ${s.status === 'resolvida' ? sql`now()` : null}, motivo_resolucao = ${s.status === 'resolvida' ? 'atendida' : null} where id = ${id}`
      if (s.ana === 'fora do setor') await sairDoSetor(c, 'u-ana')
      if (s.ana === 'bloqueada') await sql`update usuario set situacao = 'bloqueado' where escritorio_id = ${c.esc} and id = 'u-ana'`
      await sql`delete from notificacao where escritorio_id = ${c.esc}`
      await chega()
      expect(await lerCv(id)).toMatchObject(s.depois)
      const l = await avisos(c, id)
      expect(l.map((x) => x.destinatario_ids.toSorted())).toEqual([s.avisa])
      expect(l[0]!.titulo).not.toBe('')
    })
  })
  it('conversa nova sem responsável: pelo número entra na fila sem tocar o sino; pelo app, avisa quem gere', async () => {
    const w = await whatsapp()
    expect(await lerCv(w.id)).toMatchObject({ status: 'nova', responsavel_id: null })
    expect(await avisos(w.c, w.id)).toEqual([])
    const a = await app()
    await a.chega()
    expect((await avisos(a.c, a.id)).map((x) => x.destinatario_ids.toSorted())).toEqual([GERE])
  })
  it('a espera que vence e o lembrete marcado também vão a quem ainda abre a conversa', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`update conversa set status = 'aguardando_cliente', responsavel_id = 'u-ana', aguardando_ate = now() - interval '1 second' where id = ${v.id}`
    await sairDoSetor(c, 'u-ana')
    await vencerEsperas(m.d)
    expect(await lerCv(v.id)).toMatchObject({ status: 'nova', responsavel_id: null })
    expect((await avisos(c, v.id)).map((x) => [x.titulo, x.destinatario_ids.toSorted()])).toEqual([['Conversa de volta: a espera venceu', GERE]])
    await lembrar(m.d, { escritorio_id: c.esc, conversa_id: v.id, texto: 'cobrar retorno', pediu: 'u-ana' })
    expect((await avisos(c, v.id)).find((x) => x.corpo === 'cobrar retorno')!.destinatario_ids.toSorted()).toEqual(GERE)
  })
  it('a carteira também conta: quem não abre mais o cliente não recebe', async () => {
    const { c, id, chega } = await whatsapp()
    await sql`update escritorio set carteira_ligada = true where id = ${c.esc}`
    await sql`update conversa set status = 'em_atendimento', responsavel_id = 'u-ana', etiquetas = '{triada}' where id = ${id}`
    await sql`update carteira_cliente set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-ana'`
    await sql`delete from notificacao where escritorio_id = ${c.esc}`
    await chega()
    expect((await avisos(c, id)).map((x) => x.destinatario_ids.toSorted())).toEqual([GERE])
  })
})

describe('8. encerrar o interesse em serviço é de pessoa', () => {
  it('o integrante propõe por cartão, com o cliente e o serviço no resumo; aprovado, fica em nome de quem aprovou', async () => {
    const c = await cenario()
    const { interesse } = ((await m.registro.chamar({ escritorio_id: c.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', nome: 'Marina', cliente_id: 'c-1', pessoa_id: 'p-1' } } as never, 'servico_extra.registrar_interesse', { servico_id: 'certidoes' })) as any).dados
    const r = await integrante(c, 'servico_extra.encerrar_interesse', { interesse_id: interesse.id, desfecho: 'sem_interesse' })
    expect(r.resultado).toBe('aguardando_aprovacao')
    const ler = async () => (await sql`select desfecho, encerrado_por from interesse_servico where id = ${interesse.id}`)[0]
    expect(await ler()).toEqual({ desfecho: null, encerrado_por: null })
    const k = await cartao(r.cartao_id)
    expect(k.resumo_humano).toContain(interesse.servico)
    expect(k.pode_aprovar.toSorted()).toEqual(['u-admin', 'u-gestora'])
    expect(await decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    expect(await ler()).toEqual({ desfecho: 'sem_interesse', encerrado_por: 'u-gestora' })
  })
})

describe('9. o histórico não se esvazia', () => {
  it.each(['mensagem', 'conversa'])('truncate em %s é recusado, também ao dono do banco', async (tabela) => {
    const antes = Number((await sql`select count(*) as n from ${sql(tabela)}`)[0]!.n)
    await expect(sql`truncate ${sql(tabela)} cascade`).rejects.toThrow('Operação TRUNCATE não permitida')
    expect(Number((await sql`select count(*) as n from ${sql(tabela)}`)[0]!.n)).toBe(antes)
  })
})

describe('11. a base própria de perguntas', () => {
  it('só conta a aprovação cujo hash é o do texto que está lá', async () => {
    const c = await cenario()
    const p = { id: 'x', pergunta: 'Qual o horário?', resposta: 'Das 8h às 18h.', palavras: [] }
    const tem = async (aprovada: unknown, o: object = {}) => {
      await sql`delete from memoria_setor where escritorio_id = ${c.esc} and chave = 'faq'`
      await sql`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${sql.json([{ ...p, ...o, aprovada }] as never)}, 1)`
      return comEscritorio(m.sql, c.esc, (tx) => temBasePropria(tx))
    }
    const em = '2026-11-15T12:00:00.000Z'
    expect(await tem({ por: 'u-gestora', nome: 'Gestora', em, hash: hashDaResposta(p) })).toBe(true)
    expect(await tem({ por: 'u-gestora', nome: 'Gestora', em })).toBe(false)
    expect(await tem({ por: 'u-gestora', nome: 'Gestora', em, hash: 'qualquer' })).toBe(false)
    expect(await tem({ por: 'u-gestora', nome: 'Gestora', em, hash: hashDaResposta(p) }, { resposta: 'Das 8h às 20h.' })).toBe(false)
    expect(await tem(null)).toBe(false)
  })
})
