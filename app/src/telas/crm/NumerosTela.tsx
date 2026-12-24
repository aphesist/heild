import { ChatTextIcon, ClockIcon, EnvelopeSimpleIcon, FlowArrowIcon, LightningIcon, PlugsConnectedIcon, PlusIcon, ProhibitIcon, RobotIcon, SealCheckIcon, ShieldCheckIcon, SignatureIcon, SparkleIcon, TagIcon, TimerIcon, WhatsappLogoIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { EstadoVazio, SePode, useConfirmar, usePode } from '@/components/kit'
import { DuasPilhas } from '@/components/kit/duas-pilhas'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { empresaMeta, rotuloSetor } from '@/dados/crm'
import { useMedia } from '@/hooks/useMedia'
import { cn } from '@/lib/utils'
import { registrar } from '@/nucleo/repositorios'
import { MensagensAutomaticas, Sla } from './config/Atendimento'
import { Etiquetas, RespostasRapidas } from './config/Listas'
import { Modelos } from './config/Modelos'
import { AbaFluxo } from './numero-unico/AbaFluxo'
import { AbaHorario } from './numero-unico/AbaHorario'
import { situacaoAceite, useNumeros, type CanalNumero } from './numero-unico/canais'
import { CartaoNumero, setoresDoAtendimento, setoresResumidos } from './numero-unico/CartaoNumero'
import { ConectarNumero, GavetaAceite } from './numero-unico/ConectarNumero'
import { useTemIntegrante } from './numero-unico/useTemIntegrante'
import { AtendimentoAutomatico, Bloqueados, CaixasEmail, NomeQuemAtende, Privacidade, Provedores } from './s05/ConfigS05'
import { agoraCrm } from './numero-unico/relogio'

type Secao = 'fluxo' | 'auto' | 'horario' | 'modelos' | 'automaticas' | 'sla' | 'etiquetas' | 'respostas' | 'quem' | 'emails' | 'provedores' | 'bloqueados' | 'privacidade'

const secoes: [Secao, string, ReactNode][] = [
  // Número único (04, adendo): o que decide como o cliente é atendido vem primeiro.
  ['auto', 'Respostas do integrante', <SparkleIcon key="i" />],
  ['horario', 'Horário', <ClockIcon key="h" />],
  ['fluxo', 'Fluxo do chatbot', <FlowArrowIcon key="f" />],
  ['modelos', 'Modelos', <ChatTextIcon key="m" />],
  ['automaticas', 'Mensagens automáticas', <RobotIcon key="a" />],
  ['sla', 'Prazos de resposta', <TimerIcon key="s" />],
  ['etiquetas', 'Etiquetas', <TagIcon key="e" />],
  ['respostas', 'Respostas rápidas', <LightningIcon key="r" />],
  // S05: o que faltava do 04 e dos itens aprovados (C2-07, C2-08, D-31, D-33).
  ['quem', 'Nome de quem atende', <SignatureIcon key="q" />],
  ['emails', 'Caixas de e-mail', <EnvelopeSimpleIcon key="c" />],
  ['provedores', 'Provedor e saúde', <PlugsConnectedIcon key="p" />],
  ['bloqueados', 'Bloqueados', <ProhibitIcon key="b" />],
  ['privacidade', 'Privacidade', <ShieldCheckIcon key="v" />],
]

const TETO_NUMEROS = 6

/**
 * CRM › Configuração dos números (04, 3.2 e adendo A.1): os números do
 * escritório, compartilhados ou de um setor, com a triagem, a saúde e o aceite
 * do risco de cada um; e os cadastros do atendimento. Só o Administrador muda.
 */
export function NumerosTela() {
  const [numeros, setNumeros] = useNumeros()
  const [secao, setSecao] = useState<Secao>('auto')
  const [conectar, setConectar] = useState<{ religar?: CanalNumero } | null>(null)
  const [aceiteDe, setAceiteDe] = useState<CanalNumero | null>(null)
  const [fluxoDe, setFluxoDe] = useState<string | undefined>()
  const [todos, setTodos] = useState(false)
  const [verificando, setVerificando] = useState<string | null>(null)
  const refSecoes = useRef<HTMLElement>(null)
  const temIntegrante = useTemIntegrante()
  const pode = usePode('canal.configurar')
  const podeAceitar = usePode('whatsapp_web.aceitar_risco')
  const loja = useLoja()
  const largo = useMedia('(min-width: 1024px)')
  const confirmar = useConfirmar()
  const { usuario } = useSessao()
  const mostrados = todos ? numeros : numeros.slice(0, TETO_NUMEROS)
  const compartilhado = numeros.find((n) => n.modo === 'compartilhado')
  const semNumero = setoresDoAtendimento.filter((s) => !numeros.some((n) => n.setores_atendidos.includes(s)))
  const oficial = numeros.some((n) => n.provedor === 'whatsapp_cloud')

  const gravar = (n: CanalNumero, texto = `${usuario.nome} mudou a configuração do número ${n.numero}`) => {
    setNumeros((xs) => (xs.some((x) => x.id === n.id) ? xs.map((x) => (x.id === n.id ? n : x)) : [...xs, n]))
    registrar(texto, 'canal.configurar')
  }
  const desligar = async (n: CanalNumero) => {
    if (!(await confirmar({ titulo: `Desconectar ${n.numero}?`, descricao: 'Nada mais entra nem sai por ele até ligar de novo. As conversas continuam no CRM.', acao: 'Desconectar' }))) return
    gravar({ ...n, estado: 'desconectada', estado_desde: agoraCrm(), estado_detalhe: undefined }, `${usuario.nome} desconectou o número ${n.numero}`)
    loja.toast(`${n.numero} desconectado.`)
  }
  const verificar = (n: CanalNumero) => {
    setVerificando(n.id)
    window.setTimeout(() => {
      setVerificando(null)
      loja.toast(n.estado === 'conectada' ? `${n.numero} está enviando e recebendo.` : `${n.numero} continua fora do ar: reconecte pelo QR.`)
    }, 1200)
  }
  // A aba escolhida vem para dentro da linha, sem mexer na rolagem da página.
  useEffect(() => {
    const aba = refSecoes.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    const linha = aba?.parentElement
    if (aba && linha) linha.scrollTo({ left: aba.offsetLeft - linha.offsetLeft - (linha.clientWidth - aba.offsetWidth) / 2, behavior: 'smooth' })
  }, [secao])
  const abrirFluxo = (n: CanalNumero) => {
    setFluxoDe(n.id)
    setSecao('fluxo')
    window.requestAnimationFrame(() => refSecoes.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }

  const cartao = (n: CanalNumero) => (
    <CartaoNumero
      key={n.id}
      numero={n}
      temIntegrante={temIntegrante}
      podeMudar={pode}
      verificando={verificando === n.id}
      onMudar={gravar}
      onLigar={() => setConectar({ religar: n })}
      onAceitar={() => setConectar({ religar: n })}
      onDesligar={() => void desligar(n)}
      onVerificar={() => verificar(n)}
      onVerAceite={() => setAceiteDe(n)}
      onAbrirFluxo={() => abrirFluxo(n)}
      onPrincipal={() => {
        setNumeros((xs) => xs.map((x) => ({ ...x, principal: x.id === n.id })))
        registrar(`${usuario.nome} tornou ${n.numero} o número principal`, 'canal.configurar')
        loja.toast(`${n.numero} agora recebe os leads e o site.`)
      }}
    />
  )
  const notas = (
    <p className="text-muted-foreground flex flex-col gap-1 pt-1 text-xs">
      {semNumero.length > 0 && (
        <span>
          Sem número: {setoresResumidos(semNumero)}. {compartilhado ? `Inclua no ${compartilhado.numero} ou conecte um para o setor.` : 'Conecte um número para o setor ou um compartilhado.'}
        </span>
      )}
      {compartilhado && <span>{setoresResumidos(compartilhado.setores_atendidos.filter((s) => !numeros.some((n) => n.modo === 'setor' && n.setores_atendidos[0] === s)))}: falam só pelo {compartilhado.numero}. Nele, cada mensagem diz quem escreve, como “{rotuloSetor.dp} · Ana”.</span>}
      {oficial && (
        <span className="flex items-start gap-1.5">
          <SealCheckIcon className="text-success mt-px size-3.5 shrink-0" />
          <span>
            API oficial: empresa verificada na Meta, limite de {empresaMeta.limite}, qualidade {empresaMeta.qualidade}.
          </span>
        </span>
      )}
    </p>
  )
  // O próximo cartão vai para a pilha mais curta; o compartilhado tem a triagem, então pesa mais.
  const pilhas: [CanalNumero[], CanalNumero[]] = [[], []]
  const altura = [0, 0]
  for (const n of mostrados) {
    const k = altura[1] < altura[0] ? 1 : 0
    pilhas[k].push(n)
    altura[k] += n.modo === 'compartilhado' ? 3 : 2
  }
  const notasADireita = altura[1] < altura[0]

  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-5 pt-1">
        <header className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 grow basis-full sm:basis-40">
            <h1 className="text-2xl font-light tracking-tight sm:text-3xl">Configuração dos números</h1>
            <p className="text-muted-foreground text-sm">Um número para o escritório todo, um para cada setor ou os dois juntos.{pode ? '' : ' Só o Administrador muda.'}</p>
          </div>
          <SePode ferramenta="canal.configurar" mostrarMotivo>
            <Button size="sm" className="rounded-full" onClick={() => setConectar({})}>
              <PlusIcon /> Conectar número
            </Button>
          </SePode>
        </header>

        {numeros.length === 0 ? (
          <div className="bg-surface shadow-cartao rounded-cartao">
            <EstadoVazio
              icone={WhatsappLogoIcon}
              titulo="Nenhum número conectado"
              descricao="Conecte o WhatsApp do escritório para as conversas dos clientes entrarem no CRM."
              acao={
                pode ? (
                  <Button size="sm" className="rounded-full" onClick={() => setConectar({})}>
                    <PlusIcon /> Conectar o primeiro
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <section aria-label="Números do escritório" className="flex flex-col gap-3">
            {/* Duas pilhas com a altura do que carregam; as notas fecham a mais curta. */}
            {largo && mostrados.length > 1 ? (
              <DuasPilhas
                esquerda={<>{pilhas[0].map(cartao)}{!notasADireita && notas}</>}
                direita={<>{pilhas[1].map(cartao)}{notasADireita && notas}</>}
              />
            ) : (
              <div className="flex flex-col gap-4">
                {mostrados.map(cartao)}
                {notas}
              </div>
            )}
            {numeros.length > TETO_NUMEROS && (
              <Button size="sm" variant="ghost" className="w-fit rounded-full" onClick={() => setTodos((v) => !v)}>
                {todos ? 'Mostrar menos' : `Ver todos (${numeros.length})`}
              </Button>
            )}
          </section>
        )}

        <section ref={refSecoes} aria-label="Cadastros do atendimento" className="flex scroll-mt-4 flex-col gap-3">
          {/* Treze cadastros numa linha só, que rola; a escolhida fica sempre à vista. */}
          <AreaRolagem eixo="x" className="-mx-3 flex gap-1.5 px-3 py-1 sm:mx-0 sm:px-0" role="tablist" aria-label="Cadastros do atendimento">
            {secoes.map(([id, r, ic]) => (
              <Button key={id} role="tab" aria-selected={secao === id} size="sm" variant="ghost" className={cn('shrink-0 rounded-full', secao === id && 'bg-raised shadow-pilula hover:bg-raised')} onClick={() => setSecao(id)}>
                {ic} {r}
              </Button>
            ))}
          </AreaRolagem>
          <div className="bg-surface shadow-cartao rounded-campo min-w-0 p-4 sm:p-5">
            {secao === 'fluxo' && <AbaFluxo numeroId={fluxoDe} onNumero={setFluxoDe} />}
            {secao === 'modelos' && <Modelos />}
            {secao === 'automaticas' && <MensagensAutomaticas />}
            {secao === 'horario' && <AbaHorario />}
            {secao === 'sla' && <Sla />}
            {secao === 'etiquetas' && <Etiquetas />}
            {secao === 'respostas' && <RespostasRapidas />}
            {secao === 'quem' && <NomeQuemAtende />}
            {secao === 'auto' && <AtendimentoAutomatico />}
            {secao === 'emails' && <CaixasEmail />}
            {secao === 'provedores' && <Provedores />}
            {secao === 'bloqueados' && <Bloqueados />}
            {secao === 'privacidade' && <Privacidade />}
          </div>
        </section>
      </div>

      {conectar && (
        <ConectarNumero
          key={conectar.religar?.id ?? 'novo'}
          inicial={conectar.religar}
          existentes={numeros}
          temIntegrante={temIntegrante}
          podeAceitar={podeAceitar}
          onFechar={() => setConectar(null)}
          onConectar={(n) => {
            const antes = numeros.find((x) => x.id === n.id)
            gravar(n, `${usuario.nome} conectou o número ${n.numero}`)
            // `whatsapp_web.risco_aceito`: a prova do aceite, com versão e impressão digital do texto.
            if (n.aceite && n.aceite.em !== antes?.aceite?.em) registrar(`${n.aceite.por} aceitou o risco do WhatsApp não oficial no ${n.numero}: versão ${n.aceite.versao}, texto ${n.aceite.hash.slice(0, 12)}`, 'whatsapp_web.risco_aceito')
            setConectar(null)
            loja.toast(`${n.numero} ${situacaoAceite(n) === 'dispensado' ? 'conectado pela API oficial' : 'conectado'}.`)
          }}
        />
      )}
      {aceiteDe && <GavetaAceite numero={aceiteDe} onFechar={() => setAceiteDe(null)} />}
    </AreaRolagem>
  )
}
