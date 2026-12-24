/**
 * O nome de cada campo, com artigo, para o "Desfazer" dizer o que mudou depois ("O prazo mudou depois…"). A chave é a
 * da linha ou a do grupo onde o campo mora. Campo que uma ação com "Desfazer" muda e não está aqui falha na prova
 * (qa-desfazer).
 */
export const ROTULOS: Record<string, string> = {
  titulo: 'o título',
  prazo_interno: 'o prazo interno',
  status: 'a situação',
  status_desde: 'a situação',
  situacao: 'a situação',
  concluida_em: 'a conclusão',
  concluida_por_tipo: 'a conclusão',
  concluida_por_id: 'a conclusão',
  arquivado_em: 'o arquivamento',
  cancelada_em: 'o cancelamento',
  cancelada_por: 'o cancelamento',
  cancelada_motivo: 'o motivo do cancelamento',
  vigente_ate: 'o fim da vigência',
  dispensada: 'a dispensa',
  dispensada_motivo: 'o motivo da dispensa',
  aprovada: 'a aprovação',
  extra_valor: 'o valor extra',
  faturado_por: 'a cobrança',
  app: 'o acesso ao app',
  principal: 'o contato principal',
  protocolo: 'o protocolo de devolução',
  entrega: 'a forma de entrega',
  visivel_ao_cliente: 'a visibilidade no app',
  forcarVisivel: 'a visibilidade no app',
  forcado_por: 'a visibilidade no app',
  nome_arquivo: 'o nome do arquivo',
  nome_produto: 'o nome do produto',
  rascunho: 'o rascunho',
  s09: 'a visibilidade no app',
  resposta: 'a resposta',
  resposta_factual: 'o envio de pergunta frequente',
  correcao: 'a correção',
  chegou: 'a lista do que chegou',
  responsavel_id: 'o responsável',
  responsavel_nome: 'o responsável',
  timesheet: 'a configuração do timesheet',
  artefatos: 'a inferência por arquivos',
  benchmark: 'a contribuição com o benchmark',
  faturavel: 'o faturável',
  versoes: 'o histórico do lançamento',
}

/** "nesta tarefa", "neste cliente": da regra da entidade ("a tarefa", "o cliente"). */
export function nesta(artigo?: string): string {
  if (!artigo) return ''
  const [a, ...nome] = artigo.replace(/ (?:de|para)$/, '').split(' ')
  return ` n${{ a: 'esta', o: 'este', as: 'estas', os: 'estes' }[a] ?? a} ${nome.join(' ')}`
}

/** O campo que mudou, do mais fundo para fora: o primeiro que tem nome. */
export const rotuloDe = (caminho: readonly string[]) => [...caminho].reverse().map((k) => ROTULOS[k]).find(Boolean)
