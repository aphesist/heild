import { emDia } from '@heild/cofre'
import { DUVIDA_AVISA_APOS_HORAS, FRASE_IMPEDIMENTO, semConsulta, type SemConsulta } from '@heild/conectores'
import { ErroHeild, type Tx } from '@heild/processos'
import { lerMarca, marca } from './marca.ts'
import { conclusivasPorCliente, EM_DUVIDA, enviosSemProva, manifestacoesEmDuvida, prazoDaConclusiva } from './prazo.ts'

/** Leituras sobre `nota`. Só SQL do escritório da transação (RLS); nenhuma fala com fora. */

const numero = (v: unknown) => Number(v ?? 0)
/** Documentos que ainda faltam buscar, por cursor: o máximo possível, porque nem todo número tem documento. */
const FALTAM = (tx: Tx) => tx`left join lateral (select sum(l.proximo - l.de + 1) filter (where l.situacao = 'aberta')::float8 as faltam, min(l.proxima_em) filter (where l.situacao = 'aberta') as lacuna_em, max(l.ultima_falha_texto) filter (where l.situacao = 'aberta') as lacuna_falha,
    max(l.terminada_em) filter (where l.situacao = 'expirada') as perdeu_em from conexao_lacuna l where l.escritorio_id = k.escritorio_id and l.conexao_id = k.conexao_id and l.capacidade = k.capacidade and l.alvo = k.alvo and l.situacao in ('aberta', 'expirada')) g on true`
/** Em que ambiente do órgão a captura está. No de teste nada do que chega vale, e isso tem de aparecer. */
const AMBIENTE = (tx: Tx) => tx`(select a.ambiente from conexao a where a.escritorio_id = k.escritorio_id and a.id = k.conexao_id) as ambiente`
/** A SEFAZ só devolve o que recebeu nos últimos 90 dias (NT 2014.002). */
export const GUARDA_DO_ORGAO_DIAS = 90
const foraDaGuarda = (em: Date) => new Date(em.getTime() - GUARDA_DO_ORGAO_DIAS * 86_400_000)

/**
 * O que o órgão recebeu e apagou sem que a Heild consultasse: antes do começo (a guarda contada da
 * primeira consulta, não do dia em que o certificado chegou), nos intervalos sem consulta, e agora mesmo,
 * se a captura está parada há mais tempo que a guarda.
 */
function perdidos(k: Record<string, any>, agora: Date): { de: Date | null; ate: Date }[] {
  if (k.capacidade === DOCUMENTOS.nfse.capacidade) return []
  const aberto = semConsulta({ guarda_dias: GUARDA_DO_ORGAO_DIAS }, k.ultima_consulta_em, agora)
  const trechos = [
    { de: null, ate: foraDaGuarda(k.primeira_consulta_em ? new Date(k.primeira_consulta_em) : agora) },
    ...[...((k.buracos ?? []) as SemConsulta[]), ...(aberto ? [aberto] : [])].map((b) => ({ de: new Date(b.de), ate: new Date(b.ate) })),
    // Trecho da fila que ficou por ler e o órgão já não guarda: do dia em que estávamos em dia até onde a guarda começava.
    ...((k.expiradas ?? []) as { de: string | null; ate: string }[]).map((x) => ({ de: x.de ? new Date(x.de) : null, ate: foraDaGuarda(new Date(x.ate)) })),
  ]
  return trechos.filter((t) => !t.de || t.de < t.ate)
}

export const DOCUMENTOS = { nfe: { conector: 'nfe_distribuicao', capacidade: 'nfe.distribuir', nome: 'NF-e' }, cte: { conector: 'cte_distribuicao', capacidade: 'cte.distribuir', nome: 'CT-e' }, nfse: { conector: 'adn_nfse', capacidade: 'nfse.distribuir', nome: 'NFS-e' } } as const
export type Documento = keyof typeof DOCUMENTOS
/** A captura do escritório, que traz as saídas de todos os clientes: um cursor só, sem cliente. */
const AUTXML = 'nfe.distribuir_autxml'

export interface FiltroNotas {
  cliente_id: string
  competencia?: string
  modelo?: Documento
  situacao?: string
  busca?: string
  depois_de?: string
}

const LINHAS = 20

/** Totais do filtro e 20 linhas, da mais nova para a mais velha. O XML nunca sai por aqui. */
export async function listarNotas(tx: Tx, agora: Date, sentido: 'entrada' | 'saida', f: FiltroNotas) {
  const de = lerMarca(f.depois_de)
  const busca = f.busca ? `%${f.busca.replaceAll(/[\\%_]/g, '\\$&')}%` : null
  const onde = tx`cliente_id = ${f.cliente_id} and sentido = ${sentido}
    and (${f.competencia ?? null}::text is null or competencia = ${f.competencia ?? null}) and (${f.modelo ?? null}::text is null or modelo = ${f.modelo ?? null}) and (${f.situacao ?? null}::text is null or situacao = ${f.situacao ?? null})
    and (${busca}::text is null or ${sentido === 'entrada' ? tx`emitente_nome` : tx`destinatario_nome`} ilike ${busca} or numero = ${f.busca ?? null} or chave = ${f.busca ?? null})`
  const linhas = await tx`
    select id, modelo, chave, numero, serie, emitida_em, competencia, emitente_nome, emitente_documento, destinatario_nome, destinatario_documento, valor_centavos, situacao, completude, manifestacao, aprovacao_a_conferir, papel, conclusiva_ate, nao_reconhecida_em, ${EM_DUVIDA(tx)} as aguardando
    from nota n where ${onde} and (${de?.[0] ?? null}::timestamptz is null or (emitida_em, id) < (${de?.[0] ?? null}::timestamptz, ${de?.[1] ?? null}::text)) order by emitida_em desc, id desc limit ${LINHAS + 1}`
  const pagina = linhas.slice(0, LINHAS)
  const ultima = pagina.at(-1)
  // Os totais são do filtro inteiro e só vão na primeira página.
  const totais = de ? null : await tx`select modelo, count(*)::int as quantidade, coalesce(sum(valor_centavos) filter (where situacao = 'autorizada'), 0) as valor_centavos, count(*) filter (where situacao <> 'autorizada')::int as canceladas, count(*) filter (where completude = 'resumo')::int as so_resumo from nota where ${onde} group by modelo order by modelo`
  return {
    ...(totais ? { totais: totais.map((t) => ({ modelo: t.modelo, quantidade: t.quantidade, valor_centavos: numero(t.valor_centavos), canceladas: t.canceladas, so_resumo: t.so_resumo })) } : {}),
    notas: pagina.map(({ emitida_em, valor_centavos, emitente_nome, emitente_documento, destinatario_nome, destinatario_documento, conclusiva_ate, nao_reconhecida_em, aguardando, ...l }) => ({ ...l, conclusiva: prazoDaConclusiva({ ...l, conclusiva_ate, nao_reconhecida_em, aguardando } as never, agora), emitida_em: (emitida_em as Date).toISOString(), valor_centavos: numero(valor_centavos), outra_parte: sentido === 'entrada' ? { nome: emitente_nome, documento: emitente_documento } : { nome: destinatario_nome, documento: destinatario_documento } })),
    proximo: linhas.length > LINHAS && ultima ? marca(ultima.emitida_em as Date, ultima.id as string) : null,
  }
}

export async function obterNota(tx: Tx, agora: Date, id: string) {
  const [n] = await tx`select n.*, ${EM_DUVIDA(tx)} as aguardando from nota n where id = ${id}`
  if (!n) throw new ErroHeild('NAO_ENCONTRADO', 'Nota não encontrada.', 'nota_id')
  const eventos = await tx`select tipo, sequencia, descricao, registrado_em, protocolo from nota_evento where cliente_id = ${n.cliente_id} and chave = ${n.chave} order by registrado_em nulls first, sequencia limit 50`
  const { escritorio_id: _, item_id, valor_centavos, aguardando, conclusiva_ate, ...resto } = n
  return { ...resto, valor_centavos: numero(valor_centavos), original_guardado: Boolean(item_id), conclusiva: prazoDaConclusiva({ ...resto, conclusiva_ate, aguardando } as never, agora), eventos: eventos.map((e) => ({ ...e })), envios_sem_prova: await enviosSemProva(tx, n.cliente_id as string, n.chave as string) }
}

/**
 * Completude da competência (NFE-020 a 022): buracos na numeração das saídas, resumos sem o XML
 * inteiro, trecho que a SEFAZ pulou e, quando informada, a receita declarada contra a das notas.
 */
export async function verificarCompletude(tx: Tx, agora: Date, e: { cliente_id: string; competencia: string; receita_declarada_centavos?: number }) {
  // Mês fechado só está completo se alguém consultou o órgão depois que ele acabou.
  const [ano, mes] = e.competencia.split('-').map(Number) as [number, number]
  const [inicio, fim] = [new Date(Date.UTC(ano, mes - 1, 1, 3)), new Date(Date.UTC(ano, mes, 1, 3))]
  // A série continua de um mês para o outro: o último número anterior entra na conta.
  const buracos = await tx`
    with s as (select distinct modelo, coalesce(serie, '') as serie, numero::bigint as n, competencia from nota where cliente_id = ${e.cliente_id} and sentido = 'saida' and papel in ('emitente', 'prestador') and competencia <= ${e.competencia} and numero ~ '^\\d{1,15}$'),
      m as (select modelo, serie, n, competencia, lag(n) over (partition by modelo, serie order by n) as anterior from s)
    select modelo, serie, (anterior + 1)::text as de, (n - 1)::text as ate, (n - anterior - 1)::float8 as faltam from m where competencia = ${e.competencia} and n > anterior + 1 order by modelo, serie, n limit 51`
  const [t] = await tx`
    select count(*)::int as notas, count(*) filter (where completude = 'resumo' and situacao = 'autorizada')::int as so_resumo, count(*) filter (where sentido = 'saida' and modelo = 'nfe' and origem = 'nfe_autxml')::int as pelo_autxml,
      coalesce(sum(valor_centavos) filter (where sentido = 'saida' and situacao = 'autorizada'), 0) as saidas, coalesce(sum(valor_centavos) filter (where sentido = 'entrada' and situacao = 'autorizada'), 0) as entradas
    from nota where cliente_id = ${e.cliente_id} and competencia = ${e.competencia}`
  // A saída não vem pela captura do cliente (a SEFAZ não devolve a nota a quem a emitiu): vem pela do
  // escritório, que é uma só. Sem ela em dia, o mês não está completo, mesmo sem buraco na numeração.
  const cursores = await tx`
    select k.cliente_id, k.capacidade, k.situacao, k.motivo, k.primeira_consulta_em, k.ultima_consulta_em, k.buracos, k.ultimo_sucesso_em, k.ultima_falha_texto, g.faltam, ${AMBIENTE(tx)},
      (select jsonb_agg(jsonb_build_object('de', l.em_dia_ate, 'ate', l.terminada_em) order by l.terminada_em) from conexao_lacuna l where l.escritorio_id = k.escritorio_id and l.conexao_id = k.conexao_id and l.capacidade = k.capacidade and l.alvo = k.alvo and l.situacao = 'expirada') as expiradas
    from conexao_cursor k ${FALTAM(tx)} where k.cliente_id = ${e.cliente_id} or (k.cliente_id is null and k.capacidade = ${AUTXML}) order by k.cliente_id is null, k.capacidade`
  const alertas: string[] = []
  if (!cursores.some((c) => c.cliente_id)) alertas.push('Nenhuma captura automática ligada para este cliente.')
  if (!cursores.some((c) => c.capacidade === AUTXML)) alertas.push('NF-e de saída: a captura do escritório (autXML) não está ligada, então nota emitida pode faltar sem aviso. Falta o e-CNPJ do escritório.')
  for (const c of cursores) {
    const doc = c.capacidade === AUTXML ? 'NF-e de saída (autXML do escritório)' : (Object.values(DOCUMENTOS).find((d) => d.capacidade === c.capacidade)?.nome ?? c.capacidade)
    if (c.ambiente === 'teste') alertas.push(`Captura de ${doc} no ambiente de teste: o que chega dela não são as notas de verdade.`)
    if (c.situacao !== 'ativo') alertas.push(`Captura de ${doc} parada: ${causaDaParada(c)}.`)
    else if (!c.ultimo_sucesso_em || new Date(c.ultimo_sucesso_em) < fim) alertas.push(`A captura de ${doc} ainda não consultou o órgão depois do fim do mês.`)
    if (c.faltam) alertas.push(`${doc}: até ${numero(c.faltam).toLocaleString('pt-BR')} documentos passaram pela fila do órgão sem chegar aqui e estão sendo buscados um a um.`)
    // O que o órgão já não guarda não chega mais por aqui: quem fecha o mês precisa saber, e trazer o XML de outro lugar.
    for (const p of perdidos(c, agora).filter((p) => p.ate > inicio && (!p.de || p.de < fim)))
      alertas.push(`${doc}: o órgão só guarda ${GUARDA_DO_ORGAO_DIAS} dias. O que ele recebeu ${p.de ? `entre ${dia.format(p.de)} e ${dia.format(p.ate)}` : `antes de ${dia.format(p.ate)}`} pode não ter chegado aqui; peça os XML ao cliente e confira.`)
  }
  const saidas = numero(t!.saidas)
  const diferenca = e.receita_declarada_centavos === undefined ? null : e.receita_declarada_centavos - saidas
  // O que falta nas saídas pode não deixar sinal nenhum: a receita declarada é a única prova de que estão todas.
  const saidas_completas = diferenca === 0
  if (diferenca === null) alertas.push('Saídas: sem a receita declarada do mês, não dá para afirmar que estão completas. A última nota emitida pode faltar sem deixar buraco na numeração.')
  if (!saidas_completas && !t!.pelo_autxml && cursores.some((c) => c.capacidade === AUTXML)) alertas.push('Nenhuma NF-e de saída deste cliente chegou pela captura do escritório neste mês. Ou ele não emitiu, ou o emissor dele não informa o CNPJ do escritório (autXML): confira com o cliente.')
  const lista = buracos.slice(0, 50).map((b) => ({ ...b }))
  return {
    competencia: e.competencia, completa: !lista.length && !t!.so_resumo && !alertas.length && saidas_completas, saidas_completas,
    notas: t!.notas, entradas_centavos: numero(t!.entradas), saidas_centavos: saidas,
    /** Número que falta pode ter sido inutilizado: a pessoa confere antes de cobrar o cliente. */
    buracos: lista, mais_buracos: buracos.length > 50, so_resumo: t!.so_resumo, alertas,
    receita: diferenca === null ? null : { declarada_centavos: e.receita_declarada_centavos, notas_centavos: saidas, diferenca_centavos: diferenca },
  }
}

type SituacaoCaptura = 'ok' | 'pendente' | 'esperando_primeira' | 'com_falha' | 'parada' | 'desligada'
const hora = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
const dia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })

function quando(d: Date, agora: Date) {
  const dias = Math.floor((agora.getTime() - d.getTime()) / 86_400_000)
  return dia.format(d) === dia.format(agora) ? `hoje ${hora.format(d)}` : dias < 2 ? `${dia.format(d)} ${hora.format(d)}` : `há ${dias} dias`
}

const causaDaParada = (k: Record<string, any>) =>
  k.motivo === 'ensaio' ? minuscula(FRASE_IMPEDIMENTO.ensaio) : ((k.ultima_falha_texto as string | null)?.replace(/\.$/, '') ?? (k.motivo === 'outro_sistema' ? minuscula(FRASE_IMPEDIMENTO.outro_sistema) : k.motivo === 'credencial' ? 'falta um certificado ativo' : 'sem resposta do órgão'))
const minuscula = (s: string) => s[0]!.toLowerCase() + s.slice(1).replace(/\.$/, '')

/** "captura ok hoje 03:12 · NSU 18.442", "parada há 2 dias: certificado vencido" (08, ficha da captura). */
export function fraseDaCaptura(k: Record<string, any>, agora: Date): { situacao: SituacaoCaptura; ambiente: 'producao' | 'teste'; frase: string } {
  const r = fraseDoEstado(k, agora)
  // Qualquer que seja o estado, no ambiente de teste a captura não traz nota de verdade.
  return k.ambiente === 'teste' ? { ...r, ambiente: 'teste', frase: `ambiente de teste, sem nota de verdade: ${r.frase}` } : { ...r, ambiente: 'producao' }
}

function fraseDoEstado(k: Record<string, any>, agora: Date): { situacao: SituacaoCaptura; frase: string } {
  const nsu = k.cursor?.ult_nsu ?? k.cursor?.nsu
  const ate = nsu !== undefined && String(nsu) !== '0' ? ` · NSU ${BigInt(nsu as string).toLocaleString('pt-BR')}` : ''
  const ultimo = k.ultimo_sucesso_em as Date | null
  const causa = (k.ultima_falha_texto as string | null)?.replace(/\.$/, '') ?? null
  if (k.situacao === 'pausado' && k.motivo === 'escritorio') return { situacao: 'desligada', frase: 'desligada pelo escritório' }
  if (k.situacao !== 'ativo') return { situacao: 'parada', frase: `parada${ultimo ? ` desde ${quando(ultimo, agora)}` : ''}: ${causaDaParada(k)}` }
  if (k.ultima_falha_codigo) return { situacao: 'com_falha', frase: `tentando de novo ${quando(k.proxima_em as Date, agora)}: ${causa}` }
  // Em dia no que é novo, mas com trecho por buscar: não está completa, e a tela precisa dizer.
  if (k.faltam) return { situacao: 'pendente', frase: `faltam até ${numero(k.faltam).toLocaleString('pt-BR')} documentos que passaram sem ser lidos; buscando um a um${k.lacuna_falha ? ` (${minuscula(k.lacuna_falha as string)})` : ''}` }
  if (!ultimo) return { situacao: 'esperando_primeira', frase: 'primeira consulta na fila' }
  return { situacao: 'ok', frase: `captura ok ${quando(ultimo, agora)}${ate}` }
}

export async function saudeDaCaptura(tx: Tx, agora: Date, f: { cliente_id?: string; so_com_problema?: boolean; depois_de?: string; carteira?: string[] | null }) {
  const linhas = await tx`
    select k.*, x.ambiente, c.nome as cliente, g.faltam, g.lacuna_em, g.lacuna_falha, g.perdeu_em from conexao_cursor k ${FALTAM(tx)} join conexao x on x.escritorio_id = k.escritorio_id and x.id = k.conexao_id left join cliente c on c.escritorio_id = k.escritorio_id and c.id = k.cliente_id
    where x.conector_id = any(${[...new Set(Object.values(DOCUMENTOS).map((d) => d.conector))]}) and (${f.cliente_id ?? null}::text is null or k.cliente_id = ${f.cliente_id ?? null})
      and (not ${f.so_com_problema ?? false} or k.situacao = 'morta' or k.motivo in ('credencial', 'outro_sistema', 'ensaio') or g.faltam > 0 or k.ultima_falha_codigo is not null or x.ambiente = 'teste')
      and (${f.depois_de ?? null}::text is null or k.alvo || ':' || k.capacidade > ${f.depois_de ?? null})
      and (${f.carteira ?? null}::text[] is null or k.cliente_id is null or k.cliente_id = any(${f.carteira ?? null})) order by k.alvo || ':' || k.capacidade limit 101`
  const pagina = linhas.slice(0, 100)
  const ultima = pagina.at(-1)
  return {
    capturas: pagina.map((k) => ({ cliente_id: k.cliente_id, cliente: k.cliente ?? 'Escritório (autXML)', capacidade: k.capacidade, ...fraseDaCaptura(k, agora), ultimo_sucesso_em: k.ultimo_sucesso_em, proxima_em: k.proxima_em, pode_consultar_em: emDia(k.nao_antes_de, agora) ? k.nao_antes_de : null, faltam: numero(k.faltam), busca_em: k.lacuna_em ?? null,
      /** Houve trecho que o órgão já não guarda: o que ele recebeu antes desta data pode não ter chegado. */
      perdidos_antes_de: k.perdeu_em ? foraDaGuarda(new Date(k.perdeu_em as string)) : null,
      /** Trechos em que ninguém consultou por mais tempo do que o órgão guarda. */
      sem_consulta: perdidos(k, agora).flatMap((p) => (p.de ? [{ de: p.de.toISOString(), ate: p.ate.toISOString() }] : [])), documentos: numero(k.itens_total), codigo: k.ultima_falha_codigo })),
    // Só na primeira página: são do filtro inteiro, não da captura.
    ...(f.depois_de ? {} : { conclusivas: await conclusivasPorCliente(tx, agora, f), manifestacoes_em_duvida: await manifestacoesEmDuvida(tx, agora, DUVIDA_AVISA_APOS_HORAS, f) }),
    proximo: linhas.length > 100 && ultima ? `${ultima.alvo as string}:${ultima.capacidade as string}` : null,
  }
}

/** Por documento: o caminho da captura, a credencial que ele usa e quanto cobre (NFE-001, NFE-003; 08, 6.1). */
export async function perfilDeCaptura(tx: Tx, agora: Date, cliente_id: string) {
  const [cliente] = await tx`select documento from cliente where id = ${cliente_id}`
  if (!cliente) throw new ErroHeild('NAO_ENCONTRADO', 'Cliente não encontrado.', 'cliente_id')
  const cursores = await tx`select k.capacidade, ${AMBIENTE(tx)}, k.situacao, k.motivo, k.cursor, k.ultimo_sucesso_em, k.ultima_falha_codigo, k.ultima_falha_texto, k.proxima_em, g.faltam, g.lacuna_falha from conexao_cursor k ${FALTAM(tx)} where k.cliente_id = ${cliente_id} and k.capacidade = any(${Object.values(DOCUMENTOS).map((d) => d.capacidade)})`
  const [autxml] = await tx`select ${AMBIENTE(tx)}, k.situacao, k.motivo, k.cursor, k.ultimo_sucesso_em, k.ultima_falha_codigo, k.ultima_falha_texto, k.proxima_em, g.faltam, g.lacuna_falha from conexao_cursor k ${FALTAM(tx)} where k.capacidade = 'nfe.distribuir_autxml' and k.cliente_id is null limit 1`
  const [a1] = await tx`select id, valido_ate from credencial where cliente_id = ${cliente_id} and tipo = 'a1_cliente' and situacao = 'ativa' limit 1`
  const desde = new Date(agora.getTime() - 90 * 86_400_000)
  const [s] = await tx`
    select count(*)::int as notas, count(*) filter (where origem = 'nfe_autxml')::int as autxml, coalesce(sum(vao), 0)::float8 as faltam from (
      select origem, greatest(numero::bigint - lag(numero::bigint) over (partition by serie order by numero::bigint) - 1, 0) as vao
      from nota where cliente_id = ${cliente_id} and modelo = 'nfe' and sentido = 'saida' and papel = 'emitente' and emitida_em > ${desde} and numero ~ '^\\d{1,15}$') x`
  const peloA1 = (doc: Documento) => {
    const k = cursores.find((c) => c.capacidade === DOCUMENTOS[doc].capacidade)
    if (k && a1) return { caminho: 'a1_cliente' as const, credencial_id: a1.id as string, ...fraseDaCaptura(k, agora) }
    return { caminho: null, credencial_id: null, situacao: 'pendente' as const, frase: 'falta o certificado A1 do cliente' }
  }
  const entradas = peloA1('nfe'), cte = peloA1('cte'), nfse = peloA1('nfse')
  // A distribuição não devolve a nota a quem a emitiu: a saída vem do autXML do escritório.
  const cobertura = s!.notas ? Math.round((s!.autxml / (s!.notas + Number(s!.faltam))) * 100) : null
  const saidas = autxml
    ? { caminho: 'autxml_escritorio' as const, credencial_id: null, ...fraseDaCaptura(autxml, agora), cobertura_percentual: cobertura }
    : { caminho: null, credencial_id: null, situacao: 'pendente' as const, frase: 'falta o e-CNPJ do escritório e o CNPJ dele no autXML do emissor', cobertura_percentual: null }
  const bem = (c: { situacao: string; ambiente?: string }) => c.ambiente !== 'teste' && (c.situacao === 'ok' || c.situacao === 'esperando_primeira')
  return {
    documentos: [
      { documento: 'nfe_entrada', ...entradas },
      { documento: 'nfe_saida', ...saidas },
      { documento: 'cte', ...cte },
      { documento: 'nfse', ...nfse },
    ],
    /** Entradas de NF-e só chegam pelo certificado do cliente: sem ele, é a pendência a abrir. */
    precisa_de_a1: !a1,
    a1_vence_em: a1?.valido_ate ?? null,
    frase: [`NF-e entradas: ${a1 ? `A1 ${bem(entradas) ? 'ativo' : entradas.frase}` : 'A1 pendente'}`, `saídas: ${autxml ? (autxml.ambiente === 'teste' ? 'autXML no ambiente de teste' : cobertura === null ? 'autXML sem notas ainda' : `autXML em ${cobertura}% das notas`) : 'autXML pendente'}`, `NFS-e: ${a1 ? (bem(nfse) ? 'A1 ativo' : nfse.frase) : 'A1 pendente'}`].join(' · '),
  }
}
