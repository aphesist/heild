import { bancoAtual, IdEsquema as Id, pedirJob, type NomeTabela, type Transacao } from '@heild/dominio'
import { z } from 'zod'
import { TIPOS_CONECTOR } from '../armazenamento/contrato.ts'
import { FILAS_ARQUIVOS } from '../filas.ts'
import { porAutomacao } from '../remetente.ts'
import { agora, definirEscrita, erro, gravar, naoEncontrei, obter, type Linha } from '../nucleo.ts'
import { PastaEsquema, resumo } from '../regras.ts'

export const idDaRaiz = (conexao_id: string, localizacao: string) => `rz${resumo(`${conexao_id}\u0000${localizacao}`)}`
export const idDaPastaCliente = (raiz_id: string, pasta: string) => `pc${resumo(`${raiz_id}\u0000${pasta}`)}`

/** As pastas ativas de uma conexão `agente_local`, para quem fala com o servidor do escritório. */
export interface PastasDaConexao {
  dispositivo_id: string
  raizes: { id: string; localizacao: string; gravaveis: string[] }[]
}
let repassar: ((tx: Transacao, p: PastasDaConexao) => void) | null = null
/** O pacote do agente depende deste; por isso é o servidor que liga os dois (servidor/src/agente.ts). */
export const aoMudarPastas = (fn: typeof repassar) => void (repassar = fn)

/**
 * O agente recebe a lista inteira do que pode abrir, na mesma transação da configuração: o que não vai na
 * lista sai do índice dele. Conexão parada manda a lista vazia, e o dispositivo trocado também.
 */
function repassarAoAgente(tx: Transacao, conexao: Linha, antes: Linha | undefined) {
  if (conexao.tipo !== 'agente_local' || !repassar) return
  const vivo = (id: string) => {
    const d = obter('dispositivo_agente', id)
    return d && !d.revogado_em
  }
  const atual = conexao.credencial_ref as string | null
  const anterior = antes?.credencial_ref as string | null | undefined
  if (anterior && anterior !== atual && vivo(anterior)) repassar(tx, { dispositivo_id: anterior, raizes: [] })
  if (!atual) return
  const ativa = conexao.situacao === 'ativa'
  // Pausar ou revogar a conexão de um servidor que já saiu não pode falhar.
  if (!ativa && !vivo(atual)) return
  const raizes = ativa ? (tx.ler('raiz_armazenamento' as NomeTabela) as unknown as Linha[]).filter((r) => r.conexao_id === conexao.id && r.situacao === 'ativa') : []
  repassar(tx, { dispositivo_id: atual, raizes: raizes.map((r) => ({ id: r.id, localizacao: r.localizacao, gravaveis: [r.pasta_recebidos, r.pasta_entregas] })) })
}

definirEscrita({
  nome: 'armazenamento.configurar',
  descricao: 'Liga ou muda a conexão com o armazenamento do escritório: tipo, pastas raiz e as duas pastas em que a Heild pode gravar. Só o Administrador.',
  entrada: z.object({
    tipo: z.enum(TIPOS_CONECTOR), nome: z.string().trim().min(2).max(80), situacao: z.enum(['ativa', 'pausada', 'revogada']).default('ativa'), credencial_ref: Id.optional().describe('Referência no cofre; nunca o segredo.'),
    raizes: z.array(z.object({ localizacao: z.string().min(1).max(1024), nome: z.string().trim().max(120).default(''), pasta_recebidos: PastaEsquema.default('Heild/Recebidos'), pasta_entregas: PastaEsquema.default('Heild/Entregáveis'), situacao: z.enum(['ativa', 'pausada']).default('ativa') }).strict()).max(20).default([]),
  }),
  meta: { papel_minimo: 'administrador' },
  so: 'equipe',
  erros: ['PAPEL_INSUFICIENTE', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    c.autorizar({})
    if (c.ctx.ator.tipo !== 'pessoa' || c.ctx.ator.perfil.papel !== 'administrador') throw erro('PAPEL_INSUFICIENTE', 'Só o Administrador configura o armazenamento.')
    const esc = bancoAtual().escritorioId ?? ''
    const base = { escritorio_id: esc, criado_em: agora(), atualizado_em: agora() }
    // Uma conexão por tipo: configurar de novo atualiza. A principal é a que recebe o que a Heild grava.
    const id = `cn${resumo(e.tipo)}`
    const antes = obter('conexao_armazenamento', id)
    const escritorio = obter('escritorio', esc)
    const principal = (escritorio?.configuracao as { armazenamento_principal?: string } | null)?.armazenamento_principal
    return bancoAtual().transacao((tx) => {
      const virou = e.situacao === 'ativa' && (!principal || principal === id)
      const conexao = { ...base, ...antes, id, tipo: e.tipo, nome: e.nome, situacao: e.situacao, principal: virou, ...(e.credencial_ref ? { credencial_ref: e.credencial_ref } : {}) } as Linha
      gravar(tx, 'conexao_armazenamento', conexao)
      if (virou && !principal && escritorio) gravar(tx, 'escritorio', { ...escritorio, configuracao: { ...(escritorio.configuracao as object), armazenamento_principal: id }, atualizado_em: agora() })
      const raizes = e.raizes.map((r) => {
        const rid = idDaRaiz(id, r.localizacao)
        const ra = obter('raiz_armazenamento', rid)
        gravar(tx, 'raiz_armazenamento', { ...base, ...ra, id: rid, conexao_id: id, ...r })
        if (e.situacao === 'ativa' && r.situacao === 'ativa') pedirJob({ fila: FILAS_ARQUIVOS.varrer, dados: { escritorio_id: esc, raiz_id: rid }, singleton: `${esc}:${rid}` })
        return rid
      })
      repassarAoAgente(tx, conexao, antes)
      c.evento(tx, { texto: `configurou o armazenamento "${e.nome}" (${e.situacao})`, ref: id, resumo: { tipo: e.tipo, raizes: raizes.length, situacao: e.situacao } })
      return { conexao_id: id, raizes, principal: virou }
    })
  },
})

definirEscrita({
  nome: 'raiox.rodar',
  descricao: 'Lê a árvore de pastas da raiz (só nomes, sem abrir arquivo) e aponta as pastas sem cliente reconhecido.',
  entrada: z.object({ raiz_id: Id }),
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    c.autorizar({})
    const r = obter('raiz_armazenamento', e.raiz_id)
    if (!r) throw naoEncontrei('essa pasta raiz')
    if (r.situacao !== 'ativa') throw erro('REGRA_DE_NEGOCIO', 'Essa pasta raiz está pausada.')
    return bancoAtual().transacao((tx) => {
      // Recomeça a listagem: o cursor de mudanças só traz o que é novo.
      gravar(tx, 'raiz_armazenamento', { ...r, cursor_listagem: null, cursor_mudancas: null })
      pedirJob({ fila: FILAS_ARQUIVOS.varrer, dados: { escritorio_id: r.escritorio_id, raiz_id: r.id }, singleton: `${r.escritorio_id}:${r.id}` })
      c.evento(tx, { texto: 'pediu o raio-X do armazenamento', ref: r.id })
      return { raiz_id: r.id, estado: 'varrendo' }
    })
  },
})

definirEscrita({
  nome: 'raiox.decidir',
  descricao: 'Diz de que cliente é uma pasta do armazenamento, ou manda ignorá-la. Vale para os arquivos já achados e para os próximos.',
  entrada: z.object({ raiz_id: Id, pasta: z.string().min(1).max(255), cliente_id: Id.nullable() }),
  so: 'equipe',
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    c.autorizar({ cliente_id: e.cliente_id })
    // Pôr a pasta no cliente põe à vista dele tudo o que ela tem.
    if (porAutomacao(c.ctx)) throw erro('REGRA_DE_NEGOCIO', 'Dizer de que cliente é uma pasta é de uma pessoa, na tela.')
    const r = obter('raiz_armazenamento', e.raiz_id)
    if (!r) throw naoEncontrei('essa pasta raiz')
    if (e.cliente_id && !obter('cliente', e.cliente_id)) throw naoEncontrei('esse cliente')
    const pasta = e.pasta.normalize('NFC')
    const id = idDaPastaCliente(r.id, pasta)
    const antes = obter('pasta_cliente', id)
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'pasta_cliente', { criado_em: agora(), ...antes, id, escritorio_id: r.escritorio_id, atualizado_em: agora(), raiz_id: r.id, pasta, cliente_id: e.cliente_id, decidida_por: c.quem })
      gravar(tx, 'raiz_armazenamento', { ...r, cursor_listagem: null, cursor_mudancas: null })
      pedirJob({ fila: FILAS_ARQUIVOS.varrer, dados: { escritorio_id: r.escritorio_id, raiz_id: r.id }, singleton: `${r.escritorio_id}:${r.id}` })
      c.evento(tx, { texto: e.cliente_id ? 'ligou uma pasta do armazenamento ao cliente' : 'mandou ignorar uma pasta do armazenamento', ref: id, cliente_id: e.cliente_id })
      return { pasta, cliente_id: e.cliente_id }
    })
  },
})
