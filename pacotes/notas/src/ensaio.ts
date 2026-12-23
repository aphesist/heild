import type { Tx } from '@heild/processos'
import { lerDocumento, type Modelo } from './documentos.ts'

/** Uma nota como o portal do órgão a mostra. `valor_centavos` e `situacao` só vêm quando o arquivo é o XML. */
export interface NotaDoPortal {
  chave: string
  valor_centavos: number | null
  cancelada: boolean
}

const RAIZ: [RegExp, string][] = [[/<(?:\w+:)?nfeProc[\s>]/, 'procNFe'], [/<(?:\w+:)?cteProc[\s>]/, 'procCTe'], [/<(?:\w+:)?cteOSProc[\s>]/, 'procCTeOS'], [/<(?:\w+:)?cteSimpProc[\s>]/, 'procCTeSimp'], [/<(?:\w+:)?NFSe[\s>]/, 'NFSE']]
const CHAVES = /(?<![0-9A-Z])(?:[0-9]{6}[0-9A-Z]{12}[0-9]{26}|[0-9]{8}[0-9A-Z]{42})(?![0-9A-Z])/g

/** Lê o que a pessoa baixou do portal: XML de nota, ou qualquer lista (CSV, texto) com as chaves de acesso. */
export function lerDoPortal(arquivos: Iterable<{ nome: string; conteudo: string }>): { notas: Map<string, NotaDoPortal>; ignorados: string[] } {
  const notas = new Map<string, NotaDoPortal>()
  const ignorados: string[] = []
  for (const a of arquivos) {
    if (/\.xml$/i.test(a.nome)) {
      const tipo = RAIZ.find(([r]) => r.test(a.conteudo))?.[1]
      try {
        const n = tipo ? lerDocumento(tipo, a.conteudo) : null
        if (n?.oque !== 'nota') throw new Error('não é nota')
        notas.set(n.chave, { chave: n.chave, valor_centavos: n.valor_centavos, cancelada: n.situacao === 'cancelada' })
      } catch {
        ignorados.push(a.nome)
      }
      continue
    }
    const chaves = a.conteudo.match(CHAVES) ?? []
    if (!chaves.length) ignorados.push(a.nome)
    for (const chave of chaves) if (!notas.has(chave)) notas.set(chave, { chave, valor_centavos: null, cancelada: false })
  }
  return { notas, ignorados }
}

export interface Conferencia {
  competencia: string
  modelos: Modelo[]
  no_portal: number
  aqui: number
  iguais: number
  /** No portal e não aqui: a captura perdeu. */
  faltam_aqui: string[]
  /** Aqui e não no arquivo do portal: ou o arquivo está incompleto, ou a nota não devia estar aqui. */
  sobram_aqui: string[]
  /** Chave de outro mês no arquivo do portal: fora da conta. */
  de_outro_mes: string[]
  valor_diferente: { chave: string; portal_centavos: number; aqui_centavos: number }[]
  situacao_diferente: string[]
  so_resumo: string[]
  confere: boolean
}

/**
 * O critério de pronto da F4: um mês real de um cliente, nota por nota, contra o portal. Só lê o
 * banco e os arquivos; quem fala com o órgão é a captura.
 */
export async function conferirComPortal(tx: Tx, e: { cliente_id: string; competencia: string; modelos: Modelo[] }, portal: Map<string, NotaDoPortal>): Promise<Conferencia> {
  const linhas = await tx`select chave, valor_centavos, situacao, completude, competencia from nota where cliente_id = ${e.cliente_id} and modelo = any(${e.modelos}) and (competencia = ${e.competencia} or chave = any(${[...portal.keys()]}))`
  const aqui = new Map(linhas.map((l) => [l.chave as string, l]))
  const r: Conferencia = { competencia: e.competencia, modelos: e.modelos, no_portal: 0, aqui: 0, iguais: 0, faltam_aqui: [], sobram_aqui: [], de_outro_mes: [], valor_diferente: [], situacao_diferente: [], so_resumo: [], confere: false }
  const aamm = e.competencia.slice(2, 4) + e.competencia.slice(5, 7)
  for (const p of portal.values()) {
    const l = aqui.get(p.chave)
    // O mês está na chave da NF-e e do CT-e. A competência da NFS-e não: só a nossa linha diz.
    if (l ? l.competencia !== e.competencia : p.chave.length === 44 && p.chave.slice(2, 6) !== aamm) {
      r.de_outro_mes.push(p.chave)
      continue
    }
    r.no_portal++
    if (!l) r.faltam_aqui.push(p.chave)
    else if (p.valor_centavos !== null && p.valor_centavos !== Number(l.valor_centavos)) r.valor_diferente.push({ chave: p.chave, portal_centavos: p.valor_centavos, aqui_centavos: Number(l.valor_centavos) })
    else if (p.cancelada && l.situacao !== 'cancelada') r.situacao_diferente.push(p.chave)
    else r.iguais++
  }
  for (const [chave, l] of aqui) {
    if (l.competencia !== e.competencia) continue
    r.aqui++
    if (!portal.has(chave)) r.sobram_aqui.push(chave)
    if (l.completude === 'resumo') r.so_resumo.push(chave)
  }
  r.confere = r.no_portal > 0 && r.iguais === r.no_portal && !r.sobram_aqui.length
  return r
}
