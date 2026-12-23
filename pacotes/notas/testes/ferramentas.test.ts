import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContextoExec, Envelope } from '@heild/processos'
import type { CadastroCnpj } from '../src/index.ts'
import { ferramentasDeNotas } from '../src/ferramentas.ts'
import { cartao } from '../../cofre/testes/ambiente.ts'
import { comA1, esperar, eventosDe, integrante, mesPassado, montar, noMes, notas, pessoa, rodar, semearNotas, type Ambiente, type Semente } from './ambiente.ts'
import { FORNECEDOR, nfse, procCTe, procEventoNFe, procNFe, resNFe } from './documentos.ts'
import { errosDoEsquema } from './esquema.ts'
import { simulador, type Simulador } from './simulador.ts'

let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }
let aberta: ((p: { cnpj: string }) => Promise<CadastroCnpj | null>) | null = null

beforeAll(async () => {
  m = await simulador()
  a = await montar(m, { workers: true, fonte_aberta: (p) => aberta?.(p) ?? Promise.resolve(null) })
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  aberta = null
  a.relogio.adiantado = 0
  s = await semearNotas(a)
})

const ha = (dias: number) => `${new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`
const chamar = (nome: string, e: object, ctx = s.admin) => a.registro.chamar(ctx, nome, e)
const dados = async (p: Promise<Envelope>) => {
  const r = await p
  if (r.resultado !== 'ok') throw new Error(JSON.stringify(r))
  return r.dados as any
}
const compra = (numero: number, o: object = {}) => ({ destinatario: s.cnpj, numero, em: ha(2), ...o })

describe('captura pelo worker', () => {
  it('aceitar o termo basta: o evento liga a captura, a fila busca e as notas aparecem na lista', async () => {
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(1)))
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(2, { valor: 5_000 })))
    m.publicar('nfse', s.cnpj, 'NFSE', nfse({ prestador: s.cnpj, tomador: FORNECEDOR, numero: 3, em: ha(1) }))
    await comA1(a, s, { ligar: false })
    await esperar(async () => {
      await a.c.agendar()
      const n = await notas(a, s.esc)
      return n.length === 3 && n[0]!.manifestacao === 'ciencia'
    }, 20_000)
    const l = await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente }))
    expect(l).toMatchObject({ totais: [{ modelo: 'nfe', quantidade: 2, valor_centavos: 15_000, so_resumo: 1 }], proximo: null })
    expect(l.notas).toHaveLength(2)
    expect(JSON.stringify(l)).not.toContain('<')
    expect(await dados(chamar('captura.saude', { cliente_id: s.cliente }))).toMatchObject({ capturas: [{ capacidade: 'cte.distribuir', situacao: 'ok' }, { capacidade: 'nfe.distribuir', situacao: 'ok', documentos: 2, frase: expect.stringMatching(/^captura ok hoje \d\d:\d\d · NSU \d/) }, { capacidade: 'nfse.distribuir', situacao: 'ok' }] })
  })

  it('capturar agora: na fila, LIMITE_EXTERNO com a hora, desligada, sem certificado; de outro escritório não existe', async () => {
    expect(await chamar('notas.capturar_agora', { cliente_id: s.cliente })).toMatchObject({ resultado: 'erro', codigo: 'CREDENCIAL' })
    await comA1(a, s)
    await rodar(a, s.esc)
    const r = await chamar('notas.capturar_agora', { cliente_id: s.cliente })
    expect(r).toMatchObject({ resultado: 'erro', codigo: 'LIMITE_EXTERNO', acao_sugerida: { tentar_de_novo_em: expect.any(String) } })
    const antes = m.pedidos('nfe').length
    a.relogio.passar(3700)
    expect(await dados(chamar('notas.forcar_captura', { cliente_id: s.cliente, documento: 'nfe' }))).toEqual({ capturas: [{ capacidade: 'nfe.distribuir', situacao: 'na_fila', tentar_de_novo_em: null }] })
    await esperar(() => Promise.resolve(m.pedidos('nfe').length === antes + 1))
    expect(await dados(chamar('notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: false }))).toMatchObject({ mudou: true })
    expect(await chamar('notas.capturar_agora', { cliente_id: s.cliente, documento: 'nfe' })).toMatchObject({ codigo: 'CONEXAO_INATIVA' })
    expect((await dados(chamar('captura.saude', { cliente_id: s.cliente }))).capturas[1]).toMatchObject({ situacao: 'desligada' })
    expect(await dados(chamar('notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: true }))).toMatchObject({ mudou: true })
    expect(await eventosDe(a, s.esc, 'notas.configurar_captura')).toHaveLength(2)
    const o = await semearNotas(a)
    expect(await chamar('notas.capturar_agora', { cliente_id: 'c-nao-existe' }, o.admin)).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
  })
})

describe('leitura', () => {
  it('lista em páginas de 20 sem repetir nem pular, com filtro; nota de outro escritório não aparece por id', async () => {
    for (let i = 1; i <= 45; i++) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(i, { em: ha(i % 3) })))
    await comA1(a, s)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 45, 15_000)
    const vistos: string[] = []
    let depois_de: string | undefined
    do {
      const p = await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente, ...(depois_de ? { depois_de } : {}) }))
      vistos.push(...p.notas.map((n: { id: string }) => n.id))
      depois_de = p.proximo ?? undefined
    } while (depois_de)
    expect(new Set(vistos).size).toBe(45)
    expect(vistos).toHaveLength(45)
    expect((await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente, busca: '7' }))).notas.map((n: { numero: string }) => n.numero)).toEqual(['7'])
    expect((await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente, busca: '%' }))).notas).toEqual([])
    expect(await chamar('nota.listar_entradas', { cliente_id: s.cliente, depois_de: 'xx' })).toMatchObject({ codigo: 'CURSOR_INVALIDO' })
    expect(await dados(chamar('nota.obter', { nota_id: vistos[0] }))).toMatchObject({ id: vistos[0], original_guardado: true, eventos: [] })
    const o = await semearNotas(a)
    expect(await chamar('nota.obter', { nota_id: vistos[0] }, o.admin)).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    expect((await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente }, o.admin))).notas).toEqual([])
  })

  it('completude: acha o buraco da numeração (inclusive na virada do mês), o resumo sem XML e a diferença da receita', async () => {
    const venda = (numero: number, em: string, serie = 1) => m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe({ emitente: s.cnpj, destinatario: FORNECEDOR, numero, serie, em, valor: 1_000 }))
    venda(8, noMes(3, 28))
    for (const n of [10, 11, 15, 16]) venda(n, noMes(2, 5))
    venda(1, noMes(2, 6), 2)
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(70, { em: noMes(2, 7) })))
    await comA1(a, s)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 7, 10_000)
    // Recém-ligado, o mês de antes da janela do órgão não pode sair como completo; em quem já estava ligado, sim.
    expect(await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(5) }))).toMatchObject({ completa: false, buracos: [], alertas: [expect.stringContaining('só guarda 90 dias'), expect.stringContaining('só guarda 90 dias')] })
    await a.sql`update conexao_cursor set primeira_consulta_em = now() - interval '400 days' where escritorio_id = ${s.esc}`
    const r = await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(2), receita_declarada_centavos: 6_000 }))
    expect(r).toMatchObject({ completa: false, notas: 6, so_resumo: 1, saidas_centavos: 5_000, alertas: [], receita: { diferenca_centavos: 1_000 } })
    expect(r.buracos).toEqual([{ modelo: 'nfe', serie: '1', de: '9', ate: '9', faltam: 1 }, { modelo: 'nfe', serie: '1', de: '12', ate: '14', faltam: 3 }])
    expect(await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(3) }))).toMatchObject({ completa: true, buracos: [] })
  })

  it('perfil: sem A1 diz o que falta; com A1 e autXML, a cobertura das saídas', async () => {
    expect(await dados(chamar('perfil_captura.obter', { cliente_id: s.cliente }))).toMatchObject({ precisa_de_a1: true, frase: 'NF-e entradas: A1 pendente · saídas: autXML pendente · NFS-e: A1 pendente' })
    const escritorio = `${s.cnpj.slice(0, 8)}000271`.replace(/^../, '55')
    await a.sql`update escritorio set cnpj = ${escritorio} where id = ${s.esc}`
    // Quatro notas, da 1 à 5: falta a 3.
    for (const n of [1, 2, 4, 5]) m.publicar('nfe', escritorio, 'procNFe_v4.00.xsd', procNFe({ emitente: s.cnpj, destinatario: FORNECEDOR, numero: n, em: ha(3), autxml: escritorio }))
    await comA1(a, s)
    await comA1(a, s, { tipo: 'ecnpj_escritorio', cnpj: escritorio, servicos: ['captura'] })
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 4, 10_000)
    const p = await dados(chamar('perfil_captura.obter', { cliente_id: s.cliente }))
    expect(p).toMatchObject({ precisa_de_a1: false, frase: 'NF-e entradas: A1 ativo · saídas: autXML em 80% das notas · NFS-e: A1 ativo' })
    expect(p.documentos.map((d: { documento: string; caminho: string }) => [d.documento, d.caminho])).toEqual([['nfe_entrada', 'a1_cliente'], ['nfe_saida', 'autxml_escritorio'], ['cte', 'a1_cliente'], ['nfse', 'a1_cliente']])
  })

  it('quem não é de Notas não lê nem captura', async () => {
    const fiscal = await pessoa(a.sql, s.esc, 'u-ana', 'tela')
    expect(await chamar('nota.listar_entradas', { cliente_id: s.cliente }, fiscal)).toMatchObject({ resultado: 'negado' })
    expect(await chamar('notas.capturar_agora', { cliente_id: s.cliente }, fiscal)).toMatchObject({ resultado: 'negado' })
  })
})

describe('manifestação conclusiva', () => {
  const comNota = async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1, { valor: 70_000 })))
    await comA1(a, s)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 1, 10_000)
    return (await notas(a, s.esc))[0]!
  }
  const execucao = async (r: Envelope) => {
    const id = (r as { execucao_id: string }).execucao_id
    const ver = async () => (await a.sql`select estado, saida, erro, cartao_id from execucao where id = ${id}`)[0]!
    return { id, ver, em: (estado: string) => esperar(async () => (await ver()).estado === estado, 20_000).catch(async () => { throw new Error(`esperava ${estado}: ${JSON.stringify(await ver())}`) }) }
  }

  it('só sai com o cartão de uma pessoa; sai uma vez, assinada, e a nota fica manifestada', async () => {
    const n = await comNota()
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'nao_realizada', justificativa: 'Mercadoria não foi entregue' }))
    await x.em('aguardando_cartao')
    expect(m.eventos.size).toBe(0)
    const cartao_id = (await x.ver()).cartao_id as string
    const [cartao] = await a.sql`select resumo_humano from cartao_aprovacao where id = ${cartao_id}`
    expect(cartao!.resumo_humano).toMatch(/Declarar operação não realizada: NF-e 1 de Empresa 11222333000181, R\$\s700,00, para Padaria Exemplo Ltda\. Não se desfaz\./)
    await a.motor.decidirCartao(s.admin, { cartao_id: cartao_id, decisao: 'aprovar' })
    await x.em('concluida')
    expect([...m.eventos.values()]).toEqual([{ tipo: '210240', documento: s.cnpj, justificativa: 'Mercadoria não foi entregue' }])
    expect((await x.ver()).saida).toMatchObject({ manifestacao: 'nao_realizada', protocolo: expect.stringMatching(/^891/) })
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('nao_realizada')
    expect((await dados(chamar('nota.obter', { nota_id: n.id }))).eventos).toHaveLength(1)
    // De novo: já está manifestada, nem cartão pede.
    const y = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'JA_MANIFESTADA' })
  })

  it('direto na estrutura, sem cartão, não sai; recusada no cartão ou pela SEFAZ, a nota não muda', async () => {
    const n = await comNota()
    await expect(a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada: { chave: n.chave, evento: 'confirmada', justificativa: null } }, s.admin)).rejects.toMatchObject({ codigo: 'DA_CIENCIA' })
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
    await x.em('aguardando_cartao')
    await a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id as string, decisao: 'recusar', comentario: 'vamos conferir antes' })
    await esperar(async () => ['cancelada', 'falhou', 'concluida'].includes((await x.ver()).estado as string), 10_000)
    m.estado.recusa_evento = { cStat: '596', xMotivo: 'Rejeicao: Evento apresentado fora do prazo' }
    const y = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'desconhecida' }))
    await y.em('aguardando_cartao')
    await a.motor.decidirCartao(s.admin, { cartao_id: (await y.ver()).cartao_id as string, decisao: 'aprovar' })
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'PRAZO_ENCERRADO', mensagem: expect.stringContaining('SEFAZ do estado') })
    // É resposta do órgão: não sobra nada para reprocessar nem dúvida para conferir.
    expect((await dados(chamar('conector.ver', {}))).parados).toEqual([])
    expect((await a.sql`select situacao, pode_ter_saido from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]).toEqual({ situacao: 'falhou', pode_ter_saido: false })
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('nenhuma')
    expect(m.eventos.size).toBe(0)
  })

  const aprovada = async (nota_id: string, evento = 'confirmada') => {
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id, evento }))
    await x.em('aguardando_cartao')
    await a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id as string, decisao: 'aprovar' })
    return x
  }
  const perguntas = () => m.pedidos('nfe').filter((p) => p.caminho === '/ws/nfeconsultaprotocolo4.asmx')
  const envios = () => m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento'))

  it('a resposta se perdeu: pergunta à SEFAZ da UF da nota, acha o evento e não envia de novo', async () => {
    const n = await comNota()
    m.estado.derrubar_evento = true
    const x = await aprovada(n.id)
    await x.em('concluida')
    expect((await x.ver()).saida).toMatchObject({ manifestacao: 'confirmada', protocolo: expect.stringMatching(/^891/) })
    expect([envios().length, perguntas().length, m.eventos.size]).toEqual([1, 1, 1])
    expect(perguntas()[0]!.cabecalhos.host).toBe('nfe.fazenda.sp.gov.br')
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
    expect(await errosDoEsquema('nfe/consSitNFe_v4.00.xsd', [...m.xmls.consSitNFe])).toEqual([])
    expect(await errosDoEsquema('nfe/retConsSitNFe_v4.00.xsd', [...m.xmls.retConsSitNFe])).toEqual([])
  })

  it('a UF ainda não recebeu o evento: repete o mesmo evento, que volta como repetido', async () => {
    const n = await comNota()
    Object.assign(m.estado, { uf_atrasada: true, derrubar_evento: true })
    const x = await aprovada(n.id)
    await x.em('concluida')
    expect([envios().length, perguntas().length, m.eventos.size]).toEqual([2, 1, 1])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  })

  it('alguém declarou outra coisa por fora: não passa por cima, e só sai se uma pessoa mandar', async () => {
    const n = await comNota()
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
    const porFora = procEventoNFe(compra(1, { valor: 70_000 })).replaceAll('110111', '210220').replaceAll(FORNECEDOR, (d, i, t: string) => (t.slice(i - 6, i) === '<CNPJ>' ? s.cnpj : d))
    m.registrar(n.chave as string, porFora.replace(/^<\?xml[^>]*>/, ''))
    const x = await aprovada(n.id)
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'RECUSADO', mensagem: expect.stringContaining('outra manifestação') })
    expect([envios().length, m.eventos.size]).toEqual([1, 0])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('nenhuma')
    m.estado.antes = () => null
    const [parado] = (await dados(chamar('conector.ver', {}))).parados
    expect(parado).toMatchObject({ tipo: 'envio', codigo: 'EM_DUVIDA' })
    await dados(chamar('rotina.reprocessar', { id: parado.id, confirmo_que_nao_saiu: true, motivo: 'a certa é a confirmação' }))
    await esperar(async () => m.eventos.size === 1)
    await esperar(async () => (await notas(a, s.esc))[0]!.manifestacao === 'confirmada')
  })

  it('recusa antes do cartão: nota de outro cliente, sem justificativa, CT-e e termo que não autoriza', async () => {
    const n = await comNota()
    m.publicar('cte', s.cnpj, 'procCTe_v4.00.xsd', procCTe({ remetente: FORNECEDOR, destinatario: s.cnpj, toma: '3', numero: 9, em: ha(1) }))
    a.relogio.passar(3700)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 2, 10_000)
    await a.sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '22333444000155', 'Mercado Dois', 'ativo', '2024-01-01', 'simples')`
    const erro = async (e: object) => {
      const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada', ...e }))
      await x.em('falhou')
      return ((await x.ver()).erro as { codigo: string }).codigo
    }
    expect(await Promise.all([erro({ cliente_id: 'c-2' }), erro({ evento: 'nao_realizada' }), erro({ nota_id: (await notas(a, s.esc))[0]!.id })])).toEqual(['NAO_ENCONTRADO', 'JUSTIFICATIVA_OBRIGATORIA', 'NAO_MANIFESTAVEL'])
    await a.sql`update credencial set servicos_autorizados = '{captura}' where escritorio_id = ${s.esc}`
    expect(await erro({})).toBe('CREDENCIAL')
  })
})

describe('o prazo da conclusiva: 90 dias da autorização, e o silêncio confirma', () => {
  const DIA = 86_400_000
  const comNotas = async (n: number) => {
    for (let i = 1; i <= n; i++) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(i)))
    await comA1(a, s)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === n, 10_000)
    return (await notas(a, s.esc)).map((x) => x.id as string)
  }
  const faltando = (id: string, dias: number) => a.sql`update nota set conclusiva_ate = ${new Date(Date.now() + dias * DIA + 3_600_000)} where id = ${id}`
  const semConclusao = async (e: object = {}) => (await dados(chamar('nota.listar_sem_conclusao', { cliente_id: s.cliente, ...e }))).notas as { nota_id: string; conclusiva: { nivel: string; dias_restantes: number; frase: string; aguardando_confirmacao: boolean } }[]
  const saude = () => dados(chamar('captura.saude', { cliente_id: s.cliente }))
  const avisos = async (prefixo: string) => (await a.sql`select titulo, corpo, prioridade from notificacao where escritorio_id = ${s.esc} and id like ${`${prefixo}%`} order by id`)

  it('conta da autorização, e não da emissão', async () => {
    const autorizada = new Date(Date.now() - DIA)
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1, { em: ha(20) })).replace(/<dhRecbto>[^<]+/, `<dhRecbto>${autorizada.toISOString().slice(0, 19)}-00:00`))
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe({ emitente: s.cnpj, destinatario: FORNECEDOR, numero: 2, em: ha(3) }))
    await comA1(a, s)
    await rodar(a, s.esc)
    await esperar(async () => (await notas(a, s.esc)).length === 2, 10_000)
    const [n] = (await dados(chamar('nota.listar_entradas', { cliente_id: s.cliente }))).notas
    expect(n.conclusiva).toMatchObject({ dias_restantes: 88, nivel: 'no_prazo', data_limite: new Date(Math.floor(autorizada.getTime() / 1000) * 1000 + 90 * DIA).toISOString() })
    // Na nota que o próprio cliente emitiu não há o que manifestar.
    expect((await dados(chamar('nota.listar_saidas', { cliente_id: s.cliente }))).notas[0].conclusiva).toBeNull()
  })

  it('lista por quem vence primeiro; pendente a 30 dias, urgente a 10; o "não reconheço" é urgente sempre', async () => {
    const [n1, n2, n3, n4] = (await comNotas(4)) as [string, string, string, string]
    await Promise.all([faltando(n1, 60), faltando(n2, 25), faltando(n3, 5), faltando(n4, -2)])
    expect((await semConclusao()).map((n) => [n.nota_id, n.conclusiva.nivel, n.conclusiva.dias_restantes])).toEqual([[n3, 'urgente', 5], [n2, 'pendente', 25], [n1, 'no_prazo', 60]])
    expect(await semConclusao({ prazo: 'encerrado' })).toMatchObject([{ nota_id: n4, conclusiva: { nivel: 'encerrado', dias_restantes: 0, frase: expect.stringContaining('conta como confirmada') } }])
    expect((await saude()).conclusivas).toMatchObject([{ cliente_id: s.cliente, pendentes: 1, urgentes: 1, nao_reconhecidas: 0 }])
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: true }))).toMatchObject({ mudou: true, conclusiva: { nivel: 'urgente', nao_reconhecida: true, dias_restantes: 60 } })
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: true }))).toMatchObject({ mudou: false })
    expect((await semConclusao({ so_nao_reconhecidas: true })).map((n) => n.nota_id)).toEqual([n1])
    expect((await saude()).conclusivas).toMatchObject([{ pendentes: 1, urgentes: 2, nao_reconhecidas: 1 }])
    expect(await eventosDe(a, s.esc, 'nota.marcar_nao_reconhecida')).toHaveLength(1)
    // A ronda avisa uma vez por dia o urgente e uma vez por semana o pendente.
    await a.c.ronda()
    await a.c.ronda()
    expect(await avisos('conclusiva-')).toMatchObject([{ prioridade: 'normal' }, { prioridade: 'urgente', titulo: expect.stringContaining('2 notas'), corpo: expect.stringContaining('não reconhece uma delas') }])
    // Desfeita a anotação, volta ao prazo. A que já passou não se marca, e nem cartão se oferece.
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: false }))).toMatchObject({ conclusiva: { nivel: 'no_prazo' } })
    const x = (await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n4, evento: 'desconhecida' })) as unknown as { execucao_id: string }
    const execucao = async () => (await a.sql`select estado, erro from execucao where id = ${x.execucao_id}`)[0]!
    await esperar(async () => (await execucao()).estado === 'falhou')
    expect((await execucao()).erro).toMatchObject({ codigo: 'PRAZO_VENCIDO', mensagem: expect.stringContaining('SEFAZ do estado') })
    expect(await a.sql`select 1 from cartao_aprovacao where escritorio_id = ${s.esc}`).toHaveLength(0)
    const o = await semearNotas(a)
    expect(await chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: true }, o.admin)).toMatchObject({ codigo: 'NAO_ENCONTRADO' })
    expect((await dados(chamar('nota.listar_sem_conclusao', {}, o.admin))).notas).toEqual([])
  })

  it('pagina a lista sem repetir nem pular, mesmo com o mesmo prazo', async () => {
    const ids = await comNotas(45)
    await a.sql`update nota set conclusiva_ate = ${new Date(Date.now() + 20 * DIA)} where escritorio_id = ${s.esc}`
    const vistos: string[] = []
    for (let depois_de: string | undefined, i = 0; i < 5; i++) {
      const p = await dados(chamar('nota.listar_sem_conclusao', { cliente_id: s.cliente, ...(depois_de ? { depois_de } : {}) }))
      vistos.push(...p.notas.map((n: { nota_id: string }) => n.nota_id))
      if (!(depois_de = p.proximo ?? undefined)) break
    }
    expect(vistos).toHaveLength(45)
    expect([...vistos].sort()).toEqual([...ids].sort())
  })

  it('manifestação em dúvida tem nome e prazo, não deixa pedir outra, e a pessoa conclui com o protocolo do portal', async () => {
    const [id] = await comNotas(1)
    await faltando(id!, 5)
    const [n] = await notas(a, s.esc)
    // O evento entrou, a resposta se perdeu e a consulta da UF está fora do ar.
    m.estado.derrubar_evento = true
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null)
    const entrada = { nota_id: id!, chave: n!.chave as string, evento: 'confirmada', justificativa: null }
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
    await expect(a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    const [duvida] = (await saude()).manifestacoes_em_duvida
    expect(duvida).toMatchObject({ nota_id: id, evento: 'confirmada', situacao: 'aguardando_confirmacao', frase: 'enviada, aguardando confirmação pela distribuição', conferir_a_partir_de: expect.any(String) })
    expect((await saude()).conclusivas).toEqual([])
    expect((await semConclusao())[0]!.conclusiva).toMatchObject({ aguardando_confirmacao: true, frase: 'enviada, aguardando confirmação pela distribuição' })
    const x = (await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: id, evento: 'desconhecida' })) as unknown as { execucao_id: string }
    await esperar(async () => (await a.sql`select erro from execucao where id = ${x.execucao_id}`)[0]!.erro?.codigo === 'MANIFESTACAO_EM_DUVIDA')
    a.relogio.passar(25 * 3600)
    await a.c.ronda()
    expect(await avisos('em-duvida:')).toHaveLength(1)
    const enviados = () => m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento')).length
    const antes = enviados()
    expect(await chamar('rotina.reprocessar', { id: duvida.id, saiu: { protocolo: '123' } })).toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    await dados(chamar('rotina.reprocessar', { id: duvida.id, saiu: { protocolo: '891260000012345' }, motivo: 'vi no portal' }))
    await esperar(async () => (await notas(a, s.esc))[0]!.manifestacao === 'confirmada')
    expect(enviados()).toBe(antes)
    expect((await dados(chamar('nota.obter', { nota_id: id }))).eventos).toMatchObject([{ protocolo: '891260000012345' }])
    expect((await saude()).manifestacoes_em_duvida).toEqual([])
    expect((await eventosDe(a, s.esc, 'rotina.reprocessar'))[0]!.texto).toContain('891260000012345')
  })

  it('a assinatura que falhou não deixa dúvida: nada saiu, e dá para pedir de novo', async () => {
    const [id] = await comNotas(1)
    const [n] = await notas(a, s.esc)
    const [c] = await a.sql`select id, cofre_ref from credencial where escritorio_id = ${s.esc} and situacao = 'ativa'`
    await a.sql`update credencial set cofre_ref = 'sem/cifrado' where id = ${c!.id}`
    const entrada = { nota_id: id!, chave: n!.chave as string, evento: 'confirmada', justificativa: null }
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
    const enviar = () => a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)
    await expect(enviar()).rejects.toThrow()
    expect((await a.sql`select situacao, pode_ter_saido from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]).toEqual({ situacao: 'falhou', pode_ter_saido: false })
    await a.sql`update credencial set cofre_ref = ${c!.cofre_ref} where id = ${c!.id}`
    expect(await enviar()).toMatchObject({ repetido: false })
    expect(m.eventos.size).toBe(1)
  })
})

describe('Consulta CNPJ', () => {
  const CNPJ = '33683111000280'
  const cadastro = { ni: CNPJ, tipoEstabelecimento: '2', nomeEmpresarial: 'SERVICO DE TESTE', nomeFantasia: '', situacaoCadastral: { codigo: '2', data: '2004-05-22', motivo: '' }, naturezaJuridica: { codigo: '2011', descricao: 'Empresa Pública' }, dataAbertura: '1967-06-30', cnaePrincipal: { codigo: '6204000', descricao: 'Consultoria em TI' }, cnaeSecundarias: [], endereco: { tipoLogradouro: 'AVENIDA', logradouro: 'UM', numero: '1', complemento: '', cep: '70836900', bairro: 'ASA NORTE', municipio: { codigo: '9701', descricao: 'BRASILIA' }, uf: 'DF' }, correioEletronico: '', capitalSocial: 106100486250, porte: '05', socios: [{ tipoSocio: '2', cpf: '12345678901', nome: 'FULANA DE TESTE', qualificacao: '16', dataInclusao: '2020-01-02' }] }
  const comSerpro = async () => {
    const d = await a.cofre.depositar(s.admin, { tipo: 'token_api', destino: 'serpro_cnpj', campos: { client_id: 'consumidor', client_secret: 'segredo-do-consumidor' } })
    await a.c.credenciais.vincular(s.admin, { credencial_id: d.id, servicos_autorizados: ['consultas'], termo_versao: 'v1' })
    await a.c.habilitar(s.admin, { conector: 'serpro_cnpj', aceita_termo: true })
  }

  it('paga uma vez, guarda 30 dias, mascara o CPF do sócio e respeita o teto', async () => {
    m.cadastros.set(CNPJ, cadastro)
    expect(await chamar('cadastro.consultar_cnpj', { cnpj: CNPJ })).toMatchObject({ resultado: 'erro', codigo: 'CONEXAO_INATIVA' })
    await comSerpro()
    const r = await dados(chamar('cadastro.consultar_cnpj', { cnpj: '33.683.111/0002-80', nivel: 'qsa' }))
    expect(r).toMatchObject({ encontrado: true, razao_social: 'SERVICO DE TESTE', situacao: 'ativa', matriz: false, nome_fantasia: null, custo_centavos: 86.83, cache: false, endereco: { logradouro: 'AVENIDA UM', municipio: 'BRASILIA' }, socios: [{ nome: 'FULANA DE TESTE', documento: '***.456.789-**' }] })
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: CNPJ, nivel: 'qsa' }))).toMatchObject({ custo_centavos: 0, cache: true })
    expect(m.pedidos('serpro').filter((p) => p.caminho !== '/token')).toHaveLength(1)
    // Nem o CPF inteiro fica no banco.
    expect(JSON.stringify(await a.sql`select resposta from conexao_cache where escritorio_id = ${s.esc}`)).not.toContain('12345678901')
    await a.c.mudarTeto(s.admin, { conector: 'serpro_cnpj', teto_centavos: 100 })
    expect(await chamar('cadastro.consultar_cnpj', { cnpj: '11222333000181' })).toMatchObject({ resultado: 'erro', codigo: 'TETO_CUSTO' })
    expect(await chamar('cadastro.consultar_cnpj', { cnpj: '11222333000182' })).toMatchObject({ codigo: 'ENTRADA_INVALIDA', campo: 'cnpj' })
  })

  it('o cadastro é o mesmo para todos os clientes: a resposta guardada serve a outro', async () => {
    m.cadastros.set(CNPJ, cadastro)
    await comSerpro()
    const consultar = (cliente_id: string | null) => a.c.chamar({ escritorio_id: s.esc, conector: 'serpro_cnpj', capacidade: 'cnpj.basica', cliente_id, entrada: { cnpj: CNPJ } })
    expect(await consultar(s.cliente)).toMatchObject({ cache: false })
    expect(await consultar(null)).toMatchObject({ cache: true, custo_centavos: 0 })
  })

  it('a fonte gratuita vem antes; fora do ar ou sem o CNPJ, segue para a paga', async () => {
    m.cadastros.set(CNPJ, cadastro)
    await comSerpro()
    const doAberto = { encontrado: true, cnpj: CNPJ, razao_social: 'DOS DADOS ABERTOS' } as CadastroCnpj
    aberta = () => Promise.resolve(doAberto)
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: CNPJ }))).toMatchObject({ razao_social: 'DOS DADOS ABERTOS', custo_centavos: 0 })
    expect(m.pedidos('serpro')).toHaveLength(0)
    aberta = () => Promise.reject(new Error('fora do ar'))
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: CNPJ }))).toMatchObject({ razao_social: 'SERVICO DE TESTE', custo_centavos: 65.91 })
    aberta = null
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: '11222333000181' }))).toMatchObject({ encontrado: false })
  })

  it('gasta do teto, então não é leitura: nem o MCP a anuncia assim, e só uma pessoa refaz a que ainda vale', async () => {
    m.cadastros.set(CNPJ, cadastro)
    await comSerpro()
    expect(ferramentasDeNotas(() => null as never).find((f) => f.nome === 'cadastro.consultar_cnpj')!.meta.nivel).toBe('executar')
    await a.sql`insert into integrante (escritorio_id, id, tipo, setor, nome_exibido, canal_aviso, situacao) values (${s.esc}, 'i-notas', 'padrao_setor', 'notas', 'Notas', 'chat', 'ativo')`
    const robo = await integrante(a, s.esc, 'i-notas')
    expect(await chamar('cadastro.consultar_cnpj', { cnpj: CNPJ, atualizar: { motivo: 'quero de novo' } }, robo)).toMatchObject({ resultado: 'negado' })
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: CNPJ, atualizar: { motivo: 'cliente contestou' } }))).toMatchObject({ custo_centavos: 65.91 })
  })

  it('CNPJ com letra: aceita com máscara e minúscula, e pergunta com as letras', async () => {
    m.cadastros.set('12ABC34501DE35', { ...cadastro, ni: '12ABC34501DE35' })
    await comSerpro()
    expect(await dados(chamar('cadastro.consultar_cnpj', { cnpj: '12.abc.345/01de-35' }))).toMatchObject({ encontrado: true, cnpj: '12ABC34501DE35' })
    for (const ruim of ['12.ABC.345/01DE-36', '12345678901234', '00000000000000']) expect(await chamar('cadastro.consultar_cnpj', { cnpj: ruim })).toMatchObject({ codigo: 'ENTRADA_INVALIDA', campo: 'cnpj' })
  })
})

it('o integrante de Notas pede a manifestação, mas quem decide o cartão é uma pessoa', async () => {
  await a.sql`insert into integrante (escritorio_id, id, tipo, setor, nome_exibido, canal_aviso, situacao) values (${s.esc}, 'i-notas', 'padrao_setor', 'notas', 'Notas', 'chat', 'ativo')`
  m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
  await comA1(a, s)
  await rodar(a, s.esc)
  await esperar(async () => (await notas(a, s.esc)).length === 1, 10_000)
  const ctx = await integrante(a, s.esc, 'i-notas')
  const r = await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: (await notas(a, s.esc))[0]!.id, evento: 'confirmada' }, ctx)
  const id = (r as { execucao_id: string }).execucao_id
  await esperar(async () => (await a.sql`select estado from execucao where id = ${id}`)[0]?.estado === 'aguardando_cartao', 15_000)
  const [e] = await a.sql`select cartao_id from execucao where id = ${id}`
  await expect(a.motor.decidirCartao(ctx, { cartao_id: e!.cartao_id as string, decisao: 'aprovar' })).rejects.toThrow()
  expect(m.eventos.size).toBe(0)
})
