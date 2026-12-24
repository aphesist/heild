import { ErroRegra, type Tx } from '@heild/processos'
import { respondeComDado, semPrefixo, type SaidaAoCliente } from '@heild/integrantes'
import { avisar, type Canal } from './canal.ts'
import { canalDoSetor, contatoDaIdentidade, criarConversa, exigirClienteAtivo, exigirRemetente, falar, lerConversa, responsavelDaCarteira, type Contato, type Conversa } from './conversa.ts'
import { destinatarioDaConversa, DESTINO_MUDOU, mesmoDestinatario } from './destino.ts'
import { PODE_CONFERIR, quemEscreveu } from './entrada.ts'
import { canalParaResponder, conferirEnvio } from './ferramentas/conversas.ts'
import type { DepsCrm } from './nucleo.ts'
import { oQueMudou, pedePessoa, SEM_REGISTRO, type DoRegistro } from './registro.ts'
import { ehResposta, escreveuDepois } from './saida.ts'
import { conferirTexto, semRe } from './texto.ts'

/** Por onde o setor avisa o contato, e a conversa que já está aberta ali. */
export async function abertaDoAviso(tx: Tx, identidade_id: string, setor_id: string): Promise<{ email: boolean; canal: Canal | null; id: string | null; assunto: string | null }> {
  const [i] = await tx`select tipo from identidade where id = ${identidade_id}`
  const email = i!.tipo === 'email'
  const canal = await canalDoSetor(tx, setor_id, email)
  const [ja] = canal ? await tx`select id, assunto from conversa where canal_id = ${canal.id} and identidade_id = ${identidade_id} and setor_id = ${setor_id} and status <> 'resolvida' and arquivado_em is null order by ultima_mensagem_em desc limit 1` : []
  return { email, canal, id: (ja?.id as string | undefined) ?? null, assunto: (ja?.assunto as string | null | undefined) ?? null }
}

/** A conversa em que um aviso do escritório entra: a que já está aberta com o contato no canal do setor, ou uma nova. */
export async function conversaDoAviso(tx: Tx, p: { contato: Contato; setor_id: string; assunto: string }): Promise<{ conversa: Conversa; canal: Canal }> {
  const k = p.contato
  const { email, canal, id } = await abertaDoAviso(tx, k.identidade_id, p.setor_id)
  if (!canal) throw new ErroRegra('SEM_CANAL', email ? 'O setor não tem caixa de e-mail ligada.' : 'O setor não tem número de WhatsApp ligado.')
  const conversa = id
    ? await lerConversa(tx, id)
    : await criarConversa(tx, { canal, setor_id: p.setor_id, identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, cliente_id: k.cliente_id, cliente_inferido: k.cliente_inferido, lead_id: k.lead_id, responsavel_id: await responsavelDaCarteira(tx, k.cliente_id, p.setor_id), status: 'aguardando_cliente', etiquetas: ['triada'], origem: 'regra', assunto: p.assunto })
  return { conversa, canal }
}

const AVISO = 'Aviso do escritório'
/** A conversa em que se fala agora: a mesma, a que nasceu dela por transferência, ou (só o aviso) outra. */
async function ondeFalar(tx: Tx, id: string, aviso: boolean): Promise<{ conversa: Conversa; canal: Canal | null }> {
  let c = await lerConversa(tx, id)
  for (let n = 0; aviso && n < 20 && c.status === 'resolvida' && c.motivo_resolucao === 'transferida'; n++) {
    const [s] = await tx`select id from conversa where conversa_anterior_id = ${c.id} and arquivado_em is null order by criado_em desc limit 1`
    if (!s) break
    c = await lerConversa(tx, String(s.id))
  }
  if (c.status !== 'resolvida') return { conversa: c, canal: c.canal_id ? await canalParaResponder(tx, c) : null }
  if (!aviso || !c.identidade_id) throw new ErroRegra('CONVERSA_RESOLVIDA', 'A conversa já foi encerrada.')
  return conversaDoAviso(tx, { contato: await contatoDaIdentidade(tx, c.identidade_id), setor_id: c.setor_id, assunto: c.extras?.de_integrante ? AVISO : (c.assunto ?? AVISO) })
}

/**
 * O que a triagem e os procedimentos mandam ao cliente passa pelas mesmas regras de quem escreve à
 * mão: remetente confirmado, texto, descadastro, aquecimento, restrição, teto e situação da conversa. Recusado, nada sai, e
 * quem atende fica sabendo.
 */
export const saidaDosIntegrantes = (d: DepsCrm): SaidaAoCliente => async (tx, f) => {
  try {
    const mensagem_id = await tx.savepoint(async (sp) => {
      const t = sp as unknown as Tx
      const { conversa: c, canal } = await ondeFalar(t, f.conversa_id, Boolean(f.aviso))
      await exigirRemetente(t, c.id)
      // Também no chat do app do cliente, que não passa pela fila de saída.
      await exigirClienteAtivo(t, c)
      if (f.cliente_id && (c.cliente_id !== f.cliente_id || c.cliente_inferido)) throw new ErroRegra('CLIENTE_A_CONFIRMAR', 'A conversa não está ligada, com certeza, ao cliente deste aviso.')
      const texto = semPrefixo(f.quem, f.corpo)
      conferirTexto(texto)
      // Com ou sem cartão, o dado do cliente vem de um registro dele, lido de novo aqui e na saída. Sem cartão, a regra é a mesma dos modelos.
      const x = (f.extras ?? {}) as { categoria?: unknown; modo?: unknown; registro?: DoRegistro; motivada_por?: string }
      if (f.autor.tipo === 'integrante' && respondeComDado(x.categoria)) {
        if (!x.registro || Object.values(x.registro.valores).some((v) => !texto.includes(v))) throw new ErroRegra('DADO_MUDOU', SEM_REGISTRO)
        const mudou = await oQueMudou(t, { categoria: x.categoria, registro: x.registro, cliente_id: c.cliente_id })
        if (mudou) throw new ErroRegra('DADO_MUDOU', mudou)
        const p = x.modo === 'cartao' ? null : await pedePessoa(t, { registro: x.registro, corpo: texto, documento_ids: [], pessoa_id: c.pessoa_id, cliente_id: c.cliente_id })
        if (p) throw new ErroRegra(p.codigo, p.mensagem)
      }
      // Sem fila de saída (chat do app), a conferência da saída é agora. Na fila, ela vira cartão.
      if (!canal && x.modo === 'automatico' && ehResposta(x.categoria) && (await escreveuDepois(t, { motivo: x.motivada_por ?? null, criado_em: new Date(), identidade_id: c.identidade_id, conversa_id: c.id })))
        throw new ErroRegra('CLIENTE_ESCREVEU_DE_NOVO', 'O cliente escreveu de novo antes de a resposta automática sair. Ela não saiu: uma pessoa responde.')
      // O que um cartão aprovou vai para quem ele mostrou, com o assunto que ele mostrou.
      const vai = canal && f.para !== undefined ? await destinatarioDaConversa(t, c) : null
      if (vai && (!f.para || !mesmoDestinatario(f.para, vai) || semRe(f.para.assunto) !== semRe(vai.assunto))) throw new ErroRegra('DESTINO_MUDOU', DESTINO_MUDOU)
      const natureza = canal ? await conferirEnvio(d, t, c, canal, { categoria: f.extras?.categoria }) : 'resposta'
      return falar(t, c, canal, canal && f.quem.tipo === 'sistema' ? { tipo: 'sistema', escritorio: canal.nome } : f.quem, f.autor, texto, { ...f.extras, ...(vai?.assunto ? { assunto: vai.assunto } : {}), natureza })
    })
    return { enviada: true, mensagem_id: String(mensagem_id) }
  } catch (e) {
    if (!(e instanceof ErroRegra)) throw e
    const [c] = await tx`select setor_id, cliente_id, responsavel_id from conversa where id = ${f.conversa_id}`
    if (c) await avisar(tx, f.escritorio_id, await quemEscreveu(tx, { ...c, execucao_id: f.extras?.execucao_id, aprovada_por: (f.extras?.aprovada_por as { usuario_id?: string } | undefined)?.usuario_id }), { categoria: 'conversa', prioridade: 'normal', titulo: 'O integrante não pôde escrever ao cliente', corpo: `${e.message}${f.extras?.conferencia ? PODE_CONFERIR : ''}`, cliente_id: c.cliente_id as string | null, setor_id: String(c.setor_id), acao: { tela: 'crm.conversa', conversa_id: f.conversa_id } })
    return { enviada: false, motivo: e.message }
  }
}
