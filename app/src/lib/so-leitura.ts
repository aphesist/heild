/**
 * Um trecho que só pode ler (o `conferir` e o `nomear` do "Desfazer"): enquanto ele roda, gravar no banco ou numa
 * preferência lança erro. O tipo não vê a diferença entre uma função que confere e uma que grava; aqui ela aparece.
 */
let lendo = 0

export function soLendo<R>(fazer: () => R): R {
  lendo++
  try {
    return fazer()
  } finally {
    lendo--
  }
}

export function exigirEscrita() {
  if (lendo) throw new Error('Este trecho só confere: aqui não se grava.')
}
