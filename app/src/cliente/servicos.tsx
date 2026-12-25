import { SemQuebra } from '@/lib/siglas'
import { BookOpenTextIcon, ChartLineUpIcon, CheckCircleIcon, LockSimpleIcon, PaperPlaneTiltIcon, SparkleIcon, WarningIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { fichas } from '@/ambiente/clientes'
import { useConversaDe } from '@/ambiente/fluxos'
import { useLoja, usePersistente } from '@/ambiente/loja'
import { NumeroInteiro } from '@/components/compostos/blocos'
import { Button } from '@/components/ui/button'
import { CampoEscolha, CampoNumero } from '@/components/ui/formulario'
import { dpDe, fiscalDe } from '@/dados/painel'
import { catalogoServicos, certidoesDe, emissorDe, painelSocioDe, rotuloEstadoServico, type EstadoServico, type ServicoExtra } from '@/dados/servicos-extras'
import { cn } from '@/lib/utils'
import { idDoUsuario, primeiroNome, type Ctx } from './contexto'
import { Bloco, Faixa, Folha, Progresso, TituloTela, emDias } from './pecas'
import { useConsultorApp, type MsgConsultor } from './estado'
import { EstadoErro, SeloDemonstracao } from '@/components/kit'
import { P } from '@/dados/arquivos'
import { servicos } from '@/servicos'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { plural } from '@/telas/financeiro/comum'
import { dinheiro, porcento, valorNoTexto, variacao } from '@/lib/numeros'

const brl = (v: number) => dinheiro(v)
const campo = 'bg-raised shadow-contorno h-10 rounded-md px-3 text-sm outline-none'

/** Estado do serviço nesta empresa (ficha do cliente, editável pelo escritório). */
export function useServicos(ctx: Ctx) {
  const loja = useLoja()
  const sv = loja.fichaDe(ctx.clienteId)?.servicos ?? {}
  const estado = (id: string): EstadoServico => sv[id] ?? 'disponivel'
  const podeUsar = (s: ServicoExtra) => s.area === 'todos' || ctx.areas.includes(s.area)
  const visiveis = catalogoServicos.filter((s) => estado(s.id) !== 'oculto')
  const ativos = visiveis.filter((s) => estado(s.id) === 'ativo' && podeUsar(s))
  return { estado, podeUsar, visiveis, ativos }
}

/* ---------- Catálogo (06, 3.10 e 8) ---------- */

export function Servicos({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const conversaDe = useConversaDe()
  const { estado, podeUsar, visiveis } = useServicos(ctx)
  const ehSocio = ctx.areas.includes('societario')
  const pedido = (s: ServicoExtra) => loja.tarefas.find((t) => t.cliente === ctx.clienteNome && t.titulo === `Interesse em ${s.nome}`)
  const interesse = (s: ServicoExtra) => {
    loja.criarTarefa({
      codigo: 'GES-002',
      titulo: `Interesse em ${s.nome}`,
      cliente: ctx.clienteNome,
      setor: 'gestao_atendimento',
      prazo: '24/11',
      status: 'a_fazer',
      origem: 'pedido_cliente',
      responsavel: { tipo: 'pessoa', nome: 'Bruno Costa' },
    })
    const conversa = conversaDe(ctx.clienteNome, 'gestao_atendimento', ctx.contato.nome)
    loja.mensagemCrm(conversa, { tipo: 'mensagem', de: 'cliente', autor: primeiroNome(ctx.contato.nome), canal: 'app', texto: `Tenho interesse em: ${s.nome}.` })
    loja.avisar({
      para: ['u1', 'u4'],
      tipo: 'cliente',
      setor: 'gestao_atendimento',
      titulo: `${ctx.clienteNome} quer ${s.nome}`,
      detalhe: `${ctx.contato.nome} pelo app · ative na ficha do cliente depois de confirmar`,
      destino: { modulo: 'crm', aba: 'conversas', conversa },
    })
    loja.registrar(`${ctx.contato.nome} (cliente, app)`, `Pediu o serviço “${s.nome}” (${ctx.clienteNome})`)
    ctx.avisarApp('Interesse enviado. O escritório responde com a proposta na conversa.')
  }
  const grupos: [string, ServicoExtra[]][] = [
    ['Ativos nesta empresa', visiveis.filter((s) => estado(s.id) === 'ativo')],
    ['Disponíveis', visiveis.filter((s) => estado(s.id) === 'disponivel' && s.grupo === 'principal')],
    ['Mais serviços do escritório', visiveis.filter((s) => estado(s.id) === 'disponivel' && s.grupo === 'ideia')],
  ]
  return (
    <div className="flex flex-col gap-4">
      <TituloTela voltar={() => ctx.ir('mais')}>Serviços</TituloTela>
      <p className="text-muted-foreground text-xs">O escritório liga cada serviço para a sua empresa. Pedir aqui não contrata nada: vem uma proposta na conversa.</p>
      {ehSocio && <PainelPorPedido ctx={ctx} />}
      <button type="button" onClick={() => ctx.ir('passos')} className="bg-surface shadow-cartao flex cursor-pointer items-center gap-3 rounded-lg px-3.5 py-3 text-left text-sm">
        <BookOpenTextIcon className="size-5" /> <span className="flex-1">Passo a passo do escritório</span>
      </button>
      {grupos.map(
        ([titulo, lista]) =>
          lista.length > 0 && (
            <div key={titulo} className="flex flex-col gap-2">
              <p className="text-muted-foreground px-1 text-xs font-medium">{titulo}</p>
              {lista.map((s) => {
                const e = estado(s.id)
                const ped = pedido(s)
                return (
                  <Bloco
                    key={s.id}
                    titulo={s.nome}
                    acao={<span className={cn('rounded-full px-2 py-0.5 text-xs whitespace-nowrap', e === 'ativo' ? 'bg-success/15' : 'bg-sunken')}>{ped && e !== 'ativo' ? 'pedido enviado' : rotuloEstadoServico[e]}</span>}
                  >
                    <p className="text-muted-foreground text-xs">{s.entrega}</p>
                    <p className="text-muted-foreground text-xs">
                      Precisa: {s.exige} · Cobrança: {s.cobranca}
                    </p>
                    {e === 'ativo' &&
                      (podeUsar(s) && s.atalho ? (
                        <Button size="sm" className="w-fit rounded-full" onClick={() => ctx.abrirServico(s.id)}>
                          {s.atalho}
                        </Button>
                      ) : (
                        !podeUsar(s) && (
                          <p className="text-muted-foreground flex items-center gap-1 text-xs">
                            <LockSimpleIcon className="size-3" /> Ativo; o seu papel ({ctx.contato.papel}) não usa este serviço.
                          </p>
                        )
                      ))}
                    {e === 'disponivel' &&
                      !ped &&
                      !ctx.leitura &&
                      (ehSocio || podeUsar(s) ? (
                        <Button size="sm" variant="outline" className="w-fit rounded-full" onClick={() => interesse(s)}>
                          <SparkleIcon /> Tenho interesse
                        </Button>
                      ) : (
                        <p className="text-muted-foreground text-xs">Quem contrata é o sócio.</p>
                      ))}
                  </Bloco>
                )
              })}
            </div>
          ),
      )}
    </div>
  )
}

/* ---------- Telas dos serviços ativos ---------- */

export function TelaServico({ ctx, id }: { ctx: Ctx; id: string }) {
  const s = catalogoServicos.find((x) => x.id === id)!
  const voltar = () => ctx.ir('servicos')
  const corpo = {
    nfse: <Emissor ctx={ctx} />,
    consultor: <Consultor ctx={ctx} />,
    certidoes: <Certidoes ctx={ctx} />,
    painel_socio: <PainelSocio ctx={ctx} />,
    simulador_dp: <SimuladorFolha ctx={ctx} />,
    irpf: <Irpf ctx={ctx} />,
    recalculo: <Recalculo ctx={ctx} />,
    agenda_tributaria: <AgendaTributaria ctx={ctx} />,
    licitacao: <Licitacao ctx={ctx} />,
    certificado_a1: <CompraCertificado ctx={ctx} />,
    reforma: <Reforma ctx={ctx} />,
    conciliacao: <Conciliacao ctx={ctx} />,
    cobranca_clientes: <CobrancaClientes ctx={ctx} />,
    relatorio_anual: <RelatorioAnual ctx={ctx} />,
    conta_digital: <ContaDigital ctx={ctx} />,
  }[id]
  return (
    <div className="flex min-h-full flex-col gap-3">
      <TituloTela voltar={voltar}>{s.nome}</TituloTela>
      {corpo}
    </div>
  )
}

function useRegistro(ctx: Ctx) {
  const loja = useLoja()
  return (texto: string) => loja.registrar(`${ctx.contato.nome} (cliente, app)`, `${texto} (${ctx.clienteNome})`)
}

function Emissor({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const registrar = useRegistro(ctx)
  const cad = emissorDe(ctx.clienteId)
  const notas = loja.notasDe(ctx.clienteId)
  const [tomador, setTomador] = useState(cad.tomadores[0].nome)
  const [servico, setServico] = useState(cad.servicos[0].id)
  const [valor, setValor] = useState<number | null>(null)
  const [descricao, setDescricao] = useState('')
  const [conferir, setConferir] = useState(false)
  const [substitui, setSubstitui] = useState<number | null>(null)
  const [cancelar, setCancelar] = useState<number | null>(null)
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [ultima, setUltima] = useState<{ numero: number; chave: string; fonte: string } | null>(null)
  const sv = cad.servicos.find((x) => x.id === servico)!
  const v = valor ?? 0
  const cert = fichas[ctx.clienteId] ? 'certificado A1 no cofre' : 'certificado'
  const resp = idDoUsuario(fichas[ctx.clienteId]?.responsaveis.notas) ?? 'u7'
  const emitir = () => {
    setEnviando(true)
    setErro(null)
    const cnpj = loja.clientes.find((c) => c.id === ctx.clienteId)?.documento ?? ''
    servicos.nfse
      .emitir({ prestador_cnpj: cnpj, tomador, servico: sv.descricao, codigo: sv.codigo, valor: v, aliquota_iss: sv.iss })
      .then((r) => {
        const numero = (notas[0]?.numero ?? 0) + 1
        loja.emitirNota({ numero, tomador, servico: sv.descricao, valor: v, data: '18/11', situacao: 'emitida', clienteId: ctx.clienteId })
        if (substitui) {
          loja.cancelarNota(ctx.clienteId, substitui)
          registrar(`Substituiu a NFS-e ${substitui} pela ${numero}`)
        }
        loja.mensagemTime('i-notas', {
          autor: { tipo: 'integrante', setor: 'notas' },
          texto: `${ctx.contato.nome} emitiu pelo app a NFS-e ${numero} da ${ctx.clienteNome}: ${brl(v)} para ${tomador} (${sv.codigo}, ISS ${porcento(sv.iss)})${substitui ? `, substituindo a ${substitui}` : ''}. Já entrou na apuração de 11/2026.`,
        })
        loja.avisar({ para: [resp], tipo: 'cliente', setor: 'notas', titulo: `NFS-e ${numero} emitida pelo app`, detalhe: `${ctx.clienteNome} · ${brl(v)} · ${tomador}`, destino: { modulo: 'inicio', aba: 'time', integrante: 'i-notas' } })
        registrar(`Emitiu a NFS-e ${numero} de ${brl(v)} para ${tomador}`)
        ctx.avisarApp(`NFS-e ${numero} autorizada. PDF e XML enviados ao tomador.`)
        setUltima({ numero, chave: r.dados.chave, fonte: r.fonte })
        setConferir(false)
        setSubstitui(null)
        setValor(null)
        setDescricao('')
      })
      .catch((e: Error) => setErro(e.message))
      .finally(() => setEnviando(false))
  }
  const confirmarCancelamento = (numero: number) => {
    setEnviando(true)
    setErro(null)
    servicos.nfse
      .cancelar(String(numero), motivo.trim())
      .then(() => {
        loja.cancelarNota(ctx.clienteId, numero)
        loja.avisar({ para: [resp], tipo: 'cliente', setor: 'notas', titulo: `NFS-e ${numero} cancelada pelo app`, detalhe: `${ctx.clienteNome} · motivo: ${motivo.trim()}`, destino: { modulo: 'inicio', aba: 'time', integrante: 'i-notas' } })
        registrar(`Cancelou a NFS-e ${numero} (${motivo.trim()})`)
        ctx.avisarApp(`NFS-e ${numero} cancelada. A apuração já foi refeita.`)
        setCancelar(null)
        setMotivo('')
      })
      .catch((e: Error) => setErro(e.message))
      .finally(() => setEnviando(false))
  }
  return (
    <>
      <Bloco titulo={substitui ? `Substituir a NFS-e ${substitui}` : 'Nova nota'} acao={substitui ? <button type="button" className="text-muted-foreground cursor-pointer text-xs" onClick={() => setSubstitui(null)}>desistir</button> : undefined}>
        <CampoEscolha rotulo="Tomador" valor={tomador} onMudar={setTomador} opcoes={cad.tomadores.map((t) => ({ valor: t.nome, rotulo: t.nome }))} />
        <CampoEscolha rotulo="Serviço" valor={servico} onMudar={setServico} opcoes={cad.servicos.map((x) => ({ valor: x.id, rotulo: x.descricao }))} />
        <CampoNumero opcional tipo="dinheiro" aria-label="Valor" valor={valor} onMudar={(n) => (setValor(n), setConferir(false))} placeholder="Valor (R$)" />
        <input aria-label="Descrição" value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Descrição na nota (opcional)" className={campo} />
        <p className="text-muted-foreground flex items-start gap-1 text-xs">
          <LockSimpleIcon className="mt-0.5 size-3 shrink-0" /> Travado pelo escritório: {sv.codigo}, ISS {porcento(sv.iss)}{v ? ` (${brl((v * sv.iss) / 100)})` : ''}, retenções e IBS/CBS pela regra do cadastro. Emite com o {cert}.
        </p>
        {erro && <EstadoErro titulo="O emissor não respondeu" descricao={erro} onTentar={() => setErro(null)} />}
        {!conferir ? (
          <Button className="rounded-full" disabled={!v || ctx.leitura !== null} onClick={() => setConferir(true)}>
            Conferir e emitir
          </Button>
        ) : (
          <div className="bg-sunken/60 flex flex-col gap-2 rounded-lg p-3 text-sm">
            <p>
              {brl(v)} para {tomador}, {sv.descricao.toLowerCase()}. {substitui ? <SemQuebra>{`A NFS-e ${substitui} será cancelada e substituída por esta.`}</SemQuebra> : 'Depois de emitida, só cancela ou substitui.'}
            </p>
            <div className="flex gap-2">
              <Button size="sm" className="rounded-full" disabled={enviando} onClick={emitir}>
                {enviando ? 'Transmitindo ao emissor…' : 'Emitir agora'}
              </Button>
              <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setConferir(false)}>
                Corrigir
              </Button>
            </div>
          </div>
        )}
        {ultima && (
          <p className="flex flex-wrap items-center gap-2 text-xs">
            <CheckCircleIcon className="text-success size-4" weight="fill" /> <SemQuebra>NFS-e {ultima.numero} autorizada · chave {ultima.chave.slice(0, 12)}…</SemQuebra> <SeloDemonstracao fonte={ultima.fonte} />
          </p>
        )}
      </Bloco>
      <Bloco titulo="Notas de novembro">
        {notas.length === 0 && <p className="text-muted-foreground text-sm">Nenhuma nota ainda.</p>}
        {notas.map((n) => (
          <div key={n.numero} className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1">
                <span className={cn('block', n.situacao === 'cancelada' && 'line-through text-muted-foreground grayscale')}>
                  <SemQuebra>NFS-e</SemQuebra> {n.numero} · {brl(n.valor)}
                </span>
                <span className="text-muted-foreground block text-xs">
                  {n.tomador} · {n.data} · {n.situacao}
                </span>
              </span>
              {n.situacao === 'emitida' && cancelar !== n.numero && !ctx.leitura && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="rounded-full"
                    onClick={() => {
                      setSubstitui(n.numero)
                      setTomador(cad.tomadores.find((t) => t.nome === n.tomador)?.nome ?? cad.tomadores[0].nome)
                      setValor(n.valor)
                      setConferir(false)
                    }}
                  >
                    Substituir
                  </Button>
                  <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setCancelar(n.numero)}>
                    Cancelar
                  </Button>
                </>
              )}
            </div>
            {cancelar === n.numero && (
              <div className="bg-sunken/60 flex flex-col gap-2 rounded-md p-2.5">
                <input aria-label="Motivo do cancelamento" value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (vai para a prefeitura)" className={campo} />
                <div className="flex gap-2">
                  <Button size="sm" className="rounded-full" disabled={motivo.trim().length < 5 || enviando} onClick={() => confirmarCancelamento(n.numero)}>
                    {enviando ? 'Cancelando…' : 'Confirmar cancelamento'}
                  </Button>
                  <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setCancelar(null)}>
                    Voltar
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
        <p className="text-muted-foreground text-xs">Total emitido: {brl(notas.filter((n) => n.situacao === 'emitida').reduce((a, n) => a + n.valor, 0))}</p>
      </Bloco>
    </>
  )
}

/** Resposta factual do Consultor da empresa (06, 9): direto com a origem; opinião vira CON-001 ao contador. */
type RespostaConsultor = { texto: string; fonte?: string; cartao?: MsgConsultor['cartao']; opiniao?: boolean }

function responderConsultor(p: string, ctx: Ctx, estadoServico: (id: string) => string): RespostaConsultor {
  const q = p.toLowerCase()
  const fis = fiscalDe(ctx.clienteId)
  const ps = painelSocioDe[ctx.clienteId]
  const aberta = fis.guias.find((g) => !g.paga && g.valor !== '—')
  if (/regime|pagar menos|demitir|devo|vale a pena|planejamento|compensa/.test(q)) return { texto: '', opiniao: true }
  if (/como est[aá] minha empresa|como vai a empresa|resumo da empresa/.test(q)) {
    if (!ps) return { texto: 'Ainda não tenho números fechados desta empresa para montar o resumo.' }
    return {
      texto: 'Montei o resumo da empresa com os números de outubro. Cada caixa diz o período e de onde veio; o link vale 7 dias.',
      fonte: 'notas (XML), guias e folha de 10/2026',
      cartao: { titulo: 'Como está a empresa · 10/2026', linhas: [['Faturamento', `${brl(ps.faturamento)} (notas, 10/2026)`], ['Impostos', `${brl(ps.impostos)} (guias, 10/2026)`], ['Folha', `${brl(ps.folha)} (DP, 10/2026)`], ['Resultado', `${brl(ps.resultado)} (antes do pró-labore)`]] },
    }
  }
  if (!ctx.areas.includes('guias') && /guia|das|imposto|fgts|fatur/.test(q)) return { texto: 'Isso fica fora do que o seu papel vê no app. Quem cuida das guias e dos números da empresa é o sócio ou o financeiro.' }
  if (/fgts/.test(q)) {
    const g = fis.guias.find((x) => /FGTS/.test(x.tributo))
    return g ? { texto: `O FGTS Digital de ${g.competencia} é ${g.valor} e vence em ${g.vencimento}.${g.paga ? ' Já consta pago.' : ''}`, fonte: 'da guia emitida pelo escritório em 03/11', cartao: { titulo: `FGTS ${g.competencia}`, linhas: [['Valor', g.valor], ['Vencimento', g.vencimento], ['Situação', g.paga ? 'paga' : 'a pagar']] } } : { texto: 'Não há guia de FGTS em aberto para a empresa neste mês.', fonte: 'do calendário da empresa' }
  }
  if (/guia|das|imposto|pagar/.test(q))
    return aberta
      ? { texto: `O ${aberta.tributo} de ${aberta.competencia} é ${aberta.valor}, vence em ${aberta.vencimento}. ${aberta.enviada ? 'Já está em Documentos.' : 'Está em preparo no escritório; aviso quando sair.'}`, fonte: 'da guia emitida em 02/11', cartao: { titulo: `${aberta.tributo} ${aberta.competencia}`, linhas: [['Valor', aberta.valor], ['Vencimento', aberta.vencimento], ['Situação', aberta.enviada ? 'em Documentos' : 'em preparo']] } }
      : { texto: 'Nenhuma guia em aberto agora.', fonte: 'da central de guias' }
  if (/fatur|vend|receita/.test(q)) {
    if (!ps || (estadoServico('painel_socio') !== 'ativo' && !ctx.areas.includes('financeiro'))) return { texto: 'Esse número fica no Painel do sócio, que não está ligado para a sua empresa. Posso pedir ao escritório.' }
    return { texto: `Em 10/2026 a empresa faturou ${brl(ps.faturamento)}, ${ps.faturamento >= ps.anterior ? 'acima' : 'abaixo'} de setembro (${brl(ps.anterior)}).`, fonte: 'das notas emitidas (XML)' }
  }
  if (/dctf|o que é|o que e/.test(q)) return { texto: 'A DCTFWeb é a declaração mensal que informa à Receita as contribuições sobre a folha (INSS). O escritório entrega até o dia 15; dela sai a guia DARF que você paga.', fonte: 'explicação geral (sem citar norma)' }
  if (/balancete|banco|contrato social/.test(q)) return { texto: 'O balancete de setembro, assinado pelo contador, está em Documentos › Relatórios. Se o banco pedir outro documento, abra um pedido de "Documento vigente".', fonte: 'do arquivo da empresa' }
  return { texto: 'Não achei isso nos dados da empresa. Quer que eu passe para o escritório? Toque em "Pedidos" ou escreva na Conversa.' }
}

function Consultor({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const { estado } = useServicos(ctx)
  const [dados, setDados] = useConsultorApp(ctx.clienteId)
  const [texto, setTexto] = useState('')
  const [pensando, setPensando] = useState(false)
  const [escrevendo, setEscrevendo] = useState<{ id: string; ate: number } | null>(null)
  const fim = useRef<HTMLDivElement>(null)
  const nome = 'Consultor'
  const intro: MsgConsultor = {
    id: 'intro',
    de: 'consultor',
    texto: `Oi, ${primeiroNome(ctx.contato.nome)}. Sou o ${nome}, assistente da ${ctx.clienteNome} aqui no app: respondo sobre guias, prazos, documentos e números da empresa. Opinião (regime, demissão, planejamento) eu passo para o contador.`,
  }
  const msgs = [intro, ...dados.msgs]
  const esgotou = dados.usadas >= dados.franquia
  const sugestoes = ['Minha guia de outubro saiu?', 'Quando vence o FGTS?', 'Quanto faturei este mês?', 'Como está minha empresa?', 'O que é DCTFWeb?', 'Posso pagar menos imposto mudando de regime?']
  useEffect(() => {
    fim.current?.scrollIntoView({ block: 'end' })
  }, [msgs.length, pensando, escrevendo?.ate])
  useEffect(() => {
    if (!escrevendo) return
    const alvo = dados.msgs.find((m) => m.id === escrevendo.id)
    if (!alvo || escrevendo.ate >= alvo.texto.length) return setEscrevendo(null)
    const t = setTimeout(() => setEscrevendo((e) => (e ? { ...e, ate: e.ate + 6 } : e)), 18)
    return () => clearTimeout(t)
  }, [escrevendo, dados.msgs])
  const enviar = (p: string) => {
    if (!p.trim() || pensando || esgotou) return
    const minha: MsgConsultor = { id: `m${Date.now()}`, de: 'eu', texto: p }
    setDados((d) => ({ ...d, msgs: [...d.msgs, minha] }))
    setTexto('')
    setPensando(true)
    loja.registrar(`${ctx.contato.nome} (cliente, app)`, `Perguntou ao Consultor: “${p}” (${ctx.clienteNome})`)
    setTimeout(() => {
      const r = responderConsultor(p, ctx, estado)
      let resposta: MsgConsultor
      if (r.opiniao) {
        // Factual direto, opinião ao contador (Decisão 15): vira CON-001 com a pergunta.
        const resp = fichas[ctx.clienteId]?.responsaveis.consultor ?? 'Fernanda Lima'
        const id = loja.criarTarefa({ codigo: 'CON-001', titulo: `Pergunta pelo Consultor: ${p}`, cliente: ctx.clienteNome, setor: 'consultor', prazo: '23/11', status: 'a_fazer', origem: 'pedido_cliente', responsavel: { tipo: 'pessoa', nome: resp } })
        loja.avisar({ para: [idDoUsuario(resp) ?? 'u1'], tipo: 'cliente', setor: 'consultor', titulo: `${ctx.contato.nome} perguntou ao Consultor: precisa do contador`, detalhe: `${ctx.clienteNome} · “${p}”`, destino: { modulo: 'painel', tarefa: id } })
        resposta = { id: `r${Date.now()}`, de: 'consultor', texto: `Isso é planejamento, então não opino. Passei a pergunta para ${resp}, que cuida da consultoria da empresa; a resposta chega em Pedidos e na conversa.`, tarefa: id, demonstracao: true }
      } else resposta = { id: `r${Date.now()}`, de: 'consultor', texto: r.texto, fonte: r.fonte, cartao: r.cartao, demonstracao: true }
      setDados((d) => ({ ...d, usadas: d.usadas + 1, msgs: [...d.msgs, resposta] }))
      setPensando(false)
      setEscrevendo({ id: resposta.id, ate: 0 })
    }, 900)
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground flex-1 text-xs">
          Perguntas do mês: {dados.usadas} de {dados.franquia} (franquia da empresa)
        </span>
        <SeloDemonstracao fonte="Consultor da empresa (IA)" />
      </div>
      <Progresso valor={dados.usadas} total={dados.franquia} rotulo="Franquia de perguntas do Consultor" />
      <div className="flex flex-1 flex-col gap-2">
        {msgs.map((m) => {
          const parcial = escrevendo?.id === m.id ? m.texto.slice(0, escrevendo.ate) : m.texto
          return (
            <div key={m.id} className={cn('max-w-[88%] rounded-lg px-3.5 py-2.5 text-sm', m.de === 'eu' ? 'bg-foreground text-background self-end' : 'bg-surface shadow-cartao self-start')}>
              {m.de === 'consultor' && <span className="text-muted-foreground block text-xs">{nome} (assistente)</span>}
              {parcial}
              {escrevendo?.id !== m.id && m.cartao && (
                <span className="bg-sunken mt-2 flex flex-col gap-0.5 rounded-md px-2.5 py-2 text-xs">
                  <span className="font-medium"><SemQuebra>{m.cartao.titulo}</SemQuebra></span>
                  {m.cartao.linhas.map(([r, v], i) => (
                    <span key={`${i}-${r}`} className="flex gap-2">
                      <span className="text-muted-foreground min-w-0 flex-1">{r}</span>
                      <span className="tabular-nums">{v}</span>
                    </span>
                  ))}
                </span>
              )}
              {escrevendo?.id !== m.id && m.fonte && <span className="text-muted-foreground mt-1 block text-xs">Fonte: {m.fonte}</span>}
              {escrevendo?.id !== m.id && m.tarefa && (
                <button type="button" className="mt-1 block cursor-pointer text-xs underline underline-offset-2" onClick={() => ctx.ir('pedidos', m.tarefa)}>
                  Acompanhar em Pedidos
                </button>
              )}
            </div>
          )
        })}
        {pensando && <div className="bg-surface shadow-cartao text-muted-foreground self-start rounded-lg px-3.5 py-2.5 text-sm">Procurando nos dados da empresa…</div>}
        <div ref={fim} />
      </div>
      {esgotou ? (
        <Faixa tom="atencao" icone={<WarningIcon weight="fill" />}>
          Limite do mês atingido. Até 01/12, as perguntas seguem pela conversa com o escritório.
        </Faixa>
      ) : (
        <>
          <AreaRolagem eixo="x" className="sem-barra -mx-4 flex snap-x scroll-px-4 gap-1.5 px-4 pb-1 [&>*]:snap-start">
            {sugestoes.map((x) => (
              <button key={x} type="button" onClick={() => enviar(x)} className="bg-sunken shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-xs whitespace-nowrap">
                {x}
              </button>
            ))}
          </AreaRolagem>
          <div className="bg-surface shadow-cartao sticky bottom-0 flex items-center gap-2 rounded-full py-1 pr-1 pl-4">
            <input aria-label="Pergunta ao Consultor" value={texto} onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && enviar(texto)} placeholder="Pergunte sobre a sua empresa" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            <Button size="icon-sm" className="rounded-full" aria-label="Perguntar" onClick={() => enviar(texto)} disabled={!texto.trim() || pensando}>
              <PaperPlaneTiltIcon />
            </Button>
          </div>
        </>
      )}
    </>
  )
}

const tipoCertidao = (nome: string): 'federal' | 'fgts' | 'trabalhista' | 'estadual' | 'municipal' => (/fgts|crf/i.test(nome) ? 'fgts' : /trabalh|cndt/i.test(nome) ? 'trabalhista' : /estad|sefaz/i.test(nome) ? 'estadual' : /munic|prefeit/i.test(nome) ? 'municipal' : 'federal')

function Certidoes({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const registrar = useRegistro(ctx)
  const [emitidas, setEmitidas] = usePersistente<Record<string, { situacao: string; numero: string; valida: string; fonte: string }>>(`s10:certidoes:${ctx.clienteId}`, {})
  const [emitindo, setEmitindo] = useState<string | null>(null)
  const [erro, setErro] = useState<{ id: string; msg: string } | null>(null)
  const lista = certidoesDe(ctx.clienteId)
  const emitir = (c: (typeof lista)[number]) => {
    setEmitindo(c.id)
    setErro(null)
    servicos.certidoes
      .emitir(tipoCertidao(c.nome), loja.clientes.find((x) => x.id === ctx.clienteId)?.documento ?? '')
      .then((r) => {
        setEmitidas((x) => ({ ...x, [c.id]: { situacao: r.dados.situacao, numero: r.dados.numero, valida: r.dados.valida_ate, fonte: r.fonte } }))
        loja.adicionarDocumento({ nome: `${c.nome} ${r.dados.numero.slice(-6)}.pdf`, clienteId: ctx.clienteId, pasta: P.procuracoes, tipo: 'certidao', origem: 'captura_governo', conector: 'a1', tamanho: '84 KB', quando: '18/11/2026', por: 'Fiscal (integrante)', dados: { situacao: r.dados.situacao.replace(/_/g, ' '), valida_ate: r.dados.valida_ate }, forcarVisivel: true })
        registrar(`Emitiu ${c.nome} (${r.dados.situacao.replace(/_/g, ' ')})`)
        if (r.dados.situacao !== 'negativa') {
          loja.avisar({ para: [idDoUsuario(fichas[ctx.clienteId]?.responsaveis.fiscal) ?? 'u1'], tipo: 'cliente', setor: 'fiscal', titulo: `${c.nome} saiu ${r.dados.situacao.replace(/_/g, ' ')}`, detalhe: `${ctx.clienteNome} · emitida pelo app; explique ao cliente o que falta`, destino: { modulo: 'painel', aba: 'fiscal', cliente: ctx.clienteId } })
          ctx.avisarApp(`${c.nome} saiu ${r.dados.situacao.replace(/_/g, ' ')}. O Fiscal foi avisado e explica.`)
        } else ctx.avisarApp(`${c.nome} emitida e salva em Documentos.`)
      })
      .catch((e: Error) => setErro({ id: c.id, msg: e.message }))
      .finally(() => setEmitindo(null))
  }
  return (
    <>
      <Bloco titulo="Certidões da empresa">
        {lista.map((c) => {
          const nova = emitidas[c.id]
          const dias = nova ? 180 : c.dias
          return (
            <div key={c.id} className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-sm">
                {dias < 0 ? <WarningIcon className="text-destructive size-4 shrink-0" weight="fill" /> : dias < 15 ? <WarningIcon className="text-warning size-4 shrink-0" /> : <CheckCircleIcon className="text-success size-4 shrink-0" weight="fill" />}
                <span className="min-w-0 flex-1">
                  <span className="block">{c.nome}</span>
                  <span className="text-muted-foreground block text-xs">{nova ? `${nova.situacao.replace(/_/g, ' ')} · nº ${nova.numero} · vale até ${nova.valida}` : dias < 0 ? `vencida há ${emDias(-dias)}` : `vale por mais ${emDias(dias)}`}</span>
                </span>
                <Button size="sm" variant={dias < 15 ? 'default' : 'ghost'} className="rounded-full" disabled={emitindo === c.id || ctx.leitura !== null} onClick={() => emitir(c)}>
                  {emitindo === c.id ? 'Emitindo…' : nova ? 'Emitir de novo' : 'Emitir'}
                </Button>
              </div>
              {nova && <SeloDemonstracao fonte={nova.fonte} className="ml-6" />}
              {erro?.id === c.id && <EstadoErro titulo="O órgão não respondeu" descricao={erro.msg} onTentar={() => emitir(c)} />}
            </div>
          )
        })}
      </Bloco>
      <p className="text-muted-foreground text-xs">Se uma certidão sair positiva, o Fiscal do escritório é avisado e explica o que falta.</p>
    </>
  )
}

function PainelSocio({ ctx }: { ctx: Ctx }) {
  const p = painelSocioDe[ctx.clienteId]
  if (!p) return <p className="text-muted-foreground text-sm">Ainda sem números para esta empresa.</p>
  const varia = ((p.faturamento - p.anterior) / p.anterior) * 100
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ['Faturamento 10/2026', brl(p.faturamento), `${variacao(varia, 1, 1)} sobre setembro`],
            ['Impostos do mês', brl(p.impostos), `${porcento((p.impostos / p.faturamento) * 100, 1, 1)} do faturamento`],
            ['Folha', brl(p.folha), 'salários e encargos'],
            ['Resultado', brl(p.resultado), 'antes do pró-labore'],
          ] as const
        ).map(([r, v, d]) => (
          <div key={r} className="bg-surface shadow-cartao flex flex-col rounded-lg p-3">
            <span className="text-muted-foreground text-xs">{r}</span>
            <NumeroInteiro valor={v} className="text-lg" />
            <span className="text-muted-foreground text-xs">{d}</span>
          </div>
        ))}
      </div>
      {p.limite && (
        <Bloco titulo="Limite do Simples (12 meses)">
          <div className="bg-sunken h-2 overflow-hidden rounded-full">
            <div className={cn('h-full rounded-full', p.limite.usado / p.limite.teto > 0.8 ? 'bg-destructive' : 'bg-foreground')} style={{ width: `${(p.limite.usado / p.limite.teto) * 100}%` }} />
          </div>
          <p className="text-muted-foreground text-xs">
            {brl(p.limite.usado)} de {brl(p.limite.teto)} (sublimite estadual). {p.limite.usado / p.limite.teto > 0.6 ? 'O Fiscal acompanha e avisa antes de passar.' : 'Folga confortável.'}
          </p>
        </Bloco>
      )}
      <p className="text-muted-foreground text-xs">Mesmos números do escritório: notas (XML), guias e folha de outubro.</p>
    </>
  )
}

function SimuladorFolha({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const conversaDe = useConversaDe()
  const [salario, setSalario] = useState<number | null>(2500)
  const [tipo, setTipo] = useState<'contratar' | 'aumentar' | 'desligar'>('contratar')
  const s = salario ?? 0
  const simples = ['c2', 'c3', 'c7'].includes(ctx.clienteId)
  const encargos = simples ? 0.08 : 0.358
  const provisoes = 0.0833 + 0.1111
  const mensal = s * (1 + encargos + provisoes * (1 + encargos))
  const rescisao = s * 1.4 + s * 0.4
  const quadro = dpDe(ctx.clienteId).quadro.ativos
  return (
    <>
      <div className="bg-sunken grid grid-cols-3 gap-1 rounded-full p-1 text-xs">
        {(['contratar', 'aumentar', 'desligar'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={tipo === t} onClick={() => setTipo(t)} className={cn('cursor-pointer rounded-full py-1.5', tipo === t && 'bg-raised shadow-pilula font-medium')}>
            {t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>
      <Bloco titulo={tipo === 'aumentar' ? 'Aumento mensal' : 'Salário'}>
        <CampoNumero tipo="dinheiro" aria-label="Salário" valor={salario} onMudar={setSalario} />
        {tipo !== 'desligar' ? (
          <p className="text-sm">
            Custo para a empresa: <strong className="font-medium">{brl(mensal)}/mês</strong> ({brl(mensal * 12)} no ano), com {simples ? 'FGTS (Simples: INSS patronal no DAS)' : 'INSS patronal, RAT, terceiros e FGTS'}, 13º e férias.
          </p>
        ) : (
          <p className="text-sm">
            Rescisão sem justa causa, estimada: <strong className="font-medium">{brl(rescisao)}</strong> (aviso, férias, 13º proporcionais e multa de 40% do FGTS).
          </p>
        )}
        <p className="text-muted-foreground text-xs">Estimativa com a folha de {plural(quadro, 'empregado', 'empregados')}. O valor exato sai do DP.</p>
        <Button
          size="sm"
          variant="outline"
          className="w-fit rounded-full"
          disabled={!s}
          onClick={() => {
            const conversa = conversaDe(ctx.clienteNome, 'dp', ctx.contato.nome)
            loja.mensagemCrm(conversa, {
              tipo: 'mensagem',
              de: 'cliente',
              autor: primeiroNome(ctx.contato.nome),
              canal: 'app',
              texto: `Simulei ${tipo} com ${brl(s)}: deu ${tipo === 'desligar' ? brl(rescisao) : `${brl(mensal)}/mês`}. Podem confirmar?`,
            })
            ctx.avisarApp('Simulação enviada ao DP. A resposta chega na conversa.')
          }}
        >
          Mandar ao DP para confirmar
        </Button>
      </Bloco>
    </>
  )
}

function Irpf({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  const itens = ['Informe de rendimentos dos bancos', 'Informe da previdência privada', 'Recibos médicos e odontológicos', 'Escritura ou contrato do imóvel novo', 'Informe de pró-labore e lucros (o escritório já tem)']
  const [feitos, setFeitos] = useState<string[]>([itens[4]])
  return (
    <>
      <Bloco titulo="IRPF 2027 · checklist">
        {itens.map((i, k) => (
          <label key={`${k}-${i}`} className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" checked={feitos.includes(i)} onChange={(e) => setFeitos((x) => (e.target.checked ? [...x, i] : x.filter((y) => y !== i)))} className="accent-foreground size-4" />
            <span className={cn(feitos.includes(i) && 'text-muted-foreground line-through')}>{i}</span>
          </label>
        ))}
        <p className="text-muted-foreground text-xs">A lista muda com o que você responde: comprou imóvel em 2026, então entra a escritura.</p>
        <Button
          size="sm"
          className="w-fit rounded-full"
          disabled={feitos.length < 3}
          onClick={() => {
            registrar(`Enviou ${plural(feitos.length, 'documento', 'documentos')} do IRPF`)
            ctx.avisarApp('Documentos do IRPF enviados. A declaração fica pronta em março.')
          }}
        >
          Enviar o que tenho
        </Button>
      </Bloco>
    </>
  )
}

function Recalculo({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const fis = fiscalDe(ctx.clienteId)
  const [feitas, setFeitas] = usePersistente<Record<string, string>>(`app.feitas.${ctx.clienteId}`, {})
  const guias = fis.guias.filter((g) => g.valor !== '—')
  return (
    <Bloco titulo="Escolha a guia">
      {guias.length === 0 && <p className="text-muted-foreground text-sm">Nenhuma guia para recalcular.</p>}
      {guias.map((g) => {
        const base = valorNoTexto(g.valor)
        return (
          <div key={g.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block">
                {g.tributo} {g.competencia}
              </span>
              <span className="text-muted-foreground block text-xs">{feitas[g.id] ?? `${g.valor} · vence ${g.vencimento}${g.paga ? ' · paga' : ''}`}</span>
            </span>
            {!g.paga && !feitas[g.id] && base !== null && (
              <Button
                size="sm"
                variant="outline"
                className="rounded-full"
                onClick={() => {
                  const nova = brl(base * 1.0233)
                  setFeitas((x) => ({ ...x, [g.id]: `nova guia: ${nova} · pagar até 30/11` }))
                  loja.registrar(`${ctx.contato.nome} (cliente, app)`, `Recalculou ${g.tributo} ${g.competencia} para 30/11 (${ctx.clienteNome})`)
                  ctx.avisarApp('Guia recalculada para 30/11 e salva em Documentos.')
                }}
              >
                Recalcular p/ 30/11
              </Button>
            )}
          </div>
        )
      })}
    </Bloco>
  )
}

function AgendaTributaria({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  const [ligada, setLigada] = useState(false)
  const fis = fiscalDe(ctx.clienteId)
  return (
    <>
      <Bloco titulo="Próximos vencimentos">
        {fis.guias
          .filter((g) => !g.paga)
          .map((g) => (
            <p key={g.id} className="text-sm">
              {g.vencimento} · {g.tributo} {g.competencia} <span className="text-muted-foreground text-xs">· {g.valor}</span>
            </p>
          ))}
        <p className="text-sm">
          25/11 · Variáveis da folha <span className="text-muted-foreground text-xs">· enviar ao DP</span>
        </p>
      </Bloco>
      <Button
        className="rounded-full"
        variant={ligada ? 'outline' : 'default'}
        onClick={() => {
          setLigada(!ligada)
          registrar(ligada ? 'Tirou a agenda tributária do calendário' : 'Assinou a agenda tributária no calendário do celular')
          ctx.avisarApp(ligada ? 'Agenda removida do calendário.' : 'Agenda adicionada. Vencimentos novos entram sozinhos.')
        }}
      >
        {ligada ? 'Tirar do calendário' : 'Adicionar ao calendário do celular'}
      </Button>
    </>
  )
}

function Licitacao({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  const certs = certidoesDe(ctx.clienteId)
  const vencidas = certs.filter((c) => c.dias < 15)
  return (
    <Bloco titulo="Pacote para licitação">
      {['Contrato social consolidado', 'Balanço 2025 e índices (liquidez, endividamento)', 'Cartão CNPJ', ...certs.map((c) => c.nome)].map((i, k) => (
        <p key={`${k}-${i}`} className="flex items-center gap-2 text-sm">
          {vencidas.some((v) => v.nome === i) ? <WarningIcon className="text-warning size-4" /> : <CheckCircleIcon className="text-success size-4" weight="fill" />} {i}
        </p>
      ))}
      {vencidas.length > 0 && <p className="text-muted-foreground text-xs">Renovamos {vencidas.map((v) => v.nome).join(' e ')} antes de montar o pacote.</p>}
      <Button
        size="sm"
        className="w-fit rounded-full"
        onClick={() => {
          registrar('Gerou o pacote para licitação')
          ctx.avisarApp('Pacote gerado (PDF único com índice) e salvo em Documentos.')
        }}
      >
        Gerar pacote
      </Button>
    </Bloco>
  )
}

function CompraCertificado({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const [passo, setPasso] = useState(0)
  return (
    <Bloco titulo="e-CNPJ A1 · 12 meses · R$ 189,00">
      <p className="text-muted-foreground text-xs">Emitido pela certificadora parceira; o escritório guarda no cofre com o seu termo.</p>
      {passo === 0 && (
        <Button size="sm" className="w-fit rounded-full" onClick={() => setPasso(1)}>
          Quero comprar
        </Button>
      )}
      {passo === 1 && (
        <div className="flex flex-col gap-2">
          {['qui 19/11 · 10:00', 'seg 23/11 · 16:30'].map((h) => (
            <Button
              key={h}
              size="sm"
              variant="outline"
              className="w-fit rounded-full"
              onClick={() => {
                setPasso(2)
                loja.criarTarefa({
                  codigo: 'SOC-201',
                  titulo: `Certificado A1 vendido · videoconferência ${h}`,
                  cliente: ctx.clienteNome,
                  setor: 'societario',
                  prazo: h.slice(4, 9),
                  status: 'a_fazer',
                  origem: 'pedido_cliente',
                  responsavel: { tipo: 'pessoa', nome: fichas[ctx.clienteId]?.responsaveis.societario ?? 'Bruno Costa' },
                })
                loja.avisar({
                  para: [idDoUsuario(fichas[ctx.clienteId]?.responsaveis.societario) ?? 'u3'],
                  tipo: 'cliente',
                  setor: 'societario',
                  titulo: `${ctx.clienteNome} comprou o certificado A1`,
                  detalhe: `videoconferência ${h}`,
                  destino: { modulo: 'painel', aba: 'societario' },
                })
                ctx.avisarApp(`Videoconferência marcada: ${h}. O boleto chega no WhatsApp.`)
              }}
            >
              Videoconferência {h}
            </Button>
          ))}
        </div>
      )}
      {passo === 2 && <p className="text-sm">Pedido feito. Depois da videoconferência o certificado vai direto para o cofre.</p>}
    </Bloco>
  )
}

function Reforma({ ctx }: { ctx: Ctx }) {
  const p = painelSocioDe[ctx.clienteId]
  const hoje = p ? p.impostos : 0
  const anos: [string, number][] = [
    ['2026', 1],
    ['2027', 1.01],
    ['2029', 1.03],
    ['2031', 1.05],
    ['2033', 1.06],
  ]
  return (
    <Bloco titulo="Imposto do mês, hoje × transição (versão revisada pelo contador em 04/11)">
      {anos.map(([a, f]) => (
        <div key={a} className="flex items-center gap-2 text-sm">
          <span className="w-12">{a}</span>
          <div className="bg-sunken h-2 flex-1 overflow-hidden rounded-full">
            <div className="bg-foreground h-full rounded-full" style={{ width: `${(f / 1.1) * 100}%` }} />
          </div>
          <span className="min-w-24 shrink-0 whitespace-nowrap text-right tabular-nums">{brl(hoje * f)}</span>
        </div>
      ))}
      <p className="text-muted-foreground text-xs">Cenário com o seu mix de vendas de outubro. Mudanças grandes, a Consultoria explica em reunião.</p>
    </Bloco>
  )
}

function Conciliacao({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  const [resp, setResp] = usePersistente<Record<string, string>>(`app.resp.${ctx.clienteId}`, {})
  const itens = [
    { id: 'l1', texto: 'PIX enviado · R$ 1.200,00 · 04/11 · "M. SILVA"', ok: false },
    { id: 'l2', texto: 'TED recebida · R$ 8.400,00 · 05/11 · cliente', ok: true },
    { id: 'l3', texto: 'Débito automático · R$ 389,90 · 06/11 · "TELEF"', ok: true },
  ]
  return (
    <Bloco titulo="Novembro · extratos pelo Open Finance">
      {itens.map((i) => (
        <div key={i.id} className="flex flex-col gap-1 text-sm">
          <span>{i.texto}</span>
          {i.ok ? (
            <span className="text-muted-foreground text-xs">classificado pelo Contábil</span>
          ) : resp[i.id] ? (
            <span className="text-muted-foreground text-xs">você disse: {resp[i.id]}</span>
          ) : (
            <div className="flex gap-1.5">
              {['Fornecedor', 'Retirada do sócio', 'Não sei'].map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => {
                    setResp((x) => ({ ...x, [i.id]: o }))
                    registrar(`Classificou um lançamento como “${o}”`)
                  }}
                  className="bg-sunken cursor-pointer rounded-full px-2.5 py-1 text-xs"
                >
                  {o}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </Bloco>
  )
}

function CobrancaClientes({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  const [quem, setQuem] = useState('')
  const [valor, setValor] = useState<number | null>(null)
  return (
    <Bloco titulo="Nova cobrança">
      <input aria-label="Cliente a cobrar" value={quem} onChange={(e) => setQuem(e.target.value)} placeholder="Nome ou CNPJ do seu cliente" className={campo} />
      <CampoNumero opcional tipo="dinheiro" aria-label="Valor da cobrança" valor={valor} onMudar={setValor} placeholder="Valor (R$)" />
      <Button
        size="sm"
        className="w-fit rounded-full"
        disabled={!quem.trim() || !valor}
        onClick={() => {
          if (!valor) return
          registrar(`Gerou boleto/Pix de ${brl(valor)} para ${quem}`)
          ctx.avisarApp('Boleto e Pix gerados e enviados. A régua lembra antes do vencimento.')
          setQuem('')
          setValor(null)
        }}
      >
        Gerar boleto e Pix
      </Button>
    </Bloco>
  )
}

function RelatorioAnual({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  return (
    <Bloco titulo="2026 com o escritório">
      {['132 guias entregues, nenhuma em atraso', '12 folhas fechadas e 4 admissões', 'R$ 18.400 de créditos de PIS/COFINS recuperados', 'Para 2027: reforma tributária e renovação do certificado'].map((l) => (
        <p key={l} className="text-sm">
          · {l}
        </p>
      ))}
      <Button
        size="sm"
        variant="outline"
        className="w-fit rounded-full"
        onClick={() => {
          registrar('Baixou o relatório anual')
          ctx.avisarApp('Relatório anual baixado.')
        }}
      >
        Baixar PDF
      </Button>
    </Bloco>
  )
}

function ContaDigital({ ctx }: { ctx: Ctx }) {
  const registrar = useRegistro(ctx)
  return (
    <Bloco titulo="Conta PJ parceira">
      <p className="text-sm">Sem mensalidade, Pix e boletos ilimitados. O extrato cai direto na contabilidade.</p>
      <p className="text-muted-foreground text-xs">Transparência: o escritório recebe comissão do parceiro por conta aberta.</p>
      <Button
        size="sm"
        className="w-fit rounded-full"
        onClick={() => {
          registrar('Pediu a abertura da conta digital')
          ctx.avisarApp('Pedido enviado ao parceiro. O link de abertura chega no seu e-mail.')
        }}
      >
        Abrir conta
      </Button>
    </Bloco>
  )
}

/** Painel da empresa por pedido (D-28, depois): "Como está minha empresa?" vira um link com caixas, cada número com período e fonte. */
function PainelPorPedido({ ctx }: { ctx: Ctx }) {
  const loja = useLoja()
  const [aberto, setAberto] = useState(false)
  const [gerado, setGerado] = useState<string | null>(null)
  const ps = painelSocioDe[ctx.clienteId]
  const fis = fiscalDe(ctx.clienteId)
  const caixas: [string, string, string][] = ps
    ? [
        ['Faturamento', brl(ps.faturamento), '10/2026 · notas emitidas (XML)'],
        ['Impostos', brl(ps.impostos), '10/2026 · guias do Fiscal'],
        ['Folha', brl(ps.folha), '10/2026 · folha do DP'],
        ['Resultado', brl(ps.resultado), '10/2026 · balancete, antes do pró-labore'],
        ['Guias em aberto', String(fis.guias.filter((g) => !g.paga && g.valor !== '—').length), 'hoje · central de guias'],
        ['Pendências com você', String(loja.tarefas.filter((t) => t.cliente === ctx.clienteNome && t.status === 'aguardando_cliente').length), 'hoje · pendências do app'],
      ]
    : []
  return (
    <>
      <button type="button" onClick={() => setAberto(true)} className="bg-surface shadow-cartao flex cursor-pointer items-center gap-3 rounded-lg px-3.5 py-3 text-left text-sm">
        <ChartLineUpIcon className="size-5" /> <span className="flex-1">Como está minha empresa?</span>
      </button>
      {aberto && (
        <Folha titulo="Como está minha empresa?" onFechar={() => setAberto(false)}>
          {!ps ? (
            <p className="text-muted-foreground text-sm">Ainda sem números fechados desta empresa.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {caixas.map(([r, v, f], i) => (
                  <div key={`${i}-${r}`} className="bg-surface shadow-cartao flex flex-col rounded-lg p-3">
                    <span className="text-muted-foreground text-xs">{r}</span>
                    <NumeroInteiro valor={v} className="text-lg" />
                    <span className="text-muted-foreground text-xs">{f}</span>
                  </div>
                ))}
              </div>
              {gerado ? (
                <p className="flex flex-wrap items-center gap-2 text-xs">
                  Link do painel (vale 7 dias, pede login): <code className="bg-sunken rounded px-1.5 py-0.5">{gerado}</code>
                </p>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-fit rounded-full"
                  onClick={() => {
                    setGerado(`https://app.heild.app/p/${ctx.clienteId}-${Date.now().toString(36)}`)
                    loja.registrar(`${ctx.contato.nome} (cliente, app)`, `Gerou o painel da empresa por pedido (D-28) · ${ctx.clienteNome}`)
                  }}
                >
                  Gerar link para guardar
                </Button>
              )}
              <p className="text-muted-foreground text-xs">Números da plataforma, sem opinião; para análise, peça ao contador em Pedidos › Dúvida.</p>
            </>
          )}
        </Folha>
      )}
    </>
  )
}
