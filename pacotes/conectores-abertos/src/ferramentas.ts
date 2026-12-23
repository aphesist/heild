import { z } from 'zod'
import { definirFerramenta, ErroHeild, type DefinicaoFerramenta, type Ferramenta } from '@heild/processos'
import { Calendario, procedenciaDoCalendario } from './calculo/calendario.ts'
import { exigirAtual, juntar, marcar } from './calculo/procedencia.ts'
import { fatorDiario, jurosDeMora, mensais } from './calculo/selic.ts'
import { fimDoMes, ptax, serie, SERIES, type Indice } from './fontes/bcb.ts'
import { cru, regimeGeral, versao } from './fontes/calculadora-rfb.ts'
import { cep } from './fontes/cep.ts'
import { feriados } from './fontes/feriados.ts'
import { normas } from './fontes/senado.ts'
import { cnaes, municipios, ncm, simples } from './fontes/tabelas.ts'
import type { Fontes } from './fontes/todas.ts'
import { CompetenciaIso, diasEntre, existe, hojeEmBrasilia, mesDe, somarMeses } from './nucleo/datas.ts'
import { Decimal } from './nucleo/decimal.ts'
import { ErroFonte } from './nucleo/erro.ts'
import type { Procedencia } from './nucleo/fonte.ts'

/** A regra usada nas parcelas de multa e juros. Não há fonte oficial que diga a do Sicalc. */
const ARREDONDAMENTO = { regra: 'centavo_mais_proximo_por_parcela', conferido_com_sicalc: false }
const NOTA_DO_ARREDONDAMENTO = 'Cada parcela arredondada ao centavo mais próximo. Não conferido contra o Sicalc: confira o valor na guia antes de pagar.'

/**
 * O que acontece com o vencimento em dia sem expediente bancário, por tributo (o chamador não
 * escolhe). `null`: fora desta ferramenta. `dia_util`: o prazo já é definido em dias úteis.
 */
const TRIBUTOS = {
  inss_dctfweb: 'antecipa',
  contribuinte_individual_por_conta_propria: 'prorroga',
  pis_cofins: 'antecipa',
  ipi: 'antecipa',
  irpj: 'antecipa',
  csll: 'antecipa',
  irrf_mensal: 'antecipa',
  retencoes_pis_cofins_csll: 'antecipa',
  iof: 'dia_util',
  das: 'prorroga',
  empregador_domestico: null,
  dae_mei_empregado: null,
  iss: null,
  icms: null,
  fgts: null,
} as const
type Tributo = keyof typeof TRIBUTOS
const DAE = 'o DAE inclui FGTS, que não segue a Lei 9.430/1996: emita a guia atualizada no eSocial'
const FORA: Partial<Record<Tributo, string>> = { iss: 'é municipal', icms: 'é estadual', fgts: 'não segue a Lei 9.430/1996 (use o FGTS Digital)', empregador_domestico: DAE, dae_mei_empregado: DAE }

/** IRPJ e CSLL: qual pagamento é. Só os três primeiros têm a conta certa aqui. */
const QUOTAS = ['trimestral_unica', 'estimativa', '1', '2', '3', 'ajuste_anual'] as const
const COM_JUROS_EM_DIA: Partial<Record<(typeof QUOTAS)[number], string>> = {
  '2': 'A 2ª quota tem juros mesmo paga em dia (Lei 9.430/1996, art. 5º, §3º)',
  '3': 'A 3ª quota tem juros mesmo paga em dia (Lei 9.430/1996, art. 5º, §3º)',
  ajuste_anual: 'O saldo do ajuste anual tem Selic desde 1º de fevereiro, mesmo pago em dia (Lei 9.430/1996, arts. 6º, §2º, e 28)',
}

export interface OpcoesFerramentas {
  fontes: () => Fontes
  calculadoraBase: string
  /** Teto da ferramenta inteira: abaixo do teto do pedido HTTP (15 s). */
  tempoMs: number
}

const meta = (nome: string): Ferramenta => ({ nome, modulo: 'plataforma', nivel: 'ler', setor: 'geral' })

const Data = z.string().refine(existe, 'Data no formato AAAA-MM-DD.')
const Competencia = z.string().regex(CompetenciaIso, 'Competência no formato AAAA-MM.')
const Centavos = z.number().int().min(0).max(1_000_000_000_000)
const Taxa = z.string().regex(/^\d{1,3}(\.\d{1,8})?$/, 'Número decimal em texto, com ponto.')
const Feriados = z.array(Data).max(60).optional()
const UF = z.enum(['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'])
const Calendarios = z.enum(['bancario', 'nacional'])

const percentual = (d: Decimal) => d.fixo(6)

export function ferramentasAbertas(o: OpcoesFerramentas): DefinicaoFerramenta[] {
  const f = () => o.fontes()

  function ferramenta<E extends z.ZodObject>(nome: string, descricao_modelo: string, entrada: E, executar: (e: z.infer<E>) => Promise<unknown>): DefinicaoFerramenta {
    return definirFerramenta({
      nome,
      versao: 1,
      descricao_modelo,
      entrada,
      meta: meta(nome),
      exposta_mcp: true,
      recorte: 'geral',
      executar: async (e) => {
        let relogio: ReturnType<typeof setTimeout> | undefined
        try {
          const dados = await Promise.race([
            executar(e),
            new Promise<never>((_, nao) => {
              relogio = setTimeout(() => nao(new ErroFonte('INDISPONIVEL', 'A fonte demorou demais. Tente de novo em instantes.', nome)), o.tempoMs)
            }),
          ])
          return { resultado: 'ok', dados }
        } catch (erro) {
          if (!(erro instanceof ErroFonte)) throw erro
          // O envelope do motor não tem `tentar_de_novo_em`; a hora vai na ação sugerida.
          // Fonte fora ou no limite: a mensagem diz o que fazer. Base própria não carregada não se resolve tentando.
          const repetir = (erro.codigo === 'INDISPONIVEL' || erro.codigo === 'LIMITE_EXTERNO') && erro.fonte !== 'dados_abertos_cnpj' && !erro.message.includes('Tente de novo')
          throw new ErroHeild(erro.codigo, repetir ? `${erro.message} Tente de novo em instantes.` : erro.message, null, erro.tentar_de_novo_em ? { tentar_de_novo_em: erro.tentar_de_novo_em } : null)
        } finally {
          clearTimeout(relogio)
        }
      },
    }) as unknown as DefinicaoFerramenta
  }

  const comFontes = <T extends object>(dados: T, ps: Procedencia[]) => ({ ...dados, fontes: juntar(ps) })
  const calculado = <T extends object>(nome: string, entrada: unknown, resultado: T, memoria: string[], ps: Procedencia[]) => {
    exigirAtual(ps)
    return comFontes({ ...resultado, memoria, marca: marcar(nome, entrada, resultado) }, ps)
  }
  const doCalendario = () => procedenciaDoCalendario(f().bcb_sgs.agora())

  return [
    ferramenta('cadastro.consultar_cep', 'Endereço e código IBGE do município de um CEP.', z.object({ cep: z.string().regex(/^\d{5}-?\d{3}$/) }).strict(), async (e) => {
      const r = await cep(f().brasilapi_cep, f().viacep, e.cep.replace('-', ''))
      return { ...r.valor, origem_externa: ['logradouro', 'bairro', 'municipio'], fontes: [r.procedencia] }
    }),

    ferramenta(
      'cadastro.buscar_municipio',
      'Municípios e códigos do IBGE, por código, nome ou UF.',
      z.object({ codigo_ibge: z.string().regex(/^\d{7}$/).optional(), nome: z.string().min(2).max(80).optional(), uf: UF.optional(), limite: z.number().int().min(1).max(50).default(20) }).strict(),
      async (e) => {
        const r = await municipios(f().ibge)
        const nome = e.nome ? simples(e.nome) : null
        const achados = r.valor.filter((m) => (!e.codigo_ibge || m.codigo_ibge === e.codigo_ibge) && (!e.uf || m.uf === e.uf) && (!nome || simples(m.nome).includes(nome)))
        // Nome exato primeiro ("Rio Grande" antes de "Rio Grande da Serra").
        achados.sort((a, b) => Number(simples(b.nome) === nome) - Number(simples(a.nome) === nome) || a.nome.localeCompare(b.nome))
        return comFontes({ total: achados.length, municipios: achados.slice(0, e.limite) }, [r.procedencia])
      },
    ),

    ferramenta(
      'cadastro.consultar_cnae',
      'Subclasses da CNAE (IBGE), por código de 7 dígitos ou por palavras da descrição.',
      z.object({ codigo: z.string().max(12).optional(), texto: z.string().min(3).max(80).optional(), limite: z.number().int().min(1).max(50).default(20) }).strict().refine((x) => Boolean(x.codigo) !== Boolean(x.texto), 'Informe o código ou o texto.'),
      async (e) => {
        const r = await cnaes(f().ibge)
        const codigo = e.codigo?.replace(/\D/g, '')
        const palavras = e.texto ? simples(e.texto).split(/\s+/) : []
        const achados = r.valor.filter((c) => (codigo ? c.codigo.startsWith(codigo) : palavras.every((p) => simples(c.descricao).includes(p))))
        return comFontes({ total: achados.length, cnaes: achados.slice(0, e.limite) }, [r.procedencia])
      },
    ),

    ferramenta(
      'fiscal.consultar_ncm',
      'NCM vigente na data (Portal Único Siscomex), por código ou por palavras da descrição, com a hierarquia do código.',
      z.object({ codigo: z.string().max(12).optional(), texto: z.string().min(3).max(80).optional(), data: Data.optional(), limite: z.number().int().min(1).max(50).default(20) }).strict().refine((x) => Boolean(x.codigo) !== Boolean(x.texto), 'Informe o código ou o texto.'),
      async (e) => {
        const r = await ncm(f().siscomex_ncm)
        const data = e.data ?? hojeEmBrasilia(f().siscomex_ncm.agora())
        const vigentes = r.valor.itens.filter((n) => n.inicio <= data && data <= n.fim)
        const codigo = e.codigo?.replace(/\D/g, '')
        const palavras = e.texto ? simples(e.texto).split(/\s+/) : []
        const achados = vigentes.filter((n) => (codigo ? n.codigo.startsWith(codigo) : palavras.every((p) => simples(n.descricao).includes(p))))
        const hierarquia = codigo ? vigentes.filter((n) => n.codigo.length < codigo.length && codigo.startsWith(n.codigo)).map((n) => ({ codigo: n.codigo, descricao: n.descricao })) : []
        return comFontes({ data, ato: r.valor.ato, total: achados.length, hierarquia, itens: achados.slice(0, e.limite).map((n) => ({ codigo: n.codigo, descricao: n.descricao })) }, [r.procedencia])
      },
    ),

    ferramenta('calendario.feriados', 'Feriados nacionais do ano (calendário bancário ou só os de lei). Sem estaduais e municipais. O último dia útil do ano não é feriado, mas não tem expediente bancário (`calculo.dias_uteis` considera).', z.object({ ano: z.number().int().min(2000).max(2100), calendario: Calendarios.default('bancario') }).strict(), async (e) => {
      const r = await feriados(f().brasilapi_feriados, e.ano)
      const lista = e.calendario === 'bancario' ? r.feriados : r.feriados.filter((x) => x.nome !== 'Carnaval' && x.nome !== 'Corpus Christi')
      return { ano: e.ano, calendario: e.calendario, feriados: lista, fontes: [r.procedencia] }
    }),

    ferramenta(
      'bcb.serie',
      'Série do Banco Central (SGS): Selic (meta, diária, mensal), IPCA, INPC e IGP-M, por período.',
      z.object({ indice: z.enum(Object.keys(SERIES) as [Indice, ...Indice[]]), de: Data, ate: Data }).strict().refine((x) => x.de <= x.ate, 'A data final vem antes da inicial.'),
      async (e) => {
        const r = await serie(f().bcb_sgs, e.indice, e.de, e.ate)
        // Teto de resposta: os 400 pontos mais recentes do período.
        // A Selic do mês que ainda corria na hora da leitura é parcial, e o ponto diz isso.
        const parcial = (p: { data: string }) => e.indice === 'selic_mensal' && Date.parse(r.lidoEm.get(Number(p.data.slice(0, 4)))!) < fimDoMes(p.data.slice(0, 7))
        return comFontes({ indice: e.indice, unidade: SERIES[e.indice].unidade, total: r.pontos.length, pontos: r.pontos.slice(-400).map((p) => (parcial(p) ? { ...p, parcial: true } : p)) }, r.procedencias)
      },
    ),

    ferramenta(
      'calculo.dias_uteis',
      'Dias úteis com feriados: `contar` (depois de `data` até `ate`), `somar` (`dias`, aceita negativo) ou `ajustar` (cai em dia não útil: próximo ou anterior).',
      z.object({ operacao: z.enum(['contar', 'somar', 'ajustar']), data: Data, ate: Data.optional(), dias: z.number().int().min(-750).max(750).optional(), sentido: z.enum(['proximo', 'anterior']).default('proximo'), calendario: Calendarios.default('bancario'), feriados_adicionais: Feriados }).strict(),
      async (e) => {
        const cal = new Calendario(e.calendario, e.feriados_adicionais)
        const base = { operacao: e.operacao, data: e.data, calendario: e.calendario }
        let resultado: object
        if (e.operacao === 'contar') {
          if (!e.ate) throw new ErroFonte('ENTRADA_INVALIDA', 'Para contar, informe `ate`.', 'calendario')
          resultado = { ...base, ate: e.ate, dias_uteis: cal.contar(e.data, e.ate) }
        } else if (e.operacao === 'somar') {
          if (e.dias === undefined) throw new ErroFonte('ENTRADA_INVALIDA', 'Para somar, informe `dias`.', 'calendario')
          resultado = { ...base, dias: e.dias, resultado: cal.somar(e.data, e.dias) }
        } else {
          const motivo = cal.motivoDeNaoSerUtil(e.data)
          resultado = { ...base, util: motivo === null, motivo, resultado: cal.ajustar(e.data, e.sentido === 'proximo' ? 1 : -1) }
        }
        return calculado('calculo.dias_uteis', e, resultado, ['Sábado, domingo e feriado nacional (calculado pela lei) não contam.', ...(e.calendario === 'bancario' ? ['No calendário bancário, Carnaval, Corpus Christi e o último dia útil do ano também não.'] : [])], [doCalendario()])
      },
    ),

    ferramenta(
      'calculo.cambio',
      'Câmbio do Banco Central (PTAX de fechamento) numa data, com conversão para reais. Em dia não útil, usa o anterior e diz qual; dia útil ainda sem fechamento é erro.',
      z.object({ moeda: z.enum(['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'DKK', 'NOK', 'SEK']), data: Data.optional(), lado: z.enum(['compra', 'venda']).default('venda'), valor_centavos: Centavos.optional() }).strict(),
      async (e) => {
        const data = e.data ?? hojeEmBrasilia(f().bcb_ptax.agora())
        const r = await ptax(f().bcb_ptax, e.moeda, data)
        const cotacao = r.cotacao[e.lado]
        exigirAtual([r.procedencia])
        const convertido = e.valor_centavos === undefined ? null : Decimal.de(e.valor_centavos).vezes(Decimal.de(cotacao)).inteiro()
        const resultado = { moeda: e.moeda, data_pedida: data, data_da_cotacao: r.cotacao.data_da_cotacao, lado: e.lado, cotacao, valor_centavos: e.valor_centavos ?? null, reais_centavos: convertido }
        const memoria = [`PTAX de fechamento de ${e.moeda}, ${e.lado}, de ${r.cotacao.data_da_cotacao}: R$ ${cotacao}.`]
        if (r.cotacao.data_da_cotacao !== data) memoria.push(`${data} não é dia útil: usei o último fechamento anterior.`)
        if (convertido !== null) memoria.push('Valor em reais arredondado ao centavo mais próximo.')
        return calculado('calculo.cambio', e, resultado, memoria, [r.procedencia])
      },
    ),

    ferramenta(
      'calculo.correcao_selic',
      'Corrige um valor pela Selic: `diaria` (composta, de data_inicial inclusive a data_final exclusive) ou `mora_federal` (soma mensal mais 1% no mês do pagamento).',
      z.object({ valor_centavos: Centavos, data_inicial: Data, data_final: Data, metodo: z.enum(['diaria', 'mora_federal']).default('diaria') }).strict().refine((x) => x.data_inicial <= x.data_final, 'A data final vem antes da inicial.'),
      async (e) => {
        const valor = Decimal.de(e.valor_centavos)
        const base = { metodo: e.metodo, data_inicial: e.data_inicial, data_final: e.data_final, valor_centavos: e.valor_centavos }
        if (e.metodo === 'diaria') {
          const r = await fatorDiario(f().bcb_sgs, e.data_inicial, e.data_final)
          const corrigido = valor.vezes(r.fator).inteiro()
          const resultado = { ...base, fator: r.fator.fixo(12), dias_uteis: r.dias, corrigido_centavos: corrigido, correcao_centavos: corrigido - e.valor_centavos }
          return calculado('calculo.correcao_selic', e, resultado, [`Selic diária (SGS 11) composta em ${r.dias} dias úteis, de ${e.data_inicial} (inclusive) a ${e.data_final} (exclusive).`, 'Valor corrigido arredondado ao centavo mais próximo.'], r.procedencias)
        }
        const j = await jurosDeMora(f().bcb_sgs, e.data_inicial, e.data_final)
        const juros = valor.vezes(j.percentual).dividido(Decimal.de(100)).inteiro()
        const resultado = { ...base, percentual: percentual(j.percentual), juros_centavos: juros, corrigido_centavos: e.valor_centavos + juros, arredondamento: ARREDONDAMENTO }
        return calculado('calculo.correcao_selic', e, resultado, [...memoriaDosJuros(j), NOTA_DO_ARREDONDAMENTO], j.procedencias)
      },
    ),

    ferramenta(
      'calculo.multa_juros',
      'Multa e juros de mora de tributo FEDERAL pago em atraso (Lei 9.430/1996, art. 61). `tributo` define o que acontece com o vencimento em dia sem expediente bancário; ISS, ICMS, FGTS e as guias do eSocial doméstico e do MEI (DAE, que inclui FGTS) são recusados. INSS retido pela empresa de autônomo é `inss_dctfweb`. `irrf_mensal` é só o de vencimento mensal: não use para remessa ao exterior, que vence no fato gerador. Em `irpj` e `csll` informe `quota`; 2ª e 3ª quotas e ajuste anual têm juros mesmo em dia e ainda não são calculados. `iof`: informe a data da guia (dia útil).',
      z
        .object({
          tributo: z.enum(Object.keys(TRIBUTOS) as [Tributo, ...Tributo[]]),
          quota: z.enum(QUOTAS).optional(),
          valor_centavos: Centavos,
          vencimento: Data,
          pagamento: Data,
          feriados_adicionais: Feriados,
        })
        .strict(),
      async (e) => {
        const invalida = (mensagem: string) => new ErroFonte('ENTRADA_INVALIDA', mensagem, 'calendario')
        const regra = TRIBUTOS[e.tributo]
        if (regra === null) throw invalida(`Esta conta não vale para ${e.tributo.toUpperCase()}: ${FORA[e.tributo]}.`)
        const temQuota = e.tributo === 'irpj' || e.tributo === 'csll'
        if (temQuota && !e.quota) throw invalida(`Informe a \`quota\`: ${QUOTAS.join(', ')}.`)
        if (!temQuota && e.quota) throw invalida('`quota` só vale para IRPJ e CSLL.')
        const comJuros = e.quota && COM_JUROS_EM_DIA[e.quota]
        if (comJuros) throw invalida(`${comJuros}: esta ferramenta ainda não calcula. Use o Sicalc.`)
        const cal = new Calendario('bancario', e.feriados_adicionais)
        if (regra === 'dia_util' && !cal.util(e.vencimento)) throw invalida(`O vencimento do ${e.tributo.toUpperCase()} é contado em dias úteis, e a data informada não é (${cal.motivoDeNaoSerUtil(e.vencimento)}). Confira a data da guia.`)
        const vencimento_util = regra === 'dia_util' ? e.vencimento : cal.ajustar(e.vencimento, regra === 'antecipa' ? -1 : 1)
        // Pago em dia sem expediente, a arrecadação é do dia útil seguinte (Sicalc, "data de arrecadação").
        const pagamento_considerado = cal.ajustar(e.pagamento, 1)
        const atrasado = pagamento_considerado > vencimento_util
        // A guia conta a multa do primeiro dia útil após o vencimento; a letra da lei, do dia seguinte.
        const dias = atrasado ? diasEntre(cal.somar(vencimento_util, 1), pagamento_considerado) + 1 : 0
        const diasNaLei = atrasado ? diasEntre(vencimento_util, pagamento_considerado) : 0
        const valor = Decimal.de(e.valor_centavos)
        const multaDe = (n: number) => {
          const pct = Decimal.de('0.33').vezes(Decimal.de(n)).minimo(Decimal.de(20))
          return { pct, centavos: valor.vezes(pct).dividido(Decimal.de(100)).inteiro() }
        }
        const { pct: pctMulta, centavos: multa } = multaDe(dias)
        const literal = diasNaLei !== dias ? multaDe(diasNaLei) : null
        const j = await jurosDeMora(f().bcb_sgs, vencimento_util, atrasado ? pagamento_considerado : vencimento_util)
        const juros = valor.vezes(j.percentual).dividido(Decimal.de(100)).inteiro()
        const resultado = {
          tributo: e.tributo, valor_centavos: e.valor_centavos, vencimento: e.vencimento, regra_vencimento: regra, vencimento_util, pagamento: e.pagamento, pagamento_considerado, dias_de_atraso: dias,
          multa_percentual: pctMulta.fixo(2), multa_centavos: multa, juros_percentual: percentual(j.percentual), juros_centavos: juros, total_centavos: e.valor_centavos + multa + juros,
          contagem_literal_da_lei: literal && { dias_de_atraso: diasNaLei, multa_percentual: literal.pct.fixo(2), multa_centavos: literal.centavos, total_centavos: e.valor_centavos + literal.centavos + juros },
          arredondamento: ARREDONDAMENTO,
        }
        const memoria = [
          ...(vencimento_util !== e.vencimento ? [`O vencimento cai em dia sem expediente bancário e, para ${e.tributo}, ${regra === 'antecipa' ? 'antecipa' : 'prorroga'}: o efetivo é ${vencimento_util}.`] : []),
          ...(pagamento_considerado !== e.pagamento ? [`Pagamento em dia sem expediente bancário conta no dia útil seguinte: ${pagamento_considerado}.`] : []),
          atrasado ? `Multa de 0,33% por dia corrido (${dias}), a partir do primeiro dia útil após o vencimento (regra do Sicalc), limitada a 20%.` : 'Pago no prazo: sem multa e sem juros.',
          ...(literal ? [`A Lei 9.430/1996, art. 61, §1º, fala em primeiro dia subsequente ao vencimento: por essa leitura seriam ${diasNaLei} dias (${literal.pct.fixo(2)}%).`] : []),
          ...(atrasado ? memoriaDosJuros(j) : []),
          '"Dia útil" é o do calendário bancário nacional, com os feriados informados e sem o último dia útil do ano.',
          ...(e.feriados_adicionais?.length ? [] : ['Feriado municipal ou estadual não informado; o Sicalc os considera.']),
          NOTA_DO_ARREDONDAMENTO,
        ]
        return calculado('calculo.multa_juros', e, resultado, memoria, [doCalendario(), ...j.procedencias])
      },
    ),

    ferramenta(
      'calculo.indice_acumulado',
      'Acumulado de IPCA, INPC ou IGP-M entre duas competências (inclusive), com o valor reajustado.',
      z.object({ indice: z.enum(['ipca', 'inpc', 'igpm']), competencia_inicial: Competencia, competencia_final: Competencia, valor_centavos: Centavos.optional() }).strict().refine((x) => x.competencia_inicial <= x.competencia_final, 'A competência final vem antes da inicial.'),
      async (e) => {
        if (e.competencia_final >= somarMeses(mesDe(hojeEmBrasilia(f().bcb_sgs.agora())), 1)) throw new ErroFonte('DADO_NAO_PUBLICADO', 'Competência futura não tem índice.', 'bcb_sgs')
        const r = await mensais(f().bcb_sgs, e.indice, e.competencia_inicial, e.competencia_final)
        const fator = r.meses.reduce((a, m) => a.vezes(Decimal.de(m.taxa).comoFator()), Decimal.um)
        const reajustado = e.valor_centavos === undefined ? null : Decimal.de(e.valor_centavos).vezes(fator).inteiro()
        const resultado = {
          indice: e.indice, competencia_inicial: e.competencia_inicial, competencia_final: e.competencia_final, meses: r.meses.length,
          fator: fator.fixo(12), acumulado_percentual: fator.menos(Decimal.um).vezes(Decimal.de(100)).fixo(6), valor_centavos: e.valor_centavos ?? null, reajustado_centavos: reajustado,
          arredondamento: 'centavo_mais_proximo',
        }
        return calculado('calculo.indice_acumulado', e, resultado, ['Índices compostos mês a mês; valor reajustado arredondado ao centavo mais próximo.', ...r.meses.map((m) => `${m.competencia}: ${m.taxa}%`)], r.procedencias)
      },
    ),

    ferramenta(
      'reforma.simular',
      'Simula CBS, IBS e IS na Calculadora de Tributos da Receita (piloto). Fato gerador a partir de 2027 exige as alíquotas nominais.',
      z
        .object({
          data_hora_fato_gerador: z.iso.datetime({ offset: true }),
          codigo_municipio: z.string().regex(/^\d{7}$/),
          uf: UF,
          itens: z
            .array(
              z
                .object({
                  numero: z.number().int().min(1).max(990),
                  ncm: z.string().regex(/^\d{8}$/).optional(),
                  nbs: z.string().regex(/^\d{9}$/).optional(),
                  cst: z.string().regex(/^\d{3}$/),
                  cclasstrib: z.string().regex(/^\d{6}$/),
                  base_calculo_centavos: Centavos,
                  quantidade: Taxa.optional(),
                  unidade: z.string().max(6).optional(),
                  aliquotas: z.object({ cbs: Taxa, ibs_estadual: Taxa, ibs_municipal: Taxa }).strict().optional(),
                })
                .strict(),
            )
            .min(1)
            .max(50),
        })
        .strict(),
      async (e) => {
        const fonte = f().calculadora_rfb
        const v = await versao(fonte, o.calculadoraBase)
        const corpo = {
          id: marcar('reforma.simular', e, null),
          versao: '1.0.0',
          dhFatoGerador: e.data_hora_fato_gerador,
          municipio: Number(e.codigo_municipio),
          uf: e.uf,
          itens: e.itens.map((i) => ({
            numero: i.numero,
            ncm: i.ncm,
            nbs: i.nbs,
            cst: i.cst,
            cClassTrib: i.cclasstrib,
            baseCalculo: cru(Decimal.de(i.base_calculo_centavos).dividido(Decimal.de(100)).fixo(2)),
            quantidade: i.quantidade === undefined ? undefined : cru(i.quantidade),
            unidade: i.unidade,
            aliquotasNominais: i.aliquotas && { cbs: cru(i.aliquotas.cbs), ibsEstadual: cru(i.aliquotas.ibs_estadual), ibsMunicipal: cru(i.aliquotas.ibs_municipal) },
          })),
        }
        const r = await regimeGeral(fonte, o.calculadoraBase, corpo, v.valor)
        const resultado = { versao_app: v.valor.versaoApp, versao_db: v.valor.versaoDb, calculo: r.valor }
        return calculado('reforma.simular', e, resultado, [`Calculadora da Receita ${v.valor.versaoApp}, base ${v.valor.versaoDb}. Valores como a Receita devolveu.`], [v.procedencia, r.procedencia])
      },
    ),

    ferramenta(
      'legislacao.norma_federal',
      'Identifica uma norma federal (Senado): nome, ementa e apelidos. Não traz o texto nem interpreta.',
      z.object({ tipo: z.enum(['LEI', 'LCP', 'DEC', 'DEL', 'MPV', 'EMC']), numero: z.number().int().min(1).max(100_000), ano: z.number().int().min(1889).max(2100) }).strict(),
      async (e) => {
        const r = await normas(f().senado, e.tipo, e.numero, e.ano)
        return comFontes({ normas: r.valor.slice(0, 5), origem_externa: ['normas'] }, [r.procedencia])
      },
    ),
  ]
}

function memoriaDosJuros(j: Awaited<ReturnType<typeof jurosDeMora>>): string[] {
  if (!j.um_por_cento_no_mes) return ['Pago no mês do vencimento: sem juros.']
  return [
    j.meses.length ? `Juros: Selic mensal (SGS 4390) somada, ${j.meses.map((m) => `${m.competencia} ${m.taxa}%`).join('; ')}.` : 'Juros: nenhum mês cheio entre o vencimento e o pagamento.',
    `Mais 1% no mês do pagamento (${j.um_por_cento_no_mes}).`,
  ]
}
