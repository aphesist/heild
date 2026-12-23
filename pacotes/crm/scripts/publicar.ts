/**
 * O passo de publicação com o CRM (E6): o da E4A (`pacotes/notas/scripts/publicar.ts`) mais as filas e os
 * procedimentos do CRM. Roda no lugar dele, uma vez por versão do código, com o dono do banco, depois das
 * migrações e antes de subir o worker. Não roda trabalho nenhum.
 *
 * Uso: DATABASE_URL=<conexão do dono> npm run publicar -w @heild/crm   (padrão: o banco `heild` local)
 */
import { comTls, criarProcessos, FornecedorDemonstracao } from '@heild/processos'
import { composicao } from './composicao.ts'

const url = comTls(process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild')
const nunca = () => {
  throw new Error('A publicação não assina nem decide cartão.')
}
const { crm: _, ...partes } = composicao({ assinatura: { assinar: nunca, assinarDoSistema: nunca, confere: nunca, selar: nunca } })
// `selo: {}`: não confere cartão nem precisa, porque não roda passo nenhum.
const p = await criarProcessos({ url, modo: 'worker', selo: {}, fornecedor: new FornecedorDemonstracao(), ...partes })
await p.parar({ graceful: true })
console.log(`Publicado em ${new URL(url).pathname.slice(1)}: ${partes.procedimentos.length} procedimentos, filas e catálogo de conectores.`)
