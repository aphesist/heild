import { createHash } from 'node:crypto'
import { autorizarFerramenta, carregarPerfil, comEscritorio, ErroRegra, integranteDoSetor, metadadosDoCatalogo, type Tx } from '@heild/processos'
import { dentroDoHorario, horarioDe, mensagemForaDoHorario, proximaAbertura, textoDoHorario, type HorarioAtendimento } from '@heild/integrantes'
import type { AdaptadorCanal, Conector, SituacaoSessao } from './adaptadores/contrato.ts'
import { criarHttp, hostsInternosDoAmbiente, type ContextoCanal } from './externo.ts'
import { ctxSistema, type DepsCrm } from './nucleo.ts'
import { chaveDoFornecedor } from './texto.ts'

export interface Canal {
  id: string
  escritorio_id: string
  nome: string
  conector: Conector
  endereco: string
  modo: 'setor' | 'compartilhado'
  setores_atendidos: string[]
  setor_entrada_id: string
  triagem: 'integrante' | 'menu' | 'manual' | null
  quem_passa_pelo_menu: 'todos' | 'desconhecidos' | 'por_contexto'
  fluxo_id: string | null
  principal: boolean
  situacao: 'nao_conectado' | 'conectando' | 'aguardando_qr' | 'conectado' | 'caido' | 'pausado' | 'desligado'
  situacao_desde: Date
  situacao_motivo: string | null
  alerta_queda_em: Date | null
  restrito_ate: Date | null
  restrito_codigo: string | null
  conectado_em: Date | null
  aquecimento_ate: Date | null
  ref_externa: string
  segredo_ref: string | null
  cursor_externo: Record<string, unknown> | null
  /** Sessão recusada, à espera do logout no gateway. */
  sessao_a_encerrar: boolean
}

export const ehEmail = (c: Pick<Canal, 'conector'>) => c.conector === 'gmail' || c.conector === 'graph' || c.conector === 'email_local'

export async function lerCanal(tx: Tx, id: string, travar = false): Promise<Canal> {
  const [c] = travar ? await tx`select * from canal where id = ${id} and arquivado_em is null for update` : await tx`select * from canal where id = ${id} and arquivado_em is null`
  if (!c) throw new ErroRegra('NAO_ENCONTRADO', 'Número ou caixa não encontrado.', 'canal_id')
  return c as unknown as Canal
}

export function adaptadorDe(d: DepsCrm, c: Pick<Canal, 'conector'>): AdaptadorCanal {
  const a = d.adaptadores.get(c.conector)
  if (!a) throw new ErroRegra('CONECTOR_DESCONHECIDO', `Não há conector ${c.conector}.`)
  return a
}

/** O contexto da chamada externa de um canal: hosts do conector e segredo do canal (ou da plataforma). */
export function contextoDoCanal(d: DepsCrm, c: Canal): ContextoCanal {
  const a = adaptadorDe(d, c)
  return {
    escritorio_id: c.escritorio_id,
    conexao_id: c.id,
    configuracao: a.configuracao(c),
    agora: d.agora,
    http: criarHttp({ hosts: a.hosts(), segredos: d.segredos, donos: [`canal_${c.id}`, ...(a.segredo_da_plataforma ? [c.conector] : [])], buscar: d.buscar, ...(c.conector === 'whatsapp_web' ? { hosts_internos: d.hosts_internos ?? hostsInternosDoAmbiente(), resolver: d.resolver } : {}) }),
  }
}

/** A.12: com integrante de Atendimento ativo, `integrante`; sem, `menu`. Escolha do escritório prevalece. */
export async function triagemDo(tx: Tx, c: Canal): Promise<'integrante' | 'menu' | 'manual'> {
  if (c.modo === 'setor') return 'manual'
  if (c.triagem === 'menu' || c.triagem === 'manual') return c.triagem
  return (await integranteDoSetor(tx, 'gestao_atendimento')) ? 'integrante' : 'menu'
}

export interface Escritorio {
  nome: string
  fuso: string
  horario: HorarioAtendimento | null
  texto_horario: string | null
  /** O texto próprio para fora do horário, com as variáveis; null usa o fixo. */
  mensagem_fora: string | null
  aberto: (agora: Date) => boolean
  /** Quando abre, se agora está fechado (o fim do período fechado). */
  abre_em: (agora: Date) => Date
}
export async function lerEscritorio(tx: Tx): Promise<Escritorio> {
  const [e] = await tx`select coalesce(nullif(nome_fantasia, ''), razao_social) as nome, fuso_horario, configuracao from escritorio where id = escritorio_atual()`
  const horario = horarioDe(e!.configuracao)
  const fuso = String(e!.fuso_horario ?? 'America/Sao_Paulo')
  return { nome: String(e!.nome), fuso, horario, texto_horario: horario ? textoDoHorario(horario) : null, mensagem_fora: mensagemForaDoHorario(e!.configuracao), aberto: (agora) => !horario || dentroDoHorario(agora, horario, fuso), abre_em: (agora) => (horario ? proximaAbertura(agora, horario, fuso) : agora) }
}

/* ---------- Aceite de risco (WHATSAPP.md, 4.1) ---------- */

export const CLAUSULA_RISCO = {
  versao: 1,
  /** Quando esta versão passou a valer: quem aceitou a anterior tem 30 dias a partir daqui. */
  vigente_desde: '2026-12-22',
  texto:
    'WhatsApp por integração não oficial. O Contratante declara ciência de que a integração com o WhatsApp oferecida pela Heild no plano padrão usa conexão não oficial com o WhatsApp Web, que não é autorizada pela Meta e está em desacordo com os Termos de Serviço do WhatsApp. Em consequência, (i) a Meta pode, a qualquer momento e sem aviso, restringir, suspender ou banir o número conectado, inclusive de forma definitiva; (ii) a Heild não garante a disponibilidade da integração, que pode parar quando o WhatsApp mudar; (iii) o risco de banimento aumenta com o envio de mensagens em massa, para contatos que não pediram para receber mensagens ou com conteúdo repetido; (iv) o Contratante é responsável por obter e registrar o consentimento dos destinatários e por respeitar os pedidos de descadastro. (v) o Contratante assume a responsabilidade pelo banimento ou restrição do número decorrente de mau uso, em especial envio em massa, envio sem consentimento ou descumprimento das boas práticas de envio que o sistema aplica e informa. A Heild mantém o histórico das conversas na plataforma, mas não responde pela perda do número nem pelo conteúdo armazenado no aparelho. Para envios em massa ou para quem não aceitar esses riscos, a Heild oferece a integração com a API oficial do WhatsApp Business, contratada e paga pelo Contratante diretamente à Meta. O aceite desta cláusula no sistema, pelo Administrador do Contratante, fica registrado com data, hora e versão do texto.',
}
export const DIAS_PARA_NOVO_ACEITE = 30
export const hashDaClausula = (texto = CLAUSULA_RISCO.texto) => createHash('sha256').update(texto).digest('hex')

export interface SituacaoAceite {
  situacao: 'sem_aceite' | 'valido' | 'renovar' | 'vencido'
  aceite: { usuario_nome: string; aceito_em: string; versao: number } | null
  /** Até quando o número segue ligado com o aceite da versão anterior. */
  renovar_ate: string | null
}
export async function situacaoDoAceite(tx: Tx, agora: Date, clausula = CLAUSULA_RISCO): Promise<SituacaoAceite> {
  const [a] = await tx`select usuario_nome, aceito_em, clausula_versao, clausula_hash from aceite_risco_whatsapp order by aceito_em desc, id desc limit 1`
  if (!a) return { situacao: 'sem_aceite', aceite: null, renovar_ate: null }
  const aceite = { usuario_nome: String(a.usuario_nome), aceito_em: new Date(a.aceito_em).toISOString(), versao: Number(a.clausula_versao) }
  if (a.clausula_hash === hashDaClausula(clausula.texto)) return { situacao: 'valido', aceite, renovar_ate: null }
  const ate = new Date(new Date(`${clausula.vigente_desde}T03:00:00Z`).getTime() + DIAS_PARA_NOVO_ACEITE * 86_400_000)
  return { situacao: ate > agora ? 'renovar' : 'vencido', aceite, renovar_ate: ate.toISOString() }
}

/* ---------- Situação do canal ---------- */

/** O celular que leu o QR é o do cadastro? Outro número na sessão não envia nem recebe por este canal. */
export const outroNumero = (c: Canal, numero: string | null | undefined) => Boolean(numero) && c.conector === 'whatsapp_web' && chaveDoFornecedor(numero!) !== chaveDoFornecedor(c.endereco)
export const OUTRO_CELULAR = 'O celular que leu o QR é de outro número. A sessão foi encerrada: ligue de novo e leia com o celular do número cadastrado.'
const SEM_PROVA = 'Esperando o WhatsApp confirmar de que número é a sessão.'
/**
 * A situação que o canal assume a partir do que o fornecedor diz. No não oficial, "conectado" só com o
 * número da sessão legível e igual ao do cadastro; sem número não há prova, e o canal espera.
 */
export function conforme<S extends { situacao: Canal['situacao'] | SituacaoSessao; motivo: string | null; numero?: string | null }>(c: Canal, s: S): S {
  if (s.situacao !== 'conectado' || c.conector !== 'whatsapp_web') return s
  if (outroNumero(c, s.numero)) return { ...s, situacao: 'desligado', motivo: OUTRO_CELULAR }
  return s.numero || (c.situacao === 'conectado' && c.conectado_em) ? s : { ...s, situacao: 'conectando', motivo: SEM_PROVA }
}

/** Sessão que não pode ficar: o canal desliga e o worker faz o logout e apaga as chaves no gateway. */
export async function recusarSessao(d: DepsCrm, tx: Tx, c: Canal, motivo: string) {
  if (c.situacao === 'desligado') return
  await tx`update canal set sessao_a_encerrar = true, conectado_em = null, cursor_externo = null, proxima_leitura_em = null where id = ${c.id}`
  await mudarSituacao(d, tx, { ...c, conectado_em: null, sessao_a_encerrar: true }, 'desligado', motivo)
  await avisar(tx, c.escritorio_id, await gestores(tx, []), { categoria: 'canal', prioridade: 'alta', titulo: `${c.nome} não foi ligado`, corpo: motivo, setor_id: c.setor_entrada_id, acao: { tela: 'crm.numeros', canal_id: c.id } })
}
/** Faz o logout pendente. Falhou: fica marcado e o laço tenta de novo. */
export async function encerrarSessao(d: DepsCrm, c: Canal) {
  await adaptadorDe(d, c).desconectar?.(contextoDoCanal(d, c))
  await comEscritorio(d.sql, c.escritorio_id, (tx) => tx`update canal set sessao_a_encerrar = false where id = ${c.id}`)
}

/** Muda a situação e grava o evento só quando muda de verdade. */
export async function mudarSituacao(d: DepsCrm, tx: Tx, c: Canal, situacao: Canal['situacao'], motivo: string | null) {
  if (situacao === 'desligado' && motivo === OUTRO_CELULAR && !c.sessao_a_encerrar && c.situacao !== 'desligado') return recusarSessao(d, tx, c, motivo)
  if (c.situacao === situacao) {
    if (motivo !== c.situacao_motivo) await tx`update canal set situacao_motivo = ${motivo} where id = ${c.id}`
    return
  }
  const primeira = situacao === 'conectado' && !c.conectado_em
  if (primeira && (await enderecoEmUso(tx, c))) {
    // Provado por outro escritório antes: aqui não liga, a sessão é encerrada e o aviso não diz onde.
    return recusarSessao(d, tx, c, NUMERO_EM_USO)
  }
  // Fora do ar, nada foi recusado: o prazo de quem o fornecedor mandou esperar para de contar. O que já estava
  // marcado para mais tarde (a mensagem adiada para segunda) não volta para agora.
  if (c.situacao !== 'conectado') await tx`update entrega_mensagem e set limite_desde = greatest(e.limite_desde, least(e.limite_desde + (now() - k.situacao_desde), now())) from canal k where k.id = ${c.id} and e.canal_id = k.id and e.estado = 'na_fila' and e.limite_desde is not null`
  await tx`
    update canal set situacao = ${situacao}, situacao_desde = now(), situacao_motivo = ${motivo}, alerta_queda_em = null,
      conectado_em = case when ${primeira} then now() else conectado_em end,
      aquecimento_ate = case when ${primeira && c.conector === 'whatsapp_web'} and aquecimento_ate is null then now() + make_interval(days => ${d.config.aquecimento_dias}) else aquecimento_ate end
    where id = ${c.id}`
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id, 'Canais'), { nome: `canal.${situacao === 'conectado' ? 'conectar' : situacao === 'caido' ? 'cair' : 'mudar_situacao'}`, ferramenta: 'canal.saude', nivel: 'executar', resultado: 'ok', texto: `${c.nome}: ${TEXTO_SITUACAO[situacao]}${motivo ? ` (${motivo})` : ''}`, setor: c.setor_entrada_id, resultado_ref: c.id, argumentos_resumo: { canal_id: c.id, de: c.situacao, para: situacao } })
}
export const NUMERO_EM_USO = 'Este número ou caixa já está ligado em outro lugar da Heild.'
/**
 * A trava por número deixa dois escritórios que provam o mesmo ao mesmo tempo um depois do outro.
 * A linha do canal vem antes, sempre: o aviso da sessão e a conferência de saúde chegam juntos, e em
 * ordem trocada um esperaria o outro.
 */
export async function enderecoEmUso(tx: Tx, c: Canal): Promise<boolean> {
  await tx`select 1 from canal where id = ${c.id} for update`
  await tx`select pg_advisory_xact_lock(hashtextextended(${`canal:${c.endereco}`}, 0))`
  const [r] = await tx`select heild_interno.crm_endereco_em_uso(${c.endereco}, ${c.id}) as em_uso`
  return Boolean(r!.em_uso)
}
const TEXTO_SITUACAO: Record<Canal['situacao'], string> = { nao_conectado: 'não conectado', conectando: 'conectando', aguardando_qr: 'aguardando a leitura do QR', conectado: 'conectado', caido: 'fora do ar', pausado: 'pausado', desligado: 'desligado' }

/** Sinais 463 e 475: contatos novos parados; nunca reiniciar nem parear de novo a sessão. */
export async function restringir(d: DepsCrm, tx: Tx, c: Canal, codigo: string, ate: Date | null) {
  const fim = new Date(Math.max(ate?.getTime() ?? 0, d.agora().getTime() + d.config.restricao_horas * 3_600_000))
  if (c.restrito_ate && new Date(c.restrito_ate) >= fim) return
  await tx`update canal set restrito_ate = ${fim}, restrito_codigo = ${codigo} where id = ${c.id}`
  // Já avisado nesta restrição: só estende o prazo.
  if (c.restrito_ate && new Date(c.restrito_ate) > d.agora()) return
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id, 'Canais'), { nome: 'canal.restringir', ferramenta: 'canal.saude', nivel: 'executar', resultado: 'ok', texto: `${c.nome}: o WhatsApp restringiu contatos novos (${codigo})`, setor: c.setor_entrada_id, resultado_ref: c.id, argumentos_resumo: { canal_id: c.id, codigo, ate: fim.toISOString() } })
  await avisar(tx, c.escritorio_id, await gestores(tx, []), { categoria: 'canal', prioridade: 'alta', titulo: `${c.nome}: contatos novos pausados`, corpo: `O WhatsApp sinalizou restrição (${codigo}). O sistema parou de iniciar conversas com contatos novos por este número até o prazo; quem já conversa continua. Não reinicie nem leia o QR de novo.`, setor_id: c.setor_entrada_id, acao: { tela: 'crm.numeros', canal_id: c.id } })
}

/** Administradores e quem gere os setores dados. */
export async function gestores(tx: Tx, setores: string[]): Promise<string[]> {
  const l = await tx`
    select distinct u.id from usuario u where u.situacao = 'ativo' and u.arquivado_em is null and (u.papel = 'administrador' or exists (
      select 1 from vinculo_setor v where v.usuario_id = u.id and v.setor_id = any(${setores}) and v.modo = 'gestao' and v.arquivado_em is null and v.vigente_de <= current_date and (v.vigente_ate is null or v.vigente_ate >= current_date))) order by u.id`
  return l.map((x) => String(x.id))
}
type AlvoDoAviso = { setor_id: string; cliente_id: string | null }
/**
 * De `ids`, quem ainda abre a conversa deste setor e deste cliente, pela regra da própria caixa; ninguém, quem gere o
 * setor. O aviso a quem saiu do escritório, do setor ou da carteira levaria a uma tela que recusa, e ninguém saberia.
 * `tambem`: o outro assunto do aviso (a guia que se aprovou no setor dela), que também basta alcançar.
 */
export async function quemAvisar(tx: Tx, ids: unknown[], alvo: AlvoDoAviso, tambem?: AlvoDoAviso | null): Promise<string[]> {
  const alcancam = await quemAlcanca(tx, ids, alvo, tambem)
  return alcancam.length ? alcancam : gestores(tx, [alvo.setor_id])
}
/** Destes, os que ainda abrem a conversa. */
export async function quemAlcanca(tx: Tx, ids: unknown[], alvo: AlvoDoAviso, tambem?: AlvoDoAviso | null): Promise<string[]> {
  const caixa = metadadosDoCatalogo('conversa.listar')!
  const alcancam: string[] = []
  for (const id of [...new Set(ids.filter(Boolean).map(String))].sort()) {
    const perfil = await carregarPerfil(tx, id)
    if (perfil && [alvo, tambem].some((a) => a && autorizarFerramenta({ ator: { tipo: 'pessoa', perfil } }, caixa, { setor_id: a.setor_id, cliente_id: a.cliente_id }).permitido)) alcancam.push(id)
  }
  return alcancam
}
export async function avisar(tx: Tx, escritorio_id: string, para: (string | null)[], n: { categoria: string; prioridade: 'urgente' | 'alta' | 'normal' | 'baixa'; titulo: string; corpo?: string; cliente_id?: string | null; setor_id?: string | null; acao?: Record<string, unknown> }) {
  const ids = [...new Set(para.filter((x): x is string => Boolean(x)))]
  if (!ids.length) return
  await tx`insert into notificacao (escritorio_id, destinatario_tipo, destinatario_ids, cliente_id, setor_id, categoria, prioridade, titulo, corpo, acao, publicada_por_tipo, quando)
           values (${escritorio_id}, 'usuario', ${ids}, ${n.cliente_id ?? null}, ${n.setor_id ?? null}, ${n.categoria}, ${n.prioridade}, ${n.titulo}, ${n.corpo ?? null}, ${n.acao ? tx.json(n.acao as never) : null}, 'sistema', ${new Date().toISOString()})`
}

/**
 * Saúde: lê a sessão fora da transação, guarda a mudança e avisa depois de 15 min fora do ar
 * (Administrador e Gestores dos setores atendidos). Também cobra o aceite de risco vencido.
 */
export async function conferirSaude(d: DepsCrm, escritorio_id: string, canal_id: string) {
  const c = await comEscritorio(d.sql, escritorio_id, (tx) => lerCanal(tx, canal_id))
  if (['nao_conectado', 'pausado', 'desligado'].includes(c.situacao)) return
  const s = conforme(c, await adaptadorDe(d, c).saude(contextoDoCanal(d, c)).catch((e: Error) => ({ situacao: 'caido' as const, motivo: e.message.slice(0, 200), restricao: null })))
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const atual = await lerCanal(tx, canal_id, true)
    if (['nao_conectado', 'pausado', 'desligado'].includes(atual.situacao)) return
    if (atual.conector === 'whatsapp_web') {
      const aceite = await situacaoDoAceite(tx, d.agora())
      if (aceite.situacao === 'vencido' || aceite.situacao === 'sem_aceite') {
        await mudarSituacao(d, tx, atual, 'pausado', 'Falta o novo aceite do risco da integração não oficial.')
        return avisar(tx, escritorio_id, await gestores(tx, []), { categoria: 'canal', prioridade: 'alta', titulo: `${atual.nome}: pausado até o novo aceite`, corpo: 'O texto do risco da integração não oficial mudou e o prazo de 30 dias passou. Leia e aceite para voltar a enviar. A sessão não foi apagada.', acao: { tela: 'crm.numeros', canal_id } })
      }
      if (aceite.situacao === 'renovar') {
        const [ja] = await tx`select 1 from notificacao where categoria = 'aceite_risco' and criado_em > now() - interval '7 days' limit 1`
        if (!ja) await avisar(tx, escritorio_id, await gestores(tx, []), { categoria: 'aceite_risco', prioridade: 'alta', titulo: 'WhatsApp: leia e aceite o novo texto', corpo: `O texto do risco da integração não oficial mudou. Sem o novo aceite até ${aceite.renovar_ate!.slice(0, 10).split('-').reverse().join('/')}, os números são pausados.`, acao: { tela: 'crm.numeros' } })
      }
    }
    await mudarSituacao(d, tx, atual, s.situacao, s.motivo)
    if (s.restricao) await restringir(d, tx, atual, s.restricao.codigo, s.restricao.ate)
    const [q] = await tx`select nome from canal where id = ${canal_id} and situacao <> 'conectado' and conectado_em is not null and alerta_queda_em is null and situacao_desde < now() - make_interval(mins => ${d.config.alerta_queda_min})`
    if (q) {
      await tx`update canal set alerta_queda_em = now() where id = ${canal_id}`
      await avisar(tx, escritorio_id, await gestores(tx, atual.setores_atendidos), { categoria: 'canal', prioridade: 'urgente', titulo: `${atual.nome} está fora do ar há mais de ${d.config.alerta_queda_min} min`, corpo: s.motivo ?? 'O número não envia nem recebe até a sessão voltar.', setor_id: atual.setor_entrada_id, acao: { tela: 'crm.numeros', canal_id } })
    }
    const [parada] = await tx`
      select 1 from canal c where c.id = ${canal_id} and c.conector = 'whatsapp_web' and c.situacao <> 'desligado' and c.alerta_queda_em is null and (c.conectado_em is null or c.situacao in ('conectando', 'aguardando_qr'))
        and exists (select 1 from webhook_recebido w where w.canal_id = c.id and w.situacao = 'pendente' and w.tipo = 'message' and w.tentativas > 0 and w.recebido_em < now() - make_interval(mins => ${d.config.alerta_sem_prova_min}))`
    if (parada) {
      await tx`update canal set alerta_queda_em = now() where id = ${canal_id}`
      await avisar(tx, escritorio_id, await gestores(tx, atual.setores_atendidos), { categoria: 'canal', prioridade: 'urgente', titulo: `${atual.nome}: mensagens esperando`, corpo: 'Chegaram mensagens, mas o WhatsApp ainda não confirmou de que número é a sessão. Elas entram assim que ele confirmar. Confira no celular se o aparelho está conectado.', setor_id: atual.setor_entrada_id, acao: { tela: 'crm.numeros', canal_id } })
    }
    await tx`update canal set proxima_leitura_em = case when sessao_a_encerrar then null else now() + interval '60 seconds' end where id = ${canal_id}`
  })
}
