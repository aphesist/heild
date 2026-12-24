import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { quemPodeAprovar } from '@heild/dominio'
import { exemplosAprovados } from '../../integrantes/src/base-perguntas.ts'
import { BASE_PADRAO } from '../../integrantes/src/setores/atendimento.ts'
import { pessoa } from '../../integrantes/testes/ambiente.ts'
import { chegouPeloApp } from '../src/chegada.ts'
import { drenarCanal, processarSaidas } from '../src/saida.ts'
import { comPais, conferirTexto, problemaDeLink, soMudaONono } from '../src/texto.ts'
import { arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, esperar, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'

/** A segunda parte da entrega: a entrada única, de quem é cada conversa e mensagem, o interesse em serviço e o cartão que segue a conversa. Cada teste cai se a correção for retirada. */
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
async function conversa(c: C, clientes = ['c-1']) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(m, c.sessao, { de, texto: 'oi' })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
const lerCv = async (id: string) => (await sql`select * from conversa where id = ${id}`)[0] as any
const integrante = async (c: C, nome: string, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), nome, e)) as any
const cartao = async (id: string) => (await sql`select * from cartao_aprovacao where id = ${id}`)[0] as any
const avisos = async (c: C) => (await sql`select titulo, corpo, destinatario_ids, cliente_id, setor_id from notificacao where escritorio_id = ${c.esc} order by criado_em, id`) as unknown as { titulo: string; corpo: string | null; destinatario_ids: string[] }[]
const registra = async (c: C, quem: 'integrante' | string, nome: string, ref: string, campos?: Record<string, unknown>) => {
  const ctx = quem === 'integrante' ? await comoIntegrante(m, c.esc) : await pessoa(m.sql, c.esc, quem, 'tela')
  await comEscritorio(m.sql, c.esc, (tx) => m.d.eventos.gravar(tx, ctx, { nome, ferramenta: nome, nivel: 'executar', resultado: 'ok', texto: 'Cadastro', setor: 'gestao_atendimento', resultado_ref: ref, argumentos_resumo: campos }))
}

describe('a mensagem do cliente que chega pelo app', () => {
  /** O executor grava a mensagem e chama a entrada na mesma transação; o caminho inteiro está em `servidor/test/crm.test.ts`. */
  async function chega(c: C, o: { status: string; responsavel_id?: string | null; cliente_id?: string; nasce?: boolean; corpo?: string }) {
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Marina Souza', 'cliente') returning id`
    const id = randomUUID()
    await sql`insert into conversa (escritorio_id, id, pessoa_id, cliente_id, setor_id, status, responsavel_id, resolvida_em, canal_resposta_atual, ultima_mensagem_em) values (${c.esc}, ${id}, ${p!.id}, ${o.cliente_id ?? 'c-1'}, 'gestao_atendimento', ${o.status}, ${o.responsavel_id ?? null}, ${o.status === 'resolvida' ? new Date() : null}, 'chat_app', '2020-01-01')`
    const r = await comEscritorio(m.sql, c.esc, async (tx) => {
      const [x] = await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo) values (${c.esc}, ${id}, 'entrada', 'chat_app', 'pessoa', ${p!.id}, ${o.corpo ?? 'Preciso da guia.'}) returning id`
      return chegouPeloApp(tx, { conversa_id: id, mensagem_ids: [String(x!.id)], antes: o.nasce ? null : { status: o.status } })
    })
    return { id, r }
  }
  /** Mais mensagens na mesma conversa, num pedido só. */
  const outra = (c: C, id: string, status: string, quantas: number, nao_lidas?: number) => comEscritorio(m.sql, c.esc, async (tx) => {
    const ids: string[] = []
    for (let n = 0; n < quantas; n++) ids.push(String((await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, autor_id, corpo) select escritorio_id, id, 'entrada', 'chat_app', 'pessoa', pessoa_id, 'Mais uma.' from conversa where id = ${id} returning id`)[0]!.id))
    return { ids, r: await chegouPeloApp(tx, { conversa_id: id, mensagem_ids: ids, antes: { status, ...(nao_lidas === undefined ? {} : { nao_lidas }) } }) }
  })
  it('o servidor grava a prévia e a hora, e avisa quem atende', async () => {
    const c = await cenario()
    const { id } = await chega(c, { status: 'em_atendimento', responsavel_id: 'u-ana' })
    const cv = await lerCv(id)
    expect(cv.extras.tela.previa).toBe('Marina: Preciso da guia.')
    expect(Date.now() - new Date(cv.ultima_mensagem_em).getTime()).toBeLessThan(60_000)
    expect(await avisos(c)).toMatchObject([{ titulo: 'Mensagem nova na conversa', corpo: 'Preciso da guia.', destinatario_ids: ['u-ana'] }])
  })
  it('na conversa encerrada, reabre e avisa que o cliente voltou a escrever', async () => {
    const c = await cenario()
    const { id, r } = await chega(c, { status: 'resolvida', responsavel_id: 'u-ana' })
    expect(r!.reaberta).toBe(true)
    expect((await lerCv(id)).status).toBe('em_atendimento')
    expect(await avisos(c)).toMatchObject([{ titulo: 'O cliente voltou a escrever numa conversa encerrada', destinatario_ids: ['u-ana'] }])
  })
  it('sem responsável, ou na conversa que nasce com a mensagem, avisa quem gere o setor; do cliente arquivado também', async () => {
    const c = await cenario()
    const gere = expect.arrayContaining(['u-gestora', 'u-admin'])
    await chega(c, { status: 'nova', nasce: true })
    await chega(c, { status: 'aguardando_cliente' })
    await sql`update cliente set arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-2'`
    await chega(c, { status: 'nova', cliente_id: 'c-2', corpo: '' })
    expect(await avisos(c)).toMatchObject([
      { titulo: 'Conversa nova pelo app', destinatario_ids: gere },
      { titulo: 'Mensagem nova na conversa', destinatario_ids: gere },
      { titulo: 'Mensagem de cliente arquivado', corpo: 'Mandou uma mensagem.', destinatario_ids: gere },
    ])
  })
  it('conta as não lidas em cima do que havia; a que nasce começa do zero', async () => {
    const c = await cenario()
    const { id } = await chega(c, { status: 'em_atendimento', responsavel_id: 'u-ana' })
    expect((await lerCv(id)).extras.tela.naoLidas).toBe(1)
    await outra(c, id, 'em_atendimento', 2)
    expect((await lerCv(id)).extras.tela.naoLidas).toBe(3)
    // O pedido já somou por conta própria: vale o que havia antes dele, mais as que chegaram.
    await outra(c, id, 'em_atendimento', 1, 2)
    expect((await lerCv(id)).extras.tela.naoLidas).toBe(3)
    await sql`update conversa set extras = jsonb_set(extras, '{tela,naoLidas}', '0') where id = ${id}`
    await outra(c, id, 'em_atendimento', 1)
    expect((await lerCv(id)).extras.tela.naoLidas).toBe(1)
  })
  it('na conversa transferida, a mensagem vai para a que continua dela, com o aviso a quem atende agora', async () => {
    const c = await cenario()
    const { id } = await chega(c, { status: 'em_atendimento', responsavel_id: 'u-ana' })
    const um = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [id], setor: 'dp' })).transferidas[0].conversa_id
    const dois = (await ok(m, c.esc, 'u-admin', 'conversa.transferir', { conversa_ids: [um], setor: 'fiscal', usuario_id: 'u-fiscal' })).transferidas[0].conversa_id
    await sql`delete from notificacao where escritorio_id = ${c.esc}`
    // O pedido ainda tenta reabrir a antiga, como a tela fazia.
    await sql`update conversa set status = 'nova' where id = ${id}`
    const { r, ids } = await outra(c, id, 'resolvida', 2)
    expect((await sql`select distinct conversa_id from mensagem where id = any(${ids})`).map((x) => x.conversa_id)).toEqual([dois])
    expect(await Promise.all([id, um, dois].map(async (x) => { const v = await lerCv(x); return [v.setor_id, v.status, v.motivo_resolucao] }))).toEqual([['gestao_atendimento', 'resolvida', 'transferida'], ['dp', 'resolvida', 'transferida'], ['fiscal', expect.stringMatching(/^(nova|em_atendimento)$/), null]])
    // O histórico da que continua segue inteiro, para quem a atende.
    expect((await ok(m, c.esc, 'u-fiscal', 'conversa.obter', { conversa_id: dois })).conversas).toEqual([dois, um, id])
    expect(r).toMatchObject({ reaberta: false, conversa: { id: dois }, conversas: [{ id }, { id: dois }], mensagens: [{ conversa_id: dois }, { conversa_id: dois }] })
    expect((await lerCv(dois)).extras.tela).toMatchObject({ previa: 'Marina: Mais uma.', naoLidas: 2 })
    expect(await avisos(c)).toMatchObject([{ titulo: 'Mensagem nova na conversa', destinatario_ids: ['u-fiscal'], setor_id: 'fiscal' }])
    // A que continua também foi encerrada: é ela que reabre, no setor dela.
    await ok(m, c.esc, 'u-admin', 'conversa.resolver', { conversa_id: dois })
    expect((await outra(c, id, 'resolvida', 1)).r).toMatchObject({ reaberta: true, conversa: { id: dois, setor_id: 'fiscal' } })
    expect((await lerCv(id)).status).toBe('resolvida')
  })
  it('a arquivada volta a aparecer; com o responsável fora do escritório, o aviso vai a quem gere o setor', async () => {
    const c = await cenario()
    const { id } = await chega(c, { status: 'em_atendimento', responsavel_id: 'u-ana' })
    await sql`update conversa set arquivado_em = now() where id = ${id}`
    await sql`update usuario set situacao = 'desativado' where escritorio_id = ${c.esc} and id = 'u-ana'`
    expect((await outra(c, id, 'em_atendimento', 1)).r!.reaberta).toBe(true)
    expect(await lerCv(id)).toMatchObject({ arquivado_em: null, status: 'nova', responsavel_id: null })
    expect((await avisos(c)).at(-1)).toMatchObject({ titulo: 'O cliente voltou a escrever numa conversa encerrada', destinatario_ids: expect.arrayContaining(['u-gestora', 'u-admin']) })
  })
  it('a prévia não guarda o que a tela não mostraria', async () => {
    const c = await cenario()
    const { id } = await chega(c, { status: 'nova', corpo: `Bom\u202E dia\n\n${'a'.repeat(400)}` })
    const { previa } = (await lerCv(id)).extras.tela
    expect(previa.length).toBeLessThanOrEqual(200)
    expect(previa).toMatch(/^Marina: Bom dia a+/)
  })
})

describe('de quem é a conversa e cada mensagem', () => {
  it('a conversa leva o nome da pessoa, que acompanha o cadastro; quem grava a linha não o escolhe', async () => {
    const c = await cenario()
    const v = await conversa(c)
    expect((await lerCv(v.cv.id)).pessoa_nome).toBe('Marina Souza')
    await sql`update conversa set pessoa_nome = 'Outra Pessoa' where id = ${v.cv.id}`
    expect((await lerCv(v.cv.id)).pessoa_nome).toBe('Marina Souza')
    await sql`update pessoa set nome = 'Marina Lima' where id = ${v.pessoa_id}`
    expect((await lerCv(v.cv.id)).pessoa_nome).toBe('Marina Lima')
  })
  it('cada mensagem leva quem falou, no dia em que falou, e não muda depois', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    const nomes = async () => (await mensagensDe(sql, c.esc, v.cv.id)).map((x) => [x.direcao, x.autor_nome])
    const [u] = await sql`select nome from usuario where escritorio_id = ${c.esc} and id = 'u-ana'`
    const eram = await nomes()
    expect(eram).toEqual([['entrada', 'Marina Souza'], ['saida', expect.stringContaining(String(u!.nome).split(' ')[0]!)]])
    await sql`update pessoa set nome = 'Marina Lima' where id = ${v.pessoa_id}`
    await sql`update mensagem set autor_nome = 'Outra Pessoa' where conversa_id = ${v.cv.id}`
    expect(await nomes()).toEqual(eram)
  })
  it('a que chega guarda o cliente que a conversa tinha naquela hora', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const w = await conversa(c, ['c-1', 'c-2'])
    // As duas podem chegar no mesmo segundo, que é o que o canal diz: a ordem entre elas não importa aqui.
    const de = async (x: typeof v) => (await mensagensDe(sql, c.esc, x.cv.id)).filter((y) => y.direcao === 'entrada').map((y) => [y.extras.cliente_id, y.extras.cliente_certo]).sort()
    expect(await de(v)).toEqual([['c-1', true]])
    // De dois clientes, a conversa ainda não é de nenhum: nulo, e não ausente.
    expect(await de(w)).toEqual([[null, false]])
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.cv.id, cliente_id: 'c-2' })
    await escreve(m, c.sessao, { de: v.de, texto: 'e agora' })
    expect(await de(v)).toEqual([['c-1', true], ['c-2', true]])
  })
})

describe('a conversa religada', () => {
  it('trocar o cliente a marca na mesma gravação, por qualquer caminho, e nada a desmarca', async () => {
    const c = await cenario()
    const v = await conversa(c)
    expect((await lerCv(v.cv.id)).religada).toBe(false)
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: v.cv.id, cliente_id: 'c-2' })
    expect(await lerCv(v.cv.id)).toMatchObject({ cliente_id: 'c-2', religada: true })
    await sql`update conversa set religada = false where id = ${v.cv.id}`
    expect((await lerCv(v.cv.id)).religada).toBe(true)
    await sql`update conversa set cliente_id = 'c-1' where id = ${v.cv.id}`
    expect((await lerCv(v.cv.id)).religada).toBe(true)
    // Tirar o cliente também é trocar; ligar a que não tinha nenhum, não.
    const w = await conversa(c)
    await sql`update conversa set cliente_id = null where id = ${w.cv.id}`
    expect((await lerCv(w.cv.id)).religada).toBe(true)
    const x = await conversa(c, ['c-1', 'c-2'])
    expect((await lerCv(x.cv.id)).cliente_id).toBeNull()
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: x.cv.id, cliente_id: 'c-1' })
    expect((await lerCv(x.cv.id)).religada).toBe(false)
  })
  it('fundir dois cadastros da mesma empresa leva a conversa e não a religa', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await sql`update cliente set fundido_em = 'c-2', arquivado_em = now() where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await lerCv(v.cv.id)).toMatchObject({ cliente_id: 'c-2', religada: false })
  })
  it('a migração reconhece as que foram religadas antes dela, pelo registro de eventos e pelas mensagens', async () => {
    const c = await cenario()
    const [pelo_evento, pela_saida, fundida, primeira] = [await conversa(c), await conversa(c), await conversa(c), await conversa(c)]
    await registra(c, 'u-gestora', 'conversa.ligar_cliente', pelo_evento.cv.id, { de: 'c-1', para: 'c-2' })
    await registra(c, 'u-gestora', 'conversa.ligar_cliente', primeira.cv.id, { de: null, para: 'c-1' })
    await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime, fundido_em) values (${c.esc}, 'c-3', 'pj', '003', '11444777000161', 'Padaria antiga', 'ativo', '2024-01-01', 'simples', 'c-1')`
    for (const [v, de] of [[pela_saida, 'c-2'], [fundida, 'c-3']] as const) await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`
      await t`insert into mensagem (escritorio_id, id, conversa_id, ordem, direcao, canal, autor_tipo, corpo, extras) values (${c.esc}, ${randomUUID()}, ${v.cv.id}, 9, 'saida', 'whatsapp', 'sistema', 'x', ${t.json({ cliente_id: de })})`
    })
    const migracao = await readFile(new URL('../../../app/supabase/migrations/20261224090000_e6_entrada_unica.sql', import.meta.url), 'utf8')
    const marcar = migracao.match(/with recursive religadas as[\s\S]*?;/)![0]
    await sql.unsafe(marcar)
    const ids = [pelo_evento, pela_saida, fundida, primeira].map((v) => v.cv.id)
    // O gatilho, que não existia na hora, guarda o valor de antes: aqui se lê o que a consulta acharia.
    const acha = await sql.unsafe(marcar.replace(/update public\.conversa c set religada = true from religadas r where[\s\S]*$/, 'select id from religadas'))
    expect(ids.map((id) => acha.some((x) => x.id === id))).toEqual([true, true, false, false])
  })
})

describe('o interesse em serviço extra', () => {
  const doApp = (c: C, cliente_id: string | null, nome: string, e: Record<string, unknown> = {}, quem: object = {}) =>
    m.registro.chamar({ escritorio_id: c.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', nome: 'Marina Souza', cliente_id, pessoa_id: 'p-1', ...quem } } as never, `servico_extra.${nome}`, e) as Promise<any>
  it('fica um registro por serviço, com um aviso ao comercial; o app lê que está aberto; não é lead', async () => {
    const c = await cenario()
    const r = await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' })
    expect(r).toMatchObject({ resultado: 'ok', dados: { ja_aberto: false, interesse: { servico_id: 'certidoes', servico: expect.any(String) } } })
    const juntos = await Promise.all([1, 2, 3].map(() => doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' })))
    for (const x of juntos) expect(x.dados).toMatchObject({ ja_aberto: true, interesse: { id: r.dados.interesse.id } })
    expect(await avisos(c)).toEqual([expect.objectContaining({ titulo: `Padaria Exemplo Ltda quer ${r.dados.interesse.servico}`.replace('Padaria Exemplo Ltda', (await sql`select nome from cliente where escritorio_id = ${c.esc} and id = 'c-1'`)[0]!.nome), setor_id: 'gestao_atendimento', cliente_id: 'c-1', destinatario_ids: expect.arrayContaining(['u-gestora', 'u-admin']) })])
    expect((await doApp(c, 'c-1', 'meus_interesses')).dados.interesses).toMatchObject([{ servico_id: 'certidoes' }])
    expect((await doApp(c, 'c-2', 'meus_interesses')).dados.interesses).toEqual([])
    expect(await sql`select 1 from lead where escritorio_id = ${c.esc}`).toHaveLength(0)
  })
  it('cada pessoa do cliente lê só o que ela pediu, e o nome de quem pediu não vai a nenhuma; o sócio lê todos; a equipe continua vendo quem foi', async () => {
    const c = await cenario()
    const [outra, semPessoa, homonima] = [{ pessoa_id: 'p-2', nome: 'Bruno Lima' }, { pessoa_id: undefined, nome: 'Carla Dias' }, { pessoa_id: undefined }]
    await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' })
    await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'nfse' }, outra)
    await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'licitacao' }, semPessoa)
    const lidos = async (quem: object) => (await doApp(c, 'c-1', 'meus_interesses', {}, quem)).dados.interesses as Record<string, unknown>[]
    const servicos = async (quem: object) => (await lidos(quem)).map((i) => i.servico_id)
    expect(await servicos({})).toEqual(['certidoes'])
    expect(await servicos(outra)).toEqual(['nfse'])
    expect(await servicos(semPessoa)).toEqual(['licitacao'])
    expect(await servicos(homonima)).toEqual([])
    expect(await servicos({ papeis: ['financeiro'] })).toEqual(['certidoes'])
    expect(await servicos({ papeis: ['socio'] })).toEqual(['certidoes', 'nfse', 'licitacao'])
    // Pedir o que a colega já pediu diz que está aberto, e não por quem.
    const repetido = await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' }, outra)
    expect(repetido.dados).toMatchObject({ ja_aberto: true, interesse: { servico_id: 'certidoes' } })
    for (const visto of [repetido.dados, await lidos({}), await lidos({ papeis: ['socio'] })]) expect(JSON.stringify(visto)).not.toMatch(/pessoa_nome|Marina|Bruno|Carla/)
    expect((await ok(m, c.esc, 'u-ana', 'servico_extra.interesses')).interesses.map((i: { pessoa_nome: string }) => i.pessoa_nome)).toEqual(['Marina Souza', 'Bruno Lima', 'Carla Dias'])
  })
  it('só entra serviço da lista, sem texto livre, e que esteja disponível para a empresa', async () => {
    const c = await cenario()
    for (const e of [{ servico_id: 'outro' }, { servico_id: 'certidoes', observacao: 'x' }, { servico_id: 'certidoes', cliente_id: 'c-2' }]) expect((await doApp(c, 'c-1', 'registrar_interesse', e).catch(() => ({ resultado: 'erro' }))).resultado, JSON.stringify(e)).toBe('erro')
    await sql`update cliente set extras = ${sql.json({ ficha: { servicos: { nfse: 'ativo', irpf: 'oculto' } } })} where escritorio_id = ${c.esc} and id = 'c-1'`
    expect(await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'nfse' })).toMatchObject({ codigo: 'SERVICO_ATIVO' })
    expect(await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'irpf' })).toMatchObject({ codigo: 'SERVICO_INDISPONIVEL' })
    expect(await sql`select 1 from interesse_servico where escritorio_id = ${c.esc}`).toHaveLength(0)
  })
  it('pedir é do cliente; ver todos e encerrar, da equipe do setor; encerrado, pode pedir de novo', async () => {
    const c = await cenario()
    const { interesse } = (await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' })).dados
    for (const nome of ['registrar_interesse', 'meus_interesses']) expect((await chamar(m, c.esc, 'u-admin', `servico_extra.${nome}`, nome === 'registrar_interesse' ? { servico_id: 'nfse' } : {})).resultado, nome).toBe('negado')
    expect((await doApp(c, null, 'registrar_interesse', { servico_id: 'nfse' })).resultado).toBe('negado')
    const encerrar = { interesse_id: interesse.id, desfecho: 'sem_interesse' }
    for (const [nome, e] of [['interesses', {}], ['encerrar_interesse', encerrar]] as const) {
      expect((await doApp(c, 'c-1', nome, e)).resultado, nome).toBe('negado')
      expect((await chamar(m, c.esc, 'u-fiscal', `servico_extra.${nome}`, e)).resultado, nome).toBe('negado')
    }
    expect((await ok(m, c.esc, 'u-ana', 'servico_extra.interesses')).interesses).toMatchObject([{ id: interesse.id, cliente_id: 'c-1' }])
    await ok(m, c.esc, 'u-ana', 'servico_extra.encerrar_interesse', encerrar)
    expect(await chamar(m, c.esc, 'u-ana', 'servico_extra.encerrar_interesse', encerrar)).toMatchObject({ codigo: 'JA_ENCERRADO' })
    expect((await doApp(c, 'c-1', 'meus_interesses')).dados.interesses).toEqual([])
    expect((await doApp(c, 'c-1', 'registrar_interesse', { servico_id: 'certidoes' })).dados.ja_aberto).toBe(false)
  })
})

describe('o cartão segue a conversa', () => {
  const pedir = async (c: C, conversa_id: string) => cartao((await integrante(c, 'conversa.responder', { conversa_id, texto: 'Bom dia.' })).cartao_id)
  it('mudou de setor com o cartão esperando: quem atende o novo setor o vê e decide; quem atendia o antigo, não', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const k = await pedir(c, v.cv.id)
    expect(k).toMatchObject({ setor_agora: null, decide_agora: null })
    await sql`update vinculo_setor set modo = 'gestao' where escritorio_id = ${c.esc} and usuario_id = 'u-fiscal'`
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-gestora' and setor_id = 'fiscal'`
    await sql`update conversa set setor_id = 'fiscal' where id = ${v.cv.id}`
    const agora = await cartao(k.id)
    expect(agora).toMatchObject({ setor_agora: 'fiscal', pode_aprovar: k.pode_aprovar, argumentos: k.argumentos })
    expect(quemPodeAprovar(agora)).toContain('u-fiscal')
    expect(quemPodeAprovar(agora)).not.toContain('u-gestora')
    // Recusar também é decidir.
    for (const decisao of ['aprovar', 'recusar']) await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao }), decisao).rejects.toThrow('não é para você decidir')
    expect((await decidir(m, c.esc, 'u-fiscal', { cartao_id: k.id, decisao: 'recusar' }) as any).resultado).toBe('ok')
    expect((await cartao(k.id)).status).not.toBe('pendente')
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
  })
  it('a lista de agora segue quem atende, e a conversa que volta devolve a do pedido', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const k = await pedir(c, v.cv.id)
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-gestora' and setor_id = 'fiscal'`
    await sql`update conversa set setor_id = 'fiscal', responsavel_id = 'u-fiscal' where id = ${v.cv.id}`
    expect((await cartao(k.id)).decide_agora).toContain('u-fiscal')
    expect((await cartao(k.id)).decide_agora).not.toContain('u-gestora')
    await sql`update conversa set setor_id = 'gestao_atendimento', responsavel_id = null where id = ${v.cv.id}`
    expect(await cartao(k.id)).toMatchObject({ setor_agora: null, decide_agora: null })
  })
  it('a coluna escrita por fora não abre o cartão a ninguém: a conta é refeita ao decidir', async () => {
    const c = await cenario()
    const k = await pedir(c, (await conversa(c)).cv.id)
    await sql`update cartao_aprovacao set setor_agora = 'fiscal', decide_agora = '{u-fiscal}' where id = ${k.id}`
    for (const decisao of ['aprovar', 'recusar']) await expect(decidir(m, c.esc, 'u-fiscal', { cartao_id: k.id, decisao }), decisao).rejects.toThrow('não é para você decidir')
  })
  it('quem deixou de atender o setor também não recusa', async () => {
    const c = await cenario()
    const k = await pedir(c, (await conversa(c)).cv.id)
    await sql`update vinculo_setor set arquivado_em = now() where escritorio_id = ${c.esc} and usuario_id = 'u-gestora'`
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: k.id, decisao: 'recusar' })).rejects.toThrow('não é para você decidir')
    expect((await cartao(k.id)).status).toBe('pendente')
  })
  it('o aviso que apareceu depois do pedido vem escrito na recusa, com quem escreveu o nome', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const k = await pedir(c, v.cv.id)
    await registra(c, 'integrante', 'pessoa.atualizar', v.pessoa_id, { nome: { de: 'x', para: 'Marina Souza' } })
    await expect(decidir(m, c.esc, k.pode_aprovar[0], { cartao_id: k.id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'DESTINO_MUDOU', message: expect.stringMatching(/Agora é .*NOME escrito por /) })
  })
})

describe('o endereço e o texto que a pessoa lê', () => {
  it('o número do cadastro sem o país é mostrado, e discado, com o 55', async () => {
    const c = await cenario()
    const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${c.esc}, 'Marina Souza', 'cliente') returning id`
    await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${c.esc}, ${p!.id}, 'c-1')`
    const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, ativa) values (${c.esc}, ${p!.id}, 'telefone', '41 99277-4581', true) returning id`
    const modelo = (await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Aviso', textos: ['Temos uma novidade sua.'] })).modelo_id
    const r = await integrante(c, 'mensagem.enviar_modelo', { identidade_id: i!.id, modelo_id: modelo })
    const k = await cartao(r.cartao_id)
    expect(k.resumo_humano).toContain('+5541992774581')
    expect(await decidir(m, c.esc, k.pode_aprovar[0], { cartao_id: k.id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    const pedidos: { telefone: string | null; chat_id: string | null }[] = []
    const waha = m.d.adaptadores.get('whatsapp_web')!
    const enviar = waha.enviar.bind(waha)
    waha.enviar = (x, s) => { pedidos.push(s as never); return enviar(x, s) }
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
    await drenar(m, c.esc, c.id).finally(() => { waha.enviar = enviar })
    expect(pedidos).toHaveLength(1)
    expect(JSON.stringify(pedidos)).toMatch(/5541992774581|554192774581/)
    expect(JSON.stringify(pedidos)).not.toMatch(/"\+?41992774581/)
  })
  it('o país: só entra em número brasileiro local, e o "+" do cadastro manda', () => {
    expect(['41 99277-4581', '(41) 3322-4455', '5541992774581', '+45 20 12 34 56', '+1 415 555 1234', '554192774581@c.us'].map(comPais)).toEqual(['5541992774581', '554133224455', '5541992774581', '4520123456', '14155551234', '554192774581'])
  })
  it('do endereço lido, só o nono dígito pode mudar, com o +55 e em celular', () => {
    expect(soMudaONono('+554192774581', '+5541992774581')).toBe(true)
    for (const [a, b] of [['+41992774581', '+5541992774581'], ['+4192774581', '+5541992774581'], ['+554133224455', '+5541933224455'], ['+5541992774581', '+5541992774581'], ['5541992774581', '+554192774581'], ['+554192774580', '+5541992774581']] as const) expect(soMudaONono(a, b), `${a} ${b}`).toBe(false)
  })
  it.each([['largura zero', '\u200B'], ['junção de palavra', '\u2060'], ['marca de ordem', '\uFEFF'], ['da esquerda', '\u200E'], ['da direita', '\u200F'], ['árabe', '\u061C']])('o corpo com a marca invisível "%s" é recusado', (_n, x) => {
    expect(() => conferirTexto(`Bom${x} dia.`)).toThrow()
  })
  it('a trava de link vê o endereço partido por um caractere que não aparece', () => {
    for (const x of ['\u200B', '\u200D', '\u00AD', '\uFE0F']) expect(problemaDeLink(`veja ht${x}tps://bit.ly/x`), JSON.stringify(x)).toMatch(/encurtado/i)
  })
  it('emoji composto e letra que precisa da junção continuam valendo', () => {
    for (const x of ['👩\u200D💻 Bom dia.', 'می\u200Cخواهم falar.']) expect(() => conferirTexto(x)).not.toThrow()
  })
})

describe('o anexo que não se separa de outro', () => {
  it('igual em nome, tipo, competência e tamanho, o cartão mostra a data e a hora do registro; sozinho, não', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const a = await arquivo(m, sql, c, Buffer.from('guia de um'))
    const pedir = async () => JSON.parse((await cartao((await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Segue.', documento_ids: [a] })).cartao_id)).argumentos.para.texto.anexos)[0].sobre as string
    expect(await pedir()).not.toContain('registrado em')
    const b = await arquivo(m, sql, c, Buffer.from('guia do ou'))
    await sql`update documento b set nome_arquivo = a.nome_arquivo, tipo = a.tipo, competencia = a.competencia, tamanho_bytes = a.tamanho_bytes, cliente_id = a.cliente_id from documento a where a.id = ${a} and b.id = ${b}`
    await sql`update documento set criado_em = '2026-12-01T15:04:05Z' where id = ${a}`
    expect(await pedir()).toContain('registrado em 01/12/2026 às 12:04:05')
  })
})

describe('a pergunta frequente aprovada antes do hash', () => {
  const semHash = () => exemplosAprovados(BASE_PADRAO).map((p, n) => ({ ...p, aprovada: n < 2 ? { por: p.aprovada.por, nome: p.aprovada.nome, em: p.aprovada.em } : p.aprovada, variantes: n === 0 ? [{ texto: 'outra redação dela', aprovada: { por: 'u-gestora', nome: 'Gestora', em: '2026-11-15T12:00:00.000Z' } }] : [] }))
  const naBase = (c: C, valor: unknown) => comEscritorio(sql, c.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${c.esc}, 'gestao_atendimento', 'faq', ${tx.json(valor as never)}, 1)`)
  it('quem gere o setor é avisado uma vez pela migração, com a contagem e o porquê; base sem nenhuma, não', async () => {
    const [c, nova] = [await cenario(), await cenario()]
    await naBase(c, semHash())
    await naBase(nova, exemplosAprovados(BASE_PADRAO))
    const migracao = await readFile(new URL('../../../app/supabase/migrations/20261224090000_e6_entrada_unica.sql', import.meta.url), 'utf8')
    await sql.unsafe(migracao.match(/insert into public\.notificacao [\s\S]*?;/)![0])
    expect(await avisos(nova)).toEqual([])
    const l = await avisos(c)
    expect(l).toEqual([expect.objectContaining({ titulo: '2 perguntas frequentes voltaram a rascunho', corpo: expect.stringMatching(/texto exato.*1 redação aprovada também voltou.*uma pessoa responde/), setor_id: 'gestao_atendimento' })])
    expect(l[0]!.destinatario_ids.toSorted()).toEqual(['u-admin', 'u-gestora'])
  })
  it('em rascunho, quem perguntava aquilo não recebe nada sozinho: a pergunta vira cartão para uma pessoa', async () => {
    const c = await cenario()
    await sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: { resposta_factual: 'automatico' }, envio_pilotos: ['c-1'] })} where id = ${c.esc}`
    await naBase(c, semHash())
    const v = await conversa(c)
    const doc = await arquivo(m, sql, c)
    await sql`update documento set tipo = 'mensagem', mensagem_id = (select id from mensagem where conversa_id = ${v.cv.id} limit 1), metadados = ${sql.json({ texto_extraido: BASE_PADRAO[0]!.pergunta })} where id = ${doc}`
    const { execucao_id } = await m.motor.iniciar(await pessoa(sql, c.esc, 'u-ana'), 'GES-FAQ-RESPONDER', { cliente_id: 'c-1', documento_id: doc })
    const ex = await esperar(async () => (await sql`select * from execucao where id = ${execucao_id}`)[0]!, (e) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado as string))
    expect([ex.estado, await cartao(String(ex.cartao_id))]).toEqual(['aguardando_cartao', expect.objectContaining({ tipo: 'nao_consegui', status: 'pendente', pode_aprovar: ['u-ana'], resumo_humano: expect.stringContaining('uma pessoa responde') })])
    expect(await entregasDe(sql, c.esc)).toEqual([])
  })
})

/** O CI do #68 recusou uma mensagem por falta de selo e não mandou outra: as duas coisas vinham do ambiente de teste. Aqui fica o que vale no produto. */
describe('a decisão válida sempre confere, e o que não saiu nesta volta sai na próxima', () => {
  it('aprovadas ou corrigidas enquanto o worker gira sem parar, todas saem: a mensagem nunca aparece antes do selo', async () => {
    const c = await cenario()
    let parar = false
    const giro = [1, 2, 3].map(async () => { while (!parar) await processarSaidas(m.d) })
    const conversas = [await conversa(c), await conversa(c), await conversa(c)]
    try {
      for (let n = 0; n < 5; n++) {
        await Promise.all(conversas.map(async (v, i) => {
          const r = await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: `Bom dia ${n}.` })
          const k = await cartao(r.cartao_id)
          await decidir(m, c.esc, k.pode_aprovar[0], { cartao_id: k.id, ...(i ? { decisao: 'aprovar' } : { decisao: 'editar', argumentos_editados: { texto: `Boa tarde ${n}.` } }) })
        }))
      }
      const l = await esperar(() => entregasDe(sql, c.esc), (x) => x.length === 15 && x.every((e) => e.estado !== 'na_fila' && e.estado !== 'enviando'), 20_000)
      expect(l.map((x) => [x.estado, x.erro_codigo])).toEqual(l.map(() => ['enviada', null]))
    } finally { parar = true; await Promise.all(giro) }
  })
  it('a volta que encontra a mensagem presa por outra gravação a deixa na fila, e a seguinte a envia', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await sql.begin(async (t) => {
      await t`select 1 from entrega_mensagem where escritorio_id = ${c.esc} for update`
      expect(await drenarCanal(m.d, c.esc, c.id)).toBe(0)
    })
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ estado: 'na_fila', erro_codigo: null }])
    expect(await drenarCanal(m.d, c.esc, c.id)).toBe(1)
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ estado: 'enviada' }])
  })
  it('no ambiente de teste, com a saída parada, o worker não toca na fila; e quem fecha leva a sua', async () => {
    const c = await cenario()
    const v = await conversa(c)
    await ok(m, c.esc, 'u-gestora', 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    const w = await montar({ workers: true, saida_parada: true })
    await new Promise((r) => setTimeout(r, 400))
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ estado: 'na_fila', tentativas: 0 }])
    await w.fechar()
    expect(await entregasDe(sql, c.esc)).toMatchObject([{ erro_codigo: 'FIM_DO_TESTE' }])
  })
  it('o registro da recusa diz por que a decisão não conferiu', async () => {
    const c = await cenario()
    const v = await conversa(c)
    const r = await integrante(c, 'conversa.responder', { conversa_id: v.cv.id, texto: 'Bom dia.' })
    const k = await cartao(r.cartao_id)
    await decidir(m, c.esc, k.pode_aprovar[0], { cartao_id: k.id, decisao: 'aprovar' })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    const linhas: string[] = []
    const erro = vi.spyOn(console, 'error').mockImplementation((x: string) => void linhas.push(x))
    try { await drenarCanal({ ...m.d, chaves_do_selo: [generateKeyPairSync('ed25519').publicKey] }, c.esc, c.id) } finally { erro.mockRestore() }
    expect(linhas.map((x) => JSON.parse(x))).toEqual([expect.objectContaining({ codigo: 'CARTAO_SEM_SELO', motivo: 'assinatura_nao_confere', cartao_id: k.id })])
  })
})
