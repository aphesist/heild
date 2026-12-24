/**
 * Confere como a tela grava (BE-SYNC). Rode depois de trazer o `wireframe`:
 *
 *   npm run conferir:escrita -w app                 acusa o que o servidor recusaria ou o que passa por fora
 *   npm run conferir:escrita -w app -- --inventario   e ainda lista, por módulo, o que falta ligar no modo `api`
 *
 * Acusa (e sai com erro):
 *   1. transação direta no banco fora do núcleo que não está na lista conhecida abaixo;
 *   2. operação genérica em tabela da F1 sem ferramenta tipada (o servidor responde USE_FERRAMENTA_TIPADA);
 *   3. `atualizar` de tabela da F1 com campo que a ferramenta não aceita.
 * Lê a árvore de sintaxe dos arquivos, sem rodar nada: o que se monta em variável (`patch`) não aparece
 * aqui, e a suíte no modo `api` é quem pega.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAst } from 'vite'
import { camposEditaveis, METODOS_GENERICOS, traduzirOperacao } from '../src/nucleo/banco/traducao'
import { operacaoDoModulo } from '../src/nucleo/banco/traducao/modulos'
import { entidadePorRepo } from '../src/nucleo/permissoes/ferramentas-entidade'
import { REGRAS_DE_ESCRITA } from '../src/nucleo/permissoes/regras-escrita'
import { repos, Repositorio } from '../src/nucleo/repositorios'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const inventario = process.argv.includes('--inventario')

/** Transações diretas que já existiam: o servidor passa cada linha pela regra da tabela (IMPLEMENTACAO, "linhas"). Lista só diminui. */
const DIRETAS: Record<string, { vezes: number; porque: string }> = {
  'ambiente/loja.tsx': { vezes: 8, porque: 'motor da demonstração (chat dos integrantes, trabalhos simulados, conversas do CRM)' },
  'telas/bpo/ImplantacaoBpo.tsx': { vezes: 1, porque: 'revogar as conexões de uma empresa numa transação só' },
  'telas/bpo/integrantes.ts': { vezes: 3, porque: 'efeitos simulados dos integrantes do BPO' },
  'telas/bpo/operacao/rotinas.tsx': { vezes: 1, porque: 'desfazer a exclusão de uma rotina' },
  'telas/bpo/regras-s08c.ts': { vezes: 1, porque: 'alçada do BPO: inclui o substituto em quem pode aprovar' },
  'telas/financeiro/dados.tsx': { vezes: 1, porque: 'cartão e lote do Financeiro na mesma transação' },
  'telas/timesheet/dados.ts': { vezes: 1, porque: 'captura simulada do Timesheet' },
}
/** Campos de estado que o tradutor transforma na ferramenta da transição (traducao.ts). */
const TRANSICAO: Record<string, string[]> = {
  tarefas: ['status', 'status_desde', 'concluida_em', 'concluida_por_tipo', 'concluida_por_id', 'cancelada_motivo'],
  clientes: ['estado_ciclo', 'estado_ciclo_desde'],
}
/** Genéricos cuja ferramenta depende do valor (o servidor responde caso a caso; a suíte `api` confere). */
const DEPENDE_DO_VALOR = new Set(['mover', 'reverter', 'desfazerCriacao'])
/** Campos que a ferramenta não aceita e que já se sabe por quê (`arquivo repo.campo`). Lista só diminui. */
const CONHECIDOS: Record<string, string> = {
  'ambiente/loja.tsx usuarios.pessoa_id': 'vai o valor de antes: o tradutor tira do patch o que não mudou',
  'telas/painel/societario/gavetas.tsx tarefas.cliente_id': 'fundir clientes: `cliente.fundir` ainda não religa as tarefas no servidor (BE-SYNC, propostas)',
}
/** Métodos de repositório que só leem. */
const LEITURA = /^(listar|motivoNao|conferencias|obter|ler|de|do|da|por|contar|existe|buscar|vigente|proposta|historico|atual|sobrepostas|valor|tem|pode|resumo)(?=[A-Z]|$)/

interface No {
  type: string
  start: number
  [k: string]: unknown
}
const ehNo = (v: unknown): v is No => !!v && typeof v === 'object' && typeof (v as No).type === 'string'
function visitar(n: No, f: (n: No) => void) {
  f(n)
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach((x) => ehNo(x) && visitar(x, f))
    else if (ehNo(v)) visitar(v, f)
  }
}
/** Tira a casca de tipo (`x as Y`, `x!`, `x satisfies Y`, parênteses). */
const semCasca = (n: unknown): unknown => (ehNo(n) && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|TSTypeAssertion|ParenthesizedExpression|ChainExpression)$/.test(n.type) ? semCasca(n.expression) : n)
/** `repos.bpo.fila.atualizar` como lista de nomes (`null` se tem algo calculado no meio). */
function caminho(bruto: unknown): string[] | null {
  const n = semCasca(bruto)
  if (!ehNo(n)) return null
  if (n.type === 'Identifier') return [n.name as string]
  if (n.type === 'MemberExpression' && !n.computed) {
    const antes = caminho(n.object)
    return antes && [...antes, (n.property as unknown as { name: string }).name]
  }
  return null
}

// A vitrine do kit fica de fora: ela mostra de propósito ações proibidas, sempre desligadas e com o motivo.
const arquivos = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((a) => /\.tsx?$/.test(a) && !/\.(stories|test)\.tsx?$/.test(a) && !/^(nucleo|lab|servicos)\//.test(a) && a !== 'telas/VitrineKit.tsx')
const moduloDe = (a: string) => (/^telas\/([^/]+)\//.exec(a)?.[1] ?? /^telas\/([^/]+)Tela\.tsx$/.exec(a)?.[1]?.toLowerCase() ?? a.split('/')[0]) as string

const problemas: string[] = []
const diretas = new Map<string, number>()
const usados = new Set<string>()
type Linha = { tipadas: number; operacoes: Set<string>; diretas: number; servicos: Set<string>; roteiros: Set<string> }
const modulos = new Map<string, Linha>()

for (const a of arquivos.sort()) {
  const fonte = readFileSync(path.join(SRC, a), 'utf8')
  const arvore = parseAst(fonte, { lang: a.endsWith('x') ? 'tsx' : 'ts' }) as unknown as No
  const onde = (n: No) => `app/src/${a}:${fonte.slice(0, n.start).split('\n').length}`
  const m = modulos.get(moduloDe(a)) ?? { tipadas: 0, operacoes: new Set(), diretas: 0, servicos: new Set(), roteiros: new Set() }
  modulos.set(moduloDe(a), m)
  visitar(arvore, (n) => {
    if (n.type === 'ImportDeclaration' && n.importKind !== 'type') {
      const de = (n.source as unknown as { value: string }).value
      const nomes = (n.specifiers as { importKind?: string; imported?: { name: string } }[]).filter((s) => s.importKind !== 'type').map((s) => s.imported?.name ?? '*')
      if (/(^|\/)servicos(\/|$)/.test(de) && !de.includes('cliente')) nomes.forEach((x) => m.servicos.add(x))
      if (/dados\/simulacao$/.test(de)) nomes.forEach((x) => m.roteiros.add(x))
    }
    if (n.type !== 'CallExpression') return
    const c = caminho(n.callee)
    if (!c) return
    if (/^banco(Atual)?$/.test(c[0]) && c[1] === 'transacao') {
      m.diretas++
      diretas.set(a, (diretas.get(a) ?? 0) + 1)
      return
    }
    if (c[0] !== 'repos' || c.length < 3) return
    const metodo = c.at(-1)!
    if (LEITURA.test(metodo)) return
    const repo = c.slice(1, -1).join('.')
    const e = entidadePorRepo.get(repo)
    // Quem responde é o tradutor de verdade: chamada sem os valores, só para saber se há ferramenta.
    const traduz = !!operacaoDoModulo(`${repo}.${metodo}`) || traduzirOperacao(`${repo}.${metodo}`, ['x', metodo === 'mudarStatus' ? 'concluida' : {}, {}]) !== null
    if (!traduz && (!e || !METODOS_GENERICOS.has(metodo))) {
      m.operacoes.add(`${repo}.${metodo}`)
      return
    }
    m.tipadas++
    if (!e) return
    if (!traduz && !DEPENDE_DO_VALOR.has(metodo)) problemas.push(`${onde(n)}  repos.${repo}.${metodo}: a entidade ${e.nome} não tem ferramenta tipada para isso`)
    if (metodo !== 'atualizar') return
    const patch = semCasca((n.arguments as No[])[1])
    if (!ehNo(patch) || patch.type !== 'ObjectExpression') return
    const aceitos = camposEditaveis(e)
    const campos = (patch.properties as { key?: { name?: string } }[]).map((p) => p.key?.name)
    if (repo === 'clientes' && campos.includes('fundido_em')) return // vira `cliente.fundir` inteiro
    for (const p of patch.properties as { type: string; key?: { name?: string; value?: string } }[]) {
      const campo = p.key?.name ?? p.key?.value
      if (p.type !== 'Property' || !campo || aceitos.has(campo) || TRANSICAO[repo]?.includes(campo)) continue
      if (CONHECIDOS[`${a} ${repo}.${campo}`]) {
        usados.add(`${a} ${repo}.${campo}`)
        continue
      }
      problemas.push(`${onde(n)}  repos.${repo}.atualizar com "${campo}": ${e.nome}.atualizar só aceita ${[...aceitos].join(', ') || 'nada'}`)
    }
  })
}
for (const [a, n] of diretas) {
  const conhecida = DIRETAS[a]?.vezes ?? 0
  if (n > conhecida) problemas.push(`app/src/${a}  ${n} transação(ões) direta(s) no banco, ${conhecida} conhecida(s): use o repositório da tabela`)
}
for (const [a, x] of Object.entries(DIRETAS)) if ((diretas.get(a) ?? 0) < x.vezes) problemas.push(`app/src/${a}  a lista de diretas diz ${x.vezes} e há ${diretas.get(a) ?? 0}: diminua o número em conferir-escrita.ts`)

for (const c of Object.keys(CONHECIDOS)) if (!usados.has(c)) problemas.push(`app/src/${c}: está em CONHECIDOS e não aparece mais; tire da lista`)

/** A operação ainda passa pela porta genérica fora da demonstração (`regras-escrita.ts`)? */
function passaFora(operacao: string): boolean {
  const partes = operacao.split('.')
  const metodo = partes.pop()!
  const repo = partes.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], repos)
  const regra = repo instanceof Repositorio ? REGRAS_DE_ESCRITA[repo.tabela as keyof typeof REGRAS_DE_ESCRITA] : undefined
  if (metodo === 'criar' || metodo === 'atualizar') return !!regra?.[metodo]
  return !!(regra?.metodos?.includes(metodo) || (regra?.outras as string[] | undefined)?.includes(metodo))
}

if (inventario) {
  console.log('| Módulo | Tipadas (F1) | Só na demonstração: falta ferramenta tipada | Aceitas também fora dela | Diretas | Serviços simulados | Roteiros |\n| --- | --- | --- | --- | --- | --- | --- |')
  const lista = (s: Set<string>) => [...s].sort().map((x) => `\`${x}\``).join(', ') || '—'
  for (const [nome, m] of [...modulos].sort(([a], [b]) => a.localeCompare(b))) if (m.tipadas || m.operacoes.size || m.diretas || m.servicos.size || m.roteiros.size) console.log(`| ${nome} | ${m.tipadas} | ${lista(new Set([...m.operacoes].filter((o) => !passaFora(o))))} | ${lista(new Set([...m.operacoes].filter(passaFora)))} | ${m.diretas || '—'} | ${lista(m.servicos)} | ${lista(m.roteiros)} |`)
}
problemas.forEach((p) => console.log(`ACUSA ${p}`))
console.log(`${arquivos.length} arquivos, ${[...modulos.values()].reduce((n, m) => n + m.tipadas, 0)} chamadas tipadas, ${[...diretas.values()].reduce((a, b) => a + b, 0)} transações diretas conhecidas, ${problemas.length} problema(s)`)
process.exit(problemas.length ? 1 : 0)
