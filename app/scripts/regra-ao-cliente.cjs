// Regra do que vai ao cliente: ninguém aprova uma mensagem sem ver a mensagem. Lê a
// árvore do código em src/ (fora o laboratório e as stories):
//   1. toda ação de cartão está em lib/acoes-cartao.cjs, como "manda" ou "não manda";
//   2. a que manda tem `registrarEnvio` (o texto que o cartão mostra e que sai);
//   3. nenhum `registrarEnvio` fica fora da lista, e a lista não guarda ação que sumiu;
//   4. o efeito de um cartão manda só pelo que ele mostrou (`enviar`, `enviarDoCartao`):
//      `mensagemCrm` com fala do escritório dentro de um efeito para o build;
//   5. nenhum botão aprova por fora do cartão (`efeitos(id, 'aprovar')` escrito à mão):
//      fora do cartão o caminho é "Ver e aprovar" (`abrirAprovacoes`);
//   6. envio direto (a própria pessoa manda, sem cartão): só por `useEnvioDireto`, com o
//      id em lib/envios-diretos.cjs. `enviarDireto` mostra a mensagem na confirmação;
//      `mandar` exige `<OQueClienteRecebe>` no componente que o chama;
//   7. fora de ambiente/envios.ts ninguém escreve fala do escritório na conversa;
//   8. todo texto de aviso, evento, fala de integrante ou resposta da demonstração que diz
//      "enviado", "avisei", "cobrei", "lembrei", "pedi"… fica ao lado do que manda de
//      verdade (ou do aviso interno, quando é a equipe) ou tem o motivo escrito em
//      lib/envios-diretos.cjs. Vale para o src/ inteiro, com os dados e a semente da demonstração;
//   9. o que o histórico da demonstração diz que saiu antes de ela abrir aponta a mensagem
//      (`MENSAGEM_DO_HISTORICO`): ela existe na conversa do cliente, com o dia do histórico,
//      e o anexo dela existe em Arquivos.
//
// Uso: node scripts/regra-ao-cliente.cjs   (roda também em `npm run build`)
const fs = require('fs')
const path = require('path')
const { parseSync } = require('vite')
const { andar } = require('./lib/inventario-desfazer.cjs')
const { MANDA, NAO_MANDA } = require('./lib/acoes-cartao.cjs')
const { ENVIO_DIRETO, DIZEM_ENVIADO, MENSAGEM_DO_HISTORICO } = require('./lib/envios-diretos.cjs')

const raiz = path.join(__dirname, '..', 'src')
const existem = new Map() // ação → onde
const registrados = new Map()
const achados = []
const diretos = new Set()
const dizem = new Set()

const ehFuncao = (n) => /Function/.test(n.type)
/** Percorre com o caminho até a raiz. */
function andarCom(n, acima, f) {
  if (!n || typeof n.type !== 'string') return
  f(n, acima)
  for (const [k, v] of Object.entries(n)) if (k !== 'type' && v && typeof v === 'object') for (const x of [v].flat()) andarCom(x, [...acima, n], f)
}
const textos = (e) => {
  const saida = []
  andar(e, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') saida.push(n.value)
    if (n.type === 'TemplateLiteral') saida.push(n.quasis.map((q) => q.value.cooked).join('…'))
  })
  return saida
}
const DIZ_QUE_MANDOU = /(?:^|[^\p{L}])(?:(?:re)?enviad[oa]s?|enviei|enviou|avisei|avisou|avisad[oa]s?|notifiquei|notificou|notificad[oa]s?|cobrei|cobrou|cobrad[oa]s?|mandei|mandou|lembrei|lembrou|perguntei|pedi)(?=$|[^\p{L}])/iu
const SO_AVISO = /avis(?:ei|ou|ad[oa]s?)|notific/i
/** Onde uma fala aparece: aviso, evento, chat do integrante, app do cliente. */
const FALAM = /^(?:toast|toastErro|avisar|avisarApp|avisarBpo|noApp|registrar|registrarEvento|eventoBpo|marco|mensagemTime|falar|assistenteFala|trabalhar|integrante|iniciarTrabalho|atualizar|criar|gravar|mudarNotas|mudarStatus|executar|fazer)$/
const CAMPOS = /^(?:texto|titulo|detalhe|aviso|retorno|paraAssistente|sucesso|inicio|toast|fiz|previa|alerta)$/
/** O que põe a fala diante de quem ela diz que avisou: a equipe (sino) ou o escritório, quando quem fala é o app do cliente. */
const AVISAM = /^avisar(?:Bpo)?$/
const CHEGA_AO_ESCRITORIO = /^(?:avisar|mensagemCrm|registrar|atualizar|criar|criarTarefa|transacao)$/
const MANDAM = /^(?:enviarDireto|mandar|enviar|enviarDoCartao|confirmarEnvio)$/
const nomeDaChamada = (x) => x.callee.name ?? x.callee.property?.name ?? ''

/** Os envios diretos e os avisos de um arquivo de tela. */
function conferirDiretos(arquivo, program, onde) {
  andarCom(program, [], (n, acima) => {
    const f = n.type === 'CallExpression' ? (n.callee.name ?? n.callee.property?.name) : undefined
    if (n.type === 'CallExpression' && (n.callee.name === 'enviarDireto' || n.callee.name === 'mandar') && arquivo !== 'ambiente/envio-direto.tsx') {
      const id = literal(n.arguments[0])
      if (!id) return achados.push(`${onde(n)}: envio direto sem o id por extenso`)
      diretos.add(id)
      if (!(id in ENVIO_DIRETO)) achados.push(`${onde(n)}: o envio direto “${id}” não está em lib/envios-diretos.cjs`)
      if (n.callee.name === 'mandar') {
        const componente = acima.find((x) => ehFuncao(x))
        let mostra = false
        andar(componente, (x) => { if (x.type === 'JSXOpeningElement' && x.name.name === 'OQueClienteRecebe') mostra = true })
        if (!mostra) achados.push(`${onde(n)}: “${id}” manda sem mostrar a mensagem (<OQueClienteRecebe>)`)
      }
    }
    if (f === 'mensagemCrm' && arquivo !== 'ambiente/envios.ts') {
      const fala = n.arguments[1]
      const de = fala?.type === 'ObjectExpression' ? literal(prop(fala, 'de')) : undefined
      if (de !== 'cliente') achados.push(`${onde(n)}: fala do escritório escrita direto na conversa: use useEnvioDireto`)
    }
  })
}

/** Os textos que dizem que algo saiu, no arquivo inteiro. */
function conferirFalas(arquivo, program, onde) {
  andarCom(program, [], (n, acima) => {
    const texto = literal(n) ?? (n.type === 'TemplateLiteral' ? n.quasis.map((q) => q.value.cooked).join('…') : undefined)
    if (!texto || !/\S\s+\S/.test(texto) || !DIZ_QUE_MANDOU.test(texto)) return
    let fala = false
    for (let i = acima.length - 1; i >= 0 && !fala; i--) {
      const x = acima[i]
      const filho = acima[i + 1] ?? n
      if (/^JSX/.test(x.type) || (ehFuncao(x) && x.body !== filho)) return
      // A mensagem que vai ao cliente não é uma fala sobre ela.
      if (x.type === 'CallExpression' && /^(?:registrarEnvio|mensagemCrm)$/.test(nomeDaChamada(x))) return
      if (x.type === 'ObjectExpression' && prop(x, 'de')) return
      fala = (x.type === 'Property' && x.value === filho && CAMPOS.test(nomeDe(x.key))) || (x.type === 'CallExpression' && x.callee !== filho && FALAM.test(nomeDaChamada(x)))
    }
    if (!fala) return
    // Demonstração: o trabalho que manda sozinho traz a mensagem ao lado (`crm`, sem cartão).
    if (acima.some((x) => x.type === 'ObjectExpression' && prop(x, 'crm')?.type === 'ObjectExpression' && !prop(prop(x, 'crm'), 'cartao'))) return
    // A função que trata o clique: a mais de fora que não é componente nem hook.
    const trata = acima.filter((x, i) => ehFuncao(x) && !/^(?:[A-Z]|use[A-Z])/.test(x.id?.name ?? acima[i - 1]?.id?.name ?? ''))[0]
    const chama = (re) => {
      let achou = false
      if (trata) andar(trata, (x) => { if (x.type === 'CallExpression' && re.test(nomeDaChamada(x))) achou = true })
      return achou
    }
    if (chama(MANDAM) || (SO_AVISO.test(texto) && chama(AVISAM)) || (arquivo.startsWith('cliente/') && chama(CHEGA_AO_ESCRITORIO))) return
    const chave = [...Object.keys(DIZEM_ENVIADO), ...Object.keys(MENSAGEM_DO_HISTORICO)].find((k) => `${arquivo} › ${texto}`.startsWith(k))
    if (chave) dizem.add(chave)
    else achados.push(`${onde(n)}: “${texto.slice(0, 110)}” diz que algo saiu, e nada é enviado aqui`)
  })
}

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
  if (!/\.tsx?$/.test(arquivo) || /\.stories\.tsx$/.test(arquivo) || /^(?:lab|nucleo\/semente\/cenarios)\//.test(arquivo)) continue
  const fonte = fs.readFileSync(path.join(raiz, nome), 'utf8')
  const onde = (n) => `src/${arquivo}:${fonte.slice(0, n.start).split('\n').length}`
  if (!/^site\/|Vitrine|(?:^|\/)lab[-.]/.test(arquivo) && DIZ_QUE_MANDOU.test(fonte)) conferirFalas(arquivo, parseSync(arquivo, fonte).program, onde)
  if (arquivo.startsWith('nucleo/semente/')) continue
  const deTela = !/^(?:cliente|site)\//.test(arquivo) && !/Vitrine/.test(arquivo)
  if (!(deTela && /enviarDireto|mandar\(|mensagemCrm|toast|sucesso:/.test(fonte)) && !/aprovacao|registrar(?:Envio|Executor|EfeitoS04)|executar com aprovação|AcaoS03|AcaoCartao|PayloadCartao|mensagemCrm|useEfeitosCartao/.test(fonte)) continue
  const { program } = parseSync(arquivo, fonte)
  const existe = (chave, n) => existem.has(chave) || existem.set(chave, onde(n))
  const semChave = (n, o) => achados.push(`${onde(n)}: ${o}: escreva a chave por extenso para a regra conferir`)

  if (deTela) conferirDiretos(arquivo, program, onde)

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

for (const id of Object.keys(ENVIO_DIRETO)) if (!diretos.has(id)) achados.push(`lib/envios-diretos.cjs: “${id}” não existe mais no código`)
// O histórico da demonstração: cada texto com a mensagem que ele conta.
const doPassado = new Map()
andar(parseSync('crm.ts', fs.readFileSync(path.join(raiz, 'dados/crm.ts'), 'utf8')).program, (n) => {
  const itens = n.type === 'ObjectExpression' ? prop(n, 'itens') : undefined
  if (itens?.type !== 'ArrayExpression') return
  let dia = ''
  for (const i of itens.elements) {
    if (literal(prop(i, 'tipo')) === 'dia') dia = literal(prop(i, 'texto')).split(' · ')[0].toLowerCase()
    else if (literal(prop(i, 'tipo')) === 'mensagem') doPassado.set(`${literal(prop(n, 'id'))}-${literal(prop(i, 'id'))}`, { cliente: literal(prop(n, 'clienteId')), dia, de: literal(prop(i, 'de')), anexos: (prop(i, 'anexos')?.elements ?? []).map((a) => literal(prop(a, 'nome'))) })
  }
})
const arquivos = fs.readFileSync(path.join(raiz, 'dados/arquivos.ts'), 'utf8')
for (const [k, [cliente, id, dia]] of Object.entries(MENSAGEM_DO_HISTORICO)) {
  const m = doPassado.get(id)
  if (!dizem.has(k)) achados.push(`lib/envios-diretos.cjs: o histórico “${k}” não existe mais`)
  else if (!m || m.de === 'cliente' || m.cliente !== cliente) achados.push(`dados/crm.ts: “${k}” diz que algo saiu, e a mensagem ${id} do cliente ${cliente} não existe`)
  else if (dia && m.dia !== dia) achados.push(`dados/crm.ts: “${k}” é de ${dia}, e a mensagem ${id} está em ${m.dia}`)
  else for (const nome of m.anexos) if (!arquivos.includes(`'${nome}'`)) achados.push(`dados/arquivos.ts: a mensagem ${id} leva “${nome}”, que não existe em Arquivos`)
}
for (const k of Object.keys(DIZEM_ENVIADO)) if (!dizem.has(k)) achados.push(`lib/envios-diretos.cjs: o aviso “${k}” não existe mais ou já manda`)

if (achados.length) {
  console.error(`Regra do que vai ao cliente: ${achados.length} ${achados.length === 1 ? 'ponto' : 'pontos'} a acertar:`)
  for (const a of achados) console.error('  ' + a)
  console.error('Quem aprova vê antes a mensagem que sai: registre o envio (ambiente/envios-registro.ts) e classifique a ação em lib/acoes-cartao.cjs.')
  process.exit(1)
}
console.log(`Regra do que vai ao cliente: ${existem.size} ações de cartão, ${Object.keys(MANDA).length} mandam e todas mostram a mensagem; ${diretos.size} envios diretos, todos com a mensagem antes do botão.`)
