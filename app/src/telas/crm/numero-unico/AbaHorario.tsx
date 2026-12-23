import { useEscritorioCfg } from '@/ambiente/configuracoes'
import { useLoja, usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { SeloDemonstracao, usePode, ValorEditavel } from '@/components/kit'
import { CabecalhoSecao, Interruptor } from '@/components/ui/formulario'
import { diasSemana, feriados as feriadosIniciais, horarios as horariosIniciais, type DiaSemana } from '@/dados/crm'
import { HOJE_TS, somarDias } from '@/dados/timesheet-tempo'
import { registrar } from '@/nucleo/repositorios'
import { Horario } from '../config/Atendimento'
import { useNumeros } from './canais'
import { diasPorExtenso, estaAberto, horarioPorExtenso, janelaDoSetor, proximaAbertura, textoForaDoHorario, useHorarioEscritorio } from './horario'
import { soltarFila } from './motor'
import { dataDoMomento, useMomento, type Momento } from './relogio'

const rotuloDia: Record<DiaSemana, string> = { seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta', sex: 'sexta', sab: 'sábado', dom: 'domingo' }
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
/** Uma semana a partir do dia da demonstração (com o fim de semana e o feriado de 20/11), mais o dia em que o relógio está. */
const diasDoTeste = (atual: string) => [...new Set([...Array.from({ length: 7 }, (_, i) => somarDias(HOJE_TS, i)), atual])].sort()
/** '2026-11-18' → 'quarta, 18/11'. */
const diaFalado = (iso: string) => `${rotuloDia[diasSemana[(new Date(`${iso}T12:00:00`).getDay() + 6) % 7]]}, ${ddmm(iso)}`

/**
 * CRM › Números › Horário (04, A.12): desligado por padrão, e aí o atendimento
 * vale a qualquer hora. Ligado, quem escreve fora do horário recebe a resposta
 * fixa, sem IA. O horário por setor e os feriados só aparecem com ele ligado.
 */
export function AbaHorario() {
  const [h, setH] = useHorarioEscritorio()
  const [porSetor] = usePersistente('crm.cfg.atend.horarios', horariosIniciais)
  const [feriados] = usePersistente('crm.cfg.atend.feriados', feriadosIniciais)
  const [escritorio] = useEscritorioCfg()
  const [numeros] = useNumeros()
  // O nome que o cliente vê é o do número compartilhado; sem ele, o do escritório.
  const nomeVisto = numeros.find((n) => n.modo === 'compartilhado')?.nome || escritorio.nomeFantasia
  const { usuario } = useSessao()
  const loja = useLoja()
  const pode = usePode('canal.configurar')
  const [momento, setMomento] = useMomento()
  // O relógio andou: o aviso automático que esperava as 8h sai.
  const andar = (m: Momento) => {
    setMomento(m)
    soltarFila(loja, dataDoMomento(m))
  }
  const quando = dataDoMomento(momento)
  // Quem escreve no compartilhado cai no setor de entrada: é o horário dele que vale.
  const setor = numeros.find((n) => n.modo === 'compartilhado')?.setor_entrada_id
  const aberto = estaAberto(h, quando, setor, porSetor, feriados)
  const feriado = feriados.find((f) => f.data === ddmm(momento.dia))
  const hora = (rotulo: string, campo: 'inicio' | 'fim') => (
    <ValorEditavel
      rotulo={rotulo}
      valor={h[campo]}
      desabilitado={!pode}
      className="tabular-nums"
      config={{ tipo: 'hora', ...(campo === 'inicio' ? { max: h.fim } : { min: h.inicio }) }}
      onMudar={(v) => {
        const novo = { ...h, [campo]: v }
        if (novo.inicio >= novo.fim) throw new Error(campo === 'inicio' ? 'Abre depois de fechar.' : 'Fecha antes de abrir.')
        setH((x) => ({ ...x, [campo]: v }))
      }}
    />
  )
  return (
    <div className="flex flex-col gap-5">
      <CabecalhoSecao titulo="Horário de atendimento" descricao={h.ligado ? 'Fora do horário, o cliente recebe só a resposta fixa abaixo. A conversa espera o escritório abrir.' : 'Desligado: a mensagem é atendida a qualquer hora, e o integrante faz a triagem também à noite e no fim de semana.'} />
      <Interruptor
        ligado={h.ligado}
        desabilitado={!pode}
        onMudar={(v) => {
          setH((x) => ({ ...x, ligado: v }))
          registrar(`${usuario.nome} ${v ? 'ligou' : 'desligou'} o horário de atendimento${v ? ` (${horarioPorExtenso(h)})` : ''}`, 'canal.configurar')
        }}
        rotulo="Atender só dentro do horário"
        detalhe={pode ? undefined : 'Só o Administrador muda.'}
      />
      {h.ligado && (
        <>
          <p className="text-sm leading-relaxed">
            O escritório atende{' '}
            <ValorEditavel
              rotulo="Dias de atendimento"
              valor={h.dias as string[]}
              desabilitado={!pode}
              config={{ tipo: 'multipla', outra: false, opcoes: diasSemana.map((d) => ({ valor: d, rotulo: rotuloDia[d] })) }}
              formatar={(v) => diasPorExtenso(v as DiaSemana[])}
              onMudar={(v) => {
                if (!v.length) throw new Error('Escolha ao menos um dia.')
                setH((x) => ({ ...x, dias: diasSemana.filter((d) => v.includes(d)) }))
              }}
            />
            , das {hora('Abre às', 'inicio')} às {hora('Fecha às', 'fim')}.
          </p>
          <section aria-label="Resposta fora do horário" className="bg-sunken flex flex-col gap-2 rounded-lg p-4">
            <h4 className="text-sm font-medium">Resposta fora do horário</h4>
            <p className="text-sm leading-relaxed">
              <ValorEditavel
                rotulo="Resposta fora do horário"
                valor={h.mensagem}
                desabilitado={!pode}
                config={{ tipo: 'texto', multilinha: true, validar: (v) => (!v.trim() ? 'Escreva a resposta.' : !/\{hor[aá]rio\}/.test(v) ? 'Deixe {horario} no texto: o cliente precisa saber quando você atende.' : null) }}
                onMudar={(v) => setH((x) => ({ ...x, mensagem: v }))}
              />
            </p>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs">Como o João recebe, sem IA:</span>
              <p className="bg-secondary text-secondary-foreground w-fit max-w-full rounded-lg rounded-tl-sm px-3 py-2 text-sm break-words" data-previa-horario>
                <strong className="font-medium">{nomeVisto}:</strong> {textoForaDoHorario(h, 'João', setor ? janelaDoSetor(h, setor, porSetor) : h)}
              </p>
            </div>
          </section>
          <section aria-label="Testar o horário" className="flex flex-col gap-1" data-teste-horario={aberto ? 'aberto' : 'fechado'}>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-medium">Testar</h4>
              <SeloDemonstracao fonte="Relógio" />
            </div>
            <p className="text-sm leading-relaxed">
              Se um cliente escrever{' '}
              <ValorEditavel rotulo="Dia do teste" valor={momento.dia} config={{ tipo: 'escolha', opcoes: diasDoTeste(momento.dia).map((d) => ({ valor: d, rotulo: diaFalado(d), detalhe: feriados.find((f) => f.data === ddmm(d))?.nome })) }} onMudar={(v) => andar({ ...momento, dia: v })} /> às{' '}
              <ValorEditavel rotulo="Hora do teste" valor={momento.hora} className="tabular-nums" config={{ tipo: 'hora' }} onMudar={(v) => andar({ ...momento, hora: v })} />,{' '}
              {aberto ? (
                <>
                  o escritório está <strong className="font-medium">aberto</strong>: o atendimento começa na hora.
                </>
              ) : (
                <>
                  o escritório está <strong className="font-medium">fechado</strong>
                  {feriado ? ` (${feriado.nome})` : ''}: sai a resposta fixa, e o atendimento começa {proximaAbertura(h, quando, setor, porSetor, feriados)}.
                </>
              )}
            </p>
            <p className="text-muted-foreground text-xs">As mensagens de demonstração chegam neste dia e hora.</p>
          </section>
          <Interruptor ligado={h.por_setor} desabilitado={!pode} onMudar={(v) => setH((x) => ({ ...x, por_setor: v }))} rotulo="Cada setor com o seu horário" detalhe="Sem isto, todos seguem o horário do escritório." />
          <Horario porSetor={h.por_setor} />
        </>
      )}
    </div>
  )
}
