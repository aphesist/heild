import { createHash, randomUUID } from 'node:crypto'
import { comEscritorio, ErroHeild, type Tx } from '@heild/processos'
import { CATEGORIAS_DE_ENVIO, CategoriaEnvio, type Destinatario, dentroDoHorario, modoDeEnvioPara, respondeComDado, proximaAbertura, proximoDia, type HorarioAtendimento } from '@heild/integrantes'
import type { AdaptadorCanal, Saida } from './adaptadores/contrato.ts'
import { restricaoDo } from './adaptadores/waha.ts'
import { adaptadorDe, avisar, contextoDoCanal, ehEmail, gestores, lerCanal, lerEscritorio, mudarSituacao, restringir, situacaoDoAceite, type Canal } from './canal.ts'
import { foraDoAprovado } from './aprovado.ts'
import { ANEXO_SEM_CLIENTE, anexosDeFora, arquivadoDesde, clienteCerto, descadastro, liberarMudanca, remetenteAConfirmar } from './conversa.ts'
import { ehAutomatica, TIPOS_AUTOMATICOS, TIPOS_FIXOS } from './atendimento.ts'
import { destinatarioDe, DESTINO_MUDOU, mesmoEndereco } from './destino.ts'
import { avisarFalha, confirmarEntrega, quemEscreveu } from './entrada.ts'
import { antesDeEnviar, ErroConector, ErroEmDuvida, type ContextoCanal } from './externo.ts'
import { clienteMudou, emNomeDe, semEscritorio, type DepsCrm } from './nucleo.ts'
import { oQueMudou, pedePessoa, type DoRegistro } from './registro.ts'
import { assuntoDe, nomeComoTexto, problemaDoAssunto, problemaDoTexto } from './texto.ts'

const TRAVA_S = 180
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** O id da mensagem no WhatsApp, derivado do nosso: reenviar a mesma não cria outra, e dá para conferir se saiu. */
export const idProprio = (mensagem_id: string) => `3EB0${createHash('sha256').update(mensagem_id).digest('hex').slice(0, 18).toUpperCase()}`

/** Recusa que a ferramenta também usa antes de aceitar a mensagem (mesma regra nas duas pontas). */
export interface Impedimento {
  codigo: 'OPT_OUT' | 'CONTATO_BLOQUEADO' | 'NUMERO_RESTRITO' | 'NUMERO_EM_AQUECIMENTO' | 'TETO_DIARIO' | 'MODELO_OBRIGATORIO' | 'FORA_DO_HORARIO_COMERCIAL' | 'SEM_ACEITE'
  mensagem: string
  tentar_de_novo_em: Date | null
}

interface Contexto {
  canal: Canal
  identidade_id: string | null
  natureza: 'resposta' | 'iniciada'
  em_lote: boolean
  tem_modelo: boolean
  /** Aviso do escritório (guia, prazo): não sai a quem se descadastrou, mesmo que ele tenha escrito depois. */
  aviso?: boolean
}
/** As categorias de aviso, e o modelo que não diz a sua; as `resposta_*` respondem a quem perguntou. */
export const ehAviso = (categoria: unknown, modelo = false) => (modelo || CategoriaEnvio.safeParse(categoria).success) && !String(categoria ?? '').startsWith('resposta_')

/** Resposta a quem escreveu na última semana, depois de qualquer descadastro; o resto é iniciativa nossa. */
export async function naturezaDoEnvio(d: DepsCrm, tx: Tx, canal: Canal, identidade_id: string | null): Promise<'resposta' | 'iniciada'> {
  if (!identidade_id) return 'iniciada'
  const [k] = await tx`
    select max(k.ultima_entrada_em) > ${d.agora()}::timestamptz - interval '7 days' and max(k.ultima_entrada_em) > coalesce(${descadastro(tx, tx`${identidade_id}`)}, '-infinity') as responde
    from contato_canal k where k.canal_id = ${canal.id} and k.identidade_id = ${identidade_id}`
  return k?.responde ? 'resposta' : 'iniciada'
}

/**
 * Pode sair agora? Opt-out e bloqueio valem para o que o escritório inicia (responder a quem escreveu
 * é sempre possível), e a restrição também; aquecimento e teto valem para contato que nunca nos escreveu.
 */
export async function impedimento(d: DepsCrm, tx: Tx, p: Contexto): Promise<Impedimento | null> {
  const agora = d.agora()
  const [i] = p.identidade_id ? await tx`select ${descadastro(tx, tx`${p.identidade_id}`)} as opt_out_em, bloqueada_em from identidade where id = ${p.identidade_id}` : []
  if (i?.bloqueada_em) return { codigo: 'CONTATO_BLOQUEADO', mensagem: 'Este contato está bloqueado.', tentar_de_novo_em: null }
  if ((p.natureza === 'iniciada' || p.aviso) && i?.opt_out_em) return { codigo: 'OPT_OUT', mensagem: 'O contato pediu para não receber avisos. Só dá para responder quando ele escrever.', tentar_de_novo_em: null }
  if (ehEmail(p.canal)) return null
  const [k] = p.identidade_id ? await tx`select max(ultima_entrada_em) as entrada, min(primeira_saida_em) as saida from contato_canal where canal_id = ${p.canal.id} and identidade_id = ${p.identidade_id}` : []
  // Os dois conectores: insistir com o número restrito é o que faz o WhatsApp banir.
  if (p.natureza === 'iniciada' && p.canal.restrito_ate && new Date(p.canal.restrito_ate) > agora) return { codigo: 'NUMERO_RESTRITO', mensagem: 'O WhatsApp restringiu este número: até o prazo, só dá para responder a quem escreve.', tentar_de_novo_em: new Date(p.canal.restrito_ate) }
  if (p.canal.conector === 'whatsapp_cloud') {
    // A janela oficial: 24 h desde a última mensagem do cliente; depois, só modelo aprovado.
    if (!p.tem_modelo && (!k?.entrada || agora.getTime() - new Date(k.entrada).getTime() > 24 * 3_600_000)) return { codigo: 'MODELO_OBRIGATORIO', mensagem: 'Passaram mais de 24 h da última mensagem do cliente: use um modelo aprovado.', tentar_de_novo_em: null }
    return null
  }
  const aceite = await situacaoDoAceite(tx, agora)
  if (aceite.situacao === 'sem_aceite' || aceite.situacao === 'vencido') return { codigo: 'SEM_ACEITE', mensagem: 'Falta o aceite do risco da integração não oficial.', tentar_de_novo_em: null }
  if (p.natureza === 'resposta') return null
  if (!k?.entrada) {
    if (p.canal.aquecimento_ate && new Date(p.canal.aquecimento_ate) > agora) return { codigo: 'NUMERO_EM_AQUECIMENTO', mensagem: 'Número novo: nas duas primeiras semanas ele só responde a quem escreve.', tentar_de_novo_em: new Date(p.canal.aquecimento_ate) }
    if (!k?.saida) {
      const [r] = await tx`select novos_no_dia, dia = (${agora}::timestamptz at time zone 'America/Sao_Paulo')::date as hoje from ritmo_canal where canal_id = ${p.canal.id}`
      if (r?.hoje && Number(r.novos_no_dia) >= d.config.novos_por_dia) return { codigo: 'TETO_DIARIO', mensagem: `O número já falou com ${d.config.novos_por_dia} contatos novos hoje.`, tentar_de_novo_em: proximaAbertura(proximoDia(agora, 'America/Sao_Paulo'), d.config.comercial as HorarioAtendimento, 'America/Sao_Paulo') }
    }
  }
  if (p.em_lote) {
    const esc = await lerEscritorio(tx)
    const h = esc.horario ?? (d.config.comercial as HorarioAtendimento)
    if (!dentroDoHorario(agora, h, esc.fuso)) return { codigo: 'FORA_DO_HORARIO_COMERCIAL', mensagem: 'Envio em lote só sai em horário comercial.', tentar_de_novo_em: proximaAbertura(agora, h, esc.fuso) }
  }
  return null
}

/* ---------- Caixa de saída ---------- */

export async function processarSaidas(d: DepsCrm): Promise<number> {
  await avisarCanceladas(d)
  const canais = await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_canais_com_saida(50)`)
  const feitas = await Promise.all(canais.map((c) => drenarCanal(d, String(c.escritorio_id), String(c.canal_id))))
  return feitas.reduce((a, b) => a + b, 0)
}

/**
 * O que o banco cancelou ao arquivar ou fundir o cliente (gatilho `cliente_saiu`): nada mais sai, nem depois
 * de desarquivar, e quem escreveu ou aprovou é avisado agora, não na data para a qual estava agendado.
 */
export async function avisarCanceladas(d: DepsCrm) {
  for (const x of await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_canceladas_a_avisar(200)`))
    await comEscritorio(d.sql, String(x.escritorio_id), async (tx) => {
      const [e] = await tx`update entrega_mensagem set avisar_cancelada = false where mensagem_id = ${x.mensagem_id} and avisar_cancelada returning erro_codigo, erro_mensagem`
      if (e) await avisarFalha(d, tx, String(x.mensagem_id), { codigo: String(e.erro_codigo), mensagem: String(e.erro_mensagem) })
    }).catch((e: Error) => console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', ...x, erro: e.message.slice(0, 200) })))
}

/** Um número fala com uma voz só: a trava deixa um worker por canal, e as mensagens saem uma a uma. */
export async function drenarCanal(d: DepsCrm, escritorio_id: string, canal_id: string, maximo = 20): Promise<number> {
  const dono = randomUUID()
  const travou = await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const l = await tx`
      insert into ritmo_canal (escritorio_id, canal_id, travado_ate, travado_por) values (${escritorio_id}, ${canal_id}, now() + make_interval(secs => ${TRAVA_S}), ${dono})
      on conflict (escritorio_id, canal_id) do update set travado_ate = excluded.travado_ate, travado_por = excluded.travado_por where ritmo_canal.travado_ate is null or ritmo_canal.travado_ate < now() returning canal_id`
    return l.length > 0
  })
  if (!travou) return 0
  let n = 0
  try {
    while (n < maximo && (await enviarProxima(d, escritorio_id, canal_id, dono))) n++
  } finally {
    await comEscritorio(d.sql, escritorio_id, (tx) => tx`update ritmo_canal set travado_ate = null, travado_por = null where canal_id = ${canal_id} and travado_por = ${dono}`)
  }
  return n
}

interface Pronta {
  canal: Canal
  adaptador: AdaptadorCanal
  mensagem_id: string
  conversa_id: string
  natureza: 'resposta' | 'iniciada'
  tentativas: number
  esperas: number
  automatica: boolean
  criado_em: Date
  sair_em: Date
  limite_desde: Date | null
  /** Quando quem escreveu soube que ela espera. */
  avisada_em: Date | null
  telefone: string | null
  identidade_id: string | null
  chat_id: string | null
  visto: string | null
  saida: Omit<Saida, 'chat_id' | 'anexos'>
  anexos: { documento_id: string; nome: string; mime: string; caminho: string; hash: string }[]
}

async function enviarProxima(d: DepsCrm, escritorio_id: string, canal_id: string, dono: string): Promise<boolean> {
  const vez: { mensagem_id?: string } = {}
  let p: Awaited<ReturnType<typeof separar>>
  try {
    p = await comEscritorio(d.sql, escritorio_id, (tx) => separar(d, tx, canal_id, dono, vez))
  } catch (e) {
    if (!vez.mensagem_id) throw e
    await naoDeuParaLer(d, escritorio_id, vez.mensagem_id, e as Error)
    return true
  }
  if (p === null) return false
  if (p === 'pulada') return true
  const x = contextoDoCanal(d, p.canal)
  let r: { id_externo: string; fio?: string }
  try {
    const chat_id = p.chat_id ?? (p.telefone && p.adaptador.chatDe ? await antesDeEnviar(() => p.adaptador.chatDe!(x, p.telefone!)) : null)
    if (!chat_id) throw new ErroConector('RECUSADO', 'Este contato não tem WhatsApp.', { codigo_externo: 'SEM_WHATSAPP' })
    if (!p.chat_id && p.identidade_id)
      await comEscritorio(d.sql, escritorio_id, (tx) => tx`insert into contato_canal (escritorio_id, canal_id, chat_id, identidade_id, telefone) values (${escritorio_id}, ${canal_id}, ${chat_id}, ${p.identidade_id}, ${p.telefone}) on conflict do nothing`)
    const anexos = await Promise.all(p.anexos.map(async (a) => ({ nome: a.nome, mime: a.mime, bytes: await d.armazem.ler({ escritorio_id, caminho: a.caminho }) }))).catch(() => {
      throw new ErroConector('RECUSADO', 'O arquivo não está mais no armazenamento.', { codigo_externo: 'ARQUIVO' })
    })
    // O que sai é o arquivo que estava lá quando a mensagem foi escrita e, se for o caso, aprovada.
    if (anexos.some((a, i) => createHash('sha256').update(a.bytes).digest('hex') !== p.anexos[i]!.hash)) throw new ErroConector('RECUSADO', ANEXO_MUDOU, { codigo_externo: 'ANEXO_MUDOU' })
    const digitando = Math.min(Math.max(p.saida.texto.length * d.config.digitando.ms_por_letra, d.config.digitando.minimo_ms), d.config.digitando.maximo_ms)
    await p.adaptador.preparar?.(x, chat_id, p.visto, () => dormir(digitando))
    r = await p.adaptador.enviar(x, { ...p.saida, chat_id, anexos })
    p.chat_id = chat_id
  } catch (e) {
    await falhou(d, escritorio_id, p, x, e as Error)
    return true
  }
  await comEscritorio(d.sql, escritorio_id, (tx) => saiu(d, tx, p, r))
  return true
}

const ANEXO_MUDOU = 'O arquivo mudou depois que a mensagem foi escrita. Anexe de novo e mande outra.'
/**
 * A mensagem que falhou por pouco e volta em instantes ainda segura a vez da conversa; a resposta que o
 * fornecedor mandou esperar, até o prazo dela. A automática que espera não segura o que uma pessoa escreve.
 */
const REPETE_EM_S = 330

/**
 * O banco recusou a conferência desta mensagem: nada saiu. Tenta de novo, com espera crescente; no limite
 * das tentativas ela falha, quem escreveu e a gestão ficam sabendo, e as que esperam atrás dela saem.
 */
async function naoDeuParaLer(d: DepsCrm, escritorio_id: string, mensagem_id: string, erro: Error) {
  console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', mensagem_id, erro: erro.message.slice(0, 200) }))
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [e] = await tx`
      update entrega_mensagem set tentativas = tentativas + 1, erro_codigo = 'ERRO_INTERNO', erro_mensagem = ${NAO_DEU}, sair_em = now() + make_interval(secs => least(5 * 2 ^ tentativas, 300))
      where mensagem_id = ${mensagem_id} and estado = 'na_fila' returning tentativas, (select setor_id from conversa where id = conversa_id) as setor_id, conversa_id`
    if (!e || Number(e.tentativas) < d.config.tentativas_envio) return
    await tx`update entrega_mensagem set estado = 'falhou' where mensagem_id = ${mensagem_id}`
    await tx`update mensagem set status_entrega = 'falhou' where id = ${mensagem_id}`
    await avisarFalha(d, tx, mensagem_id, { codigo: 'ERRO_INTERNO', mensagem: NAO_DEU })
    await avisar(tx, escritorio_id, await gestores(tx, [String(e.setor_id)]), { categoria: 'canal', prioridade: 'alta', titulo: 'Uma mensagem não pôde ser conferida', corpo: `${NAO_DEU} Se acontecer com outras, chame o suporte.`, setor_id: String(e.setor_id), acao: { tela: 'crm.conversa', conversa_id: e.conversa_id, mensagem_id } })
  })
}
const NAO_DEU = 'O sistema não conseguiu conferir esta mensagem antes de enviar, e ela não saiu.'

/** Escolhe a próxima e a marca como `enviando`, na mesma transação em que confere as regras. */
async function separar(d: DepsCrm, tx: Tx, canal_id: string, dono: string, vez: { mensagem_id?: string }): Promise<Pronta | 'pulada' | null> {
  const [t] = await tx`update ritmo_canal set travado_ate = now() + make_interval(secs => ${TRAVA_S}) where canal_id = ${canal_id} and travado_por = ${dono} returning proxima_iniciada_em is null or proxima_iniciada_em <= now() as livre`
  if (!t) return null
  const canal = await lerCanal(tx, canal_id)
  if (canal.situacao !== 'conectado') return null
  // Respostas primeiro. Dentro da conversa, a ordem em que foram escritas; a que foi adiada (agendada,
  // restrição, horário) ou espera o ritmo das iniciadas não segura as que vêm depois dela.
  const [e] = await tx`
    select e.mensagem_id, e.criado_em, e.conversa_id, e.natureza, e.em_lote, e.tentativas, e.esperas_do_limite, e.limite_desde, e.limite_avisado_em, e.sair_em, ${ehAutomatica(tx, 'm')} as automatica, c.assumida_em, c.status, c.resolvida_em, c.motivo_resolucao, m.autor_tipo, m.autor_id, m.corpo, m.extras, m.canal, c.identidade_id, c.pessoa_id, c.cliente_id, c.cliente_inferido, c.assunto, coalesce(c.extras ? 'de_integrante', false) and c.assunto is not null as assunto_de_integrante, c.fio_externo,
      e.cancelada_em is not null or ar.desde is not null and not (m.autor_tipo = 'usuario' and coalesce(m.extras->>'tipo', '') <> 'modelo' and m.criado_em > ar.desde) as cliente_arquivado
    from entrega_mensagem e join mensagem m on m.id = e.mensagem_id and m.criado_em = e.criado_em join conversa c on c.id = e.conversa_id cross join lateral (select ${arquivadoDesde(tx, tx`c.cliente_id`, tx`c.pessoa_id`)} as desde) ar
    where e.canal_id = ${canal_id} and e.estado = 'na_fila' and e.sair_em <= now() and (e.natureza = 'resposta' or ${Boolean(t.livre)})
      and not exists (select 1 from entrega_mensagem a where a.conversa_id = e.conversa_id and a.canal_id = e.canal_id and (a.estado = 'enviando' or (a.estado = 'na_fila' and (a.natureza = 'resposta' or ${Boolean(t.livre)}) and (a.sair_em <= now()
        or (((a.erro_codigo = 'LIMITE_EXTERNO' and a.natureza = 'resposta') or ((a.tentativas > 0 or a.erro_codigo is not null) and a.sair_em < now() + make_interval(secs => ${REPETE_EM_S})))
          and (${ehAutomatica(tx, 'm')} or not exists (select 1 from mensagem o where o.id = a.mensagem_id and o.criado_em = a.criado_em and ${ehAutomatica(tx, 'o')})))))) and (a.criado_em, a.mensagem_id) < (e.criado_em, e.mensagem_id))
    order by (e.natureza = 'resposta') desc, e.sair_em, e.criado_em limit 1 for update of e skip locked`
  if (!e) return null
  vez.mensagem_id = String(e.mensagem_id)
  const extras = (e.extras ?? {}) as { anexos?: { documento_id: string; hash?: string; nome?: string }[]; motivada_por?: string; modelo_id?: string; modelo?: Saida['modelo']; responde_a?: string; assunto?: string; categoria?: string | null; modo?: string; aprovada_por?: { usuario_id?: string; cartao_id?: string }; tipo?: string; quem_fala?: string; junto_de?: string; destino?: Pick<Destinatario, 'canal' | 'chave' | 'chat_id'>; cliente_id?: string | null; cliente_certo?: boolean; registro?: DoRegistro; com_cadastro?: boolean }
  const automatica = Boolean(e.automatica)
  const adiar = async (ate: Date) => {
    if (automatica) return perdeuAHora()
    // Nunca para agora: adiada e pronta ao mesmo tempo, a mensagem seria pega em laço.
    // Parada por outro motivo, ela não está sendo recusada: o prazo do limite anda junto e só volta a contar na hora nova.
    await tx`update entrega_mensagem set sair_em = greatest(${ate}::timestamptz, now() + interval '30 seconds'), limite_desde = limite_desde + (greatest(${ate}::timestamptz, now() + interval '30 seconds') - now()), limite_avisado_em = null, erro_codigo = null, erro_mensagem = null where mensagem_id = ${e.mensagem_id}`
    return 'pulada' as const
  }
  const recusar = async (codigo: string, mensagem: string, calado = false) => {
    await tx`update entrega_mensagem set estado = 'falhou', erro_codigo = ${codigo}, erro_mensagem = ${mensagem} where mensagem_id = ${e.mensagem_id}`
    await tx`update mensagem set status_entrega = 'falhou' where id = ${e.mensagem_id}`
    await avisarFalha(d, tx, String(e.mensagem_id), { codigo, mensagem }, calado)
    return 'pulada' as const
  }
  // Toda saída passa por aqui: é a última conferência, e quem escreveu ou aprovou é avisado.
  if (e.cliente_arquivado) return recusar('CLIENTE_ARQUIVADO', 'O cliente foi arquivado depois que esta mensagem foi preparada, e ela não saiu. Se ele ainda precisa saber, escreva de novo na conversa.')
  const email = ehEmail(canal)
  // Pergunta da triagem, menu e "estamos fechados" são da hora em que nasceram: atrasados, não saem.
  const perdeuAHora = () => recusar('PERDEU_A_HORA', PERDEU_A_HORA)
  if (automatica) {
    const nasceu = new Date(e.criado_em)
    const depois = (x: Date | null) => x !== null && new Date(x) > nasceu
    const [falou] = await tx`select 1 from mensagem where conversa_id = ${e.conversa_id} and direcao = 'saida' and autor_tipo = 'usuario' and criado_em > ${nasceu} limit 1`
    // Transferida: quem atende está na conversa nova, e por esta só sai o aviso de que mudou.
    const encerrou = e.status === 'resolvida' && (e.motivo_resolucao === 'transferida' ? extras.tipo !== 'aviso_transferencia' : e.motivo_resolucao !== 'fluxo' && depois(e.resolvida_em))
    if (falou || encerrou || depois(e.assumida_em)) return recusar('PESSOA_ASSUMIU', 'Uma pessoa assumiu a conversa antes de a resposta automática sair.', true)
    if (d.agora().getTime() - nasceu.getTime() > d.config.conversando_min * 60_000) return perdeuAHora()
  }
  // O texto foi escrito para um cliente: se a conversa passou a outro, ele não vale mais.
  if (clienteMudou(extras, { cliente_id: e.cliente_id, cliente_certo: clienteCerto(e as never) })) return recusar('CLIENTE_MUDOU', 'O cliente desta conversa mudou depois que a mensagem foi escrita. Confira o texto e mande de novo.')
  // O dado que veio de um registro é lido de novo, também na mensagem aprovada ou agendada por uma pessoa: o prazo pode ter mudado.
  const mudou = extras.registro ? await oQueMudou(tx, { categoria: extras.categoria, registro: extras.registro, cliente_id: e.cliente_id }) : null
  if (mudou) return recusar('DADO_MUDOU', `A mensagem não saiu. ${mudou}`)
  const aviso = ehAviso(extras.categoria, extras.tipo === 'modelo')
  // Tudo é decidido de novo na hora de sair: entre escrever e enviar podem passar meses.
  const natureza = e.natureza === 'resposta' ? await naturezaDoEnvio(d, tx, canal, e.identidade_id) : 'iniciada'
  if (natureza !== e.natureza) {
    await tx`update entrega_mensagem set natureza = ${natureza} where mensagem_id = ${e.mensagem_id}`
    if (!t.livre) return 'pulada'
  }
  const aprovada = Boolean(extras.aprovada_por) || extras.modo === 'cartao'
  const automatico = TIPOS_AUTOMATICOS.includes(extras.tipo ?? '')
  const atual = await destinatarioDe(tx, { canal, identidade_id: e.identidade_id as string | null })
  const [k] = atual ? await tx`select ultima_entrada_em is not null as escreveu, ultima_entrada_em > coalesce(ultima_saida_em, 'epoch') as responder from contato_canal where canal_id = ${canal_id} and identidade_id = ${e.identidade_id} order by ultima_entrada_em desc nulls last limit 1` : []
  // O que falta é uma pessoa ver: a mensagem vira o cartão que o integrante teria pedido.
  const pedirPessoa = async (codigo: string, mensagem: string) => {
    const pediu = await virarCartao(d, tx, canal.escritorio_id, { autor_id: e.autor_tipo === 'integrante' ? (e.autor_id as string | null) : null, conversa_id: String(e.conversa_id), corpo: String(e.corpo), extras })
    return recusar(codigo, `${mensagem} ${pediu ? 'Ela virou um cartão, para uma pessoa conferir.' : 'Ela não saiu: uma pessoa responde.'}`, pediu)
  }
  // O contato pode ter passado a falar de outro endereço dele: a mensagem segue no que ela tinha quando foi escrita, se ainda é dele.
  const seguiu = atual && extras.destino?.chat_id && !mesmoEndereco(extras.destino, atual) && (await tx`select 1 from contato_canal where canal_id = ${canal_id} and chat_id = ${extras.destino.chat_id} and identidade_id = ${e.identidade_id}`).length > 0
  const destino = atual && extras.destino && seguiu ? { ...atual, ...extras.destino, endereco: email ? extras.destino.chave : extras.destino.chat_id! } : atual
  if (!destino || !extras.destino || !mesmoEndereco(extras.destino, destino)) return recusar('DESTINO_MUDOU', DESTINO_MUDOU)
  // O assunto que um integrante escreveu só sai por cartão que o mostrou.
  if (e.autor_tipo === 'integrante' && !aprovada && email && e.assunto_de_integrante) return pedirPessoa('SEM_APROVACAO', 'O assunto deste e-mail foi escrito por um integrante, e ninguém o aprovou.')
  // O endereço que um integrante cadastrou, ninguém conferiu. A quem escreveu dali, só o texto fixo do escritório responde, sem nada do cadastro.
  const fixa = TIPOS_FIXOS.includes(extras.tipo ?? '') && !extras.com_cadastro
  if (e.autor_tipo !== 'usuario' && !aprovada && destino.a_confirmar && !(fixa && k?.escreveu)) return pedirPessoa('ENDERECO_A_CONFIRMAR', `O endereço deste contato foi cadastrado por ${destino.a_confirmar}, e ninguém o confirmou.`)
  if (e.autor_tipo === 'integrante') {
    const categoria = CategoriaEnvio.safeParse(extras.categoria)
    if (!categoria.success && !aprovada && !automatico) return pedirPessoa('SEM_APROVACAO', 'Um integrante escreveu esta mensagem, e ninguém a aprovou.')
    if (categoria.success) {
      const modo = await modoDeEnvioPara(tx, categoria.data, e.cliente_inferido ? null : e.cliente_id)
      const nome = CATEGORIAS_DE_ENVIO[categoria.data].nome
      if (modo === 'desligado') return recusar('ENVIO_DESLIGADO', `O envio de "${nome}" pela IA foi desligado: o aviso fica com uma pessoa.`)
      if (modo !== 'automatico' && !aprovada) return recusar('SEM_APROVACAO', `O envio de "${nome}" deixou de ser automático para este cliente e ninguém aprovou esta mensagem.`)
      if (!aprovada) {
        // Sozinha, a mensagem com dado do cliente tem o registro dele no texto, só o documento dela em anexo, e vai a um contato dele.
        const p = respondeComDado(categoria.data) ? await pedePessoa(tx, { registro: extras.registro, corpo: String(e.corpo), documento_ids: (extras.anexos ?? []).map((a) => a.documento_id), pessoa_id: e.pessoa_id, cliente_id: e.cliente_id }) : null
        if (p) return recusar(p.codigo, p.mensagem)
        // A resposta é à pergunta que ele fez: se escreveu de novo ("esquece, quero cancelar"), uma pessoa lê antes.
        if (ehResposta(categoria.data) && (await escreveuDepois(tx, { motivo: extras.motivada_por ?? null, criado_em: e.criado_em as Date, identidade_id: e.identidade_id as string | null, conversa_id: String(e.conversa_id) }))) {
          return pedirPessoa('CLIENTE_ESCREVEU_DE_NOVO', 'O cliente escreveu de novo, ou mudou o que tinha escrito, antes de a resposta automática sair.')
        }
      }
    }
    const [r] = await tx`select ${remetenteAConfirmar(tx, tx`${e.conversa_id}`)} as duvida`
    if (r!.duvida) return recusar('REMETENTE_NAO_CONFIRMADO', 'O remetente do último e-mail desta conversa não foi confirmado: só uma pessoa responde.')
  }
  // O que ninguém escreveu nem aprovou não acorda o cliente. Quem acabou de escrever está conversando, e recebe resposta; aviso espera a hora.
  if (e.autor_tipo !== 'usuario' && !aprovada) {
    const [k] = e.identidade_id && !aviso ? await tx`select max(ultima_entrada_em) > ${d.agora()}::timestamptz - make_interval(mins => ${d.config.conversando_min}) as conversando from contato_canal where canal_id = ${canal_id} and identidade_id = ${e.identidade_id}` : []
    const { fuso } = await lerEscritorio(tx)
    if (!k?.conversando && !dentroDoHorario(d.agora(), d.config.avisos, fuso)) return adiar(proximaAbertura(d.agora(), d.config.avisos, fuso))
  }
  const imp = await impedimento(d, tx, { canal, identidade_id: e.identidade_id, natureza, em_lote: e.em_lote, tem_modelo: Boolean(extras.modelo), aviso })
  if (imp?.codigo === 'SEM_ACEITE') {
    await mudarSituacao(d, tx, canal, 'pausado', imp.mensagem)
    return null
  }
  if (imp) return imp.tentar_de_novo_em ? adiar(imp.tentar_de_novo_em) : recusar(imp.codigo, imp.mensagem)

  const [ult] = await tx`select id_externo, extras from mensagem where conversa_id = ${e.conversa_id} and direcao = 'entrada' and id_externo is not null order by criado_em desc, id desc limit 1`
  const ids = (extras.anexos ?? []).map((a) => a.documento_id)
  const docs = ids.length ? await tx`select id, nome_arquivo, mime, caminho, cliente_id, hash_sha256 from documento where id = any(${ids})` : []
  if (docs.length !== ids.length) return recusar('ARQUIVO', 'O anexo não existe mais.')
  // Conferido de novo aqui: o cliente da conversa ou do documento pode ter mudado com a mensagem na fila.
  if (docs.some((x) => x.cliente_id !== null && (e.cliente_inferido || x.cliente_id !== e.cliente_id))) return recusar('DOCUMENTO_DE_OUTRO_CLIENTE', 'O anexo não é do cliente desta conversa.')
  if (ids.length && (await anexosDeFora(tx, String(e.conversa_id), ids)).length) return recusar('ANEXO_SEM_CLIENTE', ANEXO_SEM_CLIENTE)
  if (docs.some((x) => x.hash_sha256 !== extras.anexos!.find((a) => a.documento_id === x.id)!.hash)) return recusar('ANEXO_MUDOU', ANEXO_MUDOU)

  // O último assunto conferido é o que sai. O aviso do próprio sistema não leva o que um integrante escreveu.
  const assunto = email ? assuntoDe(extras.assunto ?? (e.autor_tipo === 'sistema' && e.assunto_de_integrante ? null : e.assunto), Boolean(ult)) : ''
  const ruim = (email && problemaDoAssunto(assunto)) || problemaDoTexto(String(e.corpo ?? ''))?.mensagem
  if (ruim) return recusar('TEXTO_COM_LACUNA', `A mensagem não saiu. ${ruim}`)

  // A última conferência, com tudo o que vai sair já decidido.
  const fora = aprovada ? await foraDoAprovado(d, tx, {
    cartao_id: extras.aprovada_por?.cartao_id ?? null, aprovada_por: extras.aprovada_por?.usuario_id ?? null, autor_id: e.autor_id as string | null, corpo: String(e.corpo ?? ''), quem_fala: extras.quem_fala ?? '', assunto,
    anexos: extras.anexos ?? [], junto_de: extras.junto_de ?? null, modelo: extras.modelo ?? null, destino,
  }) : null
  if (fora) {
    console.error(JSON.stringify({ nivel: 'seguranca', modulo: 'crm', codigo: fora.codigo, motivo: fora.motivo, escritorio_id: canal.escritorio_id, mensagem_id: e.mensagem_id, cartao_id: extras.aprovada_por?.cartao_id ?? null }))
    return recusar(fora.codigo, fora.mensagem)
  }

  const adaptador = adaptadorDe(d, canal)
  const id_proprio = idProprio(String(e.mensagem_id))
  // O WAHA aceita o nosso id no texto: gravado antes, o eco do webhook já encontra a mensagem.
  const usa_id = canal.conector === 'whatsapp_web' && !docs.length
  await tx`update entrega_mensagem set estado = 'enviando', enviando_desde = now(), tentativas = tentativas + 1 where mensagem_id = ${e.mensagem_id}`
  await liberarMudanca(tx, String(e.mensagem_id))
  if (usa_id) await tx`update mensagem set id_externo = ${id_proprio}, canal_id = ${canal_id} where id = ${e.mensagem_id}`
  else await tx`update mensagem set canal_id = ${canal_id} where id = ${e.mensagem_id} and canal_id is distinct from ${canal_id}`
  return {
    canal, adaptador, mensagem_id: String(e.mensagem_id), conversa_id: String(e.conversa_id), natureza, tentativas: Number(e.tentativas) + 1, esperas: Number(e.esperas_do_limite), automatica, criado_em: new Date(e.criado_em), sair_em: new Date(e.sair_em), limite_desde: e.limite_desde ? new Date(e.limite_desde) : null, avisada_em: e.limite_avisado_em ? new Date(e.limite_avisado_em) : null,
    identidade_id: e.identidade_id, telefone: !email && destino.endereco.startsWith('+') ? destino.endereco.slice(1) : null,
    chat_id: destino.chat_id ?? (email ? destino.endereco : null), visto: k?.responder ? ((ult?.id_externo as string | undefined) ?? null) : null,
    saida: {
      mensagem_id: String(e.mensagem_id), id_proprio, texto: String(e.corpo ?? ''), modelo: extras.modelo ?? null,
      // No Graph a resposta nasce da mensagem recebida; no WhatsApp, só cita se a pessoa pediu.
      responde_a: email ? ((ult?.id_externo as string | undefined) ?? null) : (extras.responde_a ?? null),
      email: email ? { assunto, fio: e.fio_externo, rfc_id: ((ult?.extras as { rfc_id?: string } | null)?.rfc_id) ?? null } : null,
    },
    anexos: docs.map((x) => ({ documento_id: String(x.id), nome: extras.anexos!.find((a) => a.documento_id === x.id)!.nome ?? nomeComoTexto(String(x.nome_arquivo)), mime: String(x.mime), caminho: String(x.caminho), hash: String(x.hash_sha256) })),
  }
}

/** A categoria responde a algo que o cliente escreveu. */
export const ehResposta = (categoria: unknown) => typeof categoria === 'string' && categoria.startsWith('resposta_')
/** A equipe respondeu nesta conversa: alguém escreveu ou aprovou, e não é aviso, lote nem mensagem agendada, que saem sem ler o que o cliente disse. */
const daEquipe = (tx: Tx) => tx`(f.autor_tipo = 'usuario' or f.origem_externa or coalesce(f.extras, '{}'::jsonb) ? 'aprovada_por') and not coalesce(f.extras, '{}'::jsonb) ?| array['em_lote', 'sair_em'] and coalesce(f.extras->>'categoria', 'resposta_') like 'resposta\\_%'`
/**
 * A resposta ainda é a única coisa a dizer? Não, se o cliente escreveu depois da mensagem que a motivou (ou, sem
 * saber qual foi, depois de ela ser escrita), se a mudou ou apagou, ou se há outra dele sem resposta da equipe.
 */
export async function escreveuDepois(tx: Tx, p: { motivo: string | null; criado_em: Date; identidade_id: string | null; conversa_id: string }) {
  const [m] = p.motivo ? await tx`select criado_em, editada_em is not null or apagada_no_canal_em is not null as mudou from mensagem where id = ${p.motivo}` : []
  if (m?.mudou) return true
  // Em qualquer conversa dele. O relógio do provedor tem segundos: a do mesmo segundo conta como nova.
  const l = await tx`
    select 1 from mensagem n join conversa v on v.id = n.conversa_id where n.direcao = 'entrada' and n.id is distinct from ${p.motivo} and n.criado_em >= ${m?.criado_em ?? p.criado_em}
      and (v.id = ${p.conversa_id} or v.identidade_id = ${p.identidade_id}) limit 1`
  if (l.length) return true
  // As de antes também esperam: "quero cancelar" e, em seguida, a pergunta pronta. A que já teve a sua resposta automática, não.
  const antes = await tx`
    select n.id from mensagem n where n.conversa_id = ${p.conversa_id} and n.direcao = 'entrada' and n.criado_em < ${m?.criado_em ?? p.criado_em} and n.id is distinct from ${p.motivo}
      and n.criado_em > coalesce((select max(f.criado_em) from mensagem f where f.conversa_id = ${p.conversa_id} and f.direcao = 'saida' and ${daEquipe(tx)}), '-infinity')
      and not exists (select 1 from mensagem r where r.conversa_id = ${p.conversa_id} and r.direcao = 'saida' and r.extras->>'motivada_por' = n.id and r.status_entrega is distinct from 'falhou')
    limit 2`
  // Sem saber qual a motivou, uma delas é a pergunta.
  return antes.length > (p.motivo ? 0 : 1)
}
/** A resposta automática que perdeu a certeza vira o cartão que o integrante teria pedido. Diz se conseguiu pedir. */
async function virarCartao(d: DepsCrm, tx: Tx, escritorio_id: string, m: { autor_id: string | null; conversa_id: string; corpo: string; extras: { tipo?: string; modelo_id?: string; registro?: DoRegistro; anexos?: { documento_id: string }[]; quem_fala?: string } }) {
  const documento_ids = (m.extras.anexos ?? []).map((a) => a.documento_id)
  const nome = m.extras.quem_fala ?? ''
  const assinatura = `\n\n-- \n${nome.replaceAll('*', '')}`
  const texto = m.corpo.endsWith(assinatura) ? m.corpo.slice(0, -assinatura.length) : m.corpo.startsWith(`${nome}\n`) ? m.corpo.slice(nome.length + 1) : m.corpo
  const [ferramenta, entrada] = m.extras.tipo === 'modelo' && m.extras.registro ? ['mensagem.enviar_modelo', { conversa_id: m.conversa_id, modelo_id: m.extras.modelo_id, registro_id: m.extras.registro.id, documento_ids }] : ['conversa.responder', { conversa_id: m.conversa_id, texto, documento_ids }]
  try {
    return await tx.savepoint(async (sp) => {
      const t = sp as unknown as Tx
      const f = d.ferramentas?.get(ferramenta as string)
      if (!f || !m.autor_id) return false
      await f.pedir(t, await emNomeDe(t, escritorio_id, m.autor_id, m.conversa_id, 'evento'), entrada, true)
      return true
    })
  } catch (e) {
    // Sem quem aprove, integrante pausado, conversa encerrada: quem cuida dela é avisado no lugar do cartão.
    if (e instanceof ErroHeild) return false
    throw e
  }
}

async function saiu(d: DepsCrm, tx: Tx, p: Pronta, r: { id_externo: string; fio?: string }) {
  await liberarMudanca(tx, p.mensagem_id)
  await tx`update mensagem set id_externo = ${r.id_externo} where id = ${p.mensagem_id} and id_externo is distinct from ${r.id_externo}`
  await confirmarEntrega(d, tx, { mensagem_id: p.mensagem_id, id_externo: r.id_externo, situacao: 'enviada', erro: null, em: d.agora() })
  await tx`update entrega_mensagem set estado = 'enviada', erro_codigo = null, erro_mensagem = null where mensagem_id = ${p.mensagem_id} and estado <> 'falhou'`
  // O fornecedor voltou a aceitar: as que só esperavam atrás desta começam a contar do zero, se forem recusadas.
  if (p.limite_desde) await tx`update entrega_mensagem set limite_desde = null, limite_avisado_em = null where conversa_id = ${p.conversa_id} and canal_id = ${p.canal.id} and estado = 'na_fila' and esperas_do_limite = 0`
  // A conversa que nasceu de um e-mail sem prova não toma o fio da que é do cliente.
  if (r.fio) await tx`update conversa set fio_externo = ${r.fio} where id = ${p.conversa_id} and fio_externo is distinct from ${r.fio} and not coalesce(extras ? 'fio_sem_prova', false)`
}

async function falhou(d: DepsCrm, escritorio_id: string, p: Pronta, x: ContextoCanal, e: Error) {
  // Resposta fora do formato depois de um POST aceito também é dúvida: o efeito pode ter acontecido.
  const duvida = e instanceof ErroEmDuvida || (e instanceof ErroConector && e.codigo === 'ESQUEMA_EXTERNO') || !(e instanceof ErroConector)
  const mudar = (tx: Tx, estado: string, o: { sair_em?: Date; codigo?: string; mensagem?: string; devolver?: boolean; limite_desde?: Date } = {}) =>
    tx`update entrega_mensagem set estado = ${estado}, sair_em = coalesce(${o.sair_em ?? null}, sair_em), erro_codigo = ${o.codigo ?? null}, erro_mensagem = ${o.mensagem ?? null}, tentativas = tentativas - ${o.devolver ? 1 : 0}, esperas_do_limite = esperas_do_limite + ${o.limite_desde ? 1 : 0}, limite_desde = coalesce(limite_desde, ${o.limite_desde ?? null}::timestamptz), enviando_desde = now() where mensagem_id = ${p.mensagem_id} and estado = 'enviando'`
  if (duvida) {
    await comEscritorio(d.sql, escritorio_id, (tx) => mudar(tx, 'em_duvida', { codigo: 'EM_DUVIDA', mensagem: e.message.slice(0, 300) }))
    await tirarDuvida(d, escritorio_id, p.mensagem_id, x)
    return
  }
  const erro = e as ErroConector
  const daqui = (s: number) => new Date(d.agora().getTime() + s * 1000)
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const definitivo = async (codigo: string, mensagem: string) => {
      await mudar(tx, 'falhou', { codigo, mensagem })
      await tx`update mensagem set status_entrega = 'falhou' where id = ${p.mensagem_id}`
      await avisarFalha(d, tx, p.mensagem_id, { codigo, mensagem })
    }
    const restrito = erro.codigo_externo ? restricaoDo(erro.codigo_externo) : null
    if (restrito || ['368', '131031'].includes(erro.codigo_externo ?? '')) {
      await restringir(d, tx, await lerCanal(tx, p.canal.id, true), erro.codigo_externo!, erro.tentar_de_novo_em)
      // A iniciada espera o prazo da restrição e conta como tentativa; a resposta avisa quem escreveu.
      if (p.natureza === 'resposta' || p.tentativas >= d.config.tentativas_envio) return definitivo('NUMERO_RESTRITO', 'O WhatsApp restringiu o número e recusou esta mensagem.')
      return void (await mudar(tx, 'na_fila', { sair_em: new Date((await lerCanal(tx, p.canal.id)).restrito_ate!), codigo: 'NUMERO_RESTRITO', mensagem: erro.message }))
    }
    if (erro.codigo === 'LIMITE_EXTERNO') {
      const desde = p.limite_desde ?? d.agora()
      const mais = (h: number) => new Date(desde.getTime() + h * 3_600_000)
      // As que esperam atrás desta contam o mesmo prazo: senão, cada uma teria o seu, um dia depois do outro.
      if (p.natureza === 'resposta' && !p.automatica) await tx`
        update entrega_mensagem e set limite_desde = ${desde} from mensagem m
        where m.id = e.mensagem_id and m.criado_em = e.criado_em and e.conversa_id = ${p.conversa_id} and e.canal_id = ${p.canal.id} and e.estado = 'na_fila' and e.limite_desde is null and e.sair_em <= now()
          and (e.criado_em, e.mensagem_id) > (select criado_em, mensagem_id from entrega_mensagem where mensagem_id = ${p.mensagem_id}) and not ${ehAutomatica(tx, 'm')}`
      if (p.esperas >= d.config.esperas_do_limite || d.agora() >= mais(d.config.limite_max_horas)) return definitivo('LIMITE_EXTERNO', 'O fornecedor recusou esta mensagem por limite de envio repetidas vezes. Ela não saiu.')
      // O prazo que o fornecedor deu; se ele insiste (ou não dá prazo), uma espera que dobra até 1 h.
      const dobra = daqui(Math.min(60 * 2 ** p.esperas, 3600))
      const prazo = erro.tentar_de_novo_em
      const quando = new Date(Math.min((prazo && (!p.esperas || prazo > dobra) ? prazo : dobra).getTime(), mais(d.config.limite_max_horas).getTime()))
      if (p.automatica && quando.getTime() > p.criado_em.getTime() + d.config.conversando_min * 60_000) return definitivo('PERDEU_A_HORA', PERDEU_A_HORA)
      await mudar(tx, 'na_fila', { sair_em: quando, codigo: erro.codigo, mensagem: erro.message, devolver: true, limite_desde: desde })
      // Vai passar de uma hora parada: quem escreveu fica sabendo já, uma vez, e pode falar por outro meio. Também quem
      // escreveu as que esperam atrás.
      if (quando > mais(1)) {
        const fila = (await tx`select mensagem_id from entrega_mensagem where conversa_id = ${p.conversa_id} and canal_id = ${p.canal.id} and estado = 'na_fila' and limite_desde is not null and mensagem_id <> ${p.mensagem_id} order by criado_em`).map((x) => String(x.mensagem_id))
        await avisarEspera(tx, [p.mensagem_id, ...fila], quando, p.conversa_id, p.avisada_em)
        // A marca é a do primeiro aviso, não a conta do prazo: a queda do número empurra o prazo, e não é motivo para avisar de novo.
        await tx`update entrega_mensagem set limite_avisado_em = coalesce(${p.avisada_em}::timestamptz, now()) where mensagem_id = any(${[p.mensagem_id, ...fila]})`
      }
      return
    }
    if (erro.codigo === 'CONEXAO_INATIVA' || erro.codigo === 'CREDENCIAL') {
      // A mensagem espera o número voltar; ninguém perde o que escreveu.
      await mudar(tx, 'na_fila', { sair_em: daqui(10), codigo: erro.codigo, mensagem: erro.message, devolver: true })
      const canal = await lerCanal(tx, p.canal.id, true)
      if (canal.situacao === 'conectado') await mudarSituacao(d, tx, canal, 'caido', erro.message)
      return
    }
    if (erro.codigo === 'INDISPONIVEL' && p.tentativas < d.config.tentativas_envio) return void (await mudar(tx, 'na_fila', { sair_em: daqui(Math.min(5 * 2 ** p.tentativas, 300)), codigo: erro.codigo, mensagem: erro.message }))
    const codigo = erro.codigo_externo === '131047' ? 'MODELO_OBRIGATORIO' : erro.codigo_externo && /^[A-Z_]+$/.test(erro.codigo_externo) ? erro.codigo_externo : erro.codigo
    await definitivo(codigo, erro.message)
  })
}

const PERDEU_A_HORA = 'A resposta automática não saiu a tempo e foi descartada. O cliente está sem resposta.'

/** Um aviso por pessoa. `desde`: a espera já tinha sido avisada antes, e só quem ainda não sabe recebe. */
async function avisarEspera(tx: Tx, ids: string[], quando: Date, conversa_id: string, desde: Date | null) {
  const sabem = new Set(desde ? (await tx`select unnest(destinatario_ids) as id from notificacao where titulo = ${NAO_SAIU} and criado_em >= ${desde} and acao->>'conversa_id' = ${conversa_id}`).map((x) => String(x.id)) : [])
  for (const id of ids) await avisarUm(tx, id, quando, sabem)
}
const NAO_SAIU = 'Mensagem ainda não saiu'
async function avisarUm(tx: Tx, mensagem_id: string, quando: Date, sabem: Set<string>) {
  const [m] = await tx`select m.escritorio_id, m.autor_tipo, m.autor_id, m.extras->'aprovada_por'->>'usuario_id' as aprovada_por, m.extras->>'execucao_id' as execucao_id, m.conversa_id, c.setor_id, c.cliente_id, c.responsavel_id from mensagem m join conversa c on c.id = m.conversa_id where m.id = ${mensagem_id}`
  const quem = (await quemEscreveu(tx, m!)).filter((x) => !sabem.has(x))
  if (!quem.length) return
  for (const x of quem) sabem.add(x)
  const { fuso } = await lerEscritorio(tx)
  const hora = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: fuso }).format(quando)
  await avisar(tx, String(m!.escritorio_id), quem, { categoria: 'conversa', prioridade: 'alta', titulo: NAO_SAIU, corpo: `O fornecedor limitou os envios. A próxima tentativa é ${hora}. Se for urgente, fale com o cliente por outro meio.`, cliente_id: m!.cliente_id as string | null, setor_id: String(m!.setor_id), acao: { tela: 'crm.conversa', conversa_id: m!.conversa_id, mensagem_id } })
}

/**
 * Não se sabe se saiu. Pergunta ao fornecedor; se não saiu, volta para a fila; se ele não sabe
 * dizer, espera o aviso de entrega e, depois de 15 min, pede a uma pessoa. Nunca repete às cegas.
 */
export async function tirarDuvida(d: DepsCrm, escritorio_id: string, mensagem_id: string, contexto?: ContextoCanal) {
  const l = await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [e] = await tx`
      select e.canal_id, e.tentativas, e.enviando_desde < now() - interval '15 minutes' as velha, e.estado, jsonb_array_length(coalesce(m.extras->'anexos', '[]'::jsonb)) as anexos,
        (select chat_id from contato_canal k where k.canal_id = e.canal_id and k.identidade_id = c.identidade_id order by ultima_entrada_em desc nulls last limit 1) as chat_id
      from entrega_mensagem e join mensagem m on m.id = e.mensagem_id join conversa c on c.id = e.conversa_id where e.mensagem_id = ${mensagem_id} and e.estado in ('enviando', 'em_duvida')`
    if (!e) return null
    // O worker caiu no meio do envio: também é dúvida.
    if (e.estado === 'enviando') await tx`update entrega_mensagem set estado = 'em_duvida' where mensagem_id = ${mensagem_id}`
    return { ...e, canal: await lerCanal(tx, String(e.canal_id)) } as { canal: Canal; velha: boolean; tentativas: number; anexos: number; chat_id: string | null }
  })
  if (!l) return
  const a = adaptadorDe(d, l.canal)
  const r = a.conferir && l.chat_id ? await a.conferir(contexto ?? contextoDoCanal(d, l.canal), { mensagem_id, id_proprio: idProprio(mensagem_id), chat_id: l.chat_id, tem_anexo: Number(l.anexos) > 0 }).catch(() => 'nao_sei' as const) : ('nao_sei' as const)
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [e] = await tx`select 1 from entrega_mensagem where mensagem_id = ${mensagem_id} and estado = 'em_duvida' for update`
    if (!e) return
    const desistir = async (codigo: string, erro: string, orientacao = '') => {
      await tx`update entrega_mensagem set estado = 'falhou', erro_codigo = ${codigo}, erro_mensagem = ${erro} where mensagem_id = ${mensagem_id}`
      await tx`update mensagem set status_entrega = 'falhou' where id = ${mensagem_id}`
      await avisarFalha(d, tx, mensagem_id, { codigo, mensagem: `${erro}${orientacao}` })
    }
    if (r === null) {
      // Não saiu, e o fornecedor garante: tenta de novo, com espera crescente e até o mesmo limite.
      if (l.tentativas >= d.config.tentativas_envio) return desistir('INDISPONIVEL', `O envio falhou ${l.tentativas} vezes. A mensagem não saiu.`)
      return void (await tx`update entrega_mensagem set estado = 'na_fila', sair_em = now() + make_interval(secs => ${Math.min(5 * 2 ** (l.tentativas - 1), 300)}) where mensagem_id = ${mensagem_id}`)
    }
    if (r !== 'nao_sei') return confirmarEntrega(d, tx, { mensagem_id, id_externo: r.id_externo, situacao: 'enviada', erro: null, em: d.agora() })
    if (l.velha) await desistir('AMBIGUO', 'Não dá para saber se a mensagem saiu.', ' Confira no aparelho antes de mandar de novo.')
  })
}
