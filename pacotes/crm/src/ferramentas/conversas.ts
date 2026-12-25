import { z } from 'zod'
import { autorizarFerramenta, cancelarCartao, enfileirar, ErroPermissao, ErroRegra, idDoAtor, metadadosDoCatalogo, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { enderecoAConfirmar, nomeAConfirmar, NOME_DO_SETOR, semDisfarce, type Destinatario } from '@heild/integrantes'
import { rotear } from '../atendimento.ts'
import { avisar, ehEmail, lerCanal, quemAvisar, type Canal } from '../canal.ts'
import { anexosDe, contatoDe, conversaDe, ve, type CtxDaLeitura } from '../alcance.ts'
import { alvoDa, clienteArquivado, assuntoDaConversa, clienteCerto, exigirClienteAtivo, documentosAConfirmar, ANEXO_SEM_CLIENTE, anexosDeFora, atendeSetor, canalDaConversa, canalDoSetor, comCadeia, criarConversa, descadastrar, descadastro, exigirRemetente, falar, gravarMensagem, interromperFluxo, levarCadeia, liberarMudanca, marcarLida, nomeDeQuemFala, peloApp, quemFala, remetenteAConfirmar, responsavelDaCarteira, semProva, type Conversa, type ExtrasDeSaida } from '../conversa.ts'
import { ctxSistema, Cursor, cursorDe, ferramentaCrm, Id, instante, lerCursor, requisicaoAtual, setoresVisiveis, type DepsCrm, type FerramentaCrm, type Visiveis } from '../nucleo.ts'
import { aQuem, destinatarioDaConversa, destinoMudou, mesmoDestinatario } from '../destino.ts'
import { ehAviso, impedimento, naturezaDoEnvio } from '../saida.ts'
import { FILA_LEMBRETE } from '../tempos.ts'
import { conferirTexto, cortar, nomeComoTexto, pedeParaSair, problemaDoAssunto, semRe } from '../texto.ts'

export const Setor = z.string().regex(/^[a-z_]{2,40}$/)
export const Texto = z.string().trim().min(1).max(4000)
/** O assunto passa pela régua do corpo já ao ser escrito, por quem for. */
export const Assunto = z.string().trim().max(200).superRefine((v, x) => {
  const p = problemaDoAssunto(v)
  if (p) x.addIssue({ code: 'custom', message: p })
})
const Etiqueta = z.string().trim().toLowerCase().regex(/^[\p{L}\p{N}_ -]{2,40}$/u)
/** Marcas do próprio atendimento: a triagem decide por elas, então a mão da pessoa não as põe nem tira. */
const DO_SISTEMA = ['triada', 'sem_escolha', 'triagem_perguntou', 'lead', 'opt_out', 'conversa_em_duvida']
const LOTE = 50

/** Uma conversa, ou a seleção (4.3): cada uma é autorizada por si, e todas passam ou nenhuma. */
export const umaConversa = async (tx: Tx, e: { conversa_id: string }, ctx: CtxDaLeitura) => {
  const c = await conversaDe(tx, ctx, e.conversa_id)
  return { alvo: alvoDa(c), certo: clienteCerto(c), s: c }
}
const variasConversas = (nome: string) => async (tx: Tx, e: { conversa_ids: string[] }, ctx: CtxDaLeitura) => {
  const s: Conversa[] = []
  // Em ordem de id: duas seleções cruzadas não se travam.
  for (const id of [...new Set(e.conversa_ids)].sort()) s.push(await conversaDe(tx, ctx, id))
  for (const c of s) {
    const dec = autorizarFerramenta(ctx, metadadosDoCatalogo(nome) ?? { nome, modulo: 'crm', nivel: 'executar', setor: 'alvo' }, alvoDa(c))
    if (!dec.permitido) throw new ErroPermissao(nome, dec.motivo)
  }
  return { alvo: alvoDa(s[0]!), s }
}
const Selecao = z.array(Id).min(1).max(LOTE)

export const aberta = (c: Conversa) => {
  if (c.status === 'resolvida') throw new ErroRegra('CONVERSA_RESOLVIDA', c.motivo_resolucao === 'transferida' ? 'Esta conversa foi transferida: aqui ela é só leitura.' : 'Esta conversa já foi resolvida.', 'conversa_id')
}
const pessoaDe = (ctx: ContextoExec, nome: string) => {
  if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao(nome, 'Só uma pessoa da equipe faz isto.')
  return ctx.ator.perfil
}
/** Quem gere o setor (ou o Administrador) mexe na conversa dos outros. */
const gere = (ctx: ContextoExec, setor: string) => ctx.ator.tipo === 'pessoa' && (ctx.ator.perfil.papel === 'administrador' || ctx.ator.perfil.vinculos.some((v) => v.setor === setor && v.modo === 'gestao'))
const daConversa = (c: Conversa, acao: string, texto: string, extra: Record<string, unknown> = {}) => ({ nome: `conversa.${acao}`, texto, cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, ...extra } })

/* ---------- O que sai ao cliente ---------- */

export async function conferirEnvio(d: DepsCrm, tx: Tx, c: Conversa, canal: Canal, o: { tem_modelo?: boolean; categoria?: unknown; modelo?: boolean; /** Uma pessoa escreveu agora, sem cartão nem modelo. */ a_mao?: boolean } = {}) {
  if (!o.a_mao) await exigirClienteAtivo(tx, c)
  const natureza = await naturezaDoEnvio(d, tx, canal, c.identidade_id)
  const i = await impedimento(d, tx, { canal, identidade_id: c.identidade_id, natureza, em_lote: false, tem_modelo: o.tem_modelo ?? false, aviso: ehAviso(o.categoria, o.modelo) })
  if (i) throw new ErroRegra(i.codigo, i.tentar_de_novo_em ? `${i.mensagem} Tente a partir de ${i.tentar_de_novo_em.toISOString()}.` : i.mensagem, undefined, i.codigo === 'MODELO_OBRIGATORIO' ? 'Use mensagem.enviar_modelo com um modelo aprovado.' : undefined)
  return natureza
}

/** O que o anexo confere da conversa. A que ainda vai nascer não tem id: nenhum arquivo chegou por ela. */
type DeQuemE = Pick<Conversa, 'id' | 'cliente_id' | 'cliente_inferido' | 'pessoa_id'>
export const conversaPorNascer = (k: Omit<DeQuemE, 'id'>): DeQuemE => ({ id: '', cliente_id: k.cliente_id, cliente_inferido: k.cliente_inferido, pessoa_id: k.pessoa_id })

/**
 * Anexo é do cliente da conversa, e só quando se sabe qual é: guia da empresa A não vai na conversa da B.
 * O hash e o nome ficam na mensagem: na hora de sair, o arquivo tem de ser o mesmo, e vai com o nome que se leu.
 */
export async function conferirAnexos(tx: Tx, c: DeQuemE, ids: string[]) {
  if (!ids.length) return []
  const docs = await tx`
    select x.id, x.cliente_id, x.nome_arquivo, x.hash_sha256, x.tipo, x.competencia, x.tamanho_bytes, to_char(x.criado_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY "às" HH24:MI:SS') as registrado,
      exists (select 1 from documento y where y.cliente_id = x.cliente_id and y.id <> x.id and y.arquivado_em is null and y.nome_arquivo = x.nome_arquivo and y.tipo = x.tipo
        and y.competencia is not distinct from x.competencia and y.tamanho_bytes = x.tamanho_bytes) as tem_gemeo
    from documento x where x.id = any(${ids}) and x.arquivado_em is null`
  if (docs.length !== new Set(ids).size) throw new ErroRegra('DOCUMENTO_INEXISTENTE', 'Um dos anexos não foi encontrado.', 'documento_ids')
  if (docs.some((x) => x.cliente_id !== null)) {
    if (c.cliente_inferido) throw new ErroRegra('CLIENTE_A_CONFIRMAR', 'Esta pessoa responde por mais de uma empresa. Confirme o cliente da conversa antes de anexar documento.', 'conversa_id')
    if (docs.some((x) => x.cliente_id !== null && x.cliente_id !== c.cliente_id)) throw new ErroRegra('DOCUMENTO_DE_OUTRO_CLIENTE', 'Um dos anexos é de outro cliente.', 'documento_ids')
  }
  if ((await anexosDeFora(tx, c.id, ids)).length) throw new ErroRegra('ANEXO_SEM_CLIENTE', ANEXO_SEM_CLIENTE, 'documento_ids')
  if (docs.some((x) => !/^[0-9a-f]{64}$/.test(String(x.hash_sha256)))) throw new ErroRegra('ANEXO_EM_CONFERENCIA', 'O arquivo ainda está em conferência. Tente de novo em instantes.', 'documento_ids')
  return [...new Set(ids)].map((id) => {
    const x = docs.find((y) => y.id === id)!
    // Dois arquivos do mesmo cliente podem ter o mesmo nome: o tipo, a competência e o tamanho dizem qual deles vai.
    // Iguais também nisso, quem aprova só os separa pela hora em que cada um entrou (e abrindo o arquivo).
    const sobre = [String(x.tipo).replaceAll('_', ' '), String(x.competencia ?? '').replace(/^(\d{4})-(\d{2})$/, '$2/$1'), `${Number(x.tamanho_bytes).toLocaleString('pt-BR')} bytes`, x.tem_gemeo ? `registrado em ${x.registrado}` : ''].filter(Boolean).join(', ')
    return { documento_id: id, nome: nomeComoTexto(String(x.nome_arquivo)), hash: String(x.hash_sha256), sobre }
  })
}
/**
 * No app o cliente abre o documento pelo login dele: o que o escritório não liberou apareceria na conversa e não abriria.
 * Só depois de conferido quem pede e de quem são os arquivos (`conferirAnexos`), e sem dizer qual deles.
 */
async function exigirLiberados(tx: Tx, c: Conversa, ids: string[]) {
  const [x] = peloApp(c) ? await tx`select 1 from documento where id = any(${ids}) and not visivel_ao_cliente and enviado_por_tipo is distinct from 'pessoa' limit 1` : []
  if (x) throw new ErroRegra('DOCUMENTO_NAO_LIBERADO', 'Um dos anexos não está liberado ao cliente, e ele não o abriria no app. Para liberar, use “Mostrar ao cliente” no documento, em Arquivos, e anexe de novo.', 'documento_ids')
}
type Anexos = Awaited<ReturnType<typeof conferirAnexos>>
/** O que o cartão guarda dos anexos, dentro da assinatura: qual arquivo, com que nome e o que o distingue de outro igual. */
export const anexosNoCartao = async (tx: Tx, c: DeQuemE, ids: string[]) => JSON.stringify(await conferirAnexos(tx, c, ids))
/** Quem aprovou leu este assunto e estes arquivos? O que mudou desde então não sai com aquela aprovação. */
export function conferirCongelado(congelado: Record<string, string> | null, agora: { assunto: string; anexos: Anexos; destino: Destinatario | null }) {
  if (!congelado) return
  if (congelado.destino === undefined || !mesmoDestinatario(JSON.parse(congelado.destino) as Destinatario | null, agora.destino)) throw destinoMudou(agora.destino)
  if (semRe(congelado.assunto) !== semRe(agora.assunto)) throw new ErroRegra('ASSUNTO_MUDOU', 'O assunto do e-mail mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
  if (congelado.anexos !== JSON.stringify(agora.anexos)) throw new ErroRegra('ANEXO_MUDOU', 'O arquivo, ou o nome dele, mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
}

/** Para o cartão: quem aprova vê o contato, o endereço, de que cliente é a conversa e qual arquivo vai. O que não pode sair (texto, anexo, cliente arquivado) nem vira cartão. */
export async function quemEOque(tx: Tx, c: DeQuemE, ids: string[], texto: string, destino: Destinatario | null) {
  conferirTexto(texto)
  await exigirClienteAtivo(tx, c)
  const [cl] = c.cliente_id ? await tx`select nome from cliente where id = ${c.cliente_id}` : []
  const nomes = (await conferirAnexos(tx, c, ids)).map((a) => `“${a.nome}” (${a.sobre})`)
  return { para: `${aQuem(destino)}, ${cl ? `de ${semDisfarce(cl.nome)}${c.cliente_inferido ? ' (cliente a confirmar)' : ''}` : 'contato sem cliente'}`, anexos: nomes.length ? ` com ${nomes.length === 1 ? 'o anexo' : 'os anexos'} ${nomes.join(', ')}` : '' }
}

/**
 * Grava a saída com os anexos. No e-mail e no app vão todos juntos; no WhatsApp, um arquivo por mensagem: o
 * primeiro leva o texto e os outros seguem na ordem, com o nome do arquivo como corpo.
 */
export async function mandar(tx: Tx, c: Conversa, canal: Canal | null, quem: Parameters<typeof falar>[3], autor: Parameters<typeof falar>[4], texto: string, extras: ExtrasDeSaida, conferidos: Anexos) {
  const anexos = conferidos.map(({ sobre: _s, ...a }) => a)
  const juntos = !canal || ehEmail(canal) ? anexos : anexos.slice(0, 1)
  const id = await falar(tx, c, canal, quem, autor, texto, { ...extras, ...(juntos.length ? { anexos: juntos } : {}) })
  const { responde_a: _r, modelo: _m, ...resto } = extras
  for (const a of anexos.slice(juntos.length)) await falar(tx, c, canal, quem, autor, a.nome, { ...resto, anexos: [a], junto_de: id })
  return id
}

export async function canalParaResponder(tx: Tx, c: Conversa): Promise<Canal> {
  const canal = await canalDaConversa(tx, c)
  if (!canal || ['nao_conectado', 'desligado'].includes(canal.situacao)) throw new ErroRegra('CANAL_DESLIGADO', 'O número ou a caixa desta conversa está desligado.', 'conversa_id', 'Peça ao Administrador para ligar o número em CRM › Números.')
  return canal
}

/* ---------- Leitura ---------- */

/** O cliente do CNPJ que o contato escreveu, só para quem pode ver esse cliente (carteira). */
async function sugestaoVisivel(tx: Tx, ctx: ContextoExec, c: Conversa, cadeia: string[]) {
  const [s] = await tx`
    select cl.id as cliente_id, cl.nome, x.extras->'cliente_sugerido'->>'cnpj' as cnpj, x.extras->'cliente_sugerido'->>'mensagem_id' as mensagem_id, x.extras->'cliente_sugerido'->>'motivo' as motivo
    from conversa x join cliente cl on cl.escritorio_id = x.escritorio_id and cl.id = x.extras->'cliente_sugerido'->>'cliente_id'
    where x.id = any(${cadeia}) and cl.arquivado_em is null and cl.fundido_em is null order by x.criado_em desc limit 1`
  if (!s) return null
  const v = await setoresVisiveis(tx, ctx, metadadosDoCatalogo('conversa.listar')!)
  return v.livres.includes(c.setor_id) || v.carteira.includes(String(s.cliente_id)) ? s : null
}

/** O corte de quem vê: setor inteiro, ou a carteira e as sem cliente. Vale em toda leitura do CRM. */
export const visivel = (tx: Tx, v: Visiveis) => tx`(c.setor_id = any(${v.livres}) or (c.setor_id = any(${v.restritos}) and (c.cliente_id is null or c.cliente_id = any(${v.carteira}))))`

async function transferir(d: DepsCrm, tx: Tx, ctx: ContextoExec, c: Conversa, e: { setor: string; usuario_id?: string; manter_numero?: boolean; avisar_cliente: boolean; motivo?: string }) {
  aberta(c)
  if (e.setor === c.setor_id) throw new ErroRegra('MESMO_SETOR', 'A conversa já está neste setor. Para mudar de pessoa, repasse.', 'setor')
  const origem = await canalDaConversa(tx, c)
  // Mesmo número por padrão no compartilhado; número de setor troca para o do destino (A.6).
  const manter = e.manter_numero ?? origem?.modo === 'compartilhado'
  const destino = !origem ? null : manter && (origem.modo === 'compartilhado' || e.manter_numero) ? origem : ((await canalDoSetor(tx, e.setor, ehEmail(origem))) ?? origem)
  const quem = e.usuario_id ? await atendeSetor(tx, e.usuario_id, e.setor) : null
  if (e.usuario_id && !quem) throw new ErroRegra('DESTINO_INVALIDO', 'Essa pessoa não atende o setor de destino.', 'usuario_id')
  const nome = NOME_DO_SETOR[e.setor] ?? e.setor
  const trocou = Boolean(origem && destino && destino.id !== origem.id)
  // Quem nunca foi atendido não precisa saber que mudou de setor; quem precisa ligar a outro número, precisa.
  const avisa = Boolean(origem && (trocou || (e.avisar_cliente && c.responsavel_id))) && !(await clienteArquivado(tx, c))
  if (avisa) {
    const texto = trocou ? `Seu assunto passou ao setor ${nome}; fale por ${ehEmail(destino!) ? destino!.endereco : `+${destino!.endereco}`}.` : `Seu assunto passou ao setor ${nome}; continue por aqui.`
    await falar(tx, c, origem, { tipo: 'sistema', escritorio: origem!.nome }, { tipo: 'sistema', id: null }, texto, { tipo: 'aviso_transferencia', natureza: await naturezaDoEnvio(d, tx, origem!, c.identidade_id) })
  }
  await interromperFluxo(tx, c.id)
  await tx`update conversa set status = 'resolvida', resolvida_em = now(), motivo_resolucao = 'transferida', aguardando_ate = null where id = ${c.id}`
  const responsavel_id = quem?.id ?? (await responsavelDaCarteira(tx, c.cliente_id, e.setor))
  const etiquetas = [...new Set([...c.etiquetas.filter((x) => x !== 'sem_escolha' && x !== 'triagem_perguntou'), 'triada'])]
  const [n] = await tx`
    insert into conversa (escritorio_id, cliente_id, lead_id, pessoa_id, setor_id, responsavel_id, status, tarefa_id, canal_resposta_atual, etiquetas, resumo, conversa_anterior_id, ultima_mensagem_em, canal_id, identidade_id, assunto, fio_externo, origem_roteamento, cliente_inferido, extras)
    select escritorio_id, cliente_id, lead_id, pessoa_id, ${e.setor}, ${responsavel_id}, 'nova', tarefa_id, canal_resposta_atual, ${etiquetas}, resumo, id, now(), ${destino?.id ?? null}, identidade_id, assunto, ${trocou ? null : c.fio_externo}, 'pessoa', cliente_inferido, nullif(jsonb_strip_nulls(jsonb_build_object('de_integrante', case when extras ? 'de_integrante' then true end, 'pessoa_nome', case when pessoa_id is null then pessoa_nome end)), '{}'::jsonb) from conversa where id = ${c.id} returning *`
  const nova = n as unknown as Conversa
  await d.eventos.gravar(tx, ctx, { ...daConversa(c, 'transferir', `Conversa transferida ao setor ${nome}${quem ? `, com ${quem.nome}` : ''}`, { para: e.setor, conversa_nova_id: nova.id, trocou_numero: trocou, avisou_cliente: avisa, motivo: e.motivo ?? null }), ferramenta: 'conversa.transferir', nivel: 'executar', resultado: 'ok' })
  await derrubarCartoes(d, tx, c, nova, nome)
  if (responsavel_id) await avisar(tx, c.escritorio_id, await quemAvisar(tx, [responsavel_id], nova), { categoria: 'conversa', prioridade: 'alta', titulo: 'Conversa transferida para você', cliente_id: c.cliente_id, setor_id: e.setor, acao: { tela: 'crm.conversa', conversa_id: nova.id } })
  return { conversa_id: nova.id, conversa_anterior_id: c.id, setor: e.setor, responsavel_id, canal_id: destino?.id ?? null, trocou_numero: trocou, avisou_cliente: avisa }
}

/**
 * O que um integrante pediu na conversa transferida não sai mais por ela, e o cartão não muda de conversa: o que ele
 * mostra e assina é a antiga. Ele cai na mesma transação, e quem pediu fica sabendo; se não abre a nova, quem a gere.
 */
async function derrubarCartoes(d: DepsCrm, tx: Tx, c: Conversa, nova: Conversa, setor: string) {
  const l = await tx`select id, resumo_humano, usuario_dono_id from cartao_aprovacao where status = 'pendente' and argumentos ? 'crm' and argumentos->'entrada'->>'conversa_id' = ${c.id} order by id`
  for (const k of l) {
    await cancelarCartao(tx, d.eventos, ctxSistema(c.escritorio_id), { cartao_id: String(k.id), motivo: `A conversa passou ao setor ${setor}. O que ainda valer, peça na conversa nova.` })
    await avisar(tx, c.escritorio_id, await quemAvisar(tx, [k.usuario_dono_id ?? nova.responsavel_id], nova), { categoria: 'conversa', prioridade: 'alta', titulo: `Um pedido caiu: a conversa passou ao setor ${setor}`, corpo: `Não foi aprovado e nada saiu: ${cortar(String(k.resumo_humano), 200)}`, cliente_id: nova.cliente_id, setor_id: nova.setor_id, acao: { tela: 'crm.conversa', conversa_id: nova.id, cartao_id: String(k.id) } })
  }
}

export function ferramentasDeConversa(d: DepsCrm): FerramentaCrm[] {
  const leitura = metadadosDoCatalogo('conversa.listar')!
  return [
    ferramentaCrm(d, {
      nome: 'conversa.listar',
      descricao: 'Conversas dos setores que a pessoa vê, da mais recente para a mais antiga, com filtros e cursor. A visão compacta não traz corpo de mensagem.',
      mcp: true,
      entrada: z.object({
        setor: Setor.optional(), status: z.array(z.enum(['nova', 'em_atendimento', 'aguardando_cliente', 'aguardando_interno', 'resolvida'])).min(1).max(5).optional(), responsavel: z.union([z.enum(['eu', 'ninguem']), Id]).optional(),
        canal_id: Id.optional(), cliente_id: Id.optional(), lead_id: Id.optional(), pessoa_id: Id.optional(), etiqueta: z.string().max(40).optional(), no_fluxo: z.boolean().default(false), busca: z.string().trim().min(2).max(80).optional(),
        cursor: Cursor, limite: z.number().int().min(1).max(100).optional(), visao: z.enum(['compacta', 'tela']).default('compacta'),
      }),
      // O corte é na consulta, não aqui: quem tem ao menos um setor lista o que é dele.
      carregar: async (tx, e, ctx) => {
        const v = await setoresVisiveis(tx, ctx, leitura)
        const setor = e.setor ?? v.livres[0] ?? v.restritos[0] ?? null
        return { alvo: { setor_id: setor }, s: v }
      },
      executar: async ({ tx, ctx, e, s: v }) => {
        const limite = Math.min(e.limite ?? (e.visao === 'tela' ? 50 : 20), e.visao === 'tela' ? 100 : 20)
        const cur = lerCursor(e.cursor)
        const eu = idDoAtor(ctx.ator)
        const busca = e.busca ? `%${e.busca.replace(/[\\%_]/g, '\\$&')}%` : null
        // A marca da tela (o separador do dia, um marco) é linha de `sistema`: não é a última mensagem de ninguém.
        const l = await tx`
          select c.id, c.setor_id, c.status, c.cliente_id, cl.nome as cliente, cl.arquivado_em is not null as cliente_arquivado, c.cliente_inferido, c.lead_id, c.pessoa_id, p.nome as contato, c.responsavel_id, u.nome as responsavel, c.canal_id, c.canal_resposta_atual as canal, c.assunto, c.etiquetas, c.resumo, c.no_fluxo, c.tarefa_id,
            c.origem_roteamento, c.escolha_cliente, c.sugestao_integrante, c.aguardando_ate, c.motivo_resolucao, c.ultima_mensagem_em, c.criado_em, ${instante(tx, 'c.ultima_mensagem_em')} as marca ${e.visao === 'tela' ? tx`, um.direcao as ultima_direcao, um.autor_tipo as ultima_autor, left(um.corpo, 140) as ultima_previa, um.status_entrega as ultima_entrega, case when c.canal_resposta_atual = 'email' then ${remetenteAConfirmar(tx, tx`c.id`)} else false end as remetente_a_confirmar, ${documentosAConfirmar(tx, tx`c.id`)} as documentos_a_confirmar` : tx``}
          from conversa c left join pessoa p on p.escritorio_id = c.escritorio_id and p.id = c.pessoa_id left join cliente cl on cl.escritorio_id = c.escritorio_id and cl.id = c.cliente_id left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.responsavel_id
            ${e.visao === 'tela' ? tx`left join lateral (select direcao, autor_tipo, corpo, status_entrega from mensagem m where m.escritorio_id = c.escritorio_id and m.conversa_id = c.id and m.direcao <> 'nota_interna' and m.canal <> 'sistema' order by m.criado_em desc, m.id desc limit 1) um on true` : tx``}
          where c.arquivado_em is null and c.no_fluxo = ${e.no_fluxo} and ${visivel(tx, v)}
            ${e.setor ? tx`and c.setor_id = ${e.setor}` : tx``} ${e.status ? tx`and c.status = any(${e.status})` : tx``} ${e.canal_id ? tx`and c.canal_id = ${e.canal_id}` : tx``} ${e.cliente_id ? tx`and c.cliente_id = ${e.cliente_id}` : tx``}
            ${e.lead_id ? tx`and c.lead_id = ${e.lead_id}` : tx``} ${e.pessoa_id ? tx`and c.pessoa_id = ${e.pessoa_id}` : tx``} ${e.etiqueta ? tx`and ${e.etiqueta} = any(c.etiquetas)` : tx``}
            ${e.responsavel === 'eu' ? tx`and c.responsavel_id = ${eu}` : e.responsavel === 'ninguem' ? tx`and c.responsavel_id is null` : e.responsavel ? tx`and c.responsavel_id = ${e.responsavel}` : tx``}
            ${busca ? tx`and (p.nome ilike ${busca} or cl.nome ilike ${busca} or c.assunto ilike ${busca})` : tx``}
            ${cur ? tx`and (c.ultima_mensagem_em, c.id) < (${cur.em}::text::timestamptz, ${cur.id})` : tx``}
          order by c.ultima_mensagem_em desc, c.id desc limit ${limite + 1}`
        const ult = l[limite - 1]
        const linhas = l.slice(0, limite).map(({ marca: _m, ...x }) => x)
        requisicaoAtual()?.leu?.({ ferramenta: 'conversa.listar', tabela: 'conversa', ids: linhas.map((x) => String(x.id)), quantidade: linhas.length, filtros: { setor: e.setor, status: e.status, cliente_id: e.cliente_id, canal_id: e.canal_id } })
        return { linhas, proximo_cursor: l.length > limite && ult ? cursorDe(String(ult.marca), String(ult.id)) : null }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.contar',
      descricao: 'Contagem das conversas abertas por setor e situação, mais quantas há em outros setores, sem conteúdo.',
      meta: { nivel: 'ler', setor: 'geral' },
      mcp: true,
      entrada: z.object({}),
      executar: async ({ tx, ctx }) => {
        const v = await setoresVisiveis(tx, ctx, leitura)
        const l = await tx`select c.setor_id, c.status, c.no_fluxo, c.responsavel_id is null as sem_dono, count(*)::int as n, count(*) filter (where c.responsavel_id = ${idDoAtor(ctx.ator)})::int as minhas from conversa c where c.arquivado_em is null and c.status <> 'resolvida' and ${visivel(tx, v)} group by 1, 2, 3, 4`
        const [o] = await tx`select count(*)::int as n from conversa c where c.arquivado_em is null and c.status <> 'resolvida' and not (${visivel(tx, v)})`
        return { linhas: l, em_outros_setores: o!.n }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.obter',
      descricao: 'Uma conversa com contato, cliente, resumo e as mensagens mais recentes (cursor para as anteriores). Inclui o histórico das conversas que foram transferidas até ela.',
      meta: { nivel: 'ler' },
      mcp: true,
      entrada: z.object({ conversa_id: Id, visao: z.enum(['compacta', 'tela']).default('compacta'), cursor: Cursor, limite: z.number().int().min(0).max(100).optional() }),
      carregar: async (tx, e, ctx) => {
        const c = await conversaDe(tx, ctx, e.conversa_id, { travar: false })
        return { alvo: alvoDa(c), s: c }
      },
      executar: async ({ tx, ctx, e, s: c }) => {
        const cadeia = await cadeiaDe(tx, c.id)
        const [ficha] = await tx`
          select p.nome as contato, p.tipo as contato_tipo, i.valor as endereco, i.opt_in_em, ${descadastro(tx, tx`c.identidade_id`)} as opt_out_em, i.bloqueada_em, cl.nome as cliente, cl.arquivado_em is not null as cliente_arquivado, u.nome as responsavel, k.nome as canal_nome, k.modo as canal_modo, l.etapa as lead_etapa, ${remetenteAConfirmar(tx, tx`c.id`)} as remetente_a_confirmar, ${enderecoAConfirmar(tx, tx`c.identidade_id`)} as endereco_a_confirmar, ${nomeAConfirmar(tx, tx`c.pessoa_id`)} as nome_a_confirmar, ${documentosAConfirmar(tx, tx`c.id`)} as documentos_a_confirmar,
            (select n.id from conversa n where n.escritorio_id = c.escritorio_id and n.conversa_anterior_id = c.id order by n.criado_em desc limit 1) as conversa_seguinte_id
          from conversa c left join pessoa p on p.escritorio_id = c.escritorio_id and p.id = c.pessoa_id left join identidade i on i.escritorio_id = c.escritorio_id and i.id = c.identidade_id left join cliente cl on cl.escritorio_id = c.escritorio_id and cl.id = c.cliente_id
            left join usuario u on u.escritorio_id = c.escritorio_id and u.id = c.responsavel_id left join canal k on k.escritorio_id = c.escritorio_id and k.id = c.canal_id left join lead l on l.escritorio_id = c.escritorio_id and l.id = c.lead_id where c.id = ${c.id}`
        const mensagens = await lerMensagens(tx, cadeia, e)
        requisicaoAtual()?.leu?.({ ferramenta: 'conversa.obter', tabela: 'conversa', ids: cadeia, quantidade: mensagens.linhas.length })
        const { extras, escritorio_id: _e, ...resto } = c as Conversa & Record<string, unknown>
        const { versao_linha: _v, ordem: _o, ...limpa } = resto as Record<string, unknown>
        return { ...limpa, ...ficha, cliente_sugerido: !c.cliente_id || c.cliente_inferido ? await sugestaoVisivel(tx, ctx, c, cadeia) : null, rascunho: extras?.rascunho ?? null, conversas: cadeia, mensagens: mensagens.linhas, proximo_cursor: mensagens.proximo_cursor }
      },
    }),
    ferramentaCrm(d, {
      nome: 'mensagem.listar',
      descricao: 'Mensagens de uma conversa, da mais recente para a mais antiga, com cursor.',
      meta: { nivel: 'ler' },
      mcp: true,
      entrada: z.object({ conversa_id: Id, visao: z.enum(['compacta', 'tela']).default('tela'), cursor: Cursor, limite: z.number().int().min(1).max(100).optional() }),
      carregar: async (tx, e, ctx) => {
        const c = await conversaDe(tx, ctx, e.conversa_id, { travar: false })
        return { alvo: alvoDa(c), s: c }
      },
      executar: async ({ tx, e, s }) => {
        const cadeia = await cadeiaDe(tx, s.id)
        const r = await lerMensagens(tx, cadeia, e)
        requisicaoAtual()?.leu?.({ ferramenta: 'mensagem.listar', tabela: 'conversa', ids: cadeia, quantidade: r.linhas.length })
        return r
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.criar',
      descricao: 'Abre uma conversa com um contato pelo número ou caixa do setor; se já houver uma aberta no setor, devolve essa. O assunto do e-mail, só uma pessoa escreve aqui: do integrante, ele vem do modelo ou vai no cartão de email.enviar.',
      entrada: z.object({ setor: Setor, identidade_id: Id, canal_id: Id.optional(), assunto: Assunto.optional() }),
      carregar: async (tx, e, ctx) => {
        const contato = await contatoDe(tx, ctx, e.identidade_id, e.setor, 'conversa.criar')
        return { alvo: { setor_id: e.setor, cliente_id: contato.cliente_id }, s: contato }
      },
      executar: async ({ tx, ctx, e, s: k, evento }) => {
        // O assunto chega ao cliente em toda mensagem da conversa: escrito aqui, sairia sem ninguém ter lido.
        if (e.assunto && ctx.ator.tipo !== 'pessoa') throw new ErroRegra('ASSUNTO_DE_INTEGRANTE', 'O assunto do e-mail é escrito por uma pessoa ou vem do modelo. Abra a conversa sem ele.', 'assunto')
        const [i] = await tx`select tipo from identidade where id = ${e.identidade_id}`
        const email = i!.tipo === 'email'
        if (!email && i!.tipo !== 'telefone' && i!.tipo !== 'whatsapp_id') throw new ErroRegra('IDENTIDADE_SEM_CANAL', 'Escolha um telefone ou e-mail do contato.', 'identidade_id')
        const canal = e.canal_id ? await lerCanal(tx, e.canal_id) : await canalDoSetor(tx, e.setor, email)
        if (!canal || ehEmail(canal) !== email) throw new ErroRegra('SEM_CANAL', email ? 'O setor não tem caixa de e-mail ligada.' : 'O setor não tem número de WhatsApp ligado.', 'canal_id')
        // O número próprio de um setor não fala por outro; o principal fala por quem não tem número.
        if (e.canal_id && !canal.setores_atendidos.includes(e.setor) && (await canalDoSetor(tx, e.setor, email))?.id !== canal.id) throw new ErroRegra('CANAL_DE_OUTRO_SETOR', 'Este número ou caixa não atende o setor da conversa.', 'canal_id')
        const [ja] = await tx`select id from conversa where canal_id = ${canal.id} and identidade_id = ${e.identidade_id} and setor_id = ${e.setor} and status <> 'resolvida' and arquivado_em is null ${email ? tx`and false` : tx``} order by ultima_mensagem_em desc limit 1`
        if (ja) return { conversa_id: ja.id, nova: false }
        const p = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil : null
        const dono = p && (await atendeSetor(tx, p.usuario_id, e.setor)) ? p.usuario_id : null
        const c = await criarConversa(tx, { canal, setor_id: e.setor, identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, cliente_id: k.cliente_id, cliente_inferido: k.cliente_inferido, lead_id: k.lead_id, responsavel_id: dono, status: dono ? 'em_atendimento' : 'nova', etiquetas: ['triada'], origem: 'pessoa', assunto: e.assunto ?? null, de_integrante: ctx.ator.tipo !== 'pessoa' })
        await evento(daConversa(c, 'criar', 'Conversa aberta pelo escritório'))
        return { conversa_id: c.id, nova: true }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.assumir',
      descricao: 'Assume a conversa: a pessoa passa a ser a responsável e o fluxo automático para. De outra pessoa, só quem gere o setor.',
      entrada: z.object({ conversa_id: Id }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, s: c, evento }) => {
        const p = pessoaDe(ctx, 'conversa.assumir')
        aberta(c)
        if (c.responsavel_id === p.usuario_id && c.status === 'em_atendimento') return { conversa_id: c.id, responsavel_id: p.usuario_id, status: c.status }
        if (c.responsavel_id && c.responsavel_id !== p.usuario_id && c.status !== 'nova' && !gere(ctx, c.setor_id)) throw new ErroRegra('JA_ASSUMIDA', 'Outra pessoa já está atendendo esta conversa. Peça para ela repassar.', 'conversa_id')
        await assumir(tx, c, p.usuario_id)
        await marcarLida(tx, c.id)
        await evento(daConversa(c, 'assumir', `${p.nome} assumiu a conversa`, { de: c.responsavel_id }))
        return { conversa_id: c.id, responsavel_id: p.usuario_id, status: 'em_atendimento' }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.marcar_lida',
      descricao: 'A pessoa leu a conversa até a mensagem dita, a última que a tela mostrou: para a equipe, só contam como não lidas as que chegaram depois dela. Vale também na resolvida.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, ate_mensagem_id: Id }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const p = pessoaDe(ctx, 'conversa.marcar_lida')
        const [m] = await tx`select id from mensagem where id = ${e.ate_mensagem_id} and conversa_id = any(${await cadeiaDe(tx, c.id)})`
        if (!m) throw new ErroRegra('NAO_ENCONTRADO', 'Mensagem não encontrada nesta conversa.', 'ate_mensagem_id')
        const { mudou, nao_lidas } = await marcarLida(tx, c.id, e.ate_mensagem_id)
        if (mudou) await evento(daConversa(c, 'marcar_lida', `${p.nome} leu a conversa`))
        return { conversa_id: c.id, nao_lidas }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.repassar',
      descricao: 'Repassa uma ou várias conversas a outra pessoa do mesmo setor. O cliente não é avisado.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_ids: Selecao, usuario_id: Id, nota: Texto.optional() }),
      carregar: variasConversas('conversa.repassar'),
      executar: async ({ tx, ctx, e, s, evento }) => {
        for (const c of s) {
          aberta(c)
          // De outra pessoa, só quem gere o setor; da fila ou minha, qualquer um do setor.
          if (ctx.ator.tipo === 'pessoa' && c.responsavel_id && c.responsavel_id !== ctx.ator.perfil.usuario_id && !gere(ctx, c.setor_id)) throw new ErroPermissao('conversa.repassar', 'Só quem atende a conversa ou gere o setor repassa.')
          const u = await atendeSetor(tx, e.usuario_id, c.setor_id)
          if (!u) throw new ErroRegra('DESTINO_INVALIDO', 'Essa pessoa não atende o setor da conversa. Para outro setor, transfira.', 'usuario_id')
          await assumir(tx, c, u.id)
          if (e.nota) await gravarMensagem(tx, c.escritorio_id, { conversa_id: c.id, direcao: 'nota_interna', canal: 'sistema', ...autorDaNota(ctx), corpo: e.nota })
          await evento(daConversa(c, 'repassar', `Conversa repassada a ${u.nome}`, { de: c.responsavel_id, para: u.id }))
        }
        await avisar(tx, ctx.escritorio_id, [e.usuario_id], { categoria: 'conversa', prioridade: 'alta', titulo: s.length === 1 ? 'Conversa repassada para você' : `${s.length} conversas repassadas para você`, corpo: e.nota?.slice(0, 200), cliente_id: s.length === 1 ? s[0]!.cliente_id : null, setor_id: s[0]!.setor_id, acao: { tela: 'crm.conversa', conversa_id: s[0]!.id } })
        return { repassadas: s.map((c) => c.id), responsavel_id: e.usuario_id }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.transferir',
      descricao: 'Transfere uma ou várias conversas a outro setor, com o histórico. No número compartilhado o cliente continua no mesmo número.',
      entrada: z.object({ conversa_ids: Selecao, setor: Setor, usuario_id: Id.optional(), manter_numero: z.boolean().optional(), avisar_cliente: z.boolean().default(false), motivo: z.string().trim().max(300).optional() }),
      carregar: variasConversas('conversa.transferir'),
      executar: async ({ tx, ctx, e, s }) => {
        const [existe] = await tx`select 1 from setor where id = ${e.setor} and arquivado_em is null`
        if (!existe) throw new ErroRegra('SETOR_INEXISTENTE', 'O escritório não tem esse setor.', 'setor')
        const transferidas = []
        // O integrante transfere calado e no mesmo número: falar com o cliente passa pela categoria ou pelo cartão.
        const como = ctx.ator.tipo === 'integrante' ? { ...e, avisar_cliente: false, manter_numero: true } : e
        for (const c of s) transferidas.push(await transferir(d, tx, ctx, c, como))
        return { transferidas }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.rotear',
      descricao: 'Põe uma conversa ainda sem atendente na caixa do setor certo, no mesmo número. Interna: o cliente não é avisado.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, setor: Setor, resumo: z.string().trim().max(600).optional(), confianca: z.number().min(0).max(1).optional() }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c }) => {
        aberta(c)
        if (c.status !== 'nova') throw new ErroRegra('JA_EM_ATENDIMENTO', 'Alguém já atende esta conversa: use transferir.', 'conversa_id')
        const [existe] = await tx`select 1 from setor where id = ${e.setor} and arquivado_em is null`
        if (!existe) throw new ErroRegra('SETOR_INEXISTENTE', 'O escritório não tem esse setor.', 'setor')
        await interromperFluxo(tx, c.id)
        const n = await rotear(d, tx, ctx, c, { setor: e.setor, origem: ctx.ator.tipo === 'integrante' ? 'integrante' : 'pessoa', resumo: e.resumo ?? null, confianca: e.confianca ?? null })
        return { conversa_id: n.id, setor: n.setor_id, responsavel_id: n.responsavel_id }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.resolver',
      descricao: 'Encerra a conversa. Se o cliente escrever de novo em poucos dias, ela reabre.',
      entrada: z.object({ conversa_id: Id, motivo: z.string().trim().min(2).max(200).refine((m) => m !== 'transferida', 'Para mandar a outro setor, transfira.').optional() }),
      carregar: umaConversa,
      executar: async ({ tx, e, s: c, evento }) => {
        if (c.status === 'resolvida') return { conversa_id: c.id, status: 'resolvida' }
        await interromperFluxo(tx, c.id)
        await tx`update conversa set status = 'resolvida', resolvida_em = now(), motivo_resolucao = ${e.motivo ?? null}, aguardando_ate = null where id = ${c.id}`
        await evento(daConversa(c, 'resolver', `Conversa resolvida${e.motivo ? `: ${e.motivo}` : ''}`))
        return { conversa_id: c.id, status: 'resolvida' }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.marcar_aguardando',
      descricao: 'Marca que a conversa espera o cliente (até uma data, se houver) ou uma tarefa interna. Volta sozinha quando o cliente responde, a data chega ou a tarefa termina.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, quem: z.enum(['cliente', 'interno']), ate: z.iso.datetime({ offset: true }).optional(), tarefa_id: Id.optional() }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        aberta(c)
        if (c.no_fluxo) throw new ErroRegra('NO_FLUXO', 'A conversa ainda está no atendimento automático. Assuma primeiro.', 'conversa_id')
        const ate = e.ate ? new Date(e.ate) : null
        if (ate && (ate <= d.agora() || ate.getTime() > d.agora().getTime() + 180 * 86_400_000)) throw new ErroRegra('DATA_INVALIDA', 'A data de espera é futura e de no máximo 180 dias.', 'ate')
        const tarefa_id = e.tarefa_id ?? c.tarefa_id
        if (e.quem === 'interno') {
          if (!tarefa_id) throw new ErroRegra('FALTA_TAREFA', 'Para aguardar internamente, diga de qual tarefa a conversa depende.', 'tarefa_id')
          await tarefaDaConversa(tx, ctx, c, tarefa_id, true)
        }
        await tx`update conversa set status = ${e.quem === 'cliente' ? 'aguardando_cliente' : 'aguardando_interno'}, aguardando_ate = ${ate}, tarefa_id = ${e.quem === 'interno' ? tarefa_id : c.tarefa_id} where id = ${c.id}`
        await evento(daConversa(c, 'marcar_aguardando', e.quem === 'cliente' ? 'Conversa aguardando o cliente' : 'Conversa aguardando tarefa interna', { quem: e.quem, ate, tarefa_id: e.quem === 'interno' ? tarefa_id : null }))
        return { conversa_id: c.id, status: e.quem === 'cliente' ? 'aguardando_cliente' : 'aguardando_interno', ate }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.etiquetar',
      descricao: 'Põe ou tira etiquetas da conversa.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, por: z.array(Etiqueta).max(10).default([]), tirar: z.array(z.string().max(40)).max(10).default([]) }),
      carregar: umaConversa,
      executar: async ({ tx, e, s: c, evento }) => {
        const presa = [...e.por, ...e.tirar].find((x) => DO_SISTEMA.includes(x))
        if (presa) throw new ErroRegra('ETIQUETA_DO_SISTEMA', `A etiqueta "${presa}" é do atendimento automático.`, 'por')
        const etiquetas = [...new Set([...c.etiquetas.filter((x) => !e.tirar.includes(x)), ...e.por])]
        if (etiquetas.length > 20) throw new ErroRegra('ETIQUETAS_DEMAIS', 'Até 20 etiquetas por conversa.', 'por')
        await tx`update conversa set etiquetas = ${etiquetas} where id = ${c.id}`
        await evento(daConversa(c, 'etiquetar', 'Etiquetas da conversa mudaram', { por: e.por, tirar: e.tirar }))
        return { conversa_id: c.id, etiquetas }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.agendar_lembrete',
      descricao: 'Agenda um lembrete da conversa para quem a atende na hora marcada. Não muda a situação.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, quando: z.iso.datetime({ offset: true }), texto: z.string().trim().min(2).max(300) }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const quando = new Date(e.quando)
        if (quando <= d.agora() || quando.getTime() > d.agora().getTime() + 180 * 86_400_000) throw new ErroRegra('DATA_INVALIDA', 'O lembrete é para uma hora futura, em até 180 dias.', 'quando')
        const pediu = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : null
        await enfileirar(d.boss, tx, FILA_LEMBRETE, { escritorio_id: c.escritorio_id, conversa_id: c.id, texto: e.texto, pediu }, { depois: quando })
        await evento(daConversa(c, 'agendar_lembrete', 'Lembrete agendado na conversa', { quando: e.quando }))
        return { conversa_id: c.id, quando }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.virar_tarefa',
      descricao: 'Cria uma tarefa a partir da conversa, ou liga a conversa a uma tarefa que já existe. Tarefa e conversa ficam ligadas.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, tarefa_id: Id.optional(), titulo: z.string().trim().min(3).max(160).optional(), descricao: z.string().trim().max(4000).optional(), setor: Setor.optional(), atividade_id: z.string().regex(/^[A-Z]{2,4}-\d{3}$/).default('GES-025'), prazo: z.iso.date().optional(), prioridade: z.enum(['baixa', 'normal', 'alta', 'urgente']).default('normal'), responsavel_id: Id.optional(), checklist: z.array(z.string().trim().min(2).max(200)).max(30).default([]) }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        let tarefa_id = e.tarefa_id
        if (tarefa_id) await tarefaDaConversa(tx, ctx, c, tarefa_id, false)
        else {
          if (!e.titulo) throw new ErroRegra('FALTA_CAMPO', 'Dê um título à tarefa.', 'titulo')
          const setor = e.setor ?? c.setor_id
          // Quem cria a tarefa precisa poder criá-la no setor dela, não só no da conversa.
          const dec = autorizarFerramenta(ctx, metadadosDoCatalogo('tarefa.criar')!, { setor_id: setor, cliente_id: c.cliente_id })
          if (!dec.permitido) throw new ErroPermissao('tarefa.criar', dec.motivo)
          if (e.responsavel_id && !(await atendeSetor(tx, e.responsavel_id, setor))) throw new ErroRegra('DESTINO_INVALIDO', 'Essa pessoa não atende o setor da tarefa.', 'responsavel_id')
          const [t] = await tx`
            insert into tarefa (escritorio_id, cliente_id, setor_id, atividade_id, titulo, descricao, origem, origem_ref, responsavel_tipo, responsavel_id, quem_conclui, status, status_desde, prazo_interno, prioridade, checklist, conversa_id)
            values (${c.escritorio_id}, ${c.cliente_inferido ? null : c.cliente_id}, ${setor}, ${e.atividade_id}, ${e.titulo}, ${e.descricao ?? null}, 'conversa', ${c.id}, ${e.responsavel_id ? 'usuario' : null}, ${e.responsavel_id ?? null}, 'pessoa', 'a_fazer', now(), ${e.prazo ?? null}, ${e.prioridade}, ${tx.json(e.checklist.map((texto, i) => ({ id: `i${i + 1}`, texto, feito: false })) as never)}, ${c.id}) returning id`
          tarefa_id = String(t!.id)
        }
        await tx`update conversa set tarefa_id = ${tarefa_id} where id = ${c.id}`
        await evento(daConversa(c, 'virar_tarefa', e.tarefa_id ? 'Conversa ligada a uma tarefa' : `Conversa virou tarefa: ${e.titulo}`, { tarefa_id }))
        return { conversa_id: c.id, tarefa_id }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.ligar_cliente',
      descricao: 'Diz de qual cliente é a conversa (pessoa com várias empresas, ou contato sem cadastro) e guarda que a pessoa fala por ele, salvo se o último e-mail está com o remetente por confirmar. O anexo de e-mail com remetente não confirmado fica de fora até conversa.confirmar_remetente. O integrante só liga a que está sem cliente, e quando a pessoa fala por um cliente só; se há dúvida entre clientes, fica a sugestão (`sugerido`) e uma pessoa liga. Os documentos que já chegaram esperam uma pessoa (conversa.confirmar_documento). Se a conversa era de outro cliente, a resposta diz se a pessoa segue como contato dele (`segue_contato_do_anterior`), e os documentos que chegaram por ela ficam sem cliente até alguém dizer de quem é cada um (conversa.confirmar_documento).',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, cliente_id: Id }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        if (c.status === 'resolvida' && c.motivo_resolucao === 'transferida') throw new ErroRegra('CONVERSA_RESOLVIDA', 'Esta conversa foi transferida: ligue a que continua dela.', 'conversa_id')
        // O cliente de destino também precisa ser visível para quem liga (carteira).
        const dec = autorizarFerramenta(ctx, { nome: 'conversa.ligar_cliente', modulo: 'crm', nivel: 'executar', setor: 'alvo' }, { setor_id: c.setor_id, cliente_id: e.cliente_id })
        if (!dec.permitido) throw new ErroPermissao('conversa.ligar_cliente', dec.motivo)
        const [cl] = await tx`select nome from cliente where id = ${e.cliente_id} and arquivado_em is null and fundido_em is null`
        if (!cl) throw new ErroRegra('CLIENTE_INEXISTENTE', 'Cliente não encontrado.', 'cliente_id')
        // Do integrante, só entre os clientes por quem a pessoa já fala: ligar a outro é cadastrar quem recebe os documentos dele.
        const [fala] = await tx`select 1 from contato_cliente where pessoa_id = ${c.pessoa_id} and cliente_id = ${e.cliente_id} and arquivado_em is null`
        if (ctx.ator.tipo === 'integrante' && !fala) throw new ErroPermissao('conversa.ligar_cliente', 'O contato ainda não fala por este cliente: só uma pessoa liga a conversa a ele.')
        if (ctx.ator.tipo === 'integrante' && clienteCerto(c) && c.cliente_id !== e.cliente_id) throw new ErroPermissao('conversa.ligar_cliente', 'Esta conversa já está ligada, com certeza, a outro cliente: só uma pessoa a troca.')
        const [falso] = ctx.ator.tipo === 'integrante' ? await tx`select 1 from mensagem where conversa_id = ${c.id} and extras ? 'remetente_nao_confirmado' limit 1` : []
        if (falso) throw new ErroPermissao('conversa.ligar_cliente', 'O remetente deste e-mail não foi confirmado: só uma pessoa liga a conversa ao cliente.')
        const pessoa = ctx.ator.tipo !== 'integrante'
        if (!pessoa && !clienteCerto(c)) {
          // Entre dois clientes, a escolha errada põe a conversa de um no cadastro do outro: o integrante só sugere.
          const [n] = await tx`select count(*)::int as n from contato_cliente where pessoa_id = ${c.pessoa_id} and arquivado_em is null`
          if (c.cliente_id || n!.n !== 1) {
            await tx`update conversa set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ cliente_sugerido: { cliente_id: e.cliente_id, cnpj: null, mensagem_id: null, motivo: 'integrante' } } as never)} where id = ${c.id}`
            await evento({ ...daConversa(c, 'sugerir_cliente', `Sugeriu o cliente ${cl.nome} para a conversa`, { de: c.cliente_id, para: e.cliente_id }), cliente_id: e.cliente_id })
            return { conversa_id: c.id, cliente_id: c.cliente_id, sugerido: true, contato_cadastrado: true, segue_contato_do_anterior: null, fila_do_anterior: [], fila_do_anterior_oculta: 0, documentos_a_confirmar: [], documentos_de_outro_cliente: [] }
          }
        }
        const cadeia = await cadeiaDe(tx, c.id)
        await tx`update conversa set cliente_id = ${e.cliente_id}, cliente_inferido = false, lead_id = null, extras = extras - 'cliente_sugerido' where id = ${c.id}`
        await levarCadeia(tx, c.id, e.cliente_id)
        // Sem prova de quem escreveu, a conversa fica com o cliente, mas ninguém entra na lista de contatos dele.
        const [dela] = c.pessoa_id ? await tx`${comCadeia(tx, tx`${c.id}`)} select u.extras from mensagem u join cadeia k on k.id = u.conversa_id where u.direcao = 'entrada' and u.autor_id = ${c.pessoa_id} order by u.criado_em desc, u.id desc limit 1` : []
        const [ultima] = await tx`select ${remetenteAConfirmar(tx, tx`${c.id}`)} as duvida`
        const contato = Boolean(c.pessoa_id && (fala || !(ultima!.duvida || semProva(dela?.extras))))
        if (contato && !fala) {
          await tx`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id, confirmado) values (${c.escritorio_id}, ${c.pessoa_id}, ${e.cliente_id}, ${pessoa}) on conflict (escritorio_id, pessoa_id, cliente_id) do update set arquivado_em = null, confirmado = excluded.confirmado`
          await tx`update pessoa set tipo = 'cliente' where id = ${c.pessoa_id} and tipo in ('terceiro', 'lead')`
        }
        // Quem liga a conversa ao cliente por quem ela já fala confirma que fala.
        if (fala && pessoa) await tx`update contato_cliente set confirmado = true where pessoa_id = ${c.pessoa_id} and cliente_id = ${e.cliente_id} and not confirmado`
        // Religada a outro cliente, não se sabe de quem é cada arquivo que chegou por aqui: saem dos dois até uma pessoa
        // dizer, um a um. O que ainda está descendo também. Na dúvida, esconde.
        // Ligada pelo integrante, também: os que estão sem dono esperam uma pessoa.
        const anterior = c.cliente_id && c.cliente_id !== e.cliente_id ? c.cliente_id : null
        const incertas = anterior || !pessoa ? await tx`
          select m.id, m.extras ? 'conversa_em_duvida' as ja from mensagem m where m.conversa_id = any(${cadeia}) and (exists (select 1 from documento x where x.mensagem_id = m.id and ${anterior ? tx`x.cliente_id = ${anterior}` : tx`x.cliente_id is null and x.arquivado_em is null and coalesce(x.mime, '') not like 'audio/%'`}) or m.extras->'midias' @> '[{"estado": "baixando"}]'::jsonb) order by m.id` : []
        for (const m of incertas) {
          if (!anterior && m.ja) continue
          await liberarMudanca(tx, String(m.id))
          await tx`update mensagem set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ conversa_em_duvida: true, ...(anterior ? { cliente_anterior_id: anterior } : {}) } as never)} where id = ${m.id}`
        }
        const duvidosas = incertas.map((m) => String(m.id))
        const soltos = !incertas.length ? [] : anterior ? await tx`update documento set cliente_id = null where cliente_id = ${anterior} and mensagem_id = any(${duvidosas}) returning id`
          : await tx`select id from documento where cliente_id is null and arquivado_em is null and coalesce(mime, '') not like 'audio/%' and mensagem_id = any(${duvidosas})`
        if (pessoa) await tx`update documento set cliente_id = ${e.cliente_id} where cliente_id is null and mensagem_id in (select id from mensagem where conversa_id = any(${cadeia}) and not coalesce(extras ? 'conversa_em_duvida', false) and not (extras ? 'remetente_nao_confirmado' and not extras ? 'remetente_confirmado'))`
        // O que já estava num terceiro cliente não muda sozinho: pode ser mesmo dele. Quem ligou decide.
        const outros = await tx`select id from documento where cliente_id <> ${e.cliente_id} and arquivado_em is null and mensagem_id in (select id from mensagem where conversa_id = any(${cadeia})) order by criado_em limit 50`
        await evento({ ...daConversa(c, 'ligar_cliente', `Conversa ligada ao cliente ${cl.nome}`, { de: c.cliente_id, para: e.cliente_id, contato, documentos_a_confirmar: soltos.map((x) => x.id) }), cliente_id: e.cliente_id })
        // Quem ligou errado cadastrou a pessoa no cliente errado: ela segue recebendo o que é dele até alguém a tirar.
        const segue = anterior ? (await tx`select 1 from contato_cliente where pessoa_id = ${c.pessoa_id} and cliente_id = ${anterior} and arquivado_em is null`).length > 0 : false
        // As outras conversas dela com o cliente anterior seguem dele, e o que está na fila delas ainda sai: quem religou decide.
        // De conversa que ele não lê, só a conta: há o que cobrar de outro setor, sem dizer o quê.
        const v = await setoresVisiveis(tx, ctx, metadadosDoCatalogo('conversa.listar')!)
        const daPessoa = tx`from entrega_mensagem e join conversa c on c.id = e.conversa_id where e.estado = 'na_fila' and c.pessoa_id = ${c.pessoa_id} and c.cliente_id = ${anterior}`
        const fila = anterior ? await tx`select e.mensagem_id, e.conversa_id, e.sair_em ${daPessoa} and ${visivel(tx, v)} order by e.sair_em, e.mensagem_id limit 50` : []
        const [oculta] = anterior ? await tx`select count(*)::int as n ${daPessoa} and not ${visivel(tx, v)}` : []
        return { conversa_id: c.id, cliente_id: e.cliente_id, sugerido: false, contato_cadastrado: contato, segue_contato_do_anterior: segue ? anterior : null, fila_do_anterior: fila.map((x) => ({ mensagem_id: String(x.mensagem_id), conversa_id: String(x.conversa_id), sair_em: new Date(x.sair_em).toISOString() })), fila_do_anterior_oculta: Number(oculta?.n ?? 0), documentos_a_confirmar: soltos.map((x) => String(x.id)), documentos_de_outro_cliente: outros.map((x) => String(x.id)) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.confirmar_remetente',
      descricao: 'Diz que uma pessoa da equipe conferiu, por outro canal, quem mandou os e-mails marcados com remetente não confirmado. Vale só para as mensagens indicadas: as próximas chegam marcadas de novo.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, mensagem_ids: z.array(Id).min(1).max(20) }),
      carregar: umaConversa,
      conferir: (ctx) => void pessoaDe(ctx, 'conversa.confirmar_remetente'),
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const por = pessoaDe(ctx, 'conversa.confirmar_remetente')
        const cadeia = await cadeiaDe(tx, c.id)
        const ids = [...new Set(e.mensagem_ids)]
        for (const id of ids) {
          await liberarMudanca(tx, id)
          const l = await tx`
            update mensagem set extras = extras || ${tx.json({ remetente_confirmado: { por: por.usuario_id, nome: por.nome, em: d.agora() } } as never)}
            where id = ${id} and conversa_id = any(${cadeia}) and direcao = 'entrada' and extras ? 'remetente_nao_confirmado' and not extras ? 'remetente_confirmado' returning id`
          if (!l.length) throw new ErroRegra('MENSAGEM_INVALIDA', 'Só se confirma e-mail desta conversa com o remetente por confirmar.', 'mensagem_ids')
        }
        // Confirmado, ele escreveu: a resposta a este e-mail volta a ser resposta. Só para o endereço de que veio.
        await tx`
          update contato_canal k set ultima_entrada_em = greatest(k.ultima_entrada_em, x.em), primeira_entrada_em = coalesce(k.primeira_entrada_em, x.em)
          from (select m.canal_id, m.extras->>'identidade_id' as identidade_id, max(m.criado_em) as em from mensagem m where m.id = any(${ids}) group by 1, 2) x
          where k.canal_id = x.canal_id and k.identidade_id = x.identidade_id`
        // "SAIR" confirmado é "SAIR": vale como se tivesse chegado provado.
        for (const x of await tx`select id, corpo, canal_id, criado_em, extras->>'identidade_id' as identidade_id from mensagem where id = any(${ids}) order by criado_em, id`)
          if (x.identidade_id && pedeParaSair(String(x.corpo ?? ''), true)) await descadastrar(d, tx, c, await lerCanal(tx, String(x.canal_id)), { identidade_id: String(x.identidade_id), em: new Date(x.criado_em), texto: String(x.corpo), mensagem_id: String(x.id) })
        // Com o cliente da conversa certo, os anexos que esperavam a confirmação passam a ser dele.
        // Saber quem escreveu não diz de qual cliente é o arquivo de quem fala por vários.
        const docs = c.cliente_id && !c.cliente_inferido ? await tx`update documento set cliente_id = ${c.cliente_id} where cliente_id is null and mensagem_id in (select id from mensagem where id = any(${ids}) and not extras ? 'conversa_em_duvida') returning id` : []
        await evento(daConversa(c, 'confirmar_remetente', `${por.nome} confirmou quem mandou ${ids.length === 1 ? 'um e-mail' : `${ids.length} e-mails`} desta conversa`, { mensagem_ids: ids, documentos: docs.map((x) => x.id) }))
        return { conversa_id: c.id, mensagem_ids: ids, documentos_do_cliente: docs.map((x) => String(x.id)) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.confirmar_documento',
      descricao: 'Diz de qual cliente é um documento que está com o dono por confirmar nesta conversa: o da conversa, o anterior ou outro por quem a pessoa fala. Um documento por vez.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, documento_id: Id, cliente_id: Id }),
      carregar: umaConversa,
      conferir: (ctx) => void pessoaDe(ctx, 'conversa.confirmar_documento'),
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const dec = autorizarFerramenta(ctx, { nome: 'conversa.confirmar_documento', modulo: 'crm', nivel: 'executar', setor: 'alvo' }, { setor_id: c.setor_id, cliente_id: e.cliente_id })
        if (!dec.permitido) throw new ErroPermissao('conversa.confirmar_documento', dec.motivo)
        const [x] = await tx`select x.id, x.cliente_id, x.mensagem_id, m.extras from documento x join mensagem m on m.id = x.mensagem_id where x.id = ${e.documento_id} and x.arquivado_em is null and m.conversa_id = any(${await cadeiaDe(tx, c.id)}) for update of x`
        if (!x || x.cliente_id || !x.extras?.conversa_em_duvida) throw new ErroRegra('DOCUMENTO_INVALIDO', 'Este documento não está com o dono por confirmar nesta conversa.', 'documento_id')
        if (semProva(x.extras)) throw new ErroRegra('REMETENTE_NAO_CONFIRMADO', 'Confirme antes quem mandou este e-mail.', 'documento_id')
        const [pode] = await tx`
          select nome from cliente where id = ${e.cliente_id} and arquivado_em is null and fundido_em is null
            and (id = ${clienteCerto(c) ? c.cliente_id : null} or id = ${(x.extras.cliente_anterior_id as string | undefined) ?? null} or exists (select 1 from contato_cliente k where k.pessoa_id = ${c.pessoa_id} and k.cliente_id = cliente.id and k.arquivado_em is null))`
        if (!pode) throw new ErroRegra('CLIENTE_INVALIDO', 'O documento é do cliente desta conversa, do anterior ou de outro por quem a pessoa fala.', 'cliente_id')
        await tx`update documento set cliente_id = ${e.cliente_id} where id = ${e.documento_id}`
        // A mensagem deixa de ter dúvida com o último documento dela.
        const [resta] = await tx`select exists (select 1 from documento where mensagem_id = ${x.mensagem_id} and cliente_id is null and arquivado_em is null and coalesce(mime, '') not like 'audio/%') or coalesce(${tx.json((x.extras.midias ?? []) as never)}::jsonb @> '[{"estado": "baixando"}]'::jsonb, false) as sim`
        if (!resta!.sim) {
          await liberarMudanca(tx, String(x.mensagem_id))
          await tx`update mensagem set extras = extras - ${['conversa_em_duvida', 'cliente_anterior_id']}::text[] where id = ${x.mensagem_id}`
        }
        await evento({ ...daConversa(c, 'confirmar_documento', `Documento confirmado como de ${pode.nome}`, { documento_id: e.documento_id, mensagem_id: x.mensagem_id }), cliente_id: e.cliente_id })
        const [n] = await tx`select ${documentosAConfirmar(tx, tx`${c.id}`)} as n`
        return { conversa_id: c.id, documento_id: e.documento_id, cliente_id: e.cliente_id, documentos_a_confirmar: n!.n }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.adicionar_contato',
      descricao: 'Cadastra quem mandou uma mensagem desta conversa como contato do cliente dela. As próximas mensagens da pessoa deixam de chegar como de alguém de fora.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, mensagem_id: Id }),
      carregar: umaConversa,
      conferir: (ctx) => void pessoaDe(ctx, 'conversa.adicionar_contato'),
      executar: async ({ tx, e, s: c, evento }) => {
        if (!c.cliente_id || c.cliente_inferido) throw new ErroRegra('CLIENTE_A_CONFIRMAR', 'Confirme de qual cliente é a conversa antes de cadastrar o contato.', 'conversa_id')
        const [q] = await tx`select m.autor_id, m.extras, p.nome from mensagem m join pessoa p on p.id = m.autor_id where m.id = ${e.mensagem_id} and m.conversa_id = any(${await cadeiaDe(tx, c.id)}) and m.direcao = 'entrada'`
        if (!q) throw new ErroRegra('MENSAGEM_INVALIDA', 'O contato é quem mandou uma mensagem desta conversa.', 'mensagem_id')
        if (semProva(q.extras)) throw new ErroRegra('REMETENTE_NAO_CONFIRMADO', 'Confirme o remetente desta mensagem antes de cadastrá-lo como contato.', 'mensagem_id')
        await tx`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id, confirmado) values (${c.escritorio_id}, ${q.autor_id}, ${c.cliente_id}, true) on conflict (escritorio_id, pessoa_id, cliente_id) do update set arquivado_em = null, confirmado = true`
        await tx`update pessoa set tipo = 'cliente' where id = ${q.autor_id} and tipo in ('terceiro', 'lead')`
        await evento(daConversa(c, 'adicionar_contato', `${q.nome} cadastrado como contato do cliente`, { pessoa_id: q.autor_id, mensagem_id: e.mensagem_id }))
        return { conversa_id: c.id, pessoa_id: String(q.autor_id), cliente_id: c.cliente_id }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.tirar_contato',
      descricao: 'Tira uma pessoa da lista de contatos do cliente desta conversa, ou de outro cliente (`cliente_id`), como o anterior de uma conversa religada. As conversas dela com esse cliente, também as resolvidas, voltam a pedir confirmação, e o que ela mandar não entra mais como sendo dele. Os documentos que já entraram no cliente por ela voltam numa lista, para conferir.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, pessoa_id: Id.optional(), cliente_id: Id.optional() }),
      carregar: umaConversa,
      conferir: (ctx) => void pessoaDe(ctx, 'conversa.tirar_contato'),
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const cliente_id = e.cliente_id ?? c.cliente_id
        if (e.cliente_id) {
          const dec = autorizarFerramenta(ctx, { nome: 'conversa.tirar_contato', modulo: 'crm', nivel: 'executar', setor: 'alvo' }, { setor_id: c.setor_id, cliente_id })
          if (!dec.permitido) throw new ErroPermissao('conversa.tirar_contato', dec.motivo)
        }
        if (!cliente_id) throw new ErroRegra('CLIENTE_A_CONFIRMAR', 'A conversa não está ligada a um cliente.', 'conversa_id')
        const pessoa_id = e.pessoa_id ?? c.pessoa_id
        const [k] = await tx`update contato_cliente set arquivado_em = now() where pessoa_id = ${pessoa_id} and cliente_id = ${cliente_id} and arquivado_em is null returning pessoa_id`
        if (!k) throw new ErroRegra('NAO_E_CONTATO', 'Esta pessoa não é contato deste cliente.', 'pessoa_id')
        const [p] = await tx`update pessoa p set tipo = case when tipo = 'cliente' and not exists (select 1 from contato_cliente o where o.pessoa_id = p.id and o.arquivado_em is null) then 'terceiro' else tipo end where id = ${pessoa_id} returning nome`
        // Também as resolvidas: podem ter mensagem na fila, e reabrem se a pessoa escrever logo.
        const l = await tx`update conversa set cliente_inferido = true where pessoa_id = ${pessoa_id} and cliente_id = ${cliente_id} returning id`
        // O que já entrou por ela não muda sozinho: pode ser mesmo dele. Quem tirou o contato confere.
        const docs = await tx`select x.id from documento x join mensagem m on m.id = x.mensagem_id where x.cliente_id = ${cliente_id} and x.arquivado_em is null and m.autor_id = ${pessoa_id} and m.direcao = 'entrada' order by x.criado_em desc limit 200`
        const conferir = docs.map((x) => String(x.id))
        await evento({ ...daConversa(c, 'tirar_contato', `${p!.nome} deixou de ser contato do cliente${conferir.length ? `. Conferir ${conferir.length} documento(s) que entraram por ela` : ''}`, { pessoa_id, conversas: l.map((x) => x.id), documentos_a_conferir: conferir }), cliente_id })
        return { conversa_id: c.id, pessoa_id, cliente_id, conversas_a_confirmar: l.map((x) => String(x.id)), documentos_a_conferir: conferir }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.registrar_autorizacao',
      descricao: 'Guarda a mensagem em que o cliente autorizou um ato ("pode transmitir") como prova na tarefa.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, mensagem_id: Id, tarefa_id: Id, ato: z.string().trim().min(3).max(200) }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const [m] = await tx`select id, corpo, criado_em, autor_id, extras ? 'remetente_nao_confirmado' as sem_prova from mensagem where id = ${e.mensagem_id} and conversa_id = ${c.id} and direcao = 'entrada'`
        if (!m) throw new ErroRegra('MENSAGEM_INVALIDA', 'A autorização é uma mensagem do cliente nesta conversa.', 'mensagem_id')
        // Nem depois de confirmado: a confirmação diz quem escreveu, na palavra de alguém da equipe. Prova é do provedor.
        if (m.sem_prova) throw new ErroRegra('REMETENTE_NAO_CONFIRMADO', 'Este e-mail chegou sem prova de que foi o cliente que mandou. Ele não serve de autorização, nem com o remetente confirmado: peça a resposta por outro meio.', 'mensagem_id')
        if (!c.cliente_id || c.cliente_inferido) throw new ErroRegra('CLIENTE_A_CONFIRMAR', 'Confirme de qual cliente é a conversa antes de registrar a autorização.', 'conversa_id')
        await tarefaDaConversa(tx, ctx, c, e.tarefa_id, false)
        const prova = { mensagem_id: m.id, conversa_id: c.id, ato: e.ato, texto: cortar(String(m.corpo ?? ''), 500), recebida_em: m.criado_em, registrada_por: idDoAtor(ctx.ator), registrada_em: d.agora() }
        await tx`update tarefa set extras = jsonb_set(coalesce(extras, '{}'::jsonb), '{autorizacoes}', coalesce(extras->'autorizacoes', '[]'::jsonb) || ${tx.json([prova] as never)}) where id = ${e.tarefa_id} and not coalesce(extras->'autorizacoes', '[]'::jsonb) @> ${tx.json([{ mensagem_id: m.id, ato: e.ato }] as never)}`
        await evento(daConversa(c, 'registrar_autorizacao', `Autorização do cliente registrada: ${e.ato}`, { mensagem_id: m.id, tarefa_id: e.tarefa_id, ato: e.ato }))
        return { tarefa_id: e.tarefa_id, mensagem_id: m.id, ato: e.ato }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.responder',
      descricao: 'Envia uma mensagem ao cliente pela conversa, identificada com quem fala. Do integrante, vira cartão para uma pessoa aprovar.',
      entrada: z.object({ conversa_id: Id, texto: Texto, documento_ids: z.array(Id).max(5).default([]), responde_a: Id.optional() }),
      carregar: async (tx, e, ctx) => {
        const r = await umaConversa(tx, e, ctx)
        await anexosDe(tx, ctx, e.documento_ids)
        if (ctx.ator.tipo === 'integrante') await exigirRemetente(tx, r.s.id)
        return r
      },
      resumo: async (e, c, tx, { destino, assunto }) => {
        const q = await quemEOque(tx, c, e.documento_ids, e.texto, JSON.parse(destino!))
        const citada = e.responde_a ? await mensagemCitada(tx, c, e.responde_a) : null
        return `Enviar a ${q.para}${assunto ? `, no e-mail “${assunto}”` : ''}${citada ? `, em resposta a “${semDisfarce(citada.corpo)}”` : ''}: “${e.texto}”${q.anexos}`
      },
      congelar: async (e, c, tx, ctx) => {
        const anexos = await anexosNoCartao(tx, c, e.documento_ids)
        await exigirLiberados(tx, c, e.documento_ids)
        return { quem_fala: nomeDeQuemFala(ctx), assunto: await assuntoDaConversa(tx, c), anexos, destino: JSON.stringify(await destinatarioDaConversa(tx, c)) }
      },
      pedido: 'enviar uma mensagem ao cliente',
      quem_aprova: (c) => ({ responsavel_id: c.responsavel_id, setor_id: c.setor_id }),
      executar: async ({ tx, ctx, e, s: c, aprovada_por, congelado, evento }) => {
        aberta(c)
        conferirTexto(e.texto)
        // No app não há número, descadastro nem ritmo a conferir, e a mensagem chega ao ser gravada: sem fila, tudo se confere aqui.
        const canal = peloApp(c) ? null : await canalParaResponder(tx, c)
        const a_mao = ctx.ator.tipo === 'pessoa' && !aprovada_por
        if (!canal && !a_mao) await exigirClienteAtivo(tx, c)
        const natureza = canal ? await conferirEnvio(d, tx, c, canal, { a_mao }) : 'resposta'
        const anexos = await conferirAnexos(tx, c, e.documento_ids)
        await exigirLiberados(tx, c, e.documento_ids)
        const assunto = await assuntoDaConversa(tx, c)
        conferirCongelado(congelado, { assunto, anexos, destino: await destinatarioDaConversa(tx, c) })
        const citada = e.responde_a ? (await mensagemCitada(tx, c, e.responde_a)).id_externo : null
        await interromperFluxo(tx, c.id)
        const { quem, autor } = quemFala(ctx, c.setor_id, congelado?.quem_fala)
        const mensagem_id = await mandar(tx, c, canal, quem, autor, e.texto, { natureza, ...(assunto ? { assunto } : {}), ...(citada ? { responde_a: citada } : {}), ...(aprovada_por ? { aprovada_por } : {}) }, anexos)
        // Responder é atender: conversa sem dono passa a ser de quem respondeu.
        if (ctx.ator.tipo === 'pessoa' && (!c.responsavel_id || c.status === 'nova')) await assumir(tx, c, c.responsavel_id ?? ctx.ator.perfil.usuario_id)
        else if (c.status === 'aguardando_cliente' || c.status === 'aguardando_interno') await tx`update conversa set status = ${c.responsavel_id ? 'em_atendimento' : c.status} where id = ${c.id}`
        if (a_mao) await marcarLida(tx, c.id)
        await tx`update conversa set extras = extras - 'rascunho' where id = ${c.id} and extras ? 'rascunho'`
        await evento({ ...daConversa(c, 'responder', `${nomeDoAtor(ctx.ator)} respondeu ao cliente`, { mensagem_id, anexos: anexos.length, natureza, aprovada_por: aprovada_por?.usuario_id ?? null }), nome: 'mensagem.enviar' })
        return { mensagem_id, conversa_id: c.id, entrega: canal ? 'na_fila' : 'no_app' }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.rascunhar_resposta',
      descricao: 'Deixa um rascunho de resposta na conversa para uma pessoa revisar e enviar.',
      meta: { nivel: 'rascunhar' },
      entrada: z.object({ conversa_id: Id, texto: Texto }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        aberta(c)
        const rascunho = { texto: e.texto, por: { tipo: ctx.ator.tipo, id: idDoAtor(ctx.ator), nome: nomeDoAtor(ctx.ator) }, em: d.agora() }
        await tx`update conversa set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ rascunho } as never)} where id = ${c.id}`
        await evento(daConversa(c, 'rascunhar_resposta', 'Rascunho de resposta guardado'))
        return { conversa_id: c.id, rascunho }
      },
    }),
    ferramentaCrm(d, {
      nome: 'conversa.nota_interna',
      descricao: 'Anota na conversa, só para a equipe. Nunca sai pelo canal. Pode mencionar pessoas.',
      entrada: z.object({ conversa_id: Id, texto: Texto, mencoes: z.array(Id).max(10).default([]) }),
      carregar: umaConversa,
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        const quem = e.mencoes.length ? await tx`select id from usuario where id = any(${e.mencoes}) and situacao = 'ativo' and arquivado_em is null` : []
        const mensagem_id = await gravarMensagem(tx, c.escritorio_id, { conversa_id: c.id, direcao: 'nota_interna', canal: 'sistema', ...autorDaNota(ctx), corpo: e.texto, extras: quem.length ? { mencoes: quem.map((u) => u.id) } : undefined })
        await avisar(tx, c.escritorio_id, quem.map((u) => String(u.id)).filter((id) => id !== idDoAtor(ctx.ator)), { categoria: 'conversa', prioridade: 'normal', titulo: `${nomeDoAtor(ctx.ator)} mencionou você`, corpo: cortar(e.texto, 200), cliente_id: c.cliente_id, setor_id: c.setor_id, acao: { tela: 'crm.conversa', conversa_id: c.id } })
        await evento(daConversa(c, 'nota_interna', 'Nota interna na conversa', { mensagem_id }))
        return { mensagem_id }
      },
    }),
  ]
}

/** Só se cita o que o próprio cliente escreveu, nesta conversa. */
async function mensagemCitada(tx: Tx, c: Conversa, id: string): Promise<{ id_externo: string | null; corpo: string }> {
  const [m] = await tx`select id_externo, coalesce(corpo, '') as corpo from mensagem where id = ${id} and conversa_id = ${c.id} and direcao = 'entrada'`
  if (!m) throw new ErroRegra('MENSAGEM_INVALIDA', 'Só se cita uma mensagem do cliente nesta conversa.', 'responde_a')
  return m as unknown as { id_externo: string | null; corpo: string }
}

const autorDaNota = (ctx: ContextoExec) => ({ autor_tipo: ctx.ator.tipo === 'integrante' ? ('integrante' as const) : ctx.ator.tipo === 'pessoa' ? ('usuario' as const) : ('sistema' as const), autor_id: idDoAtor(ctx.ator) })

async function assumir(tx: Tx, c: Conversa, usuario_id: string) {
  await interromperFluxo(tx, c.id)
  await tx`update conversa set responsavel_id = ${usuario_id}, status = 'em_atendimento', assumida_em = clock_timestamp(), aguardando_ate = null where id = ${c.id}`
}

/** Tarefa que se liga à conversa: existe, quem pede a vê, é do mesmo cliente e, para esperar, ainda está aberta. */
async function tarefaDaConversa(tx: Tx, ctx: ContextoExec, c: Conversa, tarefa_id: string, precisa_aberta: boolean) {
  const [t] = await tx`select setor_id, cliente_id, status from tarefa where id = ${tarefa_id} and arquivado_em is null`
  if (!t || !ve(ctx, { setor_id: t.setor_id, cliente_id: t.cliente_id }) || (t.cliente_id && c.cliente_id && t.cliente_id !== c.cliente_id) || (t.cliente_id && !c.cliente_id)) throw new ErroRegra('TAREFA_INVALIDA', 'A tarefa não existe ou é de outro cliente.', 'tarefa_id')
  if (precisa_aberta && (t.status === 'concluida' || t.status === 'cancelada')) throw new ErroRegra('TAREFA_ENCERRADA', 'Essa tarefa já terminou.', 'tarefa_id')
}

/** Os ids da cadeia, da conversa para as anteriores. */
const cadeiaDe = async (tx: Tx, id: string): Promise<string[]> => (await tx`${comCadeia(tx, tx`${id}`)} select id from cadeia order by n`).map((x) => String(x.id))

async function lerMensagens(tx: Tx, conversas: string[], e: { visao: 'compacta' | 'tela'; cursor?: string; limite?: number }) {
  const limite = e.limite ?? (e.visao === 'tela' ? 50 : 10)
  if (limite === 0) return { linhas: [], proximo_cursor: null }
  const cur = lerCursor(e.cursor)
  const l = await tx`
    select m.id, m.conversa_id, m.criado_em, ${instante(tx, 'm.criado_em')} as marca, m.direcao, m.canal, m.autor_tipo, m.autor_id, m.extras->>'quem_fala' as quem_fala, m.extras->>'tipo' as tipo, ${e.visao === 'tela' ? tx`m.corpo` : tx`left(m.corpo, 500) as corpo`}, left(m.transcricao, ${e.visao === 'tela' ? 20000 : 500}) as transcricao,
      m.status_entrega, m.origem_externa, m.editada_em, m.apagada_no_canal_em ${e.visao === 'tela' ? tx`, m.extras->'midias' as midias, m.extras->'anexos' as anexos, (select jsonb_agg(jsonb_build_object('corpo', v.corpo, 'ate', v.valeu_ate) order by v.id) from mensagem_versao v where v.escritorio_id = m.escritorio_id and v.mensagem_id = m.id) as versoes, m.extras->'editada_no_aparelho' as editada_no_aparelho, m.extras->>'assunto' as assunto, coalesce((m.extras->>'remetente_nao_confirmado')::boolean, false) as remetente_nao_confirmado, m.extras->>'remetente_motivo' as remetente_motivo, coalesce((m.extras->>'conversa_em_duvida')::boolean, false) as conversa_em_duvida, m.extras->>'cliente_anterior_id' as cliente_anterior_id, m.extras->'remetente_confirmado' as remetente_confirmado, (select r.id from mensagem r where r.escritorio_id = m.escritorio_id and r.canal_id = m.canal_id and r.id_externo = m.extras->>'responde_a') as responde_a, m.extras->'aprovada_por' as aprovada_por, en.estado as entrega, en.sair_em, en.erro_codigo, en.erro_mensagem` : tx``}
    from mensagem m ${e.visao === 'tela' ? tx`left join entrega_mensagem en on en.escritorio_id = m.escritorio_id and en.mensagem_id = m.id` : tx``}
    where m.conversa_id = any(${conversas}) ${cur ? tx`and (m.criado_em, m.id) < (${cur.em}::text::timestamptz, ${cur.id})` : tx``}
    order by m.criado_em desc, m.id desc limit ${limite + 1}`
  const ult = l[limite - 1]
  // Da mídia, só o que a tela mostra: a referência do fornecedor (endereço interno, id de download) não sai.
  const linhas = l.slice(0, limite).map(({ marca: _m, ...x }) => (x.midias ? { ...x, midias: (x.midias as Record<string, unknown>[]).map((m) => ({ nome: m.nome ?? null, mime: m.mime, estado: m.estado, documento_id: m.documento_id ?? null })) } : x))
  return { linhas, proximo_cursor: l.length > limite && ult ? cursorDe(String(ult.marca), String(ult.id)) : null }
}
