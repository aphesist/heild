import { FlaskIcon, WarningIcon } from '@phosphor-icons/react'
import { useMemo } from 'react'
import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { BarraUso, Caixa, TituloBloco } from '@/components/compostos/blocos'
import { usePode, ValorEditavel } from '@/components/kit'
import { Button } from '@/components/ui/button'
import { Interruptor } from '@/components/ui/formulario'
import { registrar } from '@/nucleo/repositorios'
import { EnvioPorCategoria } from '../crm/numero-unico/EnvioPorCategoria'
import { usePilotos } from '../crm/numero-unico/pilotos'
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
  // A lista é a mesma de CRM › Números.
  const pilotos = usePilotos()
  // O valor editável compara por referência: a lista só muda de referência quando muda de conteúdo (senão renderiza sem parar).
  const chavePilotos = pilotos.ids.join('|')
  const idsPilotos = useMemo(() => (chavePilotos ? chavePilotos.split('|') : []), [chavePilotos])
  const [simulacao, setSimulacao] = usePersistente<boolean>('s09:int:simulacao', false)
  // Desfazer devolve a lista e as categorias que voltaram ao cartão por ela ter ficado vazia.
  const mudarPilotos = (novos: string[]) => {
    const antes = idsPilotos
    const voltaram = pilotos.definir(novos)
    const nomes = loja.clientes.filter((c) => novos.includes(c.id)).map((c) => c.nome)
    loja.toastDesfazer(`Clientes-piloto: ${resumoNomes(nomes) || 'nenhum'}`, () => pilotos.restaurar(antes, voltaram))
  }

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
          <TituloBloco descricao="A mensagem que sai sozinha vai só a eles (D-31). Para os outros, uma pessoa aprova no cartão. A triagem do número compartilhado atende todos.">Clientes-piloto</TituloBloco>
          <p className="min-w-0 text-sm break-words" data-pilotos>
            <ValorEditavel
              rotulo="Clientes-piloto"
              valor={idsPilotos}
              desabilitado={!pode}
              vazio="Nenhum escolhido: o envio automático não pode ser ligado."
              // O texto sai do valor recebido: o aviso mostra a lista nova, não a de antes da gravação.
              formatar={(v) => resumoNomes(loja.clientes.filter((c) => (v as string[]).includes(c.id)).map((c) => c.nome))}
              config={{ tipo: 'multipla', opcoes: loja.clientes.map((c) => ({ valor: c.id, rotulo: c.nome })), outra: false }}
              desfazer={false}
              onMudar={(v) => mudarPilotos(v as string[])}
              className="min-w-0"
            />
          </p>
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
    </>
  )
}

/** Com muitos pilotos, os três primeiros e a conta do resto (a lista toda está no seletor). */
const resumoNomes = (n: string[]) => (n.length > 3 ? `${n.slice(0, 3).join(', ')} e mais ${n.length - 3}` : n.join(', '))

/** Teto de gasto do escritório (02, 11.2; D-32): ao chegar, o integrante para e a conversa do cliente cai para uma pessoa. */
export function TetoEscritorio() {
  const loja = useLoja()
  const { usuario } = useSessao()
  const pode = usePode('integrante.configurar')
  const [teto, setTeto] = usePersistente('s09:int:teto', { valor: 2400, gasto: 1612.4, caiParaPessoa: true, atingido: false })
  const simular = () => {
    setTeto({ ...teto, gasto: teto.valor, atingido: true })
    loja.avisar({ para: [usuario.id], tipo: 'sistema', titulo: 'Teto de IA do escritório atingido', detalhe: teto.caiParaPessoa ? 'as conversas de clientes caíram para o responsável humano de cada setor' : 'os integrantes pararam até o próximo mês', destino: { modulo: 'config', aba: 'integrantes' } })
    loja.toast(teto.caiParaPessoa ? 'Teto atingido: nenhum cliente fica sem resposta, as conversas foram para as pessoas responsáveis.' : 'Teto atingido: os integrantes pararam.')
  }
  return (
    <Caixa>
      <TituloBloco descricao="O limite de gasto com IA do escritório no mês, por cima dos limites de cada pessoa.">Teto do escritório</TituloBloco>
      <BarraUso rotulo="Gasto de IA no mês" usado={Math.round(teto.gasto)} total={teto.valor} />
      <p className="text-muted-foreground flex flex-wrap items-baseline gap-x-1.5 text-xs">
        {reais(teto.gasto)} de
        <ValorEditavel rotulo="Teto de IA do mês" valor={teto.valor} desabilitado={!pode} config={{ tipo: 'dinheiro', min: 1 }} onMudar={(v) => setTeto({ ...teto, valor: v as number })} className="text-foreground tabular-nums" />
        · zera no dia 1º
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
    </Caixa>
  )
}
