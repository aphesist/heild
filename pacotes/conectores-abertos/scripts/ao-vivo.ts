/**
 * Confere cada fonte de verdade, uma vez, com poucas chamadas (fora do CI; `npm run ao-vivo`).
 * Só dados públicos de exemplo: nenhum dado do projeto, de escritório ou de pessoa.
 */
import { listarMes } from '../src/cnpj/baixar.ts'
import { portaCnpjAberto } from '../src/cnpj/porta.ts'
import { ferramentasAbertas } from '../src/ferramentas.ts'
import { Calendario } from '../src/calculo/calendario.ts'
import { criarFontes } from '../src/fontes/todas.ts'
import { CacheMemoria } from '../src/nucleo/cache.ts'
import { ambientePadrao } from '../src/nucleo/http.ts'

/** Cache vazio a cada conferência: o tempo medido é o do pior caso comum. */
const definicoes = (fontes = criarFontes(new CacheMemoria(), ambientePadrao)) => ferramentasAbertas({ fontes: () => fontes, calculadoraBase: 'https://piloto-cbs.tributos.gov.br/servico/calculadora-consumo/api', tempoMs: 30_000 })

const hoje = new Date()
const dia = (atras: number) => new Date(hoje.getTime() - atras * 86_400_000).toISOString().slice(0, 10)
const mes = (atras: number) => new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - atras, 1)).toISOString().slice(0, 7)

const CONFERENCIAS: [string, Record<string, unknown>][] = [
  ['bcb.serie', { indice: 'selic_meta', de: dia(10), ate: dia(0) }],
  ['calculo.cambio', { moeda: 'USD', data: new Calendario('selic').ajustar(dia(1), -1) }],
  ['calculo.indice_acumulado', { indice: 'ipca', competencia_inicial: mes(4), competencia_final: mes(2) }],
  ['calendario.feriados', { ano: hoje.getUTCFullYear() }],
  ['calculo.dias_uteis', { operacao: 'somar', data: dia(0), dias: 5 }],
  ['calculo.correcao_selic', { valor_centavos: 100_000, data_inicial: dia(90), data_final: dia(5) }],
  ['calculo.multa_juros', { valor_centavos: 100_000, tributo: 'inss_dctfweb', vencimento: `${mes(3)}-20`, pagamento: `${mes(1)}-10` }],
  ['cadastro.buscar_municipio', { codigo_ibge: '4314902' }],
  ['cadastro.consultar_cnae', { codigo: '6920601' }],
  ['fiscal.consultar_ncm', { codigo: '48202000' }],
  ['cadastro.consultar_cep', { cep: '01001000' }],
  ['reforma.simular', { data_hora_fato_gerador: `${dia(1)}T10:00:00-03:00`, codigo_municipio: '4314902', uf: 'RS', itens: [{ numero: 1, ncm: '48202000', cst: '000', cclasstrib: '000001', base_calculo_centavos: 100_000 }] }],
  ['legislacao.norma_federal', { tipo: 'LCP', numero: 123, ano: 2006 }],
]

let falhas = 0
async function conferir(nome: string, f: () => Promise<string>) {
  const inicio = Date.now()
  try {
    const r = await f()
    console.log(`ok     ${nome} (${Date.now() - inicio} ms) ${r}`)
  } catch (e) {
    falhas++
    console.log(`FALHOU ${nome} (${Date.now() - inicio} ms) ${(e as { codigo?: string }).codigo ?? ''} ${(e as Error).message}`)
  }
}

for (const [nome, entrada] of CONFERENCIAS) {
  await conferir(nome, async () => {
    const d = definicoes().find((x) => x.nome === nome)!
    const r = (await d.executar(d.entrada.parse(entrada) as never, undefined as never)) as { dados: unknown }
    return JSON.stringify(r.dados).slice(0, 160)
  })
}
await conferir('porta do CNPJ (reserva)', async () => JSON.stringify(await portaCnpjAberto({ sql: null }).fonteAberta({ cnpj: '00000000000191' })).slice(0, 160))
await conferir('dados abertos do CNPJ (listagem)', async () => `${(await listarMes(mes(0))).length} arquivos em ${mes(0)}`)
console.log(falhas ? `${falhas} conferência(s) com falha.` : 'Todas as fontes responderam.')
process.exitCode = falhas ? 1 : 0
