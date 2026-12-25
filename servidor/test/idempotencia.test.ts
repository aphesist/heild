import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, banco, chave, contarEventos, entrar, ferramenta, operacao } from './ajuda.ts'

const app = api()
let adm: string
/** Tarefa nova, a fazer, criada pela própria API (os testes não dependem do que sobrou na semente). */
const tarefaAberta = async () => {
  const r = await ferramenta(app, adm, 'tarefa.criar', { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Tarefa de teste' })
  if (r.status !== 200) throw new Error(JSON.stringify(r.corpo))
  return r.corpo.linhas.tarefa[0].id as string
}

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: 'esc-horizonte' })
})
afterAll(() => app.close())

describe('idempotência obrigatória', () => {
  it('escrita sem Idempotency-Key é recusada antes de qualquer efeito', async () => {
    const r = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: await tarefaAberta() }, { chave: null })
    expect(r.status).toBe(400)
    expect(r.corpo).toMatchObject({ codigo: 'FALTA_CHAVE_IDEMPOTENCIA', campo: 'Idempotency-Key' })
  })

  it('mesma chave e mesmos argumentos: a mesma resposta, um efeito e um evento só', async () => {
    const id = await tarefaAberta()
    const k = chave('rep')
    const antes = await contarEventos('esc-horizonte')
    const a = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k })
    const b = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k })
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(b.cabecalhos['idempotent-replayed']).toBe('true')
    expect(b.corpo).toEqual(a.corpo)
    expect(await contarEventos('esc-horizonte')).toBe(antes + 1)
  })

  it('mesma chave com outros argumentos: 409 CHAVE_REUSADA, sem efeito', async () => {
    const k = chave('reuso')
    const t1 = { id: await tarefaAberta() }
    const t2 = { id: await tarefaAberta() }
    expect((await ferramenta(app, adm, 'tarefa.enviar_revisao', { tarefa_id: t1.id }, { chave: k })).status).toBe(200)
    const r = await ferramenta(app, adm, 'tarefa.enviar_revisao', { tarefa_id: t2.id }, { chave: k })
    expect(r.status).toBe(409)
    expect(r.corpo.codigo).toBe('CHAVE_REUSADA')
    const [t] = await banco()`select status from tarefa where escritorio_id = 'esc-horizonte' and id = ${t2.id}`
    expect(t.status).toBe('a_fazer')
  })

  it('pedidos simultâneos com a mesma chave: um efeito só, todos com a mesma resposta', async () => {
    const id = await tarefaAberta()
    const k = chave('simultaneo')
    const antes = await contarEventos('esc-horizonte')
    const rs = await Promise.all(Array.from({ length: 6 }, () => ferramenta(app, adm, 'tarefa.aguardar_cliente', { tarefa_id: id }, { chave: k })))
    expect(rs.every((r) => r.status === 200)).toBe(true)
    // O conteúdo é o mesmo (a resposta guardada volta do jsonb, que pode trocar a ordem das chaves).
    for (const r of rs) expect(r.corpo).toEqual(rs[0].corpo)
    expect(rs.filter((r) => r.cabecalhos['idempotent-replayed'] === 'true').length).toBe(5)
    expect(await contarEventos('esc-horizonte')).toBe(antes + 1)
  })

  it('a mesma chave com a primeira ainda gravando: a resposta diz isso, e nunca que não foi gravado', async () => {
    // A primeira passa dos 3 s que a segunda espera pela chave.
    await banco().unsafe(`create function teste_demorar() returns trigger language plpgsql as $$ begin if new.titulo = 'Demora a gravar' then perform pg_sleep(4.2); end if; return new; end $$;
      create trigger teste_demorar before insert on tarefa for each row execute function teste_demorar()`)
    try {
      const k = chave('andamento')
      const criar = () => ferramenta(app, adm, 'tarefa.criar', { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Demora a gravar' }, { chave: k })
      const primeira = criar()
      await new Promise((r) => setTimeout(r, 300))
      const segunda = await criar()
      expect([segunda.status, segunda.corpo.codigo], JSON.stringify(segunda.corpo)).toEqual([409, 'PEDIDO_EM_ANDAMENTO'])
      expect(segunda.corpo.mensagem).toMatch(/ainda está em andamento/)
      const a = await primeira
      expect(a.status, JSON.stringify(a.corpo)).toBe(200)
      const terceira = await criar()
      expect([terceira.status, terceira.cabecalhos['idempotent-replayed']]).toEqual([200, 'true'])
      expect(terceira.corpo).toEqual(a.corpo)
      expect(await banco()`select id from tarefa where escritorio_id = 'esc-horizonte' and titulo = 'Demora a gravar'`).toHaveLength(1)
    } finally {
      await banco().unsafe('drop function teste_demorar() cascade')
    }
  }, 20_000)

  it('pedido que falhou não gasta a chave: corrigido, a mesma chave executa', async () => {
    const k = chave('falha')
    const id = await tarefaAberta()
    const ruim = await ferramenta(app, adm, 'tarefa.cancelar', { tarefa_id: 'tk-nao-existe', motivo: 'duplicada' }, { chave: k })
    expect(ruim.status).toBe(422)
    expect(ruim.corpo.codigo).toBe('NAO_ENCONTRADO')
    const bom = await ferramenta(app, adm, 'tarefa.cancelar', { tarefa_id: id, motivo: 'duplicada' }, { chave: k })
    expect(bom.status).toBe(200)
  })

  it('validar_apenas não precisa de chave, não grava e não gera evento', async () => {
    const id = await tarefaAberta()
    const antes = await contarEventos('esc-horizonte')
    const r = await ferramenta(app, adm, 'tarefa.concluir', { tarefa_id: id, validar_apenas: true }, { chave: null })
    expect(r.corpo).toEqual({ resultado: 'validado', erros: [], previa: { tarefa: 1, evento: 1 } })
    const [t] = await banco()`select status from tarefa where escritorio_id = 'esc-horizonte' and id = ${id}`
    expect(t.status).toBe('a_fazer')
    expect(await contarEventos('esc-horizonte')).toBe(antes)
    const erro = await ferramenta(app, adm, 'tarefa.cancelar', { tarefa_id: id, motivo: 'x', validar_apenas: true }, { chave: null })
    expect(erro.corpo.resultado).toBe('erro')
    expect(erro.corpo.codigo).toBe('ENTRADA_INVALIDA')
    expect(erro.corpo.campo).toBe('motivo')
  })

  it('a tela manda os ids que gerou: a linha gravada fica com o mesmo id; repetir o id não sobrescreve', async () => {
    const dados = { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Conferir guia' }
    const ids = [{ p: 'tk', id: 'tk-da-tela-1' }, { p: 'ev', id: 'ev-da-tela-1' }]
    // A tela manda os ids no envelope da ferramenta tipada (heild_tela), fora do esquema dela.
    const r = await ferramenta(app, adm, 'tarefa.criar', dados, { tela: { ids } })
    expect(r.status).toBe(200)
    expect(r.corpo.linhas.tarefa[0].id).toBe('tk-da-tela-1')
    expect(r.corpo.linhas.evento[0].id).toBe('ev-da-tela-1')
    const de_novo = await ferramenta(app, adm, 'tarefa.criar', { ...dados, titulo: 'Outra' }, { tela: { ids: [{ p: 'tk', id: 'tk-da-tela-1' }] } })
    expect(de_novo.status).toBe(409)
    expect(de_novo.corpo.codigo).toBe('ID_EM_USO')
    const [t] = await banco()`select titulo from tarefa where escritorio_id = 'esc-horizonte' and id = 'tk-da-tela-1'`
    expect(t.titulo).toBe('Conferir guia')
  })
})

describe('a resposta se perdeu: a chave diz se o pedido gravou', () => {
  const encerrar = async (quem: string, k: string) => {
    const r = await app.inject({ method: 'POST', url: '/v1/pedidos/encerrar', headers: { authorization: `Bearer ${quem}`, 'content-type': 'application/json' }, payload: JSON.stringify({ chave: k }) })
    return { status: r.statusCode, corpo: r.json() }
  }
  const status = async (id: string) => (await banco()`select status from tarefa where escritorio_id = 'esc-horizonte' and id = ${id}`)[0].status

  it('gravou: diz que sim, quantas vezes perguntar, e a repetição devolve a mesma resposta', async () => {
    const id = await tarefaAberta()
    const k = chave('gravou')
    const a = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k })
    for (let i = 0; i < 2; i++) expect(await encerrar(adm, k)).toEqual({ status: 200, corpo: { resultado: 'ok', dados: { gravado: true } } })
    expect((await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k })).corpo).toEqual(a.corpo)
  })

  it('não gravou: diz que não, e o pedido que chega depois com a chave é recusado, sem efeito', async () => {
    const id = await tarefaAberta()
    const k = chave('atrasado')
    expect((await encerrar(adm, k)).corpo.dados).toEqual({ gravado: false })
    const r = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k })
    expect([r.status, r.corpo.codigo]).toEqual([409, 'CHAVE_REUSADA'])
    expect(await status(id)).toBe('a_fazer')
    expect((await encerrar(adm, k)).corpo.dados).toEqual({ gravado: false })
  })

  it('o pedido foi recusado: não gravou', async () => {
    const k = chave('recusado')
    expect((await ferramenta(app, adm, 'tarefa.cancelar', { tarefa_id: 'tk-nao-existe', motivo: 'duplicada' }, { chave: k })).status).toBe(422)
    expect((await encerrar(adm, k)).corpo.dados).toEqual({ gravado: false })
  })

  it('o pedido ainda está gravando: não responde que não gravou', async () => {
    await banco().unsafe(`create function teste_demorar_chave() returns trigger language plpgsql as $$ begin if new.titulo = 'Demora com a chave' then perform pg_sleep(4.2); end if; return new; end $$;
      create trigger teste_demorar_chave before insert on tarefa for each row execute function teste_demorar_chave()`)
    try {
      const k = chave('no-meio')
      const primeira = ferramenta(app, adm, 'tarefa.criar', { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Demora com a chave' }, { chave: k })
      await new Promise((r) => setTimeout(r, 300))
      const r = await encerrar(adm, k)
      expect([r.status, r.corpo.codigo]).toEqual([409, 'PEDIDO_EM_ANDAMENTO'])
      expect((await primeira).status).toBe(200)
      expect((await encerrar(adm, k)).corpo.dados).toEqual({ gravado: true })
    } finally {
      await banco().unsafe('drop function teste_demorar_chave() cascade')
    }
  }, 20_000)

  it('a chave de outra conta é, para esta, uma que o servidor nunca viu; e encerrá-la não mexe no pedido da dona', async () => {
    const [outra] = await banco()`select id from usuario where escritorio_id = 'esc-horizonte' and situacao = 'ativo' and papel <> 'administrador' limit 1`
    const quem = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: outra.id })
    const [usada, porVir, nunca] = [chave('alheia'), chave('por-vir'), chave('nunca')]
    const id = await tarefaAberta()
    const feito = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: usada })
    // A mesma resposta para a que já gravou, a que ainda vai ser usada e a que não existe.
    const respostas = await Promise.all([usada, porVir, nunca].map((k) => encerrar(quem, k)))
    expect(respostas.map((r) => [r.status, r.corpo])).toEqual(Array(3).fill([200, { resultado: 'ok', dados: { gravado: false } }]))
    // A dona repete e lê a mesma resposta, pergunta e lê que gravou, e o pedido que ela ainda não tinha mandado vale.
    expect((await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: usada })).corpo).toEqual(feito.corpo)
    expect((await encerrar(adm, usada)).corpo.dados).toEqual({ gravado: true })
    expect((await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: await tarefaAberta() }, { chave: porVir })).status).toBe(200)
    expect((await encerrar(adm, 'curta')).status).toBe(400)
  })

  it('corrida entre o pedido e a pergunta: ou gravou e ela diz que sim, ou não gravou e o pedido é recusado', async () => {
    const casos = await Promise.all(Array.from({ length: 24 }, async () => ({ id: await tarefaAberta(), k: chave('corrida') })))
    const vistos = { sim: 0, nao: 0 }
    for (const [i, { id, k }] of casos.entries()) {
      const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const pedir = async () => (await espera(i % 2 ? (i % 6) * 2 : 0), ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: k }))
      const perguntar = async () => (await espera(i % 2 ? 0 : (i % 6) * 2), encerrar(adm, k))
      const [pedido, pergunta] = await Promise.all([pedir(), perguntar()])
      const gravado = pergunta.corpo.dados.gravado as boolean
      vistos[gravado ? 'sim' : 'nao']++
      expect([pedido.status, await status(id)]).toEqual(gravado ? [200, 'em_andamento'] : [409, 'a_fazer'])
      expect((await encerrar(adm, k)).corpo.dados).toEqual({ gravado })
    }
    // A corrida aconteceu dos dois lados.
    expect(Math.min(vistos.sim, vistos.nao)).toBeGreaterThan(0)
  }, 60_000)

  it('vale igual para a conta do cliente e para o integrante, com a mesma entrada das outras rotas', async () => {
    const [c] = await banco()`select id from cliente where escritorio_id = 'esc-horizonte' and arquivado_em is null limit 1`
    const cliente = await entrar(app, { escritorio_id: 'esc-horizonte', cliente_id: c.id })
    const k = chave('cliente')
    expect((await encerrar(cliente, k)).corpo.dados).toEqual({ gravado: false })
    // Do cliente, e não da equipe: a mesma chave continua livre para quem não a encerrou.
    expect((await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: await tarefaAberta() }, { chave: k })).status).toBe(200)
    const [i] = await banco()`select id from integrante where escritorio_id = 'esc-horizonte' limit 1`
    const id = await tarefaAberta()
    const doIntegrante = chave('integrante')
    const feito = await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { chave: doIntegrante, integrante: i.id })
    expect((await encerrar(adm, doIntegrante)).corpo.dados).toEqual({ gravado: feito.status === 200 })
    const sem = await app.inject({ method: 'POST', url: '/v1/pedidos/encerrar', payload: { chave: k } })
    expect([sem.statusCode, sem.json().codigo]).toEqual([401, 'SEM_SESSAO'])
  })

  it('a trilha diz quem encerrou qual pedido, uma vez; perguntar pelo que gravou não deixa registro', async () => {
    const [k, gravou] = [chave('trilha'), chave('trilha-gravou')]
    await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: await tarefaAberta() }, { chave: gravou })
    for (const x of [k, k, gravou]) await encerrar(adm, x)
    const eventos = await banco()`select ator_id, idempotencia_chave, seq from evento where escritorio_id = 'esc-horizonte' and nome = 'pedidos.encerrar' and idempotencia_chave in (${k}, ${gravou})`
    expect(eventos).toEqual([{ ator_id: expect.any(String), idempotencia_chave: k, seq: expect.anything() }])
  })

  it('o encerramento tem validade: passados 7 dias ele sai, e o registro do que gravou fica', async () => {
    const [velha, gravou] = [chave('velha'), chave('gravou-velha')]
    await encerrar(adm, velha)
    await ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: await tarefaAberta() }, { chave: gravou })
    const guardados = async () => (await banco()`select ferramenta from idempotencia where escritorio_id = 'esc-horizonte' and criado_em < now() - interval '7 days' and (chave = ${gravou} or ferramenta = 'pedidos.encerrar')`).map((l) => l.ferramenta)
    await banco()`update idempotencia set criado_em = now() - interval '8 days' where escritorio_id = 'esc-horizonte' and (chave = ${gravou} or ferramenta = 'pedidos.encerrar')`
    expect(await guardados()).toContain('pedidos.encerrar')
    await encerrar(adm, chave('nova'))
    expect(await guardados()).toEqual(['tarefa.iniciar'])
  })
})

describe('o pedido diz o que viu, e não passa por cima do que mudou', () => {
  const conta = async () => {
    const id = `cp-${chave('v')}`
    await banco()`insert into conta_pagar (escritorio_id, id, titular_tipo, fornecedor, vencimento, competencia, origem, valor, situacao, categoria) values ('esc-horizonte', ${id}, 'escritorio', 'Energia do teste', '2026-12-20', '2026-12', 'manual', 100, 'aguardando_aprovacao', 'outros')`
    return id
  }
  const linha = async (id: string) => (await banco()`select situacao, versao_linha::int as versao from conta_pagar where escritorio_id = 'esc-horizonte' and id = ${id}`)[0]
  const mudar = (id: string, situacao: string, texto: string) => ({ tipo: 'operacao', operacao: 'contasPagar.atualizar', argumentos: [id, { situacao }, { texto }], ids: [] })
  const agendar = (id: string, versao: number, k = chave('agendar')) => operacao(app, adm, mudar(id, 'agendada', 'Agendou Energia do teste'), { chave: k, vistas: { conta_pagar: { [id]: versao } } })

  it('a linha está como ele viu: grava', async () => {
    const id = await conta()
    expect((await agendar(id, (await linha(id)).versao)).status).toBe(200)
    expect((await linha(id)).situacao).toBe('agendada')
  })

  it('outra pessoa pagou a conta antes: recusa, diz quem e o quê, e ela continua paga', async () => {
    const id = await conta()
    const { versao } = await linha(id)
    const [outra] = await banco()`select id, nome from usuario where escritorio_id = 'esc-horizonte' and situacao = 'ativo' and papel = 'administrador' order by id desc limit 1`
    const quem = await entrar(app, { escritorio_id: 'esc-horizonte', usuario_id: outra.id })
    expect((await operacao(app, quem, mudar(id, 'paga', 'Pagou Energia do teste'))).status).toBe(200)
    const k = chave('por-cima')
    for (let i = 0; i < 2; i++) {
      const r = await agendar(id, versao, k)
      expect([r.status, r.corpo.codigo]).toEqual([409, 'VERSAO_DESATUALIZADA'])
      expect(r.corpo.detalhes).toMatchObject({ tabela: 'conta_pagar', id, quem: outra.nome, fez: 'Pagou Energia do teste' })
    }
    expect((await linha(id)).situacao).toBe('paga')
    // Nada foi gravado, nem a chave: quem perguntar por ela lê que não gravou.
    expect((await app.inject({ method: 'POST', url: '/v1/pedidos/encerrar', headers: { authorization: `Bearer ${adm}` }, payload: { chave: k } })).json().dados).toEqual({ gravado: false })
  })

  it('a versão vista não entra na chave: a repetição com outra devolve a mesma resposta', async () => {
    const id = await conta()
    const { versao } = await linha(id)
    const k = chave('repete')
    const a = await agendar(id, versao, k)
    expect((await agendar(id, versao + 1, k)).corpo).toEqual(a.corpo)
  })

  it('vale também para a ferramenta tipada, e só conta a linha que o pedido muda', async () => {
    const id = await tarefaAberta()
    const [{ versao }] = await banco()`select versao_linha::int as versao from tarefa where escritorio_id = 'esc-horizonte' and id = ${id}`
    const iniciar = (vistas: Record<string, Record<string, number>>) => ferramenta(app, adm, 'tarefa.iniciar', { tarefa_id: id }, { tela: { vistas } })
    const velha = await iniciar({ tarefa: { [id]: versao - 1 } })
    expect([velha.status, velha.corpo.codigo]).toEqual([409, 'VERSAO_DESATUALIZADA'])
    expect((await iniciar({ tarefa: { [id]: versao }, conta_pagar: { [await conta()]: 1 } })).status).toBe(200)
  })
})
