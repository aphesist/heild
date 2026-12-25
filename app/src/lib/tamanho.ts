/**
 * O tamanho de um arquivo como a pessoa lê: "840 B", "320 KB", "1,3 MB". A unidade vira no 1.000, contado no número já
 * arredondado: ele nunca passa de três algarismos antes da vírgula.
 */
export const tamanhoLegivel = (bytes: number | null | undefined) => {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—'
  if (Math.round(bytes) < 1000) return `${Math.round(bytes)} B`
  const kb = Math.max(1, Math.round(bytes / 1024))
  if (kb < 1000) return `${kb} KB`
  const mb = Math.round((bytes / 1024 ** 2) * 10) / 10
  const [v, unidade] = mb < 1000 ? [mb, 'MB'] : [bytes / 1024 ** 3, 'GB']
  return `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unidade}` // plural: MB e GB não mudam
}
