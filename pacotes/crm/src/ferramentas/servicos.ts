import { z } from 'zod'
import { catalogoServicos } from '@heild/dominio'
import { autorizarFerramenta, ErroRegra, idDoAtor, type Tx } from '@heild/processos'
import { avisar, gestores } from '../canal.ts'
import { exigirVer, naoAchou } from '../alcance.ts'
import { ferramentaCrm, Id, type DepsCrm, type FerramentaCrm } from '../nucleo.ts'

const GA = 'gestao_atendimento'
/** A lista fechada: o que o app mostra em Serviços. O cliente manda o id; o nome que a equipe lê sai daqui. */
const SERVICOS = new Map(catalogoServicos.map((s) => [s.id, s.nome]))
const ServicoId = z.enum(catalogoServicos.map((s) => s.id) as [string, ...string[]])

const publico = (i: Record<string, unknown>) => ({ id: i.id, servico_id: i.servico_id, servico: SERVICOS.get(String(i.servico_id)) ?? String(i.servico_id), pessoa_nome: i.pessoa_nome, criado_em: i.criado_em })

/** Para o app do cliente, sem dizer quem pediu: pode ter sido um colega. */
const paraOCliente = (i: Record<string, unknown>) => {
  const { pessoa_nome: _, ...resto } = publico(i)
  return resto
}

/** O serviço na ficha do cliente: ativo e oculto não se pedem. Fora da ficha, está disponível, como no app. */
async function lerCliente(tx: Tx, cliente_id: string, servico_id: string) {
  const [c] = await tx`select nome, extras->'ficha'->'servicos'->>${servico_id} as estado from cliente where id = ${cliente_id} and arquivado_em is null`
  if (!c) throw new ErroRegra('NAO_ENCONTRADO', 'Empresa não encontrada.')
  if (c.estado === 'ativo') throw new ErroRegra('SERVICO_ATIVO', 'Este serviço já está ativo na sua empresa.', 'servico_id')
  if (c.estado === 'oculto') throw new ErroRegra('SERVICO_INDISPONIVEL', 'Este serviço não está disponível para a sua empresa.', 'servico_id')
  return String(c.nome)
}

/**
 * O interesse em serviço extra (06, seção 8). Quem pede já é cliente: não é lead e não passa pelo funil, e pedir não
 * contrata nada. Fica um registro por serviço, aberto até a equipe dizer no que deu, e o comercial recebe o aviso.
 */
export function ferramentasDeServico(d: DepsCrm): FerramentaCrm[] {
  return [
    ferramentaCrm(d, {
      nome: 'servico_extra.registrar_interesse',
      descricao: 'O cliente diz no app que quer um serviço extra. Avisa o comercial e não contrata nada. Com o interesse já aberto, devolve o mesmo.',
      meta: { nivel: 'executar', setor: GA, exposta_ao_cliente: true },
      do_cliente: true,
      entrada: z.object({ servico_id: ServicoId }),
      carregar: async (_tx, _e, ctx) => ({ alvo: { setor_id: GA, cliente_id: ctx.ator.tipo === 'pessoa_cliente' ? ctx.ator.cliente_id : null }, s: null }),
      executar: async ({ tx, ctx, e, evento }) => {
        const quem = ctx.ator as { nome: string; cliente_id: string; pessoa_id?: string | null }
        const cliente = await lerCliente(tx, quem.cliente_id, e.servico_id)
        const servico = SERVICOS.get(e.servico_id)!
        const [novo] = await tx`
          insert into interesse_servico (escritorio_id, cliente_id, servico_id, pessoa_id, pessoa_nome) values (${ctx.escritorio_id}, ${quem.cliente_id}, ${e.servico_id}, ${quem.pessoa_id ?? null}, ${quem.nome})
          on conflict (escritorio_id, cliente_id, servico_id) where desfecho is null do nothing returning *`
        if (!novo) {
          const [ja] = await tx`select * from interesse_servico where cliente_id = ${quem.cliente_id} and servico_id = ${e.servico_id} and desfecho is null`
          return { interesse: paraOCliente(ja!), ja_aberto: true }
        }
        await avisar(tx, ctx.escritorio_id, await gestores(tx, [GA]), {
          categoria: 'cliente', prioridade: 'normal', titulo: `${cliente} quer ${servico}`, corpo: `${quem.nome} pediu pelo app. Pedir não contrata: ative na ficha do cliente depois de confirmar.`,
          cliente_id: quem.cliente_id, setor_id: GA, acao: { tela: 'cliente.ficha', cliente_id: quem.cliente_id, interesse_id: novo.id },
        })
        await evento({ nome: 'servico_extra.registrar_interesse', texto: `${quem.nome} pediu o serviço ${servico} pelo app`, resultado_ref: String(novo.id), argumentos_resumo: { servico_id: e.servico_id } })
        return { interesse: paraOCliente(novo), ja_aberto: false }
      },
    }),
    ferramentaCrm(d, {
      nome: 'servico_extra.meus_interesses',
      descricao: 'Os serviços extras que esta pessoa do cliente pediu e ainda esperam o escritório; o sócio vê os da empresa toda. Não diz quem pediu.',
      meta: { nivel: 'ler', setor: GA, exposta_ao_cliente: true },
      do_cliente: true,
      entrada: z.object({}),
      carregar: async (_tx, _e, ctx) => ({ alvo: { setor_id: GA, cliente_id: ctx.ator.tipo === 'pessoa_cliente' ? ctx.ator.cliente_id : null }, s: null }),
      executar: async ({ tx, ctx }) => {
        const eu = ctx.ator as { nome: string; cliente_id: string; pessoa_id?: string | null; papeis?: string[] }
        // O acesso que ainda não diz a pessoa se reconhece pelo nome com que pediu.
        const meus = eu.papeis?.includes('socio') ? tx`` : eu.pessoa_id ? tx`and pessoa_id = ${eu.pessoa_id}` : tx`and pessoa_id is null and pessoa_nome = ${eu.nome}`
        return { interesses: (await tx`select * from interesse_servico where cliente_id = ${eu.cliente_id} and desfecho is null ${meus} order by criado_em, id`).map(paraOCliente) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'servico_extra.interesses',
      descricao: 'Os serviços extras que os clientes pediram no app e que ninguém encerrou, do mais antigo ao mais novo.',
      meta: { nivel: 'ler', setor: GA },
      entrada: z.object({ cliente_id: Id.optional() }),
      carregar: async (_tx, e) => ({ alvo: { setor_id: GA, cliente_id: e.cliente_id ?? null }, s: null }),
      executar: async ({ tx, ctx, e }) => {
        const l = await tx`
          select i.*, c.nome as cliente from interesse_servico i join cliente c on c.escritorio_id = i.escritorio_id and c.id = i.cliente_id
          where i.desfecho is null and c.arquivado_em is null ${e.cliente_id ? tx`and i.cliente_id = ${e.cliente_id}` : tx``} order by i.criado_em, i.id limit 1000`
        // Quem trabalha por carteira só vê os dos clientes dela.
        const meta = { nome: 'servico_extra.interesses', modulo: 'crm', nivel: 'ler', setor: GA } as const
        const meus = l.filter((i) => autorizarFerramenta(ctx, meta, { setor_id: GA, cliente_id: String(i.cliente_id) }).permitido)
        return { interesses: meus.map((i) => ({ ...publico(i), cliente_id: i.cliente_id, cliente: i.cliente })) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'servico_extra.encerrar_interesse',
      descricao: 'Diz no que deu o interesse do cliente num serviço extra: contratado ou sem interesse. Contratar de fato é na ficha do cliente. Depois de encerrado, o cliente pode pedir de novo. O integrante só propõe, por cartão.',
      meta: { nivel: 'executar', setor: GA, exige_aprovacao: 'se_integrante' },
      entrada: z.object({ interesse_id: Id, desfecho: z.enum(['contratado', 'sem_interesse']) }),
      carregar: async (tx, e, ctx) => {
        const [i] = await tx`select * from interesse_servico where id = ${e.interesse_id} for update`
        const ausente = naoAchou('Interesse não encontrado.', 'interesse_id')
        if (!i) throw ausente
        const alvo = { setor_id: GA, cliente_id: String(i.cliente_id) }
        exigirVer(ctx, alvo, ausente)
        return { alvo, s: i }
      },
      resumo: async (e, s, tx) => {
        const [c] = await tx`select nome from cliente where id = ${s.cliente_id}`
        return `Encerrar o interesse de ${c?.nome ?? 'um cliente'} em ${SERVICOS.get(String(s.servico_id)) ?? s.servico_id} como ${e.desfecho === 'contratado' ? 'contratado' : 'sem interesse'}. O pedido do cliente sai da lista do comercial`
      },
      executar: async ({ tx, ctx, e, s, evento, aprovada_por }) => {
        if (s.desfecho) throw new ErroRegra('JA_ENCERRADO', 'Este interesse já foi encerrado.', 'interesse_id')
        await tx`update interesse_servico set desfecho = ${e.desfecho}, encerrado_em = now(), encerrado_por = ${aprovada_por?.usuario_id ?? idDoAtor(ctx.ator)} where id = ${e.interesse_id}`
        const servico = SERVICOS.get(String(s.servico_id)) ?? String(s.servico_id)
        await evento({ nome: 'servico_extra.encerrar_interesse', texto: `Interesse em ${servico} encerrado: ${e.desfecho === 'contratado' ? 'contratado' : 'sem interesse'}`, resultado_ref: String(s.id), argumentos_resumo: { servico_id: s.servico_id, desfecho: e.desfecho } })
        return { interesse: { ...publico(s), desfecho: e.desfecho } }
      },
    }),
  ]
}
