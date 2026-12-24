import { avisar, avisarNaCarencia, avisarRevogacoesEmSerie } from '@heild/cofre'
import { ultimaSaida } from './avisos.ts'
import { comEscritorio, facilidades, mais, type Dependencias, type Linha } from './base.ts'
import { pedirNaFila, pedirPerguntas } from './chamada.ts'

const DIA_MS = 86_400_000
/** Quanto uma dúvida pode esperar pela resposta do órgão antes de uma pessoa ser chamada. */
export const DUVIDA_AVISA_APOS_HORAS = 24
/** Com quantos dias de sobra a captura sem consulta vira aviso: um primeiro, e o último. */
const AVISOS_SEM_CONSULTA = [30, 10] as const

/**
 * A volta diária de um escritório: o que corre com o relógio mesmo quando nada chega. Cada aviso tem uma
 * chave, então repetir a ronda não repete o aviso.
 */
export async function rondaDoEscritorio(d: Dependencias, escritorio_id: string): Promise<void> {
  const agora = d.agora()
  await comEscritorio(d.sql, escritorio_id, async (tx) => {
    await avisarRevogacoesEmSerie(tx, agora)
    await avisarNaCarencia(tx, agora)
    // Captura que ninguém consulta: antes de o órgão começar a apagar o que ela ainda não leu.
    const cursores = await tx`
      select k.conexao_id, k.capacidade, k.alvo, k.cliente_id, k.ultima_consulta_em, k.motivo, x.conector_id, c.nome from conexao_cursor k
      join conexao x on x.escritorio_id = k.escritorio_id and x.id = k.conexao_id left join cliente c on c.escritorio_id = k.escritorio_id and c.id = k.cliente_id
      where k.ultima_consulta_em < ${mais(agora, -30 * 86_400)} and k.motivo is distinct from 'escritorio' order by k.ultima_consulta_em limit 500`
    for (const k of cursores) {
      const def = d.conectores.get(k.conector_id as string)
      const cap = def?.capacidades[k.capacidade as string]
      if (!def || cap?.tipo !== 'captura' || !cap.guarda_dias) continue
      const ultima = new Date(k.ultima_consulta_em as string)
      const sobra = Math.floor((ultima.getTime() + cap.guarda_dias * DIA_MS - agora.getTime()) / DIA_MS)
      const nivel = AVISOS_SEM_CONSULTA.findLast((n) => sobra <= n)
      if (nivel === undefined) continue
      const quem = k.nome ? `: ${k.nome as string}` : ''
      await avisar(tx, {
        chave: `sem-consulta-perto:${k.conexao_id}:${k.capacidade}:${k.alvo}:${ultima.toISOString().slice(0, 10)}:${nivel}`, prioridade: nivel === 10 ? 'urgente' : 'alta', categoria: 'conectores', cliente_id: k.cliente_id as string | null, setor_id: null,
        titulo: `Captura parada há ${Math.floor((agora.getTime() - ultima.getTime()) / DIA_MS)} dias${quem}`,
        corpo: sobra >= 0 ? `${def.nome}: o órgão guarda ${cap.guarda_dias} dias. Se a captura não voltar em ${sobra} dias, começa a faltar documento.` : `${def.nome}: o órgão guarda ${cap.guarda_dias} dias, e já pode faltar documento do período sem consulta.`,
      })
    }
    // Envio em dúvida: pergunta de novo todo dia. Se o órgão não respondeu até aqui, alguém confere no portal dele.
    await pedirPerguntas(d, tx, { escritorio_id })
    const duvidas = await tx`
      select e.id, e.saiu_em, e.conector_id, e.capacidade, e.cliente_id, e.erro_codigo, e.erro_texto, c.nome from (select *, ${ultimaSaida(tx)} as saiu_em from conexao_execucao where tipo = 'envio' and pode_ter_saido) e left join cliente c on c.escritorio_id = e.escritorio_id and c.id = e.cliente_id
      where e.saiu_em < ${mais(agora, -DUVIDA_AVISA_APOS_HORAS * 3600)} order by e.criado_em limit 200`
    for (const l of duvidas) {
      const def = d.conectores.get(l.conector_id as string)
      await avisar(tx, {
        chave: `em-duvida:${l.id}:${new Date(l.saiu_em as string).toISOString()}`, prioridade: 'alta', categoria: 'conectores', cliente_id: l.cliente_id as string | null, setor_id: null,
        titulo: `Envio sem confirmação há mais de um dia${l.nome ? `: ${l.nome as string}` : ''}`,
        corpo: `${def?.capacidades[l.capacidade as string]?.descricao ?? 'O envio'} ${l.erro_codigo === 'RECUSADO' ? `pode ter chegado ao órgão, que respondeu outra coisa: ${l.erro_texto as string}` : 'pode ter chegado ao órgão, e ele ainda não confirmou.'} A Heild pergunta de novo todo dia. Confira no portal e diga em Configurações, Conectores, se entrou (com o protocolo) ou não.`,
      })
    }
  })
  for (const def of d.conectores.values()) {
    if (!def.ronda) continue
    await comEscritorio(d.sql, escritorio_id, async (tx) => {
      const [conexao] = (await tx`select id from conexao where conector_id = ${def.id} and apelido = 'principal'`) as unknown as Linha[]
      if (!conexao) return
      const pedir = (p: { capacidade: string; entrada: Record<string, unknown>; cliente_id?: string | null; depois?: Date }) => pedirNaFila(d, tx, { escritorio_id, conexao_id: conexao.id, conector: def.id, capacidade: p.capacidade, entrada: p.entrada, cliente_id: p.cliente_id ?? null, depois: p.depois })
      await def.ronda!({ ...facilidades(d, tx, { escritorio_id, def, cliente_id: null, pedir }), escritorio_id })
    })
  }
}
