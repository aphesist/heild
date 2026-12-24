/**
 * O passo de publicação, com o dono do banco: cria e migra as filas, dá ao worker e à API o direito
 * de usá-las, e grava as versões dos procedimentos e o catálogo de conectores. Não roda trabalho nenhum.
 *
 * Uso: DATABASE_URL=<conexão do dono> npm run publicar -w @heild/notas   (padrão: o banco `heild` local)
 *
 * Roda uma vez por versão do código, depois das migrações e antes de subir o worker: assim o worker
 * fica no ar com o login `app_worker`, que não é dono de nada.
 */
import { extensaoConectores } from '@heild/conectores'
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { extensaoFinanceiro } from '@heild/financeiro'
import { extensaoIntegrantes } from '@heild/integrantes'
import { comTls, criarProcessos, FornecedorDemonstracao } from '@heild/processos'
import { conectoresDeNotas, extensaoNotas } from '../src/index.ts'
import { procedimentosDoWorker } from './procedimentos.ts'

const url = comTls(process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild')
const conectores = extensaoConectores({ conectores: conectoresDeNotas() })
// `selo: {}`: não confere cartão nem precisa, porque não roda passo nenhum.
const p = await criarProcessos({ url, modo: 'worker', selo: {}, fornecedor: new FornecedorDemonstracao(), procedimentos: procedimentosDoWorker(), extensoes: [extensaoIntegrantes(), extensaoConectoresAbertos(), extensaoFinanceiro(), conectores, extensaoNotas({ conectores: () => conectores.conectores })], conectores: conectores.paraOMotor })
await p.parar({ graceful: true })
console.log(`Publicado em ${new URL(url).pathname.slice(1)}: ${procedimentosDoWorker().length} procedimentos, filas e catálogo de conectores.`)
