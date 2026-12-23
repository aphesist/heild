import { z } from 'zod'
import { ErroFonte } from '../nucleo/erro.ts'
import { DIA, type Fonte, type Obtido } from '../nucleo/fonte.ts'

/** CEP: BrasilAPI e, se ela cair, ViaCEP. Os dois gratuitos e sem cadastro. */
export const Endereco = z.object({
  cep: z.string().regex(/^\d{8}$/),
  uf: z.string().length(2),
  municipio: z.string(),
  bairro: z.string(),
  logradouro: z.string(),
  codigo_ibge: z.string().nullable(),
})
export type Endereco = z.infer<typeof Endereco>

const Brasilapi = z.object({ cep: z.string(), state: z.string(), city: z.string(), neighborhood: z.string().nullish(), street: z.string().nullish(), ibge: z.object({ city: z.string().nullish() }).nullish() })
const Viacep = z.object({ cep: z.string().optional(), uf: z.string().optional(), localidade: z.string().optional(), bairro: z.string().optional(), logradouro: z.string().optional(), ibge: z.string().optional(), erro: z.union([z.boolean(), z.string()]).optional() })

export async function cep(principal: Fonte, reserva: Fonte, numero: string): Promise<Obtido<Endereco>> {
  const validadeMs = () => 30 * DIA
  try {
    return await principal.obter({
      chave: `cep:${numero}`,
      pedido: { url: `https://brasilapi.com.br/api/cep/v2/${numero}` },
      interpretar: (corpo) => {
        const e = Brasilapi.parse(JSON.parse(corpo))
        return { cep: e.cep.replace(/\D/g, ''), uf: e.state, municipio: e.city, bairro: e.neighborhood ?? '', logradouro: e.street ?? '', codigo_ibge: e.ibge?.city ?? null }
      },
      esquema: Endereco,
      validadeMs,
    })
  } catch (falha) {
    if (!(falha instanceof ErroFonte) || falha.codigo === 'RECUSADO') throw falha
    try {
      return await reserva.obter({
        chave: `cep:${numero}`,
        pedido: { url: `https://viacep.com.br/ws/${numero}/json/` },
        interpretar: (corpo) => {
          const e = Viacep.parse(JSON.parse(corpo))
          if (e.erro) throw new ErroFonte('NAO_ENCONTRADO', 'CEP não encontrado.', reserva.nome)
          return { cep: (e.cep ?? '').replace(/\D/g, ''), uf: e.uf, municipio: e.localidade, bairro: e.bairro ?? '', logradouro: e.logradouro ?? '', codigo_ibge: e.ibge || null }
        },
        esquema: Endereco,
        validadeMs,
      })
    } catch (segunda) {
      // Se a principal só disse que não tem, a resposta é essa, mesmo com a reserva fora.
      throw falha.codigo === 'NAO_ENCONTRADO' ? new ErroFonte('NAO_ENCONTRADO', 'CEP não encontrado.', principal.nome) : segunda
    }
  }
}
