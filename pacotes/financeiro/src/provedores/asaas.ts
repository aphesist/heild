import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ErroConector, type ContextoConector } from '@heild/conectores'
import { deReais, paraReais } from '../dinheiro.ts'
import { conectorDeCobranca, depoisDeCriar, exigir, nosDoisAmbientes, pedir, type AvisoPagamento, type Provedor, type Titulo } from './comum.ts'

/**
 * Asaas, API v3 (docs.asaas.com, conferida em 22/12/2026): `access_token` no cabeçalho, valor em
 * reais com casas decimais, `externalReference` com a nossa chave e filtro exato por ela na lista
 * (é o que torna a emissão segura de repetir: a API não tem cabeçalho de idempotência documentado).
 */
const RAIZES = { producao: 'https://api.asaas.com/v3', teste: 'https://api-sandbox.asaas.com/v3' }
const raiz = (x: ContextoConector) => RAIZES[x.ambiente]
const pedidos = (...p: Parameters<typeof nosDoisAmbientes>[2]) => nosDoisAmbientes(Object.values(RAIZES), () => [{ forma: 'cabecalho', nome: 'access_token', campo: 'token' }], p)
/** Ler a linha digitável e o Pix de uma cobrança que já existe. */
const COMPLETAR: Parameters<typeof nosDoisAmbientes>[2] = [['GET', '/payments/{id}/identificationField'], ['GET', '/payments/{id}/pixQrCode']]

const Cobranca = z.looseObject({ id: z.string(), status: z.string(), deleted: z.boolean().optional(), invoiceUrl: z.string().nullish(), bankSlipUrl: z.string().nullish(), nossoNumero: z.string().nullish() })
const Lista = <T extends z.ZodType>(t: T) => z.looseObject({ data: z.array(t), hasMore: z.boolean().optional() })
const Linha = z.looseObject({ identificationField: z.string(), nossoNumero: z.string().nullish() })
const Qr = z.looseObject({ payload: z.string() })

async function completar(c: z.output<typeof Cobranca>, meio: string, x: ContextoConector): Promise<Titulo> {
  const linha = meio === 'boleto' ? await pedir(x, Linha, { metodo: 'GET', url: `${raiz(x)}/payments/${c.id}/identificationField` }) : null
  // Boleto só tem Pix junto quando a conta tem chave cadastrada: a falta dele não derruba a emissão.
  const qr = await pedir(x, Qr, { metodo: 'GET', url: `${raiz(x)}/payments/${c.id}/pixQrCode` }).catch((e: unknown) => {
    if (meio === 'boleto' && e instanceof ErroConector && e.codigo === 'RECUSADO') return null
    throw e
  })
  return { id_externo: c.id, nosso_numero: linha?.nossoNumero ?? c.nossoNumero ?? null, linha_digitavel: linha?.identificationField ?? null, pix_copia_cola: qr?.payload ?? null, url: c.bankSlipUrl ?? c.invoiceUrl ?? null }
}

const Evento = z.looseObject({
  id: z.string().min(1).max(300),
  event: z.string().min(1).max(80),
  payment: z.looseObject({
    id: z.string(), value: z.number(), netValue: z.number().nullish(), externalReference: z.string().nullish(), billingType: z.string().nullish(), status: z.string().nullish(),
    paymentDate: z.string().nullish(), clientPaymentDate: z.string().nullish(), confirmedDate: z.string().nullish(),
  }).optional(),
  dateCreated: z.string().optional(),
})
const PAGO = new Set(['PAYMENT_RECEIVED'])
const ESTORNO = new Set(['PAYMENT_REFUNDED'])
/** Desmarcar o recebimento em dinheiro "não movimenta dinheiro e não realiza estorno": a cobrança volta a ficar em aberto, com o mesmo id. */
const DESFEITO = new Set(['PAYMENT_RECEIVED_IN_CASH_UNDONE'])

/** Dinheiro que volta em parte, contestação ou cobrança apagada no painel: uma pessoa olha. */
const CONFERIR = new Set(['PAYMENT_PARTIALLY_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE', 'PAYMENT_DELETED'])

export const asaas: Provedor = {
  cabecalho_segredo: 'asaas-access-token',
  conector: conectorDeCobranca({
    id: 'cobranca_asaas', nome: 'Asaas', versao_api: 'v3', hosts: ['api.asaas.com'], hosts_teste: ['api-sandbox.asaas.com'], credenciais: ['token_api'], modo_teste: 'sandbox',
    configuracao: z.object({}).strict(), a_confirmar: null,
    pedidos: {
      emitir: pedidos(['GET', '/customers', ['cpfCnpj', 'limit']], ['POST', '/customers'], ['POST', '/payments'], ...COMPLETAR),
      procurar: pedidos(['GET', '/payments', ['externalReference', 'limit']], ...COMPLETAR),
      cancelar: pedidos(['DELETE', '/payments/{id}']),
    },
    // 25.000 pedidos por conta a cada 12 h (documentação de limites).
    ritmo: [{ escopo: 'conexao', maximo: 1000, janela_segundos: 3600 }],
    emitir: async (e, x) => {
      const Cliente = z.looseObject({ id: z.string(), deleted: z.boolean().optional() })
      const achados = await pedir(x, Lista(Cliente), { metodo: 'GET', url: `${raiz(x)}/customers?cpfCnpj=${e.pagador.documento}&limit=10` })
      const cliente = achados?.data.find((c) => !c.deleted)
        // O escritório fala com o cliente pelos canais dele: o Asaas não manda aviso próprio.
        ?? exigir(await pedir(x, Cliente, { metodo: 'POST', url: `${raiz(x)}/customers`, json: { name: e.pagador.nome, cpfCnpj: e.pagador.documento, notificationDisabled: true } }), 'o cadastro do cliente')
      const c = exigir(await pedir(x, Cobranca, {
        metodo: 'POST', url: `${raiz(x)}/payments`,
        json: { customer: cliente.id, billingType: e.meio === 'pix' ? 'PIX' : 'BOLETO', value: paraReais(e.valor_centavos), dueDate: e.vencimento, description: e.descricao, externalReference: e.chave, interest: { value: e.juros_mes_pct }, fine: { value: e.multa_pct, type: 'PERCENTAGE' } },
      }), 'a cobrança')
      return depoisDeCriar(completar(c, e.meio, x))
    },
    procurar: async (chave, e, x) => {
      const l = await pedir(x, Lista(Cobranca), { metodo: 'GET', url: `${raiz(x)}/payments?externalReference=${chave}&limit=10` })
      const c = l?.data.find((p) => !p.deleted)
      return c ? completar(c, e.meio, x) : null
    },
    cancelar: async (e, x) => {
      // 404: já não existe lá. É o estado que se queria.
      await pedir(x, z.looseObject({ deleted: z.boolean() }), { metodo: 'DELETE', url: `${raiz(x)}/payments/${encodeURIComponent(e.id_externo)}` })
    },
  }),
  receber: (texto) => {
    const v = Evento.parse(JSON.parse(texto))
    return [{ id: v.id, tipo: v.event, corpo: v }]
  },
  interpretar: async (corpo) => {
    const v = Evento.parse(corpo)
    const p = v.payment
    // PAYMENT_CONFIRMED não baixa: no Pix pode ficar bloqueado por até 72 h. Vale o PAYMENT_RECEIVED.
    const tipo: AvisoPagamento['tipo'] = !p ? 'ignorado' : PAGO.has(v.event) ? 'pago' : ESTORNO.has(v.event) ? 'estornado' : DESFEITO.has(v.event) ? 'desfeito' : CONFERIR.has(v.event) ? 'conferir' : v.event === 'PAYMENT_CREATED' ? 'criada' : 'ignorado'
    const valor = deReais(p?.value)
    // Confirmar em dinheiro no painel também manda PAYMENT_RECEIVED, com este `billingType`.
    const em_dinheiro = p?.billingType === 'RECEIVED_IN_CASH' || p?.status === 'RECEIVED_IN_CASH'
    return [{
      tipo, id_pagamento: `asaas:${p?.id ?? createHash('sha256').update(v.id).digest('hex')}`, id_fonte: p?.id ?? null, e2e_id: null, chave: p?.externalReference ?? null, id_externo: p?.id ?? null, valor_centavos: valor,
      tarifa_centavos: !em_dinheiro && p?.netValue != null ? Math.max(0, valor - deReais(p.netValue)) : 0,
      pago_em: (p?.clientPaymentDate ?? p?.paymentDate ?? p?.confirmedDate ?? v.dateCreated ?? '').slice(0, 10), meio: em_dinheiro ? 'Dinheiro' : p?.billingType === 'PIX' ? 'Pix' : 'Boleto', em_dinheiro, quando: v.dateCreated ?? null, pagador: { nome: null, documento: null }, detalhe: v.event,
    }]
  },
}
