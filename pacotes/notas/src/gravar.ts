import { createHash } from 'node:crypto'
import { avisar, EVENTOS_NFE, soDocumento } from '@heild/cofre'
import { raizDoCnpj } from '@heild/dominio'
import { aprovacoesDoEnvio, donoDoEnvio, quemCuida, saidaDaMarca, type FacilidadesProcessamento, type ItemGuardado, type ResultadoProcessamento } from '@heild/conectores'
import type { Tx } from '@heild/processos'
import { lerDocumento, type EventoLido, type NotaLida } from './documentos.ts'
import { conclusivaAte, diaEmBrasilia } from './prazo.ts'

/**
 * A porta do armazenamento (E2): recebe o XML original e devolve o id do documento da plataforma.
 * Sem ela, o original fica no item bruto da captura, com o mesmo hash.
 */
export type DepositarOriginal = (tx: Tx, o: { escritorio_id: string; cliente_id: string; nota_id: string; modelo: string; chave: string; competencia: string; xml: Buffer; hash: string }) => Promise<string | null>

interface Cliente {
  id: string
  documento: string
}

const raiz = (d: string) => raizDoCnpj(d) ?? d

/** Em que papel o cliente aparece no documento: primeiro o CNPJ inteiro, depois a mesma raiz. */
function papelDe(n: NotaLida, documento: string): string | null {
  return (n.partes.find((p) => p.documento === documento) ?? n.partes.find((p) => raiz(p.documento) === raiz(documento)))?.papel ?? null
}

/** Quem emite vende (saída); na NF-e de entrada (`tpNF` 0), quem emite é quem recebe a mercadoria. */
const sentidoDe = (n: NotaLida, papel: string) => ((papel === 'emitente' || papel === 'prestador') !== n.invertida ? 'saida' : 'entrada')

export async function processarDocumento(item: ItemGuardado, f: FacilidadesProcessamento, o: { origem: string; depositar?: DepositarOriginal }): Promise<ResultadoProcessamento> {
  const lido = lerDocumento(item.tipo, item.conteudo.toString('utf8'))
  if (!lido) return { situacao: 'ignorado' }
  const clientes = await donosDe(f.tx, item.cliente_id, lido)
  if (!clientes.length) return { situacao: 'ignorado' }
  let novo = false
  let ref: string | null = null
  for (const c of clientes) {
    const r = lido.oque === 'nota' ? await gravarNota(f, item, c, lido, o) : await gravarEvento(f, item, c, lido)
    novo ||= r.novo
    ref ??= r.ref
  }
  return { situacao: novo ? 'novo' : 'duplicado', ref }
}

/** O cliente do cursor; no certificado do escritório (autXML), os clientes que participam do documento. */
async function donosDe(tx: Tx, cliente_id: string | null, lido: NotaLida | EventoLido): Promise<Cliente[]> {
  if (cliente_id) {
    const [c] = await tx`select id, documento from cliente where id = ${cliente_id}`
    return c ? [{ id: c.id, documento: soDocumento(c.documento) }] : []
  }
  const linhas =
    lido.oque === 'nota'
      ? await tx`select id, documento from cliente where upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) = any(${lido.partes.map((p) => p.documento)}) and arquivado_em is null`
      : await tx`select c.id, c.documento from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id where n.chave = ${lido.chave}`
  return linhas.map((c) => ({ id: c.id, documento: soDocumento(c.documento) }))
}

async function gravarNota(f: FacilidadesProcessamento, item: ItemGuardado, c: Cliente, n: NotaLida, o: { origem: string; depositar?: DepositarOriginal }): Promise<{ novo: boolean; ref: string }> {
  const { tx } = f
  // O resumo só vem para quem não é o emitente: sem outro papel, é o destinatário.
  const papel = n.completude === 'resumo' && papelDe(n, c.documento) === null ? 'destinatario' : (papelDe(n, c.documento) ?? 'autorizado')
  const hash = createHash('sha256').update(item.conteudo).digest('hex')
  const destinatario = n.completude === 'resumo' ? { documento: c.documento, nome: null } : n.destinatario
  const dados = {
    papel, sentido: sentidoDe(n, papel), completude: n.completude, numero: n.numero, serie: n.serie, emitida_em: n.emitida_em, competencia: n.competencia, autorizada_em: n.autorizada_em,
    // Sem a data da autorização, vale a da emissão, que vem antes: o prazo nunca aparece maior do que é.
    conclusiva_ate: n.modelo === 'nfe' && papel === 'destinatario' ? conclusivaAte(n.autorizada_em ?? n.emitida_em) : null,
    emitente_documento: n.emitente.documento, emitente_nome: n.emitente.nome, destinatario_documento: destinatario.documento, destinatario_nome: destinatario.nome,
    valor_centavos: n.valor_centavos, tributos: tx.json(n.tributos as never), detalhe: tx.json(n.detalhe as never), protocolo: n.protocolo, item_id: item.id, hash_xml: hash, origem: o.origem, nsu: item.id_externo,
  }
  const [criada] = await tx`insert into nota ${tx({ escritorio_id: item.escritorio_id, cliente_id: c.id, modelo: n.modelo, chave: n.chave, situacao: n.situacao, ...dados } as never)} on conflict (escritorio_id, cliente_id, chave) do nothing returning id`
  const [atual] = await tx`select id, completude, situacao, documento_id from nota where cliente_id = ${c.id} and chave = ${n.chave} for update`
  const id = atual!.id as string
  let novo = Boolean(criada)
  if (!criada && atual!.completude === 'resumo' && n.completude === 'completa') {
    // O XML inteiro substitui o resumo; a situação já conhecida (cancelada) não volta atrás.
    await tx`update nota set ${tx(dados as never)} where id = ${id}`
    novo = true
  }
  if (n.situacao !== 'autorizada' && atual!.situacao === 'autorizada') await tx`update nota set situacao = ${n.situacao} where id = ${id}`
  // O evento pode ter chegado antes da nota.
  if (criada) for (const e of await tx`select tipo from nota_evento where cliente_id = ${c.id} and chave = ${n.chave} order by registrado_em nulls first`) await aplicarEvento(tx, c.id, n.chave, n.modelo, e.tipo as string)
  if (novo && n.completude === 'completa' && o.depositar) {
    const documento_id = await o.depositar(tx, { escritorio_id: item.escritorio_id, cliente_id: c.id, nota_id: id, modelo: n.modelo, chave: n.chave, competencia: n.competencia, xml: item.conteudo, hash })
    if (documento_id) await tx`update nota set documento_id = ${documento_id} where id = ${id}`
  }
  return { novo, ref: id }
}

export const NOME_CONCLUSIVA: Record<string, string> = { [EVENTOS_NFE.confirmada.tipo]: 'confirmação da operação', [EVENTOS_NFE.desconhecida.tipo]: 'desconhecimento da operação', [EVENTOS_NFE.nao_realizada.tipo]: 'operação não realizada' }

/**
 * A SEFAZ tem o mesmo ato, mas não é o que o último pedido enviou: é de um pedido anterior que chegou depois,
 * ou de outro programa. O ato vale, e nada mais sai; quem pediu precisa saber que o texto registrado é o outro.
 */
export async function avisarDeOutro(r: { chave: string; tipo: string; cliente_id: string; envio: { cartao_id: string | null } | null; registrada: string | null; pedido: { cartao_id: string | null; justificativa: string | null }; pessoa_id?: string | null }, f: FacilidadesProcessamento) {
  if (!r.envio || (r.envio.cartao_id !== null && r.envio.cartao_id === r.pedido.cartao_id)) return
  const [n] = await f.tx`select n.numero, c.nome from cliente c left join nota n on n.escritorio_id = c.escritorio_id and n.cliente_id = c.id and n.chave = ${r.chave} where c.id = ${r.cliente_id}`
  const outroTexto = r.tipo === EVENTOS_NFE.nao_realizada.tipo && r.registrada !== r.pedido.justificativa
  await avisar(f.tx, {
    chave: `manifestacao-de-outro:${r.chave}:${r.tipo}`, prioridade: outroTexto ? 'alta' : 'normal', categoria: 'notas', cliente_id: r.cliente_id, setor_id: null, para: await quemCuida(f.tx, { setor: 'notas', cartao_id: r.pedido.cartao_id, pessoa_id: r.pessoa_id ?? null }),
    titulo: `A SEFAZ já tinha esta manifestação: ${(n?.nome as string | undefined) ?? 'cliente'}`,
    corpo: `NF-e ${(n?.numero as string | null) ?? r.chave}: a ${NOME_CONCLUSIVA[r.tipo]} registrada lá é ${r.envio.cartao_id ? 'a de um pedido anterior desta nota' : 'de fora da Heild'}, e não a do último pedido.${outroTexto ? ` A justificativa que vale é a de lá: "${r.registrada ?? 'não informada'}".` : ''}`,
  })
}

const quando = (d: Date | null) => (d ? ` (${diaEmBrasilia(d).split('-').reverse().join('/')})` : ', sem data')

/**
 * O que se pediu está na SEFAZ, e depois dele entrou o contrário: vale o último. A nota sai dos alarmes do
 * prazo, então é por aqui que se sabe.
 */
export async function avisarContrario(r: { chave: string; cliente_id: string; tipo: string; outras: { tipo: string; em: Date | null }[]; cartao_id: string | null; pessoa_id: string | null; deFora: boolean }, f: FacilidadesProcessamento) {
  const [n] = await f.tx`select n.numero, c.nome from cliente c left join nota n on n.escritorio_id = c.escritorio_id and n.cliente_id = c.id and n.chave = ${r.chave} where c.id = ${r.cliente_id}`
  await avisar(f.tx, {
    chave: `manifestacao-contraria:${r.chave}:${r.tipo}:${[...new Set(r.outras.map((o) => o.tipo))].sort().join(',')}`, prioridade: 'urgente', categoria: 'notas', cliente_id: r.cliente_id, setor_id: null, para: await quemCuida(f.tx, { setor: 'notas', cartao_id: r.cartao_id, pessoa_id: r.pessoa_id }),
    titulo: `Outra manifestação entrou depois da que foi pedida: ${(n?.nome as string | undefined) ?? 'cliente'}`,
    corpo: `NF-e ${(n?.numero as string | null) ?? r.chave}: a ${NOME_CONCLUSIVA[r.tipo]} ${r.deFora ? 'está na SEFAZ' : 'chegou à SEFAZ'}, mas consta lá também: ${r.outras.map((o) => `${NOME_CONCLUSIVA[o.tipo] ?? o.tipo}${quando(o.em)}`).join(' e ')}. Vale a que foi registrada por último. Confira com o cliente quem registrou; se não é essa que deve valer, procure a SEFAZ do estado.`,
  })
}

async function gravarEvento(f: FacilidadesProcessamento, item: ItemGuardado, c: Cliente, e: EventoLido): Promise<{ novo: boolean; ref: string | null }> {
  const { tx } = f
  const [novo] = await tx`
    insert into nota_evento (escritorio_id, cliente_id, chave, tipo, sequencia, descricao, registrado_em, protocolo, item_id)
    values (${item.escritorio_id}, ${c.id}, ${e.chave}, ${e.tipo}, ${e.sequencia}, ${e.descricao}, ${e.registrado_em}, ${e.protocolo}, ${item.id})
    on conflict (escritorio_id, cliente_id, chave, tipo, sequencia) do update set registrado_em = excluded.registrado_em, protocolo = coalesce(excluded.protocolo, nota_evento.protocolo), descricao = coalesce(excluded.descricao, nota_evento.descricao), item_id = excluded.item_id
      where nota_evento.registrado_em is null and excluded.registrado_em is not null returning xmax = 0 as inserido`
  // O resumo do evento chega antes e não diz qual envio é: o inteiro, que vem depois, ainda acerta o recibo.
  if (!novo && !(e.marca && e.modelo === 'nfe' && CONCLUSIVA[e.tipo])) return { novo: false, ref: null }
  // O que já estava aqui sem data ganhou a do órgão: a ordem entre as conclusivas pode ter mudado.
  const nota = novo ? await aplicarEvento(tx, c.id, e.chave, e.modelo, e.tipo) : null
  // A manifestação que ficou em dúvida (o envio caiu no meio) se resolve com o próprio evento: ele entrou.
  const conclusiva = e.modelo === 'nfe' ? CONCLUSIVA[e.tipo] : undefined
  if (conclusiva) {
    // O que já estava concluído sem se saber qual envio entrou (o 573 não diz) também se acerta aqui.
    const [l] = await tx`
      select id, saidas, situacao, pode_ter_saido, cartao_id, entrada from conexao_execucao
      where conexao_id = ${item.conexao_id} and capacidade = 'nfe.manifestar' and chave = ${`${e.chave}:${conclusiva}`} and cliente_id = ${c.id} and (pode_ter_saido or duvida_encerrada is not null or (situacao = 'ok' and resposta ->> 'marca' is null)) for update`
    // O recibo é do pedido que enviou, que pode não ser o último: a linha volta a ser a dele.
    const chegou = saidaDaMarca(l?.saidas, e.marca)
    // Saiu e não há registro do quê: é de antes de a Heild guardar isto, e não se diz de quem é.
    const { envio } = l && !(l.saidas as unknown[]).length ? {} : donoDoEnvio(l?.saidas, e.marca)
    if (l && (l.situacao !== 'ok' || e.marca))
      await tx`
        update conexao_execucao set situacao = 'ok', pode_ter_saido = false, duvida_encerrada = null, recusas_vistas = '{}', resolucao = null, ultima_resposta = null, erro_codigo = null, erro_texto = null, codigo_externo = null, proxima_em = null, em_execucao_ate = null, terminado_em = ${f.agora()},
          resposta = ${tx.json({ protocolo: e.protocolo, registrado_em: e.registrado_em?.toISOString() ?? null, repetido: true, marca: e.marca, justificativa: e.justificativa, ...(envio ? { envio } : {}) })}
          ${chegou ? tx`, cartao_id = ${chegou.cartao_id}, entrada = ${tx.json(chegou.entrada as never)}` : tx``} where id = ${l.id}`
    if (l) {
      const a_conferir = await f.conferirAprovacao({ de: (l.saidas as unknown[]).length ? aprovacoesDoEnvio(l.saidas, e.marca, null) : { cartoes: [l.cartao_id as string | null], incerto: true }, cliente_id: c.id, nome: 'Manifestação conclusiva do destinatário', numero: e.protocolo })
      if ((await tx`update conexao_execucao set aprovacao_a_conferir = ${a_conferir} where id = ${l.id} and aprovacao_a_conferir is distinct from ${a_conferir}::text returning id`).length) await recalcularManifestacao(tx, c.id, e.chave)
      await f.contarQueEstaNoOrgao({ ferramenta: 'notas.manifestar', chave: `${e.chave}:${conclusiva}`, numero: e.protocolo })
    }
    if (l && envio) await avisarDeOutro({ chave: e.chave, tipo: e.tipo, cliente_id: c.id, envio, registrada: e.justificativa, pedido: { cartao_id: l.cartao_id as string | null, justificativa: (l.entrada?.justificativa as string | undefined) ?? null } }, f)
  }
  // O contrário do que saiu daqui entrou depois, e é ele que vale agora.
  if (novo && conclusiva && nota?.manifestacao === conclusiva) {
    const [nosso] = await tx`select chave, cartao_id from conexao_execucao where capacidade = 'nfe.manifestar' and tipo = 'envio' and situacao = 'ok' and cliente_id = ${c.id} and chave = any(${Object.values(CONCLUSIVA).filter((v) => v !== conclusiva).map((v) => `${e.chave}:${v}`)}) order by terminado_em desc limit 1`
    const tipo = Object.keys(CONCLUSIVA).find((t) => nosso && String(nosso.chave).endsWith(`:${CONCLUSIVA[t]!}`))
    if (nosso && tipo) await avisarContrario({ chave: e.chave, cliente_id: c.id, tipo, outras: [{ tipo: e.tipo, em: e.registrado_em }], cartao_id: nosso.cartao_id as string | null, pessoa_id: null, deFora: false }, f)
  }
  // Nota cancelada depois de capturada pode já estar escriturada: a linha do tempo mostra.
  if (nota && e.situacao) await f.evento({ nome: 'nota.cancelar', texto: `${NOME_DO_MODELO[e.modelo]} ${nota.numero ?? ''} de ${nota.emitente_nome ?? nota.emitente_documento ?? 'emitente'} foi ${e.situacao}`, cliente_id: c.id, setor: 'notas', resultado_ref: nota.id as string, argumentos_resumo: { nota_id: nota.id, chave: e.chave, tipo: e.tipo, competencia: nota.competencia, valor_centavos: Number(nota.valor_centavos) } })
  return { novo: Boolean(novo?.inserido), ref: (nota?.id as string | undefined) ?? null }
}

const CONCLUSIVA: Record<string, string> = { '210200': 'confirmada', '210220': 'desconhecida', '210240': 'nao_realizada' }

export const NOME_DO_MODELO = { nfe: 'NF-e', cte: 'CT-e', nfse: 'NFS-e' } as const

const SITUACAO: Record<string, 'cancelada' | 'substituida'> = {
  'nfe:110111': 'cancelada', 'nfe:110112': 'cancelada', 'cte:110111': 'cancelada',
  'nfse:101101': 'cancelada', 'nfse:105102': 'substituida', 'nfse:105104': 'cancelada', 'nfse:305101': 'cancelada',
}
const MANIFESTACAO: Record<string, string> = { '210210': 'ciencia', ...CONCLUSIVA }

/**
 * A manifestação que vale, refeita a partir dos eventos guardados: conclusiva antes de ciência, e entre
 * duas conclusivas a última registrada no órgão, e não a última que chegou aqui. A que ainda não tem a data
 * do órgão (o 573 não a diz) não passa na frente de uma datada; quando a data chega, a conta é refeita.
 */
export async function recalcularManifestacao(tx: Tx, cliente_id: string, chave: string) {
  const [e] = await tx`
    select tipo, registrado_em from nota_evento where cliente_id = ${cliente_id} and chave = ${chave} and tipo = any(${Object.keys(MANIFESTACAO)})
    order by tipo = '210210', registrado_em desc nulls last, criado_em desc, sequencia desc limit 1`
  // O motivo de a aprovação dela estar a conferir vai junto: quem lê que a nota foi confirmada lê também isto.
  if (e) await tx`update nota set manifestacao = ${MANIFESTACAO[e.tipo as string]!}, manifestacao_em = ${e.registrado_em}, aprovacao_a_conferir = (select aprovacao_a_conferir from conexao_execucao where capacidade = 'nfe.manifestar' and tipo = 'envio' and situacao = 'ok' and cliente_id = ${cliente_id} and chave = ${`${chave}:${MANIFESTACAO[e.tipo as string]!}`} and aprovacao_a_conferir is not null order by terminado_em desc limit 1) where cliente_id = ${cliente_id} and chave = ${chave} and modelo = 'nfe'`
}

/** As conclusivas de outro tipo que valem mais que a deste, pelo que já está no banco: os tipos, em ordem. */
export async function conclusivasContrarias(tx: Tx, cliente_id: string, chave: string, tipo: string): Promise<string[]> {
  const [nota] = await tx`select manifestacao from nota where cliente_id = ${cliente_id} and chave = ${chave}`
  // A que vale na nota é a pedida: quem conclui é a consulta, que acha o nosso registro lá.
  if (nota && nota.manifestacao === CONCLUSIVA[tipo]) return []
  const eventos = await tx`select distinct tipo from nota_evento where cliente_id = ${cliente_id} and chave = ${chave} and tipo = any(${Object.keys(CONCLUSIVA).filter((t) => t !== tipo)})`
  const naNota = Object.keys(CONCLUSIVA).filter((t) => CONCLUSIVA[t] === nota?.manifestacao)
  return [...new Set([...eventos.map((e) => e.tipo as string), ...naNota])].sort()
}

/** O efeito de um evento já guardado na nota: a situação dele, ou a manifestação refeita. */
export async function aplicarEvento(tx: Tx, cliente_id: string, chave: string, modelo: string, tipo: string) {
  const situacao = SITUACAO[`${modelo}:${tipo}`]
  if (situacao) await tx`update nota set situacao = ${situacao} where cliente_id = ${cliente_id} and chave = ${chave}`
  if (modelo === 'nfe' && MANIFESTACAO[tipo]) await recalcularManifestacao(tx, cliente_id, chave)
  const [n] = await tx`select id, numero, emitente_nome, emitente_documento, competencia, valor_centavos, manifestacao from nota where cliente_id = ${cliente_id} and chave = ${chave}`
  return n ?? null
}

/** O evento agrupado de um lote: é ele que acorda a conferência e aparece na linha do tempo. */
export async function anunciarLote(modelo: keyof typeof NOME_DO_MODELO, r: { cliente_id: string | null; resultados: (ResultadoProcessamento & { item: ItemGuardado })[] }, f: FacilidadesProcessamento) {
  const novos = r.resultados.filter((x) => x.situacao === 'novo' && x.ref)
  if (!novos.length) return
  const ids = [...new Set(novos.map((x) => x.ref!))]
  const porCliente = await f.tx`select n.cliente_id, c.nome, array_agg(n.id) as ids, array_agg(distinct n.competencia) as competencias from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id where n.id = any(${ids}) group by 1, 2`
  for (const c of porCliente) {
    const n = (c.ids as string[]).length
    await f.evento({ nome: 'captura.documento.receber', texto: `${n} ${n === 1 ? 'documento novo' : 'documentos novos'} de ${NOME_DO_MODELO[modelo]}: ${c.nome}`, cliente_id: c.cliente_id, setor: 'notas', argumentos_resumo: { modelo, quantidade: n, nota_ids: c.ids, competencias: c.competencias } })
  }
}
