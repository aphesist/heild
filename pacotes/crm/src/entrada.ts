import { z } from 'zod'
import { comEscritorio, enfileirar, type Tx } from '@heild/processos'
import { marcarConferencia, NOME_DO_SETOR, setoresPorPalavras } from '@heild/integrantes'
import type { Conector, EventoCanal, ItemEntrada } from './adaptadores/contrato.ts'
import { avancarFluxo, avisarDaConversa, avisarForaDoHorario, iniciarFluxo, rotear, setorPeloContexto } from './atendimento.ts'
import { adaptadorDe, avisar, conforme, contextoDoCanal, ehEmail, gestores, lerCanal, lerEscritorio, mudarSituacao, OUTRO_CELULAR, outroNumero, quemAlcanca, quemAvisar, recusarSessao, restringir, triagemDo, type Canal } from './canal.ts'
import { avisarChegada, clienteEscreveu, seguirTransferencia, voltarAoAtendimento } from './chegada.ts'
import { falaPorVarios } from './registro.ts'
import { clienteArquivado, criarConversa, descadastrar, gravarMensagem, liberarMudanca, interromperFluxo, lerConversa, reconhecerPeloCnpj, resolverContato, responsavelDaCarteira, type Contato, type Conversa } from './conversa.ts'
import { conferirHmac, type PedidoWebhook } from './externo.ts'
import { ctxSistema, semEscritorio, type DepsCrm } from './nucleo.ts'
import { marcarRitmo } from './ritmo.ts'
import { cortar, pedeParaSair } from './texto.ts'

export const FILA_TRIAR = 'crm.triar'
export const FILA_MIDIA = 'crm.midia'
export const FILA_EMAIL_TRIAR = 'crm.email_triar'

const TENTATIVAS = 8
/** O aviso que veio antes da mensagem dele espera uns doze minutos. */
const TENTATIVAS_ESPERA = 12
const REABRIR_DIAS = 7

/* ---------- Webhook: conferir, gravar, responder ---------- */

export type RespostaWebhook = { situacao: 'ok'; recebidos: number } | { situacao: 'assinatura' } | { situacao: 'formato' } | { situacao: 'desconhecido' }

/** Confere a assinatura e só grava (C5): o processamento é do worker, o provedor não espera por ele. */
export async function receberWebhook(d: DepsCrm, conector: Conector, p: PedidoWebhook): Promise<RespostaWebhook> {
  const w = d.adaptadores.get(conector)?.webhook
  if (!w) return { situacao: 'desconhecido' }
  if (!(await w.verificar(p, { hmac: (o) => conferirHmac(d.segredos, conector, o) }))) return { situacao: 'assinatura' }
  let itens: ItemEntrada[]
  try {
    itens = w.extrair(p)
  } catch (e) {
    if (e instanceof z.ZodError || e instanceof SyntaxError) return { situacao: 'formato' }
    throw e
  }
  let recebidos = 0
  for (const ref of new Set(itens.map((i) => i.ref_canal))) {
    const dele = itens.filter((i) => i.ref_canal === ref)
    // Número que não é nosso (desligado, de outro ambiente): responde ok e não guarda nada.
    const [c] = await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_canal_por_ref(${conector}, ${ref})`)
    if (!c) continue
    recebidos += await comEscritorio(d.sql, String(c.escritorio_id), (tx) => guardarItens(tx, String(c.escritorio_id), String(c.canal_id), conector, dele))
  }
  return { situacao: 'ok', recebidos }
}

/** Grava o que chegou, bruto. Repetido só conta. Devolve quantos eram novos. */
export async function guardarItens(tx: Tx, escritorio_id: string, canal_id: string, conector: Conector, itens: ItemEntrada[]): Promise<number> {
  let novos = 0
  for (const i of itens) {
    const [r] = await tx`
      insert into webhook_recebido (escritorio_id, canal_id, conector, id_externo, tipo, chave_ordem, ocorrido_em, conteudo)
      values (${escritorio_id}, ${canal_id}, ${conector}, ${i.id_externo.slice(0, 500)}, ${i.tipo}, ${i.chave_ordem.slice(0, 500)}, ${i.ocorrido_em}, ${i.conteudo.replaceAll('\\u0000', '')}::text::jsonb)
      on conflict (escritorio_id, canal_id, id_externo) do update set repeticoes = webhook_recebido.repeticoes + 1 returning repeticoes`
    if (Number(r!.repeticoes) === 0) novos++
  }
  return novos
}

/* ---------- Processar em ordem ---------- */

/** Uma volta da entrada. Chaves diferentes em paralelo; a mesma chave, uma por vez e em ordem. */
export async function processarEntradas(d: DepsCrm, limite = 40): Promise<number> {
  const chaves = await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_entradas_pendentes(${limite})`)
  let feitas = 0
  const fila = [...chaves]
  await Promise.all(
    Array.from({ length: Math.min(4, fila.length) }, async () => {
      for (let k = fila.shift(); k; k = fila.shift()) {
        // Uma conversa com defeito não para as outras: fica para a volta seguinte.
        try {
          for (let n = 0; n < 20; n++) {
            if (!(await processarProxima(d, String(k.escritorio_id), String(k.canal_id), String(k.chave_ordem)))) break
            feitas++
          }
        } catch (e) {
          console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', canal_id: k.canal_id, erro: (e as Error).message.slice(0, 200) }))
        }
      }
    }),
  )
  return feitas
}

interface Linha {
  id: string
  tipo: string
  conteudo: unknown
  tentativas: number
  pronta: boolean
}
const primeira = (tx: Tx, canal_id: string, chave: string) =>
  tx<Linha[]>`select id, tipo, conteudo, tentativas, processar_em <= now() as pronta from webhook_recebido where canal_id = ${canal_id} and chave_ordem = ${chave} and situacao = 'pendente' order by ocorrido_em, id limit 1`

/** Espera por outra coisa que ainda não chegou (o aviso veio antes da mensagem). */
class Depois extends Error {}
/** O número da sessão ainda não foi provado: a mensagem espera, sem prazo, e nada dela entra no CRM. */
class SemProva extends Depois {}

async function processarProxima(d: DepsCrm, escritorio_id: string, canal_id: string, chave: string): Promise<boolean> {
  const previa = await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const [l] = await primeira(tx, canal_id, chave)
    if (!l?.pronta) return null
    const [vivo] = await tx`select 1 from canal where id = ${canal_id} and arquivado_em is null`
    if (!vivo) return null
    const [k] = await tx`select telefone from contato_canal where canal_id = ${canal_id} and chat_id = ${chave.replace(/^chat:/, '')}`
    return { l, canal: await lerCanal(tx, canal_id), visto: Boolean(k?.telefone) }
  })
  if (!previa) return false
  const { l, canal } = previa
  let falha: Error | null = null
  let motivo: string | null = null
  try {
    const a = adaptadorDe(d, canal)
    const ev = a.normalizar({ tipo: l.tipo, conteudo: l.conteudo })
    // O WhatsApp pode trazer só o id interno (LID): o telefone sai do gateway, fora da transação.
    if (ev?.tipo === 'mensagem' && !ev.telefone && a.telefoneDe && !previa.visto) ev.telefone = await a.telefoneDe(contextoDoCanal(d, canal), ev.chat_id).catch(() => null)
    const feito = await comEscritorio(d.sql, escritorio_id, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`crm|${escritorio_id}|${canal_id}|${ev?.tipo === 'mensagem' ? `chat:${ev.chat_id}` : chave}`}, 0))`
      const [atual] = await primeira(tx, canal_id, chave)
      if (atual?.id !== l.id) return false
      // O aviso da sessão muda o canal: lê com a trava, para decidir sobre o que está gravado agora.
      motivo = ev ? await aplicar(d, tx, await lerCanal(tx, canal_id, ev.tipo === 'sessao'), ev, l.tentativas) : 'sem conteúdo para o CRM'
      await tx`update webhook_recebido set situacao = ${motivo ? 'ignorado' : 'processado'}, motivo = ${motivo}, processado_em = now(), tentativas = tentativas + 1 where id = ${l.id}`
      return true
    })
    return feito
  } catch (e) {
    falha = e as Error
  }
  const formato = falha instanceof z.ZodError
  const desistir = formato || (!(falha instanceof SemProva) && l.tentativas + 1 >= (falha instanceof Depois ? TENTATIVAS_ESPERA : TENTATIVAS))
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    const texto = formato ? `ESQUEMA_EXTERNO: ${(falha as z.ZodError).issues.slice(0, 3).map((i) => i.path.join('.')).join(', ')}` : cortar(falha!.message, 300)
    await tx`
      update webhook_recebido set tentativas = tentativas + 1, motivo = ${texto}, situacao = ${desistir ? (falha instanceof Depois ? 'ignorado' : 'falhou') : 'pendente'},
        processado_em = case when ${desistir} then now() end, processar_em = now() + make_interval(secs => ${Math.min(2 ** Math.min(l.tentativas + 1, 7), 120)}) where id = ${l.id} and situacao = 'pendente'`
    // Mensagem de cliente que não entrou não pode sumir em silêncio.
    if (desistir && !(falha instanceof Depois) && (l.tipo === 'message' || l.tipo === 'email'))
      await avisar(tx, escritorio_id, await gestores(tx, [canal.setor_entrada_id]), { categoria: 'canal', prioridade: 'alta', titulo: `${canal.nome}: uma mensagem não pôde ser lida`, corpo: 'O conteúdo está guardado e pode ser reprocessado. Confira o aparelho para não deixar o cliente sem resposta.', setor_id: canal.setor_entrada_id, acao: { tela: 'crm.numeros', canal_id } })
  })
  return desistir
}

/** Aplica um evento do canal. Devolve o motivo quando não há o que fazer com ele. */
async function aplicar(d: DepsCrm, tx: Tx, canal: Canal, ev: EventoCanal, tentativas: number): Promise<string | null> {
  if (canal.situacao === 'desligado' || canal.situacao === 'nao_conectado') return 'canal desligado'
  if (ev.tipo === 'mensagem' && canal.conector === 'whatsapp_web') {
    if (outroNumero(canal, ev.numero)) {
      await recusarSessao(d, tx, canal, OUTRO_CELULAR)
      return 'a sessão está com outro número'
    }
    if (!canal.conectado_em || (!ev.numero && ['conectando', 'aguardando_qr'].includes(canal.situacao))) throw new SemProva('O número desta sessão ainda não foi confirmado.')
  }
  if (ev.tipo === 'mensagem') return ev.de_mim ? mensagemNossa(d, tx, canal, ev, tentativas) : mensagemDoCliente(d, tx, canal, ev)
  if (ev.tipo === 'sessao') {
    // Avisos de sessão podem chegar fora de ordem: só vale o que for mais novo que a situação atual.
    if (['pausado', 'desligado', 'nao_conectado'].includes(canal.situacao)) return 'canal parado pelo escritório'
    const [t] = await tx`select max(ocorrido_em) as em from webhook_recebido where canal_id = ${canal.id} and chave_ordem = 'sessao' and situacao = 'processado'`
    if (t?.em && new Date(t.em) > ev.em) return 'aviso antigo da sessão'
    const s = conforme(canal, ev)
    await mudarSituacao(d, tx, canal, s.situacao, s.motivo)
    // Conectado sem dizer o número: a próxima visita pergunta ao gateway de quem é a sessão.
    if (ev.situacao === 'conectado' && s.situacao === 'conectando') await tx`update canal set proxima_leitura_em = null where id = ${canal.id}`
    if (ev.restricao) await restringir(d, tx, canal, ev.restricao.codigo, ev.restricao.ate)
    return null
  }
  const [m] = await tx`
    select m.id, m.direcao, m.origem_externa, m.conversa_id from mensagem m where m.canal_id = ${canal.id} and m.id_externo = ${ev.id}
    union all select m.id, m.direcao, m.origem_externa, m.conversa_id from mensagem m where ${ev.tipo === 'entrega' ? ev.referencia : null}::text is not null and m.id = ${ev.tipo === 'entrega' ? ev.referencia : null} and m.canal_id = ${canal.id}
    limit 1`
  if (!m) throw new Depois('A mensagem deste aviso ainda não chegou.')
  if (ev.tipo === 'apagada') {
    // Apagou no aparelho: aqui fica, riscada, com o texto original (decisão do dono).
    await tx`update mensagem set apagada_no_canal_em = coalesce(apagada_no_canal_em, ${ev.em}) where id = ${m.id}`
    return null
  }
  if (ev.tipo === 'editada') {
    if (!ev.texto.trim()) return 'edição sem texto'
    if (m.direcao === 'saida' && !m.origem_externa) {
      // O que a equipe ou o integrante disse não se reescreve por fora: fica o original, com o registro.
      await tx`update mensagem set editada_em = ${ev.em}, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ editada_no_aparelho: { texto: ev.texto, em: ev.em.toISOString() } } as never)} where id = ${m.id}`
      await d.eventos.gravar(tx, ctxSistema(canal.escritorio_id, 'Canais'), { nome: 'mensagem.editar_no_aparelho', ferramenta: 'mensagem.receber', nivel: 'executar', resultado: 'ok', texto: 'Uma mensagem do escritório foi editada pelo aparelho', resultado_ref: String(m.id), argumentos_resumo: { conversa_id: m.conversa_id } })
      return null
    }
    // O texto anterior vai para `mensagem_versao` pelo gatilho do banco.
    await liberarMudanca(tx, String(m.id))
    await tx`update mensagem set corpo = ${ev.texto}, editada_em = ${ev.em} where id = ${m.id}`
    return null
  }
  await confirmarEntrega(d, tx, { mensagem_id: String(m.id), id_externo: ev.id, situacao: ev.situacao, erro: ev.erro, em: ev.em })
  return null
}

const ORDEM_ENTREGA = ['enviada', 'entregue', 'lida']
/** A situação só anda para a frente: "lida" que chega antes de "entregue" não volta atrás. */
export async function confirmarEntrega(d: DepsCrm, tx: Tx, e: { mensagem_id: string; id_externo: string; situacao: 'enviada' | 'entregue' | 'lida' | 'falhou'; erro: { codigo: string; mensagem: string } | null; em: Date }) {
  const [m] = await tx`select id, escritorio_id, status_entrega, conversa_id, autor_id, autor_tipo, extras->'conferencia' as conferencia, extras->>'execucao_id' as execucao_id from mensagem where id = ${e.mensagem_id} for update`
  if (!m) return
  const antes = ORDEM_ENTREGA.indexOf(String(m.status_entrega ?? ''))
  if (e.situacao === 'falhou' ? antes >= 1 : ORDEM_ENTREGA.indexOf(e.situacao) <= antes) return
  await liberarMudanca(tx, String(m.id))
  await tx`update mensagem set status_entrega = ${e.situacao}, id_externo = coalesce(id_externo, ${e.id_externo}), enviada_em = coalesce(enviada_em, ${e.em}) where id = ${m.id}`
  const [saiu] = await tx`update entrega_mensagem set estado = ${e.situacao === 'falhou' ? 'falhou' : 'enviada'}, erro_codigo = ${e.erro?.codigo ?? null}, erro_mensagem = ${e.erro?.mensagem ?? null} where mensagem_id = ${m.id} returning canal_id, natureza, (select identidade_id from conversa where id = conversa_id) as identidade_id`
  if (e.situacao === 'falhou') return avisarFalha(d, tx, String(m.id), e.erro ?? { codigo: 'FALHOU', mensagem: 'A mensagem não foi entregue.' })
  if (m.status_entrega === 'falhou' && m.conferencia) await marcarConferencia(tx, m.conferencia, String(m.execucao_id), null)
  // Na primeira notícia de que saiu, venha de onde vier (resposta do envio, eco, aviso): teto e ritmo contam aqui.
  if (saiu && antes < 0) await marcarRitmo(d, tx, { canal: await lerCanal(tx, String(saiu.canal_id)), identidade_id: saiu.identidade_id as string | null, natureza: saiu.natureza as 'resposta' | 'iniciada' })
  if (e.situacao !== 'enviada' && antes < 1) await d.eventos.gravar(tx, ctxSistema(String(m.escritorio_id), 'Canais'), { nome: 'mensagem.entregar', ferramenta: 'mensagem.entregar', nivel: 'executar', resultado: 'ok', texto: 'Mensagem entregue ao cliente', resultado_ref: String(m.id), argumentos_resumo: { conversa_id: m.conversa_id } })
}

/**
 * A pessoa que escreveu e a que aprovou; sem pessoa por trás, o responsável da conversa. Quem não abre mais a conversa,
 * nem o trabalho que a mandou (`execucao_id`: a guia aprovada no Fiscal sai pela conversa de outro setor), não recebe:
 * sem ninguém, vai a quem gere o setor.
 */
export async function quemEscreveu(tx: Tx, m: { autor_tipo?: unknown; autor_id?: unknown; responsavel_id?: unknown; aprovada_por?: unknown; setor_id?: unknown; cliente_id?: unknown; execucao_id?: unknown }): Promise<string[]> {
  const cliente_id = (m.cliente_id as string | null | undefined) ?? null
  const [x] = m.execucao_id ? await tx`select setor, cliente_id from execucao where id = ${String(m.execucao_id)}` : []
  return quemAvisar(tx, [m.autor_tipo === 'usuario' ? m.autor_id : m.responsavel_id, m.aprovada_por], { setor_id: String(m.setor_id), cliente_id }, x && { setor_id: String(x.setor), cliente_id: x.cliente_id as string | null })
}
export const PODE_CONFERIR = ' O documento já pode ser conferido de novo.'

/** Quem escreveu, ou aprovou, precisa saber que não chegou; sem pessoa por trás, avisa o responsável da conversa. */
export async function avisarFalha(d: DepsCrm, tx: Tx, mensagem_id: string, erro: { codigo: string; mensagem: string }, calado = false) {
  const [m] = await tx`select m.id, m.escritorio_id, m.autor_tipo, m.autor_id, m.conversa_id, m.extras->>'execucao_fluxo_id' as fluxo, m.extras->'aprovada_por'->>'usuario_id' as aprovada_por, m.extras->'conferencia' as conferencia, m.extras->>'execucao_id' as execucao_id, coalesce(m.canal_id, c.canal_id) as canal_id, c.setor_id, c.cliente_id, c.responsavel_id from mensagem m join conversa c on c.id = m.conversa_id where m.id = ${mensagem_id}`
  if (!m) return
  await d.eventos.gravar(tx, ctxSistema(String(m.escritorio_id), 'Canais'), { nome: 'mensagem.falhar', ferramenta: 'mensagem.entregar', nivel: 'executar', resultado: 'erro', texto: `Mensagem não entregue: ${erro.mensagem}`, cliente_id: m.cliente_id, setor: m.setor_id, resultado_ref: mensagem_id, argumentos_resumo: { conversa_id: m.conversa_id, codigo: erro.codigo } })
  // O menu que não chegou não espera resposta: sem isto, o contato receberia o lembrete de algo que não viu.
  if (m.fluxo) await tx`update execucao_fluxo set resultado = 'interrompido', encerrado_em = now(), lembrar_em = null, expira_em = null where id = ${m.fluxo} and resultado is null`
  if (m.fluxo) await tx`update conversa set no_fluxo = false where id = ${m.conversa_id} and no_fluxo and not exists (select 1 from execucao_fluxo x where x.conversa_id = ${m.conversa_id} and x.resultado is null)`
  // Sem saber se saiu, o documento segue como enviado: conferir de novo poderia mandar a guia duas vezes.
  const reabriu = m.conferencia && erro.codigo !== 'AMBIGUO' && (await marcarConferencia(tx, m.conferencia, String(m.execucao_id), erro.mensagem))
  if (calado) return
  const quem = await quemEscreveu(tx, m)
  if (erro.codigo === 'PERDEU_A_HORA') {
    // A queda longa de um número descarta uma resposta por conversa: um aviso só, com a conta.
    const [ja] = await tx`
      select id, acao from notificacao where categoria = 'conversa' and destinatario_ids = ${quem} and acao->>'codigo' = ${erro.codigo} and acao->>'canal_id' = ${m.canal_id}
        and not (lida_por && ${quem}) and criado_em > now() - interval '1 day' order by criado_em desc limit 1 for update`
    const conversa_ids = [...new Set([...((ja?.acao?.conversa_ids as string[] | undefined) ?? []), String(m.conversa_id)])]
    if (ja && conversa_ids.length > 1) return void (await tx`update notificacao set titulo = ${`${conversa_ids.length} conversas sem a resposta automática`}, corpo = 'As respostas automáticas não saíram a tempo e foram descartadas. Esses clientes estão sem resposta.', cliente_id = null, acao = ${tx.json({ tela: 'crm.conversa', conversa_id: m.conversa_id, conversa_ids, canal_id: m.canal_id, codigo: erro.codigo } as never)} where id = ${ja.id}`)
    if (ja) return
    return avisar(tx, String(m.escritorio_id), quem, { categoria: 'conversa', prioridade: 'alta', titulo: 'Mensagem não entregue', corpo: erro.mensagem, cliente_id: m.cliente_id, setor_id: m.setor_id, acao: { tela: 'crm.conversa', conversa_id: m.conversa_id, mensagem_id, conversa_ids, canal_id: m.canal_id, codigo: erro.codigo } })
  }
  await avisar(tx, String(m.escritorio_id), quem, { categoria: 'conversa', prioridade: 'alta', titulo: 'Mensagem não entregue', corpo: `${erro.mensagem}${reabriu ? PODE_CONFERIR : ''}`, cliente_id: m.cliente_id, setor_id: m.setor_id, acao: { tela: 'crm.conversa', conversa_id: m.conversa_id, mensagem_id } })
}

type Mensagem = Extract<EventoCanal, { tipo: 'mensagem' }>
const NOME_DA_MIDIA = (mime: string | null) => (mime?.startsWith('image/') ? 'imagem' : mime?.startsWith('audio/') ? 'áudio' : mime?.startsWith('video/') ? 'vídeo' : 'arquivo')
/** O texto da mensagem; só com mídia, diz o que veio (a triagem e a lista leem o corpo). */
const corpoDe = (m: Mensagem) => m.texto.trim() || m.midias.map((x) => `[${NOME_DA_MIDIA(x.mime)}${x.nome ? `: ${x.nome}` : ''}]`).join(' ')

async function guardarMidias(d: DepsCrm, tx: Tx, escritorio_id: string, mensagem_id: string, m: Mensagem) {
  // O arquivo desce à parte: mídia lenta ou quebrada nunca segura a mensagem.
  for (const [indice, x] of m.midias.entries()) await enfileirar(d.boss, tx, FILA_MIDIA, { escritorio_id, mensagem_id, indice, ref: x.ref }, { singleton: `${mensagem_id}:${indice}` })
}
const extrasDe = (m: Mensagem) => ({ ...(m.midias.length ? { midias: m.midias.map(({ ref: _r, ...x }) => ({ ...x, estado: 'baixando' })) } : {}), ...(m.email ? { assunto: m.email.assunto, rfc_id: m.email.rfc_id, ...(m.email.autenticado ? {} : { remetente_nao_confirmado: true, remetente_motivo: 'sem_prova' }) } : {}), ...(m.responde_a ? { responde_a: m.responde_a } : {}) })

/** Eco do que mandamos, ou mensagem escrita direto no aparelho ou no webmail do escritório. */
async function mensagemNossa(d: DepsCrm, tx: Tx, canal: Canal, m: Mensagem, tentativas: number): Promise<string | null> {
  const [ja] = await tx`select id from mensagem where canal_id = ${canal.id} and id_externo = ${m.id}`
  const confirmar = (mensagem_id: string) => confirmarEntrega(d, tx, { mensagem_id, id_externo: m.id, situacao: 'enviada', erro: null, em: m.em })
  if (ja) {
    await confirmar(String(ja.id))
    return 'eco da nossa mensagem'
  }
  if (m.pela_api) {
    const [nossa] = m.referencia
      ? await tx`select id from mensagem where id = ${m.referencia} and canal_id = ${canal.id}`
      : await tx`
          select m.id from entrega_mensagem e join mensagem m on m.id = e.mensagem_id join conversa c on c.id = e.conversa_id join contato_canal k on k.canal_id = e.canal_id and k.identidade_id = c.identidade_id
          where e.canal_id = ${canal.id} and e.estado in ('enviando', 'em_duvida') and k.chat_id = ${m.chat_id} and coalesce(m.corpo, '') = ${m.texto} order by e.criado_em limit 1`
    if (nossa) {
      await liberarMudanca(tx, String(nossa.id))
      await tx`update mensagem set id_externo = ${m.id} where id = ${nossa.id}`
      await confirmar(String(nossa.id))
      return 'eco da nossa mensagem'
    }
    if (tentativas < 2) throw new Depois('O envio desta mensagem ainda não terminou de gravar.')
  }
  const contato = await resolverContato(d, tx, canal, { chat_id: m.chat_id, telefone: m.telefone, nome: null }, null)
  if (contato.bloqueada) return 'contato bloqueado'
  const escolha = await conversaDaMensagem(tx, canal, contato, m)
  const duvida = await arquivoSemDono(tx, contato, m, escolha)
  let c = escolha.conversa
  if (!c || c.status === 'resolvida')
    c = c ? await reabrir(d, tx, c) : await criarConversa(tx, { canal, setor_id: canal.modo === 'setor' ? canal.setores_atendidos[0]! : canal.setor_entrada_id, ...contato, assunto: m.email?.assunto, fio: m.email?.fio })
  // Alguém do escritório assumiu pelo aparelho: o robô sai de cena.
  await interromperFluxo(tx, c.id)
  const id = await gravarMensagem(tx, canal.escritorio_id, { conversa_id: c.id, direcao: 'saida', canal: ehEmail(canal) ? 'email' : 'whatsapp', autor_tipo: 'usuario', autor_id: null, corpo: corpoDe(m), canal_id: canal.id, id_externo: m.id, origem_externa: true, status_entrega: 'enviada', em: m.em, extras: { ...extrasDe(m), quem_fala: ehEmail(canal) ? 'E-mail do escritório' : 'Celular do escritório', tipo: 'pelo_aparelho', ...(duvida ? { conversa_em_duvida: true } : {}) } })
  await tx`update conversa set status = case when status = 'nova' then 'em_atendimento' else status end, etiquetas = case when 'triada' = any(etiquetas) then etiquetas else array_append(etiquetas, 'triada') end where id = ${c.id}`
  await guardarMidias(d, tx, canal.escritorio_id, id, m)
  return null
}

async function reabrir(d: DepsCrm, tx: Tx, c: Conversa): Promise<Conversa> {
  const r = await voltarAoAtendimento(tx, c)
  await d.eventos.gravar(tx, ctxSistema(c.escritorio_id), { nome: 'conversa.reabrir', ferramenta: 'conversa.reabrir', nivel: 'executar', resultado: 'ok', texto: 'Conversa reaberta por mensagem nova', cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id })
  return r
}

/**
 * De qual cliente é o arquivo? De quem fala por mais de um, só a mensagem citada (ou o fio do e-mail) diz:
 * a conversa em que ele cai é palpite, seja a única aberta ou a do assunto. Sem isso, nasce sem cliente,
 * marcado, e uma pessoa diz de quem é.
 */
const arquivoSemDono = async (tx: Tx, contato: Contato, m: Mensagem, e: { duvida: boolean; citada?: boolean }) => e.duvida || (m.midias.length > 0 && !e.citada && (await falaPorVarios(tx, contato)))

/**
 * A conversa a que a mensagem pertence: a citada na resposta; o mesmo fio de e-mail; a aberta do
 * contato neste número (várias: a do assunto; empate, a última, com aviso e `mensagem.mover`); ou a
 * resolvida há pouco. Resolvida por transferência leva à que nasceu dela. E-mail sem prova do remetente
 * não reabre a resolvida: abre outra, que não fica com o fio dela.
 */
async function conversaDaMensagem(tx: Tx, canal: Canal, contato: Contato, m: Mensagem, semProva = false): Promise<{ conversa: Conversa | null; duvida: boolean; anterior: string | null; fio_alheio?: boolean; citada?: boolean }> {
  const nada = { conversa: null, duvida: false, anterior: null }
  if (m.email) {
    const [doFio] = await tx`select * from conversa where canal_id = ${canal.id} and fio_externo = ${m.email.fio} and arquivado_em is null order by ultima_mensagem_em desc limit 1 for update`
    // Transferida, também para outra caixa: a resposta no fio antigo é de quem atende o assunto agora.
    const c = doFio && ((await seguirTransferencia(tx, doFio as unknown as Conversa)) as Conversa & { resolvida_em: Date | null })
    if (semProva && (!c || c.status === 'resolvida')) {
      const [s] = await tx`select * from conversa where canal_id = ${canal.id} and identidade_id = ${contato.identidade_id} and extras->>'fio_sem_prova' = ${m.email.fio} and status <> 'resolvida' and arquivado_em is null order by ultima_mensagem_em desc limit 1 for update`
      if (s) return { conversa: s as unknown as Conversa, duvida: false, anterior: null }
      if (c) return { ...nada, anterior: String(c.id), fio_alheio: true }
    }
    if (!c) return nada
    const viva = c.status !== 'resolvida' || new Date(c.resolvida_em ?? c.ultima_mensagem_em) > new Date(Date.now() - REABRIR_DIAS * 86_400_000)
    return viva ? { conversa: c, duvida: false, anterior: null, citada: true } : { ...nada, anterior: String(c.id) }
  }
  if (m.responde_a) {
    const [c] = await tx`select c.*, coalesce(m.extras ? 'conversa_em_duvida', false) or (case when m.direcao = 'entrada' then c.cliente_id is not null else m.extras->>'cliente_id' is distinct from c.cliente_id end) as citada_em_duvida from mensagem m join conversa c on c.id = m.conversa_id where m.canal_id = ${canal.id} and m.id_externo = ${m.responde_a} and c.identidade_id = ${contato.identidade_id} and c.status <> 'resolvida' and not exists (select 1 from conversa n where n.transferida_de = c.id and n.canal_id = c.canal_id) for update of c`
    // Citar a que ninguém sabe de quem é não tira a dúvida, nem a escrita quando a conversa era de outro cliente. A dele
    // mesmo, também não: o cliente que ela guarda é o que a conversa tinha quando chegou, e podia ser palpite.
    if (c) return { conversa: c as unknown as Conversa, duvida: false, anterior: null, citada: !c.citada_em_duvida }
  }
  const l = (await tx`select * from conversa where canal_id = ${canal.id} and identidade_id = ${contato.identidade_id} and arquivado_em is null order by ultima_mensagem_em desc, id desc limit 10 for update`) as unknown as (Conversa & { resolvida_em: Date | null })[]
  // A transferida que reabriu antes de haver o elo não recebe mais: o assunto está na que continua dela.
  const passaram = new Set(l.map((c) => c.transferida_de))
  const abertas = l.filter((c) => c.status !== 'resolvida' && !passaram.has(c.id))
  if (abertas.length === 1) return { conversa: abertas[0]!, duvida: false, anterior: null }
  if (abertas.length > 1) {
    const palavras = setoresPorPalavras(m.texto) as string[]
    const doAssunto = abertas.filter((c) => palavras.includes(c.setor_id))
    return doAssunto.length === 1 ? { conversa: doAssunto[0]!, duvida: false, anterior: null } : { conversa: abertas[0]!, duvida: true, anterior: null }
  }
  const ultima = l.find((c) => c.motivo_resolucao !== 'transferida' && !passaram.has(c.id))
  if (!ultima) return nada
  // Número de setor: sete dias (4.4). Compartilhado: um dia (A.4); depois disso, o assunto é outro.
  const prazo = canal.modo === 'setor' ? REABRIR_DIAS * 24 : 24
  const em = new Date(ultima.resolvida_em ?? ultima.ultima_mensagem_em)
  return em > new Date(Date.now() - prazo * 3_600_000) && ultima.motivo_resolucao !== 'spam' ? { conversa: ultima, duvida: false, anterior: null } : { ...nada, anterior: ultima.id }
}

/**
 * O assunto passou a outro número e o cliente insiste no antigo: a mensagem abre conversa nova na origem (3.1, regra 4), que na
 * fila não toca o sino. Quem atende a continuação precisa saber, para trazê-la.
 */
async function avisarNumeroAntigo(tx: Tx, c: Conversa) {
  const [n] = await tx`
    select n.responsavel_id, n.setor_id, n.cliente_id from conversa a join conversa n on n.escritorio_id = a.escritorio_id and n.transferida_de = a.id
    where a.canal_id = ${c.canal_id} and a.identidade_id = ${c.identidade_id} and n.canal_id <> a.canal_id and n.status <> 'resolvida' and n.arquivado_em is null order by n.criado_em desc limit 1`
  if (!n) return
  const para = await quemAvisar(tx, [n.responsavel_id], c)
  // Quem gere o setor desta pode não abrir a outra: aí o aviso não diz de que setor ela é.
  const todosVeem = (await quemAlcanca(tx, para, n as unknown as Conversa)).length === para.length
  await avisarDaConversa(tx, c, para, 'O cliente escreveu no número antigo', `O assunto dele já está ${todosVeem ? `com o setor ${NOME_DO_SETOR[String(n.setor_id)] ?? n.setor_id}, em outro número` : 'em outra conversa, em outro número'}. Se for a continuação, transfira esta conversa também.`)
}

const esperaTriagem = (canal: Canal, c: Conversa) => canal.modo === 'compartilhado' && !c.responsavel_id && c.setor_id === canal.setor_entrada_id && !c.etiquetas.includes('triada')

async function mensagemDoCliente(d: DepsCrm, tx: Tx, canal: Canal, m: Mensagem): Promise<string | null> {
  const [ja] = await tx`select 1 from mensagem where canal_id = ${canal.id} and id_externo = ${m.id}`
  if (ja) return 'mensagem repetida'
  const email = ehEmail(canal)
  const contato = await resolverContato(d, tx, canal, { chat_id: m.chat_id, telefone: m.telefone, nome: m.nome }, m.email?.autenticado === false ? null : m.em)
  // Bloqueado: fica guardado no bruto; sem conversa, sem aviso e sem custo de IA (5.5).
  if (contato.bloqueada) return 'contato bloqueado'
  // E-mail sem prova do remetente é de um terceiro: não herda o cliente do endereço que ele diz ter.
  const semProva = m.email?.autenticado === false
  const suposto = semProva ? contato.cliente_id : null
  if (semProva) Object.assign(contato, { cliente_id: null, cliente_inferido: false, lead_id: null })
  const escolha = await conversaDaMensagem(tx, canal, contato, m, semProva)
  const duvida = await arquivoSemDono(tx, contato, m, escolha)
  let c = escolha.conversa
  const nova = !c
  const era_de = c?.responsavel_id
  if (c?.status === 'resolvida' || c?.arquivado_em) c = await reabrir(d, tx, c)
  const perdeu_o_dono = Boolean(era_de && !c?.responsavel_id)
  if (!c) {
    // Desconhecido em número de setor vai ao Gestão e Atendimento na hora (5.2).
    const setor_id = canal.modo === 'setor' && (contato.conhecido || email) ? canal.setores_atendidos[0]! : canal.setor_entrada_id
    c = await criarConversa(tx, { canal, setor_id, ...contato, anterior_id: escolha.anterior, assunto: m.email?.assunto, fio: escolha.fio_alheio ? null : m.email?.fio, responsavel_id: canal.modo === 'setor' ? await responsavelDaCarteira(tx, contato.cliente_id, setor_id) : null, origem: canal.modo === 'setor' ? 'regra' : null, etiquetas: canal.modo === 'setor' ? ['triada', ...(contato.lead_id ? ['lead'] : [])] : [] })
    if (!email && !c.responsavel_id) await avisarNumeroAntigo(tx, c)
    if (escolha.fio_alheio) await tx`update conversa set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ fio_sem_prova: m.email!.fio } as never)} where id = ${c.id}`
  }
  // O relógio do provedor tem segundos: a mensagem que cruzou com a nossa fica depois dela.
  const [cruzou] = await tx`select max(criado_em) + interval '1 millisecond' as em from mensagem where conversa_id = ${c.id} and direcao = 'saida' and criado_em > ${m.em} and criado_em < ${m.em}::timestamptz + interval '5 seconds'`
  const em = cruzou?.em ? new Date(cruzou.em) : m.em
  if (!nova && !semProva) c = (await clienteEscreveu(tx, c, em)) ?? c // a triagem usa a espera entre as perguntas dela
  // Outra pessoa entrou no fio do cliente: o endereço é mesmo dela, mas ela não fala por ele (o anexo não é dele e o pedido não é prova).
  const de_fora = email && !semProva && c.pessoa_id !== contato.pessoa_id && !(await tx`select 1 from contato_cliente where pessoa_id = ${contato.pessoa_id} and cliente_id = ${c.cliente_id} and arquivado_em is null`).length
  const id = await gravarMensagem(tx, canal.escritorio_id, { conversa_id: c.id, direcao: 'entrada', canal: email ? 'email' : 'whatsapp', autor_tipo: 'pessoa', autor_id: contato.pessoa_id, corpo: corpoDe(m), canal_id: canal.id, id_externo: m.id, em, extras: { ...extrasDe(m), identidade_id: contato.identidade_id, ...(de_fora ? { remetente_nao_confirmado: true, remetente_motivo: 'nao_e_contato' } : {}), ...(duvida ? { conversa_em_duvida: true } : {}) } })
  await guardarMidias(d, tx, canal.escritorio_id, id, m)
  await d.eventos.gravar(tx, ctxSistema(canal.escritorio_id, 'Canais'), { nome: 'mensagem.receber', ferramenta: 'mensagem.receber', nivel: 'executar', resultado: 'ok', texto: `Mensagem recebida por ${canal.nome}`, cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: id, argumentos_resumo: { conversa_id: c.id, canal_id: canal.id, midias: m.midias.length } })

  if (!c.cliente_id || c.cliente_inferido) {
    const r = await reconhecerPeloCnpj(d, tx, c, semProva || de_fora ? null : contato.pessoa_id, [m.email?.assunto, m.texto], id)
    if (r?.ligado) {
      Object.assign(contato, { cliente_id: r.cliente_id, cliente_inferido: false, lead_id: null })
      c = await lerConversa(tx, c.id)
    }
  }
  if (suposto && !c.cliente_id) await tx`update conversa set extras = ${tx.json({ cliente_sugerido: { cliente_id: suposto, cnpj: null, mensagem_id: id, motivo: 'remetente_nao_confirmado' } } as never)}::jsonb || coalesce(extras, '{}'::jsonb) where id = ${c.id}`
  // Só vale de quem provou ser o dono do endereço.
  const pediuParaSair = pedeParaSair(m.texto, email)
  if (pediuParaSair && semProva)
    await avisar(tx, canal.escritorio_id, await quemAvisar(tx, [c.responsavel_id], c), { categoria: 'conversa', prioridade: 'alta', titulo: 'Pedido para não receber avisos, sem prova do remetente', corpo: 'O e-mail pede para sair da lista, mas o provedor não confirmou quem mandou. Confira com o contato e, se for dele, registre em Consentimento.', cliente_id: c.cliente_id, setor_id: c.setor_id, acao: { tela: 'crm.conversa', conversa_id: c.id, mensagem_id: id } })
  else if (pediuParaSair) {
    await descadastrar(d, tx, c, canal, { identidade_id: contato.identidade_id, em: m.em, texto: m.texto, mensagem_id: id })
    if (!email) {
      await interromperFluxo(tx, c.id)
      return null
    }
  }
  // Reabriu e quem a atendia não atende mais o setor: ela volta à fila, e quem gere precisa saber, siga ela o caminho que seguir.
  if (perdeu_o_dono && !(await clienteArquivado(tx, c))) await avisarChegada(tx, c, { titulo: 'O cliente voltou a escrever numa conversa encerrada', texto: email ? m.email?.assunto : m.texto, sem_dono_avisa: true })
  // Com o cliente arquivado, quem responde é gente, e alguém tem de saber: nem fluxo, nem triagem (que viraria
  // tarefa, ou arquivaria a mensagem calada), nem o aviso de fora do horário.
  if (await clienteArquivado(tx, c)) {
    await interromperFluxo(tx, c.id)
    const contexto = !email && esperaTriagem(canal, c) && (await triagemDo(tx, canal)) !== 'manual' ? await setorPeloContexto(tx, contato, canal) : null
    if (contexto) c = await rotear(d, tx, ctxSistema(canal.escritorio_id), c, { setor: contexto.setor, origem: 'regra' })
    await avisarChegada(tx, c, { titulo: 'Mensagem nova na conversa', texto: email ? m.email?.assunto : m.texto })
    return null
  }
  if (email) {
    await avisarChegada(tx, c, { titulo: 'E-mail novo na conversa', texto: m.email?.assunto })
    await enfileirar(d.boss, tx, FILA_EMAIL_TRIAR, { escritorio_id: canal.escritorio_id, mensagem_id: id }, { singleton: id, depois: m.midias.length ? 20 : 2 })
    return null
  }

  if (c.no_fluxo && (await avancarFluxo(d, tx, c, canal, { tipo: 'mensagem', texto: m.texto }))) return null
  if (esperaTriagem(canal, c)) {
    const forma = await triagemDo(tx, canal)
    if (forma === 'integrante') {
      await enfileirar(d.boss, tx, FILA_TRIAR, { escritorio_id: canal.escritorio_id, conversa_id: c.id }, { depois: Math.max(1, d.config.juntar_mensagens_s) })
      return null
    }
    if (forma === 'menu') {
      const contexto = canal.quem_passa_pelo_menu === 'por_contexto' ? await setorPeloContexto(tx, contato, canal) : null
      if (contexto) c = await rotear(d, tx, ctxSistema(canal.escritorio_id), c, { setor: contexto.setor, origem: 'regra' })
      else if (canal.quem_passa_pelo_menu === 'desconhecidos' && contato.conhecido) await tx`update conversa set etiquetas = array_append(etiquetas, 'triada') where id = ${c.id}`
      else {
        // Quem parou aqui sem escolher (tempo esgotado) recomeça o fluxo.
        await iniciarFluxo(d, tx, c, canal)
        return null
      }
    }
  }
  await avisarForaDoHorario(d, tx, await lerConversa(tx, c.id), canal, await lerEscritorio(tx))
  await avisarChegada(tx, c, { titulo: nova ? 'Conversa nova para você' : 'Mensagem nova na conversa', texto: m.texto })
  return null
}
