import { useMemo } from 'react'
import { useTabela } from '@/nucleo/react'
import { integranteDeAtendimento } from './motor'

/** O escritório tem o integrante de Atendimento contratado e ativo? Sem ele, a triagem do compartilhado é o chatbot. */
export function useTemIntegrante() {
  const assinatura = useTabela('assinatura')
  const integrantes = useTabela('integrante')
  return useMemo(() => integranteDeAtendimento(assinatura, integrantes), [assinatura, integrantes])
}
