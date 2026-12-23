import { z } from 'zod'
import { ErroFonte } from '../nucleo/erro.ts'
import { DIA, type Fonte, type Obtido } from '../nucleo/fonte.ts'

/**
 * Dados abertos do Senado: identificação, ementa e apelidos de norma federal. Não é o texto da
 * lei nem o motor legal (o M1 é da frente de IA); é a fonte que o catálogo marca como livre.
 */
export const Norma = z.object({ tipo: z.string(), numero: z.string(), ano: z.string(), nome: z.string(), urn: z.string(), ementa: z.string(), apelidos: z.array(z.string()), data_assinatura: z.string().nullable() })
export type Norma = z.infer<typeof Norma>

const Documento = z.object({ tipo: z.string(), numero: z.string(), norma: z.string(), normaNome: z.string(), ementa: z.string().optional(), apelido: z.string().optional(), dataassinatura: z.string().optional(), anoassinatura: z.string() })
const Lista = z.object({ ListaDocumento: z.object({ documentos: z.object({ documento: z.union([Documento, z.array(Documento)]) }).nullish() }) })

export function normas(fonte: Fonte, tipo: string, numero: number, ano: number): Promise<Obtido<Norma[]>> {
  return fonte.obter({
    chave: `norma:${tipo}:${numero}:${ano}`,
    pedido: { url: `https://legis.senado.leg.br/dadosabertos/legislacao/lista?tipo=${tipo}&ano=${ano}&numero=${numero}` },
    interpretar: (corpo) => {
      const d = Lista.parse(JSON.parse(corpo)).ListaDocumento.documentos?.documento
      if (!d) throw new ErroFonte('NAO_ENCONTRADO', 'Não achei essa norma no Senado.', fonte.nome)
      return (Array.isArray(d) ? d : [d]).map((x) => ({
        tipo: x.tipo,
        numero: x.numero,
        ano: x.anoassinatura,
        nome: x.normaNome,
        urn: x.norma,
        ementa: x.ementa ?? '',
        apelidos: (x.apelido ?? '').split(' , ').map((a) => a.trim()).filter((a) => a && a !== x.norma),
        data_assinatura: x.dataassinatura ?? null,
      }))
    },
    esquema: z.array(Norma),
    validadeMs: () => 7 * DIA,
  })
}
