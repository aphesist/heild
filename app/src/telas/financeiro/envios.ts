import { comModelo, destinoDo, type PedidoDestino } from '@/ambiente/envios'
import { registrarEnvio, registrarLeitor, type Envio } from '@/ambiente/envios-registro'
import type { AoCliente } from '@/dados/tipos'
import { banco } from '@/nucleo/banco'
import type { Cobranca, PassoRegua } from '@/nucleo/modelo/financeiro'
import { linhasDoMes } from './cartoes'
import type { AcaoCartao } from './dados'
import { centavos, dataCurta, dataLonga, faltaNaContestacao, rotuloCompetencia, rotuloMeio, somarDias } from './dominio'
import { reguaPadrao } from '@/nucleo/semente/s07'
import { plural } from '@/lib/plural'

/**
 * O que o Financeiro manda ao cliente. A cobrança mostra o que ele paga
 * (boleto ou Pix: valor, vencimento e pagador) e a mensagem que acompanha, com
 * o texto da régua do escritório (Cobrança › Régua).
 */

type Acao<T extends AcaoCartao['tipo']> = Extract<AcaoCartao, { tipo: T }>
const registrar = <T extends AcaoCartao['tipo']>(tipo: T, monta: (a: Acao<T>) => Envio | Envio[]) => registrarEnvio(tipo, (d) => monta(d as Acao<T>))

/** Os dois cartões do chat que pedem o lote de dezembro: o que o Financeiro preparou e o do pedido "cobranças de dezembro". */
export const CARTOES_DO_LOTE = ['fik1', 'sim-fin1']
export const loteDoChat = (): Acao<'lote'> => ({ tipo: 'lote', lote_id: banco.ler('lote_faturamento').find((l) => l.cartao_id === 'fik1')?.id ?? '' })
for (const id of CARTOES_DO_LOTE) registrarLeitor(id, () => ({ acao: 'lote', dados: loteDoChat() }))

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const para = (clienteId: string, resto: Partial<PedidoDestino> = {}) => destinoDo({ clienteId, setor: 'financeiro_escritorio', ...resto })
const passo = (tom: PassoRegua['tom']) => (banco.ler('politica_financeira')[0]?.regua ?? reguaPadrao).find((p) => p.tom === tom) ?? reguaPadrao.find((p) => p.tom === tom)!
const contratoDe = (clienteId: string) => banco.ler('contrato_honorarios').find((c) => c.cliente_id === clienteId)
const cobrancaDe = (id: string) => banco.obter('cobranca', id)

function boleto(clienteId: string, valor: number, vencimento: string, meio: Cobranca['meio'] = contratoDe(clienteId)?.meio_pagamento ?? 'boleto'): NonNullable<AoCliente['cobranca']> {
  const c = banco.obter('cliente', clienteId)
  return { meio: rotuloMeio[meio], valor: brl(valor), vencimento: dataLonga(vencimento), pagador: c?.nome ?? 'cliente fora da lista', documento: c?.documento }
}

/** A cobrança nova: o lembrete da régua com o boleto e o Pix. */
function cobrancaNova(clienteId: string, competencia: string, valor: number, vencimento: string): Envio {
  const p = para(clienteId)
  return { ...p, ...comModelo(passo('lembrete').texto.replaceAll('{{competencia}}', '{{competência}}'), { contato: p.nome, competência: rotuloCompetencia(competencia), vencimento: dataCurta(vencimento) }), cobranca: boleto(clienteId, valor, vencimento) }
}

registrar('lote', (a) => {
  const lote = banco.obter('lote_faturamento', a.lote_id)
  if (!lote) return []
  const fora = new Set(lote.excecoes.map((e) => e.cliente_id))
  const envios = banco
    .ler('contrato_honorarios')
    .filter((c) => c.situacao === 'ativo' && !fora.has(c.cliente_id) && !banco.ler('cobranca').some((x) => x.cliente_id === c.cliente_id && x.competencia === lote.competencia && x.origem === 'lote' && x.situacao !== 'cancelada'))
    .flatMap((c) => {
      const valor = centavos(linhasDoMes(c.cliente_id, lote.competencia).linhas.reduce((s, l) => s + l.valor, 0))
      return valor ? [cobrancaNova(c.cliente_id, lote.competencia, valor, `${lote.competencia}-${String(c.dia_vencimento).padStart(2, '0')}`)] : []
    })
  if (envios[0] && lote.agregado) envios[0] = { ...envios[0], mais: `E mais ${plural(lote.agregado.clientes, 'cliente', 'clientes')} da carteira, ${brl(lote.agregado.valor)}, com a mesma mensagem e a cobrança de cada um.` }
  return envios
})

registrar('emitir_avulsa', (a) => {
  const itens = [...banco.ler('servico_avulso').filter((x) => a.avulsos.includes(x.id)), ...banco.ler('despesa_adiantada').filter((x) => a.despesas.includes(x.id))]
  const p = para(a.cliente_id)
  const valor = centavos(itens.reduce((s, x) => s + x.valor, 0))
  return { ...p, texto: `Oi, ${p.nome}! Segue a cobrança de ${itens.map((x) => x.descricao).join('; ')}, com vencimento em ${dataCurta(a.vencimento)}. Vão o boleto e o Pix.`, cobranca: boleto(a.cliente_id, valor, a.vencimento) }
})

registrar('substituir_cobranca', (a) => {
  const cb = cobrancaDe(a.cobranca_id)
  if (!cb) return []
  const p = para(cb.cliente_id)
  return { ...p, texto: `Oi, ${p.nome}! A fatura de ${rotuloCompetencia(cb.competencia)} foi corrigida e vence em ${dataCurta(a.vencimento)}. Desconsidere a anterior (${cb.numero}); seguem o boleto e o Pix novos.`, cobranca: boleto(cb.cliente_id, a.valor, a.vencimento) }
})

/** As parcelas do acordo, como nascem ao aprovar (a última leva a sobra dos centavos). */
export function parcelasDoAcordo(valor: number, a: Pick<Acao<'acordo'>, 'parcelas' | 'desconto' | 'primeira'>) {
  const total = centavos(valor * (1 - a.desconto / 100))
  const parcela = centavos(total / a.parcelas)
  return Array.from({ length: a.parcelas }, (_, i) => ({ numero: i + 1, vencimento: somarDias(a.primeira, 30 * i), valor: i === a.parcelas - 1 ? centavos(total - parcela * (a.parcelas - 1)) : parcela }))
}

registrar('acordo', (a) => {
  const cb = cobrancaDe(a.cobranca_id)
  if (!cb) return []
  const p = para(cb.cliente_id)
  const parcelas = parcelasDoAcordo(cb.valor, a)
  return {
    ...p,
    texto: `Oi, ${p.nome}! Para a fatura de ${rotuloCompetencia(cb.competencia)} (${brl(cb.valor)}), propomos um acordo em ${plural(a.parcelas, 'parcela', 'parcelas')}${a.desconto ? `, com ${a.desconto}% de desconto` : ''}:\n${parcelas.map((x) => `${x.numero}ª: ${brl(x.valor)}, em ${dataLonga(x.vencimento)}`).join('\n')}\nSe estiver de acordo, responda por aqui.`,
  }
})

/** Contestada, a cobrança para: o cartão já preparado mostra o que espera e não deixa aprovar. */
const parada = <E extends object>(cb: Cobranca, e: E): E => (faltaNaContestacao(cb) === 'resposta' ? { ...e, falta: 'a resposta da gestão à contestação do cliente', ficha: undefined } : e)

registrar('regua_firme', (a) => {
  const cb = cobrancaDe(a.cobranca_id)
  if (!cb) return []
  const texto = comModelo(passo('firme').texto, { contato: para(cb.cliente_id).nome, competencia: rotuloCompetencia(cb.competencia), vencimento: dataCurta(cb.vencimento) }).texto
  const cobranca = boleto(cb.cliente_id, cb.valor, cb.vencimento, cb.meio)
  const whatsapp = para(cb.cliente_id)
  const email = para(cb.cliente_id, { canal: 'email' })
  // WhatsApp e e-mail; quem só tem um dos dois recebe uma vez.
  return [{ ...whatsapp, texto, cobranca }, ...(email.canal === 'email' && whatsapp.canal !== 'email' ? [{ ...email, assunto: `Fatura de ${rotuloCompetencia(cb.competencia)} em aberto`, texto, cobranca }] : [])].map((e) => parada(cb, e))
})

registrar('aviso_formal', (a) => {
  const cb = cobrancaDe(a.cobranca_id)
  if (!cb) return []
  const pausa = passo('pausa').dias
  // Notificação formal vai por e-mail; sem ele, pelo app. Nunca pelo WhatsApp.
  const email = para(cb.cliente_id, { canal: 'email', exato: true })
  const app = para(cb.cliente_id, { canal: 'app', exato: true })
  return parada(cb, {
    ...(email.falta && !app.falta ? app : email),
    assunto: `Notificação formal de débito · fatura ${cb.numero}`,
    texto: `${passo('formal').texto}\n\nFatura ${cb.numero}, de ${rotuloCompetencia(cb.competencia)}: ${brl(cb.valor)}, vencida em ${dataLonga(cb.vencimento)}.\nPrazo para regularizar: 10 dias a contar desta mensagem.\nPausa parcial, se não houver pagamento: a partir de ${dataLonga(somarDias(cb.vencimento, pausa))}.`,
    cobranca: boleto(cb.cliente_id, cb.valor, cb.vencimento, cb.meio),
  })
})

registrar('pausa_parcial', (a) => {
  const cb = cobrancaDe(a.cobranca_id)
  if (!cb) return []
  return parada(cb, { ...para(cb.cliente_id, { canal: 'app' }), texto: `${passo('pausa').texto} A pausa termina sozinha quando o pagamento da fatura de ${rotuloCompetencia(cb.competencia)} for confirmado.` })
})

registrar('aditivo_assinatura', (a) => {
  const c = banco.obter('contrato_honorarios', a.contrato_id)
  if (!c) return []
  const p = para(c.cliente_id)
  return { ...p, texto: `Oi, ${p.nome}! O aditivo do contrato ${c.numero} está pronto para a sua assinatura. ${a.resumo}. É assinatura eletrônica, pelo link do documento.`, anexos: [{ nome: `Aditivo · ${c.numero}.pdf`, tipo: 'para assinar' }] }
})

/** Quantos contratos da carteira, fora dos de exemplo, entram na campanha de reajuste. */
export const REAJUSTE_DA_CARTEIRA = 23

registrar('reajuste', (a) => {
  const jaFoi = new Set(banco.ler('aditivo').filter((d) => d.tipo === 'reajuste' && d.situacao === 'comunicado' && d.vigente_de === a.competencia).map((d) => d.contrato_id))
  const envios = a.contratos
    .filter((x) => !jaFoi.has(x.id))
    .flatMap((x): Envio[] => {
      const c = banco.obter('contrato_honorarios', x.id)
      if (!c) return []
      const antes = banco.ler('item_contrato').filter((i) => i.contrato_id === c.id && !i.vigente_ate).reduce((s, i) => s + i.valor, 0)
      const p = para(c.cliente_id, { canal: /mail/i.test(a.canal) ? 'email' : /app/i.test(a.canal) ? 'app' : 'whatsapp' })
      return [
        {
          ...p,
          assunto: p.canal === 'email' ? `Reajuste dos honorários · ${rotuloCompetencia(a.competencia)}` : undefined,
          ...comModelo(`Oi, {{contato}}! Na data-base do contrato, os honorários são reajustados em {{reajuste}} (referência: ${a.indice}). A partir de ${rotuloCompetencia(a.competencia)}, passam de {{de}} para {{para}} por mês. Qualquer dúvida, responda por aqui.`, { contato: p.nome, reajuste: `${x.percentual.toLocaleString('pt-BR')}%`, de: brl(antes), para: brl(centavos(antes * (1 + x.percentual / 100))) }),
        },
      ]
    })
  if (envios[0]) envios[0].mais = `E mais ${plural(REAJUSTE_DA_CARTEIRA, 'contrato', 'contratos')} da carteira, com a mesma carta e os valores de cada um.`
  return envios
})

registrar('propor_avulso', (a) => {
  const av = banco.obter('servico_avulso', a.avulso_id)
  if (!av) return []
  const p = para(av.cliente_id, { canal: 'app' })
  return { ...p, texto: `Oi, ${p.nome}! Temos uma proposta de serviço: ${av.descricao}, por ${brl(av.valor)}. Com o seu aceite, entra na próxima fatura.` }
})

/* ---------- Envios diretos (sem cartão) ---------- */

export const envioRecibo = (c: Cobranca, valor: number, data: string): Envio => {
  const p = para(c.cliente_id)
  return { ...p, texto: `Oi, ${p.nome}! Recebemos o pagamento de ${brl(valor)} da ${c.numero}, em ${dataCurta(data)}. Segue o recibo.`, anexos: [{ nome: `Recibo ${c.numero}.pdf`, tipo: 'recibo' }] }
}

export const envioNaoLocalizado = (c: Cobranca, valor = c.valor): Envio => {
  const p = para(c.cliente_id)
  return { ...p, texto: `Oi, ${p.nome}! Não localizamos no extrato o pagamento da ${c.numero}, de ${brl(valor)}. Pode mandar o comprovante por aqui?` }
}

export function envioPixAutomatico(clienteId: string, valor: number, dia: number): Envio {
  const p = para(clienteId, { canal: 'app' })
  return { ...p, ...comModelo('Oi, {{contato}}! Que tal pagar os honorários de {{valor}} por Pix Automático, todo dia {{dia}}? A autorização é sua, no aplicativo do seu banco.', { contato: p.nome, valor: brl(valor), dia: String(dia) }) }
}

export const envioContestacao = (c: Cobranca): Envio => {
  const p = para(c.cliente_id)
  return { ...p, texto: `Oi, ${p.nome}! Recebemos a sua contestação da ${c.numero}, de ${brl(c.valor)}. A cobrança fica parada enquanto conferimos, até a nossa resposta.` }
}
