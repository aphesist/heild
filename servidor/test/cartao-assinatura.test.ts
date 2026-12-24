import { generateKeyPairSync } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { canonizar, sha256Hex } from '@heild/dominio'
import { colunasDaDecisao, seloConfere, type DecisaoDoCartao } from '@heild/processos'
import { config, exigirSegredos } from '../src/config.ts'
import { naDecisaoDoCartao } from '../src/executor/cartao.ts'
import { assinarCartao, assinaturaConfere } from '../src/executor/assinatura.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O cartão que guarda uma ação roda com o poder de quem ele diz que pediu. Se qualquer conta pudesse
 * criar um, escreveria o próprio nome em "pode aprovar", poria o Administrador como dono e aprovaria.
 */
const app = api()
const E = 'esc-andrade'
const INTEGRANTE = 'i-atendimento'
let adm: string // u1: Administradora, dona do integrante.
let atendimento: string // u4: Colaborador de outro setor, não mexe na tarefa do DP.
let tarefa: string
let titulo: string
beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: E, usuario_id: 'u1' })
  atendimento = await entrar(app, { escritorio_id: E, usuario_id: 'u4' })
  ;[{ id: tarefa, titulo }] = (await banco()`select id, titulo from tarefa where escritorio_id = ${E} and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`) as unknown as [{ id: string; titulo: string }]
})
afterAll(() => app.close())

const comando = () => ({ tipo: 'operacao', operacao: 'tarefas.atualizar', argumentos: [tarefa, { titulo: 'Forjado' }, {}], ids: [] })
const tituloDeAgora = async () => (await banco()`select titulo from tarefa where escritorio_id = ${E} and id = ${tarefa}`)[0]!.titulo
/** O cartão como quem ataca o monta: tudo certo, com o hash que qualquer um calcula. */
const forjado = (id: string, mais: Record<string, unknown> = {}) => ({
  id, ferramenta: 'tarefa.atualizar', resumo_humano: 'Forjado', pode_aprovar: ['u4'], status: 'pendente',
  pedido_por_tipo: 'integrante', pedido_por_id: INTEGRANTE, usuario_dono_id: 'u1',
  argumentos: { rotulo: 'tarefa.atualizar', comando: comando(), confiavel: true },
  argumentos_hash: sha256Hex(canonizar({ rotulo: 'tarefa.atualizar', comando: comando() })),
  ...mais,
})
const linhas = (linha: Record<string, unknown>, quem = atendimento) => operacao(app, quem, { tipo: 'linhas', gravar: [{ tabela: 'cartao_aprovacao', linha }], remover: [] })
const decidir = (cartao_id: string, quem = atendimento) => ferramenta(app, quem, 'aprovacao.decidir', { cartao_id, decisao: 'aprovado' })
/** Direto no banco, como superusuário: a linha que nenhuma porta deixaria passar. */
const plantar = (c: Record<string, unknown>) => banco()`insert into cartao_aprovacao ${banco()({ escritorio_id: E, ...c } as never)}`
const linha = async (id: string) => (await banco()`select * from cartao_aprovacao where escritorio_id = ${E} and id = ${id}`)[0] as Record<string, any>
/** Cartão não se apaga: sai da fila, para não pesar nos outros testes. */
const encerrar = (...ids: string[]) => banco().begin((tx) => naDecisaoDoCartao(tx as never, () => tx`update cartao_aprovacao set status = 'cancelado' where id = any(${ids})`))
/** Um cartão de verdade: o integrante da Administradora pede para escrever ao cliente. */
async function verdadeiro(corpo: string): Promise<string> {
  const [cv] = await banco()`select id from conversa where escritorio_id = ${E} order by id limit 1`
  const r = await operacao(app, adm, { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [{ conversa_id: cv!.id, direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo, origem_externa: false }] }, { integrante: INTEGRANTE })
  expect(r.status, JSON.stringify(r.corpo)).toBe(202)
  return String(r.corpo.cartao_id)
}
const mensagens = async (corpo: string) => (await banco()`select 1 from mensagem where escritorio_id = ${E} and corpo = ${corpo}`).length
const recusado = (r: { status: number; corpo: Record<string, any> }, codigo: string, qual: string) => expect([r.status, r.corpo.codigo], `${qual}: ${JSON.stringify(r.corpo)}`).toEqual([{ NEGADO: 403, SEM_SETOR: 403, ENTRADA_INVALIDA: 400 }[codigo] ?? 422, codigo])

describe('cartão forjado', () => {
  it('a conta não muda a tarefa pelo caminho normal', async () => {
    recusado(await ferramenta(app, atendimento, 'tarefa.atualizar', { tarefa_id: tarefa, campos: { titulo: 'Direto' } }), 'SEM_SETOR', 'direto')
  })

  it('por nenhuma porta se cria cartão que guarda ação, em nome de ninguém e de nenhum tipo', async () => {
    const semHash = { argumentos: {}, argumentos_hash: undefined }
    for (const [i, mais] of [
      {},
      { pedido_por_tipo: 'usuario', pedido_por_id: 'u1', usuario_dono_id: null },
      { ...semHash, execucao_id: 'ex-de-outra' },
      { ...semHash, tipo: 'orcamento' },
      { ...semHash, tipo: 'memoria' },
      { ...semHash, extras: { mcp_aberto: { conexao_id: 'x' } } },
    ].entries()) {
      const c = JSON.parse(JSON.stringify(forjado(`forjado-${i}`, mais)))
      recusado(await linhas(c), 'IMUTAVEL', `linhas ${i}`)
      // A ferramenta tipada nem aceita o hash e a execução; o tipo e a marca, que ela aceita, caem na mesma trava.
      const { id: _id, ...entrada } = c
      recusado(await ferramenta(app, atendimento, 'cartao.criar', entrada), entrada.argumentos_hash || entrada.execucao_id ? 'ENTRADA_INVALIDA' : 'IMUTAVEL', `cartao.criar ${i}`)
      expect(await linha(`forjado-${i}`)).toBeUndefined()
    }
    expect(await tituloDeAgora()).toBe(titulo)
  })

  it('o que já existe não muda por fora: nem o que roda, nem em nome de quem, nem quem decide, nem o estado', async () => {
    const texto = 'Cartão que ninguém desvia.'
    const id = await verdadeiro(texto)
    await plantar({ id: 'comum', ferramenta: 'tarefa.atualizar', argumentos: {}, resumo_humano: 'Da tela', pedido_por_tipo: 'usuario', pode_aprovar: ['u1'], status: 'pendente' })
    const antes = [await linha(id), await linha('comum')]
    const mudancas: Record<string, unknown>[] = [
      { pode_aprovar: ['u4'] }, { usuario_dono_id: 'u4' }, { pedido_por_id: 'outro' }, { pedido_por_tipo: 'usuario' }, { argumentos: { ...antes[0]!.argumentos, comando: comando() } }, { argumentos_hash: null },
      { ferramenta: 'tarefa.atualizar' }, { resumo_humano: 'Nada demais' }, { expira_em: '2099-01-01T00:00:00.000Z' }, { tipo: 'memoria' }, { execucao_id: 'ex-de-outra' }, { opcoes: [] }, { resposta: {} }, { argumentos_editados: {} },
      { extras: { chave_nova: 1 } }, { extras: { argumentos_editados: { corpo: 'x' } } }, { extras: { decidido_por_nome: 'Fernanda' } }, { status: 'aprovado', decidido_por: 'u1', decidido_em: new Date().toISOString() }, { status: 'cancelado' },
    ]
    for (const quem of [atendimento, adm]) {
      // Camadas diferentes recusam (a porta, quem escreve, a regra da operação e a trava), cada uma com o seu código; as linhas são conferidas abaixo.
      const trancado = (r: { status: number; corpo: Record<string, any> }, qual: string) => expect(['NEGADO', 'REGRA_DE_NEGOCIO', 'IMUTAVEL', 'USE_FERRAMENTA_TIPADA'], `${qual}: ${r.status} ${JSON.stringify(r.corpo)}`).toContain(r.corpo.codigo)
      for (const m of mudancas) trancado(await linhas({ id, ...m }, quem), JSON.stringify(m).slice(0, 80))
      trancado(await operacao(app, quem, { tipo: 'operacao', operacao: 'cartoes.decidir', argumentos: [id, 'aprovado', {}], ids: [] }), 'cartoes.decidir')
    }
    // Nem o cartão comum vira um que guarda ação.
    recusado(await linhas({ ...forjado('comum') }), 'NEGADO', 'comum vira ação')
    recusado(await linhas({ id: 'comum', argumentos_hash: forjado('comum').argumentos_hash }, adm), 'IMUTAVEL', 'comum vira ação, por quem decide')
    expect([await linha(id), await linha('comum')]).toEqual(antes)
    // Segue funcionando: o cartão da tela e a decisão.
    expect((await linhas({ id: 'comum', resumo_humano: 'Texto da tela' }, adm)).status).toBe(200)
    expect((await decidir(id, adm)).status).toBe(200)
    expect(await mensagens(texto)).toBe(1)
    await encerrar('comum')
  })

  it('linha plantada no banco não executa: sem a assinatura do servidor, o hash calculado de fora não vale', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await plantar(forjado('plantado'))
    recusado(await decidir('plantado'), 'REGRA_DE_NEGOCIO', 'plantado')
    expect(log.mock.calls.flat().join()).toContain('CARTAO_SEM_ASSINATURA')
    // Recusar tira da fila o que não confere: só quem está na lista, e nada do que o cartão guarda roda nem é lido.
    const recusar = (quem: string) => ferramenta(app, quem, 'aprovacao.decidir', { cartao_id: 'plantado', decisao: 'recusado', comentario: 'Não pedi isto.' })
    recusado(await recusar(adm), 'NEGADO', 'fora da lista')
    const r = await recusar(atendimento)
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.dados).toEqual({ cartao_id: 'plantado', status: 'recusado', executado: null })
    expect((await recusar(atendimento)).corpo.evento_id).toBe(r.corpo.evento_id)
    expect(await linha('plantado')).toMatchObject({ status: 'recusado', decidido_por: 'u4', comentario: 'Não pedi isto.' })
    log.mockRestore()
    expect(await tituloDeAgora()).toBe(titulo)
  })

  it('a assinatura de um cartão verdadeiro não serve em outro, nem com outro dono, aprovador ou comando', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { criado_em: _c, atualizado_em: _a, versao_linha: _v, ...c } = await linha(await verdadeiro('Assinatura copiada.'))
    // O de controle prova que a cópia, assinada de novo, executaria: o que barra as outras é só a assinatura.
    const casos: [string, Record<string, unknown>, string][] = [
      ['id', {}, 'u1'],
      ['aprovador', { pode_aprovar: ['u4'] }, 'u4'],
      ['dono', { usuario_dono_id: 'u2' }, 'u1'],
      ['integrante', { pedido_por_id: 'i-fiscal' }, 'u1'],
      ['quem-pediu', { pedido_por_tipo: 'usuario' }, 'u1'],
      ['validade', { expira_em: '2099-01-01T00:00:00.000Z' }, 'u1'],
      ['comando', { argumentos: { ...c.argumentos, comando: comando() } }, 'u1'],
    ]
    for (const [nome, mais, quem] of casos) {
      const copia = { ...c, id: `copia-${nome}`, ...mais } as Record<string, unknown>
      // Assina com tudo igual, menos o campo do caso: só ele deixa de conferir.
      await plantar({ ...copia, argumentos_hash: nome === 'id' ? c.argumentos_hash : assinarCartao(E, { ...copia, ...Object.fromEntries(Object.keys(mais).map((k) => [k, c[k]])) }) })
      recusado(await decidir(`copia-${nome}`, quem === 'u4' ? atendimento : adm), 'REGRA_DE_NEGOCIO', nome)
    }
    expect(log).toHaveBeenCalledTimes(casos.length)
    log.mockRestore()
    const certa = { ...c, id: 'copia-certa' } as Record<string, unknown>
    await plantar({ ...certa, argumentos_hash: assinarCartao(E, certa) })
    expect((await decidir('copia-certa', adm)).status).toBe(200)
    expect(await mensagens('Assinatura copiada.')).toBe(1)
    await encerrar(String(c.id), ...casos.map(([n]) => `copia-${n}`))
  })

  it('mesmo assinado, quem decide precisa poder fazer aquilo agora', async () => {
    const assinado = (id: string, pode_aprovar: string[]) => {
      const c = { ...forjado(id, { pode_aprovar }), expira_em: null }
      return { ...c, argumentos_hash: assinarCartao(E, c) }
    }
    await plantar(assinado('assinado-u4', ['u4']))
    recusado(await decidir('assinado-u4'), 'NEGADO', 'u4')
    expect(await tituloDeAgora()).toBe(titulo)
    await plantar(assinado('assinado-u1', ['u1']))
    expect((await decidir('assinado-u1', adm)).status).toBe(200)
    expect(await tituloDeAgora()).toBe('Forjado')
    await banco()`update tarefa set titulo = ${titulo} where escritorio_id = ${E} and id = ${tarefa}`
    await encerrar('assinado-u4')
  })

  it('entre pessoas: roda como quem pediu, e só se quem decide também puder', async () => {
    const assinado = (id: string, pode_aprovar: string[]) => {
      const c = { ...forjado(id, { pode_aprovar, pedido_por_tipo: 'usuario', pedido_por_id: 'u3', usuario_dono_id: null, argumentos: { rotulo: 'tarefa.atualizar', comando: comando(), alvo: { setor_id: 'dp' }, confiavel: true, alcada: { papel_minimo: 'gestor', fora: ['u3'] } } }), expira_em: null }
      return { ...c, argumentos_hash: assinarCartao(E, c) }
    }
    await plantar(assinado('pessoas-u4', ['u4']))
    recusado(await decidir('pessoas-u4'), 'NEGADO', 'u4')
    await plantar(assinado('pessoas-u1', ['u1']))
    expect((await decidir('pessoas-u1', adm)).status).toBe(200)
    const [ev] = await banco()`select ator_id from evento where escritorio_id = ${E} and aprovacao_id = 'pessoas-u1' and nome = 'tarefa.atualizar'`
    expect(ev!.ator_id).toBe('u3')
    await banco()`update tarefa set titulo = ${titulo} where escritorio_id = ${E} and id = ${tarefa}`
    // Sem a alçada, que o executor sempre grava, não roda como a pessoa citada.
    const semAlcada = assinado('pessoas-sem-alcada', ['u1'])
    const { alcada: _, ...argumentos } = semAlcada.argumentos as Record<string, unknown>
    await plantar({ ...semAlcada, argumentos, argumentos_hash: assinarCartao(E, { ...semAlcada, argumentos }) })
    recusado(await decidir('pessoas-sem-alcada', adm), 'REGRA_DE_NEGOCIO', 'sem alçada')
    // Recusar não precisa de quem execute.
    expect((await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: 'pessoas-sem-alcada', decisao: 'recusado' })).status).toBe(200)
    await encerrar('pessoas-u4')
  })

  it('com a chave da API, toda decisão do executor sai selada, a editada com a edição e a recusa também', async () => {
    const { publicKey: publica, privateKey } = generateKeyPairSync('ed25519')
    const antes = config.chaveDoCartao
    config.chaveDoCartao = privateKey
    try {
      for (const [i, entrada] of ([{ decisao: 'aprovado' }, { decisao: 'aprovado', argumentos_editados: { corpo: 'Corrigido e selado.' } }, { decisao: 'recusado' }] as const).entries()) {
        const cartao_id = await verdadeiro(`Para selar ${i}.`)
        const r = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id, ...entrada })
        expect(r.status, JSON.stringify(r.corpo)).toBe(200)
        const [c] = (await banco()`select ${colunasDaDecisao(banco() as never)} from cartao_aprovacao c where c.id = ${cartao_id}`) as unknown as [DecisaoDoCartao & { selo: string }]
        expect(c.status).toBe(['aprovado', 'editado_e_aprovado', 'recusado'][i])
        expect(seloConfere(c, c.selo, publica), c.status).toBe(true)
        if (i === 1) expect(seloConfere({ ...c, argumentos_editados: { corpo: 'Outro.' } }, c.selo, publica)).toBe(false)
      }
    } finally {
      config.chaveDoCartao = antes
    }
  })

  it('os dois passos da régua do Financeiro cabem ao sistema, pela mesma regra dos do CRM', async () => {
    const cartao = (argumentos: Record<string, unknown>, mais: Record<string, unknown> = {}) => ({ ...forjado('x'), expira_em: null, pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null, argumentos, ...mais })
    const comando = (operacao: string) => ({ rotulo: operacao, comando: { tipo: 'operacao', operacao, argumentos: [{}], ids: [] } })
    for (const operacao of ['financeiro.cobranca.enviar_lembrete', 'financeiro.suspensao.aplicar']) {
      const bom = cartao(comando(operacao))
      const assinado = { ...bom, argumentos_hash: assinarCartao(E, bom) }
      expect(assinaturaConfere(E, assinado), operacao).toBe(true)
      for (const mais of [{ pedido_por_tipo: 'usuario' }, { pedido_por_id: 'u1' }, { usuario_dono_id: 'u1' }, { argumentos: comando('financeiro.pagar.aprovar') }]) expect(assinaturaConfere(E, { ...assinado, ...mais }), JSON.stringify([operacao, mais])).toBe(false)
      // Nem disfarçada de ferramenta do CRM, nem as duas no mesmo cartão.
      for (const c of [cartao({ crm: operacao }, { ferramenta: operacao }), cartao({ ...comando(operacao), crm: 'conversa.responder' }, { ferramenta: 'conversa.responder' })]) expect(() => assinarCartao(E, c), operacao).toThrow('não pede cartão')
    }
    expect(() => assinarCartao(E, cartao(comando('financeiro.pagar.aprovar')))).toThrow('não pede cartão')
  })

  it('fora da demonstração, a API não sobe sem os segredos próprios e longos, um diferente do outro', () => {
    const certo = { demonstracao: false, foraDoLocal: false, segredoCartao: 'a'.repeat(32), segredoCartaoSistema: 'b'.repeat(32), chaveDoCartao: generateKeyPairSync('ed25519').privateKey }
    expect(() => exigirSegredos({ ...certo, segredoCartao: config.segredoCartao })).toThrow('Defina HEILD_SEGREDO_CARTAO com')
    expect(() => exigirSegredos({ ...certo, segredoCartao: 'curto' })).toThrow('Defina HEILD_SEGREDO_CARTAO com')
    // O do sistema fica no worker: igual ao outro, o worker assinaria em nome de qualquer um.
    for (const s of [config.segredoCartaoSistema, 'curto', certo.segredoCartao]) expect(() => exigirSegredos({ ...certo, segredoCartaoSistema: s }), s).toThrow('HEILD_SEGREDO_CARTAO_SISTEMA')
    // Sem a chave que assina a decisão, o worker e o cofre recusariam todo cartão: melhor saber na partida.
    expect(() => exigirSegredos({ ...certo, chaveDoCartao: null })).toThrow('HEILD_CARTAO_CHAVE_PRIVADA')
    expect(() => exigirSegredos(certo)).not.toThrow()
    expect(() => exigirSegredos({ demonstracao: true, foraDoLocal: false, segredoCartao: config.segredoCartao, segredoCartaoSistema: config.segredoCartaoSistema, chaveDoCartao: null })).not.toThrow()
    // A partida chama a conferência.
    config.demonstracao = false
    try {
      expect(() => api()).toThrow('HEILD_SEGREDO_CARTAO')
    } finally {
      config.demonstracao = true
    }
  })

  it('a chave do sistema, que vai ao worker, só vale para cartão do sistema e só das operações da lista', async () => {
    const cartao = (mais: Record<string, unknown>) => ({ ...forjado('x'), expira_em: null, pedido_por_tipo: 'sistema', pedido_por_id: null, usuario_dono_id: null, ...mais })
    const doCrm = (ferramenta: string, mais = {}) => ({ ferramenta, argumentos: { crm: ferramenta, entrada: { conversa_id: 'cv1', texto: 'Oi' }, em_nome_de: 'i1', ...mais } })
    // Quem só tem a chave do sistema assina com ela o que quiser.
    const comAChaveDoSistema = (c: Record<string, unknown>): Record<string, unknown> => {
      const antes = config.segredoCartao
      config.segredoCartao = config.segredoCartaoSistema
      try {
        return { ...c, argumentos_hash: assinarCartao(E, c) }
      } finally {
        config.segredoCartao = antes
      }
    }
    for (const mais of [{ pedido_por_tipo: 'integrante', pedido_por_id: 'i1' }, { pedido_por_tipo: 'usuario', pedido_por_id: 'u1' }]) {
      expect(assinaturaConfere(E, comAChaveDoSistema(cartao({ ...doCrm('conversa.responder'), ...mais }))), JSON.stringify(mais)).toBe(false)
    }
    for (const f of ['conversa.responder', 'mensagem.enviar_modelo']) {
      const bom = cartao(doCrm(f))
      const assinado = { ...bom, argumentos_hash: assinarCartao(E, bom) }
      expect(assinaturaConfere(E, assinado), f).toBe(true)
      expect(assinaturaConfere('outro', assinado), f).toBe(false)
      // Trocar depois de assinar o que foi pedido, quem pediu ou por quem não passa, nem para a outra chave.
      for (const mais of [doCrm(f, { em_nome_de: 'i2' }), { pedido_por_tipo: 'usuario' }, { pedido_por_id: 'u1' }, { usuario_dono_id: 'u1' }]) expect(assinaturaConfere(E, { ...assinado, ...mais }), JSON.stringify([f, mais])).toBe(false)
    }
    // Fora da lista, nem se assina nem se confere, ainda que o hash esteja certo para a chave.
    const comando = (operacao: string) => ({ comando: { tipo: 'operacao', operacao, argumentos: [{}], ids: [] } })
    for (const fora of [
      doCrm('email.enviar'), doCrm('conversa.ligar_cliente'), { argumentos: comando('tarefas.atualizar') }, { argumentos: comando('conversa.responder') },
      // O que se lê na coluna e o que está guardado têm de ser o mesmo, e só um: o CRM ou o executor.
      { ...doCrm('conversa.responder'), ferramenta: 'email.enviar' }, doCrm('conversa.responder', comando('tarefas.atualizar')),
    ]) {
      const c = cartao(fora)
      expect(() => assinarCartao(E, c), JSON.stringify(fora)).toThrow('não pede cartão')
      expect(assinaturaConfere(E, { ...c, argumentos_hash: comAChaveDoSistema({ ...c, pedido_por_tipo: 'usuario' }).argumentos_hash }), JSON.stringify(fora)).toBe(false)
    }
    // E pela porta da API: o cartão de pessoa assinado com a chave do worker não roda.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { expira_em: _, ...plantado } = comAChaveDoSistema({ ...forjado('pela-chave-do-sistema'), expira_em: null })
    await plantar(plantado)
    recusado(await decidir('pela-chave-do-sistema'), 'REGRA_DE_NEGOCIO', 'pela chave do sistema')
    expect(await tituloDeAgora()).toBe(titulo)
    await encerrar('pela-chave-do-sistema')
    log.mockRestore()
  })
})
