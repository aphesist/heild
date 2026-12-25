import { z } from 'zod'
import { hoje } from '../src/dinheiro.ts'
import type { HttpLocal } from '../src/portas.ts'

/**
 * Os provedores de mentira, no formato da documentação de cada um (Asaas v3; Efí Cobranças v1 e Pix
 * v2; Inter Cobrança v3, este sem conferência na fonte). O pedido também é conferido: campo a mais
 * ou tipo errado devolve 400, como o provedor faria.
 */
type Http = HttpLocal
type Pedido = Parameters<Http>[0]
const resposta = (status: number, corpo: unknown, cabecalhos: Record<string, string> = {}) => ({ status, cabecalhos: { 'content-type': 'application/json', ...cabecalhos }, corpo: new TextEncoder().encode(JSON.stringify(corpo)) })
const corpoDe = (p: Pedido) => JSON.parse(typeof p.corpo === 'string' ? p.corpo : new TextDecoder().decode(p.corpo)) as unknown
const DataIso = z.string().regex(/^\d{4}-\d\d-\d\d$/)

/** `criar_tarde`: a conexão cai, e o provedor só cria a cobrança quando o teste chama `criarTarde()`. */
export type Falha = 'cair_depois' | 'criar_tarde' | 'cair_antes' | 'recusar' | 'limite' | 'credencial' | 'fora_do_formato' | 'cair_no_boleto'

export class AsaasSimulado {
  clientes = new Map<string, { id: string; cpfCnpj: string }>()
  cobrancas = new Map<string, Record<string, unknown> & { id: string; externalReference: string; value: number; deleted: boolean }>()
  pedidos: string[] = []
  falhas: Falha[] = []
  /** Falhas da consulta pela nossa chave (`GET /payments`). */
  naConsulta: ('limite' | 'credencial' | 'cair_antes')[] = []
  /** O cancelamento (`DELETE /payments`) responde 500 enquanto isto for verdade. */
  semCancelar = false
  /** Segura a resposta de `POST /payments`: a cobrança só passa a existir no provedor quando isto se resolve. */
  segurar: Promise<void> | null = null
  private tarde: (() => void)[] = []
  criarTarde = () => this.tarde.splice(0).forEach((f) => f())
  private n = 0
  private readonly Novo = z.object({
    customer: z.string(), billingType: z.enum(['BOLETO', 'PIX']), value: z.number().positive(), dueDate: DataIso, description: z.string().max(500), externalReference: z.string(),
    interest: z.object({ value: z.number() }).strict(), fine: z.object({ value: z.number(), type: z.literal('PERCENTAGE') }).strict(),
  }).strict()

  http: Http = async (p) => {
    const u = new URL(p.url)
    const rota = `${p.metodo} ${u.pathname.replace('/v3', '')}`
    this.pedidos.push(rota)
    if (!p.autenticacao.some((a) => a.forma === 'cabecalho' && a.nome === 'access_token')) return resposta(401, { errors: [{ code: 'invalid_access_token', description: 'A chave de API fornecida é inválida' }] })
    if (rota === 'GET /customers') return resposta(200, { object: 'list', hasMore: false, totalCount: 0, limit: 10, offset: 0, data: [...this.clientes.values()].filter((c) => c.cpfCnpj === u.searchParams.get('cpfCnpj')) })
    if (rota === 'POST /customers') {
      const c = z.object({ name: z.string(), cpfCnpj: z.string(), notificationDisabled: z.literal(true) }).strict().parse(corpoDe(p))
      const novo = { object: 'customer', id: `cus_${++this.n}`, cpfCnpj: c.cpfCnpj, deleted: false }
      this.clientes.set(novo.id, novo)
      return resposta(200, novo)
    }
    if (rota === 'GET /payments' && this.naConsulta.length) {
      const falha = this.naConsulta.shift()
      if (falha === 'cair_antes') throw new Error('ETIMEDOUT')
      return falha === 'limite' ? resposta(429, {}, { 'ratelimit-reset': '30' }) : resposta(401, { errors: [{ code: 'invalid_access_token', description: 'A chave de API fornecida é inválida' }] })
    }
    if (rota === 'GET /payments') return resposta(200, { object: 'list', hasMore: false, data: [...this.cobrancas.values()].filter((c) => c.externalReference === u.searchParams.get('externalReference')) })
    if (rota === 'POST /payments') {
      await this.segurar
      const falha = this.falhas[0] === 'cair_no_boleto' ? undefined : this.falhas.shift()
      if (falha === 'cair_antes') throw new Error('ECONNRESET')
      if (falha === 'recusar') return resposta(400, { errors: [{ code: 'invalid_dueDate', description: 'O vencimento não pode ser anterior a hoje' }] })
      if (falha === 'limite') return resposta(429, {}, { 'ratelimit-reset': '30' })
      if (falha === 'credencial') return resposta(401, { errors: [{ code: 'invalid_access_token', description: 'A chave de API fornecida é inválida' }] })
      const v = this.Novo.safeParse(corpoDe(p))
      if (!v.success) return resposta(400, { errors: [{ code: 'invalid_object', description: v.error.issues[0]!.message }] })
      if (v.data.dueDate < hoje()) return resposta(400, { errors: [{ code: 'invalid_dueDate', description: 'O vencimento não pode ser anterior a hoje' }] })
      const id = `pay_${String(++this.n).padStart(12, '0')}`
      const c = { object: 'payment', ...v.data, id, status: 'PENDING', netValue: v.data.value - 1.99, deleted: false, invoiceUrl: `https://www.asaas.com/i/${id}`, bankSlipUrl: v.data.billingType === 'BOLETO' ? `https://www.asaas.com/b/pdf/${id}` : null, nossoNumero: v.data.billingType === 'BOLETO' ? String(1000 + this.n) : null }
      if (falha === 'criar_tarde') {
        this.tarde.push(() => void this.cobrancas.set(id, c))
        throw new Error('ETIMEDOUT')
      }
      this.cobrancas.set(id, c)
      if (falha === 'cair_depois') throw new Error('ETIMEDOUT')
      if (falha === 'fora_do_formato') return resposta(200, { mudou: true })
      return resposta(200, c)
    }
    const m = /^(GET|DELETE) \/payments\/(pay_\d+)(\/\w+)?$/.exec(rota)
    const c = m && this.cobrancas.get(m[2]!)
    if (!m || !c) return resposta(404, {})
    if (m[1] === 'DELETE') {
      if (this.semCancelar) return resposta(500, {})
      c.deleted = true
      return resposta(200, { deleted: true, id: c.id })
    }
    if (m[3] === '/identificationField') {
      if (this.falhas[0] === 'cair_no_boleto') {
        this.falhas.shift()
        throw new Error('ETIMEDOUT')
      }
      return resposta(200, { identificationField: `00190.00009 01234.567890 12345.678901 1 ${c.id.slice(-11)}`, nossoNumero: c.nossoNumero, barCode: '0019' })
    }
    if (m[3] === '/pixQrCode') return resposta(200, { encodedImage: 'iVBOR', payload: `00020126pix-${c.id}`, expirationDate: '2027-12-31 23:59:59' })
    return resposta(200, c)
  }

  /** As cobranças que valem para uma referência nossa. */
  vivas = (chave?: string) => [...this.cobrancas.values()].filter((c) => !c.deleted && (!chave || c.externalReference === chave))

  private segundos = 0
  /** A hora do próximo evento no provedor, um segundo depois da anterior. */
  hora = () => new Date(Date.UTC(2026, 10, 23, 10, 12, ++this.segundos)).toISOString().slice(0, 19).replace('T', ' ')
  /** O corpo do webhook, como o Asaas manda. */
  evento(event: string, chave: string, o: { id?: string; valor?: number; pago_em?: string; referencia?: boolean; /** Qual cobrança, quando a chave tem mais de uma. */ externo?: string; /** Confirmada em dinheiro no painel. */ em_dinheiro?: boolean; /** `dateCreated`: sem dizer, cada aviso é de um segundo depois do anterior; `null`, sem hora. */ quando?: string | null } = {}) {
    const c = [...this.cobrancas.values()].find((x) => x.externalReference === chave && (!o.externo || x.id === o.externo))
    if (!c) throw new Error(`Sem cobrança para ${chave}`)
    const value = o.valor ?? c.value
    return JSON.stringify({
      id: o.id ?? `evt_${event}_${c.id}`, event, dateCreated: o.quando === null ? undefined : (o.quando ?? this.hora()), account: { id: 'acc', ownerId: null },
      payment: { ...c, value, netValue: o.em_dinheiro ? value : Math.round((value - 1.99) * 100) / 100, externalReference: o.referencia === false ? null : c.externalReference, status: event.replace('PAYMENT_', ''), billingType: o.em_dinheiro ? 'RECEIVED_IN_CASH' : c.billingType, paymentDate: o.pago_em ?? '2026-11-23', clientPaymentDate: o.pago_em ?? '2026-11-23', confirmedDate: '2026-11-23' },
    })
  }
}

export class EfiSimulado {
  pix = new Map<string, Record<string, unknown>>()
  /** Os Pix que caíram de verdade na conta, por endToEndId (`GET /v2/pix/{e2eid}`). */
  recebidos = new Map<string, unknown>()
  boletos = new Map<number, Record<string, unknown>>()
  notificacoes = new Map<string, unknown[]>()
  cair: 'depois' | null = null
  private n = 5000
  private readonly Cobv = z.object({
    calendario: z.object({ dataDeVencimento: DataIso, validadeAposVencimento: z.number().int() }).strict(),
    devedor: z.union([z.object({ cnpj: z.string().length(14), nome: z.string() }).strict(), z.object({ cpf: z.string().length(11), nome: z.string() }).strict()]),
    valor: z.object({ original: z.string().regex(/^\d+\.\d{2}$/), multa: z.object({ modalidade: z.literal(2), valorPerc: z.string() }).strict().optional(), juros: z.object({ modalidade: z.literal(3), valorPerc: z.string() }).strict().optional() }).strict(),
    chave: z.string(), solicitacaoPagador: z.string().max(140),
  }).strict()
  private readonly Boleto = z.object({
    items: z.array(z.object({ name: z.string().max(255), value: z.number().int(), amount: z.number().int() }).strict()).min(1),
    metadata: z.object({ custom_id: z.string(), notification_url: z.string().url().optional() }).strict(),
    payment: z.object({ banking_billet: z.object({
      customer: z.union([z.object({ name: z.string(), cpf: z.string().length(11) }).strict(), z.object({ juridical_person: z.object({ corporate_name: z.string(), cnpj: z.string().length(14) }).strict() }).strict()]),
      expire_at: DataIso, configurations: z.object({ days_to_write_off: z.number().int().max(120), fine: z.number().int(), interest: z.object({ value: z.number().int(), type: z.literal('monthly') }).strict() }).strict(),
    }).strict() }).strict(),
  }).strict()

  http: Http = async (p) => {
    const u = new URL(p.url)
    if (!p.autenticacao.some((a) => a.forma === 'oauth2_cliente')) return resposta(401, { error: 'invalid_client' })
    // Só o host do Pix exige o certificado que a Efí emite para a conta, e os dois hosts pedem o token em JSON.
    if (u.pathname.startsWith('/v2/') !== p.autenticacao.some((a) => a.forma === 'mtls' && a.emissor === 'fornecedor') || !p.autenticacao.some((a) => a.forma === 'oauth2_cliente' && a.pedido_do_token === 'basic_json')) return resposta(401, { error: 'invalid_client' })
    const rec = /^\/v2\/pix\/(\w+)$/.exec(u.pathname)
    if (rec) return this.recebidos.has(rec[1]!) ? resposta(200, this.recebidos.get(rec[1]!)) : resposta(404, { nome: 'pix_nao_encontrado', mensagem: 'Nenhum Pix encontrado' })
    const cobv = /^\/v2\/cobv\/(\w+)$/.exec(u.pathname)
    if (cobv) {
      const id = cobv[1]!
      if (p.metodo === 'PUT') {
        if (!/^[a-zA-Z0-9]{26,35}$/.test(id)) return resposta(400, { type: 'x', title: 'Cobrança inválida', status: 400, detail: 'txid inválido' })
        const v = this.Cobv.parse(corpoDe(p))
        const c = { ...v, txid: id, revisao: 0, status: 'ATIVA', pixCopiaECola: `00020101${id}`, loc: { id: 7, location: `pix.example.com/v2/${id}`, tipoCob: 'cobv' } }
        this.pix.set(id, c)
        if (this.cair) {
          this.cair = null
          throw new Error('ETIMEDOUT')
        }
        return resposta(201, c)
      }
      const c = this.pix.get(id)
      if (!c) return resposta(404, { nome: 'cobranca_nao_encontrada', mensagem: 'Nenhuma cobrança encontrada para o txid informado' })
      if (p.metodo === 'PATCH') Object.assign(c, z.object({ status: z.literal('REMOVIDA_PELO_USUARIO_RECEBEDOR') }).strict().parse(corpoDe(p)))
      return resposta(200, c)
    }
    if (p.metodo === 'POST' && u.pathname === '/v1/charge/one-step') {
      const v = this.Boleto.parse(corpoDe(p))
      const id = ++this.n
      this.boletos.set(id, { ...v, status: 'waiting' })
      if (this.cair) {
        this.cair = null
        throw new Error('ETIMEDOUT')
      }
      return resposta(200, { code: 200, data: { barcode: '36490.00019 00001.234567', pix: { qrcode: `000201efi${id}`, qrcode_image: 'data:' }, link: `https://visualizacao/${id}`, billet_link: `https://boleto/${id}`, pdf: { charge: 'https://pdf' }, expire_at: v.payment.banking_billet.expire_at, charge_id: id, status: 'waiting', total: v.items[0]!.value, payment: 'banking_billet' } })
    }
    const canc = /^\/v1\/charge\/(\d+)\/cancel$/.exec(u.pathname)
    if (canc) {
      this.boletos.get(Number(canc[1]))!.status = 'canceled'
      return resposta(200, { code: 200 })
    }
    const not = /^\/v1\/notification\/(.+)$/.exec(u.pathname)
    if (not && this.notificacoes.has(not[1]!)) return resposta(200, { code: 200, data: this.notificacoes.get(not[1]!) })
    return resposta(404, { code: 3500034, error: 'not_found' })
  }
}

export class InterSimulado {
  cobrancas = new Map<string, Record<string, unknown>>()
  /** O cliente pagou de verdade. */
  pagar(id: string, valor: string, quando: string) {
    Object.assign(this.cobrancas.get(id)!.cobranca as object, { situacao: 'RECEBIDO', valorTotalRecebido: valor, dataSituacao: quando, origemRecebimento: 'BOLETO' })
  }
  http: Http = async (p) => {
    const u = new URL(p.url)
    if (!p.autenticacao.some((a) => a.forma === 'mtls' && a.emissor === 'fornecedor') || !p.autenticacao.some((a) => a.forma === 'oauth2_cliente' && a.pedido_do_token === 'formulario')) return resposta(401, { error: 'invalid_client' })
    if (p.metodo === 'POST' && u.pathname === '/cobranca/v3/cobrancas') {
      const v = z.object({ seuNumero: z.string().max(15), valorNominal: z.number(), dataVencimento: DataIso, numDiasAgenda: z.number(), pagador: z.looseObject({ cpfCnpj: z.string(), tipoPessoa: z.enum(['FISICA', 'JURIDICA']), nome: z.string() }), multa: z.looseObject({}).optional(), mora: z.looseObject({}).optional() }).strict().parse(corpoDe(p))
      const id = `sol-${this.cobrancas.size + 1}`
      this.cobrancas.set(id, { cobranca: { codigoSolicitacao: id, seuNumero: v.seuNumero, situacao: 'A_RECEBER' }, boleto: { nossoNumero: '123', linhaDigitavel: '07790.00116' }, pix: { pixCopiaECola: `000201inter${id}` } })
      return resposta(200, { codigoSolicitacao: id })
    }
    const m = /^\/cobranca\/v3\/cobrancas\/([\w-]+)(\/cancelar)?$/.exec(u.pathname)
    const c = m && this.cobrancas.get(m[1]!)
    if (!c) return resposta(404, {})
    if (m![2]) (c.cobranca as Record<string, unknown>).situacao = 'CANCELADO'
    return resposta(200, m![2] ? {} : c)
  }
}
