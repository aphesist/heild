// O "Desfazer" no núcleo, sem tela: a ordem em que a pessoa mexe não pode
// apagar o que veio depois. Carrega o código de verdade pelo Vite (sem servidor
// nem navegador) e confere, com o banco local em memória:
//   - duas mudanças seguidas e desfazer a primeira: só ela volta;
//   - a primeira gravação de um estado de tela não leva as seguintes;
//   - a mesma coisa mudada duas vezes: recusa, e nada volta pela metade;
//   - item excluído depois não ressuscita; ordem trocada volta;
//   - tempo interno nunca fica faturável, venha de que tela vier.
// Uso: node scripts/nucleo-desfazer.cjs
const path = require('path')

;(async () => {
  const guardado = new Map()
  globalThis.localStorage = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => void guardado.set(k, String(v)), removeItem: (k) => void guardado.delete(k), key: (i) => [...guardado.keys()][i] ?? null, clear: () => guardado.clear(), get length() { return guardado.size } }
  globalThis.window = Object.assign(globalThis.window ?? {}, { localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout, location: { hash: '', search: '', href: 'http://localhost/' } })
  const { createServer } = await import('vite')
  const vite = await createServer({ root: path.join(__dirname, '..'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  let falhas = 0
  const ok = (r, m) => {
    if (!r) falhas++
    console.log(`${r ? 'ok   ' : 'FALHA'} ${m}`)
  }
  const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const recusa = (f) => {
    try {
      f()
      return false
    } catch (e) {
      return /mudou de novo/.test(e.message)
    }
  }
  try {
    const { banco } = await vite.ssrLoadModule('/src/nucleo/banco/index.ts')
    const { repos, anotando } = await vite.ssrLoadModule('/src/nucleo/repositorios/index.ts')
    const { semAMudanca } = await vite.ssrLoadModule('/src/nucleo/banco/diario.ts')
    const { definirEstadoConector, estadoConector } = await vite.ssrLoadModule('/src/dados/conectores.ts')
    const { gravarGestao, lerGestao } = await vite.ssrLoadModule('/src/telas/painel/gestao/estado.ts')
    const { colecao } = await vite.ssrLoadModule('/src/dados/s02/colecao.ts')
    const { escritorioDeExemplo } = await vite.ssrLoadModule('/src/nucleo/semente/index.ts')
    await banco.abrir('esc-andrade', () => escritorioDeExemplo('esc-andrade').semente())

    // Conectores: o registro ainda não existe na primeira mudança.
    const eraDfe = estadoConector('dfe').estado
    const a = anotando(() => definirEstadoConector('dfe', { estado: 'desconectado', fila: 0 }), 'dfe')
    definirEstadoConector('esocial', { estado: 'desconectado' })
    a.desfazer()
    ok(estadoConector('dfe').estado === eraDfe && estadoConector('esocial').estado === 'desconectado', 'desconectar A, desconectar B e desfazer A: A volta, B fica desconectado')

    // Estado de tela com valor inicial cheio (Gestão): a primeira gravação guarda tudo.
    const c0 = lerGestao().rotinas.length
    const g = anotando(() => gravarGestao(() => ({ moldes: { m1: { versao: 1, dias: {} } } })), 'molde')
    gravarGestao((e) => ({ rotinas: e.rotinas.slice(1) }))
    g.desfazer()
    ok(!lerGestao().moldes.m1 && lerGestao().rotinas.length === c0 - 1, 'Gestão: desfazer o molde não devolve a rotina tirada depois')

    // Coleção: dois campos do mesmo registro, com o carimbo mudando nas duas vezes.
    const col = colecao('prova', () => [{ id: 'x1', nome: 'A', nota: 'n' }, { id: 'x2', nome: 'B', nota: 'n' }])
    const n = anotando(() => col.atualizar('x1', { nome: 'A2' }), 'nome')
    await new Promise((r) => setTimeout(r, 5))
    col.atualizar('x1', { nota: 'n2' })
    n.desfazer()
    ok(col.obter('x1').nome === 'A' && col.obter('x1').nota === 'n2', 'coleção: desfazer o nome mantém a nota mudada depois')
    ok(recusa(() => { const m = anotando(() => col.atualizar('x2', { nome: 'B2' }), 'nome'); col.atualizar('x2', { nome: 'B3' }); m.desfazer() }) && col.obter('x2').nome === 'B3', 'o mesmo campo mudado de novo: recusa e fica o mais novo')

    // Tarefa: dois campos, e a mesma tarefa mudada por duas ações.
    const t = repos.tarefas.listar()[0]
    const p1 = anotando(() => repos.tarefas.atualizar(t.id, { titulo: 'Título do QA' }), 'título')
    repos.tarefas.atualizar(t.id, { descricao: 'Descrição do QA' })
    p1.desfazer()
    ok(repos.tarefas.obter(t.id).titulo === t.titulo && repos.tarefas.obter(t.id).descricao === 'Descrição do QA', 'tarefa: desfazer o título mantém a descrição mudada depois')
    const [t1, t2] = repos.tarefas.listar().slice(1, 3)
    const duas = anotando(() => { repos.tarefas.atualizar(t1.id, { titulo: 'Um' }); repos.tarefas.atualizar(t2.id, { titulo: 'Dois' }) }, 'duas')
    repos.tarefas.atualizar(t2.id, { titulo: 'Dois de novo' })
    ok(recusa(duas.desfazer) && repos.tarefas.obter(t1.id).titulo === 'Um', 'ação de duas linhas com uma já mudada: recusa inteira, nada volta pela metade')

    // Linha excluída depois não ressuscita; excluir e desfazer devolve a linha.
    const r = repos.bpo.rotinas.listar()[0]
    const e1 = anotando(() => repos.bpo.rotinas.atualizar(r.id, { nome: 'Rotina do QA' }), 'rotina')
    const ex = anotando(() => repos.bpo.rotinas.excluir(r.id), 'exclusão')
    ok(recusa(e1.desfazer) && !repos.bpo.rotinas.obter(r.id), 'desfazer a edição não traz de volta a linha excluída depois')
    ex.desfazer()
    ok(repos.bpo.rotinas.obter(r.id)?.nome === 'Rotina do QA', 'desfazer a exclusão devolve a linha')

    // Evento do desfazer: com o cliente da linha e escrito direito.
    const cli = repos.clientes.listar()[0]
    anotando(() => repos.clientes.atualizar(cli.id, { nome: 'Cliente do QA' }), 'nome').desfazer()
    const ev = banco.ler('evento').at(-1)
    ok(ev.cliente_id === cli.id && / no cliente /.test(ev.texto) && !/ em [oa] /.test(ev.texto), `o evento diz o cliente ("${ev.texto}")`)

    // Listas com id: contato editado, outro tirado e a ordem trocada no meio.
    const de = [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }]
    ok(igual(semAMudanca(de, [{ id: 'a', n: 1 }, { id: 'b', n: 9 }, { id: 'c', n: 3 }], [{ id: 'c', n: 3 }, { id: 'b', n: 9 }]), [{ id: 'c', n: 3 }, { id: 'b', n: 2 }]), 'contato editado volta no contato certo, com outro tirado e a ordem trocada depois')
    ok(igual(semAMudanca(de, [de[1], de[0], de[2]], [de[1], de[0], { id: 'c', n: 7 }]), [de[0], de[1], { id: 'c', n: 7 }]), 'só a ordem mudou: ela volta, e o item mudado depois fica')
    ok(igual(semAMudanca([de[1], de[0], de[2]], [de[1], de[0]], [de[0], de[1], { id: 'd', n: 4 }]), [de[0], de[2], de[1], { id: 'd', n: 4 }]), 'item tirado volta ao lado do vizinho de antes, mesmo com a ordem trocada e outro acrescentado')
    ok(recusa(() => semAMudanca(de, [de[1], de[0], de[2]], [de[2], de[1], de[0]])), 'ordem trocada de novo: recusa')

    // Grupo que nasceu com a ação, e contador de versão que as duas subiram.
    ok(igual(semAMudanca({ id: 1 }, { id: 1, extras: { a: 1 } }, { id: 1, extras: { a: 1, b: 2 } }), { id: 1, extras: { b: 2 } }), 'grupo criado pela primeira edição: sai só o campo dela')
    ok(recusa(() => semAMudanca({ id: 1 }, { id: 1, recibo: { a: 1, b: 1 } }, { id: 1, recibo: { a: 1, b: 2 } })), 'grupo que a leitura não completa com o padrão: recusa, não deixa pela metade')
    ok(igual(semAMudanca({ versao: 1, a: 1, b: 1 }, { versao: 2, a: 2, b: 1 }, { versao: 3, a: 2, b: 2 }), { versao: 3, a: 1, b: 2 }), 'contador de versão não impede o desfazer nem volta')

    // Timesheet: atividade interna com cliente nunca é faturável.
    const base = { cliente_id: cli.id, rotulo: 'QA', setor_id: 'fiscal', inicio: '2026-11-16T19:00:00-03:00', fim: '2026-11-16T20:00:00-03:00', faturavel: true }
    const { comoAtor } = await vite.ssrLoadModule('/src/nucleo/repositorios/contexto.ts')
    const u = banco.ler('usuario')[0]
    const ctx = { ator: { tipo: 'pessoa', perfil: { usuario_id: u.id, nome: u.nome, papel: 'gestor', vinculos: [], excecoes: [], carteira: [], carteira_ligada: false, modulos: banco.ler('assinatura')[0].modulos } }, origem: 'tela' }
    comoAtor(ctx, () => {
      const interna = repos.sessoes.lancarManual({ ...base, atividade_id: 'INT-REUNIAO' }, { sobreposicao: 'manter' })
      ok(interna.faturavel === false, 'lançar atividade interna com cliente: não faturável')
      const s = repos.sessoes.lancarManual({ ...base, atividade_id: 'FIS-001' }, { sobreposicao: 'manter' })
      ok(s.faturavel === true && repos.sessoes.editarManual(s.id, { atividade_id: 'INT-REUNIAO' }).faturavel === false, 'trocar para atividade interna: deixa de ser faturável')
      ok(repos.sessoes.editarManual(s.id, { faturavel: true }).faturavel === false, 'ligar "Faturável" em atividade interna: o núcleo não aceita')
    })
  } catch (e) {
    ok(false, e.stack)
  } finally {
    await vite.close()
  }
  console.log(falhas ? `${falhas} falha(s)` : 'tudo certo')
  process.exit(falhas ? 1 : 0)
})()
