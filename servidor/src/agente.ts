import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { autorizar, comBanco, registrarEvento, registrarFerramentaTipada, type NomeTabela, type Registro, type Repositorio } from '@heild/dominio'
import { codigoDe, ferramentasDoAgente, ligarConectorDoAgente, operacoesDoAgente, repassarPastas, rotasDoAgente, type Portas } from '@heild/agente-servidor'
import { aoMudarPastas } from '@heild/arquivos'
import type { Sessao } from './auth/sessao.ts'
import { noEscritorio, type Sql } from './banco/pg.ts'
import { config } from './config.ts'
import { BancoServidor } from './executor/banco-servidor.ts'
import { gravarEventos } from './executor/cadeia.ts'
import type { Resultado } from './executor/executor.ts'
import { operacoes } from './executor/operacoes.ts'
import { consumir } from './limites.ts'

/**
 * O agente local dentro da API (docs/backend/entregas/BE-E4B.md). Na carga do módulo, as três
 * ferramentas entram no catálogo tipado e as operações no executor; `ligarAgente` liga as rotas
 * do agente e o conector `agente_local`.
 */

/**
 * Segredo dos códigos de instalação. Na demonstração local vale um sorteado por processo (os
 * códigos caducam ao reiniciar); fora dela, `HEILD_SEGREDO_AGENTE` é obrigatório.
 */
let segredoLocal: string | null = null
export function segredoDoAgente(): string {
  const s = process.env.HEILD_SEGREDO_AGENTE
  if (s && s.length >= 32) return s
  if (!config.demonstracao) throw new Error('Defina HEILD_SEGREDO_AGENTE (32 caracteres ou mais) para usar o agente local.')
  return (segredoLocal ??= randomBytes(32).toString('hex'))
}

for (const f of ferramentasDoAgente) registrarFerramentaTipada(f)
const doAgente = operacoesDoAgente(segredoDoAgente)
for (const o of doAgente.operacoes) operacoes.set(o.nome, { nome: o.nome, metodo: o.metodo, repositorio: doAgente.repositorio as unknown as Repositorio<NomeTabela> })
// As pastas de `armazenamento.configurar` (BE-E2) chegam ao agente na mesma transação.
aoMudarPastas(repassarPastas)

/** Limites por minuto das rotas do agente (OWASP API4). */
const LIMITES_AGENTE = {
  vinculo: { porMinuto: Number(process.env.HEILD_LIMITE_AGENTE_VINCULO ?? 10) },
  dispositivo: { porMinuto: Number(process.env.HEILD_LIMITE_AGENTE ?? 1200) },
  endereco: { porMinuto: Number(process.env.HEILD_LIMITE_AGENTE_ENDERECO ?? 6000) },
}

export function portasDoAgente(sql: Sql): Portas {
  return {
    sql: sql as never,
    noEscritorio: (claims, fazer) => noEscritorio(sql, claims, fazer as never),
    async evento(tx, escritorioId, e) {
      const bs = new BancoServidor(escritorioId)
      comBanco(bs, () =>
        bs.transacao((t) => registrarEvento(t, { ator: { tipo: 'sistema', nome: 'Agente do servidor' }, origem: 'api_externa' }, { nome: e.nome, ferramenta: 'agente', texto: e.texto, resultado_ref: e.ref })),
      )
      const linhas = bs.escritas.filter((x) => x.tabela === 'evento' && x.linha).map((x) => x.linha!) as Registro[]
      await gravarEventos(tx as never, escritorioId, linhas, { sessao_auth_id: null, idempotencia_chave: null })
    },
    limite: (chave, tipo) => consumir(chave, LIMITES_AGENTE[tipo]),
  }
}

export function ligarAgente(sql: Sql) {
  const portas = portasDoAgente(sql)
  ligarConectorDoAgente(portas)
  const pasta = process.env.HEILD_AGENTE_ATUALIZACOES
  // O armazenamento de objetos (o balde do escritório): sem isto o agente só fala com a API.
  const hostsDeArquivo = () => (process.env.HEILD_AGENTE_HOSTS_DE_ARQUIVO ?? '').split(',').map((h) => h.trim()).filter(Boolean)
  return rotasDoAgente({ portas, segredo: segredoDoAgente, hostsDeArquivo, atualizacoes: pasta ? path.resolve(pasta) : null })
}

/**
 * O código de instalação não fica no banco nem na resposta guardada da idempotência: é derivado
 * aqui, só para quem pode configurar o armazenamento. A linha devolvida perde o hash.
 */
export function mostrarCodigo(sessao: Sessao, r: Resultado): Resultado {
  if (r.status !== 200) return r
  const c = r.corpo as { resultado: string; dados?: { id?: string }; linhas?: Record<string, Record<string, unknown>[]> }
  if (c.resultado !== 'ok' || !c.dados?.id) return r
  if (sessao.ctx.ator.tipo !== 'pessoa' || !autorizar(sessao.ctx, 'armazenamento.configurar').permitido) return r
  const linha = c.linhas?.codigo_agente?.find((l) => l.id === c.dados!.id)
  const codigo = codigoDe(segredoDoAgente(), sessao.claims.escritorio_id, c.dados.id)
  const linhas = Object.fromEntries(Object.entries(c.linhas ?? {}).filter(([t]) => t !== 'codigo_agente'))
  return { ...r, corpo: { ...c, dados: { codigo_id: c.dados.id, codigo, ...(linha ? { expira_em: linha.expira_em } : {}) }, linhas } }
}
