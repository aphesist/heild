import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { APROVACAO_A_CONFERIR, APROVACAO_INCERTA_A_CONFERIR, type ContextoExec, type Envelope } from '@heild/processos'
import { comA1, esperar, montar, notas, rodar, semearNotas, type Ambiente, type Semente } from './ambiente.ts'
import { FORNECEDOR, procEventoNFe, procNFe } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

/** O roteiro da chave do selo que vazou (BE-E4A.md), passo a passo, para a manifestação que pode ter saído. */
const [velha, nova] = [generateKeyPairSync('ed25519'), generateKeyPairSync('ed25519')]
const selo = { privada: velha.privateKey, publicas: [velha.publicKey] }
let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }

beforeAll(async () => {
  m = await simulador()
  a = await montar(m, { workers: true, selo })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  a.relogio.adiantado = 0
  Object.assign(selo, { privada: velha.privateKey })
  selo.publicas.splice(0, 9, velha.publicKey)
  s = await semearNotas(a)
})
const vazou = () => {
  Object.assign(selo, { privada: nova.privateKey })
  selo.publicas.splice(0, 9, nova.publicKey)
}

const eConsulta = (p: { caminho: string }) => /nfeconsulta/i.test(p.caminho)
const perguntas = () => m.pedidos('nfe').filter(eConsulta).length
const envios = () => m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento')).length
const dados = async (p: Promise<Envelope>) => {
  const r = await p
  if (r.resultado !== 'ok') throw new Error(JSON.stringify(r))
  return r.dados as any
}
const manifestacao = async () => (await notas(a, s.esc))[0]!.manifestacao as string
const linha = async () => (await a.sql`select * from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' order by criado_em limit 1`)[0]!

const pedir = async (nota_id: string, e: object = {}) => {
  const r = await a.registro.chamar(s.admin, 'notas.manifestar', { cliente_id: s.cliente, nota_id, evento: 'confirmada', ...e })
  const id = (r as unknown as { execucao_id: string }).execucao_id
  const ver = async () => (await a.sql`select estado, erro, cartao_id from execucao where id = ${id}`)[0] as { estado: string; erro: { codigo: string; mensagem: string } | null; cartao_id: string }
  return { id, ver, em: (estado: string) => esperar(async () => (await ver()).estado === estado, 30_000) }
}
const aprovar = async (x: Awaited<ReturnType<typeof pedir>>) => {
  await x.em('aguardando_cartao')
  await a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id, decisao: 'aprovar' })
}
const nota = () => ({ destinatario: s.cnpj, numero: 1, em: `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`, valor: 70_000 })
/** Aprovada com a chave velha, saiu, a resposta se perdeu e a SEFAZ não respondeu às perguntas: parada. `chegou`: ela registrou assim mesmo. */
const parada = async (chegou: boolean) => {
  m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(nota()))
  await comA1(a, s)
  await rodar(a, s.esc)
  await esperar(async () => (await notas(a, s.esc)).length === 1)
  const n = (await notas(a, s.esc))[0]!.id as string
  m.estado.derrubar_evento = chegou
  m.estado.antes = (p) => (eConsulta(p) && envios() ? { status: 503 } : !chegou && p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
  const x = await pedir(n)
  await aprovar(x)
  await esperar(async () => {
    await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
    return (await x.ver()).estado === 'falhou'
  }, 30_000)
  m.estado.derrubar_evento = false
  m.estado.antes = () => null
  expect(await linha()).toMatchObject({ pode_ter_saido: true })
  expect(m.eventos.size).toBe(chegou ? 1 : 0)
  return { n, x }
}
/** A manifestação que está na SEFAZ, com a assinatura de quem a fez. */
const deFora = () => procEventoNFe(nota()).replaceAll('110111', '210200').replaceAll(FORNECEDOR, (d, i, t: string) => (t.slice(i - 6, i) === '<CNPJ>' ? s.cnpj : d)).replace(/^<\?xml[^>]*>/, '')
/** Os avisos à administração de que há um ato no órgão com a aprovação a conferir. */
const aConferir = async () => [...(await a.sql`select id, destinatario_ids, prioridade, corpo from notificacao where escritorio_id = ${s.esc} and id like 'aprovacao-a-conferir:%'`)]
/** Onde se lê que a manifestação foi aprovada, e a marca que cada lugar leva: o cartão, a nota, a linha do envio e a saída da execução. */
const marcas = async (cartao_id: string, execucao_id: string) => {
  const nota_id = (await notas(a, s.esc))[0]!.id as string
  const [lista, uma] = [await dados(a.registro.chamar(s.admin, 'nota.listar_entradas', { cliente_id: s.cliente })), await dados(a.registro.chamar(s.admin, 'nota.obter', { nota_id }))]
  expect(lista.notas[0].aprovacao_a_conferir).toBe(uma.aprovacao_a_conferir)
  return [
    (await a.sql`select aprovacao_a_conferir as m from cartao_aprovacao where id = ${cartao_id}`)[0]!.m,
    uma.aprovacao_a_conferir,
    (await linha()).aprovacao_a_conferir,
    (await a.sql`select saida from execucao where id = ${execucao_id}`)[0]!.saida?.aprovacao_a_conferir,
  ]
}
/** Achado sem o motor no meio: o pedido parado não diz mais que o ato pode sair de novo, e retomar só o termina. */
const jaNoOrgao = async (x: Awaited<ReturnType<typeof pedir>>) => {
  const { erro } = await x.ver()
  expect(erro).toMatchObject({ codigo: 'JA_NO_ORGAO', mensagem: expect.stringMatching(/^O órgão já tem este ato registrado \(\d+\).*Não peça outro.*nada é enviado de novo\.$/) })
  expect(erro!.mensagem).not.toMatch(/sai de novo/)
  const antes = envios()
  await a.motor.retomar(s.admin, x.id)
  await x.em('concluida')
  expect(envios()).toBe(antes)
}
const umAviso = async (cartao_id: string, corpo = /o selo da aprovação não confere com nenhuma chave em uso.*se a aprovação foi legítima/) => {
  const admins = (await a.sql`select id from usuario where escritorio_id = ${s.esc} and papel = 'administrador' and situacao = 'ativo' order by id`).map((u) => u.id as string)
  expect(await aConferir()).toEqual([{ id: `aprovacao-a-conferir:${cartao_id}`, destinatario_ids: admins, prioridade: 'alta', corpo: expect.stringMatching(corpo) }])
}
/** A consulta do documento que lista os atos no órgão aprovados com a chave que saiu. */
const noOrgao = async (troca_anterior: string, troca: string) => {
  const [, sql] = /```sql\n(-- Atos que estão no órgão[\s\S]+?)```/.exec(readFileSync(new URL('../../../docs/backend/entregas/BE-E4A.md', import.meta.url), 'utf8'))!
  return (await a.sql.unsafe(sql!.replaceAll(':troca_anterior', `'${troca_anterior}'::timestamptz`).replaceAll(':troca', `'${troca}'::timestamptz`))).filter((l) => l.escritorio_id === s.esc).map((l) => [l.cartao_id, l.avisado])
}
/** As consultas do documento, como estão escritas lá: o que ainda prende a troca. */
const prendem = async (troca_anterior: string, troca: string) => {
  const [, sql] = /```sql\n(-- Execuções com decisão assinada[\s\S]+?)```/.exec(readFileSync(new URL('../../../docs/backend/entregas/BE-E4A.md', import.meta.url), 'utf8'))!
  const consultas = sql!.split(';').filter((x) => x.trim())
  expect(consultas).toHaveLength(2)
  const [execucoes, mensagens] = await Promise.all(consultas.map((q) => a.sql.unsafe(q.replaceAll(':troca_anterior', `'${troca_anterior}'::timestamptz`).replaceAll(':troca', `'${troca}'::timestamptz`))))
  expect(mensagens!.filter((x) => x.escritorio_id === s.esc)).toEqual([])
  return execucoes!.filter((x) => x.escritorio_id === s.esc).map((x) => x.id as string)
}
const agora = async () => (await a.sql`select clock_timestamp()::text as t`)[0]!.t as string

describe('a chave do selo vazou, e a manifestação pode ter saído', () => {
  it.each([true, false])('retomar pergunta à SEFAZ pela chave, e nunca envia: se chegou (%s), registra; se não, para sem o selo', async (chegou) => {
    const { x } = await parada(chegou)
    const cartao_id = (await linha()).cartao_id as string
    vazou()
    const troca = await agora()
    a.relogio.passar(700)
    const [p, e] = [perguntas(), envios()]
    await a.motor.retomar(s.admin, x.id)
    await x.em(chegou ? 'concluida' : 'falhou')
    if (chegou) await esperar(async () => (await manifestacao()) === 'confirmada')
    else {
      expect((await x.ver()).erro).toMatchObject({ codigo: 'CARTAO_SEM_SELO' })
      expect(await manifestacao()).not.toBe('confirmada')
    }
    expect(perguntas()).toBeGreaterThan(p)
    expect([envios(), m.eventos.size]).toEqual([e, chegou ? 1 : 0])
    // Registrada, ela não aparece como uma aprovada comum, e a administração recebe um aviso só, do conector ou do motor.
    if (chegou) {
      await umAviso(cartao_id)
      const textos = (await a.sql`select texto from evento where execucao_id = ${x.id}`).map((l) => l.texto as string)
      expect(textos).toEqual(expect.arrayContaining([expect.stringMatching(/^notas\.manifestar: registrado por consulta ao órgão; o selo da aprovação não confere/), expect.stringMatching(/ concluído; o selo da aprovação não confere/)]))
      expect(textos.filter((t) => /feito com aprovação/.test(t))).toEqual([])
      expect(await marcas(cartao_id, x.id)).toEqual(Array(4).fill(APROVACAO_A_CONFERIR))
    } else {
      expect(await aConferir()).toEqual([])
      expect(await marcas(cartao_id, x.id)).toEqual([null, null, null, undefined])
    }
    expect(await noOrgao('-infinity', troca)).toEqual(chegou ? [[cartao_id, true]] : [])
  }, 90_000)

  it('sem ninguém retomar nem pedir de novo, a captura traz o evento, e a administração é avisada do mesmo jeito', async () => {
    const { x } = await parada(true)
    expect((await x.ver()).erro!.mensagem).toMatch(/pode ter chegado ao órgão/)
    const { cartao_id, saidas } = await linha()
    vazou()
    expect(await aConferir()).toEqual([])
    // O evento que saiu daqui, com a mesma assinatura.
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', deFora().replace(/<DigestValue>[^<]*/, `<DigestValue>${(saidas as { marca: string }[])[0]!.marca}`))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => (await manifestacao()) === 'confirmada')
    await umAviso(cartao_id as string)
    expect(await marcas(cartao_id as string, x.id)).toEqual([...Array(3).fill(APROVACAO_A_CONFERIR), undefined])
    await jaNoOrgao(x)
    expect(await marcas(cartao_id as string, x.id)).toEqual(Array(4).fill(APROVACAO_A_CONFERIR))
    await umAviso(cartao_id as string)
  }, 90_000)

  it('pedir de novo pergunta, e a que tinha chegado aparece na nota', async () => {
    const { n, x } = await parada(true)
    vazou()
    const troca = await agora()
    expect(await prendem('-infinity', troca)).toEqual([x.id])
    a.relogio.passar(700)
    const antes = envios()
    const y = await pedir(n)
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
    await esperar(async () => (await manifestacao()) === 'confirmada')
    expect([envios(), m.eventos.size]).toEqual([antes, 1])
    // A parada antiga não sai mais, e não prende a troca seguinte: a chave dela já saiu.
    expect(await prendem(troca, await agora())).toEqual([])
    const { cartao_id } = await linha()
    await umAviso(cartao_id as string)
    expect(await noOrgao('-infinity', troca)).toEqual([[cartao_id, true]])
    await jaNoOrgao(x)
    expect(await marcas(cartao_id as string, x.id)).toEqual(Array(4).fill(APROVACAO_A_CONFERIR))
  }, 90_000)

  it('retomar logo depois de a SEFAZ responder que não a mostra não repete a pergunta, e não conta como "não chegou"', async () => {
    const { x } = await parada(true)
    vazou()
    m.estado.uf_atrasada = true
    a.relogio.passar(700)
    await a.motor.retomar(s.admin, x.id)
    await x.em('falhou')
    m.estado.uf_atrasada = false
    const antes = [perguntas(), envios()]
    const respondeu = new Date((await linha()).ultima_resposta.em as string)
    // Menos de dez minutos depois: a SEFAZ já a mostraria, e a Heild ainda não pode perguntar.
    a.relogio.passar(60)
    await a.motor.retomar(s.admin, x.id)
    await x.em('falhou')
    const hora = respondeu.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
    expect((await x.ver()).erro).toMatchObject({ codigo: 'CARTAO_SEM_SELO', mensagem: expect.stringMatching(new RegExp(`não tem selo que confira com as chaves em uso.* pode ter chegado ao órgão, mas o órgão não o mostra agora \\(perguntado em .* às ${hora}\\).*Não peça outro`)) })
    expect([perguntas(), envios()]).toEqual(antes)
    expect(await linha()).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    expect((await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc} and execucao_id = ${x.id}`).map((l) => l.estado)).toEqual(['reservado'])
    a.relogio.passar(700)
    await a.motor.retomar(s.admin, x.id)
    await x.em('concluida')
    expect(envios()).toBe(antes[1])
  }, 90_000)

  it('o órgão pediu para esperar: retomar espera sem perguntar, e nada se solta', async () => {
    const { x } = await parada(true)
    vazou()
    a.relogio.passar(700)
    m.estado.antes = (p) => (eConsulta(p) ? { status: 429 } : null)
    await a.motor.retomar(s.admin, x.id)
    await esperar(async () => ((await linha()).ultima_resposta?.codigo as string | undefined) === 'LIMITE_EXTERNO')
    m.estado.antes = () => null
    const antes = [perguntas(), envios()]
    await esperar(async () => {
      await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
      return (await x.ver()).estado === 'falhou'
    }, 30_000)
    expect((await x.ver()).erro).toMatchObject({ mensagem: expect.stringMatching(/pode ter chegado ao órgão, e a Heild ainda não tem a resposta dele\. Não peça outro/), ultimo_erro: { mensagem: 'A SEFAZ pediu para esperar na consulta de NF-e.' } })
    expect([perguntas(), envios()]).toEqual(antes)
    expect(await linha()).toMatchObject({ pode_ter_saido: true })
    expect((await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc} and execucao_id = ${x.id}`).map((l) => l.estado)).toEqual(['reservado'])
    a.relogio.passar(4000)
    await a.motor.retomar(s.admin, x.id)
    await x.em('concluida')
    expect(envios()).toBe(antes[1])
  }, 90_000)

  it('o órgão tem uma e não diz qual: a aprovação que não confere é avisada, mesmo com a do último pedido em ordem', async () => {
    const { n } = await parada(true)
    const { cartao_id: antiga } = await linha()
    vazou()
    const troca = await agora()
    // A consulta da UF ainda não a mostra: a pessoa diz que não saiu, e o pedido novo recebe "duplicado", sem o dono.
    m.estado.uf_atrasada = true
    a.relogio.passar(700)
    await dados(a.registro.chamar(s.admin, 'rotina.reprocessar', { id: `envio:${(await linha()).id as string}`, confirmo_que_nao_saiu: true, motivo: 'conferi no portal' }))
    await esperar(async () => (await linha()).pode_ter_saido === false)
    const z = await pedir(n, { desistir_da_parada: true })
    await aprovar(z)
    await z.em('concluida')
    const l = await linha()
    expect([l.situacao, l.cartao_id === antiga, l.resposta.marca, m.eventos.size]).toEqual(['ok', false, null, 1])
    await umAviso(antiga as string, /sem dizer de qual envio ele é\. Um dos que podem ser saiu com uma aprovação cujo selo não confere/)
    expect(await noOrgao('-infinity', troca)).toEqual([[antiga, true]])
    // O cartão marcado é o que não confere; a nota e a saída dizem que não se sabe com qual saiu.
    expect(await marcas(antiga as string, z.id)).toEqual([APROVACAO_A_CONFERIR, ...Array(3).fill(APROVACAO_INCERTA_A_CONFERIR)])
    expect((await marcas(l.cartao_id as string, z.id))[0]).toBe(null)
  }, 90_000)

  it('a que está lá veio de fora: não há aprovação da Heild a conferir', async () => {
    const { x } = await parada(false)
    vazou()
    const troca = await agora()
    m.registrar((await notas(a, s.esc))[0]!.chave as string, deFora())
    a.relogio.passar(700)
    await a.motor.retomar(s.admin, x.id)
    await esperar(async () => (await manifestacao()) === 'confirmada')
    expect(await linha()).toMatchObject({ situacao: 'ok', resposta: { envio: { cartao_id: null } } })
    expect(await aConferir()).toEqual([])
    await x.em('concluida')
    expect(await marcas((await x.ver()).cartao_id ?? (await linha()).cartao_id, x.id)).toEqual([null, null, null, undefined])
    expect(await noOrgao('-infinity', troca)).toEqual([])
  }, 90_000)

  it('a que não chegou: a pessoa diz que não saiu, desiste da parada, e o cartão novo sai', async () => {
    const { n, x } = await parada(false)
    vazou()
    a.relogio.passar(700)
    const antes = perguntas()
    const y = await pedir(n)
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
    await esperar(async () => perguntas() > antes && (await linha()).situacao === 'em_duvida')
    expect(await manifestacao()).not.toBe('confirmada')

    a.relogio.passar(700)
    const { parados } = await dados(a.registro.chamar(s.admin, 'conector.ver', {}))
    await dados(a.registro.chamar(s.admin, 'rotina.reprocessar', { id: parados[0].id, confirmo_que_nao_saiu: true, motivo: 'conferi no portal' }))
    await esperar(async () => (await linha()).pode_ter_saido === false)
    const saidas = envios()

    const z = await pedir(n, { desistir_da_parada: true })
    await aprovar(z)
    await z.em('concluida')
    expect([envios(), m.eventos.size, await manifestacao(), (await x.ver()).estado]).toEqual([saidas + 1, 1, 'confirmada', 'cancelada'])
  }, 90_000)
})
