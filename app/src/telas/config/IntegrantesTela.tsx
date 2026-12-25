import { BrainIcon, CheckIcon, ShareNetworkIcon, TrashIcon, WarningIcon, XIcon } from '@phosphor-icons/react'
import { usePersistente } from '@/ambiente/loja'
import { BotaoAlternar, BotaoIr } from '@/ambiente/interface'
import { useState } from 'react'
import { Caixa, Propriedade, TituloBloco } from '@/components/compostos/blocos'
import { DuasPilhas } from '@/components/kit/duas-pilhas'
import { EstadoVazio, ListaComTeto, ValorEditavel } from '@/components/kit'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Campo, CampoEscolha, CampoTexto, Fichas, GavetaFormulario, Interruptor } from '@/components/ui/formulario'
import { Orb } from '@/components/ui/orb'
import { criadosPorUsuarios, integrantesPadraoCfg, limitesUsuario as limitesIniciais, memoriaParaRevisar, modelosIntegrante as modelosIniciais, perguntasPromocao, sozinhoFiscal, type IntegrantePadraoCfg } from '@/dados/configuracoes'
import { useAparencia } from '@/hooks/useAparencia'
import { cn } from '@/lib/utils'
import { plural } from '@/telas/financeiro/comum'
import { CabecalhoConfig } from './EscritorioTela'
import { LiberacaoAtendimento, TetoEscritorio } from './integrantes-s09'

const nomeCanal = {
  chat: 'no chat',
  central: 'na central de avisos',
  whatsapp_do_dono: 'no WhatsApp do dono',
}
const canais = [
  { valor: 'chat', rotulo: 'Chat' },
  { valor: 'central', rotulo: 'Central de avisos' },
  { valor: 'whatsapp_do_dono', rotulo: 'WhatsApp do dono' },
]
const opcoesDe = (xs: string[]) => xs.map((x) => ({ valor: x, rotulo: x }))

/**
 * Configurações › Integrantes (Fundações 9; subplano 02): o time padrão por
 * setor (ligar, instruções do escritório, canal de aviso), a lista "faz
 * sozinho" de cada setor (vem cheia; o Administrador só tira), perguntas de
 * promoção, limites por usuário, modelos publicados, memória do escritório a
 * revisar e os integrantes criados pelas pessoas.
 */
export function IntegrantesTela() {
  const aparencia = useAparencia()
  const [padrao, setPadrao] = usePersistente('cfg.int.padrao', integrantesPadraoCfg)
  const mudarPadrao = (setor: IntegrantePadraoCfg['setor'], p: Partial<IntegrantePadraoCfg>) => setPadrao((xs) => xs.map((x) => (x.setor === setor ? { ...x, ...p } : x)))
  const [sozinho, setSozinho] = useState<IntegrantePadraoCfg | null>(null)
  const [perguntas, setPerguntas] = usePersistente('cfg.int.perguntas', 
    perguntasPromocao.map((p) => ({
      ...p,
      decisao: undefined as string | undefined,
    })),
  )
  const [limites, setLimites] = usePersistente('cfg.int.limites', limitesIniciais)
  const mudarLimites = (p: Partial<typeof limitesIniciais>) => setLimites((x) => ({ ...x, ...p }))
  const [modelos, setModelos] = usePersistente('cfg.int.modelos', modelosIniciais)
  const [publicando, setPublicando] = useState(false)
  const [memoria, setMemoria] = usePersistente('cfg.int.memoria', 
    memoriaParaRevisar.map((m) => ({
      ...m,
      decisao: undefined as string | undefined,
    })),
  )

  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-4 pt-1">
        <CabecalhoConfig titulo="Integrantes" sub="O time de agentes do escritório. Um integrante nunca vê nem faz mais do que a pessoa dona dele." />

        {perguntas.some((p) => !p.decisao) && (
          <Caixa className="ring-warning/40 ring-1">
            <TituloBloco descricao="Quando um integrante acerta sempre numa atividade reversível, ele pergunta uma vez. Um sim vale para sempre no escritório; um não silencia por 90 dias.">Perguntas para você</TituloBloco>
            <ListaComTeto
              teto={3}
              itens={perguntas.filter((p) => !p.decisao)}
              chave={(p) => p.id}
              titulo="Perguntas para você"
              vazio={null}
              render={(p) => {
                const t = aparencia({ setor: 'fiscal' })
                return (
                  <div className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0">
                    <Orb cor={t.cor} corOlhos={t.corOlhos} estado="precisa_de_voce" tamanho={32} cutucavel={false} extras={false} />
                    <span className="min-w-0 grow basis-40 text-sm">
                      <span className="block">
                        {p.integrante}: posso passar a fazer <strong className="font-medium">{p.atividade}</strong> sozinho?
                      </span>
                      <span className="text-muted-foreground block text-xs">{p.base} · reversível · você pode rebaixar a qualquer momento</span>
                    </span>
                    <Button size="sm" className="rounded-full" onClick={() => setPerguntas((xs) => xs.map((x) => (x.id === p.id ? { ...x, decisao: 'sim' } : x)))}>
                      <CheckIcon /> Sim
                    </Button>
                    <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setPerguntas((xs) => xs.map((x) => (x.id === p.id ? { ...x, decisao: 'não' } : x)))}>
                      Agora não
                    </Button>
                  </div>
                )
              }}
            />
          </Caixa>
        )}

        <Caixa>
          <TituloBloco descricao="Cada pessoa com o setor tem o seu, com memória e fila próprias. Desligar pausa os de todos. Nome e cor ficam no Tema; o que o integrante faz por padrão e o que nunca faz (transmitir, pagar e assinar sempre passam por uma pessoa) é fixo da plataforma. Aqui: as regras do escritório para o setor, que valem antes das instruções de cada pessoa, e onde ele avisa.">
            Time padrão por setor
          </TituloBloco>
          <ul className="divide-border/70 flex flex-col divide-y">
            {padrao.map((p) => {
              const t = aparencia({ setor: p.setor })
              return (
                <li key={p.setor} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5', !p.ligado && 'text-muted-foreground grayscale')}>
                  <Orb cor={t.cor} corOlhos={t.corOlhos} tamanho={30} cutucavel={false} extras={false} />
                  <span className="min-w-0 grow basis-40">
                    <span className="block text-sm font-medium">{t.nome}</span>
                    <span className="text-muted-foreground block text-xs">
                      faz sozinho {p.sozinho} · prepara {p.prepara} · organiza {p.organiza} · avisa{' '}
                      <ValorEditavel rotulo={`Onde ${t.nome} avisa`} valor={p.canal} config={{ tipo: 'escolha', opcoes: canais, outra: false }} formatar={(v) => nomeCanal[v as IntegrantePadraoCfg['canal']]} onMudar={(v) => mudarPadrao(p.setor, { canal: v as IntegrantePadraoCfg['canal'] })} />
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      regras do escritório:{' '}
                      <ValorEditavel
                        rotulo={`Regras do escritório para ${t.nome}`}
                        valor={p.instrucoesEscritorio}
                        vazio="nenhuma"
                        config={{ tipo: 'texto', multilinha: true, placeholder: 'Vale para todos os integrantes do setor' }}
                        formatar={(v) => (v ? `“${v}”` : '')}
                        onMudar={(v) => mudarPadrao(p.setor, { instrucoesEscritorio: v.trim() })}
                      />
                    </span>
                  </span>
                  <span className="flex items-center gap-1">
                    {p.setor !== 'geral' && (
                      <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setSozinho(p)}>
                        Faz sozinho
                      </Button>
                    )}
                    <Interruptor ocultarRotulo rotulo={`${t.nome} ligado`} ligado={p.ligado} onMudar={(v) => setPadrao((xs) => xs.map((x) => (x.setor === p.setor ? { ...x, ligado: v } : x)))} desabilitado={p.setor === 'geral'} />
                  </span>
                </li>
              )
            })}
          </ul>
        </Caixa>

        <DuasPilhas
          esquerda={
            <Caixa>
              <TituloBloco descricao="Tetos por pessoa, somando os integrantes dela; o integrante para e avisa ao chegar. A pessoa vê só a porcentagem; tokens e custo, só Gestor e Administrador.">Limites</TituloBloco>
              <dl className="divide-border/70 flex flex-col divide-y">
                <Propriedade rotulo="Uso de IA por mês">
                  <ValorEditavel rotulo="Uso de IA por mês" valor={limites.tokensMes} config={{ tipo: 'escolha', opcoes: opcoesDe(['2 mi por usuário', '4 mi por usuário', '8 mi por usuário', 'sem teto (dentro do plano)']), outra: false }} onMudar={(v) => mudarLimites({ tokensMes: v })} />
                </Propriedade>
                <Propriedade rotulo="Custo por mês">
                  <ValorEditavel rotulo="Custo por mês" valor={limites.custoMes} config={{ tipo: 'escolha', opcoes: opcoesDe(['R$ 90,00 por usuário', 'R$ 180,00 por usuário', 'R$ 360,00 por usuário']), outra: false }} onMudar={(v) => mudarLimites({ custoMes: v })} />
                </Propriedade>
                <Propriedade rotulo="Integrantes próprios">
                  até <ValorEditavel rotulo="Integrantes próprios por pessoa" valor={limites.integrantesPorUsuario} config={{ tipo: 'numero', min: 0, max: 8 }} className="tabular-nums" onMudar={(v) => mudarLimites({ integrantesPorUsuario: v })} /> por pessoa
                </Propriedade>
                <Propriedade rotulo="Tarefas em paralelo">
                  <ValorEditavel rotulo="Tarefas em paralelo por integrante" valor={limites.concorrencia} config={{ tipo: 'numero', min: 1, max: 4 }} className="tabular-nums" onMudar={(v) => mudarLimites({ concorrencia: v })} /> por integrante
                </Propriedade>
                <Propriedade rotulo="Jobs fora do horário">
                  <ValorEditavel
                    rotulo="Jobs fora do horário do escritório"
                    valor={limites.jobsForaHorario}
                    config={{
                      tipo: 'escolha',
                      outra: false,
                      opcoes: [
                        { valor: 'só com aprovação', rotulo: 'Só com aprovação' },
                        { valor: 'liberado', rotulo: 'Liberado' },
                        { valor: 'nunca', rotulo: 'Nunca' },
                      ],
                    }}
                    formatar={(v) => v}
                    onMudar={(v) => mudarLimites({ jobsForaHorario: v })}
                  />
                </Propriedade>
              </dl>
            </Caixa>
          }
          direita={
            <Caixa>
              <TituloBloco
                acao={
                  <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setPublicando(true)}>
                    <ShareNetworkIcon /> Publicar modelo
                  </Button>
                }
                descricao="Um integrante bem ajustado vira modelo para os outros. Não leva memória, clientes nem credenciais."
              >
                Modelos do escritório
              </TituloBloco>
              <ListaComTeto
                teto={5}
                itens={modelos}
                chave={(m) => m.id}
                titulo="Modelos do escritório"
                vazio={<EstadoVazio titulo="Nenhum modelo publicado" descricao="Publique um integrante bem ajustado para os outros usarem." compacto />}
                classeLista="flex flex-col gap-2 text-sm"
                render={(m) => (
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1">
                      <span className="block">
                        {m.nome} <span className="text-muted-foreground text-xs">v{m.versao}</span>
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {m.setores} · de {m.autor} · {plural(m.instancias, 'pessoa usa', 'pessoas usam')}
                      </span>
                    </span>
                  </div>
                )}
              />
            </Caixa>
          }
        />

        <Caixa>
          <TituloBloco descricao="O que os integrantes aprenderam e vale para todos do setor. Já está valendo; você confirma ou apaga.">Memória do escritório para revisar</TituloBloco>
          <ListaComTeto
            teto={6}
            itens={memoria}
            chave={(m) => m.id}
            titulo="Memória do escritório para revisar"
            vazio={<EstadoVazio titulo="Nada para revisar" descricao="O que os integrantes aprenderem para todos aparece aqui." compacto />}
            render={(m) => (
              <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5', m.decisao && 'text-muted-foreground grayscale')}>
                <BrainIcon className="text-muted-foreground size-5 shrink-0" />
                <span className="min-w-0 grow basis-40 text-sm">
                  <span className="block">{m.regra}</span>
                  <span className="text-muted-foreground block text-xs">
                    {m.setor} · {m.escrita} · origem: {m.origem}
                  </span>
                  {m.alerta && (
                    <span className="text-warning-text flex items-center gap-1 text-xs">
                      <WarningIcon className="size-3.5" /> {m.alerta}
                    </span>
                  )}
                </span>
                {m.decisao ? (
                  <Badge variant={m.decisao === 'confirmada' ? 'sucesso' : 'outline'}>{m.decisao}</Badge>
                ) : (
                  <span className="flex gap-1">
                    <Button size="sm" variant="outline" className="rounded-full" onClick={() => setMemoria((xs) => xs.map((x) => (x.id === m.id ? { ...x, decisao: 'confirmada' } : x)))}>
                      <CheckIcon /> Confirmar
                    </Button>
                    <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setMemoria((xs) => xs.map((x) => (x.id === m.id ? { ...x, decisao: 'apagada' } : x)))}>
                      <TrashIcon /> Apagar
                    </Button>
                  </span>
                )}
              </div>
            )}
          />
        </Caixa>

        <LiberacaoAtendimento />
        <TetoEscritorio />

        <Caixa>
          <TituloBloco descricao="Criados por cada pessoa no Time. Novos ficam 14 dias em observação: o que fariam sozinhos vira cartão.">Criados pelas pessoas</TituloBloco>
          <ul className="flex flex-col gap-2 text-sm">
            {criadosPorUsuarios.map((c, i) => (
              <li key={`${i}-${c.nome}`} className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 grow basis-40">
                  {c.nome}{' '}
                  <span className="text-muted-foreground">
                    · de {c.dono} · {c.setores} · {c.situacao} · {c.custo}
                  </span>
                </span>
                <span data-leitura-livre className="contents">
                  <BotaoIr size="sm" variant="ghost" className="rounded-full" destino={{ modulo: 'timesheet', aba: 'equipe' }}>
                    Ver sessões
                  </BotaoIr>
                </span>
                <BotaoAlternar size="sm" variant="ghost" className="rounded-full" rotulos={['Pausar', 'Retomar']} textos={[`${c.nome} pausado: não roda jobs nem gatilhos; o chat continua respondendo.`, `${c.nome} retomado.`]} />
              </li>
            ))}
          </ul>
        </Caixa>
      </div>

      {sozinho && <FazSozinho p={sozinho} onFechar={() => setSozinho(null)} />}
      {publicando && (
        <PublicarModelo
          onFechar={() => setPublicando(false)}
          onPublicar={(nome, setores) => {
            setModelos((xs) => [
              ...xs,
              {
                id: `mi${Date.now()}`,
                nome,
                autor: 'Fernanda Lima',
                versao: 1,
                instancias: 0,
                setores,
              },
            ])
            setPublicando(false)
          }}
        />
      )}
    </AreaRolagem>
  )
}

/** Lista "faz sozinho" (Fundações 3.3; 02, 3.3): vem cheia com o que o mapa marca; o Administrador só tira. */
function FazSozinho({ p, onFechar }: { p: IntegrantePadraoCfg; onFechar: () => void }) {
  const aparencia = useAparencia()
  const [salva, setSalva] = usePersistente('cfg.int.lista', sozinhoFiscal)
  // Rascunho: "Cancelar" descarta de verdade; só "Salvar" grava.
  const [lista, setLista] = useState(salva)
  const [busca, setBusca] = useState('')
  const t = aparencia({ setor: p.setor })
  const visiveis = lista.filter((a) => !busca || `${a.id} ${a.nome}`.toLowerCase().includes(busca.toLowerCase()))
  return (
    <GavetaFormulario
      aberta
      largura="lg"
      onFechar={onFechar}
      titulo={`${t.nome}: o que faz sozinho`}
      descricao={`${plural(p.sozinho, 'atividade veio ligada', 'atividades vieram ligadas')} pelo mapa. As que transmitem, pagam ou assinam nunca entram aqui: nelas o integrante prepara e uma pessoa conclui.`}
      acao="Salvar"
      onAcao={() => {
        setSalva(lista)
        onFechar()
      }}
    >
      <CampoTexto valor={busca} onMudar={setBusca} placeholder="Buscar atividade (FIS-010, DAS…)" />
      <ul className="divide-border/70 flex flex-col divide-y">
        {visiveis.map((a) => (
          <li key={a.id} className="flex items-start gap-3 py-2.5">
            <span className="min-w-0 flex-1 text-sm">
              <span className="block">
                <code className="text-muted-foreground mr-1.5 text-xs">{a.id}</code>
                {a.nome}
              </span>
              {a.promovida && <span className="text-muted-foreground block text-xs">{a.promovida}</span>}
              {!a.ligado && <span className="text-muted-foreground block text-xs">tirada da lista: o integrante prepara e entrega o cartão</span>}
            </span>
            <Interruptor ocultarRotulo rotulo={`${a.id} sozinho`} ligado={a.ligado} onMudar={(v) => setLista((xs) => xs.map((x) => (x.id === a.id ? { ...x, ligado: v } : x)))} />
          </li>
        ))}
        {visiveis.length === 0 && (busca || p.sozinho === 0) && <li className="text-muted-foreground py-6 text-center text-sm">{busca ? `Nenhuma atividade com “${busca}”.` : 'Nada ligado: tudo o que o integrante prepara vai no cartão para uma pessoa.'}</li>}
        {!busca && p.sozinho > lista.length && (
          <li className="text-muted-foreground py-2.5 text-xs">
            {lista.length ? 'e mais ' : ''}
            {plural(p.sozinho - lista.length, 'atividade ligada', 'atividades ligadas')}
            {lista.length ? '…' : ' pelo mapa.'}
          </li>
        )}
      </ul>
    </GavetaFormulario>
  )
}

function PublicarModelo({ onFechar, onPublicar }: { onFechar: () => void; onPublicar: (nome: string, setores: string) => void }) {
  const [origem, setOrigem] = useState('Vigia do ISS (Fernanda Lima)')
  const [nome, setNome] = useState('Vigia do ISS')
  const [copia, setCopia] = useState(['persona', 'instruções', 'setores', 'ferramentas', 'gatilhos'])
  return (
    <GavetaFormulario
      aberta
      onFechar={onFechar}
      titulo="Publicar modelo de integrante"
      descricao="Outra pessoa instancia e o escopo é recalculado para ela. Versionado: quem usa decide se atualiza."
      acao="Publicar"
      acaoDesabilitada={!nome.trim()}
      onAcao={() => onPublicar(nome.trim(), 'Fiscal, Notas')}
    >
      <Campo rotulo="A partir de">{(id) => <CampoEscolha id={id} valor={origem} onMudar={setOrigem} opcoes={['Vigia do ISS (Fernanda Lima)', 'Fiscal de João Pereira'].map((x) => ({ valor: x, rotulo: x }))} />}</Campo>
      <Campo rotulo="Nome do modelo">{(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} />}</Campo>
      <Campo rotulo="Copia" ajuda="Nunca copia memória, clientes, credenciais nem limites.">
        {() => <Fichas rotulo="Copia" valores={copia} onMudar={setCopia} opcoes={['persona', 'instruções', 'setores', 'ferramentas', 'gatilhos'].map((x) => ({ valor: x, rotulo: x }))} />}
      </Campo>
      <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <XIcon className="size-3.5" /> memória · clientes · credenciais · limites
      </p>
    </GavetaFormulario>
  )
}
