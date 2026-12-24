import { ArrowsClockwiseIcon, ShieldCheckIcon, ShieldSlashIcon, ShieldWarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useLoja } from '@/ambiente/loja'
import { useConfirmar } from '@/components/kit'
import { FUSO } from '@/dados/timesheet-tempo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { desligarVerificacao, exigeSegundoFator, extrasDaConta, gerarCodigosRecuperacao, salvarVerificacao } from '@/nucleo/repositorios/equipe'
import { useEscritorio, useRegistro } from '@/nucleo/react'
import { CodigosRecuperacao, ConfigurarVerificacao } from './VerificacaoDuasEtapas'
import { plural } from '@/lib/plural'

/**
 * O estado da verificação em duas etapas de uma conta, com o que se pode fazer
 * dali: a própria pessoa liga, troca, gera códigos e desliga (se o papel não
 * obrigar); o Administrador só redefine a de outra pessoa, sem ver nada.
 */
export function BlocoVerificacao({ ligada, obrigatoria, ligadaEm, codigosRestantes, propria, nome, onLigar, onTrocar, onCodigos, onDesligar, onRedefinir }: { ligada: boolean; obrigatoria: boolean; ligadaEm?: string; /** `null`: a conta nunca gerou códigos. */ codigosRestantes?: number | null; propria: boolean; nome?: string; onLigar?: () => void; onTrocar?: () => void; onCodigos?: () => void; onDesligar?: () => void; onRedefinir?: () => void }) {
  const estado = ligada ? 'ligada' : obrigatoria ? 'pendente' : 'desligada'
  const Icone = { ligada: ShieldCheckIcon, pendente: ShieldWarningIcon, desligada: ShieldSlashIcon }[estado]
  const desde = ligadaEm ? ` desde ${new Date(ligadaEm).toLocaleDateString('pt-BR', { timeZone: FUSO })}` : ''
  const poucos = codigosRestantes === null || (codigosRestantes !== undefined && codigosRestantes <= 2)
  const titulo = { ligada: `Ligada${desde}`, pendente: 'Pendente', desligada: 'Desligada' }[estado]
  const detalhe = {
    ligada: propria ? 'A cada entrada, além da senha, o código do app autenticador.' : 'Entra com a senha e o código do app autenticador.',
    pendente: propria ? 'O seu papel exige: ligue agora, ou configure na próxima entrada.' : 'O papel exige: a pessoa configura na próxima entrada.',
    desligada: propria ? 'Recomendada: entra só quem tem a senha e o seu celular.' : 'Entra só com a senha.',
  }[estado]

  return (
    <div className="bg-sunken/60 flex min-w-0 flex-col gap-3 rounded-lg p-3" data-verificacao-estado={estado}>
      <div className="flex min-w-0 items-start gap-2">
        <Icone className={`mt-0.5 size-5 shrink-0 ${ligada ? 'text-success' : obrigatoria ? 'text-warning' : 'text-muted-foreground'}`} aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {titulo}
            {obrigatoria && <span className="text-muted-foreground font-normal"> · obrigatória para o papel</span>}
          </p>
          <p className="text-muted-foreground text-xs text-pretty">{detalhe}</p>
          {propria && ligada && codigosRestantes !== undefined && (
            <p className={poucos ? 'text-warning-text text-xs' : 'text-muted-foreground text-xs'} data-codigos-restantes={codigosRestantes ?? 'nenhum'}>
              {codigosRestantes === null ? 'Nenhum código de recuperação gerado ainda: gere e guarde.' : codigosRestantes === 0 ? 'Nenhum código de recuperação sobrando: gere novos.' : `${plural(codigosRestantes, 'código de recuperação sobrando', 'códigos de recuperação sobrando')}.`}
            </p>
          )}
        </div>
      </div>
      {(propria || (ligada && onRedefinir)) && (
        <div className="flex flex-wrap gap-2">
          {propria && !ligada && (
            <Button type="button" size="sm" className="rounded-full" onClick={onLigar}>
              <ShieldCheckIcon /> Ligar
            </Button>
          )}
          {propria && ligada && (
            <>
              <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={onTrocar}>
                Trocar aplicativo
              </Button>
              <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={onCodigos}>
                <ArrowsClockwiseIcon /> Novos códigos
              </Button>
              {!obrigatoria && (
                <Button type="button" size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={onDesligar}>
                  Desligar
                </Button>
              )}
            </>
          )}
          {!propria && ligada && onRedefinir && (
            <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={onRedefinir} aria-label={`Redefinir a verificação em duas etapas de ${nome}`}>
              <ArrowsClockwiseIcon /> Redefinir
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** A gestão da própria verificação (Minha conta): o bloco mais os modais de configurar e de códigos novos. */
export function VerificacaoDoPerfil({ usuarioId }: { usuarioId: string }) {
  const loja = useLoja()
  const confirmar = useConfirmar()
  const escritorio = useEscritorio()
  const linha = useRegistro('usuario', usuarioId)
  const [modal, setModal] = useState<'configurar' | 'codigos' | null>(null)
  const [codigos, setCodigos] = useState<string[]>([])
  if (!linha) return null
  const politica = escritorio?.configuracao.segundo_fator
  const obrigatoria = exigeSegundoFator(linha.papel, politica)
  const verificacao = extrasDaConta(linha).verificacao
  const avisar = (e: unknown) => loja.toastErro(e instanceof Error ? e.message : String(e))

  return (
    <>
      <BlocoVerificacao
        propria
        ligada={linha.segundo_fator}
        obrigatoria={obrigatoria}
        ligadaEm={verificacao?.ligada_em}
        codigosRestantes={linha.segundo_fator ? (verificacao ? verificacao.codigos.length : null) : undefined}
        onLigar={() => setModal('configurar')}
        onTrocar={() => setModal('configurar')}
        onCodigos={async () => {
          if (!(await confirmar({ titulo: 'Gerar novos códigos de recuperação?', descricao: 'Os códigos anteriores deixam de valer na hora.', acao: 'Gerar novos' }))) return
          try {
            setCodigos(await gerarCodigosRecuperacao(usuarioId))
            setModal('codigos')
          } catch (e) {
            avisar(e)
          }
        }}
        onDesligar={async () => {
          if (!(await confirmar({ titulo: 'Desligar a verificação em duas etapas?', descricao: 'A entrada passa a pedir só a senha, e os códigos de recuperação deixam de valer.', acao: 'Desligar', perigo: true }))) return
          try {
            desligarVerificacao(usuarioId)
            loja.toast('Verificação em duas etapas desligada.')
          } catch (e) {
            avisar(e)
          }
        }}
      />
      {modal && (
        <Dialog open onOpenChange={(v) => !v && setModal(null)}>
          <DialogContent className="bg-surface sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{modal === 'codigos' ? 'Novos códigos de recuperação' : linha.segundo_fator ? 'Trocar o aplicativo' : 'Ligar a verificação em duas etapas'}</DialogTitle>
              <DialogDescription>{modal === 'codigos' ? 'Guarde agora: eles não aparecem de novo.' : linha.segundo_fator ? 'O aplicativo e os códigos anteriores deixam de valer quando você concluir.' : 'Aplicativo autenticador e códigos de recuperação.'}</DialogDescription>
            </DialogHeader>
            {modal === 'codigos' ? (
              <div className="flex min-w-0 flex-col gap-3">
                <CodigosRecuperacao codigos={codigos} />
                <Button type="button" className="self-end rounded-full" onClick={() => setModal(null)}>
                  Já guardei
                </Button>
              </div>
            ) : (
              <ConfigurarVerificacao
                conta={linha.email_login}
                escritorio={escritorio?.razao_social ?? ''}
                rotuloFinal="Concluir"
                onPronto={async (novos) => {
                  await salvarVerificacao(usuarioId, novos)
                  setModal(null)
                  loja.toast(linha.segundo_fator ? 'Aplicativo trocado.' : 'Verificação em duas etapas ligada.')
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
