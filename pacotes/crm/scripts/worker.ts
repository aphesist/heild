/**
 * O worker completo com o CRM (E6): tudo do worker de Notas (motor, integrantes, conectores e captura) mais
 * a entrada e a saída dos canais, os relógios do atendimento e a triagem de e-mail. É este que roda junto
 * com a API quando há canal ligado, no lugar do de Notas.
 *
 * Uso: npm run publicar -w @heild/crm   (uma vez por versão do código, com o dono do banco)
 *      npm run worker -w @heild/crm     (HEILD_PG_URL_WORKER; padrão: o login `app_worker` do banco `heild` local)
 *
 * O cartão que nasce aqui é pedido pelo sistema e assinado com o HEILD_SEGREDO_CARTAO_SISTEMA, que a API só
 * aceita para isso; o HEILD_SEGREDO_CARTAO, dos outros cartões, este processo não pode ter. Quem decide é a
 * API, com a chave privada, que ele também não pode ter: com a HEILD_CARTAO_CHAVE_PUBLICA ele confere a decisão
 * antes de enviar o que foi aprovado. Na máquina de desenvolvimento, HEILD_WORKER_LOCAL=1 dispensa os dois. As outras variáveis: docs/backend/entregas/BE-E6.md
 * e, do cofre e das notas, BE-E4A.md.
 */
import { segredoProprio } from '@heild/dominio'
import { comTls, conectar, criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente, workerLocal } from '@heild/processos'
import { modelosDosIntegrantes } from '@heild/integrantes'
import { composicao } from './composicao.ts'

const url = comTls(process.env.HEILD_PG_URL_WORKER ?? 'postgres://app_worker:app_worker_local@127.0.0.1:54329/heild')
if (!workerLocal(url)) {
  if (process.env.HEILD_SEGREDO_CARTAO) throw new Error('Tire HEILD_SEGREDO_CARTAO do worker do CRM: com ele, este processo assinaria um cartão em nome de qualquer um. Ele é só da API; o daqui é HEILD_SEGREDO_CARTAO_SISTEMA.')
  if (!segredoProprio(process.env.HEILD_SEGREDO_CARTAO_SISTEMA ?? '')) throw new Error('Defina HEILD_SEGREDO_CARTAO_SISTEMA no worker do CRM, o mesmo da API, com 32 caracteres ou mais: é o que assina o cartão que o sistema pede. Na máquina de desenvolvimento, com o banco local, diga HEILD_WORKER_LOCAL=1.')
}
// O banco deste processo conta para saber se ele roda fora do ambiente local (a regra é a da API).
process.env.HEILD_PG_URL_API = url
const { assinarCartaoDoSistema, assinaturaConfere } = await import('../../../servidor/src/executor/assinatura.ts')
const real = fornecedorDoAmbiente()
const sql = conectar(url)
const { crm, ...partes } = composicao({
  sql,
  assinatura: { assinar: () => { throw new Error('O worker só pede cartão como sistema.') }, assinarDoSistema: assinarCartaoDoSistema, confere: assinaturaConfere, selar: () => Promise.reject(new Error('Quem decide cartão é a API, não o worker.')) },
  registrar: (d) => console.log(JSON.stringify(d)),
})
const p = await criarProcessos({
  url,
  sql,
  modo: 'worker',
  publicado: true,
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  ...partes,
})
await p.iniciarWorkers()
console.log(`Worker no ar (${partes.extensoes.map((x) => x.nome).join(', ')}; ${real ? 'modelo real' : 'operário de demonstração'}; cofre ${process.env.HEILD_COFRE_URL ? 'ligado' : 'desligado'}), banco ${new URL(url).pathname.slice(1)}.`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    console.log(`${sinal}: terminando o que está em andamento`)
    void crm.parar().then(() => p.parar({ graceful: true })).finally(() => process.exit(0))
  })
}
