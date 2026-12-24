/**
 * O servidor simulado: a API (valida cada chamada pelos esquemas do contrato), a página de
 * vínculo da plataforma, o destino do upload e as páginas dos portais, tudo num HTTPS local.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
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

/** Com `apiReal`, a API é o servidor da BE-E7A (em demonstração); o resto continua simulado. */
export async function subirServidor(apiReal?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'heild-cert-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=heild.test', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })

  const estado = {
    chamadas: [] as Chamada[],
    /** Violações de esquema ou de cabeçalho: o teste exige a lista vazia. */
    recusas: [] as string[],
    foraDoAr: false,
    revogado: false,
    capturaDownloads: true,
    ligada: true,
    /** Gira o token e não responde: a resposta que se perde. */
    perderRenovacao: false,
    /** Faz a configuração vir com o hash errado. */
    hashErrado: false,
    portais: PORTAIS_PADRAO.map((p, i) => ({ id: `px-${i + 1}`, portal: p.nome, dominio: p.dominios.join(', '), leitura: 'a definir' })),
    pausadaAte: null as string | null,
    enviados: new Map<string, Buffer>(),
    /** Chave de idempotência → corpo. O teste limpa quando "avança o minuto" à mão. */
    chaves: new Map<string, string>(),
    registrados: [] as Record<string, unknown>[],
    /** O cliente da tarefa em andamento. */
    cliente: { id: 'c1', nome: 'Padaria Pão Quente', documento: '11.222.333/0001-81' },
    /** Sem tarefa, o servidor manda o último cliente visto. */
    tarefa: { id: 't1', titulo: 'Fechamento' } as { id: string; titulo: string } | null,
    /** Quantas vezes cada arquivo do portal foi pedido. */
    pedidos: {} as Record<string, number>,
    /** O aplicativo construído, servido em app.heild.test no lugar da página de mentira. */
    appDist: null as string | null,
    /** O que o servidor real respondeu. */
    reais: [] as { caminho: string; entrada: Record<string, unknown>; status: number; resposta: { resultado: string; dados?: Record<string, unknown>; codigo?: string; mensagem?: string } }[],
  }
  /** Sessão de demonstração de uma pessoa da equipe, como a plataforma teria. */
  const sessaoReal = async (usuario = 'u7') => {
    const r = await fetch(`${apiReal}/v1/auth/demonstracao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escritorio_id: 'esc-andrade', usuario_id: usuario }) })
    return ((await r.json()) as { token: string }).token
  }
  const comSessao = async (caminho: string, corpo: unknown, usuario?: string) => {
    const r = await fetch(`${apiReal}${caminho}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await sessaoReal(usuario)}`, 'idempotency-key': `teste-${randomBytes(8).toString('hex')}` }, body: JSON.stringify(corpo) })
    return (await r.json()) as { resultado: string; dados: Record<string, unknown> }
  }
  const codigoReal = async () => String((await comSessao('/v1/ferramentas/extensao.vincular', { termo_versao: '2026-11-07', navegador: 'chrome' })).dados.codigo)
  const codigos = new Set<string>()
  const acessos = new Set<string>()
  const em = (ms: number) => new Date(Date.now() + ms).toISOString()
  const segredo = () => randomBytes(24).toString('hex')
  /**
   * O único dispositivo do teste, com o giro decidido pela coordenação: o token anterior vale
   * enquanto o sucessor nunca foi usado; token morto apresentado de novo revoga.
   */
  let atual = ''
  let anterior = ''
  let girouEm = 0
  const emitidos = new Set<string>()
  const envios = new Map<string, z.infer<typeof c.EntradaPrepararEnvio>>()

  const acesso = () => {
    const token = segredo()
    acessos.add(token)
    return { token, expira_em: em(15 * 60_000) }
  }
  const renovacaoNova = () => {
    atual = segredo()
    emitidos.add(atual)
    return { renovacao: atual, renovacao_expira_em: em(30 * 86_400_000) }
  }

  const configuracao = () => {
    const corpo = {
      ligada: estado.ligada,
      pulso_segundos: 60,
      entrada_recente_segundos: 60,
      inatividade_min: 15,
      portais: estado.portais,
      captura_downloads: { ligada: estado.capturaDownloads, termo_versao: 'd1', ciencia_aceita_em: estado.capturaDownloads ? new Date(0).toISOString() : null },
    }
    const hash = createHash('sha256').update(JSON.stringify(corpo)).digest('hex').slice(0, 16)
    return { ...corpo, versao: 3, hash: estado.hashErrado ? '0'.repeat(16) : hash }
  }

  function renovar(entrada: unknown) {
    const e = c.EntradaRenovar.safeParse(entrada)
    if (!e.success) {
      estado.recusas.push(`token: ${e.error.message}`)
      return falha(400, 'ENTRADA_INVALIDA')
    }
    const t = e.data.renovacao
    if (!estado.revogado && t !== atual && t !== anterior && emitidos.has(t)) estado.revogado = true
    if (estado.revogado || (t !== atual && t !== anterior)) return falha(401, 'SESSAO_INVALIDA')
    // O mesmo anterior logo depois de um giro não gira de novo.
    if (t === anterior && Date.now() - girouEm < 5_000) return falha(409, 'RENOVACAO_EM_ANDAMENTO')
    girouEm = Date.now()
    // Usar o sucessor mata o anterior. Repetir o anterior gera outro sucessor e mata o não usado.
    anterior = t
    return ok({ dispositivo_id: 'dsp-1', ...acesso(), ...renovacaoNova() })
  }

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
    const valida = (esquema: z.ZodType) => {
      const r = esquema.safeParse(entrada)
      if (!r.success) estado.recusas.push(`${nome}: ${r.error.message}`)
      return r.success
    }

    if (nome === 'extensao.vincular') {
      if (!valida(c.EntradaVincular) || !codigos.delete(String(entrada.codigo))) return falha(401, 'SESSAO_INVALIDA')
      estado.revogado = false
      anterior = ''
      return ok({ dispositivo_id: 'dsp-1', usuario_id: 'u1', escopo: 'extensao', ...acesso(), ...renovacaoNova() })
    }
    const portador = req.headers.authorization?.replace('Bearer ', '') ?? ''
    if (estado.revogado || !acessos.has(portador)) return falha(401, 'SESSAO_INVALIDA')
    const esquemas: Record<string, z.ZodType> = {
      'extensao.configuracao': z.object({ versao_extensao: z.string() }).strict(),
      'extensao.pulso': z.union([c.EntradaPulso, c.EntradaLote]),
      'extensao.pausar': c.EntradaPausar,
      'extensao.desvincular': c.EntradaDesvincular,
      'timesheet.contexto_atual': c.EntradaContexto,
      'extensao.clientes': c.EntradaClientes,
      'documento.preparar_envio': c.EntradaPrepararEnvio,
      'documento.registrar': c.EntradaRegistrar,
    }
    const esquema = esquemas[nome]
    if (!esquema) return recusar(404, 'FERRAMENTA_DESCONHECIDA', 'ferramenta fora do escopo da extensão')
    if (!valida(esquema)) return falha(400, 'ENTRADA_INVALIDA')
    if (!['extensao.configuracao', 'extensao.clientes', 'timesheet.contexto_atual', 'documento.preparar_envio'].includes(nome)) {
      if (!chave || !/^[A-Za-z0-9_.:-]{8,200}$/.test(chave)) return recusar(400, 'FALTA_CHAVE_IDEMPOTENCIA')
      const anteriorCorpo = estado.chaves.get(`${nome} ${chave}`)
      if (anteriorCorpo && anteriorCorpo !== bruto) return recusar(409, 'CHAVE_REUSADA')
      estado.chaves.set(`${nome} ${chave}`, bruto)
    }
    switch (nome) {
      case 'extensao.configuracao':
        return ok(configuracao())
      case 'extensao.pulso':
        {
        const n = Array.isArray(entrada.pulsos) ? entrada.pulsos.length : 1
        return ok({ recebidos: n, descartados: {}, itens: Array.from({ length: n }, (_, indice) => ({ indice, resultado: 'aceito' })), pausada_ate: estado.pausadaAte })
      }
      case 'extensao.pausar':
        return ok({ id: 've-1' })
      case 'extensao.desvincular':
        estado.revogado = true
        return ok({ dispositivo_id: 'dsp-1' })
      case 'extensao.clientes':
        return ok({ linhas: [{ id: 'c2', nome: 'Maria da Silva', documento: null }], tem_mais: false })
      case 'timesheet.contexto_atual':
        return ok({ tarefa: estado.tarefa, cliente: estado.cliente, hoje: '2026-12-22', proxima_virada: '2026-12-23' })
      case 'documento.preparar_envio': {
        const id = `env${envios.size + 1}`
        envios.set(id, entrada as z.infer<typeof c.EntradaPrepararEnvio>)
        return ok({ envio_id: id, metodo: 'PUT', url: `https://upload.heild.test/${id}`, cabecalhos: { 'content-type': String(entrada.tipo_conteudo), 'content-length': String(entrada.tamanho_bytes) }, expira_em: em(300_000) })
      }
      default: {
        const enviado = estado.enviados.get(String(entrada.envio_id))
        const pedido = envios.get(String(entrada.envio_id))
        if (!enviado || !pedido) return recusar(422, 'FALTA_DOCUMENTO', 'registrar sem o upload')
        if (createHash('sha256').update(enviado).digest('hex') !== pedido.sha256 || enviado.length !== pedido.tamanho_bytes)
          return recusar(422, 'VALIDADOR_FALHOU', 'tamanho ou SHA-256 não conferem')
        if (!estado.portais.some((p) => p.id === entrada.origem_portal)) return recusar(400, 'ENTRADA_INVALIDA', 'portal fora da lista')
        estado.registrados.push({ ...entrada, cliente_id: pedido.cliente_id })
        return ok({ documento_id: 'doc1', estado: 'aguardando_conferencia', tipo: 'guia' })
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
          if (apiReal) {
            const cabecalhos = Object.fromEntries(['content-type', 'authorization', 'idempotency-key', c.CABECALHO_VERSAO.toLowerCase()].flatMap((k) => (req.headers[k] ? [[k, String(req.headers[k])]] : [])))
            const r = await fetch(`${apiReal}${url.pathname}`, { method: req.method, headers: cabecalhos, body: corpo.length ? corpo : undefined })
            const resposta = await r.text()
            estado.reais.push({ caminho: url.pathname, entrada: JSON.parse(corpo.toString('utf8') || '{}'), status: r.status, resposta: JSON.parse(resposta) })
            res.writeHead(r.status, { 'content-type': 'application/json' })
            return res.end(resposta)
          }
          let r
          if (url.pathname === '/v1/extensao/token') {
            const entrada = JSON.parse(corpo.toString('utf8')) as Record<string, unknown>
            estado.chamadas.push({ nome: 'token', entrada, chave: null, versao: (req.headers[c.CABECALHO_VERSAO.toLowerCase()] as string | undefined) ?? null })
            r = renovar(entrada)
            if (estado.perderRenovacao) {
              estado.perderRenovacao = false
              return
            }
          } else r = await ferramenta(url.pathname.replace('/v1/ferramentas/', ''), req, corpo.toString('utf8'))
          res.writeHead(r.status, { 'content-type': 'application/json' })
          return res.end(JSON.stringify(r.corpo))
        }
        if (host === 'upload.heild.test') {
          res.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT', 'access-control-allow-headers': 'content-type' })
          if (req.method === 'PUT') {
            // Como o armazenamento de verdade: a mesma URL não grava duas vezes.
            if (estado.enviados.has(url.pathname.slice(1))) res.statusCode = 412
            else estado.enviados.set(url.pathname.slice(1), corpo)
          }
          return res.end()
        }
        if (host === 'app.heild.test' && estado.appDist) {
          const pedido = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
          const caminho = join(estado.appDist, pedido)
          if (!caminho.startsWith(estado.appDist) || !existsSync(caminho)) {
            res.statusCode = 404
            return res.end()
          }
          const tipos: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
          res.writeHead(200, { 'content-type': tipos[extname(caminho)] ?? 'application/octet-stream' })
          return res.end(readFileSync(caminho))
        }
        if (host === 'app.heild.test') {
          const codigo = apiReal ? await codigoReal() : randomBytes(12).toString('hex')
          codigos.add(codigo)
          return html(res, `<button id="aceitar">Li e estou ciente</button><output></output><script>
            document.getElementById('aceitar').onclick = () => chrome.runtime.sendMessage(
              new URLSearchParams(location.hash.split('?')[1]).get('extensao'), { tipo: 'heild:vincular', codigo: '${codigo}' },
              (r) => { document.querySelector('output').textContent = JSON.stringify(r ?? chrome.runtime.lastError) })</script>`, 'Vincular a extensão')
        }
        if (url.pathname.endsWith('.pdf')) estado.pedidos[url.pathname] = (estado.pedidos[url.pathname] ?? 0) + 1
        if (url.pathname === '/darf.pdf') return arquivo(res, 'DARF 10-2026.pdf', pdfCom('CNPJ 11.222.333/0001-81 valor 100,00'))
        if (url.pathname === '/alheio.pdf') return arquivo(res, 'guia DAS 10-2026.pdf', pdfCom('CNPJ 45.723.174/0001-10'))
        return html(res, `
          ${url.searchParams.has('semcnpj') ? '' : '<header>Você é procurador de 11.222.333/0001-81 - PADARIA PAO QUENTE LTDA</header>'}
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
  return { porta, estado, comSessao, fechar: () => new Promise((r) => { servidor.closeAllConnections(); servidor.close(r) }) }
}
