import { avisar } from '@heild/cofre'
import { raizDoCnpj } from '@heild/dominio'
import type { Tx } from '@heild/processos'
import { ctxSistema, mais, mesDe, type Dependencias, type Linha } from './base.ts'
import { ErroConector, RESPOSTAS_DE_NEGOCIO, type Capacidade, type Cliente, type DefinicaoConector } from './contrato.ts'

/**
 * Ritmo por janela deslizante: conta as chamadas dentro da janela, na mesma linha travada, então dois
 * workers nunca passam juntos do limite. Estourou, diz quando a chamada mais antiga sai da janela.
 */
export async function consumirRitmo(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Capacidade, conexao: Linha, cliente: Cliente | null) {
  const agora = d.agora()
  for (const r of cap.ritmo ?? []) {
    const daFonte = r.escopo === 'fonte'
    const alvo = daFonte || r.escopo === 'escritorio' ? '' : r.escopo === 'conexao' || !cliente ? conexao.id : (raizDoCnpj(cliente.documento) ?? cliente.documento)
    const chave = [def.id, cap.nome, r.escopo, alvo, r.janela_segundos].join('|')
    const tabela = daFonte ? tx`conector_ritmo_global` : tx`conexao_ritmo`
    if (daFonte) await tx`insert into conector_ritmo_global (chave) values (${chave}) on conflict do nothing`
    else await tx`insert into conexao_ritmo (escritorio_id, chave) values (${conexao.escritorio_id}, ${chave}) on conflict do nothing`
    const [l] = await tx`select instantes from ${tabela} where chave = ${chave} for update`
    const corte = mais(agora, -r.janela_segundos)
    const dentro = (l!.instantes as Date[]).filter((i) => new Date(i) > corte)
    if (dentro.length >= r.maximo) throw new ErroConector('LIMITE_EXTERNO', `${def.nome} aceita ${r.maximo} chamada${r.maximo > 1 ? 's' : ''} a cada ${tempo(r.janela_segundos)}. Tente depois.`, { tentar_de_novo_em: mais(new Date(dentro[dentro.length - r.maximo]!), r.janela_segundos), codigo_externo: 'RITMO' })
    await tx`update ${tabela} set instantes = ${tx.array([...dentro, agora].map((i) => new Date(i).toISOString()), 1185)} where chave = ${chave}`
  }
}

const tempo = (s: number) => (s % 3600 === 0 ? (s === 3600 ? 'hora' : `${s / 3600} horas`) : s % 60 === 0 ? (s === 60 ? 'minuto' : `${s / 60} minutos`) : `${s} segundos`)
const reais = (centavos: number) => (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/**
 * Reserva o custo ANTES da chamada: a soma do mês nunca passa do teto por corrida. Job e integrante
 * param em 100%; pessoa passa com motivo (08, 2.3). A 80% e a 100%, um aviso por mês.
 */
export async function reservarCusto(d: Dependencias, tx: Tx, def: DefinicaoConector, cap: Capacidade, conexao: Linha, cliente_id: string | null, autorizado: boolean): Promise<number> {
  if (!cap.custo) return 0
  const custo = cap.custo.centavos
  const mes = mesDe(d.agora())
  await tx`insert into conector_teto (escritorio_id) values (${conexao.escritorio_id}) on conflict do nothing`
  const [t] = await tx`select teto_centavos, avisos from conector_teto for update`
  const [g] = await tx`select coalesce(sum(centavos), 0) as escritorio, coalesce(sum(centavos) filter (where conector_id = ${def.id} and conexao_id is not distinct from ${conexao.id}), 0) as conexao from conexao_consumo where mes = ${mes}`
  const avisos = new Set((t!.avisos as string[]).filter((a) => a.startsWith(mes)))
  const antes = avisos.size
  let estourou = false
  for (const x of [
    { chave: (conexao.id ?? def.id) as string, nome: def.nome, gasto: Number(g!.conexao), teto: conexao.teto_centavos as number | null },
    { chave: 'escritorio', nome: 'Todos os conectores', gasto: Number(g!.escritorio), teto: t!.teto_centavos as number | null },
  ]) {
    if (x.teto === null) continue
    const depois = x.gasto + custo
    if (depois > x.teto) estourou = true
    const nivel = depois > x.teto ? 100 : depois >= x.teto * 0.8 ? 80 : 0
    if (!nivel || avisos.has(`${mes}:${x.chave}:${nivel}`)) continue
    avisos.add(`${mes}:${x.chave}:${nivel}`)
    const titulo = nivel === 100 ? `${x.nome}: teto do mês atingido` : `${x.nome}: 80% do teto do mês`
    await avisar(tx, { chave: `teto:${mes}:${x.chave}:${nivel}`, prioridade: nivel === 100 ? 'alta' : 'normal', categoria: 'conectores', cliente_id: null, setor_id: null, titulo, corpo: `Gasto de ${reais(x.gasto)} para um teto de ${reais(x.teto)}. ${nivel === 100 ? 'As chamadas automáticas pararam; uma pessoa ainda pode autorizar uma a uma.' : 'As chamadas automáticas param em 100%.'}` })
    await d.eventos.gravar(tx, ctxSistema(conexao.escritorio_id, 'Conectores'), { nome: 'conector.custo.teto', ferramenta: 'conector.custo.teto', nivel: 'executar', resultado: 'ok', texto: titulo, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, nivel, gasto_centavos: x.gasto, teto_centavos: x.teto, escopo: x.chave === 'escritorio' ? 'escritorio' : 'conexao' } })
  }
  if (avisos.size !== antes || (t!.avisos as string[]).length !== avisos.size) await tx`update conector_teto set avisos = ${[...avisos]}`
  if (estourou && !autorizado) throw new ErroConector('TETO_CUSTO', `${def.nome} chegou ao teto de gasto do mês. Uma pessoa pode autorizar esta chamada ou subir o teto.`)
  await somar(tx, def, conexao, mes, cliente_id, 1, custo)
  return custo
}

const somar = (tx: Tx, def: DefinicaoConector, conexao: Linha, mes: string, cliente_id: string | null, chamadas: number, centavos: number) => tx`
  insert into conexao_consumo (escritorio_id, mes, conector_id, conexao_id, cliente_id, chamadas, centavos) values (${conexao.escritorio_id}, ${mes}, ${def.id}, ${conexao.id}, ${cliente_id ?? ''}, ${chamadas}, ${centavos})
  on conflict (escritorio_id, mes, conector_id, coalesce(conexao_id, ''), cliente_id) do update set chamadas = conexao_consumo.chamadas + excluded.chamadas, centavos = conexao_consumo.centavos + excluded.centavos`

/** O fornecedor só cobra o que respondeu: queda, credencial e limite devolvem a reserva. */
export const cobrado = (e: ErroConector) => e.codigo === 'ESQUEMA_EXTERNO' || e.codigo === 'RECUSADO' || e.codigo === 'CAPTCHA' || RESPOSTAS_DE_NEGOCIO.has(e.codigo)

export const devolverCusto = (d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha, cliente_id: string | null, centavos: number) => (centavos > 0 ? somar(tx, def, conexao, mesDe(d.agora()), cliente_id, -1, -centavos) : Promise.resolve())
