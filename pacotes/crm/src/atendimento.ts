import { hashDe, type ContextoExec, type Tx } from '@heild/processos'
import { DIAS_RESPOSTA_A_ENVIO, enderecoAConfirmar, nomeAConfirmar, NOME_DO_SETOR, primeiroNome } from '@heild/integrantes'
import { avisar, lerEscritorio, quemAvisar, type Canal, type Escritorio } from './canal.ts'
import { atendeSetor, falar, responsavelDaCarteira, type Contato, type Conversa } from './conversa.ts'
import { DefinicaoFluxo, fluxoDePartida } from './fluxo/definicao.ts'
import { foraDoHorario, passoDoFluxo, type AmbienteFluxo, type EntradaFluxo, type EstadoFluxo } from './fluxo/motor.ts'
import { ctxSistema, type DepsCrm } from './nucleo.ts'

/** Mensagens que a triagem e o atendimento automático mandam: não dizem que o setor "mandou algo". */
export const TIPOS_AUTOMATICOS = ['pergunta_triagem', 'triagem_conversa', 'fora_do_horario', 'aviso_repasse', 'fluxo', 'aviso_transferencia']

/**
 * Destas, as que são texto fixo do escritório: aviso de fechado, menu e mudança de setor. Só elas respondem
 * sem cartão a quem escreve de um endereço que um integrante cadastrou, e só sem dado nenhum do cadastro
 * (`com_cadastro`). As perguntas que o modelo escreve na triagem viram cartão; o aviso do repasse não sai.
 */
export const TIPOS_FIXOS = ['fora_do_horario', 'fluxo', 'aviso_transferencia']

/**
 * A mensagem (`m` é o apelido da tabela) saiu sem ninguém escrever nem aprovar e vale só na hora: as do
 * próprio atendimento e as respostas da IA com a categoria em automático.
 */
export const ehAutomatica = (tx: Tx, m: string) => tx`(${tx(`${m}.autor_tipo`)} <> 'usuario' and (coalesce(${tx(`${m}.extras`)}->>'tipo', '') = any(${TIPOS_AUTOMATICOS})
  or (coalesce(${tx(`${m}.extras`)}->>'categoria', '') like 'resposta\\_%' and not ${tx(`${m}.extras`)} ? 'aprovada_por' and coalesce(${tx(`${m}.extras`)}->>'modo', '') <> 'cartao')))`

/* ---------- Rotear ---------- */

export interface Rota {
  setor: string
  origem: 'menu' | 'integrante' | 'regra' | 'pessoa'
  etiquetas?: string[]
  responsavel?: 'carteira' | 'fila' | { usuario_id: string }
  escolha?: string | null
  resumo?: string | null
  confianca?: number | null
}
/** `conversa.rotear`: põe a conversa na caixa do setor, no mesmo número (A.3). Interna e reversível. */
export async function rotear(d: DepsCrm, tx: Tx, ctx: ContextoExec, c: Conversa, r: Rota): Promise<Conversa> {
  const responsavel_id = typeof r.responsavel === 'object' ? r.responsavel.usuario_id : r.responsavel === 'fila' ? null : await responsavelDaCarteira(tx, c.cliente_id, r.setor)
  const etiquetas = [...new Set([...c.etiquetas, ...(r.etiquetas ?? []), 'triada', ...(c.lead_id && !c.cliente_id ? ['lead'] : [])])]
  const [nova] = await tx`
    update conversa set setor_id = ${r.setor}, responsavel_id = ${responsavel_id}, status = 'nova', no_fluxo = false, etiquetas = ${etiquetas}, origem_roteamento = ${r.origem},
      escolha_cliente = coalesce(${r.escolha ?? null}, escolha_cliente), resumo = coalesce(${r.resumo ?? null}, resumo)
    where id = ${c.id} returning *`
  await d.eventos.gravar(tx, ctx, {
    nome: 'conversa.rotear', ferramenta: 'conversa.rotear', nivel: 'executar', resultado: 'ok', texto: `Conversa roteada ao setor ${NOME_DO_SETOR[r.setor] ?? r.setor} (${r.origem}${r.escolha ? `: ${r.escolha}` : ''})`, cliente_id: c.cliente_id, setor: r.setor, resultado_ref: c.id,
    argumentos_resumo: { conversa_id: c.id, de: c.setor_id, para: r.setor, origem: r.origem, confianca: r.confianca ?? null },
  })
  await avisarResponsavel(tx, nova as unknown as Conversa, 'Conversa nova para você')
  return nova as unknown as Conversa
}

/** O responsável que saiu do escritório ou do setor não abre a conversa: o aviso vai a quem gere. */
/** A que espera alguém do escritório não muda de status quando o cliente escreve: sem responsável, também vai a quem gere. */
export const avisarResponsavel = async (tx: Tx, c: Conversa, titulo: string, corpo?: string) => avisarDaConversa(tx, c, c.responsavel_id || c.status === 'aguardando_interno' ? await quemAvisar(tx, [c.responsavel_id], c) : [], titulo, corpo)
/** Uma notificação por conversa enquanto a anterior não foi lida: dez mensagens não viram dez avisos. */
export async function avisarDaConversa(tx: Tx, c: Conversa, para: string[], titulo: string, corpo?: string) {
  if (!para.length) return
  const [ja] = await tx`select 1 from notificacao where categoria = 'conversa' and destinatario_ids = ${para} and acao->>'conversa_id' = ${c.id} and not (lida_por && ${para}) and criado_em > now() - interval '1 day' limit 1`
  if (!ja) await avisar(tx, c.escritorio_id, para, { categoria: 'conversa', prioridade: 'normal', titulo, corpo: corpo?.slice(0, 200), cliente_id: c.cliente_id, setor_id: c.setor_id, acao: { tela: 'crm.conversa', conversa_id: c.id } })
}

/**
 * O setor que o contexto já diz, sem modelo (A.4, `por_contexto`): resposta a algo que o setor mandou
 * nos últimos 7 dias ou um só setor na carteira. (A conversa aberta é vista antes, na escolha.)
 */
export async function setorPeloContexto(tx: Tx, contato: Contato, canal: Canal): Promise<{ setor: string; motivo: 'resposta_a_envio' | 'setor_unico' } | null> {
  const [envio] = await tx`
    select c.setor_id from conversa c join mensagem m on m.conversa_id = c.id
    where c.canal_id = ${canal.id} and c.identidade_id = ${contato.identidade_id} and m.direcao = 'saida' and m.criado_em > now() - make_interval(days => ${DIAS_RESPOSTA_A_ENVIO})
      and not (coalesce(m.extras->>'tipo', '') = any(${TIPOS_AUTOMATICOS}))
    order by m.criado_em desc limit 1`
  if (envio && canal.setores_atendidos.includes(String(envio.setor_id))) return { setor: String(envio.setor_id), motivo: 'resposta_a_envio' }
  if (!contato.cliente_id || contato.cliente_inferido) return null
  const setores = await tx`select distinct setor_id from carteira_cliente where cliente_id = ${contato.cliente_id} and arquivado_em is null and setor_id is not null limit 2`
  const unico = setores.length === 1 ? String(setores[0]!.setor_id) : null
  return unico && canal.setores_atendidos.includes(unico) ? { setor: unico, motivo: 'setor_unico' } : null
}

/* ---------- Fora do horário ---------- */

/**
 * A resposta automática fixa, sem IA, uma vez por período fechado (A.10, A.12). Só com o horário
 * ligado. Não sai se uma pessoa falou na última hora: quem está em conversa não recebe robô.
 */
export async function avisarForaDoHorario(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal, esc: Escritorio): Promise<boolean> {
  if (esc.aberto(d.agora())) return false
  // Uma por período fechado: a de agora vale até a próxima abertura, mesmo que a pessoa abra outra conversa.
  const [ja] = await tx`
    select 1 from mensagem m join conversa v on v.id = m.conversa_id
    where v.canal_id = ${canal.id} and v.identidade_id = ${c.identidade_id} and m.direcao = 'saida' and ((m.extras->>'tipo' = 'fora_do_horario' and (m.extras->>'retomar_em')::timestamptz > ${d.agora()}) or (m.autor_tipo = 'usuario' and m.criado_em > ${d.agora()}::timestamptz - interval '1 hour')) limit 1`
  if (ja) return false
  const nome = await nomeDoContato(tx, c)
  await falar(tx, c, canal, { tipo: 'sistema', escritorio: canal.nome }, { tipo: 'sistema', id: null }, foraDoHorario(ambienteDe(d, esc, nome)), { ...comCadastro(nome), tipo: 'fora_do_horario', natureza: 'resposta', retomar_em: esc.abre_em(d.agora()).toISOString() })
  return true
}

/* ---------- Fluxo do chatbot, sem IA ---------- */

export interface FluxoPublicado {
  fluxo_id: string
  versao: number
  definicao: DefinicaoFluxo
}
/** O fluxo publicado do número. Sem nenhum, publica o de partida (A.2): o menu nunca fica sem fluxo. */
export async function fluxoDoCanal(d: DepsCrm, tx: Tx, canal: Canal): Promise<FluxoPublicado> {
  // A trava é da linha do canal: duas primeiras mensagens juntas não criam dois fluxos.
  const [c] = await tx`select fluxo_id from canal where id = ${canal.id} for update`
  if (c?.fluxo_id) {
    const [v] = await tx`select versao, definicao from fluxo_versao where fluxo_id = ${c.fluxo_id} and estado = 'publicado'`
    if (v) return { fluxo_id: String(c.fluxo_id), versao: Number(v.versao), definicao: DefinicaoFluxo.parse(v.definicao) }
  }
  const definicao = fluxoDePartida(canal.setores_atendidos)
  let fluxo_id = c?.fluxo_id as string | null
  if (!fluxo_id) {
    const [f] = await tx`insert into fluxo_atendimento (escritorio_id, nome, versao_publicada) values (${canal.escritorio_id}, ${`Atendimento · ${canal.nome}`}, 1) returning id`
    fluxo_id = String(f!.id)
    await tx`update canal set fluxo_id = ${fluxo_id} where id = ${canal.id}`
  }
  const [n] = await tx`select coalesce(max(versao), 0) + 1 as versao from fluxo_versao where fluxo_id = ${fluxo_id}`
  const versao = Number(n!.versao)
  await tx`insert into fluxo_versao (escritorio_id, fluxo_id, versao, estado, definicao, hash, publicado_em) values (${canal.escritorio_id}, ${fluxo_id}, ${versao}, 'publicado', ${tx.json(definicao as never)}, ${hashDe(definicao)}, now())`
  await tx`update fluxo_atendimento set versao_publicada = ${versao} where id = ${fluxo_id}`
  await d.eventos.gravar(tx, ctxSistema(canal.escritorio_id), { nome: 'fluxo.publicar', ferramenta: 'fluxo.publicar', nivel: 'executar', resultado: 'ok', texto: `Fluxo de partida publicado para ${canal.nome}`, setor: canal.setor_entrada_id, resultado_ref: fluxo_id, argumentos_resumo: { fluxo_id, versao } })
  return { fluxo_id, versao, definicao }
}

export const ambienteDe = (d: DepsCrm, esc: Escritorio, nome: string | null): AmbienteFluxo => ({ nome, escritorio: esc.nome, horario: esc.texto_horario, mensagem_fora: esc.mensagem_fora, dentroDoHorario: () => esc.aberto(d.agora()) })

/** O nome que um integrante escreveu não vai a ninguém até uma pessoa confirmar; nem o certo, a quem escreve de um endereço que ele pôs no cadastro. */
async function nomeDoContato(tx: Tx, c: Conversa) {
  const [p] = c.pessoa_id ? await tx`select nome from pessoa where id = ${c.pessoa_id} and ${nomeAConfirmar(tx, tx`pessoa.id`)} is null and ${enderecoAConfirmar(tx, tx`${c.identidade_id}`)} is null` : []
  return primeiroNome((p?.nome as string | undefined) ?? null)
}

/** O texto pode levar o nome do contato: na saída, não vai para endereço que ninguém confirmou. */
const comCadastro = (nome: string | null) => (nome ? { com_cadastro: true } : {})

const EVENTO_DO_FIM = { roteado: null, pediu_pessoa: 'fluxo.pedir_pessoa', expirou: 'fluxo.expirar', fim: 'fluxo.terminar', fora_do_menu: 'fluxo.sair_do_menu' } as const

/** Começa o fluxo numa conversa nova (ou de quem voltou depois de expirar). */
export async function iniciarFluxo(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal) {
  const f = await fluxoDoCanal(d, tx, canal)
  const [x] = await tx`
    insert into execucao_fluxo (escritorio_id, conversa_id, canal_id, fluxo_id, versao, estado) values (${c.escritorio_id}, ${c.id}, ${canal.id}, ${f.fluxo_id}, ${f.versao}, '{}'::jsonb)
    on conflict (escritorio_id, conversa_id) where resultado is null do nothing returning id`
  if (!x) return avancarFluxo(d, tx, c, canal, { tipo: 'mensagem', texto: '' })
  await tx`update conversa set no_fluxo = true where id = ${c.id}`
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id), { nome: 'fluxo.iniciar', ferramenta: 'fluxo.executar', nivel: 'executar', resultado: 'ok', texto: 'Conversa entrou no fluxo de atendimento', cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, fluxo_id: f.fluxo_id, versao: f.versao } })
  await aplicarPasso(d, tx, c, canal, { id: String(x.id), definicao: f.definicao, estado: null, lembrete_enviado: false }, { tipo: 'iniciar' })
}

/** Uma entrada do cliente (ou o relógio) num fluxo em andamento, na versão em que ele começou. */
export async function avancarFluxo(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal, entrada: EntradaFluxo): Promise<boolean> {
  const [x] = await tx`
    select x.id, x.estado, x.lembrete_enviado_em, v.definicao from execucao_fluxo x join fluxo_versao v on v.fluxo_id = x.fluxo_id and v.versao = x.versao
    where x.conversa_id = ${c.id} and x.resultado is null for update of x`
  if (!x) return false
  await aplicarPasso(d, tx, c, canal, { id: String(x.id), definicao: DefinicaoFluxo.parse(x.definicao), estado: x.estado as EstadoFluxo, lembrete_enviado: Boolean(x.lembrete_enviado_em) }, entrada)
  return true
}

async function aplicarPasso(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal, x: { id: string; definicao: DefinicaoFluxo; estado: EstadoFluxo | null; lembrete_enviado: boolean }, entrada: EntradaFluxo) {
  const esc = await lerEscritorio(tx)
  const nome = await nomeDoContato(tx, c)
  const s = passoDoFluxo(x.definicao, x.estado, entrada, ambienteDe(d, esc, nome))
  const ctx = ctxSistema(c.escritorio_id)
  const base = { ferramenta: 'fluxo.executar', nivel: 'executar' as const, resultado: 'ok' as const, cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id }
  let atraso = 0
  for (const m of s.enviar) {
    atraso += m.atraso_s
    await falar(tx, c, canal, { tipo: 'sistema', escritorio: canal.nome }, { tipo: 'sistema', id: null }, m.texto, { ...comCadastro(nome), tipo: 'fluxo', natureza: 'resposta', execucao_fluxo_id: x.id, ...(atraso ? { sair_em: new Date(d.agora().getTime() + atraso * 1000).toISOString() } : {}) })
  }
  for (const e of s.escolhas) await d.eventos.gravar(tx, ctx, { ...base, nome: 'fluxo.opcao_escolher', texto: `Cliente escolheu: ${e.rotulo}`, argumentos_resumo: { conversa_id: c.id, ...e } })
  if (entrada.tipo === 'lembrar') await d.eventos.gravar(tx, ctx, { ...base, nome: 'fluxo.lembrar', texto: 'Lembrete do fluxo enviado', argumentos_resumo: { conversa_id: c.id } })

  if (!s.fim) {
    const t = x.definicao.tempos
    if (entrada.tipo === 'lembrar') await tx`update execucao_fluxo set estado = ${tx.json(s.estado as never)}, lembrar_em = null, lembrete_enviado_em = now() where id = ${x.id}`
    // Um lembrete só por fluxo; o prazo recomeça a cada resposta do cliente.
    else await tx`update execucao_fluxo set estado = ${tx.json(s.estado as never)}, lembrar_em = case when ${x.lembrete_enviado} then null else now() + make_interval(mins => ${t.lembrete_min}) end, expira_em = now() + make_interval(mins => ${t.expiracao_min}) where id = ${x.id}`
    return
  }
  const setor = s.fim.setor ?? canal.setor_entrada_id
  await tx`update execucao_fluxo set estado = ${tx.json(s.estado as never)}, resultado = ${s.fim.resultado}, bloco_final = ${s.fim.bloco}, escolha = ${s.estado.escolha}, setor_destino = ${s.fim.resultado === 'fim' ? null : setor}, encerrado_em = now(), lembrar_em = null, expira_em = null where id = ${x.id}`
  const dados = Object.fromEntries(Object.entries(s.estado.dados).filter(([, v]) => v !== null))
  if (Object.keys(dados).length) await tx`update conversa set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ dados_do_fluxo: dados } as never)} where id = ${c.id}`
  const evento = EVENTO_DO_FIM[s.fim.resultado]
  if (evento) await d.eventos.gravar(tx, ctx, { ...base, nome: evento, texto: `Fluxo terminou: ${s.fim.resultado.replaceAll('_', ' ')}`, argumentos_resumo: { conversa_id: c.id, bloco: s.fim.bloco } })
  if (s.fim.resultado === 'fim') {
    await tx`update conversa set no_fluxo = false, status = 'resolvida', resolvida_em = now(), motivo_resolucao = 'fluxo', etiquetas = array_append(array_remove(etiquetas, 'triada'), 'triada') where id = ${c.id}`
    return
  }
  // Quem expirou sem escolher não foi triado: se voltar, a mensagem nova recomeça pela regra de A.4.
  if (s.fim.resultado === 'expirou') {
    await tx`update conversa set no_fluxo = false, status = 'nova', etiquetas = array_append(array_remove(etiquetas, 'sem_escolha'), 'sem_escolha') where id = ${c.id}`
    return
  }
  await rotear(d, tx, ctx, c, { setor, origem: 'menu', etiquetas: s.fim.etiquetas, responsavel: s.fim.responsavel, escolha: s.estado.escolha })
}

/** Responsável que ainda pode atender o setor; senão, a conversa volta à fila (4.4). */
export async function responsavelValido(tx: Tx, c: Conversa) {
  return c.responsavel_id && (await atendeSetor(tx, c.responsavel_id, c.setor_id)) ? c.responsavel_id : null
}
