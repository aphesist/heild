// Vigia do "Desfazer": carregada antes de um roteiro (`node --require`), confere cada
// ação que oferece "Desfazer" na hora em que ela acontece, com as linhas de verdade:
//   1. muda OUTRA coisa em cada linha que a ação mexeu (em cada nível: a linha, o grupo
//      dentro dela, o item da lista, a entrada do mapa), desfaz e confere: a ação voltou
//      inteira e a outra coisa ficou;
//   2. mexe no que a ação criou e confere que o desfazer recusa, sem mudar nada;
//   3. repõe o banco, e o roteiro segue sem saber.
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
  const marcas = (v) => (Array.isArray(v) ? v.reduce((s, x) => s + marcas(x), 0) : objeto(v) ? (v[MARCA] ? 1 : 0) + Object.values(v).reduce((s, x) => s + marcas(x), 0) : 0)

  window.__provaDesfazer = ({ mudancas, oQue, banco, desfazer }) => {
    const r = { oQue, rota: location.hash, linhas: mudancas.map((m) => `${m.tabela}:${m.id}`), falhas: [], nasceram: [] }
    const eventos = banco.ler('evento').length
    const foto = mudancas.map((m) => [m, banco.obter(m.tabela, m.id)])
    const repor = () =>
      banco.transacao((tx) => {
        for (const [m, linha] of foto) if (linha) tx.gravar(m.tabela, linha)
        else if (tx.obter(m.tabela, m.id)) tx.remover(m.tabela, m.id)
        for (const e of tx.ler('evento').slice(eventos)) tx.remover('evento', e.id)
      })
    const tentar = () => {
      try {
        desfazer()
        return null
      } catch (e) {
        return e.message
      }
    }
    try {
      // 1. Outra coisa mudou em cada linha que já existia.
      const postas = new Map()
      banco.transacao((tx) => {
        for (const m of mudancas) {
          if (!m.depois || (!m.antes && m.inicial === undefined)) continue
          const nasceram = []
          const deTela = m.tabela === 'registro_tela'
          const linha = m.antes ? marcar(m.antes, m.depois, '', nasceram, deTela ? { valor: m.inicial } : m.padrao) : { ...m.depois, valor: marcar(m.inicial, m.depois.valor, '.valor', nasceram, m.inicial) }
          r.nasceram.push(...nasceram.map((c) => `${m.tabela}:${m.id}${c}`))
          postas.set(m, marcas(linha))
          tx.gravar(m.tabela, linha)
        }
      })
      const recusa = tentar()
      if (recusa) r.falhas.push(`outra coisa mudou na mesma linha e o desfazer recusou: ${recusa}`)
      else
        for (const m of mudancas) {
          const agora = banco.obter(m.tabela, m.id)
          const nome = `${m.tabela}:${m.id}`
          if (!m.antes && m.inicial === undefined) {
            if (agora) r.falhas.push(`${nome}: a ação criou a linha e ela ficou`)
            continue
          }
          const [era, ficou] = m.antes ? [semMarca(m.antes), semMarca(agora)] : [semMarca(m.inicial), semMarca(agora ? agora.valor : m.inicial)]
          if (!mesmo(era, ficou, m.antes ? (m.tabela === 'registro_tela' ? { valor: m.inicial } : m.padrao) : m.inicial)) r.falhas.push(`${nome}: não voltou ao que era${onde(era, ficou)}`)
          // O item que a ação tirou volta sem a marca; o resto tem de continuar marcado.
          if (postas.get(m) && marcas(agora) < postas.get(m)) r.falhas.push(`${nome}: o desfazer apagou a outra mudança (${marcas(agora)} de ${postas.get(m)} marcas)`)
        }
      repor()

      // 2. O que a ação criou e alguém mexeu depois não sai.
      const criadas = mudancas.filter((m) => m.depois && !m.antes && m.inicial === undefined && m.tabela !== 'notificacao')
      if (criadas.length) {
        banco.transacao((tx) => tx.gravar(criadas[0].tabela, { ...criadas[0].depois, [MARCA]: 1 }))
        if (!tentar()) r.falhas.push(`${criadas[0].tabela}:${criadas[0].id}: criada pela ação, mexida depois, e o desfazer levou embora`)
        repor()
      }
      // O grupo que nasceu com a ação e recusa se alguém mexer nele: certo só para o que é uma coisa só.
      for (const c of new Set(r.nasceram)) if (!UMA_COISA_SO.test(c)) r.falhas.push(`${c}: nasceu com a ação e quem grava não disse o que a tela mostrava ali (\`padrao\` ou \`inicial\`): uma mudança depois faria o desfazer recusar`)
    } catch (e) {
      r.falhas.push(`a prova quebrou: ${e.stack}`)
    } finally {
      repor()
    }
    window.__registrarProva?.(JSON.stringify(r))
  }
}

const arquivo = process.env.QA_DESFAZER
if (arquivo) {
  const { chromium } = require('playwright')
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
