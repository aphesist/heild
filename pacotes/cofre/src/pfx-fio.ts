import { parentPort, workerData } from 'node:worker_threads'
import { abrir, abrirDoFornecedor, RecusaPfx, type ArquivoDoFornecedor } from './pfx-abrir.ts'

/** A thread que abre um .pfx e morre. Se o arquivo a prender, quem a criou a encerra no prazo. */
const pedido = workerData as { icp: { pfx: Uint8Array; senha: string } } | { fornecedor: ArquivoDoFornecedor }
try {
  parentPort!.postMessage({ ok: 'icp' in pedido ? abrir(Buffer.from(pedido.icp.pfx), pedido.icp.senha) : abrirDoFornecedor(pedido.fornecedor) })
} catch (e) {
  parentPort!.postMessage(e instanceof RecusaPfx ? { recusa: e.codigo, mensagem: e.message } : { recusa: 'PFX_INVALIDO', mensagem: 'icp' in pedido ? 'Não deu para ler o certificado. Exporte o A1 de novo, com a chave privada, e envie.' : 'Não deu para ler o certificado. Baixe de novo no painel do fornecedor e envie.' })
}
