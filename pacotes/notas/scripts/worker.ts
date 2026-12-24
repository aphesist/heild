/**
 * O worker completo: motor, integrantes (B3), conectores e captura de notas (E4A), Financeiro (E7-B).
 *
 * Uso: npm run publicar -w @heild/notas   (uma vez por versão do código, com o dono do banco)
 *      npm run worker -w @heild/notas     (HEILD_PG_URL_WORKER; padrão: o login `app_worker` do banco `heild` local)
 *
 * Sem HEILD_COFRE_URL e HEILD_COFRE_TOKEN, nenhuma chamada a órgão sai daqui: toda captura precisa
 * do certificado, e só o cofre o usa. O token é o do worker (no cofre, HEILD_COFRE_TOKEN_WORKER).
 * CT-e, NFS-e e SERPRO só andam com o id em HEILD_CONECTORES_CONFIRMADOS, depois do ensaio.
 * Em produção, HEILD_ICP_CADEIA aponta para as raízes da ICP-Brasil. O worker não sobe sem
 * HEILD_CARTAO_CHAVE_PUBLICA, com que confere que uma pessoa aprovou cada envio; na máquina de
 * desenvolvimento, com o banco local, HEILD_WORKER_LOCAL=1 dispensa.
 */
import { extensaoConectores } from '@heild/conectores'
import { extensaoConectoresAbertos, portaCnpjAberto } from '@heild/conectores-abertos'
import { extensaoIntegrantes, modelosDosIntegrantes } from '@heild/integrantes'
import { comTls, conectar, criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente, seloDoWorker } from '@heild/processos'
import { encaixarFila } from '../../../servidor/src/b2.ts'
import { financeiroDoWorker } from '../../../servidor/src/cartoes-do-sistema.ts'
import { conectoresDeNotas, extensaoNotas } from '../src/index.ts'
import { procedimentosDoWorker } from './procedimentos.ts'

const url = comTls(process.env.HEILD_PG_URL_WORKER ?? 'postgres://app_worker:app_worker_local@127.0.0.1:54329/heild')
const selo = seloDoWorker(url)
const financeiro = financeiroDoWorker(url)
const real = fornecedorDoAmbiente()
const sql = conectar(url)
const conectores = extensaoConectores({ conectores: conectoresDeNotas(), registrar: (d) => console.log(JSON.stringify(d)) })
const p = await criarProcessos({
  url,
  sql,
  modo: 'worker',
  publicado: true,
  selo,
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: procedimentosDoWorker(() => conectores.conectores),
  extensoes: [extensaoIntegrantes(), extensaoConectoresAbertos(), financeiro, conectores, extensaoNotas({ conectores: () => conectores.conectores, fonte_aberta: portaCnpjAberto({ sql }).fonteAberta })],
  conectores: conectores.paraOMotor,
})
encaixarFila(p)
await p.iniciarWorkers()
console.log(`Worker no ar (${real ? 'modelo real' : 'operário de demonstração'}; cofre ${process.env.HEILD_COFRE_URL ? 'ligado' : 'desligado'}), banco ${new URL(url).pathname.slice(1)}.`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    console.log(`${sinal}: terminando os jobs em andamento`)
    void p.parar({ graceful: true }).finally(() => process.exit(0))
  })
}
