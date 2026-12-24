import { SemQuebra } from '@/lib/siglas'
import { ArrowsClockwiseIcon, CheckCircleIcon, DotsThreeIcon, FlowArrowIcon, LinkBreakIcon, PlugsIcon, QrCodeIcon, SealCheckIcon, ShieldCheckIcon, ShieldWarningIcon, StarIcon, WarningIcon, WhatsappLogoIcon, type Icon } from '@phosphor-icons/react'
import { ValorEditavel } from '@/components/kit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ItemMenu, Menu } from '@/components/ui/menu'
import { rotuloSetor } from '@/dados/crm'
import { cn } from '@/lib/utils'
import type { SetorIntegrante } from '@/theme/tipos'
import { comModo, comSetores, conferirNumero, rotuloModo, rotuloQuemPassa, rotuloTriagem, situacaoAceite, triagemEfetiva, type CanalNumero, type EstadoCanal, type ModoCanal, type QuemPassaPeloMenu, type TriagemCanal } from './canais'

/** Setores que podem atender pelo WhatsApp (o Financeiro do escritório e o BPO têm canal próprio). */
export const setoresDoAtendimento = Object.keys(rotuloSetor) as SetorIntegrante[]
export const opcoesSetor = (setores: SetorIntegrante[] = setoresDoAtendimento) => setores.map((s) => ({ valor: s, rotulo: rotuloSetor[s] ?? s }))

/** Os setores em poucas palavras: os três primeiros e quantos faltam. */
export function setoresResumidos(s: string[]) {
  const nomes = s.map((x) => rotuloSetor[x as SetorIntegrante] ?? x)
  if (nomes.length <= 3) return nomes.length < 2 ? (nomes[0] ?? '') : `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`
  return `${nomes.slice(0, 3).join(', ')} e mais ${nomes.length - 3}`
}

const saude: Record<EstadoCanal, { palavra: string; variante: 'sucesso' | 'destaque' | 'erro' | 'neutro'; icone: Icon; texto: string }> = {
  conectada: { palavra: 'Conectado', variante: 'sucesso', icone: CheckCircleIcon, texto: 'enviando e recebendo' },
  restrita: { palavra: 'Restrito', variante: 'destaque', icone: WarningIcon, texto: 'o WhatsApp deu sinal de limite: por 24 h, só responde a quem já escreveu' },
  pedindo_qr: { palavra: 'Pede o QR', variante: 'destaque', icone: QrCodeIcon, texto: 'leia o QR com o celular do escritório para voltar a enviar e receber' },
  caida: { palavra: 'Caiu', variante: 'erro', icone: LinkBreakIcon, texto: 'nada entra nem sai por aqui até reconectar; a triagem está em pausa' },
  desconectada: { palavra: 'Desligado', variante: 'neutro', icone: PlugsIcon, texto: 'as conversas ficam no CRM; nada entra nem sai por este número' },
}
export const saudeDoCanal = (e: EstadoCanal) => saude[e]

const quando = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : `${d.toLocaleDateString('pt-BR')}, às ${d.toTimeString().slice(0, 5)}`
}

export interface PropsCartaoNumero {
  numero: CanalNumero
  /** Há integrante de Atendimento contratado e ativo. */
  temIntegrante: boolean
  /** Só o Administrador muda; os outros leem. */
  podeMudar: boolean
  onMudar: (n: CanalNumero) => void
  onLigar: () => void
  onDesligar: () => void
  onVerificar: () => void
  onVerAceite: () => void
  onAceitar: () => void
  onAbrirFluxo: () => void
  onPrincipal: () => void
  verificando?: boolean
  className?: string
}

/**
 * Cartão de um número (04, A.1): o modo, os setores, a triagem, a saúde e o
 * aceite do risco. Cada valor muda no lugar; o cartão tem a altura do conteúdo.
 */
export function CartaoNumero({ numero: n, temIntegrante, podeMudar, onMudar, onLigar, onDesligar, onVerificar, onVerAceite, onAceitar, onAbrirFluxo, onPrincipal, verificando, className }: PropsCartaoNumero) {
  const s = saude[n.estado]
  const aceite = situacaoAceite(n)
  const triagem = triagemEfetiva(n, temIntegrante)
  const compartilhado = n.modo === 'compartilhado'
  const gravar = (novo: CanalNumero) => {
    const problema = conferirNumero(novo)
    if (problema) throw new Error(problema)
    onMudar(novo)
  }
  const opcoesTriagem = (['integrante', 'menu', 'manual'] as TriagemCanal[]).filter((t) => temIntegrante || t !== 'integrante').map((t) => ({ valor: t, rotulo: rotuloTriagem[t] }))
  return (
    <article aria-label={`Número ${n.numero}`} data-numero={n.id} data-estado={n.estado} className={cn('bg-surface shadow-cartao rounded-cartao flex min-w-0 flex-col gap-3 p-4 sm:p-5', className)}>
      <header className="flex items-start gap-3">
        <WhatsappLogoIcon className="text-muted-foreground mt-1 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 grow">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-medium">
            <span className="whitespace-nowrap tabular-nums">{n.numero}</span>
            <Badge variant={s.variante}>
              <s.icone /> {s.palavra}
            </Badge>
            {n.principal && <Badge variant="outline">principal</Badge>}
          </h3>
          <p className="text-muted-foreground min-w-0 text-sm break-words">
            <ValorEditavel rotulo="Nome no WhatsApp" valor={n.nome} desabilitado={!podeMudar} config={{ tipo: 'texto', validar: (v) => (v.trim().length < 3 ? 'Escreva o nome que o cliente vê.' : null) }} onMudar={(v) => gravar({ ...n, nome: v })} />
          </p>
        </div>
        {podeMudar && (
          <Menu
            align="end"
            gatilho={
              <Button size="icon-sm" variant="ghost" className="-mt-0.5 -mr-1 shrink-0 rounded-full" aria-label={`Mais ações de ${n.numero}`}>
                <DotsThreeIcon weight="bold" />
              </Button>
            }
          >
            <ItemMenu icone={<ArrowsClockwiseIcon />} onClick={onVerificar}>
              Verificar a conexão
            </ItemMenu>
            {!n.principal && (
              <ItemMenu icone={<StarIcon />} detalhe="recebe os leads, o site e os setores sem número" onClick={onPrincipal}>
                Tornar principal
              </ItemMenu>
            )}
            {n.estado !== 'desconectada' && (
              <ItemMenu icone={<PlugsIcon />} detalhe="as conversas ficam no CRM" onClick={onDesligar}>
                Desconectar o número
              </ItemMenu>
            )}
          </Menu>
        )}
      </header>

      {/* O número em frases: o valor sublinhado muda no lugar. */}
      <div className="flex flex-col gap-1 text-sm leading-relaxed">
        <p>
          <ValorEditavel
            rotulo="Uso do número"
            valor={n.modo}
            desabilitado={!podeMudar}
            config={{ tipo: 'escolha', opcoes: (['compartilhado', 'setor'] as ModoCanal[]).map((m) => ({ valor: m, rotulo: m === 'setor' ? 'De um setor' : 'Compartilhado por vários setores' })) }}
            formatar={(v) => rotuloModo[v as ModoCanal]}
            onMudar={(v) => gravar(comModo(n, v as ModoCanal, temIntegrante))}
          />
          {compartilhado ? ': atende ' : ': '}
          {compartilhado ? (
            <ValorEditavel key="setores" rotulo="Setores atendidos" valor={n.setores_atendidos as string[]} desabilitado={!podeMudar} config={{ tipo: 'multipla', opcoes: opcoesSetor(), outra: false }} formatar={setoresResumidos} onMudar={(v) => {
              if (!v.length) throw new Error('Escolha ao menos um setor.')
              gravar(comSetores(n, setoresDoAtendimento.filter((x) => v.includes(x))))
            }} />
          ) : (
            <ValorEditavel key="setor" rotulo="Setor do número" valor={n.setores_atendidos[0] as string} desabilitado={!podeMudar} config={{ tipo: 'escolha', opcoes: opcoesSetor() }} onMudar={(v) => gravar({ ...n, setores_atendidos: [v as SetorIntegrante], setor_entrada_id: v as SetorIntegrante })} />
          )}
          .
        </p>
        {compartilhado && (
          <>
            <p>
              Triagem:{' '}
              <ValorEditavel rotulo="Quem faz a triagem" valor={triagem as string} desabilitado={!podeMudar} config={{ tipo: 'escolha', opcoes: opcoesTriagem }} onMudar={(v) => gravar({ ...n, triagem: v as TriagemCanal })} />
              . O que ninguém rotear fica com{' '}
              <ValorEditavel rotulo="Setor de entrada" valor={n.setor_entrada_id as string} desabilitado={!podeMudar} config={{ tipo: 'escolha', opcoes: opcoesSetor(n.setores_atendidos) }} onMudar={(v) => gravar({ ...n, setor_entrada_id: v as SetorIntegrante })} />.
            </p>
            {triagem === 'menu' && (
              <p>
                Passa pelo menu:{' '}
                <ValorEditavel rotulo="Quem passa pelo menu" valor={n.quem_passa_pelo_menu as string} desabilitado={!podeMudar} config={{ tipo: 'escolha', opcoes: (Object.keys(rotuloQuemPassa) as QuemPassaPeloMenu[]).map((q) => ({ valor: q, rotulo: rotuloQuemPassa[q] })) }} onMudar={(v) => gravar({ ...n, quem_passa_pelo_menu: v as QuemPassaPeloMenu })} />.
              </p>
            )}
          </>
        )}
      </div>

      {compartilhado && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="min-w-0">{triagem === 'integrante' ? 'O cliente conversa; não recebe menu.' : triagem === 'menu' ? (temIntegrante ? 'O cliente recebe um menu, mesmo com integrante contratado. Conversando, ele chega mais rápido ao setor.' : 'Sem integrante contratado, o cliente escolhe o assunto num menu.') : 'Toda conversa nova espera uma pessoa repassar.'}</span>
          <Button size="sm" variant="ghost" className="text-foreground h-7 rounded-full px-2 text-xs" onClick={onAbrirFluxo}>
            <FlowArrowIcon /> {triagem === 'menu' ? 'Abrir o fluxo do chatbot' : 'Fluxo de reserva'}
          </Button>
        </p>
      )}

      <div className="divide-border/70 mt-auto flex flex-col divide-y border-t pt-1 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
          <span className="text-muted-foreground min-w-0 grow basis-40">
            <span className="text-foreground">Conexão:</span> {n.provedor === 'whatsapp_cloud' ? 'API oficial da Meta' : 'por QR'}; {n.estado === 'conectada' && n.estado_detalhe ? n.estado_detalhe : s.texto}
          </span>
          {podeMudar && n.estado !== 'conectada' && n.estado !== 'restrita' && (
            <Button size="sm" className="rounded-full" onClick={onLigar}>
              <QrCodeIcon /> {n.estado === 'desconectada' ? 'Ligar de novo' : 'Reconectar'}
            </Button>
          )}
          {verificando && <span role="status" className="text-muted-foreground">verificando…</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
          {aceite === 'dispensado' ? (
            <span className="text-muted-foreground flex min-w-0 grow basis-40 items-start gap-1.5">
              <SealCheckIcon className="text-success mt-px size-4 shrink-0" /> Conexão oficial: não precisa de aceite de risco.
            </span>
          ) : aceite === 'valido' && n.aceite ? (
            <>
              <span className="text-muted-foreground flex min-w-0 grow basis-40 items-start gap-1.5">
                <ShieldCheckIcon className="text-success mt-px size-4 shrink-0" />
                <span>
                  Risco aceito por {n.aceite.por} em {quando(n.aceite.em)}, versão {n.aceite.versao} do texto.
                </span>
              </span>
              <Button size="sm" variant="ghost" className="h-7 rounded-full px-2 text-xs" onClick={onVerAceite}>
                Ver o texto aceito
              </Button>
            </>
          ) : (
            <>
              <span className="flex min-w-0 grow basis-40 items-start gap-1.5">
                <ShieldWarningIcon className="text-warning mt-px size-4 shrink-0" /> {aceite === 'renovar' ? 'O texto do aceite mudou: aceite a versão nova em até 30 dias, ou o número pausa.' : aceite === 'vencido' ? 'O prazo do aceite novo passou: o número está em pausa.' : n.estado === 'conectada' || n.estado === 'restrita' ? 'Falta o aceite do risco deste número. Leia e aceite para ele continuar ligado.' : 'Falta o aceite do risco: sem ele, o número não liga.'}
              </span>
              {podeMudar && (
                <Button size="sm" variant="outline" className="rounded-full" onClick={onAceitar}>
                  Ler e aceitar
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </article>
  )
}

/** Escolha do modo do número: as duas formas lado a lado, com o que muda em cada uma. */
export function SeletorModo({ valor, onMudar, desabilitado }: { valor: ModoCanal; onMudar: (m: ModoCanal) => void; desabilitado?: boolean }) {
  const opcoes: { valor: ModoCanal; titulo: string; texto: string }[] = [
    { valor: 'compartilhado', titulo: 'Compartilhado', texto: 'Um número para vários setores. O integrante de Atendimento conversa e repassa ao setor certo; o cliente não troca de número.' },
    { valor: 'setor', titulo: 'De um setor', texto: 'O cliente fala direto com o setor. Bom para quem recebe muita mensagem do mesmo assunto, como o DP.' },
  ]
  return (
    <div role="radiogroup" aria-label="Uso do número" className="grid gap-2 sm:grid-cols-2">
      {opcoes.map((o) => (
        <button
          key={o.valor}
          type="button"
          role="radio"
          aria-checked={valor === o.valor}
          disabled={desabilitado}
          onClick={() => onMudar(o.valor)}
          className={cn('bg-raised flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60', valor === o.valor ? 'border-foreground' : 'border-border hover:border-foreground/40')}
        >
          <span className="flex items-center gap-2 font-medium">
            <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border', valor === o.valor ? 'border-foreground' : 'border-muted-foreground')}>
              {valor === o.valor && <span className="bg-foreground size-2 rounded-full" />}
            </span>
            <SemQuebra>{o.titulo}</SemQuebra>
          </span>
          <span className="text-muted-foreground text-xs text-pretty">{o.texto}</span>
        </button>
      ))}
    </div>
  )
}
