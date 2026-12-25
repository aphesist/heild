import { ChatCircleIcon, CopyIcon, EnvelopeSimpleIcon, PhoneIcon, type Icon } from '@phosphor-icons/react'
import { useLoja } from '@/ambiente/loja'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { copiar } from '@/telas/login/VerificacaoDuasEtapas'

/**
 * Uma pessoa no diretório (01, adendo de 15/11), como no do Teams: foto, nome,
 * cargo, papel, setores e contato de trabalho. Nada de custo-hora, salário,
 * horas ou avaliações: o cartão nem recebe esses dados.
 */
export interface PessoaDoDiretorio {
  id: string
  nome: string
  email: string
  papel: string
  cargo?: string
  setores: string[]
  telefone?: string
  foto?: string
}

export function CartaoPessoa({ pessoa: p, voce, onMensagem }: { pessoa: PessoaDoDiretorio; voce?: boolean; onMensagem?: () => void }) {
  return (
    <article className="bg-surface shadow-cartao rounded-cartao flex min-w-0 flex-col gap-3 p-4" data-pessoa-diretorio={p.email} aria-label={p.nome}>
      <div className="flex min-w-0 items-start gap-3">
        <Avatar nome={p.nome} foto={p.foto} tamanho="lg" />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-sm font-medium break-words" title={p.nome}>
            {p.nome}
            {voce && <span className="text-muted-foreground font-normal"> (você)</span>}
          </h3>
          <p className="text-muted-foreground truncate text-xs" title={[p.cargo, p.papel].filter(Boolean).join(' · ')}>
            {[p.cargo, p.papel].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
      <ul className="flex min-w-0 flex-wrap gap-1" aria-label="Setores">
        {p.setores.map((s, i) => (
          <li key={`${i}-${s}`} className="max-w-full min-w-0">
            <Badge variant="neutro">{s}</Badge>
          </li>
        ))}
        {!p.setores.length && <li className="text-muted-foreground text-xs">Sem setor</li>}
      </ul>
      <dl className="flex min-w-0 flex-col">
        <Contato icone={EnvelopeSimpleIcon} rotulo="E-mail" valor={p.email} href={`mailto:${p.email}`} />
        {p.telefone && <Contato icone={PhoneIcon} rotulo="Telefone" valor={p.telefone} href={`tel:${p.telefone.replace(/[^\d+]/g, '')}`} />}
      </dl>
      {onMensagem && !voce && (
        <Button type="button" size="sm" variant="outline" className="w-fit rounded-full" onClick={onMensagem}>
          <ChatCircleIcon /> Mensagem
        </Button>
      )}
    </article>
  )
}

function Contato({ icone: Icone, rotulo, valor, href }: { icone: Icon; rotulo: string; valor: string; href: string }) {
  const loja = useLoja()
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <dt className="text-muted-foreground shrink-0">
        <Icone className="size-4" aria-label={rotulo} />
      </dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1">
        {/* No toque, o contato tem a altura de um alvo de 44 px. */}
        <a href={href} title={valor} className="flex min-w-0 flex-1 items-center underline-offset-2 hover:underline pointer-coarse:min-h-11">
          <span className="truncate">{valor}</span>
        </a>
        <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground shrink-0 rounded-full" aria-label={`Copiar ${rotulo.toLowerCase()}`} onClick={async () => ((await copiar(valor)) ? loja.toast(`${rotulo} copiado.`) : loja.toastErro('Não deu para copiar.'))}>
          <CopyIcon />
        </Button>
      </dd>
    </div>
  )
}
