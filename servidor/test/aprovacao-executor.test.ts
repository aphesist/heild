import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * Decisão (a) do Enzo, 15/11/2026: aprovar um cartão do executor EXECUTA a ação guardada
 * (encaixe 4 da B1). Exatamente o comando guardado, conferido pelo hash, uma vez só, com evento
 * na cadeia; se o estado mudou desde o cartão, recusa com erro acionável e um cartão novo.
 * Com `argumentos_editados` (Fundações 6.4, adendo de 15/11), a pessoa altera antes de aprovar.
 *
 * Semente (esc-andrade): o integrante i-atendimento age em nome da Fernanda (u1, Administradora);
 * mandar mensagem ao cliente (conversa.responder) é irreversível: pede cartão.
 */

const app = api()
let adm: string, joao: string

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: 'esc-andrade' })
  joao = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u2' })
})
afterAll(() => app.close())

const conversa = async () => {
  const [cv] = await banco()`select id from conversa where escritorio_id = 'esc-andrade' order by id limit 1`
  return String(cv.id)
}
const mensagensCom = async (corpo: string) => {
  const [r] = await banco()`select count(*)::int as n from mensagem where escritorio_id = 'esc-andrade' and corpo = ${corpo}`
  return r.n as number
}
/** O integrante pede para mandar a mensagem: volta o cartão (202). */
async function pedir(corpo: string) {
  const r = await operacao(app, adm, { tipo: 'operacao', operacao: 'mensagens.criar', argumentos: [{ conversa_id: await conversa(), direcao: 'saida', canal: 'whatsapp', autor_tipo: 'integrante', corpo, origem_externa: false }] }, { integrante: 'i-atendimento' })
  expect(r.status).toBe(202)
  return String(r.corpo.cartao_id)
}
const cartao = async (id: string) => (await banco()`select * from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = ${id}`)[0]
const decidir = (token: string, entrada: Record<string, unknown>) => ferramenta(app, token, 'aprovacao.decidir', entrada)

describe('aprovar executa o comando guardado', () => {
  it('o cartão guarda o comando e o hash', async () => {
    const id = await pedir('Guia do DAS em anexo (guardado).')
    const c = await cartao(id)
    expect(c.argumentos_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(c.argumentos).toMatchObject({ rotulo: 'mensagens.criar', comando: { tipo: 'operacao', operacao: 'mensagens.criar' } })
    // É o que a tela oferece para corrigir: só o que o catálogo declara.
    expect(c.extras.edicao).toEqual({ editaveis: ['corpo'] })
  })

  it('aprovar manda a mensagem como o integrante, uma vez só; o segundo clique recebe a mesma resposta', async () => {
    const texto = 'Segue a guia do DAS de outubro.'
    const id = await pedir(texto)
    expect(await mensagensCom(texto)).toBe(0)
    const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status).toBe(200)
    expect(r.corpo).toMatchObject({ resultado: 'ok', dados: { cartao_id: id, status: 'aprovado' } })
    expect(await mensagensCom(texto)).toBe(1)
    const c = await cartao(id)
    expect(c).toMatchObject({ status: 'aprovado', decidido_por: 'u1' })
    expect(c.resposta).toBeTruthy()
    // Os eventos (da mensagem e da decisão) levam o cartão; o da mensagem tem o integrante como ator.
    const eventos = await banco()`select nome, ator_tipo, ator_id, resultado, ferramenta from evento where escritorio_id = 'esc-andrade' and aprovacao_id = ${id} order by seq`
    expect(eventos.some((e) => e.ator_tipo === 'integrante' && e.ator_id === 'i-atendimento')).toBe(true)
    expect(eventos.some((e) => e.ator_tipo === 'pessoa' && e.ator_id === 'u1' && e.resultado === 'aprovado' && e.nome === 'aprovacao.decidir' && e.ferramenta === c.ferramenta)).toBe(true)
    // Duplo clique (outra chave de idempotência): a mesma resposta, sem mandar de novo.
    const de_novo = await decidir(adm, { cartao_id: id, decisao: 'aprovado' })
    expect(de_novo.status).toBe(200)
    expect(de_novo.corpo.evento_id).toBe(r.corpo.evento_id)
    expect(await mensagensCom(texto)).toBe(1)
    // Decisão contrária depois de aprovado: o cartão decidido não muda.
    const contra = await decidir(adm, { cartao_id: id, decisao: 'recusado' })
    expect(contra.status).toBe(422)
    expect(contra.corpo.codigo).toBe('JA_DECIDIDO')
  })

  it('recusar não executa nada', async () => {
    const texto = 'Mensagem que vai ser recusada.'
    const id = await pedir(texto)
    const r = await decidir(adm, { cartao_id: id, decisao: 'recusado', comentario: 'Ainda não é hora.' })
    expect(r.status).toBe(200)
    expect(await mensagensCom(texto)).toBe(0)
    expect(await cartao(id)).toMatchObject({ status: 'recusado', decidido_por: 'u1', comentario: 'Ainda não é hora.' })
  })

  it('só quem está em "pode aprovar" decide (o Gestor de outro setor não)', async () => {
    const id = await pedir('Mensagem do cartão da Fernanda.')
    const r = await decidir(joao, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status).toBe(403)
    expect(r.corpo.codigo).toBe('NEGADO')
    expect((await cartao(id)).status).toBe('pendente')
  })
})

describe('editar antes de aprovar (argumentos_editados)', () => {
  it('a mensagem sai com o texto corrigido; o cartão guarda o que mudou e o evento, a diferença', async () => {
    const original = 'Segue a gia do DAS.'
    const corrigido = 'Segue a guia do DAS de outubro, com vencimento dia 20.'
    const id = await pedir(original)
    const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado', argumentos_editados: { corpo: corrigido } })
    expect(r.status).toBe(200)
    expect(r.corpo.dados).toMatchObject({ status: 'editado_e_aprovado', diferenca: { corpo: { de: original, para: corrigido } } })
    expect(await mensagensCom(corrigido)).toBe(1)
    expect(await mensagensCom(original)).toBe(0)
    const c = await cartao(id)
    expect(c).toMatchObject({ status: 'editado_e_aprovado', argumentos_editados: { corpo: corrigido } })
    const [ev] = await banco()`select ferramenta, argumentos_resumo, texto from evento where escritorio_id = 'esc-andrade' and aprovacao_id = ${id} and nome = 'aprovacao.decidir'`
    expect(ev.ferramenta).toBe(c.ferramenta)
    expect(ev.argumentos_resumo).toMatchObject({ diferenca: { corpo: { de: original, para: corrigido } } })
    expect(ev.texto).toMatch(/aprovou com alterações \(corpo\)/)
  })

  it('editar sem dizer o que mudou, ou recusar com correção: 400, e o cartão segue pendente', async () => {
    const texto = 'Mensagem que ninguém corrigiu.'
    const id = await pedir(texto)
    for (const d of [{ decisao: 'editado_e_aprovado' }, { decisao: 'editado_e_aprovado', argumentos_editados: {} }, { decisao: 'recusado', argumentos_editados: { corpo: 'x' } }]) {
      const r = await decidir(adm, { cartao_id: id, ...d })
      expect([r.status, r.corpo.codigo, r.corpo.campo], JSON.stringify(d)).toEqual([400, 'ENTRADA_INVALIDA', 'argumentos_editados'])
    }
    expect((await cartao(id)).status).toBe('pendente')
    expect(await mensagensCom(texto)).toBe(0)
  })

  it('só o texto da mensagem se corrige: nem outra conversa, nem quem fala, nem campo que o integrante não mandou', async () => {
    const texto = 'Mensagem que fica onde foi pedida.'
    const id = await pedir(texto)
    const [outra] = await banco()`select id from conversa where escritorio_id = 'esc-andrade' and id <> ${await conversa()} order by id limit 1`
    for (const [campo, valor] of [['conversa_id', outra!.id], ['autor_tipo', 'pessoa'], ['anexo_secreto', 'x']]) {
      const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado', argumentos_editados: { corpo: 'Outro texto.', [campo]: valor } })
      expect([r.status, r.corpo.codigo, r.corpo.campo]).toEqual([422, 'CAMPO_NAO_EDITAVEL', `argumentos_editados.${campo}`])
    }
    expect((await cartao(id)).status).toBe('pendente')
    expect(await mensagensCom('Outro texto.')).toBe(0)
    // Mandar o campo como estava não é mudar.
    expect((await decidir(adm, { cartao_id: id, decisao: 'aprovado', argumentos_editados: { corpo: 'Texto corrigido na mesma conversa.', conversa_id: await conversa() } })).status).toBe(200)
    expect(await mensagensCom('Texto corrigido na mesma conversa.')).toBe(1)
  })
})

describe('o que o cartão não deixa passar', () => {
  it('o estado mudou desde o pedido: não executa, cancela e devolve o cartão novo (409)', async () => {
    const [cb] = await banco()`select id from cobranca where escritorio_id = 'esc-andrade' and situacao not in ('paga', 'cancelada', 'substituida') order by id limit 1`
    const pedido = await operacao(app, adm, { tipo: 'operacao', operacao: 'cobrancas.cancelar', argumentos: [cb.id, 'O cliente pediu para cancelar.'] }, { integrante: 'i-atendimento' })
    expect(pedido.status).toBe(202)
    const id = String(pedido.corpo.cartao_id)
    // O cartão guarda a versão da cobrança que o integrante viu.
    expect((await cartao(id)).argumentos.versoes.cobranca[cb.id]).toBeGreaterThan(0)
    await banco()`update cobranca set atualizado_em = now() where escritorio_id = 'esc-andrade' and id = ${cb.id}`
    const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status).toBe(409)
    expect(r.corpo.codigo).toBe('VERSAO_DESATUALIZADA')
    const novo = String(r.corpo.detalhes.cartao_novo)
    expect(novo).not.toBe(id)
    expect(r.corpo.acao_sugerida).toMatchObject({ ferramenta: 'aprovacao.decidir', entrada: { cartao_id: novo } })
    const situacao = async () => (await banco()`select situacao from cobranca where escritorio_id = 'esc-andrade' and id = ${cb.id}`)[0].situacao
    expect(await situacao()).not.toBe('cancelada')
    expect((await cartao(id)).status).toBe('cancelado')
    expect((await cartao(novo)).status).toBe('pendente')
    // O cartão novo, com o estado de agora, aprova normalmente.
    expect((await decidir(adm, { cartao_id: novo, decisao: 'aprovado' })).status).toBe(200)
    expect(await situacao()).toBe('cancelada')
  })

  it('a tela não corrige o cartão do executor por fora da decisão (cartao.atualizar é recusada); o comentário só de quem decidiu', async () => {
    const id = await pedir('Mensagem que a tela tenta mudar antes.')
    const antes = (await cartao(id)).argumentos
    const r = await ferramenta(app, adm, 'cartao.atualizar', { cartao_id: id, campos: { argumentos: { trocado: true } } })
    expect(r.status).toBe(422)
    expect((await cartao(id)).argumentos).toEqual(antes)
    expect((await decidir(adm, { cartao_id: id, decisao: 'recusado' })).status).toBe(200)
    expect((await ferramenta(app, adm, 'cartao.atualizar', { cartao_id: id, campos: { comentario: 'Prefere ligação.' } })).status).toBe(200)
    const outra = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u2' })
    expect([403, 422]).toContain((await ferramenta(app, outra, 'cartao.atualizar', { cartao_id: id, campos: { comentario: 'De outra pessoa.' } })).status)
    expect((await cartao(id)).comentario).toBe('Prefere ligação.')
  })

  it('comando adulterado depois do cartão (assinatura não confere): não executa', async () => {
    const id = await pedir('Mensagem original do cartão.')
    const trocar = (tx: ReturnType<typeof banco>) => tx`update cartao_aprovacao set argumentos = jsonb_set(argumentos, '{comando,argumentos,0,corpo}', '"Mensagem trocada por fora."') where escritorio_id = 'esc-andrade' and id = ${id}`
    await expect(trocar(banco()), 'o banco já recusa').rejects.toThrow(/guarda uma ação/)
    // Nem com o gatilho desligado: o executor confere o hash.
    await banco().begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await trocar(tx as unknown as ReturnType<typeof banco>)
    })
    const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status).toBe(422)
    expect(r.corpo.mensagem).toMatch(/assinatura/)
    expect(await mensagensCom('Mensagem trocada por fora.')).toBe(0)
  })
})

describe('cartão que não existe ou já foi decidido (BE-E6, PR #67)', () => {
  /** Escrita recusada deixa só a tentativa na trilha (resultado `erro`), como em toda ferramenta: nenhuma decisão. */
  const retrato = async () => {
    const [c] = await banco()`select (select count(*)::int from cartao_aprovacao) as cartoes, (select count(*)::int from evento where resultado <> 'erro') as eventos`
    return c
  }
  const cartaoDe = async (id: string) => (await banco()`select status, decidido_por from cartao_aprovacao where id = ${id}`)[0]

  it('cartão de integrante copiado como se uma pessoa tivesse pedido não executa', async () => {
    const id = await pedir('Pedido entre pessoas.')
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras)
      select escritorio_id, 'ca-de-pessoa', ferramenta, argumentos, argumentos_hash, resumo_humano, 'usuario', 'u2', pode_aprovar, 'pendente', extras from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = ${id}`
    const r = await decidir(adm, { cartao_id: 'ca-de-pessoa', decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo]).toEqual([422, 'REGRA_DE_NEGOCIO'])
    expect(r.corpo.mensagem).toMatch(/não confere com a assinatura/)
    expect((await cartao('ca-de-pessoa')).status).toBe('pendente')
    expect(await mensagensCom('Pedido entre pessoas.')).toBe(0)
  })

  it('id que não existe: NAO_ENCONTRADO, nada criado, nenhum evento de decisão', async () => {
    const antes = await retrato()
    for (const decisao of ['aprovado', 'recusado', 'editado_e_aprovado']) {
      const r = await decidir(adm, { cartao_id: 'ca-nao-existe', decisao, ...(decisao === 'editado_e_aprovado' ? { argumentos_editados: { corpo: 'x' } } : {}) })
      expect([r.status, r.corpo.codigo], decisao).toEqual([422, 'NAO_ENCONTRADO'])
    }
    expect(await cartaoDe('ca-nao-existe')).toBeUndefined()
    expect(await retrato()).toEqual(antes)
  })

  it('id de outro escritório: o mesmo erro, e o cartão de lá não muda', async () => {
    const outro = await entrar(app, { escritorio_id: 'esc-horizonte', papel: 'administrador' })
    const [alvo] = await banco()`select id, status, decidido_por from cartao_aprovacao where escritorio_id = 'esc-andrade' and status = 'pendente' order by id limit 1`
    const antes = await retrato()
    const r = await decidir(outro, { cartao_id: alvo.id, decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo]).toEqual([422, 'NAO_ENCONTRADO'])
    expect(await cartaoDe(alvo.id)).toEqual({ status: alvo.status, decidido_por: alvo.decidido_por })
    expect(await retrato()).toEqual(antes)
  })

  it('cartão da tela já decidido: 422 na segunda vez, e a primeira decisão fica', async () => {
    const id = `ca-tela-${Date.now()}`
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, status) values ('esc-andrade', ${id}, 'aprovacao.decidir', 'Cartão da tela', 'integrante', 'pendente')`
    expect((await decidir(adm, { cartao_id: id, decisao: 'recusado' })).status).toBe(200)
    const antes = await retrato()
    const r = await decidir(adm, { cartao_id: id, decisao: 'aprovado' })
    expect([r.status, r.corpo.codigo]).toEqual([422, 'JA_DECIDIDO'])
    expect((await cartaoDe(id)).status).toBe('recusado')
    expect(await retrato()).toEqual(antes)
  })

  it('a operação genérica não decide o cartão que guarda uma ação, nem cria o que não existe', async () => {
    const [c] = await banco()`select id from cartao_aprovacao where escritorio_id = 'esc-andrade' and status = 'pendente' and argumentos_hash is not null limit 1`
    const id = c?.id ?? (await pedir('Cartão que a operação genérica não decide.'))
    const r = await operacao(app, adm, { tipo: 'operacao', operacao: 'cartoes.decidir', argumentos: [id, 'aprovado', { criarSeFaltar: { resumo_humano: 'x' } }] })
    expect([r.status, r.corpo.codigo]).toEqual([400, 'USE_FERRAMENTA_TIPADA'])
    expect((await cartaoDe(id)).status).toBe('pendente')
    const antes = await retrato()
    const n = await operacao(app, adm, { tipo: 'operacao', operacao: 'cartoes.decidir', argumentos: ['ca-nao-existe', 'aprovado', {}] })
    expect([n.status, n.corpo.codigo]).toEqual([422, 'NAO_ENCONTRADO'])
    expect(await retrato()).toEqual(antes)
  })
})

describe('a resposta da decisão se perdeu', () => {
  const gravou = async (k: string) => (await app.inject({ method: 'POST', url: '/v1/pedidos/encerrar', headers: { authorization: `Bearer ${adm}`, 'content-type': 'application/json' }, payload: JSON.stringify({ chave: k }) })).json().dados.gravado

  it('a chave que decidiu diz que gravou; a de outra aba da mesma pessoa, com a mesma decisão, não', async () => {
    const id = await pedir('A decisão que perde a resposta (recusada).')
    const [k1, k2] = [chave('decidiu'), chave('outra-aba')]
    const a = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'recusado' }, { chave: k1 })
    const b = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'recusado' }, { chave: k2 })
    expect([a.status, b.status, b.cabecalhos['idempotent-replayed']]).toEqual([200, 200, 'true'])
    expect([await gravou(k1), await gravou(k2)]).toEqual([true, false])
  })

  it('a chave encerrada não decide mais: o cartão continua à espera', async () => {
    const id = await pedir('A decisão que perde a resposta (encerrada).')
    const k = chave('encerrada')
    expect(await gravou(k)).toBe(false)
    const r = await ferramenta(app, adm, 'aprovacao.decidir', { cartao_id: id, decisao: 'aprovado' }, { chave: k })
    expect([r.status, r.corpo.codigo]).toEqual([409, 'CHAVE_REUSADA'])
    expect((await banco()`select status from cartao_aprovacao where escritorio_id = 'esc-andrade' and id = ${id}`)[0].status).toBe('pendente')
  })
})

describe('toda decisão confere quem pode decidir (cartão que não guarda ação)', () => {
  let seq = 0
  const cartaoDaTela = async (o: { pode?: string[]; setor?: string; cliente?: string; pedido?: [string, string] }) => {
    const id = `ca-quem-${Date.now()}-${seq++}`
    const extras = { ...(o.setor ? { setor: o.setor } : {}), ...(o.cliente ? { cliente_id: o.cliente } : {}) }
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status, extras) values ('esc-andrade', ${id}, 'aprovacao.decidir', 'Cartão da tela', ${o.pedido?.[0] ?? 'integrante'}, ${o.pedido?.[1] ?? null}, ${o.pode ?? []}, 'pendente', ${banco().json(extras)})`
    return id
  }
  const status = async (id: string) => (await banco()`select status from cartao_aprovacao where id = ${id}`)[0].status
  let rafael: string, ana: string
  beforeAll(async () => {
    rafael = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u7' }) // Colaborador: Fiscal e Notas
    ana = await entrar(app, { escritorio_id: 'esc-andrade', usuario_id: 'u3' }) // Colaboradora: DP
  })
  const nega = async (token: string, id: string) => {
    const r = await decidir(token, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(403)
    expect(await status(id)).toBe('pendente')
  }
  const aceita = async (token: string, id: string) => {
    const r = await decidir(token, { cartao_id: id, decisao: 'aprovado' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(await status(id)).toBe('aprovado')
  }

  it('sem lista: o Colaborador de outro setor não decide o cartão do Fiscal; quem tem o setor decide', async () => {
    const id = await cartaoDaTela({ setor: 'fiscal' })
    await nega(ana, id)
    await aceita(rafael, id)
  })

  it('sem lista e sem setor: só o Administrador', async () => {
    const id = await cartaoDaTela({})
    await nega(rafael, id)
    await aceita(adm, id)
  })

  it('com lista: só quem está nela (conta, papel ou Gestor do setor), nem o Administrador por fora', async () => {
    const id = await cartaoDaTela({ setor: 'fiscal', pode: ['u3'] })
    await nega(rafael, id)
    await nega(adm, id)
    await aceita(ana, id)
    const gestor = await cartaoDaTela({ setor: 'contabil', pode: ['gestor:contabil'] })
    await nega(rafael, gestor)
    await aceita(joao, gestor)
    const administrador = await cartaoDaTela({ setor: 'fiscal', pode: ['administrador'] })
    await nega(rafael, administrador)
    await aceita(adm, administrador)
  })

  it('quem pediu não decide o próprio pedido', async () => {
    const id = await cartaoDaTela({ setor: 'fiscal', pedido: ['usuario', 'u7'] })
    await nega(rafael, id)
    await aceita(adm, id)
  })

  it('o lote de pagamento do cliente não se decide pelo escritório', async () => {
    await nega(adm, 'ca-lt1')
  })

  it('trocar o setor do cartão para poder decidir também é recusado', async () => {
    const id = await cartaoDaTela({ setor: 'fiscal' })
    const r = await ferramenta(app, ana, 'cartao.atualizar', { cartao_id: id, campos: { extras: { setor: 'dp' } } })
    expect(r.status, JSON.stringify(r.corpo)).toBe(403)
    await nega(ana, id)
  })

  it('o cartão simulado que a tela registra na decisão confere o setor que ela diz', async () => {
    const pedido = (id: string) => ({ tipo: 'operacao', operacao: 'cartoes.decidir', argumentos: [id, 'aprovado', { criarSeFaltar: { resumo_humano: 'Simulado', extras: { setor: 'fiscal' } } }] })
    const id = `ca-sim-${Date.now()}`
    expect((await operacao(app, ana, pedido(id))).status).toBe(403)
    expect((await operacao(app, rafael, pedido(id))).status).toBe(200)
  })
})
