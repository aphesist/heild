import { z } from 'zod'
import { cnpjValido, normalizarCnpj } from '@heild/dominio'
import { definirFerramenta, ErroHeild, type DefinicaoFerramenta, type Ferramenta } from '@heild/processos'
import type { Sql } from 'postgres'
import { Calendario, procedenciaDoCalendario } from './calculo/calendario.ts'
import { exigirAtual, juntar, marcar } from './calculo/procedencia.ts'
import { fatorDiario, jurosDeMora, mensais } from './calculo/selic.ts'
import { consultarBase, estabelecimentosDaRaiz } from './cnpj/consulta.ts'
import { fimDoMes, ptax, serie, SERIES, type Indice } from './fontes/bcb.ts'
import { cnpjNaReserva } from './fontes/brasilapi-cnpj.ts'
import { cru, regimeGeral, versao } from './fontes/calculadora-rfb.ts'
import { cep } from './fontes/cep.ts'
import { feriados } from './fontes/feriados.ts'
import { normas } from './fontes/senado.ts'
import { cnaes, municipios, ncm, simples } from './fontes/tabelas.ts'
import type { Fontes } from './fontes/todas.ts'
import { CompetenciaIso, existe, hojeEmBrasilia, mesDe, somarMeses } from './nucleo/datas.ts'
import { Decimal } from './nucleo/decimal.ts'
import { ErroFonte } from './nucleo/erro.ts'
import type { Procedencia } from './nucleo/fonte.ts'

/** A regra usada nas parcelas de multa e juros. Não há fonte oficial que diga a do Sicalc. */
const ARREDONDAMENTO = { regra: 'centavo_mais_proximo_por_parcela', conferido_com_sicalc: false }
const NOTA_DO_ARREDONDAMENTO = 'Cada parcela arredondada ao centavo mais próximo. Não conferido contra o Sicalc: a guia pode diferir em 1 centavo por parcela.'

export interface OpcoesFerramentas {
  fontes: () => Fontes
  /** Banco com a base local do CNPJ; sem ele, a consulta usa só a reserva. */
  sql: () => Sql | null
  /** Consulta de CNPJ na BrasilAPI quando a base local não responde (catálogo: reserva). */
  reservaCnpj: boolean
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
    ferramenta(
      'cadastro.consultar_cnpj',
      'Cadastro público de um CNPJ (dados abertos da Receita; BrasilAPI de reserva). Dado "da Receita, a conferir". Com `raiz`, lista matriz e filiais.',
      z
        .object({
          cnpj: z.string().max(20).optional(),
          raiz: z.string().regex(/^[0-9A-Z]{8}$/).optional(),
          depois_de: z.string().regex(/^[0-9A-Z]{4}$/).optional(),
          nivel: z.enum(['basica', 'qsa', 'empresa']).default('basica'),
        })
        .strict()
        .refine((x) => Boolean(x.cnpj) !== Boolean(x.raiz), 'Informe o CNPJ ou a raiz (um dos dois).'),
      async (e) => {
        const sql = o.sql()
        if (e.raiz) {
          if (!sql) throw new ErroFonte('INDISPONIVEL', 'A base local do CNPJ não está ligada.', 'dados_abertos_cnpj')
          const l = await estabelecimentosDaRaiz(sql, e.raiz, e.depois_de ?? '', 20)
          return { raiz: e.raiz, estabelecimentos: l.slice(0, 20), proximo: l.length > 20 ? l[19]!.ordem : null }
        }
        const cnpj = normalizarCnpj(e.cnpj)
        if (!cnpj || !cnpjValido(cnpj)) throw new ErroFonte('ENTRADA_INVALIDA', 'CNPJ inválido: confira os dígitos.', 'dados_abertos_cnpj')
        const local = sql ? await consultarBase(sql, cnpj, e.nivel) : { versao: null, cadastro: null }
        const externo = ['razao_social', 'nome_fantasia', 'endereco', 'email', 'telefone', 'socios']
        if (local.cadastro) return { origem: 'dados_abertos', referencia: local.versao!.mes, cadastro: local.cadastro, origem_externa: externo, degradado: null }
        // A base completa do mês é a resposta; amostra ou base vazia não sabem o que falta.
        const semBase = !local.versao || local.versao.amostra
        const naoAchei = () =>
          new ErroFonte('NAO_ENCONTRADO', semBase ? 'CNPJ não encontrado.' : `CNPJ não está nos dados abertos de ${local.versao!.mes} (empresa nova entra no arquivo do mês seguinte).`, 'dados_abertos_cnpj')
        if (!o.reservaCnpj) throw semBase ? new ErroFonte('INDISPONIVEL', 'A base do CNPJ ainda não foi carregada e a reserva está desligada.', 'dados_abertos_cnpj') : naoAchei()
        try {
          const r = await cnpjNaReserva(f().brasilapi_cnpj, cnpj, e.nivel)
          return { origem: 'brasilapi', referencia: r.procedencia.obtido_em.slice(0, 10), cadastro: r.valor, origem_externa: externo, degradado: r.procedencia.degradado }
        } catch (erro) {
          if (erro instanceof ErroFonte && erro.codigo === 'NAO_ENCONTRADO') throw naoAchei()
          throw erro
        }
      },
    ),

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

    ferramenta('calendario.feriados', 'Feriados nacionais do ano (calendário bancário ou só os de lei). Sem estaduais e municipais. 31/12 não é feriado, mas não tem expediente bancário (`calculo.dias_uteis` considera).', z.object({ ano: z.number().int().min(2000).max(2100), calendario: Calendarios.default('bancario') }).strict(), async (e) => {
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
        return calculado('calculo.dias_uteis', e, resultado, ['Sábado, domingo e feriado nacional (calculado pela lei) não contam.', ...(e.calendario === 'bancario' ? ['No calendário bancário, Carnaval, Corpus Christi e 31/12 também não.'] : [])], [doCalendario()])
      },
    ),

    ferramenta(
      'calculo.cambio',
      'Câmbio do Banco Central (PTAX de fechamento) numa data, com conversão para reais. Sem boletim no dia, usa o anterior e diz qual.',
      z.object({ moeda: z.enum(['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'DKK', 'NOK', 'SEK']), data: Data.optional(), lado: z.enum(['compra', 'venda']).default('venda'), valor_centavos: Centavos.optional() }).strict(),
      async (e) => {
        const data = e.data ?? hojeEmBrasilia(f().bcb_ptax.agora())
        const r = await ptax(f().bcb_ptax, e.moeda, data)
        const cotacao = r.cotacao[e.lado]
        exigirAtual([r.procedencia])
        const convertido = e.valor_centavos === undefined ? null : Decimal.de(e.valor_centavos).vezes(Decimal.de(cotacao)).inteiro()
        const resultado = { moeda: e.moeda, data_pedida: data, data_da_cotacao: r.cotacao.data_da_cotacao, lado: e.lado, cotacao, valor_centavos: e.valor_centavos ?? null, reais_centavos: convertido }
        const memoria = [`PTAX de fechamento de ${e.moeda}, ${e.lado}, de ${r.cotacao.data_da_cotacao}: R$ ${cotacao}.`]
        if (r.cotacao.data_da_cotacao !== data) memoria.push(`Não há fechamento em ${data}: usei o último anterior.`)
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
      'Multa e juros de mora de tributo FEDERAL pago em atraso (Lei 9.430/1996, art. 61). Não vale para tributo estadual ou municipal. `regra_vencimento` é da obrigação: o que acontece quando o vencimento cai em dia sem expediente bancário (`antecipa`, `prorroga`) ou `ja_ajustado` se a data informada já é a efetiva.',
      z.object({ valor_centavos: Centavos, vencimento: Data, regra_vencimento: z.enum(['antecipa', 'prorroga', 'ja_ajustado']), pagamento: Data, feriados_adicionais: Feriados }).strict(),
      async (e) => {
        const cal = new Calendario('bancario', e.feriados_adicionais)
        if (e.regra_vencimento === 'ja_ajustado' && !cal.util(e.vencimento))
          throw new ErroFonte('ENTRADA_INVALIDA', `O vencimento informado como já ajustado cai em dia sem expediente bancário (${cal.motivoDeNaoSerUtil(e.vencimento)}). Informe \`antecipa\` ou \`prorroga\`.`, 'calendario')
        const vencimento_util = e.regra_vencimento === 'ja_ajustado' ? e.vencimento : cal.ajustar(e.vencimento, e.regra_vencimento === 'antecipa' ? -1 : 1)
        const atrasado = e.pagamento > vencimento_util
        const dias = atrasado ? Math.round((Date.parse(e.pagamento) - Date.parse(vencimento_util)) / 86_400_000) : 0
        const valor = Decimal.de(e.valor_centavos)
        const pctMulta = Decimal.de('0.33').vezes(Decimal.de(dias)).minimo(Decimal.de(20))
        const j = atrasado ? await jurosDeMora(f().bcb_sgs, vencimento_util, e.pagamento) : await jurosDeMora(f().bcb_sgs, vencimento_util, vencimento_util)
        const multa = valor.vezes(pctMulta).dividido(Decimal.de(100)).inteiro()
        const juros = valor.vezes(j.percentual).dividido(Decimal.de(100)).inteiro()
        const resultado = {
          valor_centavos: e.valor_centavos, vencimento: e.vencimento, regra_vencimento: e.regra_vencimento, vencimento_util, pagamento: e.pagamento, dias_de_atraso: dias,
          multa_percentual: pctMulta.fixo(2), multa_centavos: multa, juros_percentual: percentual(j.percentual), juros_centavos: juros, total_centavos: e.valor_centavos + multa + juros,
          arredondamento: ARREDONDAMENTO,
        }
        const memoria = [
          ...(vencimento_util !== e.vencimento ? [`O vencimento cai em dia sem expediente bancário e a regra informada é ${e.regra_vencimento === 'antecipa' ? 'antecipar' : 'prorrogar'}: o efetivo é ${vencimento_util}.`] : []),
          atrasado ? `Multa de 0,33% por dia corrido (${dias}), limitada a 20%.` : 'Pago no prazo: sem multa e sem juros.',
          ...(atrasado ? memoriaDosJuros(j) : []),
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
        }
        return calculado('calculo.indice_acumulado', e, resultado, r.meses.map((m) => `${m.competencia}: ${m.taxa}%`).slice(-36), r.procedencias)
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
