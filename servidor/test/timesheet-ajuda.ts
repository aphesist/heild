import { derivarPessoa } from '@heild/timesheet'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { gravarEventos } from '../src/executor/cadeia.ts'
import { banco } from './ajuda.ts'

/** Atalhos dos testes do Timesheet: eventos e sinais com a hora escolhida (o resto é pela API). */

let n = 0

/** Grava um evento de pessoa na cadeia, com a data pedida (como a semente faz). */
export async function eventoDePessoa(escritorio: string, usuarioId: string, ferramenta: string, quando: string, extra: Record<string, unknown> = {}) {
  const linha = {
    id: `ev-ts-${Date.now().toString(36)}-${++n}`,
    criado_em: quando,
    atualizado_em: quando,
    ator_tipo: 'pessoa',
    ator_id: usuarioId,
    usuario_dono_id: usuarioId,
    nome: ferramenta,
    ferramenta,
    nivel: 'executar',
    resultado: 'ok',
    origem: 'tela',
    texto: `teste ${ferramenta}`,
    visivel_na_linha_do_tempo: false,
    ...extra,
  }
  await noEscritorio(sqlApi(), { sub: usuarioId, escritorio_id: escritorio }, (tx) => gravarEventos(tx, escritorio, [linha as never], { sessao_auth_id: null, idempotencia_chave: null }, { manterHora: true }))
}

/** Sinais de presença de `de` até `ate`, um a cada dois minutos. */
export async function sinais(escritorio: string, usuarioId: string, de: string, ate: string, extra: Record<string, unknown> = {}) {
  // `naHora`: o pulso chegou quando aconteceu (sem isso, num dia passado ele conta como atrasado).
  const { naHora, ...resto } = extra
  const linhas: Record<string, unknown>[] = []
  for (let t = Date.parse(de); t <= Date.parse(ate); t += 120_000) {
    const em = new Date(t).toISOString()
    linhas.push({ escritorio_id: escritorio, usuario_id: usuarioId, dispositivo_id: 'web', minuto: new Date(Math.floor(t / 60_000) * 60_000).toISOString(), em, fonte: 'plataforma', tela: 'painel/tarefas', tarefa_id: null, cliente_id: null, ...(naHora ? { recebido_em: em } : {}), ...resto })
  }
  await banco()`insert into atividade_pulso ${banco()(linhas as never[])} on conflict do nothing`
}

export const derivar = (escritorio: string, usuarioId: string, de: string, ate: string, agora = Date.now()) =>
  noEscritorio(sqlApi(), { sub: usuarioId, escritorio_id: escritorio }, (tx) => derivarPessoa(tx, usuarioId, de, ate, agora))

/** As sessões vivas de uma pessoa num intervalo, como o banco as guarda. */
export async function sessoesDe(escritorio: string, usuarioId: string, de: string, ate: string) {
  const r = await banco()`
    select id, cliente_id, tarefa_id, atividade_id, origem, confianca, inicio, fim, substituida_por, fora_da_jornada from sessao_trabalho
    where escritorio_id = ${escritorio} and usuario_dono_id = ${usuarioId} and inicio >= ${de} and inicio < ${ate} and substituida_por is null
    order by inicio, id`
  return r.map((s) => ({ ...s, inicio: new Date(s.inicio as string).toISOString(), fim: new Date(s.fim as string).toISOString() }) as Record<string, any>)
}

/** O período de um item como o banco o guarda agora: é o que a resposta de uma tela em dia leva. */
export async function periodoDoItem(id: string) {
  const [i] = await banco()`select inicio, fim from item_confirmacao where id = ${id}`
  return i ? { inicio: new Date(i.inicio as string).toISOString(), fim: i.fim ? new Date(i.fim as string).toISOString() : null } : { inicio: new Date(0).toISOString(), fim: null }
}
export async function periodoDaSessao(id: string) {
  const [s] = await banco()`select inicio, fim, cliente_id, atividade_id, tarefa_id, rotulo, setor_id from sessao_trabalho where id = ${id}`
  const campo = (c: string) => (s?.[c] ?? null) as string | null
  const lido = (inicio: unknown, fim: unknown) => ({ inicio: new Date(inicio as string).toISOString(), fim: new Date(fim as string).toISOString(), cliente_id: campo('cliente_id'), atividade_id: campo('atividade_id'), tarefa_id: campo('tarefa_id'), rotulo: campo('rotulo'), setor_id: campo('setor_id') })
  return s ? lido(s.inicio, s.fim) : lido(0, 0)
}
/** A entrada de quem responde pela própria sessão, com o que acabou de ler nela. */
export const daSessao = async (sessao_id: string) => ({ sessao_id, periodo: await periodoDaSessao(sessao_id) })
/** A entrada de quem responde um item, ou um lote, com o que acabou de ler. */
export const doItem = async (item_id: string) => ({ item_id, periodo: await periodoDoItem(item_id) })
export const doLote = async (item_ids: string[]) => ({ item_ids, periodos: Object.fromEntries(await Promise.all(item_ids.map(async (id) => [id, await periodoDoItem(id)] as const))) })
