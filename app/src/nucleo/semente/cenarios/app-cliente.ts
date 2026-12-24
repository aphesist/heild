import type { Documento, StatusTarefa, Tarefa } from '../../modelo/entidades'
import type { Cobranca, Parcela } from '../../modelo/financeiro'
import type { Cenario } from '../cenario'
import type { Ajuda, ModuloDeCenario } from './comum'
import { carimbo, dia } from './comum'
import { texto, valor } from './fin-bpo'

/**
 * Cenários do app do cliente: a empresa de quem entra na demonstração (João
 * Batista, Padaria Pão Quente) com N pendências, N pedidos, N documentos e N faturas, e
 * o que o app guarda (recibos, links, assinaturas, avisos) na mesma
 * quantidade, até o que faz sentido numa tela de celular. Pendências, pedidos
 * e documentos somam aos do escritório de exemplo: esta empresa também é a das
 * visões de cliente do Painel e a do BPO. Com `app-so`, ela fica só com o que
 * o cenário cria (`cen:i1.app-so` é a prova do singular: um de cada).
 */

const CLIENTE = 'c2'

const PENDENCIAS: [string, string, string][] = [
  ['DP-001', 'dp', 'Pedir documentos da admissão de Lucas Martins'],
  ['FIS-009', 'fiscal', 'Pedir as notas de outubro'],
  ['CTB-002', 'contabil', 'Pedir o extrato de outubro'],
  ['DP-009', 'dp', 'Pedir as variáveis da folha de novembro'],
  ['SOC-011', 'societario', 'Pedir a autorização no e-CAC'],
  ['CTB-010', 'contabil', 'Pedir o compartilhamento das contas pelo Open Finance'],
  ['CTB-030', 'contabil', 'Pedir ciência do balancete de setembro'],
  ['SOC-009', 'societario', 'Pedir o certificado A1 novo'],
]
const PEDIDOS: [string, string, string][] = [
  ['DP-001', 'dp', 'Admissão de Marina Souza'],
  ['DP-024', 'dp', 'Férias de Rafael Nunes'],
  ['C2-02', 'dp', 'Simulado de rescisão'],
  ['FIS-036', 'fiscal', 'Certidão federal para licitação'],
  ['SOC-034', 'societario', 'Contrato social consolidado para o banco'],
  ['NFE-039', 'notas', 'Nota fiscal para o Mercado Central'],
  ['SOC-002', 'societario', 'Alteração de endereço da empresa'],
  ['C2-14', 'contabil', 'Declaração de faturamento'],
]
const SITUACOES_PEDIDO: StatusTarefa[] = ['a_fazer', 'em_andamento', 'aguardando_terceiro', 'em_revisao', 'concluida', 'cancelada']

function tarefa(id: string, i: number, [codigo, setor, titulo]: [string, string, string], status: StatusTarefa, origem: Tarefa['origem'], a: Ajuda): Tarefa {
  const prazo = `2026-11-${String(((i * 3) % 26) + 3).padStart(2, '0')}`
  return {
    id,
    escritorio_id: '',
    criado_em: carimbo(i),
    atualizado_em: carimbo(i),
    ordem: 1000 + i,
    cliente_id: CLIENTE,
    setor_id: setor,
    atividade_id: codigo,
    titulo: a.texto(titulo),
    origem,
    quem_conclui: 'pessoa',
    status,
    status_desde: carimbo(i),
    prazo_interno: prazo,
    prioridade: prazo < '2026-11-18' ? 'alta' : 'normal',
    checklist: [],
    risco: false,
    extras: { atrasada: status === 'aguardando_cliente' && prazo < '2026-11-18', dias_aguardando: status === 'aguardando_cliente' ? (i % 12) + 1 : undefined },
  } as unknown as Tarefa
}

const DOCUMENTOS: [string, string, string[]][] = [
  ['DAS', 'guia', ['Entregáveis', 'Fiscal (guias, recibos)']],
  ['Holerites', 'holerite', ['Entregáveis', 'Folha (holerites, guias)']],
  ['Balancete', 'balancete', ['Entregáveis', 'Contábil (balancete, DRE)']],
  ['FGTS', 'guia', ['Entregáveis', 'Fiscal (guias, recibos)']],
  ['Contrato social consolidado', 'contrato', ['permanentes', 'contrato social e alterações']],
  ['Certidão federal', 'certidao', ['permanentes', 'procurações e certidões']],
  ['NFS-e emitidas', 'nfse', ['Entregáveis', 'Fiscal (guias, recibos)']],
  ['Relatório financeiro do mês', 'relatorio', ['Entregáveis', 'BPO financeiro (relatórios, comprovantes)']],
]

function documento(i: number, a: Ajuda): Documento {
  const [base, tipo, pasta] = DOCUMENTOS[i % DOCUMENTOS.length]
  const mes = 10 - (Math.floor(i / DOCUMENTOS.length) % 10)
  const competencia = `${String(mes).padStart(2, '0')}/2026`
  return {
    id: `doc-app-${i}`,
    escritorio_id: '',
    criado_em: carimbo(i),
    atualizado_em: carimbo(i),
    ordem: 2000 + i,
    cliente_id: CLIENTE,
    tipo,
    competencia,
    nome_arquivo: `${a.texto(`${base} ${competencia.replace('/', '-')}`)}.pdf`,
    mime: 'application/pdf',
    tamanho_bytes: 1024 * (60 + ((i * 211) % 900)),
    hash_sha256: `app${String(i).padStart(6, '0')}c2`,
    origem: 'gerado_plataforma',
    backend_id: 'a1',
    caminho: pasta.join('/'),
    visivel_ao_cliente: true,
    versao: 1,
    extras: { pasta, quando: dia(-(i % 60)), por: a.texto('Fiscal (integrante)'), tamanho: `${60 + ((i * 211) % 900)} KB`, forcarVisivel: true },
  } as unknown as Documento
}

const lista = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i))

/** As faturas do cliente do app: a cobrança de verdade, que o Financeiro também mostra, uma por mês para trás. */
function faturas(n: number, c: Cenario, escritorioId: string): { cobranca: Cobranca[]; parcela: Parcela[] } {
  const parcela: Parcela[] = []
  const cobranca = lista(n, (i): Cobranca => {
    const id = `cb-app-${i}`
    const mes = new Date(Date.UTC(2026, 10 - i, 1)).toISOString().slice(0, 7)
    const total = valor(c, i, 3350)
    const situacao = (['emitida', 'paga', 'emitida', 'em_acordo', 'cancelada'] as const)[i % 5]
    // A do mês vence depois de hoje; as outras em aberto já venceram.
    const vencimento = `${mes}-20`
    const comum = { escritorio_id: escritorioId, criado_em: carimbo(i), atualizado_em: carimbo(i) }
    if (situacao === 'em_acordo')
      for (const k of [1, 2]) parcela.push({ ...comum, id: `${id}-p${k}`, cobranca_id: id, numero: k, vencimento: k === 1 ? '2026-11-11' : '2026-12-11', valor: +(total / 2).toFixed(2), situacao: k === 1 ? 'paga' : 'aberta' })
    return {
      ...comum,
      id,
      cliente_id: CLIENTE,
      numero: `FAT-${mes.replace('-', '')}-0431`,
      competencia: mes,
      origem: 'lote',
      linhas: [{ id: `${id}-l1`, tipo: 'item', descricao: texto(c, 'Honorário contábil (Contábil, DP)', i), valor: total, codigo: '17.19', servico: 'contabil' }],
      valor: total,
      vencimento,
      meio: 'boleto',
      situacao,
      paga_em: situacao === 'paga' ? vencimento : null,
      historico: [{ quando: `${mes}-01T06:10:00.000Z`, texto: 'Cobrança gerada pelo lote' }],
    }
  })
  return { cobranca, parcela }
}

export const cenarioAppCliente: ModuloDeCenario = {
  foto(foto, c, escritorioId, a) {
    if (c.itens === undefined) return
    const n = c.itens
    const so = c.extra?.app === 'so'
    const doExemplo = (t: Tarefa) => so && t.cliente_id === CLIENTE && (t.status === 'aguardando_cliente' || t.origem === 'pedido_cliente')
    foto.tarefa = [
      ...foto.tarefa.filter((t) => !doExemplo(t)),
      ...lista(n, (i) => ({ ...tarefa(`tk-cen-p-${i}`, i, PENDENCIAS[i % PENDENCIAS.length], 'aguardando_cliente', 'pessoa', a), escritorio_id: escritorioId })),
      ...lista(n, (i) => ({ ...tarefa(`tk-cen-q-${i}`, i, PEDIDOS[i % PEDIDOS.length], SITUACOES_PEDIDO[i % SITUACOES_PEDIDO.length], 'pedido_cliente', a), escritorio_id: escritorioId })),
    ]
    const antigas = new Set(foto.cobranca.filter((x) => x.cliente_id === CLIENTE).map((x) => x.id))
    const novas = faturas(n, c, escritorioId)
    const deOutras = (x: { cobranca_id?: string | null }) => !x.cobranca_id || !antigas.has(x.cobranca_id)
    foto.cobranca = [...foto.cobranca.filter((x) => !antigas.has(x.id)), ...novas.cobranca]
    foto.parcela = [...foto.parcela.filter(deOutras), ...novas.parcela]
    foto.recebimento = foto.recebimento.filter(deOutras)
    foto.nota_servico_escritorio = foto.nota_servico_escritorio.filter(deOutras)
    foto.documento = [...foto.documento.filter((d) => !(so && d.cliente_id === CLIENTE)), ...lista(n, (i) => ({ ...documento(i, a), escritorio_id: escritorioId }))]
  },
  tela(chave, inicial, c, a) {
    if (c.itens === undefined) return chave.startsWith('s10:') ? a.transformar(inicial) : undefined
    const n = c.itens
    const meu = chave.endsWith(`:${CLIENTE}`)
    if (chave.startsWith('s10:avisos:')) return a.transformar(inicial)
    if (chave.startsWith('s10:sessoes:')) return a.semQuantidade(a.redimensionar(inicial as object[], Math.max(1, Math.min(n, 15))))
    if (chave === 's10:convites') return a.transformar(inicial)
    if (!meu) return undefined
    if (chave.startsWith('s10:recibos:')) return lista(Math.min(n, 50), (i) => ({ protocolo: `2026${String(48_000_000 + i)}`, quando: '17/11 14:32', hash: `9f2c${String(i).padStart(12, '0')}`, arquivos: [`${a.texto('extrato-itau-outubro')}.pdf`, `${a.texto('notas-outubro-2026')}.zip`], quem: a.texto('João Batista'), item: a.texto('O extrato de outubro'), tarefaId: `tk-cen-p-${i}` }))
    if (chave.startsWith('s10:links:')) return lista(Math.min(n, 50), (i) => ({ id: `lk-${i}`, docIds: [`doc-app-${i}`], nomes: [`${a.texto('Balancete 09-2026')}.pdf`], para: a.texto('gerente do banco'), validadeDias: 7, expiraEm: dia(7 - (i % 10)), senha: i % 2 === 0, criadoEm: dia(-(i % 10)), acessos: i % 3 ? [{ quando: '17/11 09:00', ip: '200.150.10.4' }] : [], ...(i % 7 === 5 ? { revogado: dia(0) } : {}) }))
    if (chave.startsWith('s10:reunioes:')) return lista(Math.min(n, 15), (i) => ({ id: `rn-${i}`, tarefaId: `tk-cen-q-${i}`, setor: 'dp', responsavel: a.texto('Ana Souza'), quando: 'qui 19/11 · 10:00', tipo: a.texto('Reunião sobre a folha'), duracao: '30 min', canal: 'vídeo', pauta: [a.texto('Admissão'), a.texto('Férias de dezembro')], situacao: ['marcada', 'cancelada', 'remarcada'][i % 3], historico: [a.texto('Marcada pelo app')] }))
    if (chave.startsWith('s10:assin:'))
      return lista(n, (i) => {
        const situacao = ['aguardando', 'assinado', 'recusado', 'em_conferencia'][i % 4]
        return { id: `as-cen-${i}`, clienteId: CLIENTE, titulo: a.texto('Termo de ciência: horas extras pagas fora da folha'), nivel: ['ciencia', 'avancada', 'qualificada'][i % 3], origem: a.texto('DP · termo de ciência'), setor: 'dp', texto: a.texto('Declaro que fui orientado pelo escritório sobre o risco e que a decisão é da empresa.'), enviadoEm: dia(-(i % 30)), prazo: dia(5 - (i % 10)), situacao, ...(situacao === 'assinado' ? { assinadoEm: dia(-1), assinadoPor: a.texto('João Batista'), hash: '9f2c0a11d4e7b3c8' } : {}), ...(situacao === 'recusado' ? { motivoRecusa: a.texto('O valor não confere com o combinado.') } : {}) }
      })
    if (chave.startsWith('s10:pend:'))
      return Object.fromEntries(
        lista(Math.min(n, 4), (i) => [`tk-cen-p-${i}`, [{ situacao: 'devolvida', motivo: a.texto('O arquivo é de setembro; o escritório precisa do de outubro.'), em: '17/11 10:00' }, { situacao: 'em_conferencia', em: '17/11 11:00' }, { situacao: 'nao_tenho', motivo: a.texto('A empresa não movimentou a conta.'), em: '16/11 09:00' }, { situacao: 'ja_fiz', em: '18/11 08:00' }][i]]),
      )
    if (chave.startsWith('s10:consultor:')) return { usadas: 39, franquia: 40, msgs: lista(Math.min(n, 30), (i) => ({ id: `mc-${i}`, de: i % 2 ? 'consultor' : 'eu', texto: a.texto(i % 2 ? 'Para a sua empresa, o Simples continua sendo o regime mais vantajoso com a receita atual; vale rever em março.' : 'Vale a pena mudar de regime no ano que vem?'), ...(i % 2 ? { fonte: a.texto('LC 123/2006, anexo I') } : {}) })) }
    return undefined
  },
}
