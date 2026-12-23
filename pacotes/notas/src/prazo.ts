import { avisar } from '@heild/cofre'
import type { Tx } from '@heild/processos'
import { lerMarca, marca } from './marca.ts'

/**
 * Prazos da manifestação do destinatário, contados da autorização da NF-e (NT 2020.001 v1.60, Ajuste
 * SINIEF 14/2026, em vigor desde 01/06/2026). Passados os 90 dias sem uma conclusiva, o silêncio vale
 * como Confirmação da Operação: por isso o prazo aparece em toda nota e vira pendência antes de acabar.
 */
export const PRAZO_CIENCIA_DIAS = 10
export const PRAZO_CONCLUSIVA_DIAS = 90
export const PENDENTE_DIAS = 30
export const URGENTE_DIAS = 10
const DIA_MS = 86_400_000

export const conclusivaAte = (autorizada_em: Date) => new Date(autorizada_em.getTime() + PRAZO_CONCLUSIVA_DIAS * DIA_MS)

export type NivelPrazo = 'no_prazo' | 'pendente' | 'urgente' | 'encerrado'
export interface PrazoConclusiva {
  data_limite: string
  dias_restantes: number
  nivel: NivelPrazo
  nao_reconhecida: boolean
  /** Um envio saiu e o órgão ainda não confirmou: não se pede outro cartão. */
  aguardando_confirmacao: boolean
  frase: string
}

/** As notas em que ainda cabe (ou coube) uma conclusiva. `conclusiva_ate` só existe na NF-e em que o cliente é o destinatário. */
const SEM_CONCLUSAO = (tx: Tx) => tx`n.conclusiva_ate is not null and n.situacao = 'autorizada' and n.manifestacao in ('nenhuma', 'ciencia')`
export const EM_DUVIDA = (tx: Tx) => tx`exists (select 1 from conexao_execucao e where e.escritorio_id = n.escritorio_id and e.cliente_id = n.cliente_id and e.capacidade = 'nfe.manifestar' and e.tipo = 'envio' and e.situacao in ('em_duvida', 'em_andamento', 'na_fila') and split_part(e.chave, ':', 1) = n.chave)`

export function prazoDaConclusiva(n: { conclusiva_ate: unknown; situacao: string; manifestacao: string; nao_reconhecida_em?: unknown; aguardando?: boolean }, agora: Date): PrazoConclusiva | null {
  if (!n.conclusiva_ate || n.situacao !== 'autorizada' || (n.manifestacao !== 'nenhuma' && n.manifestacao !== 'ciencia')) return null
  const limite = new Date(n.conclusiva_ate as string)
  const falta = limite.getTime() - agora.getTime()
  const dias = Math.max(Math.floor(falta / DIA_MS), 0)
  const nao_reconhecida = Boolean(n.nao_reconhecida_em)
  const nivel: NivelPrazo = falta < 0 ? 'encerrado' : nao_reconhecida || falta <= URGENTE_DIAS * DIA_MS ? 'urgente' : falta <= PENDENTE_DIAS * DIA_MS ? 'pendente' : 'no_prazo'
  const quando = dias === 0 ? 'hoje' : dias === 1 ? 'em 1 dia' : `em ${dias} dias`
  const aguardando_confirmacao = Boolean(n.aguardando)
  return {
    data_limite: limite.toISOString(), dias_restantes: dias, nivel, nao_reconhecida, aguardando_confirmacao,
    frase: aguardando_confirmacao ? 'enviada, aguardando confirmação pela distribuição'
      : falta < 0 ? `prazo encerrado: a operação conta como confirmada${nao_reconhecida ? ', e o cliente disse que não a reconhece; procure a SEFAZ do estado' : ''}`
        : nao_reconhecida ? `o cliente não reconhece; sem o desconhecimento registrado, ${quando} a operação conta como confirmada`
          : `sem manifestação conclusiva, ${quando} a operação conta como confirmada`,
  }
}

const LINHAS = 20

/** As notas sem conclusão, da que vence primeiro para a última. `encerrado` mostra as que o silêncio já confirmou, da mais recente. */
export async function listarSemConclusao(tx: Tx, agora: Date, f: { cliente_id?: string; prazo?: 'aberto' | 'encerrado'; so_nao_reconhecidas?: boolean; depois_de?: string; carteira?: string[] | null }) {
  const de = lerMarca(f.depois_de)
  const encerrado = f.prazo === 'encerrado'
  const linhas = await tx`
    select n.id, n.cliente_id, c.nome as cliente, n.chave, n.numero, n.serie, n.emitida_em, n.emitente_nome, n.emitente_documento, n.valor_centavos, n.situacao, n.manifestacao, n.completude, n.conclusiva_ate, n.nao_reconhecida_em, ${EM_DUVIDA(tx)} as aguardando
    from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id
    where ${SEM_CONCLUSAO(tx)} and ${encerrado ? tx`n.conclusiva_ate < ${agora}` : tx`n.conclusiva_ate >= ${agora}`} and (${f.cliente_id ?? null}::text is null or n.cliente_id = ${f.cliente_id ?? null}) and (not ${f.so_nao_reconhecidas ?? false} or n.nao_reconhecida_em is not null)
      and (${f.carteira ?? null}::text[] is null or n.cliente_id = any(${f.carteira ?? null}))
      and (${de?.[0] ?? null}::timestamptz is null or ${encerrado ? tx`(n.conclusiva_ate, n.id) < (${de?.[0] ?? null}::timestamptz, ${de?.[1] ?? null}::text)` : tx`(n.conclusiva_ate, n.id) > (${de?.[0] ?? null}::timestamptz, ${de?.[1] ?? null}::text)`})
    order by ${encerrado ? tx`n.conclusiva_ate desc, n.id desc` : tx`n.conclusiva_ate, n.id`} limit ${LINHAS + 1}`
  const pagina = linhas.slice(0, LINHAS)
  const ultima = pagina.at(-1)
  return {
    notas: pagina.map((n) => ({
      nota_id: n.id as string, cliente_id: n.cliente_id as string, cliente: n.cliente as string, chave: n.chave as string, numero: n.numero as string | null, serie: n.serie as string | null, emitida_em: new Date(n.emitida_em as string).toISOString(),
      emitente: { nome: n.emitente_nome as string | null, documento: n.emitente_documento as string | null }, valor_centavos: Number(n.valor_centavos), manifestacao: n.manifestacao as string, completude: n.completude as string, conclusiva: prazoDaConclusiva(n as never, agora),
    })),
    proximo: linhas.length > LINHAS && ultima ? marca(new Date(ultima.conclusiva_ate as string), ultima.id as string) : null,
  }
}

/** Por cliente, quantas notas estão perto de virar confirmação pelo silêncio. O mais apertado primeiro. */
export async function conclusivasPorCliente(tx: Tx, agora: Date, f: { cliente_id?: string; carteira?: string[] | null } = {}) {
  const linhas = await tx`
    select n.cliente_id, c.nome as cliente, count(*) filter (where n.nao_reconhecida_em is null and n.conclusiva_ate > ${new Date(agora.getTime() + URGENTE_DIAS * DIA_MS)})::int as pendentes,
      count(*) filter (where n.nao_reconhecida_em is not null or n.conclusiva_ate <= ${new Date(agora.getTime() + URGENTE_DIAS * DIA_MS)})::int as urgentes, count(*) filter (where n.nao_reconhecida_em is not null)::int as nao_reconhecidas, min(n.conclusiva_ate) as proxima_data_limite
    from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id
    where ${SEM_CONCLUSAO(tx)} and n.conclusiva_ate >= ${agora} and (n.nao_reconhecida_em is not null or n.conclusiva_ate <= ${new Date(agora.getTime() + PENDENTE_DIAS * DIA_MS)}) and not ${EM_DUVIDA(tx)}
      and (${f.cliente_id ?? null}::text is null or n.cliente_id = ${f.cliente_id ?? null}) and (${f.carteira ?? null}::text[] is null or n.cliente_id = any(${f.carteira ?? null}))
    group by 1, 2 order by min(n.conclusiva_ate), 1 limit 500`
  return linhas.map((l) => ({ cliente_id: l.cliente_id as string, cliente: l.cliente as string, pendentes: l.pendentes as number, urgentes: l.urgentes as number, nao_reconhecidas: l.nao_reconhecidas as number, proxima_data_limite: new Date(l.proxima_data_limite as string).toISOString() }))
}

/** Manifestações que saíram e o órgão ainda não confirmou: o que são e até quando se espera antes de uma pessoa conferir. */
export async function manifestacoesEmDuvida(tx: Tx, espera_horas: number, f: { cliente_id?: string; carteira?: string[] | null } = {}) {
  const linhas = await tx`
    select e.id, e.cliente_id, c.nome as cliente, n.id as nota_id, n.numero, e.chave, coalesce(e.terminado_em, e.criado_em) as desde from conexao_execucao e
    join cliente c on c.escritorio_id = e.escritorio_id and c.id = e.cliente_id left join nota n on n.escritorio_id = e.escritorio_id and n.cliente_id = e.cliente_id and n.chave = split_part(e.chave, ':', 1)
    where e.situacao = 'em_duvida' and e.capacidade = 'nfe.manifestar' and (${f.cliente_id ?? null}::text is null or e.cliente_id = ${f.cliente_id ?? null}) and (${f.carteira ?? null}::text[] is null or e.cliente_id = any(${f.carteira ?? null})) order by e.criado_em limit 100`
  return linhas.map((l) => {
    const [chave, evento] = String(l.chave).split(':')
    const desde = new Date(l.desde as string)
    return { id: `envio:${l.id as string}`, cliente_id: l.cliente_id as string, cliente: l.cliente as string, nota_id: l.nota_id as string | null, numero: l.numero as string | null, chave: chave!, evento: evento!, situacao: 'aguardando_confirmacao' as const, frase: 'enviada, aguardando confirmação pela distribuição', desde: desde.toISOString(), conferir_a_partir_de: new Date(desde.getTime() + espera_horas * 3_600_000).toISOString() }
  })
}

/** Uma vez por dia: o aviso do que está perto do prazo. O pendente, uma vez por semana; o urgente, uma vez por dia. */
export async function avisarPrazos(tx: Tx, agora: Date) {
  const hoje = agora.toISOString().slice(0, 10)
  const segunda = new Date(agora.getTime() - ((agora.getUTCDay() + 6) % 7) * DIA_MS).toISOString().slice(0, 10)
  const notas = (n: number) => `${n} ${n === 1 ? 'nota' : 'notas'}`
  for (const c of await conclusivasPorCliente(tx, agora)) {
    const dia = new Date(c.proxima_data_limite).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    const base = { categoria: 'notas', cliente_id: c.cliente_id, setor_id: null }
    if (c.urgentes)
      await avisar(tx, { ...base, chave: `conclusiva-urgente:${c.cliente_id}:${hoje}`, prioridade: 'urgente', titulo: `${notas(c.urgentes)} sem manifestação conclusiva: ${c.cliente}`, corpo: `O primeiro prazo termina em ${dia}. ${c.nao_reconhecidas ? `O cliente não reconhece ${c.nao_reconhecidas === 1 ? 'uma delas' : `${c.nao_reconhecidas} delas`}: sem o desconhecimento registrado, a operação conta como confirmada.` : 'Depois dele, o silêncio vale como confirmação da operação.'}` })
    if (c.pendentes) await avisar(tx, { ...base, chave: `conclusiva-pendente:${c.cliente_id}:${segunda}`, prioridade: 'normal', titulo: `${notas(c.pendentes)} perto do prazo da manifestação: ${c.cliente}`, corpo: `Faltam menos de ${PENDENTE_DIAS} dias. Depois do prazo, o silêncio vale como confirmação da operação.` })
  }
}
