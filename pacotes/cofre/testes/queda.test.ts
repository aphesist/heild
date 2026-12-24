import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { autorizarPerfil, carregarPerfil, colunasDaDecisao, comEscritorio, comPapel, naDecisaoDoCartao, PAPEL_COFRE, PAPEL_ESCRITA, PAPEL_WORKER, seloConfere, type DecisaoDoCartao, type Tx } from '@heild/processos'
import { type PedidoUso } from '../src/index.ts'
import { gerarA1, servidorHttps } from './a1.ts'
import { adulterarCartao, cartao, conectarTeste, montarCofre, pessoa, semear, type Semente } from './ambiente.ts'

/**
 * A aprovação cai quando quem aprovou perde o acesso. O cofre lê só o cartão, e a perda é marcada nele pela mesma
 * transação que tira o acesso; o que tem data para acabar vai no cartão, dentro do selo, desde a decisão.
 */
const sql = conectarTeste()
const par = generateKeyPairSync('ed25519')
const ferramenta = 'notas.manifestar'
const CHAVE = `3525${'0'.repeat(38)}12`
const entrada = { nota_id: 'n-1', chave: CHAVE, evento: 'confirmada', justificativa: null }
let s: Semente
let sefaz: Awaited<ReturnType<typeof servidorHttps>>

beforeAll(async () => {
  sefaz = await servidorHttps(['www1.nfe.fazenda.gov.br', 'hom1.nfe.fazenda.gov.br'], () => ({ corpo: 'ok' }), { mtls: true })
})
afterAll(async () => {
  await sefaz.fechar()
  await sql.end()
})
beforeEach(async () => {
  s = await semear(sql)
})

/** Um cartão aprovado por esta pessoa, de uma execução do Fiscal para o cliente da semente, com o ato ainda por sair. */
async function aprovado(quem = 'u-fiscal', o: { vale_ate?: Date; modulo?: string; estado?: string } = {}) {
  const id = await cartao(sql, s.esc, { ferramenta, argumentos: { ...entrada, cliente_id: s.cliente }, decidido_por: quem, pode_aprovar: [quem], selar: par.privateKey, vale_ate: o.vale_ate, execucao: o.estado })
  await sql`update execucao set cliente_id = ${s.cliente} where escritorio_id = ${s.esc} and id = (select execucao_id from cartao_aprovacao where escritorio_id = ${s.esc} and id = ${id})`
  if (o.modulo) await adulterarCartao(sql, s.esc, id, { extras: sql.json({ modulo: o.modulo }) })
  return id
}
const marca = async (id: string) => (await sql`select decisao_revogada_em as em, decisao_revogada_motivo as motivo from cartao_aprovacao where escritorio_id = ${s.esc} and id = ${id}`)[0]!
async function cofre() {
  const m = montarCofre(sql, { rede: { resolver: (h: string) => sefaz.resolver(h) }, chaves_do_selo: [par.publicKey] })
  const a1 = gerarA1({ cnpj: s.cnpj })
  const admin = await pessoa(sql, s.esc, 'u-admin', 'tela')
  const c = await m.cofre.depositar(admin, { tipo: 'a1_cliente', cliente_id: s.cliente, pfx: a1.pfx, senha: a1.senha })
  await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['captura', 'manifestacao_ciencia', 'manifestacao_conclusiva'], termo_versao: 'v1' })
  /** Como o worker pede: a assinatura do ato, com o cartão. */
  return (cartao_id: string) =>
    m.usar({ escritorio_id: s.esc, credencial_id: c.id, conector: 'dfe', capacidade: 'nfe.manifestar', conexao_id: 'cx-dfe', cliente_id: s.cliente, cartao_id, entrada, uso: { tipo: 'assinar_evento_nfe', evento: { nome: 'confirmada', chave: CHAVE, justificativa: null } } } as PedidoUso).then(
      () => 'passou',
      (e: unknown) => (e as { codigo: string }).codigo,
    )
}
/** A escrita de acesso como a API faz: com o papel dela e o escritório da sessão. */
const naApi = (fazer: (tx: Tx) => Promise<unknown>) => comEscritorio(comPapel(sql, PAPEL_ESCRITA), s.esc, fazer)
const vinculo = (u: string, setor: string, o: { modo?: string; de?: string; ate?: string | null } = {}) => (tx: Tx) =>
  tx`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de, vigente_ate) values (${s.esc}, ${u}, ${setor}, ${o.modo ?? 'execucao'}, ${o.de ?? '2026-01-01'}, ${o.ate ?? null})`
const excecao = (o: { efeito?: string; nivel?: string | null; tela?: string; ate?: string | null; quem?: string }) => (tx: Tx) =>
  tx`insert into excecao_tela (escritorio_id, usuario_id, tela_ou_ferramenta, efeito, nivel_max, motivo, vigente_de, vigente_ate) values (${s.esc}, ${o.quem ?? 'u-fiscal'}, ${o.tela ?? 'aba.fiscal'}, ${o.efeito ?? 'liberar'}, ${o.nivel ?? null}, 'teste', '2026-01-01', ${o.ate ?? null})`
const carteira = (cliente: string) => (tx: Tx) => tx`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${s.esc}, 'u-fiscal', ${cliente})`
const ligarCarteira = (tx: Tx) => tx`update escritorio set carteira_ligada = true where id = ${s.esc}`
const daqui = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10)

type Caso = { nome: string; antes?: ((tx: Tx) => Promise<unknown>)[]; muda: (tx: Tx) => Promise<unknown>; motivo?: RegExp; quem?: string; modulo?: string }
const doFiscal = (tx: Tx) => tx`where usuario_id = 'u-fiscal' and arquivado_em is null`

describe('a perda de acesso derruba a aprovação que ainda não saiu', () => {
  const PERDAS: Caso[] = [
    { nome: 'conta bloqueada', muda: (tx) => tx`update usuario set situacao = 'bloqueado' where id = 'u-fiscal'`, motivo: /conta/ },
    { nome: 'conta desativada', muda: (tx) => tx`update usuario set situacao = 'desativado' where id = 'u-fiscal'`, motivo: /conta/ },
    { nome: 'conta arquivada', muda: (tx) => tx`update usuario set arquivado_em = now() where id = 'u-fiscal'`, motivo: /conta/ },
    { nome: 'papel rebaixado', quem: 'u-gestora', muda: (tx) => tx`update usuario set papel = 'colaborador' where id = 'u-gestora'`, motivo: /papel/ },
    { nome: 'Administrador rebaixado', quem: 'u-admin', muda: (tx) => tx`update usuario set papel = 'gestor' where id = 'u-admin'`, motivo: /papel/ },
    { nome: 'setor arquivado', muda: (tx) => tx`update vinculo_setor set arquivado_em = now() ${doFiscal(tx)}`, motivo: /setor/ },
    { nome: 'setor apagado', muda: (tx) => tx`delete from vinculo_setor ${doFiscal(tx)}`, motivo: /setor/ },
    { nome: 'setor com fim mais cedo', muda: (tx) => tx`update vinculo_setor set vigente_ate = ${daqui(3)} ${doFiscal(tx)}`, motivo: /setor/ },
    { nome: 'gestão vira execução', antes: [(tx) => tx`update vinculo_setor set modo = 'gestao' ${doFiscal(tx)}`], muda: (tx) => tx`update vinculo_setor set modo = 'execucao' ${doFiscal(tx)}`, motivo: /setor/ },
    { nome: 'setor passa a outra pessoa', muda: (tx) => tx`update vinculo_setor set usuario_id = 'u-ana' ${doFiscal(tx)}`, motivo: /setor/ },
    { nome: 'cliente fora da carteira', antes: [carteira('c-1'), ligarCarteira], muda: (tx) => tx`update carteira_cliente set arquivado_em = now() ${doFiscal(tx)}`, motivo: /carteira/ },
    { nome: 'cliente fora da carteira, com a liberação acabando antes da decisão', antes: [carteira('c-1'), ligarCarteira, excecao({ ate: daqui(3) })], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}`, motivo: /carteira/ },
    { nome: 'cliente fora da carteira, com a liberação de outro setor', antes: [carteira('c-1'), ligarCarteira, excecao({ tela: 'aba.contabil' })], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}`, motivo: /carteira/ },
    { nome: 'cliente fora da carteira, com a liberação só para ver', antes: [carteira('c-1'), ligarCarteira, excecao({ nivel: 'ler' })], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}`, motivo: /carteira/ },
    { nome: 'cliente apagado da carteira', antes: [carteira('c-1'), ligarCarteira], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}`, motivo: /carteira/ },
    { nome: 'escritório passa a limitar por carteira', antes: [carteira('c-2')], muda: ligarCarteira, motivo: /limitar por carteira/ },
    { nome: 'liberação retirada', antes: [excecao({})], muda: (tx) => tx`update excecao_tela set arquivado_em = now() ${doFiscal(tx)}`, motivo: /liberação/ },
    { nome: 'liberação apagada', antes: [excecao({ tela: 'fiscal.notas' })], muda: (tx) => tx`delete from excecao_tela ${doFiscal(tx)}`, motivo: /liberação/ },
    { nome: 'liberação encurtada', antes: [excecao({ ate: daqui(30) })], muda: (tx) => tx`update excecao_tela set vigente_ate = ${daqui(5)} ${doFiscal(tx)}`, motivo: /liberação/ },
    { nome: 'liberação só para ver', antes: [excecao({})], muda: (tx) => tx`update excecao_tela set nivel_max = 'ler' ${doFiscal(tx)}`, motivo: /liberação|bloqueio/ },
    { nome: 'bloqueio novo', muda: excecao({ efeito: 'bloquear' }), motivo: /bloqueio/ },
    { nome: 'bloqueio estendido', antes: [excecao({ efeito: 'bloquear', ate: daqui(1) })], muda: (tx) => tx`update excecao_tela set vigente_ate = null ${doFiscal(tx)}`, motivo: /bloqueio/ },
    { nome: 'módulo fora da assinatura', modulo: 'arquivos', muda: (tx) => tx`update assinatura set modulos = array_remove(modulos, 'arquivos')`, motivo: /módulo/ },
    { nome: 'assinatura com fim', modulo: 'arquivos', muda: (tx) => tx`update assinatura set vigente_ate = ${daqui(2)}`, motivo: /módulo/ },
  ]
  const GANHOS: Caso[] = [
    { nome: 'papel sobe', muda: (tx) => tx`update usuario set papel = 'gestor' where id = 'u-fiscal'` },
    { nome: 'nome muda', muda: (tx) => tx`update usuario set nome = 'Fábio' where id = 'u-fiscal'` },
    { nome: 'setor novo', muda: vinculo('u-fiscal', 'contabil') },
    { nome: 'execução vira gestão', muda: (tx) => tx`update vinculo_setor set modo = 'gestao' ${doFiscal(tx)}` },
    { nome: 'setor com fim mais tarde', antes: [(tx) => tx`update vinculo_setor set vigente_ate = ${daqui(3)} ${doFiscal(tx)}`], muda: (tx) => tx`update vinculo_setor set vigente_ate = ${daqui(9)} ${doFiscal(tx)}` },
    { nome: 'um de dois vínculos iguais', antes: [vinculo('u-fiscal', 'fiscal', { modo: 'gestao' })], muda: (tx) => tx`delete from vinculo_setor where usuario_id = 'u-fiscal' and modo = 'execucao'` },
    { nome: 'outro setor da pessoa sai', antes: [vinculo('u-fiscal', 'contabil')], muda: (tx) => tx`delete from vinculo_setor where usuario_id = 'u-fiscal' and setor_id = 'contabil'` },
    { nome: 'o setor de outra pessoa sai', muda: (tx) => tx`delete from vinculo_setor where usuario_id = 'u-ana'` },
    { nome: 'vínculo que já tinha acabado', antes: [vinculo('u-fiscal', 'fiscal', { ate: '2026-02-01' })], muda: (tx) => tx`delete from vinculo_setor where usuario_id = 'u-fiscal' and vigente_ate is not null` },
    { nome: 'o Administrador perde um vínculo', quem: 'u-admin', antes: [vinculo('u-admin', 'fiscal')], muda: (tx) => tx`delete from vinculo_setor where usuario_id = 'u-admin'` },
    { nome: 'liberação nova', muda: excecao({}) },
    { nome: 'bloqueio tirado', antes: [excecao({ efeito: 'bloquear', tela: 'outra' })], muda: (tx) => tx`delete from excecao_tela ${doFiscal(tx)}` },
    { nome: 'bloqueio de outro setor', muda: excecao({ efeito: 'bloquear', tela: 'aba.contabil' }) },
    { nome: 'cliente novo na carteira', antes: [carteira('c-1'), ligarCarteira], muda: carteira('c-2') },
    { nome: 'outro cliente sai da carteira', antes: [carteira('c-1'), carteira('c-2'), ligarCarteira], muda: (tx) => tx`delete from carteira_cliente where cliente_id = 'c-2'` },
    { nome: 'carteira desligada: sair dela não tira nada', antes: [carteira('c-1')], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}` },
    { nome: 'cliente fora da carteira, com a liberação', antes: [carteira('c-1'), ligarCarteira, excecao({})], muda: (tx) => tx`delete from carteira_cliente ${doFiscal(tx)}` },
    { nome: 'limita por carteira, com a liberação', antes: [carteira('c-2'), excecao({})], muda: ligarCarteira },
    { nome: 'limita por carteira, e o cliente está nela', antes: [carteira('c-1')], muda: ligarCarteira },
    { nome: 'módulo novo', modulo: 'arquivos', muda: (tx) => tx`update assinatura set modulos = array_append(modulos, 'crm')` },
    { nome: 'outro módulo sai', modulo: 'arquivos', muda: (tx) => tx`update assinatura set modulos = array_remove(modulos, 'painel')` },
  ]

  it.each(PERDAS)('derruba: $nome', async ({ antes, muda, motivo, quem, modulo }) => {
    for (const a of antes ?? []) await naApi(a)
    const pedir = await cofre()
    const id = await aprovado(quem, { modulo })
    expect([await marca(id), await pedir(id)]).toEqual([{ em: null, motivo: null }, 'passou'])
    await naApi(muda)
    expect(await marca(id)).toEqual({ em: expect.any(Date), motivo: expect.stringMatching(motivo!) })
    expect(await pedir(id)).toBe('SEM_CARTAO')
  })

  it.each(GANHOS)('não derruba: $nome', async ({ antes, muda, quem, modulo }) => {
    for (const a of antes ?? []) await naApi(a)
    const pedir = await cofre()
    const id = await aprovado(quem, { modulo })
    await naApi(muda)
    expect(await marca(id)).toEqual({ em: null, motivo: null })
    expect(await pedir(id)).toBe('passou')
  })

  it('só a decisão cujo ato ainda não saiu cai, e só a daquele escritório', async () => {
    const outro = await semear(sql)
    const [pendente, feito, cancelado, aSair] = [await cartao(sql, s.esc, { ferramenta, argumentos: entrada, status: 'pendente', pode_aprovar: ['u-fiscal'] }), await aprovado('u-fiscal', { estado: 'concluida' }), await aprovado('u-fiscal', { estado: 'cancelada' }), await aprovado()]
    const confirmado = await aprovado('u-fiscal', { estado: 'falhou' })
    await sql`insert into efeito_externo (escritorio_id, chave, execucao_id, ferramenta, cartao_id, argumentos_hash, estado) select ${s.esc}, 'x:1', execucao_id, ${ferramenta}, id, 'x', 'confirmado' from cartao_aprovacao where id = ${confirmado}`
    const deFora = await cartao(sql, outro.esc, { ferramenta, argumentos: entrada, decidido_por: 'u-fiscal', pode_aprovar: ['u-fiscal'] })
    await naApi((tx) => tx`update usuario set situacao = 'bloqueado' where id = 'u-fiscal'`)
    const marcados = await sql`select id from cartao_aprovacao where id = any(${[pendente, feito, cancelado, aSair, confirmado, deFora]}) and decisao_revogada_em is not null`
    expect(marcados.map((c) => c.id)).toEqual([aSair])
  })
})

describe('ao entrar, a migração marca uma vez as decisões de quem já tinha perdido o acesso', () => {
  const passada = () => {
    const m = readFileSync(new URL('../../../app/supabase/migrations/20261224100000_mcp_aprovacao_que_cai.sql', import.meta.url), 'utf8')
    const comando = m.slice(m.indexOf('-- passada única: início'), m.indexOf('-- passada única: fim'))
    // Os outros testes usam o mesmo banco ao mesmo tempo: aqui ela só alcança este escritório.
    const so_este = comando.replace('where c.status in', `where c.escritorio_id = '${s.esc}' and c.status in`)
    expect(so_este).not.toBe(comando)
    return so_este
  }
  /** A perda de antes da migração: sem os gatilhos. */
  const antesDela = (fazer: (tx: Tx) => Promise<unknown>) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`select set_config('app.escritorio_id', ${s.esc}, true)`
      await fazer(tx as unknown as Tx)
    })
  /** A regra do motor (`autorizarPerfil`, com o perfil de agora) para este ato e este cliente. */
  const motorDeixa = (quem = 'u-fiscal') =>
    comEscritorio(sql, s.esc, async (tx) => {
      const perfil = await carregarPerfil(tx, quem)
      return perfil !== null && autorizarPerfil(perfil, { nome: ferramenta, modulo: 'painel', nivel: 'executar', setor: 'alvo' }, { setor_id: 'fiscal', cliente_id: s.cliente }).permitido
    })
  const deU = (tx: Tx) => tx`where escritorio_id = ${s.esc} and usuario_id = 'u-fiscal'`
  it.each<Caso>([
    { nome: 'conta bloqueada', muda: (tx) => tx`update usuario set situacao = 'bloqueado' where escritorio_id = ${s.esc} and id = 'u-fiscal'`, motivo: /conta/ },
    { nome: 'conta arquivada', muda: (tx) => tx`update usuario set arquivado_em = now() where escritorio_id = ${s.esc} and id = 'u-fiscal'`, motivo: /conta/ },
    { nome: 'sem o vínculo', muda: (tx) => tx`delete from vinculo_setor ${deU(tx)}`, motivo: /setor/ },
    { nome: 'vínculo que acabou', muda: (tx) => tx`update vinculo_setor set vigente_ate = '2026-02-01' ${deU(tx)}`, motivo: /setor/ },
    { nome: 'bloqueio depois da decisão', muda: excecao({ efeito: 'bloquear' }), motivo: /bloqueio/ },
    { nome: 'nada mudou', muda: async () => {} },
    { nome: 'sem o vínculo, com a liberação', muda: async (tx) => (await tx`delete from vinculo_setor ${deU(tx)}`, excecao({})(tx)) },
    { nome: 'bloqueio de outro setor', muda: excecao({ efeito: 'bloquear', tela: 'aba.contabil' }) },
    { nome: 'bloqueio que já havia quando decidiu', muda: async (tx) => (await excecao({ efeito: 'bloquear' })(tx), tx`update excecao_tela set criado_em = '2026-01-01' ${deU(tx)}`), motivo: /bloqueio/ },
    { nome: 'bloqueio de uma tela que não é a do setor', muda: excecao({ efeito: 'bloquear', tela: 'outra' }) },
    { nome: 'liberação de uma tela que não é a do setor, sem o vínculo', muda: async (tx) => (await tx`delete from vinculo_setor ${deU(tx)}`, excecao({ tela: 'fiscal.notas' })(tx)), motivo: /setor/ },
    { nome: 'liberação e bloqueio do mesmo setor', muda: async (tx) => (await excecao({})(tx), excecao({ efeito: 'bloquear' })(tx)), motivo: /bloqueio/ },
    { nome: 'liberação só para ver', muda: excecao({ nivel: 'ler' }), motivo: /bloqueio/ },
    { nome: 'fora da carteira, com a liberação de outro setor', muda: async (tx) => (await excecao({ tela: 'aba.contabil' })(tx), ligarCarteira(tx)), motivo: /carteira/ },
    { nome: 'o Administrador, sem vínculo', quem: 'u-admin', muda: async () => {} },
    { nome: 'bloqueio que começa amanhã', muda: async (tx) => (await excecao({ efeito: 'bloquear' })(tx), tx`update excecao_tela set vigente_de = ${daqui(1)} ${deU(tx)}`), motivo: /bloqueio/ },
    { nome: 'bloqueio marcado antes da decisão, que ainda vai começar', muda: async (tx) => (await excecao({ efeito: 'bloquear' })(tx), tx`update excecao_tela set criado_em = '2026-01-01', vigente_de = ${daqui(3)} ${deU(tx)}`), motivo: /bloqueio/ },
    { nome: 'bloqueio que já acabou', muda: excecao({ efeito: 'bloquear', ate: '2026-02-01' }) },
    { nome: 'liberação que só começa amanhã não segura', muda: async (tx) => (await tx`delete from vinculo_setor ${deU(tx)}`, await excecao({})(tx), tx`update excecao_tela set vigente_de = ${daqui(1)} ${deU(tx)}`), motivo: /setor/ },
    { nome: 'cliente fora da carteira', muda: async (tx) => (await carteira('c-2')(tx), ligarCarteira(tx)), motivo: /carteira/ },
    { nome: 'cliente arquivado na carteira', muda: async (tx) => (await carteira('c-1')(tx), await tx`update carteira_cliente set arquivado_em = now() ${deU(tx)}`, ligarCarteira(tx)), motivo: /carteira/ },
    { nome: 'cliente na carteira', muda: async (tx) => (await carteira('c-1')(tx), ligarCarteira(tx)) },
    { nome: 'fora da carteira, com a liberação', muda: async (tx) => (await excecao({})(tx), ligarCarteira(tx)) },
    { nome: 'fora da carteira, com ela desligada', muda: carteira('c-2') },
    { nome: 'módulo retirado', muda: (tx) => tx`update assinatura set modulos = array_remove(modulos, 'painel') where escritorio_id = ${s.esc}`, motivo: /módulo/ },
    { nome: 'módulo retirado, até para o Administrador', quem: 'u-admin', muda: (tx) => tx`update assinatura set modulos = array_remove(modulos, 'painel') where escritorio_id = ${s.esc}`, motivo: /módulo/ },
    { nome: 'assinatura que acabou', muda: (tx) => tx`update assinatura set vigente_ate = '2026-02-01' where escritorio_id = ${s.esc}`, motivo: /módulo/ },
    { nome: 'outro módulo retirado', muda: (tx) => tx`update assinatura set modulos = array_remove(modulos, 'arquivos') where escritorio_id = ${s.esc}` },
  ])('$nome', async ({ nome, muda, motivo, quem }) => {
    const pedir = await cofre()
    const [id, feito] = [await aprovado(quem), await aprovado(quem, { estado: 'concluida' })]
    await antesDela(muda)
    expect([await marca(id), await pedir(id)]).toEqual([{ em: null, motivo: null }, 'passou'])
    await sql.unsafe(passada())
    expect(await marca(id)).toEqual(motivo ? { em: expect.any(Date), motivo: expect.stringMatching(motivo) } : { em: null, motivo: null })
    expect(await pedir(id)).toBe(motivo ? 'SEM_CARTAO' : 'passou')
    // A mesma resposta que o motor dá antes do ato, sobre a mesma linha. O que ele deixa hoje e a passada marca é só o
    // que já tem data para começar.
    expect(await motorDeixa(quem)).toBe(!motivo || /^bloqueio.* começa/.test(nome))
    expect(await marca(feito)).toEqual({ em: null, motivo: null })
  })

  it('a ferramenta que serve a todos os setores não depende de vínculo, e a carteira continua valendo', async () => {
    const geral = { nome: 'documento.atualizar', modulo: 'arquivos', nivel: 'executar', setor: 'geral' } as const
    const motor = () => comEscritorio(sql, s.esc, async (tx) => autorizarPerfil((await carregarPerfil(tx, 'u-fiscal'))!, geral, { setor_id: 'fiscal', cliente_id: s.cliente }).permitido)
    for (const [nome, muda, cai] of [
      ['sem o vínculo', (tx: Tx) => tx`delete from vinculo_setor ${deU(tx)}`, false],
      ['fora da carteira, com a liberação do setor', async (tx: Tx) => (await excecao({})(tx), ligarCarteira(tx)), true],
    ] as const) {
      const id = await aprovado()
      await adulterarCartao(sql, s.esc, id, { ferramenta: geral.nome })
      await antesDela(muda)
      await sql.unsafe(passada())
      expect([(await marca(id)).em !== null, await motor()], nome).toEqual([cai, !cai])
    }
  })

  it('quem não vê tudo não a aplica calado: com RLS por cima, ou com a marca que não pegou, ela para', async () => {
    const id = await aprovado()
    await antesDela((tx) => tx`update usuario set situacao = 'bloqueado' where escritorio_id = ${s.esc} and id = 'u-fiscal'`)
    const aplicar = (antes: (tx: Tx) => Promise<unknown>) => sql.begin(async (tx) => (await antes(tx as unknown as Tx), await tx.unsafe(passada())))
    // O papel que lê e escreve cartões, mas sob RLS: sem a conferência, veria nada e terminaria sem erro.
    await expect(aplicar((tx) => tx.unsafe(`set local role ${PAPEL_WORKER}`))).rejects.toThrow(/precisa do dono das tabelas/)
    // Algo engoliu a escrita: a marca não ficou.
    await expect(aplicar((tx) => tx.unsafe(`
      create function pg_temp.engolir() returns trigger language plpgsql as 'begin return null; end';
      create trigger a_engole before update on public.cartao_aprovacao for each row execute function pg_temp.engolir()`))).rejects.toThrow(/Sobraram 1 aprovações/)
    expect((await marca(id)).em).toBeNull()
    await sql.unsafe(passada())
    expect((await marca(id)).em).toEqual(expect.any(Date))
  })
})

describe('a marca e o prazo não se escrevem por fora', () => {
  it('a API, o worker e o cofre não põem a marca nem a tiram, nem trocando quem decidiu no mesmo comando', async () => {
    const [caiu, vale] = [await aprovado(), await aprovado('u-gestora')]
    await naApi((tx) => tx`update usuario set situacao = 'bloqueado' where id = 'u-fiscal'`)
    for (const papel of [PAPEL_ESCRITA, PAPEL_WORKER, PAPEL_COFRE]) {
      const como = (fazer: (tx: Tx) => Promise<unknown>) => comEscritorio(comPapel(sql, papel), s.esc, fazer)
      const [p, permitido] = [papel, /não se desfaz|já foi decidido por|permission denied/]
      await expect(como((tx) => tx`update cartao_aprovacao set decisao_revogada_em = null, decisao_revogada_motivo = null where id = ${caiu}`), p).rejects.toThrow(permitido)
      await expect(como((tx) => tx`update cartao_aprovacao set decisao_revogada_em = null, decidido_por = 'u-gestora' where id = ${caiu}`), p).rejects.toThrow(/./)
      await expect(como((tx) => naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set decisao_revogada_em = null, decisao_revogada_motivo = null, decidido_por = 'u-gestora' where id = ${caiu}`)), p).rejects.toThrow(permitido)
      await expect(como((tx) => tx`update cartao_aprovacao set decisao_revogada_em = now(), decisao_revogada_motivo = 'x' where id = ${vale}`), p).rejects.toThrow(/só cai quando muda o acesso|permission denied/)
      await expect(como((tx) => tx`select derrubar_decisoes(${s.esc}, 'u-gestora', 'x')`), p).rejects.toThrow(/permission denied/)
      await expect(como((tx) => tx`update cartao_aprovacao set decisao_vale_ate = now() + interval '9 years' where id = ${vale}`), p).rejects.toThrow(/só entra pela decisão|permission denied/)
      await expect(como((tx) => naDecisaoDoCartao(tx, () => tx`update cartao_aprovacao set decisao_vale_ate = now() + interval '9 years' where id = ${vale}`)), p).rejects.toThrow(/só entra pela decisão|permission denied/)
    }
    expect([(await marca(caiu)).em, (await marca(vale)).em]).toEqual([expect.any(Date), null])
    // Nem recuperar o acesso devolve a decisão.
    await naApi((tx) => tx`update usuario set situacao = 'ativo' where id = 'u-fiscal'`)
    expect((await marca(caiu)).em).toEqual(expect.any(Date))
  })
})

describe('o prazo da decisão', () => {
  it('o cofre aceita até a hora marcada, e depois não', async () => {
    const pedir = await cofre()
    const [hoje, acabou] = [await aprovado('u-fiscal', { vale_ate: new Date(Date.now() + 86_400_000) }), await aprovado('u-fiscal', { vale_ate: new Date(Date.now() - 1000) })]
    expect([await pedir(hoje), await pedir(acabou)]).toEqual(['passou', 'SEM_CARTAO'])
  })

  it('está dentro do selo: adiar, tirar ou pôr um prazo desfaz a assinatura', async () => {
    const pedir = await cofre()
    const comPrazo = await aprovado('u-fiscal', { vale_ate: new Date(Date.now() + 86_400_000) })
    const sem = await aprovado()
    const ler = async (id: string) => (await sql`select ${colunasDaDecisao(sql as never)} from cartao_aprovacao c where c.id = ${id}`)[0] as unknown as DecisaoDoCartao & { selo: string }
    for (const id of [comPrazo, sem]) expect(seloConfere(await ler(id), (await ler(id)).selo, par.publicKey)).toBe(true)
    for (const [id, vale] of [[comPrazo, new Date(Date.now() + 9 * 86_400_000)], [comPrazo, null], [sem, new Date(Date.now() + 86_400_000)]] as const) {
      await adulterarCartao(sql, s.esc, id, { decisao_vale_ate: vale })
      expect(seloConfere(await ler(id), (await ler(id)).selo, par.publicKey), String(vale)).toBe(false)
      expect(await pedir(id), String(vale)).toBe('SEM_CARTAO')
    }
  })
})
