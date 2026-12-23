import { ArrowsClockwiseIcon, CheckCircleIcon, ClockCounterClockwiseIcon, CopyIcon, HourglassMediumIcon, KeyIcon, LockKeyIcon, type Icon } from '@phosphor-icons/react'
import { useLoja } from '@/ambiente/loja'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { FUSO } from '@/dados/timesheet-tempo'
import { agoraDaDemonstracao, VALIDADE_CODIGO_HORAS } from '@/nucleo/repositorios/equipe'
import { copiar } from '@/telas/login/VerificacaoDuasEtapas'

/**
 * O cartão do código de acesso (adendo de 15/11): o código aparece uma vez,
 * logo depois de gerado, para o Administrador entregar por fora. Depois o
 * cartão mostra só o estado da conta, a validade e "gerar outro".
 */

export type EstadoAcesso = 'aguardando' | 'vencido' | 'bloqueado' | 'sem_codigo' | 'ativa'

export const seloDoAcesso: Record<EstadoAcesso, { rotulo: string; variante: 'destaque' | 'erro' | 'sucesso' | 'neutro'; icone: Icon }> = {
  aguardando: { rotulo: 'Aguardando primeiro acesso', variante: 'destaque', icone: HourglassMediumIcon },
  vencido: { rotulo: 'Código vencido', variante: 'erro', icone: ClockCounterClockwiseIcon },
  bloqueado: { rotulo: 'Muitas tentativas', variante: 'erro', icone: LockKeyIcon },
  sem_codigo: { rotulo: 'Sem código válido', variante: 'neutro', icone: KeyIcon },
  ativa: { rotulo: 'Ativa', variante: 'sucesso', icone: CheckCircleIcon },
}

export function SeloAcesso({ estado }: { estado: EstadoAcesso }) {
  const s = seloDoAcesso[estado]
  return (
    <Badge variant={s.variante} data-selo-acesso={estado}>
      <s.icone />
      {s.rotulo}
    </Badge>
  )
}

export const quandoCompleto = (iso: string) => new Date(iso).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: FUSO })

/** "47 h", "35 min": quanto falta para vencer. */
export function falta(iso: string, agora = agoraDaDemonstracao()) {
  const ms = new Date(iso).getTime() - agora
  if (ms <= 0) return ''
  const horas = Math.floor(ms / 3_600_000)
  return horas >= 1 ? `${horas} h` : `${Math.max(1, Math.ceil(ms / 60_000))} min`
}

export function CartaoCodigoAcesso({ email, estado, codigo, expiraEm, liberaEm, onGerar, gerando }: { email: string; estado: EstadoAcesso; /** Só existe logo depois de gerar; o banco guarda apenas o resumo. */ codigo?: string; expiraEm?: string; liberaEm?: string; onGerar?: () => void; gerando?: boolean }) {
  const loja = useLoja()
  const restante = expiraEm ? falta(expiraEm) : ''
  const hora = liberaEm ? new Date(liberaEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''
  const explicacao: Record<EstadoAcesso, string> = {
    aguardando: 'O código foi mostrado só na hora em que foi gerado. Se a pessoa não o tem, gere outro: o anterior deixa de valer.',
    vencido: 'O código venceu sem ser usado. Gere outro e entregue de novo.',
    bloqueado: `Erraram o código 5 vezes: a entrada com ele está parada${hora ? ` até ${hora}` : ''}. Gerar outro libera na hora.`,
    sem_codigo: 'Esta conta não tem um código valendo.',
    ativa: 'A pessoa já fez o primeiro acesso e entra com o e-mail e a senha.',
  }

  return (
    <div className="bg-raised shadow-contorno flex min-w-0 flex-col gap-3 rounded-lg p-4" data-cartao-codigo={codigo ? 'novo' : estado}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 grow basis-40 truncate text-sm font-medium" title={email}>
          {email}
        </span>
        <SeloAcesso estado={estado} />
      </div>
      {codigo ? (
        <>
          <output aria-label="Código de acesso" className="bg-sunken flex justify-center rounded-md px-2 py-4 font-mono text-2xl tracking-wide break-all select-all sm:text-3xl" data-codigo-texto>
            {codigo}
          </output>
          <p className="text-muted-foreground text-sm text-pretty">Entregue por um canal seu (em pessoa, por telefone ou mensagem). Ele vale uma vez e não aparece de novo depois que você fechar.</p>
        </>
      ) : (
        <p className="text-muted-foreground text-sm text-pretty">{explicacao[estado]}</p>
      )}
      {expiraEm && estado !== 'ativa' && (
        <p className={cn('text-sm', !restante && 'text-destructive-text')} data-validade>
          {restante ? `Vale até ${quandoCompleto(expiraEm)} · faltam ${restante} das ${VALIDADE_CODIGO_HORAS} h` : `Venceu em ${quandoCompleto(expiraEm)}`}
        </p>
      )}
      {(codigo || (onGerar && estado !== 'ativa')) && (
        <div className="flex flex-wrap gap-2">
          {codigo && (
            <Button type="button" size="sm" className="rounded-full" onClick={async () => ((await copiar(codigo)) ? loja.toast('Código copiado.') : loja.toastErro('Não deu para copiar. Selecione o código e copie à mão.'))}>
              <CopyIcon /> Copiar código
            </Button>
          )}
          {onGerar && (
            <Button type="button" size="sm" variant="outline" className="rounded-full" disabled={gerando} onClick={onGerar}>
              <ArrowsClockwiseIcon /> {estado === 'sem_codigo' ? 'Gerar código' : 'Gerar outro'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
