import { h, pedir } from './comum.ts'
import { aviso } from './aviso.ts'
import type { Pendente } from '../fundo/armazem.ts'

async function desenhar() {
  const id = Number(new URLSearchParams(location.search).get('id'))
  const p = (await pedir<Pendente[]>({ tipo: 'pendentes' })).find((x) => x.id === id)
  document.querySelector('main')!.replaceChildren(
    p ? aviso(p, desenhar, true) : h('section', { class: 'cartao' }, h('p', {}, 'Não há download esperando. Pode fechar esta aba.')),
  )
}

void desenhar()
