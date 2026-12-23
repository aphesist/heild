/**
 * A trava do código de vínculo: ele só vai para os ids da extensão publicada (Chrome e Edge),
 * de `VITE_HEILD_EXTENSAO_IDS`. O id vem no endereço, e um link forjado não pode entregar a
 * credencial da pessoa a outra extensão. Lista vazia: ninguém.
 */
export const idPermitido = (id: string, lista: unknown): boolean =>
  /^[a-p]{32}$/.test(id) && String(lista ?? '').split(',').map((s) => s.trim()).includes(id)
