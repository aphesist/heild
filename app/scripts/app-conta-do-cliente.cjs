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
  'tarefa.iniciar NEGADO': 'o avulso autorizado começa o pedido: é da ferramenta do serviço avulso, que confere o sócio (#68)',
  'tela.lembrar NEGADO fin': 'a contestação da cobrança, estado de tela do Financeiro (#64)',
}

const api = process.env.URL_API
const vistas = new Map()
let doCliente = 0
/** Na última cena, a escrita que ele pode fazer é gravada mesmo com a conta dele, e a tela recebe a resposta que ele receberia. */
let gravar = false
let gravadas = 0
const tokens = new Map()
const entrar = (pedido) => {
  const k = JSON.stringify(pedido)
  if (!tokens.has(k)) tokens.set(k, fetch(`${api}/v1/auth/demonstracao`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escritorio_id: ESC, ...pedido }) }).then(async (r) => (await r.json()).token))
  return tokens.get(k)
}
let nomes = null
/** Nome da empresa, como no topo do app, para o id. */
const empresas = () =>
  (nomes ??= entrar({ papel: 'administrador' })
    .then((token) => fetch(`${api}/v1/sincronizar?classes=1`, { headers: { authorization: `Bearer ${token}` } }))
    .then(async (r) => new Map((await r.json()).tabelas.cliente.map((c) => [c.nome, c.id]))))
let semEmpresa = 0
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
    const empresa = quem.cliente_id ?? (await empresas()).get(quem.empresa)
    // Fora do app aberto (a entrada, o convite) não há empresa.
    if (!empresa) return void semEmpresa++, rota.fallback()
    doCliente++
    const token = await entrar({ cliente_id: empresa, nome: quem.nome })
    const corpo = JSON.parse(q.postData())
    const r = await fetch(q.url(), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...corpo, validar_apenas: true }) })
    const resposta = await r.json().catch(() => ({}))
    const recusa = r.status >= 400 ? resposta : resposta.resultado === 'validado' ? resposta.erros?.[0] : { codigo: 'NAO_VALIDOU' }
    if (recusa) {
      const k = nome(q.url(), corpo, recusa.codigo ?? r.status)
      vistas.set(k, { n: (vistas.get(k)?.n ?? 0) + 1, mensagem: recusa.mensagem })
    } else if (gravar) {
      gravadas++
      return rota.fulfill({ response: await rota.fetch({ headers: { ...q.headers(), authorization: `Bearer ${token}` } }) })
    }
    return rota.fallback()
  })
}
/** Chamado no fim: a conversa nova gravada com a conta dele não derruba a tela, nenhuma recusa fora da lista, e a lista sem sobra. */
async function conferirContaDoCliente(p, ok) {
  // A leitura traz as conversas da empresa como o servidor as entrega à conta dela: sem a ficha do escritório.
  const lerComo = (rota, token) => rota.fetch({ headers: { ...rota.request().headers(), authorization: `Bearer ${token}` } })
  let recortadas = 0
  await p.route(/\/v1\/sincronizar/, async (rota) => {
    if (rota.request().method() !== 'GET') return rota.fallback()
    const [r, dela] = await Promise.all([rota.fetch(), entrar({ cliente_id: 'c2', nome: 'João Batista' }).then((t) => lerComo(rota, t))])
    const json = await r.json()
    const porId = new Map(((await dela.json()).tabelas?.conversa ?? []).map((c) => [c.id, c]))
    if (json.tabelas?.conversa) json.tabelas.conversa = json.tabelas.conversa.map((c) => (porId.has(c.id) ? (recortadas++, porId.get(c.id)) : c))
    return rota.fulfill({ response: r, json })
  })
  // O sócio, que vê todos os setores, num em que ainda não há conversa.
  // A conta se troca fora do app: aberto, ele regrava quem estava, e às vezes depois da troca.
  const base = p.url().split('#')[0]
  await p.goto(`${base}favicon.svg`)
  await p.evaluate(() => (localStorage.setItem('ui-lab:s10:sessao', 'João Batista'), sessionStorage.clear()))
  await p.goto(`${base}#/app/conversa`)
  const direto = p.getByText('Ou escreva direto para:').locator('xpath=..').getByRole('button').first()
  const abriu = await direto.waitFor({ timeout: 20000 }).then(() => true, () => false)
  ok(abriu && recortadas > 0, `o app abre com as conversas como a conta do cliente as recebe (${recortadas})`)
  if (abriu) {
    gravar = true
    await direto.click()
    await p.getByLabel('Mensagem', { exact: true }).fill('Primeira mensagem neste setor')
    await p.getByRole('button', { name: 'Enviar', exact: true }).click()
    for (let i = 0; i < 40 && !gravadas; i++) await p.waitForTimeout(250)
    await p.waitForTimeout(1500)
    ok(gravadas > 0 && (await p.getByRole('navigation', { name: 'Menu do app' }).count()) > 0, `a conversa nova, gravada com a conta do cliente, não deixa o app em branco (${gravadas})`)
  }
  gravar = false
  for (const [k, v] of vistas) console.log(`     recusada ${v.n}x: ${k} (${FALTA[k] ?? v.mensagem})`)
  ok(doCliente > 50, `as escritas do app foram conferidas com a conta do cliente (${doCliente}; sem empresa aberta, ${semEmpresa})`)
  const novas = [...vistas.keys()].filter((k) => !FALTA[k])
  ok(!novas.length, `com a conta do cliente, só é recusado o que está na lista do que falta${novas.length ? `: ${novas.join(' | ')}` : ''}`)
  // Responder a pendência também faz a tarefa andar, e isso ela pode: só o avulso fica de fora.
  const inicios = vistas.get('tarefa.iniciar NEGADO')?.n
  ok(inicios === 1, `só o avulso autorizado deixa de começar com a conta do cliente (${inicios ?? 0})`)
  const sobra = Object.keys(FALTA).filter((k) => !vistas.has(k))
  ok(!sobra.length, `e a lista não tem sobra${sobra.length ? `: ${sobra.join(' | ')}` : ''}`)
}
module.exports = { comContaDoCliente, conferirContaDoCliente }
if (require.main === module) {
  process.env.CONTA_DO_CLIENTE = '1'
  require('./s10-app-cliente.cjs')
}
