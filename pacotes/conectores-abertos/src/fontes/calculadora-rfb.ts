import { createHash } from 'node:crypto'
import { z } from 'zod'
import { jsonComNumerosEmTexto } from '../nucleo/decimal.ts'
import { DIA, HORA, type Fonte, type Obtido } from '../nucleo/fonte.ts'

/**
 * Calculadora de Tributos da Receita (CBS, IBS e IS), API pública do piloto. O endereço é
 * configurável para apontar à versão offline em contêiner, a preferida do catálogo. Toda
 * resposta guarda a versão do aplicativo e da base, que mudam sem aviso.
 */
export const Versao = z.object({ versaoApp: z.string(), versaoDb: z.string(), dataVersaoDb: z.string().optional(), ambiente: z.string().optional() })
export type Versao = z.infer<typeof Versao>

export function versao(fonte: Fonte, base: string): Promise<Obtido<Versao>> {
  return fonte.obter({ chave: `versao:${base}`, pedido: { url: `${base}/calculadora/dados-abertos/versao` }, esquema: Versao, validadeMs: () => 3 * HORA })
}

/** Número decimal que vai cru para o JSON do pedido (sem passar por ponto flutuante). */
export const cru = (decimal: string) => `#decimal:${decimal}`
export const serializar = (corpo: unknown) => JSON.stringify(corpo).replace(/"#decimal:(-?\d+(?:\.\d+)?)"/g, '$1')

export const Resultado = z.looseObject({ objetos: z.array(z.looseObject({})).optional(), total: z.looseObject({}).optional() })
export type Resultado = z.infer<typeof Resultado>

export function regimeGeral(fonte: Fonte, base: string, corpo: unknown, v: Versao): Promise<Obtido<Resultado>> {
  const texto = serializar(corpo)
  return fonte.obter({
    chave: `regime-geral:${v.versaoDb}:${createHash('sha256').update(texto).digest('hex')}`,
    pedido: { url: `${base}/calculadora/regime-geral`, metodo: 'POST', corpo: texto, cabecalhos: { 'content-type': 'application/json' } },
    interpretar: jsonComNumerosEmTexto,
    esquema: Resultado,
    validadeMs: () => DIA,
  })
}
