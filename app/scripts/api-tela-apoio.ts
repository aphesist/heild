/**
 * Apoio da suíte no modo `api` (BE-SYNC), tudo contra o Postgres LOCAL:
 *
 *   node --import tsx scripts/api-tela-apoio.ts worker     o worker dos integrantes com um operário simulado
 *   node --import tsx scripts/api-tela-apoio.ts preparar   integrantes e bolsas do mês em esc-andrade (depois de semear)
 *
 * O operário simulado responde sempre a mesma coisa para cada contrato: serve para exercitar o
 * caminho (rascunho com lacuna, cartão do motor, roteamento sem destino), sem modelo e sem rede.
 */
import { extensaoIntegrantes, instalarIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { conectar, criarProcessos, FornecedorDemonstracao } from '@heild/processos'

const url = process.env.DATABASE_URL
if (!url || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error('DATABASE_URL precisa ser o Postgres local.')

if (process.argv[2] === 'preparar') {
  const sql = conectar(url, 2)
  await instalarIntegrantes(sql, 'esc-andrade', { bolsas: { contabil: 1000, fiscal: 1000, dp: 1000, societario: 1000, gestao_atendimento: 1000, assistente: 1000 } })
  await sql.end()
} else {
  const operario = new FornecedorDemonstracao()
    // Não sabe a quantidade: o validador barra e o rascunho sai com lacuna.
    .responder('dp.evento.classificar', (e: { competencias: string[]; quantidades: string[] }) => ({ tipo_evento: 'hora_extra', competencia: e.competencias[0] ?? '2026-10', quantidade: e.quantidades[0] ?? null, confianca: 0.95, motivo: 'O pedido fala de hora extra.' }))
    .responder('fis.caixa_postal.classificar', (e: { prazos: string[] }) => ({ categoria: e.prazos.length ? 'intimacao' : 'informativo', prazo: e.prazos.at(-1) ?? null, confianca: 0.96, motivo: 'Assunto da mensagem.' }))
    .responder('revisor.ato_irreversivel', () => ({ decisao: 'aprova', motivo: 'Decisão coerente com as evidências.' }))
    .responder('assistente.rotear', () => ({ procedimento: 'nenhum', confianca: 0.95, ambiguo: false, motivo: 'Nenhuma opção atende o pedido.' }))
  const p = await criarProcessos({ url, modo: 'worker', selo: { publicas: 'dispensado' }, fornecedor: operario, procedimentos: procedimentosDosIntegrantes, extensoes: [extensaoIntegrantes()], filas: { esperaInicialSegundos: 1 } })
  await p.iniciarWorkers({ intervalo: 0.5 })
  console.log(`Worker de teste no ar (operário simulado), banco ${new URL(url).pathname.slice(1)}.`)
  for (const sinal of ['SIGTERM', 'SIGINT'] as const) process.once(sinal, () => void p.parar({ graceful: true }).finally(() => process.exit(0)))
}
