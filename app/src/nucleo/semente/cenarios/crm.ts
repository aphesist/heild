import type { Fotografia } from '../../modelo/entidades'
import type { Cenario } from '../cenario'

/**
 * Cenário do CRM com número único (04, adendo): os números, o fluxo do chatbot
 * e o ponto da triagem de cada conversa vivem em `registro_tela` e nos extras
 * da conversa, que a transformação geral não inventa. Aqui entram na quantidade
 * e nos estados do cenário. Entra pela lista `MODULOS` de `cenario.ts`.
 */
const ESTADOS = ['conectada', 'restrita', 'pedindo_qr', 'caida', 'desconectada'] as const
const SETORES = ['fiscal', 'dp', 'contabil', 'societario', 'notas', 'consultor', 'bpo_financeiro', 'gestao_atendimento'] as const
const LONGO = ' da matriz e das filiais de Sorocaba, Campinas e Ribeirão Preto'
const SEM_ESPACO = '_AtendimentoDaMatrizEDasFiliaisDeSorocabaCampinasERibeiraoPreto'

const nomeado = (nome: string, c: Pick<Cenario, 'texto'>) => (c.texto === 'longo' ? nome + LONGO : c.texto === 'sem-espaco' ? nome.replace(/\s/g, '') + SEM_ESPACO : c.texto === 'curto' ? nome.split(' ')[0] : nome)

/** Números de WhatsApp do cenário: o primeiro é o compartilhado; os outros alternam modo, conexão, estado e aceite. */
export function numerosDoCenario(c: Cenario) {
  return Array.from({ length: c.itens ?? 3 }, (_, i) => {
    const compartilhado = i % 3 === 0
    const web = i % 2 === 0
    const setor = SETORES[i % SETORES.length]
    return {
      id: i === 0 ? 'num-principal' : `num-cen-${i}`,
      numero: `+55 11 9${String(30000001 + i).slice(0, 4)}-${String(1000 + i).slice(-4)}`,
      nome: nomeado(compartilhado ? 'Atendimento do escritório' : `Atendimento do setor ${i}`, c),
      provedor: web ? 'whatsapp_web' : 'whatsapp_cloud',
      modo: compartilhado ? 'compartilhado' : 'setor',
      setores_atendidos: compartilhado ? ['gestao_atendimento', ...SETORES.slice(0, 1 + (i % 7))] : [setor],
      setor_entrada_id: compartilhado ? 'gestao_atendimento' : setor,
      triagem: compartilhado ? (['integrante', 'menu', 'manual'] as const)[Math.floor(i / 3) % 3] : 'manual',
      quem_passa_pelo_menu: 'por_contexto',
      estado: ESTADOS[i % ESTADOS.length],
      estado_desde: '2026-11-18T12:00:00.000Z',
      principal: i === 0,
      ...(web && c.opcionais !== 'ausentes' ? { aceite: { por: nomeado('Marina Costa', c), em: '2026-10-02T13:20:00.000Z', versao: 1, hash: '1e2b089a5d', texto: 'Texto aceito.', agente: 'Navegador de exemplo' } } : {}),
    }
  })
}

/** Perguntas frequentes do cenário: duas aprovadas para cada rascunho; a de índice 4 pede dado do cliente e não pode ser aprovada. */
export function perguntasDoCenario(c: Pick<Cenario, 'itens' | 'texto'>) {
  const base = [
    ['Como envio os documentos do mês?', 'Pelo app, em Arquivos › Enviar, ou respondendo esta conversa com os arquivos.'],
    ['Como pego a segunda via do boleto de honorários?', 'No app, em Financeiro › Boletos.'],
    ['Como consigo uma certidão negativa?', 'Pedimos para você. Ela fica no app, em Arquivos › Certidões.'],
    ['Vocês atendem por vídeo?', 'Atendemos. Diga o melhor dia e a equipe manda o convite.'],
    ['Quando vence a minha guia?', 'A guia vence em 20/11/2026.'],
  ]
  // Texto curto cortaria a pergunta na primeira palavra: aqui ela fica inteira.
  const t = c.texto === 'curto' ? {} : { texto: c.texto }
  return Array.from({ length: c.itens ?? 3 }, (_, i) => {
    const [pergunta, resposta] = base[i % base.length]
    const n = i < base.length ? '' : ` (${i + 1})`
    const textos = { pergunta: nomeado(pergunta, t) + n, resposta: nomeado(resposta, t) }
    return { id: `pf-cen-${i}`, ...textos, ...(i % 3 === 2 || i % base.length === 4 ? {} : { aprovada: { por: nomeado('Marina Costa', c), em: '2026-11-03T13:10:00.000Z', texto: `${textos.pergunta}\n${textos.resposta}` } }) }
  })
}

/** O banco do cenário com os números e, nas conversas, o número, a triagem e quem repassou, em rodízio. */
export function cenarioCrm(foto: Fotografia, _base: Fotografia, c: Cenario, escritorioId: string) {
  const numeros = numerosDoCenario(c)
  const registro = { id: 'crm.numeros', escritorio_id: escritorioId, criado_em: '2026-11-18T12:00:00.000Z', atualizado_em: '2026-11-18T12:00:00.000Z', valor: numeros }
  const f = foto as unknown as Record<string, Record<string, unknown>[]>
  f.registro_tela = [...(f.registro_tela ?? []).filter((r) => r.id !== 'crm.numeros'), registro]
  if (c.itens === undefined || c.itens < 3 || !numeros.length) return
  const pontos = [{ no_fluxo: 'triagem' }, { no_fluxo: 'menu' }, { no_fluxo: 'aguardando_abertura' }, { origem_roteamento: 'integrante', motivo_roteamento: nomeado('falou de folha de pagamento', c) }, { origem_roteamento: 'menu', motivo_roteamento: nomeado('o cliente escolheu “Guias e impostos”', c) }, { origem_roteamento: 'pessoa', motivo_roteamento: nomeado('a dúvida é da folha', c) }, {}]
  f.conversa = (f.conversa ?? []).map((l, i) => {
    // Os campos de tela da conversa moram em `extras.tela` (mapeadores).
    const extras = (l.extras ?? {}) as Record<string, unknown>
    return { ...l, extras: { ...extras, tela: { ...(extras.tela as Record<string, unknown> | undefined), canal_id: numeros[i % Math.min(numeros.length, 6)].id, ...pontos[i % pontos.length] } } }
  })
  // A base de perguntas na quantidade do cenário, com aprovadas e rascunhos em rodízio.
  f.registro_tela.push({ ...registro, id: 'crm.perguntas', valor: perguntasDoCenario(c) })
  // Em rodízio: e-mail sem o endereço confirmado, de quem não é contato, confirmado depois, mensagem editada no celular e aviso na fila.
  const posicao = new Map(f.conversa.map((l, i) => [l.id, i]))
  f.mensagem = (f.mensagem ?? []).map((m) => {
    const extras = (m.extras ?? {}) as Record<string, unknown>
    const item = extras.item as Record<string, unknown> | undefined
    const i = posicao.get(m.conversa_id) ?? 0
    if (item?.tipo !== 'mensagem') return m
    const marca =
      item.de === 'cliente' && i % 8 === 5 ? { remetente_nao_confirmado: true, remetente_motivo: 'nao_e_contato', remetente: { nome: nomeado('Paula Reis', c), contato: 'paula.reis@cliente.example' } } : item.de === 'cliente' && i % 4 === 1 ? { remetente_nao_confirmado: true } : item.de === 'cliente' && i % 4 === 2 ? { remetente_nao_confirmado: true, remetente_confirmado: { por: nomeado('Marina Costa', c), em: '2026-11-18T13:00:00.000Z' } } : item.de === 'atendente' && item.texto ? { editada_no_aparelho: { texto: nomeado('Vence no dia 21', c), em: '2026-11-18T13:05:00.000Z' } } : item.de === 'integrante' && i % 2 === 0 ? { na_fila: { sair_em: new Date('2026-11-19T08:00').toISOString() } } : null
    return marca ? { ...m, extras: { ...extras, item: { ...item, ...marca } } } : m
  })
}
