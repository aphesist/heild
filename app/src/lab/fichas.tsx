import { BellIcon, CheckIcon, FileTextIcon, ListChecksIcon, PencilSimpleIcon, PlusIcon, TrashIcon, TrayIcon } from '@phosphor-icons/react'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { FaixaNumero } from '@/lib/numeros'
import { TextoLinha } from '@/components/compostos/texto-linha'
import { ListaVirtual } from '@/components/kit/lista-com-teto'
import { useLoja } from '@/ambiente/loja'
import { Toasts } from '@/ambiente/interface'
import { Carregando, CaixaSelecao, EdicaoEmLinha, EstadoErro, EstadoVazio, Quadro, BotaoAcoes, Celula, LinhaColunas, ListaColunas, type ColunaLista } from '@/components/kit'
import { DialogoConfirmacao } from '@/components/kit/confirmar'
import { AbasSegmentadas } from '@/components/compostos/abas-segmentadas'
import { BarraUso, Caixa, Numero, Propriedade, TituloBloco } from '@/components/compostos/blocos'
import { BolhaChat } from '@/components/compostos/bolha-chat'
import { CartaoAprovacao } from '@/components/compostos/cartoes-chat'
import { ProgressoTrabalho } from '@/components/compostos/progresso-trabalho'
import type { Trabalho } from '@/ambiente/loja'
import { Calendario } from '@/components/compostos/calendario'
import { CampoChat } from '@/components/compostos/campo-chat'
import { StatusTarefaBadge } from '@/components/compostos/cartao-tarefa'
import { ListaIntegrantes } from '@/components/compostos/lista-integrantes'
import { LinhaDoTempo, Medidor } from '@/components/compostos/widgets'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Avatar } from '@/components/ui/avatar'
import { Badge, Contador } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Campo, CampoArea, CampoEscolha, CampoNumero, CampoTexto, Fichas, GavetaFormulario, Interruptor, Passos, Segmentado } from '@/components/ui/formulario'
import { ItemMenu, Menu } from '@/components/ui/menu'
import { Orb } from '@/components/ui/orb'
import { Tooltip } from '@/components/ui/tooltip'
import { GradeWidgets } from '@/components/widgets/grade'
import { tamanhoValido, type DefWidget, type TamanhoWidget } from '@/components/widgets/tipos'
import * as exemplo from '@/dados/exemplo'
import { abasPainel } from '@/dados/painel'
import type { Tarefa as TarefaTela, StatusTarefa } from '@/dados/tipos'
import type { Tarefa as TarefaE } from '@/nucleo/modelo/entidades'
import { ListaRolavel } from '@/telas/financeiro/comum'
import { Linha, Tabela } from '@/telas/painel/Tabela'
import { colunasTarefas, LinhaTarefa } from '@/telas/tarefas/ListaTarefas'
import { cn } from '@/lib/utils'
import { repos } from '@/nucleo/repositorios'
import { FichaWidget, FichaWidgetsDaAba } from './widgets'
import { quantos, textoDe, valorDe, type EstadoLab, type ParamsLab, type TamanhoLab } from './parametros'

export interface FichaLab {
  id: string
  nome: string
  grupo: string
  descricao: string
  /** Eixos que mudam esta ficha; os outros não se aplicam a ela. */
  eixos: { estados: EstadoLab[]; itens?: boolean; texto?: boolean; tamanhos?: TamanhoLab[]; variantes?: { valor: string; rotulo: string }[]; /** Lê o banco e as fontes de dados: aceita os cenários (semente/cenario.ts). */ cenario?: boolean }
  render: (p: ParamsLab) => ReactNode
}

const todosTamanhos: TamanhoLab[] = ['P', 'M', 'G', 'L', 'XL', 'livre']
const lista = <T,>(p: ParamsLab, teto: number, f: (i: number) => T) => Array.from({ length: quantos(p.itens, teto) }, (_, i) => f(i))
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/* ---------- Moldura: a peça dentro de um widget de verdade, no tamanho pedido ---------- */

/**
 * Põe o conteúdo num widget real, dentro da grade de widgets real, no tamanho
 * escolhido (a grade mede a altura pelo conteúdo e aplica o teto, como nas
 * telas). "livre" põe só o conteúdo numa caixa da largura toda.
 */
function NoWidget({ p, titulo, icone, acao, tamanhos = ['P', 'M', 'G', 'L', 'XL'], conteudo }: { p: ParamsLab; titulo: string; icone?: DefWidget['icone']; acao?: ReactNode; tamanhos?: TamanhoWidget[]; conteudo: (t: TamanhoWidget) => ReactNode }) {
  if (p.tamanho === 'livre')
    return (
      <Caixa>
        <TituloBloco acao={acao}>{titulo}</TituloBloco>
        {conteudo('XL')}
      </Caixa>
    )
  const def: DefWidget = { id: 'lab', titulo, descricao: titulo, icone: icone ?? ListChecksIcon, tamanhos, acao, conteudo }
  const t = tamanhoValido(def, p.tamanho)
  return <GradeWidgets key={`${p.ficha}:${t}`} chave={`lab:${p.ficha}:${t}`} catalogo={[def]} padrao={[{ id: 'lab', tamanho: t }]} />
}

/** Corpo de lista com os estados comuns (carregando, vazio, erro). */
function ComEstados({ p, vazio, children }: { p: ParamsLab; vazio?: ReactNode; children: ReactNode }) {
  if (p.estado === 'carregando') return <Carregando linhas={3} />
  if (p.estado === 'erro') return <EstadoErro descricao="O serviço de captura não respondeu. Seus dados estão guardados." onTentar={() => {}} />
  if (p.estado === 'vazio' || p.itens === '0') return <>{vazio ?? <EstadoVazio compacto icone={TrayIcon} titulo="Nada por aqui" descricao="Quando chegar algo, aparece nesta lista." />}</>
  return <>{children}</>
}

/* ---------- Dados de exemplo gerados pelos controles ---------- */

const statusCiclo: StatusTarefa[] = ['aguardando_cliente', 'em_andamento', 'a_fazer', 'aguardando_terceiro', 'em_revisao', 'concluida', 'cancelada']
const origens: TarefaE['origem'][] = ['pessoa', 'obrigacao', 'pedido_cliente', 'integrante', 'trilha']

function tarefaE(p: ParamsLab, i: number): TarefaE {
  const agora = new Date().toISOString()
  return {
    id: `lab-t${i}`,
    escritorio_id: 'lab',
    criado_em: agora,
    atualizado_em: agora,
    setor_id: 'fiscal',
    atividade_id: p.texto === 'sem-espaco' ? 'FISCALOBRIGACAOMENSAL-0099' : `FIS-0${10 + (i % 80)}`,
    titulo: textoDe(p.texto, i),
    competencia: '10/2026',
    origem: origens[i % origens.length],
    responsavel_tipo: i % 2 ? 'integrante' : null,
    extras: { dias_aguardando: p.texto === 'numeros' ? 1234 : 2 + (i % 5), responsavel_nome: i % 2 ? 'Fiscal' : textoDe(p.texto === 'numeros' ? 'longo' : p.texto, i, 'detalhe'), responsavel_tipo_tela: i % 2 ? 'integrante' : 'pessoa' },
    quem_conclui: 'pessoa',
    status: statusCiclo[i % statusCiclo.length],
    status_desde: agora,
    prazo_interno: '2026-11-18',
    prazo_legal: '2026-11-20',
    prioridade: 'normal',
    checklist: [],
    risco: false,
  }
}

function tarefaTela(p: ParamsLab, i: number): TarefaTela {
  return { id: `lab-t${i}`, codigo: `FIS-0${10 + i}`, titulo: textoDe(p.texto, i), cliente: textoDe(p.texto, i, 'detalhe'), setor: (['fiscal', 'dp', 'contabil', 'societario'] as const)[i % 4], prazo: `${16 + (i % 5)}/11`, status: statusCiclo[i % statusCiclo.length], atrasada: i % 5 === 1, diasAguardando: 2 + (i % 4), responsavel: { tipo: 'pessoa', nome: textoDe(p.texto, i, 'detalhe') } }
}

/* ---------- As fichas ---------- */

function FichaTarefas({ p }: { p: ParamsLab }) {
  const tarefas = useMemo(() => lista(p, 12, (i) => tarefaE(p, i)), [p])
  const [aberta, setAberta] = useState<string | null>(p.estado === 'selecionado' ? 'lab-t0' : null)
  return (
    <NoWidget p={p} titulo="Tarefas" tamanhos={['G', 'L', 'XL']} conteudo={() => (
      <ComEstados p={p}>
        <ListaColunas rotulo="Tarefas" colunas={colunasTarefas} classeCabecalho="px-1">
          {tarefas.map((t) => (
            <LinhaTarefa key={t.id} t={t} cliente={textoDe(p.texto, Number(t.id.slice(6)), 'detalhe')} filhas={[]} aberta={aberta === t.id} onPrevia={() => setAberta(aberta === t.id ? null : t.id)} onAbrir={() => {}} />
          ))}
        </ListaColunas>
      </ComEstados>
    )} />
  )
}

const colunasGenericas: ColunaLista[] = [
  { rotulo: 'Cliente', largura: 'fluida' },
  { rotulo: 'Competência', largura: '7rem', largo: true },
  { rotulo: 'Valor', largura: 'conteudo', alinhar: 'fim', largo: true },
  { rotulo: 'Situação', largura: 'conteudo', alinhar: 'fim', abaixo: true },
]

function FichaListaColunas({ p }: { p: ParamsLab }) {
  const itens = lista(p, 12, (i) => i)
  return (
    <NoWidget p={p} titulo="Cobranças do mês" tamanhos={['M', 'G', 'L', 'XL']} conteudo={() => (
      <ComEstados p={p}>
        <ListaColunas rotulo="Cobranças" colunas={colunasGenericas} quebra="media">
          {itens.map((i) => (
            <LinhaColunas key={i} aria-selected={p.estado === 'selecionado' && i === 0} className={cn('border-border/60 border-b py-2 last:border-b-0', p.estado === 'selecionado' && i === 0 && 'bg-accent rounded-md')}>
              <Celula>
                <span className="min-w-0">
                  <TextoLinha className="text-sm">{textoDe(p.texto, i, 'detalhe')}</TextoLinha>
                  <TextoLinha className="text-muted-foreground text-xs">{textoDe(p.texto, i)}</TextoLinha>
                  {/* Estreita, a lista perde as colunas de competência e valor: os dois descem para cá. */}
                  <TextoLinha className="text-muted-foreground text-xs tabular-nums @min-[40rem]:hidden">
                    10/2026 · {brl(valorDe(p.texto, i))}
                  </TextoLinha>
                </span>
              </Celula>
              <Celula coluna={colunasGenericas[1]} className="text-muted-foreground text-xs" texto="10/2026" />
              <Celula coluna={colunasGenericas[2]} className="text-sm tabular-nums">{brl(valorDe(p.texto, i))}</Celula>
              <Celula coluna={colunasGenericas[3]}>
                <Badge variant={(['destaque', 'sucesso', 'erro'] as const)[i % 3]}>{textoDe(p.texto, i, 'rotulo')}</Badge>
              </Celula>
            </LinhaColunas>
          ))}
        </ListaColunas>
      </ComEstados>
    )} />
  )
}

/** A lista inteira que o "Ver todos" abre: 400 itens, em uma coluna ou em grade. */
function FichaListaVirtual({ p }: { p: ParamsLab }) {
  const itens = Array.from({ length: 400 }, (_, i) => i)
  const grade = p.variante !== '1'
  const linha = (i: number) => (
    <span className="flex min-w-0 flex-col py-2">
      <TextoLinha className="text-sm">{textoDe(p.texto, i)}</TextoLinha>
      <span className="text-muted-foreground text-xs tabular-nums">item {i + 1} de 400</span>
    </span>
  )
  const classe = grade ? 'grid grid-cols-2 gap-x-4 sm:grid-cols-3' : 'divide-border/70 flex flex-col divide-y'
  return (
    <div className="bg-surface shadow-cartao rounded-cartao flex h-96 flex-col" data-lista-virtual>
      {p.variante === 'filhos' ? (
        <ListaVirtual filhosProntos itens={itens.map((i) => <li key={i} className="min-w-0">{linha(i)}</li>)} render={(x) => x} chave={(_, i) => String(i)} classeLista={classe} />
      ) : (
        <ListaVirtual itens={itens} render={linha} chave={(i) => String(i)} classeLista={classe} />
      )}
    </div>
  )
}

function FichaLinha({ p }: { p: ParamsLab }) {
  const itens = lista(p, 8, (i) => i)
  return (
    <NoWidget p={p} titulo="Documentos pedidos" icone={FileTextIcon} conteudo={() => (
      <ComEstados p={p}>
        <ul className="divide-border/70 flex flex-col divide-y">
          {itens.map((i) => (
            <Linha key={i} titulo={textoDe(p.texto, i)} detalhe={textoDe(p.texto, i, 'detalhe')} fim={<Badge variant={i % 2 ? 'sucesso' : 'destaque'}>{textoDe(p.texto, i, 'rotulo')}</Badge>} />
          ))}
        </ul>
      </ComEstados>
    )} />
  )
}

function FichaTabela({ p }: { p: ParamsLab }) {
  const itens = lista(p, 12, (i) => i)
  return (
    <NoWidget p={p} titulo="Captura da carteira" tamanhos={['G', 'L', 'XL']} conteudo={() => (
      <ComEstados p={p}>
        <Tabela colunas={[{ rotulo: 'Cliente' }, { rotulo: 'Última captura' }, { rotulo: 'XMLs do mês', direita: true }, { rotulo: 'Situação', direita: true }]}>
          {itens.map((i) => (
            <tr key={i}>
              <td className="py-2 pr-2">{textoDe(p.texto, i, 'detalhe')}</td>
              <td className="py-2 pr-2">{textoDe(p.texto, i)}</td>
              <td className="py-2 pr-2 text-right">{(valorDe(p.texto, i) / 10).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}</td>
              <td className="py-2 text-right">
                <Badge variant={i % 2 ? 'sucesso' : 'erro'}>{textoDe(p.texto, i, 'rotulo')}</Badge>
              </td>
            </tr>
          ))}
        </Tabela>
      </ComEstados>
    )} />
  )
}

function FichaWidgetKpi({ p }: { p: ParamsLab }) {
  const valor = p.texto === 'numeros' ? '12.345.678' : p.itens === '0' ? '0' : String(quantos(p.itens, 12))
  return (
    <NoWidget p={p} titulo={textoDe(p.texto, 0)} tamanhos={['P', 'M']} conteudo={() => (p.estado === 'carregando' ? <Carregando linhas={1} /> : p.estado === 'erro' ? <EstadoErro titulo="Sem dados" /> : <Numero valor={valor} rotulo={textoDe(p.texto, 1, 'detalhe')} detalhe={textoDe(p.texto, 2, 'rotulo')} />)} />
  )
}

function FichaSelos({ p }: { p: ParamsLab }) {
  const variantes = ['default', 'secondary', 'neutro', 'outline', 'destaque', 'sucesso', 'erro'] as const
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {variantes.map((v, i) => (
          <Badge key={v} variant={v}>
            {i % 2 ? <CheckIcon /> : null}
            {textoDe(p.texto, i, 'rotulo')}
          </Badge>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {statusCiclo.map((s, i) => (
          <StatusTarefaBadge key={s} tarefa={{ ...tarefaTela(p, i), status: s, atrasada: false, diasAguardando: p.texto === 'numeros' ? 1234 : 2 }} />
        ))}
        <StatusTarefaBadge tarefa={{ ...tarefaTela(p, 1), status: 'em_andamento', atrasada: true }} />
      </div>
      {/* Selo dentro de uma linha estreita: o texto corta (ou quebra, se tem valor) e o selo desce quando não cabe ao lado. */}
      <div className="bg-surface shadow-cartao rounded-cartao flex w-48 flex-wrap items-center gap-2 p-3">
        <TextoLinha className="grow basis-24 text-sm">{textoDe(p.texto, 0)}</TextoLinha>
        <Badge variant="destaque">{textoDe(p.texto, 0, 'rotulo')}</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {[0, 1, 9, 42, 99, 100, p.texto === 'numeros' ? 123456 : 7].map((n) => (
          <span key={n} className="relative inline-flex items-center gap-1 text-sm">
            Avisos <Contador valor={n} />
          </span>
        ))}
      </div>
      {/* Sobre o ícone, como no cabeçalho: a bolinha cresce para fora e o "99+" fica numa linha. */}
      <div className="flex flex-wrap items-center gap-4">
        {[1, 9, 10, 99, 100, 1000].map((n) => (
          <Button key={n} variant="ghost" size="icon" className="relative shrink-0 rounded-full" aria-label={`Notificações (${n})`}>
            <BellIcon weight="duotone" className="size-5" />
            <Contador valor={n} className="absolute top-0 left-[58%]" />
          </Button>
        ))}
      </div>
    </div>
  )
}

function FichaBotoes({ p }: { p: ParamsLab }) {
  const variantes = ['default', 'secondary', 'outline', 'ghost', 'destructive', 'success', 'link'] as const
  const desab = p.estado === 'desabilitado' || p.estado === 'so-leitura'
  return (
    <div className="flex flex-col gap-4">
      {(['sm', 'default', 'lg'] as const).map((s) => (
        <div key={s} className="flex flex-wrap items-center gap-2">
          {variantes.map((v, i) => (
            <Button key={v} size={s} variant={v} disabled={desab} aria-pressed={p.estado === 'selecionado' ? i === 0 : undefined}>
              {i % 3 === 0 && <PlusIcon />}
              {textoDe(p.texto, i).split(' ').slice(0, p.texto === 'curto' ? 1 : 99).join(' ')}
            </Button>
          ))}
          <Button size="icon" variant="outline" aria-label="Editar" disabled={desab}>
            <PencilSimpleIcon />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label="Excluir" disabled={desab}>
            <TrashIcon />
          </Button>
        </div>
      ))}
      {/* Grupo de botões no fim de um card estreito: o rótulo quebra, não vaza. */}
      <div className="bg-surface shadow-cartao rounded-cartao flex w-64 flex-wrap justify-end gap-2 p-4">
        <Button variant="ghost" className="rounded-full" disabled={desab}>
          Cancelar
        </Button>
        <Button className="rounded-full" disabled={desab}>
          {textoDe(p.texto, 4)}
        </Button>
      </div>
    </div>
  )
}

function FichaAbas({ p }: { p: ParamsLab }) {
  const n = Math.max(2, quantos(p.itens, 8))
  const abas = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, rotulo: textoDe(p.texto, i).split(' ').slice(0, p.texto === 'curto' ? 1 : 3).join(' '), contador: i === 1 ? 3 : 0 }))
  const [ativa, setAtiva] = useState('a0')
  const [seg, setSeg] = useState('a0')
  const [fichas, setFichas] = useState<string[]>(p.estado === 'selecionado' ? ['a0', 'a2'] : [])
  return (
    <div className="flex flex-col gap-5">
      <AbasSegmentadas abas={abas} ativa={ativa} onTrocar={setAtiva} rotulo="Abas do Lab" />
      <Segmentado valor={seg} onMudar={setSeg} opcoes={abas.slice(0, 5).map((a) => ({ valor: a.id, rotulo: a.rotulo }))} rotulo="Segmentado do Lab" />
      <Fichas valores={fichas} onMudar={setFichas} opcoes={abas.map((a) => ({ valor: a.id, rotulo: a.rotulo }))} rotulo="Fichas do Lab" />
    </div>
  )
}

/** Segmentado: todas livres ou com opção impedida, que fica apagada, continua no teclado e diz o motivo. */
function FichaSegmentado({ p }: { p: ParamsLab }) {
  const n = Math.max(2, quantos(p.itens, 3))
  const [valor, setValor] = useState('s0')
  const motivo = p.variante === 'motivo-longo' ? `${textoDe('longo', 3)}: escolha antes os clientes que podem receber mensagem automática.` : 'Escolha antes os clientes-piloto.'
  const impede = (i: number) => (p.variante === 'menos-uma' ? i !== 0 : p.variante === 'livre' ? false : i === 1)
  return <Segmentado rotulo="Segmentado do Lab" valor={valor} onMudar={setValor} opcoes={Array.from({ length: n }, (_, i) => ({ valor: `s${i}`, rotulo: textoDe(p.texto, i).split(' ').slice(0, p.texto === 'curto' ? 1 : 3).join(' '), impedida: impede(i) ? motivo : undefined }))} />
}

function FichaCampos({ p }: { p: ParamsLab }) {
  const [texto, setTexto] = useState(p.itens === '0' ? '' : textoDe(p.texto, 0))
  const [escolha, setEscolha] = useState('a')
  const [area, setArea] = useState(p.itens === '0' ? '' : textoDe(p.texto, 1))
  const [lig, setLig] = useState(p.estado === 'selecionado')
  const [marcado, setMarcado] = useState(p.estado === 'selecionado')
  const [linha, setLinha] = useState(textoDe(p.texto, 2))
  // Só leitura não esmaece: o conteúdo continua legível (só o desabilitado esmaece).
  const desab = p.estado === 'desabilitado'
  const erro = p.estado === 'erro' ? 'Informe um CNPJ válido (14 dígitos).' : undefined
  return (
    <div className="grid max-w-xl gap-4">
      <Campo rotulo={textoDe(p.texto, 3)} ajuda="Como aparece na guia." erro={erro}>
        {(id) => <CampoTexto id={id} valor={texto} onMudar={setTexto} placeholder="Razão social" disabled={desab} readOnly={p.estado === 'so-leitura'} />}
      </Campo>
      <Campo rotulo="Regime">{(id) => <CampoEscolha id={id} rotulo="Regime" valor={escolha} onMudar={setEscolha} opcoes={[{ valor: 'a', rotulo: textoDe(p.texto, 4) }, { valor: 'b', rotulo: 'Lucro presumido' }]} />}</Campo>
      <Campo rotulo="Observação">{(id) => <CampoArea id={id} valor={area} onMudar={setArea} placeholder="Escreva aqui" />}</Campo>
      <Interruptor ligado={lig} onMudar={setLig} rotulo={textoDe(p.texto, 5)} detalhe={textoDe(p.texto, 5, 'detalhe')} desabilitado={desab} />
      <Interruptor ligado={!lig} onMudar={(v) => setLig(!v)} rotulo={textoDe(p.texto, 6)} detalhe={textoDe(p.texto, 6, 'detalhe')} desabilitado={desab} />
      <label className="flex items-center gap-2 text-sm">
        <CaixaSelecao marcado={marcado} onMudar={() => setMarcado(!marcado)} rotulo="Marcar" />
        <span className="min-w-0">{textoDe(p.texto, 6)}</span>
      </label>
      <EdicaoEmLinha valor={linha} onSalvar={(v) => setLinha(v)} rotulo="Nome do processo" />
      <Passos passos={['Dados', textoDe(p.texto === 'numeros' ? 'longo' : p.texto, 7), 'Revisão', 'Pronto']} atual={1} />
    </div>
  )
}

/** O valor guardado e o que está escrito: o erro só aparece no que a pessoa escreveu, então a ficha escreve por ela. */
function Digitado({ texto, grava, ...x }: Omit<ComponentProps<typeof CampoNumero>, 'valor' | 'onMudar' | 'onGravar'> & { texto?: string; /** Sem botão de salvar: grava ao sair ou no Enter, e Escape cancela. */ grava?: boolean; inicial: number | null }) {
  const { inicial, ...campo } = x
  const [v, setV] = useState(inicial)
  const caixa = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const campo = caixa.current?.querySelector('input')
    if (!campo || texto === undefined) return
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(campo, texto)
    campo.dispatchEvent(new Event('input', { bubbles: true }))
    campo.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  }, [texto])
  return (
    <div ref={caixa} className="contents">
      {grava ? <CampoNumero {...campo} valor={v} onGravar={setV} /> : <CampoNumero {...campo} valor={v} onMudar={setV} />}
    </div>
  )
}

function FichaNumero({ p }: { p: ParamsLab }) {
  const vazio = p.estado === 'vazio'
  const comum = { disabled: p.estado === 'desabilitado' }
  const erro = p.estado === 'erro'
  const linhas: { rotulo: string; faixa: FaixaNumero; valor: number; errado: string }[] = [
    { rotulo: 'Valor (R$)', faixa: { tipo: 'dinheiro' }, valor: 1234567.89, errado: '1.234,567' },
    { rotulo: 'Juros ao mês (%)', faixa: { tipo: 'porcento' }, valor: 2.125, errado: '2.125' },
    { rotulo: 'Horas no mês', faixa: { tipo: 'horas', max: 744 }, valor: 31.5, errado: '1.234,5' },
    { rotulo: 'Prazo em dias', faixa: { tipo: 'dias', min: 5, max: 30 }, valor: 15, errado: '45+45' },
    { rotulo: 'Pessoas', faixa: { tipo: 'quantidade', min: 1 }, valor: 12, errado: '2,5' },
  ]
  return (
    <div data-vitrine key={p.estado} className="grid max-w-xl gap-4">
      {linhas.map((l) => (
        <Campo key={l.rotulo} rotulo={l.rotulo} ajuda="Vírgula para as casas.">
          {(id) => <Digitado id={id} nome={l.rotulo.replace(/ \(.*| ao mês.*/, '')} {...l.faixa} {...comum} inicial={vazio ? null : l.valor} texto={erro ? l.errado : undefined} />}
        </Campo>
      ))}
      <div className="bg-sunken/50 flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 basis-32">{textoDe(p.texto, 0)}</span>
        <Digitado solto aria-label="Horas da linha" tipo="horas" max={744} {...comum} className="h-8 w-20" inicial={vazio ? null : 8} texto={erro ? '2.300' : undefined} />
        <span className="text-muted-foreground text-xs">horas</span>
      </div>
      <div className="bg-sunken/50 flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 basis-32">Grava ao sair; Escape cancela</span>
        <Digitado grava solto aria-label="Espera, em minutos" tipo="minutos" max={1440} {...comum} className="h-8 w-20" inicial={vazio ? null : 45} texto={erro ? '2,5' : undefined} />
        <span className="text-muted-foreground text-xs">minutos</span>
      </div>
    </div>
  )
}

function FichaEstados({ p }: { p: ParamsLab }) {
  return (
    <div data-vitrine className="grid items-start gap-4 sm:grid-cols-3">
      <Caixa>
        <EstadoVazio icone={TrayIcon} titulo={textoDe(p.texto, 0)} descricao={textoDe(p.texto, 1)} acao={<Button size="sm" className="rounded-full">Criar</Button>} />
      </Caixa>
      <Caixa>
        <Carregando linhas={3} />
      </Caixa>
      <Caixa>
        <EstadoErro titulo={textoDe(p.texto, 2)} descricao={textoDe(p.texto, 3)} onTentar={() => {}} />
      </Caixa>
    </div>
  )
}

function FichaCaixa({ p }: { p: ParamsLab }) {
  const itens = lista(p, 6, (i) => i)
  return (
    <div data-vitrine className="grid items-start gap-4 md:grid-cols-2">
      <Caixa>
        <TituloBloco descricao={textoDe(p.texto, 1, 'detalhe')} acao={<Button size="sm" variant="ghost" className="rounded-full">Ver todas</Button>}>
          {textoDe(p.texto, 0)}
        </TituloBloco>
        <ComEstados p={p}>
          <dl className="divide-border/70 divide-y">
            {itens.map((i) => (
              <Propriedade key={i} rotulo={textoDe(p.texto, i, 'rotulo')}>
                {textoDe(p.texto, i)}
              </Propriedade>
            ))}
          </dl>
        </ComEstados>
      </Caixa>
      <Caixa>
        <TituloBloco>Uso do mês</TituloBloco>
        {itens.slice(0, 3).map((i) => (
          <BarraUso key={i} rotulo={textoDe(p.texto, i)} usado={[40, 91, 100][i % 3] * (p.texto === 'numeros' ? 100000 : 1)} total={100 * (p.texto === 'numeros' ? 100000 : 1)} />
        ))}
        <Medidor rotulo={textoDe(p.texto, 3)} valor={7} total={10} />
      </Caixa>
    </div>
  )
}

function FichaModal({ p }: { p: ParamsLab }) {
  const itens = lista(p, 12, (i) => i)
  return (
    <Dialog open modal={false}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{textoDe(p.texto, 0)}</DialogTitle>
          <DialogDescription>{textoDe(p.texto, 1)}</DialogDescription>
        </DialogHeader>
        <ComEstados p={p}>
          <ul className="divide-border/70 flex flex-col divide-y">
            {itens.map((i) => (
              <Linha key={i} titulo={textoDe(p.texto, i)} detalhe={textoDe(p.texto, i, 'detalhe')} fim={<Badge variant="neutro">{textoDe(p.texto, i, 'rotulo')}</Badge>} />
            ))}
          </ul>
        </ComEstados>
        <DialogFooter>
          <Button variant="ghost" className="rounded-full">Cancelar</Button>
          <Button className="rounded-full" disabled={p.estado === 'desabilitado'}>Confirmar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FichaConfirmacao({ p }: { p: ParamsLab }) {
  return <DialogoConfirmacao pedido={{ titulo: textoDe(p.texto, 0), descricao: textoDe(p.texto, 1), acao: 'Excluir', perigo: true, exigirMotivo: p.estado !== 'padrao' }} onResponder={() => {}} />
}

function FichaGaveta({ p }: { p: ParamsLab }) {
  const itens = lista(p, 12, (i) => i)
  return (
    <GavetaFormulario aberta onFechar={() => {}} titulo={textoDe(p.texto, 0)} descricao={textoDe(p.texto, 1)} acao="Salvar" onAcao={() => {}} acaoDesabilitada={p.estado === 'desabilitado'} largura={p.tamanho === 'L' || p.tamanho === 'XL' ? 'lg' : 'md'}>
      <ComEstados p={p}>
        {itens.map((i) => (
          <Campo key={i} rotulo={textoDe(p.texto, i)}>{(id) => <CampoTexto id={id} valor={textoDe(p.texto, i, 'detalhe')} onMudar={() => {}} />}</Campo>
        ))}
      </ComEstados>
    </GavetaFormulario>
  )
}

function FichaMenu({ p }: { p: ParamsLab }) {
  const itens = lista(p, 8, (i) => i)
  return (
    <div className="flex flex-wrap items-start gap-6">
      <Menu gatilho={<Button variant="outline">Menu aberto</Button>}>
        {itens.map((i) => (
          <ItemMenu key={i} icone={<PencilSimpleIcon />} detalhe={textoDe(p.texto, i, 'detalhe')} desabilitado={p.estado === 'desabilitado' && i === 0}>
            {textoDe(p.texto, i)}
          </ItemMenu>
        ))}
      </Menu>
      <BotaoAcoes acoes={itens.map((i) => ({ rotulo: textoDe(p.texto, i), icone: <PencilSimpleIcon />, onSelecionar: () => {} }))} />
      <Tooltip conteudo={textoDe(p.texto, 0)}>
        <Button variant="ghost">Dica</Button>
      </Tooltip>
    </div>
  )
}

/** Os avisos de verdade, na quantidade pedida; "selecionado" os mostra com "Desfazer". Por trás, uma lista com ação na direita: a pilha em repouso só cobre a faixa de um aviso. */
function FichaToasts({ p }: { p: ParamsLab }) {
  const loja = useLoja()
  const n = quantos(p.itens, 5)
  const mostrados = useRef(false)
  useEffect(() => {
    // Em desenvolvimento o React roda o efeito duas vezes: sem isto, sairia o dobro de avisos.
    if (mostrados.current) return
    mostrados.current = true
    for (let i = 0; i < n; i++) {
      if (p.estado === 'selecionado') loja.fazerComDesfazer('lab/aviso', textoDe(p.texto, i), () => repos.telas.lembrar(`lab:aviso:${i}`, Date.now(), 0))
      else loja.toast(textoDe(p.texto, i))
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <>
      <Caixa>
        <ul className="divide-border/70 divide-y">
          {Array.from({ length: 8 }, (_, i) => (
            <li key={i} className="flex min-h-11 items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={textoDe('curto', i)}>{textoDe('curto', i)}</span>
              <Button size="sm" variant="ghost" className="shrink-0 rounded-full">Tirar</Button>
            </li>
          ))}
        </ul>
      </Caixa>
      <Toasts />
    </>
  )
}

function FichaQuadro({ p }: { p: ParamsLab }) {
  const colunas = [
    { id: 'a_fazer', titulo: 'A fazer' },
    { id: 'em_andamento', titulo: textoDe(p.texto, 0) },
    { id: 'aguardando_cliente', titulo: 'Aguardando cliente' },
    { id: 'concluida', titulo: 'Concluída', bloqueada: true },
  ]
  const itens = lista(p, 8, (i) => tarefaTela(p, i)).filter((t) => t.status !== 'cancelada')
  return (
    <NoWidget p={p} titulo="Fechamento" tamanhos={['XL']} conteudo={() => (
      <ComEstados p={p} vazio={<Quadro colunas={colunas} itens={[] as TarefaTela[]} idDe={(t) => t.id} colunaDe={(t) => t.status} rotuloDe={(t) => t.titulo} onMover={() => {}} render={() => null} />}>
        <Quadro
          colunas={colunas}
          itens={itens}
          idDe={(t) => t.id}
          colunaDe={(t) => (['a_fazer', 'em_andamento', 'aguardando_cliente', 'concluida'].includes(t.status) ? t.status : 'a_fazer')}
          rotuloDe={(t) => t.titulo}
          onMover={() => {}}
          desabilitado={p.estado === 'desabilitado' || p.estado === 'so-leitura'}
          render={(t) => (
            <div className="flex min-w-0 flex-col gap-1">
              <TextoLinha className="text-sm">{t.titulo}</TextoLinha>
              <TextoLinha className="text-muted-foreground text-xs">{t.cliente}</TextoLinha>
              <StatusTarefaBadge tarefa={t} />
            </div>
          )}
        />
      </ComEstados>
    )} />
  )
}

function FichaCalendario({ p }: { p: ParamsLab }) {
  const tarefas = lista(p, 14, (i) => tarefaTela(p, i))
  return <NoWidget p={p} titulo="Calendário" tamanhos={['G', 'XL']} conteudo={() => <ComEstados p={p}><Calendario tarefas={tarefas} semFiltros={p.tamanho !== 'livre'} /></ComEstados>} />
}

function FichaLinhaDoTempo({ p }: { p: ParamsLab }) {
  const itens = lista(p, 10, (i) => ({ id: `e${i}`, hora: p.texto === 'numeros' ? '23:59:59' : `0${8 + (i % 2)}:${10 + i}`, texto: textoDe(p.texto, i), ator: textoDe(p.texto, i, 'detalhe') }))
  return <NoWidget p={p} titulo="Linha do tempo" conteudo={() => <ComEstados p={p}><LinhaDoTempo itens={itens} /></ComEstados>} />
}

function FichaChat({ p }: { p: ParamsLab }) {
  const msgs = lista(p, 6, (i) => ({ id: `m${i}`, autor: i % 2 ? ({ tipo: 'integrante', setor: 'fiscal' } as const) : ({ tipo: 'usuario', nome: 'Fernanda Lima' } as const), hora: `09:${10 + i}`, texto: textoDe(p.texto, i) }))
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <ComEstados p={p}>
        <AreaRolagem className="flex max-h-[28rem] flex-col gap-4">
          {msgs.map((m) => (
            <BolhaChat key={m.id} mensagem={m} />
          ))}
        </AreaRolagem>
      </ComEstados>
      <CampoChat onEnviar={() => {}} desabilitado={p.estado === 'desabilitado'} placeholder={textoDe(p.texto, 0)} />
    </div>
  )
}

/** Os cartões do chat que levam texto de fora: a aprovação com o prazo dela e o trabalho do integrante, andando e pronto. */
function FichaCartoesChat({ p }: { p: ParamsLab }) {
  const [inicio] = useState(() => Date.now())
  const trabalho = (pronto: boolean): Trabalho => ({
    uid: `lab-trabalho-${pronto}`,
    id: 'lab-trabalho',
    integrante: 'i-fiscal',
    setor: 'fiscal',
    titulo: textoDe(p.texto, pronto ? 1 : 0),
    cliente: textoDe(p.texto, 0, 'detalhe'),
    inicio: '',
    etapas: [0, 1, 2].map((i) => textoDe(p.texto, i)),
    seg: 600,
    fim: { texto: '' } as Trabalho['fim'],
    inicioEm: inicio - 900_000,
    ...(pronto ? { situacao: 'concluido', fimEm: inicio } : { situacao: 'rodando' }),
  })
  return (
    <div className="flex max-w-xl flex-col gap-4">
      {[textoDe(p.texto, 0), 'expira em 2 dias'].map((expiraEm, i) => (
        <CartaoAprovacao key={i} cartao={{ tipo: 'aprovacao', id: `lab-expira-${i}`, resumo: textoDe(p.texto, i), expiraEm, argumentos: [{ rotulo: textoDe(p.texto, i, 'rotulo'), valor: textoDe(p.texto, i, 'detalhe') }] }} />
      ))}
      <ProgressoTrabalho trabalho={trabalho(false)} />
      <ProgressoTrabalho trabalho={trabalho(true)} />
    </div>
  )
}

function FichaAvatares({ p }: { p: ParamsLab }) {
  const n = Math.max(1, quantos(p.itens, 8))
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        {Array.from({ length: n }, (_, i) => (
          <Avatar key={i} nome={textoDe(p.texto, i, 'detalhe')} tamanho={(['sm', 'md', 'lg'] as const)[i % 3]} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {(['#f7a335', '#3d86f7', '#4fc9a8', '#6e5cf2', '#e86a8a'] as const).map((c, i) => (
          <Orb key={c} cor={c} tamanho={[24, 36, 48, 64, 96][i]} cutucavel={false} />
        ))}
      </div>
      <div className="max-w-xs">
        <ListaIntegrantes integrantes={exemplo.integrantes.slice(0, Math.max(1, n))} selecionado={p.estado === 'selecionado' ? exemplo.integrantes[0]?.id : undefined} />
      </div>
    </div>
  )
}

function FichaRolagem({ p }: { p: ParamsLab }) {
  const itens = lista(p, 30, (i) => i)
  return (
    <div data-vitrine className="grid items-start gap-4 md:grid-cols-3">
      <Caixa>
        <TituloBloco>Vertical</TituloBloco>
        <AreaRolagem className="h-56">
          <ul className="divide-border/70 divide-y">
            {itens.map((i) => (
              <Linha key={i} titulo={textoDe(p.texto, i)} detalhe={textoDe(p.texto, i, 'detalhe')} />
            ))}
          </ul>
        </AreaRolagem>
      </Caixa>
      <Caixa>
        <TituloBloco>Horizontal</TituloBloco>
        <AreaRolagem eixo="x" className="sem-barra flex gap-2">
          {itens.map((i) => (
            <Badge key={i} variant="neutro">{textoDe(p.texto, i, 'rotulo')}</Badge>
          ))}
        </AreaRolagem>
      </Caixa>
      <Caixa className="h-72">
        <TituloBloco>Tabela com cabeçalho fixo</TituloBloco>
        <div className="min-h-0 flex-1">
          <Tabela colunas={[{ rotulo: 'Cliente' }, { rotulo: 'Valor', direita: true }]} minimo={360}>
            {itens.map((i) => (
              <tr key={i}>
                <td className="py-2 pr-2">{textoDe(p.texto, i, 'detalhe')}</td>
                <td className="py-2 text-right">{brl(valorDe(p.texto, i))}</td>
              </tr>
            ))}
          </Tabela>
        </div>
      </Caixa>
    </div>
  )
}

/** Lista com teto do Financeiro e do BPO: até o teto (8 linhas de 48px) nada esmaece; além dele, só a borda com mais conteúdo. */
function FichaListaRolavel({ p }: { p: ParamsLab }) {
  const n = Number(p.variante ?? 9)
  return (
    <Caixa>
      <TituloBloco>Lista com {n === 1 ? '1 item' : `${n} itens`}</TituloBloco>
      {n === 0 ? (
        <EstadoVazio compacto icone={TrayIcon} titulo="Nada por aqui" descricao="Quando chegar algo, aparece nesta lista." />
      ) : (
        <ListaRolavel>
          <ul>
            {Array.from({ length: n }, (_, i) => (
              <li key={i} className="flex min-h-12 items-center gap-3 text-sm">
                <TextoLinha className="flex-1">{textoDe(p.texto, i)}</TextoLinha>
                <span className="text-muted-foreground shrink-0 tabular-nums">{brl(120 + i * 37)}</span>
              </li>
            ))}
          </ul>
        </ListaRolavel>
      )}
    </Caixa>
  )
}

export const fichasComponentes: FichaLab[] = [
  { id: 'lista-rolavel', nome: 'Lista com teto', grupo: 'Listas e tabelas', descricao: 'ListaRolavel do Financeiro e do BPO: cresce até o teto e depois rola por dentro. A borda esmaece só do lado que tem mais conteúdo; no fim da lista, a rolagem passa para a página.', eixos: { estados: ['padrao'], texto: true, variantes: [{ valor: '9', rotulo: '9 itens (teto + 1)' }, { valor: '8', rotulo: '8 itens (teto exato)' }, { valor: '0', rotulo: '0 itens' }, { valor: '1', rotulo: '1 item' }, { valor: '200', rotulo: '200 itens' }] }, render: (p) => <FichaListaRolavel p={p} /> },
  { id: 'tarefas', nome: 'Lista de tarefas', grupo: 'Listas e tabelas', descricao: 'A linha de tarefa das telas (LinhaTarefa) na ListaColunas: selo e ação com o tamanho do conteúdo, texto truncado com título. Caso de teste da tag "aguard. cliente".', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'selecionado', 'hover', 'foco'], itens: true, texto: true, tamanhos: ['G', 'L', 'XL', 'livre'] }, render: (p) => <FichaTarefas p={p} /> },
  { id: 'lista-colunas', nome: 'Lista em colunas', grupo: 'Listas e tabelas', descricao: 'ListaColunas, LinhaColunas e Celula: uma grade para cabeçalho e linhas; no estreito, a situação desce para a linha de baixo.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'selecionado'], itens: true, texto: true, tamanhos: ['M', 'G', 'L', 'XL', 'livre'] }, render: (p) => <FichaListaColunas p={p} /> },
  { id: 'lista-virtual', nome: 'Lista completa na gaveta', grupo: 'Listas e tabelas', descricao: 'ListaVirtual: acima de 150 itens só a janela visível é desenhada, em uma coluna ou em grade.', eixos: { estados: ['padrao'], texto: true, variantes: [{ valor: '1', rotulo: 'uma coluna, 400 itens' }, { valor: '3', rotulo: 'três colunas, 400 itens' }, { valor: 'filhos', rotulo: 'três colunas, itens já montados' }] }, render: (p) => <FichaListaVirtual p={p} /> },
  { id: 'linha', nome: 'Linha de lista', grupo: 'Listas e tabelas', descricao: 'Linha (ícone, título truncado, detalhe, fim) dentro de um widget de verdade.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro'], itens: true, texto: true, tamanhos: todosTamanhos }, render: (p) => <FichaLinha p={p} /> },
  { id: 'tabela', nome: 'Tabela', grupo: 'Listas e tabelas', descricao: 'Tabela com cabeçalho fixo: rola nas duas direções e o esmaecido começa abaixo do cabeçalho (caso "Captura da carteira").', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro'], itens: true, texto: true, tamanhos: ['G', 'L', 'XL', 'livre'] }, render: (p) => <FichaTabela p={p} /> },
  { id: 'kpi', nome: 'Número (KPI)', grupo: 'Superfícies', descricao: 'Número com rótulo num widget P ou M.', eixos: { estados: ['padrao', 'carregando', 'erro'], itens: true, texto: true, tamanhos: ['P', 'M', 'livre'] }, render: (p) => <FichaWidgetKpi p={p} /> },
  { id: 'caixa', nome: 'Caixa, título e propriedade', grupo: 'Superfícies', descricao: 'Caixa de página com TituloBloco, Propriedade, BarraUso e Medidor.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro'], itens: true, texto: true }, render: (p) => <FichaCaixa p={p} /> },
  { id: 'selos', nome: 'Selos e contadores', grupo: 'Selos e botões', descricao: 'Badge em todas as variantes, o selo de estado da tarefa e o Contador. Numa linha estreita, o selo trunca com o texto inteiro no título.', eixos: { estados: ['padrao'], texto: true }, render: (p) => <FichaSelos p={p} /> },
  { id: 'botoes', nome: 'Botões', grupo: 'Selos e botões', descricao: 'Button em todas as variantes e tamanhos, botão de ícone e grupo de botões num card estreito.', eixos: { estados: ['padrao', 'desabilitado', 'selecionado', 'hover', 'foco', 'so-leitura'], texto: true }, render: (p) => <FichaBotoes p={p} /> },
  { id: 'abas', nome: 'Abas, segmentado e fichas', grupo: 'Selos e botões', descricao: 'AbasSegmentadas (rola de lado com as bordas esmaecidas), Segmentado e Fichas.', eixos: { estados: ['padrao', 'selecionado', 'hover', 'foco'], itens: true, texto: true }, render: (p) => <FichaAbas p={p} /> },
  { id: 'segmentado', nome: 'Segmentado com opção impedida', grupo: 'Selos e botões', descricao: 'Uma opção que não pode ser escolhida agora fica apagada, continua alcançável pelo teclado e diz o motivo no title e ao leitor de tela. No toque não há title: a tela repete o motivo num texto à vista.', eixos: { estados: ['padrao', 'hover', 'foco'], itens: true, texto: true, variantes: [{ valor: 'livre', rotulo: 'Todas livres' }, { valor: 'uma', rotulo: 'Uma impedida' }, { valor: 'menos-uma', rotulo: 'Todas menos uma impedidas' }, { valor: 'motivo-longo', rotulo: 'Motivo longo' }] }, render: (p) => <FichaSegmentado p={p} /> },
  { id: 'campos', nome: 'Campos', grupo: 'Campos', descricao: 'Campo, CampoTexto, CampoEscolha, CampoArea, Interruptor, CaixaSelecao, EdicaoEmLinha e Passos.', eixos: { estados: ['padrao', 'vazio', 'erro', 'desabilitado', 'selecionado', 'foco', 'so-leitura'], itens: true, texto: true }, render: (p) => <FichaCampos p={p} /> },
  { id: 'numero', nome: 'Campo de número', grupo: 'Campos', descricao: 'CampoNumero: lê o que a pessoa vê ou recusa dizendo por quê; em coluna e solto numa linha estreita, onde a frase do erro ocupa a linha de baixo.', eixos: { estados: ['padrao', 'vazio', 'erro', 'desabilitado', 'foco'], texto: true }, render: (p) => <FichaNumero p={p} /> },
  { id: 'estados', nome: 'Vazio, carregando e erro', grupo: 'Estados', descricao: 'EstadoVazio, Carregando e EstadoErro lado a lado.', eixos: { estados: ['padrao'], texto: true }, render: (p) => <FichaEstados p={p} /> },
  { id: 'modal', nome: 'Modal', grupo: 'Sobreposições', descricao: 'DialogContent com conteúdo longo: rola por dentro, com o esmaecido, sem sair da tela.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'desabilitado'], itens: true, texto: true }, render: (p) => <FichaModal p={p} /> },
  { id: 'confirmacao', nome: 'Confirmação', grupo: 'Sobreposições', descricao: 'DialogoConfirmacao (useConfirmar), com e sem motivo obrigatório.', eixos: { estados: ['padrao', 'selecionado'], texto: true }, render: (p) => <FichaConfirmacao p={p} /> },
  { id: 'gaveta', nome: 'Gaveta de formulário', grupo: 'Sobreposições', descricao: 'GavetaFormulario: corpo que rola entre o cabeçalho e o rodapé fixo.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'desabilitado'], itens: true, texto: true, tamanhos: ['M', 'L'] }, render: (p) => <FichaGaveta p={p} /> },
  { id: 'menu', nome: 'Menu e dica', grupo: 'Sobreposições', descricao: 'Menu com ItemMenu, BotaoAcoes e Tooltip.', eixos: { estados: ['padrao', 'desabilitado'], itens: true, texto: true }, render: (p) => <FichaMenu p={p} /> },
  { id: 'avisos', nome: 'Avisos (toast)', grupo: 'Sobreposições', descricao: 'A pilha em repouso ocupa a altura de um aviso, com até dois recolhidos atrás; abre com o mouse ou o foco e fecha ao sair. No máximo três vivos; no celular, só o mais novo. "Selecionado" traz a ação de desfazer.', eixos: { estados: ['padrao', 'selecionado'], itens: true, texto: true }, render: (p) => <FichaToasts p={p} /> },
  { id: 'quadro', nome: 'Kanban', grupo: 'Dados visuais', descricao: 'Quadro (colunas da altura do conteúdo, etapa vazia, bordas esmaecidas ao rolar de lado).', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'desabilitado'], itens: true, texto: true, tamanhos: ['XL', 'livre'] }, render: (p) => <FichaQuadro p={p} /> },
  { id: 'calendario', nome: 'Calendário', grupo: 'Dados visuais', descricao: 'Calendario na semana (no celular, o dia).', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro'], itens: true, texto: true, tamanhos: ['G', 'XL', 'livre'] }, render: (p) => <FichaCalendario p={p} /> },
  { id: 'linha-do-tempo', nome: 'Linha do tempo', grupo: 'Dados visuais', descricao: 'LinhaDoTempo num widget.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro'], itens: true, texto: true, tamanhos: todosTamanhos }, render: (p) => <FichaLinhaDoTempo p={p} /> },
  { id: 'chat', nome: 'Bolha e campo de chat', grupo: 'Dados visuais', descricao: 'BolhaChat numa área que rola e o CampoChat.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'desabilitado'], itens: true, texto: true }, render: (p) => <FichaChat p={p} /> },
  { id: 'cartoes-chat', nome: 'Cartões do chat', grupo: 'Dados visuais', descricao: 'CartaoAprovacao com prazo curto e longo (o prazo desce de linha em vez de sair do cartão) e ProgressoTrabalho andando e pronto (título em até duas linhas).', eixos: { estados: ['padrao'], texto: true }, render: (p) => <FichaCartoesChat p={p} /> },
  { id: 'avatares', nome: 'Avatar, orb e integrantes', grupo: 'Dados visuais', descricao: 'Avatar, Orb nos tamanhos e ListaIntegrantes.', eixos: { estados: ['padrao', 'selecionado'], itens: true, texto: true }, render: (p) => <FichaAvatares p={p} /> },
  { id: 'rolagem', nome: 'Área de rolagem', grupo: 'Rolagem', descricao: 'AreaRolagem vertical, horizontal e tabela com cabeçalho fixo: o esmaecido aparece só do lado em que há mais conteúdo.', eixos: { estados: ['padrao'], itens: true, texto: true }, render: (p) => <FichaRolagem p={p} /> },
  {
    id: 'widgets-reais',
    nome: 'Widgets de uma aba',
    grupo: 'Widgets reais',
    descricao: 'Todos os widgets de uma aba (Início ou Painel, com cliente ou na carteira) na grade real, no tamanho escolhido (ou no mais próximo que cada um aceita), com os dados do cenário.',
    eixos: { estados: ['padrao'], tamanhos: ['P', 'M', 'G', 'L', 'XL'], cenario: true, variantes: ['inicio', ...abasPainel.map((a) => a.id)].flatMap((a) => (a === 'inicio' ? [{ valor: 'inicio', rotulo: 'Início' }] : [{ valor: a, rotulo: `Painel · ${abasPainel.find((x) => x.id === a)?.rotulo ?? a} · cliente` }, { valor: `${a}:carteira`, rotulo: `Painel · ${abasPainel.find((x) => x.id === a)?.rotulo ?? a} · carteira` }])) },
    render: (p) => <FichaWidgetsDaAba p={p} />,
  },
  {
    id: 'widget',
    nome: 'Um widget, em todos os estados',
    grupo: 'Widgets reais',
    descricao: 'Um widget real por vez, no tamanho escolhido, com o cenário de dados: 0, 1, 3, 15, 50 ou 200 itens; texto curto, longo ou sem espaço; valores e datas extremos; opcionais ausentes; serviços falhando; sem permissão.',
    eixos: { estados: ['padrao', 'carregando', 'erro', 'sem-permissao'], tamanhos: ['P', 'M', 'G', 'L', 'XL'], cenario: true },
    render: (p) => <FichaWidget p={p} />,
  },
]
