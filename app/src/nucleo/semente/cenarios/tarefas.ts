import type { Fotografia, StatusTarefa, Tarefa } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { montador } from '../comum'
import { data, HOJE, maisDias, opcional, texto, valor } from './fin-bpo'

/**
 * Tarefas e trilha nos cenários do Lab. As listas de tarefas por cliente e
 * setor já crescem pela transformação genérica; aqui entra o que ela não
 * monta: uma tarefa cheia (`t1`, a das rotas com `?tarefa=t1`) com `itens`
 * itens de checklist, cartões de aprovação, documentos, tarefas ligadas e
 * eventos, e a trilha de implantação da Padaria (`?trilha=c2`) com `itens`
 * marcos, pedidos ao cliente e ao contador anterior.
 */

const TAREFA = 't1'
const CLIENTE = 'c2'
const STATUS: StatusTarefa[] = ['a_fazer', 'em_andamento', 'aguardando_cliente', 'em_revisao', 'concluida', 'aguardando_terceiro']
const SETORES = ['fiscal', 'dp', 'contabil', 'societario', 'notas', 'gestao_atendimento']
const em = (dia: string, hora = '09:00') => `${dia}T${hora}:00-03:00`

export function cenarioTarefas(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined && !c.texto && !c.valores && !c.datas && !c.opcionais) return
  const n = c.itens ?? 6
  // Cada integrante faz um trabalho por vez. Sem isto, a transformação genérica deixava dezenas "rodando" juntos, que
  // terminavam em fila (aviso, mensagem e evento de cada um) e travavam a página uns 15 s depois de abrir.
  const ocupados = new Set<string>()
  foto.item_fila = foto.item_fila.map((t) => {
    if (t.status === 'concluido') return t
    const chave = String(t.integrante_id)
    if (!ocupados.has(chave)) return ocupados.add(chave), t
    return { ...t, status: 'concluido', concluido_em: t.iniciado_em ?? t.enfileirado_em }
  })
  const { foto: nova, add } = montador(escritorioId, '2026-11-18T06:00:00.000Z')
  const original = base.tarefa.find((t) => t.id === TAREFA)
  if (!original) return

  const nome = (i: number) => texto(c, ['Receita do mês conferida com as notas', 'Segregação de monofásicos e ST', 'Transmitir o PGDAS-D (pessoa)', 'Anexar o recibo e o DAS', 'Enviar a guia ao cliente'][i % 5], i)
  const { escritorio_id: _e, criado_em: _c, atualizado_em: _a, ...resto } = original
  void _e, void _c, void _a
  foto.tarefa = foto.tarefa.filter((t) => t.id !== TAREFA)
  add('tarefa', {
    ...resto,
    titulo: texto(c, original.titulo),
    status: 'aguardando_cliente',
    aguardando_detalhe: { itens: Array.from({ length: Math.max(1, Math.min(n, 12)) }, (_, i) => texto(c, ['Extrato do Itaú de outubro', 'Notas de entrada', 'Relatório das maquininhas'][i % 3], i)) },
    prazo_interno: data(c, 1),
    prazo_legal: opcional(c, maisDias(2)),
    checklist: Array.from({ length: n }, (_, i) => ({ item: nome(i), feito: i % 3 === 0, obrigatorio: i % 2 === 0, ...(i % 3 === 0 ? { feito_por: 'u1', feito_em: em(HOJE, '08:40') } : {}) })),
    extras: { ...original.extras, servico_extra: n > 2, critica: n > 2, checklist_nomes: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, i % 3 === 0 ? texto(c, 'Fernanda Lima', i) : ''])) },
  })
  for (let i = 0; i < n; i++) {
    const cartao = (['pendente', 'aprovado', 'recusado', 'editado_e_aprovado', 'pendente', 'expirado'] as const)[i % 6]
    // Uma tarefa tem poucos cartões na vida real; quinze já é o extremo.
    if (i < 15)
      add('cartao_aprovacao', {
        id: `cn-s04-ct${i}`,
        ferramenta: 'aprovacao.decidir',
        argumentos: { Cliente: texto(c, 'Padaria Pão Quente ME', i), Atividade: 'FIS-009 · PGDAS-D', Valor: valor(c, i, 1_240).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }), Competência: '10/2026' },
        resumo_humano: texto(c, 'FIS-009 · Transmitir PGDAS-D: pronto para concluir', i),
        pedido_por_tipo: 'integrante',
        pedido_por_id: 'Fiscal',
        pode_aprovar: i % 4 === 3 ? ['u2'] : ['u1', 'u2'],
        status: cartao,
        expira_em: null,
        comentario: cartao === 'recusado' ? texto(c, 'a receita de setembro entrou junto', i) : undefined,
        extras: { acao: 'tarefa.preparada', setor: 'fiscal', integrante: 'Fiscal', tarefa_id: TAREFA, cliente_id: CLIENTE, expira: 'expira amanhã às 18h', decidido_por_nome: cartao === 'pendente' ? undefined : 'João Pereira', pode_nomes: ['João Pereira', 'Fernanda Lima'] },
      })
    add('documento', { id: `cn-td${i}`, cliente_id: CLIENTE, tipo: 'guia', competencia: '10/2026', nome_arquivo: c.texto === 'longo' || c.texto === 'sem-espaco' ? `NFe35261112345678000190550010000088121000088120-${i}.pdf` : `FIS-009 10-2026 recibo ${i + 1}.pdf`, mime: 'application/pdf', tamanho_bytes: 184_320, hash_sha256: `cn${i}`, origem: 'upload_equipe', enviado_por_tipo: 'usuario', enviado_por_id: 'u1', backend_id: 'plataforma', caminho: 'Padaria/Fiscal/10-2026', visivel_ao_cliente: i % 2 === 0, versao: 1, tarefa_id: TAREFA })
    add('tarefa', tarefaLigada(c, i, TAREFA, { id: `cn-tl${i}`, titulo: texto(c, ['Correção: receita de outubro', 'Conferir a segregação', 'Avisar o cliente do vencimento'][i % 3], i) }))
    add('evento', { id: `cn-ev${i}`, criado_em: em(HOJE, `${String(8 + (i % 9)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`), nome: 'tarefa.atualizar', ator_tipo: 'pessoa', ator_id: 'u1', ator_nome: 'Fernanda Lima', cliente_id: CLIENTE, setor_id: 'fiscal', ferramenta: 'tarefa.atualizar', nivel: 'executar', resultado: 'ok', resultado_ref: TAREFA, origem: 'tela', visivel_na_linha_do_tempo: true, texto: texto(c, ['Fernanda Lima marcou “Receita do mês conferida” em FIS-009', 'João Pereira reprogramou FIS-009 para 20/11', 'integrante Fiscal deixou um cartão: FIS-009 pronto'][i % 3], i) })
  }

  // Trilha de implantação da Padaria: com 0 o estado é "ainda não foi gerada".
  if (n) {
    const raiz = 'cn-tr-raiz'
    add('tarefa', { ...tarefaLigada(c, 1, null, { id: raiz, titulo: texto(c, 'Implantação de Padaria Pão Quente ME') }), atividade_id: 'GES-106', setor_id: 'gestao_atendimento', origem: 'trilha', status: 'em_andamento', extras: { trilha_raiz: true, molde: 'transicao', responsavel_nome: 'Bruno Costa', responsavel_tipo_tela: 'pessoa' } })
    for (let i = 0; i < n; i++)
      add('tarefa', {
        ...tarefaLigada(c, i, raiz, { id: `cn-tr${i}`, titulo: texto(c, `b${i + 1} · ${['Carta ao contador anterior', 'Procurações e acessos', 'Saldos de abertura', 'Importar a folha', 'Certificado A1'][i % 5]}`, i) }),
        origem: 'trilha',
        origem_ref: raiz,
        extras: { marco: `b${i + 1}`, depende_de: i % 4 === 3 ? [`b${i}`] : [], molde: 'transicao', responsavel_nome: 'Societário', responsavel_tipo_tela: 'integrante', responsavel_setor: SETORES[i % SETORES.length] },
      })
    const pedido = (i: number) => ({ pedido_em: maisDias(-(i % 20)), cobrancas: i % 4, ...(i % 3 === 0 ? { recebido_em: HOJE } : {}) })
    foto.registro_tela = [
      ...foto.registro_tela.filter((r) => r.id !== `s04:trilha:entrada:${CLIENTE}`),
      {
        id: `s04:trilha:entrada:${CLIENTE}`,
        escritorio_id: escritorioId,
        criado_em: em(HOJE),
        atualizado_em: em(HOJE),
        valor: {
          molde: 'transicao',
          raizId: raiz,
          responsavel: texto(c, 'Bruno Costa'),
          desde: maisDias(-20),
          corte: '10/2026',
          cliente: Array.from({ length: n }, (_, i) => ({ item: texto(c, ['Certificado A1 e senha', 'Comprovante do endereço', 'Autorização de acesso RFB (gov.br prata/ouro)'][i % 3], i), marco: `b${i + 1}`, ...pedido(i) })),
          anterior: Array.from({ length: n }, (_, i) => ({ item: texto(c, ['Balancete de encerramento', 'Livro razão', 'Fichas dos empregados'][i % 3], i), ultima_carta: HOJE, ...pedido(i + 1) })),
          capturaXml: c.valores === 'extremos' ? 1_234_567 : 214,
        },
      } as Fotografia['registro_tela'][number],
    ]
  }

  for (const t of ['tarefa', 'cartao_aprovacao', 'documento', 'evento'] as const) (foto[t] as object[]).push(...nova[t])
}

type NovaTarefa = Omit<Tarefa, 'escritorio_id' | 'criado_em' | 'atualizado_em'>
function tarefaLigada(c: Cenario, i: number, pai: string | null, o: { id: string; titulo: string }): NovaTarefa {
  const status = STATUS[i % STATUS.length]
  const setor = SETORES[i % SETORES.length]
  return {
    ...o,
    cliente_id: CLIENTE,
    setor_id: setor,
    atividade_id: ['FIS-009', 'DP-011', 'CTB-015', 'SOC-009', 'NFE-021', 'GES-025'][i % 6],
    origem: 'pessoa',
    status,
    status_desde: em(maisDias(-(i % 30))),
    quem_conclui: 'pessoa',
    prioridade: (['normal', 'alta', 'urgente', 'baixa'] as const)[i % 4],
    prazo_interno: opcional(c, data(c, i)),
    prazo_legal: null,
    checklist: [],
    tarefa_pai_id: pai,
    risco: i % 5 === 4,
    aguardando_detalhe: status === 'aguardando_cliente' ? { itens: [texto(c, 'Extrato do Itaú de outubro', i)] } : status === 'aguardando_terceiro' ? { orgao: 'Receita Federal', itens: ['protocolo 1234567'] } : null,
    extras: { responsavel_nome: texto(c, ['João Pereira', 'Ana Souza'][i % 2], i), responsavel_tipo_tela: 'pessoa' },
  }
}
