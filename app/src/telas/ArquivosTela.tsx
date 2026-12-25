import { ArrowsLeftRightIcon, CaretDownIcon, CaretRightIcon, CloudIcon, CloudSlashIcon, CopyIcon, EyeIcon, EyeSlashIcon, FileTextIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, GearSixIcon, LockSimpleIcon, MagnifyingGlassIcon, PencilSimpleIcon, ReceiptIcon, UploadSimpleIcon, WarningIcon } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { useItemNaRota } from '@/nucleo/rotas'
import { useDocumentos } from '@/ambiente/documentos'
import { useLoja, usePersistente, useNavegacao } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Caixa } from '@/components/compostos/blocos'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { Campo, CampoEscolha, CampoTexto, GavetaFormulario } from '@/components/ui/formulario'
import { pastaDoCliente, pastaPeloTipo, rotuloOrigem, rotuloTipoDoc, visivelAoCliente, type Documento, type TipoDocumento } from '@/dados/arquivos'
import { arvoreModelo, rotuloTipoArmazenamento, type ConectorArmazenamento } from '@/dados/configuracoes'
import { conectoresDoEscritorio } from '@/dados/armazenamento'
import { BotaoAcoes, Carregando, EstadoVazio, ListaComTeto, MenuContexto, usePode, type AcaoMenu } from '@/components/kit'
import { FilaAtencao, avisarPastaForaDoPadrao } from './arquivos/fila-atencao'
import { useCarregandoInicial } from './config/comum-s09'
import { cn } from '@/lib/utils'
import { plural } from '@/telas/financeiro/comum'

/** Pastas fixas da árvore-modelo (aparecem mesmo vazias). */
const pastasModelo: string[][] = [
  ['permanentes'],
  ['permanentes', 'contrato social e alterações'],
  ['permanentes', 'procurações e certidões'],
  ['2026'],
  ['2026', '2026-10'],
  ['2026', '2026-10', 'trabalho interno'],
  ['Entregáveis'],
  ['Entregáveis', 'Fiscal (guias, recibos)'],
  ['Entregáveis', 'Folha (holerites, guias)'],
  ['Entregáveis', 'Contábil (balancete, DRE)'],
]
const visiveis = arvoreModelo.filter((p) => p.visivel).map((p) => p.caminho)
const pastaVisivel = (caminho: string[]) => caminho.some((p) => visiveis.includes(p))
const igual = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
const comeca = (a: string[], prefixo: string[]) => prefixo.every((x, i) => a[i] === x)
const dataDe = (q: string) => {
  const m = q.match(/(\d{2})\/(\d{2})(?:\/(\d{4}))?/)
  // numero: data virando chave de ordem
  return m ? Number(`${m[3] ?? '2026'}${m[2]}${m[1]}`) : q === 'hoje' ? 99999999 : 0
}

const contado = (n: number) => plural(n, 'arquivo', 'arquivos')

/** O subtítulo diz onde os arquivos estão, com o que o escritório conectou (não a lista de fábrica). */
function ondeEstao(conectores: ConectorArmazenamento[]) {
  const nome = (c: ConectorArmazenamento) => `${c.nome} (${rotuloTipoArmazenamento[c.tipo]}${c.situacao === 'somente_leitura' ? ', só leitura' : ''})`
  if (!conectores.length) return 'Nenhum armazenamento conectado'
  if (conectores.length <= 2) return conectores.map(nome).join(' · ')
  const padrao = conectores.find((c) => c.padrao) ?? conectores[0]
  return `${nome(padrao)} e mais ${plural(conectores.length - 1, 'lugar', 'lugares')}`
}

/**
 * Arquivos (Fundações 7): o "servidor" do escritório. Uma árvore só, a mesma
 * do Armazenamento (cliente/ano/competência/tipo, permanentes, Entregáveis),
 * espelhando os conectores ligados (plataforma, Drive antigo em leitura,
 * servidor próprio). Abrir um arquivo usa o visualizador com a marca do
 * escritório, o mesmo de qualquer menção no sistema.
 */
export function ArquivosTela({ aba, inicial, onConfigurar }: { aba: 'pastas' | 'recentes'; inicial?: { clienteId?: string; caminho: string[] }; onConfigurar?: () => void }) {
  const loja = useLoja()
  const docs = useDocumentos()
  const { usuario } = useSessao()
  const admin = usuario.papel === 'administrador'
  const [raiz, setRaiz] = useState<string | undefined>(inicial ? (inicial.clienteId ?? '_escritorio') : loja.clientes[0]?.id)
  const [caminho, setCaminho] = useState<string[]>(inicial?.caminho ?? [])
  useItemNaRota({ pasta: raiz ? { ...(raiz === '_escritorio' ? {} : { clienteId: raiz }), caminho } : undefined })
  const [abertos, setAbertos] = useState<string[]>([inicial?.clienteId ?? loja.clientes[0]?.id ?? '_escritorio'])
  const [busca, setBusca] = useState('')
  const [extras, setExtras] = usePersistente<Record<string, string[][]>>('arq.extras', {})
  const [modal, setModal] = useState<'enviar' | 'pasta' | null>(null)
  const [conectores] = usePersistente('cfg.arm.conectores', conectoresDoEscritorio)

  const clienteId = raiz === '_escritorio' ? undefined : raiz
  const carregando = useCarregandoInicial(300)
  const raizes = [...(admin ? [{ id: '_escritorio', nome: '_escritorio', sub: 'contratos, NFS-e emitidas' }] : []), ...loja.clientes.map((c) => ({ id: c.id, nome: `${c.codigo} · ${c.nome}`, sub: c.documento }))]
  const doRaiz = loja.documentos.filter((d) => (d.clienteId ?? '_escritorio') === (raiz ?? ''))

  // Pastas desta raiz: as do modelo (clientes), as dos arquivos e as criadas aqui.
  const pastas = useMemo(() => {
    const todas = new Map<string, string[]>()
    const add = (p: string[]) => p.forEach((_, i) => todas.set(p.slice(0, i + 1).join('/'), p.slice(0, i + 1)))
    if (raiz !== '_escritorio') pastasModelo.forEach(add)
    doRaiz.forEach((d) => add(d.pasta))
    ;(extras[raiz ?? ''] ?? []).forEach(add)
    return [...todas.values()]
  }, [raiz, doRaiz, extras])
  const filhas = (base: string[]) => pastas.filter((p) => p.length === base.length + 1 && comeca(p, base)).sort((a, b) => a[a.length - 1].localeCompare(b[b.length - 1], 'pt-BR'))
  const arquivosAqui = doRaiz.filter((d) => igual(d.pasta, caminho))
  const contagem = (p: string[]) => doRaiz.filter((d) => comeca(d.pasta, p)).length
  const subpastas = filhas(caminho)
  // A pasta que só tem subpastas mostra também o que há de mais novo lá dentro: um clique até o arquivo.
  const dentro = subpastas.length ? doRaiz.filter((d) => d.pasta.length > caminho.length && comeca(d.pasta, caminho)).sort((a, b) => dataDe(b.quando) - dataDe(a.quando)) : []

  const achados = busca.trim() ? loja.documentos.filter((d) => `${d.nome} ${pastaDoCliente(d.clienteId)} ${d.pasta.join(' ')}`.toLowerCase().includes(busca.trim().toLowerCase())) : null
  const recentes = [...loja.documentos].sort((a, b) => dataDe(b.quando) - dataDe(a.quando)).slice(0, 40)

  const irPara = (r: string | undefined, c: string[]) => {
    setRaiz(r)
    setCaminho(c)
    setBusca('')
    if (r) setAbertos((xs) => (xs.includes(r) ? xs : [...xs, r]))
  }

  const lista = aba === 'recentes' ? recentes : achados
  const nav = useNavegacao()
  // O caminho de um arquivo leva à pasta dele. Em Recentes, a pasta vive na outra aba: navega para lá.
  const irParaPastaDe = (d: { clienteId?: string; pasta: string[] }) =>
    aba === 'recentes' ? nav.irPara({ modulo: 'arquivos', aba: 'pastas', pasta: { clienteId: d.clienteId, caminho: d.pasta } }) : irPara(d.clienteId ?? '_escritorio', d.pasta)
  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-4 pt-1">
        <header className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-72">
            <h1 className="text-2xl font-light tracking-tight sm:text-3xl">{aba === 'recentes' ? 'Recentes' : 'Arquivos'}</h1>
            <p className="text-muted-foreground text-sm">
              {ondeEstao(conectores)} · uma árvore só, por cliente
            </p>
          </div>
          <label className="bg-raised shadow-contorno flex h-9 w-full items-center gap-2 rounded-full px-3 sm:w-64">
            <MagnifyingGlassIcon className="text-muted-foreground size-4" />
            <input aria-label="Buscar arquivo" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar em todas as pastas" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
          {aba === 'pastas' && (
            <>
              <Button size="sm" variant="outline" className="rounded-full" onClick={() => setModal('pasta')}>
                <FolderPlusIcon /> Nova pasta
              </Button>
              <Button size="sm" className="rounded-full" onClick={() => setModal('enviar')}>
                <UploadSimpleIcon /> Enviar arquivo
              </Button>
            </>
          )}
          {admin && onConfigurar && (
            <Button size="sm" variant="ghost" className="rounded-full" onClick={onConfigurar}>
              <GearSixIcon /> Armazenamento
            </Button>
          )}
        </header>

        {aba === 'pastas' && !busca && !carregando && <FilaAtencao onIrPasta={(d) => irPara(d.clienteId ?? '_escritorio', d.pasta)} />}

        {carregando ? (
          <Carregando rotulo="Lendo o índice de arquivos" linhas={5} />
        ) : lista ? (
          <Caixa>
            <p className="text-muted-foreground text-xs">{aba === 'recentes' && !busca ? 'O que chegou por último, de qualquer origem (app, conversas, integrantes, equipe, nuvem)' : `${plural(achados?.length ?? 0, 'resultado', 'resultados')} para “${busca}”`}</p>
            {(aba === 'recentes' && busca ? (achados ?? []) : lista).length === 0 ? (
              <EstadoVazio icone={MagnifyingGlassIcon} titulo="Nada encontrado" descricao="A busca olha o nome, a pasta e o cliente de todos os arquivos que você pode ver." compacto />
            ) : (
              <ListaArquivos itens={aba === 'recentes' && busca ? (achados ?? []) : lista} comCaminho onAbrir={docs.abrirDoc} onPasta={irParaPastaDe} />
            )}
          </Caixa>
        ) : (
          // A-1: a árvore tem a altura do que lista, até a da pasta aberta (ou 20rem), e rola por dentro.
          <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
            {/* No celular a árvore vira um seletor: a lista de clientes não empurra a pasta para fora da tela. */}
            <div className="lg:hidden">
              <CampoEscolha rotulo="Pasta de" valor={raiz ?? ''} onMudar={(v) => irPara(v, [])} opcoes={raizes.map((r) => ({ valor: r.id, rotulo: r.nome }))} />
            </div>
            <div className="relative hidden lg:block lg:min-h-[20rem]">
            {/* A árvore acompanha a pasta longa (não sobra coluna vazia ao rolar) e nunca passa da altura dela nem da tela. */}
            <div className="absolute inset-0">
            {/* Preso abaixo da faixa que esmaece no topo da página (44px), senão a primeira linha fica apagada. */}
            <Caixa className="sticky top-11 max-h-[min(100%,calc(100dvh-10rem))] overflow-hidden">
              <AreaRolagem as="ul" className="-mx-1 flex min-h-0 flex-col px-1 text-sm">
                {raizes.map((r) => {
                  const aberto = abertos.includes(r.id)
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setAbertos((xs) => (aberto && raiz === r.id ? xs.filter((x) => x !== r.id) : xs.includes(r.id) ? xs : [...xs, r.id]))
                          irPara(r.id, [])
                        }}
                        className={cn('hover:bg-sunken/60 flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left', raiz === r.id && caminho.length === 0 && 'bg-sunken font-medium')}
                      >
                        {aberto ? <CaretDownIcon className="size-3.5 shrink-0" /> : <CaretRightIcon className="size-3.5 shrink-0" />}
                        {aberto ? <FolderOpenIcon className="text-muted-foreground size-4 shrink-0" /> : <FolderIcon className="text-muted-foreground size-4 shrink-0" />}
                        <span className="min-w-0 flex-1 truncate">{r.nome}</span>
                      </button>
                      {aberto && raiz === r.id && <Ramo base={[]} filhas={filhas} caminho={caminho} onIr={(c) => irPara(r.id, c)} />}
                    </li>
                  )
                })}
              </AreaRolagem>
            </Caixa>
            </div>
            </div>

            <Caixa>
              <nav aria-label="Pasta atual" className="flex flex-wrap items-center gap-1 text-sm">
                {[pastaDoCliente(clienteId), ...caminho].map((p, i) => (
                  <span key={i} className="flex items-center gap-1">
                    {i > 0 && <CaretRightIcon className="text-muted-foreground size-3" />}
                    <button type="button" aria-current={i === caminho.length ? 'page' : undefined} onClick={() => setCaminho(caminho.slice(0, i))} className={cn('cursor-pointer rounded-sm px-1.5 py-0.5', i === caminho.length ? 'font-medium' : 'text-muted-foreground hover:text-foreground')}>
                      {p}
                    </button>
                  </span>
                ))}
                {clienteId && caminho.length > 0 && (
                  <span className={cn('ml-auto flex items-center gap-1 rounded-full px-2 py-0.5 text-xs', pastaVisivel(caminho) ? 'bg-success/15' : 'bg-sunken text-muted-foreground')}>
                    {pastaVisivel(caminho) ? <EyeIcon className="size-3.5" /> : <LockSimpleIcon className="size-3.5" />}
                    {pastaVisivel(caminho) ? 'visível no app do cliente' : 'privada do escritório'}
                  </span>
                )}
              </nav>
              <ul className="divide-border/70 flex flex-col divide-y">
                {subpastas.map((p) => (
                  <li key={p.join('/')}>
                    <button type="button" onClick={() => setCaminho(p)} className="hover:bg-sunken/50 -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-left text-sm">
                      <FolderIcon className="text-muted-foreground size-5 shrink-0" />
                      <span className="min-w-0 flex-1 break-words">{p[p.length - 1]}</span>
                      {clienteId && pastaVisivel(p) && <EyeIcon className="text-success size-4 shrink-0" aria-label="visível ao cliente" />}
                      <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{contado(contagem(p))}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <ListaArquivos itens={arquivosAqui} titulo={caminho[caminho.length - 1] ?? pastaDoCliente(clienteId)} onAbrir={docs.abrirDoc} />
              {dentro.length > 0 && (
                <section aria-label="Últimos arquivos nas pastas de dentro" className="flex flex-col gap-1 pt-2">
                  <h2 className="text-muted-foreground text-xs font-medium">Últimos nas pastas de dentro</h2>
                  {/* A chave é a pasta: ir para outra pelo "Ver todos" fecha a gaveta. */}
                  <ListaArquivos key={`${raiz}/${caminho.join('/')}`} itens={dentro} teto={6} titulo="Tudo o que há nesta pasta" comCaminho onAbrir={docs.abrirDoc} onPasta={(d) => irPara(d.clienteId ?? '_escritorio', d.pasta)} />
                </section>
              )}
              {subpastas.length === 0 && arquivosAqui.length === 0 && <p className="text-muted-foreground py-6 text-center text-sm">Pasta vazia. Arquivos que caírem aqui, por qualquer caminho, aparecem na hora.</p>}
            </Caixa>
          </div>
        )}
      </div>

      {modal === 'enviar' && (
        <EnviarArquivo
          destino={`${pastaDoCliente(clienteId)}/${caminho.join('/')}`}
          onFechar={() => setModal(null)}
          onEnviar={(nome, tipo) => {
            const pasta = caminho.length ? caminho : pastaPeloTipo(tipo)
            const d = loja.adicionarDocumento({ nome, clienteId, pasta, tipo, origem: 'upload_equipe', conector: conectores.find((c) => c.padrao)?.id ?? 'a1', tamanho: '220 KB', quando: 'hoje', por: usuario.nome })
            setCaminho(pasta)
            loja.registrar(usuario.nome, `Enviou ${nome} para ${pastaDoCliente(clienteId)}/${pasta.join('/')}`)
            loja.toast(`${nome} guardado${pastaVisivel(pasta) && clienteId ? ' e já visível no app do cliente' : ''}. Impressão digital ${d.hash.slice(0, 8)}….`)
            avisarPastaForaDoPadrao(loja, pasta, usuario.nome)
            setModal(null)
            docs.abrirDoc(d)
          }}
        />
      )}
      {modal === 'pasta' && (
        <NovaPasta
          onFechar={() => setModal(null)}
          onCriar={(nome) => {
            setExtras((x) => ({ ...x, [raiz ?? '']: [...(x[raiz ?? ''] ?? []), [...caminho, nome]] }))
            loja.registrar(usuario.nome, `Criou a pasta ${[pastaDoCliente(clienteId), ...caminho, nome].join('/')}`)
            avisarPastaForaDoPadrao(loja, [...caminho, nome], usuario.nome)
            setModal(null)
          }}
        />
      )}
    </AreaRolagem>
  )
}

function Ramo({ base, filhas, caminho, onIr }: { base: string[]; filhas: (b: string[]) => string[][]; caminho: string[]; onIr: (c: string[]) => void }) {
  return (
    <ul className="flex flex-col">
      {filhas(base).map((p) => {
        const ativo = igual(p, caminho)
        const dentro = comeca(caminho, p)
        return (
          <li key={p.join('/')}>
            <button
              type="button"
              onClick={() => onIr(p)}
              className={cn('hover:bg-sunken/60 flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1.5 text-left', ativo && 'bg-sunken font-medium')}
              style={{ paddingLeft: 10 + p.length * 14 }}
            >
              {dentro ? <FolderOpenIcon className="text-muted-foreground size-4 shrink-0" /> : <FolderIcon className="text-muted-foreground size-4 shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{p[p.length - 1]}</span>
              {pastaVisivel(p) && p.length <= 2 && <EyeIcon className="text-success size-3.5 shrink-0" aria-label="visível ao cliente" />}
            </button>
            {dentro && <Ramo base={p} filhas={filhas} caminho={caminho} onIr={onIr} />}
          </li>
        )
      })}
    </ul>
  )
}

function ListaArquivos({ itens, comCaminho, onAbrir, onPasta, teto = 40, titulo = 'Arquivos' }: { itens: Documento[]; comCaminho?: boolean; onAbrir: (d: Documento) => void; onPasta?: (d: Documento) => void; teto?: number; titulo?: string }) {
  const docs = useDocumentos()
  const loja = useLoja()
  const { usuario } = useSessao()
  const podeMover = usePode('documento.mover')
  const podeForcar = usePode('documento.forcar_visibilidade')
  const [conectores] = usePersistente('cfg.arm.conectores', conectoresDoEscritorio)
  const conectorDe = (id: string) => conectores.find((c) => c.id === id)
  const porHash = useMemo(() => loja.documentos.reduce((m, d) => m.set(d.hash, (m.get(d.hash) ?? 0) + 1), new Map<string, number>()), [loja.documentos])
  if (!itens.length) return null
  const acoesDe = (d: Documento): AcaoMenu[] => {
    const leitura = conectorDe(d.conector)?.situacao === 'somente_leitura'
    const visivel = visivelAoCliente(d)
    return [
      { rotulo: 'Abrir', icone: <FileTextIcon />, onSelecionar: () => onAbrir(d) },
      { rotulo: 'Mover ou renomear', icone: <PencilSimpleIcon />, onSelecionar: () => docs.acao('mover', d), motivo: leitura ? 'Somente leitura: espelhado do Drive antigo' : !podeMover ? 'Só Gestor ou Administrador move' : undefined },
      { rotulo: 'Versões lado a lado', icone: <ArrowsLeftRightIcon />, onSelecionar: () => docs.acao('versoes', d) },
      { rotulo: 'Comprovante de entrega', icone: <ReceiptIcon />, onSelecionar: () => docs.acao('comprovante', d) },
      ...(d.clienteId
        ? [
            {
              rotulo: visivel ? 'Ocultar do cliente' : 'Mostrar ao cliente',
              icone: visivel ? <EyeSlashIcon /> : <EyeIcon />,
              motivo: leitura ? 'Somente leitura' : !podeForcar ? 'Só Gestor ou Administrador força' : undefined,
              onSelecionar: () => {
                loja.fazerComDesfazer('arquivos/no-app', `${d.nome}: ${!visivel ? 'visível' : 'oculto'} no app do cliente.`, () => {
                  loja.ajustarDocumento(d.id, { forcarVisivel: !visivel, s09: { ...d.s09, forcadoPor: `${usuario.nome} em ${new Date().toLocaleDateString('pt-BR')}` } })
                  loja.registrar(usuario.nome, `${!visivel ? 'Mostrou ao cliente' : 'Ocultou do cliente'}: ${d.nome}`)
                })
              },
            },
          ]
        : []),
      ...(d.s09?.semOrigem ? [{ rotulo: 'Confirmar origem', icone: <WarningIcon />, separar: true, onSelecionar: () => docs.acao('origem', d) }] : []),
      ...(d.s09?.conflito && !d.s09.conflito.resolvido ? [{ rotulo: 'Resolver conflito', icone: <CopyIcon />, separar: !d.s09?.semOrigem, onSelecionar: () => docs.acao('conflito', d) }] : []),
    ]
  }
  return (
    <ListaComTeto
      itens={itens}
      teto={teto}
      titulo={titulo}
      vazio={null}
      chave={(d) => d.id}
      render={(d) => {
        const con = conectorDe(d.conector)
        return (
          <MenuContexto acoes={acoesDe(d)} rotulo={`Ações de ${d.nome}`}>
          <div data-doc={d.nome} className="hover:bg-sunken/50 -mx-2 flex items-center gap-3 rounded-md px-2 py-2 text-sm">
            <FileTextIcon className="text-muted-foreground size-5 shrink-0" />
            {/* Sem largura para o nome, o resto da linha desce: o nome nunca fica espremido. */}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" onClick={() => onAbrir(d)} className="min-w-0 flex-1 basis-44 cursor-pointer text-left">
              {/* Quebra em vez de cortar: competência e data ficam no fim do nome e do detalhe. */}
              <span className="block break-words">{d.nome}</span>
              <span className="text-muted-foreground block text-xs break-words">
                {rotuloTipoDoc[d.tipo]}
                {d.competencia ? ` · ${d.competencia}` : ''} · {rotuloOrigem[d.origem]}{d.por && d.por !== rotuloOrigem[d.origem] ? ` · ${d.por}` : ''}{d.quando ? ` · ${d.quando}` : ''}
              </span>
            </button>
            {comCaminho && onPasta && (
              <button type="button" onClick={() => onPasta(d)} className="text-muted-foreground hover:text-foreground hidden max-w-[16rem] shrink-0 cursor-pointer text-left text-xs break-words underline-offset-2 hover:underline md:block">
                {[pastaDoCliente(d.clienteId).split(' - ').pop(), ...d.pasta].join(' / ')}
              </button>
            )}
            {con?.situacao === 'somente_leitura' && (
              <span title={con.nome} className="bg-sunken text-muted-foreground flex max-w-28 min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs sm:max-w-48">
                <CloudIcon className="size-3.5 shrink-0" /> <span className="truncate">{con.nome}</span>
              </span>
            )}
            {d.s09?.semOrigem && <span className="bg-warning/15 hidden shrink-0 rounded-full px-2 py-0.5 text-xs sm:inline">origem a confirmar</span>}
            {d.s09?.conflito && !d.s09.conflito.resolvido && <span className="bg-warning/15 hidden shrink-0 rounded-full px-2 py-0.5 text-xs sm:inline">conflito</span>}
            {d.s09?.indisponivelDesde && (
              <span className="bg-destructive/15 text-foreground flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs">
                <CloudSlashIcon className="size-3.5" /> sem bytes
              </span>
            )}
            {d.s09?.conferencia && <span className="bg-sunken hidden shrink-0 rounded-full px-2 py-0.5 text-xs sm:inline">em conferência</span>}
            {(porHash.get(d.hash) ?? 0) > 1 && <span className="bg-sunken hidden shrink-0 rounded-full px-2 py-0.5 text-xs sm:inline">repetido</span>}
            {d.clienteId && visivelAoCliente(d) && <EyeIcon className="text-success size-4 shrink-0" aria-label="visível ao cliente" />}
            </div>
            <span className="text-muted-foreground hidden w-16 shrink-0 text-right text-xs tabular-nums sm:block">{d.tamanho}</span>
            <BotaoAcoes acoes={acoesDe(d)} rotulo={`Ações de ${d.nome}`} />
          </div>
          </MenuContexto>
        )
      }}
    />
  )
}

const tiposEnvio: TipoDocumento[] = ['guia', 'holerite', 'folha', 'balancete', 'contrato', 'procuracao', 'certidao', 'extrato', 'recibo', 'relatorio', 'outro']

function EnviarArquivo({ destino, onFechar, onEnviar }: { destino: string; onFechar: () => void; onEnviar: (nome: string, tipo: TipoDocumento) => void }) {
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoDocumento>('outro')
  return (
    <GavetaFormulario
      aberta
      onFechar={onFechar}
      titulo="Enviar arquivo"
      descricao={`Para ${destino || 'a pasta do tipo'}. Na raiz do cliente, vai para a pasta do tipo (Configurações › Armazenamento).`}
      acao="Enviar"
      acaoDesabilitada={!nome.trim()}
      onAcao={() => onEnviar(/\.\w{2,4}$/.test(nome.trim()) ? nome.trim() : `${nome.trim()}.pdf`, tipo)}
    >
      <Campo rotulo="Arquivo" ajuda="Na demonstração, digite o nome; em produção, escolha ou arraste o arquivo.">
        {(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} placeholder="Ex.: Alteração contratual 2026.pdf" />}
      </Campo>
      <Campo rotulo="Tipo">{(id) => <CampoEscolha id={id} valor={tipo} onMudar={setTipo} opcoes={tiposEnvio.map((t) => ({ valor: t, rotulo: rotuloTipoDoc[t] }))} />}</Campo>
    </GavetaFormulario>
  )
}

function NovaPasta({ onFechar, onCriar }: { onFechar: () => void; onCriar: (nome: string) => void }) {
  const [nome, setNome] = useState('')
  return (
    <GavetaFormulario
      aberta
      onFechar={onFechar}
      titulo="Nova pasta"
      descricao="A plataforma nunca renomeia pastas existentes; pastas novas que seguem a regra (ano, competência, tipo) entram sozinhas."
      acao="Criar"
      acaoDesabilitada={!nome.trim()}
      onAcao={() => onCriar(nome.trim())}
    >
      <Campo rotulo="Nome">{(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} placeholder="Ex.: Licitação 2027" />}</Campo>
    </GavetaFormulario>
  )
}
