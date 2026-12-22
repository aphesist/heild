import { ArrowsLeftRightIcon, CaretDownIcon, ClockIcon, FlowArrowIcon, SunHorizonIcon, UserSwitchIcon, WarningIcon, WhatsappLogoIcon } from '@phosphor-icons/react'
import { useState, type ReactNode } from 'react'
import { Aviso } from '@/components/kit'
import { Button } from '@/components/ui/button'
import { Campo, CampoArea, GavetaFormulario, Interruptor } from '@/components/ui/formulario'
import { Orb } from '@/components/ui/orb'
import { rotuloSetor, type ConversaCrm, type ItemConversa } from '@/dados/crm'
import { useAparencia } from '@/hooks/useAparencia'
import { cn } from '@/lib/utils'
import type { SetorIntegrante } from '@/theme/tipos'
import { numeroDaConversa, numeroNoAr, numeroProprioDe, type CanalNumero } from './canais'
import { saudeDoCanal } from './CartaoNumero'
import { avisoDeTransferencia } from './motor'

const nomeSetor = (s: SetorIntegrante) => rotuloSetor[s] ?? s

/** Em que ponto está a conversa que ainda não chegou a um setor. */
export const rotuloNoFluxo: Record<NonNullable<ConversaCrm['no_fluxo']>, string> = { triagem: 'em triagem', menu: 'no chatbot', aguardando_abertura: 'espera abrir' }

/**
 * A linha do número único no topo da conversa (04, A.3): por qual número ela
 * corre, quem está falando com o cliente agora, para qual setor foi e por quê.
 */
export function FaixaNumero({ c, numero, onAtenderAgora, onVerNumeros, className }: { c: ConversaCrm; numero?: CanalNumero; /** Fora do horário: começar a triagem já. */ onAtenderAgora?: () => void; onVerNumeros?: () => void; className?: string }) {
  const aparencia = useAparencia()
  if (!numero && !c.origem_roteamento) return null
  const t = aparencia({ setor: 'gestao_atendimento' })
  const orb = <Orb cor={t.cor} corOlhos={t.corOlhos} tamanho={16} cutucavel={false} extras={false} />
  let icone: ReactNode = null
  let texto: ReactNode = null
  if (c.no_fluxo === 'triagem') {
    icone = orb
    texto = (
      <>
        <strong className="font-medium">O integrante de Atendimento está falando com o cliente</strong> para descobrir o setor. Se você assumir ou responder, ele para.
      </>
    )
  } else if (c.no_fluxo === 'menu') {
    icone = <FlowArrowIcon className="size-4" />
    texto = (
      <>
        <strong className="font-medium">O chatbot está com o cliente, sem IA.</strong> Se você assumir ou responder, ele para.
      </>
    )
  } else if (c.no_fluxo === 'aguardando_abertura') {
    icone = <SunHorizonIcon className="size-4" />
    texto = (
      <>
        <strong className="font-medium">Chegou fora do horário.</strong> O cliente recebeu a resposta fixa; a triagem começa quando o escritório abrir.
      </>
    )
  } else if (c.origem_roteamento) {
    const quem = { integrante: 'Veio da triagem do integrante', menu: 'Veio do chatbot', regra: 'Veio pela regra do número', pessoa: c.conversa_anterior_id ? 'Veio de outro setor' : 'Repassada por uma pessoa' }[c.origem_roteamento]
    icone = c.origem_roteamento === 'integrante' ? orb : c.origem_roteamento === 'menu' ? <FlowArrowIcon className="size-4" /> : <UserSwitchIcon className="size-4" />
    texto = (
      <>
        <strong className="font-medium">
          {quem} para {nomeSetor(c.setor)}
        </strong>
        {c.motivo_roteamento ? `: ${c.motivo_roteamento}.` : '.'}
      </>
    )
  }
  const fora = numero && !numeroNoAr(numero)
  return (
    <div data-faixa-numero={c.no_fluxo ?? c.origem_roteamento ?? 'numero'} className={cn('flex flex-wrap items-start gap-x-3 gap-y-1.5 text-xs', className)}>
      {texto && (
        <p className="flex min-w-0 grow basis-60 items-start gap-1.5">
          <span className="mt-px shrink-0 [&_svg]:size-4">{icone}</span>
          <span className="min-w-0 break-words">{texto}</span>
        </p>
      )}
      {c.no_fluxo === 'aguardando_abertura' && onAtenderAgora && (
        <Button size="sm" variant="outline" className="h-7 rounded-full px-2.5 text-xs" onClick={onAtenderAgora}>
          <ClockIcon /> Começar a triagem agora
        </Button>
      )}
      {numero && (
        <button type="button" onClick={onVerNumeros} disabled={!onVerNumeros} title={`${numero.nome} · ${saudeDoCanal(numero.estado).palavra}`} className="text-muted-foreground enabled:hover:text-foreground flex min-w-0 items-center gap-1.5 enabled:cursor-pointer">
          {fora ? <WarningIcon weight="fill" className="text-destructive size-4 shrink-0" aria-hidden /> : <WhatsappLogoIcon className="size-4 shrink-0" aria-hidden />}
          <span className="min-w-0 truncate">
            <span className="tabular-nums">{numero.numero}</span>, {numero.modo === 'compartilhado' ? 'compartilhado' : `do ${nomeSetor(numero.setores_atendidos[0])}`}
            {fora ? `, ${numero.estado === 'desconectada' ? 'desligado' : 'fora do ar'}` : ''}
          </span>
        </button>
      )}
    </div>
  )
}

/** O que foi conversado no setor anterior, só para leitura, no topo do histórico (A.6). */
export function ConversaAnterior({ anterior, renderItem }: { anterior: ConversaCrm; renderItem: (i: ItemConversa, k: number) => ReactNode }) {
  const [aberta, setAberta] = useState(true)
  const mensagens = anterior.itens.filter((i) => i.tipo === 'mensagem').length
  return (
    <section aria-label={`Conversa anterior, em ${nomeSetor(anterior.setor)}`} data-conversa-anterior={anterior.id} className="flex flex-col gap-3">
      <button type="button" aria-expanded={aberta} onClick={() => setAberta((v) => !v)} className="bg-sunken/70 hover:bg-sunken flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-xs">
        <ArrowsLeftRightIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          Antes, em {nomeSetor(anterior.setor)}
          {anterior.responsavel ? `, com ${anterior.responsavel}` : ''}: {mensagens} {mensagens === 1 ? 'mensagem' : 'mensagens'}, só para leitura
        </span>
        <CaretDownIcon className={cn('size-3 shrink-0 transition-transform', !aberta && '-rotate-90')} aria-hidden />
      </button>
      {aberta && <div className="flex flex-col gap-3 opacity-80">{anterior.itens.map(renderItem)}</div>}
    </section>
  )
}

/**
 * Transferir a outro setor sem trocar de número (A.6). O padrão é continuar no
 * mesmo número; a pessoa vê exatamente o que o cliente recebe antes de confirmar.
 */
export function GavetaTransferir({ c, setor, numeros, responsavel, onFechar, onConfirmar }: { c: ConversaCrm; setor: SetorIntegrante; numeros: CanalNumero[]; /** Quem cuida do cliente no destino. */ responsavel?: string; onFechar: () => void; onConfirmar: (op: { manter_numero: boolean; avisar: boolean; motivo: string }) => void }) {
  const [manter, setManter] = useState(true)
  const [avisar, setAvisar] = useState(true)
  const [motivo, setMotivo] = useState('')
  const atual = numeroDaConversa(c, numeros)
  const proprio = numeroProprioDe(setor, numeros)
  // Só há o que escolher quando o setor tem um número dele, no ar, e a conversa já corre em outro.
  const escolhe = !c.no_fluxo && !!atual && !!proprio && proprio.id !== atual.id
  const foraDoAtual = !!atual && atual.modo === 'compartilhado' && !atual.setores_atendidos.includes(setor)
  const aviso = avisoDeTransferencia(setor, { manter_numero: manter || !escolhe, numeroDoSetor: proprio?.numero })
  const semEnvio = !!atual && !numeroNoAr(atual)
  return (
    <GavetaFormulario aberta onFechar={onFechar} titulo={`Transferir para ${nomeSetor(setor)}`} descricao={`${responsavel ? `${responsavel} cuida deste cliente lá.` : 'Ainda não há quem cuide deste cliente lá: a conversa entra na fila do setor.'} O histórico e as notas vão junto.`} acao={avisar && !semEnvio ? 'Transferir e avisar o cliente' : 'Transferir'} onAcao={() => onConfirmar({ manter_numero: manter || !escolhe, avisar: avisar && !semEnvio, motivo })}>
      {escolhe && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium">Por qual número segue</legend>
          {[
            { v: true, titulo: `Continuar no ${atual.numero}`, texto: 'O cliente não precisa mudar nada.' },
            { v: false, titulo: `Passar ao ${proprio.numero}`, texto: `É o número do ${nomeSetor(setor)}. O cliente precisa escrever lá.` },
          ].map((o) => (
            <label key={String(o.v)} className={cn('bg-raised flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm', manter === o.v ? 'border-foreground' : 'border-border')}>
              <input type="radio" name="numero" checked={manter === o.v} onChange={() => setManter(o.v)} className="accent-foreground mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="block font-medium break-words">{o.titulo}</span>
                <span className="text-muted-foreground block text-xs">{o.texto}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {foraDoAtual && manter && (
        <Aviso tom="neutro">
          O {nomeSetor(setor)} não está entre os setores do {atual.numero}. A conversa segue por ele mesmo assim; as novas continuam indo aos setores da lista.
        </Aviso>
      )}
      <Interruptor ligado={avisar && !semEnvio} desabilitado={semEnvio} onMudar={setAvisar} rotulo="Avisar o cliente" detalhe={semEnvio ? 'O número está fora do ar: o aviso não sai agora.' : undefined} />
      {avisar && !semEnvio && (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{c.pessoa.nome.split(' ')[0]} recebe</span>
          <p data-previa-transferencia className="bg-secondary text-secondary-foreground w-fit max-w-full rounded-lg rounded-tr-sm px-3 py-2 text-sm break-words">
            {aviso}
          </p>
        </div>
      )}
      <Campo rotulo="Motivo (opcional)" ajuda="Só a equipe vê.">
        {(id) => <CampoArea id={id} valor={motivo} onMudar={setMotivo} linhas={2} placeholder="Ex.: a dúvida é da folha, não do imposto" />}
      </Campo>
    </GavetaFormulario>
  )
}

/** O número da conversa está fora do ar: por que não envia e o que fazer. */
export function AvisoForaDoAr({ numero, onVerNumeros }: { numero: CanalNumero; onVerNumeros: () => void }) {
  return (
    <div role="alert" className="bg-destructive/10 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-3 py-2 text-xs">
      <WarningIcon weight="fill" className="text-destructive size-4 shrink-0" aria-hidden />
      <span className="min-w-0 grow basis-40">
        O {numero.numero} {numero.estado === 'desconectada' ? 'está desligado' : 'caiu'}: nada sai pelo WhatsApp até reconectar. Dá para responder por e-mail ou deixar uma nota.
      </span>
      <Button size="sm" variant="outline" className="h-7 rounded-full px-2.5 text-xs" onClick={onVerNumeros}>
        Abrir Números
      </Button>
    </div>
  )
}

