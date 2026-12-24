import { objeto, vazio } from './diario'

/**
 * O ato que consome uma edição: publicar, enviar, aprovar, fechar. Depois dele, "Desfazer" a edição não faz mais
 * sentido: o que saiu, saiu com ela. A própria coisa diz que foi consumida: a situação dela virou "enviado", ganhou
 * `aprovado_em`, ou nasceu mais uma versão com `publicado_em`. Nada a registrar à parte: o ato desfeito, ou o mês
 * reaberto, deixam de valer sozinhos.
 */

/** Do radical da situação ao que se diz à pessoa ("Isto já foi enviado"). Lista fechada. */
const ATOS: Record<string, string> = {
  publicad: 'publicado',
  enviad: 'enviado',
  aprovad: 'aprovado',
  fechad: 'fechado',
  transmitid: 'transmitido',
  emitid: 'emitido',
  assinad: 'assinado',
  faturad: 'faturado',
  liberad: 'liberado',
  agendad: 'agendado',
  conciliad: 'conciliado',
  concluid: 'concluído',
  encerrad: 'encerrado',
  protocolad: 'protocolado',
  confirmad: 'confirmado',
  aceit: 'aceito',
  pag: 'pago',
}
const RADICAIS = Object.keys(ATOS).join('|')
const NA_PALAVRA = new RegExp(`(?:^|_)(${RADICAIS})[oa](?![a-z])`)
const NO_CARIMBO = new RegExp(`(?:^|_)(${RADICAIS})[oa]_em$`)
/** Situações que não dizem o ato pelo nome. */
const OUTRAS: Record<string, string> = { aguardando: 'enviado para aprovação', aguardando_assinatura: 'enviado para assinatura', aguardando_aprovacao: 'enviado para aprovação', na_fatura: 'incluído na fatura', em_lote: 'incluído num lote', aguardando_cliente: 'enviado ao cliente' }
/** Onde mora a situação de uma coisa. Uma entrada qualquer de um mapa não é a situação de quem o contém. */
const SITUACAO = new Set(['situacao', 'status', 'etapa', 'envio', 'contrato', 'previa', 'pacote', 'cct', 'cat', 'resumo'])

const doTexto = (v: unknown, k: string) => (typeof v !== 'string' ? undefined : (ATOS[NA_PALAVRA.exec(v)?.[1] ?? ''] ?? (k === 'status' && v === 'aguardando_cliente' ? undefined : OUTRAS[v])))

const DATA = /^\d{4}-\d{2}-\d{2}/
const maisAntigo = (v: unknown, era: unknown) => typeof v === 'string' && typeof era === 'string' && DATA.test(v) && DATA.test(era) && v < era

/** O que aconteceu com esta coisa entre a edição (`depois`) e agora (`atual`), se foi um ato que consome a edição. */
export function atoDepois(depois: unknown, atual: unknown): string | undefined {
  if (!objeto(depois) || !objeto(atual)) return undefined
  for (const [k, v] of Object.entries(atual)) {
    const era = depois[k]
    if (vazio(v) || v === era) continue
    const dito = SITUACAO.has(k) && v !== era ? doTexto(v, k) : undefined
    if (dito) return dito
    // `aprovado_em` preenchido, ou o próprio ato como marca: `aprovada: { por, em }`, `enviada: true`.
    const ato = NO_CARIMBO.exec(k)?.[1] ?? (typeof v === 'string' || typeof v === 'number' ? undefined : NA_PALAVRA.exec(k)?.[0] === k ? NA_PALAVRA.exec(k)?.[1] : undefined)
    // Já aprovada antes: só é outra aprovação se o que estava escrito nela (quem, quando) mudou, e para a frente. Um
    // carimbo mais antigo é alguém que desfez a última aprovação.
    const deNovo = !objeto(v) || !objeto(era) ? !maisAntigo(v, era) : !maisAntigo(v.em, era.em) && Object.keys(era).some((c) => JSON.stringify(v[c]) !== JSON.stringify(era[c]))
    if (ato && v !== false && !Array.isArray(v) && deNovo) return ATOS[ato]
    // Mais uma versão: a lista cresceu, e o que entrou tem o carimbo do ato.
    if (Array.isArray(v) && Array.isArray(era) && v.length > era.length)
      for (const x of v.slice(era.length)) if (objeto(x)) for (const c of Object.keys(x)) if (NO_CARIMBO.test(c) && !vazio(x[c]) && /publicad/.test(c)) return ATOS.publicad
  }
  return objeto(atual.extras) && depois.extras !== atual.extras ? atoDepois(depois.extras ?? {}, atual.extras) : undefined
}

export const jaFoi = (ato: string) => `já foi ${ato}`
