import { Fragment } from 'react'

/** E-mail ou domínio em coluna estreita: quebra depois do @ e antes de cada ponto, não no meio da palavra. */
export const quebravel = (texto: string) =>
  texto.split(/(?<=@)|(?=\.)/).map((parte, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {parte}
    </Fragment>
  ))
