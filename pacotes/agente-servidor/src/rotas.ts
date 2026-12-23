import websocket from '@fastify/websocket'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { abrirBinario, ofertaDeAtualizacao, type Canal } from './atualizacoes.ts'
import { Canais, marcarContato, mensagemDeConfiguracao } from './canal.ts'
import { avisos, chaveConexao, concluirComando, devolverEntregues, pegarComandos } from './comandos.ts'
import { receberLote } from './indice.ts'
import { ErroAgente, type Portas } from './portas.ts'
import { BYTES_POR_LOTE, LoteIndice, PedidoVinculo, ResultadoComando, Saude, type Mensagem } from './protocolo.ts'
import { autenticarDispositivo, conferirAssinatura, lerCredencial, type Credencial, type Dispositivo } from './token.ts'
import { vincular } from './vinculo.ts'

/**
 * As rotas que o agente chama (`/v1/agentes/*`). Sem sessão de usuário: a credencial é a do
 * dispositivo. Nenhuma recebe bytes de arquivo do escritório.
 */
export interface OpcoesDoAgente {
  portas: Portas
  /** Segredo do servidor para os códigos de instalação. */
  segredo: () => string
  /** Para onde o agente pode mandar e de onde pode baixar arquivo, além do próprio servidor. */
  hostsDeArquivo?: () => string[]
  canais?: Canais
  /** Pasta com as versões assinadas do agente (sem ela, não há atualização a oferecer). */
  atualizacoes?: string | null
}

const ESPERA_MAXIMA_S = 25
const PASSO_ESPERA_MS = 500

function conferir<E extends z.ZodType>(esquema: E, valor: unknown): z.output<E> {
  const r = esquema.safeParse(valor)
  if (!r.success) throw new ErroAgente(400, 'ENTRADA_INVALIDA', r.error.issues[0]?.message ?? 'Entrada inválida.', { campo: r.error.issues[0]?.path.join('.') })
  return r.data
}

const limitar = (portas: Portas, chave: string, tipo: 'vinculo' | 'dispositivo' | 'endereco') => {
  const espera = portas.limite(chave, tipo)
  if (espera) throw new ErroAgente(429, 'LIMITE_TAXA', 'Limite de chamadas atingido.', { tentar_de_novo_em: espera })
}

export function rotasDoAgente(o: OpcoesDoAgente) {
  const canais = o.canais ?? new Canais(o.portas)
  return async (app: FastifyInstance) => {
    const desligando = new AbortController()
    const autenticados = new WeakMap<FastifyRequest, Dispositivo>()

    const credenciais = new WeakMap<FastifyRequest, Credencial>()
    const corpos = new WeakMap<FastifyRequest, Buffer>()
    // O balde por endereço só conta o que FALHOU: atrás de um balanceador todos têm o mesmo
    // endereço, e o lixo de um não pode barrar quem assina certo (esse conta por dispositivo).
    const contando = <T,>(req: FastifyRequest, fazer: () => T): T => {
      try {
        return fazer()
      } catch (e) {
        if (e instanceof ErroAgente && e.status === 401) limitar(o.portas, `agente-falha:${req.ip}`, 'endereco')
        throw e
      }
    }
    /** Antes de ler o corpo: cabeçalho, selo e hora. */
    const preConferir = async (req: FastifyRequest) => void credenciais.set(req, contando(req, () => lerCredencial(o.segredo(), req.headers.authorization)))
    const autenticar = async (req: FastifyRequest) => {
      const c = credenciais.get(req)!
      contando(req, () => conferirAssinatura(c, req.method, req.url, corpos.get(req) ?? Buffer.alloc(0)))
      const d = await autenticarDispositivo(o.portas, c)
      limitar(o.portas, `agente:${d.escritorio_id}/${d.id}`, 'dispositivo')
      return d
    }
    const claimsDe = (d: Dispositivo) => ({ sub: `agente:${d.id}`, escritorio_id: d.escritorio_id })

    app.setErrorHandler((e: Error & { statusCode?: number; code?: string }, req, rep) => {
      if (e instanceof ErroAgente) return rep.code(e.status).send(e.corpo())
      if (e.statusCode && e.statusCode < 500)
        return rep.code(e.statusCode).send({ resultado: 'erro', codigo: e.statusCode === 413 ? 'GRANDE_DEMAIS' : 'ENTRADA_INVALIDA', mensagem: 'Pedido inválido.' })
      // Só código e mensagem: o erro do banco pode carregar nomes de arquivo nos parâmetros.
      req.log.error({ codigo: e.code, mensagem: e.message }, 'erro nas rotas do agente')
      return rep.code(500).send({ resultado: 'erro', codigo: 'ERRO_INTERNO', mensagem: 'Erro interno do servidor (registrado).' })
    })

    await app.register(websocket, { options: { maxPayload: 4 * 1024 } })
    app.addHook('preClose', async () => desligando.abort())
    app.addHook('onClose', async () => canais.fechar())

    // A assinatura cobre os bytes do corpo como chegaram.
    const json = app.getDefaultJsonParser('error', 'error')
    app.removeAllContentTypeParsers()
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, corpo: Buffer, pronto) => {
      corpos.set(req, corpo)
      json(req, corpo.toString('utf8'), pronto)
    })

    app.post('/v1/agentes/vinculo', { bodyLimit: 4 * 1024 }, async (req) => {
      limitar(o.portas, `agente-vinculo:${req.ip}`, 'vinculo')
      return { resultado: 'ok', dados: await vincular(o.portas, o.segredo(), conferir(PedidoVinculo, req.body), o.hostsDeArquivo?.()) }
    })

    app.get('/v1/agentes/canal', { websocket: true, onRequest: preConferir, preValidation: async (req) => void autenticados.set(req, await autenticar(req)) }, (socket, req) => {
      const dispositivo = autenticados.get(req)!
      let desligar: (() => void) | null = null
      let fechado = false
      let respondeu = true
      // Sem resposta a um ping, a conexão morreu sem avisar (cabo, roteador): derruba.
      const batida = setInterval(() => {
        if (!respondeu) return socket.terminate()
        respondeu = false
        socket.ping()
      }, 30_000)
      socket.on('pong', () => (respondeu = true))
      socket.on('error', () => socket.terminate())
      socket.on('close', () => {
        fechado = true
        clearInterval(batida)
        desligar?.()
      })
      canais
        .ligar(dispositivo, { enviar: (m) => socket.send(JSON.stringify(m)), fechar: (codigo, motivo) => socket.close(codigo, motivo) })
        .then((f) => (fechado ? f() : (desligar = f)))
        .catch(() => socket.close(1011, 'erro interno'))
    })

    // Espera longa, para o escritório cujo proxy não deixa passar WebSocket.
    app.get('/v1/agentes/comandos', { onRequest: preConferir }, async (req, rep) => {
      const d = await autenticar(req)
      const q = conferir(
        z.object({ espera: z.coerce.number().int().min(0).max(ESPERA_MAXIMA_S).default(ESPERA_MAXIMA_S), raizes_versao: z.coerce.number().int().default(-1), retomar: z.literal('1').optional() }).strict(),
        req.query,
      )
      req.raw.socket.setTimeout?.((ESPERA_MAXIMA_S + 15) * 1000)
      const chave = chaveConexao(d.escritorio_id, d.id)
      const fim = Date.now() + q.espera * 1000
      let acordar: (() => void) | null = null
      const aviso = () => acordar?.()
      avisos.on(`novo:${chave}`, aviso)
      rep.raw.on('close', aviso)
      desligando.signal.addEventListener('abort', aviso)
      try {
        for (let primeira = true; ; primeira = false) {
          const mensagens = await o.portas.noEscritorio(claimsDe(d), async (tx): Promise<Mensagem[]> => {
            const [linha] = await tx`select raizes, raizes_versao, canal_atualizacao, revogado_em from dispositivo_agente where id = ${d.id}`
            if (!linha || linha.revogado_em) return [{ tipo: 'revogado' }]
            if (primeira) {
              await marcarContato(tx, d.id)
              if (q.retomar) await devolverEntregues(tx, d.id)
            }
            const config = Number(linha.raizes_versao) !== q.raizes_versao ? [mensagemDeConfiguracao(linha)] : []
            return [...config, ...(await pegarComandos(tx, [d.id])).map((c) => c.mensagem)]
          })
          if (mensagens.length || Date.now() >= fim || desligando.signal.aborted || rep.raw.destroyed) return { resultado: 'ok', dados: { mensagens } }
          await new Promise<void>((r) => {
            const t = setTimeout(r, Math.min(PASSO_ESPERA_MS, Math.max(1, fim - Date.now())))
            acordar = () => {
              clearTimeout(t)
              r()
            }
          })
        }
      } finally {
        avisos.off(`novo:${chave}`, aviso)
        desligando.signal.removeEventListener('abort', aviso)
      }
    })

    app.post('/v1/agentes/comandos/:id/resultado', { bodyLimit: 16 * 1024, onRequest: preConferir }, async (req) => {
      const d = await autenticar(req)
      const { id } = conferir(z.object({ id: z.string().min(1).max(120) }), req.params)
      const aceito = await concluirComando(o.portas, { escritorio_id: d.escritorio_id, dispositivo_id: d.id }, id, conferir(ResultadoComando, req.body))
      return { resultado: 'ok', dados: { aceito } }
    })

    app.post('/v1/agentes/indice', { bodyLimit: BYTES_POR_LOTE, onRequest: preConferir }, async (req) => {
      const d = await autenticar(req)
      const lote = conferir(LoteIndice, req.body)
      const dados = await o.portas.noEscritorio(claimsDe(d), async (tx) => {
        await marcarContato(tx, d.id)
        return receberLote(tx, d.escritorio_id, d.id, lote)
      })
      return { resultado: 'ok', dados }
    })

    app.post('/v1/agentes/saude', { bodyLimit: 128 * 1024, onRequest: preConferir }, async (req) => {
      const d = await autenticar(req)
      const saude = conferir(Saude, req.body)
      await o.portas.noEscritorio(claimsDe(d), async (tx) => {
        const [antes] = await tx`select nome, versao_agente, saude from dispositivo_agente where id = ${d.id} for update`
        await tx`update dispositivo_agente set saude = ${tx.json(saude as never)}, saude_em = now(), ultimo_contato_em = now(), versao_agente = ${saude.versao_agente} where id = ${d.id}`
        if (antes.versao_agente !== saude.versao_agente)
          await o.portas.evento(tx, d.escritorio_id, { nome: 'agente.atualizado', texto: `O agente do servidor "${antes.nome}" passou da versão ${antes.versao_agente} para a ${saude.versao_agente}`, ref: d.id })
        const nova = saude.atualizacao
        const velha = (antes.saude as Saude | null)?.atualizacao
        if (nova && (nova.estado === 'revertida' || nova.estado === 'recusada') && (nova.estado !== velha?.estado || nova.versao !== velha.versao))
          await o.portas.evento(tx, d.escritorio_id, { nome: `agente.atualizacao_${nova.estado}`, texto: `A atualização ${nova.versao} do agente do servidor "${antes.nome}" foi ${nova.estado}`, ref: d.id })
      })
      return { resultado: 'ok' }
    })

    app.get('/v1/agentes/atualizacao', { onRequest: preConferir }, async (req, rep) => {
      const d = await autenticar(req)
      const q = conferir(z.object({ versao: z.string().min(1).max(40) }).strict(), req.query)
      const [linha] = await o.portas.noEscritorio(claimsDe(d), (tx) => tx`select canal_atualizacao from dispositivo_agente where id = ${d.id}`)
      const oferta = o.atualizacoes ? await ofertaDeAtualizacao(o.atualizacoes, linha.canal_atualizacao as Canal, d.id, q.versao) : null
      return oferta ? { resultado: 'ok', dados: oferta } : rep.code(204).send()
    })

    app.get('/v1/agentes/atualizacao/:canal/:arquivo', { onRequest: preConferir }, async (req, rep) => {
      await autenticar(req)
      const p = conferir(z.object({ canal: z.enum(['estavel', 'piloto']), arquivo: z.string().max(100) }), req.params)
      const b = o.atualizacoes ? await abrirBinario(o.atualizacoes, p.canal, p.arquivo) : null
      if (!b) throw new ErroAgente(404, 'NAO_ENCONTRADO', 'Essa versão não está disponível.')
      req.raw.socket.setTimeout?.(10 * 60_000)
      rep.header('content-type', 'application/octet-stream').header('content-length', String(b.tamanho))
      return rep.send(b.conteudo)
    })
  }
}
