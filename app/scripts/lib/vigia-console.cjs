// Carregado pela suíte antes de cada roteiro (`node --require`): escuta o console de toda página que o roteiro abre e
// faz um erro contar como falha, com o endereço da tela. Os avisos do React (chave repetida, estado mudado durante o
// desenho) só existem no servidor de desenvolvimento: `npm run suite -- --dev` roda tudo nele.
const { chromium } = require('playwright')

/** O que o próprio navegador escreve quando um arquivo não carrega: o roteiro é que diz se devia ter carregado. */
const DO_NAVEGADOR = /^Failed to load resource/
const vistos = new Map()
const anotar = (texto, tela) => {
  if (DO_NAVEGADOR.test(texto)) return
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean)
  const chave = `${linhas[0]} ${linhas.find((l) => /^at |^</.test(l)) ?? ''}`.slice(0, 500)
  const antes = vistos.get(chave)
  vistos.set(chave, { vezes: (antes?.vezes ?? 0) + 1, tela: antes?.tela ?? tela })
}
const escutar = (contexto) => {
  contexto.on('console', (m) => m.type() === 'error' && anotar(m.text(), (m.page()?.url() ?? '').replace(/^https?:\/\/[^/]+/, '')))
  return contexto
}

const abrir = chromium.launch.bind(chromium)
chromium.launch = async (...args) => {
  const navegador = await abrir(...args)
  const novoContexto = navegador.newContext.bind(navegador)
  navegador.newContext = async (...a) => escutar(await novoContexto(...a))
  navegador.newPage = async (...a) => {
    // Como o Playwright faz: a página sozinha é dona do contexto, e fechá-la o fecha.
    const contexto = await navegador.newContext(...a)
    const pagina = await contexto.newPage()
    const fechar = pagina.close.bind(pagina)
    pagina.close = async (...b) => (await fechar(...b), await contexto.close())
    return pagina
  }
  return navegador
}

process.on('exit', () => {
  for (const [texto, { vezes, tela }] of vistos) console.log(`FALHA erro no console${vezes > 1 ? ` (${vezes} vezes)` : ''}, em ${tela}: ${texto}`)
  if (vistos.size && !process.exitCode) process.exitCode = 1
})
