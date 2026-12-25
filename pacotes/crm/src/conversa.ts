import { randomUUID } from 'node:crypto'
import { acharCnpjs, normalizarCnpj } from '@heild/dominio'
import { ErroRegra, idDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { comQuemFala, prefixoDeQuemFala, semDisfarce, type QuemFala } from '@heild/integrantes'
import { avisar, ehEmail, lerCanal, quemAvisar, type Canal } from './canal.ts'
import { destinatarioDe } from './destino.ts'
import { itemDaTela } from './item-da-tela.ts'
import { ctxSistema, type DepsCrm } from './nucleo.ts'
import { assuntoDe, chaveTelefone, conferirTexto, cortar } from './texto.ts'

export interface Conversa {
  id: string
  escritorio_id: string
  cliente_id: string | null
  lead_id: string | null
  pessoa_id: string | null
  setor_id: string
  responsavel_id: string | null
  status: 'nova' | 'em_atendimento' | 'aguardando_cliente' | 'aguardando_interno' | 'resolvida'
  tarefa_id: string | null
  canal_resposta_atual: string
  etiquetas: string[]
  resumo: string | null
  conversa_anterior_id: string | null
  transferida_de: string | null
  ultima_mensagem_em: Date
  canal_id: string | null
  identidade_id: string | null
  assunto: string | null
  fio_externo: string | null
  no_fluxo: boolean
  cliente_inferido: boolean
  motivo_resolucao: string | null
  arquivado_em: Date | null
  extras: Record<string, unknown> | null
}

export async function lerConversa(tx: Tx, id: string, travar = true): Promise<Conversa> {
  const [c] = travar ? await tx`select * from conversa where id = ${id} and arquivado_em is null for update` : await tx`select * from conversa where id = ${id} and arquivado_em is null`
  if (!c) throw new ErroRegra('NAO_ENCONTRADO', 'Conversa não encontrada.', 'conversa_id')
  return c as unknown as Conversa
}
export const alvoDa = (c: Conversa) => ({ setor_id: c.setor_id, cliente_id: c.cliente_id })
export const clienteCerto = (c: Pick<Conversa, 'cliente_id' | 'cliente_inferido'>) => c.cliente_id !== null && !c.cliente_inferido

/* ---------- Mensagem ---------- */

export interface NovaMensagem {
  id?: string
  conversa_id: string
  direcao: 'entrada' | 'saida' | 'nota_interna'
  canal: 'whatsapp' | 'email' | 'chat_app' | 'sistema'
  autor_tipo: 'pessoa' | 'usuario' | 'integrante' | 'sistema'
  autor_id: string | null
  corpo: string
  canal_id?: string | null
  id_externo?: string | null
  origem_externa?: boolean
  status_entrega?: 'enviada' | null
  em?: Date
  extras?: Record<string, unknown>
}
/** Na conversa do app a tela ordena por `ordem`: a nova é a última. Nas dos números e das caixas ninguém a tem, e vale a data. */
export const ordemNoApp = (tx: Tx, conversa_id: string) => tx`(
  select coalesce((select max(o.ordem) from mensagem o where o.escritorio_id = v.escritorio_id and o.conversa_id = v.id), 0) + 1 from conversa v where v.escritorio_id = escritorio_atual() and v.id = ${conversa_id} and v.canal_id is null)`
export async function gravarMensagem(tx: Tx, escritorio_id: string, m: NovaMensagem): Promise<string> {
  // A marca leva o id desta mensagem: o gatilho da caixa de saída só aceita saída marcada pelo CRM.
  const [r] = await tx`
    with marca as materialized (select set_config('heild.mensagem_do_crm', coalesce(${m.id ?? null}, gen_random_uuid()::text), true) as id)
    insert into mensagem (id, escritorio_id, criado_em, conversa_id, direcao, canal, autor_tipo, autor_id, corpo, origem_externa, status_entrega, enviada_em, canal_id, id_externo, ordem, extras)
    select marca.id, ${escritorio_id}, least(coalesce(${m.em ?? null}::timestamptz, clock_timestamp()), clock_timestamp()), ${m.conversa_id}, ${m.direcao}, ${m.canal}, ${m.autor_tipo}, ${m.autor_id}, ${m.corpo}, ${m.origem_externa ?? false},
      ${m.status_entrega ?? null}, ${m.status_entrega ? (m.em ?? null) : null}, ${m.canal_id ?? null}, ${m.id_externo ?? null}, ${ordemNoApp(tx, m.conversa_id)}, ${m.extras ? tx.json(m.extras as never) : null}::jsonb from marca
    returning id, autor_nome`
  // Mensagem que chega atrasada não puxa a conversa para trás na lista.
  if (m.direcao !== 'nota_interna') await tx`update conversa set ultima_mensagem_em = greatest(ultima_mensagem_em, least(coalesce(${m.em ?? null}::timestamptz, clock_timestamp()), clock_timestamp())) where id = ${m.conversa_id}`
  // As conversas dos números e das caixas leem a última mensagem na própria lista (`conversa.listar`).
  if (!m.canal_id && m.direcao !== 'nota_interna') await anotarNaTela(tx, m.conversa_id, r!.autor_nome as string | null, m.corpo)
  return String(r!.id)
}

/** A linha da conversa na lista da tela: quem falou por último, o começo do que disse, a hora e, na que chega, quantas não foram lidas. São do servidor. */
export async function anotarNaTela(tx: Tx, conversa_id: string, quem: string | null, texto: string, naoLidas?: number) {
  const nome = quem?.replaceAll('*', '').trim()
  const previa = cortar(`${nome ? `${nome.split(' ')[0]}: ` : ''}${semDisfarce(texto).replace(/\s+/g, ' ').trim()}`, 200)
  await tx`update conversa set ultima_mensagem_em = greatest(ultima_mensagem_em, now()), extras = coalesce(extras, '{}'::jsonb) || jsonb_build_object('tela', coalesce(extras->'tela', '{}'::jsonb) || ${tx.json({ previa, ...(naoLidas === undefined ? {} : { naoLidas }) })}::jsonb) where id = ${conversa_id}`
}

/** A equipe leu a conversa: o contador de não lidas volta a zero. Falso se já estava. */
export async function marcarLida(tx: Tx, conversa_id: string, ate_mensagem_id: string | null = null): Promise<{ mudou: boolean; nao_lidas: number }> {
  // Até a mensagem que a pessoa viu: a que chegou depois continua por ler. Sem ela (assumiu, respondeu), a conversa inteira.
  const [r] = await tx`
    select coalesce((extras->'tela'->>'naoLidas')::int, 0) as antes, least(coalesce((extras->'tela'->>'naoLidas')::int, 0), (
      select count(*)::int from mensagem m join mensagem v on v.id = ${ate_mensagem_id} where m.conversa_id = c.id and m.direcao = 'entrada' and (m.criado_em, m.id) > (v.criado_em, v.id))) as nao_lidas
    from conversa c where id = ${conversa_id}`
  const { antes, nao_lidas } = r as { antes: number; nao_lidas: number }
  if (antes !== nao_lidas) await tx`update conversa set extras = jsonb_set(extras, '{tela,naoLidas}', to_jsonb(${nao_lidas}::int)) where id = ${conversa_id}`
  return { mudou: antes !== nao_lidas, nao_lidas }
}

/** A conversa é a do app do cliente: sem número nem caixa, quem a lê do outro lado é o login da empresa. Sem empresa, ninguém a leria. */
export const peloApp = (c: Pick<Conversa, 'canal_id' | 'canal_resposta_atual' | 'cliente_id'>) => !c.canal_id && c.canal_resposta_atual === 'chat_app' && c.cliente_id !== null

/** Toda saída diz se responde a quem escreveu ou se é iniciativa do escritório (opt-out, ritmo e teto valem). */
export type ExtrasDeSaida = Record<string, unknown> & { natureza: 'resposta' | 'iniciada' }

/** O que só o CRM pode mudar numa mensagem já gravada (texto editado no aparelho, conversa errada). */
export const liberarMudanca = (tx: Tx, mensagem_id: string) => tx`select set_config('heild.mensagem_do_crm', ${mensagem_id}, true)`

/**
 * Mensagem ao cliente, com quem fala (A.6): em número compartilhado, ou fora do número do setor, toda
 * saída leva o prefixo na primeira de cada um e de novo quando muda quem fala. O integrante leva
 * "(IA)" sempre. No e-mail, vira assinatura. O texto chega aqui pronto, já preenchido, e é conferido assim: só
 * com o nome de quem fala, o cliente receberia "*Atendimento*" e mais nada.
 */
export async function falar(tx: Tx, c: Conversa, canal: Canal | null, quem: QuemFala, autor: { tipo: 'usuario' | 'integrante' | 'sistema'; id: string | null }, texto: string, extras: ExtrasDeSaida) {
  const email = canal ? ehEmail(canal) : false
  const nome = prefixoDeQuemFala(quem)
  conferirTexto(texto)
  let corpo = texto
  if (email) corpo = `${texto}\n\n-- \n${nome.replaceAll('*', '')}`
  else if (canal && (canal.modo === 'compartilhado' || !canal.setores_atendidos.includes(c.setor_id) || quem.tipo === 'integrante')) {
    const [u] = await tx`select corpo, extras->>'quem_fala' as quem from mensagem where conversa_id = ${c.id} and direcao = 'saida' order by criado_em desc, id desc limit 1`
    const anterior = (u?.quem as string | null) ?? /^(\*[^*\n]+\*)\n/.exec(String(u?.corpo ?? ''))?.[1]
    corpo = anterior === nome ? texto : comQuemFala(quem, texto)
  }
  // Para onde ela foi escrita. Na saída, o endereço tem de ser este: o cadastro pode mudar com a mensagem na fila.
  const destino = canal ? await destinatarioDe(tx, { canal, identidade_id: c.identidade_id }) : null
  // No app não há canal: a mensagem é a própria entrega, e as telas a desenham pelo item.
  const id = canal ? null : `${c.id}:${randomUUID()}`
  const item = id
    ? { item: itemDaTela({ id, conversa_id: c.id }, {
        ...(quem.tipo === 'pessoa' ? { de: 'atendente', autor: quem.nome } : quem.tipo === 'integrante' ? { de: 'integrante', autor: quem.nome.replace(/\s*\(integrante\)\s*$/i, ''), setor: c.setor_id } : { de: 'auto' }),
        texto, anexos: (extras.anexos as { nome: string }[] | undefined)?.map((a) => ({ nome: a.nome, tipo: a.nome.split('.').pop() ?? '' })),
      }) }
    : {}
  return gravarMensagem(tx, c.escritorio_id, { ...(id ? { id } : {}), conversa_id: c.id, direcao: 'saida', canal: canal ? (email ? 'email' : 'whatsapp') : 'chat_app', autor_tipo: autor.tipo, autor_id: autor.id, corpo, canal_id: canal?.id ?? null, extras: { ...extras, quem_fala: nome, cliente_id: c.cliente_id, cliente_certo: clienteCerto(c), ...(destino ? { destino: { canal: destino.canal, chave: destino.chave, chat_id: destino.chat_id } } : {}), ...item } })
}

/** O assunto com que uma mensagem sai desta conversa; vazio fora do e-mail. Nas outras contas, `padrao` é o do modelo. */
export async function assuntoDaConversa(tx: Tx, c: Pick<Conversa, 'id' | 'canal_id' | 'assunto'>, padrao: string | null = null): Promise<string> {
  if (!c.canal_id || !ehEmail(await lerCanal(tx, c.canal_id))) return ''
  const [entrou] = await tx`select 1 from mensagem where conversa_id = ${c.id} and direcao = 'entrada' and id_externo is not null limit 1`
  return assuntoDe(c.assunto ?? padrao, Boolean(entrou))
}

/** Quem fala, a partir do ator: a pessoa com o setor, ou o integrante com o "(IA)". */
/** O nome com que o integrante assina: o cartão o guarda, e a mensagem aprovada sai com ele mesmo que ele mude depois. */
export const nomeDeQuemFala = (ctx: ContextoExec) => (ctx.ator.tipo === 'integrante' ? (ctx.ator.nome ?? 'Integrante') : '')
export function quemFala(ctx: ContextoExec, setor: string, do_cartao?: string): { quem: QuemFala; autor: { tipo: 'usuario' | 'integrante'; id: string | null } } {
  if (ctx.ator.tipo === 'pessoa') return { quem: { tipo: 'pessoa', setor, nome: ctx.ator.perfil.nome }, autor: { tipo: 'usuario', id: idDoAtor(ctx.ator) } }
  if (ctx.ator.tipo === 'integrante') return { quem: { tipo: 'integrante', nome: do_cartao || nomeDeQuemFala(ctx) }, autor: { tipo: 'integrante', id: ctx.ator.id } }
  throw new ErroRegra('ATOR_INVALIDO', 'Só pessoa da equipe ou integrante responde pelo CRM.')
}

/* ---------- Remetente que o provedor não confirmou ---------- */

/** A mensagem está marcada e nenhuma pessoa confirmou quem escreveu. */
export const semProva = (extras: unknown) => {
  const x = (extras ?? {}) as { remetente_nao_confirmado?: boolean; remetente_confirmado?: unknown }
  return x.remetente_nao_confirmado === true && !x.remetente_confirmado
}

/** A conversa e as que foram transferidas até chegar nela (o histórico segue; o de antes de resolvida, não), como `cadeia`. O elo é próprio (`transferida_de`): não se perde se a antiga reabrir. */
export const comCadeia = (tx: Tx, conversa: ReturnType<Tx>) => tx`with recursive cadeia as (
    select v.id, v.transferida_de, 0 as n from conversa v where v.id = ${conversa}
    union all select a.id, a.transferida_de, k.n + 1 from cadeia k join conversa a on a.id = k.transferida_de and a.escritorio_id = escritorio_atual() where k.n < 20
  )`

/**
 * A conversa passou a outro cliente: as que foram transferidas até ela vão junto. O que alguém escreveu lá,
 * para o cliente anterior, ainda pode estar na fila, e a saída só recusa se a conversa de onde ela sai mudou.
 * Travá-las também faz esperar o arquivo que ainda desce por uma delas: quem liga o vê já guardado.
 */
export const levarCadeia = (tx: Tx, conversa_id: string, cliente_id: string) => tx`
  ${comCadeia(tx, tx`${conversa_id}`)} update conversa v set cliente_id = ${cliente_id}, cliente_inferido = false from cadeia k where v.id = k.id and v.id <> ${conversa_id} and (v.cliente_id is distinct from ${cliente_id} or v.cliente_inferido)`

/**
 * A última mensagem recebida (também a da conversa de onde esta veio por transferência) está sem
 * prova do remetente? `conversa` é a coluna com o id. Só e-mail tem essa marca.
 */
export const remetenteAConfirmar = (tx: Tx, conversa: ReturnType<Tx>) => tx`coalesce((
  ${comCadeia(tx, conversa)} select u.extras ? 'remetente_nao_confirmado' and not u.extras ? 'remetente_confirmado' from mensagem u join cadeia k on k.id = u.conversa_id where u.direcao = 'entrada' order by u.criado_em desc, u.id desc limit 1), false)`

/**
 * Os documentos ainda sem cliente que não podem sair por esta conversa: os que não chegaram por ela
 * (podem ser de outro cliente), os da mensagem em dúvida e os de e-mail com o remetente por confirmar. Só passa sem ter chegado por
 * ela o modelo do escritório, com a marca `metadados.do_escritorio`: estar sem dono não prova que é de todos.
 */
export const ANEXO_SEM_CLIENTE = 'Ainda não se sabe de qual cliente é este anexo: ele não chegou por esta conversa, está com o dono por confirmar ou veio de um remetente não confirmado.'
export async function anexosDeFora(tx: Tx, conversa_id: string, ids: string[]): Promise<string[]> {
  const l = await tx`
    ${comCadeia(tx, tx`${conversa_id}`)} select d.id from documento d left join mensagem m on m.id = d.mensagem_id
    where d.id = any(${ids}) and d.cliente_id is null and ((m.id is null and not (d.mensagem_id is null and coalesce(d.metadados->'do_escritorio' = 'true'::jsonb, false))) or m.conversa_id not in (select id from cadeia) or coalesce(m.extras ? 'conversa_em_duvida', false) or (coalesce(m.extras ? 'remetente_nao_confirmado', false) and not coalesce(m.extras ? 'remetente_confirmado', false)))`
  return l.map((x) => String(x.id))
}

/** Quantos documentos desta conversa esperam uma pessoa dizer de qual cliente são. O áudio é fala, não documento. `conversa` é a coluna com o id. */
export const documentosAConfirmar = (tx: Tx, conversa: ReturnType<Tx>) => tx`(
  ${comCadeia(tx, conversa)} select count(*)::int from documento d join mensagem u on u.id = d.mensagem_id join cadeia k on k.id = u.conversa_id where d.cliente_id is null and d.arquivado_em is null and coalesce(d.mime, '') not like 'audio/%' and u.extras ? 'conversa_em_duvida')`

/** Com o remetente por confirmar, nenhum integrante escreve ao cliente, nem com cartão: quem responde é uma pessoa. */
export async function exigirRemetente(tx: Tx, conversa_id: string) {
  const [r] = await tx`select ${remetenteAConfirmar(tx, tx`${conversa_id}`)} as duvida`
  if (r!.duvida) throw new ErroRegra('REMETENTE_NAO_CONFIRMADO', 'O provedor não confirmou quem mandou o último e-mail desta conversa: só uma pessoa responde.', 'conversa_id')
}

/* ---------- Conversa ---------- */

export interface NovaConversa {
  canal: Canal
  setor_id: string
  identidade_id: string
  pessoa_id: string
  cliente_id: string | null
  cliente_inferido?: boolean
  lead_id: string | null
  status?: Conversa['status']
  responsavel_id?: string | null
  etiquetas?: string[]
  origem?: 'menu' | 'integrante' | 'regra' | 'pessoa' | null
  anterior_id?: string | null
  no_fluxo?: boolean
  assunto?: string | null
  fio?: string | null
  /** Quem abriu foi um integrante: o assunto desta conversa nunca dispensa cartão. */
  de_integrante?: boolean
}
export async function criarConversa(tx: Tx, n: NovaConversa): Promise<Conversa> {
  const [c] = await tx`
    insert into conversa (escritorio_id, cliente_id, lead_id, pessoa_id, setor_id, responsavel_id, status, canal_resposta_atual, etiquetas, conversa_anterior_id, ultima_mensagem_em,
      canal_id, identidade_id, origem_roteamento, no_fluxo, assunto, fio_externo, cliente_inferido, extras)
    values (${n.canal.escritorio_id}, ${n.cliente_id}, ${n.lead_id}, ${n.pessoa_id}, ${n.setor_id}, ${n.responsavel_id ?? null}, ${n.status ?? 'nova'}, ${ehEmail(n.canal) ? 'email' : 'whatsapp'}, ${n.etiquetas ?? []}, ${n.anterior_id ?? null}, now(),
      ${n.canal.id}, ${n.identidade_id}, ${n.origem ?? null}, ${n.no_fluxo ?? false}, ${n.assunto ?? null}, ${n.fio ?? null}, ${n.cliente_inferido ?? false}, ${n.de_integrante ? tx.json({ de_integrante: true }) : null}::jsonb)
    returning *`
  return c as unknown as Conversa
}

/** O responsável da carteira do cliente naquele setor (5.1). Sem carteira ou com lead: fila do setor. */
export async function responsavelDaCarteira(tx: Tx, cliente_id: string | null, setor_id: string): Promise<string | null> {
  if (!cliente_id) return null
  const [r] = await tx`select cc.usuario_id from carteira_cliente cc join usuario u on u.id = cc.usuario_id and u.situacao = 'ativo' where cc.cliente_id = ${cliente_id} and cc.setor_id = ${setor_id} and cc.arquivado_em is null order by cc.criado_em limit 1`
  return (r?.usuario_id as string | undefined) ?? null
}

/** A pessoa pode ser dona de uma conversa do setor? (ativa e com vínculo vigente, ou Administrador) */
export async function atendeSetor(tx: Tx, usuario_id: string, setor_id: string): Promise<{ id: string; nome: string } | null> {
  const [u] = await tx`
    select u.id, u.nome from usuario u where u.id = ${usuario_id} and u.situacao = 'ativo' and u.arquivado_em is null and (u.papel = 'administrador' or exists (
      select 1 from vinculo_setor v where v.usuario_id = u.id and v.setor_id = ${setor_id} and v.arquivado_em is null and v.vigente_de <= current_date and (v.vigente_ate is null or v.vigente_ate >= current_date)))`
  return (u as { id: string; nome: string } | undefined) ?? null
}

/**
 * Para cliente arquivado só sai o que uma pessoa escreve à mão, depois de arquivado: nada automático, nada
 * que já estava escrito, agendado ou num cartão, e nenhum modelo. Vale ao pedir, ao aprovar e na hora de sair.
 */
export const clienteArquivado = async (tx: Tx, c: DeQuem) => Boolean((await tx`select ${arquivadoDesde(tx, tx`${c.cliente_id}::text`, tx`${c.pessoa_id}::text`)} as desde`)[0]!.desde)
export type DeQuem = Pick<Conversa, 'cliente_id' | 'pessoa_id'>
/**
 * Desde quando ninguém do outro lado é cliente ativo, ou nulo. Com a conversa ainda sem cliente, vale para quem
 * escreve: se todos os clientes por quem ele responde estão arquivados, a regra é a do arquivado. As colunas são
 * as da conversa.
 */
export const arquivadoDesde = (tx: Tx, cliente: ReturnType<Tx>, pessoa: ReturnType<Tx>) => tx`(case
    when ${cliente} is not null then (select a.arquivado_em from cliente a where a.escritorio_id = escritorio_atual() and a.id = ${cliente})
    else (select case when bool_and(a.arquivado_em is not null) then max(a.arquivado_em) end from contato_cliente k join cliente a on a.escritorio_id = k.escritorio_id and a.id = k.cliente_id
      where k.escritorio_id = escritorio_atual() and k.pessoa_id = ${pessoa} and k.arquivado_em is null) end)`
export const CLIENTE_ARQUIVADO = 'O cliente desta conversa está arquivado: só sai para ele o que uma pessoa escrever à mão.'
export async function exigirClienteAtivo(tx: Tx, c: DeQuem) {
  if (await clienteArquivado(tx, c)) throw new ErroRegra('CLIENTE_ARQUIVADO', CLIENTE_ARQUIVADO, 'conversa_id')
}

/** Tira do fluxo do chatbot quando uma pessoa ou outra regra assume a conversa. */
export async function interromperFluxo(tx: Tx, conversa_id: string) {
  await tx`update execucao_fluxo set resultado = 'interrompido', encerrado_em = now(), lembrar_em = null, expira_em = null where conversa_id = ${conversa_id} and resultado is null`
  await tx`update conversa set no_fluxo = false where id = ${conversa_id} and no_fluxo`
}

/** Canal por onde um setor fala: o número próprio, o compartilhado que o atende ou o principal (3.1, regra 2). */
export async function canalDoSetor(tx: Tx, setor_id: string, email = false): Promise<Canal | null> {
  const [c] = await tx`
    select * from canal where arquivado_em is null and situacao not in ('nao_conectado', 'desligado') and (conector in ('gmail', 'graph', 'email_local')) = ${email} and (${setor_id} = any(setores_atendidos) or principal)
    order by (modo = 'setor' and ${setor_id} = any(setores_atendidos)) desc, (${setor_id} = any(setores_atendidos)) desc, principal desc, criado_em limit 1`
  return (c as unknown as Canal | undefined) ?? null
}

/* ---------- Contato e identidade ---------- */

export interface Contato {
  identidade_id: string
  pessoa_id: string
  pessoa_tipo: string
  bloqueada: boolean
  opt_out: boolean
  cliente_id: string | null
  cliente_inferido: boolean
  lead_id: string | null
  /** Já havia cadastro antes desta mensagem? (menu só para desconhecidos) */
  conhecido: boolean
}

/**
 * Os clientes por quem a pessoa responde; vários: o do último atendimento, marcado para confirmar (5.1).
 * Sem ser contato de ninguém, o atendimento anterior é só palpite: quem ligou a conversa pode não ter
 * cadastrado o contato (remetente sem prova), e o contato tirado não volta pelo histórico.
 */
export async function clienteDaPessoa(tx: Tx, pessoa_id: string): Promise<{ cliente_id: string | null; inferido: boolean; quantos: number }> {
  const l = await tx`select cliente_id from contato_cliente where pessoa_id = ${pessoa_id} and arquivado_em is null limit 50`
  if (l.length === 1) return { cliente_id: String(l[0]!.cliente_id), inferido: false, quantos: 1 }
  const ids = l.map((x) => String(x.cliente_id))
  const hist = await tx`select cliente_id, max(ultima_mensagem_em) as em from conversa where pessoa_id = ${pessoa_id} and cliente_id is not null and not cliente_inferido ${ids.length ? tx`and cliente_id = any(${ids})` : tx`and cliente_id not in (select cliente_id from contato_cliente where pessoa_id = ${pessoa_id})`} group by cliente_id order by em desc limit 2`
  if (!hist.length) return { cliente_id: null, inferido: false, quantos: ids.length }
  return { cliente_id: String(hist[0]!.cliente_id), inferido: true, quantos: Math.max(ids.length, hist.length) }
}

/** O documento do cadastro sem pontuação e em maiúsculas, com as letras do CNPJ. */
export const documentoLimpo = (tx: Tx, coluna: 'documento' | 'cl.documento' | 'c.documento' = 'documento') => tx`regexp_replace(upper(${tx(coluna)}), '[^0-9A-Z]', '', 'g')`

/**
 * O cliente cujo CNPJ aparece no texto. Quem já fala por esse cliente tem a conversa ligada a ele.
 * Os outros só geram uma sugestão, para uma pessoa confirmar em `conversa.ligar_cliente`: CNPJ é dado
 * público, e escrever um não prova que a pessoa é da empresa. Dois clientes no mesmo texto: nada.
 */
export async function reconhecerPeloCnpj(d: DepsCrm, tx: Tx, c: Conversa, pessoa_id: string | null, textos: (string | null | undefined)[], mensagem_id: string): Promise<{ cliente_id: string; ligado: boolean } | null> {
  const cnpjs = [...new Set(textos.flatMap((t) => [...acharCnpjs(t), ...[normalizarCnpj(t)].filter((x) => x !== null)]))].slice(0, 20)
  if (!cnpjs.length) return null
  const l = await tx`select id, ${documentoLimpo(tx)} as cnpj from cliente where ${documentoLimpo(tx)} = any(${cnpjs}) and arquivado_em is null and fundido_em is null limit 2`
  if (l.length !== 1) return null
  const cliente_id = String(l[0]!.id)
  const [fala] = await tx`select 1 from contato_cliente where pessoa_id = ${pessoa_id} and cliente_id = ${cliente_id} and arquivado_em is null`
  if (!fala) {
    await tx`update conversa set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ cliente_sugerido: { cliente_id, cnpj: l[0]!.cnpj, mensagem_id } } as never)} where id = ${c.id}`
    return { cliente_id, ligado: false }
  }
  await tx`update conversa set cliente_id = ${cliente_id}, cliente_inferido = false, lead_id = null where id = ${c.id}`
  await levarCadeia(tx, c.id, cliente_id)
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id, 'Canais'), { nome: 'conversa.ligar_cliente', ferramenta: 'conversa.ligar_cliente', nivel: 'executar', resultado: 'ok', texto: 'Conversa ligada ao cliente pelo CNPJ que o contato escreveu', cliente_id, setor: c.setor_id, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, mensagem_id, de: c.cliente_id, para: cliente_id } })
  return { cliente_id, ligado: true }
}

export async function contatoDaIdentidade(tx: Tx, identidade_id: string): Promise<Contato> {
  const [i] = await tx`
    select i.id, i.pessoa_id, i.bloqueada_em, ${descadastro(tx, tx`${identidade_id}`)} as opt_out_em, p.tipo, (select l.id from lead l where l.pessoa_id = i.pessoa_id and l.arquivado_em is null order by l.criado_em desc limit 1) as lead_id
    from identidade i join pessoa p on p.id = i.pessoa_id where i.id = ${identidade_id}`
  if (!i) throw new ErroRegra('NAO_ENCONTRADO', 'Contato não encontrado.', 'identidade_id')
  const c = await clienteDaPessoa(tx, String(i.pessoa_id))
  return { identidade_id: String(i.id), pessoa_id: String(i.pessoa_id), pessoa_tipo: String(i.tipo), bloqueada: Boolean(i.bloqueada_em), opt_out: Boolean(i.opt_out_em), cliente_id: c.cliente_id, cliente_inferido: c.inferido, lead_id: c.cliente_id ? null : ((i.lead_id as string | null) ?? null), conhecido: i.tipo !== 'lead' }
}

/**
 * Quando o número (ou o endereço de e-mail) da identidade pediu para não receber avisos. Vale para o
 * número no escritório inteiro: o mesmo telefone cadastrado em outra pessoa também está descadastrado.
 */
export const descadastro = (tx: Tx, identidade: ReturnType<Tx>) => tx`(
  select max(o.opt_out_em) from identidade i join identidade o on o.escritorio_id = i.escritorio_id and identidade_chave(o.tipo, o.valor) = identidade_chave(i.tipo, i.valor)
  where i.escritorio_id = escritorio_atual() and i.id = ${identidade})`

/**
 * "SAIR": o contato não recebe mais avisos por este número ou endereço. Vale só para o canal por onde o
 * pedido veio (proposta ao dono), e a equipe combina com o cliente por onde ele recebe as guias.
 */
export async function descadastrar(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal, p: { identidade_id: string; em: Date; texto: string; mensagem_id: string }) {
  const [antes] = await tx`select ${descadastro(tx, tx`${p.identidade_id}`)} as em`
  await tx`update identidade set opt_out_em = greatest(opt_out_em, ${p.em}::timestamptz), opt_out_texto = ${cortar(p.texto, 60)} where id = ${p.identidade_id}`
  if (antes!.em) return
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id, 'Canais'), { nome: 'opt_in.revogar', ferramenta: 'opt_in.revogar', nivel: 'executar', resultado: 'ok', texto: 'O contato pediu para não receber mais avisos', cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: p.identidade_id, argumentos_resumo: { canal_id: canal.id, origem: 'mensagem' } })
  await avisar(tx, c.escritorio_id, await quemAvisar(tx, [c.responsavel_id], c), { categoria: 'conversa', prioridade: 'alta', titulo: 'O contato pediu para não receber avisos', corpo: `Nenhum aviso sai mais para este ${ehEmail(canal) ? 'e-mail' : 'número'}. Combine com o cliente por onde ele recebe as guias.`, cliente_id: c.cliente_id, setor_id: c.setor_id, acao: { tela: 'crm.conversa', conversa_id: c.id, mensagem_id: p.mensagem_id } })
}

/** Busca pela chave normalizada: "+55 41 99812-3344" e "554198123344@c.us" são a mesma pessoa. */
export async function acharIdentidade(tx: Tx, q: { telefone?: string | null; email?: string | null; chat_id?: string | null }): Promise<string | null> {
  if (q.email) {
    const [i] = await tx`select id from identidade where identidade_chave(tipo, valor) = ${q.email.trim().toLowerCase()} and tipo = 'email' and ativa and arquivado_em is null order by principal desc, criado_em limit 1`
    if (i) return String(i.id)
  }
  for (const chave of [q.telefone ? chaveTelefone(q.telefone) : null, q.chat_id ?? null]) {
    if (!chave) continue
    const [i] = await tx`select id from identidade where identidade_chave(tipo, valor) = ${chave} and tipo in ('telefone', 'whatsapp_id') and ativa and arquivado_em is null order by principal desc, criado_em limit 1`
    if (i) return String(i.id)
  }
  return null
}

/**
 * Quem chegou só pelo id interno do WhatsApp (`@lid`) e agora tem telefone conhecido é uma pessoa só:
 * a identidade passa a valer pelo telefone. Se o telefone já é de alguém do cadastro, as conversas e o
 * lead vão para essa pessoa, com o descadastro e o bloqueio, e a identidade do id interno se aposenta.
 */
async function juntarIdInterno(d: DepsCrm, tx: Tx, escritorio_id: string, chat_id: string, telefone: string) {
  const [i] = await tx`select id, pessoa_id, opt_out_em, opt_out_texto, bloqueada_em, bloqueada_motivo, bloqueada_por from identidade where identidade_chave(tipo, valor) = ${chat_id} and tipo = 'whatsapp_id' and ativa and arquivado_em is null order by criado_em limit 1 for update`
  if (!i) return
  const outra = await acharIdentidade(tx, { telefone: `+${telefone}` })
  if (!outra) return void (await tx`update identidade set valor = ${`+${telefone}`} where id = ${i.id}`)
  await tx`update identidade set opt_out_em = greatest(opt_out_em, ${i.opt_out_em}::timestamptz), opt_out_texto = coalesce(opt_out_texto, ${i.opt_out_texto}), bloqueada_em = coalesce(bloqueada_em, ${i.bloqueada_em}::timestamptz), bloqueada_motivo = coalesce(bloqueada_motivo, ${i.bloqueada_motivo}), bloqueada_por = coalesce(bloqueada_por, ${i.bloqueada_por}) where id = ${outra}`
  const k = await contatoDaIdentidade(tx, outra)
  if (k.cliente_id || k.lead_id) await tx`update lead set arquivado_em = now() where pessoa_id = ${i.pessoa_id} and arquivado_em is null`
  else await tx`update lead set pessoa_id = ${k.pessoa_id} where pessoa_id = ${i.pessoa_id} and arquivado_em is null`
  await tx`update contato_canal set identidade_id = ${outra} where identidade_id = ${i.id}`
  await tx`
    update conversa set identidade_id = ${outra}, pessoa_id = ${k.pessoa_id}, lead_id = case when ${k.cliente_id !== null} then null else coalesce(${k.lead_id}, lead_id) end,
      cliente_inferido = case when cliente_id is null then ${k.cliente_inferido} else cliente_inferido end, cliente_id = coalesce(cliente_id, ${k.cliente_id})
    where identidade_id = ${i.id}`
  await tx`update identidade set ativa = false, principal = false, arquivado_em = now() where id = ${i.id}`
  await d.eventos.gravar(tx, ctxSistema(escritorio_id, 'Canais'), { nome: 'identidade.juntar', ferramenta: 'mensagem.receber', nivel: 'executar', resultado: 'ok', texto: 'O WhatsApp revelou o telefone de um contato que já estava no cadastro: as conversas foram juntadas', cliente_id: k.cliente_id, resultado_ref: outra, argumentos_resumo: { de: i.id, para: outra } })
}

/**
 * Quem escreveu (5.1): identidade conhecida ou Pessoa nova. Desconhecido no WhatsApp vira lead (com o
 * registro no quadro); no e-mail vira terceiro, porque caixa de entrada recebe de todo mundo. `em` nulo:
 * a mensagem é nossa (escrita no aparelho) ou não se sabe se foi ele, e o contato não conta como quem
 * nos escreveu: descadastro e avisos seguem como estavam.
 */
export async function resolverContato(d: DepsCrm, tx: Tx, canal: Canal, q: { chat_id: string; telefone: string | null; nome: string | null }, em: Date | null): Promise<Contato> {
  const email = ehEmail(canal)
  if (q.telefone && q.chat_id.endsWith('@lid')) await juntarIdInterno(d, tx, canal.escritorio_id, q.chat_id, q.telefone)
  const [visto] = await tx`select identidade_id from contato_canal where canal_id = ${canal.id} and chat_id = ${q.chat_id}`
  let id = (visto?.identidade_id as string | undefined) ?? (await acharIdentidade(tx, email ? { email: q.chat_id } : { telefone: q.telefone && `+${q.telefone}`, chat_id: q.chat_id }))
  let novo = false
  if (!id) {
    novo = true
    const nome = q.nome ?? (email ? q.chat_id : q.telefone ? `+${q.telefone}` : 'Contato do WhatsApp')
    const [p] = await tx`insert into pessoa (escritorio_id, nome, tipo) values (${canal.escritorio_id}, ${nome}, ${email ? 'terceiro' : 'lead'}) returning id`
    const [i] = await tx`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${canal.escritorio_id}, ${p!.id}, ${email ? 'email' : 'whatsapp_id'}, ${email ? q.chat_id : q.telefone ? `+${q.telefone}` : q.chat_id}, true, true) returning id`
    id = String(i!.id)
    if (!email) {
      const [l] = await tx`insert into lead (escritorio_id, pessoa_id, etapa, origem) values (${canal.escritorio_id}, ${p!.id}, 'lead', 'whatsapp') returning id`
      await d.eventos.gravar(tx, ctxSistema(canal.escritorio_id), { nome: 'lead.criar', ferramenta: 'lead.criar', nivel: 'executar', resultado: 'ok', texto: `Lead novo pelo WhatsApp: ${nome}`, setor: 'gestao_atendimento', resultado_ref: String(l!.id) })
    }
  }
  await tx`
    insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id, telefone, nome_exibido, primeira_entrada_em, ultima_entrada_em)
    values (${canal.escritorio_id}, ${canal.id}, ${q.chat_id}, ${id}, ${q.telefone}, ${q.nome}, ${em}, ${em})
    on conflict (escritorio_id, canal_id, chat_id) do update set telefone = coalesce(excluded.telefone, contato_canal.telefone), nome_exibido = coalesce(excluded.nome_exibido, contato_canal.nome_exibido),
      primeira_entrada_em = coalesce(contato_canal.primeira_entrada_em, excluded.primeira_entrada_em), ultima_entrada_em = greatest(contato_canal.ultima_entrada_em, excluded.ultima_entrada_em)`
  return { ...(await contatoDaIdentidade(tx, id)), ...(novo ? { conhecido: false } : {}) }
}

/** O canal da conversa, ou nulo (conversa do app, ainda sem canal externo). */
export const canalDaConversa = async (tx: Tx, c: Conversa) => (c.canal_id ? lerCanal(tx, c.canal_id).catch(() => null) : null)
