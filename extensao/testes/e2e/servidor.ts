/**
 * O servidor simulado: a API (valida cada chamada pelos esquemas do contrato), a página de
 * vínculo da plataforma, o destino do upload e as páginas dos portais, tudo num HTTPS local.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import * as z from 'zod'
import * as c from '../../src/contrato.ts'
import { PORTAIS_PADRAO } from '../../src/nucleo/portais.ts'

export const CNPJ_CLIENTE = '11222333000181'
export const CNPJ_OUTRO = '45723174000110'

export function pdfCom(texto: string): Buffer {
  const fluxo = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${texto}) Tj ET`, 'latin1'))
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj << /Length ${fluxo.length} /Filter /FlateDecode >>\nstream\n`),
    fluxo,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])
}

export interface Chamada {
  nome: string
  entrada: Record<string, unknown>
  chave: string | null
  versao: string | null
}

export async function subirServidor() {
  const dir = mkdtempSync(join(tmpdir(), 'heild-cert-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=heild.test', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })

  const estado = {
    chamadas: [] as Chamada[],
    /** Violações de esquema ou de cabeçalho: o teste exige a lista vazia. */
    recusas: [] as string[],
    foraDoAr: false,
    revogado: false,
    cienciaAceita: true,
    capturaDownloads: true,
    termo: 't1',
    versaoMinima: '1.0.0',
    enviados: new Map<string, Buffer>(),
    /** Chave de idempotência → corpo. O teste limpa quando "avança o minuto" à mão. */
    chaves: new Map<string, string>(),
    registrados: [] as Record<string, unknown>[],
  }
  const codigos = new Set<string>()
  const acessos = new Set<string>()
  const renovacoes = new Set<string>()
  const giradas = new Set<string>()
  const envios = new Map<string, z.infer<typeof c.EntradaPrepararEnvio>>()

  const tokens = () => {
    const a = randomBytes(16).toString('hex')
    const r = randomBytes(16).toString('hex')
    acessos.add(a)
    renovacoes.add(r)
    const em = (ms: number) => new Date(Date.now() + ms).toISOString()
    return { token_acesso: a, expira_em: em(15 * 60_000), token_renovacao: r, renovacao_expira_em: em(30 * 86_400_000) }
  }

  const configuracao = async () => {
    const corpo = {
      termo_versao: estado.termo,
      portais: PORTAIS_PADRAO,
      captura_downloads: { ligada: estado.capturaDownloads, termo_versao: 'd1', ciencia_aceita_em: estado.capturaDownloads ? new Date(0).toISOString() : null },
    }
    return { versao: 1, hash: await c.hashDaConfiguracao(corpo), versao_minima: estado.versaoMinima, ...corpo }
  }

  const cliente = { id: 'c1', nome: 'Padaria Pão Quente', cnpj: CNPJ_CLIENTE }
  const falha = (status: number, codigo: string) => ({ status, corpo: { resultado: 'erro', codigo, campo: null, mensagem: `Recusado: ${codigo}.`, acao_sugerida: null, tentar_de_novo_em: null } })
  const ok = (dados: unknown) => ({ status: 200, corpo: { resultado: 'ok', dados } })

  async function ferramenta(nome: string, req: IncomingMessage, bruto: string) {
    const entrada = JSON.parse(bruto) as Record<string, unknown>
    const chave = (req.headers['idempotency-key'] as string | undefined) ?? null
    const versao = (req.headers[c.CABECALHO_VERSAO.toLowerCase()] as string | undefined) ?? null
    estado.chamadas.push({ nome, entrada, chave, versao })
    const recusar = (status: number, codigo: string, porque = codigo) => {
      estado.recusas.push(`${nome}: ${porque}`)
      return falha(status, codigo)
    }
    if (!versao) return recusar(400, 'ENTRADA_INVALIDA', 'sem a versão da extensão')
    const valida = <T>(esquema: z.ZodType<T>) => {
      const r = esquema.safeParse(entrada)
      if (!r.success) estado.recusas.push(`${nome}: ${r.error.message}`)
      return r.success ? r.data : null
    }

    if (nome === 'extensao.vincular') {
      const e = valida(c.EntradaVincular)
      if (!e || !codigos.delete(e.codigo)) return falha(401, 'CODIGO_INVALIDO')
      estado.revogado = false
      return ok({ ...tokens(), dispositivo_id: 'disp1', pessoa: { nome: 'Ana' }, escritorio: { nome: 'Escritório de teste' }, ciencia: { termo_versao: estado.termo, aceito_em: estado.cienciaAceita ? new Date().toISOString() : null } })
    }
    if (nome === 'extensao.renovar') {
      const e = valida(c.EntradaRenovar)
      // Reuso de um token já girado é sinal de cópia: o dispositivo inteiro é revogado.
      if (e && giradas.has(e.token_renovacao)) estado.revogado = true
      if (!e || estado.revogado || !renovacoes.delete(e.token_renovacao)) return falha(401, 'SESSAO_INVALIDA')
      giradas.add(e.token_renovacao)
      return ok(tokens())
    }
    const acesso = req.headers.authorization?.replace('Bearer ', '') ?? ''
    if (estado.revogado || !acessos.has(acesso)) return falha(401, 'SESSAO_INVALIDA')
    const esquemas: Record<string, z.ZodType> = {
      'extensao.configuracao': z.object({}).strict(),
      'extensao.pulso': c.EntradaPulso,
      'extensao.pausar': c.EntradaPausar,
      'timesheet.contexto_atual': c.EntradaContexto,
      'documento.preparar_envio': c.EntradaPrepararEnvio,
      'documento.registrar': c.EntradaRegistrar,
    }
    const esquema = esquemas[nome]
    if (!esquema) return recusar(404, 'FERRAMENTA_DESCONHECIDA', 'ferramenta fora do escopo da extensão')
    if (!valida(esquema)) return falha(400, 'ENTRADA_INVALIDA')
    const escrita = !['extensao.configuracao', 'timesheet.contexto_atual'].includes(nome)
    if (escrita) {
      if (!chave || !/^[A-Za-z0-9_.:-]{8,200}$/.test(chave)) return recusar(400, 'FALTA_CHAVE_IDEMPOTENCIA')
      const anterior = estado.chaves.get(`${nome} ${chave}`)
      if (anterior && anterior !== bruto) return recusar(409, 'CHAVE_REUSADA')
      estado.chaves.set(`${nome} ${chave}`, bruto)
    }
    switch (nome) {
      case 'extensao.configuracao':
        return ok(await configuracao())
      case 'extensao.pulso':
      case 'extensao.pausar':
        return ok({})
      case 'timesheet.contexto_atual':
        return ok({ tarefa: null, cliente })
      case 'documento.preparar_envio': {
        const id = `env${envios.size + 1}`
        envios.set(id, entrada as z.infer<typeof c.EntradaPrepararEnvio>)
        return ok({ envio_id: id, url: `https://upload.heild.test/${id}`, cabecalhos: { 'Content-Type': String(entrada.mime) }, expira_em: new Date(Date.now() + 300_000).toISOString() })
      }
      default: {
        const enviado = estado.enviados.get(String(entrada.envio_id))
        const pedido = envios.get(String(entrada.envio_id))
        if (!enviado || !pedido) return recusar(422, 'FALTA_DOCUMENTO', 'registrar sem o upload')
        if (createHash('sha256').update(enviado).digest('hex') !== pedido.sha256 || enviado.length !== pedido.tamanho)
          return recusar(422, 'VALIDADOR_FALHOU', 'tamanho ou SHA-256 não conferem')
        estado.registrados.push(entrada)
        return ok({ documento_id: 'doc1' })
      }
    }
  }

  const html = (res: ServerResponse, corpo: string, titulo = 'Portal') => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${titulo}</title></head><body>${corpo}</body></html>`)
  }
  const arquivo = (res: ServerResponse, nome: string, dados: Buffer, mime = 'application/pdf') => {
    res.writeHead(200, { 'content-type': mime, 'content-disposition': `attachment; filename="${nome}"`, 'content-length': dados.length })
    res.end(dados)
  }

  const servidor = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0]!
    const url = new URL(req.url!, `https://${host}`)
    const partes: Buffer[] = []
    req.on('data', (p: Buffer) => partes.push(p))
    req.on('end', () => {
      void (async () => {
        const corpo = Buffer.concat(partes)
        if (host === 'api.heild.test') {
          if (estado.foraDoAr) return req.socket.destroy()
          const nome = url.pathname.replace('/v1/ferramentas/', '')
          const r = await ferramenta(nome, req, corpo.toString('utf8'))
          res.writeHead(r.status, { 'content-type': 'application/json' })
          return res.end(JSON.stringify(r.corpo))
        }
        if (host === 'upload.heild.test') {
          res.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT', 'access-control-allow-headers': 'content-type' })
          if (req.method === 'PUT') estado.enviados.set(url.pathname.slice(1), corpo)
          return res.end()
        }
        if (host === 'app.heild.test') {
          const codigo = randomBytes(12).toString('hex')
          codigos.add(codigo)
          return html(res, `<button id="aceitar">Li e estou ciente</button><output></output><script>
            document.getElementById('aceitar').onclick = () => chrome.runtime.sendMessage(
              new URLSearchParams(location.search).get('extensao'), { tipo: 'heild:vincular', codigo: '${codigo}' },
              (r) => { document.querySelector('output').textContent = JSON.stringify(r ?? chrome.runtime.lastError) })</script>`, 'Vincular a extensão')
        }
        if (url.pathname === '/darf.pdf') return arquivo(res, 'DARF 10-2026.pdf', pdfCom('CNPJ 11.222.333/0001-81 valor 100,00'))
        if (url.pathname === '/alheio.pdf') return arquivo(res, 'guia DAS 10-2026.pdf', pdfCom('CNPJ 45.723.174/0001-10'))
        return html(res, `
          <header>Você é procurador de 11.222.333/0001-81 - PADARIA PAO QUENTE LTDA</header>
          <p>SEGREDO-DA-PAGINA: saldo devedor de R$ 9.999,99</p>
          <form><input name="cnpj" value="45.723.174/0001-10"><input type="password" name="senha" value="SENHA-SECRETA"></form>
          <a id="darf" href="/darf.pdf?token=URL-SECRETA">Emitir DARF</a>
          <a id="alheio" href="/alheio.pdf">Outra guia</a>
          <button id="blob">Recibo gerado na página</button>
          <script>document.getElementById('blob').onclick = () => {
            const a = document.createElement('a'); a.download = 'recibo.pdf'
            a.href = URL.createObjectURL(new Blob(['%PDF-1.4 recibo'], { type: 'application/pdf' })); document.body.append(a); a.click() }</script>`, 'Centro de atendimento')
      })().catch((e: unknown) => {
        estado.recusas.push(String(e))
        res.writeHead(500).end()
      })
    })
  })
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  const porta = (servidor.address() as { port: number }).port
  return { porta, estado, fechar: () => new Promise((r) => { servidor.closeAllConnections(); servidor.close(r) }) }
}
