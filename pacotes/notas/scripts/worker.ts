/**
 * O worker completo: motor, integrantes (B3), conectores e captura de notas (E4A).
 *
 * Uso: npm run publicar -w @heild/notas   (uma vez por versão do código, com o dono do banco)
 *      npm run worker -w @heild/notas     (HEILD_PG_URL_WORKER; padrão: o login `app_worker` do banco `heild` local)
 *
 * Sem HEILD_COFRE_URL e HEILD_COFRE_TOKEN, nenhuma chamada a órgão sai daqui: toda captura precisa
 * do certificado, e só o cofre o usa. O token é o do worker (no cofre, HEILD_COFRE_TOKEN_WORKER).
 * CT-e, NFS-e e SERPRO só andam com o id em HEILD_CONECTORES_CONFIRMADOS, depois do ensaio.
 * Em produção, HEILD_ICP_CADEIA aponta para as raízes da ICP-Brasil, e o worker não sobe sem
 * HEILD_CARTAO_CHAVE_PUBLICA: é com ela que ele confere que uma pessoa aprovou cada envio.
 */
import { extensaoConectores } from '@heild/conectores'
import { extensaoConectoresAbertos, portaCnpjAberto } from '@heild/conectores-abertos'
import { extensaoIntegrantes, modelosDosIntegrantes } from '@heild/integrantes'
import { bancoDeDesenvolvimento, comTls, conectar, criarProcessos, exigirChaveDoSelo, FornecedorDemonstracao, fornecedorDoAmbiente } from '@heild/processos'
import { conectoresDeNotas, extensaoNotas } from '../src/index.ts'
import { procedimentosDoWorker } from './procedimentos.ts'

const url = comTls(process.env.HEILD_PG_URL_WORKER ?? 'postgres://app_worker:app_worker_local@127.0.0.1:54329/heild')
const publica = exigirChaveDoSelo({ desenvolvimento: bancoDeDesenvolvimento(url), quem: 'worker' })
const real = fornecedorDoAmbiente()
const sql = conectar(url)
const conectores = extensaoConectores({ conectores: conectoresDeNotas(), chave_do_selo: publica, registrar: (d) => console.log(JSON.stringify(d)) })
const p = await criarProcessos({
  url,
  sql,
  modo: 'worker',
  // Só confere: quem assina a decisão é a API.
  selo: { publica },
  publicado: true,
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: procedimentosDoWorker,
  extensoes: [extensaoIntegrantes(), extensaoConectoresAbertos(), conectores, extensaoNotas({ conectores: () => conectores.conectores, fonte_aberta: portaCnpjAberto({ sql }).fonteAberta })],
  conectores: conectores.paraOMotor,
})
await p.iniciarWorkers()
console.log(`Worker no ar (${real ? 'modelo real' : 'operário de demonstração'}; cofre ${process.env.HEILD_COFRE_URL ? 'ligado' : 'desligado'}), banco ${new URL(url).pathname.slice(1)}.`)
for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    console.log(`${sinal}: terminando os jobs em andamento`)
    void p.parar({ graceful: true }).finally(() => process.exit(0))
  })
}
