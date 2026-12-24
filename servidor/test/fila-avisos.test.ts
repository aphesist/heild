import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { ErroAdaptador } from '../../app/src/nucleo/banco/adaptador'
import { adaptadorApi, instalarCapturaApi } from '../../app/src/nucleo/banco/api'

/** O aviso do lote, com a captura e a fila da tela de verdade: só o servidor e os repositórios são de mentira. */

const guardados = new Map<string, string>()
const linhas = new Map<string, Record<string, unknown>>()
let responder: (corpo: { item_ids: string[] }) => { status: number; json: unknown } = () => ({ status: 200, json: {} })

const banco = {
  adaptador: adaptadorApi({ url: 'https://api.heild.test' }),
  escritorioId: 'esc-1',
  estado: 'pronto',
  temOuvinte: true,
  aoTransacao: undefined as undefined | ((m: unknown[]) => void),
  obter: (tabela: string, id: string) => linhas.get(`${tabela} ${id}`),
  ler: () => [],
  aplicarDoServidor: () => {},
  recarregarDe: () => {},
}
const comMetodo = (regras: object, metodos: object) => Object.assign(Object.create(metodos), { regras, listar: () => [] })
const repos = {
  sessoes: comMetodo({ tabela: 'sessao_trabalho', artigo: 'a sessão', rotulo: (r: { rotulo: string }) => r.rotulo }, {}),
  itensConfirmacao: comMetodo(
    { tabela: 'item_confirmacao', artigo: 'o item', rotulo: (r: { texto: string }) => r.texto },
    // Como na tela: a primeira linha que muda é a sessão do primeiro item, que não é a que o servidor pulou.
    { confirmarLote: (ids: string[]) => banco.aoTransacao!([{ tabela: 'sessao_trabalho', linha: { id: 'ss-1', rotulo: 'FIS-019 DCTFWeb' } }, ...ids.map((id) => ({ tabela: 'item_confirmacao', linha: linhas.get(`item_confirmacao ${id}`) }))]) },
  ),
}

const confirmar = async (ids: string[]) => {
  ;(repos.itensConfirmacao as unknown as { confirmarLote(ids: string[]): void }).confirmarLote(ids)
  const e = await banco.adaptador.persistir('esc-1', [], {} as never).then(
    () => null,
    (x: unknown) => x,
  )
  return e as ErroAdaptador | null
}

beforeAll(() => {
  for (let i = 1; i <= 60; i++) linhas.set(`item_confirmacao ic-${i}`, { id: `ic-${i}`, texto: `Item ${i}` })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('window', {
    location: { hash: '' },
    localStorage: { getItem: (k: string) => guardados.get(k) ?? null, setItem: (k: string, v: string) => void guardados.set(k, v), removeItem: (k: string) => void guardados.delete(k) },
    setInterval: () => 0,
  })
  vi.stubGlobal('fetch', async (url: string, o: { body?: string }) => {
    const caminho = new URL(url).pathname
    if (caminho === '/v1/auth/demonstracao') return new Response(JSON.stringify({ token: 'x' }))
    if (caminho !== '/v1/ferramentas/timesheet.confirmar_lote') return new Response('{}', { status: 503 })
    const r = responder(JSON.parse(o.body!))
    return new Response(JSON.stringify(r.json), { status: r.status })
  })
  instalarCapturaApi({
    repos: repos as never,
    banco: banco as never,
    definirGeradorId: () => {},
    novoIdPadrao: (p) => `${p}-novo`,
    contextoAtual: () => ({ ator: { tipo: 'pessoa', perfil: { usuario_id: 'u7' } } }) as never,
  })
})
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('no lote, o aviso diz o item que ficou de fora, e não o primeiro, que entrou', async () => {
  responder = ({ item_ids }) => ({ status: 200, json: { dados: { confirmados: item_ids.slice(0, -1), recusados: [{ item_id: item_ids.at(-1), codigo: 'm1' }], motivos: { m1: 'Sobrepõe um tempo já confirmado.' } } } })
  const e = await confirmar(['ic-1', 'ic-2', 'ic-3', 'ic-4', 'ic-5'])
  expect(e?.paraPessoa).toBe('Não foi gravado: Sobrepõe um tempo já confirmado. Era o item Item 5.')
  expect(e?.fica).toBe(true)
})

it('dois motivos no mesmo lote: cada item com o seu', async () => {
  await vi.advanceTimersByTimeAsync(3000)
  responder = () => ({ status: 200, json: { dados: { recusados: [{ item_id: 'ic-2', codigo: 'm1' }, { item_id: 'ic-3', codigo: 'm2' }, { item_id: 'ic-4', codigo: 'm3', encerrado: true }], motivos: { m1: 'O mês está fechado.', m2: 'Sobrepõe outro.', m3: 'Já resolvido.' } } } })
  expect((await confirmar(['ic-1', 'ic-2', 'ic-3', 'ic-4']))?.paraPessoa).toBe('Não foi gravado: O mês está fechado. Era o item Item 2. Sobrepõe outro. Era o item Item 3.')
})

it('mais de 50: cada bloco recusado inteiro diz quantos itens levava, e não o nome de um', async () => {
  await vi.advanceTimersByTimeAsync(3000)
  responder = () => ({ status: 403, json: { codigo: 'SEM_PERMISSAO', mensagem: 'Você não confirma aqui.' } })
  expect((await confirmar(Array.from({ length: 60 }, (_, i) => `ic-${i + 1}`)))?.paraPessoa).toBe('Não foi gravado: Você não confirma aqui. Eram um lote de 50 itens e um lote de 10 itens.')
})

it('mais pulados do que cabe na resposta: a pessoa lê quantos ficaram fora da lista', async () => {
  await vi.advanceTimersByTimeAsync(3000)
  responder = () => ({ status: 200, json: { dados: { cortado: true, recusados: [{ item_id: 'ic-2', codigo: 'm1' }], motivos: { m1: 'O mês está fechado.' }, recusados_a_mais: 7 } } })
  expect((await confirmar(['ic-1', 'ic-2']))?.paraPessoa).toBe('Não foi gravado: O mês está fechado. Era o item Item 2. Outros itens do lote não entraram: confira a lista. Foram 7.')
})

it('o aviso só sai do navegador quando a tela diz que o mostrou', async () => {
  guardados.clear()
  responder = () => ({ status: 200, json: { dados: { recusados: [{ item_id: 'ic-2', codigo: 'm1' }], motivos: { m1: 'O mês está fechado.' } } } })
  const e = await confirmar(['ic-1', 'ic-2'])
  const guardado = () => [...guardados].filter(([k, v]) => k.startsWith('heild:fila-api:') && v.includes('O mês está fechado.')).length
  // O tempo passar não basta: atrás de outro aviso, ninguém o leu.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(guardado()).toBe(1)
  e!.mostrado!()
  expect(guardado()).toBe(0)
})
