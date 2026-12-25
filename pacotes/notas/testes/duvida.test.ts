import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DADO_COMO_NAO_SAIDO, NAO_SAIU, type ContextoExec, type Envelope } from '@heild/processos'
import { cartao } from '../../cofre/testes/ambiente.ts'
import { comA1, esperar, montar, notas, pessoa, rodar, semearNotas, type Ambiente, type Semente } from './ambiente.ts'
import { FORNECEDOR, procEventoNFe, procNFe, resEvento } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

/** A manifestação que saiu e ficou sem resposta: como a dúvida acaba, e de quem é o recibo. */
let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }

beforeAll(async () => {
  m = await simulador()
  a = await montar(m, { workers: true })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  m.estado.derrubar_evento = false
  m.estado.antes = () => null
  a.relogio.adiantado = 0
  s = await semearNotas(a)
})

type Evento = 'confirmada' | 'desconhecida' | 'nao_realizada'
const TEXTO = { velho: 'Mercadoria recusada na entrega', novo: 'Pedido cancelado antes do embarque' }
const DIA = 86_400
const ha = (dias: number) => `${new Date(Date.now() - dias * DIA * 1000).toISOString().slice(0, 11)}10:00:00-03:00`
const chamar = (nome: string, e: object) => a.registro.chamar(s.admin, nome, e)
const dados = async (p: Promise<Envelope>) => {
  const r = await p
  if (r.resultado !== 'ok') throw new Error(JSON.stringify(r))
  return r.dados as any
}
const compra = { get destinatario() { return s.cnpj }, numero: 1, em: ha(2), valor: 70_000 }
const eConsulta = (p: { caminho: string }) => /nfeconsulta/i.test(p.caminho)
const eEnvio = (p: { caminho: string }) => p.caminho.includes('RecepcaoEvento')
const perguntas = () => m.pedidos('nfe').filter(eConsulta).length
const envios = () => m.pedidos('nfe').filter(eEnvio)
const linha = async (evento: Evento = 'confirmada') => (await a.sql`select * from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' and chave like ${`%:${evento}`}`)[0]!
const avisos = async (prefixo: string) => a.sql`select titulo, corpo, prioridade, destinatario_ids from notificacao where escritorio_id = ${s.esc} and id like ${`${prefixo}%`}`
const manifestacao = async () => (await notas(a, s.esc))[0]!.manifestacao as string

const comNota = async () => {
  m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra))
  await comA1(a, s)
  await rodar(a, s.esc)
  await esperar(async () => (await notas(a, s.esc)).length === 1)
  const [n] = await notas(a, s.esc)
  return { id: n!.id as string, chave: n!.chave as string }
}
const aprovado = async (n: { id: string; chave: string }, evento: Evento, justificativa: string | null = null, decidido_por = 'u-admin') => {
  const entrada = { nota_id: n.id, chave: n.chave, evento, justificativa }
  const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada }, decidido_por, pode_aprovar: ['u-admin', decidido_por] })
  return { cartao_id, enviar: () => a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin) }
}
/** Sai, a resposta se perde e a SEFAZ não mostra. `chegou`: ela registrou assim mesmo. */
const emDuvida = async (n: { id: string; chave: string }, o: { chegou: boolean; evento?: Evento; justificativa?: string | null; decidido_por?: string }) => {
  const c = await aprovado(n, o.evento ?? 'confirmada', o.justificativa ?? null, o.decidido_por)
  m.estado.derrubar_evento = o.chegou
  m.estado.antes = (p) => (!o.chegou && eEnvio(p) ? { derrubar: true } : null)
  await expect(c.enviar()).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
  m.estado.derrubar_evento = false
  m.estado.antes = () => null
  expect(await linha(o.evento)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, cartao_id: c.cartao_id })
  return c
}
/** A aprovação deixa de valer: a execução do cartão foi cancelada. O conector e o cofre conferem cada um. */
const naoValeMais = (cartao_id: string) => a.sql`update execucao set estado = 'cancelada' where escritorio_id = ${s.esc} and id = (select execucao_id from cartao_aprovacao where escritorio_id = ${s.esc} and id = ${cartao_id})`
const reprocessar = async (e: object = {}) => dados(chamar('rotina.reprocessar', { id: `envio:${(await linha()).id as string}`, ...e }))
/** Espera a pergunta que foi para a fila terminar. */
const perguntada = async (antes: number, evento?: Evento) => {
  await esperar(async () => perguntas() > antes && !['na_fila', 'em_andamento'].includes((await linha(evento)).situacao as string))
  return linha(evento)
}
const execucao = async (evento: Evento, e: object = {}) => {
  const [n] = await notas(a, s.esc)
  const { execucao_id: id } = (await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n!.id, evento, ...e })) as unknown as { execucao_id: string }
  const ver = async () => (await a.sql`select estado, erro from execucao where id = ${id}`)[0]!
  return { ver, em: (estado: string) => esperar(async () => (await ver()).estado === estado) }
}
/** A mesma nota, manifestada pelo cliente em outro programa. */
const deFora = (tipo: string, em: string) =>
  procEventoNFe(compra, em).replaceAll('110111', tipo).replaceAll(FORNECEDOR, (d, i, t: string) => (t.slice(i - 6, i) === '<CNPJ>' ? s.cnpj : d)).replace(/^<\?xml[^>]*>/, '')
/** Quem aprovou e quem gere o setor de notas, além de quem administra. */
const comEquipe = async () => {
  for (const [id, papel] of [['u-aprova', 'colaborador'], ['u-gere', 'gestor'], ['u-alheio', 'colaborador']] as const) await a.sql`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${s.esc}, ${id}, ${`p-${id}`}, ${id}, ${papel}, ${`${id}@teste.invalid`}, 'ativo')`
  await a.sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${s.esc}, 'u-gere', 'notas', 'gestao', '2026-01-01'), (${s.esc}, 'u-alheio', 'notas', 'execucao', '2026-01-01')`
}
const TODOS_DO_ATO = ['u-admin', 'u-aprova', 'u-gere']
const porta = (chave: string) => a.c.paraOMotor('nfe_distribuicao').consultar!('nfe.manifestar', chave, { escritorio_id: s.esc })

describe('a dúvida pergunta à SEFAZ sem cartão que valha', () => {
  it('chegou: tentar de novo conclui, sem enviar, e o cartão do envio fica gasto', async () => {
    const n = await comNota()
    const { cartao_id, enviar } = await emDuvida(n, { chegou: true })
    await naoValeMais(cartao_id)
    const antes = [perguntas(), envios().length] as const
    await reprocessar()
    expect(await perguntada(antes[0])).toMatchObject({ situacao: 'ok', pode_ter_saido: false, cartao_id })
    expect([perguntas(), envios().length]).toEqual([antes[0] + 1, antes[1]])
    expect(await manifestacao()).toBe('confirmada')
    const [uso] = await a.sql`select cartao_id, uso, situacao, aceito_em is not null as aceito from credencial_uso where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' order by ordem desc limit 1`
    expect(uso).toEqual({ cartao_id, uso: 'https', situacao: 'ok', aceito: true })
    expect(await enviar()).toMatchObject({ repetido: true, envio: { cartao_id } })
  })

  it('não aparece: para e diz, sem enviar; com a pessoa dizendo que não saiu, a dúvida acaba e o pedido novo entra', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    await naoValeMais(cartao_id)
    let antes = perguntas()
    await reprocessar()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, erro_codigo: 'EM_DUVIDA', resolucao: null, erro_texto: expect.stringMatching(/não mostra este envio\. Nada foi enviado\. A aprovação deste envio não vale mais/) })
    a.relogio.passar(700)
    antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true, motivo: 'conferi no portal' })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false, duvida_encerrada: { por: expect.any(String) } })
    expect(envios()).toHaveLength(1)
    // Para o motor, a chave está solta, mas ninguém provou nada.
    expect(await porta(`${n.chave}:confirmada`)).toEqual(DADO_COMO_NAO_SAIDO)
    const x = await execucao('confirmada')
    await x.em('aguardando_cartao')
  })

  it('não aparece e ainda cabe: segue com a aprovação que tem', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    await reprocessar()
    await esperar(async () => (await linha()).situacao === 'ok')
    expect([envios().length, m.eventos.size, await manifestacao()]).toEqual([2, 1, 'confirmada'])
  })

  it('não aparece e o prazo passou: para e diz; se a pessoa diz que não saiu, acaba', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    await a.sql`update nota set conclusiva_ate = now() - interval '1 day' where id = ${n.id}`
    let antes = perguntas()
    await reprocessar()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, erro_codigo: 'PRAZO_ENCERRADO', erro_texto: expect.stringMatching(/não mostra o envio anterior, e não cabe mais repetir\. O prazo de 90 dias/) })
    a.relogio.passar(700)
    antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect(envios()).toHaveLength(1)
  })

  it('pedir de novo pergunta, e só pergunta: nem o mesmo ato nem o contrário fazem o primeiro sair outra vez', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    const desde = (await linha()).terminado_em
    a.relogio.passar(700)
    let antes = perguntas()
    const x = await execucao('desconhecida')
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA', mensagem: expect.stringContaining('está perguntando à SEFAZ agora, por causa deste pedido') })
    // A aprovação ainda vale, e mesmo assim nada sai. A espera continua contada do envio.
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', terminado_em: desde, resolucao: null })
    expect(envios()).toHaveLength(1)
    // Logo em seguida não pergunta outra vez: a SEFAZ conta como consumo indevido.
    antes = perguntas()
    await (await execucao('confirmada')).em('falhou')
    await esperar(async () => !(await a.sql`select 1 from pgboss.job where name = 'evento.despachar' and state < 'completed' and data ->> 'escritorio_id' = ${s.esc}`).length)
    expect([perguntas(), (await linha()).situacao]).toEqual([antes, 'em_duvida'])
    // E o pedido diz isso, em vez de prometer uma pergunta que não vai sair.
    const y = await execucao('confirmada')
    await y.em('falhou')
    expect((await y.ver()).erro.mensagem).toMatch(/A última pergunta à SEFAZ foi às \d\d:\d\d de .* depois das \d\d:\d\d pergunta de novo/)
    // Apareceu lá: o pedido seguinte faz a nota se resolver.
    m.registrar(n.chave, eventoEnviado(0))
    a.relogio.passar(700)
    await (await execucao('confirmada')).em('falhou')
    await esperar(async () => (await manifestacao()) === 'confirmada')
    expect(envios()).toHaveLength(1)
  })

  it('a ronda pergunta todo dia; com a SEFAZ fora, volta à lista na hora e o aviso de um dia sai do mesmo jeito', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    a.relogio.passar(25 * 3600)
    m.estado.antes = (p) => (eConsulta(p) ? { status: 503 } : null)
    let antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', erro_codigo: 'INDISPONIVEL', resolucao: null })
    expect(await avisos('em-duvida:')).toHaveLength(1)
    m.estado.antes = () => null
    m.registrar(n.chave, eventoEnviado(0))
    a.relogio.passar(DIA)
    antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'ok', cartao_id })
    expect(envios()).toHaveLength(1)
  })

  it('a pergunta na fila não some da lista nem tira a resposta de ninguém; durante a pergunta, pede para esperar', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    const { id } = await linha()
    const parados = async () => (await a.c.parados(s.admin)).map((p) => p.id)
    const por = (situacao: string) => a.sql`update conexao_execucao set situacao = ${situacao}, resolucao = '{"so_perguntar": true}', em_execucao_ate = ${situacao === 'em_andamento' ? new Date(Date.now() + 60_000) : null}, proxima_em = ${situacao === 'na_fila' ? new Date(Date.now() + 3_600_000) : null} where id = ${id as string}`
    await por('em_andamento')
    expect(await parados()).toEqual([`envio:${id as string}`])
    expect(await chamar('rotina.reprocessar', { id: `envio:${id as string}`, saiu: { protocolo: '891260000012345' } })).toMatchObject({ codigo: 'PERGUNTANDO' })
    await por('na_fila')
    expect(await parados()).toEqual([`envio:${id as string}`])
    // A resposta da pessoa vale por cima da pergunta: aprovação boa, segue.
    await reprocessar()
    await esperar(async () => (await linha()).situacao === 'ok')
    expect(envios()).toHaveLength(2)
  })

  it('a porta do motor só pergunta: sem envio diz que nada saiu, nulo sem resposta de lá, erro quando não consegue perguntar', async () => {
    const n = await comNota()
    const chave = `${n.chave}:confirmada`
    expect(await porta(chave)).toEqual(NAO_SAIU)
    expect(perguntas()).toBe(0)
    const { cartao_id } = await emDuvida(n, { chegou: false })
    await naoValeMais(cartao_id)
    expect(await porta(chave)).toBeNull()
    expect(await linha()).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    // Em seguida, vale o que a SEFAZ acabou de dizer: perguntar outra vez é consumo indevido.
    const uma = perguntas()
    expect([await porta(chave), perguntas()]).toEqual([null, uma])
    a.relogio.passar(700)
    m.estado.antes = (p) => (eConsulta(p) ? { status: 503 } : null)
    await expect(porta(chave)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(chave)).toMatchObject({ repetido: true, envio: { cartao_id } })
    // Já concluído, responde do banco.
    const antes = perguntas()
    expect(await porta(chave)).toMatchObject({ repetido: true, envio: { cartao_id } })
    expect([perguntas(), envios().length]).toEqual([antes, 1])
  })
})

describe('a manifestação pelo motor, com a aprovação que deixou de valer e o envio em dúvida', () => {
  /** Pedida e aprovada pelo caminho de verdade; o envio sai, a resposta se perde, e quem aprovou perde a conta. */
  const presa = async (o: { chegou: boolean }) => {
    const n = await comNota()
    await a.sql`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${s.esc}, 'u-aprova', 'p-aprova', 'Quem aprova', 'administrador', 'aprova@teste.invalid', 'ativo')`
    const quem = await pessoa(a.sql, s.esc, 'u-aprova', 'tela')
    const { execucao_id: id } = (await a.registro.chamar(quem, 'notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' })) as unknown as { execucao_id: string }
    const ver = async () => (await a.sql`select estado, erro, cartao_id from execucao where id = ${id}`)[0]!
    const em = async (...estados: string[]) => {
      await esperar(async () => {
        await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
        return estados.includes((await ver()).estado as string)
      }, 40_000)
      return ver()
    }
    const { cartao_id } = await em('aguardando_cartao')
    m.estado.derrubar_evento = o.chegou
    let mostra = false
    m.estado.antes = (p) => {
      if (eEnvio(p)) {
        void a.sql`update usuario set situacao = 'bloqueado' where escritorio_id = ${s.esc} and id = 'u-aprova'`.then(() => undefined)
        return o.chegou ? null : { derrubar: true }
      }
      // A pergunta de antes do primeiro envio é respondida: a SEFAZ só cai depois dele.
      return eConsulta(p) && envios().length && !mostra ? { derrubar: true } : null
    }
    expect(await a.registro.chamar(quem, 'aprovacao.decidir', { cartao_id, decisao: 'aprovar' })).toMatchObject({ resultado: 'ok' })
    return {
      ver, em,
      efeito: async () => (await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc}`)[0]!.estado as string,
      orgaoVolta: () => void ((mostra = true), (m.estado.derrubar_evento = false)),
      retomar: async () => {
        expect(await chamar('execucao.retomar', { execucao_id: id })).toMatchObject({ resultado: 'em_execucao' })
        return em('falhou', 'concluida')
      },
    }
  }

  it('o órgão não responde: fica preso, sem reenviar; quando volta e tem o evento, retomar conclui', async () => {
    const x = await presa({ chegou: true })
    expect((await x.em('falhou', 'parcial')).estado).toBe('falhou')
    expect([await x.efeito(), envios().length]).toEqual(['reservado', 1])
    x.orgaoVolta()
    expect((await x.retomar()).estado).toBe('concluida')
    expect([await x.efeito(), envios().length, await manifestacao()]).toEqual(['confirmado', 1, 'confirmada'])
  }, 90_000)

  it('o órgão não tem: diz onde responder, a pessoa responde lá, e a chave se solta para um pedido novo', async () => {
    const x = await presa({ chegou: false })
    x.orgaoVolta()
    expect(await x.em('falhou')).toMatchObject({ erro: { codigo: 'APROVADOR_SEM_PERMISSAO', mensagem: expect.stringMatching(/pode ter chegado ao órgão, mas o órgão não o mostra agora.*Não peça outro\..*Configurações, Conectores/) } })
    expect([await x.efeito(), envios().length]).toEqual(['reservado', 1])
    // A resposta por aqui não serve: quem sabe do envio é a estrutura.
    expect(await chamar('execucao.retomar', { execucao_id: (await a.sql`select execucao_id from efeito_externo where escritorio_id = ${s.esc}`)[0]!.execucao_id, confirmo_que_nao_saiu: true })).toMatchObject({ resultado: 'erro', codigo: 'NAO_SE_APLICA', mensagem: expect.stringContaining('Configurações, Conectores') })
    a.relogio.passar(700)
    const antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true, motivo: 'conferi no portal' })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect(await x.retomar()).toMatchObject({ estado: 'falhou', erro: { codigo: 'APROVADOR_SEM_PERMISSAO', mensagem: expect.stringContaining('Peça de novo') } })
    expect([await x.efeito(), envios().length]).toEqual(['falhou', 1])
    const novo = await execucao('confirmada')
    await novo.em('aguardando_cartao')
  }, 90_000)
})

describe('nenhuma dúvida acaba calada', () => {
  it('a ordem de quem disse que não saiu acaba sem envio: sabe quem mandou, quem aprovou e quem gere o setor', async () => {
    const n = await comNota()
    await comEquipe()
    const { cartao_id } = await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    await naoValeMais(cartao_id)
    const antes = perguntas()
    await reprocessar({ confirmo_que_nao_saiu: true })
    expect(await perguntada(antes)).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect(envios()).toHaveLength(1)
    const [aviso, ...resto] = await avisos('sem-envio:')
    expect(resto).toEqual([])
    expect(aviso).toMatchObject({ prioridade: 'alta', corpo: expect.stringMatching(/nada saiu agora.*não mostra este envio.*A aprovação deste envio não vale mais.*peça de novo/) })
    expect([...(aviso!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
  })

  it('a ordem que parou sem certificado avisa, e a decisão dela não vale para a pergunta do dia seguinte', async () => {
    const n = await comNota()
    await comEquipe()
    const { cartao_id } = await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    await naoValeMais(cartao_id)
    const certificado = (situacao: string) => a.sql`update credencial set situacao = ${situacao} where escritorio_id = ${s.esc} and tipo = 'a1_cliente'`
    await certificado('vencida')
    await reprocessar({ confirmo_que_nao_saiu: true })
    await esperar(async () => (await linha()).situacao === 'em_duvida')
    expect(await linha()).toMatchObject({ erro_codigo: 'CREDENCIAL', pode_ter_saido: true, resolucao: null })
    const [parou] = await avisos('fila-morta:')
    expect([...(parou!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
    await certificado('ativa')
    a.relogio.passar(DIA)
    const antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, duvida_encerrada: null })
    expect(await avisos('sem-envio:')).toEqual([])
    // Outra ordem que pare do mesmo jeito avisa outra vez.
    await certificado('vencida')
    a.relogio.passar(700)
    await reprocessar({ confirmo_que_nao_saiu: true })
    await esperar(async () => (await avisos('fila-morta:')).length === 2)
  })

  it('a pergunta do motor não toma o lugar da ordem que está na fila: ela volta para lá, com a decisão', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    const ordem = { saiu: false, recusa_vista: null, por: 'Admin', por_id: 'u-admin', em: new Date().toISOString() }
    const em = new Date(a.relogio.agora().getTime() + 3_600_000)
    await a.sql`update conexao_execucao set situacao = 'na_fila', tentativas = 0, proxima_em = ${em}, terminado_em = null, resolucao = ${a.sql.json(ordem)} where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    expect(await linha()).toMatchObject({ situacao: 'na_fila', proxima_em: em, tentativas: 0, resolucao: ordem, pode_ter_saido: true })
    // O processo cai durante a pergunta: a ordem está guardada na linha, e volta do mesmo jeito.
    await a.sql`update conexao_execucao set situacao = 'em_andamento', em_execucao_ate = now() - interval '1 second', resolucao = ${a.sql.json({ so_perguntar: true, ordem: { resolucao: ordem, em: em.toISOString(), tentativas: 0 } })} where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    await a.c.pedido({ escritorio_id: s.esc, execucao_id: (await linha()).id as string })
    expect(await linha()).toMatchObject({ situacao: 'na_fila', resolucao: ordem })
    expect(envios()).toHaveLength(1)
  })

  it('a ronda acha o ato contrário: avisa o que consta lá, uma vez, e ninguém mais lê que o órgão "ainda não confirmou"', async () => {
    const n = await comNota()
    await comEquipe()
    await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    m.registrar(n.chave, deFora('210220', ha(1)))
    a.relogio.passar(DIA + 3600)
    let antes = perguntas()
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true, erro_codigo: 'RECUSADO', codigo_externo: '210220' })
    const [aviso, ...resto] = await avisos('consta-outro:')
    expect(resto).toEqual([])
    expect(aviso).toMatchObject({ prioridade: 'urgente', corpo: expect.stringMatching(/desconhecimento da operação \(\d\d\/\d\d\/\d{4}\)/) })
    expect([...(aviso!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
    // A porta, em seguida, repete a mesma resposta sem perguntar.
    antes = perguntas()
    await expect(porta(`${n.chave}:confirmada`)).rejects.toMatchObject({ codigo: 'RECUSADO', message: expect.stringContaining('desconhecimento') })
    expect(perguntas()).toBe(antes)
    // A SEFAZ fora do ar não apaga o que já se sabe, e a mesma resposta não avisa de novo.
    m.estado.antes = (p) => (eConsulta(p) ? { status: 503 } : null)
    a.relogio.passar(DIA)
    await a.sql`delete from notificacao where escritorio_id = ${s.esc} and id like 'em-duvida:%'`
    await a.sql`update nota set conclusiva_ate = ${new Date(a.relogio.agora().getTime() + 5 * DIA * 1000)} where id = ${n.id}`
    await a.c.ronda()
    expect(await perguntada(antes)).toMatchObject({ situacao: 'em_duvida', erro_codigo: 'RECUSADO', codigo_externo: '210220' })
    expect(await avisos('consta-outro:')).toHaveLength(1)
    for (const prefixo of ['em-duvida:', 'conclusiva-em-duvida:']) {
      const [lido] = await avisos(prefixo)
      expect(lido!.corpo).toMatch(/respondeu outra coisa.*desconhecimento/)
      expect(lido!.corpo).not.toMatch(/ainda não confirmou/)
    }
    expect(envios()).toHaveLength(1)
  })

  it('o nosso chegou e depois veio um contrário: conclui, grava os dois, a nota fica com o que vale e todos sabem', async () => {
    const n = await comNota()
    await comEquipe()
    const { cartao_id } = await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    m.registrar(n.chave, eventoEnviado(0))
    m.registrar(n.chave, deFora('210220', ha(-1)))
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ repetido: true, envio: { cartao_id }, outras: [{ tipo: '210220' }] })
    expect(await linha()).toMatchObject({ situacao: 'ok', pode_ter_saido: false })
    expect((await a.sql`select tipo from nota_evento where escritorio_id = ${s.esc} order by registrado_em`).map((e) => e.tipo)).toEqual(['210200', '210220'])
    expect(await manifestacao()).toBe('desconhecida')
    const [aviso] = await avisos('manifestacao-contraria:')
    expect(aviso).toMatchObject({ prioridade: 'urgente', corpo: expect.stringMatching(/confirmação da operação chegou à SEFAZ, mas consta lá também: desconhecimento da operação.*Vale a que foi registrada por último/) })
    expect([...(aviso!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
  })

  it('o contrário anterior ao nosso entra na nota e não muda o que vale, nem avisa', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    m.registrar(n.chave, deFora('210220', ha(1)))
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ outras: [{ tipo: '210220' }] })
    expect(await manifestacao()).toBe('confirmada')
    expect(await avisos('manifestacao-contraria:')).toEqual([])
  })

  it('o contrário que só a captura traz, depois do nosso concluído, também avisa', async () => {
    const n = await comNota()
    await (await aprovado(n, 'confirmada')).enviar()
    expect(await manifestacao()).toBe('confirmada')
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', deFora('210220', ha(-1)))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => (await manifestacao()) === 'desconhecida')
    expect(await avisos('manifestacao-contraria:')).toHaveLength(1)
  })

  it('com a dúvida aberta e de 11 a 30 dias do fim, o aviso é por semana', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    await a.sql`update nota set conclusiva_ate = ${new Date(Date.now() + 25 * DIA * 1000)} where id = ${n.id}`
    for (let i = 0; i < 2; i++) await a.c.ronda()
    expect(await avisos('conclusiva-em-duvida:')).toMatchObject([{ prioridade: 'alta', titulo: expect.stringContaining('com o prazo correndo') }])
    a.relogio.passar(8 * DIA)
    await a.c.ronda()
    expect(await avisos('conclusiva-em-duvida:')).toHaveLength(2)
  })
})

describe('uma pergunta por vez', () => {
  it('quem retoma pergunta e envia: a SEFAZ é perguntada uma vez só', async () => {
    const n = await comNota()
    const { enviar } = await emDuvida(n, { chegou: false })
    const antes = perguntas()
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    expect(await enviar()).toMatchObject({ repetido: false })
    expect([perguntas(), envios().length, m.eventos.size]).toEqual([antes + 1, 2, 1])
  })

  it('o "não chegou" de antes do reenvio não serve depois dele: pergunta de novo, na hora, e acha', async () => {
    const n = await comNota()
    const { enviar } = await emDuvida(n, { chegou: false })
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    // Chega à SEFAZ, e a resposta se perde.
    m.estado.derrubar_evento = true
    await expect(enviar()).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.derrubar_evento = false
    const antes = perguntas()
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ repetido: true })
    expect([perguntas(), envios().length, m.eventos.size]).toEqual([antes + 1, 2, 1])
  })

  it('quem manda repetir logo depois da resposta não faz perguntar de novo, e lê quando dá', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    await naoValeMais(cartao_id)
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    const antes = perguntas()
    await reprocessar()
    await esperar(async () => /perguntado às/.test(String((await linha()).erro_texto)))
    expect(await linha()).toMatchObject({ situacao: 'em_duvida', erro_texto: expect.stringMatching(/perguntado às \d\d:\d\d, o órgão não mostra.*Depois das \d\d:\d\d dá para perguntar outra vez/) })
    expect(perguntas()).toBe(antes)
  })

  it('o motor, a ronda, uma pessoa e outro pedido ao mesmo tempo: sai um reenvio só', async () => {
    const n = await comNota()
    const { enviar } = await emDuvida(n, { chegou: false })
    a.relogio.passar(700)
    const chave = `${n.chave}:confirmada`
    await Promise.allSettled([porta(chave), porta(chave), a.c.ronda(), enviar(), enviar(), reprocessar()])
    await esperar(async () => {
      if ((await linha()).situacao === 'em_duvida') await enviar().catch(() => null)
      return (await linha()).situacao === 'ok'
    })
    expect([envios().length, m.eventos.size, await manifestacao()]).toEqual([2, 1, 'confirmada'])
  })

  it('acima do ritmo do escritório, a pergunta espera a vez na fila', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    a.relogio.passar(700)
    const agora = a.relogio.agora()
    await a.sql`insert into conexao_ritmo (escritorio_id, chave, instantes) values (${s.esc}, 'nfe_distribuicao|nfe.manifestar|escritorio||60', ${a.sql.array(Array.from({ length: 60 }, () => agora.toISOString()), 1185)}) on conflict (escritorio_id, chave) do update set instantes = excluded.instantes`
    const antes = perguntas()
    await a.c.ronda()
    await esperar(async () => (await linha()).codigo_externo === 'RITMO')
    expect(await linha()).toMatchObject({ situacao: 'na_fila', pode_ter_saido: true, resolucao: { so_perguntar: true } })
    expect(new Date((await linha()).proxima_em as string).getTime()).toBeGreaterThan(agora.getTime())
    expect(perguntas()).toBe(antes)
    expect(n.chave).toHaveLength(44)
  })
})

describe('releitura do c89d6b5', () => {
  const NAO_SAIU = { confirmo_que_nao_saiu: true }
  /** A pergunta terminou, e a linha saiu da fila. */
  const parou = () => esperar(async () => !['na_fila', 'em_andamento'].includes((await linha()).situacao as string))

  it('o contrário registrado por fora depois do último "não aparece": pergunta de novo antes de enviar, e nada sai', async () => {
    const n = await comNota()
    await comEquipe()
    const { enviar } = await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    m.registrar(n.chave, deFora('210220', ha(0)))
    a.relogio.passar(9 * 60)
    const antes = perguntas()
    await reprocessar(NAO_SAIU)
    await parou()
    expect([perguntas(), envios().length, m.eventos.size]).toEqual([antes + 1, 1, 0])
    expect(await linha()).toMatchObject({ situacao: 'em_duvida', erro_codigo: 'RECUSADO', codigo_externo: '210220' })
    expect(await manifestacao()).toBe('nenhuma')
    expect(await avisos('consta-outro:')).toHaveLength(1)
    // Quem retoma também não passa: a recusa guardada segura, sem perguntar outra vez.
    await expect(enviar()).rejects.toMatchObject({ codigo: 'RECUSADO' })
    expect([perguntas(), envios().length]).toEqual([antes + 1, 1])
    // E quem pede outra lê o que o órgão respondeu.
    const y = await execucao('confirmada')
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA', mensagem: expect.stringMatching(/respondeu outra coisa: .*desconhecimento/) })
    expect((await y.ver()).erro.mensagem).not.toMatch(/ainda não confirmou/)
  })

  it('o "não aparece" de mais de um minuto não autoriza envio, nem na retomada', async () => {
    const n = await comNota()
    const { enviar } = await emDuvida(n, { chegou: false })
    expect(await porta(`${n.chave}:confirmada`)).toBeNull()
    a.relogio.passar(61)
    const antes = perguntas()
    // Para só perguntar, ele ainda serve.
    expect([await porta(`${n.chave}:confirmada`), perguntas()]).toEqual([null, antes])
    await enviar()
    expect([perguntas(), envios().length, m.eventos.size]).toEqual([antes + 1, 2, 1])
  })

  it('a segunda dúvida do mesmo ato avisa de novo: o aviso é por envio', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    a.relogio.passar(25 * 3600)
    for (let i = 0; i < 2; i++) await a.c.ronda()
    await parou()
    expect(await avisos('em-duvida:')).toHaveLength(1)
    a.relogio.passar(700)
    // O pedido novo sai, e a resposta também se perde.
    m.estado.antes = (p) => (eEnvio(p) ? { derrubar: true } : null)
    await expect((await aprovado(n, 'confirmada')).enviar()).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    expect(envios()).toHaveLength(2)
    a.relogio.passar(25 * 3600)
    for (let i = 0; i < 2; i++) await a.c.ronda()
    await parou()
    expect(await avisos('em-duvida:')).toHaveLength(2)
    // O contrário achado para cada envio também avisa uma vez por envio.
    m.registrar(n.chave, deFora('210220', ha(0)))
    a.relogio.passar(700)
    await expect(porta(`${n.chave}:confirmada`)).rejects.toMatchObject({ codigo: 'RECUSADO' })
    a.relogio.passar(700)
    await expect(porta(`${n.chave}:confirmada`)).rejects.toMatchObject({ codigo: 'RECUSADO' })
    expect(await avisos('consta-outro:')).toHaveLength(1)
  })

  it('a dúvida que um evento de fora encerra avisa quem aprovou e a gestão', async () => {
    const n = await comNota()
    await comEquipe()
    await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    m.registrar(n.chave, deFora('210200', ha(1)))
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ envio: { cartao_id: null } })
    const [aviso] = await avisos('manifestacao-de-outro:')
    expect([...(aviso!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
  })

  it('a concluída antes desta migração, sem marca, não vira "de fora" quando o evento chega pela captura', async () => {
    const n = await comNota()
    await (await aprovado(n, 'confirmada')).enviar()
    await a.sql`update conexao_execucao set saidas = '[]', resposta = resposta - 'marca' - 'envio' where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => Boolean((await linha()).resposta.marca))
    expect((await linha()).resposta).not.toHaveProperty('envio')
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('o pedido que não é o que diz ser para avisando, com dúvida ou sem', async () => {
    const n = await comNota()
    await comEquipe()
    await emDuvida(n, { chegou: false, decidido_por: 'u-aprova' })
    const ordem = { saiu: false, recusa_vista: null, por: 'Admin', por_id: 'u-admin', em: new Date().toISOString() }
    const torto = (pode_ter_saido: boolean) => a.sql`update conexao_execucao set situacao = 'na_fila', pode_ter_saido = ${pode_ter_saido}, proxima_em = now() - interval '1 minute', resolucao = ${a.sql.json(ordem)}, entrada = '{"chave":"x"}' where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    const rodarPedido = async () => a.c.pedido({ escritorio_id: s.esc, execucao_id: (await linha()).id as string })
    await torto(true)
    expect(await rodarPedido()).toBe('em_duvida')
    expect(await linha()).toMatchObject({ pode_ter_saido: true, erro_codigo: 'ENTRADA_INVALIDA', resolucao: null })
    const [parado] = await avisos('fila-morta:')
    expect([...(parado!.destinatario_ids as string[])].sort()).toEqual(TODOS_DO_ATO)
    await torto(false)
    expect(await rodarPedido()).toBe('falhou')
    expect(await avisos('sem-envio:')).toHaveLength(1)
    expect(envios()).toHaveLength(1)
  })

  it('encerrar o que tem um contrário lá diz qual é, e que foi perguntado agora', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    m.registrar(n.chave, deFora('210220', ha(1)))
    await expect(porta(`${n.chave}:confirmada`)).rejects.toMatchObject({ codigo: 'RECUSADO' })
    await naoValeMais(cartao_id)
    a.relogio.passar(120)
    await reprocessar({ ...NAO_SAIU, recusa_vista: '210220' })
    await parou()
    expect(await linha()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    const [aviso] = await avisos('sem-envio:')
    expect(aviso!.corpo).toMatch(/perguntado agora, o órgão não mostra este envio, e mostra outra coisa\. .*desconhecimento/)
    expect(aviso!.corpo).not.toMatch(/perguntado às/)
  })

  it('o reenvio que a SEFAZ recusa não é contado como "nada saiu"', async () => {
    const n = await comNota()
    await emDuvida(n, { chegou: false })
    m.estado.recusa_evento = { cStat: '596', xMotivo: 'Rejeicao: Evento apresentado fora do prazo' }
    await reprocessar(NAO_SAIU)
    await parou()
    expect(envios()).toHaveLength(2)
    expect(await linha()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    const [aviso] = await avisos('sem-envio:')
    expect(aviso).toMatchObject({ titulo: expect.stringMatching(/^O órgão recusou o envio/), corpo: expect.stringContaining('saiu, e o órgão não aceitou') })
  })
})

/** O evento que saiu no envio `i`, como a SEFAZ o devolveria: com a assinatura que foi. */
const eventoEnviado = (i: number, protocolo = '891260000000777') => {
  const evento = /<evento[\s\S]*<\/evento>/.exec(envios()[i]!.corpo.toString())![0]
  const de = (tag: string) => new RegExp(`<${tag}>([^<]+)<`).exec(evento)![1]!
  return `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">${evento}<retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>AN_1.4.3</verAplic><cOrgao>91</cOrgao><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${de('chNFe')}</chNFe><tpEvento>${de('tpEvento')}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${ha(0)}</dhRegEvento><nProt>${protocolo}</nProt></infEvento></retEvento></procEventoNFe>`
}

describe('o recibo é do pedido que enviou', () => {
  /** O primeiro foi dado como não enviado, o segundo saiu com outra justificativa, e nenhum teve resposta. */
  const doisEnvios = async () => {
    const n = await comNota()
    const velho = await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.velho })
    await a.sql`update conexao_execucao set situacao = 'falhou', pode_ter_saido = false where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    const novo = await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.novo })
    expect((await linha('nao_realizada')).saidas).toMatchObject([{ cartao_id: velho.cartao_id, entrada: { justificativa: TEXTO.velho } }, { cartao_id: novo.cartao_id, entrada: { justificativa: TEXTO.novo } }])
    return { n, velho, novo }
  }
  const conferir = async (cartao_id: string, texto: string) => {
    expect(await linha('nao_realizada')).toMatchObject({ situacao: 'ok', cartao_id, entrada: { justificativa: texto }, resposta: { protocolo: '891260000000777', justificativa: texto } })
    expect([envios().length, await manifestacao()]).toEqual([2, 'nao_realizada'])
  }

  it('o antigo chega depois do novo: a consulta diz que é o antigo, e quem pediu o novo é avisado', async () => {
    const { n, velho } = await doisEnvios()
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(`${n.chave}:nao_realizada`)).toMatchObject({ envio: { cartao_id: velho.cartao_id }, justificativa: TEXTO.velho })
    await conferir(velho.cartao_id, TEXTO.velho)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'alta', corpo: expect.stringMatching(new RegExp(`a de um pedido anterior desta nota.*"${TEXTO.velho}"`)) }])
  })

  it('chegou o novo: é dele, e ninguém é avisado', async () => {
    const { n, novo } = await doisEnvios()
    m.registrar(n.chave, eventoEnviado(1))
    expect(await porta(`${n.chave}:nao_realizada`)).toMatchObject({ envio: { cartao_id: novo.cartao_id } })
    await conferir(novo.cartao_id, TEXTO.novo)
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('quem traz é a captura: o recibo também fica com o antigo', async () => {
    const { velho } = await doisEnvios()
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => (await linha('nao_realizada')).situacao === 'ok')
    await conferir(velho.cartao_id, TEXTO.velho)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'alta', corpo: expect.stringContaining(TEXTO.velho) }])
  })

  it('o 573 não diz qual é: ninguém leva o recibo até o evento chegar pela captura', async () => {
    const n = await comNota()
    const { cartao_id, enviar } = await emDuvida(n, { chegou: true })
    m.estado.uf_atrasada = true
    const r = await enviar()
    expect(r).toMatchObject({ dados: { marca: null, registrado_em: null, repetido: true } })
    expect(r).not.toHaveProperty('envio')
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => Boolean((await linha()).resposta.marca))
    expect(await enviar()).toMatchObject({ repetido: true, envio: { cartao_id }, dados: { protocolo: '891260000000777' } })
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('a que outro programa registrou não é de pedido nenhum', async () => {
    const n = await comNota()
    m.registrar(n.chave, deFora('210200', ha(1)))
    const c = await aprovado(n, 'confirmada')
    expect(await c.enviar()).toMatchObject({ repetido: true, envio: { cartao_id: null } })
    expect(envios()).toHaveLength(0)
    expect(await avisos('manifestacao-de-outro:')).toMatchObject([{ prioridade: 'normal', corpo: expect.stringContaining('é de fora da Heild') }])
  })

  it('com o nosso em dúvida, a de fora conclui, e o registro diz que é de fora', async () => {
    const n = await comNota()
    const { cartao_id, enviar } = await emDuvida(n, { chegou: false })
    m.registrar(n.chave, deFora('210200', ha(1)))
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ envio: { cartao_id: null } })
    expect(await linha()).toMatchObject({ situacao: 'ok', cartao_id, resposta: { envio: { cartao_id: null } } })
    expect(await enviar()).toMatchObject({ repetido: true, envio: { cartao_id: null } })
  })

  it('duas do mesmo tipo na SEFAZ: vale a que saiu daqui, mesmo que a de fora seja mais nova', async () => {
    const n = await comNota()
    const { cartao_id } = await emDuvida(n, { chegou: false })
    m.registrar(n.chave, eventoEnviado(0))
    m.registrar(n.chave, deFora('210200', ha(-1)))
    expect(await porta(`${n.chave}:confirmada`)).toMatchObject({ protocolo: '891260000000777', envio: { cartao_id } })
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('o que saiu antes de a Heild guardar a marca não é dado como de fora: não se sabe de quem é', async () => {
    const n = await comNota()
    const { enviar } = await emDuvida(n, { chegou: false })
    await a.sql`update conexao_execucao set saidas = '[]' where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    m.registrar(n.chave, eventoEnviado(0))
    expect(await porta(`${n.chave}:confirmada`)).not.toHaveProperty('envio')
    expect(await enviar()).not.toHaveProperty('envio')
    expect((await linha()).resposta).not.toHaveProperty('envio')
    expect(await avisos('manifestacao-de-outro:')).toEqual([])
  })

  it('o resumo do evento chega antes do inteiro: o recibo se acerta quando o inteiro vem', async () => {
    const n = await comNota()
    const velho = await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.velho })
    await a.sql`update conexao_execucao set situacao = 'falhou', pode_ter_saido = false where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    await emDuvida(n, { chegou: false, evento: 'nao_realizada', justificativa: TEXTO.novo })
    m.publicar('nfe', s.cnpj, 'resEvento_v1.01.xsd', resEvento(compra, '210240', 'Operacao nao Realizada', ha(0)))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => (await linha('nao_realizada')).situacao === 'ok')
    expect((await linha('nao_realizada')).resposta.marca).toBeNull()
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', eventoEnviado(0))
    a.relogio.passar(4 * 3600)
    await rodar(a, s.esc)
    await esperar(async () => Boolean((await linha('nao_realizada')).resposta.marca))
    expect(await linha('nao_realizada')).toMatchObject({ cartao_id: velho.cartao_id, entrada: { justificativa: TEXTO.velho }, resposta: { justificativa: TEXTO.velho, envio: { cartao_id: velho.cartao_id } } })
  })
})
