import { comMilhar, concorda, plural } from '@/lib/plural'
import { useDesvioCampo } from '@/lib/desvio-campo'
import { cn } from '@/lib/utils'
// S06b · Lançamento manual de tempo, ao lado da captura automática: formulário, cronômetro,
// duplicar, repetir o de ontem e o tempo padrão do que é feito por fora.
import { ClockCounterClockwiseIcon, CopyIcon, PlayIcon, StopIcon, TrashIcon, WarningIcon } from '@phosphor-icons/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { TextoLinha } from '@/components/compostos/texto-linha'
import { useAcao, useConfirmar, ValorEditavel } from '@/components/kit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Campo, CampoArea, CampoEscolha, CampoNumero, CampoTexto, GavetaFormulario, Interruptor, Segmentado } from '@/components/ui/formulario'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { atividadesInternas, catalogoTs, ehInterna, rotuloAtividade, setorDaAtividade } from '@/dados/timesheet-catalogo'
import { agoraDemo, diaDe, dh, duracaoMin, ehDiaUtil, fmtH, HOJE_TS, hm, minHora, rotuloDia, somarDias } from '@/dados/timesheet-tempo'
import type { SessaoTrabalho } from '@/nucleo/modelo/entidades'
import { repos } from '@/nucleo/repositorios'
import { Caixa } from './comum'
import { useTimesheet, type Ts } from './dados'
import { Pergunta } from './graficos'
import { AreaRolagem } from '@/components/ui/area-rolagem'

/** Evento para abrir o lançamento de qualquer tela, com o contexto da origem: `{ cliente_id?, tarefa_id?, dia? }`. */
export const EVENTO_LANCAR = 'heild:ts-lancar'
export interface ContextoLancamento {
  cliente_id?: string | null
  tarefa_id?: string | null
  atividade_id?: string | null
  dia?: string
}

const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** Cliente do contexto: o informado (tela de origem ou tarefa), senão o da tarefa aberta agora, senão o da última sessão da pessoa hoje. */
export function clienteDoContexto(ts: Ts, ctx: ContextoLancamento = {}) {
  if (ctx.cliente_id !== undefined && ctx.cliente_id !== null) return ctx.cliente_id
  if (ctx.tarefa_id) return ts.tarefa(ctx.tarefa_id)?.cliente_id ?? null
  const minhas = ts.sessoes.filter((s) => s.ator_tipo === 'pessoa' && s.usuario_dono_id === ts.usuario.id && !s.substituida_por)
  const aoVivo = minhas.find((s) => s.ao_vivo && s.tarefa_id && !s.extras?.cronometro)
  if (aoVivo?.cliente_id) return aoVivo.cliente_id
  return [...minhas].filter((s) => diaDe(s.inicio) === HOJE_TS && s.cliente_id).sort((a, b) => a.fim.localeCompare(b.fim)).at(-1)?.cliente_id ?? null
}

/** Primeiro horário livre do dia depois da última sessão (para o lançamento por duração). */
function proximoHorario(ts: Ts, dia: string) {
  const fins = ts.sessoes.filter((s) => s.ator_tipo === 'pessoa' && s.usuario_dono_id === ts.usuario.id && !s.substituida_por && diaDe(s.inicio) === dia && !s.ao_vivo).map((s) => minHora(hm(s.fim)))
  const m = fins.length ? Math.max(...fins) : minHora(ts.cfg.jornada_inicio) + 60
  return hh(Math.min(m, 23 * 60))
}

/** Formulário de lançamento novo. O que já existe se edita no lugar, em `FichaLancamento`. */
export function LancarTempo({ inicial = {}, onFechar }: { inicial?: ContextoLancamento; onFechar: () => void }) {
  const ts = useTimesheet()
  const executar = useAcao()
  const clientes = ts.clientes.filter((c) => !c.arquivado_em)
  const [cliente, setCliente] = useState<string>(clienteDoContexto(ts, inicial) ?? '')
  const [tarefa, setTarefa] = useState<string>(inicial.tarefa_id ?? '')
  const [escolha, setEscolha] = useState<string>((inicial.atividade_id ?? (inicial.tarefa_id ? (ts.tarefa(inicial.tarefa_id)?.atividade_id ?? '') : '')))
  const [dia, setDia] = useState(inicial.dia ?? HOJE_TS)
  const [modo, setModo] = useState<'duracao' | 'intervalo'>('duracao')
  const [ini, setIni] = useState(proximoHorario(ts, inicial.dia ?? HOJE_TS))
  const [fim, setFim] = useState('')
  const [duracao, setDuracao] = useState<number | null>(15)
  const [descricao, setDescricao] = useState('')
  const [faturavel, setFaturavel] = useState(!!clienteDoContexto(ts, inicial))
  const [sobreposicao, setSobreposicao] = useState<'manter' | 'substituir' | null>(null)
  const tempos = ts.cfg.tempos_padrao
  const tarefasDoCliente = ts.tarefas.filter((t) => (cliente ? t.cliente_id === cliente : !t.cliente_id) && !['concluida', 'cancelada'].includes(t.status) && !t.arquivado_em).slice(0, 40)

  // Atividade escolhida: tarefa > tempo padrão > catálogo.
  const tp = tempos.find((t) => `tp:${t.id}` === escolha)
  const atividade = tarefa ? (ts.tarefa(tarefa)?.atividade_id ?? null) : tp ? (tp.atividade_id ?? null) : escolha || null
  const rotulo = tarefa ? (ts.tarefa(tarefa)?.titulo ?? rotuloAtividade(atividade)) : tp ? tp.nome : rotuloAtividade(atividade)
  const inicioIso = dh(dia, ini)
  const fimIso = modo === 'intervalo' ? (fim ? dh(dia, fim) : inicioIso) : dh(dia, hh(Math.min(minHora(ini) + (duracao ?? 0), 23 * 60 + 59)))
  const erroTempo = !ini ? 'Informe o início.' : Date.parse(fimIso) <= Date.parse(inicioIso) ? (modo === 'intervalo' ? 'Termina antes de começar.' : 'Informe a duração.') : null
  const erroQue = !cliente && !atividade ? 'Escolha o cliente ou a atividade (ou uma atividade interna).' : null
  const cruzam = useMemo(() => (erroTempo ? [] : repos.sessoes.sobrepostas(ts.usuario.id, inicioIso, fimIso)), [ts.sessoes, inicioIso, fimIso, erroTempo, ts.usuario.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const precisaEscolher = cruzam.length > 0 && !sobreposicao
  const ontem = (() => {
    let d = somarDias(dia, -1)
    while (!ehDiaUtil(d)) d = somarDias(d, -1)
    return d
  })()
  const deOntem = ts.sessoes.filter((s) => s.origem === 'manual' && s.usuario_dono_id === ts.usuario.id && !s.substituida_por && diaDe(s.inicio) === ontem && !s.ao_vivo)

  const escolherTempo = (v: string) => {
    setEscolha(v)
    setTarefa('')
    const t = tempos.find((x) => `tp:${x.id}` === v)
    if (t) {
      setModo('duracao')
      setDuracao(t.minutos)
    }
    setFaturavel(!!cliente && !ehInterna(t?.atividade_id ?? v))
  }
  // Interno nunca é faturável: sem cliente, ou com atividade interna, a chave trava desligada.
  const interno = !cliente || ehInterna(atividade)
  const dados = { cliente_id: cliente || null, atividade_id: atividade, rotulo, tarefa_id: tarefa || null, setor_id: tarefa ? (ts.tarefa(tarefa)?.setor_id ?? setorDaAtividade(atividade)) : setorDaAtividade(atividade), inicio: inicioIso, fim: fimIso, descricao, faturavel }
  const salvar = () => {
    executar(() => repos.sessoes.lancarManual(dados, { sobreposicao: sobreposicao ?? undefined, cfg: ts.cfg }), { sucesso: `Lançado à mão: ${fmtH(duracaoMin({ inicio: inicioIso, fim: fimIso }))} em ${rotulo}` }) && onFechar()
  }
  const opcoesAtividade = [
    ...tempos.map((t) => ({ valor: `tp:${t.id}`, rotulo: `${t.nome} · ${comMilhar(t.minutos)} min (padrão do escritório)` })),
    ...catalogoTs.map((a) => ({ valor: a.id, rotulo: `${a.id} · ${a.rotulo}` })),
    ...atividadesInternas.map((a) => ({ valor: a.id, rotulo: `${a.rotulo} (interno)` })),
  ]

  return (
    <GavetaFormulario
      aberta
      largura="lg"
      onFechar={onFechar}
      titulo="Lançar tempo"
      descricao="Para o que foi feito fora do sistema. Fica marcado como lançamento manual, separado do que a captura registrou sozinha."
      acao={precisaEscolher ? 'Escolha o que fazer' : 'Lançar'}
      acaoDesabilitada={!!erroTempo || !!erroQue || precisaEscolher}
      onAcao={salvar}
    >
      {/* Atalho para não preencher nada: fica antes dos campos, e o rodapé guarda só Cancelar e Lançar. */}
      {deOntem.length > 0 && (
        <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => executar(() => deOntem.map((s) => repos.sessoes.duplicarManual(s.id, dia, { sobreposicao: 'manter', cfg: ts.cfg })), { sucesso: `${plural(deOntem.length, 'lançamento', 'lançamentos')} de ${rotuloDia(ontem)} ${concorda(deOntem.length, 'repetido', 'repetidos')} em ${rotuloDia(dia)}` }) && onFechar()}>
          <ClockCounterClockwiseIcon /> Repetir os de {rotuloDia(ontem)} ({deOntem.length})
        </Button>
      )}
      <Campo rotulo="Cliente" ajuda={clienteDoContexto(ts, inicial) ? 'Veio do contexto (tarefa aberta, tela de origem ou a última sessão).' : undefined}>
        {(id) => <CampoEscolha id={id} valor={cliente} onMudar={(v) => (setCliente(v), setTarefa(''), setFaturavel(!!v))} opcoes={[{ valor: '', rotulo: 'Interno (sem cliente)' }, ...clientes.map((c) => ({ valor: c.id, rotulo: c.nome }))]} />}
      </Campo>
      <Campo rotulo="Tarefa (opcional)">
        {(id) => <CampoEscolha id={id} valor={tarefa} onMudar={(v) => (setTarefa(v), v && setEscolha(ts.tarefa(v)?.atividade_id ?? ''))} opcoes={[{ valor: '', rotulo: 'sem tarefa: escolher a atividade' }, ...tarefasDoCliente.map((t) => ({ valor: t.id, rotulo: `${t.atividade_id} · ${t.titulo}` }))]} />}
      </Campo>
      {!tarefa && <Campo rotulo="Atividade" ajuda="Os primeiros são o tempo padrão do escritório para o que é feito por fora: a duração vem preenchida.">{(id) => <CampoEscolha id={id} valor={escolha} onMudar={escolherTempo} opcoes={[{ valor: '', rotulo: 'escolha a atividade' }, ...opcoesAtividade]} />}</Campo>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo rotulo="Data">{(id) => <CampoTexto id={id} tipo="date" valor={dia} onMudar={(v) => v && setDia(v)} />}</Campo>
        <Campo rotulo="Como informar">
          {() => (
            <Segmentado
              rotulo="Como informar"
              valor={modo}
              onMudar={setModo}
              opcoes={[
                { valor: 'duracao', rotulo: 'Duração' },
                { valor: 'intervalo', rotulo: 'Início e fim' },
              ]}
            />
          )}
        </Campo>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Campo rotulo="Início">{(id) => <CampoTexto id={id} tipo="time" valor={ini} onMudar={setIni} />}</Campo>
        {modo === 'intervalo' ? (
          <Campo rotulo="Fim" erro={fim ? (erroTempo ?? undefined) : undefined}>
            {(id) => <CampoTexto id={id} tipo="time" valor={fim} onMudar={setFim} />}
          </Campo>
        ) : (
          <Campo rotulo="Duração (min)" ajuda={tp ? `Padrão do escritório: ${comMilhar(tp.minutos)} min.` : undefined}>
            {(id) => <CampoNumero id={id} tipo="minutos" min={1} max={1439} nome="Duração" valor={duracao} onMudar={setDuracao} />}
          </Campo>
        )}
      </div>
      {!erroTempo && <p className="text-muted-foreground -mt-2 text-xs tabular-nums">{hm(inicioIso)}–{hm(fimIso)} · {fmtH(duracaoMin({ inicio: inicioIso, fim: fimIso }))}</p>}
      <Campo rotulo="Descrição (opcional)">{(id) => <CampoArea id={id} linhas={2} valor={descricao} onMudar={setDescricao} />}</Campo>
      <Faturavel ligado={faturavel} interno={interno} onMudar={setFaturavel} />
      {erroQue && escolha !== '' && <p className="text-destructive-text text-sm">{erroQue}</p>}
      {cruzam.length > 0 && (
        <div className="bg-warning/10 flex flex-col gap-2 rounded-lg px-3 py-2.5 text-sm" data-testid="ts-sobreposicao">
          <span className="flex items-start gap-2">
            <WarningIcon weight="fill" className="text-warning mt-0.5 size-4 shrink-0" />
            Cruza {cruzam.length === 1 ? 'uma sessão já capturada' : `${cruzam.length} sessões já capturadas`}: {cruzam.slice(0, 3).map((c) => `${hm(c.inicio)}–${hm(c.fim)} ${c.atividade_id ?? ''} ${c.rotulo}`).join('; ')}{cruzam.length > 3 ? ` e mais ${cruzam.length - 3}` : ''}. O que fazer?
          </span>
          {/* Duas frases inteiras não cabem numa pílula: opções em lista, uma por linha. */}
          <div role="radiogroup" aria-label="Sobreposição" className="flex flex-col gap-1.5">
            {(
              [
                ['manter', 'Manter as duas (fica marcado)'],
                ['substituir', 'O meu substitui a capturada'],
              ] as const
            ).map(([v, rotulo]) => (
              <label key={v} className={cn('bg-surface flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2', sobreposicao === v && 'border-foreground/60')}>
                <input type="radio" name="ts-sobreposicao" className="accent-foreground size-4 shrink-0" checked={sobreposicao === v} onChange={() => setSobreposicao(v)} />
                {rotulo}
              </label>
            ))}
          </div>
        </div>
      )}
    </GavetaFormulario>
  )
}

/** A chave "Faturável". Tempo interno (sem cliente ou com atividade interna) nunca é faturável: ela trava e diz por quê. */
function Faturavel({ ligado, interno, onMudar }: { ligado: boolean; interno: boolean; onMudar: (v: boolean) => void }) {
  return <Interruptor ligado={ligado && !interno} desabilitado={interno} onMudar={onMudar} rotulo="Faturável" detalhe={interno ? 'Tempo interno nunca é faturável. Escolha o cliente e uma atividade de cliente para poder ligar.' : 'Entra nas horas cobráveis (valor-hora de cobrança e serviço extra).'} />
}

/**
 * O lançamento que já existe: a ficha com cada valor editável no lugar (fase 6). Cada
 * mudança grava na hora como versão nova (a anterior fica listada embaixo), com "Desfazer".
 */
export function FichaLancamento({ s, onFechar }: { s: SessaoTrabalho; onFechar: () => void }) {
  const ts = useTimesheet()
  const executar = useAcao()
  const confirmar = useConfirmar()
  const [duplicarPara, setDuplicarPara] = useState(somarDias(HOJE_TS, 1))
  // Os avisos sobem a altura do rodapé: nunca cobrem "Descartar".
  const rodape = useDesvioCampo()
  const dia = diaDe(s.inicio)
  const gravar = (patch: Parameters<typeof repos.sessoes.editarManual>[1]) => void repos.sessoes.editarManual(s.id, patch)
  const opcoesTarefa = ts.tarefas.filter((t) => (t.id === s.tarefa_id || !['concluida', 'cancelada'].includes(t.status)) && (s.cliente_id ? t.cliente_id === s.cliente_id : !t.cliente_id) && !t.arquivado_em)
  const mudarTarefa = (id: string) => {
    const t = id ? ts.tarefa(id) : undefined
    gravar(t ? { tarefa_id: t.id, atividade_id: t.atividade_id, rotulo: t.titulo, setor_id: t.setor_id } : { tarefa_id: null })
  }
  const mudarInicio = (v: string) => {
    // Passou do fim: o lançamento anda inteiro, com a mesma duração. Antes do fim, só o começo muda.
    const fim = minHora(v) >= minHora(hm(s.fim)) ? hh(Math.min(minHora(v) + duracaoMin(s), 23 * 60 + 59)) : hm(s.fim)
    gravar({ inicio: dh(dia, v), fim: dh(dia, fim) })
  }
  const campo = (rotulo: string, valor: ReactNode) => (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-x-3 py-2.5">
      <dt className="text-muted-foreground text-sm">{rotulo}</dt>
      <dd className="min-w-0 text-sm">{valor}</dd>
    </div>
  )
  return (
    <Sheet open onOpenChange={(v) => !v && onFechar()}>
      <SheetContent className="gap-0 sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Lançamento manual</SheetTitle>
          <SheetDescription>
            {rotuloDia(dia)}, {fmtH(duracaoMin(s))}. Clique num valor para mudar; a versão anterior fica guardada.
          </SheetDescription>
        </SheetHeader>
        <AreaRolagem className="flex min-h-0 flex-1 flex-col gap-4 px-4 pe-aviso [--pe:1.5rem]">
          <dl className="divide-border/70 divide-y">
            {campo(
              'Cliente',
              <ValorEditavel
                rotulo="Cliente"
                valor={s.cliente_id ?? 'interno'}
                config={{ tipo: 'entidade', buscar: 'Buscar cliente', opcoes: [{ valor: 'interno', rotulo: 'Interno (sem cliente)' }, ...ts.clientes.filter((c) => c.id === s.cliente_id || !c.arquivado_em).map((c) => ({ valor: c.id, rotulo: c.nome }))] }}
                onMudar={(v: string) => gravar({ cliente_id: v === 'interno' ? null : v, tarefa_id: null, faturavel: v !== 'interno' && !ehInterna(s.atividade_id ?? '') })}
              />,
            )}
            {campo(
              'Tarefa',
              <ValorEditavel rotulo="Tarefa" valor={s.tarefa_id ?? 'nenhuma'} config={{ tipo: 'entidade', buscar: 'Buscar tarefa', opcoes: [{ valor: 'nenhuma', rotulo: 'Sem tarefa' }, ...opcoesTarefa.map((t) => ({ valor: t.id, rotulo: t.titulo, detalhe: t.atividade_id }))] }} onMudar={(v: string) => mudarTarefa(v === 'nenhuma' ? '' : v)} />,
            )}
            {campo(
              'Atividade',
              s.tarefa_id ? (
                <span title="Vem da tarefa">{s.rotulo}</span>
              ) : (
                <ValorEditavel
                  rotulo="Atividade"
                  valor={s.atividade_id ?? ''}
                  vazio="escolher"
                  formatar={(v) => (v === s.atividade_id ? s.rotulo : rotuloAtividade(v))}
                  config={{ tipo: 'entidade', buscar: 'Buscar atividade', opcoes: [...catalogoTs.map((a) => ({ valor: a.id, rotulo: a.rotulo, detalhe: a.id })), ...atividadesInternas.map((a) => ({ valor: a.id, rotulo: a.rotulo, detalhe: 'interno' }))] }}
                  onMudar={(v: string) => gravar({ atividade_id: v, rotulo: rotuloAtividade(v), setor_id: setorDaAtividade(v), ...(ehInterna(v) ? { faturavel: false } : {}) })}
                />
              ),
            )}
            {campo('Data', <ValorEditavel rotulo="Data" valor={dia} config={{ tipo: 'data' }} onMudar={(v: string) => gravar({ inicio: dh(v, hm(s.inicio)), fim: dh(v, hm(s.fim)) })} />)}
            {campo(
              'Horário',
              <span className="inline-flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
                <ValorEditavel rotulo="Início" valor={hm(s.inicio)} config={{ tipo: 'hora' }} onMudar={mudarInicio} />
                <span className="text-muted-foreground">às</span>
                <ValorEditavel
                  rotulo="Fim"
                  valor={hm(s.fim)}
                  config={{ tipo: 'hora' }}
                  onMudar={(v: string) => {
                    if (minHora(v) <= minHora(hm(s.inicio))) throw new Error('Termina antes de começar.')
                    gravar({ fim: dh(dia, v) })
                  }}
                />
              </span>,
            )}
            {campo('Descrição', <ValorEditavel rotulo="Descrição" valor={s.descricao ?? ''} vazio="escrever" config={{ tipo: 'texto', multilinha: true }} onMudar={(v: string) => gravar({ descricao: v })} />)}
          </dl>
          <Faturavel ligado={!!s.faturavel} interno={!s.cliente_id || ehInterna(s.atividade_id ?? '')} onMudar={(v) => executar(() => gravar({ faturavel: v }), { sucesso: v ? 'Faturável' : 'Não faturável', desfazer: 'timesheet/faturavel' })} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
              Duplicar para <ValorEditavel rotulo="Duplicar para o dia" valor={duplicarPara} config={{ tipo: 'data' }} desfazer={false} onMudar={(v: string) => setDuplicarPara(v)} />
            </span>
            <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => executar(() => repos.sessoes.duplicarManual(s.id, duplicarPara, { sobreposicao: 'manter', cfg: ts.cfg }), { sucesso: `Duplicado para ${rotuloDia(duplicarPara)}` }) && onFechar()}>
              <CopyIcon /> Duplicar
            </Button>
          </div>
          {!!s.versoes?.length && (
            <div className="flex flex-col gap-1" data-testid="ts-versoes">
              <span className="text-sm font-medium">Versões anteriores</span>
              {[...s.versoes].reverse().map((v, i) => (
                <span key={i} className="text-muted-foreground text-xs">
                  {rotuloDia(diaDe(v.em))} {hm(v.em)} · {v.por_nome ?? v.por}: era {v.antes.inicio ? `${hm(v.antes.inicio)}–${hm(v.antes.fim ?? v.antes.inicio)}` : ''} · {v.antes.rotulo} · {ts.nomeCliente(v.antes.cliente_id)}
                  {v.antes.descricao ? ` · “${v.antes.descricao}”` : ''}
                </span>
              ))}
            </div>
          )}
        </AreaRolagem>
        <div ref={rodape} className="border-border/70 flex justify-end border-t px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            className="rounded-full"
            onClick={async () => {
              const ok = await confirmar({ titulo: 'Descartar este lançamento?', descricao: 'Sai da contagem e fica no histórico como descartado. Nada se apaga.', acao: 'Descartar', perigo: true })
              if (ok) executar(() => repos.sessoes.descartar(s.id, { ferramenta: 'timesheet.lancar', motivo: 'lançamento manual descartado' }), { sucesso: 'Lançamento descartado' }) && onFechar()
            }}
          >
            <TrashIcon /> Descartar
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}

/**
 * Cronômetro: iniciar e parar; vira lançamento manual com o tempo medido. O lançamento
 * de um tempo que já passou fica num lugar só, o botão "Lançar tempo" do cabeçalho (T-4).
 */
export function Cronometro({ clienteId }: { clienteId?: string | null }) {
  const ts = useTimesheet()
  const executar = useAcao()
  const rodando = ts.sessoes.find((s) => s.usuario_dono_id === ts.usuario.id && s.extras?.cronometro && s.ao_vivo)
  const [cliente, setCliente] = useState<string>(clienteDoContexto(ts, { cliente_id: clienteId ?? undefined }) ?? '')
  const [escolha, setEscolha] = useState(ts.cfg.tempos_padrao[0] ? `tp:${ts.cfg.tempos_padrao[0].id}` : 'GES-025')
  const [agora, setAgora] = useState(Date.now())
  useEffect(() => {
    if (!rodando) return
    const t = window.setInterval(() => setAgora(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [rodando])
  const tp = ts.cfg.tempos_padrao.find((t) => `tp:${t.id}` === escolha)
  const atividade = tp ? (tp.atividade_id ?? null) : escolha
  const decorrido = rodando ? Math.max(0, Math.floor((Date.parse(agoraDemo(agora)) - Date.parse(rodando.inicio)) / 1000)) : 0
  const relogio = `${String(Math.floor(decorrido / 3600)).padStart(2, '0')}:${String(Math.floor((decorrido % 3600) / 60)).padStart(2, '0')}:${String(decorrido % 60).padStart(2, '0')}`
  return (
    <Caixa>
      <Pergunta acao={rodando ? <Badge variant="sucesso">rodando</Badge> : undefined}>Cronômetro</Pergunta>
      <p className="text-muted-foreground -mt-1 text-xs">Para o que você vai fazer fora do sistema. Ao parar, vira lançamento manual; a captura automática continua sendo o principal.</p>
      {rodando ? (
        <div className="flex flex-col gap-2" data-testid="ts-cronometro">
          <span className="font-heading text-3xl font-light tabular-nums">{relogio}</span>
          <span className="text-muted-foreground text-xs">
            {rodando.rotulo} · {ts.nomeCliente(rodando.cliente_id)} · desde {hm(rodando.inicio)}
          </span>
          <Button size="sm" className="w-fit rounded-full" onClick={() => executar(() => repos.sessoes.pararCronometro(rodando.id, agoraDemo(), ts.cfg), { sucesso: 'Cronômetro parado: virou lançamento manual' })}>
            <StopIcon /> Parar
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <CampoEscolha rotulo="Cliente do cronômetro" valor={cliente} onMudar={setCliente} opcoes={[{ valor: '', rotulo: 'Interno (sem cliente)' }, ...ts.clientes.filter((c) => !c.arquivado_em).map((c) => ({ valor: c.id, rotulo: c.nome }))]} />
          <CampoEscolha rotulo="Atividade do cronômetro" valor={escolha} onMudar={setEscolha} opcoes={[...ts.cfg.tempos_padrao.map((t) => ({ valor: `tp:${t.id}`, rotulo: t.nome })), ...catalogoTs.map((a) => ({ valor: a.id, rotulo: `${a.id} · ${a.rotulo}` })), ...atividadesInternas.map((a) => ({ valor: a.id, rotulo: `${a.rotulo} (interno)` }))]} />
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              className="rounded-full"
              onClick={() => {
                const ini = agoraDemo()
                executar(() => repos.sessoes.lancarManual({ cliente_id: cliente || null, atividade_id: atividade, rotulo: tp ? tp.nome : rotuloAtividade(atividade), setor_id: setorDaAtividade(atividade), inicio: ini, fim: ini, faturavel: !!cliente && !ehInterna(atividade) }, { cronometro: true }), { sucesso: 'Cronômetro iniciado' })
              }}
            >
              <PlayIcon /> Iniciar cronômetro
            </Button>
          </div>
        </div>
      )}
    </Caixa>
  )
}

/** Abre o lançamento quando outra tela pede (`EVENTO_LANCAR`), montado pela captura (sempre presente na Plataforma). */
export function OuvinteLancamento() {
  const [ctx, setCtx] = useState<ContextoLancamento | null>(null)
  useEffect(() => {
    const abrir = (e: Event) => setCtx((e as CustomEvent<ContextoLancamento>).detail ?? {})
    window.addEventListener(EVENTO_LANCAR, abrir)
    return () => window.removeEventListener(EVENTO_LANCAR, abrir)
  }, [])
  return ctx ? <LancarTempo inicial={ctx} onFechar={() => setCtx(null)} /> : null
}

/** Visão da semana dos lançamentos manuais (linhas por cliente e atividade, colunas por dia), no padrão dos timesheets. */
export function SemanaManual({ dias, onLancar, onAbrir }: { dias: string[]; onLancar: (ctx: ContextoLancamento) => void; onAbrir: (s: SessaoTrabalho) => void }) {
  const ts = useTimesheet()
  const manuais = ts.sessoes.filter((s) => s.origem === 'manual' && s.usuario_dono_id === ts.usuario.id && !s.substituida_por && dias.includes(diaDe(s.inicio)))
  const chaves = [...new Set(manuais.map((s) => `${s.cliente_id ?? ''}|${s.atividade_id ?? ''}|${s.rotulo}`))]
  const total = (xs: SessaoTrabalho[]) => xs.reduce((t, s) => t + duracaoMin(s), 0)
  return (
    <Caixa>
      <Pergunta>O que lancei à mão nesta semana?</Pergunta>
      <p className="text-muted-foreground -mt-1 text-xs">Clique num + para lançar naquele dia; num total, para editar.</p>
      <AreaRolagem eixo="x" className="-mx-1 px-1">
        <table className="w-full min-w-[560px] text-sm" data-testid="ts-semana-manual">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="pb-1.5 font-medium">Cliente · atividade</th>
              {dias.map((d, i) => (
                <th key={`${i}-${d}`} className="pb-1.5 pl-3 text-right font-medium whitespace-nowrap">
                  {rotuloDia(d)}
                </th>
              ))}
              <th className="pb-1.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {chaves.map((k) => {
              const [cid, at, rot] = k.split('|')
              const daLinha = manuais.filter((s) => `${s.cliente_id ?? ''}|${s.atividade_id ?? ''}|${s.rotulo}` === k)
              return (
                <tr key={k}>
                  <td className="w-36 max-w-36 py-1.5 sm:w-full sm:max-w-0 pr-3">
                    <TextoLinha title={ts.nomeCliente(cid || null)}>
                      {ts.nomeCliente(cid || null)}
                    </TextoLinha>
                    <TextoLinha className="text-muted-foreground text-xs" title={rot}>
                      {rot}
                    </TextoLinha>
                  </td>
                  {dias.map((d, i) => {
                    const doDia = daLinha.filter((s) => diaDe(s.inicio) === d)
                    return (
                      <td key={`${i}-${d}`} className="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums">
                        {doDia.length ? (
                          <button type="button" className="cursor-pointer hover:underline" onClick={() => onAbrir(doDia[0])}>
                            {fmtH(total(doDia))}
                          </button>
                        ) : (
                          <button type="button" aria-label={`Lançar ${rot} em ${rotuloDia(d)}`} className="text-muted-foreground cursor-pointer px-1 hover:underline" onClick={() => onLancar({ cliente_id: cid || null, atividade_id: at || null, dia: d })}>
                            +
                          </button>
                        )}
                      </td>
                    )
                  })}
                  <td className="py-1.5 text-right font-medium tabular-nums">{fmtH(total(daLinha))}</td>
                </tr>
              )
            })}
            {!chaves.length && (
              <tr>
                <td colSpan={dias.length + 2} className="text-muted-foreground py-4 text-center text-sm">
                  Nada lançado à mão nesta semana. A captura automática registrou o resto.
                </td>
              </tr>
            )}
          </tbody>
          {chaves.length > 0 && (
            <tfoot>
              <tr className="border-t text-xs">
                <td className="pt-1.5 font-medium">Total do dia</td>
                {dias.map((d, i) => (
                  <td key={`${i}-${d}`} className="pt-1.5 text-right tabular-nums">
                    {fmtH(total(manuais.filter((s) => diaDe(s.inicio) === d)))}
                  </td>
                ))}
                <td className="pt-1.5 text-right font-medium tabular-nums">{fmtH(total(manuais))}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </AreaRolagem>
    </Caixa>
  )
}
