import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { entidadePorRepo, METODOS_GENERICOS, MODULOS, type TraducaoDoModulo } from '@heild/dominio'
import { PASTA_CONTRATOS } from '../src/contratos.ts'
import { operacoes } from '../src/executor/operacoes.ts'

/** A tela de cada módulo no tradutor (BE-SYNC, "Como ligar a tela de um módulo"): o que ela manda, a ferramenta aceita. */

const { ferramentas } = JSON.parse(readFileSync(path.join(PASTA_CONTRATOS, 'ferramentas.json'), 'utf8')) as { ferramentas: { nome: string; inputSchema: Record<string, unknown>; annotations: { readOnlyHint?: boolean } }[] }
const porNome = new Map(ferramentas.map((f) => [f.nome, f]))

function problemasDe(modulos: TraducaoDoModulo[]): string[] {
  const p: string[] = []
  const vistas = new Set<string>()
  for (const [operacao, o] of modulos.flatMap((m) => Object.entries(m))) {
    const ponto = operacao.lastIndexOf('.')
    if (vistas.has(operacao)) p.push(`${operacao}: em dois módulos`)
    vistas.add(operacao)
    if (!operacoes.has(operacao)) p.push(`${operacao}: a tela não tem essa operação`)
    if (entidadePorRepo.has(operacao.slice(0, ponto)) && METODOS_GENERICOS.has(operacao.slice(ponto + 1))) p.push(`${operacao}: é da F1, que o tradutor já faz`)
    const chamadas = o.traduzir(o.exemplo)
    if (!chamadas?.length) p.push(`${operacao}: o exemplo não virou ferramenta`)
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
