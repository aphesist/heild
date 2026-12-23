import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ErroConector, type ContextoConector } from '@heild/conectores'
import { deReais, diaLocal, paraReais } from '../dinheiro.ts'
import { conectorDeCobranca, depoisDeCriar, exigir, naoConfirmado, nosDoisAmbientes, pedir, type AvisoPagamento, type Provedor } from './comum.ts'

/**
 * Banco do escritório: Banco Inter, API Cobrança v3 (boleto com Pix).
 *
 * NÃO CONFERIDO NA FONTE. A referência em developers.inter.co é montada no navegador e não pôde ser
 * lida em 22/12/2026. Hosts, caminhos, nomes de campo, situações e o limite de `seuNumero` abaixo
 * são o que se conhece da API, sem confirmação. `a_confirmar` impede ativar a conexão em
 * produção até alguém comparar com a documentação e rodar o ensaio (BE-E7B.md, roteiro do Inter).
 */
const RAIZES = { producao: 'https://cdpj.partners.bancointer.com.br', teste: 'https://cdpj-sandbox.partners.uatinter.co' }
const raiz = (x: ContextoConector) => RAIZES[x.ambiente]
// O Inter exige também o certificado que ELE emite para a conta (mTLS), e o cofre só apresenta certificado
// ICP-Brasil (A1): enquanto não guardar o do banco, nenhum pedido passa no Inter. Está em `a_confirmar`.
const pedidos = (...p: Parameters<typeof nosDoisAmbientes>[2]) => nosDoisAmbientes(Object.values(RAIZES), (r) => [{ forma: 'oauth2_cliente', url_token: `${r}/oauth/v2/token`, escopo: 'boleto-cobranca.read boleto-cobranca.write' }], p)
const Configuracao = z.object({ conta_corrente: z.string().regex(/^\d{1,20}$/).optional() }).strict()
const cabecalhos = (x: ContextoConector): Record<string, string> => {
  const c = Configuracao.parse(x.configuracao).conta_corrente
  return c ? { 'x-conta-corrente': c } : {}
}
/** `seuNumero` curto: os 15 primeiros caracteres da chave (60 bits do hash). */
const seuNumero = (chave: string) => chave.slice(0, 15)

const Detalhe = z.looseObject({
  cobranca: z.looseObject({ codigoSolicitacao: z.string(), seuNumero: z.string(), situacao: z.string(), dataSituacao: z.string().nullish(), valorTotalRecebido: z.union([z.string(), z.number()]).nullish(), origemRecebimento: z.string().nullish() }),
  boleto: z.looseObject({ nossoNumero: z.string().nullish(), linhaDigitavel: z.string().nullish() }).nullish(),
  pix: z.looseObject({ pixCopiaECola: z.string().nullish() }).nullish(),
})
const titulo = (d: z.output<typeof Detalhe>) => ({ id_externo: d.cobranca.codigoSolicitacao, nosso_numero: d.boleto?.nossoNumero ?? null, linha_digitavel: d.boleto?.linhaDigitavel ?? null, pix_copia_cola: d.pix?.pixCopiaECola ?? null, url: null })
const obter = async (id: string, x: ContextoConector) => pedir(x, Detalhe, { metodo: 'GET', url: `${raiz(x)}/cobranca/v3/cobrancas/${encodeURIComponent(id)}`, cabecalhos: cabecalhos(x) })

const PAGO = new Set(['RECEBIDO', 'MARCADO_RECEBIDO'])
const Aviso = z.looseObject({ codigoSolicitacao: z.string().min(1).max(80), seuNumero: z.string().nullish(), situacao: z.string().max(40), dataHoraSituacao: z.string().nullish(), valorTotalRecebido: z.union([z.string(), z.number()]).nullish(), origemRecebimento: z.string().nullish() })

export const inter: Provedor = {
  cabecalho_segredo: null,
  conector: conectorDeCobranca({
    id: 'cobranca_inter', nome: 'Banco Inter', versao_api: 'Cobrança v3 (não conferida)', hosts: ['cdpj.partners.bancointer.com.br'], hosts_teste: ['cdpj-sandbox.partners.uatinter.co'], credenciais: ['oauth'], modo_teste: 'sandbox', configuracao: Configuracao,
    a_confirmar: 'a documentação do Inter não pôde ser lida (endereços, campos e situações), e o cofre ainda não guarda o certificado que o banco emite',
    pedidos: {
      emitir: pedidos(['POST', '/cobranca/v3/cobrancas'], ['GET', '/cobranca/v3/cobrancas/{id}']),
      procurar: [],
      cancelar: pedidos(['POST', '/cobranca/v3/cobrancas/{id}/cancelar']),
      avisar: pedidos(['GET', '/cobranca/v3/cobrancas/{id}']),
    },
    emitir: async (e, x) => {
      const pj = e.pagador.documento.length === 14
      const r = exigir(await pedir(x, z.looseObject({ codigoSolicitacao: z.string() }), {
        metodo: 'POST', url: `${raiz(x)}/cobranca/v3/cobrancas`, cabecalhos: cabecalhos(x),
        json: {
          seuNumero: seuNumero(e.chave), valorNominal: paraReais(e.valor_centavos), dataVencimento: e.vencimento, numDiasAgenda: 60, pagador: { cpfCnpj: e.pagador.documento, tipoPessoa: pj ? 'JURIDICA' : 'FISICA', nome: e.pagador.nome },
          ...(e.multa_pct ? { multa: { codigo: 'PERCENTUAL', taxa: e.multa_pct } } : {}), ...(e.juros_mes_pct ? { mora: { codigo: 'TAXAMENSAL', taxa: e.juros_mes_pct } } : {}),
        },
      }), 'a cobrança')
      const d = await depoisDeCriar(obter(r.codigoSolicitacao, x))
      // A emissão é assíncrona: se ainda não processou, a próxima leitura completa a linha digitável.
      return d ? titulo(d) : { id_externo: r.codigoSolicitacao, nosso_numero: null, linha_digitavel: null, pix_copia_cola: null, url: null }
    },
    // Sem confirmação de que a lista filtra por `seuNumero`, a dúvida fica com a pessoa.
    procurar: async () => {
      throw new ErroConector('RECUSADO', 'O Inter não confirma por referência se a cobrança saiu: confira no internet banking e resolva a emissão.', { codigo_externo: 'SEM_CONSULTA' })
    },
    cancelar: async (e, x) => {
      await pedir(x, z.looseObject({}), { metodo: 'POST', url: `${raiz(x)}/cobranca/v3/cobrancas/${encodeURIComponent(e.id_externo)}/cancelar`, cabecalhos: cabecalhos(x), json: { motivoCancelamento: 'Cancelada pelo escritório' } })
    },
    avisar: async (e, x) => {
      if (!e.cobranca) throw new ErroConector('ENTRADA_INVALIDA', 'O Inter confere pela cobrança.')
      return obter(e.cobranca, x)
    },
  }),
  receber: (texto) => {
    const o = JSON.parse(texto) as unknown
    return (Array.isArray(o) ? o : [o]).map((i) => {
      const v = Aviso.parse(i)
      return { id: createHash('sha256').update(`${v.codigoSolicitacao}|${v.situacao}|${v.dataHoraSituacao ?? ''}`).digest('hex'), tipo: v.situacao, corpo: v }
    })
  },
  interpretar: async (corpo, perguntar) => {
    const v = Aviso.parse(corpo)
    const base = { id_pagamento: `inter:${v.codigoSolicitacao}`, id_fonte: v.codigoSolicitacao, e2e_id: null, chave: null, id_externo: v.codigoSolicitacao, tarifa_centavos: 0, pagador: { nome: null, documento: null }, detalhe: v.situacao }
    if (!PAGO.has(v.situacao)) return [{ ...base, tipo: 'ignorado', valor_centavos: 0, pago_em: '', meio: 'Boleto' }]
    // O Inter não assina o aviso: a situação, o valor e o dia são os da consulta, não os do corpo.
    const dito = await perguntar({ cobranca: v.codigoSolicitacao })
    if (!dito) throw naoConfirmado()
    const c = Detalhe.parse(dito).cobranca
    if (!PAGO.has(c.situacao) || c.codigoSolicitacao !== v.codigoSolicitacao) throw naoConfirmado()
    const r: AvisoPagamento = { ...base, tipo: 'pago', valor_centavos: deReais(c.valorTotalRecebido ?? 0), pago_em: diaLocal(c.dataSituacao ?? v.dataHoraSituacao ?? ''), meio: c.origemRecebimento === 'PIX' ? 'Pix' : 'Boleto' }
    return [r]
  },
}
