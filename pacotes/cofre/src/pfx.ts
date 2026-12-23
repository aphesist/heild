import { Worker } from 'node:worker_threads'
import { normalizarCnpj } from '@heild/dominio'
import { ErroCofre } from './contrato.ts'
import type { CertificadoAberto, DadosDoCertificado, FalhaPfx } from './pfx-abrir.ts'

export type { CertificadoAberto, DadosDoCertificado }

/** O CNPJ passou a aceitar letras em julho de 2026: normaliza sem jogá-las fora. */
export const soDocumento = (s: string) => normalizarCnpj(s) ?? s.toUpperCase().replaceAll(/[^0-9A-Z]/g, '')

const PRAZO_MS = 8_000
/** Quantos abrem ao mesmo tempo, e quantos esperam. Passou disso, o pedido volta com "tente de novo". */
const AO_MESMO_TEMPO = 2
const NA_ESPERA = 20
let abertos = 0
const espera: (() => void)[] = []

type Aberto = { aberto: CertificadoAberto; dados: DadosDoCertificado }

/**
 * Abre o certificado numa thread à parte, com prazo e memória contados. Um arquivo feito para gastar
 * processador prende só a thread dele, e por poucos segundos: o cofre segue atendendo.
 */
export async function abrirPfx(pfx: Buffer, senha: string, prazo_ms = PRAZO_MS): Promise<Aberto> {
  if (abertos >= AO_MESMO_TEMPO) {
    if (espera.length >= NA_ESPERA) throw new ErroCofre('COFRE_INDISPONIVEL', 'Há muitos certificados chegando agora. Tente de novo em instantes; nada foi guardado.')
    await new Promise<void>((vez) => espera.push(vez))
  }
  abertos++
  try {
    const r = await naThread(pfx, senha, prazo_ms)
    r.dados.titular_documento = soDocumento(r.dados.titular_documento)
    return r
  } finally {
    abertos--
    espera.shift()?.()
  }
}

function naThread(pfx: Buffer, senha: string, prazo_ms: number): Promise<Aberto> {
  return new Promise((resolver, rejeitar) => {
    const fio = new Worker(new URL('./pfx-fio.ts', import.meta.url), { workerData: { pfx: new Uint8Array(pfx), senha }, execArgv: [], env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 128 } })
    const acabar = (f: () => void) => {
      clearTimeout(relogio)
      void fio.terminate()
      f()
    }
    const relogio = setTimeout(() => acabar(() => rejeitar(new ErroCofre('PFX_INVALIDO', 'O certificado demorou demais para abrir. Exporte o A1 de novo e envie.'))), prazo_ms)
    fio.once('message', (m: { ok: Aberto } | { recusa: FalhaPfx; mensagem: string }) => acabar(() => ('ok' in m ? resolver(m.ok) : rejeitar(new ErroCofre(m.recusa, m.mensagem)))))
    // A causa fica aqui: pode citar conteúdo do arquivo.
    fio.once('error', () => acabar(() => rejeitar(new ErroCofre('PFX_INVALIDO', 'Não deu para ler o certificado. Exporte o A1 de novo, com a chave privada, e envie.'))))
    fio.once('exit', () => acabar(() => rejeitar(new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu abrir o certificado. Tente de novo.'))))
  })
}
