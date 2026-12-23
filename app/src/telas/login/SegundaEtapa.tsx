import { ArrowLeftIcon, LockKeyIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto } from '@/components/ui/formulario'
import { banco } from '@/nucleo/banco'
import { useRegistro } from '@/nucleo/react'
import { acertouSegundaEtapa, BLOQUEIO_MINUTOS, ehUnicoAdministrador, errouSegundaEtapa, esperaDaSegundaEtapa, formatarCodigo, usarCodigoRecuperacao } from '@/nucleo/repositorios/equipe'
import { AJUDA_DEMONSTRACAO, codigoDoAppValido, so6 } from './VerificacaoDuasEtapas'

const horaCurta = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

export type ModoSegundaEtapa = 'app' | 'recuperacao' | 'bloqueado'

/**
 * Segunda etapa da entrada (01, 2.5): os 6 números do aplicativo ou um código
 * de recuperação (vale uma vez). Depois de 5 erros, a entrada espera; a espera
 * fica na conta, então recarregar a página não a zera.
 */
export function SegundaEtapa({ usuarioId, motivo, onConfirmado, onVoltar, inicioEm, erroInicial }: { usuarioId: string; motivo: string; onConfirmado: () => void; onVoltar: () => void; /** UI Lab. */ inicioEm?: ModoSegundaEtapa; erroInicial?: string }) {
  const conta = useRegistro('usuario', usuarioId)
  const liberaEm = esperaDaSegundaEtapa(conta)
  const [escolhido, setModo] = useState<ModoSegundaEtapa>(() => (inicioEm === 'recuperacao' ? 'recuperacao' : 'app'))
  const modo: ModoSegundaEtapa = inicioEm === 'bloqueado' || liberaEm ? 'bloqueado' : escolhido
  const [codigo, setCodigo] = useState('')
  const [erro, setErro] = useState<string | null>(erroInicial ?? null)
  const [, redesenhar] = useState(0)
  // Na hora de liberar, a tela sai do bloqueio sozinha.
  useEffect(() => {
    if (!liberaEm) return
    const t = window.setTimeout(() => redesenhar((n) => n + 1), Math.max(0, Date.parse(liberaEm) - Date.now()) + 500)
    return () => window.clearTimeout(t)
  }, [liberaEm])
  // Único Administrador: não há outra pessoa no escritório para redefinir (proposta, a confirmar).
  const semQuemRedefina = ehUnicoAdministrador(conta, banco.ler('usuario'))

  const falhou = (mensagem: string) => {
    const r = errouSegundaEtapa(usuarioId)
    if ('liberaEm' in r) {
      setCodigo('')
      setErro(null)
      return
    }
    setErro(`${mensagem} Restam ${r.restantes} ${r.restantes === 1 ? 'tentativa' : 'tentativas'}.`)
  }
  const certo = () => {
    acertouSegundaEtapa(usuarioId)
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
          <span>
            Muitas tentativas erradas. {liberaEm ? `Dá para tentar de novo às ${horaCurta(liberaEm)}.` : `Espere ${BLOQUEIO_MINUTOS} minutos e tente de novo.`}{' '}
            {semQuemRedefina ? 'Sem o aplicativo e os códigos, fale com o suporte da Heild, que confere a sua identidade.' : 'Se preciso, peça ao Administrador para redefinir a sua verificação.'}
          </span>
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
      {modo === 'recuperacao' && (
        <p className="text-muted-foreground text-xs text-pretty">{semQuemRedefina ? 'Sem os códigos também? A recuperação é pelo suporte da Heild, com conferência de identidade.' : 'Sem os códigos também? O Administrador do escritório redefine a sua verificação.'}</p>
      )}
      {voltar}
    </form>
  )
}
