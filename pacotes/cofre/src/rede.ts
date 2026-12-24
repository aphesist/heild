import https from 'node:https'
import tls from 'node:tls'
import { ErroCofre, type PedidoHttps, type RespostaHttps } from './contrato.ts'

export interface OpcoesRede {
  /** Raízes a mais: os serviços do governo usam certificado da ICP-Brasil, que não vem no Node. */
  ca?: string[]
  /** Só para o simulador dos testes: resolve o host para um endereço local. Com ele, host sem endereço falha: teste nunca sai para a rede de verdade. */
  resolver?: (host: string) => { host: string; porta: number } | null
}

const FALHAS_DE_CERTIFICADO = /alert (certificate|bad certificate|unknown ca|handshake failure|access denied)|ERR_SSL_(SSLV3|TLSV1|TLSV13)_ALERT/i

/** Um pedido HTTPS, sem seguir redirecionamento, com teto de tempo e de tamanho. */
export function pedirHttps(p: PedidoHttps, material: { chave_pem: string; certificados_pem: string[] } | null, o: OpcoesRede = {}, sinal?: AbortSignal): Promise<RespostaHttps> {
  const url = new URL(p.url)
  const tempo = Math.min(p.tempo_ms ?? 30_000, 120_000)
  const teto = p.max_bytes ?? 10 * 1024 * 1024
  const desvio = o.resolver?.(url.hostname) ?? null
  const corpo = p.corpo === undefined ? undefined : typeof p.corpo === 'string' ? Buffer.from(p.corpo, 'utf8') : Buffer.from(p.corpo)
  if (o.resolver && !desvio) return Promise.reject(new ErroCofre('FALHA_DE_REDE', `O simulador não atende ${url.hostname}.`))
  return new Promise((resolver, rejeitar) => {
    let status: number | null = null
    let fim = false
    const falhar = (e: ErroCofre) => {
      if (fim) return
      fim = true
      clearTimeout(relogio)
      sinal?.removeEventListener('abort', abortar)
      req.destroy()
      rejeitar(e)
    }
    const abortar = () => falhar(new ErroCofre('TEMPO_ESGOTADO', `${url.hostname} não respondeu a tempo.`, status))
    const req = https.request(
      {
        method: p.metodo,
        host: desvio?.host ?? url.hostname,
        port: desvio?.porta ?? (url.port || 443),
        servername: url.hostname,
        path: url.pathname + url.search,
        headers: { ...p.cabecalhos, host: url.host, ...(corpo ? { 'content-length': String(corpo.length) } : {}) },
        // Conexão nova por uso: nenhuma sessão autenticada sobra para outro escritório.
        agent: false,
        // Dito aqui para que nenhuma variável do ambiente (NODE_TLS_REJECT_UNAUTHORIZED) o desligue.
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        ...(material ? { key: material.chave_pem, cert: material.certificados_pem.join('\n') } : {}),
        ...(o.ca?.length ? { ca: [...tls.rootCertificates, ...o.ca] } : {}),
      },
      (res) => {
        status = res.statusCode ?? null
        const partes: Buffer[] = []
        let total = 0
        res.on('data', (d: Buffer) => {
          total += d.length
          if (total > teto) return falhar(new ErroCofre('RESPOSTA_GRANDE_DEMAIS', `${url.hostname} respondeu mais do que o limite.`, status))
          partes.push(d)
        })
        res.on('error', () => falhar(new ErroCofre('FALHA_DE_REDE', `A conexão com ${url.hostname} caiu no meio da resposta.`, status)))
        res.on('end', () => {
          if (fim) return
          fim = true
          clearTimeout(relogio)
          sinal?.removeEventListener('abort', abortar)
          const cabecalhos: Record<string, string> = {}
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) cabecalhos[k] = Array.isArray(v) ? v.join(', ') : v
          resolver({ status: res.statusCode ?? 0, cabecalhos, corpo: new Uint8Array(Buffer.concat(partes)) })
        })
      },
    )
    const relogio = setTimeout(abortar, tempo)
    if (sinal?.aborted) abortar()
    sinal?.addEventListener('abort', abortar, { once: true })
    req.on('error', (e: NodeJS.ErrnoException) => {
      // A mensagem do TLS e do Node não vai adiante: só a classe do problema.
      if (material && FALHAS_DE_CERTIFICADO.test(`${e.code ?? ''} ${e.message}`)) falhar(new ErroCofre('CREDENCIAL_RECUSADA', `${url.hostname} recusou o certificado.`))
      else falhar(new ErroCofre('FALHA_DE_REDE', `Não deu para falar com ${url.hostname}.`, status))
    })
    req.end(corpo)
  })
}
