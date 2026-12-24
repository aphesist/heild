import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { entidadePorRepo, METODOS_GENERICOS, MODULOS, type TraducaoDoModulo } from '@heild/dominio'
import { avisoDeRecusa, recusaParaPessoa } from '../../app/src/nucleo/banco/recusa.ts'
import { PASTA_CONTRATOS } from '../src/contratos.ts'
import { operacoes } from '../src/executor/operacoes.ts'
import { LIMITES } from '../src/limites.ts'
import { api, banco } from './ajuda.ts'
import { abrirBancada, type CasoDaTela } from './telas/bancada.ts'
import { CASOS } from './telas/casos.ts'

/** A tela de cada módulo no tradutor (BE-SYNC, "Como ligar a tela de um módulo"): o que ela manda, a ferramenta aceita. */

const { ferramentas } = JSON.parse(readFileSync(path.join(PASTA_CONTRATOS, 'ferramentas.json'), 'utf8')) as { ferramentas: { nome: string; inputSchema: Record<string, unknown>; annotations: { readOnlyHint?: boolean } }[] }
const porNome = new Map(ferramentas.map((f) => [f.nome, f]))

const semCaso: string[] = []
function problemasDe(modulos: TraducaoDoModulo[]): string[] {
  const p: string[] = []
  const vistas = new Set<string>()
  semCaso.length = 0
  for (const [operacao, o] of modulos.flatMap((m) => Object.entries(m))) {
    const ponto = operacao.lastIndexOf('.')
    if (vistas.has(operacao)) p.push(`${operacao}: em dois módulos`)
    vistas.add(operacao)
    if (!operacoes.has(operacao)) p.push(`${operacao}: a tela não tem essa operação`)
    if (entidadePorRepo.has(operacao.slice(0, ponto)) && METODOS_GENERICOS.has(operacao.slice(ponto + 1))) p.push(`${operacao}: é da F1, que o tradutor já faz`)
    const chamadas = o.traduzir(o.exemplo, (tabela, id) => o.cache?.[`${tabela} ${id}`] as never)
    if (!chamadas || (!chamadas.length && !o.semEnvio)) p.push(`${operacao}: o exemplo não virou ferramenta`)
    if (!CASOS.some((c) => c.operacao === operacao) && !(chamadas && !chamadas.length)) semCaso.push(operacao)
    for (const c of chamadas ?? []) {
      const f = porNome.get(c.ferramenta)
      if (!f) p.push(`${operacao}: não existe a ferramenta ${c.ferramenta}`)
      else if (f.annotations.readOnlyHint) p.push(`${operacao}: ${c.ferramenta} só lê`)
      else {
        const r = z.fromJSONSchema(f.inputSchema as never).safeParse(JSON.parse(JSON.stringify(c.entrada)))
        if (!r.success) p.push(`${operacao}: ${c.ferramenta} recusa ${r.error.issues.map((i) => [...i.path, i.message].join(' ')).join('; ')}`)
      }
    }
  }
  return p
}

describe('a tela dos módulos no tradutor', () => {
  it('toda operação ligada existe, vira ferramenta de escrita do catálogo e cabe no esquema dela', () => {
    expect(problemasDe(MODULOS)).toEqual([])
    expect(semCaso, 'operação ligada sem caso na bancada (servidor/test/telas)').toEqual([])
  })

  it('o teste pega ferramenta que não existe, campo a mais, operação inventada, repetida e a da F1', () => {
    const vira = (ferramenta: string, entrada: Record<string, unknown>) => ({ traduzir: () => [{ ferramenta, entrada }], exemplo: [] })
    const certo = vira('tarefa.cancelar', { tarefa_id: 't1', motivo: 'duplicada' })
    expect(problemasDe([{ 'sessoes.confirmar': certo }])).toEqual([])
    const errado = problemasDe([
      { 'sessoes.confirmar': vira('nao.existe', {}), 'sessoes.corrigir': vira('tarefa.cancelar', { tarefa_id: 't1', motivo: 'x', usuario_id: 'u1' }), 'sessoes.inventada': certo, 'tarefas.criar': certo },
      { 'sessoes.confirmar': vira('tarefa.listar', {}) },
    ]).join('\n')
    for (const trecho of ['não existe a ferramenta nao.existe', 'sessoes.corrigir: tarefa.cancelar recusa', 'sessoes.inventada: a tela não tem', 'tarefas.criar: é da F1', 'em dois módulos', 'tarefa.listar só lê']) expect(errado).toContain(trecho)
  })
})

describe('a bancada das telas: como o adaptador manda, fora da demonstração', () => {
  const app = api()
  let bancada: Awaited<ReturnType<typeof abrirBancada>>
  beforeAll(async () => {
    // O teste das rotas chama cada ferramenta do catálogo no mesmo minuto, e elas já passam das 300 que a equipe pode.
    LIMITES.equipe.porMinuto = 1_000_000
    bancada = await abrirBancada(app)
  })
  afterAll(async () => {
    await bancada.fechar()
    await app.close()
  })

  it('cada caso dos módulos grava a linha que a tela mostrou', async () => {
    const problemas: string[] = []
    for (const c of CASOS) problemas.push(...(await bancada.problemasDe(c)))
    expect(problemas).toEqual([])
  })

  it('nenhuma rota de ferramenta estranha o envelope da tela', async () => {
    const token = await bancada.entrar('u7')
    const estranharam: string[] = []
    for (const { nome } of ferramentas) {
      const r = await app.inject({ method: 'POST', url: `/v1/ferramentas/${nome}`, payload: { heild_tela: { ids: [] }, validar_apenas: true }, headers: { authorization: `Bearer ${token}`, 'idempotency-key': `env-${nome}` } })
      if (r.statusCode === 429 || r.body.includes('heild_tela')) estranharam.push(`${nome}: ${r.statusCode} ${r.body.slice(0, 160)}`)
    }
    expect(estranharam).toEqual([])
  })

  it('a bancada pega o campo trocado, que o esquema aceita, e a recusa', async () => {
    const nova = async (id: string) => banco()`insert into tarefa (escritorio_id, id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade) values ('esc-andrade', ${id}, 'fiscal', 'FIS-010', 'Bancada', 'pessoa', 'pessoa', 'a_fazer', now(), 'normal')`
    const caso = (id: string): CasoDaTela => ({ operacao: 'sessoes.confirmar', quem: 'u7', argumentos: [id, 'duplicada'], preparar: () => nova(id), confere: [{ tabela: 'tarefa', id, linha: { status: 'cancelada', cancelada_motivo: 'duplicada' } }] })
    const comTraducao = async (entrada: (a: unknown[]) => Record<string, unknown>, c: CasoDaTela) => {
      // Na frente: a operação de mentira passa na frente da do módulo que já a declara.
      MODULOS.unshift({ 'sessoes.confirmar': { traduzir: (a) => [{ ferramenta: 'tarefa.cancelar', entrada: entrada(a) }], exemplo: [] } })
      try {
        return (await bancada.problemasDe(c)).join('\n')
      } finally {
        MODULOS.shift()
      }
    }
    expect(await comTraducao(([id, motivo]) => ({ tarefa_id: id, motivo }), caso('tk-bancada-1'))).toBe('')
    expect(await comTraducao(([id]) => ({ tarefa_id: id, motivo: 'outro' }), caso('tk-bancada-2'))).toContain('cancelada_motivo')
    expect(await comTraducao(([id, motivo]) => ({ tarefa_id: motivo, motivo: id }), caso('tk-bancada-3'))).toMatch(/recusou \(422 NAO_ENCONTRADO\)[^]*tarefa\.status/)
    // `pulsos.criar` é só do laboratório: nenhum módulo a traduz.
    expect((await bancada.problemasDe({ ...caso('tk-bancada-4'), operacao: 'pulsos.criar' })).join()).toContain('sem tradução')
  })
})

describe('a recusa, para quem usa a tela', () => {
  it('regra de negócio vai como o servidor escreveu; o que é de sistema vira frase comum', () => {
    expect(avisoDeRecusa([recusaParaPessoa({ codigo: 'REGRA_DE_NEGOCIO', mensagem: 'Este horário já tem hora confirmada.' })])).toBe('Não foi gravado: Este horário já tem hora confirmada.')
    for (const codigo of ['USE_FERRAMENTA_TIPADA', 'ENTRADA_INVALIDA', 'ERRO_INTERNO']) expect(recusaParaPessoa({ codigo, mensagem: 'sessao_trabalho.inicio não se grava pela porta genérica' }).pessoa).not.toMatch(/sessao_trabalho|porta/)
    expect(avisoDeRecusa(['Um.', 'Um.', 'Dois.', 'Três.'].map((pessoa) => ({ pessoa })))).toBe('Não foi gravado: Um. Foram 2. Dois. Três.')
  })

  it('diz qual era a escrita: a pessoa pode ter feito outra depois, que gravou', () => {
    expect(avisoDeRecusa([{ pessoa: 'Sua conta não tem esse setor.', oque: 'a tarefa Fechar a folha' }])).toBe('Não foi gravado: Sua conta não tem esse setor. Era a tarefa Fechar a folha.')
    const [a, b, c, d] = ['a tarefa A', 'a tarefa B', 'a tarefa C', 'a tarefa D'].map((oque) => ({ pessoa: 'Sem acesso.', oque }))
    expect(avisoDeRecusa([a, b])).toBe('Não foi gravado: Sem acesso. Eram a tarefa A e a tarefa B.')
    expect(avisoDeRecusa([a, b, c, d])).toBe('Não foi gravado: Sem acesso. Eram a tarefa A, a tarefa B, a tarefa C e mais 1.')
    // Nome igual é contado, o que não tem nome entra no total, e nenhum motivo esconde as escritas dele.
    const ok = { pessoa: 'Sem acesso.', oque: 'a mensagem ok' }
    expect(avisoDeRecusa([ok, ok])).toBe('Não foi gravado: Sem acesso. Eram a mensagem ok (2 vezes).')
    expect(avisoDeRecusa([ok, { pessoa: 'Sem acesso.' }])).toBe('Não foi gravado: Sem acesso. Eram a mensagem ok e mais 1.')
    expect(avisoDeRecusa([a, { pessoa: 'Mês fechado', oque: 'a tarefa B' }, { ...c, talvez: true }])).toBe('Não foi gravado: Sem acesso. Era a tarefa A. Mês fechado. Era a tarefa B. Pode ter sido gravado ou não: Sem acesso. Era a tarefa C.')
    expect(avisoDeRecusa([{ pessoa: 'Sem ponto', oque: 'a tarefa X' }])).toBe('Não foi gravado: Sem ponto. Era a tarefa X.')
    expect(avisoDeRecusa([{ pessoa: 'a tarefa X já foi concluída.', oque: 'a tarefa X' }])).toBe('Não foi gravado: a tarefa X já foi concluída.')
  })

  it('sessão que caiu com o pedido já mandado: não afirma que não gravou', () => {
    for (const codigo of ['CONTA_INATIVA', 'SESSAO_INVALIDA']) {
      const aviso = avisoDeRecusa([recusaParaPessoa({ codigo, mensagem: 'x' }, 'a tarefa X', true)])
      expect(aviso).toMatch(/^Pode ter sido gravado ou não: .*a tarefa X.*confira antes de refazer/)
      expect(aviso).not.toContain('Não foi gravado')
    }
    expect(avisoDeRecusa([recusaParaPessoa({ codigo: 'SESSAO_INVALIDA' }, 'a tarefa X')])).toMatch(/^Não foi gravado: /)
    expect(avisoDeRecusa([{ pessoa: 'Um.' }, { pessoa: 'Dois.', talvez: true }])).toBe('Não foi gravado: Um. Pode ter sido gravado ou não: Dois.')
  })
})
