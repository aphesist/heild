import { destinoDo, primeiroNome, type PedidoDestino } from '@/ambiente/envios'
import type { Envio } from '@/ambiente/envios-registro'
import type { BpoConta, BpoConvidado, BpoItemFila, BpoLote } from '@/nucleo/modelo/entidades'
import { brl } from './comum'
import { contasDoLote, quemEscalona } from './regras-s08c'
import { dataCurta, type ContratanteVista, type EmpresaVista } from './dados'

/**
 * As mensagens que a equipe do BPO manda direto, sem cartão. Uma função por
 * destinatário: o cliente (empresa do BPO), com a conversa dele no CRM, e o
 * convidado do contratante, que recebe por e-mail o link do portal.
 */

export function aoCliente(clienteId: string, texto: (nome: string) => string, resto: Partial<PedidoDestino & Pick<Envio, 'anexos' | 'por'>> = {}): Envio {
  const { anexos, por, ...destino } = resto
  const p = destinoDo({ clienteId, setor: 'bpo_financeiro', ...destino })
  return { ...p, texto: texto(p.nome), anexos, por }
}

/** Quem aprova: uma mensagem para cada pessoa; ninguém marcado na ficha, o contato do assunto. */
export const aosAprovadores = (clienteId: string, pessoas: string[], texto: (nome: string) => string, por?: string): Envio[] => (pessoas.length ? pessoas : [undefined]).map((contato) => aoCliente(clienteId, texto, { contato, por }))

/**
 * O que cada passo do escalonamento manda (1 lembrete, 2 substituto, 3 véspera, 4 vencido).
 * Quem é avisado e quando está na Configuração do BPO da empresa; o passo só avisa quem está aqui.
 */
export function aoEscalonar(e: EmpresaVista, l: BpoLote, passo: number): Envio[] {
  const { aprovador, substituto, socio } = quemEscalona(e, l)
  const lote = `O lote “${l.titulo}”, de ${brl(l.total, true)}`
  const para = (contato: string | undefined, texto: string) => aoCliente(e.clienteId, (n) => `Oi, ${n}! ${texto}`, { contato })
  if (passo === 1) return [para(aprovador, `Passando para lembrar: ${lote.replace(/^O/, 'o')}, está esperando a sua aprovação no app.`)]
  if (passo === 2)
    return substituto
      ? [
          para(substituto.nome, substituto.pode ? `${lote}, está esperando aprovação no app. ${aprovador ?? 'Quem aprova'} ainda não respondeu, e você também pode aprovar.` : `${lote}, está esperando a aprovação de ${aprovador ?? 'quem aprova'} no app. É só para você acompanhar.`),
          para(aprovador, `${lote}, ainda espera aprovação no app. Avisamos também ${substituto.nome}.`),
        ]
      : []
  const contas = contasDoLote(e, l).map((c) => `${c.contraparte}, ${brl(c.valor, true)}, vence em ${dataCurta(c.vencimento)}`)
  if (passo === 3) return [para(socio, `${lote}, ainda não foi aprovado e tem conta perto de vencer:\n${contas.join('\n')}\nSem a aprovação no app, nada é pago.`)]
  return [para(socio, `${lote}, venceu sem aprovação e nada foi pago. As contas voltam para um lote novo:\n${contas.join('\n')}`)]
}

/** O sócio da empresa, que aceita termo, alçada e modo de pagamento no app. */
export const socioDa = (e?: Pick<EmpresaVista, 'ficha'>) => (e?.ficha?.contatos.find((c) => /s[óo]ci|titular/i.test(c.papel)) ?? e?.ficha?.contatos[0])?.nome

export const aoConvidado = (c: Pick<ContratanteVista, 'nome'>, g: Pick<BpoConvidado, 'nome' | 'email'>, texto: string, resto: Partial<Envio> = {}): Envio => ({
  para: `${g.nome}, ${c.nome}`,
  canal: 'email',
  endereco: g.email,
  setor: 'bpo_financeiro',
  cliente: c.nome,
  semConversa: true,
  texto,
  ...resto,
})

/** Quem está ativo no portal do contratante (ou só o responsável técnico); sem ninguém, o que falta. */
export function aosConvidados(c: ContratanteVista, texto: (nome: string) => string, { papel, ...resto }: Partial<Envio> & { papel?: BpoConvidado['papel'] } = {}): Envio[] {
  const ativos = c.convidados.filter((g) => g.situacao === 'ativo' && (!papel || g.papel === papel))
  if (ativos.length) return ativos.map((g) => aoConvidado(c, g, texto(primeiroNome(g.nome)), resto))
  const quem = papel === 'responsavel_tecnico' ? 'o responsável técnico' : 'alguém'
  return [{ para: c.nome, canal: 'email', setor: 'bpo_financeiro', cliente: c.nome, semConversa: true, texto: texto(primeiroNome(c.nome)), falta: `convidar ${quem} de ${c.nome} para o portal`, ...resto }]
}

export const textoConvite = (c: Pick<ContratanteVista, 'nome'>, nome: string, papel: string) => `Oi, ${primeiroNome(nome)}! Este é o convite para o portal de ${c.nome}, como ${papel}. Toque no link para criar o acesso.`

/** O pedido entre aspas, sem dobrar as que ele já tem. */
export const citar = (t: string) => `“${t.replace(/^[“"]|[”"]$/g, '')}”`

/** Cobrança de um item parado com o cliente: o pedido e o que falta. */
export const cobrancaDaFila = (f: BpoItemFila) => (nome: string) => `Oi, ${nome}! ${f.faltando.length ? `Para seguir com ${citar(f.texto)}, falta: ${f.faltando.join(', ')}.` : `${citar(f.texto)} está esperando a sua resposta.`} Pode responder por aqui ou pelo app.`

/** O canal em que o item chegou, quando é um dos três que falam com o cliente. */
export const canalDoItem = (f: Pick<BpoItemFila, 'canal'>): Envio['canal'] | undefined => (f.canal === 'whatsapp' || f.canal === 'email' || f.canal === 'app' ? f.canal : undefined)

/** O fechamento de quem tem contador de fora: sai ao cliente, que repassa (a ficha não guarda o contato do contador). */
export const fechamentoAoCliente = (e: Pick<EmpresaVista, 'clienteId' | 'nome'>, competencia: string, por: string): Envio =>
  aoCliente(e.clienteId, (nome) => `Oi, ${nome}! O fechamento de ${competencia} de ${e.nome} está pronto. Encaminhe ao contador da empresa: vai anexo, já classificado.`, { por, anexos: [{ nome: `Fechamento ${competencia.replace('/', '-')}.pdf`, tipo: 'fechamento' }] })

/** O lote que vai ao app para aprovar, conta por conta. */
export const textoLote = (empresa: string, total: number, contas: Pick<BpoConta, 'contraparte' | 'valor' | 'vencimento'>[]) => (nome: string) =>
  `Oi, ${nome}! O lote de pagamentos de ${empresa} está pronto para a sua aprovação no app: ${brl(total, true)}.\n${contas.map((c) => `· ${c.contraparte}: ${brl(c.valor, true)}, vence ${dataCurta(c.vencimento)}`).join('\n')}`
