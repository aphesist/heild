import { useEscritorioCfg } from '@/ambiente/configuracoes'
import { usePersistente } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { usePode, ValorEditavel, type Opcao } from '@/components/kit'
import { CabecalhoSecao, Interruptor } from '@/components/ui/formulario'
import { diasSemana, feriados as feriadosIniciais, horarios as horariosIniciais, type DiaSemana } from '@/dados/crm'
import { registrar } from '@/nucleo/repositorios'
import { Horario } from '../config/Atendimento'
import { useNumeros } from './canais'
import { diasPorExtenso, estaAberto, horarioPorExtenso, proximaAbertura, textoForaDoHorario, useHorarioEscritorio } from './horario'

const horas: Opcao[] = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`).map((h) => ({ valor: h, rotulo: h }))
const ehHora = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const rotuloDia: Record<DiaSemana, string> = { seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta', sex: 'sexta', sab: 'sábado', dom: 'domingo' }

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
  const pode = usePode('canal.configurar')
  const agora = new Date()
  const aberto = estaAberto(h, agora, undefined, porSetor, feriados)
  const hora = (rotulo: string, campo: 'inicio' | 'fim') => (
    <ValorEditavel
      rotulo={rotulo}
      valor={h[campo]}
      desabilitado={!pode}
      className="tabular-nums"
      config={{ tipo: 'escolha', opcoes: horas, outra: true }}
      onMudar={(v) => {
        if (!ehHora(v)) throw new Error('Escreva a hora como 08:30.')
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
            , das {hora('Abre às', 'inicio')} às {hora('Fecha às', 'fim')}.{' '}
            <span className="text-muted-foreground">{aberto ? 'Está aberto agora.' : `Está fechado agora; abre ${proximaAbertura(h, agora, undefined, porSetor, feriados)}.`}</span>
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
                <strong className="font-medium">{nomeVisto}:</strong> {textoForaDoHorario(h, 'João')}
              </p>
            </div>
          </section>
          <Interruptor ligado={h.por_setor} desabilitado={!pode} onMudar={(v) => setH((x) => ({ ...x, por_setor: v }))} rotulo="Cada setor com o seu horário" detalhe="Sem isto, todos seguem o horário do escritório." />
          <Horario porSetor={h.por_setor} />
        </>
      )}
    </div>
  )
}
