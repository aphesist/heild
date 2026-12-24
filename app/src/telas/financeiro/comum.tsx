import { ArrowsClockwiseIcon, BankIcon, DownloadSimpleIcon, GavelIcon, GearSixIcon, ListBulletsIcon, ReceiptIcon, ScalesIcon, TableIcon, UploadSimpleIcon } from '@phosphor-icons/react'
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useEfeitosCartao } from '@/ambiente/efeitos'
import { useNavegacao } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Carregando } from '@/components/kit'
import { Numero as NumeroBase } from '@/components/compostos/blocos'
import { CartaoAprovacao } from '@/components/compostos/cartoes-chat'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ItemMenu, Menu, RotuloMenu } from '@/components/ui/menu'
import { Orb } from '@/components/ui/orb'
import { integrantes } from '@/dados/exemplo'
import { useAparencia } from '@/hooks/useAparencia'
import { semQuebrarCodigo, SemQuebra } from '@/lib/siglas'
import { cn } from '@/lib/utils'
import { Alcadas, ConectarConta, ConectarProvedor, ConfigNfse, ExportarFin, ImportarFinanceiro, PlanoContas, PoliticaInadimplencia, TabelaAvulsos } from './configuracao'
import { INTEGRANTE_FIN, useFin, useRelogio, type Fin } from './dados'
import { rotuloSituacao, type SituacaoTela } from './dominio'
import { faltam, plural } from '@/lib/plural'

export { Caixa, Propriedade, TituloBloco } from '@/components/compostos/blocos'

/** Real sem centavos (totais) ou com centavos (faturas). */
const formatoReal = [0, 2].map((casas) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: casas, maximumFractionDigits: casas }))
export const brl = (v: number, centavos = false) => formatoReal[centavos ? 1 : 0].format(v).replace('-', '−')
/** Margem em %, com o limite que ainda diz alguma coisa: "−3.703.629.900%" não cabe nem informa. */
export const pct = (v: number) => (Math.abs(v) > 999 ? `${v < 0 ? 'abaixo de −' : 'acima de '}999%` : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }).replace('-', '−')}%`)
/** Com sinal, para ajustes: +1.200 ou −1.200. */
export const comSinal = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toLocaleString('pt-BR')}`
/** Milhares compactos para eixos: R$ 198 mil. */
export const mil = (v: number) => `R$ ${Math.round(v / 1000).toLocaleString('pt-BR')} mil`

/** "1 fatura", "3 faturas": a contagem no texto concorda com o número. */
export { plural }

/** As linhas da lista: os filhos do primeiro elemento (`ul`, `ol` ou a pilha de cartões). */
const linhasDe = (el: HTMLElement) => [...(el.firstElementChild?.children ?? [])] as HTMLElement[]

/** As linhas de texto que se veem dentro de um item (o texto só para leitor de tela não conta). */
function textosDe(item: HTMLElement) {
  const caixas: DOMRect[] = []
  const nos = document.createTreeWalker(item, NodeFilter.SHOW_TEXT)
  const faixa = document.createRange()
  while (nos.nextNode()) {
    if (!nos.currentNode.textContent?.trim()) continue
    faixa.selectNodeContents(nos.currentNode)
    for (const r of faixa.getClientRects()) if (r.width > 2 && r.height > 6) caixas.push(r)
  }
  return caixas
}

/**
 * Lista que pode crescer muito: até o teto, a altura do que carrega; além dele,
 * rola dentro do card, com o esmaecido (nunca empurra a página nem corta seco).
 * O teto recua até o último texto que cabe: ele aparece sumindo no esmaecido e
 * mostra que há mais, mesmo quando o teto cairia no fim exato de uma linha. O
 * rodapé diz até qual item a pessoa vê e quantos são ("8 de 200").
 * O recuo de 8px deixa o realce das linhas (`-mx-2`) aparecer inteiro; `rente`
 * é para a lista que já vai de borda a borda do card.
 */
export function ListaRolavel({ children, principal, rente, className }: { children: ReactNode; /** A lista da tela (teto maior). */ principal?: boolean; rente?: boolean; className?: string }) {
  const area = useRef<HTMLElement | null>(null)
  const [conta, setConta] = useState<{ ate: number; total: number } | null>(null)
  const contar = useCallback(() => {
    const el = area.current
    if (!el) return
    const linhas = linhasDe(el)
    const rola = el.scrollHeight > el.clientHeight + 1 && linhas.length > 1
    const fim = el.getBoundingClientRect().bottom - 4
    const ate = rola ? linhas.filter((l) => l.getBoundingClientRect().top < fim).length : 0
    setConta((c) => (!rola ? null : c?.ate === ate && c.total === linhas.length ? c : { ate, total: linhas.length }))
  }, [])
  const ajustar = useCallback(() => {
    const el = area.current
    if (!el) return
    const rolado = el.scrollTop
    el.style.maxHeight = ''
    const teto = parseFloat(getComputedStyle(el).maxHeight)
    if (el.scrollHeight > teto + 1) {
      const topo = el.getBoundingClientRect().top - el.scrollTop
      // Com menos de 60px escondidos o esmaecido encolhe e cai no respiro: o corte fica antes disso.
      const limite = Math.min(teto, el.scrollHeight - 60)
      const linhas = linhasDe(el)
      let altura = 0
      for (let i = linhas.length - 1; i >= 0 && !altura; i--) {
        if (linhas[i].getBoundingClientRect().top - topo > limite) continue
        for (const r of textosDe(linhas[i])) {
          const y = r.top + r.height * 0.9 - topo
          if (y <= limite && y > altura) altura = y
        }
      }
      if (altura) el.style.maxHeight = `${altura}px`
    }
    if (el.scrollTop !== rolado) el.scrollTop = rolado
    contar()
  }, [contar])
  useLayoutEffect(() => {
    ajustar()
    const lista = area.current?.firstElementChild
    if (!lista || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(ajustar)
    ro.observe(lista)
    window.addEventListener('resize', ajustar)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', ajustar)
    }
  }, [ajustar, children])
  return (
    <>
      {/* No toque, a área de 44px do último botão passa do fim da lista: sem a folga de 14px ela rolaria à toa, com o esmaecido aceso. */}
      <AreaRolagem ref={area} onScroll={contar} className={cn(!rente && '-mx-2 px-2', 'pointer-coarse:-mb-3.5 pointer-coarse:pb-3.5', principal ? 'max-h-[72vh] sm:max-h-[60vh] pointer-coarse:max-h-[calc(72vh+0.875rem)] sm:pointer-coarse:max-h-[calc(60vh+0.875rem)]' : 'max-h-96 pointer-coarse:max-h-[calc(24rem+0.875rem)]', className)}>
        {children}
      </AreaRolagem>
      {conta && (
        <p data-conta-lista="" className={cn('text-muted-foreground pt-1 text-xs tabular-nums pointer-coarse:pt-4.5', rente && 'px-4 pb-3 sm:px-5')}>
          {conta.ate.toLocaleString('pt-BR')} de {conta.total.toLocaleString('pt-BR')}
        </p>
      )}
    </>
  )
}

/**
 * O que falta para o botão da gaveta acender: fica no fim do formulário, logo
 * acima do botão. Em formulário longo o fim fica abaixo da dobra: aí o campo
 * obrigatório também diz que é obrigatório. É ajuda, não acusação (o formulário recém-aberto não mostra erro).
 * Passe só o que falta: `!nome && 'o nome'`.
 */
export function Falta({ itens }: { itens: (string | false | null | undefined)[] }) {
  const falta = itens.filter((x): x is string => !!x)
  return (
    <p role="status" className="text-muted-foreground text-xs empty:hidden">
      {falta.length > 0 && `${faltam(falta, ['Falta', 'Faltam'], (xs) => new Intl.ListFormat('pt-BR', { type: 'conjunction' }).format(xs))}.`}
    </p>
  )
}

/** O número grande do topo. Valor na casa dos milhões ou bilhões diminui o corpo em vez de quebrar no meio. */
export function Numero(p: ComponentProps<typeof NumeroBase>) {
  if (typeof p.valor !== 'string' || typeof p.rotulo !== 'string' || p.valor.length <= 12) return <NumeroBase {...p} />
  return <NumeroBase valor={<span className={cn('whitespace-nowrap', p.valor.length > 14 ? 'text-lg xl:text-xl' : 'text-xl xl:text-2xl')}>{p.valor}</span>} rotulo={p.rotulo} detalhe={p.detalhe} />
}

/** Moldura das abas: rolagem, largura e o estado "carregando" enquanto o banco do Financeiro chega. */
export function PaginaFin({ fin, children }: { fin: Fin; children: ReactNode }) {
  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-4 pt-1">{fin.politica ? children : <Carregando rotulo="Carregando o Financeiro" linhas={6} />}</div>
    </AreaRolagem>
  )
}

export type ModalConfig = 'provedor' | 'nfse' | 'politica' | 'conta' | 'plano' | 'alcadas' | 'importar' | 'avulsos' | 'exportar'

/**
 * Cabeçalho das abas do Financeiro: título, contexto, ações da aba, Exportar e
 * a engrenagem Configurar (S07-T08, só Administrador); à direita, o
 * integrante Financeiro com o que está fazendo e "Falar" (S07-A03).
 */
export function CabecalhoFin({ titulo, sub, status, children, exportar = 'contratos' }: { titulo: string; sub: string; status?: string; children?: ReactNode; exportar?: string }) {
  const [aberto, setAberto] = useState<ModalConfig | null>(null)
  const nav = useNavegacao()
  const aparencia = useAparencia()
  const fin = integrantes.find((i) => i.id === INTEGRANTE_FIN)
  const { usuario, permissoes } = useSessao()
  const admin = usuario.papel === 'administrador'
  // Quem lê o Financeiro por exceção (sem o setor) não tem o integrante no próprio Time.
  const temIntegrante = admin || permissoes.setores.includes('financeiro_escritorio')
  const t = fin ? aparencia(fin) : undefined
  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl font-light tracking-tight sm:text-3xl">{titulo}</h1>
        <p className="text-muted-foreground text-sm">{sub}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {children}
          <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setAberto('exportar')}>
            <DownloadSimpleIcon /> Exportar
          </Button>
          {admin && <MenuConfigurar onAbrir={setAberto} />}
        </div>
      </div>
      {fin && t && (
        <div className="bg-surface shadow-cartao flex min-h-19 w-full items-center gap-3 rounded-cartao p-3 lg:w-80">
          <Orb cor={t.cor} corOlhos={t.corOlhos} estado={fin.estado} tamanho={40} animado modo="wander" cutucavel={false} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t.nome}</div>
            <p className="text-muted-foreground line-clamp-4 text-pretty text-xs">{semQuebrarCodigo(status ?? fin.resumo)}</p>
          </div>
          {temIntegrante && (
            <Button size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => nav.irPara({ modulo: 'inicio', aba: 'time', integrante: fin.id })}>
              Falar
            </Button>
          )}
        </div>
      )}
      <ModaisConfig aberto={aberto} onFechar={() => setAberto(null)} exportar={exportar} />
    </header>
  )
}

export function MenuConfigurar({ onAbrir }: { onAbrir: (m: ModalConfig) => void }) {
  const fin = useFin()
  const p = fin.politica
  return (
    <Menu
      align="end"
      gatilho={
        <Button size="sm" variant="outline" className="rounded-full">
          <GearSixIcon /> Configurar
        </Button>
      }
    >
      <RotuloMenu>Receber</RotuloMenu>
      <ItemMenu icone={<ArrowsClockwiseIcon />} detalhe={p ? `${p.provedor.nome} · boleto, Pix, Pix Automático` : ''} onClick={() => onAbrir('provedor')}>
        Provedor de cobrança
      </ItemMenu>
      <ItemMenu icone={<ReceiptIcon />} detalhe={p?.nfse.nfse_por_servico ? 'uma NFS-e por serviço' : 'vários itens por nota'} onClick={() => onAbrir('nfse')}>
        <SemQuebra>NFS-e do escritório</SemQuebra>
      </ItemMenu>
      <ItemMenu icone={<GavelIcon />} detalhe="régua, aviso formal, pausa, acordo" onClick={() => onAbrir('politica')}>
        Política de inadimplência
      </ItemMenu>
      <ItemMenu icone={<TableIcon />} detalhe="preço por atividade do catálogo" onClick={() => onAbrir('avulsos')}>
        Tabela de avulsos
      </ItemMenu>
      <RotuloMenu>Pagar e conciliar</RotuloMenu>
      <ItemMenu icone={<BankIcon />} detalhe="Open Finance, só leitura" onClick={() => onAbrir('conta')}>
        Conectar conta
      </ItemMenu>
      <ItemMenu icone={<ListBulletsIcon />} detalhe="categorias e centros de custo" onClick={() => onAbrir('plano')}>
        Plano de contas e centros de custo
      </ItemMenu>
      <ItemMenu icone={<ScalesIcon />} detalhe="quem aprova cada conta" onClick={() => onAbrir('alcadas')}>
        Alçadas de aprovação
      </ItemMenu>
      <RotuloMenu>Implantação</RotuloMenu>
      <ItemMenu icone={<UploadSimpleIcon />} detalhe="Conexa, Omie, Conta Azul, Nibo, Domínio, planilha" onClick={() => onAbrir('importar')}>
        Trazer o financeiro atual
      </ItemMenu>
    </Menu>
  )
}

export function ModaisConfig({ aberto, onFechar, exportar = 'contratos' }: { aberto: ModalConfig | null; onFechar: () => void; exportar?: string }) {
  return (
    <>
      {aberto === 'provedor' && <ConectarProvedor troca onFechar={onFechar} />}
      {aberto === 'nfse' && <ConfigNfse onFechar={onFechar} />}
      {aberto === 'politica' && <PoliticaInadimplencia onFechar={onFechar} />}
      {aberto === 'conta' && <ConectarConta onFechar={onFechar} />}
      {aberto === 'plano' && <PlanoContas onFechar={onFechar} />}
      {aberto === 'alcadas' && <Alcadas onFechar={onFechar} />}
      {aberto === 'importar' && <ImportarFinanceiro onFechar={onFechar} />}
      {aberto === 'avulsos' && <TabelaAvulsos onFechar={onFechar} />}
      {aberto === 'exportar' && <ExportarFin inicial={exportar} onFechar={onFechar} />}
    </>
  )
}

/**
 * Os cartões que o integrante Financeiro preparou para esta aba (o mesmo
 * registro do chat e do sino): decidir aqui vale em todos (01, 6.4).
 */
export function CartoesDaAba({ fin, aba, todas }: { fin: Fin; aba?: string; todas?: boolean }) {
  useRelogio(2500)
  const efeitos = useEfeitosCartao()
  const lista = fin.pendentes.filter((c) => todas || c.extras?.aba === aba)
  const [todos, setTodos] = useState(false)
  if (!lista.length) return null
  const TETO = 4
  return (
    <section aria-label="Cartões do integrante Financeiro" className={cn('grid items-start gap-3', lista.length > 1 && 'md:grid-cols-2')}>
      {(todos ? lista : lista.slice(0, TETO)).map((c) => (
        <div key={c.id} className="flex flex-col gap-1">
          <CartaoAprovacao
            cartao={{ tipo: 'aprovacao', id: c.id, resumo: c.resumo_humano, argumentos: (c.extras?.argumentos_tela as { rotulo: string; valor: string }[]) ?? [], expiraEm: c.expira_em ? `expira em ${plural(Math.max(1, Math.round((Date.parse(c.expira_em) - Date.parse('2026-11-18T12:00:00Z')) / 864e5)), 'dia', 'dias')}` : undefined }}
            onDecidir={(d) => efeitos(c.id, d)}
          />
          <span className="text-muted-foreground px-2 text-xs">quem decide: {c.extras?.alcada === 'administrador' ? 'Administrador' : 'Gestor do Financeiro (na alçada) ou Administrador'}</span>
        </div>
      ))}
      {lista.length > TETO && (
        <Button variant="ghost" size="sm" className="w-fit rounded-full md:col-span-full" onClick={() => setTodos(!todos)}>
          {todos ? 'Mostrar menos' : `Ver todos (${lista.length})`}
        </Button>
      )}
    </section>
  )
}

const tomSituacao: Record<SituacaoTela, 'sucesso' | 'destaque' | 'erro' | 'outline' | 'secondary'> = {
  rascunho: 'outline',
  aguardando_aprovacao: 'destaque',
  a_vencer: 'outline',
  vencida: 'erro',
  aguardando_confirmacao: 'destaque',
  paga: 'sucesso',
  paga_parcial: 'destaque',
  em_acordo: 'destaque',
  cancelada: 'secondary',
  substituida: 'secondary',
  baixada_perda: 'secondary',
}
/** Situação da fatura: texto e cor (nunca só cor). */
export function SeloSituacao({ s, className }: { s: SituacaoTela; className?: string }) {
  return (
    <Badge variant={tomSituacao[s]} className={className}>
      {rotuloSituacao[s]}
    </Badge>
  )
}

/** Aviso curto dentro de um bloco. */
export function Nota({ children, tom = 'neutro', className }: { children: ReactNode; tom?: 'neutro' | 'alerta' | 'ok'; className?: string }) {
  return <p className={cn('rounded-lg px-3 py-2 text-sm', tom === 'alerta' ? 'bg-warning/10' : tom === 'ok' ? 'bg-success/10' : 'bg-sunken/60', className)}>{children}</p>
}

/** Pergunta que abre cada bloco (como no Timesheet). */
export function Pergunta({ children, acao, descricao }: { children: ReactNode; acao?: ReactNode; descricao?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 grow basis-40">
        <h2 className="text-sm font-medium">{children}</h2>
        {descricao && <p className="text-muted-foreground text-xs">{descricao}</p>}
      </div>
      {acao}
    </header>
  )
}

/** Barras de valor em reais (uma série, os maiores primeiro). */
export function BarrasReais({ dados }: { dados: { nome: string; h: number }[] }) {
  const max = Math.max(1, ...dados.map((d) => d.h))
  const total = Math.max(1, dados.reduce((s, d) => s + d.h, 0))
  return (
    <ul className="flex flex-col gap-2">
      {dados.map((d) => (
        <li key={d.nome} className="grid grid-cols-[minmax(0,8rem)_1fr_minmax(7.5rem,max-content)] items-center gap-3 text-sm">
          <span className="truncate" title={d.nome}>{d.nome}</span>
          <span className="h-3 rounded-r-xs" style={{ width: `${(d.h / max) * 100}%`, background: 'color-mix(in oklab, var(--foreground) 55%, transparent)' }} title={`${d.nome}: ${brl(d.h)}`} />
          <span className="text-right tabular-nums">
            {brl(d.h)} <span className="text-muted-foreground text-xs">{Math.round((d.h / total) * 100)}%</span>
          </span>
        </li>
      ))}
    </ul>
  )
}
