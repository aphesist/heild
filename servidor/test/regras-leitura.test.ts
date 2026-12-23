import { afterAll, describe, expect, it } from 'vitest'
import { CAMPOS_DO_CLIENTE, FIN, nomesTabelas, podeLerLinha, REGRAS_DE_LEITURA, TABELAS_DO_SERVIDOR, type EscopoLeitura, type NomeTabela, type Perfil } from '@heild/dominio'
import { ferramentas } from '@/nucleo/permissoes/ferramentas'
import { banco, tabelasDoBanco } from './ajuda.ts'

/**
 * Nenhuma tabela nasce aberta (BE-SYNC): toda tabela do banco tem a leitura declarada em
 * `app/src/nucleo/permissoes/regras-leitura.ts`. Faltou uma? Acrescente a linha dela lá:
 * em `REGRAS_DE_LEITURA` (a tela recebe) ou em `TABELAS_DO_SERVIDOR` (só ferramenta própria lê).
 */

afterAll(async () => {
  await banco().end({ timeout: 1 }).catch(() => {})
})

/** Perfil de uma conta com todos os módulos na assinatura. */
const perfil = (papel: string, vinculos: { setor: string; modo: string }[] = []): Perfil =>
  ({ usuario_id: 'u-teste', papel, vinculos, excecoes: [], modulos: [...new Set(ferramentas.map((f) => f.modulo))], carteira_ligada: false, carteira: [] }) as unknown as Perfil
const pessoa = (p: Perfil): EscopoLeitura => ({ ctx: { ator: { tipo: 'pessoa', perfil: p } } as unknown as EscopoLeitura['ctx'] })

describe('toda tabela tem a leitura declarada', () => {
  it('as do banco: na regra da tela ou na lista do servidor, nunca nas duas', async () => {
    const tabelas = await tabelasDoBanco()
    expect(tabelas.length).toBeGreaterThan(80)
    const semRegra = tabelas.filter((t) => !(t in REGRAS_DE_LEITURA) && !(t in TABELAS_DO_SERVIDOR))
    expect(semRegra, 'tabela sem leitura declarada: veja app/src/nucleo/permissoes/regras-leitura.ts').toEqual([])
    expect(tabelas.filter((t) => t in REGRAS_DE_LEITURA && t in TABELAS_DO_SERVIDOR)).toEqual([])
  })

  it('as declaradas existem (nome errado também é falta de regra), e o modelo inteiro está na regra', async () => {
    const tabelas = new Set(await tabelasDoBanco())
    expect(Object.keys(REGRAS_DE_LEITURA).filter((t) => !tabelas.has(t))).toEqual([])
    expect(Object.keys(TABELAS_DO_SERVIDOR).filter((t) => !tabelas.has(t))).toEqual([])
    expect(Object.keys(REGRAS_DE_LEITURA).sort()).toEqual([...nomesTabelas].sort())
  })

  it('o que o cliente recebe tem a lista de campos dele, só com coluna que existe, e nada além disso', async () => {
    expect(Object.keys(CAMPOS_DO_CLIENTE).sort()).toEqual(nomesTabelas.filter((t) => REGRAS_DE_LEITURA[t].cliente !== 'nunca').sort())
    const colunas = new Set((await banco()`select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'public'`).map((c) => String(c.c)))
    expect(Object.entries(CAMPOS_DO_CLIENTE).flatMap(([t, campos]) => campos!.map((c) => `${t}.${c}`)).filter((c) => !colunas.has(c))).toEqual([])
    expect(Object.entries(CAMPOS_DO_CLIENTE).filter(([, campos]) => campos!.includes('extras'))).toEqual([])
  })

  it('as ferramentas citadas são de leitura e estão no catálogo', () => {
    const citadas = Object.values(REGRAS_DE_LEITURA).flatMap((x) => (typeof x.equipe === 'object' ? x.equipe.ferramentas : []))
    for (const n of new Set([...citadas, ...Object.values(FIN)])) expect(ferramentas.find((f) => f.nome === n)?.nivel, n).toBe('ler')
    expect(Object.values(REGRAS_DE_LEITURA).some((x) => typeof x.equipe === 'object' && !x.equipe.ferramentas.length)).toBe(false)
  })

  it('a tabela só do servidor não avisa mudança pelo SSE', async () => {
    const avisam = await banco()`select distinct c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid where p.prosrc ilike '%into%mudanca%'`
    expect(avisam.length).toBeGreaterThan(50)
    expect(avisam.map((t) => String(t.relname)).filter((t) => t in TABELAS_DO_SERVIDOR)).toEqual([])
  })
})

describe('a declaração vale', () => {
  it('sem declaração, ninguém lê, nem o Administrador', () => {
    for (const p of [perfil('administrador'), perfil('gestor', [{ setor: 'fiscal', modo: 'gestao' }]), perfil('colaborador')]) {
      expect(podeLerLinha(pessoa(p), 'tabela_nova' as NomeTabela, { id: 'x', escritorio_id: 'e' } as never)).toBe(false)
      for (const t of Object.keys(TABELAS_DO_SERVIDOR)) expect(podeLerLinha(pessoa(p), t as NomeTabela, { id: 'x', escritorio_id: 'e' } as never), t).toBe(false)
    }
  })

  it('a conta sem setor só lê, de uma linha sem dono, o que está declarado como de toda a equipe', () => {
    const semSetor = pessoa(perfil('colaborador'))
    const le = nomesTabelas.filter((t) => podeLerLinha(semSetor, t, { id: 'x', escritorio_id: 'e', cliente_id: null, setor_id: null } as never))
    const abertas = nomesTabelas.filter((t) => {
      const q = REGRAS_DE_LEITURA[t].equipe
      return q === 'equipe' || q === 'linha_ou_equipe' || (typeof q === 'object' && q.ferramentas.some((n) => ['geral', 'alvo'].includes(ferramentas.find((f) => f.nome === n)?.setor ?? '')))
    })
    expect(le.filter((t) => !abertas.includes(t))).toEqual([])
  })

  it('o holerite é do DP, do Gestor e do Administrador; o resto do cliente, de quem tem a carteira', () => {
    const le = (p: Perfil, tipo: string) => podeLerLinha(pessoa(p), 'documento', { id: 'x', escritorio_id: 'e', cliente_id: 'c1', tipo } as never)
    const [fiscal, dp] = ['fiscal', 'dp'].map((setor) => perfil('colaborador', [{ setor, modo: 'execucao' }])) as [Perfil, Perfil]
    for (const tipo of ['holerite', 'folha']) expect([le(perfil('administrador'), tipo), le(dp, tipo), le(fiscal, tipo)], tipo).toEqual([true, true, false])
    expect([le(dp, 'guia'), le(fiscal, 'guia')]).toEqual([true, true])
  })

  it('a pessoa do cliente não recebe a tabela declarada `nunca`, nem linha de outro cliente', () => {
    const cliente = { ctx: { ator: { tipo: 'pessoa_cliente', cliente_id: 'c1' } } } as unknown as EscopoLeitura
    for (const t of nomesTabelas) {
      const le = (cliente_id: string | null) => podeLerLinha(cliente, t, { id: 'c1', escritorio_id: 'e', cliente_id } as never)
      if (REGRAS_DE_LEITURA[t].cliente === 'nunca') expect(le('c1') || le(null), t).toBe(false)
      if (t !== 'cliente') expect(le('c2'), t).toBe(false)
    }
  })
})
