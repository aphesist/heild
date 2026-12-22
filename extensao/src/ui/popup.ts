import { botao, cabecalho, h, painel, pedir } from './comum.ts'
import { aviso } from './aviso.ts'
import type { Pendente } from '../fundo/armazem.ts'

async function desenhar() {
  const [aba] = await chrome.tabs.query({ active: true, currentWindow: true })
  const p = await painel(aba?.url)
  const pendentes = await pedir<Pendente[]>({ tipo: 'pendentes' })
  const extras = p.extras.filter((e) => !e.permitido).length
  document.querySelector('main')!.replaceChildren(
    cabecalho(p, desenhar),
    ...pendentes.slice(-3).map((x) => aviso(x, async () => desenhar())),
    ...(extras && p.vinculada ? [h('p', { class: 'atencao rotulo' }, 'Há portal novo na lista esperando a sua permissão. Veja em Opções.')] : []),
    h('div', { class: 'linha' }, botao('O que é registrado e opções', () => chrome.runtime.openOptionsPage())),
  )
}

void desenhar()
