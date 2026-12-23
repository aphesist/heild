import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prepararBanco } from './banco-teste.ts'

/** A pasta desta rodada leva o número do processo: por ele se sabe se a rodada que a criou ainda existe. */
export const pastaDaRodada = (pid = process.pid) => path.join(tmpdir(), `heild-crm-rodada-${pid}`)
const vive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * O banco e a pasta desta rodada da E6, com todas as migrações; apagados no fim. A rodada interrompida à
 * força não chega ao fim: a pasta que ela deixou sai no começo da seguinte.
 */
export default () => {
  for (const nome of readdirSync(tmpdir())) {
    const pid = /^heild-crm-rodada-(\d+)$/.exec(nome)?.[1]
    if (pid && !vive(Number(pid))) rmSync(path.join(tmpdir(), nome), { recursive: true, force: true })
  }
  mkdirSync(pastaDaRodada(), { recursive: true })
  const apagarBanco = prepararBanco('heild_e6_teste')
  return () => {
    rmSync(pastaDaRodada(), { recursive: true, force: true })
    apagarBanco()
  }
}
