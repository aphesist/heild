/** Utilidades das páginas da extensão. Todo texto de fora entra como texto, nunca como HTML. */
import type { Painel } from '../fundo/index.ts'

export async function pedir<T = null>(m: Record<string, unknown>): Promise<T> {
  const r = (await chrome.runtime.sendMessage(m)) as { ok: boolean; dados: T; erro?: string }
  if (!r.ok) throw new Error(r.erro)
  return r.dados
}

type Filho = Node | string | false | null | undefined

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, atributos: Record<string, unknown> = {}, ...filhos: Filho[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(atributos)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener)
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : String(v))
  }
  el.append(...filhos.filter((f): f is Node | string => !!f))
  return el
}

export const botao = (rotulo: string, aoClicar: () => unknown, principal = false) =>
  h('button', { type: 'button', class: principal ? 'principal' : '', onclick: () => void aoClicar() }, rotulo)

export const painel = async (url?: string, aba?: number) => pedir<Painel>({ tipo: 'painel', url, aba })

const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

export function textoDaPausa(p: Painel['pausa']): string {
  if (!p) return ''
  if (p.modo === 'fim_do_dia') return 'até o fim do dia'
  return p.ate ? `até as ${hora(p.ate)}` : 'até você religar'
}

/** O estado em palavras: título, explicação e a ação que resolve. */
export function cabecalho(p: Painel, recarregar: () => Promise<void>): Node {
  const abrir = () => pedir({ tipo: 'vincular_abrir' }).then(recarregar)
  const pausar = (modo: string) => pedir({ tipo: 'pausar', modo }).then(recarregar)
  const descartes = p.descartes &&
    h('p', { class: 'atencao rotulo', 'data-descartes': true },
      `A Heild descartou ${p.descartes.total} ${p.descartes.total === 1 ? 'sinal' : 'sinais'} nas últimas 24 h.${p.descartes.relogio ? ' Confira o relógio deste computador.' : ''}`)
  const bloco = (titulo: string, texto: string, ...resto: Filho[]) =>
    h('section', { class: 'cartao', 'data-estado': p.estado }, h('h1', {}, titulo), h('p', { class: 'suave' }, texto), descartes, ...resto)
  const pausas = () =>
    h('div', { class: 'pilha' },
      h('h2', {}, 'Pausar'),
      h('div', { class: 'linha' },
        botao('30 min', () => pausar('30_min')),
        botao('Até o fim do dia', () => pausar('fim_do_dia')),
        botao('Até religar', () => pausar('ate_religar')),
      ),
    )
  const aqui = () =>
    h('p', { class: p.ativo ? 'sucesso' : 'suave', 'data-portal': p.portal ?? '' },
      p.ativo ? `✓ Ativa neste portal: ${p.portal}` : 'Este site está fora da lista: nada é registrado aqui.')

  switch (p.estado) {
    case 'desvinculada':
      return bloco('Extensão desvinculada', 'Vincule à sua conta da Heild. Nada é registrado antes disso.',
        p.semAviso && h('p', { class: 'atencao rotulo', 'data-sem-aviso': true }, 'Não consegui avisar a Heild ao desvincular: o dispositivo segue ativo lá. Para desligá-lo, entre na Heild e clique em "Sair" (desliga os seus navegadores), ou peça ao Administrador.'),
        h('div', { class: 'linha' }, botao('Vincular', abrir, true)))
    case 'aguardando_ciencia':
      return bloco('Aguardando a sua ciência', 'Leia, na página da Heild, o que será registrado e confirme. Até lá, a extensão fica parada.',
        h('div', { class: 'linha' }, botao('Abrir a página', abrir, true)))
    case 'revogada':
      return bloco('Vínculo revogado', 'Este navegador foi desligado da sua conta. Nada é registrado.',
        h('div', { class: 'linha' }, botao('Vincular de novo', abrir, true)))
    case 'desatualizada':
      return bloco('Atualize a extensão', 'Esta versão é antiga demais para a Heild. A loja atualiza sozinha; reinicie o navegador se demorar.')
    case 'desligada':
      return bloco('Desligada pelo escritório', 'O Administrador desligou a extensão. Nada é registrado.')
    case 'pausada':
      return bloco(`Pausada ${textoDaPausa(p.pausa)}`, 'Nada é registrado nem sugerido enquanto está pausada.',
        h('div', { class: 'linha' }, botao('Religar', () => pausar('religar'), true)))
    case 'sem_conexao':
      return bloco('Sem conexão', `Continua registrando. ${p.naFila} ${p.naFila === 1 ? 'sinal guardado' : 'sinais guardados'} neste navegador por até 24 h; o envio é automático.`,
        aqui(), pausas())
    case 'capturando':
      return bloco('Registrando atividade', 'Este navegador está ligado à sua conta da Heild.', aqui(), pausas())
  }
}
