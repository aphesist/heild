import { CheckIcon, PlusIcon, QuestionIcon, TrashIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Aviso, Busca, EstadoVazio, ListaComTeto, usePode, ValorEditavel } from '@/components/kit'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Campo, CampoArea, CampoTexto, GavetaFormulario } from '@/components/ui/formulario'
import { diaEHora } from '../remetente'
import { pedeDadoDoCliente, repetida, temDataOuValor, type PerguntaFrequente } from './perguntas'
import { usePerguntas } from './usePerguntas'
import { plural } from '@/lib/plural'

const TETO = 8
const NAO_ENTRA = 'Pede data, valor ou situação do cliente. Isso sai das outras respostas ou de uma pessoa, nunca daqui: mude a pergunta para poder aprovar.'

export interface AcoesBase {
  onCriar: (pergunta: string, resposta: string) => void
  onExemplos: () => void
  onMudar: (id: string, m: Partial<Pick<PerguntaFrequente, 'pergunta' | 'resposta'>>) => void
  onAprovar: (id: string) => void
  onTirar: (id: string) => void
}

/** A base de perguntas frequentes: escrever, corrigir no lugar e aprovar. Peça pura. */
export function BasePerguntasVista({ perguntas, podeEditar, podeAprovar, ...acoes }: { perguntas: PerguntaFrequente[]; podeEditar: boolean; /** Só Gestor ou Administrador. */ podeAprovar: boolean } & AcoesBase) {
  const [nova, setNova] = useState(false)
  const [busca, setBusca] = useState('')
  const rascunhos = perguntas.filter((p) => !p.aprovada).length
  const termo = busca.trim().toLowerCase()
  const mostradas = termo ? perguntas.filter((p) => `${p.pergunta} ${p.resposta}`.toLowerCase().includes(termo)) : perguntas

  return (
    <section aria-label="Base de perguntas" className="bg-sunken flex min-w-0 flex-col gap-2 rounded-lg p-3" data-base-perguntas={perguntas.length}>
      <Aviso tom="neutro" className="bg-raised">
        O cliente recebe a resposta aprovada, palavra por palavra. Aqui não entra data, valor nem situação de cliente: isso sai das outras respostas.
      </Aviso>
      {perguntas.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground min-w-0 grow basis-40 text-xs">
            {plural(perguntas.length - rascunhos, 'aprovada', 'aprovadas')}
            {rascunhos > 0 && `, ${rascunhos} em rascunho`}
          </p>
          {perguntas.length > TETO && <Busca valor={busca} onMudar={setBusca} rotulo="Buscar na base" placeholder="Buscar pergunta" className="grow basis-48 sm:max-w-64" />}
          {podeEditar && (
            <Button size="sm" variant="outline" className="rounded-full" onClick={() => setNova(true)}>
              <PlusIcon /> Nova pergunta
            </Button>
          )}
        </div>
      )}
      <ListaComTeto
        itens={mostradas}
        teto={TETO}
        titulo="Base de perguntas"
        chave={(p) => p.id}
        render={(p) => <LinhaPergunta p={p} base={perguntas} podeEditar={podeEditar} podeAprovar={podeAprovar} {...acoes} />}
        vazio={
          termo ? (
            <EstadoVazio compacto titulo="Nenhuma pergunta com esse texto" />
          ) : (
            <EstadoVazio
              compacto
              icone={QuestionIcon}
              titulo="Nenhuma pergunta na base"
              descricao={`Escreva o que os clientes mais perguntam e a resposta do escritório. Enquanto não houver uma aprovada, uma pessoa responde.${podeEditar ? '' : ' Quem escreve é a equipe de Gestão e Atendimento.'}`}
              acao={
                podeEditar ? (
                  <span className="flex flex-wrap justify-center gap-2">
                    <Button size="sm" className="rounded-full" onClick={() => setNova(true)}>
                      <PlusIcon /> Escrever a primeira
                    </Button>
                    <Button size="sm" variant="ghost" className="rounded-full" onClick={acoes.onExemplos}>
                      Começar com 3 exemplos
                    </Button>
                  </span>
                ) : undefined
              }
            />
          )
        }
      />
      {nova && (
        <NovaPergunta
          base={perguntas}
          podeAprovar={podeAprovar}
          onFechar={() => setNova(false)}
          onCriar={(p, r) => {
            acoes.onCriar(p, r)
            setBusca('')
            setNova(false)
          }}
        />
      )}
    </section>
  )
}

function LinhaPergunta({ p, base, podeEditar, podeAprovar, onMudar, onAprovar, onTirar }: { p: PerguntaFrequente; base: PerguntaFrequente[]; podeEditar: boolean; podeAprovar: boolean } & AcoesBase) {
  const pede = pedeDadoDoCliente(p.pergunta)
  return (
    <div data-pergunta={p.id} data-situacao={p.aprovada ? 'aprovada' : 'rascunho'} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 text-sm">
      <div className="flex min-w-0 grow basis-60 flex-col gap-1">
        <p className="min-w-0 font-medium wrap-anywhere">
          <ValorEditavel
            rotulo="Pergunta"
            valor={p.pergunta}
            desabilitado={!podeEditar}
            desfazer={false}
            config={{ tipo: 'texto', validar: (v) => (!v.trim() ? 'Escreva a pergunta.' : repetida(base, v, p.id) ? 'Essa pergunta já está na base.' : null) }}
            onMudar={(v) => onMudar(p.id, { pergunta: v.trim() })}
          />
        </p>
        <p className="min-w-0 leading-relaxed wrap-anywhere whitespace-pre-wrap">
          <ValorEditavel rotulo="Resposta" valor={p.resposta} desabilitado={!podeEditar} desfazer={false} config={{ tipo: 'texto', multilinha: true, validar: (v) => (v.trim() ? null : 'Escreva a resposta.') }} onMudar={(v) => onMudar(p.id, { resposta: v.trim() })} />
        </p>
        <p className="text-muted-foreground text-xs wrap-anywhere">
          {p.aprovada ? `por ${p.aprovada.por}, ${diaEHora(p.aprovada.em)}` : podeAprovar ? 'Ninguém recebe até você aprovar.' : 'Ninguém recebe até um Gestor ou Administrador aprovar.'}
        </p>
        {pede ? <p className="text-warning-text text-xs">{NAO_ENTRA}</p> : !p.aprovada && temDataOuValor(p.resposta) && <p className="text-warning-text text-xs">Há data ou valor na resposta: só aprove se vale igual para todos os clientes.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {p.aprovada ? (
          <Badge variant="sucesso">
            <CheckIcon /> aprovada
          </Badge>
        ) : (
          <Badge variant="outline">rascunho</Badge>
        )}
        {!p.aprovada && podeAprovar && (
          <Button size="sm" className="rounded-full" disabled={pede} onClick={() => onAprovar(p.id)}>
            Aprovar
          </Button>
        )}
        {podeEditar && (
          <Button size="icon-sm" variant="ghost" className="rounded-full" aria-label={`Tirar da base: ${p.pergunta}`} onClick={() => onTirar(p.id)}>
            <TrashIcon />
          </Button>
        )}
      </div>
    </div>
  )
}

function NovaPergunta({ base, podeAprovar, onFechar, onCriar }: { base: PerguntaFrequente[]; podeAprovar: boolean; onFechar: () => void; onCriar: (pergunta: string, resposta: string) => void }) {
  const [pergunta, setPergunta] = useState('')
  const [resposta, setResposta] = useState('')
  const erro = repetida(base, pergunta) ? 'Essa pergunta já está na base.' : pedeDadoDoCliente(pergunta) ? 'Pede data, valor ou situação do cliente: isso sai das outras respostas.' : undefined
  return (
    <GavetaFormulario
      aberta
      onFechar={onFechar}
      titulo="Nova pergunta"
      descricao={podeAprovar ? 'Fica em rascunho até você aprovar na lista.' : 'Fica em rascunho até um Gestor ou Administrador aprovar.'}
      acao="Salvar rascunho"
      acaoDesabilitada={!pergunta.trim() || !resposta.trim() || !!erro}
      onAcao={() => onCriar(pergunta, resposta)}
    >
      <Campo rotulo="Pergunta" ajuda="Como o cliente costuma perguntar." erro={erro}>
        {(id) => <CampoTexto id={id} valor={pergunta} onMudar={setPergunta} placeholder="Como envio os documentos do mês?" />}
      </Campo>
      <Campo rotulo="Resposta" ajuda="O cliente recebe este texto como está. Tem que valer igual para todos.">
        {(id) => <CampoArea id={id} linhas={6} valor={resposta} onMudar={setResposta} />}
      </Campo>
    </GavetaFormulario>
  )
}

/** Na linha de "Pergunta frequente": quantas há e, aberta, a base inteira. */
export function BasePerguntas() {
  const b = usePerguntas()
  const [aberta, setAberta] = useState(false)
  const podeEditar = usePode('base_perguntas.salvar', { setor_id: 'gestao_atendimento' })
  const podeAprovar = usePode('base_perguntas.aprovar', { setor_id: 'gestao_atendimento' })
  const rascunhos = b.perguntas.length - b.aprovadas.length
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button size="sm" variant="outline" className="w-fit rounded-full" aria-expanded={aberta} onClick={() => setAberta((v) => !v)}>
          <QuestionIcon /> Base de perguntas ({b.perguntas.length})
        </Button>
        {!aberta && (rascunhos > 0 || !b.aprovadas.length) && (
          <span className="text-muted-foreground text-xs">{!b.aprovadas.length ? 'O automático pede ao menos uma pergunta aprovada.' : `${rascunhos} em rascunho, à espera de aprovação`}</span>
        )}
      </div>
      {aberta && <BasePerguntasVista perguntas={b.perguntas} podeEditar={podeEditar} podeAprovar={podeAprovar} onCriar={b.criar} onExemplos={b.comecarPelosExemplos} onMudar={b.mudar} onAprovar={b.aprovar} onTirar={b.tirar} />}
    </div>
  )
}
