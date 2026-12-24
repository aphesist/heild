/**
 * O foco abre no que se edita (`data-foco`, o mesmo do `autoFocus`). Dentro de uma gaveta, a armadilha de foco dela toma de volta o do
 * `autoFocus`, e o Radix escolhe o primeiro botão: no número era "Menos 1", e Enter mudava o valor em vez de confirmar.
 */
export const focoNoCampo = (e: Event) => {
  const campo = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-foco]')
  if (!campo) return
  e.preventDefault()
  campo.focus()
}
