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
      return /mudou de novo|foi excluído depois/.test(e.message)
    }
  }
  try {
    const { banco } = await vite.ssrLoadModule('/src/nucleo/banco/index.ts')
    const { repos, anotando, retoques } = await vite.ssrLoadModule('/src/nucleo/repositorios/index.ts')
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

    // A mesma chave gravada várias vezes na mesma ação (o teto que pausa nove conectores), e outro mudado no meio.
    banco.transacao((tx) => tx.remover('registro_tela', banco.ler('registro_tela').find((x) => x.valor?.dfe)?.id ?? ''))
    const nove = Object.keys((await vite.ssrLoadModule('/src/dados/conectores.ts')).listarConectores().reduce((o, c) => ({ ...o, [c.id]: 1 }), {})).slice(0, 9)
    const eram = nove.map((id) => estadoConector(id).estado)
    const teto = anotando(() => nove.forEach((id) => definirEstadoConector(id, { estado: 'pausado_teto' })), 'teto')
    definirEstadoConector(nove[0], { fila: 77 })
    teto.desfazer()
    ok(nove.every((id, i) => estadoConector(id).estado === eram[i]) && estadoConector(nove[0]).fila === 77, 'uma ação que grava a mesma chave nove vezes: as nove voltam e a mudança do meio fica')

    // Mapa por chave: a entrada nasce na primeira edição, com o registro novo e com ele já gravado; e o rascunho que era nulo.
    const padraoDe = { versoes: [1], rascunho: { a: 1, b: 1 } }
    const doMapa = () => banco.obter('registro_tela', 'prova.mapa')?.valor
    for (const [nome, base] of [['registro novo', undefined], ['outra entrada já gravada', { n1: { versoes: [9], rascunho: null } }], ['rascunho nulo', { n2: { versoes: [1], rascunho: null } }]]) {
      banco.transacao((tx) => (base ? tx.gravar('registro_tela', { id: 'prova.mapa', valor: base }) : tx.remover('registro_tela', 'prova.mapa')))
      const edita = (campo, v) => repos.telas.lembrar('prova.mapa', { ...doMapa(), n2: { versoes: [1], rascunho: { ...(doMapa()?.n2?.rascunho ?? padraoDe.rascunho), [campo]: v } } }, { n2: padraoDe })
      const um = anotando(() => edita('a', 2), 'a')
      const dois = anotando(() => edita('b', 2), 'b')
      um.desfazer()
      ok(igual(doMapa().n2.rascunho, { a: 1, b: 2 }), `mapa, ${nome}: desfazer o primeiro campo mantém o segundo`)
      dois.desfazer()
      const sozinho = anotando(() => edita('a', 3), 'a')
      sozinho.desfazer()
      ok(nome === 'registro novo' ? igual(doMapa()?.n2 ?? padraoDe, padraoDe) : igual(doMapa().n2?.rascunho ?? padraoDe.rascunho, padraoDe.rascunho), `mapa, ${nome}: desfazer os dois volta ao começo`)
    }
    banco.transacao((tx) => tx.gravar('registro_tela', { id: 'prova.mapa', valor: { n2: { versoes: [1], rascunho: null } } }))
    anotando(() => repos.telas.lembrar('prova.mapa', { n2: { versoes: [1], rascunho: { a: 5, b: 1 } } }, { n2: padraoDe }), 'a').desfazer()
    ok(igual(doMapa(), { n2: { versoes: [1], rascunho: null } }), 'desfazer a única edição devolve o registro como era, sem rascunho')

    // Mapa de retoques (`guias`, por id): a entrada nasce na primeira ação, e cada campo dela é uma mudança à parte.
    for (const base of [undefined, { guias: {} }, { guias: { g9: { paga: true } } }]) {
      banco.transacao((tx) => (base ? tx.gravar('registro_tela', { id: 'prova.retoques', valor: base }) : tx.remover('registro_tela', 'prova.retoques')))
      const agoraEh = () => banco.obter('registro_tela', 'prova.retoques')?.valor
      const retoca = (patch) => repos.telas.lembrar('prova.retoques', { ...agoraEh(), guias: { ...agoraEh()?.guias, g1: { ...agoraEh()?.guias?.g1, ...patch } } }, { guias: retoques() })
      const paga = anotando(() => retoca({ paga: true }), 'paga')
      retoca({ lida: true })
      paga.desfazer()
      ok(igual(agoraEh().guias.g1, { lida: true }) && igual(agoraEh().guias.g9, base?.guias.g9), `retoques, ${base ? JSON.stringify(base) : 'registro novo'}: desfazer um campo mantém o outro`)
    }

    // Papéis do contato no app: cada serviço tem o seu padrão, e o grupo nasce com a primeira escolha.
    const contatosDe = () => repos.clientes.obter(cli.id).extras.ficha.contatos
    const extrasDe = repos.clientes.obter(cli.id).extras
    const comPapel = (s, v) => repos.clientes.atualizar(cli.id, { extras: { ...extrasDe, ficha: { ...extrasDe.ficha, contatos: [{ id: 'ct:qa', nome: 'QA', papeis: { ...contatosDe()?.[0]?.papeis, [s]: v } }] } } })
    repos.clientes.atualizar(cli.id, { extras: { ...extrasDe, ficha: { ...extrasDe?.ficha, contatos: [{ id: 'ct:qa', nome: 'QA' }] } } })
    const papel = anotando(() => comPapel('contabil', 'RH'), 'papel')
    comPapel('bpo_financeiro', 'leitura')
    papel.desfazer()
    ok(igual(contatosDe()[0].papeis, { bpo_financeiro: 'leitura' }), 'papel de um serviço: desfazer mantém o do outro serviço')
    repos.clientes.atualizar(cli.id, { extras: extrasDe })

    // Criação: o item criado sai, menos se alguém mexeu nele; ler o aviso que a ação criou não é mexer.
    const cr = anotando(() => col.criar({ id: 'x9', nome: 'Novo', nota: 'n' }), 'criação')
    col.atualizar('x9', { nota: 'mexida' })
    ok(recusa(cr.desfazer) && col.obter('x9')?.nota === 'mexida', 'item criado e editado depois: recusa e fica')
    const nova = anotando(() => repos.tarefas.criar({ titulo: 'Tarefa do QA', cliente_id: cli.id, setor_id: 'fiscal', atividade_id: 'FIS-001', origem: 'pessoa', quem_conclui: 'pessoa', status: 'a_fazer', prioridade: 'normal', checklist: [], risco: false, ordem: 0 }), 'tarefa')
    repos.tarefas.atualizar(nova.resultado.id, { titulo: 'Tarefa mexida' })
    ok(recusa(nova.desfazer) && !!repos.tarefas.obter(nova.resultado.id), 'tarefa criada e editada depois: recusa e fica')
    const aviso = { id: 'av-qa', escritorio_id: 'esc-andrade', criado_em: '', atualizado_em: '', destinatario_tipo: 'todos', destinatario_ids: [], categoria: 'sistema', prioridade: 'normal', titulo: 'QA', publicada_por_tipo: 'sistema', lida_por: [], quando: 'agora' }
    const av = anotando(() => { repos.clientes.atualizar(cli.id, { nome: 'Com aviso' }); banco.transacao((tx) => tx.gravar('notificacao', aviso)) }, 'aviso')
    banco.transacao((tx) => tx.gravar('notificacao', { ...aviso, lida_por: ['u1'] }))
    av.desfazer()
    ok(repos.clientes.obter(cli.id).nome === cli.nome && !banco.obter('notificacao', 'av-qa'), 'ler o aviso que a ação criou não impede o desfazer, e o aviso sai')
    const semLinha = anotando(() => repos.bpo.rotinas.atualizar(r.id, { nome: 'Outra' }), 'rotina')
    repos.bpo.rotinas.excluir(r.id)
    let frase = ''
    try { semLinha.desfazer() } catch (e) { frase = e.message }
    ok(/foi excluído depois/.test(frase), `linha excluída: a recusa não manda acertar um campo que sumiu ("${frase}")`)
    const doCliente = anotando(() => col.atualizar('x1', { nome: 'De cliente' }, { texto: 'QA mudou', cliente_id: cli.id }), 'coleção')
    doCliente.desfazer()
    ok(banco.ler('evento').at(-1).cliente_id === cli.id, 'desfazer numa coleção registra o cliente da ação')

    // Conta que ainda não entrou: cancelar e desfazer não leva o que mudou na ficha.
    const equipe = await vite.ssrLoadModule('/src/nucleo/repositorios/equipe.ts')
    const { comoAtor: como } = await vite.ssrLoadModule('/src/nucleo/repositorios/contexto.ts')
    const adm = banco.ler('usuario').find((x) => x.papel === 'administrador' && x.situacao === 'ativo')
    const ctxAdm = { ator: { tipo: 'pessoa', perfil: { usuario_id: adm.id, nome: adm.nome, papel: 'administrador', vinculos: [], excecoes: [], carteira: [], carteira_ligada: false, modulos: banco.ler('assinatura')[0].modulos } }, origem: 'tela' }
    const id = 'u-qa'
    banco.transacao((tx) => {
      tx.gravar('usuario', { ...adm, id, papel: 'colaborador', email_login: 'qa@exemplo.com', situacao: 'convidado', extras: { sem_nome: true }, preferencias: {} })
      tx.gravar('convite', { id: 'cv-qa', tipo: 'usuario_escritorio', destino: 'qa@exemplo.com', papel_proposto: 'colaborador', expira_em: '2099-01-01T00:00:00Z', extras: { forma: 'codigo', codigo_hash: 'x', gerado_em: '2026-01-01T00:00:00Z', tentativas: 0 } })
    })
    como(ctxAdm, () => {
      const canc = anotando(() => equipe.cancelarContaPendente(id), 'conta', { conferir: () => equipe.conferirVoltaDoCodigo(id, 'desativado') })
      repos.usuarios.atualizar(id, { papel: 'gestor' })
      canc.desfazer()
      const u2 = banco.obter('usuario', id)
      ok(u2.situacao === 'convidado' && u2.papel === 'gestor' && !!equipe.codigoVigente(banco.ler('convite'), 'qa@exemplo.com'), 'cancelar a conta, mudar o papel e desfazer: a conta volta, o papel novo fica e o código vale')
      const rev = anotando(() => equipe.revogarCodigoAcesso(id), 'código', { conferir: () => equipe.conferirVoltaDoCodigo(id, 'convidado') })
      banco.transacao((tx) => tx.gravar('convite', { ...banco.obter('convite', 'cv-qa'), id: 'cv-qa2', recusado_em: null }))
      let motivo = ''
      try { rev.desfazer() } catch (e) { motivo = e.message }
      ok(/código novo/.test(motivo) && !!banco.obter('convite', 'cv-qa').recusado_em, 'revogar o código, gerar outro e desfazer: recusa, não ficam dois valendo')
      repos.usuarios.atualizar(id, { segundo_fator: true, extras: { ...banco.obter('usuario', id).extras, verificacao: { codigos: ['h'], ligada_em: 'x' } } })
      const red = anotando(() => equipe.redefinirVerificacao(id), 'verificação')
      repos.usuarios.atualizar(id, { papel: 'colaborador' })
      red.desfazer()
      const u3 = banco.obter('usuario', id)
      ok(u3.segundo_fator && u3.extras.verificacao?.codigos[0] === 'h' && u3.papel === 'colaborador', 'redefinir a verificação, mudar o papel e desfazer: ela volta, o papel fica')
    })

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
