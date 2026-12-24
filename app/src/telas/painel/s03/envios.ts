import { destinoDo, valorDaTela, type PedidoDestino } from '@/ambiente/envios'
import { registrarEnvio, registrarLeitor, type DadosAcao, type Envio } from '@/ambiente/envios-registro'
import { brl, COMPETENCIA, consultoriaS03, ddmm, fiscalS03, perfilS03, type GuiaS03, type PerguntaS03 } from '@/dados/painel-s03'
import { banco } from '@/nucleo/banco'
import { clienteParaTela } from '@/nucleo/mapeadores'
import type { SetorIntegrante } from '@/theme/tipos'
import type { useLoja } from '@/ambiente/loja'
import type { PayloadS03 } from './cartoes'
import { chaveConsultoria, chaveFiscal, consultoriaVazio, fiscalVazio, gravarEstado, type EstadoConsultoria, type EstadoFiscal } from './estado'

type Loja = ReturnType<typeof useLoja>

/** O que cada cartão do Fiscal, do Contábil e da Consultoria manda ao cliente (o cartão mostra; aprovar envia). */

registrarLeitor('s03-', (id) => {
  const p = valorDaTela<PayloadS03>(`s03:cartao:${id}`)
  return p && { acao: p.acao, dados: { ...p.dados, clienteId: p.clienteId, cliente: p.cliente, setor: p.setor } }
})

const pdf = (nome: string) => ({ nome, tipo: 'pdf' })
const para = (d: DadosAcao, setor: SetorIntegrante, resto: Partial<PedidoDestino> = {}) => destinoDo({ clienteId: d.clienteId, cliente: d.cliente, setor, ...resto })
/** "Oi, Rita! …" (sem contato na ficha, "Oi! …"). */
const oi = (nome: string, texto: string) => `Oi${nome ? `, ${nome}` : ''}! ${texto}`

const textoGuias = (nome: string, n: number, competencia: string, lista: string) => oi(nome, `${n === 1 ? 'Segue a guia' : `Seguem as ${n} guias`} de ${competencia}: ${lista}. Qualquer dúvida, é só chamar. Quando pagar, toque em “Recebi e paguei” no app.`)

registrarEnvio('fiscal.guia.enviar', (d) => {
  const nomes = (d.nomes as string[]) ?? []
  const p = para(d, 'fiscal')
  return { ...p, texto: textoGuias(p.nome, nomes.length, d.competencia, d.lista), anexos: nomes.map(pdf) }
})

registrarEnvio('fiscal.guia.cobrar', (d) => {
  const p = para(d, 'fiscal')
  return { ...p, texto: oi(p.nome, `A guia de ${d.tributo} de ${brl(d.valor)} ${d.vencida ? 'venceu' : 'vence'} em ${ddmm(d.vencimento)}. Se já pagou, me manda o comprovante por aqui.`) }
})

registrarEnvio('fiscal.resumo.enviar', (d) => ({ ...para(d, 'fiscal'), texto: String(d.texto) }))
registrarEnvio('contabil.perguntar', (d) => ({ ...para(d, 'contabil'), texto: String(d.texto) }))
registrarEnvio('contabil.cobrar', (d) => ({ ...para(d, 'contabil'), texto: String(d.texto) }))

const relatorio = (d: DadosAcao): Envio => {
  const p = para(d, 'contabil')
  return { ...p, texto: oi(p.nome, `Segue ${d.nome}${d.assinado ? ', assinado pelo contador responsável' : ''}. Também está no app, em Documentos.`), anexos: [pdf(`${d.nome}.pdf`)] }
}
registrarEnvio('contabil.relatorio.enviar', relatorio)
registrarEnvio('contabil.declaracao.enviar', relatorio)

const textoParecer = (nome: string, titulo: string) => oi(nome, `Sobre a sua pergunta (“${titulo}”), segue o parecer revisado pelo contador, com as normas citadas e a data da base legal. Também está no app, em Documentos.`)
registrarEnvio('consultoria.parecer.enviar', (d) => {
  const p = para(d, 'consultor')
  return { ...p, texto: textoParecer(p.nome, d.titulo), anexos: [pdf(`Parecer · ${d.titulo}.pdf`)] }
})

registrarEnvio('consultoria.estudo.enviar', (d) => {
  const p = para(d, 'consultor')
  return { ...p, texto: oi(p.nome, `Preparamos “${d.titulo}” com os números da empresa. Segue aqui e também está no app; podemos marcar uma conversa para explicar.`), anexos: [pdf(`${d.titulo}.pdf`)] }
})

/* ---------- As ações da aba que mandam a cliente ---------- */

const clientePorNome = (nome: string) => {
  const c = banco.ler('cliente').find((x) => x.nome === nome)
  return c && clienteParaTela(c)
}

/** Guias do mês com valor que ainda não foram ao cliente. */
export function guiasAEnviar(nome: string): GuiaS03[] {
  const c = clientePorNome(nome)
  if (!c) return []
  const e = { ...fiscalVazio(), ...valorDaTela<EstadoFiscal>(chaveFiscal(c.id)) }
  return [...fiscalS03(perfilS03(c)).guias, ...e.guiasNovas].map((g) => ({ ...g, ...e.guias[g.id] })).filter((g) => g.valor > 0 && !g.enviada && !g.paga)
}

/** O parecer revisado que ainda não saiu. */
export function parecerAEnviar(nome: string): PerguntaS03 | undefined {
  const c = clientePorNome(nome)
  if (!c) return undefined
  const e = { ...consultoriaVazio(), ...valorDaTela<EstadoConsultoria>(chaveConsultoria(c.id)) }
  return [...consultoriaS03(perfilS03(c)).perguntas, ...e.novas].map((q) => ({ ...q, ...e.perguntas[q.id] })).find((q) => q.status === 'revisada')
}

export const ACAO_GUIAS = 'Enviar guias ao cliente'
export const ACAO_PARECER = 'Revisar e enviar parecer'

registrarEnvio('acao.aba', (d) => {
  const clientes = (d.clientes as string[]) ?? []
  if (d.rotulo === ACAO_GUIAS)
    return clientes.map((cliente) => {
      const p = destinoDo({ cliente, setor: 'fiscal' })
      const guias = guiasAEnviar(cliente)
      return { ...p, falta: p.falta ?? (guias.length ? undefined : `guia de ${COMPETENCIA} para enviar`), texto: guias.length ? textoGuias(p.nome, guias.length, COMPETENCIA, guias.map((g) => `${g.tributo} ${brl(g.valor)}`).join(', ')) : '', anexos: guias.map((g) => pdf(`${g.tributo} ${g.competencia.replace('/', '-')}.pdf`)) }
    })
  if (d.rotulo === ACAO_PARECER)
    return clientes.map((cliente) => {
      const p = destinoDo({ cliente, setor: 'consultor' })
      const q = parecerAEnviar(cliente)
      return { ...p, falta: p.falta ?? (q ? undefined : 'revisar um parecer'), texto: q ? textoParecer(p.nome, q.pergunta) : '', anexos: q ? [pdf(`Parecer · ${q.pergunta}.pdf`)] : [] }
    })
  return []
})

/** Depois de enviar pela ação da aba: as guias e o parecer ficam como enviados, igual ao cartão de cada um. */
export function marcarEnviados(loja: Loja, rotulo: string, nomes: string[]) {
  for (const nome of nomes) {
    const c = clientePorNome(nome)
    if (!c) continue
    if (rotulo === ACAO_GUIAS && !destinoDo({ cliente: nome, setor: 'fiscal' }).falta) {
      const ids = guiasAEnviar(nome).map((g) => g.id)
      gravarEstado(loja, chaveFiscal(c.id), fiscalVazio, (x) => ({ ...x, guias: { ...x.guias, ...Object.fromEntries(ids.map((g) => [g, { ...x.guias[g], enviada: true }])) } }))
    }
    const q = rotulo === ACAO_PARECER && !destinoDo({ cliente: nome, setor: 'consultor' }).falta ? parecerAEnviar(nome) : undefined
    if (q) gravarEstado(loja, chaveConsultoria(c.id), consultoriaVazio, (x) => ({ ...x, perguntas: { ...x.perguntas, [q.id]: { ...x.perguntas[q.id], status: 'enviada' as const } } }))
  }
}
