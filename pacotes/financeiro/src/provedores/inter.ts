import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ErroConector, type ContextoConector } from '@heild/conectores'
import { deReais, paraReais } from '../dinheiro.ts'
import { conectorDeCobranca, depoisDeCriar, exigir, pedir, type AvisoPagamento, type Provedor } from './comum.ts'

/**
 * Banco do escritório: Banco Inter, API Cobrança v3 (boleto com Pix).
 *
 * NÃO CONFERIDO NA FONTE. A referência em developers.inter.co é montada no navegador e não pôde ser
 * lida em 22/12/2026. Hosts, caminhos, nomes de campo, situações e o limite de `seuNumero` abaixo
 * são o que se conhece da API, sem confirmação. `conferido: false` impede ativar a conexão em
 * produção até alguém comparar com a documentação e rodar o ensaio (BE-E7B.md, roteiro do Inter).
 */
const raiz = (x: ContextoConector) => (x.ambiente === 'producao' ? 'https://cdpj.partners.bancointer.com.br' : 'https://cdpj-sandbox.partners.uatinter.co')
const auth = (x: ContextoConector) => [{ forma: 'mtls' as const }, { forma: 'oauth2_cliente' as const, url_token: `${raiz(x)}/oauth/v2/token`, escopo: 'boleto-cobranca.read boleto-cobranca.write' }]
const Configuracao = z.object({ conta_corrente: z.string().regex(/^\d{1,20}$/).optional() }).strict()
const cabecalhos = (x: ContextoConector): Record<string, string> => {
  const c = Configuracao.parse(x.configuracao).conta_corrente
  return c ? { 'x-conta-corrente': c } : {}
}
/** `seuNumero` curto: os 15 primeiros caracteres da chave (60 bits do hash). */
const seuNumero = (chave: string) => chave.slice(0, 15)

const Detalhe = z.looseObject({
  cobranca: z.looseObject({ codigoSolicitacao: z.string(), seuNumero: z.string(), situacao: z.string() }),
  boleto: z.looseObject({ nossoNumero: z.string().nullish(), linhaDigitavel: z.string().nullish() }).nullish(),
  pix: z.looseObject({ pixCopiaECola: z.string().nullish() }).nullish(),
})
const titulo = (d: z.output<typeof Detalhe>) => ({ id_externo: d.cobranca.codigoSolicitacao, nosso_numero: d.boleto?.nossoNumero ?? null, linha_digitavel: d.boleto?.linhaDigitavel ?? null, pix_copia_cola: d.pix?.pixCopiaECola ?? null, url: null })
const obter = async (id: string, x: ContextoConector) => pedir(x, Detalhe, { metodo: 'GET', url: `${raiz(x)}/cobranca/v3/cobrancas/${encodeURIComponent(id)}`, cabecalhos: cabecalhos(x), autenticacao: auth(x) })

const Aviso = z.looseObject({ codigoSolicitacao: z.string().min(1).max(80), seuNumero: z.string().nullish(), situacao: z.string().max(40), dataHoraSituacao: z.string().nullish(), valorTotalRecebido: z.union([z.string(), z.number()]).nullish(), origemRecebimento: z.string().nullish() })

export const inter: Provedor = {
  conferido: false,
  cabecalho_segredo: null,
  conector: conectorDeCobranca({
    id: 'cobranca_inter', nome: 'Banco Inter', versao_api: 'Cobrança v3 (não conferida)', hosts: ['cdpj.partners.bancointer.com.br'], hosts_teste: ['cdpj-sandbox.partners.uatinter.co'], credenciais: ['oauth'], modo_teste: 'sandbox', configuracao: Configuracao,
    emitir: async (e, x) => {
      const pj = e.pagador.documento.length === 14
      const r = exigir(await pedir(x, z.looseObject({ codigoSolicitacao: z.string() }), {
        metodo: 'POST', url: `${raiz(x)}/cobranca/v3/cobrancas`, cabecalhos: cabecalhos(x), autenticacao: auth(x),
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
      await pedir(x, z.looseObject({}), { metodo: 'POST', url: `${raiz(x)}/cobranca/v3/cobrancas/${encodeURIComponent(e.id_externo)}/cancelar`, cabecalhos: cabecalhos(x), json: { motivoCancelamento: 'Cancelada pelo escritório' }, autenticacao: auth(x) })
    },
  }),
  receber: (texto) => {
    const o = JSON.parse(texto) as unknown
    return (Array.isArray(o) ? o : [o]).map((i) => {
      const v = Aviso.parse(i)
      return { id: createHash('sha256').update(`${v.codigoSolicitacao}|${v.situacao}|${v.dataHoraSituacao ?? ''}`).digest('hex'), tipo: v.situacao, corpo: v }
    })
  },
  interpretar: async (corpo) => {
    const v = Aviso.parse(corpo)
    const pago = v.situacao === 'RECEBIDO' || v.situacao === 'MARCADO_RECEBIDO'
    const tipo: AvisoPagamento['tipo'] = pago ? 'pago' : 'ignorado'
    return [{ tipo, id_pagamento: `inter:${v.codigoSolicitacao}`, chave: null, id_externo: v.codigoSolicitacao, valor_centavos: deReais(v.valorTotalRecebido ?? 0), tarifa_centavos: 0, pago_em: (v.dataHoraSituacao ?? '').slice(0, 10), meio: v.origemRecebimento === 'PIX' ? 'Pix' : 'Boleto', pagador: { nome: null, documento: null }, detalhe: v.situacao }]
  },
}
