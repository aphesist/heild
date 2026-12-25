/**
 * O worker com os integrantes (B3): o worker da B2 com todos os procedimentos dos integrantes do
 * Contábil e a fila do Assistente (`assistente.rotear`, o roteamento com modelo). É ele que roda
 * junto com a API da B1, que agora expõe as operações de processo de todos os setores.
 *
 * Uso: HEILD_WORKER_LOCAL=1 npm run worker -w @heild/integrantes   (DATABASE_URL padrão: o banco `heild` da API local)
 * Fora da máquina de desenvolvimento: HEILD_CARTAO_CHAVE_PUBLICA no lugar de HEILD_WORKER_LOCAL (sem ela não sobe).
 * Com o modelo real: HEILD_IA_FORNECEDOR=anthropic HEILD_DOLAR_REAIS=... ANTHROPIC_API_KEY=... HEILD_WORKER_LOCAL=1 npm run worker -w @heild/integrantes
 */
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente, seloDoWorker } from '@heild/processos'
// O cartão de aprovação só nasce pelo executor, que é do servidor.
import { encaixarFila } from '../../../servidor/src/b2.ts'
import { financeiroDoWorker } from '../../../servidor/src/cartoes-do-sistema.ts'
import { extensaoIntegrantes, modelosDosIntegrantes, procedimentosDosIntegrantes } from '../src/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild'
// Primeiro a chave que confere a decisão dos cartões, depois o segredo com que a régua assina os que pede.
const selo = seloDoWorker(url)
const financeiro = financeiroDoWorker(url)
const real = fornecedorDoAmbiente()
const p = await criarProcessos({
  url,
  modo: 'worker',
  selo,
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  // Os contratos que o portão liberou para o Haiku (src/modelos.ts).
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: procedimentosDosIntegrantes,
  extensoes: [extensaoIntegrantes(), extensaoConectoresAbertos(), financeiro],
})
encaixarFila(p)
await p.iniciarWorkers()
console.log(`Worker dos integrantes no ar (${real ? 'modelo real' : 'operário de demonstração'}), banco ${new URL(url).pathname.slice(1)}.`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    console.log(`${sinal}: terminando os jobs em andamento`)
    void p.parar({ graceful: true }).finally(() => process.exit(0))
  })
}
