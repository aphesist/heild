/** O tamanho de um arquivo como a pessoa lê: "840 B", "320 KB", "1,3 MB". A partir de 1.000 KB vira MB, então o número nunca passa de três algarismos antes da vírgula. */
export const tamanhoLegivel = (bytes: number) => {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = Math.round(bytes / 1024)
  if (kb < 1000) return `${kb} KB`
  const mb = bytes / 1024 ** 2
  return mb < 1000 ? `${mb.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB` : `${(mb / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`
}
