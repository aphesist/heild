/**
 * A linha da sessão ao vivo deixou de contar: a releitura do escritório a levou, ou uma correção ou
 * um lançamento a substituiu. A captura a solta para abrir outra a partir da última ação; presa a
 * ela, `estender` não envia nada e a presença para sem aviso.
 */
export function soltarSeParou(p: { inicio: number; ultima: number; linhaId: string | null }, linha: { ao_vivo?: boolean | null } | undefined): void {
  if (!p.linhaId || linha?.ao_vivo) return
  p.linhaId = null
  p.inicio = p.ultima
}
