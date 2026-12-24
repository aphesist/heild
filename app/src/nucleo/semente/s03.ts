// S03: um cliente MEI no escritório de exemplo, para a variante MEI da aba Fiscal (S03-T01).
import type { FichaCliente } from '@/ambiente/clientes'
import { clienteParaModelo } from '../mapeadores'
import type { Fotografia, Tabelas } from '../modelo/entidades'

type Add = <K extends keyof Tabelas>(tabela: K, linha: Omit<Tabelas[K], 'escritorio_id' | 'criado_em' | 'atualizado_em'> & { criado_em?: string }) => Tabelas[K]

export const ID_CLIENTE_MEI = 'c-s03-mei'

const ficha: FichaCliente = {
  id: ID_CLIENTE_MEI,
  contatos: [{ nome: 'Simone Araújo', papel: 'titular', whatsapp: '+55 11 97120-4471', assuntos: ['guias', 'documentos_pendentes', 'honorarios', 'comunicados'], app: true }],
  responsaveis: { fiscal: 'Fernanda Lima' },
  conversas: {},
}

/** Ateliê MEI (fictício): DAS-MEI, limite anual e DASN-SIMEI no Fiscal; declaração de faturamento no Contábil. */
export function sementeS03(foto: Fotografia, add: Add) {
  if (foto.cliente.some((c) => c.id === ID_CLIENTE_MEI)) return
  add('cliente', clienteParaModelo({ id: ID_CLIENTE_MEI, codigo: '640', nome: 'Ateliê Linha Fina MEI', documento: '74.512.330/0001-61', regime: 'MEI', situacao: 'ativo' }, ficha))
  add('versao_perfil', { id: `vp-${ID_CLIENTE_MEI}`, cliente_id: ID_CLIENTE_MEI, vigente_de: '2026-01-01', regime: 'mei', cnaes: ['1412-6/02'], uf: 'SP', servicos_contratados: ['contabil'], motivo_versao: 'Cadastro inicial', fonte: 'importacao' })
  add('pessoa', { id: `pe-${ID_CLIENTE_MEI}-simone`, nome: 'Simone Araújo', tipo: 'cliente' })
  conferenciaDoCafeCentral(add)
}

/**
 * O Café Central nasce com a conferência fiscal de outubro aprovada, e o histórico diz quem aprovou e quando: é o cliente
 * pronto do lote do PGDAS-D. A linha é a mesma que a tela grava (`s03:fiscal:<cliente>`), e por isso "Desfazer" a reabre.
 */
function conferenciaDoCafeCentral(add: Add) {
  const quando = '2026-11-17T20:42:00.000Z'
  add('registro_tela', { id: 's03:fiscal:c7', criado_em: quando, valor: { conferido: { por: 'Fernanda Lima', quando: '17/11, 17:42' } } })
  add('evento', { id: 'ev-s03-conf-c7', criado_em: quando, nome: 'atividade.registrar', ferramenta: 'evento.listar', ator_tipo: 'pessoa', ator_id: 'u1', ator_nome: 'Fernanda Lima', cliente_id: 'c7', setor_id: 'fiscal', nivel: 'executar', resultado: 'ok', origem: 'tela', visivel_na_linha_do_tempo: true, texto: 'Aprovou a conferência fiscal de 10/2026 · Café Central ME (FIS-004)' })
}
