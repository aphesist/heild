/**
 * O worker completo: motor, integrantes (B3), conectores e captura de notas (E4A).
 *
 * Uso: npm run worker -w @heild/notas   (DATABASE_URL padrão: o banco `heild` da API local)
 *
 * Sem HEILD_COFRE_URL e HEILD_COFRE_TOKEN, nenhuma chamada a órgão sai daqui: toda captura precisa
 * do certificado, e só o cofre o usa. O token é o do worker (no cofre, HEILD_COFRE_TOKEN_WORKER).
 * CT-e, NFS-e e SERPRO só andam com o id em HEILD_CONECTORES_CONFIRMADOS, depois do ensaio.
 * Em produção, HEILD_ICP_CADEIA aponta para as raízes da ICP-Brasil.
 */
import { extensaoConectores } from '@heild/conectores'
import { extensaoIntegrantes, modelosDosIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { criarProcessos, FornecedorDemonstracao, fornecedorDoAmbiente } from '@heild/processos'
import { conectoresDeNotas, extensaoNotas, procedimentosDeNotas } from '../src/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/heild'
const real = fornecedorDoAmbiente()
const conectores = extensaoConectores({ conectores: conectoresDeNotas(), registrar: (d) => console.log(JSON.stringify(d)) })
const p = await criarProcessos({
  url,
  modo: 'worker',
  fornecedor: real?.fornecedor ?? new FornecedorDemonstracao(),
  ...(real ? { modelos: modelosDosIntegrantes(real.modelos) } : {}),
  procedimentos: [...procedimentosDosIntegrantes, ...procedimentosDeNotas],
  extensoes: [extensaoIntegrantes(), conectores, extensaoNotas({ conectores: () => conectores.conectores })],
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
