import { z } from 'zod'
import { captura, definirConector, ErroConector, type DefinicaoConector, type ItemBruto } from '@heild/conectores'
import { anunciarLote, processarDocumento, type DepositarOriginal } from '../gravar.ts'
import { descomprimir, foraDoFormato } from '../xml.ts'
import { comCertificado, daquiAUmaHora } from './dfe.ts'

const HOST = { producao: 'adn.nfse.gov.br', teste: 'adn.producaorestrita.nfse.gov.br' }
/** O lote cheio do ADN. Menos que isso é o fim da fila por agora. */
const LOTE = 50

const Resposta = z.object({
  StatusProcessamento: z.enum(['DOCUMENTOS_LOCALIZADOS', 'NENHUM_DOCUMENTO_LOCALIZADO', 'REJEICAO']),
  LoteDFe: z.array(z.object({ NSU: z.number().int().positive(), ChaveAcesso: z.string().nullish(), TipoDocumento: z.string().max(60), TipoEvento: z.string().nullish(), ArquivoXml: z.string(), DataHoraGeracao: z.string().nullish() })).nullish(),
  Erros: z.array(z.object({ Codigo: z.string().nullish(), Descricao: z.string().nullish(), Complemento: z.string().nullish() })).nullish(),
})

const segundosDe = (v: string | undefined) => (v && /^\d{1,6}$/.test(v) ? Number(v) : null)

/** NFS-e Nacional pelo Ambiente de Dados Nacional: notas emitidas e recebidas, e os eventos delas, por NSU. */
export const conectorADN = (o: { depositar?: DepositarOriginal } = {}): DefinicaoConector =>
  definirConector({
    id: 'adn_nfse', nome: 'NFS-e Nacional (ADN)', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1.0.0', versao_api_externa: 'ADN Contribuintes, leiaute 1.01', setor: 'notas',
    a_confirmar: 'o formato da API de contribuintes do ADN veio de fonte secundária',
    hosts: [HOST.producao], hosts_teste: [HOST.teste], credenciais_aceitas: ['a1_cliente'], modo_teste: 'producao_restrita', risco_mudanca: 'alto',
    capacidades: {
      'nfse.distribuir': captura({
        nome: 'nfse.distribuir', nivel: 'A', descricao: 'NFS-e do padrão nacional em que o cliente é prestador, tomador ou intermediário', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', cursor_inicial: { nsu: 0 }, frequencia_segundos: 3 * 3600,
        pedidos: [HOST.producao, HOST.teste].map((h) => comCertificado('GET', `https://${h}/contribuintes/DFe/{nsu}`, ['cnpjConsulta', 'lote'])),
        buscar: async (cursor, x) => {
          const nsu = Number.isSafeInteger(cursor.nsu) ? (cursor.nsu as number) : 0
          const r = await x.http({ metodo: 'GET', url: `https://${HOST[x.ambiente]}/contribuintes/DFe/${nsu}?cnpjConsulta=${encodeURIComponent(x.cliente!.documento)}&lote=true`, credencial: true, cabecalhos: { accept: 'application/json' } })
          const codigo_externo = `HTTP ${r.status}`
          if (r.status === 429) {
            const s = segundosDe(r.cabecalhos['retry-after'])
            throw new ErroConector('LIMITE_EXTERNO', 'O portal nacional da NFS-e pediu para esperar.', { codigo_externo, tentar_de_novo_em: s ? new Date(x.agora().getTime() + s * 1000) : daquiAUmaHora(x) })
          }
          if (r.status === 401 || r.status === 403) throw new ErroConector('CREDENCIAL', 'O portal nacional da NFS-e recusou o certificado.', { codigo_externo })
          if (r.status >= 500) throw new ErroConector('INDISPONIVEL', 'O portal nacional da NFS-e está fora do ar.', { codigo_externo })
          // O 400 e o 404 do ADN trazem o mesmo corpo. Um 404 sem ele é endereço que mudou, e não fila vazia.
          let v: z.output<typeof Resposta>
          try {
            v = Resposta.parse(JSON.parse(Buffer.from(r.corpo).toString('utf8')))
          } catch {
            throw foraDoFormato('A resposta do portal nacional da NFS-e')
          }
          if (v.StatusProcessamento === 'REJEICAO') {
            const e = v.Erros?.[0]
            throw new ErroConector('RECUSADO', `O portal nacional da NFS-e recusou: ${(e?.Descricao ?? 'sem motivo').slice(0, 300)}`, { codigo_externo: e?.Codigo ?? codigo_externo })
          }
          const lote = v.LoteDFe ?? []
          const ultimo = lote.reduce((m, d) => Math.max(m, d.NSU), nsu)
          return { itens: lote.map(itemDe), cursor: { nsu: ultimo }, ha_mais: lote.length >= LOTE && ultimo > nsu, ...(lote.length >= LOTE ? {} : { proxima_em: daquiAUmaHora(x) }) }
        },
        processar: (item, f) => processarDocumento(item, f, { origem: 'adn_nfse', depositar: o.depositar }),
        aoConcluirLote: (r, f) => anunciarLote('nfse', r, f),
      }),
    },
  })

function itemDe(d: { NSU: number; TipoDocumento: string; ArquivoXml: string; ChaveAcesso?: string | null }): ItemBruto {
  let conteudo = d.ArquivoXml
  try {
    conteudo = descomprimir(d.ArquivoXml, 'A NFS-e')
  } catch {
    // Entra como veio e para sozinho no processamento, sem segurar o lote.
  }
  return { id_externo: String(d.NSU), tipo: d.TipoDocumento, conteudo, metadados: { chave: d.ChaveAcesso ?? null } }
}
