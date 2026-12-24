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

/** O dia em Brasília (`AAAA-MM-DD`), que é o do prazo. Sem horário de verão desde 2019: sempre três horas. */
export const diaEmBrasilia = (d: Date) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10)
const diasEntre = (de: string, ate: string) => Math.round((Date.parse(ate) - Date.parse(de)) / DIA_MS)

/**
 * O fim do 90º dia, em Brasília: dia não se conta por hora. Se a SEFAZ entender que já passou, ela recusa
 * com o 596. Se o prazo que cai em feriado se estende é ponto a conferir no CONFAZ; aqui, não se estende.
 */
export const conclusivaAte = (autorizada_em: Date) => new Date(Date.parse(`${diaEmBrasilia(new Date(autorizada_em.getTime() + PRAZO_CONCLUSIVA_DIAS * DIA_MS))}T23:59:59.999-03:00`))

export const PRAZO_PASSOU = `O prazo de ${PRAZO_CONCLUSIVA_DIAS} dias da autorização passou, e o silêncio vale como confirmação da operação. Procure a SEFAZ do estado.`
export const limiteDe = (n: Record<string, unknown>) => (n.conclusiva_ate ? new Date(n.conclusiva_ate as string) : conclusivaAte(new Date(n.emitida_em as string)))

/** `perdido`: o cliente não reconhece e o prazo passou, ou há outra manifestação registrada. Só a SEFAZ resolve. */
export type NivelPrazo = 'no_prazo' | 'pendente' | 'urgente' | 'encerrado' | 'perdido'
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
/** O cliente não reconhece e o desconhecimento não está registrado: fica à vista, com prazo, sem prazo ou em dúvida. */
const NAO_RECONHECIDA = (tx: Tx) => tx`n.nao_reconhecida_em is not null and n.situacao = 'autorizada' and n.manifestacao <> 'desconhecida'`
/** Pode ter saído, em qualquer situação em que a linha tenha parado: é o que impede outra manifestação. */
export const EM_DUVIDA = (tx: Tx) => tx`exists (select 1 from conexao_execucao e where e.escritorio_id = n.escritorio_id and e.cliente_id = n.cliente_id and e.capacidade = 'nfe.manifestar' and e.tipo = 'envio' and (e.pode_ter_saido or e.situacao = 'na_fila') and split_part(e.chave, ':', 1) = n.chave)`
/** Só o que pode mesmo ter saído tira a nota do alarme do prazo, e aí quem avisa é a própria dúvida. */
const SAIU = (tx: Tx) => tx`exists (select 1 from conexao_execucao e where e.escritorio_id = n.escritorio_id and e.cliente_id = n.cliente_id and e.capacidade = 'nfe.manifestar' and e.tipo = 'envio' and e.pode_ter_saido and split_part(e.chave, ':', 1) = n.chave)`
export const dataBr = (d: Date) => diaEmBrasilia(d).split('-').reverse().join('/')
/** A anotação é da Heild: dizer isto evita que alguém a tome pelo desconhecimento registrado. */
export const SO_ANOTACAO = 'A marcação fica só aqui: não é enviada à SEFAZ.'

export function prazoDaConclusiva(n: { conclusiva_ate: unknown; situacao: string; manifestacao: string; nao_reconhecida_em?: unknown; aguardando?: boolean }, agora: Date): PrazoConclusiva | null {
  const nao_reconhecida = Boolean(n.nao_reconhecida_em)
  const manifestada = n.manifestacao !== 'nenhuma' && n.manifestacao !== 'ciencia'
  if (!n.conclusiva_ate || n.situacao !== 'autorizada' || (manifestada && (!nao_reconhecida || n.manifestacao === 'desconhecida'))) return null
  const limite = new Date(n.conclusiva_ate as string)
  const falta = limite.getTime() - agora.getTime()
  const dias = falta < 0 ? 0 : diasEntre(diaEmBrasilia(agora), diaEmBrasilia(limite))
  const nivel: NivelPrazo = nao_reconhecida && (falta < 0 || manifestada) ? 'perdido' : falta < 0 ? 'encerrado' : nao_reconhecida || dias <= URGENTE_DIAS ? 'urgente' : dias <= PENDENTE_DIAS ? 'pendente' : 'no_prazo'
  const quando = dias === 0 ? 'hoje' : dias === 1 ? 'em 1 dia' : `em ${dias} dias`
  const aguardando_confirmacao = Boolean(n.aguardando)
  return {
    data_limite: limite.toISOString(), dias_restantes: dias, nivel, nao_reconhecida, aguardando_confirmacao,
    frase: aguardando_confirmacao ? (falta < 0 ? `enviada, e o órgão ainda não confirmou; o prazo terminou em ${dataBr(limite)}: confira no portal` : `enviada, aguardando confirmação pela distribuição; o prazo termina em ${dataBr(limite)}`)
      : manifestada ? `o cliente não reconhece, mas a nota já tem outra manifestação registrada (${NOME_REGISTRADA[n.manifestacao] ?? n.manifestacao}): procure a SEFAZ do estado`
      : nivel === 'perdido' ? `prazo perdido: procure a SEFAZ do estado. O cliente não reconhece, e a operação conta como confirmada. ${SO_ANOTACAO}`
      : falta < 0 ? 'prazo encerrado: a operação conta como confirmada'
        : nao_reconhecida ? `o cliente não reconhece; sem o desconhecimento registrado, ${quando} a operação conta como confirmada`
          : `sem manifestação conclusiva, ${quando} a operação conta como confirmada`,
  }
}

const NOME_REGISTRADA: Record<string, string> = { confirmada: 'confirmação da operação', nao_realizada: 'operação não realizada' }

const LINHAS = 20

/**
 * As notas sem conclusão, da que vence primeiro para a última. A que o cliente não reconhece aparece
 * sempre, mesmo com o prazo perdido. `encerrado` mostra as que o silêncio já confirmou, da mais recente.
 */
export async function listarSemConclusao(tx: Tx, agora: Date, f: { cliente_id?: string; prazo?: 'aberto' | 'encerrado'; so_nao_reconhecidas?: boolean; depois_de?: string; carteira?: string[] | null }) {
  const de = lerMarca(f.depois_de)
  const encerrado = f.prazo === 'encerrado'
  const linhas = await tx`
    select n.id, n.cliente_id, c.nome as cliente, n.chave, n.numero, n.serie, n.emitida_em, n.emitente_nome, n.emitente_documento, n.valor_centavos, n.situacao, n.manifestacao, n.completude, n.conclusiva_ate, n.nao_reconhecida_em, ${EM_DUVIDA(tx)} as aguardando
    from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id
    where ${encerrado ? tx`(${SEM_CONCLUSAO(tx)}) and n.conclusiva_ate < ${agora}` : tx`((${SEM_CONCLUSAO(tx)} and n.conclusiva_ate >= ${agora}) or (${NAO_RECONHECIDA(tx)}))`} and (${f.cliente_id ?? null}::text is null or n.cliente_id = ${f.cliente_id ?? null}) and (not ${f.so_nao_reconhecidas ?? false} or n.nao_reconhecida_em is not null)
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

/** O fim do dia, em Brasília, daqui a tantos dias: o mesmo corte de `prazoDaConclusiva`. */
const fimDoDia = (agora: Date, dias: number) => new Date(Date.parse(`${diaEmBrasilia(new Date(agora.getTime() + dias * DIA_MS))}T23:59:59.999-03:00`))

/**
 * Por cliente, quantas notas estão perto de virar confirmação pelo silêncio, o mais apertado primeiro. A
 * que o cliente não reconhece conta até o desconhecimento ser registrado: com o prazo correndo, em
 * `urgentes`; com ele perdido, em `perdidas`; e em `nao_reconhecidas` sempre, mesmo com um envio em dúvida.
 */
export async function conclusivasPorCliente(tx: Tx, agora: Date, f: { cliente_id?: string; carteira?: string[] | null } = {}) {
  const linhas = await tx`
    select n.cliente_id, c.nome as cliente,
      count(*) filter (where n.nao_reconhecida_em is null and n.conclusiva_ate > ${fimDoDia(agora, URGENTE_DIAS)})::int as pendentes,
      count(*) filter (where n.aberta and (n.nao_reconhecida_em is not null or n.conclusiva_ate <= ${fimDoDia(agora, URGENTE_DIAS)}))::int as urgentes,
      count(*) filter (where n.nao_reconhecida_em is not null)::int as nao_reconhecidas, count(*) filter (where n.nao_reconhecida_em is not null and not n.aberta)::int as perdidas,
      min(n.conclusiva_ate) filter (where n.aberta) as proxima_data_limite
    from (select n.*, n.conclusiva_ate >= ${agora} and n.manifestacao in ('nenhuma', 'ciencia') as aberta from nota n
      where (${SEM_CONCLUSAO(tx)} and n.nao_reconhecida_em is null and n.conclusiva_ate >= ${agora} and n.conclusiva_ate <= ${fimDoDia(agora, PENDENTE_DIAS)} and not ${SAIU(tx)}) or (${NAO_RECONHECIDA(tx)})) n
    join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id
    where (${f.cliente_id ?? null}::text is null or n.cliente_id = ${f.cliente_id ?? null}) and (${f.carteira ?? null}::text[] is null or n.cliente_id = any(${f.carteira ?? null}))
    group by 1, 2 order by min(n.conclusiva_ate), 1 limit 500`
  return linhas.map((l) => ({ cliente_id: l.cliente_id as string, cliente: l.cliente as string, pendentes: l.pendentes as number, urgentes: l.urgentes as number, nao_reconhecidas: l.nao_reconhecidas as number, perdidas: l.perdidas as number, proxima_data_limite: l.proxima_data_limite ? new Date(l.proxima_data_limite as string).toISOString() : null }))
}

/**
 * Manifestações que saíram e o órgão ainda não confirmou, a do prazo mais curto primeiro: o que são, até
 * quando se espera antes de uma pessoa conferir, e quando o silêncio passa a valer se ela não tiver entrado.
 */
export async function manifestacoesEmDuvida(tx: Tx, agora: Date, espera_horas: number, f: { cliente_id?: string; carteira?: string[] | null; prazo_em_dias?: number } = {}) {
  const linhas = await tx`
    select e.id, e.cliente_id, c.nome as cliente, n.id as nota_id, n.numero, e.chave, e.resolucao, e.perguntado_em, e.erro_codigo, e.codigo_externo, e.erro_texto, n.conclusiva_ate, coalesce(e.terminado_em, e.criado_em) as desde from conexao_execucao e
    join cliente c on c.escritorio_id = e.escritorio_id and c.id = e.cliente_id left join nota n on n.escritorio_id = e.escritorio_id and n.cliente_id = e.cliente_id and n.chave = split_part(e.chave, ':', 1)
    where e.tipo = 'envio' and e.pode_ter_saido and e.capacidade = 'nfe.manifestar' and (${f.cliente_id ?? null}::text is null or e.cliente_id = ${f.cliente_id ?? null}) and (${f.carteira ?? null}::text[] is null or e.cliente_id = any(${f.carteira ?? null}))
      and (${f.prazo_em_dias ?? null}::int is null or (${SEM_CONCLUSAO(tx)} and n.conclusiva_ate <= ${fimDoDia(agora, f.prazo_em_dias ?? 0)})) order by n.conclusiva_ate nulls last, e.criado_em limit ${f.prazo_em_dias === undefined ? 100 : 500}`
  return linhas.map((l) => {
    const [chave, evento] = String(l.chave).split(':')
    const desde = new Date(l.desde as string)
    const limite = l.conclusiva_ate ? new Date(l.conclusiva_ate as string) : null
    const prazo = limite ? `; o prazo ${limite < agora ? 'terminou' : 'termina'} em ${dataBr(limite)}` : ''
    return { id: `envio:${l.id as string}`, cliente_id: l.cliente_id as string, cliente: l.cliente as string, nota_id: l.nota_id as string | null, numero: l.numero as string | null, chave: chave!, evento: evento!, situacao: 'aguardando_confirmacao' as const, frase: l.resolucao?.saiu ? `${l.resolucao.por as string} informou que entrou, com o protocolo ${l.resolucao.protocolo as string}; aguardando o órgão mostrar${prazo}` : `enviada, aguardando confirmação pela distribuição${prazo}`, conclusiva_ate: limite?.toISOString() ?? null, dias_restantes: limite ? Math.max(0, diasEntre(diaEmBrasilia(agora), diaEmBrasilia(limite))) : null, protocolo_informado: l.resolucao?.saiu ? (l.resolucao.protocolo as string) : null, recusa: l.erro_codigo === 'RECUSADO' && l.codigo_externo ? { codigo_externo: l.codigo_externo as string, texto: l.erro_texto as string } : null, desde: desde.toISOString(), perguntado_em: l.perguntado_em ? new Date(l.perguntado_em as string).toISOString() : null, conferir_a_partir_de: new Date(desde.getTime() + espera_horas * 3_600_000).toISOString() }
  })
}

const ATO: Record<string, string> = { confirmada: 'confirmação da operação', desconhecida: 'desconhecimento da operação', nao_realizada: 'operação não realizada' }

/**
 * Manifestações desta nota que saíram, ficaram sem resposta e foram encerradas porque alguém disse que não
 * entraram e a SEFAZ da UF não as mostrou. Não é prova: o Ambiente Nacional pode ter a que a UF não tem.
 */
export async function enviosSemProva(tx: Tx, cliente_id: string, chave: string) {
  const linhas = await tx`
    select id, chave, terminado_em, duvida_encerrada as d from conexao_execucao
    where tipo = 'envio' and capacidade = 'nfe.manifestar' and cliente_id = ${cliente_id} and chave = any(${Object.keys(ATO).map((e) => `${chave}:${e}`)}) and duvida_encerrada is not null order by criado_em`
  return linhas.map((l) => {
    const evento = String(l.chave).split(':')[1]!
    const em = String(l.d.em)
    return {
      id: l.id as string, evento, encerrado_por: String(l.d.por), encerrado_em: em, recusa: (l.d.recusa ?? null) as string | null,
      frase: `Um envio de ${ATO[evento]!} desta nota ficou sem resposta e foi encerrado em ${dataBr(new Date(em))} por ${String(l.d.por)}${l.d.recusa ? ` (a SEFAZ da UF respondeu ${String(l.d.recusa)})` : ''}, sem prova de que não entrou`,
    }
  })
}

/**
 * Uma vez por dia: o aviso do que está perto do prazo. O pendente, uma vez por semana; o urgente, uma vez
 * por dia. A nota com um envio em dúvida sai dessas contas, mas o prazo dela corre do mesmo jeito: tem o
 * aviso próprio: por semana desde que faltam 30 dias, por dia nos últimos 10, e por semana depois que passou.
 */
export async function avisarPrazos(tx: Tx, agora: Date) {
  const hoje = diaEmBrasilia(agora)
  const segunda = diaEmBrasilia(new Date(agora.getTime() - ((new Date(hoje).getUTCDay() + 6) % 7) * DIA_MS))
  for (const m of await manifestacoesEmDuvida(tx, agora, 0, { prazo_em_dias: PENDENTE_DIAS })) {
    const limite = new Date(m.conclusiva_ate!)
    const passou = limite < agora
    const noFim = !passou && m.dias_restantes! <= URGENTE_DIAS
    // O que o órgão já respondeu não se esconde atrás de "ainda não confirmou".
    const resposta = m.recusa ? `e o órgão respondeu outra coisa sobre o que foi enviado: ${m.recusa.texto}` : 'e o órgão ainda não confirmou o que foi enviado.'
    await avisar(tx, {
      chave: `conclusiva-em-duvida:${m.id}:${noFim ? hoje : segunda}`, prioridade: noFim ? 'urgente' : 'alta', categoria: 'notas', cliente_id: m.cliente_id, setor_id: null,
      titulo: `Manifestação sem confirmação, com o prazo ${passou ? 'encerrado' : noFim ? 'no fim' : 'correndo'}: ${m.cliente}`,
      corpo: `NF-e ${m.numero ?? m.chave}: o prazo ${passou ? 'terminou' : 'termina'} em ${dataBr(limite)}, ${resposta} ${passou ? 'Se não entrou, o silêncio já vale como confirmação da operação: confira no portal e, se for o caso, procure a SEFAZ do estado.' : `Se não entrou, o silêncio vai valer como confirmação da operação. Confira no portal${noFim ? ' hoje' : ''} e diga em Configurações, Conectores, se entrou (com o protocolo) ou não.`}`,
    })
  }
  const notas = (n: number) => `${n} ${n === 1 ? 'nota' : 'notas'}`
  for (const c of await conclusivasPorCliente(tx, agora)) {
    const dia = c.proxima_data_limite ? new Date(c.proxima_data_limite).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : ''
    const naoReconhecidas = c.nao_reconhecidas - c.perdidas
    const base = { categoria: 'notas', cliente_id: c.cliente_id, setor_id: null }
    if (c.urgentes)
      await avisar(tx, { ...base, chave: `conclusiva-urgente:${c.cliente_id}:${hoje}`, prioridade: 'urgente', titulo: `${notas(c.urgentes)} sem manifestação conclusiva: ${c.cliente}`, corpo: `O primeiro prazo termina em ${dia}. ${naoReconhecidas ? `O cliente não reconhece ${naoReconhecidas === 1 ? 'uma delas' : `${naoReconhecidas} delas`}: sem o desconhecimento registrado, a operação conta como confirmada.` : 'Depois dele, o silêncio vale como confirmação da operação.'}` })
    if (c.perdidas) await avisar(tx, { ...base, chave: `conclusiva-perdida:${c.cliente_id}:${segunda}`, prioridade: 'alta', titulo: `Prazo perdido em ${notas(c.perdidas)} que o cliente não reconhece: ${c.cliente}`, corpo: 'O desconhecimento não foi registrado a tempo, ou a nota já tem outra manifestação. Procure a SEFAZ do estado.' })
    if (c.pendentes) await avisar(tx, { ...base, chave: `conclusiva-pendente:${c.cliente_id}:${segunda}`, prioridade: 'normal', titulo: `${notas(c.pendentes)} perto do prazo da manifestação: ${c.cliente}`, corpo: `Faltam menos de ${PENDENTE_DIAS} dias. Depois do prazo, o silêncio vale como confirmação da operação.` })
  }
}
