import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { conversaParaModelo, conversaParaTela, tarefaParaModelo, tarefaParaTela } from '@/nucleo/mapeadores'
import { notaDaTransferencia } from '@heild/arquivos'
import { config } from '../src/config.ts'
import { LIMITES } from '../src/limites.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, papelDe, type Mundo } from './e2-ajuda.ts'

/**
 * O documento ligado a uma tarefa herda o recorte dela: quem, no cliente, não vê a tarefa não vê o anexo nem o id
 * dela, e não anexa nela (coordenação, 24/12/2026). O caso que abriu a regra é o pedido sobre o acesso de um colega.
 */
const ESC = 'esc-andrade'
type L = Record<string, any>
let m: Mundo
let adm: string
const logins = {} as Record<'socio' | 'outroSocio' | 'folha' | 'guias' | 'tudo', string>
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
const tarefa = async (id: string) => (await banco()`select * from tarefa where escritorio_id = ${ESC} and id = ${id}`)[0] as L
const pronto = (id: string) => esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado === 'disponivel')
const certo = (r: { status: number; corpo: L }) => {
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return r.corpo.dados as L
}
const chamar = (t: string, nome: string, e: L) => ferramenta(m.app, t, nome, e)
const ler = async (t: string, nome: string, e: L = {}) => certo(await ferramenta(m.app, t, nome, e, { chave: null }))
const tudo = async (t: string, mais = '') => {
  const r = await m.app.inject({ method: 'GET', url: `/v1/sincronizar${mais}`, headers: { authorization: `Bearer ${t}` } })
  expect(r.statusCode, r.body.slice(0, 300)).toBe(200)
  return r.json() as L
}
const envio = async (t: string, nome = 'certidao.pdf', o: L = {}) => ({ envio_id: (await enviar(m, t, nome, { bytes: papelDe('guia'), ...o })).envio_id })

/** O que a pessoa do cliente vê do documento, por todas as portas de leitura; elas dizem o mesmo, ou o teste cai. */
async function ve(t: string, id: string) {
  const naFoto = ((await tudo(t)).tabelas.documento ?? []).find((d: L) => d.id === id)
  const naLista = (await ler(t, 'documento.listar_no_app', { limite: 100 })).documentos.find((d: L) => d.id === id)
  const aberto = await ferramenta(m.app, t, 'documento.obter', { documento_id: id }, { chave: null })
  const portas = {
    sincronizar: !!naFoto, listar: !!naLista, obter: aberto.status === 200,
    link: (await ferramenta(m.app, t, 'documento.obter_link', { documento_id: id }, { chave: null })).status === 200,
    entregas: (await ferramenta(m.app, t, 'documento.listar_entregas', { documento_id: id }, { chave: null })).status === 200,
    escrever: (await chamar(t, 'documento.registrar_entrega', { documento_id: id, acao: 'visto' })).status === 200,
  }
  expect(new Set(Object.values(portas)).size, JSON.stringify(portas)).toBe(1)
  if (!naFoto) return null
  expect([naLista.tarefa_id, aberto.corpo.dados.tarefa_id]).toEqual([naFoto.tarefa_id, naFoto.tarefa_id])
  return { tarefa_id: naFoto.tarefa_id as string | null }
}
const quemVe = async (id: string) => {
  const r: string[] = []
  for (const [n, t] of Object.entries(logins)) if (await ve(t, id)) r.push(n)
  return r
}
const novaTarefa = (id: string, setor: string, o: { origem?: string; status?: string; itens?: string[]; conversa_id?: string } = {}) =>
  banco()`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, risco, checklist, extras, aguardando_detalhe, conversa_id)
    values (${ESC}, ${id}, 'c2', ${setor}, 'FIS-036', 'Tarefa', ${o.origem ?? 'pedido_cliente'}, 'agente_prepara_pessoa_conclui', ${o.status ?? 'a_fazer'}, now(), 'normal', false, '[]', '{}', ${o.itens ? banco().json({ itens: o.itens }) : null}, ${o.conversa_id ?? null})`

beforeAll(async () => {
  LIMITES.equipe.porMinuto = LIMITES.cliente.porMinuto = 1_000_000
  m = await montarMundo()
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  const areas = { folha: ['folha', 'documentos', 'pedidos', 'chat'], guias: ['guias', 'documentos', 'pedidos', 'chat'], tudo: ['documentos', 'guias', 'folha', 'societario', 'financeiro', 'bpo', 'pedidos', 'chat'] } as L
  for (const n of ['socio', 'outroSocio', 'folha', 'guias', 'tudo'] as const)
    logins[n] = (await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: `Login ${n}`, email: `${n.toLowerCase()}.tarefa@exemplo.test`, papel: areas[n] ? 'financeiro' : 'socio', ...(areas[n] ? { areas: areas[n] } : {}) })).token
})
afterAll(() => m?.parar())

describe('o anexo do pedido segue o pedido', () => {
  it('pedido.abrir aceita anexo, em qualquer tipo de pedido', async () => {
    const r = certo(await chamar(logins.socio, 'pedido.abrir', { tipo: 'certidao', campos: { qual: 'CND' }, envios: [await envio(logins.socio), await envio(logins.socio, 'outra.pdf')] }))
    expect(r.documentos).toHaveLength(2)
    for (const id of r.documentos) expect(await pronto(id)).toMatchObject({ tarefa_id: r.pedido_id, cliente_id: 'c2' })
    // E o pedido que a pessoa confirma na conversa passa pelo mesmo caminho.
    const cv = certo(await chamar(logins.socio, 'conversa.escrever_no_app', { corpo: 'Contratei uma pessoa' })).conversa_id
    const c = certo(await chamar(logins.socio, 'pedido.confirmar_implicito', { conversa_id: cv, tipo: 'duvida', campos: { pergunta: 'E agora?' }, envios: [await envio(logins.socio)] }))
    expect(await doc(c.documentos[0])).toMatchObject({ tarefa_id: c.pedido_id })
  })

  it('o do pedido de acesso só o sócio vê, e ninguém mais anexa', async () => {
    for (const [tipo, campos] of [['acesso_retirar', { nome: 'Rita Fictícia', motivo: 'Saiu da empresa' }], ['acesso_novo', { nome: 'Novo Fictício', email: 'novo@exemplo.test', papel: 'folha' }]] as const) {
      const { versao } = await tudo(logins.tudo)
      const { pedido_id, documentos: [id] } = certo(await chamar(logins.socio, 'pedido.abrir', { tipo, campos, envios: [await envio(logins.socio)] }))
      await pronto(id)
      expect(await quemVe(id), tipo).toEqual(['socio', 'outroSocio'])
      expect(await ve(logins.outroSocio, id)).toEqual({ tarefa_id: pedido_id })
      for (const n of ['folha', 'guias', 'tudo'] as const) {
        const t = logins[n]
        // Nem a lista por tarefa, nem a fotografia, nem o que mudou desde antes citam o pedido ou o arquivo.
        expect((await ler(t, 'documento.listar_no_app', { tarefa_id: pedido_id })).documentos, n).toEqual([])
        for (const foto of [await tudo(t), await tudo(t, `?desde=${versao}`)]) for (const x of [pedido_id, id]) expect(JSON.stringify(foto), n).not.toContain(x)
        const r = await chamar(t, 'documento.registrar', { ...(await envio(t)), tarefa_id: pedido_id })
        expect(r.corpo.codigo, n).toBe('NAO_ENCONTRADO')
      }
      // O outro sócio anexa.
      const dele = certo(await chamar(logins.outroSocio, 'documento.registrar', { ...(await envio(logins.outroSocio)), tarefa_id: pedido_id })).documento_id
      await pronto(dele)
      expect(await quemVe(dele)).toEqual(['socio', 'outroSocio'])
      // A versão nova que a equipe registra continua no pedido.
      const v2 = certo(await chamar(adm, 'documento.registrar', { ...(await envio(adm, 'certidao.pdf', { cliente_id: 'c2' })), versao_de: id, tipo: 'guia', competencia: '2026-10' })).documento_id
      await pronto(v2)
      expect(await doc(v2)).toMatchObject({ tarefa_id: pedido_id })
      await chamar(adm, 'documento.forcar_visibilidade', { documento_id: v2, visivel: true, motivo: 'mostrar' })
      expect(await quemVe(v2)).toEqual(['socio', 'outroSocio'])
    }
  })

  it('o aviso ao vivo também segue: quem não é sócio não recebe o id do anexo', async () => {
    const base = await m.app.listen({ port: 0, host: '127.0.0.1' })
    const ctl = new AbortController()
    const ouvir = async (t: string) => {
      const x = { texto: '' }
      const r = await fetch(`${base}/v1/eventos/fluxo`, { headers: { authorization: `Bearer ${t}` }, signal: ctl.signal })
      const [leitor, dec] = [r.body!.getReader(), new TextDecoder()]
      void (async () => {
        for (let p = await leitor.read(); !p.done; p = await leitor.read()) x.texto += dec.decode(p.value, { stream: true })
      })().catch(() => {})
      return x
    }
    const [socio, colega] = [await ouvir(logins.outroSocio), await ouvir(logins.tudo)]
    const { pedido_id, documentos: [id] } = certo(await chamar(logins.socio, 'pedido.abrir', { tipo: 'acesso_retirar', campos: { nome: 'Rita Fictícia', motivo: 'Saiu' }, envios: [await envio(logins.socio)] }))
    const livre = certo(await chamar(logins.socio, 'pedido.abrir', { tipo: 'outro', campos: { detalhe: 'Oi' }, envios: [await envio(logins.socio)] })).documentos[0]
    for (const x of [id, livre]) await pronto(x)
    await esperar(async () => [socio.texto.includes(id), colega.texto.includes(livre)], (v) => v.every(Boolean))
    for (const x of [id, pedido_id]) expect(colega.texto).not.toContain(x)
    ctl.abort()
  })

  it('quem deixou de ser sócio continua com o que enviou, sem saber a que pedido foi ligado', async () => {
    const ex = await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Ex Sócio', email: 'ex.tarefa@exemplo.test', papel: 'socio' })
    const { pedido_id, documentos: [id] } = certo(await chamar(ex.token, 'pedido.abrir', { tipo: 'acesso_retirar', campos: { nome: 'Rita Fictícia', motivo: 'Saiu' }, envios: [await envio(ex.token)] }))
    await pronto(id)
    expect(await ve(ex.token, id)).toEqual({ tarefa_id: pedido_id })
    // O anexo de outro sócio, que ele compartilhou enquanto via: o link para de abrir.
    const alheio = certo(await chamar(logins.socio, 'pedido.abrir', { tipo: 'acesso_retirar', campos: { nome: 'Rita Fictícia', motivo: 'Saiu' }, envios: [await envio(logins.socio)] })).documentos[0]
    await pronto(alheio)
    const { url } = certo(await chamar(ex.token, 'documento.compartilhar', { documento_ids: [alheio], destinatario_nome: 'Banco Fictício' }))
    const abrir = async () => (await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: /#(.+)$/.exec(url)![1]! } })).statusCode
    expect(await abrir()).toBe(200)
    await banco()`update conta_cliente set papel_cliente = 'financeiro' where escritorio_id = ${ESC} and login_id = ${ex.login_id}`
    expect(await ve(ex.token, id)).toEqual({ tarefa_id: null })
    expect((await ler(ex.token, 'documento.listar_no_app', { tarefa_id: pedido_id })).documentos).toEqual([])
    expect(JSON.stringify(await tudo(ex.token))).not.toContain(pedido_id)
    expect(await ve(ex.token, alheio)).toBeNull()
    expect(await abrir()).toBeGreaterThanOrEqual(400)
  })

  it('o zip do mês e o aviso por e-mail também deixam de fora quem não vê', async () => {
    const { documentos: [id] } = certo(await chamar(logins.socio, 'pedido.abrir', { tipo: 'acesso_retirar', campos: { nome: 'Rita Fictícia', motivo: 'Saiu' }, envios: [{ ...(await envio(logins.socio)), competencia: '2031-01' }] }))
    await pronto(id)
    const zip = (t: string) => ferramenta(m.app, t, 'documento.baixar_mes', { competencia: '2031-01' })
    for (const n of ['folha', 'guias', 'tudo'] as const) expect((await zip(logins[n])).corpo.codigo, n).toBe('NAO_ENCONTRADO')
    expect((await zip(logins.outroSocio)).status).toBeLessThan(300)
    certo(await chamar(adm, 'documento.enviar_cliente', { documento_id: id, avisar_por_email: true }))
    const avisados = async () => (await m.email.caixa()).filter((x) => x.texto.includes(`/documentos/${id}`)).map((x) => x.para)
    await esperar(avisados, (l) => l.includes('outrosocio.tarefa@exemplo.test') && l.includes('socio.tarefa@exemplo.test'))
    // Todos saem do mesmo trabalho: se o de quem não vê fosse sair, sairia junto.
    await new Promise((ok) => setTimeout(ok, 1500))
    for (const n of ['folha', 'guias', 'tudo']) expect(await avisados()).not.toContain(`${n}.tarefa@exemplo.test`)
  })

  it('a classe: em qualquer tarefa, o anexo segue o setor dela, e muda de mãos quando ela muda', async () => {
    await novaTarefa('tk-segue', 'dp')
    const id = certo(await chamar(adm, 'documento.registrar', { ...(await envio(adm, 'das-10-2026.pdf', { cliente_id: 'c2' })), tipo: 'guia', tarefa_id: 'tk-segue' })).documento_id
    await pronto(id)
    expect(await quemVe(id)).toEqual(['socio', 'outroSocio'].concat('tudo'))
    const { versao } = await tudo(logins.guias)
    await banco()`update tarefa set setor_id = 'fiscal' where escritorio_id = ${ESC} and id = 'tk-segue'`
    expect(await quemVe(id)).toEqual(['socio', 'outroSocio', 'guias', 'tudo'])
    // O documento não mudou, e o que mudou desde antes o traz do mesmo jeito.
    expect(((await tudo(logins.guias, `?desde=${versao}`)).tabelas.documento ?? []).map((d: L) => d.id)).toContain(id)
    const agora = (await tudo(logins.guias)).versao
    await banco()`update tarefa set setor_id = 'dp' where escritorio_id = ${ESC} and id = 'tk-segue'`
    const saiu = await tudo(logins.guias, `?desde=${agora}`)
    expect((saiu.tabelas.documento ?? []).map((d: L) => d.id)).not.toContain(id)
    expect(saiu.removidas.filter((x: L) => x.tabela === 'documento')).toHaveLength(1)
    // O aviso por e-mail só vai a quem vê o documento.
    await chamar(adm, 'documento.enviar_cliente', { documento_id: id, avisar_por_email: true })
    // O e-mail de quem já saiu da empresa (`ex.`) pode chegar antes: a espera conta os mesmos que a conferência.
    const avisados = await esperar(async () => (await m.email.caixa()).filter((x) => x.texto.includes(`/documentos/${id}`)).map((x) => x.para).filter((x) => x.endsWith('.tarefa@exemplo.test') && !x.startsWith('ex.')).sort(), (l) => l.length >= 3)
    expect(avisados).toEqual(['outrosocio.tarefa@exemplo.test', 'socio.tarefa@exemplo.test', 'tudo.tarefa@exemplo.test'])
    // O link que alguém fez quando via deixa de abrir quando a tarefa sai do setor dele.
    await banco()`update tarefa set setor_id = 'fiscal' where escritorio_id = ${ESC} and id = 'tk-segue'`
    const { url } = certo(await chamar(logins.guias, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' }))
    const abrir = async () => (await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: /#(.+)$/.exec(url)![1]! } })).statusCode
    expect(await abrir()).toBe(200)
    await banco()`update tarefa set setor_id = 'dp' where escritorio_id = ${ESC} and id = 'tk-segue'`
    expect(await abrir()).toBeGreaterThanOrEqual(400)
  })

  it('o documento que trocou de cliente não fica preso à tarefa do anterior', async () => {
    await novaTarefa('tk-ficou', 'dp')
    const id = certo(await chamar(adm, 'documento.registrar', { ...(await envio(adm, 'das-11-2026.pdf', { cliente_id: 'c2' })), tipo: 'guia', tarefa_id: 'tk-ficou' })).documento_id
    await pronto(id)
    const c3 = (await convidarEAceitar(m, adm, { cliente_id: 'c3', nome: 'Do três', email: 'c3.tarefa@exemplo.test', papel: 'financeiro', areas: ['guias', 'documentos'] })).token
    certo(await chamar(adm, 'documento.mover', { documento_id: id, cliente_id: 'c3' }))
    expect(await ve(c3, id)).toEqual({ tarefa_id: null })
    expect(await quemVe(id)).toEqual([])
  })
})

describe('o que o escritório espera não se perde', () => {
  it('autorizar o avulso não apaga os itens pendentes nem tira o pedido da espera', async () => {
    for (const [n, status] of (['aguardando_cliente', 'a_fazer'] as const).entries()) {
      const id = `tk-itens${n}`
      await novaTarefa(id, 'fiscal', { status, itens: ['Balanço assinado', 'Contrato social'] })
      await banco()`insert into servico_avulso (escritorio_id, id, cliente_id, descricao, valor, origem, situacao, tarefa_id) values (${ESC}, ${`sa-itens${n}`}, 'c2', 'Declaração', 350, 'pedido_app', 'proposto', ${id})`
      expect(certo(await chamar(logins.socio, 'servico_avulso.autorizar', { servico_avulso_id: `sa-itens${n}`, valor_centavos: 35000 }))).toMatchObject({ situacao: 'aceito', pedido_iniciado: false })
      expect(await tarefa(id)).toMatchObject({ status, aguardando_detalhe: { itens: ['Balanço assinado', 'Contrato social'] } })
    }
    // Respondido o último item, aí sim o pedido anda.
    for (const item of ['Balanço assinado', 'Contrato social']) certo(await chamar(logins.socio, 'pendencia.enviar', { tarefa_id: 'tk-itens0', item, informacao: 'Segue' }))
    expect((await tarefa('tk-itens0')).status).toBe('em_andamento')
  })
})

describe('a conversa do pedido', () => {
  it('foi para um setor que a pessoa não alcança: ela escreve noutra, e a do pedido continua a mesma', async () => {
    const conversas = async () => (await banco()`select id, setor_id, tarefa_id from conversa where escritorio_id = ${ESC} and tarefa_id = 'tk-conversa' order by criado_em`) as unknown as L[]
    const [cv] = [certo(await chamar(logins.socio, 'conversa.escrever_no_app', { setor: 'dp', corpo: 'Sobre a certidão' })).conversa_id]
    await novaTarefa('tk-conversa', 'fiscal', { conversa_id: cv })
    const escrever = async (n: 'guias' | 'socio') => certo(await chamar(logins[n], 'conversa.escrever_no_app', { pedido_id: 'tk-conversa', corpo: 'Tudo certo?' })).conversa_id as string
    const segunda = await escrever('guias')
    expect(segunda).not.toBe(cv)
    expect((await tarefa('tk-conversa')).conversa_id).toBe(cv)
    expect(await conversas()).toEqual([{ id: segunda, setor_id: 'fiscal', tarefa_id: 'tk-conversa' }])
    // A mensagem seguinte continua nela; quem alcança a do pedido escreve na do pedido.
    expect(await escrever('guias')).toBe(segunda)
    expect(await escrever('socio')).toBe(cv)
    // Se a segunda também muda de setor, abre a próxima, e o vínculo do pedido segue de pé.
    await banco()`update conversa set setor_id = 'dp' where escritorio_id = ${ESC} and id = ${segunda}`
    const terceira = await escrever('guias')
    expect([cv, segunda]).not.toContain(terceira)
    expect(await escrever('guias')).toBe(terceira)
    expect((await tarefa('tk-conversa')).conversa_id).toBe(cv)
  })

  it('o status é efeito da mensagem, pela regra do CRM: encerra a espera por ela, reabre a encerrada e não mexe na que espera o escritório', async () => {
    const [f] = await banco()`select u.id from usuario u join vinculo_setor v on v.usuario_id = u.id and v.escritorio_id = u.escritorio_id where u.escritorio_id = ${ESC} and u.situacao = 'ativo' and v.setor_id = 'fiscal' and v.vigente_ate is null order by u.id limit 1`
    const cliente_id = (await tarefa('tk-conversa')).cliente_id
    const casos = [
      ['aguardando_cliente', f!.id, 'em_atendimento'], ['aguardando_cliente', null, 'nova'], ['resolvida', f!.id, 'em_atendimento'],
      ['resolvida', null, 'nova'], ['aguardando_interno', f!.id, 'aguardando_interno'], ['em_atendimento', f!.id, 'em_atendimento'],
    ] as const
    for (const [n, [status, responsavel_id, depois]] of casos.entries()) {
      const id = `cv-regra-${n}`
      await banco()`insert into conversa (escritorio_id, id, setor_id, status, responsavel_id, cliente_id, canal_resposta_atual, resolvida_em, aguardando_ate, ultima_mensagem_em) values (${ESC}, ${id}, 'fiscal', ${status}, ${responsavel_id}, ${cliente_id}, 'chat_app', ${status === 'resolvida' ? new Date() : null}, ${status === 'aguardando_cliente' ? new Date(Date.now() + 86_400_000) : null}, now() - interval '1 day')`
      const r = await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: id, corpo: 'Já respondi' })
      expect(certo(r).conversa_id).toBe(id)
      const [c] = await banco()`select status, responsavel_id, resolvida_em, aguardando_ate from conversa where escritorio_id = ${ESC} and id = ${id}`
      expect(c, `${status} com ${responsavel_id}`).toEqual({ status: depois, responsavel_id, resolvida_em: null, aguardando_ate: null })
      // A resposta já traz a conversa como ficou, só com o que o cliente recebe.
      const [linha] = r.corpo.linhas.conversa
      expect(linha.status).toBe(depois)
      expect(linha).not.toHaveProperty('responsavel_id')
      expect(r.corpo.linhas.conversa).toHaveLength(1)
    }
  })

  it('a encerrada que o cliente reabre pelo app aparece a quem atende o setor: na lista, no contador e na bolinha da tela', async () => {
    const [f] = await banco()`select u.id from usuario u join vinculo_setor v on v.usuario_id = u.id and v.escritorio_id = u.escritorio_id where u.escritorio_id = ${ESC} and u.situacao = 'ativo' and v.setor_id = 'fiscal' and v.vigente_ate is null order by u.id limit 1`
    const equipe = await entrar(m.app, { escritorio_id: ESC, usuario_id: f!.id })
    const contar = async () => (await ler(equipe, 'conversa.contar')).linhas.filter((l: L) => l.setor_id === 'fiscal').reduce((s: L, l: L) => ({ n: s.n + l.n, minhas: s.minhas + l.minhas }), { n: 0, minhas: 0 })
    for (const responsavel_id of [f!.id, null]) {
      const id = `cv-volta-${responsavel_id ?? 'ninguem'}`
      await banco()`insert into conversa (escritorio_id, id, setor_id, status, responsavel_id, cliente_id, canal_resposta_atual, resolvida_em, ultima_mensagem_em, extras) values (${ESC}, ${id}, 'fiscal', 'resolvida', ${responsavel_id}, 'c2', 'chat_app', now(), now() - interval '1 day', ${banco().json({ tela: { previa: 'Até logo', naoLidas: 0 } })})`
      const naTela = async () => {
        const c = (await tudo(equipe)).tabelas.conversa.find((x: L) => x.id === id)
        return c && conversaParaTela(c as never, [])
      }
      const antes = await contar()
      certo(await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: id, corpo: 'Voltei com uma dúvida' }))
      const depois = await contar()
      expect(depois).toEqual({ n: antes.n + 1, minhas: antes.minhas + (responsavel_id ? 1 : 0) })
      // A primeira da lista, com o texto que chegou.
      expect((await ler(equipe, 'conversa.listar', { setor: 'fiscal', visao: 'tela' })).linhas[0]).toMatchObject({ id, status: responsavel_id ? 'em_atendimento' : 'nova', responsavel_id, ultima_previa: expect.stringContaining('Voltei com uma dúvida') })
      // A bolinha do CRM na tela conta a nova e a que tem mensagem por ler (`contadores-s01.ts`).
      const c = (await naTela())!
      expect(c.status === 'nova' || (c.naoLidas ?? 0) > 0, JSON.stringify(c)).toBe(true)
      expect(c).toMatchObject({ naoLidas: 1, previa: expect.stringContaining('Voltei com uma dúvida') })
    }
  })

  it('a tela não grava de novo a mensagem que já está no servidor: a cópia é recusada, e a resposta nova entra', async () => {
    const r = certo(await chamar(logins.socio, 'conversa.escrever_no_app', { setor: 'fiscal', corpo: 'Uma só vez' }))
    const [cv, id] = [r.conversa_id as string, r.mensagem_id as string]
    const lerFio = async () => (await banco()`select id, corpo, extras, criado_em from mensagem where escritorio_id = ${ESC} and conversa_id = ${cv} order by criado_em, id`) as L[]
    const antes = await lerFio()
    const base = { conversa_id: cv, direcao: 'saida', canal: 'chat_app', autor_tipo: 'usuario', origem_externa: false }
    const gravar = (...linhas: L[]) => operacao(m.app, adm, { tipo: 'linhas', gravar: linhas.map((linha) => ({ tabela: 'mensagem', linha })), remover: [] })
    const resposta = { ...base, id: `${cv}:e1`, corpo: 'Resposta', extras: { item: { tipo: 'mensagem', id: 'e1' } } }
    // Pelo id que a tela monta e pelo item que ela copia; junto com a resposta, nada entra.
    for (const copia of [{ ...base, id: `${cv}:${id}`, corpo: 'Uma só vez' }, { ...base, id: 'outro-id', corpo: 'Uma só vez', extras: { item: { tipo: 'nota', id } } }]) {
      const x = await gravar(resposta, copia)
      expect(x.corpo.codigo, JSON.stringify(x.corpo)).toBe('IMUTAVEL')
      expect(await lerFio()).toEqual(antes)
    }
    // Com a porta fechada, que é como ela fica fora da demonstração (`portaFechada`), não entra mensagem nenhuma:
    // nem a cópia, nem a resposta. E com a demonstração desligada o login de demonstração nem chega lá.
    const era = config.portaGenericaFechada
    const recusas = async () => [await gravar({ ...base, id: `${cv}:${id}`, corpo: 'Uma só vez' }), await gravar(resposta)].map((x) => x.corpo.codigo)
    try {
      config.portaGenericaFechada = true
      expect(await recusas()).toEqual(['USE_FERRAMENTA_TIPADA', 'USE_FERRAMENTA_TIPADA'])
      config.portaGenericaFechada = era
      config.demonstracao = false
      expect(await recusas()).toEqual(['EXIGE_MFA', 'EXIGE_MFA'])
    } finally {
      config.portaGenericaFechada = era
      config.demonstracao = true
    }
    expect(await lerFio()).toEqual(antes)
    expect((await gravar(resposta)).status).toBe(200)
    // Marcar a que já existe (movida para outra conversa) mexe na linha dela, e não no que ela diz.
    const [linha] = await banco()`select * from mensagem where escritorio_id = ${ESC} and id = ${id}`
    const marcada = await gravar({ ...JSON.parse(JSON.stringify(linha)), extras: { ...linha!.extras, item: { tipo: 'mensagem', id, movidaPara: 'outra' } } })
    expect(marcada.status, JSON.stringify(marcada.corpo)).toBe(200)
    expect((await lerFio()).map((x) => [x.id, x.corpo])).toEqual([...antes.map((x) => [x.id, x.corpo]), [`${cv}:e1`, 'Resposta']])
  })

  it('a tela não liga por nome: o que ela não mudou fica com o id que a linha já tinha, e nome de dois não liga a ninguém', () => {
    const q = { clientes: [{ id: 'c1', nome: 'Padaria Sol' }, { id: 'c2', nome: 'Padaria Sol' }, { id: 'c3', nome: 'Mercado Lua' }], usuarios: [{ id: 'u1', nome: 'Ana Lima' }, { id: 'u2', nome: 'Ana Lima' }, { id: 'u3', nome: 'Bia Reis' }], integrantes: [{ id: 'i1', setor: 'fiscal' }, { id: 'i2', setor: 'fiscal' }] } as never
    const tarefa = { id: 't', setor_id: 'fiscal', atividade_id: 'a', titulo: 'T', status: 'em_execucao', origem: 'pessoa', cliente_id: 'c2', responsavel_tipo: 'usuario', responsavel_id: 'u2', prazo_interno: '2027-01-10', prazo_legal: '2027-01-20', extras: { responsavel_nome: 'Ana Lima', responsavel_tipo_tela: 'pessoa' } } as never
    const salvarTarefa = (base: never, patch: L) => tarefaParaModelo({ ...tarefaParaTela(base, q), ...patch }, q, base)
    const igual = { cliente_id: 'c2', responsavel_tipo: 'usuario', responsavel_id: 'u2', prazo_interno: '2027-01-10', prazo_legal: '2027-01-20' }
    expect(salvarTarefa(tarefa, { titulo: 'Outro' })).toMatchObject({ ...igual, titulo: 'Outro' })
    // A que o servidor criou, sem o nome do responsável em `extras`, e a do segundo integrante do setor.
    expect(salvarTarefa({ ...(tarefa as L), extras: null } as never, { titulo: 'Outro' })).toMatchObject(igual)
    expect(salvarTarefa({ ...(tarefa as L), responsavel_tipo: 'integrante', responsavel_id: 'i2', extras: { responsavel_nome: 'Fiscal', responsavel_setor: 'fiscal', responsavel_tipo_tela: 'integrante' } } as never, { titulo: 'Outro' })).toMatchObject({ ...igual, responsavel_tipo: 'integrante', responsavel_id: 'i2' })
    expect(salvarTarefa(tarefa, { cliente: 'Mercado Lua', responsavel: { tipo: 'pessoa', nome: 'Bia Reis' }, prazo: '15/12' })).toMatchObject({ cliente_id: 'c3', responsavel_id: 'u3', prazo_interno: '2026-12-15' })
    expect(tarefaParaModelo({ ...tarefaParaTela(tarefa, q) }, q)).toMatchObject({ cliente_id: null, responsavel_id: null, extras: { cliente_nome: 'Padaria Sol', responsavel_nome: 'Ana Lima' } })

    const conversa = { id: 'cv', cliente_id: 'c2', pessoa_id: 'p2', lead_id: 'l1', tarefa_id: 'tk', responsavel_id: 'u2', setor_id: 'fiscal', status: 'nova', canal_resposta_atual: 'chat_app', etiquetas: [], extras: { pessoa_nome: 'João' } } as never
    const naTela = conversaParaTela(conversa, [], q)
    expect(naTela).toMatchObject({ cliente: 'Padaria Sol', clienteId: 'c2', responsavel: 'Ana Lima' })
    expect(conversaParaModelo({ ...naTela, status: 'em_atendimento' }, q, 'p2', conversa)).toMatchObject({ status: 'em_atendimento', cliente_id: 'c2', pessoa_id: 'p2', lead_id: 'l1', tarefa_id: 'tk', responsavel_id: 'u2' })
    expect(conversaParaModelo({ ...naTela, responsavel: 'Bia Reis' }, q, 'p2', conversa)).toMatchObject({ responsavel_id: 'u3', tarefa_id: 'tk' })
  })

  it('a tela da equipe mostra a mensagem que o servidor gravou com quem a escreveu, e na ordem em que chegou', () => {
    const base = { conversa_id: 'cv', escritorio_id: ESC, atualizado_em: '2026-01-05T10:00:00.000Z', origem_externa: false, canal: 'whatsapp' }
    const em = (minuto: number) => `2026-01-05T10:0${minuto}:00.000Z`
    const c = { id: 'cv', cliente_id: 'c9', setor_id: 'fiscal', status: 'nova', canal_resposta_atual: 'whatsapp', etiquetas: [], extras: { pessoa_nome: 'Rita Contato' } }
    const quem = { clientes: [{ id: 'c9', nome: 'Empresa Nove' }], usuarios: [{ id: 'u9', nome: 'Ana Fiscal' }], integrantes: [{ id: 'i9', setor: 'fiscal', nome_exibido: 'Íris' }] }
    const daTela = { tipo: 'mensagem', id: 't1', de: 'atendente', autor: 'Ana Fiscal', hora: '07:02', canal: 'app', texto: 'Da tela' }
    const mensagens = [
      { ...base, id: 'm6', criado_em: em(6), direcao: 'nota_interna', canal: 'sistema', autor_tipo: 'integrante', autor_id: 'i9', corpo: 'Nota' },
      { ...base, id: 'cv:t1', ordem: 1, criado_em: em(2), direcao: 'saida', autor_tipo: 'usuario', corpo: 'Da tela', extras: { item: daTela } },
      { ...base, id: 'm1', criado_em: em(1), direcao: 'entrada', autor_tipo: 'pessoa', corpo: 'Do WhatsApp' },
      { ...base, id: 'm0', criado_em: em(0), direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', corpo: 'Do app', extras: { autor_nome: 'João Sócio', anexos: [{ documento_id: 'd', nome: 'nota.xml' }] } },
      { ...base, id: 'm3', criado_em: em(3), direcao: 'saida', autor_tipo: 'usuario', autor_id: null, corpo: 'Do aparelho' },
      { ...base, id: 'm5', criado_em: em(5), direcao: 'saida', autor_tipo: 'sistema', corpo: 'Automática', extras: { modelo: { nome: 'boas_vindas' } } },
      { ...base, id: 'm4', criado_em: em(4), direcao: 'saida', autor_tipo: 'integrante', autor_id: 'i9', corpo: 'Da IA', status_entrega: 'lida' },
    ]
    const v = conversaParaTela(c as never, mensagens as never, quem as never)
    expect(v.cliente).toBe('Empresa Nove')
    expect(v.itens).toMatchObject([
      { tipo: 'mensagem', id: 'm0', de: 'cliente', autor: 'João Sócio', canal: 'app', texto: 'Do app', anexos: [{ nome: 'nota.xml', tipo: 'xml' }] },
      { tipo: 'mensagem', id: 'm1', de: 'cliente', autor: 'Rita Contato', canal: 'whatsapp' },
      daTela,
      { tipo: 'mensagem', id: 'm3', de: 'atendente', autor: 'equipe' },
      { tipo: 'mensagem', id: 'm4', de: 'integrante', autor: 'Íris', setor: 'fiscal', entrega: 'lida' },
      { tipo: 'mensagem', id: 'm5', de: 'auto', modelo: 'boas_vindas' },
      { tipo: 'nota', id: 'm6', autor: 'Íris', texto: 'Nota' },
    ])
    // Com o nome que o banco passa a guardar (BE-E6), ele vale para quem o cadastro da tela não conhece.
    const guardadas = [{ ...mensagens[2], autor_nome: 'Rita de Tal' }, { ...mensagens[4], autor_nome: '*Fiscal · Bia*' }]
    expect(conversaParaTela({ ...c, extras: null } as never, guardadas as never).itens).toMatchObject([{ autor: 'Rita de Tal' }, { autor: 'Fiscal · Bia' }])
    expect(conversaParaTela({ ...c, extras: null, pessoa_nome: 'Rita do Banco' } as never, [mensagens[2]] as never).itens).toMatchObject([{ autor: 'Rita do Banco' }])
  })

  it('a conversa de WhatsApp ou e-mail não recebe mensagem do app: a do pedido ganha outra, e o vínculo fica', async () => {
    const cliente_id = (await tarefa('tk-conversa')).cliente_id
    await banco()`insert into canal (escritorio_id, id, conector, nome, endereco, ref_externa, situacao, setor_entrada_id, setores_atendidos) values (${ESC}, 'canal-tarefa', 'whatsapp_web', 'Principal', '554133330099', 'sessao-tarefa', 'conectado', 'fiscal', '{fiscal}')`
    await banco()`insert into conversa (escritorio_id, id, canal_id, setor_id, status, cliente_id, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'cv-zap', 'canal-tarefa', 'fiscal', 'aguardando_cliente', ${cliente_id}, 'whatsapp', now())`
    await novaTarefa('tk-zap', 'fiscal', { conversa_id: 'cv-zap' })
    expect((await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: 'cv-zap', corpo: 'Oi' })).corpo.codigo).toBe('REGRA_DE_NEGOCIO')
    // A de outro cliente segue sem existir para ele, seja de que canal for.
    await banco()`insert into conversa (escritorio_id, id, canal_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${ESC}, 'cv-zap-alheia', 'canal-tarefa', 'fiscal', 'nova', 'whatsapp', now())`
    expect((await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: 'cv-zap-alheia', corpo: 'Oi' })).corpo.codigo).toBe('NAO_ENCONTRADO')
    const nova = certo(await chamar(logins.socio, 'conversa.escrever_no_app', { pedido_id: 'tk-zap', corpo: 'Oi' })).conversa_id
    expect(nova).not.toBe('cv-zap')
    expect((await tarefa('tk-zap')).conversa_id).toBe('cv-zap')
    expect((await banco()`select status, canal_resposta_atual from conversa where escritorio_id = ${ESC} and id = 'cv-zap'`)[0]).toEqual({ status: 'aguardando_cliente', canal_resposta_atual: 'whatsapp' })
  })

  it('quem lê uma conversa de WhatsApp escreve pelo app com o setor dela: abre a do app e a reusa, com o mesmo cliente, pessoa e setor', async () => {
    const [pessoa] = await banco()`select pessoa_id from login_cliente where escritorio_id = ${ESC} and email = 'socio.tarefa@exemplo.test'`
    const escrever = async (n: 'socio' | 'outroSocio', e: L) => certo(await chamar(logins[n], 'conversa.escrever_no_app', { corpo: 'Pelo app', ...e })).conversa_id as string
    const conversa = async (id: string) => (await banco()`select setor_id, cliente_id, pessoa_id, status, canal_id, canal_resposta_atual, no_fluxo from conversa where escritorio_id = ${ESC} and id = ${id}`)[0]
    const primeira = await escrever('socio', { setor: 'contabil' })
    expect(await conversa(primeira)).toEqual({ setor_id: 'contabil', cliente_id: 'c2', pessoa_id: pessoa!.pessoa_id, status: 'nova', canal_id: null, canal_resposta_atual: 'chat_app', no_fluxo: false })
    expect(await escrever('socio', { setor: 'contabil' })).toBe(primeira)
    // De cada pessoa, a sua; e cada setor, a dele. Sem destino é o Atendimento.
    expect(await escrever('outroSocio', { setor: 'contabil' })).not.toBe(primeira)
    const doAtendimento = await escrever('socio', {})
    expect(doAtendimento).not.toBe(primeira)
    expect(await escrever('socio', { setor: 'gestao_atendimento' })).toBe(doAtendimento)
    // A encerrada reabre, na mesma.
    await banco()`update conversa set status = 'resolvida', resolvida_em = now(), motivo_resolucao = 'resolvida' where escritorio_id = ${ESC} and id = ${primeira}`
    expect(await escrever('socio', { setor: 'contabil' })).toBe(primeira)
    expect((await conversa(primeira))!.status).toBe('nova')
    // A que a equipe transferiu não volta à vida no setor antigo.
    certo(await chamar(adm, 'conversa.transferir', { conversa_ids: [primeira], setor: 'fiscal' }))
    const outra = await escrever('socio', { setor: 'contabil' })
    expect(outra).not.toBe(primeira)
    expect((await conversa(primeira))!.status).toBe('resolvida')
    expect(await escrever('socio', { setor: 'contabil' })).toBe(outra)
  })

  it('a mensagem pelo id da transferida vai à que a continua, por mais longe que ela esteja, e o histórico segue inteiro', async () => {
    const escrever = async (n: 'socio' | 'guias', e: L) => certo(await chamar(logins[n], 'conversa.escrever_no_app', { corpo: 'Pelo id antigo', ...e })) as L
    const conversa = async (id: string) => (await banco()`select setor_id, status, motivo_resolucao from conversa where escritorio_id = ${ESC} and id = ${id}`)[0]
    const daMensagem = async (id: string) => (await banco()`select conversa_id from mensagem where escritorio_id = ${ESC} and id = ${id}`)[0]!.conversa_id
    const primeira = (await escrever('socio', { setor: 'societario', corpo: 'A primeira' })).conversa_id as string
    const transferir = async (id: string, setor: string) => {
      certo(await chamar(adm, 'conversa.transferir', { conversa_ids: [id], setor }))
      return (await banco()`select id from conversa where escritorio_id = ${ESC} and transferida_de = ${id}`)[0]!.id as string
    }
    const segunda = await transferir(primeira, 'contabil')
    const terceira = await transferir(segunda, 'fiscal')
    const r = await escrever('socio', { conversa_id: primeira })
    expect(r.conversa_id).toBe(terceira)
    expect(await daMensagem(r.mensagem_id)).toBe(terceira)
    // As de antes não se mexem: é disso que o histórico depende.
    for (const [id, setor_id] of [[primeira, 'societario'], [segunda, 'contabil']] as const) expect(await conversa(id)).toEqual({ setor_id, status: 'resolvida', motivo_resolucao: 'transferida' })
    const vista = await ler(adm, 'conversa.obter', { conversa_id: terceira })
    expect([...vista.conversas].sort()).toEqual([primeira, segunda, terceira].sort())
    expect(vista.mensagens.map((x: L) => x.corpo)).toEqual(expect.arrayContaining(['A primeira', 'Pelo id antigo']))
    // Quem só atende o setor novo continua a receber as de antes na lista.
    const fiscal = await entrar(m.app, { escritorio_id: ESC, usuario_id: (await banco()`select u.id from usuario u join vinculo_setor v on v.usuario_id = u.id and v.escritorio_id = u.escritorio_id where u.escritorio_id = ${ESC} and u.situacao = 'ativo' and v.setor_id = 'fiscal' and v.vigente_ate is null order by u.id limit 1`)[0]!.id })
    expect((await tudo(fiscal)).tabelas.conversa.map((x: L) => x.id)).toEqual(expect.arrayContaining([primeira, segunda, terceira]))
    // A do pedido também.
    await novaTarefa('tk-transferida', 'societario', { conversa_id: primeira })
    expect((await escrever('socio', { pedido_id: 'tk-transferida' })).conversa_id).toBe(terceira)
    expect((await tarefa('tk-transferida')).conversa_id).toBe(primeira)
    expect((await conversa(primeira))!.motivo_resolucao).toBe('transferida')
  })

  it('transferida a um setor que a pessoa não alcança: a mensagem fica com o de antes, em outra conversa', async () => {
    const escrever = async (e: L) => certo(await chamar(logins.guias, 'conversa.escrever_no_app', { corpo: 'Sobre a guia', ...e })).conversa_id as string
    const primeira = await escrever({ setor: 'fiscal' })
    certo(await chamar(adm, 'conversa.transferir', { conversa_ids: [primeira], setor: 'dp' }))
    const outra = await escrever({ conversa_id: primeira })
    const l = (await banco()`select id, setor_id, motivo_resolucao, (select count(*)::int from mensagem x where x.escritorio_id = c.escritorio_id and x.conversa_id = c.id and x.direcao = 'entrada') as mensagens from conversa c where escritorio_id = ${ESC} and (id = any(${[primeira, outra]}) or transferida_de = ${primeira})`) as unknown as L[]
    expect(l).toHaveLength(3)
    expect(l.find((x) => x.id === primeira)).toMatchObject({ motivo_resolucao: 'transferida', mensagens: 1 })
    expect(l.find((x) => x.id === outra)).toMatchObject({ setor_id: 'fiscal', motivo_resolucao: null, mensagens: 1 })
    const levada = l.find((x) => x.setor_id === 'dp')!
    expect(levada).toMatchObject({ mensagens: 0 })
    expect(await escrever({ conversa_id: primeira })).toBe(outra)
    // Quem atende o setor de antes vê, uma vez só, que o assunto já corre noutro.
    const doFio = (t: L) => (t.tabelas.mensagem ?? []).filter((x: L) => x.conversa_id === outra)
    const c = (await tudo(adm)).tabelas.conversa.find((x: L) => x.id === outra)
    const marcos = conversaParaTela(c as never, doFio(await tudo(adm)) as never).itens.filter((x) => x.tipo === 'marco') as L[]
    expect(marcos).toHaveLength(1)
    expect(marcos[0]!.texto).toContain('foi transferido para Departamento Pessoal')
    // O cliente não: nem pela sincronização, nem na resposta da ferramenta.
    const r = await chamar(logins.guias, 'conversa.escrever_no_app', { corpo: 'De novo', conversa_id: primeira })
    expect(certo(r).conversa_id).toBe(outra)
    expect(JSON.stringify([r.corpo, await tudo(logins.guias)])).not.toContain('foi transferido')
    // A transferida que um dia reabriu e foi encerrada de novo perdeu o motivo, e continua tendo outra depois dela.
    await banco()`update conversa set motivo_resolucao = 'resolvida' where escritorio_id = ${ESC} and id = ${primeira}`
    expect(await escrever({ conversa_id: primeira })).toBe(outra)
    expect((await banco()`select count(*)::int as n from mensagem where escritorio_id = ${ESC} and conversa_id = ${levada.id} and direcao = 'entrada'`)[0]!.n).toBe(0)
  })

  it('a nota da transferência é a única que nasce da sessão do cliente, e só pela ferramenta: pela porta comum, nem a cópia exata dela entra', async () => {
    const escrever = async (e: L) => certo(await chamar(logins.guias, 'conversa.escrever_no_app', { corpo: 'Sobre a guia', ...e })).conversa_id as string
    const primeira = await escrever({ setor: 'fiscal' })
    certo(await chamar(adm, 'conversa.transferir', { conversa_ids: [primeira], setor: 'dp' }))
    // Mesmo que ela tenha reaberto e perdido o motivo antes de a pessoa escrever.
    await banco()`update conversa set motivo_resolucao = 'resolvida' where escritorio_id = ${ESC} and id = ${primeira}`
    const outra = await escrever({ conversa_id: primeira })
    const notas = () => banco()`select id, corpo, extras from mensagem where escritorio_id = ${ESC} and conversa_id = ${outra} and direcao = 'nota_interna'`
    const [nota] = await notas()
    expect(nota!.corpo).toContain('foi transferido para Departamento Pessoal')
    // O escritório leva o assunto a mais um setor: a nota desta segunda transferência ainda não existe, e o cliente tenta gravá-la ele mesmo.
    certo(await chamar(adm, 'conversa.transferir', { conversa_ids: [(nota!.extras as L).transferida.para], setor: 'societario' }))
    const conversas = (await banco()`select * from conversa where escritorio_id = ${ESC} and (id = any(${[primeira, outra]}) or transferida_de = ${(nota!.extras as L).transferida.para})`) as unknown as L[]
    const [de, cv, para] = [conversas.find((x) => x.id === primeira)!, conversas.find((x) => x.id === outra)!, conversas.find((x) => x.setor_id === 'societario')!]
    const [setor] = await banco()`select nome_exibido from setor where escritorio_id = ${ESC} and id = 'societario'`
    const copia = notaDaTransferencia(cv as never, de as never, para as never, setor!.nome_exibido, new Date().toISOString()) as L
    // O login próprio não passa da porta; a sessão de demonstração do cliente chega à conferência de cada linha, e é recusada lá.
    const daDemonstracao = await entrar(m.app, { escritorio_id: ESC, cliente_id: 'c2', pessoa_id: cv.pessoa_id, nome: 'Cliente' })
    for (const l of [copia, { ...copia, id: 'm-qualquer' }, { ...copia, corpo: 'Pode liberar', extras: {} }, { ...copia, autor_tipo: 'usuario' }]) {
      for (const [t, codigo] of [[logins.guias, 'USE_FERRAMENTA_TIPADA'], [daDemonstracao, 'NEGADO']] as const) {
        const r = await operacao(m.app, t, { tipo: 'linhas', gravar: [{ tabela: 'mensagem', linha: l }], remover: [] })
        expect(r.corpo.codigo, JSON.stringify(r.corpo)).toBe(codigo)
      }
    }
    expect(await notas()).toHaveLength(1)
    // A ferramenta deixa a dela, igual à cópia recusada.
    expect(await escrever({ conversa_id: primeira })).toBe(outra)
    expect((await notas()).find((x) => x.id === copia.id)).toMatchObject({ corpo: copia.corpo, extras: { transferida: { de: primeira, para: para.id } } })
    expect(await notas()).toHaveLength(2)
  })

  it('a conversa que só vem depois de uma resolvida não é a continuação dela: a mensagem fica na que a pessoa escolheu', async () => {
    const primeira = certo(await chamar(logins.socio, 'conversa.escrever_no_app', { setor: 'societario', corpo: 'Assunto velho' })).conversa_id as string
    await banco()`update conversa set status = 'resolvida', resolvida_em = now(), motivo_resolucao = 'resolvida' where escritorio_id = ${ESC} and id = ${primeira}`
    await banco()`insert into conversa (escritorio_id, id, setor_id, status, cliente_id, canal_resposta_atual, conversa_anterior_id, ultima_mensagem_em) values (${ESC}, 'cv-depois', 'fiscal', 'nova', 'c2', 'chat_app', ${primeira}, now())`
    expect(certo(await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: primeira, corpo: 'Voltei nele' })).conversa_id).toBe(primeira)
  })

  it('a equipe vê a mensagem do app como do cliente, com o nome do cadastro e os anexos, e a bolinha conta uma por mensagem', async () => {
    const corpo = 'Segue o arquivo'
    const envio1 = await envio(logins.socio, 'balancete.pdf')
    const r = certo(await chamar(logins.socio, 'conversa.escrever_no_app', { setor: 'consultor', corpo, envios: [envio1] }))
    certo(await chamar(logins.socio, 'conversa.escrever_no_app', { conversa_id: r.conversa_id, corpo: 'E mais isto' }))
    const [pessoa] = await banco()`select p.nome from login_cliente l join pessoa p on p.id = l.pessoa_id and p.escritorio_id = l.escritorio_id where l.escritorio_id = ${ESC} and l.email = 'socio.tarefa@exemplo.test'`
    const t = (await tudo(adm)).tabelas
    const c = conversaParaTela(t.conversa.find((x: L) => x.id === r.conversa_id) as never, t.mensagem.filter((x: L) => x.conversa_id === r.conversa_id) as never)
    expect(c.itens).toMatchObject([
      { tipo: 'mensagem', de: 'cliente', canal: 'app', id: r.mensagem_id, texto: corpo, autor: String(pessoa!.nome).split(' ')[0], anexos: [{ nome: 'balancete.pdf', tipo: 'pdf' }] },
      { tipo: 'mensagem', de: 'cliente', texto: 'E mais isto' },
    ])
    expect(c.naoLidas).toBe(2)
  })

  it('a conversa que a equipe passou a outra pessoa é dela: quem a abriu ganha outra', async () => {
    const escrever = async () => certo(await chamar(logins.outroSocio, 'conversa.escrever_no_app', { corpo: 'Oi', setor: 'societario' })).conversa_id as string
    const primeira = await escrever()
    const [socio] = await banco()`select pessoa_id from login_cliente where escritorio_id = ${ESC} and email = 'socio.tarefa@exemplo.test'`
    await banco()`update conversa set pessoa_id = ${socio!.pessoa_id} where escritorio_id = ${ESC} and id = ${primeira}`
    const outra = await escrever()
    expect(outra).not.toBe(primeira)
    expect(await escrever()).toBe(outra)
  })
})
