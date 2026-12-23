import { ErroRegra, type ContextoExec, type PortaEventos, type Tx } from '@heild/processos'
import { arredondar, deReais, dia, paraReais, type Centavos } from './dinheiro.ts'
import { novoId } from './banco-pedido.ts'
import { contaDoProvedor, diaNoProvedor, normalizarDocumento, SETOR, sugerir, type BaseConciliacao, type LancamentoExtrato } from './regras.ts'
import { inserir, type L } from './sql.ts'

/**
 * O valor do OFX em centavos. O separador decimal é o último entre vírgula e ponto (`1.234,56` e
 * `1,234.56` são o mesmo valor). O que tem duas leituras (`1.234`) devolve nulo: quem adivinha erra por mil.
 */
export function lerValor(texto: string): Centavos | null {
  const m = /^([+-]?)(\d[\d.,]*)$/.exec(texto.trim())
  if (!m) return null
  const t = m[2]!
  const i = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'))
  const milhar = (x: string, s: string) => x.split(s).every((g, k) => (k ? /^\d{3}$/ : /^\d{1,3}$/).test(g))
  let inteiro = t
  let decimal = ''
  if (i >= 0) {
    const sep = t[i]!
    const outro = sep === ',' ? '.' : ','
    const antes = t.slice(0, i)
    if (antes.includes(sep)) {
      // O mesmo sinal mais de uma vez só pode ser milhar.
      if (t.includes(outro) || !milhar(t, sep)) return null
      inteiro = t.replaceAll(sep, '')
    } else {
      decimal = t.slice(i + 1)
      if (!/^\d{1,2}0*$/.test(decimal) || decimal.length === 3 || (antes.includes(outro) && !milhar(antes, outro))) return null
      inteiro = antes.replaceAll(outro, '')
    }
  }
  const v = Number(inteiro) * 100 + Number(decimal.slice(0, 2).padEnd(2, '0'))
  return Number.isSafeInteger(v) ? arredondar(m[1] === '-' ? -v : v) : null
}
const dataReal = (d: string) => {
  const x = new Date(`${d}T12:00:00Z`)
  return !Number.isNaN(x.getTime()) && x.toISOString().slice(0, 10) === d
}

/** Lê um OFX (1.x em SGML ou 2.x em XML): só data, valor, id e descrição de cada movimento. */
export function lerOfx(texto: string): { id_externo: string; data: string; valor: Centavos; descricao: string }[] {
  const blocos = texto.split(/<STMTTRN>/i).slice(1)
  const campo = (b: string, n: string) => new RegExp(`<${n}>([^<\\r\\n]*)`, 'i').exec(b)?.[1]?.trim() ?? ''
  const limpo = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
  return blocos.map((b, i) => {
    const d = /^(\d{4})(\d{2})(\d{2})/.exec(campo(b, 'DTPOSTED'))
    const bruto = campo(b, 'TRNAMT')
    const valor = lerValor(bruto)
    const id = campo(b, 'FITID')
    const data = d ? `${d[1]}-${d[2]}-${d[3]}` : ''
    if (!d || !bruto || !id) throw new ErroRegra('ENTRADA_INVALIDA', `O movimento ${i + 1} do OFX está sem data, valor ou identificador.`, 'ofx')
    if (!dataReal(data)) throw new ErroRegra('ENTRADA_INVALIDA', `O movimento ${i + 1} do OFX tem uma data que não existe (${data}).`, 'ofx')
    if (valor === null) throw new ErroRegra('ENTRADA_INVALIDA', `O movimento ${i + 1} do OFX tem um valor que não dá para ler com certeza (${bruto.slice(0, 30)}): exporte de novo com duas casas decimais.`, 'ofx')
    return { id_externo: id.slice(0, 200), data, valor, descricao: limpo(campo(b, 'MEMO') || campo(b, 'NAME') || 'Sem descrição').slice(0, 300) }
  })
}

/** Traz o extrato, sem repetir, e sugere o par de cada movimento. Só o id do provedor e a regra aprovada conciliam sozinhos. */
export async function importarExtrato(tx: Tx, eventos: PortaEventos, ctx: ContextoExec, e: { conta_id: string; ofx: string }) {
  const esc = ctx.escritorio_id
  const [conta] = await tx`select id, nome from conta_bancaria where id = ${e.conta_id} and titular_tipo = 'escritorio' and arquivado_em is null for update`
  if (!conta) throw new ErroRegra('NAO_ENCONTRADO', `Não encontrei a conta ${e.conta_id}.`, 'conta_id')
  const todos = lerOfx(e.ofx).filter((l) => l.valor !== 0)
  if (!todos.length) throw new ErroRegra('ENTRADA_INVALIDA', 'O arquivo não tem movimento.', 'ofx')
  if (todos.length > 5000) throw new ErroRegra('ENTRADA_INVALIDA', 'O arquivo tem mais de 5.000 movimentos: divida por período.', 'ofx')
  const ja = new Set((await tx`select id_externo from lancamento where conta_id = ${conta.id} and id_externo = any(${todos.map((l) => l.id_externo)})`).map((l) => l.id_externo))
  const fechados = new Set((await tx`select competencia from fechamento_financeiro where situacao = 'fechado'`).map((f) => f.competencia))
  const vistos = new Set<string>()
  const novos = todos.filter((l) => !ja.has(l.id_externo) && !vistos.has(l.id_externo) && vistos.add(l.id_externo))
  const doMesFechado = novos.filter((l) => fechados.has(l.data.slice(0, 7)))
  const entram = novos.filter((l) => !fechados.has(l.data.slice(0, 7)))
  const base = await baseDeConciliacao(tx, entram)
  const linhas: L[] = []
  const usados = new Set<string>()
  const ligar: [string, string][] = []
  const pares: [string, string][] = []
  const regras = new Map<string, number>()
  for (const l of entram) {
    const x: LancamentoExtrato = { id: novoId('lc'), conta_id: conta.id, ...l }
    // Cada cobrança, conta ou par serve a um movimento só.
    const s = sugerir(x, { ...base, recebimentos: base.recebimentos.filter((r) => !usados.has(r.id)), cobrancas: base.cobrancas.filter((c) => !usados.has(c.id)), contas: base.contas.filter((c) => !usados.has(c.id)), soltos: base.soltos.filter((c) => !usados.has(c.id)) })
    if (s.vinculo?.id && s.situacao === 'sugerido' && !s.recebimento_id) usados.add(s.vinculo.id)
    if (s.recebimento_id) usados.add(s.recebimento_id)
    if (s.recebimento_id && s.situacao === 'conciliado') ligar.push([s.recebimento_id, x.id])
    if (s.vinculo?.tipo === 'transferencia') pares.push([s.vinculo.id!, x.id])
    if (s.regra_id && s.situacao === 'conciliado') regras.set(s.regra_id, (regras.get(s.regra_id) ?? 0) + 1)
    linhas.push({ id: x.id, titular_tipo: 'escritorio', conta_id: conta.id, data: l.data, valor: paraReais(l.valor), descricao_extrato: l.descricao, origem: 'ofx', id_externo: l.id_externo, situacao: s.situacao, vinculo: s.vinculo, categoria: s.categoria ?? null, centro_custo_id: s.centro_custo_id ?? null, sugestao: s.sugestao ?? null, confianca: s.confianca ?? null, regra_id: s.regra_id ?? null, divergencia: s.divergencia ?? null, extras: s.recebimento_id ? { recebimento_id: s.recebimento_id } : null })
  }
  await inserir(tx, esc, 'lancamento', linhas)
  for (const [r, l] of ligar) await tx`update recebimento set lancamento_id = ${l} where id = ${r}`
  for (const [par, l] of pares) await tx`update lancamento set situacao = 'sugerido', vinculo = ${tx.json({ tipo: 'transferencia', id: l })}, sugestao = 'Transferência entre contas', confianca = 'alta', divergencia = null where id = ${par} and situacao = 'nao_conciliado'`
  for (const [r, n] of regras) await tx`update regra_categorizacao set vezes = vezes + ${n} where id = ${r}`
  const conta_por = (s: string) => linhas.filter((l) => l.situacao === s).length
  const dados = { importados: linhas.length, repetidos: todos.length - novos.length, em_mes_fechado: doMesFechado.length, conciliados: conta_por('conciliado'), sugeridos: conta_por('sugerido'), sem_par: conta_por('nao_conciliado') }
  await eventos.gravar(tx, ctx, { nome: 'extrato.importar', ferramenta: 'conciliacao.confirmar', nivel: 'executar', resultado: 'ok', setor: SETOR, resultado_ref: conta.id, texto: `Extrato de ${conta.nome}: ${dados.importados} movimentos novos, ${dados.conciliados} conciliados e ${dados.sugeridos} com sugestão`, argumentos_resumo: dados })
  return dados
}

async function baseDeConciliacao(tx: Tx, ls: { data: string; id_externo: string }[]): Promise<BaseConciliacao> {
  if (!ls.length) return { recebimentos: [], cobrancas: [], contas: [], soltos: [], regras: [] }
  const datas = ls.map((l) => l.data).sort()
  const [de, ate] = [datas[0]!, datas.at(-1)!]
  const [recebimentos, cobrancas, contas, soltos, regras] = await Promise.all([
    tx`select r.id, r.entrou_por, r.conexao_id, x.provedor, x.conta_bancaria_id, r.id_fonte, r.e2e_id, r.cobranca_id, r.valor, r.tarifa, r.pago_em, r.extras, coalesce(k.nome, r.pagador) as nome, coalesce(k.documento, r.pagador_documento) as documento
       from recebimento r left join cobranca c on c.escritorio_id = r.escritorio_id and c.id = r.cobranca_id left join cliente k on k.escritorio_id = c.escritorio_id and k.id = coalesce(c.cliente_id, r.cliente_id) left join conexao_cobranca x on x.escritorio_id = r.escritorio_id and x.id = r.conexao_id
       where r.lancamento_id is null and r.parte_de is null and r.talvez_igual_a is null and r.arquivado_em is null and r.situacao in ('confirmado','nao_localizado') and (r.pago_em between ${de}::date - 10 and ${ate}::date + 2 or r.extras->>'pago_no_provedor' between (${de}::date - 10)::text and (${ate}::date + 2)::text) order by r.pago_em, r.id limit 5000`,
    tx`select c.id, k.nome, k.documento, c.valor, c.valor_pago, coalesce(p.valor - p.valor_pago, c.valor - c.valor_pago) as falta, coalesce(p.vencimento, c.vencimento) as vencimento from cobranca c join cliente k on k.escritorio_id = c.escritorio_id and k.id = c.cliente_id
       left join lateral (select valor, valor_pago, vencimento from parcela p where p.escritorio_id = c.escritorio_id and p.cobranca_id = c.id and p.situacao = 'aberta' order by numero limit 1) p on true
       where c.situacao in ('emitida','paga_parcial','em_acordo') and c.sucessora_id is null order by c.vencimento limit 5000`,
    tx`select id, fornecedor, codigo_barras, valor, vencimento, categoria, situacao from conta_pagar where titular_tipo = 'escritorio' and situacao in ('capturada','classificada','aguardando_aprovacao','aprovada','agendada') and vencimento between ${de}::date - 60 and ${ate}::date + 60 limit 5000`,
    tx`select id, conta_id, data, valor, descricao_extrato from lancamento where titular_tipo = 'escritorio' and situacao = 'nao_conciliado' and data between ${de}::date - 2 and ${ate}::date + 2 limit 5000`,
    tx`select id, padrao, categoria, centro_custo_id from regra_categorizacao where situacao = 'ativa' and arquivado_em is null order by id limit 1000`,
  ])
  return {
    recebimentos: recebimentos.map((r) => ({ id: r.id, ids: [r.id_fonte, r.e2e_id].filter((x): x is string => !!x), provedor: (r.conexao_id && r.entrou_por !== 'fora') || r.entrou_por === 'provedor' ? { avisado: !!r.conexao_id, nome: r.provedor ?? null, conta_id: contaDoProvedor(r as never) } : null, cobranca_id: r.cobranca_id, cliente_nome: r.nome ?? '', documento: normalizarDocumento(r.documento), bruto: deReais(r.valor), liquido: deReais(r.valor) - deReais(r.tarifa), pago_em: diaNoProvedor(r) })),
    cobrancas: cobrancas.map((c) => ({ id: c.id, cliente_nome: c.nome, documento: normalizarDocumento(c.documento), valor: deReais(c.falta), vencimento: dia(c.vencimento) })),
    contas: contas.map((c) => ({ id: c.id, fornecedor: c.fornecedor, codigo_barras: c.codigo_barras, valor: deReais(c.valor), vencimento: dia(c.vencimento), categoria: c.categoria, aprovada: c.situacao === 'aprovada' || c.situacao === 'agendada' })),
    soltos: soltos.map((l) => ({ id: l.id, conta_id: l.conta_id, data: dia(l.data), valor: deReais(l.valor), descricao: l.descricao_extrato })),
    regras: regras as never,
  }
}
