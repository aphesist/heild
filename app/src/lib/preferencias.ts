import { exigirEscrita } from './so-leitura'

/** Preferência do navegador (barra aberta, arranjo dos widgets): onde fica e quem está lendo. A tela usa `usePreferencia`. */
const leitores = new Map<string, Set<(v: unknown) => void>>()

export function lerPreferencia<T>(chave: string, padrao: T): T {
  try {
    const bruto = window.localStorage.getItem(chave)
    return bruto == null ? padrao : (JSON.parse(bruto) as T)
  } catch {
    return padrao
  }
}

/** Grava e avisa quem está na tela lendo a chave (um "Desfazer" depois de sair e voltar). `null` tira a preferência. */
export function gravarPreferencia(chave: string, valor: unknown) {
  exigirEscrita()
  try {
    if (valor === null) window.localStorage.removeItem(chave)
    else window.localStorage.setItem(chave, JSON.stringify(valor))
  } catch {
    /* sem armazenamento: só não lembra */
  }
  for (const ouvir of leitores.get(chave) ?? []) ouvir(valor)
}

export function ouvirPreferencia(chave: string, ouvir: (v: unknown) => void): () => void {
  const todos = leitores.get(chave) ?? new Set()
  leitores.set(chave, todos.add(ouvir))
  return () => void todos.delete(ouvir)
}
