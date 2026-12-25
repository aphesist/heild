import type { Fotografia, Id, NomeTabela, Registro } from '../modelo/entidades'

/**
 * A versão dos dados de exemplo. Quem já abriu a demonstração tem a semente antiga guardada no navegador, e a nova só chegaria
 * com "Restaurar demonstração", que apaga o que a pessoa fez. Por isso cada versão diz o que mudou, e só isso é atualizado.
 *
 * Mudou a semente? Some 1 aqui, descreva em MUDANCAS e atualize a digital em `scripts/lib/digital-semente.json`
 * (`node scripts/nucleo-desfazer.cjs` acusa quando falta).
 */
export const VERSAO_SEMENTE = 4

interface Mudanca {
  /** Linhas que não existiam. Entram juntas ou não entram: se a pessoa já criou uma delas, o conjunto fica como ela deixou. */
  novas?: [NomeTabela, Id][]
  /** Linhas com o conteúdo corrigido: trocadas só se a pessoa nunca mexeu nelas; a que ela apagou não volta. */
  corrigidas?: [NomeTabela, Id][]
}

const MUDANCAS: Record<number, Mudanca> = {
  2: {
    // O Café Central com a conferência fiscal feita, e quem a fez no histórico.
    novas: [['registro_tela', 's03:fiscal:c7'], ['evento', 'ev-s03-conf-c7']],
    corrigidas: [
      ['mensagem_integrante', 'd1'],
      ['notificacao', 'av4'],
      ...['cb-c5-10', 'cb-c1-10', 'cb-c3-10', 'cb-c5-11', 'cb-c1-11', 'cb-c2-11', 'cb-c8-11', 'cb-c10-11'].map((id): [NomeTabela, Id] => ['cobranca', id]),
    ],
  },
  3: {
    // Valor de conta, lote e cobrança com os centavos no texto.
    corrigidas: [
      ['tarefa', 'tb1'],
      ['conversa', 'cv9'],
      ['mensagem', 'cv9:cv9-m1'],
      ...['ca-lt1', 'ca-lt2', 'ca-lt3'].map((id): [NomeTabela, Id] => ['cartao_aprovacao', id]),
      ...['f2', 'fi1', 'fi2', 'bp1', 'br2'].map((id): [NomeTabela, Id] => ['mensagem_integrante', id]),
      ['item_fila', 'rot-r-bpo-lembrete'],
      ...['fq1', 'fq2', 'fq9'].map((id): [NomeTabela, Id] => ['bpo_item_fila', id]),
      ['lote_faturamento', 'lf-2026-12'],
      ['bpo_documento', 'bd-hortifruti'],
      ...['ch-c5-ad4', 'ch-c1-ad3', 'ch-c3-ad2', 'ch-c2-ad2'].map((id): [NomeTabela, Id] => ['aditivo', id]),
    ],
  },
  4: {
    // O lote de dezembro soma o que a aprovação leva: 7 clientes daqui e 135 da carteira.
    corrigidas: [['lote_faturamento', 'lf-2026-12']],
  },
}

/** Traz a fotografia guardada para a versão de agora sem tocar no que a pessoa fez. Devolve a mesma fotografia se nada muda. */
export function atualizarSemente(guardada: Fotografia, semente: Fotografia, de: number): Fotografia {
  let foto = guardada as unknown as Record<NomeTabela, Registro[]>
  const nova = semente as unknown as Record<NomeTabela, Registro[]>
  const linha = (f: Record<NomeTabela, Registro[]>, [t, id]: [NomeTabela, Id]) => f[t].find((r) => r.id === id)
  for (let v = de + 1; v <= VERSAO_SEMENTE; v++) {
    const { novas = [], corrigidas = [] } = MUDANCAS[v] ?? {}
    if (novas.every((x) => !linha(foto, x))) {
      for (const x of novas) {
        const r = linha(nova, x)
        if (r) foto = { ...foto, [x[0]]: [...foto[x[0]], r] }
      }
    }
    for (const x of corrigidas) {
      const [era, r] = [linha(foto, x), linha(nova, x)]
      if (era && r && era.criado_em === era.atualizado_em) foto = { ...foto, [x[0]]: foto[x[0]].map((y) => (y === era ? r : y)) }
    }
  }
  return foto as unknown as Fotografia
}
