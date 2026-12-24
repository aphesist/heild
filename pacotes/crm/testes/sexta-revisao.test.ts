import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comEscritorio } from '@heild/processos'
import { CATEGORIAS_DE_ENVIO, dadosDaGuia, textoTemNumeroOuData, VARIAVEIS_DO_SISTEMA, type CategoriaEnvio } from '@heild/integrantes'
import { mudarSituacao, lerCanal } from '../src/canal.ts'
import { saidaDosIntegrantes } from '../src/saida-integrantes.ts'
import { baixarMidia } from '../src/tempos.ts'
import { adulterar, arquivo, chamar, comoIntegrante, contatoDoCliente, conversasDe, decidir, drenar, entregasDe, escreve, guiaLiberada, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

/** O que a terceira leitura do delta apontou: cada teste cai se a correção for retirada. */
const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

async function cenario() {
  const s = await semear(sql)
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', 'Mercado Exemplo Ltda', 'ativo', '2024-01-01', 'simples')`
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual' })) }
}
type C = Awaited<ReturnType<typeof cenario>>
async function conversa(c: C, clientes = ['c-1']) {
  const de = novoContato()
  const k = await contatoDoCliente(sql, c.esc, de, clientes)
  await escreve(m, c.sessao, { de, texto: 'oi' })
  return { de, cv: (await conversasDe(sql, c.esc)).at(-1), ...k }
}
const ver = async (c: C, id: string) => (await conversasDe(sql, c.esc)).find((x) => x.id === id)
const ligar = (c: C, cv: { id: string }, cliente_id: string) => ok(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id })
const enviadas = (chat: string) => m.sim.waha.filter((x) => x.chat === chat)
const textos = (chat: string) => enviadas(chat).map((x) => x.texto.split('\n').at(-1))
const configurar = (c: C, envio: Record<string, string>) => sql`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${sql.json({ envio_ao_cliente: envio, envio_pilotos: ['c-1', 'c-2'] })} where id = ${c.esc}`
const modelo = async (c: C, o: Record<string, unknown> = {}) => String((await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: `Modelo ${Math.random()}`, textos: ['Sua guia está pronta.'], ...o })).modelo_id)
const tarefa = async (c: C, o: Record<string, unknown> = {}) => String((await sql`insert into tarefa ${sql({ escritorio_id: c.esc, cliente_id: 'c-1', setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Apuração do Simples', origem: 'obrigacao', quem_conclui: 'pessoa', status: 'em_andamento', status_desde: new Date(), prioridade: 'normal', competencia: '2026-11', prazo_legal: '2026-12-21', ...o } as never)} returning id`)[0]!.id)
const enviar = async (c: C, e: Record<string, unknown>) => (await m.registro.chamar(await comoIntegrante(m, c.esc), 'mensagem.enviar_modelo', e)) as any
const erros = async (c: C) => (await entregasDe(sql, c.esc)).map((x) => x.erro_codigo)
/** A categoria em automático, com um modelo que já existia. */
async function pronto(o: Record<string, unknown>) {
  const c = await cenario()
  const v = await conversa(c)
  const mod = await modelo(c, o)
  await configurar(c, { [String(o.categoria)]: 'automatico' })
  return { c, ...v, mod }
}
const GUIA = { categoria: 'guia_emitida', textos: ['A guia {documento} está no app.'] }

let serie = 0
/** Um arquivo que chega pelo número, já baixado. */
async function manda(c: C, de: string, o: { responde_a?: string; baixar?: boolean; mime?: string; ext?: string } = {}) {
  const nome = `sexta${++serie}.${o.ext ?? 'pdf'}`
  const ref = `http://wa-gateway:3000/api/files/${nome}`
  m.sim.arquivos.set(nome, Buffer.from(`%PDF-1.4 sexta ${serie}`))
  const id = `3ASEXTA${String(serie).padStart(11, '0')}`
  await escreve(m, c.sessao, { de, id, responde_a: o.responde_a, midia: { url: ref, mimetype: o.mime ?? 'application/pdf', filename: nome } })
  const [msg] = await sql`select id, conversa_id, extras from mensagem where escritorio_id = ${c.esc} and id_externo = ${id}`
  const baixar = () => baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: msg!.id, indice: 0, ref }, false)
  if (o.baixar !== false) await baixar()
  const doc = async () => (await sql`select id, cliente_id from documento where mensagem_id = ${msg!.id}`)[0] as unknown as { id: string; cliente_id: string | null }
  return { id: String(msg!.id), conversa_id: String(msg!.conversa_id), extras: msg!.extras, doc, baixar }
}

describe('1. no automático, o anexo é só o documento do registro', () => {
  it('outro arquivo do mesmo cliente pede cartão; o do registro vai', async () => {
    const { c, cv, de, mod } = await pronto(GUIA)
    const guia = await guiaLiberada(m, sql, c)
    const folha = await arquivo(m, sql, c)
    const pedir = async (...documento_ids: string[]) => (await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: guia, documento_ids })).resultado
    expect(await pedir(folha)).toBe('aguardando_aprovacao')
    expect(await pedir(guia, folha)).toBe('aguardando_aprovacao')
    // Ainda que o cliente já a veja: a mensagem fala da guia, não dela.
    await sql`update documento set visivel_ao_cliente = true where id = ${folha}`
    expect(await pedir(folha)).toBe('aguardando_aprovacao')
    expect(await pedir(guia)).toBe('ok')
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
  })
  it('o que o cliente mandou e ainda não vê não volta em anexo', async () => {
    const { c, cv, de, mod } = await pronto({ categoria: 'resposta_documento', textos: ['Recebemos {documento}.'] })
    const doc = await (await manda(c, de)).doc()
    const e = { conversa_id: cv.id, modelo_id: mod, registro_id: doc.id }
    expect((await enviar(c, { ...e, documento_ids: [doc.id] })).resultado).toBe('aguardando_aprovacao')
    expect(await enviar(c, e)).toMatchObject({ resultado: 'ok' })
  })
  it('na saída, o anexo é conferido de novo', async () => {
    const { c, cv, de, mod } = await pronto({ categoria: 'resposta_documento', textos: ['Recebemos {documento}.'] })
    const doc = await (await manda(c, de)).doc()
    await sql`update documento set visivel_ao_cliente = true where id = ${doc.id}`
    expect(await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: doc.id, documento_ids: [doc.id] })).toMatchObject({ resultado: 'ok' })
    await sql`update documento set visivel_ao_cliente = false where id = ${doc.id}`
    await drenar(m, c.esc, c.id)
    expect(await erros(c)).toEqual(['ANEXO_PEDE_PESSOA'])
    expect(enviadas(de)).toHaveLength(0)
  })
})

describe('2. religar a conversa alcança a fila da conversa de origem', () => {
  it.each([['certo', false], ['por confirmar', true]] as const)('cliente anterior %s: o que foi escrito antes da transferência não sai ao contato do outro cliente', async (_, inferido) => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-2'])
    await sql`update conversa set cliente_inferido = ${inferido} where id = ${cv.id}`
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'O imposto do Mercado é R$ 4.820' })
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    const nova = (await conversasDe(sql, c.esc)).find((x) => x.conversa_anterior_id === cv.id)
    await ligar(c, nova, 'c-1')
    expect(await ver(c, cv.id)).toMatchObject({ cliente_id: 'c-1' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(0)
    expect((await erros(c))[0]).toBe('CLIENTE_MUDOU')
    // A de origem é só leitura: ligá-la deixaria a que continua dela com o cliente errado.
    expect(await chamar(m, c.esc, 'u-admin', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-2' })).toMatchObject({ codigo: 'CONVERSA_RESOLVIDA' })
  })
  it('também quando é o CNPJ escrito pelo contato que liga a conversa', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    await sql`update conversa set cliente_id = 'c-1', cliente_inferido = true where id = ${cv.id}`
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'O imposto é R$ 4.820' })
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    await escreve(m, c.sessao, { de, texto: 'é da empresa 11222333000181' })
    const nova = (await conversasDe(sql, c.esc)).find((x) => x.conversa_anterior_id === cv.id)
    expect(nova).toMatchObject({ cliente_id: 'c-2', cliente_inferido: false })
    await drenar(m, c.esc, c.id)
    expect((await erros(c))[0]).toBe('CLIENTE_MUDOU')
  })
  it('o arquivo que ainda descia na conversa de origem não fica com o cliente anterior', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const x = await manda(c, de, { baixar: false })
    await ok(m, c.esc, 'u-gestora', 'conversa.transferir', { conversa_ids: [cv.id], setor: 'fiscal' })
    const nova = (await conversasDe(sql, c.esc)).find((y) => y.conversa_anterior_id === cv.id)
    let ligando!: Promise<unknown>
    // O mesmo que `baixarMidia` faz: trava a conversa de origem, lê o cliente e grava o arquivo.
    await sql.begin(async (t) => {
      await t`select 1 from conversa where id = ${cv.id} for update`
      ligando = ligar(c, nova, 'c-2')
      await new Promise((r) => setTimeout(r, 400))
      await t`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, hash_sha256, origem, backend_id, mensagem_id) values (${c.esc}, ${`descia-${x.id}`}, 'c-1', 'outro', 'a.pdf', 'application/pdf', ${'a'.repeat(64)}, 'whatsapp', 'plataforma', ${x.id})`
    })
    expect(await ligando).toMatchObject({ documentos_a_confirmar: [`descia-${x.id}`] })
    expect((await x.doc()).cliente_id).toBeNull()
  })
  it('a resposta diz que a pessoa segue como contato do cliente anterior', async () => {
    const c = await cenario()
    const { cv, pessoa_id } = await conversa(c)
    expect(await ligar(c, cv, 'c-2')).toMatchObject({ segue_contato_do_anterior: 'c-1' })
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${pessoa_id} and cliente_id = 'c-2'`
    expect(await ligar(c, cv, 'c-1')).toMatchObject({ segue_contato_do_anterior: null })
  })
})

describe('3. a regra do dado vale para os avisos', () => {
  const COM_DADO = (Object.keys(CATEGORIAS_DE_ENVIO) as CategoriaEnvio[]).filter((x) => x !== 'resposta_factual' && x !== 'cobranca_honorarios')
  // A cobrança de honorários é da régua do Financeiro: aqui nenhum registro serve a ela, e ela nunca sai sozinha.
  it('cobranca_honorarios: com registro, recusa; sem ele, pede cartão, mesmo com a categoria no automático', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const modelo_id = await modelo(c, { categoria: 'cobranca_honorarios', textos: ['Temos uma novidade sua.'] })
    await configurar(c, { cobranca_honorarios: 'automatico' })
    expect((await enviar(c, { conversa_id: cv.id, modelo_id })).resultado).toBe('aguardando_aprovacao')
    const registro_id = await tarefa(c, { atividade_id: 'DP-006', status: 'aguardando_cliente' })
    expect(await enviar(c, { conversa_id: cv.id, modelo_id, registro_id })).toMatchObject({ resultado: 'erro', mensagem: expect.stringContaining('não usa registro') })
  })
  it.each(COM_DADO)('%s: sem registro, ou com variável livre, pede cartão; texto com número ou data nem se salva', async (categoria) => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const seco = await modelo(c, { categoria, textos: ['Temos uma novidade sua.'] })
    const livre = await modelo(c, { categoria, textos: ['Aviso: {texto}'] })
    const comData = await modelo(c, { categoria, textos: ['A sua guia vence dia 20.'] })
    const doDocumento = VARIAVEIS_DO_SISTEMA[categoria].registro === 'documento'
    const concluida = ['tarefa_concluida', 'admissao_feita'].includes(categoria)
    const recebido = categoria === 'resposta_documento'
    const registro_id = doDocumento ? await guiaLiberada(m, sql, c) : await tarefa(c, { atividade_id: 'DP-006', status: concluida ? 'concluida' : 'aguardando_cliente', concluida_em: concluida ? new Date() : null })
    if (recebido) await sql`update documento set origem = 'upload_cliente_app' where id = ${registro_id}`
    const ligarModo = () => chamar(m, c.esc, 'u-admin', 'envio_cliente.configurar', { categoria, modo: 'automatico' })
    await configurar(c, {})
    expect(await ligarModo()).toMatchObject({ resultado: 'erro', mensagem: expect.stringContaining('não pode sair sozinho') })
    // Mesmo que a categoria já estivesse ligada.
    await configurar(c, { [categoria]: 'automatico' })
    const pedir = async (modelo_id: string, e: Record<string, unknown> = {}) => (await enviar(c, { conversa_id: cv.id, modelo_id, ...e })).resultado
    expect(await pedir(seco)).toBe('aguardando_aprovacao')
    expect(await pedir(livre, { registro_id, variaveis: { texto: 'pague R$ 4.820 hoje' } })).toBe('aguardando_aprovacao')
    expect(await pedir(comData, { registro_id })).toBe('aguardando_aprovacao')
    expect(await pedir(seco, { registro_id })).toBe('ok')
    const salvar = (texto: string) => chamar(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Outro', textos: [texto], categoria })
    expect(await salvar('Aviso: {texto}')).toMatchObject({ codigo: 'MODELO_COM_VARIAVEL_LIVRE' })
    expect(await salvar('A sua guia vence dia 20.')).toMatchObject({ codigo: 'MODELO_COM_NUMERO' })
    expect(await salvar('Bom dia! Temos uma novidade sua, {cliente}.')).toMatchObject({ resultado: 'ok' })
    for (const id of [livre, comData]) await sql`update modelo_mensagem set arquivado_em = now() where id = ${id}`
    expect(await ligarModo()).toMatchObject({ resultado: 'ok' })
  })
  it('número, data e dinheiro no texto fixo; a variável e o "bom dia" não contam', () => {
    for (const t of ['Vence dia 20.', 'Vence amanhã.', 'São vinte reais.', 'Fica para março.', 'Pague até sexta.', 'Vence no mês que vem.', 'Custa R$ {valor}.', 'Vence no ５.']) expect(textoTemNumeroOuData(t), t).toBe(true)
    for (const t of ['Bom dia! A guia {documento} vence em {vencimento}.', 'A segunda via está no app.', 'Recebemos o arquivo, obrigado.', 'O serviço {servico} foi concluído.']) expect(textoTemNumeroOuData(t), t).toBe(false)
  })
  it('a quem não é contato cadastrado, nem com o registro', async () => {
    const { c, cv, mod } = await pronto(GUIA)
    const registro_id = await guiaLiberada(m, sql, c)
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${cv.pessoa_id}`
    expect((await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id })).resultado).toBe('aguardando_aprovacao')
  })

  const DARF = { codigo_receita: '2089', competencia: '2026-09', valor_centavos: 870000, apuracao: { IRPJ: { '2026-09': 870000 } } }
  const fala = (c: C, conversa_id: string, id: string | null, o: { corpo?: string; modo?: string; valores?: Record<string, string> } = {}) => {
    const valores = o.valores ?? (dadosDaGuia(DARF) as Record<string, string>)
    return comEscritorio(m.sql, c.esc, (tx) => saidaDosIntegrantes(m.d)(tx, {
      escritorio_id: c.esc, conversa_id, quem: { tipo: 'integrante', nome: 'Fiscal' }, autor: { tipo: 'integrante', id: null }, cliente_id: 'c-1', aviso: true,
      corpo: o.corpo ?? `Sua guia de ${valores.tributo} da competência ${valores.competencia} está pronta: ${valores.valor}.`,
      extras: { tipo: 'mensagem_padronizada', categoria: 'guia_emitida', modo: o.modo ?? 'automatico', ...(id ? { registro: { tipo: 'documento', id, fonte: 'guia', valores } } : {}) },
    }))
  }
  it('o aviso do Fiscal: só com os dados da guia, conferidos na porta e de novo na saída', async () => {
    const c = await cenario()
    const { cv, de, pessoa_id } = await conversa(c)
    await configurar(c, { guia_emitida: 'automatico' })
    const guia = await guiaLiberada(m, sql, c, DARF)
    expect(await fala(c, cv.id, null)).toMatchObject({ enviada: false })
    expect(await fala(c, cv.id, guia, { corpo: 'Sua guia está pronta: R$ 1,00.' })).toMatchObject({ enviada: false })
    expect(await fala(c, cv.id, guia, { valores: { tributo: 'CSLL', competencia: '09/2026', valor: 'R$ 8.700,00' } })).toMatchObject({ enviada: false })
    const semCodigo = await guiaLiberada(m, sql, c, { ...DARF, codigo_receita: undefined })
    expect(await fala(c, cv.id, semCodigo)).toMatchObject({ enviada: false })
    // É mais nova e do mesmo tributo e mês: enquanto valer, a primeira não sai.
    await sql`update documento set arquivado_em = now() where id = ${semCodigo}`
    expect(await entregasDe(sql, c.esc)).toHaveLength(0)
    // Aprovado por uma pessoa, também: o valor é lido de novo.
    expect(await fala(c, cv.id, null, { modo: 'cartao' })).toMatchObject({ enviada: false })
    expect(await fala(c, cv.id, guia, { modo: 'cartao', valores: { tributo: 'IRPJ', competencia: '09/2026', valor: 'R$ 1,00' } })).toMatchObject({ enviada: false })
    expect(await fala(c, cv.id, guia, { modo: 'cartao' })).toMatchObject({ enviada: true })
    expect(await fala(c, cv.id, guia)).toMatchObject({ enviada: true })
    await drenar(m, c.esc, c.id)
    // A que só diz que veio de um cartão, sem a decisão assinada, não sai.
    expect(enviadas(de)).toHaveLength(1)
    // Refeita a apuração com a mensagem na fila, o valor antigo não sai.
    expect(await fala(c, cv.id, guia)).toMatchObject({ enviada: true })
    await sql`update documento set metadados = metadados || ${sql.json({ valor_centavos: 910000, apuracao: { IRPJ: { '2026-09': 910000 } } })} where id = ${guia}`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(1)
    expect((await erros(c)).filter(Boolean)).toEqual(['CARTAO_SEM_SELO', 'DADO_MUDOU'])
    await sql`update contato_cliente set arquivado_em = now() where pessoa_id = ${pessoa_id}`
    await sql`update documento set metadados = ${sql.json(DARF)} where id = ${guia}`
    expect(await fala(c, cv.id, guia)).toMatchObject({ enviada: false, motivo: expect.stringContaining('não está cadastrada') })
  })
  it('os dados da guia: sem código de receita, ou com valor que não é o da apuração, nada', () => {
    expect(dadosDaGuia(DARF)).toMatchObject({ tributo: 'IRPJ', competencia: '09/2026', valor: expect.stringContaining('8.700,00') })
    for (const m2 of [{ ...DARF, codigo_receita: undefined }, { ...DARF, codigo_receita: '9999' }, { ...DARF, competencia: undefined }, { ...DARF, valor_centavos: 1 }, { ...DARF, apuracao: undefined }, null]) expect(dadosDaGuia(m2)).toBeNull()
  })
})

describe('4. o prazo do limite, com adiamento e queda', () => {
  const recusar = async (c: C, espera_s = 60) => { m.sim.falhar(/POST \/api\/sendText/, { status: 429, corpo: { message: 'Too Many Requests' }, cabecalhos: { 'retry-after': String(espera_s) } }); await drenar(m, c.esc, c.id) }
  const situacao = (c: C, s: 'caido' | 'conectado') => comEscritorio(m.sql, c.esc, async (tx) => mudarSituacao(m.d, tx, await lerCanal(tx, c.id, true), s, null))
  const passar = (c: C, h: number) => sql`update entrega_mensagem set sair_em = sair_em - make_interval(hours => ${h}), limite_desde = limite_desde - make_interval(hours => ${h}) where escritorio_id = ${c.esc}`

  it('adiada para segunda, e o número cai no sábado: a primeira recusa da segunda não é a última', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    await ok(m, c.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: await modelo(c), quando: new Date(Date.now() + 60_000).toISOString() })
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await recusar(c)
    // Sexta: adiada por 62 horas.
    await sql`update canal set restrito_ate = now() + interval '62 hours' where id = ${c.id}`
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    // Sábado: cinco minutos fora do ar.
    await passar(c, 20)
    await situacao(c, 'caido')
    await sql`update canal set situacao_desde = now() - interval '5 minutes' where id = ${c.id}`
    await situacao(c, 'conectado')
    // Segunda.
    await sql`update canal set restrito_ate = null where id = ${c.id}`
    await passar(c, 42)
    await recusar(c)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', erro_codigo: 'LIMITE_EXTERNO', esperas_do_limite: 2 })
  })
  it('quem escreveu é avisado uma vez, mesmo que o número caia e volte durante a espera', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const avisos = async () => (await sql`select 1 from notificacao where escritorio_id = ${c.esc} and titulo = 'Mensagem ainda não saiu'`).length
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'um' })
    await recusar(c, 3 * 3600)
    expect(await avisos()).toBe(1)
    await passar(c, 3)
    await situacao(c, 'caido')
    await sql`update canal set situacao_desde = now() - interval '3 hours' where id = ${c.id}`
    await situacao(c, 'conectado')
    await recusar(c, 3 * 3600)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', esperas_do_limite: 2 })
    expect(await avisos()).toBe(1)
    // Nem na terceira recusa: vale o primeiro aviso, e não o último.
    await passar(c, 3)
    await recusar(c, 3 * 3600)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila', esperas_do_limite: 3 })
    expect(await avisos()).toBe(1)
  })
})

describe('5 e 6. de qual cliente é o arquivo', () => {
  it('o mesmo telefone em dois cadastros fala por dois clientes', async () => {
    const c = await cenario()
    const { de } = await conversa(c)
    await contatoDoCliente(sql, c.esc, de, ['c-2'], 'Marina do Mercado')
    const x = await manda(c, de)
    expect(x.extras).toMatchObject({ conversa_em_duvida: true })
    expect((await x.doc()).cliente_id).toBeNull()
  })
  it('conversa nova no WhatsApp de quem fala por dois clientes: o arquivo nasce sem dono', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de, ['c-1', 'c-2'])
    const x = await manda(c, de)
    expect(x.extras).toMatchObject({ conversa_em_duvida: true })
    expect((await x.doc()).cliente_id).toBeNull()
  })
  it('citar a mensagem de antes de a conversa ser religada não diz de quem é o arquivo', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    await ligar(c, cv, 'c-1')
    const diz = async (texto: string) => {
      await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto })
      await drenar(m, c.esc, c.id)
      return (await mensagensDe(sql, c.esc, cv.id)).find((x) => String(x.corpo).includes(texto)).id_externo
    }
    const antes = await diz('Mande o extrato da Padaria')
    await ligar(c, cv, 'c-2')
    const depois = await diz('Mande o extrato do Mercado')
    expect((await (await manda(c, de, { responde_a: antes })).doc()).cliente_id).toBeNull()
    expect(await (await manda(c, de, { responde_a: depois })).doc()).toMatchObject({ cliente_id: 'c-2' })
  })
  it('o áudio não conta como documento por confirmar', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    await ligar(c, cv, 'c-1')
    await manda(c, de, { mime: 'audio/ogg', ext: 'ogg' })
    const contar = async () => (await ok(m, c.esc, 'u-gestora', 'conversa.obter', { conversa_id: cv.id })).documentos_a_confirmar
    expect(await contar()).toBe(0)
    await manda(c, de)
    expect(await contar()).toBe(1)
  })
})

describe('7 e 8. quem escreveu o registro, e o título da tarefa', () => {
  const FEITO = { categoria: 'tarefa_concluida', textos: ['O serviço que você pediu: {situacao}.'] }
  const feita = { status: 'concluida', concluida_em: new Date(), concluida_por_tipo: 'usuario' }
  it('a competência escolhida pelo modelo de IA pede cartão; a da regra ou da pessoa, não', async () => {
    const { c, cv, de, mod } = await pronto({ categoria: 'resposta_documento', textos: ['Recebemos {documento} de {competencia}.'] })
    const doc = await (await manda(c, de)).doc()
    const com = async (origem: string, modelo_id = mod) => {
      await sql`update documento set competencia = '2026-11', metadados = ${sql.json({ competencia_origem: origem })} where id = ${doc.id}`
      return (await enviar(c, { conversa_id: cv.id, modelo_id, registro_id: doc.id })).resultado
    }
    expect([await com('modelo'), await com('regra'), await com('pessoa')]).toEqual(['aguardando_aprovacao', 'ok', 'ok'])
    // Sem dizer a competência, a escolha não aparece.
    expect(await com('modelo', await modelo(c, { categoria: 'resposta_documento', textos: ['Recebemos {documento}.'] }))).toBe('ok')
  })
  it('a tarefa concluída pelo integrante pede cartão, e a que não veio de obrigação, trilha ou core também', async () => {
    const { c, cv, mod } = await pronto(FEITO)
    const com = async (o: Record<string, unknown>) => (await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { ...feita, ...o }) })).resultado
    expect(await com({})).toBe('ok')
    expect(await com({ concluida_por_tipo: 'integrante' })).toBe('aguardando_aprovacao')
    for (const origem of ['pessoa', 'integrante', 'conversa', 'pedido_cliente']) expect(await com({ origem, titulo: 'Refazer DAS que erramos' }), origem).toBe('aguardando_aprovacao')
    for (const origem of ['trilha', 'core']) expect(await com({ origem }), origem).toBe('ok')
  })
  it('"admissão feita" é só da tarefa que transmite; guia emitida, só de guia, e na versão que vale', async () => {
    const { c, cv, mod } = await pronto({ categoria: 'admissao_feita', textos: ['A admissão foi concluída.'] })
    const com = async (o: Record<string, unknown>) => enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: await tarefa(c, { ...feita, ...o }) })
    expect(await com({ atividade_id: 'DP-001' })).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    expect(await com({ atividade_id: 'DP-006' })).toMatchObject({ resultado: 'ok' })

    const g = await pronto(GUIA)
    const pedir = (registro_id: string) => enviar(g.c, { conversa_id: g.cv.id, modelo_id: g.mod, registro_id })
    const contrato = await guiaLiberada(m, sql, g.c)
    await sql`update documento set tipo = 'contrato' where id = ${contrato}`
    expect(await pedir(contrato)).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    const [velha, nova] = [await guiaLiberada(m, sql, g.c), await guiaLiberada(m, sql, g.c)]
    await sql`update documento set versao = 2, versao_de = ${velha} where id = ${nova}`
    expect(await pedir(velha)).toMatchObject({ codigo: 'REGISTRO_INVALIDO' })
    expect(await pedir(nova)).toMatchObject({ resultado: 'ok' })
  })
})

describe('9 e 10. o cartão do modelo', () => {
  it('sai o texto que o cartão mostrou, seja qual for a redação do dia', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c)
    const textosDoModelo = ['Um: {recado}.', 'Dois: {recado}.', 'Três: {recado}.', 'Quatro: {recado}.', 'Cinco: {recado}.']
    const mod = await modelo(c, { textos: textosDoModelo })
    // Em cinco dias seguidos a redação do dia muda ao menos uma vez.
    const mostrados: string[] = []
    for (let dia = 0; dia < 5; dia++) {
      m.relogio.agora = new Date(Date.now() - dia * 86_400_000)
      const k = await enviar(c, { conversa_id: cv.id, modelo_id: mod, variaveis: { recado: `aviso ${dia}` } }).finally(() => { m.relogio.agora = null })
      const [cartao] = await sql`select argumentos from cartao_aprovacao where id = ${k.cartao_id}`
      const texto = String(cartao!.argumentos.para.texto.texto)
      expect(k.resumo_humano).toContain(texto)
      mostrados.push(texto)
      // Quem aprova pode trocar a variável: a redação continua a que ele leu.
      const r = (await decidir(m, c.esc, 'u-gestora', { cartao_id: k.cartao_id, decisao: dia === 4 ? 'editar' : 'aprovar', ...(dia === 4 ? { argumentos_editados: { variaveis: { recado: 'trocado' } } } : {}) })) as any
      expect(r.dados.resultado.texto).toBe(dia === 4 ? texto.replace('aviso 4', 'trocado') : texto)
    }
    expect(new Set(mostrados.map((x) => x.split(':')[0])).size).toBeGreaterThan(1)
    await drenar(m, c.esc, c.id)
    expect(textos(de).slice(0, 4)).toEqual(mostrados.slice(0, 4))
  })
  it('o texto está dentro da assinatura, e o modelo que mudou pede outro cartão', async () => {
    const c = await cenario()
    const { cv } = await conversa(c)
    const mod = await modelo(c)
    const um = await enviar(c, { conversa_id: cv.id, modelo_id: mod })
    await adulterar(sql, um.cartao_id, ['para', 'texto', 'redacao'], 'Pague hoje')
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: um.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'CARTAO_ALTERADO' })
    const dois = await enviar(c, { conversa_id: cv.id, modelo_id: mod })
    await ok(m, c.esc, 'u-gestora', 'modelo_mensagem.salvar', { modelo_id: mod, setor: 'gestao_atendimento', nome: 'Trocado', textos: ['Outra coisa.'] })
    await expect(decidir(m, c.esc, 'u-gestora', { cartao_id: dois.cartao_id, decisao: 'aprovar' })).rejects.toMatchObject({ codigo: 'MODELO_MUDOU' })
  })
  it('aprovada com dois anexos, saem os dois; se o dado muda com ela agendada, não sai nenhum', async () => {
    const { c, cv, de, mod } = await pronto(GUIA)
    const [guia, folha] = [await guiaLiberada(m, sql, c), await arquivo(m, sql, c)]
    const pedir = async (e: Record<string, unknown> = {}) => {
      const k = await enviar(c, { conversa_id: cv.id, modelo_id: mod, registro_id: guia, documento_ids: [guia, folha], ...e })
      return decidir(m, c.esc, 'u-gestora', { cartao_id: k.cartao_id, decisao: 'aprovar' })
    }
    expect(await pedir()).toMatchObject({ resultado: 'ok' })
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(2)
    expect(await pedir({ quando: new Date(Date.now() + 3 * 3_600_000).toISOString() })).toMatchObject({ resultado: 'ok' })
    await sql`update documento set nome_arquivo = 'outra.pdf' where id = ${guia}`
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc} and estado = 'na_fila'`
    await drenar(m, c.esc, c.id)
    expect(enviadas(de)).toHaveLength(2)
    expect((await erros(c)).filter(Boolean)).toEqual(['DADO_MUDOU', 'DADO_MUDOU'])
  })
})

describe('11. o integrante e a conversa certa', () => {
  it('não troca o cliente de uma conversa certa', async () => {
    const c = await cenario()
    const { cv, de } = await conversa(c, ['c-1', 'c-2'])
    const i = await comoIntegrante(m, c.esc)
    const pelo = (cliente_id: string) => m.registro.chamar(i, 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id })
    await ok(m, c.esc, 'u-gestora', 'conversa.ligar_cliente', { conversa_id: cv.id, cliente_id: 'c-1' })
    const doc = await arquivo(m, sql, c)
    await sql`update documento set mensagem_id = ${(await mensagensDe(sql, c.esc, cv.id))[0].id} where id = ${doc}`
    expect(await pelo('c-2')).toMatchObject({ resultado: 'negado' })
    expect(await ver(c, cv.id)).toMatchObject({ cliente_id: 'c-1', cliente_inferido: false })
    expect((await sql`select cliente_id from documento where id = ${doc}`)[0]!.cliente_id).toBe('c-1')
    expect(await pelo('c-1')).toMatchObject({ resultado: 'ok' })
    expect(de).toBeTruthy()
  })
})
