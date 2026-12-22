import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { credenciaisDaAws } from '../objetos/credenciais.ts'
import { assinarCabecalhos, sha256, type Credenciais } from '../objetos/sigv4.ts'

/** O e-mail que sai. Um destinatário por mensagem: ninguém vê o endereço de ninguém. */
export interface Mensagem {
  para: string
  assunto: string
  texto: string
  html: string
}
export interface EnvioEmail {
  enviar(m: Mensagem): Promise<{ id: string }>
}
/** Recusa que repetir não resolve (endereço inválido, conta sem permissão). */
export class EmailRecusado extends Error {}

/**
 * Amazon SES v2 (`SendEmail`) por HTTPS assinado. Pronto para ligar: falta o domínio verificado e a
 * saída do sandbox (docs/backend/entregas/BE-E2.md, "Como ligar").
 */
export function emailSes(o: { regiao: string; remetente: string; conjunto?: string; credenciais?: () => Promise<Credenciais>; endereco?: string }): EnvioEmail {
  const credenciais = o.credenciais ?? credenciaisDaAws()
  const url = new URL('/v2/email/outbound-emails', o.endereco ?? `https://email.${o.regiao}.amazonaws.com`)
  return {
    async enviar(m) {
      const corpo = JSON.stringify({
        FromEmailAddress: o.remetente,
        Destination: { ToAddresses: [m.para] },
        Content: { Simple: { Subject: { Data: m.assunto, Charset: 'UTF-8' }, Body: { Text: { Data: m.texto, Charset: 'UTF-8' }, Html: { Data: m.html, Charset: 'UTF-8' } } } },
        ...(o.conjunto ? { ConfigurationSetName: o.conjunto } : {}),
      })
      const cabecalhos = assinarCabecalhos({ metodo: 'POST', url, cabecalhos: { 'content-type': 'application/json' }, hash_corpo: sha256(corpo), credenciais: await credenciais(), regiao: o.regiao, servico: 'ses' })
      const r = await fetch(url, { method: 'POST', headers: cabecalhos, body: corpo, signal: AbortSignal.timeout(15_000), redirect: 'error' })
      const dados = (await r.json().catch(() => ({}))) as { MessageId?: string }
      if (r.ok && dados.MessageId) return { id: dados.MessageId }
      // O corpo do erro pode repetir o endereço: só o status sai daqui.
      if (r.status >= 400 && r.status < 500 && r.status !== 429) throw new EmailRecusado(`O SES recusou o envio (${r.status}).`)
      throw new Error(`O SES não aceitou o envio agora (${r.status}).`)
    },
  }
}

/** Caixa de saída em pasta: o e-mail do desenvolvimento e dos testes. Nada sai da máquina. */
export function emailLocal(pasta: string): EnvioEmail & { caixa(): Promise<(Mensagem & { id: string; em: string })[]> } {
  return {
    async enviar(m) {
      await mkdir(pasta, { recursive: true })
      const id = `local-${randomUUID()}`
      const em = new Date().toISOString()
      await writeFile(path.join(pasta, `${em.replace(/[:.]/g, '-')}_${id}.json`), JSON.stringify({ id, em, ...m }, null, 2), { mode: 0o600 })
      return { id }
    },
    async caixa() {
      const nomes = (await readdir(pasta).catch(() => [])).filter((n) => n.endsWith('.json')).sort()
      return Promise.all(nomes.map(async (n) => JSON.parse(await readFile(path.join(pasta, n), 'utf8'))))
    },
  }
}
