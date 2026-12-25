// Vigia do "Desfazer": carregada antes de um roteiro (`node --require`), confere cada
// ação que oferece "Desfazer" na hora em que ela acontece, com as linhas de verdade:
//   1. muda OUTRA coisa em cada linha que a ação mexeu (em cada nível: a linha, o grupo
//      dentro dela, o item da lista, a entrada do mapa), desfaz e confere: a ação voltou
//      inteira e a outra coisa ficou;
//      na mesma linha entra também um campo de verdade, que a ação não tocou;
//   2. desfaz as duas, nas duas ordens, e a linha inteira tem de ser a de antes, sem chave sobrando;
//   3. mexe no que a ação criou e confere que o desfazer o deixa lá e avisa;
//   4. depois da ação, a coisa é enviada (a situação dela muda) e o desfazer recusa dizendo "já foi enviado", sem mexer;
//   5. todo campo que a ação muda tem nome para a recusa dizer (src/nucleo/repositorios/rotulos.ts);
//   6. repõe o banco, e o roteiro segue sem saber.
// Ação que oferece "Desfazer" e não gravou nada é falha.
// Escreve uma linha por ação em $QA_DESFAZER (jsonl). Ver scripts/qa-desfazer.cjs.
const fs = require('fs')
const path = require('path')

const naPagina = () => {
  if (window.__provaDesfazer) return
  const objeto = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
  const MARCA = '__qa'
  // Grupos que são uma coisa só (a reprogramação, a aprovação de uma resposta): existem ou não, ninguém muda um pedaço.
  const UMA_COISA_SO = /\.(?:reprogramada|aprovada)$/
  const vazio = (v) => (v ?? null) === null
  const semMarca = (v) => (Array.isArray(v) ? v.map(semMarca) : objeto(v) ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (k === MARCA || k === 'atualizado_em' || x === undefined ? [] : [[k, semMarca(x)]]))) : v)
  /** O que a tela mostrava na chave: a do valor inicial, ou `{}` num mapa de retoques (`retoques()`, em diario.ts). */
  const mostrada = (v, k) => (objeto(v) ? (v[k] ?? (Symbol.for('heild:retoques') in v ? {} : undefined)) : undefined)
  /** Voltou ao que era? O grupo que só existe por causa da marca vale pelo que a tela mostrava ali (`mostrava`) ou vazio. */
  function mesmo(era, ficou, mostrava) {
    if (vazio(era)) return vazio(ficou) || (!vazio(mostrava) && mesmo(mostrava, ficou)) || (objeto(ficou) && Object.values(ficou).every((x) => mesmo(null, x)))
    if (Array.isArray(era)) return Array.isArray(ficou) && era.length === ficou.length && era.every((x, i) => mesmo(x, ficou[i]))
    if (objeto(era)) return objeto(ficou) && [...new Set([...Object.keys(era), ...Object.keys(ficou)])].every((k) => mesmo(era[k], ficou[k], mostrada(mostrava, k)))
    return Object.is(era, ficou)
  }
  /** A primeira diferença, para o recado. */
  function onde(era, ficou, caminho = '') {
    if (objeto(era) && objeto(ficou)) for (const k of new Set([...Object.keys(era), ...Object.keys(ficou)])) if (!mesmo(era[k], ficou[k])) return onde(era[k], ficou[k], `${caminho}.${k}`)
    return `${caminho}: era ${JSON.stringify(era)?.slice(0, 120)}, ficou ${JSON.stringify(ficou)?.slice(0, 120)}`
  }

  /** Põe a marca em todo objeto que já existia antes da ação; devolve também onde a ação criou um grupo. */
  function marcar(antes, depois, caminho, nasceram, inicial) {
    if (Array.isArray(depois)) {
      const de = new Map((Array.isArray(antes) ? antes : []).filter((x) => objeto(x) && x.id).map((x) => [x.id, x]))
      return depois.map((x) => (objeto(x) && x.id && de.has(x.id) ? marcar(de.get(x.id), x, `${caminho}[${x.id}]`, nasceram) : x))
    }
    if (!objeto(depois)) return depois
    // As sacolas de campos soltos (SACOLAS, em diario.ts) podem nascer com a ação: sobrar um campo é seguro.
    const base = objeto(antes) ? antes : objeto(inicial) ? inicial : /\.(?:extras|configuracao|entrega|s09|papeis)$/.test(caminho) ? {} : null
    if (!base) {
      nasceram.push(caminho)
      return depois
    }
    return { ...Object.fromEntries(Object.entries(depois).map(([k, v]) => [k, marcar(base[k], v, `${caminho}.${k}`, nasceram, mostrada(inicial, k))])), [MARCA]: 1 }
  }
  const contar = (v, f) => (Array.isArray(v) ? v.reduce((s, x) => s + contar(x, f), 0) : (f(v) ? 1 : 0) + (objeto(v) ? Object.values(v).reduce((s, x) => s + contar(x, f), 0) : 0))
  const marcas = (v) => contar(v, (x) => objeto(x) && x[MARCA])

  /**
   * Muda um campo de verdade, que a ação não tocou, na mesma linha (ou no mesmo item): o texto ganha um sufixo, o
   * número soma um, o sim vira não. Fora ids, datas, controle e o que diz de quem é a linha. Devolve onde mexeu, ou
   * nada se não houver um.
   */
  const NAO_MUDA = /(?:^|_)(?:id|ids|em|por|tipo|tabela|status|situacao|papel|modo|chave|codigo|hash|versao)$|^__/
  const muda = {
    string: (v) => v && !/^\d{4}-\d{2}/.test(v) && `${v} (outra pessoa)`,
    number: (v) => v + 1,
    boolean: (v) => !v,
  }
  function mudarCampoReal(antes, linha, caminho = []) {
    if (!objeto(antes) || !objeto(linha)) return null
    for (const tipo of ['string', 'number', 'boolean']) {
      const k = Object.keys(linha).find((k) => !NAO_MUDA.test(k) && typeof linha[k] === tipo && antes[k] === linha[k] && (tipo !== 'string' || muda.string(linha[k])))
      if (!k) continue
      const r = { caminho: [...caminho, k], de: linha[k], para: muda[tipo](linha[k]) }
      linha[k] = r.para
      return r
    }
    for (const [k, v] of Object.entries(linha)) {
      const era = antes[k]
      const dentro = Array.isArray(v) ? v.map((x) => [objeto(x) && x.id && Array.isArray(era) ? era.find((y) => y?.id === x.id) : undefined, x, [k, { id: x?.id }]]) : [[era, v, [k]]]
      // Primeiro o item que a ação mudou: é nele que a outra mudança pode se perder.
      for (const [a, x, onde] of dentro.sort((m, n) => Number(mesmo(m[0], semMarca(m[1]))) - Number(mesmo(n[0], semMarca(n[1]))))) {
        const r = mudarCampoReal(a, x, [...caminho, ...onde])
        if (r) return r
      }
    }
    return null
  }
  /**
   * Envia a coisa que a ação mexeu: a situação dela, que a ação não tocou, vira "enviado". Numa lista com id, a coisa é
   * o item. Devolve onde, ou nada quando a coisa não tem situação.
   */
  const SITUACAO = ['situacao', 'status', 'etapa']
  function enviar(antes, depois, caminho) {
    if (Array.isArray(depois)) {
      const de = new Map((Array.isArray(antes) ? antes : []).filter((x) => objeto(x) && x.id).map((x) => [x.id, x]))
      for (const x of depois) if (objeto(x) && x.id && (!de.has(x.id) || !mesmo(de.get(x.id), x))) {
        const r = enviar(de.get(x.id) ?? x, x, `${caminho}[]`)
        if (r) return r
      }
      return null
    }
    if (!objeto(depois)) return null
    const k = SITUACAO.find((k) => typeof depois[k] === 'string' && (!objeto(antes) || antes[k] === depois[k]))
    if (k) {
      depois[k] = 'enviado'
      return `${caminho}.${k}`
    }
    if (objeto(antes)) for (const [k, v] of Object.entries(depois)) if (!mesmo(antes[k], v)) {
      const r = enviar(antes[k], v, `${caminho}.${k}`)
      if (r) return r
    }
    return null
  }
  const passo = (v, c) => (typeof c === 'object' ? (Array.isArray(v) ? v.find((x) => x?.id === c.id) : undefined) : v?.[c])
  const valorEm = (linha, caminho) => caminho.reduce(passo, linha)
  /** A linha com o campo de verdade de volta ao que era, para comparar o resto. */
  const semReal = (linha, real) => {
    if (!real || !linha) return linha
    const copia = structuredClone(linha)
    const dono = valorEm(copia, real.caminho.slice(0, -1))
    if (dono) dono[real.caminho.at(-1)] = real.de
    return copia
  }
  const nomeDoCaminho = (c) => c.map((x) => (typeof x === 'object' ? '[]' : x)).join('.')

  /** A linha inteira, para comparar com a de antes: chave ausente é diferente de chave vazia. */
  const inteira = (l) => JSON.stringify(l, (k, v) => (k === 'atualizado_em' || k === 'versao' ? undefined : objeto(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v)) ?? 'nada'

  /** A primeira diferença exata: chave ausente e chave vazia são coisas diferentes. */
  function exato(a, b, c = '') {
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return `${c}: eram ${a.length} itens, ficaram ${b.length}`
    if (typeof a === 'object' && typeof b === 'object' && a && b) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (k !== 'atualizado_em' && JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
        const d = exato(a[k], b[k], `${c}.${k}`)
        if (d) return d
      }
      return ''
    }
    return `${c}: era ${JSON.stringify(a)}, ficou ${JSON.stringify(b)?.slice(0, 120)}`
  }
  window.__provaDesfazer = (p) => {
    const { ponto, oQue, preferencia } = p
    const r = { ponto, oQue, rota: location.hash, linhas: [], falhas: [], nasceram: [], reais: [] }
    try {
      if (preferencia) provarPreferencia(p, r)
      else provarLinhas(p, r)
    } catch (e) {
      r.falhas.push(`a prova quebrou: ${e.stack}`)
    }
    window.__registrarProva?.(JSON.stringify(r))
  }

  /** O arranjo dos widgets: outro widget muda de tamanho no meio, e fica. */
  function provarPreferencia({ preferencia: { chave, antes, depois, ler, gravar }, desfazer }, r) {
    r.linhas.push(`preferencia:${chave}`)
    const foto = ler()
    const outro = depois.find((x) => antes.some((y) => y.id === x.id && JSON.stringify(y) === JSON.stringify(x)))
    if (JSON.stringify(antes) === JSON.stringify(depois)) r.falhas.push('a ação ofereceu "Desfazer" e não mudou nada')
    try {
      if (outro) gravar(depois.map((x) => (x.id === outro.id ? { ...x, [MARCA]: 1 } : x)))
      const dito = desfazer()
      const ficou = ler() ?? antes
      if (dito) r.falhas.push(`outra coisa mudou e uma parte não voltou: ${dito}`)
      if (outro && !ficou.find((x) => x.id === outro.id)?.[MARCA]) r.falhas.push('o desfazer apagou a outra mudança')
      if (JSON.stringify(ficou.map(({ [MARCA]: _, ...x }) => x)) !== JSON.stringify(antes)) r.falhas.push('o arranjo não voltou ao que era')
    } catch (e) {
      r.falhas.push(`outra coisa mudou e o desfazer recusou: ${e.message}`)
    } finally {
      gravar(foto)
    }
  }

  function provarLinhas({ mudancas, banco, desfazer, anotarOutra, semRotulo, repor: valeDeNovo }, r) {
    r.linhas = mudancas.map((m) => `${m.tabela}:${m.id}`)
    if (!mudancas.length) return void r.falhas.push('a ação ofereceu "Desfazer" e não gravou nada')
    const eventos = banco.ler('evento').length
    const foto = mudancas.map((m) => [m, banco.obter(m.tabela, m.id)])
    const repor = () => {
      // A ação segue valendo depois da prova.
      valeDeNovo()
      banco.transacao((tx) => {
        for (const [m, linha] of foto) if (linha) tx.gravar(m.tabela, linha)
        else if (tx.obter(m.tabela, m.id)) tx.remover(m.tabela, m.id)
        for (const e of tx.ler('evento').slice(eventos)) tx.remover('evento', e.id)
      })
    }
    /** O que o desfazer disse: `null`, voltou tudo. */
    const tentar = (f) => {
      try {
        const dito = f()
        return dito && `uma parte não voltou: ${dito}`
      } catch (e) {
        return `recusou: ${e.message}`
      }
    }
    const deTela = (m) => m.tabela === 'registro_tela'
    /** A outra mudança: a marca em cada nível e, com `real`, um campo de verdade da mesma linha. */
    let mexidas = 0
    const outraMudanca = (real, postas) => () =>
      banco.transacao((tx) => {
        for (const m of mudancas) {
          if (!m.depois || (!m.antes && m.inicial === undefined)) continue
          const nasceram = []
          // Do estado de tela, a mudança é no valor: a linha é só a caixa onde ele mora.
          const linha = structuredClone(deTela(m) ? { ...m.depois, valor: marcar(m.antes ? m.antes.valor : m.inicial, m.depois.valor, '.valor', nasceram, m.inicial) } : marcar(m.antes, m.depois, '', nasceram, m.padrao))
          r.nasceram.push(...nasceram.map((c) => `${m.tabela}:${m.id}${c}`))
          const campo = real ? mudarCampoReal(deTela(m) ? { valor: m.antes?.valor ?? m.inicial } : m.antes, linha) : null
          if (campo) r.reais.push(`${m.tabela}.${nomeDoCaminho(campo.caminho)}`)
          postas?.set(m, { marcas: marcas(linha), campo })
          if (!marcas(linha) && !campo) continue
          mexidas++
          tx.gravar(m.tabela, linha)
        }
      })
    try {
      // 1. Outra coisa mudou em cada linha que já existia: a ação volta inteira, e a outra coisa fica.
      const postas = new Map()
      outraMudanca(true, postas)()
      const recusa = tentar(desfazer)
      if (recusa) r.falhas.push(`outra coisa mudou na mesma linha e o desfazer ${recusa}`)
      else
        for (const m of mudancas) {
          const agora = banco.obter(m.tabela, m.id)
          const nome = `${m.tabela}:${m.id}`
          if (!m.antes && m.inicial === undefined) {
            if (agora) r.falhas.push(`${nome}: a ação criou a linha e ela ficou`)
            continue
          }
          const p = postas.get(m)
          const limpa = semReal(agora, p?.campo)
          const [era, ficou] = m.antes ? [semMarca(m.antes), semMarca(limpa)] : [semMarca(m.inicial), semMarca(limpa ? limpa.valor : m.inicial)]
          if (!mesmo(era, ficou, m.antes ? (deTela(m) ? { valor: m.inicial } : m.padrao) : m.inicial)) r.falhas.push(`${nome}: não voltou ao que era${onde(era, ficou)}`)
          // O item que a ação tirou volta sem a marca; o resto tem de continuar marcado.
          if (p?.marcas && marcas(agora) < p.marcas) r.falhas.push(`${nome}: o desfazer apagou a outra mudança (${marcas(agora)} de ${p.marcas} marcas)`)
          if (p?.campo && valorEm(agora, p.campo.caminho) !== p.campo.para) r.falhas.push(`${nome}: o desfazer apagou a mudança feita num campo de verdade (${nomeDoCaminho(p.campo.caminho)})`)
        }
      repor()

      // 2. As duas voltam, em qualquer ordem: a linha inteira é a de antes, sem nada sobrando (rascunho, marca, chave vazia).
      if (mexidas) for (const [ordem, primeiro] of [['a ação e depois a outra', 0], ['a outra e depois a ação', 1]]) {
        const outra = anotarOutra(outraMudanca(false))
        const duas = primeiro ? [outra, desfazer] : [desfazer, outra]
        const recusas = duas.map(tentar).filter(Boolean)
        if (recusas.length) r.falhas.push(`desfazer ${ordem}: ${recusas[0]}`)
        else
          for (const m of mudancas) {
            const [era, ficou] = [inteira(m.antes), inteira(banco.obter(m.tabela, m.id))]
            if (era !== ficou) r.falhas.push(`desfazer ${ordem}: sobrou algo em ${m.tabela}:${m.id}${era !== 'nada' && ficou !== 'nada' ? exato(JSON.parse(era), JSON.parse(ficou)) : `: era ${era.slice(0, 80)}, ficou ${m.inicial === undefined ? ficou.slice(0, 160) : exato(m.inicial, banco.obter(m.tabela, m.id)?.valor)}`}`)
          }
        repor()
      }

      // 3. O que a ação criou e alguém mexeu depois não sai.
      const criadas = mudancas.filter((m) => m.depois && !m.antes && m.inicial === undefined && m.tabela !== 'notificacao')
      if (criadas.length) {
        banco.transacao((tx) => tx.gravar(criadas[0].tabela, { ...criadas[0].depois, [MARCA]: 1 }))
        const dito = tentar(desfazer)
        if (!banco.obter(criadas[0].tabela, criadas[0].id)) r.falhas.push(`${criadas[0].tabela}:${criadas[0].id}: criada pela ação, mexida depois, e o desfazer levou embora`)
        if (!dito) r.falhas.push(`${criadas[0].tabela}:${criadas[0].id}: ficou, e o desfazer não avisou`)
        repor()
      }
      // 4. O ato que consome a edição: a mesma coisa é enviada depois, e o desfazer diz isso.
      r.consome = []
      for (const m of mudancas) {
        if (!m.depois || m.tabela === 'notificacao') continue
        const linha = structuredClone(m.depois)
        const onde = enviar(deTela(m) ? (m.antes ? m.antes.valor : m.inicial) : m.antes, deTela(m) ? linha.valor : linha, '')
        if (!onde) continue
        r.consome.push(`${m.tabela}${deTela(m) ? `:${m.id}` : ''}${onde}`)
        banco.transacao((tx) => tx.gravar(m.tabela, linha))
        const dito = tentar(desfazer)
        if (!/[Ii]sto já foi enviado/.test(dito ?? '')) r.falhas.push(`${m.tabela}:${m.id}${onde}: enviado depois da ação, e o desfazer disse: ${dito ?? 'nada (voltou tudo)'}`)
        else if (inteira(banco.obter(m.tabela, m.id)) !== inteira(linha)) r.falhas.push(`${m.tabela}:${m.id}${onde}: enviado depois da ação, e o desfazer mexeu nele`)
        repor()
      }
      // 5. O campo que mudou tem nome.
      for (const c of semRotulo?.() ?? []) r.falhas.push(`campo sem nome para a recusa dizer: ${c} (src/nucleo/repositorios/rotulos.ts)`)
      // O grupo que nasceu com a ação e recusa se alguém mexer nele: certo só para o que é uma coisa só.
      r.nasceram = [...new Set(r.nasceram)]
      r.reais = [...new Set(r.reais)]
      for (const c of r.nasceram) if (!UMA_COISA_SO.test(c)) r.falhas.push(`${c}: nasceu com a ação e quem grava não disse o que a tela mostrava ali (\`padrao\` ou \`inicial\`): uma mudança depois faria o desfazer recusar`)
    } finally {
      repor()
    }
  }
}

const arquivo = process.env.QA_DESFAZER
if (arquivo) {
  const { chromium } = require('./navegador.cjs')
  const abrir = chromium.launch.bind(chromium)
  const preparar = async (alvo) => {
    await alvo.exposeBinding('__registrarProva', (_, linha) => fs.appendFileSync(arquivo, JSON.stringify({ roteiro: path.basename(process.argv[1], '.cjs'), ...JSON.parse(linha) }) + '\n')).catch(() => {})
    await alvo.addInitScript(naPagina)
  }
  chromium.launch = async (...a) => {
    const navegador = await abrir(...a)
    const contexto = navegador.newContext.bind(navegador)
    const pagina = navegador.newPage.bind(navegador)
    navegador.newContext = async (...x) => {
      const c = await contexto(...x)
      await preparar(c)
      return c
    }
    navegador.newPage = async (...x) => {
      const p = await pagina(...x)
      await preparar(p)
      return p
    }
    return navegador
  }
}
module.exports = { naPagina }
