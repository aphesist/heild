import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, comPrazoDoPedido, desistirDaExecucaoParada, hashDe, PortaEventos, type ContextoExec, type Envelope } from '@heild/processos'
import type { CadastroCnpj } from '../src/index.ts'
import { ferramentasDeNotas } from '../src/ferramentas.ts'
import { avisarPrazos, conclusivaAte, prazoDaConclusiva } from '../src/prazo.ts'
import { adulterarCartao, cartao } from '../../cofre/testes/ambiente.ts'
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
    // O tempo do pedido acabou: desiste antes de gravar, em vez de mandar a captura depois de responder o erro.
    for (const nome of ['notas.capturar_agora', 'notas.forcar_captura']) {
      const tarde = await new Promise((ok) => comPrazoDoPedido({ ate: 0, consulta_ms: 0, livre: () => false }, () => void chamar(nome, { cliente_id: s.cliente }).then(ok, ok)))
      expect(tarde).toMatchObject({ codigo: 'SERVICO_INDISPONIVEL' })
    }
    expect(m.pedidos('nfe')).toHaveLength(antes)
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
    expect(await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(5) }))).toMatchObject({ completa: false, buracos: [], alertas: [expect.stringContaining('captura do escritório (autXML) não está ligada'), expect.stringContaining('só guarda 90 dias'), expect.stringContaining('só guarda 90 dias'), expect.stringContaining('sem a receita declarada')] })
    // Sem a captura do escritório, nota emitida falta sem deixar buraco: nenhum mês é dado como completo.
    await a.sql`update conexao_cursor set primeira_consulta_em = now() - interval '400 days' where escritorio_id = ${s.esc}`
    expect(await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(3) }))).toMatchObject({ completa: false, alertas: [expect.stringContaining('autXML'), expect.stringContaining('sem a receita declarada')] })
    const escritorio = `${s.cnpj.slice(0, 8)}000271`.replace(/^../, '55')
    await a.sql`update escritorio set cnpj = ${escritorio} where id = ${s.esc}`
    await comA1(a, s, { tipo: 'ecnpj_escritorio', cnpj: escritorio, servicos: ['captura'] })
    await rodar(a, s.esc)
    await a.sql`update conexao_cursor set primeira_consulta_em = now() - interval '400 days' where escritorio_id = ${s.esc}`
    const r = await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(2), receita_declarada_centavos: 6_000 }))
    expect(r).toMatchObject({ completa: false, notas: 6, so_resumo: 1, saidas_centavos: 5_000, alertas: [expect.stringContaining('Nenhuma NF-e de saída deste cliente chegou pela captura do escritório')], receita: { diferenca_centavos: 1_000 } })
    expect(r.buracos).toEqual([{ modelo: 'nfe', serie: '1', de: '9', ate: '9', faltam: 1 }, { modelo: 'nfe', serie: '1', de: '12', ate: '14', faltam: 3 }])
    // A nota do dia 28 é a última que chegou, e nada diz se houve outra depois dela: só a receita declarada prova que não.
    const marco = (receita?: number) => dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(3), ...(receita === undefined ? {} : { receita_declarada_centavos: receita }) }))
    expect(await marco()).toMatchObject({ completa: false, saidas_completas: false, buracos: [], receita: null, alertas: [expect.stringContaining('A última nota emitida pode faltar sem deixar buraco'), expect.stringContaining('Nenhuma NF-e de saída')] })
    expect(await marco(3_000)).toMatchObject({ completa: false, buracos: [], receita: { diferenca_centavos: 2_000 }, alertas: [expect.stringContaining('Nenhuma NF-e de saída')] })
    expect(await marco(1_000)).toMatchObject({ completa: true, saidas_completas: true, buracos: [], alertas: [] })
    await a.sql`update nota set origem = 'nfe_autxml' where escritorio_id = ${s.esc} and numero = '8'`
    expect(await marco(3_000)).toMatchObject({ completa: false, alertas: [] })
    await a.sql`update conexao_cursor set situacao = 'morta', ultima_falha_texto = 'O órgão recusou.' where escritorio_id = ${s.esc} and capacidade = 'nfe.distribuir_autxml'`
    expect(await marco(1_000)).toMatchObject({ completa: false, alertas: [expect.stringContaining('NF-e de saída (autXML do escritório)')] })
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

  it('conexão no ambiente de teste aparece em toda tela: o que chega dela não é nota de verdade', async () => {
    await comA1(a, s)
    await rodar(a, s.esc)
    expect(JSON.stringify(await dados(chamar('captura.saude', { cliente_id: s.cliente })))).not.toContain('ambiente de teste')
    await a.sql`delete from conexao_item where escritorio_id = ${s.esc}`
    await a.sql`update conexao set ambiente = 'teste' where escritorio_id = ${s.esc} and conector_id = 'nfe_distribuicao'`
    const { capturas } = await dados(chamar('captura.saude', { cliente_id: s.cliente, so_com_problema: true }))
    expect(capturas).toMatchObject([{ capacidade: 'nfe.distribuir', ambiente: 'teste', frase: expect.stringMatching(/^ambiente de teste, sem nota de verdade: captura ok/) }])
    const p = await dados(chamar('perfil_captura.obter', { cliente_id: s.cliente }))
    expect(p.documentos[0]).toMatchObject({ documento: 'nfe_entrada', ambiente: 'teste' })
    expect(p.frase).toMatch(/^NF-e entradas: A1 ambiente de teste/)
    expect((await dados(chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: mesPassado(1), receita_declarada_centavos: 0 }))).alertas).toContainEqual(expect.stringContaining('Captura de NF-e no ambiente de teste'))
  })

  it('quem não é de Notas não lê nem captura', async () => {
    const fiscal = await pessoa(a.sql, s.esc, 'u-ana', 'tela')
    expect(await chamar('nota.listar_entradas', { cliente_id: s.cliente }, fiscal)).toMatchObject({ resultado: 'negado' })
    expect(await chamar('notas.capturar_agora', { cliente_id: s.cliente }, fiscal)).toMatchObject({ resultado: 'negado' })
    // Desligar a captura é decisão de pessoa: o integrante não faz, nem a pedido de quem pode.
    await a.sql`insert into integrante (escritorio_id, id, tipo, setor, nome_exibido, canal_aviso, situacao) values (${s.esc}, 'i-notas', 'padrao_setor', 'notas', 'Notas', 'chat', 'ativo')`
    const robo = await integrante(a, s.esc, 'i-notas')
    expect(await chamar('notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: false }, robo)).toMatchObject({ resultado: 'negado', motivo: expect.stringContaining('só uma pessoa') })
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

  /** O que outro programa registrou na SEFAZ para a nota 1: tipo, e dia do registro. */
  const porFora = (tipo: string, em = ha(1)) => procEventoNFe(compra(1, { valor: 70_000 }), em).replaceAll('110111', tipo).replaceAll(FORNECEDOR, (d, i, t: string) => (t.slice(i - 6, i) === '<CNPJ>' ? s.cnpj : d)).replace(/^<\?xml[^>]*>/, '')
  const parados = async () => (await dados(chamar('conector.ver', {}))).parados as { id: string; codigo: string; codigo_externo: string; texto: string }[]
  const linhaDoEnvio = async () => (await a.sql`select situacao, pode_ter_saido, resolucao from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]!

  it('antes do primeiro envio a SEFAZ é perguntada: com o contrário lá, nada sai; com a mesma lá, nada se repete', async () => {
    const n = await comNota()
    m.registrar(n.chave as string, porFora('210220'))
    const x = await aprovada(n.id)
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'RECUSADO', mensagem: expect.stringMatching(/desconhecimento da operação \(\d\d\/\d\d\/\d{4}\)\. Nada foi enviado/) })
    expect([envios().length, m.eventos.size]).toEqual([0, 0])
    // Nada saiu: não é dúvida, e não há o que mandar repetir.
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect(await parados()).toEqual([])
    // O que se quer registrar já é o que está lá: conclui com o protocolo de lá.
    const y = await aprovada(n.id, 'desconhecida')
    await y.em('concluida')
    expect(envios()).toHaveLength(0)
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('desconhecida')
  })

  it('a mesma já estava lá, mas outra veio depois: não conta como feita', async () => {
    const n = await comNota()
    m.registrar(n.chave as string, porFora('210200', ha(2)))
    m.registrar(n.chave as string, porFora('210220', ha(1)))
    const x = await aprovada(n.id)
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'RECUSADO', mensagem: expect.stringContaining('desconhecimento') })
    expect(envios()).toHaveLength(0)
  })

  it('duas conclusivas na mesma nota: vale a registrada por último, na ordem em que chegarem', async () => {
    const n = await comNota()
    const manifestacao = async () => (await notas(a, s.esc))[0]!.manifestacao
    const chega = async (tipo: string, em: string) => {
      m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', porFora(tipo, em))
      a.relogio.passar(3700)
      await rodar(a, s.esc)
      await esperar(async () => (await a.sql`select 1 from nota_evento where chave = ${n.chave} and tipo = ${tipo} and escritorio_id = ${s.esc}`).length === 1, 10_000)
    }
    await chega('210220', ha(1))
    await chega('210200', ha(2))
    expect(await manifestacao()).toBe('desconhecida')
    await chega('210240', ha(0))
    expect(await manifestacao()).toBe('nao_realizada')
  })

  const chegaComData = async (chave: string, tipo: string, em: string) => {
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', porFora(tipo, em))
    a.relogio.passar(3700)
    await rodar(a, s.esc)
    await esperar(async () => (await a.sql`select 1 from nota_evento where chave = ${chave} and tipo = ${tipo} and escritorio_id = ${s.esc} and registrado_em is not null`).length === 1, 10_000)
  }
  const estadoDaNota = async () => (await a.sql`select manifestacao, manifestacao_em from nota where escritorio_id = ${s.esc}`)[0]!

  it('573 não diz quando foi: o registro fica sem data, não vence um contrário datado, e a data certa refaz a conta', async () => {
    const n = await comNota()
    Object.assign(m.estado, { uf_atrasada: true, derrubar_evento: true })
    const x = await aprovada(n.id)
    await x.em('concluida')
    expect(await estadoDaNota()).toEqual({ manifestacao: 'confirmada', manifestacao_em: null })
    const nosso = async () => (await a.sql`select registrado_em, protocolo from nota_evento where escritorio_id = ${s.esc} and tipo = '210200'`)[0]!
    expect(await nosso()).toMatchObject({ registrado_em: null })
    await chegaComData(n.chave as string, '210220', ha(1))
    expect(await estadoDaNota()).toEqual({ manifestacao: 'desconhecida', manifestacao_em: new Date(ha(1)) })
    // O nosso volta pela distribuição, com a data e o protocolo do órgão, e é o mais novo.
    await chegaComData(n.chave as string, '210200', ha(0))
    expect(await estadoDaNota()).toEqual({ manifestacao: 'confirmada', manifestacao_em: new Date(ha(0)) })
    expect(await nosso()).toEqual({ registrado_em: new Date(ha(0)), protocolo: expect.stringMatching(/^\d{15}$/) })
    // Depois de datado, o evento não muda mais: nem o worker reescreve.
    await expect(a.sql`update nota_evento set registrado_em = now() where escritorio_id = ${s.esc} and tipo = '210200'`).rejects.toMatchObject({ code: '42501' })
  })

  const direto = async (n: { id: string; chave: unknown }, evento = 'confirmada') => {
    const entrada = { nota_id: n.id, chave: n.chave as string, evento, justificativa: null }
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
    return a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)
  }

  it('o contrário que só a captura trouxe também impede, com a mesma recusa da SEFAZ; e o que chega durante a pergunta, idem', async () => {
    const n = await comNota()
    // A UF ainda não mostra, e o Ambiente Nacional já entregou.
    m.estado.uf_atrasada = true
    await chegaComData(n.chave as string, '210220', ha(1))
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'RECUSADO', codigo_externo: '210220', message: expect.stringContaining('desconhecimento da operação') })
    expect(perguntas()).toHaveLength(0)
    await a.sql`delete from nota_evento where escritorio_id = ${s.esc}`
    await a.sql`update nota set manifestacao = 'nenhuma', manifestacao_em = null where escritorio_id = ${s.esc}`
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? (void a.sql`insert into nota_evento (escritorio_id, cliente_id, chave, tipo, registrado_em) values (${s.esc}, ${s.cliente}, ${n.chave as string}, '210240', now())`.then(() => null), { atraso_ms: 300 }) : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'RECUSADO', codigo_externo: '210240' })
    expect(perguntas()).toHaveLength(1)
    expect(envios()).toHaveLength(0)
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
  })

  it('o envio está em dúvida e o contrário chega pela captura: não sai sem a pessoa ver a recusa', async () => {
    const n = await comNota()
    m.estado.uf_atrasada = true
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'em_duvida', pode_ter_saido: true })
    m.estado.antes = () => null
    await chegaComData(n.chave as string, '210220', ha(0))
    const saiu = envios().length
    const { id } = (await parados())[0]!
    const parar = () => esperar(async () => (await linhaDoEnvio()).situacao === 'em_duvida' && (await parados())[0]?.codigo_externo === '210220')
    await dados(chamar('rotina.reprocessar', { id, confirmo_que_nao_saiu: true, motivo: 'não achei no portal' }))
    await parar()
    // A API tomada grava a decisão sem dizer a recusa: o worker compara, e não sai.
    await a.sql`update conexao_execucao set situacao = 'na_fila', proxima_em = now() - interval '1 second', codigo_externo = '210220', resolucao = '{"saiu": false}' where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
    await a.c.pedido({ escritorio_id: s.esc, execucao_id: id.slice('envio:'.length) })
    await parar()
    expect(envios()).toHaveLength(saiu)
    await dados(chamar('rotina.reprocessar', { id, confirmo_que_nao_saiu: true, recusa_vista: '210220', motivo: 'a certa é a confirmação' }))
    await esperar(async () => (await linhaDoEnvio()).situacao === 'ok')
    expect(envios()).toHaveLength(saiu + 1)
  })

  it('a SEFAZ fora do ar na primeira pergunta: nada sai, nada fica em dúvida, e dá para pedir de novo', async () => {
    const n = await comNota()
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'falhou', pode_ter_saido: false })
    expect([envios().length, m.eventos.size]).toEqual([0, 0])
    m.estado.antes = () => null
    expect(await direto(n as never)).toMatchObject({ repetido: false })
    expect(envios()).toHaveLength(1)
  })

  it('conta a conclusiva da filial; evento que não dá para ler e nota cancelada param antes de enviar', async () => {
    const n = await comNota()
    // Quem assinou foi outra filial da mesma empresa: é o mesmo destinatário.
    m.registrar(n.chave as string, porFora('210220').replaceAll(`<CNPJ>${s.cnpj}</CNPJ>`, `<CNPJ>${s.cnpj.slice(0, 8)}000292</CNPJ>`))
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'RECUSADO', codigo_externo: '210220' })
    const noFormato = new Set(m.xmls.retConsSitNFe)
    for (const estragar of [(x: string) => x.replace(/<CNPJ>\d{14}<\/CNPJ>/, ''), (x: string) => x.replace('<tpEvento>210220</tpEvento>', '')]) {
      m.limpar()
      m.registrar(n.chave as string, estragar(porFora('210220')))
      await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'ESQUEMA_EXTERNO' })
    }
    // Estas saíram do formato de propósito: não entram na conferência contra o XSD.
    for (const r of m.xmls.retConsSitNFe) if (!noFormato.has(r)) m.xmls.retConsSitNFe.delete(r)
    m.limpar()
    m.estado.consulta = { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' }
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'RECUSADO', codigo_externo: '101', message: expect.stringContaining('cancelada na SEFAZ') })
    expect(envios()).toHaveLength(0)
  })

  it('recusa que não é registro contrário nunca vira envio: vista por uma pessoa, encerra a dúvida', async () => {
    const n = await comNota()
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    m.estado.consulta = { cStat: '217', xMotivo: 'NF-e nao consta na base de dados da SEFAZ' }
    const saiu = envios().length
    const { id } = (await parados())[0]!
    await dados(chamar('rotina.reprocessar', { id, confirmo_que_nao_saiu: true, motivo: 'não achei no portal' }))
    await esperar(async () => (await linhaDoEnvio()).situacao === 'em_duvida' && (await parados())[0]?.codigo_externo === '217')
    await a.sql`update nota set conclusiva_ate = now() + interval '5 days' where id = ${n.id}`
    const prazo = async () => (await dados(chamar('nota.listar_sem_conclusao', {}))).notas[0].conclusiva
    expect(await prazo()).toMatchObject({ aguardando_confirmacao: true })
    await dados(chamar('rotina.reprocessar', { id, confirmo_que_nao_saiu: true, recusa_vista: '217', motivo: 'a nota não existe' }))
    await esperar(async () => (await linhaDoEnvio()).pode_ter_saido === false)
    expect(envios()).toHaveLength(saiu)
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'falhou' })
    // Acabou a dúvida: a nota volta ao prazo e ao alarme, e um cartão novo anda.
    expect(await parados()).toEqual([])
    expect(await prazo()).toMatchObject({ aguardando_confirmacao: false, nivel: 'urgente' })
    expect((await dados(chamar('captura.saude', {}))).manifestacoes_em_duvida).toEqual([])
    await comEscritorio(a.sql, s.esc, (tx) => avisarPrazos(tx, new Date()))
    expect(await a.sql`select 1 from notificacao where escritorio_id = ${s.esc} and id like 'conclusiva-urgente:%'`).toHaveLength(1)
    m.estado.consulta = { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' }
    const x = await aprovada(n.id)
    await x.em('concluida')
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  })

  /** O envio que saiu e ficou sem resposta, com a SEFAZ da UF respondendo de novo. */
  const emDuvida = async () => {
    const n = await comNota()
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    return n
  }
  /** A pessoa confirma sempre a recusa que está na tela, até não haver mais nenhuma em dúvida. */
  const confirmando = async () => {
    const vistas: string[] = []
    for (let i = 0; i < 5; i++) {
      const l = await linhaDoEnvio()
      if (!l.pode_ter_saido && l.situacao !== 'em_andamento' && l.situacao !== 'na_fila') return { vistas, fim: l.situacao as string }
      const [p] = await parados()
      // Antes da primeira pergunta, o que está na tela é a queda, e não uma recusa.
      const recusa = p!.codigo_externo === 'FALHA_DE_REDE' ? null : p!.codigo_externo
      if (recusa) vistas.push(recusa)
      await dados(chamar('rotina.reprocessar', { id: p!.id, confirmo_que_nao_saiu: true, ...(recusa ? { recusa_vista: recusa } : {}), motivo: 'a certa é a confirmação' }))
      await esperar(async () => !['na_fila', 'em_andamento'].includes((await linhaDoEnvio()).situacao as string))
    }
    return { vistas, fim: 'não acabou' }
  }

  it('nota cancelada que tem uma contrária: a recusa é a do cancelamento, e ninguém passa por cima', async () => {
    const n = await emDuvida()
    m.registrar(n.chave as string, porFora('210220'))
    m.estado.consulta = { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' }
    const saiu = envios().length
    expect(await confirmando()).toEqual({ vistas: ['101'], fim: 'falhou' })
    expect(envios()).toHaveLength(saiu)
  })

  it('nota que já está cancelada aqui: não sai, mesmo que a SEFAZ da UF ainda diga o contrário', async () => {
    const n = await emDuvida()
    await a.sql`update nota set situacao = 'cancelada' where id = ${n.id}`
    m.registrar(n.chave as string, porFora('210220'))
    const saiu = envios().length
    // A UF mostra a contrária; a pessoa manda passar por cima; o cancelamento, que é nosso, segura.
    const r = await confirmando()
    expect(r.vistas).toEqual(['210220'])
    expect(r.fim).toBe('morta')
    const [p] = await parados()
    expect(p).toMatchObject({ codigo_externo: '101', texto: expect.stringContaining('cancelada na SEFAZ') })
    // Vista, ela encerra: não fica nada parado.
    await dados(chamar('rotina.reprocessar', { id: p!.id, confirmo_que_nao_saiu: true, recusa_vista: '101', motivo: 'foi cancelada' }))
    await esperar(async () => (await linhaDoEnvio()).situacao === 'falhou')
    expect(await parados()).toEqual([])
    expect(envios()).toHaveLength(saiu)
    // Sem nada em dúvida, nem se pergunta.
    const quantas = perguntas().length
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'RECUSADO', codigo_externo: '101' })
    expect(perguntas()).toHaveLength(quantas)
  })

  for (const [caso, preparar, esperado, sai] of [
    ['a nota não consta', () => void (m.estado.consulta = { cStat: '217', xMotivo: 'NF-e nao consta na base de dados da SEFAZ' }), { vistas: ['217'], fim: 'falhou' }, 0],
    ['a nota foi cancelada', () => void (m.estado.consulta = { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' }), { vistas: ['101'], fim: 'falhou' }, 0],
    ['há a do banco e mais uma', (chave: string) => (m.registrar(chave, porFora('210220')), m.registrar(chave, porFora('210240', ha(0)))), { vistas: ['210220,210240'], fim: 'ok' }, 1],
  ] as [string, (chave: string) => void, object, number][])
    it(`o banco tem uma contrária e a UF responde outra coisa (${caso}): a dúvida acaba`, async () => {
      const n = await emDuvida()
      m.estado.uf_atrasada = true
      await chegaComData(n.chave as string, '210220', ha(1))
      m.estado.uf_atrasada = false
      preparar(n.chave as string)
      const saiu = envios().length
      expect(await confirmando()).toEqual(esperado)
      expect(envios()).toHaveLength(saiu + sai)
    })

  it('o banco tem uma contrária e a UF tem outra: o que já foi visto soma, e as duas não se revezam', async () => {
    const n = await emDuvida()
    m.estado.uf_atrasada = true
    await chegaComData(n.chave as string, '210240', ha(1))
    m.estado.uf_atrasada = false
    m.registrar(n.chave as string, porFora('210220', ha(0)))
    const saiu = envios().length
    // A UF responde antes; vista a dela, quem segura é a do banco; vista também esta, sai.
    expect(await confirmando()).toEqual({ vistas: ['210220'], fim: 'morta' })
    const [p] = await parados()
    expect(p!.codigo_externo).toBe('210240')
    expect(envios()).toHaveLength(saiu)
    await dados(chamar('rotina.reprocessar', { id: p!.id, confirmo_que_nao_saiu: true, recusa_vista: '210240', motivo: 'a certa é a confirmação' }))
    await esperar(async () => (await linhaDoEnvio()).situacao === 'ok')
    expect(envios()).toHaveLength(saiu + 1)
    expect((await a.sql`select recusas_vistas from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]).toEqual({ recusas_vistas: [] })
  })

  /** A confirmada entrou no Ambiente Nacional e a resposta se perdeu; a UF responde 217 e a pessoa encerra. */
  const encerradaSemProva = async () => {
    const n = await comNota()
    m.estado.derrubar_evento = true
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.derrubar_evento = false
    m.ufSemEventos(n.chave as string)
    m.estado.consulta = { cStat: '217', xMotivo: 'NF-e nao consta na base de dados da SEFAZ' }
    expect(await confirmando()).toEqual({ vistas: ['217'], fim: 'falhou' })
    m.estado.consulta = { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' }
    return n
  }
  const cartaoDe = async (id: string) => (await a.sql`select c.id, c.resumo_humano, c.extras from cartao_aprovacao c join execucao e on e.escritorio_id = c.escritorio_id and e.cartao_id = c.id where e.id = ${id}`)[0]!

  it('o que foi encerrado com 217 pode ter entrado: o cartão do outro ato diz isso na primeira linha, e a nota guarda', async () => {
    const n = await encerradaSemProva()
    expect((await dados(chamar('nota.obter', { nota_id: n.id }))).envios_sem_prova).toMatchObject([{ evento: 'confirmada', recusa: '217', encerrado_por: expect.any(String), frase: expect.stringMatching(/confirmação da operação.*\d\d\/\d\d\/\d{4} por .*217.*sem prova de que não entrou/) }])
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'desconhecida' }))
    await x.em('aguardando_cartao')
    const c = await cartaoDe(x.id)
    expect((c.resumo_humano as string).split('\n')[0]).toMatch(/^Atenção: Um envio de confirmação da operação .*sem prova de que não entrou\.$/)
    expect((c.extras as { cartoes: object[] }).cartoes[0]).toMatchObject({ tipo: 'aviso', titulo: 'Outro ato desta nota pode já estar registrado' })
    await a.motor.decidirCartao(s.admin, { cartao_id: c.id as string, decisao: 'recusar', comentario: 'vou conferir no portal' })
    // O mesmo ato não é contrário: o aviso está no cartão, e não na frente do resumo.
    const y = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
    await y.em('aguardando_cartao')
    expect((await cartaoDe(y.id)).resumo_humano).toMatch(/^Confirmar a operação/)
  })

  it('o que foi encerrado sem prova e aparece depois pela captura conclui, e o aviso some', async () => {
    const n = await encerradaSemProva()
    await chegaComData(n.chave as string, '210200', ha(0))
    expect(await linhaDoEnvio()).toMatchObject({ situacao: 'ok', pode_ter_saido: false })
    expect((await dados(chamar('nota.obter', { nota_id: n.id }))).envios_sem_prova).toEqual([])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  })

  it('o cartão aberto antes do encerramento sem prova não é aprovado sem dizer isso', async () => {
    const n = await comNota()
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'desconhecida' }))
    await x.em('aguardando_cartao')
    // O pedido anterior, retomado enquanto este esperava, saiu e foi encerrado.
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : null)
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.antes = () => null
    m.estado.consulta = { cStat: '217', xMotivo: 'NF-e nao consta na base de dados da SEFAZ' }
    expect(await confirmando()).toMatchObject({ fim: 'falhou' })
    const saiu = envios().length
    await expect(a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id as string, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_DESATUALIZADO' })
    expect(envios()).toHaveLength(saiu)
  })

  it('passar por cima do que já estava registrado não tem efeito, e quem mandou fica sabendo', async () => {
    const n = await comNota()
    // O nosso entrou no Ambiente Nacional e a resposta se perdeu; a UF só mostra o contrário, de outro programa.
    m.estado.derrubar_evento = true
    await expect(direto(n as never)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.derrubar_evento = false
    m.ufSemEventos(n.chave as string)
    m.registrar(n.chave as string, porFora('210220', ha(0)))
    const avisos = () => a.sql`select titulo, corpo, prioridade from notificacao where escritorio_id = ${s.esc} and id like 'manifestacao-sem-efeito:%'`
    expect(await confirmando()).toEqual({ vistas: ['210220'], fim: 'ok' })
    expect(await avisos()).toMatchObject([{ prioridade: 'urgente', titulo: expect.stringContaining('não teve efeito'), corpo: expect.stringMatching(/já tinha a confirmação da operação.*desconhecimento da operação/) }])
  })

  it('a SEFAZ fora do ar em todas as tentativas: o cartão novo é recusado antes de existir, e retomar a primeira conclui', async () => {
    const n = await comNota()
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null)
    const x = await aprovada(n.id)
    // A fila espera cada vez mais entre as tentativas: o teste não.
    await esperar(async () => {
      await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
      return (await x.ver()).estado === 'falhou'
    }, 30_000)
    expect((await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc}`)[0]).toEqual({ estado: 'reservado' })
    m.estado.antes = () => null
    const y = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
    await y.em('falhou')
    expect(await y.ver()).toMatchObject({ cartao_id: null, erro: { codigo: 'RETOMAR_ANTERIOR', mensagem: expect.stringContaining(x.id) } })
    // O ato oposto é outro envio: chega ao cartão, e quem decide vê a nota.
    const z = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'desconhecida' }))
    await z.em('aguardando_cartao')
    await a.motor.decidirCartao(s.admin, { cartao_id: (await z.ver()).cartao_id as string, decisao: 'recusar', comentario: 'era a confirmação' })
    await a.motor.retomar(s.admin, x.id)
    await x.em('concluida')
    expect(m.eventos.size).toBe(1)
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  }, 90_000)

  const TEXTO = { velho: 'Mercadoria recusada na entrega', novo: 'Pedido cancelado antes do embarque' }
  /** A "não realizada" foi aprovada e parou: com a SEFAZ fora na pergunta, nada saiu. */
  const paradaSemSair = async (cair: 'pergunta' | 'envio' = 'pergunta') => {
    const n = await comNota()
    m.estado.antes = (p) => (cair === 'pergunta' ? (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null) : p.caminho.includes('RecepcaoEvento') ? { derrubar: true } : /nfeconsulta/i.test(p.caminho) && envios().length ? { status: 503 } : null)
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'nao_realizada', justificativa: TEXTO.velho }))
    await x.em('aguardando_cartao')
    await a.motor.decidirCartao(s.admin, { cartao_id: (await x.ver()).cartao_id as string, decisao: 'aprovar' })
    await esperar(async () => {
      await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
      return (await x.ver()).estado === 'falhou'
    }, 30_000)
    m.estado.antes = () => null
    return { n, x }
  }
  const pedirDeNovo = async (nota_id: string, e: object = {}, quem?: Parameters<typeof chamar>[2]) => execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id, evento: 'nao_realizada', justificativa: TEXTO.novo, ...e }, quem))

  it('corrigir a justificativa da que parou sem sair: a mensagem diz qual texto a antiga envia, e desistir dela libera o pedido', async () => {
    const { n, x } = await paradaSemSair()
    const y = await pedirDeNovo(n.id)
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'RETOMAR_ANTERIOR', mensagem: expect.stringMatching(new RegExp(`${TEXTO.velho}.*desistir_da_parada`)) })
    const z = await pedirDeNovo(n.id, { desistir_da_parada: true })
    await z.em('aguardando_cartao')
    expect(await x.ver()).toMatchObject({ estado: 'cancelada', erro: { codigo: 'DESISTIU' } })
    await expect(a.motor.retomar(s.admin, x.id)).rejects.toMatchObject({ codigo: 'EXECUCAO_NAO_RETOMAVEL' })
    expect(((await cartaoDe(z.id)).extras as { cartoes: object[] }).cartoes[0]).toMatchObject({ tipo: 'aviso', titulo: 'No lugar de outra que foi aprovada' })
    await a.motor.decidirCartao(s.admin, { cartao_id: (await z.ver()).cartao_id as string, decisao: 'aprovar' })
    await z.em('concluida')
    expect(envios()).toHaveLength(1)
    expect(envios()[0]!.corpo.toString()).toContain(TEXTO.novo)
  }, 90_000)

  it('colega do setor que não pediu a parada não desiste dela no pedido dele', async () => {
    const { n, x } = await paradaSemSair()
    await a.sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${s.esc}, 'u-ana', 'notas', 'execucao', '2026-01-01')`
    const y = await pedirDeNovo(n.id, { desistir_da_parada: true }, await pessoa(a.sql, s.esc, 'u-ana', 'tela'))
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'NEGADO' })
    expect((await x.ver()).estado).toBe('falhou')
    expect((await a.sql`select estado from efeito_externo where escritorio_id = ${s.esc}`)[0]).toEqual({ estado: 'reservado' })
  }, 90_000)

  it('saiu, a resposta se perdeu e o prazo venceu: retomar pergunta à SEFAZ e conclui, sem enviar de novo', async () => {
    const n = await comNota()
    m.estado.derrubar_evento = true
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) && m.eventos.size ? { status: 503 } : null)
    const x = await aprovada(n.id)
    await esperar(async () => {
      await a.sql`update pgboss.job set start_after = now() where state = 'retry' and data ->> 'escritorio_id' = ${s.esc}`
      return (await x.ver()).estado === 'falhou'
    }, 30_000)
    expect(await linhaDoEnvio()).toMatchObject({ pode_ter_saido: true })
    const antes = envios().length
    m.estado.derrubar_evento = false
    m.estado.antes = () => null
    await a.sql`update nota set conclusiva_ate = now() - interval '1 day' where id = ${n.id}`
    await a.motor.retomar(s.admin, x.id)
    await x.em('concluida')
    expect([envios().length, m.eventos.size]).toEqual([antes, 1])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  }, 90_000)

  it('não saiu e o prazo venceu: retomar para sem enviar, e dela se desiste', async () => {
    const { n, x } = await paradaSemSair()
    await a.sql`update nota set conclusiva_ate = now() - interval '1 day' where id = ${n.id}`
    await a.motor.retomar(s.admin, x.id)
    await esperar(async () => (await x.ver()).estado === 'falhou' && ((await x.ver()).erro as { codigo: string }).codigo === 'PRAZO_VENCIDO')
    expect(envios()).toHaveLength(0)
    await comEscritorio(a.sql, s.esc, (tx) => desistirDaExecucaoParada(tx, new PortaEventos(a.boss), s.admin, { execucao_id: x.id, motivo: 'o prazo passou' }))
    expect((await x.ver()).estado).toBe('cancelada')
  }, 90_000)

  it('o cofre não conhece a chave de quem decidiu: nada chega à SEFAZ, e com a chave de volta a mesma decisão sai ao retomar', async () => {
    const n = await comNota()
    a.cofreConhece(false)
    let x: Awaited<ReturnType<typeof aprovada>>
    try {
      x = await aprovada(n.id)
      await x.em('falhou')
      expect(envios()).toHaveLength(0)
      expect((await x.ver()).erro).toMatchObject({ codigo: 'DA_CIENCIA' })
    } finally {
      a.cofreConhece(true)
    }
    // Com a chave de volta, a ronda dos conectores passa e nada a acorda: só uma pessoa.
    await a.c.agendar()
    expect(await a.sql`select name from pgboss.job where state in ('created', 'retry', 'active') and data ->> 'escritorio_id' = ${s.esc} and (data ->> 'execucao_id' = ${x.id} or name like '%envio%')`).toHaveLength(0)
    expect([(await x.ver()).estado, envios().length]).toEqual(['falhou', 0])
    await a.motor.retomar(s.admin, x.id)
    await x.em('concluida')
    expect([envios().length, m.eventos.size]).toEqual([1, 1])
    expect(await a.sql`select id from cartao_aprovacao where execucao_id = ${x.id}`).toHaveLength(1)
  }, 90_000)

  it('a chave vazou e não volta: retomar repete a recusa, e pedir de novo dá outro cartão, que sai', async () => {
    const n = await comNota()
    a.cofreConhece(false)
    let x: Awaited<ReturnType<typeof aprovada>>
    try {
      x = await aprovada(n.id)
      await x.em('falhou')
      // Retomar tira a execução de `falhou` antes de devolver: a que se espera aqui é a segunda parada.
      expect(await a.motor.retomar(s.admin, x.id)).toMatchObject({ estado: 'executando' })
      await x.em('falhou')
      expect((await x.ver()).erro).toMatchObject({ codigo: 'DA_CIENCIA' })
    } finally {
      a.cofreConhece(true)
    }
    // A recusa é definitiva e solta o envio: o pedido novo não esbarra na parada.
    const y = await aprovada(n.id)
    await y.em('concluida')
    expect([envios().length, m.eventos.size]).toEqual([1, 1])
  }, 90_000)

  it('da que pode ter saído ninguém desiste', async () => {
    const { n, x } = await paradaSemSair('envio')
    expect(await linhaDoEnvio()).toMatchObject({ pode_ter_saido: true })
    const y = await pedirDeNovo(n.id, { desistir_da_parada: true })
    await y.em('falhou')
    expect((await y.ver()).erro).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
    expect((await x.ver()).estado).toBe('falhou')
  }, 90_000)

  it('a resposta se perdeu: pergunta à SEFAZ da UF da nota, acha o evento e não envia de novo', async () => {
    const n = await comNota()
    m.estado.derrubar_evento = true
    const x = await aprovada(n.id)
    await x.em('concluida')
    expect((await x.ver()).saida).toMatchObject({ manifestacao: 'confirmada', protocolo: expect.stringMatching(/^891/) })
    // Uma pergunta antes de enviar, e outra no lugar de repetir.
    expect([envios().length, perguntas().length, m.eventos.size]).toEqual([1, 2, 1])
    expect(perguntas()[0]!.cabecalhos.host).toBe('nfe.fazenda.sp.gov.br')
    // De quem é o envio que chegou vai até o efeito: é o que o motor lê para saber se o ato é o deste cartão.
    const [efeito] = await a.sql`select cartao_id, resultado from efeito_externo where escritorio_id = ${s.esc} and execucao_id = ${x.id}`
    expect(efeito!.resultado).toMatchObject({ envio: { cartao_id: efeito!.cartao_id } })
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
    expect(await errosDoEsquema('nfe/consSitNFe_v4.00.xsd', [...m.xmls.consSitNFe])).toEqual([])
    expect(await errosDoEsquema('nfe/retConsSitNFe_v4.00.xsd', [...m.xmls.retConsSitNFe])).toEqual([])
  })

  it('a UF ainda não recebeu o evento: repete o mesmo evento, que volta como repetido', async () => {
    const n = await comNota()
    Object.assign(m.estado, { uf_atrasada: true, derrubar_evento: true })
    const x = await aprovada(n.id)
    await x.em('concluida')
    // Uma antes de enviar e a de quem retoma. A repetição aproveita a resposta: perguntar em seguida é consumo indevido.
    expect([envios().length, perguntas().length, m.eventos.size]).toEqual([2, 2, 1])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  })

  it('alguém declarou outra coisa por fora: não passa por cima, e só sai se uma pessoa mandar', async () => {
    const n = await comNota()
    // Entre a pergunta e o envio, outro programa registra o contrário, e a nossa resposta se perde.
    m.estado.antes = (p) => (p.caminho.includes('RecepcaoEvento') ? (m.registrar(n.chave as string, porFora('210220')), { derrubar: true }) : null)
    const x = await aprovada(n.id)
    await x.em('falhou')
    expect((await x.ver()).erro).toMatchObject({ codigo: 'RECUSADO', mensagem: expect.stringContaining('outra manifestação') })
    expect([envios().length, m.eventos.size]).toEqual([1, 0])
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('nenhuma')
    m.estado.antes = () => null
    const parou = async (codigo_externo: string) => {
      await esperar(async () => (await linhaDoEnvio()).situacao === 'em_duvida')
      const [p] = await parados()
      expect(p).toMatchObject({ tipo: 'envio', codigo: 'EM_DUVIDA', codigo_externo })
      return p!
    }
    const { id } = await parou('210220')
    const repetir = (recusa_vista?: string) => chamar('rotina.reprocessar', { id, confirmo_que_nao_saiu: true, motivo: 'a certa é a confirmação', ...(recusa_vista ? { recusa_vista } : {}) })
    // Afirmar que não saiu não basta: a decisão é sobre a recusa que está lá.
    expect(await repetir()).toMatchObject({ codigo: 'RECUSA_NAO_VISTA', campo: 'recusa_vista', mensagem: expect.stringContaining('desconhecimento da operação') })
    expect(await repetir('210240')).toMatchObject({ codigo: 'RECUSA_NAO_VISTA' })
    // Depois que a pessoa olhou, apareceu mais uma: para de novo, sem enviar, e a lista mostra as duas.
    m.registrar(n.chave as string, porFora('210240', ha(0)))
    await dados(repetir('210220'))
    expect((await parou('210220,210240')).texto).toMatch(/desconhecimento.*operação não realizada/)
    expect(await repetir('210220')).toMatchObject({ codigo: 'RECUSA_NAO_VISTA' })
    expect(envios()).toHaveLength(1)
    await dados(repetir('210220,210240'))
    const [ultimo] = await a.sql`select argumentos_resumo from evento where escritorio_id = ${s.esc} and nome = 'rotina.reprocessar' order by criado_em desc limit 1`
    expect(ultimo!.argumentos_resumo).toMatchObject({ confirmou_que_nao_saiu: true, codigo_externo: '210220,210240', recusa: expect.stringContaining('operação não realizada') })
    await esperar(async () => m.eventos.size === 1)
    await esperar(async () => (await notas(a, s.esc))[0]!.manifestacao === 'confirmada')
  })

  it('o cartão trocado no banco ou na edição não passa: confirmar não vira desconhecer', async () => {
    const n = await comNota()
    const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
    await x.em('aguardando_cartao')
    const cartao_id = (await x.ver()).cartao_id as string
    const [c] = await a.sql`select argumentos from cartao_aprovacao where id = ${cartao_id}`
    const trocado = { ...(c!.argumentos as object), evento: 'desconhecida' }
    await expect(a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'editar', argumentos_editados: trocado } as never)).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL' })
    await expect(a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'editar', argumentos_editados: { ...(c!.argumentos as object), justificativa: 'Uma justificativa que ninguém pediu' } } as never)).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL' })
    await expect(a.sql`update cartao_aprovacao set argumentos = ${a.sql.json(trocado as never)}, argumentos_hash = ${hashDe(trocado)} where id = ${cartao_id}`).rejects.toThrow()
    await adulterarCartao(a.sql, s.esc, cartao_id, { argumentos: a.sql.json(trocado as never), argumentos_hash: hashDe(trocado) })
    await expect(a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
    expect((await a.sql`select status from cartao_aprovacao where id = ${cartao_id}`)[0]).toEqual({ status: 'pendente' })
    expect(m.eventos.size).toBe(0)
  })

  it('dois pedidos opostos ao mesmo tempo: só um vira cartão; e o que mudou enquanto ele esperava é visto na decisão', async () => {
    const n = await comNota()
    const xs = await Promise.all((['confirmada', 'desconhecida'] as const).map(async (evento) => execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento }))))
    await esperar(async () => (await Promise.all(xs.map((x) => x.ver()))).every((v) => ['falhou', 'aguardando_cartao'].includes(v.estado as string)))
    const vistos = await Promise.all(xs.map((x) => x.ver()))
    expect(vistos.map((v) => v.estado).sort()).toEqual(['aguardando_cartao', 'falhou'])
    expect(vistos.find((v) => v.estado === 'falhou')!.erro).toMatchObject({ codigo: 'CARTAO_ABERTO' })
    const cartao_id = vistos.find((v) => v.estado === 'aguardando_cartao')!.cartao_id as string
    const aprovar = () => a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'aprovar' })
    // Enquanto o cartão esperava, a manifestação chegou por fora, a nota foi cancelada, o prazo passou.
    await a.sql`update nota set manifestacao = 'nao_realizada' where id = ${n.id}`
    await expect(aprovar()).rejects.toMatchObject({ codigo: 'JA_MANIFESTADA' })
    await a.sql`update nota set manifestacao = 'nenhuma', situacao = 'cancelada' where id = ${n.id}`
    await expect(aprovar()).rejects.toMatchObject({ codigo: 'NAO_MANIFESTAVEL' })
    await a.sql`update nota set situacao = 'autorizada', conclusiva_ate = now() - interval '1 minute' where id = ${n.id}`
    await expect(aprovar()).rejects.toMatchObject({ codigo: 'PRAZO_VENCIDO' })
    expect(m.eventos.size).toBe(0)
    // Recusado, a nota aceita outro pedido.
    await a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'recusar', comentario: 'vou conferir' })
    await a.sql`update nota set conclusiva_ate = now() + interval '30 days' where id = ${n.id}`
    await aprovada(n.id, 'desconhecida').then((x) => x.em('concluida'))
    expect(m.eventos.size).toBe(1)
  })

  it('com um envio em dúvida, parado em qualquer situação, o contrário não sai por caminho nenhum', async () => {
    const n = await comNota()
    m.estado.derrubar_evento = true
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) && m.eventos.size ? { status: 503 } : null)
    const enviar = async (evento: string) => {
      const entrada = { nota_id: n.id as string, chave: n.chave as string, evento, justificativa: null }
      const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
      return a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)
    }
    await expect(enviar('confirmada')).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    m.estado.derrubar_evento = false
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null)
    const antes = envios().length
    for (const situacao of ['em_duvida', 'morta', 'falhou']) {
      await a.sql`update conexao_execucao set situacao = ${situacao} where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`
      await expect(enviar('desconhecida')).rejects.toMatchObject({ codigo: 'RECUSADO' })
      const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'desconhecida' }))
      await x.em('falhou')
      expect((await x.ver()).erro, situacao).toMatchObject({ codigo: 'MANIFESTACAO_EM_DUVIDA' })
      expect((await dados(chamar('captura.saude', { cliente_id: s.cliente }))).manifestacoes_em_duvida, situacao).toHaveLength(1)
      // O pedido fez perguntar à SEFAZ, que está fora: a pergunta termina antes da próxima volta.
      await esperar(async () => !['na_fila', 'em_andamento'].includes((await a.sql`select situacao from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar' and chave like '%:confirmada'`)[0]!.situacao as string))
    }
    m.estado.antes = () => null
    expect(envios()).toHaveLength(antes)
    // O mesmo, de novo: pergunta, acha, e a porta do contrário continua fechada depois do sim.
    expect(await enviar('confirmada')).toMatchObject({ repetido: true })
    await expect(enviar('desconhecida')).rejects.toMatchObject({ codigo: 'RECUSADO' })
    expect([envios().length, m.eventos.size]).toEqual([antes, 1])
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
    // Foi a equipe que aceitou: ela inclui. Foi o cliente, pelo app: só ele, e a mensagem diz isso com o prazo.
    const mensagem = async () => {
      const x = await execucao(await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: n.id, evento: 'confirmada' }))
      await x.em('falhou')
      return ((await x.ver()).erro as { mensagem: string }).mensagem
    }
    expect(await mensagem()).toMatch(/Inclua este serviço em Configurações/)
    await a.sql`update credencial set termo_aceito_por = 'pessoa_cliente' where escritorio_id = ${s.esc}`
    expect(await mensagem()).toMatch(/só ele amplia.*O prazo é \d\d\/\d\d\/\d{4}/)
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
  /** O prazo acaba no fim do dia, em Brasília, daqui a tantos dias. */
  const fimDoDia = (dias: number, de = Date.now()) => new Date(`${new Date(de + dias * DIA - 3 * 3_600_000).toISOString().slice(0, 10)}T23:59:59.999-03:00`)
  const dataBr = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const faltando = (id: string, dias: number) => a.sql`update nota set conclusiva_ate = ${fimDoDia(dias)} where id = ${id}`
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
    expect(n.conclusiva).toMatchObject({ dias_restantes: 89, nivel: 'no_prazo', data_limite: fimDoDia(90, autorizada.getTime()).toISOString() })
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
    // Desfeita a anotação, volta ao prazo. Na que já passou, nem cartão se oferece.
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

  it('o último dia vale até o fim, em Brasília; o dia seguinte já não', () => {
    // 22h30 do dia 10 em Brasília já é dia 11 no UTC: o que conta é o dia 10.
    expect(conclusivaAte(new Date('2026-03-11T01:30:00Z')).toISOString()).toBe('2026-06-09T02:59:59.999Z')
    expect(conclusivaAte(new Date('2026-03-10T03:00:00Z')).toISOString()).toBe('2026-06-09T02:59:59.999Z')
    const n = { conclusiva_ate: conclusivaAte(new Date('2026-03-10T15:00:00Z')), situacao: 'autorizada', manifestacao: 'nenhuma', nao_reconhecida_em: null, aguardando: false } as never
    expect(prazoDaConclusiva(n, new Date('2026-06-09T02:00:00Z'))).toMatchObject({ dias_restantes: 0, nivel: 'urgente' })
    expect(prazoDaConclusiva(n, new Date('2026-06-08T02:00:00Z'))).toMatchObject({ dias_restantes: 1 })
    expect(prazoDaConclusiva(n, new Date('2026-06-09T03:00:00Z'))).toMatchObject({ nivel: 'encerrado' })
  })

  it('a que o cliente não reconhece fica à vista até o desconhecimento ser registrado, mesmo com o prazo perdido', async () => {
    const [n1, n2] = (await comNotas(2)) as [string, string]
    await Promise.all([faltando(n1, 5), faltando(n2, 60)])
    for (const nota_id of [n1, n2]) await dados(chamar('nota.marcar_nao_reconhecida', { nota_id, nao_reconhece: true }))
    // Uma perdeu o prazo; a outra foi confirmada por engano, fora daqui.
    await faltando(n1, -3)
    await a.sql`update nota set manifestacao = 'confirmada' where id = ${n2}`
    expect(await semConclusao()).toMatchObject([
      { nota_id: n1, conclusiva: { nivel: 'perdido', frase: expect.stringMatching(/^prazo perdido: procure a SEFAZ/) } },
      { nota_id: n2, conclusiva: { nivel: 'perdido', frase: expect.stringContaining('confirmação da operação') } },
    ])
    expect((await saude()).conclusivas).toMatchObject([{ pendentes: 0, urgentes: 0, nao_reconhecidas: 2, perdidas: 2, proxima_data_limite: null }])
    await a.c.ronda()
    await a.c.ronda()
    expect(await avisos('conclusiva-perdida')).toMatchObject([{ titulo: expect.stringContaining('2 notas que o cliente não reconhece'), corpo: expect.stringContaining('SEFAZ do estado') }])
    // Anotar tem volta, e também se marca depois do prazo: o cliente avisou tarde, e alguém precisa ir à SEFAZ.
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: false }))).toMatchObject({ mudou: true, conclusiva: { nivel: 'encerrado' } })
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: true }))).toMatchObject({ mudou: true, aviso: expect.stringContaining('não é enviada à SEFAZ'), conclusiva: { nivel: 'perdido', frase: expect.stringMatching(/procure a SEFAZ.*não é enviada à SEFAZ/) } })
    expect(await dados(chamar('nota.marcar_nao_reconhecida', { nota_id: n1, nao_reconhece: false }))).toMatchObject({ mudou: true })
    await a.sql`update nota set manifestacao = 'desconhecida' where id = ${n2}`
    expect(await semConclusao()).toEqual([])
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

  it('manifestação em dúvida tem nome e prazo, não deixa pedir outra; o protocolo do portal fica à vista, e quem conclui é a SEFAZ', async () => {
    const [id] = await comNotas(1)
    await faltando(id!, 5)
    const [n] = await notas(a, s.esc)
    // O evento entrou, a resposta se perdeu e a consulta da UF está fora do ar.
    m.estado.derrubar_evento = true
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) && m.eventos.size ? { status: 503 } : null)
    const entrada = { nota_id: id!, chave: n!.chave as string, evento: 'confirmada', justificativa: null }
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
    await expect(a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)).rejects.toMatchObject({ codigo: 'INDISPONIVEL' })
    const [duvida] = (await saude()).manifestacoes_em_duvida
    expect(duvida).toMatchObject({ nota_id: id, evento: 'confirmada', situacao: 'aguardando_confirmacao', frase: `enviada, aguardando confirmação pela distribuição; o prazo termina em ${dataBr(fimDoDia(5))}`, conclusiva_ate: fimDoDia(5).toISOString(), dias_restantes: 5, conferir_a_partir_de: expect.any(String) })
    expect((await saude()).conclusivas).toEqual([])
    expect((await semConclusao())[0]!.conclusiva).toMatchObject({ aguardando_confirmacao: true, frase: `enviada, aguardando confirmação pela distribuição; o prazo termina em ${dataBr(fimDoDia(5))}` })
    // Fora da conta das que esperam alguém, mas o prazo corre: o aviso é por dia, e diz a data.
    for (let i = 0; i < 2; i++) await a.c.ronda()
    expect(await avisos('conclusiva-em-duvida:')).toMatchObject([{ prioridade: 'urgente', corpo: expect.stringContaining(`termina em ${dataBr(fimDoDia(5))}`) }])
    expect(await avisos('conclusiva-urgente:')).toEqual([])
    const x = (await chamar('notas.manifestar', { cliente_id: s.cliente, nota_id: id, evento: 'desconhecida' })) as unknown as { execucao_id: string }
    await esperar(async () => (await a.sql`select erro from execucao where id = ${x.execucao_id}`)[0]!.erro?.codigo === 'MANIFESTACAO_EM_DUVIDA')
    a.relogio.passar(25 * 3600)
    await a.c.ronda()
    const situacao = async () => (await a.sql`select situacao from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]!.situacao as string
    // A ronda perguntou à SEFAZ outra vez, e durante a pergunta ninguém responde por ela: espera voltar à lista.
    await esperar(async () => (await situacao()) === 'em_duvida')
    expect(await avisos('em-duvida:')).toHaveLength(1)
    expect(await avisos('conclusiva-em-duvida:')).toHaveLength(2)
    const enviados = () => m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento')).length
    const antes = enviados()
    expect(await chamar('rotina.reprocessar', { id: duvida.id, saiu: { protocolo: '123' } })).toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    // O protocolo que aparece primeiro no portal é o da autorização da nota, e não prova manifestação nenhuma.
    const [{ protocolo: daNota }] = (await a.sql`select protocolo from nota where id = ${id!}`) as unknown as [{ protocolo: string }]
    expect(await chamar('rotina.reprocessar', { id: duvida.id, saiu: { protocolo: daNota } })).toMatchObject({ codigo: 'PROTOCOLO_NAO_CONFERE', campo: 'saiu' })
    // A palavra da pessoa não conclui: a SEFAZ é perguntada, ainda não mostra, e o envio segue à vista, sem sair de novo.
    m.estado.antes = () => null
    m.estado.uf_atrasada = true
    const perguntas = () => m.pedidos('nfe').filter((p) => /nfeconsulta/i.test(p.caminho)).length
    const aindaNao = async () => {
      const n = perguntas()
      return async () => {
        await esperar(async () => perguntas() > n && (await a.sql`select situacao from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]!.situacao === 'em_duvida')
        expect((await notas(a, s.esc))[0]!.manifestacao).toBe('nenhuma')
        expect(enviados()).toBe(antes)
        expect((await saude()).manifestacoes_em_duvida).toMatchObject([{ id: duvida.id, protocolo_informado: '891260000012345', frase: expect.stringMatching(/informou que entrou, com o protocolo 891260000012345; aguardando o órgão mostrar/) }])
      }
    }
    let conferir = await aindaNao()
    await dados(chamar('rotina.reprocessar', { id: duvida.id, saiu: { protocolo: '891260000012345' }, motivo: 'vi no portal' }))
    await conferir()
    // "Tentar de novo", sem dizer mais nada, não apaga o que foi informado: continua sem sair.
    a.relogio.passar(700)
    conferir = await aindaNao()
    await dados(chamar('rotina.reprocessar', { id: duvida.id }))
    await conferir()
    expect((await eventosDe(a, s.esc, 'rotina.reprocessar')).map((e) => e.texto).join()).toContain('891260000012345')
    // Apareceu na SEFAZ: conclui com o protocolo dela, e não com o digitado.
    m.estado.uf_atrasada = false
    a.relogio.passar(700)
    await dados(chamar('rotina.reprocessar', { id: duvida.id }))
    await esperar(async () => (await notas(a, s.esc))[0]!.manifestacao === 'confirmada')
    expect(enviados()).toBe(antes)
    const [registrado] = (await dados(chamar('nota.obter', { nota_id: id }))).eventos
    expect(registrado.protocolo).toMatch(/^891/)
    expect(registrado.protocolo).not.toBe('891260000012345')
    expect((await saude()).manifestacoes_em_duvida).toEqual([])
  })

  it('a assinatura que falhou não deixa dúvida: nada saiu, e dá para pedir de novo', async () => {
    const [id] = await comNotas(1)
    const [n] = await notas(a, s.esc)
    const [c] = await a.sql`select id, cofre_ref from credencial where escritorio_id = ${s.esc} and situacao = 'ativa'`
    // A pergunta passa; o arquivo some antes da assinatura.
    let sumiu: Promise<unknown> | null = null
    m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? ((sumiu = a.sql`update credencial set cofre_ref = null where id = ${c!.id}`.then(() => null)), { atraso_ms: 300 }) : null)
    const entrada = { nota_id: id!, chave: n!.chave as string, evento: 'confirmada', justificativa: null }
    const cartao_id = await cartao(a.sql, s.esc, { ferramenta: 'notas.manifestar', argumentos: { cliente_id: s.cliente, ...entrada } })
    const enviar = () => a.c.chamar({ escritorio_id: s.esc, conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', cliente_id: s.cliente, entrada, cartao_id }, s.admin)
    await expect(enviar()).rejects.toThrow()
    await sumiu
    m.estado.antes = () => null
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
    const d = await a.cofre.depositar(s.admin, { tipo: 'token_api', destino: 'serpro_cnpj', ambiente: 'producao', campos: { client_id: 'consumidor', client_secret: 'segredo-do-consumidor' } })
    await a.c.credenciais.vincular(s.admin, { credencial_id: d.id, servicos_autorizados: ['consultas'], termo_versao: 'v1' })
    await a.c.habilitar(s.admin, { conector: 'serpro_cnpj', ambiente: 'producao', aceita_termo: true })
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
