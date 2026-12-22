import { FlaskIcon, UsersThreeIcon, WarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { BarraUso, Caixa, TituloBloco } from '@/components/compostos/blocos'
import { usePode } from '@/components/kit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto, GavetaFormulario, Interruptor } from '@/components/ui/formulario'
import { cn } from '@/lib/utils'
import { registrar } from '@/nucleo/repositorios'
import { EnvioPorCategoria } from '../crm/numero-unico/EnvioPorCategoria'
import { useCfgAtendimento } from '../crm/s05/config'
import { reais } from './comum-s09'

/**
 * Blocos novos de Configurações › Integrantes (S09-T06): envio ao
 * cliente por categoria (04, A.11; no lugar da liberação da D-33), clientes-piloto
 * (D-31), modo simulação (D-30) e o teto de gasto que cai para uma pessoa
 * sem deixar o cliente mudo (D-32).
 */

export function LiberacaoAtendimento() {
  const loja = useLoja()
  const { usuario } = useSessao()
  const pode = usePode('integrante.configurar')
  // A lista de clientes é a mesma de CRM › Números (`cfg.pilotos`); aqui mora o interruptor.
  const [cfgAtend, setCfgAtend] = useCfgAtendimento()
  const [pilotos, setPilotos] = usePersistente<{ ligado: boolean; clientes: string[] }>('s09:int:pilotos', { ligado: true, clientes: [] })
  const [simulacao, setSimulacao] = usePersistente<boolean>('s09:int:simulacao', false)
  const [editandoPilotos, setEditandoPilotos] = useState(false)
  const nomes = cfgAtend.pilotos.map((id) => loja.clientes.find((c) => c.id === id)?.nome).filter(Boolean)

  return (
    <>
      {simulacao && (
        <p className="bg-warning/15 flex items-center gap-2 rounded-lg px-3 py-2 text-sm" role="status">
          <FlaskIcon className="size-4 shrink-0" /> Modo simulação ligado: a equipe testa os integrantes sem gravar nada nem enviar ao cliente.
        </p>
      )}
      {/* A-5: os dois interruptores do escritório lado a lado, da mesma altura; o envio por categoria embaixo, em largura inteira. */}
      <div className="grid gap-4 md:grid-cols-2">
        <Caixa>
          <TituloBloco
            descricao="No começo, a mensagem que sai sozinha vai só a eles (D-31). Para os outros, uma pessoa aprova no cartão. A triagem do número compartilhado atende todos."
            acao={
              pode && (
                <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setEditandoPilotos(true)}>
                  <UsersThreeIcon /> Escolher
                </Button>
              )
            }
          >
            Clientes-piloto
          </TituloBloco>
          <Interruptor ligado={pilotos.ligado} desabilitado={!pode} onMudar={(v) => setPilotos({ ...pilotos, ligado: v })} rotulo="Só com os clientes-piloto" detalhe={pilotos.ligado ? (nomes.length ? nomes.join(', ') : 'nenhum escolhido: nada sai sozinho') : 'desligado: o automático vale para todos os clientes'} />
        </Caixa>
        <Caixa>
          <TituloBloco descricao="Para treinar a equipe: os integrantes respondem e preparam, mas nada é gravado nem enviado (D-30).">Modo simulação</TituloBloco>
          <Interruptor
            ligado={simulacao}
            desabilitado={!pode}
            onMudar={(v) => {
              setSimulacao(v)
              registrar(`${usuario.nome} ${v ? 'ligou' : 'desligou'} o modo simulação dos integrantes`, 'integrante.configurar')
              loja.toast(v ? 'Modo simulação ligado para a equipe.' : 'Modo simulação desligado: os integrantes voltam a gravar e preparar envios.')
            }}
            rotulo="Ligar o modo simulação"
            detalhe="Cada tela mostra uma faixa “simulação” enquanto estiver ligado."
          />
        </Caixa>
      </div>
      <Caixa>
        <TituloBloco descricao="Escolha, para cada tipo de mensagem, se uma pessoa aprova no cartão ou se ela sai sozinha. Todas começam no cartão.">Envio ao cliente</TituloBloco>
        <EnvioPorCategoria />
      </Caixa>
      {editandoPilotos && (
        <GavetaFormulario aberta onFechar={() => setEditandoPilotos(false)} titulo="Clientes-piloto" descricao="Escolha os clientes com quem a IA pode falar no começo." acao="Salvar" onAcao={() => setEditandoPilotos(false)}>
          <div className="flex flex-wrap gap-1.5">
            {loja.clientes.map((c) => {
              const on = cfgAtend.pilotos.includes(c.id)
              return (
                <button key={c.id} type="button" aria-pressed={on} onClick={() => setCfgAtend((x) => ({ ...x, pilotos: on ? x.pilotos.filter((k) => k !== c.id) : [...x.pilotos, c.id] }))} className={cn('cursor-pointer rounded-full border px-3 py-1 text-xs', on ? 'border-foreground/30 bg-raised font-medium' : 'text-muted-foreground')}>
                  {c.nome}
                </button>
              )
            })}
          </div>
        </GavetaFormulario>
      )}
    </>
  )
}

/** Teto de gasto do escritório (02, 11.2; D-32): ao chegar, o integrante para e a conversa do cliente cai para uma pessoa. */
export function TetoEscritorio() {
  const loja = useLoja()
  const { usuario } = useSessao()
  const pode = usePode('integrante.configurar')
  const [teto, setTeto] = usePersistente('s09:int:teto', { valor: 2400, gasto: 1612.4, caiParaPessoa: true, atingido: false })
  const [editando, setEditando] = useState(false)
  const [v, setV] = useState(String(teto.valor))
  const simular = () => {
    setTeto({ ...teto, gasto: teto.valor, atingido: true })
    loja.avisar({ para: [usuario.id], tipo: 'sistema', titulo: 'Teto de IA do escritório atingido', detalhe: teto.caiParaPessoa ? 'as conversas de clientes caíram para o responsável humano de cada setor' : 'os integrantes pararam até o próximo mês', destino: { modulo: 'config', aba: 'integrantes' } })
    loja.toast(teto.caiParaPessoa ? 'Teto atingido: nenhum cliente fica sem resposta, as conversas foram para as pessoas responsáveis.' : 'Teto atingido: os integrantes pararam.')
  }
  return (
    <Caixa>
      <TituloBloco
        descricao="O limite de gasto com IA do escritório no mês, por cima dos limites de cada pessoa."
        acao={
          pode && (
            <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setEditando(true)}>
              Editar
            </Button>
          )
        }
      >
        Teto do escritório
      </TituloBloco>
      <BarraUso rotulo="Gasto de IA no mês" usado={Math.round(teto.gasto)} total={teto.valor} />
      <p className="text-muted-foreground text-xs">
        {reais(teto.gasto)} de {reais(teto.valor)}
      </p>
      <Interruptor ligado={teto.caiParaPessoa} desabilitado={!pode} onMudar={(x) => setTeto({ ...teto, caiParaPessoa: x })} rotulo="Ao atingir, a conversa cai para uma pessoa" detalhe="O cliente nunca fica sem resposta: vai para o responsável do setor (D-32)." />
      {teto.atingido ? (
        <p className="text-warning-text flex items-center gap-1.5 text-sm">
          <WarningIcon className="size-4" /> Teto atingido.{' '}
          <button type="button" className="cursor-pointer underline" onClick={() => setTeto({ ...teto, gasto: 1612.4, atingido: false })}>
            Voltar ao normal
          </button>
        </p>
      ) : (
        pode && (
          <Button size="sm" variant="outline" className="w-fit rounded-full" onClick={simular}>
            Simular teto atingido
          </Button>
        )
      )}
      {editando && (
        <GavetaFormulario
          aberta
          onFechar={() => setEditando(false)}
          titulo="Teto de IA do escritório"
          descricao="Vale para o mês corrente; zera no dia 1º."
          acao="Salvar"
          acaoDesabilitada={!(Number(v) > 0)}
          onAcao={() => {
            setTeto({ ...teto, valor: Number(v) })
            setEditando(false)
          }}
        >
          <Campo rotulo="Teto em reais">{(id) => <CampoTexto id={id} valor={v} onMudar={setV} mono />}</Campo>
          <Badge variant="outline">gasto atual {reais(teto.gasto)}</Badge>
        </GavetaFormulario>
      )}
    </Caixa>
  )
}
