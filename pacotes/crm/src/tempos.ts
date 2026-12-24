import { createHash } from 'node:crypto'
import { comEscritorio, contextoDeIntegrante, ErroHeild, enfileirar, integranteDoSetor } from '@heild/processos'
import { CONECTORES, type MidiaExterna } from './adaptadores/contrato.ts'
import { avancarFluxo, avisarDaConversa, responsavelValido } from './atendimento.ts'
import { adaptadorDe, avisar, conferirSaude, contextoDoCanal, encerrarSessao, lerCanal, mudarSituacao, quemAvisar, triagemDo } from './canal.ts'
import { clienteArquivado, lerConversa, semProva, type Conversa } from './conversa.ts'
import { FILA_TRIAR, guardarItens } from './entrada.ts'
import { ErroConector } from './externo.ts'
import { ctxSistema, semEscritorio, type DepsCrm } from './nucleo.ts'
import { tirarDuvida } from './saida.ts'

/** Lembrete e expiração do fluxo (10 e 30 min por padrão). */
export async function vencerFluxos(d: DepsCrm): Promise<number> {
  return cada(await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_fluxos_vencidos(100)`), (x) =>
    comEscritorio(d.sql, String(x.escritorio_id), async (tx) => {
      const [e] = await tx`select conversa_id, canal_id, expira_em <= now() as expirou, lembrar_em <= now() as lembrar from execucao_fluxo where id = ${x.execucao_id} and resultado is null for update`
      if (!e || (!e.expirou && !e.lembrar)) return
      const canal = await lerCanal(tx, String(e.canal_id))
      // Número fora do ar, ou o menu ainda na fila: o fluxo espera, sem lembrar nem expirar ninguém por culpa nossa.
      const [parada] = await tx`select 1 from entrega_mensagem e join mensagem m on m.id = e.mensagem_id and m.criado_em = e.criado_em where e.conversa_id = ${e.conversa_id} and e.estado in ('na_fila', 'enviando', 'em_duvida') and m.extras->>'execucao_fluxo_id' = ${x.execucao_id} limit 1`
      if (canal.situacao !== 'conectado' || parada) return void (await tx`update execucao_fluxo set lembrar_em = lembrar_em + interval '5 minutes', expira_em = expira_em + interval '5 minutes' where id = ${x.execucao_id}`)
      const c = await lerConversa(tx, String(e.conversa_id))
      // Arquivado no meio do menu: ninguém é lembrado, e a conversa vai para a fila.
      await avancarFluxo(d, tx, c, canal, { tipo: e.expirou || (await clienteArquivado(tx, c)) ? 'expirar' : 'lembrar' })
    }),
  )
}

/** Um a um: o que tem defeito fica para a volta seguinte e não segura os outros. */
async function cada<T extends object>(l: readonly T[], fn: (x: T) => Promise<unknown>) {
  for (const x of l) await fn(x).catch((e: Error) => console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', ...x, erro: e.message.slice(0, 200) })))
  return l.length
}

/** "Aguardando até": a data chegou e a conversa volta a quem atende. */
export async function vencerEsperas(d: DepsCrm): Promise<number> {
  return cada(await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_aguardando_vencidas(100)`), (x) =>
    comEscritorio(d.sql, String(x.escritorio_id), async (tx) => {
      const c = await lerConversa(tx, String(x.conversa_id))
      const responsavel_id = await responsavelValido(tx, c)
      const espera = c.status === 'aguardando_cliente' || c.status === 'aguardando_interno'
      await tx`update conversa set aguardando_ate = null, status = ${espera ? (responsavel_id ? 'em_atendimento' : 'nova') : c.status}, responsavel_id = ${responsavel_id} where id = ${c.id}`
      if (!espera) return
      await d.eventos.gravar(tx, ctxSistema(c.escritorio_id), { nome: 'conversa.retomar', ferramenta: 'conversa.retomar', nivel: 'executar', resultado: 'ok', texto: 'A espera da conversa venceu', cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id })
      await avisarDaConversa(tx, c, await quemAvisar(tx, [responsavel_id], c), 'Conversa de volta: a espera venceu')
    }),
  )
}

/** Envio que ficou no meio (worker caiu) ou em dúvida há tempo demais. */
export async function resolverPresas(d: DepsCrm): Promise<number> {
  return cada(await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_entregas_presas(100)`), (x) => tirarDuvida(d, String(x.escritorio_id), String(x.mensagem_id)))
}

/** Saúde das sessões e leitura das caixas, cada canal no seu relógio (60 s). */
export async function visitarCanais(d: DepsCrm): Promise<number> {
  const l = await semEscritorio(d, (tx) => tx`select * from heild_interno.crm_canais(${CONECTORES as unknown as string[]})`)
  const fila = [...l]
  await Promise.all(
    Array.from({ length: Math.min(6, fila.length) }, async () => {
      for (let c = fila.shift(); c; c = fila.shift()) {
        const [esc, id] = [String(c.escritorio_id), String(c.canal_id)]
        // Um canal com defeito não para os outros; a falha dele vira situação e aviso.
        await visitar(d, esc, id).catch((e: Error) => console.error(JSON.stringify({ quando: new Date().toISOString(), modulo: 'crm', canal_id: id, erro: e.message.slice(0, 200) })))
      }
    }),
  )
  return l.length
}
async function visitar(d: DepsCrm, escritorio_id: string, canal_id: string) {
  const c = await comEscritorio(d.sql, escritorio_id, async (tx) => {
    // Marca a próxima visita antes de começar: dois workers não leem a mesma caixa.
    const [m] = await tx`update canal set proxima_leitura_em = now() + interval '60 seconds' where id = ${canal_id} and (proxima_leitura_em is null or proxima_leitura_em <= now()) returning id`
    return m ? lerCanal(tx, canal_id) : null
  })
  if (!c) return
  if (c.sessao_a_encerrar) return encerrarSessao(d, c)
  if (adaptadorDe(d, c).buscar) return lerCaixa(d, escritorio_id, canal_id)
  return conferirSaude(d, escritorio_id, canal_id)
}

/** Lê o que há de novo na caixa. O cursor só anda junto com o que foi gravado. */
export async function lerCaixa(d: DepsCrm, escritorio_id: string, canal_id: string): Promise<number> {
  let novos = 0
  for (let pagina = 0; pagina < 20; pagina++) {
    const c = await comEscritorio(d.sql, escritorio_id, (tx) => lerCanal(tx, canal_id))
    let r
    try {
      r = await adaptadorDe(d, c).buscar!(contextoDoCanal(d, c), c.cursor_externo)
    } catch (e) {
      if (!(e instanceof ErroConector)) throw e
      await comEscritorio(d.sql, escritorio_id, async (tx) => {
        const atual = await lerCanal(tx, canal_id, true)
        // Lento ou no limite: tenta na próxima volta. Credencial ou formato: alguém precisa ver.
        if (e.codigo !== 'INDISPONIVEL' && e.codigo !== 'LIMITE_EXTERNO') await mudarSituacao(d, tx, atual, 'caido', e.message)
        await tx`update canal set proxima_leitura_em = ${e.tentar_de_novo_em ?? new Date(Date.now() + 120_000)} where id = ${canal_id}`
      })
      if (c.situacao === 'caido' || e.codigo === 'CREDENCIAL') await conferirSaude(d, escritorio_id, canal_id)
      return novos
    }
    const n = await comEscritorio(d.sql, escritorio_id, async (tx) => {
      const atual = await lerCanal(tx, canal_id, true)
      // Outra leitura já andou com o cursor: esta página é velha e o cursor não volta. Lê de novo, a partir dele.
      if (JSON.stringify(atual.cursor_externo) !== JSON.stringify(c.cursor_externo)) return null
      const n = await guardarItens(tx, escritorio_id, canal_id, c.conector, r.itens)
      await tx`update canal set cursor_externo = ${tx.json(r.cursor as never)} where id = ${canal_id}`
      if (atual.situacao === 'caido' || atual.situacao === 'conectando') await mudarSituacao(d, tx, atual, 'conectado', null)
      return n
    })
    if (n === null) continue
    novos += n
    if (!r.ha_mais) break
  }
  return novos
}

/* ---------- Trabalhos de fila ---------- */

/**
 * Chama a triagem conversando da B3 (GES-TRIAR-REPASSAR). Junta as frases mandadas em sequência; e,
 * se já houver uma em andamento, espera ela acabar: a mensagem que chegou no meio não fica sem leitura.
 */
export async function triarConversa(d: DepsCrm, j: { escritorio_id: string; conversa_id: string }) {
  const p = await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
    const [c] = await tx`select c.setor_id, c.responsavel_id, c.etiquetas, c.status, c.canal_id, c.cliente_id, c.pessoa_id from conversa c where c.id = ${j.conversa_id} and c.arquivado_em is null`
    if (!c?.canal_id || c.responsavel_id || c.status === 'resolvida' || (c.etiquetas as string[]).includes('triada') || (await clienteArquivado(tx, c as unknown as Conversa))) return null
    const [m] = await tx`select id, direcao, criado_em > now() - make_interval(secs => ${d.config.juntar_mensagens_s}) and criado_em <= now() as recente, extract(epoch from now() - criado_em) as ha from mensagem where conversa_id = ${j.conversa_id} and direcao in ('entrada', 'saida') order by criado_em desc, id desc limit 1`
    if (!m || m.direcao !== 'entrada') return null
    if (m.recente && d.config.juntar_mensagens_s > 1) return 'esperar' as const
    const canal = await lerCanal(tx, String(c.canal_id))
    if ((await triagemDo(tx, canal)) !== 'integrante') return null
    const integrante = await integranteDoSetor(tx, 'gestao_atendimento')
    return integrante ? { mensagem_id: String(m.id), setor_entrada: canal.setor_entrada_id, ctx: await contextoDeIntegrante(tx, j.escritorio_id, integrante, 'evento') } : null
  })
  if (!p) return
  const deNovo = (s: number) => comEscritorio(d.sql, j.escritorio_id, (tx) => enfileirar(d.boss, tx, FILA_TRIAR, j, { depois: s }))
  if (p === 'esperar') return void (await deNovo(d.config.juntar_mensagens_s))
  const chave = `triar:${j.conversa_id}:${p.mensagem_id}`
  try {
    const r = await d.motor.iniciar(p.ctx, 'GES-TRIAR-REPASSAR', { conversa_id: j.conversa_id, setor_entrada: p.setor_entrada }, { chave_idempotencia: chave })
    if (r.nova) return
    const minha = await comEscritorio(d.sql, j.escritorio_id, async (tx) => (await tx`select 1 from execucao where chave_idempotencia = ${chave}`).length > 0)
    if (!minha) await deNovo(5)
  } catch (e) {
    if (!(e instanceof ErroHeild)) throw e
    // Procedimento desligado ou sem permissão: a conversa fica na fila do setor de entrada, à vista.
  }
}

/** Baixa a mídia, guarda no armazenamento e cria o Documento (o evento `documento.criar` acorda os gatilhos). */
export async function baixarMidia(d: DepsCrm, j: { escritorio_id: string; mensagem_id: string; indice: number; ref: string }, ultima_tentativa: boolean) {
  const p = await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
    const [m] = await tx`select m.id, m.id_externo, m.direcao, m.autor_id, m.extras, m.canal_id, c.setor_id from mensagem m join conversa c on c.id = m.conversa_id where m.id = ${j.mensagem_id}`
    const midia = (m?.extras as { midias?: (Omit<MidiaExterna, 'ref'> & { estado: string })[] } | null)?.midias?.[j.indice]
    return m && midia?.estado === 'baixando' ? { m, midia, canal: await lerCanal(tx, String(m.canal_id)) } : null
  })
  if (!p) return
  const { m, midia, canal } = p
  const marcar = (tx: Parameters<Parameters<typeof comEscritorio>[2]>[0], v: Record<string, unknown>) =>
    tx`update mensagem set extras = jsonb_set(extras, ${['midias', String(j.indice)]}, (extras #> ${['midias', String(j.indice)]}) || ${tx.json(v as never)}) where id = ${j.mensagem_id}`
  try {
    if (midia.mime && !midiaAceita(midia.mime.split(';')[0]!.trim().toLowerCase(), midia.nome)) throw new ErroConector('RECUSADO', TIPO_RECUSADO)
    if ((midia.tamanho ?? 0) > d.config.midia_max_bytes) throw new ErroConector('RECUSADO', 'O arquivo passa do tamanho aceito.')
    const { bytes, mime } = await adaptadorDe(d, canal).baixar(contextoDoCanal(d, canal), { ...midia, ref: j.ref }, String(m.id_externo))
    if (bytes.length > d.config.midia_max_bytes) throw new ErroConector('RECUSADO', 'O arquivo passa do tamanho aceito.')
    const tipo = (mime ?? midia.mime ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase()
    if (!midiaAceita(tipo, midia.nome)) throw new ErroConector('RECUSADO', TIPO_RECUSADO)
    // Id derivado: o job repetido regrava o mesmo arquivo, não cria outro.
    const documento_id = `dc${createHash('sha256').update(`${j.escritorio_id}|${j.mensagem_id}|${j.indice}`).digest('hex').slice(0, 30)}`
    const g = await d.armazem.guardar({ escritorio_id: j.escritorio_id, documento_id, bytes })
    const nome = (midia.nome ?? `${tipo.split('/')[0]}-${documento_id.slice(2, 10)}.${EXTENSAO[tipo] ?? 'bin'}`).replace(/[/\\\p{Cc}]/gu, '_').slice(0, 200)
    await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
      // Só vira documento do cliente quando se sabe de qual é e que foi ele quem mandou. Lido agora, com a
      // conversa travada: enquanto o arquivo descia, alguém pode ter ligado o cliente, confirmado o remetente
      // ou levado a mensagem a outra conversa. A que não se sabe de qual conversa é também não tem cliente.
      const ler = async () => (await tx`select conversa_id, extras from mensagem where id = ${j.mensagem_id}`)[0]!
      let dela = await ler()
      let c
      do {
        [c] = await tx`select id, cliente_id, cliente_inferido from conversa where id = ${dela.conversa_id} for update`
        dela = await ler()
      } while (dela.conversa_id !== c!.id)
      const cliente_id = c!.cliente_inferido || semProva(dela.extras) || dela.extras?.conversa_em_duvida ? null : (c!.cliente_id as string | null)
      const [n] = await tx`
        insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, enviado_por_id, backend_id, caminho, mensagem_id, metadados)
        values (${j.escritorio_id}, ${documento_id}, ${cliente_id}, 'outro', ${nome}, ${tipo}, ${bytes.length}, ${createHash('sha256').update(bytes).digest('hex')}, ${canal.conector.startsWith('whatsapp') ? 'whatsapp' : 'email'}, ${m.direcao === 'entrada' ? 'pessoa' : 'usuario'}, ${m.autor_id}, ${g.backend_id}, ${g.caminho}, ${j.mensagem_id}, '{}'::jsonb)
        on conflict (escritorio_id, id) do nothing returning id`
      await marcar(tx, { estado: 'pronto', documento_id, nome, mime: tipo, tamanho: bytes.length })
      if (n) await d.eventos.gravar(tx, ctxSistema(j.escritorio_id, 'Canais'), { nome: 'documento.criar', ferramenta: 'documento.registrar', nivel: 'executar', resultado: 'ok', texto: `Documento recebido por ${canal.nome}`, cliente_id, setor: m.setor_id, resultado_ref: documento_id, argumentos_resumo: { mensagem_id: j.mensagem_id } })
    })
  } catch (e) {
    const definitivo = e instanceof ErroConector && (e.codigo === 'RECUSADO' || e.codigo === 'ESQUEMA_EXTERNO')
    if (!definitivo && !ultima_tentativa) throw e
    await comEscritorio(d.sql, j.escritorio_id, (tx) => marcar(tx, { estado: 'falhou', motivo: (e as Error).message.slice(0, 200) }))
  }
}
const TIPO_RECUSADO = 'Este tipo de arquivo não é aceito. Peça ao cliente em PDF, imagem, planilha ou XML.'
const EXTENSOES = new Set('pdf xml txt csv ofx qfx ret rem pfx p12 cer crt zip rar 7z jpg jpeg jfif png webp gif heic heif bmp tif tiff mp3 ogg oga opus m4a aac amr wav mp4 3gp mov webm doc docx xls xlsx xlsm ppt pptx odt ods rtf eml dec rec efd sped'.split(' '))
const TIPOS = /^(image\/(?!svg)|audio\/|video\/|application\/(pdf|xml|zip|octet-stream|x-pkcs12|msword|vnd\.(ms-|openxmlformats-|oasis\.))|text\/(plain|csv|xml)$)/
/** Formatos com que um escritório contábil trabalha. Página, desenho com script e programa ficam de fora, diga o tipo o que disser. */
export function midiaAceita(tipo: string, nome: string | null): boolean {
  if (/html|svg|script|x-(ms)?(dos|exec|download|sh)|x-elf|java|android/.test(tipo)) return false
  const ext = /\.([a-z0-9]{1,8})$/i.exec(nome ?? '')?.[1]?.toLowerCase()
  return ext ? EXTENSOES.has(ext) : TIPOS.test(tipo) && tipo !== 'application/octet-stream'
}
const EXTENSAO: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'video/mp4': 'mp4', 'text/xml': 'xml', 'application/xml': 'xml' }

/** `conversa.agendar_lembrete`: na hora marcada, aviso de prioridade alta a quem atende (4.3). */
export const FILA_LEMBRETE = 'crm.lembrete'
export async function lembrar(d: DepsCrm, j: { escritorio_id: string; conversa_id: string; texto: string; pediu: string | null }) {
  await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
    const c = await lerConversa(tx, j.conversa_id)
    await avisar(tx, c.escritorio_id, await quemAvisar(tx, [(await responsavelValido(tx, c)) ?? j.pediu], c), { categoria: 'conversa', prioridade: 'alta', titulo: 'Lembrete da conversa', corpo: j.texto, cliente_id: c.cliente_id, setor_id: c.setor_id, acao: { tela: 'crm.conversa', conversa_id: c.id } })
  })
}

/** Tarefa encerrada: as conversas que esperavam por ela voltam a quem atende (4.4). */
export async function tarefaEncerrada(d: DepsCrm, j: { escritorio_id: string; tarefa_id: string }) {
  await comEscritorio(d.sql, j.escritorio_id, async (tx) => {
    const [t] = await tx`select titulo from tarefa where id = ${j.tarefa_id} and status in ('concluida', 'cancelada')`
    if (!t) return
    const l = await tx`select id from conversa where tarefa_id = ${j.tarefa_id} and status = 'aguardando_interno' order by id limit 50`
    for (const x of l) {
      const c = await lerConversa(tx, String(x.id))
      if (c.status !== 'aguardando_interno') continue
      const responsavel_id = await responsavelValido(tx, c)
      await tx`update conversa set status = ${responsavel_id ? 'em_atendimento' : 'nova'}, responsavel_id = ${responsavel_id}, aguardando_ate = null where id = ${c.id}`
      await d.eventos.gravar(tx, ctxSistema(c.escritorio_id), { nome: 'conversa.retomar', ferramenta: 'conversa.retomar', nivel: 'executar', resultado: 'ok', texto: 'A tarefa que a conversa esperava terminou', cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, tarefa_id: j.tarefa_id } })
      await avisarDaConversa(tx, c, await quemAvisar(tx, [responsavel_id], c), 'Conversa de volta: a tarefa terminou', String(t.titulo))
    }
  })
}
