import { captura, definirConector, type DefinicaoConector } from '@heild/conectores'
import { anunciarLote, processarDocumento, type DepositarOriginal } from '../gravar.ts'
import { distribuir, type ServicoDistribuicao } from './dfe.ts'

const NS = 'http://www.portalfiscal.inf.br/cte'
const DISTRIBUICAO: ServicoDistribuicao = {
  sigla: 'CT-e', namespace: NS, wsdl: `${NS}/wsdl/CTeDistribuicaoDFe`, operacao: 'cteDistDFeInteresse', dados: 'cteDadosMsg', versao: '1.00',
  url: { producao: 'https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx', teste: 'https://hom1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx' },
}

/** A distribuição do CT-e já entrega o XML inteiro: não há resumo nem ciência. */
export const conectorCTe = (o: { depositar?: DepositarOriginal } = {}): DefinicaoConector =>
  definirConector({
    id: 'cte_distribuicao', nome: 'CT-e (Ambiente Nacional)', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1.0.0', versao_api_externa: 'NT 2015.002 (distDFeInt 1.00)', setor: 'notas',
    hosts: ['www1.cte.fazenda.gov.br'], hosts_teste: ['hom1.cte.fazenda.gov.br'], credenciais_aceitas: ['a1_cliente'], modo_teste: 'producao_restrita', risco_mudanca: 'medio',
    capacidades: {
      'cte.distribuir': captura({
        nome: 'cte.distribuir', nivel: 'A', descricao: 'CT-e de interesse do cliente, pelo certificado dele', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', cursor_inicial: { ult_nsu: '0' }, frequencia_segundos: 6 * 3600,
        buscar: (cursor, x) => distribuir(DISTRIBUICAO, x.cliente!.documento, cursor, x),
        processar: (item, f) => processarDocumento(item, f, { origem: 'cte_distribuicao', depositar: o.depositar }),
        aoConcluirLote: (r, f) => anunciarLote('cte', r, f),
      }),
    },
  })
