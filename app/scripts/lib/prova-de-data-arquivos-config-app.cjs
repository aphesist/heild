// Prova de data das telas de Arquivos, Configurações, implantação e app do cliente:
// o "hoje" da demonstração é 18/11/2026, então nada do que aparece pode mudar com o
// relógio da máquina. Cada rota é lida com o relógio nesse dia e adiantado, e o texto
// tem de ser o mesmo. A lista entra no `prova-de-data.cjs` comum.
const rotas = ['arquivos/pastas', 'arquivos/recentes', ...['escritorio', 'usuarios', 'armazenamento', 'tema', 'integrantes', 'assinatura', 'conectores', 'permissoes'].map((a) => `config/${a}`)].map((r) => `#/${r}`)
const rotasApp = ['inicio', 'pendencias', 'documentos', 'pedidos', 'assinaturas', 'financeiro', 'avisos', 'mais', 'conversa', 'agenda', 'empresa', 'servicos'].map((a) => `#/app/${a}`)

// Telas com seções: cada uma é lida também.
const secoes = { '#/config/conectores': ['Cofre', 'Saúde das rotinas', 'Custo e teto', 'Cobertura por cliente', 'Auditoria mensal'] }
// Hora do próprio registro (carimbo de gravação) segue o relógio, e pode.
const carimbo = /^\d{2}:\d{2} · Entrou no app/

const relogios = {
  demonstracao: '2026-11-18T10:00:00-03:00',
  adiantado: '2027-06-15T10:00:00-03:00',
  // De noite: pega o que ainda decide horário (expediente, silêncio) pela hora da máquina.
  noite: '2027-06-15T22:30:00-03:00',
}

/** Texto de cada rota com o relógio do navegador parado em `quando`. */
async function lerRotas(browser, base, quando, { entrar, entrarApp }) {
  const contexto = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/Sao_Paulo' })
  const p = await contexto.newPage()
  p.setDefaultTimeout(15000)
  await p.clock.setFixedTime(new Date(quando))
  await entrar(p, base)
  const textos = {}
  const texto = () => p.evaluate(() => document.querySelector('#root').innerText)
  const ler = async (rota) => {
    await p.goto(base + rota)
    await p.waitForTimeout(1500)
    textos[rota] = await texto()
    for (const secao of secoes[rota] ?? []) {
      await p.getByRole('button', { name: new RegExp(`^${secao}`) }).first().click()
      await p.waitForTimeout(600)
      textos[`${rota} › ${secao}`] = await texto()
    }
  }
  for (const rota of rotas) await ler(rota)
  await entrarApp(p, base)
  for (const rota of rotasApp) await ler(rota)
  await contexto.close()
  return textos
}

/** Linhas que aparecem com um relógio e não com o outro. */
function diferencas(a, b) {
  const linhas = (t) => t.split('\n').map((l) => l.trim()).filter((l) => l && !carimbo.test(l))
  const falta = (de, em) => {
    const resto = [...em]
    return de.filter((l) => {
      const i = resto.indexOf(l)
      if (i < 0) return true
      resto.splice(i, 1)
      return false
    })
  }
  const A = linhas(a)
  const B = linhas(b)
  return { some: falta(A, B), aparece: falta(B, A) }
}

module.exports = { rotas, rotasApp, secoes, relogios, lerRotas, diferencas }
