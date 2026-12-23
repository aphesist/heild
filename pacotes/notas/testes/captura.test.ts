import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ContextoExec } from '@heild/processos'
import { comA1, doBanco, eventosDe, montar, notas, rodar, semearNotas, TODOS, type Ambiente, type Semente } from './ambiente.ts'
import { chaveNFe, chaveNFSe, eventoNFSe, FORNECEDOR, nfse, procCTe, procEventoCTe, procEventoNFe, procNFe, resEvento, resNFe } from './documentos.ts'
import { errosDoEsquema } from './esquema.ts'
import { simulador, type Simulador } from './simulador.ts'

let m: Simulador
let a: Ambiente
let s: Semente & { admin: ContextoExec }

beforeAll(async () => {
  m = await simulador()
  a = await montar(m)
})
afterAll(async () => {
  await a.parar()
  await m.fechar()
})
beforeEach(async () => {
  m.limpar()
  a.relogio.adiantado = 0
  s = await semearNotas(a)
})

/** Emissão recente, para caber no prazo da ciência. */
const ha = (dias: number) => `${new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00`
const compra = (numero: number, o: object = {}) => ({ destinatario: s.cnpj, numero, em: ha(2), ...o })
const cursor = async (capacidade: string, esc = s.esc) => (await a.sql`select * from conexao_cursor where escritorio_id = ${esc} and capacidade = ${capacidade}`)[0]!
const HORA = 3661

describe('NF-e por NSU', () => {
  it('com o A1 aceito e nada mais, os quatro caminhos do cliente ligam e a nota chega inteira', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1, { valor: 15_050 })))
    m.publicar('cte', s.cnpj, 'procCTe_v4.00.xsd', procCTe({ remetente: FORNECEDOR, destinatario: s.cnpj, toma: '3', numero: 2, em: ha(2) }))
    m.publicar('nfse', s.cnpj, 'NFSE', nfse({ prestador: s.cnpj, tomador: FORNECEDOR, numero: 3, em: ha(1) }))
    await comA1(a, s)
    const r = await rodar(a, s.esc)
    expect(r.map((x) => [x.capacidade, x.situacao, x.novos])).toEqual([['cte.distribuir', 'ok', 1], ['nfe.distribuir', 'ok', 1], ['nfse.distribuir', 'ok', 1]])
    expect((await notas(a, s.esc)).map((n) => [n.modelo, n.sentido, n.papel, n.completude, Number(n.valor_centavos)])).toEqual([['cte', 'entrada', 'tomador', 'completa', 5_000], ['nfe', 'entrada', 'destinatario', 'completa', 15_050], ['nfse', 'saida', 'prestador', 'completa', 100_000]])
    // Um evento por lote, com a frase para a linha do tempo.
    expect((await eventosDe(a, s.esc, 'captura.documento.receber')).map((e) => e.texto).sort()).toEqual(['1 documento novo de CT-e: Padaria Exemplo Ltda', '1 documento novo de NF-e: Padaria Exemplo Ltda', '1 documento novo de NFS-e: Padaria Exemplo Ltda'])
  })

  it('lote de 50 em 50 até o fim da fila; depois espera uma hora, e o cursor retoma de onde parou', async () => {
    for (let i = 1; i <= 120; i++) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(i)))
    await comA1(a, s)
    const [r] = (await rodar(a, s.esc)).filter((x) => x.capacidade === 'nfe.distribuir')
    expect(r).toMatchObject({ situacao: 'ok', paginas: 3, novos: 120, repetidos: 0 })
    expect(await notas(a, s.esc)).toHaveLength(120)
    // Antes de uma hora ninguém pergunta, nem uma pessoa mandando.
    const alvo = { escritorio_id: s.esc, conexao_id: (await cursor('nfe.distribuir')).conexao_id as string, capacidade: 'nfe.distribuir', alvo: s.cliente }
    expect(await a.c.capturar(alvo, { pedido_por: 'u-admin' })).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    expect(m.pedidos('nfe')).toHaveLength(3)
    // O 137 (nada novo) também pede uma hora, e não anda com o cursor.
    a.relogio.passar(HORA)
    const antes = (await cursor('nfe.distribuir')).cursor
    expect(await a.c.capturar(alvo)).toMatchObject({ situacao: 'ok', novos: 0 })
    expect((await cursor('nfe.distribuir')).cursor).toEqual(antes)
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(121)))
    a.relogio.passar(HORA)
    expect(await a.c.capturar(alvo)).toMatchObject({ paginas: 1, novos: 1 })
    expect(m.pedidos('nfe')).toHaveLength(5)
  })

  it('656 com a fila adiante: para, pergunta e, com a resposta, busca número por número o que o outro sistema levou', async () => {
    for (let i = 1; i <= 3; i++) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(i)))
    await comA1(a, s)
    await rodar(a, s.esc)
    const meu = Number((await cursor('nfe.distribuir')).cursor.ult_nsu)
    // Outro sistema do cliente consome a fila com o mesmo certificado.
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(4)))
    const levado = m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(5)))
    m.fila('nfe', s.cnpj).entregue = levado
    a.relogio.passar(HORA)
    const nfeDe = async () => (await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')
    expect(await nfeDe()).toMatchObject({ situacao: 'pausada' })
    expect(await cursor('nfe.distribuir')).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', cursor: { ult_nsu: String(meu) } })
    const feitos = m.pedidos('nfe').length
    a.relogio.passar(HORA)
    expect(await nfeDe()).toBeUndefined()
    expect(m.pedidos('nfe')).toHaveLength(feitos)
    const chamar = (nome: string, entrada: object) => a.registro.chamar(s.admin, nome, entrada)
    expect(await chamar('notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: true })).toMatchObject({ resultado: 'erro', codigo: 'OUTRO_SISTEMA', campo: 'outro_sistema' })
    expect(await chamar('notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: true, outro_sistema: 'convive' })).toMatchObject({ resultado: 'ok' })
    // A completude não diz que está tudo aqui enquanto há trecho para buscar.
    expect(await chamar('notas.verificar_completude', { cliente_id: s.cliente, competencia: ha(2).slice(0, 7) })).toMatchObject({ dados: { completa: false } })
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(6)))
    for (let i = 0; i < 3; i++) {
      await rodar(a, s.esc)
      a.relogio.passar(HORA)
    }
    expect((await notas(a, s.esc)).map((n) => n.numero)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect((await a.sql`select de::int as de, ate::int as ate, situacao, achados from conexao_lacuna where escritorio_id = ${s.esc}`)[0]).toMatchObject({ de: meu + 1, ate: levado, situacao: 'fechada', achados: 2 })
    expect(await cursor('nfe.distribuir')).toMatchObject({ situacao: 'ativo', ultima_falha_codigo: null })
    // A busca por número usa o pedido oficial e nunca passa do limite do órgão.
    expect(m.pedidos('nfe').some((p) => p.corpo.toString().includes(`<consNSU><NSU>${String(levado).padStart(15, '0')}</NSU></consNSU>`))).toBe(true)
  })

  it('o que o órgão já não guarda aparece como perdido no mês atingido, e só nele', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s)
    await rodar(a, s.esc)
    const agora = a.relogio.agora()
    const antes = (dias: number) => new Date(agora.getTime() - dias * 86_400_000)
    const mes = (dias: number) => antes(dias).toISOString().slice(0, 7)
    const k = await cursor('nfe.distribuir')
    // Cliente antigo, em dia até 200 dias atrás; o outro sistema levou o resto e a busca achou o órgão já vazio.
    await a.sql`update conexao_cursor set primeira_consulta_em = ${antes(900)}, ultimo_sucesso_em = ${agora} where escritorio_id = ${s.esc}`
    await a.sql`insert into conexao_lacuna (escritorio_id, conexao_id, capacidade, alvo, cliente_id, de, ate, proximo, motivo, situacao, terminada_em, em_dia_ate) values (${s.esc}, ${k.conexao_id as string}, 'nfe.distribuir', ${k.alvo as string}, ${s.cliente}, 10, 90, 40, 'outro_sistema', 'expirada', ${agora}, ${antes(200)})`
    const perdidos = async (dias: number) => ((await a.registro.chamar(s.admin, 'notas.verificar_completude', { cliente_id: s.cliente, competencia: mes(dias) })) as { dados: { alertas: string[] } }).dados.alertas.filter((x) => x.includes('90 dias'))
    expect(await perdidos(300)).toEqual([])
    expect(await perdidos(150)).toEqual([expect.stringContaining('NF-e: o órgão só guarda 90 dias')])
    expect(await perdidos(20)).toEqual([])
    const saude = (await a.registro.chamar(s.admin, 'captura.saude', { cliente_id: s.cliente })) as { dados: { capturas: { capacidade: string; faltam: number; perdidos_antes_de: Date | null }[] } }
    expect(saude.dados.capturas.find((x) => x.capacidade === 'nfe.distribuir')).toMatchObject({ situacao: 'ok', faltam: 0, perdidos_antes_de: antes(90) })
    // Quem começou há pouco também não tem os meses de antes.
    await a.sql`update conexao_cursor set primeira_consulta_em = ${agora} where escritorio_id = ${s.esc}`
    expect(await perdidos(300)).toHaveLength(2)
  })

  it('captura parada por mais de 90 dias: o mês que o órgão apagou aparece enquanto está parada e depois que volta', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s)
    await rodar(a, s.esc)
    const [inicio, DIA] = [a.relogio.agora().getTime(), 86_400]
    const mes = (dias: number) => new Date(inicio + dias * DIA * 1000).toISOString().slice(0, 7)
    const chamar = async (nome: string, e: object) => ((await a.registro.chamar(s.admin, nome, { cliente_id: s.cliente, ...e })) as { dados: any }).dados
    const perdidas = async (dias: number) => (await chamar('notas.verificar_completude', { competencia: mes(dias) })).alertas.filter((x: string) => /^NF-e.*90 dias.*entre/.test(x))
    const avisos = async (prefixo: string) => (await a.sql`select prioridade from notificacao where escritorio_id = ${s.esc} and id like ${`${prefixo}%nfe.distribuir%`} order by criado_em`).map((l) => l.prioridade)
    await a.sql`update conexao_cursor set situacao = 'pausado', motivo = 'outro_sistema' where escritorio_id = ${s.esc} and capacidade = 'nfe.distribuir'`
    // Avisa antes de começar a perder: com 30 dias de sobra e, de novo, com 10.
    a.relogio.passar(65 * DIA)
    await a.c.ronda()
    expect(await avisos('sem-consulta-perto:')).toEqual(['alta'])
    expect(await perdidas(20)).toEqual([])
    a.relogio.passar(20 * DIA)
    await a.c.ronda()
    await a.c.ronda()
    expect(await avisos('sem-consulta-perto:')).toEqual(['alta', 'urgente'])
    a.relogio.passar(65 * DIA)
    // 150 dias parada: do dia 0 ao 60 já não há o que buscar.
    expect(await perdidas(30)).toHaveLength(1)
    expect(await perdidas(100)).toEqual([])
    await a.sql`update conexao_cursor set situacao = 'ativo', motivo = null, proxima_em = now() where escritorio_id = ${s.esc} and capacidade = 'nfe.distribuir'`
    await rodar(a, s.esc)
    expect(await avisos('sem-consulta:')).toEqual(['alta'])
    expect((await cursor('nfe.distribuir')).buracos).toHaveLength(1)
    a.relogio.passar(HORA)
    await rodar(a, s.esc)
    expect((await cursor('nfe.distribuir')).buracos).toHaveLength(1)
    expect(await perdidas(30)).toHaveLength(1)
    expect(await perdidas(100)).toEqual([])
    const nfe = (await chamar('captura.saude', {})).capturas.find((x: { capacidade: string }) => x.capacidade === 'nfe.distribuir')
    expect(nfe.sem_consulta).toEqual([{ de: new Date((await a.sql`select (buracos->0->>'de')::timestamptz as d from conexao_cursor where escritorio_id = ${s.esc} and capacidade = 'nfe.distribuir'`)[0]!.d).toISOString(), ate: expect.any(String) }])
  })

  it('656 que não anda, duas vezes seguidas: para e pergunta, com a resposta que a SEFAZ dá de verdade', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s)
    await rodar(a, s.esc)
    const nfeDe = async () => (await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')
    for (const situacao of ['esperando', 'pausada']) {
      a.relogio.passar(HORA)
      m.fila('nfe', s.cnpj).bloqueada_ate = a.relogio.agora().getTime() + 60_000
      expect(await nfeDe()).toMatchObject({ situacao })
    }
    expect(await cursor('nfe.distribuir')).toMatchObject({ situacao: 'pausado', motivo: 'outro_sistema', cursor_do_orgao: null })
    expect(await a.registro.chamar(s.admin, 'notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: true })).toMatchObject({ codigo: 'OUTRO_SISTEMA' })
  })

  it('certificado recusado dentro de um HTTP 200 não confirma a troca: o anterior continua guardado e volta', async () => {
    const { credencial: velho } = await comA1(a, s)
    await rodar(a, s.esc)
    const confirmada = async (id: string) => Boolean((await a.sql`select confirmada_em from credencial where id = ${id}`)[0]!.confirmada_em)
    expect(await confirmada(velho.id)).toBe(true)
    const { credencial: novo } = await comA1(a, s)
    const ns = 'http://www.portalfiscal.inf.br/nfe'
    m.estado.antes = (p) => (p.caminho.includes('DistribuicaoDFe') || p.caminho.includes('DistDFe') ? { corpo: `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse xmlns="${ns}/wsdl/NFeDistribuicaoDFe"><nfeDistDFeInteresseResult><retDistDFeInt xmlns="${ns}" versao="1.01"><tpAmb>1</tpAmb><verAplic>1</verAplic><cStat>281</cStat><xMotivo>Rejeicao: Certificado Transmissor revogado</xMotivo><dhResp>${ha(0)}</dhResp><ultNSU>000000000000000</ultNSU><maxNSU>000000000000000</maxNSU></retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>` } : p.caminho.includes('contribuintes') || /dfe/i.test(p.caminho) ? { status: 503 } : null)
    a.relogio.passar(HORA)
    const nfe = (await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')
    expect(nfe).toMatchObject({ situacao: 'pausada', codigo: 'CREDENCIAL' })
    expect((await a.sql`select situacao, status_http from credencial_uso where credencial_id = ${novo.id} and capacidade = 'nfe.distribuir'`)[0]).toMatchObject({ situacao: 'ok', status_http: 200 })
    expect(await confirmada(novo.id)).toBe(false)
    await a.cofre.faxina()
    expect((await a.sql`select cofre_ref from credencial where id = ${velho.id}`)[0]!.cofre_ref).toBeTruthy()
    await a.c.credenciais.vincular(s.admin, { credencial_id: velho.id, servicos_autorizados: TODOS, termo_versao: 'v1', outro_sistema: 'nao' })
    await a.c.ligarPelaCredencial(s.esc, velho.id)
    m.estado.antes = () => null
    a.relogio.passar(HORA)
    expect((await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')).toMatchObject({ situacao: 'ok' })
  })

  it('sem a resposta sobre outro sistema, só a NFS-e liga: NF-e e CT-e esperam com a explicação', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s, { outro_sistema: 'nao_sei' })
    expect((await rodar(a, s.esc)).map((x) => x.capacidade)).toEqual(['nfse.distribuir'])
    expect(m.pedidos('nfe')).toHaveLength(0)
    expect(await a.registro.chamar(s.admin, 'notas.capturar_agora', { cliente_id: s.cliente, documento: 'nfe' })).toMatchObject({ resultado: 'erro', codigo: 'OUTRO_SISTEMA', mensagem: expect.stringContaining('uma fila só por CNPJ') })
    expect(await a.registro.chamar(s.admin, 'notas.configurar_captura', { cliente_id: s.cliente, documento: 'nfe', ativa: true, outro_sistema: 'nao' })).toMatchObject({ resultado: 'ok', dados: { mudou: true } })
    await rodar(a, s.esc)
    expect(await notas(a, s.esc)).toHaveLength(1)
  })

  it('sem o ensaio confirmado, só a NF-e fala com o órgão', async () => {
    const x = await montar(m, { confirmados: [] })
    try {
      await comA1(x, s)
      const r = await rodar(x, s.esc)
      expect(r.map((c) => c.capacidade)).toEqual(['nfe.distribuir'])
      expect([m.pedidos('cte'), m.pedidos('nfse')].map((p) => p.length)).toEqual([0, 0])
      const saude = await x.registro.chamar(s.admin, 'captura.saude', { cliente_id: s.cliente })
      expect(JSON.stringify(saude)).toContain('desligado até o ensaio')
    } finally {
      await x.parar()
      // O simulador é um só: volta ao relógio dos outros testes.
      m.estado.agora = a.relogio.agora
    }
  })

  it('a queda no meio não perde nem duplica: repete a página e reconhece o que já tem', async () => {
    for (let i = 1; i <= 60; i++) m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(i)))
    await comA1(a, s)
    let n = 0
    m.estado.antes = (p) => (p.caminho.includes('NFeDistribuicao') && ++n === 2 ? { status: 503 } : null)
    expect((await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')).toMatchObject({ situacao: 'falhou', codigo: 'INDISPONIVEL', novos: 50 })
    expect(await notas(a, s.esc)).toHaveLength(50)
    a.relogio.passar(120)
    expect((await rodar(a, s.esc)).find((x) => x.capacidade === 'nfe.distribuir')).toMatchObject({ situacao: 'ok', novos: 10 })
    // O mesmo documento de novo, com outro NSU: conta como repetido e não muda a nota.
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    a.relogio.passar(HORA)
    await rodar(a, s.esc)
    expect(await notas(a, s.esc)).toHaveLength(60)
    expect((await a.sql`select situacao, count(*)::int as n from conexao_item where escritorio_id = ${s.esc} group by 1 order by 1`).map((x) => [x.situacao, x.n])).toEqual([['duplicado', 1], ['processado', 60]])
  })

  it('fila morta: documento estragado para sozinho, os outros seguem, e uma pessoa reprocessa', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', 'CRU:AAAA')
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(3)))
    await comA1(a, s)
    await rodar(a, s.esc)
    expect((await notas(a, s.esc)).map((n) => n.numero)).toEqual(['1', '3'])
    const parados = (await a.c.parados(s.admin, {})) as unknown as { itens?: unknown[] } | unknown[]
    expect(JSON.stringify(parados)).toContain('formato que não conhecemos')
    expect((await a.sql`select situacao from conexao_item where escritorio_id = ${s.esc} order by ordem`).map((x) => x.situacao)).toEqual(['processado', 'morta', 'processado'])
  })

  it('certificado de outro CNPJ (593) para a captura e avisa, sem ficar batendo na SEFAZ', async () => {
    await comA1(a, s)
    await a.sql`update cliente set documento = '99888777000166' where escritorio_id = ${s.esc} and id = ${s.cliente}`
    const [r] = (await rodar(a, s.esc)).filter((x) => x.capacidade === 'nfe.distribuir')
    expect(r).toMatchObject({ codigo: 'CREDENCIAL' })
    a.relogio.passar(HORA)
    const antes = m.pedidos('nfe').length
    await rodar(a, s.esc)
    expect(m.pedidos('nfe')).toHaveLength(antes)
  })

  it('certificado vencido: a captura para antes de falar com o órgão, o aviso sai, e o novo A1 religa do mesmo ponto', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s, { ate: new Date(Date.now() + 2 * 86_400_000) })
    await rodar(a, s.esc)
    a.relogio.passar(3 * 86_400)
    const antes = m.pedidos('nfe').length
    await rodar(a, s.esc)
    expect(m.pedidos('nfe')).toHaveLength(antes)
    const k = await cursor('nfe.distribuir')
    expect(k).toMatchObject({ situacao: 'pausado', motivo: 'credencial' })
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(2)))
    await comA1(a, s, { ate: new Date(Date.now() + 300 * 86_400_000) })
    await rodar(a, s.esc)
    expect((await notas(a, s.esc)).map((n) => n.numero)).toEqual(['1', '2'])
  })
})

describe('resumo, ciência e eventos', () => {
  it('o resumo pede a ciência sozinho quando o termo autoriza; o XML inteiro chega depois e completa a mesma nota', async () => {
    const n = compra(10, { valor: 9_900 })
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(n))
    await comA1(a, s)
    await rodar(a, s.esc)
    expect([...m.eventos.values()]).toEqual([{ tipo: '210210', documento: s.cnpj, justificativa: null }])
    expect((await notas(a, s.esc))[0]).toMatchObject({ completude: 'resumo', manifestacao: 'ciencia', papel: 'destinatario', destinatario_documento: s.cnpj })
    // A distribuição devolve a própria ciência e o documento inteiro.
    m.publicar('nfe', s.cnpj, 'resEvento_v1.01.xsd', resEvento({ ...n }, '210210', 'Ciencia da Operacao'))
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(n))
    a.relogio.passar(HORA)
    await rodar(a, s.esc)
    const todas = await notas(a, s.esc)
    expect(todas).toHaveLength(1)
    expect(todas[0]).toMatchObject({ completude: 'completa', manifestacao: 'ciencia', chave: chaveNFe(n) })
    expect(todas[0]!.tributos).toMatchObject({ produtos: 9_900 })
    expect(m.eventos.size).toBe(1)
  })

  it('sem a autorização no termo, com o prazo passado ou com a nota cancelada, ninguém dá ciência', async () => {
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(1)))
    await comA1(a, s, { servicos: ['captura'] })
    await rodar(a, s.esc)
    const o = await semearNotas(a)
    m.publicar('nfe', o.cnpj, 'resNFe_v1.01.xsd', resNFe({ destinatario: o.cnpj, numero: 2, em: ha(30) }))
    m.publicar('nfe', o.cnpj, 'resNFe_v1.01.xsd', resNFe({ destinatario: o.cnpj, numero: 3, em: ha(1) }, { situacao: '3' }))
    await comA1(a, o)
    await rodar(a, o.esc)
    expect(m.eventos.size).toBe(0)
    expect((await notas(a, o.esc)).map((n) => n.situacao)).toEqual(['autorizada', 'cancelada'])
  })

  it('a ciência que entrou e perdeu a resposta não sai duas vezes: a repetição volta 573 e vale como feita', async () => {
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(1)))
    await comA1(a, s)
    m.estado.derrubar_evento = true
    await rodar(a, s.esc)
    m.estado.derrubar_evento = false
    a.relogio.passar(600)
    await rodar(a, s.esc)
    expect(m.eventos.size).toBe(1)
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('ciencia')
    expect((await a.sql`select resposta from conexao_execucao where escritorio_id = ${s.esc} and tipo = 'envio'`).map((x) => (x.resposta as { repetido?: boolean } | null)?.repetido)).toEqual([true])
  })

  it('a conclusiva que ficou em dúvida se resolve quando o próprio evento volta pela distribuição', async () => {
    const n = compra(1)
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(n))
    await comA1(a, s)
    await rodar(a, s.esc)
    const chave = chaveNFe(n)
    const { conexao_id } = await cursor('nfe.distribuir')
    const emDuvida = async (evento: string) => (await a.sql`insert into conexao_execucao (escritorio_id, conexao_id, conector_id, capacidade, tipo, versao_adaptador, cliente_id, chave, entrada, situacao, pode_ter_saido, pedido_por) values (${s.esc}, ${conexao_id as string}, 'nfe_distribuicao', 'nfe.manifestar', 'envio', '1', ${s.cliente}, ${`${chave}:${evento}`}, '{}', 'em_duvida', true, 'teste') returning id`)[0]!.id as string
    const [certa, outra] = [await emDuvida('confirmada'), await emDuvida('desconhecida')]
    m.publicar('nfe', s.cnpj, 'resEvento_v1.01.xsd', resEvento(n, '210200', 'Confirmacao da Operacao'))
    a.relogio.passar(HORA)
    await rodar(a, s.esc)
    const situacao = async (id: string) => (await a.sql`select situacao, pode_ter_saido, resposta from conexao_execucao where id = ${id}`)[0]
    expect(await situacao(certa)).toMatchObject({ situacao: 'ok', pode_ter_saido: false, resposta: { repetido: true } })
    expect(await situacao(outra)).toMatchObject({ situacao: 'em_duvida' })
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('confirmada')
  })

  it('cancelamento muda a nota, antes ou depois dela, e aparece na linha do tempo; a de cima não volta atrás', async () => {
    const n1 = compra(1), n2 = compra(2)
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(n1))
    m.publicar('nfe', s.cnpj, 'procEventoNFe_v1.00.xsd', procEventoNFe(n1))
    m.publicar('nfe', s.cnpj, 'resEvento_v1.01.xsd', resEvento(n2, '110111', 'Cancelamento'))
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(n2))
    const frete = { remetente: FORNECEDOR, destinatario: s.cnpj, toma: '3' as const, numero: 3, em: ha(2) }
    m.publicar('cte', s.cnpj, 'procCTe_v4.00.xsd', procCTe(frete))
    m.publicar('cte', s.cnpj, 'procEventoCTe_v4.00.xsd', procEventoCTe(frete))
    const servico = { prestador: FORNECEDOR, tomador: s.cnpj, numero: 4, em: ha(1) }
    m.publicar('nfse', s.cnpj, 'NFSE', nfse(servico))
    m.publicar('nfse', s.cnpj, 'EVENTO', eventoNFSe(servico))
    await comA1(a, s)
    await rodar(a, s.esc)
    expect((await notas(a, s.esc)).map((n) => [n.modelo, n.numero, n.situacao])).toEqual([['cte', '3', 'cancelada'], ['nfe', '1', 'cancelada'], ['nfe', '2', 'cancelada'], ['nfse', '4', 'cancelada']])
    expect((await notas(a, s.esc))[3]).toMatchObject({ chave: chaveNFSe(servico), sentido: 'entrada', papel: 'tomador' })
    expect((await eventosDe(a, s.esc, 'nota.cancelar')).length).toBeGreaterThanOrEqual(3)
  })
})

describe('CT-e', () => {
  it('manda a UF do perfil fiscal vigente; sem ela, diz o que falta em vez de perguntar', async () => {
    m.publicar('cte', s.cnpj, 'procCTe_v4.00.xsd', procCTe({ remetente: FORNECEDOR, destinatario: s.cnpj, toma: '3', numero: 3, em: ha(2) }))
    await a.sql`update versao_perfil set vigente_ate = '2025-12-31' where escritorio_id = ${s.esc}`
    await comA1(a, s)
    await rodar(a, s.esc)
    expect(m.pedidos('cte')).toHaveLength(0)
    expect((await a.sql`select ultima_falha_texto from conexao_cursor where escritorio_id = ${s.esc} and capacidade = 'cte.distribuir'`)[0]!.ultima_falha_texto).toMatch(/sem a UF no perfil fiscal/)
    await a.sql`insert into versao_perfil (escritorio_id, cliente_id, vigente_de, regime, uf, motivo_versao, fonte) values (${s.esc}, ${s.cliente}, '2026-01-01', 'simples', 'MG', 'mudou de sede', 'manual')`
    const [parado] = await a.c.parados(s.admin, {})
    expect(parado).toMatchObject({ tipo: 'captura', capacidade: 'cte.distribuir' })
    await a.c.reprocessar(s.admin, { id: parado!.id })
    await rodar(a, s.esc)
    expect(m.pedidos('cte')[0]!.corpo.toString()).toContain('<cUFAutor>31</cUFAutor>')
    expect(await notas(a, s.esc)).toHaveLength(1)
  })
})

describe('autXML e NFS-e', () => {
  it('uma conexão do escritório serve todos os clientes: a saída vai para o emitente dela, a de quem não é cliente é ignorada', async () => {
    const escritorio = `${s.cnpj.slice(0, 8)}000271`.replace(/^../, '55')
    await a.sql`update escritorio set cnpj = ${escritorio} where id = ${s.esc}`
    await a.sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '22.333.444/0001-55', 'Mercado Dois', 'ativo', '2024-01-01', 'simples')`
    m.publicar('nfe', escritorio, 'procNFe_v4.00.xsd', procNFe({ emitente: s.cnpj, destinatario: '99999999000199', numero: 1, em: ha(1), autxml: escritorio }))
    // Venda de um cliente para o outro: é saída de um e entrada do outro.
    m.publicar('nfe', escritorio, 'procNFe_v4.00.xsd', procNFe({ emitente: '22333444000155', destinatario: s.cnpj, numero: 2, em: ha(1), autxml: escritorio }))
    m.publicar('nfe', escritorio, 'procNFe_v4.00.xsd', procNFe({ emitente: FORNECEDOR, destinatario: '99999999000199', numero: 3, em: ha(1), autxml: escritorio }))
    await comA1(a, s, { tipo: 'ecnpj_escritorio', cnpj: escritorio, servicos: ['captura'] })
    const r = await rodar(a, s.esc)
    expect(r.map((x) => [x.capacidade, x.novos])).toEqual([['nfe.distribuir_autxml', 3]])
    expect((await notas(a, s.esc)).map((n) => [n.cliente_id, n.sentido, n.numero, n.origem])).toEqual([[s.cliente, 'entrada', '2', 'nfe_autxml'], [s.cliente, 'saida', '1', 'nfe_autxml'], ['c-2', 'saida', '2', 'nfe_autxml']])
  })

  it('NF-e de entrada emitida pelo próprio cliente (tpNF 0) é entrada dele', async () => {
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe({ emitente: s.cnpj, destinatario: FORNECEDOR, numero: 1, em: ha(1), tpNF: '0' }))
    await comA1(a, s)
    await rodar(a, s.esc)
    expect((await notas(a, s.esc))[0]).toMatchObject({ sentido: 'entrada', papel: 'emitente' })
  })

  it('ADN: mais de um lote, fila vazia (404 com corpo), 429 com Retry-After e endereço que mudou (404 sem corpo)', async () => {
    for (let i = 1; i <= 55; i++) m.publicar('nfse', s.cnpj, 'NFSE', nfse({ prestador: s.cnpj, tomador: FORNECEDOR, numero: i, em: ha(1) }))
    await comA1(a, s)
    const nfseDe = async () => (await rodar(a, s.esc)).find((x) => x.capacidade === 'nfse.distribuir')
    expect(await nfseDe()).toMatchObject({ situacao: 'ok', paginas: 2, novos: 55 })
    a.relogio.passar(HORA)
    expect(await nfseDe()).toMatchObject({ situacao: 'ok', paginas: 1, novos: 0 })
    a.relogio.passar(HORA)
    m.estado.antes = (p) => (p.caminho.startsWith('/contribuintes') ? { status: 429, cabecalhos: { 'retry-after': '120' } } : null)
    expect(await nfseDe()).toMatchObject({ situacao: 'esperando', codigo: 'LIMITE_EXTERNO' })
    a.relogio.passar(121)
    m.estado.antes = (p) => (p.caminho.startsWith('/contribuintes') ? { status: 404, corpo: '<html>Not found</html>' } : null)
    expect(await nfseDe()).toMatchObject({ codigo: 'ESQUEMA_EXTERNO' })
    expect((await cursor('nfse.distribuir')).cursor.nsu).toBeGreaterThan(0)
  })
})

describe('isolamento e segredo', () => {
  it('cliente com CNPJ alfanumérico: certificado, consulta, chave e papel na nota, tudo com as letras', async () => {
    s.cnpj = '12ABC34501DE35'
    await a.sql`update cliente set documento = '12.ABC.345/01DE-35' where escritorio_id = ${s.esc} and id = ${s.cliente}`
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    // Nota para outra filial da mesma empresa, que chega pela mesma raiz.
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(2, { destinatario: '12ABC345000172' })))
    m.publicar('nfse', s.cnpj, 'NFSE', nfse({ prestador: s.cnpj, tomador: FORNECEDOR, numero: 3, em: ha(1) }))
    expect((await comA1(a, s)).credencial.titular_documento).toBe('12ABC34501DE35')
    await rodar(a, s.esc)
    expect((await notas(a, s.esc)).map((n) => [n.modelo, n.numero, n.sentido, n.papel])).toEqual([['nfe', '1', 'entrada', 'destinatario'], ['nfe', '2', 'entrada', 'destinatario'], ['nfse', '3', 'saida', 'prestador']])
    expect(m.pedidos('nfe')[0]!.corpo.toString()).toContain('<CNPJ>12ABC34501DE35</CNPJ>')
  })

  it('a saída de um cliente alfanumérico chega pelo autXML, com a letra também na chave', async () => {
    const escritorio = `${s.cnpj.slice(0, 8)}000271`.replace(/^../, '56')
    await a.sql`update escritorio set cnpj = ${escritorio} where id = ${s.esc}`
    await a.sql`update cliente set documento = '12.abc.345/01de-35' where escritorio_id = ${s.esc} and id = ${s.cliente}`
    const venda = { emitente: '12ABC34501DE35', destinatario: FORNECEDOR, numero: 5, em: ha(1), autxml: escritorio }
    m.publicar('nfe', escritorio, 'procNFe_v4.00.xsd', procNFe(venda))
    await comA1(a, s, { tipo: 'ecnpj_escritorio', cnpj: escritorio, servicos: ['captura'] })
    await rodar(a, s.esc)
    expect(chaveNFe(venda)).toContain('12ABC34501DE35')
    expect((await notas(a, s.esc)).map((n) => [n.sentido, n.papel, n.chave])).toEqual([['saida', 'emitente', chaveNFe(venda)]])
  })

  it('dois escritórios com o mesmo CNPJ: cada um tem o seu cursor e as suas notas, e nenhum vê as do outro', async () => {
    const o = await semearNotas(a)
    await a.sql`update cliente set documento = ${s.cnpj} where escritorio_id = ${o.esc}`
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe(compra(1)))
    await comA1(a, s)
    await comA1(a, o, { cnpj: s.cnpj })
    await rodar(a, s.esc)
    expect(await notas(a, o.esc)).toHaveLength(0)
    expect(await doBanco(a.sql, o.esc, (tx) => tx`select 1 from nota`)).toHaveLength(0)
    expect(await doBanco(a.sql, s.esc, (tx) => tx`select 1 from nota`)).toHaveLength(1)
    // O papel da API não escreve no escritório alheio nem com o id certo.
    await expect(doBanco(a.sql, o.esc, (tx) => tx`insert into nota (escritorio_id, cliente_id, modelo, chave, sentido, papel, completude, origem) values (${s.esc}, ${s.cliente}, 'nfe', 'x', 'entrada', 'destinatario', 'completa', 'x')`)).rejects.toThrow(/row-level security/)
    // A SEFAZ conta por CNPJ, não por escritório: para o segundo, é outro sistema na fila: para e pergunta.
    expect((await rodar(a, o.esc)).find((x) => x.capacidade === 'nfe.distribuir')).toMatchObject({ situacao: 'pausada', codigo: 'LIMITE_EXTERNO' })
  })

  it('nada do certificado aparece no banco, nos registros nem no que sai para o órgão', async () => {
    m.publicar('nfe', s.cnpj, 'resNFe_v1.01.xsd', resNFe(compra(1)))
    const { segredos } = await comA1(a, s)
    await rodar(a, s.esc)
    const saiu = m.pedidos('nfe').map((p) => p.corpo.toString()).join('\n') + JSON.stringify(a.registros)
    const banco: string[] = []
    for (const { tablename: t } of await a.sql`select tablename from pg_tables where schemaname = 'public' and exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = tablename and c.column_name = 'escritorio_id')`) banco.push(JSON.stringify(await a.sql`select to_jsonb(t) as l from ${a.sql(t as string)} t where escritorio_id = ${s.esc}`))
    for (const x of segredos) {
      expect(saiu).not.toContain(x)
      expect(banco.join('\n')).not.toContain(x)
    }
  })
})

it('tudo o que saiu e voltou da SEFAZ nesta rodada passa no XSD oficial', async () => {
  for (const [xsd, l] of [['nfe/distDFeInt_v1.01.xsd', m.xmls.distDFeInt], ['nfe/retDistDFeInt_v1.01.xsd', m.xmls.retDistDFeInt], ['nfe/envConfRecebto_v1.00.xsd', m.xmls.envEvento], ['nfe/retEnvConfRecebto_v1.00.xsd', m.xmls.retEnvEvento], ['nfe/envEvento_v1.00.xsd', m.xmls.envEvento], ['nfe/retEnvEvento_v1.00.xsd', m.xmls.retEnvEvento], ['cte/distDFeInt_v1.00.xsd', m.xmls.distCTe], ['cte/retDistDFeInt_v1.00.xsd', m.xmls.retDistCTe]] as const) {
    expect(l.size, xsd).toBeGreaterThan(0)
    const comLetra = [...l].filter((x) => /<CNPJ>[0-9]*[A-Z]/.test(x))
    // A distribuição do CT-e ainda não tem esquema publicado que aceite letra no CNPJ (BE-E4A.md, "CNPJ
    // alfanumérico"): o pedido do cliente alfanumérico fica de fora só nela.
    const conferir = xsd.startsWith('cte/') ? [...l].filter((x) => !comLetra.includes(x)) : [...comLetra.slice(0, 5), ...[...l].filter((x) => !comLetra.includes(x)).slice(0, 25)]
    expect(conferir.length, xsd).toBeGreaterThan(0)
    if (xsd === 'nfe/distDFeInt_v1.01.xsd') expect(comLetra.length, xsd).toBeGreaterThan(0)
    expect(await errosDoEsquema(xsd, conferir.slice(0, 30)), xsd).toEqual([])
  }
})
