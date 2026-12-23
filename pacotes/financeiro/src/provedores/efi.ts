import { z } from 'zod'
import { ErroConector, type ContextoConector } from '@heild/conectores'
import { deReais, diaLocal } from '../dinheiro.ts'
import { conectorDeCobranca, exigir, naoConfirmado, nosDoisAmbientes, pedir, type AvisoPagamento, type Provedor } from './comum.ts'

/**
 * Efí (dev.efipay.com.br, conferida em 22/12/2026), duas APIs:
 *  - boleto com Pix junto: API Cobranças, `POST /v1/charge/one-step`, valores em centavos;
 *  - Pix com vencimento: API Pix, `PUT /v2/cobv/:txid`, com mTLS; o `txid` é a nossa chave, e o
 *    PUT com o mesmo txid não cria outra cobrança.
 *
 * O que a documentação lida não esclarece (fica no roteiro do ensaio, BE-E7B.md): se a lista
 * `GET /v1/charges` filtra por `custom_id` com qual `charge_type`. Por isso o boleto que cair no meio
 * da emissão não é repetido: para em dúvida e uma pessoa decide.
 */
const COB = { producao: 'https://cobrancas.api.efipay.com.br', teste: 'https://cobrancas-h.api.efipay.com.br' }
const PIX = { producao: 'https://pix.api.efipay.com.br', teste: 'https://pix-h.api.efipay.com.br' }
const cob = (x: ContextoConector) => COB[x.ambiente]
const pix = (x: ContextoConector) => PIX[x.ambiente]
const pedidosCob = (...p: Parameters<typeof nosDoisAmbientes>[2]) => nosDoisAmbientes(Object.values(COB), (r) => [{ forma: 'oauth2_cliente', url_token: `${r}/v1/authorize` }], p)
// A API Pix exige também o certificado que a Efí emite para a conta (mTLS), e o cofre só apresenta
// certificado ICP-Brasil (A1): enquanto não guardar o da Efí, o Pix não passa lá. Está em `a_confirmar`.
const pedidosPix = (...p: Parameters<typeof nosDoisAmbientes>[2]) => nosDoisAmbientes(Object.values(PIX), (r) => [{ forma: 'oauth2_cliente', url_token: `${r}/oauth/token` }], p)

const Configuracao = z
  .object({
    chave_pix: z.string().min(3).max(140).optional(),
    url_notificacao: z.string().url().max(500).optional(),
    /** A documentação mostra `/notification/:token` no texto e `/v1/notification/:token` no título: o ensaio confirma. */
    caminho_notificacao: z.enum(['/v1/notification', '/notification']).optional(),
    dias_apos_vencimento: z.number().int().min(0).max(120).optional(),
  })
  .strict()

const Charge = z.looseObject({
  data: z.looseObject({ charge_id: z.number().int(), status: z.string(), barcode: z.string().nullish(), pix: z.looseObject({ qrcode: z.string() }).nullish(), billet_link: z.string().nullish(), link: z.string().nullish() }),
})
const Cobv = z.looseObject({ txid: z.string(), status: z.string(), pixCopiaECola: z.string().nullish(), loc: z.looseObject({ location: z.string() }).nullish() })
const tituloPix = (c: z.output<typeof Cobv>) => ({ id_externo: c.txid, nosso_numero: null, linha_digitavel: null, pix_copia_cola: c.pixCopiaECola ?? null, url: c.loc ? `https://${c.loc.location}` : null })
const doisDecimais = (v: number) => v.toFixed(2)

const Notificacao = z.looseObject({
  data: z.array(z.looseObject({
    id: z.number().int(), type: z.string(), custom_id: z.string().nullish(), status: z.looseObject({ current: z.string(), previous: z.string().nullish() }),
    identifiers: z.looseObject({ charge_id: z.number().int().optional() }), created_at: z.string(), received_by_bank_at: z.string().nullish(), value: z.number().int().nullish(),
  })),
})
const PixRecebido = z.looseObject({
  endToEndId: z.string().min(5).max(80), txid: z.string().nullish(), valor: z.string(), horario: z.string(),
  gnExtras: z.looseObject({ tarifa: z.string().nullish(), pagador: z.looseObject({ nome: z.string().nullish(), cpf: z.string().nullish(), cnpj: z.string().nullish() }).nullish() }).nullish(),
  devolucoes: z.array(z.looseObject({ id: z.string(), valor: z.string(), status: z.string() })).nullish(),
})

export const efi: Provedor = {
  // A Efí não assina o aviso: a prova é o mTLS (na borda) e o endereço secreto.
  cabecalho_segredo: null,
  conector: conectorDeCobranca({
    id: 'cobranca_efi', nome: 'Efí', versao_api: 'Cobranças v1, Pix v2', hosts: ['cobrancas.api.efipay.com.br', 'pix.api.efipay.com.br'], hosts_teste: ['cobrancas-h.api.efipay.com.br', 'pix-h.api.efipay.com.br'],
    credenciais: ['oauth'], modo_teste: 'sandbox', configuracao: Configuracao,
    // O roteiro do ensaio está em BE-E7B.md. Até lá, só em teste.
    a_confirmar: 'falta conferir na homologação o caminho e os valores da consulta do aviso de boleto, o formato de erro da API Cobranças e o CNPJ do devedor no Pix, e o cofre ainda não guarda o certificado que a Efí emite para a API Pix',
    pedidos: {
      emitir: [...pedidosPix(['PUT', '/v2/cobv/{txid}']), ...pedidosCob(['POST', '/v1/charge/one-step'])],
      procurar: pedidosPix(['GET', '/v2/cobv/{txid}']),
      cancelar: [...pedidosPix(['PATCH', '/v2/cobv/{txid}']), ...pedidosCob(['PUT', '/v1/charge/{id}/cancel'])],
      avisar: [...pedidosPix(['GET', '/v2/pix/{id}']), ...pedidosCob(['GET', '/v1/notification/{token}'], ['GET', '/notification/{token}'])],
    },
    emitir: async (e, x) => {
      const cfg = Configuracao.parse(x.configuracao)
      const pj = e.pagador.documento.length === 14
      if (e.meio === 'pix') {
        if (!cfg.chave_pix) throw new ErroConector('RECUSADO', 'Falta a chave Pix na configuração da conexão da Efí.')
        const c = await pedir(x, Cobv, {
          metodo: 'PUT', url: `${pix(x)}/v2/cobv/${e.chave}`,
          json: {
            calendario: { dataDeVencimento: e.vencimento, validadeAposVencimento: cfg.dias_apos_vencimento ?? 60 },
            devedor: { [pj ? 'cnpj' : 'cpf']: e.pagador.documento, nome: e.pagador.nome },
            // Modalidades do padrão Pix: multa 2 = percentual; juros 3 = percentual ao mês, dias corridos.
            valor: { original: doisDecimais(e.valor_centavos / 100), ...(e.multa_pct ? { multa: { modalidade: 2, valorPerc: doisDecimais(e.multa_pct) } } : {}), ...(e.juros_mes_pct ? { juros: { modalidade: 3, valorPerc: doisDecimais(e.juros_mes_pct) } } : {}) },
            chave: cfg.chave_pix, solicitacaoPagador: e.descricao.slice(0, 140),
          },
        })
        return tituloPix(exigir(c, 'a cobrança Pix'))
      }
      const r = await pedir(x, Charge, {
        metodo: 'POST', url: `${cob(x)}/v1/charge/one-step`,
        json: {
          items: [{ name: e.descricao.slice(0, 255), value: e.valor_centavos, amount: 1 }],
          metadata: { custom_id: e.chave, ...(cfg.url_notificacao ? { notification_url: cfg.url_notificacao } : {}) },
          payment: {
            banking_billet: {
              customer: pj ? { juridical_person: { corporate_name: e.pagador.nome, cnpj: e.pagador.documento } } : { name: e.pagador.nome, cpf: e.pagador.documento },
              expire_at: e.vencimento,
              // Percentual vezes 100 (2% = 200).
              configurations: { days_to_write_off: cfg.dias_apos_vencimento ?? 60, fine: Math.round(e.multa_pct * 100), interest: { value: Math.round(e.juros_mes_pct * 100), type: 'monthly' } },
            },
          },
        },
      })
      const d = exigir(r, 'a cobrança').data
      return { id_externo: String(d.charge_id), nosso_numero: null, linha_digitavel: d.barcode ?? null, pix_copia_cola: d.pix?.qrcode ?? null, url: d.billet_link ?? d.link ?? null }
    },
    procurar: async (chave, e, x) => {
      if (e.meio === 'boleto') throw new ErroConector('RECUSADO', 'A Efí não confirma por referência se o boleto saiu: confira no painel e resolva a emissão.', { codigo_externo: 'SEM_CONSULTA' })
      const c = await pedir(x, Cobv, { metodo: 'GET', url: `${pix(x)}/v2/cobv/${chave}` })
      return c ? tituloPix(c) : null
    },
    cancelar: async (e, x) => {
      if (e.meio === 'pix') await pedir(x, Cobv, { metodo: 'PATCH', url: `${pix(x)}/v2/cobv/${encodeURIComponent(e.id_externo)}`, json: { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' } })
      else await pedir(x, z.looseObject({ code: z.number() }), { metodo: 'PUT', url: `${cob(x)}/v1/charge/${encodeURIComponent(e.id_externo)}/cancel` })
    },
    avisar: async (e, x) => {
      if (e.pix) return pedir(x, PixRecebido, { metodo: 'GET', url: `${pix(x)}/v2/pix/${encodeURIComponent(e.pix)}` })
      if (!e.token) throw new ErroConector('ENTRADA_INVALIDA', 'A Efí confere por token ou por Pix.')
      const caminho = Configuracao.parse(x.configuracao).caminho_notificacao ?? '/v1/notification'
      return exigir(await pedir(x, Notificacao, { metodo: 'GET', url: `${cob(x)}${caminho}/${encodeURIComponent(e.token)}` }), 'a notificação')
    },
  }),
  receber: (texto) => {
    if (texto.trimStart().startsWith('{')) {
      const o = JSON.parse(texto) as { pix?: unknown; notification?: unknown }
      if (Array.isArray(o.pix)) {
        return o.pix.map((p) => {
          const v = PixRecebido.parse(p)
          // Cada devolução é um fato novo sobre o mesmo Pix.
          const devolvido = (v.devolucoes ?? []).map((d) => `${d.id}:${d.status}`).join(',')
          return { id: `pix:${v.endToEndId}${devolvido ? `:${devolvido}` : ''}`, tipo: devolvido ? 'pix.devolucao' : 'pix.recebido', corpo: { pix: v } }
        })
      }
      if (typeof o.notification === 'string') return [{ id: `aviso:${o.notification}`, tipo: 'cobranca.notificacao', corpo: { notification: o.notification } }]
      // Chamada de teste do cadastro do webhook: nada a guardar.
      return []
    }
    const token = new URLSearchParams(texto).get('notification')
    return token ? [{ id: `aviso:${token}`, tipo: 'cobranca.notificacao', corpo: { notification: token } }] : []
  },
  interpretar: async (corpo, perguntar) => {
    const c = corpo as { pix?: unknown; notification?: string }
    if (c.pix) {
      // A Efí não assina o aviso: valem o valor, o dia e as devoluções que ela responder agora.
      const dito = await perguntar({ pix: PixRecebido.parse(c.pix).endToEndId })
      if (!dito) throw naoConfirmado()
      const p = PixRecebido.parse(dito)
      const ids = { id_pagamento: `efi:${p.endToEndId}`, id_fonte: p.txid ?? null, e2e_id: p.endToEndId }
      const base = { chave: p.txid ?? null, id_externo: p.txid ?? null, valor_centavos: deReais(p.valor), tarifa_centavos: deReais(p.gnExtras?.tarifa ?? 0), pago_em: diaLocal(p.horario), meio: 'Pix', pagador: { nome: p.gnExtras?.pagador?.nome ?? null, documento: p.gnExtras?.pagador?.cnpj ?? p.gnExtras?.pagador?.cpf ?? null } }
      const r: AvisoPagamento[] = [{ ...base, ...ids, tipo: 'pago', detalhe: 'pix' }]
      const devolvido = (p.devolucoes ?? []).filter((d) => d.status === 'DEVOLVIDO').reduce((s, d) => s + deReais(d.valor), 0)
      if (devolvido > 0) r.push({ ...base, valor_centavos: devolvido, ...ids, tipo: 'estornado', detalhe: 'devolução' })
      return r
    }
    const n = Notificacao.parse(await perguntar({ token: c.notification }))
    // O histórico vem inteiro a cada aviso, na ordem dos ids.
    return n.data.sort((a, b) => a.id - b.id).filter((i) => i.identifiers.charge_id).map((i) => {
      const s = i.status.current
      const tipo: AvisoPagamento['tipo'] = s === 'paid' && i.value ? 'pago' : s === 'refunded' ? 'estornado' : 'ignorado'
      return { tipo, id_pagamento: `efi:${i.identifiers.charge_id}`, id_fonte: String(i.identifiers.charge_id), e2e_id: null, chave: i.custom_id ?? null, id_externo: String(i.identifiers.charge_id), valor_centavos: i.value ?? 0, tarifa_centavos: 0, pago_em: diaLocal(i.received_by_bank_at ?? i.created_at), meio: 'Boleto', pagador: { nome: null, documento: null }, detalhe: s }
    })
  },
}
