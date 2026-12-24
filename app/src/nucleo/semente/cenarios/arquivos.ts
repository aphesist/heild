import type { Documento } from '../../modelo/entidades'
import type { Ajuda, ModuloDeCenario } from './comum'
import { carimbo, dia } from './comum'
import { tamanhoLegivel } from '@/lib/tamanho'

/**
 * Cenários de Arquivos: a pasta "Fiscal (guias, recibos)" do primeiro cliente
 * com N arquivos (0 a 200), com cada estado do índice (sem origem, conflito,
 * sem bytes, em conferência, só leitura), uma árvore funda, repetidos e
 * pastas vazias. `i50.tl#/arquivos` é a pasta cheia com nomes enormes.
 * Tudo soma ao que o escritório de exemplo já tem: as outras telas continuam
 * achando os documentos que esperam.
 */

const CLIENTE = 'c1'
const FISCAL = ['Entregáveis', 'Fiscal (guias, recibos)']
const FUNDA = ['2026', '2026-10', 'trabalho interno', 'conciliação bancária', 'Banco Itaú, agência 0456', 'conta movimento 12345-6', 'lotes importados do extrato', 'lote 2026-10-A', 'conferidos e assinados']
const NOMES: [string, string][] = [
  ['DAS 10-2026', 'guia'],
  ['DARF IRRF 10-2026', 'guia'],
  ['Recibo de transmissão PGDAS-D', 'recibo'],
  ['GPS complementar', 'guia'],
  ['ISS retido em Sorocaba', 'guia'],
  ['Relatório de apuração do ICMS', 'relatorio'],
]

function documento(i: number, pasta: string[], a: Ajuda, extra: Partial<{ s09: Record<string, unknown>; conector: string; hash: string; visivel: boolean; nome: string }> = {}): Documento {
  const [base, tipo] = NOMES[i % NOMES.length]
  const nome = `${a.texto(extra.nome ?? `${base} (${String(i + 1).padStart(3, '0')})`)}.pdf`
  const caminho = pasta.map((p) => (/^\d/.test(p) ? p : a.texto(p)))
  // O nome das pastas da árvore-modelo não muda: é por ele que a pasta vale no app do cliente.
  const pastaFinal = pasta.map((p, k) => (k < 2 ? p : caminho[k]))
  const quando = dia(-(i % 90))
  return {
    id: `doc-cen-${pasta.length}-${i}`,
    escritorio_id: '',
    criado_em: carimbo(i),
    atualizado_em: carimbo(i),
    ordem: i + 1,
    cliente_id: CLIENTE,
    tipo,
    competencia: '10/2026',
    nome_arquivo: nome,
    mime: 'application/pdf',
    tamanho_bytes: 1024 * (40 + ((i * 317) % 4000)),
    hash_sha256: extra.hash ?? `cen${String(i).padStart(5, '0')}${pasta.length}`,
    origem: (['gerado_plataforma', 'upload_equipe', 'upload_cliente_app', 'nuvem_escritorio', 'captura_governo', 'conversa'] as const)[i % 6],
    backend_id: extra.conector ?? 'a1',
    caminho: pastaFinal.join('/'),
    visivel_ao_cliente: extra.visivel ?? true,
    versao: 1 + (i % 3),
    extras: { pasta: pastaFinal, quando, por: a.texto(['Fiscal (integrante)', 'Fernanda Lima', 'João Batista (cliente)'][i % 3]), tamanho: tamanhoLegivel((((i * 317) % 4000) + 40) * 1024), ...(extra.s09 ? { s09: extra.s09 } : {}) },
  } as unknown as Documento
}

export const cenarioArquivos: ModuloDeCenario = {
  foto(foto, c, escritorioId, a) {
    if (c.itens === undefined) return
    const n = c.itens
    // Os clones da transformação geral repetem a impressão digital: cada um tem a sua.
    foto.documento = foto.documento.map((d, i) => (String(d.id).includes('~') ? { ...d, hash_sha256: `${d.hash_sha256}${i}` } : d))
    const novos: Documento[] = []
    for (let i = 0; i < n; i++) {
      const s09 =
        i % 11 === 1
          ? { semOrigem: true }
          : i % 13 === 2
            ? { conflito: { original: a.texto('DAS 10-2026') + '.pdf', quando: '14/11 16:20' } }
            : i % 17 === 3
              ? { indisponivelDesde: '12/11 09:00' }
              : i % 19 === 4
                ? { conferencia: { clienteDestino: 'c2', pastaDestino: FISCAL, por: a.texto('Carla Mendes'), quando: '17/11 11:05' } }
                : undefined
      novos.push(documento(i, FISCAL, a, { s09, conector: i % 5 === 4 ? 'a2' : 'a1' }))
    }
    if (n >= 3) {
      novos.push(documento(n, ['permanentes', 'contrato social e alterações'], a, { nome: 'Contrato social consolidado' }))
      novos.push(documento(n + 1, ['permanentes', 'procurações e certidões'], a, { nome: 'Procuração e-CAC', visivel: false }))
    }
    if (n >= 15) {
      for (let k = 0; k < 3; k++) novos.push(documento(n + 2 + k, FUNDA, a, { visivel: false }))
      // Os repetidos: o mesmo conteúdo em dois lugares.
      for (let k = 0; k < 3; k++) novos.push(documento(n + 5 + k, ['2026', '2026-10', 'trabalho interno'], a, { hash: `cen${String(k * 6).padStart(5, '0')}${FISCAL.length}`, visivel: false }))
    }
    foto.documento.push(...novos.map((d) => ({ ...d, escritorio_id: escritorioId })))
  },
  tela(chave, inicial, c, a) {
    if (chave !== 'arq.extras' || c.itens === undefined || c.itens < 15) return undefined
    // Pastas criadas à mão: muitas, vazias, com nomes livres.
    return { ...(inicial as Record<string, string[][]>), [CLIENTE]: Array.from({ length: Math.min(c.itens, 40) }, (_, i) => [a.texto(`Licitação ${2027 + i}`)]) }
  },
}
