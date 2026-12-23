import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

/**
 * Atualização do agente. Os arquivos saem da máquina de build já assinados (`heild-assinar`,
 * chave fora do repositório e do servidor); o servidor só entrega. O agente confere a assinatura
 * do manifesto e o SHA-256 do programa antes de aplicar, então um servidor comprometido não
 * consegue instalar nada no escritório.
 *
 *   <pasta>/<canal>/manifesto.json       o que foi assinado, byte a byte
 *   <pasta>/<canal>/manifesto.sig        a assinatura Ed25519 (base64url)
 *   <pasta>/<canal>/etapas.json          opcional: {"percentual": 25} (liberação em etapas)
 *   <pasta>/<canal>/<binários>
 */
export type Canal = 'estavel' | 'piloto'

const NOME_DE_BINARIO = /^agente-heild[A-Za-z0-9_.-]{0,80}$/

const faixaDe = (dispositivoId: string, versao: string) => createHash('sha256').update(`${versao}:${dispositivoId}`).digest().readUInt32BE(0) % 100

export async function ofertaDeAtualizacao(pasta: string, canal: Canal, dispositivoId: string, versaoAtual: string) {
  try {
    const dir = path.join(pasta, canal)
    const bytes = await readFile(path.join(dir, 'manifesto.json'))
    const assinatura = (await readFile(path.join(dir, 'manifesto.sig'), 'utf8')).trim()
    const { versao } = JSON.parse(bytes.toString('utf8')) as { versao?: unknown }
    if (typeof versao !== 'string' || versao === versaoAtual) return null
    const etapas = await readFile(path.join(dir, 'etapas.json'), 'utf8').then((t) => JSON.parse(t) as { percentual?: number }, () => ({ percentual: 100 }))
    if (faixaDe(dispositivoId, versao) >= (etapas.percentual ?? 100)) return null
    return { canal, manifesto: bytes.toString('base64'), assinatura }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export async function abrirBinario(pasta: string, canal: Canal, arquivo: string) {
  if (!NOME_DE_BINARIO.test(arquivo) || arquivo.includes('..')) return null
  try {
    const caminho = path.join(pasta, canal, arquivo)
    const s = await stat(caminho)
    return s.isFile() ? { tamanho: s.size, conteudo: createReadStream(caminho) } : null
  } catch {
    return null
  }
}
