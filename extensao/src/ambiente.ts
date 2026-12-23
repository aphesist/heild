/** As origens da plataforma, gravadas no pacote pelo `scripts/construir.mjs`. */
declare const __ORIGEM_API__: string
declare const __ORIGENS_APP__: string[]

export const ORIGEM_API: string = __ORIGEM_API__
export const ORIGENS_APP: string[] = __ORIGENS_APP__
declare const __HOSTS_ARMAZENAMENTO__: string[]
/** Para onde o arquivo pode subir: `.sufixo` ou host exato. */
export const HOSTS_ARMAZENAMENTO = __HOSTS_ARMAZENAMENTO__
