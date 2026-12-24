// Regra do que vai ao cliente: ninguém aprova uma mensagem sem ver a mensagem. Lê a
// árvore do código em src/ (fora o laboratório e as stories):
//   1. toda ação de cartão está em lib/acoes-cartao.cjs, como "manda" ou "não manda";
//   2. a que manda tem `registrarEnvio` (o texto que o cartão mostra e que sai);
//   3. nenhum `registrarEnvio` fica fora da lista, e a lista não guarda ação que sumiu;
//   4. o efeito de um cartão manda só pelo que ele mostrou (`enviar`, `enviarDoCartao`):
//      `mensagemCrm` com fala do escritório dentro de um efeito para o build;
//   5. nenhum botão aprova por fora do cartão (`efeitos(id, 'aprovar')` escrito à mão):
//      fora do cartão o caminho é "Ver e aprovar" (`abrirAprovacoes`).
//
// Uso: node scripts/regra-ao-cliente.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')
const { andar } = require('./lib/inventario-desfazer.cjs')
const { MANDA, NAO_MANDA } = require('./lib/acoes-cartao.cjs')

const raiz = path.join(__dirname, '..', 'src')
const existem = new Map() // ação → onde
const registrados = new Map()
const achados = []

/** Onde o cartão nasce de uma ação já conferida (as uniões e os registros). */
const MECANISMOS = {
  'ambiente/agente-s02.ts': 'ações dos registrarExecutor',
  'telas/painel/s03/cartoes.tsx': 'ações de AcaoS03',
  'telas/financeiro/dados.tsx': 'ações de AcaoCartao',
  'cliente/motor.ts': 'ações de PayloadCartao',
}
/** Onde um cartão que já existe aparece: o id vem de quem o criou. */
const MOSTRAM = ['ambiente/aprovacoes.tsx', 'telas/financeiro/comum.tsx', 'telas/financeiro/CobrancaTela.tsx', 'telas/crm/numero-unico/CartaoEnvio.tsx', 'telas/bpo/ImplantacaoBpo.tsx', 'dados/simulacao.ts']

const nomeDe = (n) => n?.name ?? n?.value
const prop = (o, nome) => o.properties.find((p) => p.type === 'Property' && nomeDe(p.key) === nome)?.value
const literal = (n) => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value : undefined)

/** Os ids que a expressão pode dar, com "…" no que varia; segue o nome até onde foi declarado. */
function ids(e, programa) {
  if (literal(e) !== undefined) return [e.value]
  if (e?.type === 'TemplateLiteral') return [e.quasis.map((q) => q.value.cooked).join('…').replace(/(?:…[^a-z]*)+$/i, '…')]
  if (e?.type === 'ConditionalExpression') return [...ids(e.consequent, programa), ...ids(e.alternate, programa)]
  if (e?.type === 'Identifier') {
    let achado
    andar(programa, (n) => {
      if (n.type === 'VariableDeclarator' && n.id.name === e.name && n.init && n.start < e.start) achado = n.init
    })
    return achado && achado.type !== 'Identifier' ? ids(achado, programa) : []
  }
  return []
}

for (const nome of fs.readdirSync(raiz, { recursive: true }).sort()) {
  const arquivo = nome.split(path.sep).join('/')
  if (!/\.tsx?$/.test(arquivo) || /\.stories\.tsx$/.test(arquivo) || /^(?:lab|nucleo)\//.test(arquivo)) continue
  const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
  if (!/aprovacao|registrar(?:Envio|Executor|EfeitoS04)|executar com aprovação|AcaoS03|AcaoCartao|PayloadCartao|mensagemCrm|useEfeitosCartao/.test(fonte)) continue
  const { program } = parseSync(arquivo, fonte)
  const onde = (n) => `src/${arquivo}:${fonte.slice(0, n.start).split('\n').length}`
  const existe = (chave, n) => existem.has(chave) || existem.set(chave, onde(n))
  const semChave = (n, o) => achados.push(`${onde(n)}: ${o}: escreva a chave por extenso para a regra conferir`)

  /** Fala do escritório dentro do efeito de um cartão: só pelo envio registrado. */
  const conferirEfeito = (corpo) =>
    andar(corpo, (n) => {
      if (n.type !== 'CallExpression' || n.callee.property?.name !== 'mensagemCrm') return
      const fala = n.arguments[1]
      if (fala?.type === 'ObjectExpression' && literal(prop(fala, 'de')) === 'cliente') return
      achados.push(`${onde(n)}: o efeito manda ao cliente por fora do que o cartão mostrou`)
    })

  andar(program, (n) => {
    // Uniões de ações: Fiscal/Contábil/Consultoria, Financeiro e app do cliente.
    if (n.type === 'TSTypeAliasDeclaration' && /^(?:AcaoS03|AcaoCartao|PayloadCartao)$/.test(n.id.name)) {
      const prefixo = n.id.name === 'PayloadCartao' ? 's10.' : ''
      for (const t of n.typeAnnotation.types ?? []) {
        const v = t.type === 'TSLiteralType' ? t.literal.value : t.members?.find((m) => nomeDe(m.key) === 'tipo')?.typeAnnotation?.typeAnnotation?.literal?.value
        if (v) existe(prefixo + v, t)
        else semChave(t, 'ação de cartão sem tipo')
      }
    }
    if ((n.type === 'FunctionDeclaration' || n.type === 'VariableDeclarator') && /^(?:efeito[A-Z]\w*|useEfeitos\w+|decidirCartaoFin)$/.test(n.id?.name ?? '')) conferirEfeito(n.body ?? n.init)
    if (n.type === 'CallExpression') {
      const f = n.callee.name
      const chave = literal(n.arguments[0])
      if (/^registrar(?:Executor|EfeitoS04)$/.test(f ?? '')) {
        if (!chave) semChave(n, 'ação de cartão')
        else if (chave !== 'acao.aba') existe(chave, n) // as das abas contam uma a uma, pelo rótulo
        conferirEfeito(n.arguments[1])
      }
      if (f === 'registrarEnvio' || (f === 'registrar' && arquivo === 'telas/financeiro/envios.ts')) {
        if (chave) registrados.set(chave, onde(n))
        else if (arquivo !== 'telas/financeiro/envios.ts') semChave(n, 'envio')
      }
      if (f === 'ap' && chave) existe(chave, n)
      if (n.arguments.length > 1 && literal(n.arguments[1]) === 'aprovar' && /^(?:efeitos|decidir)\w*$/.test(f ?? '')) achados.push(`${onde(n)}: aprova sem mostrar o cartão; use abrirAprovacoes({ cartao })`)
    }
    if (n.type === 'ObjectExpression') {
      const tipo = literal(prop(n, 'tipo'))
      const id = prop(n, 'id')
      if ((tipo === 'aprovacao' || (tipo === 'aviso' && prop(n, 'aviso')?.properties?.some?.((p) => nomeDe(p.key) === 'decisao'))) && id && !MECANISMOS[arquivo]) {
        const soltos = ids(id, program).filter((x) => !/^…/.test(x))
        if (soltos.length) soltos.forEach((x) => existe(x, n))
        else if (!MOSTRAM.includes(arquivo)) semChave(n, 'cartão de aprovação sem id conhecido')
      }
      if (literal(prop(n, 'nivel')) === 'executar com aprovação') existe(`acao.aba › ${literal(prop(n, 'rotulo')) ?? '?'}`, n)
    }
  })
}

for (const [chave, onde] of existem) if (!(chave in MANDA) && !(chave in NAO_MANDA)) achados.push(`${onde}: a ação “${chave}” não está em lib/acoes-cartao.cjs: ela manda algo a cliente?`)
for (const chave of Object.keys({ ...MANDA, ...NAO_MANDA })) {
  if (!existem.has(chave)) achados.push(`lib/acoes-cartao.cjs: “${chave}” não existe mais no código`)
  if (chave in MANDA && chave in NAO_MANDA) achados.push(`lib/acoes-cartao.cjs: “${chave}” está nas duas listas`)
}
const comEnvio = new Set(Object.entries(MANDA).map(([chave, envio]) => envio || chave))
for (const envio of comEnvio) if (!registrados.has(envio)) achados.push(`${existem.get(envio) ?? 'lib/acoes-cartao.cjs'}: “${envio}” manda a cliente e não tem registrarEnvio: o cartão não mostraria a mensagem`)
for (const [chave, onde] of registrados) if (!comEnvio.has(chave)) achados.push(`${onde}: registrarEnvio de “${chave}”, que não está entre as que mandam`)

if (achados.length) {
  console.error(`Regra do que vai ao cliente: ${achados.length} ${achados.length === 1 ? 'ponto' : 'pontos'} a acertar:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Quem aprova vê antes a mensagem que sai: registre o envio (ambiente/envios-registro.ts) e classifique a ação em lib/acoes-cartao.cjs.')
  process.exit(1)
}
console.log(`Regra do que vai ao cliente: ${existem.size} ações de cartão, ${Object.keys(MANDA).length} mandam e todas mostram a mensagem.`)
