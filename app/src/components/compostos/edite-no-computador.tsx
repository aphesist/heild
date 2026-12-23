import { DesktopIcon } from '@phosphor-icons/react'
import { createContext, useContext, type ReactNode } from 'react'
import { useModoLateral } from '@/hooks/useMedia'
import { cn } from '@/lib/utils'

/**
 * "Edite no computador" (S01-A07; 03, 2.6): no celular, decisão em um toque;
 * configuração e edição longa ficam para o computador. A tela continua
 * visível, só leitura (campos e botões não respondem; a rolagem funciona).
 * Use em volta de qualquer tela de configuração: `<SoLeituraNoCelular>`.
 */
export function useCelular() {
  return useModoLateral() === 'gaveta'
}

export function AvisoEditeNoComputador({ className, texto }: { className?: string; texto?: string }) {
  return (
    <div role="note" className={cn('bg-sunken flex items-start gap-3 rounded-lg px-4 py-3 text-sm', className)}>
      <DesktopIcon className="text-muted-foreground mt-0.5 size-5 shrink-0" />
      <p>
        <strong className="font-medium">Edite no computador.</strong> {texto ?? 'No celular esta tela é só leitura: dá para conferir, não para mudar.'}
      </p>
    </div>
  )
}

const Leitura = createContext(false)
/** Se a tela está travada no celular: o que abre por cima (gaveta, "Ver todos") trava junto. */
export const useSoLeitura = () => useContext(Leitura)

/**
 * O que a trava faz: nada muda, e o que mudaria não parece editável (valor sem o sublinhado,
 * botão e interruptor apagados). O que é só para olhar (filtro, "Ver todos") leva `data-leitura-livre`,
 * no botão ou em volta dele.
 */
export const classeSoLeitura =
  '[&_button:not([data-leitura-livre],[data-leitura-livre]_*)]:pointer-events-none [&_button:not([data-leitura-livre],[data-leitura-livre]_*,.valor-editavel,[aria-current])]:opacity-50 [&_input]:pointer-events-none [&_select]:pointer-events-none [&_textarea]:pointer-events-none [&_[role=switch]]:pointer-events-none [&_[role=switch]]:opacity-50 [&_.valor-editavel]:no-underline!'

/**
 * A trava também vale para teclado e leitor de tela: o que não é `data-leitura-livre` fica
 * `disabled` e `aria-disabled` enquanto ela durar. Vai no `ref` de quem leva `classeSoLeitura`;
 * o que a tela montar depois entra na trava, e ao sair dela cada controle volta como estava.
 */
export function travarLeitura(raiz: HTMLElement | null) {
  if (!raiz) return
  const aplicar = () => {
    for (const e of raiz.querySelectorAll<HTMLButtonElement>('button, input, select, textarea')) {
      if (e.closest('[data-leitura-livre]')) continue
      if (!e.hasAttribute('data-travado')) e.setAttribute('data-travado', e.disabled ? 'ja-estava' : 'pela-trava')
      if (!e.disabled) e.disabled = true
      if (e.getAttribute('aria-disabled') !== 'true') e.setAttribute('aria-disabled', 'true')
    }
  }
  aplicar()
  const vigia = new MutationObserver(aplicar)
  vigia.observe(raiz, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
  return () => {
    vigia.disconnect()
    for (const e of raiz.querySelectorAll<HTMLButtonElement>('[data-travado]')) {
      if (e.getAttribute('data-travado') === 'pela-trava') e.disabled = false
      e.removeAttribute('data-travado')
      e.removeAttribute('aria-disabled')
    }
  }
}

export function SoLeituraNoCelular({ children, texto, ativo = true }: { children: ReactNode; texto?: string; ativo?: boolean }) {
  const celular = useCelular()
  const trava = celular && ativo
  // A mesma árvore com e sem a trava (`contents` não cria caixa): trocar de estrutura remontava a
  // tela que estava saindo, e ela regravava o próprio endereço por cima do novo.
  return (
    <Leitura.Provider value={trava}>
      <div className={trava ? 'flex h-full min-h-0 flex-col' : 'contents'} data-so-leitura={trava || undefined}>
        {trava && <AvisoEditeNoComputador className="mx-3 mt-2 mb-1 shrink-0" texto={texto} />}
        <div ref={trava ? travarLeitura : undefined} aria-readonly={trava || undefined} className={trava ? cn('min-h-0 flex-1', classeSoLeitura) : 'contents'}>
          {children}
        </div>
      </div>
    </Leitura.Provider>
  )
}
