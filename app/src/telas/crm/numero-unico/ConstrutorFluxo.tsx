import { ArrowBendDownRightIcon, ArrowDownIcon, ArrowUpIcon, ChatTextIcon, ClockIcon, DotsThreeIcon, FlagCheckeredIcon, ListNumbersIcon, PlusIcon, QuestionIcon, TrashIcon, UserIcon, WarningCircleIcon, WarningIcon, type Icon } from '@phosphor-icons/react'
import { Fragment, type ReactNode } from 'react'
import { EstadoVazio, ValorEditavel, type Opcao } from '@/components/kit'
import { Button } from '@/components/ui/button'
import { ItemMenu, Menu } from '@/components/ui/menu'
import { rotuloSetor } from '@/dados/crm'
import { cn } from '@/lib/utils'
import type { SetorIntegrante } from '@/theme/tipos'
import { concorda } from '@/lib/plural'
import { opcoesSetor } from './CartaoNumero'
import { blocoDe, DESTINO_PESSOA, idNovo, ligar, MAX_OPCOES, nomeDoBloco, rotuloBloco, rotuloDado, semSoltos, trocarBloco, type BlocoFluxo, type DadoColetado, type EscolhaDestino, type FluxoAtendimento, type OpcaoFluxo, type ProblemaFluxo, type TipoBloco } from './fluxo'

/**
 * Construtor do fluxo de atendimento sem IA (04, A.2 e A.4): lê como a conversa
 * acontece, de cima para baixo. Cada texto, opção, palavra e destino muda no
 * lugar; o problema aparece na linha onde está. Peça pura: quem usa guarda.
 */
export interface PropsConstrutor {
  fluxo: FluxoAtendimento
  /** Setores que o número atende (os destinos possíveis). */
  setores: SetorIntegrante[]
  setorEntrada: SetorIntegrante
  problemas: ProblemaFluxo[]
  onMudar: (f: FluxoAtendimento) => void
  somenteLeitura?: boolean
  className?: string
}

const iconeBloco: Record<TipoBloco, Icon> = { menu: ListNumbersIcon, mensagem: ChatTextIcon, coletar: QuestionIcon, horario: ClockIcon, rotear: ArrowBendDownRightIcon, fim: FlagCheckeredIcon }
const novos: { valor: EscolhaDestino; rotulo: string }[] = [
  { valor: 'novo:menu', rotulo: 'Outro menu' },
  { valor: 'novo:mensagem', rotulo: 'Uma mensagem' },
  { valor: 'novo:coletar', rotulo: 'Uma pergunta (CNPJ, nome)' },
  { valor: 'novo:horario', rotulo: 'Conferir o horário do setor' },
  { valor: 'novo:fim', rotulo: 'Encerrar a conversa' },
]

/** Id do elemento de cada ponto do fluxo, para a lista de problemas levar até ele. */
export const idDoPonto = (bloco?: string, opcao?: string) => `fluxo-${bloco ?? 'inicio'}${opcao ? `-${opcao}` : ''}`

/** Na própria linha não precisa repetir de qual opção se fala. */
const naLinha: Partial<Record<ProblemaFluxo['tipo'], string>> = { sem_rotulo: 'Dê um nome à opção.', sem_destino: 'Escolha para onde ela leva.' }

function Problemas({ de }: { de: ProblemaFluxo[] }) {
  if (!de.length) return null
  return (
    <ul className="flex flex-col gap-1">
      {de.map((p, i) => (
        <li key={i} className="flex items-start gap-1.5 text-xs">
          {p.gravidade === 'erro' ? <WarningCircleIcon weight="fill" className="text-destructive mt-px size-3.5 shrink-0" aria-label="Erro" /> : <WarningIcon weight="fill" className="text-warning mt-px size-3.5 shrink-0" aria-label="Aviso" />}
          <span className="min-w-0">{naLinha[p.tipo] ?? p.texto}</span>
        </li>
      ))}
    </ul>
  )
}

export function ConstrutorFluxo({ fluxo: f, setores, setorEntrada, problemas, onMudar, somenteLeitura, className }: PropsConstrutor) {
  // Cada bloco aparece uma vez, na primeira vez que o caminho passa por ele; depois, só o nome.
  const mostrados = new Set<string>()
  const doPonto = (bloco: string, opcao?: string) => problemas.filter((p) => p.bloco === bloco && p.opcao === opcao)

  const opcoesDestino = (atual: string | null, dono: string): Opcao[] => [
    ...opcoesSetor(setores).map((o) => ({ valor: `setor:${o.valor}`, rotulo: o.rotulo })),
    { valor: DESTINO_PESSOA, rotulo: 'Falar com uma pessoa' },
    ...novos.map((n) => ({ ...n, detalhe: 'novo, logo abaixo' })),
    ...f.blocos.filter((b) => b.id !== dono && b.tipo !== 'rotear' && b.id !== atual).map((b) => ({ valor: `bloco:${b.id}`, rotulo: nomeDoBloco(b), detalhe: 'já existe no fluxo' })),
  ]

  const destinoDe = ({ destino, de, rotulo }: { destino: string | null; de: { bloco: string; opcao?: string } | 'inicio'; rotulo: string }) => {
    const b = blocoDe(f, destino)
    const valor = destino === DESTINO_PESSOA ? DESTINO_PESSOA : b?.tipo === 'rotear' ? `setor:${b.setor}` : b ? `bloco:${b.id}` : null
    const dono = de === 'inicio' ? '' : de.bloco
    const nome = destino === DESTINO_PESSOA ? 'uma pessoa' : b ? (b.tipo === 'rotear' ? (rotuloSetor[b.setor] ?? b.setor) : nomeDoBloco(b)) : ''
    const opcoes = opcoesDestino(null, dono)
    return (
      <span className="min-w-0 break-words">
        <ValorEditavel rotulo={rotulo} valor={valor} desabilitado={somenteLeitura} vazio="escolher o destino" config={{ tipo: 'escolha', opcoes }} formatar={() => nome} onMudar={(v) => onMudar(ligar(f, de, v as EscolhaDestino))} />
        {b?.tipo === 'rotear' && (
          <>
            {', com '}
            <ValorEditavel
              rotulo={`${rotulo}: quem recebe`}
              valor={b.responsavel as string}
              desabilitado={somenteLeitura}
              config={{ tipo: 'escolha', opcoes: [{ valor: 'carteira', rotulo: 'quem cuida do cliente' }, { valor: 'fila', rotulo: 'a fila do setor' }] }}
              onMudar={(v) => onMudar(trocarBloco(f, b.id, { responsavel: v as 'carteira' | 'fila' }))}
            />
          </>
        )}
      </span>
    )
  }

  /** O bloco que vem depois, com recuo; se já apareceu, não se repete. */
  const Filho = (destino: string | null): ReactNode => {
    const b = blocoDe(f, destino)
    if (!b || b.tipo === 'rotear') return null
    if (mostrados.has(b.id)) return null
    return <div className="border-border/80 mt-2 ml-1 border-l pl-3 sm:ml-2.5 sm:pl-4">{Bloco(b)}</div>
  }

  const mudarOpcoes = (b: Extract<BlocoFluxo, { tipo: 'menu' }>, opcoes: OpcaoFluxo[]) => onMudar(semSoltos(trocarBloco(f, b.id, { opcoes })))

  function Bloco(b: BlocoFluxo): ReactNode {
    mostrados.add(b.id)
    const IconeB = iconeBloco[b.tipo]
    const erros = doPonto(b.id)
    const texto =
      'texto' in b ? (
        <p className="text-sm leading-relaxed whitespace-pre-wrap">
          <ValorEditavel rotulo={`Texto: ${rotuloBloco[b.tipo]}`} valor={b.texto} desabilitado={somenteLeitura} vazio="escrever a mensagem" config={{ tipo: 'texto', multilinha: true, validar: (v) => (v.trim() ? null : 'Escreva a mensagem.') }} onMudar={(v) => onMudar(trocarBloco(f, b.id, { texto: v }))} />
        </p>
      ) : null
    return (
      <section key={b.id} id={idDoPonto(b.id)} tabIndex={-1} aria-label={nomeDoBloco(b)} data-bloco={b.tipo} className={cn('bg-raised flex min-w-0 flex-col gap-2.5 rounded-lg border p-3 outline-none sm:p-4', erros.some((e) => e.gravidade === 'erro') && 'border-destructive/60')}>
        <header className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <IconeB className="size-4 shrink-0" aria-hidden />
          {b.tipo === 'menu' ? 'Pergunta com opções' : b.tipo === 'coletar' ? 'Pergunta aberta' : b.tipo === 'fim' ? 'Encerra a conversa' : rotuloBloco[b.tipo]}
        </header>
        {texto}
        {b.tipo === 'horario' && (
          <p className="text-sm">
            Fora do horário de{' '}
            <ValorEditavel rotulo="Setor do horário" valor={b.setor as string} desabilitado={somenteLeitura} config={{ tipo: 'escolha', opcoes: opcoesSetor(setores) }} onMudar={(v) => onMudar(trocarBloco(f, b.id, { setor: v as SetorIntegrante }))} />, avisa o cliente e segue.
          </p>
        )}
        {b.tipo === 'coletar' && (
          <p className="text-muted-foreground text-sm">
            Espera{' '}
            <ValorEditavel rotulo="O que perguntar" valor={b.dado as string} desabilitado={somenteLeitura} config={{ tipo: 'escolha', opcoes: (Object.keys(rotuloDado) as DadoColetado[]).map((d) => ({ valor: d, rotulo: rotuloDado[d] })) }} onMudar={(v) => onMudar(trocarBloco(f, b.id, { dado: v as DadoColetado }))} />, em até duas tentativas.
          </p>
        )}
        <Problemas de={erros} />

        {b.tipo === 'menu' && (
          <>
            <ol className="flex flex-col">
              {b.opcoes.map((o, i) => {
                const eo = doPonto(b.id, o.id)
                return (
                  <li key={o.id} id={idDoPonto(b.id, o.id)} tabIndex={-1} data-opcao={i + 1} className="border-border/70 flex flex-col gap-1 border-t py-2.5 outline-none first:border-t-0 first:pt-0">
                    <div className="flex items-start gap-2 text-sm">
                      <span className="text-muted-foreground w-5 shrink-0 tabular-nums">{i + 1}.</span>
                      <div className="flex min-w-0 grow flex-col gap-0.5">
                        <span className="min-w-0 font-medium break-words">
                          <ValorEditavel rotulo={`Opção ${i + 1}`} valor={o.rotulo} desabilitado={somenteLeitura} vazio="dar um nome" config={{ tipo: 'texto', validar: (v) => (v.trim() ? null : 'Escreva o nome da opção.') }} onMudar={(v) => mudarOpcoes(b, b.opcoes.map((x) => (x.id === o.id ? { ...x, rotulo: v } : x)))} />
                        </span>
                        <span className="min-w-0">
                          <span className="text-muted-foreground">leva a</span> {destinoDe({ destino: o.destino, de: { bloco: b.id, opcao: o.id }, rotulo: `Destino da opção ${i + 1}` })}
                        </span>
                        <span className="text-muted-foreground min-w-0 text-xs break-words">
                          também vale escrever:{' '}
                          <ValorEditavel
                            rotulo={`Palavras da opção ${i + 1}`}
                            valor={o.palavras.join(', ')}
                            desabilitado={somenteLeitura}
                            vazio="nenhuma palavra"
                            config={{ tipo: 'texto', placeholder: 'guia, imposto, nota' }}
                            onMudar={(v) =>
                              mudarOpcoes(
                                b,
                                b.opcoes.map((x) =>
                                  x.id === o.id
                                    ? {
                                        ...x,
                                        palavras: v
                                          .split(',')
                                          .map((t) => t.trim())
                                          .filter(Boolean),
                                      }
                                    : x,
                                ),
                              )
                            }
                          />
                        </span>
                        <Problemas de={eo} />
                      </div>
                      {!somenteLeitura && (
                        <Menu
                          align="end"
                          gatilho={
                            <Button size="icon-sm" variant="ghost" className="-mt-1 shrink-0 rounded-full" aria-label={`Mais ações da opção ${i + 1}`}>
                              <DotsThreeIcon weight="bold" />
                            </Button>
                          }
                        >
                          <ItemMenu icone={<ArrowUpIcon />} desabilitado={i === 0} onClick={() => mudarOpcoes(b, trocarPosicao(b.opcoes, i, i - 1))}>
                            Subir
                          </ItemMenu>
                          <ItemMenu icone={<ArrowDownIcon />} desabilitado={i === b.opcoes.length - 1} onClick={() => mudarOpcoes(b, trocarPosicao(b.opcoes, i, i + 1))}>
                            Descer
                          </ItemMenu>
                          <ItemMenu icone={<TrashIcon />} onClick={() => mudarOpcoes(b, b.opcoes.filter((x) => x.id !== o.id))}>
                            Tirar a opção
                          </ItemMenu>
                        </Menu>
                      )}
                    </div>
                    {Filho(o.destino)}
                  </li>
                )
              })}
              {/* Fixa: ninguém fica preso no menu. */}
              <li className="border-border/70 text-muted-foreground flex items-start gap-2 border-t pt-2.5 text-sm first:border-t-0 first:pt-0">
                <span className="w-5 shrink-0 tabular-nums">{b.opcoes.length + 1}.</span>
                <span className="min-w-0">
                  Falar com uma pessoa, em {rotuloSetor[setorEntrada] ?? setorEntrada}. <span className="text-xs">Sempre a última; não sai.</span>
                </span>
              </li>
            </ol>
            {!somenteLeitura && (
              <Button size="sm" variant="outline" className="w-fit rounded-full" disabled={b.opcoes.length + 1 >= MAX_OPCOES} title={b.opcoes.length + 1 >= MAX_OPCOES ? `O limite é ${MAX_OPCOES} opções` : undefined} onClick={() => mudarOpcoes(b, [...b.opcoes, { id: idNovo('o'), rotulo: '', palavras: [], destino: null }])}>
                <PlusIcon /> Opção
              </Button>
            )}
          </>
        )}

        {'seguinte' in b && (
          <div className="text-sm">
            <span className="min-w-0">
              <span className="text-muted-foreground">depois, vai para</span> {destinoDe({ destino: b.seguinte, de: { bloco: b.id }, rotulo: `Depois de ${rotuloBloco[b.tipo].toLowerCase()}` })}
            </span>
            {Filho(b.seguinte)}
          </div>
        )}
      </section>
    )
  }

  const inicio = blocoDe(f, f.inicio)
  return (
    <div className={cn('flex min-w-0 flex-col gap-3', className)}>
      {inicio ? (
        <Fragment>{Bloco(inicio)}</Fragment>
      ) : (
        <EstadoVazio
          compacto
          icone={ListNumbersIcon}
          titulo="O fluxo ainda não tem começo"
          descricao="Comece pela pergunta que o cliente recebe primeiro."
          acao={
            somenteLeitura ? undefined : (
              <Button size="sm" className="rounded-full" onClick={() => onMudar(ligar(f, 'inicio', 'novo:menu'))}>
                <PlusIcon /> Criar a primeira pergunta
              </Button>
            )
          }
        />
      )}
      <p className="text-muted-foreground flex items-start gap-1.5 text-sm">
        <UserIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0">
          Quando o cliente pede uma pessoa, recebe:{' '}
          <ValorEditavel rotulo="Texto de falar com uma pessoa" valor={f.texto_pessoa} desabilitado={somenteLeitura} config={{ tipo: 'texto', multilinha: true, validar: (v) => (v.trim() ? null : 'Escreva a mensagem.') }} onMudar={(v) => onMudar({ ...f, texto_pessoa: v })} />
        </span>
      </p>
      <p className="text-muted-foreground flex items-start gap-1.5 text-sm">
        <ClockIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="min-w-0">
          Sem resposta, manda um lembrete em{' '}
          <ValorEditavel
            rotulo="Tempo até o lembrete"
            valor={f.tempos.lembrete}
            desabilitado={somenteLeitura}
            config={{ tipo: 'numero', min: 1, max: 120, unidade: 'min' }}
            onMudar={(v) => {
              if (v >= f.tempos.expiracao) throw new Error('O lembrete vem antes de fechar.')
              onMudar({ ...f, tempos: { ...f.tempos, lembrete: v } })
            }}
          />{' '}
          e passa a uma pessoa em{' '}
          <ValorEditavel
            rotulo="Tempo até passar a uma pessoa"
            valor={f.tempos.expiracao}
            desabilitado={somenteLeitura}
            config={{ tipo: 'numero', min: 2, max: 720, unidade: 'min' }}
            onMudar={(v) => {
              if (v <= f.tempos.lembrete) throw new Error('Fecha depois do lembrete.')
              onMudar({ ...f, tempos: { ...f.tempos, expiracao: v } })
            }}
          />
          .
        </span>
      </p>
    </div>
  )
}

function trocarPosicao<T>(xs: T[], a: number, b: number): T[] {
  const n = [...xs]
  ;[n[a], n[b]] = [n[b], n[a]]
  return n
}

/** O que falta para publicar: cada linha leva ao ponto do fluxo. */
export function ProblemasDoFluxo({ problemas }: { problemas: ProblemaFluxo[] }) {
  if (!problemas.length) return null
  const erros = problemas.filter((p) => p.gravidade === 'erro').length
  const ir = (p: ProblemaFluxo) => {
    const el = document.getElementById(idDoPonto(p.bloco, p.opcao)) ?? document.getElementById(idDoPonto(p.bloco))
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el?.focus({ preventScroll: true })
  }
  return (
    <div role="status" aria-label="Conferência do fluxo" className={cn('flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-sm', erros ? 'bg-destructive/10' : 'bg-warning/12')}>
      <p className="font-medium">{erros ? (erros === 1 ? 'Falta 1 acerto para publicar' : `Faltam ${erros} acertos para publicar`) : 'Dá para publicar, com atenção a isto'}</p>
      <ul className="flex flex-col">
        {problemas.slice(0, 6).map((p, i) => (
          <li key={i}>
            <button type="button" onClick={() => ir(p)} className="flex w-full cursor-pointer items-start gap-1.5 rounded-sm py-1 text-left underline-offset-2 hover:underline">
              {p.gravidade === 'erro' ? <WarningCircleIcon weight="fill" className="text-destructive mt-0.5 size-4 shrink-0" aria-hidden /> : <WarningIcon weight="fill" className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />}
              <span className="min-w-0">{p.texto}</span>
            </button>
          </li>
        ))}
        {problemas.length > 6 && <li className="text-muted-foreground py-1">e mais {problemas.length - 6}, {concorda(problemas.length - 6, 'marcado', 'marcados')} no fluxo.</li>}
      </ul>
    </div>
  )
}
