/**
 * O worker com os integrantes (B3): o worker da B2 com todos os procedimentos dos integrantes do
 * Contábil e a fila do Assistente (`assistente.rotear`, o roteamento com modelo). É ele que roda
 * junto com a API da B1, que agora expõe as operações de processo de todos os setores.
 *
 * Uso: npm run worker -w @heild/integrantes   (DATABASE_URL padrão: o banco `heild` da API local)
 * Com o modelo real: HEILD_IA_FORNECEDOR=anthropic HEILD_DOLAR_REAIS=... ANTHROPIC_API_KEY=... npm run worker -w @heild/integrantes
 */
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente } from '@heild/processos'
import { extensaoFinanceiro } from '@heild/financeiro'
// O cartão de aprovação só nasce pelo executor, que é do servidor.
import { encaixarFila } from '../../../servidor/src/b2.ts'
import { cartoesDoSistema } from '../../../servidor/src/cartoes-do-sistema.ts'
import { config, exigirSegredos, foraDoLocal, modoDemonstracao } from '../../../servidor/src/config.ts'
import { extensaoIntegrantes, modelosDosIntegrantes, procedimentosDosIntegrantes } from '../src/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild'
// A mesma exigência da API: com o banco em outra máquina, `HEILD_DEMONSTRACAO` tem de estar escrita (0 ou 1).
const ambiente = { ...process.env, HEILD_PG_URL_ADMIN: url }
// E o segredo próprio dos cartões: a régua assina aqui o cartão que a API confere, e o segredo tem de ser o mesmo.
exigirSegredos({ demonstracao: modoDemonstracao(ambiente), foraDoLocal: foraDoLocal(ambiente), segredoCartao: config.segredoCartao })
const real = fornecedorDoAmbiente()
const p = await criarProcessos({
  url,
  modo: 'worker',
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  // Os contratos que o portão liberou para o Haiku (src/modelos.ts).
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: procedimentosDosIntegrantes,
  // E7-B: as portas (conectores e notas) entram aqui quando a E4-A ligar a execução.
  extensoes: [extensaoIntegrantes(), extensaoConectoresAbertos(), extensaoFinanceiro({ conectores: null, notas: null, cartoes: cartoesDoSistema('Financeiro') })],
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
