// Esperas que se ajustam à máquina: numa máquina carregada, a tela responde
// depois da pausa fixa, e um roteiro que só conta milissegundos falha por tempo.

/**
 * Prepara a página, antes do primeiro `goto`, e devolve:
 *   espera(ms)      a pausa de sempre e, depois dela, até a tela parar de mudar (no máximo 3 s a mais);
 *   ate(fn, prazo)  repete `fn` até dar verdadeiro; devolve se deu. Para o que tem resultado certo:
 *                   a contagem que cai, a resposta do integrante que chega;
 *   acionar(botao)  aciona pelo teclado (foco e Enter): não depende dos avisos do canto, que por alguns
 *                   segundos cobrem as ações da direita;
 *   recarregar(ms)  recarrega depois de o banco local gravar (ele grava com 120 ms de atraso).
 */
async function esperasDe(p) {
  await p.addInitScript(() => {
    window.__mudancas = 0
    new MutationObserver(() => window.__mudancas++).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  // No meio de uma navegação não há página para ler: conta como mudança.
  const mudancas = () => p.evaluate(() => window.__mudancas).catch(() => NaN)

  const espera = async (ms = 400) => {
    await p.waitForTimeout(ms)
    const fim = Date.now() + 3000
    for (let antes = await mudancas(); Date.now() < fim; ) {
      await p.waitForTimeout(100)
      const agora = await mudancas()
      if (agora === antes) return
      antes = agora
    }
  }

  const ate = async (fn, prazo = 15000) => {
    const fim = Date.now() + prazo
    for (;;) {
      if (await fn()) return true
      if (Date.now() > fim) return false
      await p.waitForTimeout(100)
    }
  }

  const recarregar = async (ms = 1200) => {
    await espera(400)
    await p.reload()
    await espera(ms)
  }

  const acionar = (botao) => botao.press('Enter')

  return { espera, ate, recarregar, acionar }
}

/**
 * A página passa a viver em `quando`, e o tempo continua a correr no passo normal, também depois de recarregar.
 * No lugar do `clock.install` do Playwright, que troca os cronômetros da página: numa máquina carregada eles
 * se arrastam, os avisos do canto não somem e cobrem o botão que o roteiro vai clicar.
 */
async function deslocarRelogio(p, quando) {
  await p.addInitScript((alvo) => {
    const Original = Date
    const chave = 'roteiro-desvio-do-relogio'
    const desvio = Number(sessionStorage.getItem(chave)) || alvo - Original.now()
    sessionStorage.setItem(chave, String(desvio))
    window.Date = class extends Original {
      constructor(...a) {
        if (a.length) super(...a)
        else super(Original.now() + desvio)
      }
      static now() {
        return Original.now() + desvio
      }
    }
  }, new Date(quando).getTime())
}

module.exports = { esperasDe, deslocarRelogio }
