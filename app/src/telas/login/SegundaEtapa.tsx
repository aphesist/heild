import { ArrowLeftIcon, LockKeyIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto } from '@/components/ui/formulario'
import { BLOQUEIO_MINUTOS, formatarCodigo, MAX_TENTATIVAS, usarCodigoRecuperacao } from '@/nucleo/repositorios/equipe'
import { AJUDA_DEMONSTRACAO, codigoDoAppValido, so6 } from './VerificacaoDuasEtapas'

/** Tentativas por conta: valem para a aba inteira, voltar não zera. */
const falhas = new Map<string, { n: number; ate: number }>()

export type ModoSegundaEtapa = 'app' | 'recuperacao' | 'bloqueado'

/**
 * Segunda etapa da entrada (01, 2.5): os 6 números do aplicativo ou um código
 * de recuperação (vale uma vez). Depois de 5 erros, a entrada espera.
 */
export function SegundaEtapa({ usuarioId, motivo, onConfirmado, onVoltar, inicioEm, erroInicial }: { usuarioId: string; motivo: string; onConfirmado: () => void; onVoltar: () => void; /** UI Lab. */ inicioEm?: ModoSegundaEtapa; erroInicial?: string }) {
  const bloqueadoAte = () => falhas.get(usuarioId)?.ate ?? 0
  const [modo, setModo] = useState<ModoSegundaEtapa>(() => inicioEm ?? (bloqueadoAte() > Date.now() ? 'bloqueado' : 'app'))
  const [codigo, setCodigo] = useState('')
  const [erro, setErro] = useState<string | null>(erroInicial ?? null)

  const falhou = (mensagem: string) => {
    const n = (falhas.get(usuarioId)?.n ?? 0) + 1
    if (n >= MAX_TENTATIVAS) {
      falhas.set(usuarioId, { n: 0, ate: Date.now() + BLOQUEIO_MINUTOS * 60_000 })
      setModo('bloqueado')
      return
    }
    falhas.set(usuarioId, { n, ate: 0 })
    setErro(`${mensagem} Restam ${MAX_TENTATIVAS - n} ${MAX_TENTATIVAS - n === 1 ? 'tentativa' : 'tentativas'}.`)
  }
  const certo = () => {
    falhas.delete(usuarioId)
    onConfirmado()
  }
  const trocar = (m: ModoSegundaEtapa) => {
    setModo(m)
    setCodigo('')
    setErro(null)
  }

  const voltar = (
    <button type="button" className="text-muted-foreground flex cursor-pointer items-center gap-1 self-center text-sm" onClick={onVoltar}>
      <ArrowLeftIcon className="size-3.5" /> Voltar
    </button>
  )

  if (modo === 'bloqueado')
    return (
      <div className="flex flex-col gap-4 text-sm" data-segunda-etapa="bloqueado">
        <p role="alert" className="bg-warning/15 flex items-start gap-2 rounded-md px-3 py-2.5 text-pretty">
          <LockKeyIcon className="text-warning mt-0.5 size-4 shrink-0" />
          Muitas tentativas erradas. Espere {BLOQUEIO_MINUTOS} minutos e tente de novo, ou peça ao Administrador para redefinir a sua verificação.
        </p>
        {voltar}
      </div>
    )

  return (
    <form
      className="flex flex-col gap-4"
      data-segunda-etapa={modo}
      onSubmit={async (e) => {
        e.preventDefault()
        setErro(null)
        if (modo === 'app') {
          if (!/^\d{6}$/.test(codigo)) return setErro('Digite os 6 números do app autenticador.')
          return codigoDoAppValido(codigo) ? certo() : falhou('Código errado.')
        }
        return (await usarCodigoRecuperacao(usuarioId, codigo)) ? certo() : falhou('Este código de recuperação não confere ou já foi usado.')
      }}
    >
      <p className="text-muted-foreground text-sm text-pretty">{modo === 'app' ? `${motivo} Digite o código do app autenticador.` : 'Digite um dos códigos de recuperação que você guardou. Cada um vale uma vez.'}</p>
      {modo === 'app' ? (
        <Campo rotulo="Código" erro={erro ?? undefined} ajuda={AJUDA_DEMONSTRACAO}>
          {(id) => <CampoTexto id={id} valor={codigo} onMudar={(v) => setCodigo(so6(v))} mono placeholder="000000" />}
        </Campo>
      ) : (
        <Campo rotulo="Código de recuperação" erro={erro ?? undefined}>
          {(id) => <CampoTexto id={id} valor={codigo} onMudar={(v) => setCodigo(formatarCodigo(v, 2))} mono placeholder="XXXX-XXXX" />}
        </Campo>
      )}
      <Button type="submit" className="rounded-full">
        Confirmar
      </Button>
      <button type="button" className="text-muted-foreground cursor-pointer self-center text-sm underline-offset-2 hover:underline" onClick={() => trocar(modo === 'app' ? 'recuperacao' : 'app')}>
        {modo === 'app' ? 'Usar um código de recuperação' : 'Usar o aplicativo autenticador'}
      </button>
      {voltar}
    </form>
  )
}
