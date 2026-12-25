/**
 * O item que as telas da equipe e do app do cliente desenham (`extras.item`). Sem ele a mensagem vira uma nota: por isso toda
 * mensagem do app nasce com o seu, montado aqui. Quem falou, a hora e o texto são do servidor.
 */
export interface ItemDaTela {
  tipo: 'mensagem'
  id: string
  de: 'cliente' | 'atendente' | 'integrante' | 'auto'
  autor?: string
  /** O setor do integrante. */
  setor?: string
  hora: string
  canal: 'app'
  texto?: string
  anexos?: { nome: string; tipo: string }[]
  audio?: { duracao: string; transcricao: string }
}
type DoItem = Omit<ItemDaTela, 'tipo' | 'id' | 'hora' | 'canal' | 'autor' | 'texto' | 'anexos' | 'audio'> & { [K in 'autor' | 'texto' | 'anexos' | 'audio']?: ItemDaTela[K] | undefined }

export function itemDaTela(m: { id: string; conversa_id: string }, x: DoItem): ItemDaTela {
  // A tela junta o id da conversa ao do item (`idDaMensagem`): aqui ele sai, para as duas falarem da mesma mensagem.
  const prefixo = `${m.conversa_id}:`
  const item = { tipo: 'mensagem', id: m.id.startsWith(prefixo) ? m.id.slice(prefixo.length) : m.id, ...x, hora: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }), canal: 'app' }
  return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined && v !== null)) as unknown as ItemDaTela
}
