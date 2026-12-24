// O roteiro do app do cliente (`s10-app-cliente.cjs`) conferindo cada escrita dele na conta DELE (BE-SYNC).
// No modo api o app ainda grava com o acesso do escritório: não há login do cliente. Aqui, o que sai da fila em nome
// da pessoa do cliente vai antes ao servidor com o token da empresa dela e `validar_apenas`, que passa pelas mesmas
// conferências sem gravar. O que ele recusaria tem de estar na lista abaixo, com quem vai abrir; a gravação segue como hoje.
// Só no modo api: `node scripts/suite-tela.cjs --modo=api --so=app-conta-do-cliente`.
const ESC = 'esc-andrade'
/** `rota codigo tabelas-ou-operacao`: o que falta para o login próprio. O que passar a entrar sai daqui. */
const FALTA = {
  'linhas FORA_DO_APP_CLIENTE conversa,mensagem': 'a mensagem que atualiza a conversa (#67)',
  'documentos.atualizar FORA_DO_APP_CLIENTE': 'viu e baixou o documento (#68)',
  'linhas FORA_DO_APP_CLIENTE': 'a linha do tempo (#68)',
  'linhas FORA_DO_APP_CLIENTE mensagem_integrante': 'a demonstração faz pelo escritório: o cartão no chat do integrante',
  'linhas FORA_DO_APP_CLIENTE item_fila': 'a demonstração faz pelo escritório: a fila do integrante',
  'tela.lembrar NEGADO fin': 'a contestação da cobrança, estado de tela do Financeiro (#64)',
}

const api = process.env.URL_API
const vistas = new Map()
let doCliente = 0
const tokens = new Map()
const entrar = (pedido) => {
  const k = JSON.stringify(pedido)
  if (!tokens.has(k)) tokens.set(k, fetch(`${api}/v1/auth/demonstracao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escritorio_id: ESC, ...pedido }) }).then(async (r) => (await r.json()).token))
  return tokens.get(k)
}
/** Quem escreveu, pelo item da fila da tela (a chave de idempotência é a dele). */
const quemEscreveu = (pagina, chave) =>
  pagina.evaluate((chave) => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k.startsWith('heild:fila-api:')) continue
      const x = JSON.parse(localStorage.getItem(k)).find((x) => x.chave === chave)
      if (x) return { ...x.ator, empresa: document.querySelector('[aria-label="Trocar empresa"] .font-medium')?.textContent }
    }
    return null
  }, chave)
const nome = (url, corpo, codigo) => {
  const c = corpo.comando
  if (!c) return `${url.split('/').pop()} ${codigo}${corpo.chave ? ` ${corpo.chave.split('.')[0].split(':')[0]}` : ''}`
  const tabelas = [...new Set((c.gravar ?? []).map((g) => g.tabela))].filter((t) => t !== 'evento').sort().join(',')
  return `${c.tipo === 'linhas' ? 'linhas' : c.operacao} ${codigo}${tabelas ? ` ${tabelas}` : ''}`
}

/** Chamado pelo roteiro antes de abrir o app. */
async function comContaDoCliente(p) {
  await p.route(/\/v1\/(ferramentas|operacoes)/, async (rota) => {
    const q = rota.request()
    const chave = q.headers()['idempotency-key']
    const quem = q.method() === 'POST' && chave ? await quemEscreveu(p, chave).catch(() => null) : null
    if (quem?.tipo !== 'pessoa_cliente') return rota.fallback()
    const empresa = { 'Padaria Pão Quente ME': 'c2' }[quem.empresa] ?? quem.cliente_id
    if (!empresa) return rota.fallback()
    doCliente++
    const token = await entrar({ cliente_id: empresa, nome: quem.nome })
    const corpo = JSON.parse(q.postData())
    const r = await fetch(q.url(), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...corpo, validar_apenas: true }) })
    const resposta = await r.json().catch(() => ({}))
    const recusa = r.status >= 400 ? resposta : resposta.resultado === 'validado' ? resposta.erros?.[0] : { codigo: 'NAO_VALIDOU' }
    if (recusa) {
      const k = nome(q.url(), corpo, recusa.codigo ?? r.status)
      vistas.set(k, { n: (vistas.get(k)?.n ?? 0) + 1, mensagem: recusa.mensagem })
    }
    return rota.fallback()
  })
}
/** Chamado no fim: nenhuma recusa fora da lista, e a lista sem sobra. */
function conferirContaDoCliente(ok) {
  for (const [k, v] of vistas) console.log(`     recusada ${v.n}x: ${k} (${FALTA[k] ?? v.mensagem})`)
  ok(doCliente > 50, `as escritas do app foram conferidas com a conta do cliente (${doCliente})`)
  const novas = [...vistas.keys()].filter((k) => !FALTA[k])
  ok(!novas.length, `com a conta do cliente, só é recusado o que está na lista do que falta${novas.length ? `: ${novas.join(' | ')}` : ''}`)
  const sobra = Object.keys(FALTA).filter((k) => !vistas.has(k))
  ok(!sobra.length, `e a lista não tem sobra${sobra.length ? `: ${sobra.join(' | ')}` : ''}`)
}
module.exports = { comContaDoCliente, conferirContaDoCliente }
if (require.main === module) {
  process.env.CONTA_DO_CLIENTE = '1'
  require('./s10-app-cliente.cjs')
}
