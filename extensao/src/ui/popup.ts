import { botao, cabecalho, h, painel, pedir } from './comum.ts'
import { formatarCnpj } from '../nucleo/cnpj.ts'
import type { ClienteDoArquivo } from '../nucleo/downloads.ts'
import { aviso } from './aviso.ts'
import type { Pendente } from '../fundo/armazem.ts'

/** A quem a pessoa está atendendo: o CNPJ do portal desta aba e o cliente da tarefa em andamento. */
function atendimento(reconhecido: string | null): HTMLElement {
  const tarefa = h('p', { class: 'rotulo suave' }, 'Tarefa em andamento: conferindo…')
  const caixa = h('section', { class: 'cartao', 'data-atendimento': true },
    h('h2', {}, 'Atendendo'),
    h('p', { class: 'rotulo', 'data-reconhecido': true }, reconhecido ? `No portal: CNPJ ${formatarCnpj(reconhecido)}` : 'No portal: nenhum CNPJ reconhecido nesta aba.'),
    tarefa,
  )
  void pedir<ClienteDoArquivo | null>({ tipo: 'atendimento' }).then(
    (c) => {
      tarefa.textContent = c ? `Tarefa em andamento: ${c.nome}${c.cnpj ? ` (${formatarCnpj(c.cnpj)})` : ''}` : 'Nenhuma tarefa em andamento.'
      if (c && reconhecido && c.cnpj !== reconhecido) caixa.append(h('p', { class: 'atencao rotulo' }, 'O portal é de outra empresa que não a da tarefa.'))
    },
    () => (tarefa.textContent = 'Tarefa em andamento: sem resposta da Heild.'),
  )
  return caixa
}

async function desenhar() {
  const [aba] = await chrome.tabs.query({ active: true, currentWindow: true })
  const p = await painel(aba?.url, aba?.id)
  const pendentes = await pedir<Pendente[]>({ tipo: 'pendentes' })
  const extras = p.extras.filter((e) => !e.permitido).length
  document.querySelector('main')!.replaceChildren(
    cabecalho(p, desenhar),
    ...(p.estado === 'capturando' ? [atendimento(p.reconhecido)] : []),
    ...pendentes.slice(-3).map((x) => aviso(x, async () => desenhar())),
    ...(extras && p.vinculada ? [h('p', { class: 'atencao rotulo' }, 'Há portal novo na lista esperando a sua permissão. Veja em Opções.')] : []),
    h('div', { class: 'linha' }, botao('O que é registrado e opções', () => chrome.runtime.openOptionsPage())),
  )
}

void desenhar()
