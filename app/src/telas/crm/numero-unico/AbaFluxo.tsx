import { mesmoCnpj } from '@/nucleo/cnpj'
import { ArrowCounterClockwiseIcon, ClockCounterClockwiseIcon, FlowArrowIcon, PaperPlaneTiltIcon } from '@phosphor-icons/react'
import { useMemo } from 'react'
import { useEscritorioCfg } from '@/ambiente/configuracoes'
import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Aviso, EstadoVazio, SePode, usePode, ValorEditavel } from '@/components/kit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ItemMenu, Menu, RotuloMenu } from '@/components/ui/menu'
import { feriados as feriadosIniciais, horarios as horariosIniciais, rotuloSetor } from '@/dados/crm'
import { igual } from '@/nucleo/banco/diario'
import { registrar, repos } from '@/nucleo/repositorios'
import { triagemEfetiva, useNumeros } from './canais'
import { ConstrutorFluxo, ProblemasDoFluxo } from './ConstrutorFluxo'
import { conferirFluxo, emEdicao, fluxoGuardadoInicial, numerosDoFluxo, publicada, type ExecucaoFluxo, type FluxoAtendimento, type FluxoGuardado } from './fluxo'
import { estaAberto, janelaDoSetor, textoForaDoHorario, useHorarioEscritorio } from './horario'
import { CHAVE_FLUXOS, lerFluxos } from './motor'
import { SimuladorFluxo } from './SimuladorFluxo'
import { useTemIntegrante } from './useTemIntegrante'
import { agoraCrm, dataDoMomento, useMomento } from './relogio'

const data = (iso: string) => new Date(iso).toLocaleDateString('pt-BR')

/**
 * CRM › Números › Fluxo do chatbot (04, A.2 e A.4): a reserva sem IA. Rascunho,
 * conferência, teste ao lado e publicação; a conversa em andamento segue na
 * versão em que entrou.
 */
export function AbaFluxo({ numeroId, onNumero }: { numeroId?: string; onNumero: (id: string) => void }) {
  const [numeros] = useNumeros()
  const [fluxos] = usePersistente<Record<string, FluxoGuardado>>(CHAVE_FLUXOS, {})
  const [horario] = useHorarioEscritorio()
  const [momento] = useMomento()
  const [porSetor] = usePersistente('crm.cfg.atend.horarios', horariosIniciais)
  const [feriados] = usePersistente('crm.cfg.atend.feriados', feriadosIniciais)
  const temIntegrante = useTemIntegrante()
  const loja = useLoja()
  const [escritorio] = useEscritorioCfg()
  const { usuario } = useSessao()
  const podeEditar = usePode('fluxo.editar', { setor_id: 'gestao_atendimento' })
  const compartilhados = numeros.filter((n) => n.modo === 'compartilhado')
  const numero = compartilhados.find((n) => n.id === numeroId) ?? compartilhados[0]
  const g = (numero && fluxos[numero.id]) || fluxoGuardadoInicial
  const f = emEdicao(g)
  const noAr = publicada(g)
  const setores = useMemo(() => numero?.setores_atendidos ?? [], [numero])
  const problemas = useMemo(() => conferirFluxo(f, { setores, horarioLigado: horario.ligado }), [f, setores, horario.ligado])
  const erros = problemas.filter((p) => p.gravidade === 'erro').length

  if (!numero)
    return <EstadoVazio icone={FlowArrowIcon} titulo="Nenhum número compartilhado" descricao="O fluxo atende o número que vários setores dividem. Num número de um setor só, a conversa já cai no lugar certo." />

  // O rascunho nasce do que está no ar: é isso que a tela mostrava antes da primeira edição, e é a isso que o "Desfazer" volta.
  const guardar = (novo: FluxoGuardado | ((x: FluxoGuardado) => FluxoGuardado)) => {
    const todos = lerFluxos()
    const era = todos[numero.id] ?? fluxoGuardadoInicial
    const fica = typeof novo === 'function' ? novo(era) : novo
    // Rascunho igual ao que está no ar não é rascunho: quem volta o texto à mão também sai dele.
    const rascunho = fica.rascunho && !igual(fica.rascunho, publicada(fica)?.fluxo) ? fica.rascunho : null
    repos.telas.lembrar(CHAVE_FLUXOS, { ...todos, [numero.id]: { ...fica, rascunho } }, { [numero.id]: { ...era, rascunho: emEdicao(era) } })
  }
  const mudar = (fluxo: FluxoAtendimento) => guardar((x) => ({ ...x, rascunho: fluxo }))
  const publicar = () => {
    const versao = (noAr?.versao ?? 0) + 1
    guardar({ versoes: [...g.versoes, { versao, fluxo: f, publicado_por: usuario.nome, publicado_em: agoraCrm() }], rascunho: null })
    registrar(`${usuario.nome} publicou a versão ${versao} do fluxo de atendimento do ${numero.numero}`, 'fluxo.publicar', { setor_id: 'gestao_atendimento' })
    loja.toast(`Versão ${versao} no ar. Vale para as conversas novas; as que estão no menu terminam na versão delas.`)
  }
  const execucoes = loja.conversas.filter((c) => c.canal_id === numero.id && c.execucao_fluxo).map((c) => c.execucao_fluxo as unknown as ExecucaoFluxo)
  const m = numerosDoFluxo(execucoes)
  const comIntegrante = triagemEfetiva(numero, temIntegrante) === 'integrante'

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 grow basis-60">
          <h3 className="text-base font-medium">Fluxo do chatbot, sem IA</h3>
          <p className="text-muted-foreground text-sm">
            {compartilhados.length > 1 ? (
              <>
                Do número <ValorEditavel rotulo="Número do fluxo" valor={numero.id} desfazer={false} config={{ tipo: 'escolha', opcoes: compartilhados.map((n) => ({ valor: n.id, rotulo: n.numero, detalhe: n.nome })) }} onMudar={(v) => onNumero(v)} />.{' '}
              </>
            ) : (
              <span className="tabular-nums">Do número {numero.numero}. </span>
            )}
            {noAr ? `Versão ${noAr.versao} no ar desde ${data(noAr.publicado_em)}.` : 'Ainda não foi ao ar.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {g.rascunho && <Badge variant="destaque">rascunho, não está no ar</Badge>}
          <Menu
            align="end"
            gatilho={
              <Button size="sm" variant="ghost" className="rounded-full">
                <ClockCounterClockwiseIcon /> Versões
              </Button>
            }
          >
            <RotuloMenu>Voltar a uma versão cria um rascunho dela</RotuloMenu>
            {[...g.versoes].reverse().slice(0, 8).map((v) => (
              <ItemMenu key={v.versao} desabilitado={!podeEditar} detalhe={`${v.publicado_por}, em ${data(v.publicado_em)}`} onClick={() => guardar({ ...g, rascunho: v.fluxo })}>
                Versão {v.versao}
                {v.versao === noAr?.versao ? ' · no ar' : ''}
              </ItemMenu>
            ))}
          </Menu>
          {g.rascunho && podeEditar && (
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full"
              onClick={() => {
                loja.fazerComDesfazer('crm/fluxo/descartar', 'Rascunho descartado.', () => guardar({ ...g, rascunho: null }))
              }}
            >
              <ArrowCounterClockwiseIcon /> Descartar
            </Button>
          )}
          <SePode ferramenta="fluxo.publicar" alvo={{ setor_id: 'gestao_atendimento' }} mostrarMotivo>
            <Button size="sm" className="rounded-full" disabled={!g.rascunho || erros > 0} title={!g.rascunho ? 'Mude algo no fluxo para publicar' : erros ? 'Acerte os pontos marcados antes' : undefined} onClick={publicar}>
              <PaperPlaneTiltIcon /> Publicar
            </Button>
          </SePode>
        </div>
      </header>

      {comIntegrante ? (
        <Aviso tom="neutro">
          <strong className="font-medium">Este fluxo é a reserva: nenhum cliente vê este menu hoje.</strong> O integrante de Atendimento conversa e repassa ao setor certo, porque cliente não gosta de menu. O chatbot só entra se o escritório ficar sem integrantes ou se a triagem do número mudar.
        </Aviso>
      ) : (
        <Aviso tom="atencao">
          {temIntegrante ? 'Este número está com o chatbot, mesmo com integrante contratado. Clientes costumam não gostar de menu: no cartão do número dá para passar a triagem ao integrante.' : 'É por este menu que o cliente chega ao setor. Com um integrante de Atendimento contratado, ele conversa no lugar do menu.'}
        </Aviso>
      )}

      {m.entraram > 0 && (
        <p className="text-muted-foreground text-sm">
          {m.entraram} {m.entraram === 1 ? 'conversa passou' : 'conversas passaram'} pelo fluxo: {m.roteadas} {m.roteadas === 1 ? 'chegou' : 'chegaram'} ao setor pelo menu, {m.pediramPessoa} {m.pediramPessoa === 1 ? 'pediu' : 'pediram'} uma pessoa e {m.expiraram + m.foraDoMenu} {m.expiraram + m.foraDoMenu === 1 ? 'saiu' : 'saíram'} sem escolher{m.maisEscolhida ? `. Mais escolhida: ${m.maisEscolhida}` : ''}.
        </p>
      )}

      <ProblemasDoFluxo problemas={problemas} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <ConstrutorFluxo fluxo={f} setores={setores} setorEntrada={numero.setor_entrada_id} problemas={problemas} onMudar={mudar} somenteLeitura={!podeEditar} />
        <SimuladorFluxo
          key={numero.id}
          fluxo={f}
          bloqueado={erros > 0}
          className="bg-raised lg:sticky lg:top-0"
          ctx={{
            nome: 'João',
            escritorio: numero?.nome || escritorio.nomeFantasia,
            setor_entrada: numero.setor_entrada_id,
            foraDoHorario: (s) => (estaAberto(horario, dataDoMomento(momento), s, porSetor, feriados) ? null : textoForaDoHorario(horario, 'João', janelaDoSetor(horario, s, porSetor))),
            cnpjConhecido: (v) => loja.clientes.some((x) => mesmoCnpj(x.documento, v)),
          }}
        />
      </div>
      {!podeEditar && <p className="text-muted-foreground text-xs">Quem muda o fluxo: o Administrador e quem gere {rotuloSetor.gestao_atendimento}.</p>}
    </div>
  )
}
