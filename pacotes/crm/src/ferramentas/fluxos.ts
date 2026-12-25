import { z } from 'zod'
import { ErroPermissao, ErroRegra, hashDe, idDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { ambienteDe, fluxoDoCanal } from '../atendimento.ts'
import { lerCanal, lerEscritorio, type Canal } from '../canal.ts'
import { DefinicaoFluxo, validarFluxo } from '../fluxo/definicao.ts'
import { daTela, FluxoTela, paraTela } from '../fluxo/tela.ts'
import { passoDoFluxo, type EstadoFluxo } from '../fluxo/motor.ts'
import { ferramentaCrm, Id, type DepsCrm, type FerramentaCrm } from '../nucleo.ts'

/** Só o Administrador e o Gestor de Gestão e Atendimento mexem no fluxo (A.9, P4). `gestao` cobre os dois. */
const meta = (nivel: 'ler' | 'executar') => ({ nivel, setor: 'gestao_atendimento', gestao: true })
const soPessoa = (ctx: ContextoExec) => {
  if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('fluxo', 'O fluxo de atendimento é editado por uma pessoa.')
}
/** O fluxo é de uma pessoa: isso se confere antes de dizer que canal é este. */
const canalDoFluxo = async (tx: Tx, ctx: ContextoExec, id: string) => {
  soPessoa(ctx)
  const c = await lerCanal(tx, id, true)
  if (c.modo !== 'compartilhado' || !c.conector.startsWith('whatsapp')) throw new ErroRegra('SEM_FLUXO', 'Só número compartilhado de WhatsApp tem fluxo de atendimento.', 'canal_id')
  return { alvo: {}, s: c }
}
/** O fluxo chega no formato do motor (`definicao`) ou no do construtor da tela (`tela`), nunca nos dois. */
const definicaoDe = (e: { definicao?: DefinicaoFluxo; tela?: FluxoTela }): DefinicaoFluxo | null => {
  if (e.definicao && e.tela) throw new ErroRegra('ENTRADA_INVALIDA', 'Mande o fluxo em `definicao` ou em `tela`, não nos dois.', 'tela')
  return e.tela ? daTela(e.tela) : (e.definicao ?? null)
}
const problemas = (f: DefinicaoFluxo, c: Canal) => validarFluxo(f, c.setores_atendidos)

const Estado = z
  .object({ bloco: z.string().max(80), pilha: z.array(z.string().max(80)).max(20), dados: z.record(z.string().max(40), z.string().max(300).nullable()), tentativas: z.number().int().min(0).max(9), automaticas: z.number().int().min(0).max(9), escolha: z.string().max(200).nullable(), avisou_fora: z.boolean() })
  .strict()

export function ferramentasDeFluxo(d: DepsCrm): FerramentaCrm[] {
  return [
    ferramentaCrm(d, {
      nome: 'fluxo.obter',
      descricao: 'O fluxo de atendimento do número: a versão publicada, o rascunho e os problemas do rascunho.',
      meta: meta('executar'),
      entrada: z.object({ canal_id: Id }),
      carregar: (tx, e, ctx) => canalDoFluxo(tx, ctx, e.canal_id),
      conferir: soPessoa,
      executar: async ({ tx, s }) => {
        // Número sem fluxo ainda: o de partida nasce publicado, para a tela abrir com algo no ar.
        const p = await fluxoDoCanal(d, tx, s)
        const [r] = await tx`select versao, definicao, atualizado_em, editado_por from fluxo_versao where fluxo_id = ${p.fluxo_id} and estado = 'rascunho'`
        const versoes = await tx`select versao, estado, publicado_em, publicado_por from fluxo_versao where fluxo_id = ${p.fluxo_id} order by versao desc limit 20`
        const rascunho = r ? DefinicaoFluxo.parse(r.definicao) : null
        return { fluxo_id: p.fluxo_id, publicado: { versao: p.versao, definicao: p.definicao, tela: paraTela(p.definicao) }, rascunho: r ? { versao: r.versao, definicao: rascunho, tela: paraTela(rascunho!), atualizado_em: r.atualizado_em, editado_por: r.editado_por, problemas: problemas(rascunho!, s) } : null, versoes }
      },
    }),
    ferramentaCrm(d, {
      nome: 'fluxo.editar',
      descricao: 'Guarda o rascunho do fluxo. Aceita fluxo com problema e devolve a lista deles; só publica sem nenhum.',
      meta: meta('executar'),
      entrada: z.object({ canal_id: Id, definicao: DefinicaoFluxo.optional(), tela: FluxoTela.optional(), nome: z.string().trim().min(2).max(80).optional() }),
      carregar: (tx, e, ctx) => canalDoFluxo(tx, ctx, e.canal_id),
      conferir: soPessoa,
      executar: async ({ tx, ctx, e, s, evento }) => {
        const f = definicaoDe(e)
        if (!f) throw new ErroRegra('ENTRADA_INVALIDA', 'Falta o fluxo: mande `tela` ou `definicao`.', 'tela')
        const { fluxo_id } = await fluxoDoCanal(d, tx, s)
        const hash = hashDe(f)
        const [n] = await tx`select coalesce(max(versao), 0) + 1 as versao from fluxo_versao where fluxo_id = ${fluxo_id}`
        const [v] = await tx`
          insert into fluxo_versao (escritorio_id, fluxo_id, versao, estado, definicao, hash, editado_por) values (${ctx.escritorio_id}, ${fluxo_id}, ${n!.versao}, 'rascunho', ${tx.json(f as never)}, ${hash}, ${idDoAtor(ctx.ator)})
          on conflict (escritorio_id, fluxo_id) where estado = 'rascunho' do update set definicao = excluded.definicao, hash = excluded.hash, editado_por = excluded.editado_por returning versao`
        if (e.nome) await tx`update fluxo_atendimento set nome = ${e.nome} where id = ${fluxo_id}`
        await evento({ nome: 'fluxo.editar', texto: `Rascunho do fluxo de ${s.nome} guardado`, setor: s.setor_entrada_id, resultado_ref: fluxo_id, argumentos_resumo: { fluxo_id, versao: v!.versao, hash } })
        return { fluxo_id, versao: v!.versao, problemas: problemas(f, s) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'fluxo.simular',
      descricao: 'Percorre o fluxo como se fosse o cliente, com o mesmo motor do envio, sem mandar nada.',
      meta: meta('ler'),
      entrada: z.object({ canal_id: Id, definicao: DefinicaoFluxo.optional(), tela: FluxoTela.optional(), estado: Estado.nullable().default(null), mensagem: z.string().max(1000).optional(), relogio: z.enum(['lembrar', 'expirar']).optional(), nome: z.string().max(60).nullable().default(null), dentro_do_horario: z.boolean().default(true) }),
      carregar: (tx, e, ctx) => canalDoFluxo(tx, ctx, e.canal_id),
      conferir: soPessoa,
      executar: async ({ tx, e, s }) => {
        let f = definicaoDe(e)
        if (!f) {
          const [v] = await tx`select definicao from fluxo_versao where fluxo_id = ${s.fluxo_id} and estado in ('rascunho', 'publicado') order by (estado = 'rascunho') desc limit 1`
          if (!v) throw new ErroRegra('SEM_FLUXO', 'Este número ainda não tem fluxo. Abra o fluxo dele primeiro.', 'canal_id')
          f = DefinicaoFluxo.parse(v.definicao)
        }
        const p = problemas(f, s)
        // Com laço ou caminho quebrado não há o que percorrer.
        if (p.some((x) => x.codigo === 'LACO' || x.codigo === 'BLOCO_INEXISTENTE')) return { problemas: p, estado: null, enviar: [], fim: null }
        const ambiente = { ...ambienteDe(d, await lerEscritorio(tx), e.nome), dentroDoHorario: () => e.dentro_do_horario }
        const r = passoDoFluxo(f, e.estado as EstadoFluxo | null, e.estado === null ? { tipo: 'iniciar' } : e.relogio ? { tipo: e.relogio } : { tipo: 'mensagem', texto: e.mensagem ?? '' }, ambiente)
        return { problemas: p, ...r }
      },
    }),
    ferramentaCrm(d, {
      nome: 'fluxo.publicar',
      descricao: 'Publica o rascunho do fluxo. Vale para as conversas novas; quem está no meio termina na versão em que começou.',
      meta: meta('executar'),
      entrada: z.object({ canal_id: Id, versao: z.number().int().min(1) }),
      carregar: (tx, e, ctx) => canalDoFluxo(tx, ctx, e.canal_id),
      conferir: soPessoa,
      executar: async ({ tx, ctx, e, s, evento }) => {
        const [r] = await tx`select id, definicao, hash from fluxo_versao where fluxo_id = ${s.fluxo_id} and versao = ${e.versao} and estado = 'rascunho' for update`
        if (!r) throw new ErroRegra('RASCUNHO_MUDOU', 'Este rascunho não existe mais ou já foi publicado. Abra o fluxo de novo.', 'versao')
        const f = DefinicaoFluxo.parse(r.definicao)
        const p = problemas(f, s)
        if (p.length) throw new ErroRegra('FLUXO_INVALIDO', `O fluxo tem ${p.length} problema(s): ${p[0]!.mensagem}`, 'definicao')
        await tx`update fluxo_versao set estado = 'arquivado' where fluxo_id = ${s.fluxo_id} and estado = 'publicado'`
        await tx`update fluxo_versao set estado = 'publicado', publicado_por = ${idDoAtor(ctx.ator)}, publicado_em = now() where id = ${r.id}`
        await tx`update fluxo_atendimento set versao_publicada = ${e.versao} where id = ${s.fluxo_id}`
        await evento({ nome: 'fluxo.publicar', texto: `Fluxo de ${s.nome} publicado (versão ${e.versao})`, setor: s.setor_entrada_id, resultado_ref: s.fluxo_id, argumentos_resumo: { fluxo_id: s.fluxo_id, versao: e.versao, hash: r.hash } })
        return { fluxo_id: s.fluxo_id, versao: e.versao }
      },
    }),
    ferramentaCrm(d, {
      nome: 'fluxo.metricas',
      descricao: 'Quantos entraram no fluxo, onde saíram, a opção mais escolhida, quantos pediram pessoa ou expiraram e o tempo até rotear.',
      meta: meta('ler'),
      entrada: z.object({ canal_id: Id, dias: z.number().int().min(1).max(180).default(30) }),
      carregar: (tx, e, ctx) => canalDoFluxo(tx, ctx, e.canal_id),
      executar: async ({ tx, e, s }) => {
        const de = tx`fluxo_id = ${s.fluxo_id} and criado_em > now() - make_interval(days => ${e.dias})`
        const [t] = await tx`select count(*)::int as entraram, count(*) filter (where resultado = 'pediu_pessoa')::int as pediram_pessoa, count(*) filter (where resultado = 'expirou')::int as expiraram, count(*) filter (where resultado is null)::int as no_fluxo, round(percentile_cont(0.5) within group (order by extract(epoch from encerrado_em - criado_em)) filter (where resultado = 'roteado'))::int as mediana_ate_rotear_s from execucao_fluxo where ${de}`
        const por_resultado = await tx`select resultado, bloco_final, count(*)::int as n from execucao_fluxo where ${de} and resultado is not null group by 1, 2 order by n desc limit 50`
        const escolhas = await tx`select escolha, count(*)::int as n from execucao_fluxo where ${de} and escolha is not null group by 1 order by n desc limit 20`
        return { dias: e.dias, ...t, por_resultado, escolhas }
      },
    }),
  ]
}
