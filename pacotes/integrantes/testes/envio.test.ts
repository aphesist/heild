import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio, type Sql } from '@heild/processos'
import { documento, esperar, lerExecucao, montar, pessoa, semear, sqlAdmin, type Semente } from './ambiente.ts'
import { exemplosAprovados } from '../src/base-perguntas.ts'
import { BASE_PADRAO, candidatasFaq, pedeDadoDoCliente, perguntaDeProcesso, respostaPedePessoa } from '../src/setores/atendimento.ts'

/**
 * Envio ao cliente configurável por categoria (subplano 02, adendo de 15/11/2026): cartão (padrão),
 * envio automático ou desligado, escolhido pelo Administrador; FIS-GUIA e GES-FAQ leem o modo.
 */

let admin: Sql
let h: Awaited<ReturnType<typeof montar>>
const terminal = (e: { estado: string }) => ['concluida', 'aguardando_cartao', 'falhou', 'cancelada', 'parcial'].includes(e.estado)

beforeAll(async () => {
  admin = sqlAdmin()
  h = await montar()
})
afterAll(async () => {
  await h.parar()
  await admin.end()
})

async function rodar(esc: string, usuario: string, proc: string, documento_id: string) {
  const { execucao_id } = await h.motor.iniciar(await pessoa(admin, esc, usuario), proc, { cliente_id: 'c-1', documento_id })
  return esperar(() => lerExecucao(admin, esc, execucao_id), terminal)
}

/** Mensagem do cliente numa conversa, com o documento que o FAQ lê ligado a ela. */
async function perguntaNaConversa(s: Semente, texto: string) {
  const { conversa_id, mensagem_id } = await comEscritorio(admin, s.esc, async (tx) => {
    const [c] = await tx`insert into conversa (escritorio_id, cliente_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${s.esc}, 'c-1', 'gestao_atendimento', 'nova', 'whatsapp', now()) returning id`
    const [m] = await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) values (${s.esc}, ${c!.id}, 'entrada', 'whatsapp', 'pessoa', ${texto}) returning id`
    return { conversa_id: c!.id as string, mensagem_id: m!.id as string }
  })
  const doc = await documento(admin, s, 'mensagem', { texto_extraido: texto })
  await admin`update documento set mensagem_id = ${mensagem_id} where id = ${doc}`
  return { conversa_id, doc }
}

const configurar = async (s: Semente, usuario: string, categoria: string, modo: string) => h.registro.chamar(await pessoa(admin, s.esc, usuario), 'envio_cliente.configurar', { categoria, modo })

/** Uma pergunta que pode sair sozinha: diz como se faz, sem pedir dado de ninguém. */
const COMO = 'Como pego a segunda via do boleto?'

/** Uma pergunta da base que fala de tudo: o que não sai com ela não sai com nenhuma. */
/** A pergunta da base e as redações dela que o escritório aprovou. */
const DOCS = { pergunta: 'Como envio os documentos?', variantes: ['onde mando as notas?', 'Como mando o extrato'] }

/** A base aprovada pelo escritório: sem ela, a pergunta frequente não sai nem no cartão. */
const baseDoEscritorio = (s: Semente, faq = BASE_PADRAO) => comEscritorio(admin, s.esc, (tx) => tx`insert into memoria_setor (escritorio_id, setor, chave, valor, versao) values (${s.esc}, 'gestao_atendimento', 'faq', ${tx.json(exemplosAprovados(faq) as never)}, 1) on conflict (escritorio_id, setor, chave) do update set valor = excluded.valor`)

const pilotos = async (s: Semente, ids: string[], usuario = 'u-admin') => h.registro.chamar(await pessoa(admin, s.esc, usuario), 'envio_cliente.definir_pilotos', { cliente_ids: ids })

/** Roda a pergunta e confere que não há resposta pronta à espera de aprovação: o cartão diz que uma pessoa responde. */
async function semProposta(s: Semente, doc: string) {
  const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
  const [c] = await admin`select tipo, resumo_humano, argumentos, extras from cartao_aprovacao where id = ${ex.cartao_id}`
  expect(c!.tipo).toBe('nao_consegui')
  expect(JSON.stringify(c)).toContain('uma pessoa responde')
  expect(JSON.stringify(c)).not.toContain('Financeiro › Boletos')
  // Sem o que escolher, nem o modelo é chamado.
  expect(await admin`select 1 from chamada_modelo where execucao_id = ${ex.id}`).toHaveLength(0)
}

describe('base de perguntas do escritório', () => {
  const usar = async (s: Semente, usuario: string, nome: string, entrada: unknown = {}) => h.registro.chamar(await pessoa(admin, s.esc, usuario), `base_perguntas.${nome}`, entrada) as Promise<Record<string, any>>
  const BOLETO = { pergunta: 'Como pego a segunda via do boleto?', resposta: 'Fica no app, em Financeiro › Boletos.' }

  it('nasce em rascunho e só vale aprovada por quem gere; mudar o texto volta a rascunho', async () => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    const lista = await usar(s, 'u-ana', 'listar')
    expect(lista.dados.perguntas).toEqual([])
    expect(lista.dados.exemplos).toHaveLength(3)
    const { doc } = await perguntaNaConversa(s, COMO)
    await semProposta(s, doc)

    const p = (await usar(s, 'u-ana', 'salvar', BOLETO)).dados
    expect(p).toMatchObject({ situacao: 'rascunho', aprovada: null, versao: 1 })
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ codigo: 'SEM_BASE_PROPRIA' })
    await semProposta(s, (await perguntaNaConversa(s, COMO)).doc)

    // Quem é do setor escreve e não aprova; quem não é, nem vê.
    expect((await usar(s, 'u-ana', 'aprovar', { id: p.id, versao: 1 })).resultado).toBe('negado')
    for (const [nome, e] of [['listar', {}], ['salvar', BOLETO], ['tirar', { id: p.id }]] as const) expect((await usar(s, 'u-dp', nome, e)).resultado, nome).toBe('negado')
    expect(await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 2 })).toMatchObject({ codigo: 'TEXTO_MUDOU' })
    expect((await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 1 })).dados).toMatchObject({ situacao: 'aprovada', aprovada: { por: 'u-admin', em: expect.any(String) } })
    const certa = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', (await perguntaNaConversa(s, COMO)).doc)
    expect((await admin`select argumentos from cartao_aprovacao where id = ${certa.cartao_id}`)[0]!.argumentos).toMatchObject({ faq_id: p.id, texto: BOLETO.resposta })
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'ok' })

    // Texto igual não muda nada; texto novo volta a rascunho e desliga o automático.
    expect((await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO })).dados.situacao).toBe('aprovada')
    expect((await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO, resposta: 'Peça por aqui.' })).dados).toMatchObject({ situacao: 'rascunho', versao: 2, envio_voltou_ao_cartao: true })
    expect((await admin`select configuracao->'envio_ao_cliente'->>'resposta_factual' as modo from escritorio where id = ${s.esc}`)[0]!.modo).toBe('cartao')
    await semProposta(s, (await perguntaNaConversa(s, COMO)).doc)
    expect(await admin`select 1 from evento where escritorio_id = ${s.esc} and ferramenta like 'base_perguntas.%' and resultado = 'ok'`).toHaveLength(4)
  })

  it('a aprovação vale para o texto exato que a pessoa leu: mudado por qualquer porta não sai, e de volta ao aprovado vale a que ele tinha', async () => {
    const s = await semear(admin)
    const p = (await usar(s, 'u-ana', 'salvar', BOLETO)).dados
    const redacao = 'cadê o meu boleto?'
    await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 1 })
    await usar(s, 'u-admin', 'guardar_variante', { id: p.id, texto: redacao })
    const situacao = async () => (await usar(s, 'u-ana', 'listar')).dados.perguntas[0]
    const { aprovada } = await situacao()
    expect((await situacao()).variantes).toMatchObject([{ aprovada: expect.anything() }])
    expect((await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO, resposta: 'Peça por aqui.' })).dados.situacao).toBe('rascunho')
    expect((await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO })).dados).toMatchObject({ situacao: 'aprovada', aprovada })
    // Direto no banco, com a aprovação do outro texto ao lado: não vale na lista nem sai.
    const trocar = (de: string, para: string) => admin`update memoria_setor set valor = replace(valor::text, ${de}, ${para})::jsonb where escritorio_id = ${s.esc} and chave = 'faq'`
    await trocar(BOLETO.resposta, 'Fica no app, em Financeiro › Contas.')
    expect((await situacao()).situacao).toBe('rascunho')
    await semProposta(s, (await perguntaNaConversa(s, COMO)).doc)
    await trocar('Financeiro › Contas.', 'Financeiro › Boletos.')
    expect((await situacao()).situacao).toBe('aprovada')
    // A outra redação é da pergunta: mudou a pergunta, precisa de quem a aprove de novo.
    await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO, pergunta: 'Como pago o boleto?' })
    expect((await situacao()).variantes.every((v: { aprovada?: unknown }) => !v.aprovada)).toBe(true)
    // De antes do hash, a aprovação não diz que texto era.
    await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO })
    await admin`update memoria_setor set valor = jsonb_set(valor, '{0,aprovada}', (valor->0->'aprovada') - 'hash') where escritorio_id = ${s.esc} and chave = 'faq'`
    expect((await situacao()).situacao).toBe('rascunho')
  })

  it('pergunta que pede dado do cliente não se aprova; repetida não entra; tirada não vale', async () => {
    const s = await semear(admin)
    const vence = (await usar(s, 'u-ana', 'salvar', { pergunta: 'Quando vence a guia do mês?', resposta: 'Sempre no mesmo dia.' })).dados
    expect(vence.pede_dado_do_cliente).toBe(true)
    expect(await usar(s, 'u-admin', 'aprovar', { id: vence.id, versao: 1 })).toMatchObject({ codigo: 'PEDE_DADO_DO_CLIENTE' })
    const p = (await usar(s, 'u-ana', 'salvar', BOLETO)).dados
    expect(await usar(s, 'u-ana', 'salvar', { ...BOLETO, pergunta: 'como pego a SEGUNDA via do boleto' })).toMatchObject({ codigo: 'PERGUNTA_REPETIDA' })
    await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 1 })
    expect((await usar(s, 'u-ana', 'tirar', { id: p.id })).resultado).toBe('ok')
    await semProposta(s, (await perguntaNaConversa(s, COMO)).doc)
  })

  it('cartão à espera cuja resposta voltou a rascunho, mudou ou saiu não se aprova', async () => {
    const s = await semear(admin)
    const p = (await usar(s, 'u-ana', 'salvar', BOLETO)).dados
    await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 1 })
    const { conversa_id, doc } = await perguntaNaConversa(s, COMO)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    const decidir = async (o: object = { decisao: 'aprovar' }) => h.motor.decidirCartao(await pessoa(admin, s.esc, 'u-ana'), { cartao_id: ex.cartao_id!, ...o } as never)
    await usar(s, 'u-ana', 'salvar', { id: p.id, ...BOLETO, resposta: 'Peça por aqui.' })
    await expect(decidir()).rejects.toThrow('voltou a rascunho')
    await usar(s, 'u-admin', 'aprovar', { id: p.id, versao: 2 })
    await expect(decidir()).rejects.toThrow('mudou na base')
    await usar(s, 'u-ana', 'tirar', { id: p.id })
    await expect(decidir()).rejects.toThrow('saiu da base')
    expect((await admin`select status from cartao_aprovacao where id = ${ex.cartao_id}`)[0]!.status).toBe('pendente')
    await decidir({ decisao: 'recusar' })
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
  })

  it('quem aprova corrige só o texto: a pergunta, o documento e o resto do pedido não mudam', async () => {
    const s = await semear(admin)
    await baseDoEscritorio(s)
    const { conversa_id, doc } = await perguntaNaConversa(s, COMO)
    const outra = await perguntaNaConversa(s, COMO)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.versao).toBe(4)
    const [k] = await admin`select argumentos from cartao_aprovacao where id = ${ex.cartao_id}`
    const editar = async (mais: object) => h.motor.decidirCartao(await pessoa(admin, s.esc, 'u-ana'), { cartao_id: ex.cartao_id!, decisao: 'editar', argumentos_editados: { ...k!.argumentos, ...mais } })
    for (const [campo, troca] of [['faq_id', { faq_id: 'enviar_documentos' }], ['documento_id', { documento_id: outra.doc }], ['extras.resposta', { extras: { resposta: 'Outra' } }]] as const)
      await expect(editar({ texto: 'Fica no app.', ...troca }), campo).rejects.toMatchObject({ codigo: 'CAMPO_NAO_EDITAVEL', campo: `argumentos_editados.${campo}` })
    await editar({ texto: 'Fica no app, em Boletos.' })
    await esperar(() => lerExecucao(admin, s.esc, ex.id), (e) => e.estado === 'concluida')
    const [m] = await admin`select corpo from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`
    expect(m!.corpo).toContain('Fica no app, em Boletos.')
    expect(m!.corpo).not.toContain(k!.argumentos.texto)
    expect((await admin`select metadados from documento where id = ${doc}`)[0]!.metadados.resposta_faq).toMatchObject({ faq_id: k!.argumentos.faq_id, texto: 'Fica no app, em Boletos.' })
  })

  it('a memória genérica não escreve na base: gravaria a aprovação junto', async () => {
    const s = await semear(admin)
    const valor = exemplosAprovados()
    expect(await h.registro.chamar(await pessoa(admin, s.esc, 'u-admin'), 'memoria.propor', { setor: 'gestao_atendimento', chave: 'faq', valor, motivo: 'atalho de teste' })).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA' })
    // Nem por um cartão feito antes da regra.
    const [c] = await admin`insert into cartao_aprovacao (escritorio_id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pode_aprovar, status, argumentos_hash, tipo) values (${s.esc}, 'memoria.decidir', ${admin.json({ setor: 'gestao_atendimento', chave: 'faq', valor } as never)}, 'antigo', 'sistema', ${['u-admin']}, 'pendente', 'x', 'memoria') returning id`
    expect(await h.registro.chamar(await pessoa(admin, s.esc, 'u-admin'), 'aprovacao.decidir', { cartao_id: c!.id, decisao: 'aprovar' })).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA' })
    expect(await admin`select 1 from memoria_setor where escritorio_id = ${s.esc} and chave = 'faq'`).toHaveLength(0)
  })
})

describe('configuração do envio por categoria', () => {
  it('toda categoria começa em cartão; só o Administrador muda, e a mudança vai à cadeia', async () => {
    const s = await semear(admin)
    const lista = await h.registro.chamar(await pessoa(admin, s.esc, 'u-ana'), 'envio_cliente.listar', {})
    expect(lista).toMatchObject({ resultado: 'ok' })
    const dados = (lista as { dados: { categoria: string; modo: string }[] }).dados
    expect(dados.map((d) => d.modo)).toEqual(dados.map(() => 'cartao'))
    expect(dados.map((d) => d.categoria)).toEqual(expect.arrayContaining(['guia_emitida', 'resposta_factual', 'tarefa_concluida', 'resposta_guia', 'resposta_prazo', 'resposta_documento', 'resposta_andamento']))

    expect(await configurar(s, 'u-ana', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'negado' })
    // Sem a lista de clientes-piloto, "automático" é recusado com o que fazer; cartão e desligado, não.
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'erro', codigo: 'SEM_CLIENTES_PILOTO', mensagem: expect.stringContaining('Defina os clientes-piloto antes') })
    expect(await configurar(s, 'u-admin', 'guia_emitida', 'desligado')).toMatchObject({ resultado: 'ok' })
    expect(await configurar(s, 'u-admin', 'guia_emitida', 'cartao')).toMatchObject({ resultado: 'ok' })
    expect(await pilotos(s, ['c-1'], 'u-ana')).toMatchObject({ resultado: 'negado' })
    expect(await pilotos(s, ['c-1', 'cliente-inventado'])).toMatchObject({ resultado: 'erro', codigo: 'CLIENTE_INEXISTENTE' })
    expect(await pilotos(s, ['c-1'])).toMatchObject({ resultado: 'ok', dados: { definida: true, clientes: [{ id: 'c-1' }] } })
    // Os exemplos da Heild não são o texto do escritório.
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'erro', codigo: 'SEM_BASE_PROPRIA' })
    await baseDoEscritorio(s)
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'ok', dados: { categoria: 'resposta_factual', modo: 'automatico' } })
    expect(await configurar(s, 'u-admin', 'categoria_inventada', 'automatico')).toMatchObject({ resultado: 'erro', codigo: 'ENTRADA_INVALIDA' })
    const [esc] = await admin`select configuracao from escritorio where id = ${s.esc}`
    expect(esc!.configuracao.envio_ao_cliente).toEqual({ guia_emitida: 'cartao', resposta_factual: 'automatico' })
    const [ev] = await admin`select texto from evento where escritorio_id = ${s.esc} and ferramenta = 'envio_cliente.configurar' and resultado = 'ok' order by criado_em desc limit 1`
    expect(ev!.texto).toContain('em envio automático')
  })
})

describe('GES-FAQ-RESPONDER v4 e FIS-GUIA-CONFERIR v3 leem o modo da categoria', () => {
  it('padrão (cartão): aprovar executa o envio na conversa do cliente, com o prefixo de quem fala', async () => {
    const s = await semear(admin)
    await baseDoEscritorio(s)
    const { conversa_id, doc } = await perguntaNaConversa(s, 'Pode me mandar a segunda via do boleto?')
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('aguardando_cartao')
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
    await h.motor.decidirCartao(await pessoa(admin, s.esc, 'u-ana'), { cartao_id: ex.cartao_id!, decisao: 'aprovar' })
    await esperar(() => lerExecucao(admin, s.esc, ex.id), (e) => e.estado === 'concluida')
    const [m] = await admin`select autor_tipo, corpo, extras from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`
    expect(m).toMatchObject({ autor_tipo: 'integrante', extras: { tipo: 'mensagem_padronizada', categoria: 'resposta_factual', modo: 'cartao' } })
    expect(m!.corpo.startsWith('*Atendimento (IA)*\n')).toBe(true)
    expect(m!.corpo).toContain('Financeiro › Boletos')
    const [d] = await admin`select metadados from documento where id = ${doc}`
    expect(d!.metadados.resposta_faq.envio).toEqual({ categoria: 'resposta_factual', modo: 'cartao', enviada: true })
  })

  it('envio automático: sem cartão, a mensagem padronizada vai à conversa e o evento diz o modo', async () => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    await baseDoEscritorio(s)
    await configurar(s, 'u-admin', 'resposta_factual', 'automatico')
    const { conversa_id, doc } = await perguntaNaConversa(s, BASE_PADRAO[0]!.pergunta)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('concluida')
    expect(await admin`select 1 from cartao_aprovacao where execucao_id = ${ex.id} and tipo = 'aprovacao'`).toHaveLength(0)
    const [m] = await admin`select corpo, extras from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`
    expect(m!.extras).toMatchObject({ modo: 'automatico' })
    const [ev] = await admin`select texto from evento where execucao_id = ${ex.id} and ferramenta = 'conversa.responder' and resultado = 'ok'`
    expect(ev!.texto).toContain('mensagem na conversa do cliente (automatico)')
    // O revisor de risco continua antes do envio.
    expect(await admin`select 1 from chamada_modelo where execucao_id = ${ex.id} and classe = 'revisor'`).toHaveLength(1)
  })

  it('automático ligado e a base sumiu: nada é proposto, uma pessoa responde', async () => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    await baseDoEscritorio(s)
    await configurar(s, 'u-admin', 'resposta_factual', 'automatico')
    await admin`delete from memoria_setor where escritorio_id = ${s.esc} and chave = 'faq'`
    const { conversa_id, doc } = await perguntaNaConversa(s, COMO)
    await semProposta(s, doc)
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
  })

  it.each([
    ['a pergunta não é de como se faz', 'Pode me mandar a segunda via do boleto?', BASE_PADRAO],
    ['a resposta traz um dia do mês', 'Como pego o boleto dos honorários?', [{ id: 'honorarios', pergunta: 'Como recebo o boleto dos honorários?', palavras: ['boleto', 'honorarios'], resposta: 'Ele chega por e-mail até o dia 10.' }]],
  ])('automático, mas %s: segue por cartão', async (_, texto, base) => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    await baseDoEscritorio(s, base)
    await configurar(s, 'u-admin', 'resposta_factual', 'automatico')
    const { conversa_id, doc } = await perguntaNaConversa(s, texto)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('aguardando_cartao')
    expect((await admin`select argumentos from cartao_aprovacao where id = ${ex.cartao_id}`)[0]!.argumentos.faq_id).toBe(base[0]!.id)
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
  })

  it('automático, mas o cliente não é piloto (ou saiu da lista): segue por cartão', async () => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    await baseDoEscritorio(s)
    await configurar(s, 'u-admin', 'resposta_factual', 'automatico')
    await pilotos(s, [])
    const { conversa_id, doc } = await perguntaNaConversa(s, COMO)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('aguardando_cartao')
    // Desligada enquanto o cartão esperava: aprovar não envia.
    await configurar(s, 'u-admin', 'resposta_factual', 'desligado')
    await h.motor.decidirCartao(await pessoa(admin, s.esc, 'u-ana'), { cartao_id: ex.cartao_id!, decisao: 'aprovar' })
    await esperar(() => lerExecucao(admin, s.esc, ex.id), (e) => e.estado === 'concluida')
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
  })

  it('desligado: a decisão fica registrada, nada vai ao cliente e o aviso fica com a pessoa', async () => {
    const s = await semear(admin)
    await baseDoEscritorio(s)
    await configurar(s, 'u-admin', 'resposta_factual', 'desligado')
    const { conversa_id, doc } = await perguntaNaConversa(s, 'Pode me mandar a segunda via do boleto?')
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('concluida')
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
    const [d] = await admin`select metadados from documento where id = ${doc}`
    expect(d!.metadados.resposta_faq).toMatchObject({ faq_id: 'segunda_via_boleto', envio: { modo: 'desligado', enviada: false } })
  })

  it.each(['Quando vence o DAS?', 'Qual o valor da guia?', 'Minha guia saiu?'])('"%s" nunca é pergunta frequente, mesmo com a categoria em automático', async (texto) => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    // Nem com uma base antiga do escritório que ainda tenha essa pergunta.
    const faq = [{ id: 'prazo_guias', pergunta: 'Quando recebo as guias do mês?', palavras: ['guia', 'das', 'quando'], resposta: 'Até o dia 10.' }]
    await baseDoEscritorio(s, faq)
    expect(await configurar(s, 'u-admin', 'resposta_factual', 'automatico')).toMatchObject({ resultado: 'ok' })
    // Cliente identificado: uma pessoa responde; nem o modelo é chamado.
    const { conversa_id, doc } = await perguntaNaConversa(s, texto)
    const ex = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', doc)
    expect(ex.estado).toBe('aguardando_cartao')
    expect(JSON.stringify((await admin`select resumo_humano, argumentos, extras from cartao_aprovacao where id = ${ex.cartao_id}`)[0])).toContain('não sai de texto pronto')
    expect(await admin`select 1 from chamada_modelo where execucao_id = ${ex.id}`).toHaveLength(0)
    // Sem cliente identificado: o procedimento recusa o documento, que não é do cliente pedido.
    const outra = await perguntaNaConversa(s, texto)
    await admin`update documento set cliente_id = null where id = ${outra.doc}`
    await admin`update conversa set cliente_id = null where id = ${outra.conversa_id}`
    const falha = await rodar(s.esc, 'u-ana', 'GES-FAQ-RESPONDER', outra.doc)
    expect(falha).toMatchObject({ estado: 'falhou', erro: { codigo: 'DOCUMENTO_DE_OUTRO_CLIENTE' } })
    expect(await admin`select 1 from mensagem where conversa_id = any(${[conversa_id, outra.conversa_id]}) and direcao = 'saida'`).toHaveLength(0)
  })

  it('o que é dado do cliente é separado em código do que é igual para todos', () => {
    for (const t of ['quando vence o DAS', 'qual o valor da guia', 'minha guia saiu', 'Vence quando o meu INSS?', 'Tenho alguma pendência?', 'Quanto devo este mês?', 'Como está o meu parcelamento?', 'Já enviaram a declaração?', 'Qual a situação da empresa?']) expect(pedeDadoDoCliente(t), t).toBe(true)
    for (const t of ['Qual o horário de atendimento?', 'Como envio os documentos das notas do mês?', 'Pode me mandar a segunda via do boleto?', 'Como consigo a certidão negativa de débitos?', 'Onde fica o escritório?', 'Quanto tempo leva para abrir uma empresa?']) expect(pedeDadoDoCliente(t), t).toBe(false)
    expect(BASE_PADRAO.filter((f) => pedeDadoDoCliente(f.pergunta))).toEqual([])
    // Escrito com pressa, abreviado ou sem dizer de quê: também pede dado do cliente.
    for (const t of ['até que dia posso pagar', 'qual o dia do pagamento', 'qual meu saldo', 'quando pago o simples?', 'vcto do simples', 'valro da giua', 'das de novembro', 'saiu?', 'tem alguma coisa em aberto?', 'minha certidão saiu?', 'chegou o extrato que mandei?', 'vocês receberam o pagamento do boleto?', 'qual o prazo do boleto?', 'quais documentos ainda faltam enviar?', 'Meu boleto está pronto?', 'qual a data do vencto', 'preciso pagar?', 'já paguei', 'cadê o pagto de vocês']) expect(pedeDadoDoCliente(t), t).toBe(true)
    for (const t of ['Onde posso pegar o boleto?', 'Não recebi o boleto deste mês dos honorários.', 'Como mando as notas de outubro?', 'Vocês atendem das 8 às 18?', 'Tenho um filho chamado Aldo, como incluo no plano?']) expect(pedeDadoDoCliente(t), t).toBe(false)
    // Resposta com data, dia, valor ou número de documento só sai com uma pessoa lendo.
    for (const t of ['Dia 10.', 'Até o dia dez de cada mês.', 'Todo 5º dia útil.', 'Em 20/01.', 'Em março.', 'Custa R$ 50.', 'São cinquenta reais.', 'O valor é 150,00.', 'Nosso CNPJ é 12.345.678/0001-95.', 'O protocolo é 20264512.', 'São 3 passos: abra o app, toque em Enviar e escolha o arquivo.']) expect(respostaPedePessoa(t), t).toBe(true)
    for (const t of ['Fica no app, em Arquivos › Enviar.', 'Sim, a chave Pix está no boleto.', 'Abra o app, toque em Enviar e escolha um arquivo.', 'Ela fica no app assim que for emitida.', 'A segunda via fica no app.']) expect(respostaPedePessoa(t), t).toBe(false)
    expect(BASE_PADRAO.filter((f) => respostaPedePessoa(f.resposta))).toEqual([])
    // Nem afirma o que o escritório configura: horário, dia ou prazo.
    expect(BASE_PADRAO.filter((f) => /hor[áa]rio|\d|segunda a|s[áa]bado|dia [úu]til/i.test(`${f.pergunta} ${f.resposta}`))).toEqual([])
    for (const t of ['Qual o horário de atendimento de vocês?', 'Até que horas o escritório fica aberto?']) expect(candidatasFaq(t, BASE_PADRAO), t).toEqual([])
  })

  /** As frases da quarta leitura: cada uma saía sozinha. */
  const SAIAM = [
    'A segunda via fica no app; a mensalidade é de 350.', 'Mandamos tudo até a segunda-feira da semana que vem.', 'Sua empresa está regular: a certidão já foi emitida.', 'O boleto novo sai no mês que vem.',
    'Vence sempre no 20', 'Vence em jan.', 'O valor é 150', 'Sua empresa está em dia com a Receita',
    // Variações da mesma família.
    'A mensalidade é trezentos e cinquenta.', 'Respondemos amanhã.', 'Enviamos no fim do mês.', 'Cobramos 2% ao mês.', 'Fica pronto na quinta.', 'Seu pedido foi aceito.', 'A empresa consta como ativa.', 'O imposto já saiu.', 'São vinte euros.', 'Atendemos de novo na terça.', 'Atendemos de novo na segunda.', 'Fica para o mês que vem.', 'O arquivo vai para o app em jan.',
  ]
  it.each(SAIAM)('resposta com número, data, dinheiro ou situação pede uma pessoa: "%s"', (t) => expect(respostaPedePessoa(t)).toBe(true))
  it.each(['Como regularizo? dia 20 é o ultimo?', 'Como faço o pix da mensalidade? é 350 mesmo?', 'como envio as notas? e o alvará, tá liberado?', 'Como q ta minha certidao?', '¿Cómo sé cuándo caduca mi impuesto?', 'como acerto o q devo',
    'O alvará foi liberado? Como envio as notas?', 'como envio as notas? e o alvará', 'como mando as notas e quando vocês fecham', 'como faço para quitar', 'how do I send the invoices, como faço'])('pergunta com mais de um assunto, do caso dela ou em outra língua pede uma pessoa: "%s"', (t) => expect(perguntaDeProcesso(t, DOCS)).toBe(false))
  it.each(['Bom dia! Tudo bem? Como envio as notas? Obrigada!', 'o que eu devo mandar?', 'Oi, como consigo a certidão negativa de débitos, por favor?', 'o q preciso pra abrir filial'])('a pergunta que ninguém aprovou pede uma pessoa, mesmo simples: "%s"', (t) => expect(perguntaDeProcesso(t, DOCS)).toBe(false))

  /** As da quinta leitura: data sem dia, número disfarçado, situação dita de outro jeito e a segunda pergunta sem "?". */
  it.each(['Só depois do carnaval.', 'Depois das festas', 'Logo após o feriado', 'Dentro de uma hora', 'Todo trimestre', 'Vence no ５', 'Toque no item ５', '½ da taxa', 'Veja o anexo Ⅴ', 'Um e meio por mês', 'um e meio', 'Só ｈｏｊｅ', 'Consta no sistema da prefeitura', 'Você é da faixa de cima',
    'Consta em atraso.', 'Está tudo certo com a sua empresa', 'Há restrição no seu CNPJ', 'Você é isento', 'Você é optante do MEI', 'Tem restituição a receber', 'Já enviamos', 'A Receita negou o pedido', 'Deu certo o pedido'])('a resposta da quinta leitura pede uma pessoa: "%s"', (t) => expect(respostaPedePessoa(t)).toBe(true))
  it.each(['como envio as notas e o alvará', 'Como mando as notas. E a minha certidão', 'Como mando as notas. Tem novidade', 'como sei se sou isento', 'como sei se deu certo', 'onde anda minha certidão', 'onde anda a certidão', 'como faço, meu alvará expirou', 'como faço, o acesso expirou', 'como sei se o app abriu', 'qual o caminho do meu processo',
    // Da sexta: o segundo assunto sem artigo, ou com "mais" e "também".
    'Como envio notas e extratos?', 'como mando as notas mais o alvará', 'como envio as notas, também o alvará'])('a pergunta da quinta leitura pede uma pessoa: "%s"', (t) => expect(perguntaDeProcesso(t, DOCS)).toBe(false))
  it.each(['Pelo app, em Arquivos.', 'A segunda via fica no app, em Financeiro > Boletos.', 'Se você mudou de celular, entre de novo com o seu e-mail.', 'Envie por aqui mesmo, em PDF ou foto.', 'Por meio do app, em Arquivos.', 'Os arquivos podem ser em PDF ou XML.'])('a resposta útil continua saindo: "%s"', (t) => expect(respostaPedePessoa(t)).toBe(false))
  it.each(['Qual é o jeito de mandar as notas?', 'Como pego a minha segunda via do boleto?', 'Como faço para emitir e enviar a nota?', 'O que é necessário para abrir filial?', 'Boa tarde.\nComo mando as notas fiscais?'])('a redação útil que ninguém aprovou pede uma pessoa: "%s"', (t) => expect(perguntaDeProcesso(t, DOCS)).toBe(false))

  /** Da sétima: o segundo pedido não é reconhecido um a um; a frase inteira é que tem de ser a pergunta. */
  it.each(['Como envio os documentos e por favor me manda o contrato social de novo?', 'Obrigado me manda o contrato social de novo, como envio os documentos', 'Como envio os documentos e me liga', 'Como envio os documentos + o contrato social', 'Como envio os documentos / contrato social', 'Como envio os documentos e um contador me liga', 'quero encerrar o contrato com vocês e como envio os documentos',
    // As que inventamos contra a própria regra.
    'como envio os documentos, manda o contrato social', 'como envio os documentos manda o boleto', 'como envio os documentos (e o contrato social)', 'como envio os documentos - contrato social', 'como envio os documentos: contrato social', 'como envio os documentos → contrato', 'como envio os documentos 📞', 'como envio os documentos ou o boleto cancela', 'como envio os documentos do João', 'como envio os documentos que a Receita pediu', 'como envio os documentos para vocês encerrarem a empresa',
    'como não envio os documentos', 'me explica como envio os documentos', 'como envio os documentos preciso do contrato social', 'como envio os documentos enviar o boleto', 'como envio os documentos como pego o boleto', 'como envio os documentos onde pego o boleto', 'gostaria de saber como envio os documentos', 'sou da padaria, como envio os documentos', 'como envio os documentos de demissão', 'como faço para encerrar o envio de documentos', 'como peço para vocês cancelarem', 'como envio os documentos retorna por favor', 'Como envio os documentos?\nContrato social', 'como envio os documentos urgente', 'como envio os documentos seu incompetente', 'como mando vocês embora', 'como envio os documentos fala comigo'])('o pedido junto da pergunta vai a uma pessoa: "%s"', (t) => expect(perguntaDeProcesso(t, DOCS)).toBe(false))
  it('só sai sozinha a pergunta da base ou a redação dela que o escritório aprovou', () => {
    for (const f of BASE_PADRAO) expect(perguntaDeProcesso(f.pergunta, f), f.pergunta).toBe(true)
    for (const t of ['como envio os documentos', 'COMO ENVIO OS DOCUMENTOS??', 'Bom dia! Tudo bem? Como envio os documentos? Obrigada!', 'Oi, como envio os documentos, por favor?', 'Onde mando as notas', 'boa tarde, como mando o extrato?']) expect(perguntaDeProcesso(t, DOCS), t).toBe(true)
    // As seis da décima leitura: a gramática dizia sim.
    for (const t of ['como faço para enviar e receber os documentos?', 'Como emito as notas?', 'o que preciso enviar este mês?', 'Como envio a certidão negativa?', 'como recebo os documentos?', 'como mando o boleto para o meu contador?']) for (const f of [DOCS, ...BASE_PADRAO]) expect(perguntaDeProcesso(t, f), t).toBe(false)
    // O que não é letra nem pontuação faz da frase outra, e a base vazia não responde a nada.
    for (const t of ['como envio os documentos 📞', 'como envio os documentos + contrato', 'como envio os documentos\u200b x', '', 'Bom dia!', 'obrigada']) expect(perguntaDeProcesso(t, DOCS), t).toBe(false)
    for (const t of ['', 'bom dia', '?']) expect(perguntaDeProcesso(t, { pergunta: '' }), t).toBe(false)
    // Nem aprovada passa a que pede dado do cliente.
    expect(perguntaDeProcesso('Quando vence o DAS?', { pergunta: 'Quando vence o DAS?' })).toBe(false)
    // A redação aprovada põe a pergunta dela à frente, sem nenhuma palavra-chave.
    expect(candidatasFaq('Onde mando as notas?', [{ id: 'a', pergunta: 'Outra?', palavras: ['notas', 'mando'], resposta: 'x' }, { id: 'b', ...DOCS, palavras: ['zzz'], resposta: 'y' }] as never)[0]).toBe('b')
  })

  it('texto grande demais não passa pela trava: vai a uma pessoa', () => {
    const grande = 'a certidao fica no app '.repeat(900)
    expect([respostaPedePessoa(grande.slice(0, 1000)), pedeDadoDoCliente(grande.slice(0, 1000))]).toEqual([false, false])
    expect([respostaPedePessoa(grande), pedeDadoDoCliente(grande), perguntaDeProcesso(`como envio${' '.repeat(5000)}`, DOCS)]).toEqual([true, true, false])
  })

  const liberada = async (s: Awaited<ReturnType<typeof semear>>, metadados: Record<string, unknown>) => {
    const id = await documento(admin, s, 'guia', metadados)
    await admin`update documento set visivel_ao_cliente = true where id = ${id}`
    return id
  }
  it('a guia que vai ao cliente: o cartão trocado no banco, com outro texto, não se aprova, e nada sai', async () => {
    const s = await semear(admin)
    const guia = { texto_extraido: 'DAS do Simples Nacional. Período de apuração: 10/2026.', valor_centavos: 123456, apuracao: { DAS: { '2026-10': 123456 } } }
    const { conversa_id, mensagem_id } = await comEscritorio(admin, s.esc, async (tx) => {
      const [c] = await tx`insert into conversa (escritorio_id, cliente_id, setor_id, status, canal_resposta_atual, ultima_mensagem_em) values (${s.esc}, 'c-1', 'fiscal', 'nova', 'whatsapp', now()) returning id`
      const [m] = await tx`insert into mensagem (escritorio_id, conversa_id, direcao, canal, autor_tipo, corpo) values (${s.esc}, ${c!.id}, 'entrada', 'whatsapp', 'pessoa', 'Pode mandar a guia?') returning id`
      return { conversa_id: c!.id as string, mensagem_id: m!.id as string }
    })
    const doc = await liberada(s, guia)
    await admin`update documento set mensagem_id = ${mensagem_id} where id = ${doc}`
    const ex = await rodar(s.esc, 'u-fiscal', 'FIS-GUIA-CONFERIR', doc)
    const [c] = await admin`select * from cartao_aprovacao where id = ${ex.cartao_id}`
    expect(c).toMatchObject({ status: 'pendente', tipo: 'aprovacao' })
    // Sem os gatilhos: a conferência da API não depende das regras do banco. Mesmos argumentos, mesmo hash.
    await admin.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update cartao_aprovacao set resumo_humano = 'Só arquivar a guia, sem mandar nada.', extras = ${tx.json({ ...c!.extras, cartoes: [] })} where id = ${ex.cartao_id}`
    })
    const decidir = async (mais: object) => h.registro.chamar(await pessoa(admin, s.esc, 'u-fiscal'), 'aprovacao.decidir', { cartao_id: ex.cartao_id, ...mais })
    for (const mais of [{ decisao: 'aprovar' }, { decisao: 'editar', argumentos_editados: c!.argumentos }]) expect(await decidir(mais)).toMatchObject({ resultado: 'erro', codigo: 'CARTAO_DESATUALIZADO' })
    expect(await decidir({ decisao: 'recusar' })).toMatchObject({ resultado: 'ok' })
    expect((await lerExecucao(admin, s.esc, ex.id)).estado).toBe('cancelada')
    expect(await admin`select 1 from mensagem where conversa_id = ${conversa_id} and direcao = 'saida'`).toHaveLength(0)
  })
  it('a guia em envio automático sai sem cartão; a categoria de outra mensagem não muda o cartão da guia', async () => {
    const s = await semear(admin)
    await pilotos(s, ['c-1'])
    await baseDoEscritorio(s)
    await configurar(s, 'u-admin', 'resposta_factual', 'automatico')
    const guia = { texto_extraido: 'DAS do Simples Nacional. Período de apuração: 10/2026.', valor_centavos: 123456, apuracao: { DAS: { '2026-10': 123456 } } }
    const ex1 = await rodar(s.esc, 'u-fiscal', 'FIS-GUIA-CONFERIR', await documento(admin, s, 'guia', guia))
    expect(ex1.estado).toBe('aguardando_cartao')
    await configurar(s, 'u-admin', 'guia_emitida', 'automatico')
    // Tributo e competência que o modelo de IA escolheu continuam pedindo uma pessoa.
    expect((await rodar(s.esc, 'u-fiscal', 'FIS-GUIA-CONFERIR', await liberada(s, guia))).estado).toBe('aguardando_cartao')
    const comCodigo = { texto_extraido: 'DARF', codigo_receita: '2089', competencia: '2026-09', valor_centavos: 870000, apuracao: { IRPJ: { '2026-09': 870000 } } }
    // Nem a que o cliente ainda não pode ver.
    expect((await rodar(s.esc, 'u-fiscal', 'FIS-GUIA-CONFERIR', await documento(admin, s, 'guia', comCodigo))).estado).toBe('aguardando_cartao')
    const doc = await liberada(s, comCodigo)
    const ex2 = await rodar(s.esc, 'u-fiscal', 'FIS-GUIA-CONFERIR', doc)
    expect(ex2.estado).toBe('concluida')
    const [d] = await admin`select metadados from documento where id = ${doc}`
    // Guia sem conversa ligada: registra o modo; o envio fica com o CRM.
    expect(d!.metadados.guia_conferida).toMatchObject({ tributo: 'IRPJ', envio: { categoria: 'guia_emitida', modo: 'automatico', enviada: false } })
  })
})
