// O que o escritório da demonstração vende: contabilidade com BPO, só contabilidade ou só BPO. O painel
// Demonstração escolhe, e o Financeiro inteiro troca na origem: um escritório sem contabilidade não tem
// honorário contábil no contrato, na fatura, no app do cliente, no caixa nem no resultado.
import { banco } from '../banco'
import type { NomeTabela, Registro, Tabelas } from '../modelo/entidades'
import { ID_ANDRADE } from './andrade'
import { montador } from './comum'
import { sementeS07Andrade, tabelasS07, type Contratado } from './s07'

export type { Contratado }

export const contratadoDe = (cenario: string | undefined, bpoLigado: boolean): Contratado => (cenario === 'bpo_puro' ? 'so_bpo' : bpoLigado ? 'contabil_bpo' : 'so_contabil')

/** O que o Financeiro aberto mostra agora. */
export const contratadoAtual = (): Contratado => (banco.ler('escritorio')[0]?.configuracao?.contratado as Contratado | undefined) ?? 'contabil_bpo'

/** Os textos do integrante Financeiro que citam números, e como ficam nos outros dois escritórios. */
const TEXTOS: Record<Exclude<Contratado, 'contabil_bpo'>, [string, string][]> = {
  so_contabil: [
    ['142 clientes', '139 clientes'],
    ['142 contratos', '139 contratos'],
    ['"142"', '"139"'],
    ['R$ 203.120', 'R$ 193.900'],
    ['R$ 6.116', 'R$ 4.736'],
    ['Quem tem contabilidade e BPO recebe uma cobrança só, com os serviços em linhas e uma NFS-e por serviço.', 'Cada cliente recebe uma cobrança só, com os serviços em linhas e a NFS-e.'],
  ],
  so_bpo: [
    ['142 clientes', '6 clientes'],
    ['142 contratos', '6 contratos'],
    ['"142"', '"6"'],
    ['R$ 203.120', 'R$ 9.220'],
    [', com 9 extras e 61 décimos terceiros', ', só a mensalidade do BPO'],
    ['Somando 9 extras e reembolsos', 'Procurando extras e reembolsos'],
    ['Conferindo o 13º de 61 contratos', 'Conferindo a faixa de lançamentos de cada um'],
    [' Quem tem contabilidade e BPO recebe uma cobrança só, com os serviços em linhas e uma NFS-e por serviço.', ''],
    ['(R$ 6.116, com 48 notas acima da faixa)', '(R$ 1.380)'],
    ['R$ 6.116', 'R$ 1.380'],
    ['Sobra projetada de R$ 41 mil no fim de novembro', 'Sobra projetada de R$ 3 mil no fim de novembro'],
  ],
}

/** O texto (ou o fluxo inteiro) com os números do escritório aberto. */
export function noContratado<T>(x: T, c = contratadoAtual()): T {
  if (c === 'contabil_bpo') return x
  return JSON.parse(TEXTOS[c].reduce((s, [de, para]) => s.replaceAll(...([de, para].map((t) => (t.startsWith('"') ? t : JSON.stringify(t).slice(1, -1))) as [string, string])), JSON.stringify(x))) as T
}

/** O que é do Financeiro dentro das tabelas que são de todos. */
const DO_FINANCEIRO: { [K in NomeTabela]?: (r: Tabelas[K]) => boolean } = {
  tarefa: (r) => r.id.startsWith('s07-tk-'),
  conta_bancaria: (r) => r.titular_tipo === 'escritorio',
  conta_pagar: (r) => r.titular_tipo === 'escritorio',
  lancamento: (r) => r.titular_tipo === 'escritorio',
  cartao_aprovacao: (r) => !!r.extras?.s07 || r.id === 'fik1' || r.id === 'sim-fin1',
}
type Guardado = Partial<Record<NomeTabela, Registro[]>>
const chave = (c: Contratado) => `demo:financeiro:${c}`
const partes = [...new Set([...tabelasS07, ...(Object.keys(DO_FINANCEIRO) as NomeTabela[])])]

/** Os dados do Financeiro como nascem neste escritório. */
function doZero(c: Contratado): Guardado {
  const { foto, add } = montador(ID_ANDRADE, '2026-11-18T07:00:00.000Z')
  sementeS07Andrade(foto, add, c)
  return foto as unknown as Guardado
}

/**
 * Troca o Financeiro da demonstração para o que o escritório contratou. O que a pessoa fez no
 * escritório anterior fica guardado e volta quando ela voltar para ele.
 */
export function trocarContratado(para: Contratado) {
  const de = contratadoAtual()
  if (banco.estado !== 'pronto' || banco.escritorioId !== ID_ANDRADE || de === para) return
  const escritorio = banco.ler('escritorio')[0]
  if (!escritorio) return
  banco.transacao((tx) => {
    const antes: Guardado = {}
    for (const t of partes) {
      const minhas = (tx.ler(t) as Registro[]).filter((DO_FINANCEIRO[t] as ((r: Registro) => boolean) | undefined) ?? (() => true))
      antes[t] = minhas
      for (const r of minhas) tx.remover(t, r.id)
    }
    const agora = new Date().toISOString()
    const guardado = tx.obter('registro_tela', chave(para))?.valor as Guardado | undefined
    tx.gravar('registro_tela', { id: chave(de), escritorio_id: ID_ANDRADE, criado_em: agora, atualizado_em: agora, valor: antes })
    const depois = guardado ?? doZero(para)
    for (const t of partes) for (const r of depois[t] ?? []) tx.gravar(t, r as never)
    // A conversa do integrante Financeiro cita a fatura da Loja e o lote.
    for (const m of tx.ler('mensagem_integrante').filter((x) => x.id === 'fi1' || x.id === 'fi2')) {
      const original = (m.extras?.no_escritorio_completo as typeof m | undefined) ?? m
      const novo = noContratado(original, para)
      tx.gravar('mensagem_integrante', para === 'contabil_bpo' ? original : { ...novo, extras: { ...novo.extras, no_escritorio_completo: original } })
    }
    tx.gravar('escritorio', { ...escritorio, configuracao: { ...escritorio.configuracao, contratado: para } })
  })
}
