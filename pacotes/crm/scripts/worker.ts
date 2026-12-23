/**
 * O worker com o CRM (E6): tudo do worker dos integrantes (B3) mais a entrada e a saída dos canais, os
 * relógios do atendimento e a triagem de e-mail. É este que roda junto com a API quando há canal ligado.
 *
 * Uso: npm run worker -w @heild/crm   (DATABASE_URL padrão: o banco `heild` da API local)
 * Roda com o mesmo ambiente da API: o cartão que nasce aqui é assinado com o segredo que ela confere.
 * Variáveis: docs/backend/entregas/BE-E6.md.
 */
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente } from '@heild/processos'
import { extensaoIntegrantes, modelosDosIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { extensaoCrm, gesEmailTriar } from '../src/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild'
// O banco deste processo conta para saber se ele roda fora do ambiente local (a regra é a da API).
process.env.HEILD_PG_URL_API = url
const { exigirSegredos } = await import('../../../servidor/src/config.ts')
const { assinarCartao, assinaturaConfere } = await import('../../../servidor/src/executor/assinatura.ts')
exigirSegredos()
const real = fornecedorDoAmbiente()
const crm = extensaoCrm({ assinatura: { assinar: assinarCartao, confere: assinaturaConfere } })
// As mesmas da API (servidor/src/b2.ts): a que faltar aqui some do trabalho em segundo plano sem erro nenhum.
const extensoes = [extensaoIntegrantes(), crm, extensaoConectoresAbertos()]
const p = await criarProcessos({
  url,
  modo: 'worker',
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar],
  extensoes,
})
await p.iniciarWorkers()
console.log(`Worker no ar (${extensoes.map((x) => x.nome).join(', ')}; ${real ? 'modelo real' : 'operário de demonstração'}), banco ${new URL(url).pathname.slice(1)}.`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    console.log(`${sinal}: terminando o que está em andamento`)
    void crm.parar().then(() => p.parar({ graceful: true })).finally(() => process.exit(0))
  })
}
