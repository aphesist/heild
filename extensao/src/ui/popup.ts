import { botao, cabecalho, h, painel, pedir } from './comum.ts'
import { formatarCnpj } from '../nucleo/cnpj.ts'
import type { ClienteDoArquivo } from '../nucleo/downloads.ts'
import { aviso } from './aviso.ts'
import type { Pendente } from '../fundo/armazem.ts'

/** A quem a pessoa está atendendo: o CNPJ do portal desta aba e o cliente da tarefa em andamento. */
function atendimento(reconhecido: string | null): HTMLElement {
  const tarefa = h('p', { class: 'rotulo suave' }, 'Cliente: conferindo…')
  const caixa = h('section', { class: 'cartao', 'data-atendimento': true },
    h('h2', {}, 'Atendendo'),
    h('p', { class: 'rotulo', 'data-reconhecido': true }, reconhecido ? `No portal: CNPJ ${formatarCnpj(reconhecido)}` : 'No portal: nenhum CNPJ reconhecido nesta aba.'),
    tarefa,
  )
  void pedir<{ emTarefa: boolean; cliente: ClienteDoArquivo | null }>({ tipo: 'atendimento' }).then(
    ({ emTarefa, cliente: c }) => {
      const quem = c ? `${c.nome}${c.cnpj ? ` (${formatarCnpj(c.cnpj)})` : ''}` : ''
      // Sem tarefa aberta, o que o servidor manda é o último cliente visto: não é tarefa.
      tarefa.textContent = !c ? (emTarefa ? 'A tarefa em andamento não tem cliente.' : 'Nenhuma tarefa em andamento.') : emTarefa ? `Tarefa em andamento: ${quem}` : `Sem tarefa em andamento. Último cliente visto na Heild: ${quem}`
      if (emTarefa && c && reconhecido && c.cnpj !== reconhecido) caixa.append(h('p', { class: 'atencao rotulo' }, 'O portal é de outra empresa que não a da tarefa.'))
    },
    () => (tarefa.textContent = 'Cliente: sem resposta da Heild.'),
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
