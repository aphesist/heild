import { parentPort, workerData } from 'node:worker_threads'
import { abrir, RecusaPfx } from './pfx-abrir.ts'

/** A thread que abre um .pfx e morre. Se o arquivo a prender, quem a criou a encerra no prazo. */
const { pfx, senha } = workerData as { pfx: Uint8Array; senha: string }
try {
  parentPort!.postMessage({ ok: abrir(Buffer.from(pfx), senha) })
} catch (e) {
  parentPort!.postMessage(e instanceof RecusaPfx ? { recusa: e.codigo, mensagem: e.message } : { recusa: 'PFX_INVALIDO', mensagem: 'Não deu para ler o certificado. Exporte o A1 de novo, com a chave privada, e envie.' })
}
