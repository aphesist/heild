import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLoja } from '@/ambiente/loja'
import { semQuebrarCodigo } from '@/lib/siglas'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useMedia } from '@/hooks/useMedia'
// Só aqui: a volta de um valor que vive no estado da tela não é oferecida ao resto do sistema.
import { anotandoValor } from '@/nucleo/repositorios/desfazer'
import { cn } from '@/lib/utils'
import { Amostra } from './seletor-cor'
import { Seletor } from './seletores'
import { focoNoCampo } from './foco'
import { textoDoValor, type ConfigValor, type QualquerValor } from './tipos'

/**
 * ValorEditavel (fase 6): o valor fica no lugar, com sublinhado pontilhado, e é
 * um botão ("Cliente: Padaria, alterar"). Clicar (ou Enter/Espaço) abre o
 * seletor certo para o tipo de dado: num Popover no computador e numa folha
 * inferior no celular. A gravação é otimista: o novo valor aparece na hora, o
 * aviso traz "Desfazer", e se `onMudar` falhar o valor volta e o erro aparece
 * ao lado. Quem chama grava pelo repositório (o histórico fica no evento:
 * nada se apaga). "Desfazer" devolve as linhas inteiras que a edição gravou,
 * com tudo o que ela levou junto; nunca refaz a edição ao contrário.
 *
 *   <ValorEditavel rotulo="Responsável" valor={t.responsavel_id}
 *     config={{ tipo: 'entidade', opcoes: pessoas }}
 *     onMudar={(v) => repos.tarefas.atualizar(t.id, { responsavel_id: v })} />
 */
export function ValorEditavel<V extends QualquerValor>({
  rotulo,
  valor,
  config,
  onMudar,
  antesDeMudar,
  formatar,
  vazio = 'definir',
  desabilitado,
  desfazer = true,
  className,
  children,
  abertoInicial,
}: {
  /** Nome do campo ("Cliente", "Prazo interno"): rótulo do botão e título do seletor. */
  rotulo: string
  valor: V | null | undefined
  config: ConfigValor
  onMudar: (novo: V) => unknown
  /** Pergunta antes de gravar (ex.: passar do prazo legal). Com `false`, o valor fica como estava. */
  antesDeMudar?: (novo: V) => boolean | Promise<boolean>
  /** Texto próprio para o valor (senão, o do tipo). */
  formatar?: (v: V) => string
  /** O que aparece quando não há valor (sublinhado do mesmo jeito). */
  vazio?: string
  /** Sem permissão: só o texto, sem sublinhado nem botão. */
  desabilitado?: boolean
  /** Aviso com "Desfazer" depois de mudar (padrão: sim). */
  desfazer?: boolean
  className?: string
  /** Conteúdo próprio no lugar do texto (ex.: avatar e nome). */
  children?: ReactNode
  /** Abre já com o seletor (Lab e QA). */
  abertoInicial?: boolean
}) {
  const loja = useLoja()
  const celular = useMedia('(max-width: 639px)')
  const [aberto, setAberto] = useState(!!abertoInicial)
  const [mostrado, setMostrado] = useState<V | null | undefined>(valor)
  const [erro, setErro] = useState<string | null>(null)
  const pendente = useRef(false)
  const gravacao = useRef(0)
  // O valor de quem chama, sempre o mais recente: é o que o campo mostra depois de gravar.
  const deFora = useRef(valor)
  deFora.current = valor
  const botao = useRef<HTMLButtonElement>(null)
  // Linha com a chave feita do próprio valor: a edição tira esta peça e põe outra no lugar. O aviso sai mesmo assim.
  const naTela = useRef(true)
  useEffect(() => {
    naTela.current = true
    return () => {
      naTela.current = false
    }
  }, [])
  // Sem nada gravado no banco (valor só da tela), o Desfazer chega depois de outras mudanças: usa sempre o onMudar mais recente (quem fecha sobre o estado não desfaz os outros campos).
  const ultimoOnMudar = useRef(onMudar)
  ultimoOnMudar.current = onMudar
  // Compara pelo conteúdo: a lista montada na hora é outra a cada render, e pela referência o componente se redesenhava sem parar.
  const conteudo = JSON.stringify(valor)
  useEffect(() => {
    if (!pendente.current) setMostrado(valor)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conteudo])

  const texto = mostrado === null || mostrado === undefined ? '' : formatar ? formatar(mostrado) : textoDoValor(config, mostrado)
  const visivel = texto || vazio

  const mudar = async (novo: QualquerValor, fechar?: boolean) => {
    if (fechar) setAberto(false)
    const antes = mostrado
    if (JSON.stringify(novo) === JSON.stringify(antes)) return
    setMostrado(novo as V)
    setErro(null)
    pendente.current = true
    const esta = ++gravacao.current
    try {
      if (antesDeMudar && !(await antesDeMudar(novo as V))) {
        if (esta === gravacao.current) setMostrado(antes)
        return
      }
      const gravar = () => ultimoOnMudar.current(novo as V)
      // Sem "Desfazer" (o que já saiu daqui, o que é só da tela), não há o que anotar.
      const { resultado, desfazer: devolver, gravou } = !desfazer
        ? { resultado: gravar(), desfazer: null, gravou: false }
        : anotandoValor('valor/editavel', rotulo, gravar, () => {
            setMostrado(antes)
            void ultimoOnMudar.current(antes as V)
          })
      await resultado
      // Dá a vez ao React: quem chama pode ter guardado outra coisa (o telefone formatado, o nome sem espaço sobrando).
      await new Promise((r) => setTimeout(r, 0))
      if (esta !== gravacao.current) return
      const gravado = naTela.current ? deFora.current : (novo as V)
      setMostrado(gravado)
      if (devolver && (gravou || (antes !== null && antes !== undefined)) && JSON.stringify(gravado) !== JSON.stringify(antes)) {
        const vazioAgora = gravado === null || gravado === undefined
        const textoNovo = vazioAgora ? '' : formatar ? formatar(gravado) : textoDoValor(config, gravado)
        // Valor limpo ("Sem prazo"): o aviso diz o que ficou no lugar.
        loja.toastDesfazer(`${rotulo}: ${textoNovo || vazio}`, devolver)
      }
    } catch (e) {
      if (esta !== gravacao.current) return
      setMostrado(antes)
      setErro(e instanceof Error ? e.message : String(e))
    } finally {
      if (esta === gravacao.current) pendente.current = false
    }
  }

  // A cor aparece antes do nome (ou do código): só o texto não diz que cor é.
  const amostra = config.tipo === 'cor' && texto ? <Amostra cor={config.opcoes.find((o) => o.valor === mostrado)?.cor ?? String(mostrado)} className="mr-1.5 size-3.5 align-[-0.125rem]" /> : null

  if (desabilitado) return <span className={cn('min-w-0', className)}>{children ?? (texto ? <>{amostra}{texto}</> : '—')}</span>

  const gatilho = (
    <button
      ref={botao}
      type="button"
      aria-label={`${rotulo}: ${texto || 'sem valor'}, alterar`}
      aria-haspopup="dialog"
      aria-expanded={aberto}
      data-valor-editavel={config.tipo}
      className={cn('valor-editavel', !texto && 'valor-editavel-vazio', className)}
      onClick={celular ? () => setAberto(true) : undefined}
    >
      {children ?? (
        <>
          {amostra}
          <span className="valor-editavel-texto">{typeof visivel === 'string' ? semQuebrarCodigo(visivel) : visivel}</span>
        </>
      )}
    </button>
  )

  const seletor = <Seletor config={config} valor={mostrado} rotulo={rotulo} aplicar={(v, f) => void mudar(v, f)} />

  return (
    <>
      {celular ? (
        <>
          {gatilho}
          <Sheet open={aberto} onOpenChange={setAberto}>
            {/* Aberta por estado (não por Trigger), a folha não sabe para onde devolver o foco: devolve ao valor. */}
            <SheetContent lado="baixo" className="gap-0" onOpenAutoFocus={focoNoCampo} onCloseAutoFocus={(e) => (e.preventDefault(), botao.current?.focus())}>
              <SheetHeader className="pb-1">
                <SheetTitle>{rotulo}</SheetTitle>
                <SheetDescription className="sr-only">Escolha o novo valor de {rotulo.toLowerCase()}</SheetDescription>
              </SheetHeader>
              <AreaRolagem className="px-3 pt-2 pb-4">{seletor}</AreaRolagem>
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <Popover open={aberto} onOpenChange={setAberto}>
          <PopoverTrigger asChild>{gatilho}</PopoverTrigger>
          {/* Nunca sai da tela: o Radix vira o lado e a altura respeita o espaço que sobra; a lista rola por dentro com esmaecido. Hora e cor são um painel só: cabem sem rolar. */}
          <PopoverContent aria-label={rotulo} collisionPadding={16} onOpenAutoFocus={focoNoCampo} className={cn('flex w-[min(20rem,calc(100vw-2rem))] flex-col p-1.5', config.tipo === 'hora' || config.tipo === 'cor' ? 'max-h-[min(34rem,var(--radix-popover-content-available-height))]' : 'max-h-[min(26rem,var(--radix-popover-content-available-height))]')}>
            <p className="text-muted-foreground px-1.5 pt-1 pb-1.5 text-xs">{rotulo}</p>
            <AreaRolagem className="min-h-0 flex-1">{seletor}</AreaRolagem>
          </PopoverContent>
        </Popover>
      )}
      {erro && (
        <span role="alert" className="text-destructive-text ml-1.5 text-xs">
          {erro}
        </span>
      )}
    </>
  )
}
