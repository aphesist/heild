import { registrarFerramentaTipada, type NomeTabela, type Repositorio } from '@heild/dominio'
import {
  bossNaTransacao,
  configDemonstracao,
  criarProcessos,
  envelopeParaHttp,
  ferramentasDoMotor,
  FornecedorDemonstracao,
  ligacaoDosProcedimentos,
  type BaseExtensao,
  type ContextoExec,
  type DefinicaoFerramenta,
  type Processos,
} from '@heild/processos'
import { extensaoConectoresAbertos } from '@heild/conectores-abertos'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { extensaoCrm, gesEmailTriar, type ExtensaoCrm } from '@heild/crm'
import { assinarCartao, assinaturaConfere } from './executor/assinatura.ts'
import type { Sql, Tx } from './banco/pg.ts'
import { config } from './config.ts'
import { operacoes } from './executor/operacoes.ts'
import { ligarFila } from './executor/jobs.ts'

/**
 * A B2 dentro da API (docs/backend/IMPLEMENTACAO.md, B2 › O encaixe com a B1).
 *
 * Na carga do módulo (síncrono, para o catálogo, o OpenAPI e os contratos verem igual):
 *  - cada procedimento vira uma ferramenta tipada de escrita (`contabil.ecd.conferir_e_transmitir`...)
 *    e uma operação de servidor (`procedimentos.CTB-ECD-TRANSMITIR.iniciar`) que o executor roda.
 *
 * Quando a API sobe com a fila (`ligarProcessos`):
 *  - os jobs pedidos pelos efeitos entram no pg-boss na transação do efeito;
 *  - os eventos gravados pelo executor acordam o despachante dos gatilhos;
 *  - as ferramentas da B2 (`execucao.obter`, `execucao.retomar`, `procedimento.listar`,
 *    `validador.executar`, `memoria.propor`) e os cartões de execução passam a ser servidos.
 */
// B3: os procedimentos de todos os integrantes do Contábil (os dois de referência da B2 incluídos).
// E6: a triagem de e-mail, do CRM.
const procedimentos = [...procedimentosDosIntegrantes, gesEmailTriar]
const ligacao = ligacaoDosProcedimentos(procedimentos)
for (const f of ligacao.ferramentas) registrarFerramentaTipada(f)
for (const o of ligacao.operacoes) {
  if (!operacoes.has(o.nome)) operacoes.set(o.nome, { nome: o.nome, metodo: o.metodo, repositorio: o.repositorio as unknown as Repositorio<NomeTabela> })
}

/** Nomes das operações de processo (a rota responde 202 `em_execucao`). */
export const operacoesDeProcesso = new Set(ligacao.ferramentas.map((f) => f.nome))

/** O cartão do CRM é assinado e conferido pela mesma função dos cartões do executor. */
const assinatura = { assinar: assinarCartao, confere: assinaturaConfere }

/** A extensão do CRM de cada processo ligado: a rota precisa dela para o cartão e o webhook. */
const crms = new WeakMap<Processos, ExtensaoCrm>()
export const crmDe = (p: Processos | null): ExtensaoCrm | null => (p ? (crms.get(p) ?? null) : null)

/**
 * Liga o pg-boss no processo da API, no modo produtor: só enfileira e consulta (o worker,
 * `npm run worker -w @heild/processos`, é o dono do esquema da fila e roda os passos).
 */
export async function ligarProcessos(sql: Sql, url = config.pgApi): Promise<Processos> {
  const crm = extensaoCrm({ assinatura })
  const p = await criarProcessos({
    url,
    sql: sql as never,
    modo: 'api',
    // O processo da API não chama modelo: o runner dos operários e o roteador com modelo são do worker.
    fornecedor: new FornecedorDemonstracao(),
    procedimentos,
    // B3: assistente.pedir, assistente.obter, integrante.listar e integrante.aprender na mesma rota.
    // E6: as ferramentas do CRM (conversa.*, mensagem.*, lead.*, canal.*, fluxo.*).
    extensoes: [extensaoIntegrantes(), crm, extensaoConectoresAbertos()],
  })
  crms.set(p, crm)
  ligarFila({
    enfileirar: async (tx: Tx, j) => {
      await p.boss.send(j.fila, j.dados, {
        db: bossNaTransacao(tx as never),
        ...(j.singleton ? { singletonKey: j.singleton } : {}),
        ...(j.iniciar_em ? { startAfter: j.iniciar_em } : {}),
        ...(j.prioridade !== undefined ? { priority: j.prioridade } : {}),
      })
    },
    aoGravarEvento: (tx: Tx, esc, id, resultado) => p.eventos.aoGravarEvento(tx as never, esc, id, resultado),
  })
  return p
}

export async function desligarProcessos(p: Processos | null) {
  ligarFila(null)
  if (p) await p.parar({ fecharSql: false })
}

/** O contexto da B2 a partir da sessão da B1 (mesmo ator, mesmo escritório do token). */
export const contextoDaSessao = (escritorio_id: string, ctx: { ator: ContextoExec['ator']; origem: string }): ContextoExec => ({
  escritorio_id,
  ator: ctx.ator,
  origem: ctx.origem === 'chat' || ctx.origem === 'job' || ctx.origem === 'evento' ? ctx.origem : ctx.origem === 'tela' ? 'tela' : 'mcp',
})

export { envelopeParaHttp }

/**
 * As ferramentas do motor (B2) e do Assistente (B3) servidas pela rota `/v1/ferramentas/{nome}`,
 * só as DEFINIÇÕES (nome, versão, esquema, descrição, exposição), sem banco: o mesmo código do
 * registro, com as dependências de execução vazias (nada aqui executa). É o que entra no
 * OpenAPI, no esquema das ferramentas (formato do `tools/list` do MCP) e no retrato dos contratos.
 */
export function definicoesDoMotor(): DefinicaoFerramenta[] {
  const vazio = null as never
  const base = { sql: vazio, boss: vazio, eventos: vazio, motor: vazio, registro: vazio, fornecedor: new FornecedorDemonstracao(), modelos: configDemonstracao, modo: 'api' } as unknown as BaseExtensao
  const extensoes = [extensaoIntegrantes(), extensaoCrm({ assinatura }), extensaoConectoresAbertos()]
  return [...ferramentasDoMotor(vazio, vazio, vazio), ...extensoes.flatMap((x) => x.ferramentas?.(base) ?? [])]
}
