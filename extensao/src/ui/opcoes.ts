import { botao, cabecalho, h, painel, pedir } from './comum.ts'
import { padraoDeHost } from '../nucleo/portais.ts'

const lista = (itens: string[]) => h('ul', {}, ...itens.map((i) => h('li', {}, i)))
const secao = (titulo: string, ...n: (Node | string | false)[]) => h('section', { class: 'cartao' }, h('h2', {}, titulo), ...n.filter((x): x is Node | string => !!x))

async function desenhar() {
  const p = await painel()
  const temDownloads = await chrome.permissions.contains({ permissions: ['downloads'] })
  const faltam = p.extras.filter((e) => !e.permitido)

  const permitirDownloads = async () => {
    if (await chrome.permissions.request({ permissions: ['downloads'] })) await pedir({ tipo: 'permissoes_mudaram' })
    await desenhar()
  }
  const permitirPortais = async () => {
    if (await chrome.permissions.request({ origins: faltam.map((e) => padraoDeHost(e.dominio)) })) await pedir({ tipo: 'permissoes_mudaram' })
    await desenhar()
  }

  const captura = (): Node[] => {
    const c = p.captura
    if (!c?.ligada) return [h('p', { class: 'suave' }, 'Desligada. Quem liga é o Administrador do escritório.')]
    const texto = h('p', {}, 'Quando você baixa um arquivo num portal da lista, a extensão pergunta se é para guardá-lo no Arquivos do cliente. Nada sobe sem o seu clique.')
    if (!c.ciencia_aceita_em)
      return [texto, h('p', { class: 'atencao' }, 'Falta a sua ciência para esta função. Ela é dada na Heild; depois, vale aqui em até 15 minutos.')]
    if (!temDownloads)
      return [texto, h('p', { class: 'atencao' }, 'Falta a permissão do navegador para ver os downloads.'), h('div', { class: 'linha' }, botao('Permitir', permitirDownloads, true))]
    return [texto, h('p', { class: 'sucesso' }, '✓ Ligada neste navegador.')]
  }

  document.querySelector('main')!.replaceChildren(
    cabecalho(p, desenhar),
    secao('O que é registrado',
      lista([
        'Um sinal por minuto, só com a aba de um portal da lista à frente e se houve tecla ou clique no último minuto (sim ou não).',
        'O portal da lista e o CNPJ ou a inscrição do cliente. A página é lida aqui no navegador só para achar esse identificador.',
        'As pausas, que aparecem só no seu Meu tempo.',
      ])),
    secao('O que nunca é registrado',
      lista([
        'Conteúdo de página além do identificador, campos de formulário, senhas e certificado.',
        'Endereço completo, histórico, outras abas e sites fora da lista.',
        'Teclas digitadas, movimentos do mouse e imagens da tela.',
      ]),
      h('p', { class: 'suave' }, 'O tempo registrado mede o esforço por cliente e não substitui o controle de ponto.')),
    secao('Portais da lista',
      h('ul', {}, ...p.portais.map((x) => h('li', {}, `${x.nome}: ${x.dominios.join(', ')}${x.ligado ? '' : ' (desligado)'}`))),
      !!p.ignorados.length && h('p', { class: 'atencao rotulo', 'data-ignorados': true }, `Trechos da lista de portais que esta extensão não entendeu: ${p.ignorados.join('; ')}. Avise o Administrador.`),
      !!faltam.length && h('p', { class: 'atencao' }, `Portais novos esperando permissão: ${faltam.map((e) => e.dominio).join(', ')}`),
      !!faltam.length && h('div', { class: 'linha' }, botao('Permitir', permitirPortais, true))),
    secao('Captura de downloads', ...captura()),
    secao('Este navegador',
      h('p', { class: 'suave' }, 'Desvincular apaga a credencial e a fila deste navegador. Se ela não conseguir avisar a Heild, entre na plataforma e clique em "Sair" (desliga os seus navegadores), ou peça ao Administrador.'),
      h('div', { class: 'linha' }, botao('Desvincular', () => pedir({ tipo: 'desvincular' }).then(desenhar)))),
  )
}

void desenhar()
