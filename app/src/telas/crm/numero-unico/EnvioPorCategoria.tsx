import { PaperclipIcon } from '@phosphor-icons/react'
import { useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Aviso, usePode } from '@/components/kit'
import { Segmentado } from '@/components/ui/formulario'
import { cn } from '@/lib/utils'
import { registrar } from '@/nucleo/repositorios'
import { anexoDoEnvio, categoriasEnvio, exemploEnvio, modoDe, rotuloModoEnvio, textoDoEnvio, useEnvio, type CategoriaEnvio, type ModoEnvio } from './envio'
import { usePilotos } from './pilotos'

const SEM_PILOTOS = 'Escolha antes os clientes-piloto.'

const explica: Record<ModoEnvio, string> = {
  cartao: 'o integrante prepara e uma pessoa aprova',
  automatico: 'sai sozinha para os clientes-piloto; para os outros, vai no cartão',
  desligado: 'não vai mensagem ao cliente',
}

/** Uma categoria de mensagem e o modo de envio dela, com o texto que o cliente recebe. */
export function LinhaCategoriaEnvio({ categoria: c, modo, onMudar, desabilitado, semPilotos, className }: { categoria: CategoriaEnvio; modo: ModoEnvio; onMudar: (m: ModoEnvio) => void; desabilitado?: boolean; /** Sem a lista de clientes-piloto, o automático não pode ser escolhido. */ semPilotos?: boolean; className?: string }) {
  const args = { ...exemploEnvio, categoria: c.id }
  const anexo = anexoDoEnvio(args)
  return (
    <div data-categoria-envio={c.id} data-modo={modo} className={cn('flex flex-wrap items-start gap-x-4 gap-y-2 py-3', className)}>
      <div className="min-w-0 grow basis-60">
        <p className="text-sm font-medium break-words">{c.nome}</p>
        <p className="text-muted-foreground text-xs break-words">{c.grupo === 'aviso' ? `Quando ${c.quando}` : c.quando}</p>
        <p className={cn('text-muted-foreground mt-1 border-l pl-2.5 text-xs break-words', modo === 'desligado' && 'opacity-60')}>
          {textoDoEnvio(args) || c.modelo}
          {anexo && (
            <span className="mt-0.5 flex items-center gap-1">
              <PaperclipIcon className="size-3.5 shrink-0" aria-label="Anexo" /> <span className="min-w-0 break-all">{anexo}</span>
            </span>
          )}
        </p>
      </div>
      <div className={cn('flex min-w-0 flex-col gap-1', desabilitado && 'pointer-events-none opacity-60')} aria-disabled={desabilitado || undefined} inert={desabilitado || undefined}>
        <Segmentado rotulo={`Envio de ${c.nome}`} valor={modo} onMudar={onMudar} opcoes={(Object.keys(rotuloModoEnvio) as ModoEnvio[]).map((m) => ({ valor: m, rotulo: rotuloModoEnvio[m], impedida: m === 'automatico' && semPilotos ? SEM_PILOTOS : undefined }))} />
        <span className="text-muted-foreground px-1 text-xs">{explica[modo]}</span>
      </div>
    </div>
  )
}

/**
 * Envio ao cliente por categoria (04, A.11): a mesma configuração aparece em
 * Configurações › Integrantes e em CRM › Números. Só o Administrador muda.
 */
export function EnvioPorCategoria() {
  const [cfg, setCfg] = useEnvio()
  const pode = usePode('integrante.configurar')
  const pilotos = usePilotos()
  const loja = useLoja()
  const { usuario } = useSessao()
  const mudar = (c: CategoriaEnvio, m: ModoEnvio) => {
    const antes = modoDe(cfg, c.id)
    if (antes === m || (m === 'automatico' && !pilotos.definida)) return
    setCfg((x) => ({ ...x, [c.id]: m }))
    registrar(`${usuario.nome} mudou o envio de “${c.nome}” de ${rotuloModoEnvio[antes].toLowerCase()} para ${rotuloModoEnvio[m].toLowerCase()}`, 'integrante.configurar', { setor_id: c.setor })
    loja.toastDesfazer(`${c.nome}: ${m === 'automatico' ? 'sai sozinha para os clientes-piloto' : explica[m]}`, () => setCfg((x) => ({ ...x, [c.id]: antes })))
  }
  return (
    <div className="flex flex-col gap-4">
      {!pilotos.definida && <Aviso tom="neutro">O automático só pode ser ligado depois que o escritório escolher os clientes-piloto, e vale só para eles.</Aviso>}
      {(['aviso', 'resposta'] as const).map((g) => (
        <section key={g} aria-label={g === 'aviso' ? 'Avisos do escritório' : 'Respostas a perguntas do cliente'}>
          <h4 className="text-muted-foreground text-xs">{g === 'aviso' ? 'O escritório avisa' : 'O cliente pergunta e a resposta já está no sistema'}</h4>
          <ul className="divide-border/70 divide-y">
            {categoriasEnvio
              .filter((c) => c.grupo === g)
              .map((c) => (
                <li key={c.id}>
                  <LinhaCategoriaEnvio categoria={c} modo={modoDe(cfg, c.id)} desabilitado={!pode} semPilotos={!pilotos.definida} onMudar={(m) => mudar(c, m)} />
                </li>
              ))}
          </ul>
        </section>
      ))}
      <p className="text-muted-foreground text-xs">O que não está nesta lista sempre pede a aprovação de uma pessoa. A conversa da triagem não: ali o integrante só descobre o assunto, sem dar valor, prazo nem parecer.</p>
    </div>
  )
}
