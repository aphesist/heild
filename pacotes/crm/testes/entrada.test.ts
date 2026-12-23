import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { receberWebhook } from '../src/entrada.ts'
import { baixarMidia, vencerFluxos, visitarCanais } from '../src/tempos.ts'
import { ackWaha, apagadaWaha, avisoMeta, editadaWaha, estadoWaha, mensagemWaha, pedidoMeta, pedidoWaha } from './simuladores.ts'
import { chamar, contatoDoCliente, conversasDe, drenar, entregar, entregasDe, escreve, ligarNumero, mensagensDe, montar, novoContato, ok, semear, sqlAdmin, type Montagem } from './ambiente.ts'

const sql = sqlAdmin()
let m: Montagem
beforeAll(async () => { m = await montar() })
afterAll(async () => { await m.fechar(); await sql.end() })

/** Escritório com um número compartilhado, sem triagem automática (cai na caixa de entrada). */
async function cenario(o: Record<string, unknown> = {}) {
  const s = await semear(sql)
  return { ...s, ...(await ligarNumero(m, sql, s.esc, { triagem: 'manual', ...o })) }
}
const bruto = (esc: string) => sql`select tipo, situacao, motivo, repeticoes, tentativas from webhook_recebido where escritorio_id = ${esc} order by recebido_em, id`

describe('webhook de entrada (WAHA)', () => {
  it('mensagem nova de desconhecido abre conversa na entrada, sem cliente, e guarda quem é', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'Bom dia, preciso de uma nota', nome: 'Paulo Lima' })
    const [cv, ...resto] = await conversasDe(sql, c.esc)
    expect(resto).toHaveLength(0)
    expect(cv).toMatchObject({ status: 'nova', setor_id: 'gestao_atendimento', cliente_id: null, responsavel_id: null, canal_id: c.id })
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    expect(msg).toMatchObject({ direcao: 'entrada', autor_tipo: 'pessoa', corpo: 'Bom dia, preciso de uma nota', canal: 'whatsapp' })
    const [p] = await sql`select nome from pessoa where escritorio_id = ${c.esc} and id = ${cv.pessoa_id}`
    expect(p!.nome).toBe('Paulo Lima')
  })

  it('contato do cliente é reconhecido com e sem o nono dígito', async () => {
    const c = await cenario()
    await contatoDoCliente(sql, c.esc, '5541998123344@c.us')
    await escreve(m, c.sessao, { de: '554198123344@c.us', texto: 'Oi' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ cliente_id: 'c-1', cliente_inferido: false })
  })

  it('duplicada: mesmo aviso, `message` + `message.any` e reentrega viram uma mensagem só', async () => {
    const c = await cenario()
    const de = novoContato()
    const e = mensagemWaha(c.sessao, { de, texto: 'uma vez só', id: 'AAA1' })
    await entregar(m, e, e, { ...e, id: 'evt_outro', event: 'message' })
    await entregar(m, e)
    const [cv] = await conversasDe(sql, c.esc)
    expect(await mensagensDe(sql, c.esc, cv.id)).toHaveLength(1)
    expect(await bruto(c.esc).then((l) => l.filter((x) => x.tipo === 'message'))).toEqual([expect.objectContaining({ situacao: 'processado', repeticoes: 3 })])
  })

  it('cinquenta entregas simultâneas da mesma mensagem viram uma', async () => {
    const c = await cenario()
    const p = pedidoWaha(mensagemWaha(c.sessao, { de: novoContato(), texto: 'rajada' }))
    await Promise.all(Array.from({ length: 50 }, () => receberWebhook(m.d, 'whatsapp_web', p)))
    await entregar(m)
    expect(await conversasDe(sql, c.esc)).toHaveLength(1)
    const [n] = await sql`select count(*)::int as n from mensagem where escritorio_id = ${c.esc}`
    expect(n!.n).toBe(1)
  })

  it('fora de ordem: a conversa fica na ordem em que o cliente escreveu', async () => {
    const c = await cenario()
    const de = novoContato()
    const t = Date.now() - 60_000
    const [a, b, d] = ['primeira', 'segunda', 'terceira'].map((texto, i) => mensagemWaha(c.sessao, { de, texto, em: new Date(t + i * 5_000) }))
    await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(d))
    await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(b))
    await entregar(m, a)
    const [cv, ...r] = await conversasDe(sql, c.esc)
    expect(r).toHaveLength(0)
    expect((await mensagensDe(sql, c.esc, cv.id)).map((x) => x.corpo)).toEqual(['primeira', 'segunda', 'terceira'])
  })

  it('o aviso de entrega que chega antes de gravar espera, e "entregue" depois de "lida" não volta atrás', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Olá! Como posso ajudar?' })
    await entregar(m, ackWaha(c.sessao, de, 'NAOEXISTE', 2))
    expect((await bruto(c.esc)).at(-1)).toMatchObject({ situacao: 'pendente' })
    await drenar(m, c.esc, c.id)
    const id = m.sim.waha.at(-1)!.id
    await entregar(m, ackWaha(c.sessao, de, id, 3))
    await entregar(m, ackWaha(c.sessao, de, id, 2))
    const saida = (await mensagensDe(sql, c.esc, cv.id)).find((x) => x.direcao === 'saida')
    expect(saida).toMatchObject({ status_entrega: 'lida', id_externo: id })
  })

  it('assinatura errada, corpo adulterado e formato estranho não entram; sessão que não é nossa é ignorada', async () => {
    const c = await cenario()
    const e = mensagemWaha(c.sessao, { de: novoContato(), texto: 'oi' })
    expect(await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(e, 'outra-chave'))).toEqual({ situacao: 'assinatura' })
    const p = pedidoWaha(e)
    expect(await receberWebhook(m.d, 'whatsapp_web', { ...p, corpo: new TextEncoder().encode(JSON.stringify({ ...e, session: 'x' })) })).toEqual({ situacao: 'assinatura' })
    expect(await receberWebhook(m.d, 'whatsapp_web', pedidoWaha({ qualquer: 1 }))).toEqual({ situacao: 'formato' })
    expect(await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(mensagemWaha('sessao-de-fora', { de: novoContato(), texto: 'oi' })))).toEqual({ situacao: 'ok', recebidos: 0 })
    expect(await receberWebhook(m.d, 'gmail', p)).toEqual({ situacao: 'desconhecido' })
    expect(await conversasDe(sql, c.esc)).toHaveLength(0)
  })

  it('grupo, status e canal de transmissão não viram conversa', async () => {
    const c = await cenario()
    await entregar(m, mensagemWaha(c.sessao, { de: '12036302@g.us', texto: 'grupo' }), mensagemWaha(c.sessao, { de: 'status@broadcast', texto: 'status' }), mensagemWaha(c.sessao, { de: '1@newsletter', texto: 'canal' }))
    expect(await conversasDe(sql, c.esc)).toHaveLength(0)
  })

  it('contato que chega pelo id interno (LID) casa com o telefone do cliente', async () => {
    const c = await cenario()
    const tel = novoContato()
    await contatoDoCliente(sql, c.esc, tel)
    m.sim.lids.set('999888777@lid', tel)
    await escreve(m, c.sessao, { de: '999888777@lid', texto: 'sou eu' })
    await escreve(m, c.sessao, { de: tel, texto: 'eu de novo' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(l[0].cliente_id).toBe('c-1')
  })

  it('apagada e editada no aparelho: o texto original continua guardado', async () => {
    const c = await cenario()
    const de = novoContato()
    await entregar(m, mensagemWaha(c.sessao, { de, texto: 'valor 100', id: 'ED1' }), mensagemWaha(c.sessao, { de, texto: 'esqueça', id: 'AP1' }))
    await entregar(m, editadaWaha(c.sessao, de, 'ED1', 'valor 200'), apagadaWaha(c.sessao, de, 'AP1'))
    const [cv] = await conversasDe(sql, c.esc)
    const l = await mensagensDe(sql, c.esc, cv.id)
    expect(l.find((x) => x.id_externo === 'ED1')).toMatchObject({ corpo: 'valor 200' })
    expect(await sql`select corpo from mensagem_versao where escritorio_id = ${c.esc}`).toMatchObject([{ corpo: 'valor 100' }])
    const tela = await ok(m, c.esc, 'u-ana', 'mensagem.listar', { conversa_id: cv.id })
    expect(tela.linhas.find((x: any) => x.corpo === 'valor 200').versoes).toMatchObject([{ corpo: 'valor 100' }])
    const ap = l.find((x) => x.id_externo === 'AP1')
    expect(ap.corpo).toBe('esqueça')
    expect(ap.apagada_no_canal_em).not.toBeNull()
  })

  it('mensagem nunca é apagada do banco, nem pelo papel da API', async () => {
    const c = await cenario()
    await escreve(m, c.sessao, { de: novoContato(), texto: 'fica' })
    await expect(sql`delete from mensagem where escritorio_id = ${c.esc}`).rejects.toThrow()
    await expect(sql`delete from conversa where escritorio_id = ${c.esc}`).rejects.toThrow()
  })

  it('escrita direto no celular do escritório entra como saída e tira o robô de cena', async () => {
    const c = await cenario({ triagem: 'menu' })
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    expect((await conversasDe(sql, c.esc))[0].no_fluxo).toBe(true)
    await escreve(m, c.sessao, { de, texto: 'Oi, aqui é a Ana!', de_mim: true })
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv).toMatchObject({ no_fluxo: false, status: 'em_atendimento' })
    expect((await mensagensDe(sql, c.esc, cv.id)).find((x) => x.origem_externa)).toMatchObject({ direcao: 'saida', autor_tipo: 'usuario', autor_id: null, corpo: 'Oi, aqui é a Ana!' })
  })

  it('reabre a conversa resolvida há pouco; contato bloqueado não abre nada', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [cv] = await conversasDe(sql, c.esc)
    await ok(m, c.esc, 'u-ana', 'conversa.resolver', { conversa_id: cv.id, motivo: 'atendido' })
    await escreve(m, c.sessao, { de, texto: 'só mais uma coisa' })
    const l = await conversasDe(sql, c.esc)
    expect(l).toHaveLength(1)
    expect(l[0].status).not.toBe('resolvida')
    await ok(m, c.esc, 'u-gestora', 'identidade.bloquear', { conversa_id: cv.id, bloquear: true, motivo: 'spam' })
    await escreve(m, c.sessao, { de, texto: 'compre já' })
    expect(await mensagensDe(sql, c.esc, cv.id)).toHaveLength(2)
  })
})

describe('mídia', () => {
  it('desce depois da mensagem, vira documento do cliente e não expõe endereço interno', async () => {
    const c = await cenario()
    const de = novoContato()
    await contatoDoCliente(sql, c.esc, de)
    m.sim.arquivos.set('nota.pdf', Buffer.from('%PDF-1.4 nota'))
    await escreve(m, c.sessao, { de, midia: { url: 'http://wa-gateway:3000/api/files/nota.pdf', mimetype: 'application/pdf', filename: 'nota.pdf' } })
    const [cv] = await conversasDe(sql, c.esc)
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    expect(msg.corpo).toContain('nota.pdf')
    await baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: msg.id, indice: 0, ref: 'http://wa-gateway:3000/api/files/nota.pdf' }, false)
    await baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: msg.id, indice: 0, ref: 'http://wa-gateway:3000/api/files/nota.pdf' }, false)
    const docs = await sql`select * from documento where escritorio_id = ${c.esc}`
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({ cliente_id: 'c-1', nome_arquivo: 'nota.pdf', mime: 'application/pdf', tamanho_bytes: expect.anything(), mensagem_id: msg.id })
    const r = await ok(m, c.esc, 'u-ana', 'conversa.obter', { conversa_id: cv.id, visao: 'tela' })
    expect(r.mensagens[0].midias).toEqual([{ nome: 'nota.pdf', mime: 'application/pdf', estado: 'pronto', documento_id: docs[0]!.id }])
    expect(JSON.stringify(r)).not.toContain('wa-gateway')
  })

  it('endereço de mídia de outro host não é seguido: só o caminho vale, no gateway', async () => {
    const c = await cenario()
    await escreve(m, c.sessao, { de: novoContato(), midia: { url: 'https://atacante.test/api/files/x', mimetype: 'image/png', filename: null } })
    const [cv] = await conversasDe(sql, c.esc)
    const [msg] = await mensagensDe(sql, c.esc, cv.id)
    await baixarMidia(m.d, { escritorio_id: c.esc, mensagem_id: msg.id, indice: 0, ref: 'https://atacante.test/api/files/x' }, true)
    expect(m.sim.chamadas.some((x) => x.url.host === 'atacante.test')).toBe(false)
    expect((await mensagensDe(sql, c.esc, cv.id))[0].extras.midias[0]).toMatchObject({ estado: 'falhou' })
  })
})

describe('sessão', () => {
  it('cai, avisa a equipe depois do prazo e volta; aviso velho não derruba', async () => {
    const c = await cenario()
    const antes = estadoWaha(c.sessao, 'WORKING')
    await entregar(m, estadoWaha(c.sessao, 'FAILED'))
    const situacao = async () => (await sql`select situacao from canal where escritorio_id = ${c.esc} and id = ${c.id}`)[0]!.situacao
    expect(await situacao()).toBe('caido')
    await entregar(m, { ...antes, timestamp: antes.timestamp - 60_000 })
    expect(await situacao()).toBe('caido')
    m.sim.sessoes.get(c.sessao)!.status = 'FAILED'
    await sql`update canal set situacao_desde = now() - interval '16 minutes', proxima_leitura_em = null where escritorio_id = ${c.esc}`
    await visitarCanais(m.d)
    await sql`update canal set proxima_leitura_em = null where escritorio_id = ${c.esc}`
    await visitarCanais(m.d)
    const avisos = await sql`select titulo from notificacao where escritorio_id = ${c.esc} and categoria = 'canal'`
    expect(avisos).toHaveLength(1)
    m.sim.sessoes.get(c.sessao)!.status = 'WORKING'
    await sql`update canal set proxima_leitura_em = null where escritorio_id = ${c.esc}`
    await visitarCanais(m.d)
    expect(await situacao()).toBe('conectado')
  })

  it('com a sessão fora do ar, a mensagem espera na fila e sai quando volta, uma vez só', async () => {
    const c = await cenario()
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const [cv] = await conversasDe(sql, c.esc)
    m.sim.sessoes.get(c.sessao)!.status = 'FAILED'
    await ok(m, c.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Já vejo para você.' })
    const antes = m.sim.waha.length
    await drenar(m, c.esc, c.id)
    expect(m.sim.waha).toHaveLength(antes)
    expect((await entregasDe(sql, c.esc))[0]).toMatchObject({ estado: 'na_fila' })
    m.sim.sessoes.get(c.sessao)!.status = 'WORKING'
    await entregar(m, estadoWaha(c.sessao, 'WORKING'))
    await sql`update entrega_mensagem set sair_em = now() where escritorio_id = ${c.esc}`
    await drenar(m, c.esc, c.id)
    await drenar(m, c.esc, c.id)
    expect(m.sim.waha.slice(antes).map((x) => x.texto)).toEqual([expect.stringContaining('Já vejo para você.')])
  })

  it('o sinal de restrição (463) no status para contatos novos', async () => {
    const c = await cenario()
    await entregar(m, estadoWaha(c.sessao, 'WORKING', { reachoutTimelock: { enforcementType: 'x', isActive: true, timeEnforcementEnds: Math.floor(Date.now() / 1000) + 3600 }, messageCapping: null }))
    const [k] = await sql`select restrito_codigo, restrito_ate > now() + interval '23 hours' as longo from canal where escritorio_id = ${c.esc}`
    expect(k).toMatchObject({ restrito_codigo: '463', longo: true })
  })
})

describe('menu sem IA no número compartilhado', () => {
  it('desconhecido recebe o menu, escolhe e cai na caixa do setor, no mesmo número', async () => {
    const c = await cenario({ triagem: 'menu' })
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    await drenar(m, c.esc, c.id)
    expect(m.sim.waha.filter((x) => x.chat === de).at(-1)!.texto).toMatch(/1/)
    expect((await ok(m, c.esc, 'u-ana', 'conversa.listar')).linhas).toHaveLength(0)
    await escreve(m, c.sessao, { de, texto: '1' })
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv).toMatchObject({ setor_id: 'fiscal', no_fluxo: false, origem_roteamento: 'menu', canal_id: c.id })
    expect((await ok(m, c.esc, 'u-fiscal', 'conversa.listar')).linhas.map((x: any) => x.id)).toEqual([cv.id])
    expect((await ok(m, c.esc, 'u-dp', 'conversa.listar')).linhas).toHaveLength(0)
  })

  it('quem está no meio termina na versão em que começou', async () => {
    const c = await cenario({ triagem: 'menu' })
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const r = await ok(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, definicao: { inicio: 'a', blocos: { a: { tipo: 'pessoa', texto: 'Já chamo alguém.' } } } })
    await ok(m, c.esc, 'u-gestora', 'fluxo.publicar', { canal_id: c.id, versao: r.versao })
    await escreve(m, c.sessao, { de, texto: '1' })
    expect((await conversasDe(sql, c.esc))[0].setor_id).toBe('fiscal')
    const outro = novoContato()
    await escreve(m, c.sessao, { de: outro, texto: 'oi' })
    expect((await conversasDe(sql, c.esc)).at(-1)).toMatchObject({ setor_id: 'gestao_atendimento', no_fluxo: false })
  })

  it('o fluxo no formato da tela: guarda, publica, atende e volta na mesma ordem', async () => {
    const c = await cenario({ triagem: 'menu' })
    const tela = {
      inicio: 'menu-1', tempos: { lembrete: 10, expiracao: 30 }, texto_pessoa: 'Já chamo alguém.',
      blocos: [
        { id: 'menu-1', tipo: 'menu', texto: 'Sobre o que é?', opcoes: [{ id: 'o1', rotulo: 'Impostos', palavras: ['guia'], destino: 'z-aviso' }, { id: 'o2', rotulo: 'Outros', palavras: [], destino: 'fim' }] },
        { id: 'z-aviso', tipo: 'mensagem', texto: 'Um instante.', seguinte: 'r' },
        { id: 'r', tipo: 'rotear', setor: 'fiscal', responsavel: 'fila' },
        { id: 'fim', tipo: 'fim', texto: 'Obrigado!' },
      ],
    }
    const r = await ok(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, tela })
    expect(r.problemas).toEqual([])
    expect((await ok(m, c.esc, 'u-gestora', 'fluxo.obter', { canal_id: c.id })).rascunho.tela).toEqual(tela)
    await ok(m, c.esc, 'u-gestora', 'fluxo.publicar', { canal_id: c.id, versao: r.versao })
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    await escreve(m, c.sessao, { de, texto: 'guia' })
    expect((await conversasDe(sql, c.esc))[0]).toMatchObject({ setor_id: 'fiscal', no_fluxo: false })
    expect(await chamar(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, tela, definicao: { inicio: 'a', blocos: { a: { tipo: 'fim', texto: 'x' } } } })).toMatchObject({ resultado: 'erro', codigo: 'ENTRADA_INVALIDA' })
  })
  it('fluxo com defeito não é publicado; colaborador não edita', async () => {
    const c = await cenario({ triagem: 'menu' })
    const laco = { inicio: 'a', blocos: { a: { tipo: 'mensagem', texto: 'Oi', proximo: 'b' }, b: { tipo: 'mensagem', texto: 'Oi', proximo: 'a' } } }
    const r = await ok(m, c.esc, 'u-gestora', 'fluxo.editar', { canal_id: c.id, definicao: laco })
    expect(await chamar(m, c.esc, 'u-gestora', 'fluxo.publicar', { canal_id: c.id, versao: r.versao })).toMatchObject({ resultado: 'erro', codigo: 'FLUXO_INVALIDO' })
    expect((await chamar(m, c.esc, 'u-fiscal', 'fluxo.editar', { canal_id: c.id, definicao: laco })).resultado).not.toBe('ok')
  })

  it('lembra uma vez, expira na caixa de entrada com a marca, e quem volta recomeça', async () => {
    const c = await cenario({ triagem: 'menu' })
    const de = novoContato()
    await escreve(m, c.sessao, { de, texto: 'oi' })
    const saidas = async () => (await sql`select count(*)::int as n from mensagem where escritorio_id = ${c.esc} and direcao = 'saida'`)[0]!.n
    const n = await saidas()
    // O menu ainda na fila: o cliente não viu, não há o que lembrar.
    await sql`update execucao_fluxo set lembrar_em = now() - interval '1 second' where escritorio_id = ${c.esc}`
    await vencerFluxos(m.d)
    expect(await saidas()).toBe(n)
    await drenar(m, c.esc, c.id)
    await sql`update execucao_fluxo set lembrar_em = now() - interval '1 second' where escritorio_id = ${c.esc}`
    await vencerFluxos(m.d); await vencerFluxos(m.d)
    expect(await saidas()).toBe(n + 1)
    await drenar(m, c.esc, c.id)
    await sql`update execucao_fluxo set expira_em = now() - interval '1 second' where escritorio_id = ${c.esc}`
    await vencerFluxos(m.d)
    const [cv] = await conversasDe(sql, c.esc)
    expect(cv).toMatchObject({ no_fluxo: false, status: 'nova', setor_id: 'gestao_atendimento' })
    expect(cv.etiquetas).toContain('sem_escolha')
    await escreve(m, c.sessao, { de, texto: 'voltei' })
    expect((await conversasDe(sql, c.esc))[0].no_fluxo).toBe(true)
  })

  it('número só do setor não tem menu: conhecido vai direto ao setor, desconhecido ao Atendimento', async () => {
    const c = await cenario({ triagem: null, setores_atendidos: ['fiscal'] })
    const conhecido = novoContato()
    await contatoDoCliente(sql, c.esc, conhecido)
    await escreve(m, c.sessao, { de: conhecido, texto: 'oi' })
    await escreve(m, c.sessao, { de: novoContato(), texto: 'oi' })
    expect((await conversasDe(sql, c.esc)).map((x) => [x.setor_id, x.no_fluxo])).toEqual([['fiscal', false], ['gestao_atendimento', false]])
  })
})

describe('fora do horário', () => {
  it('desligado por padrão; ligado, responde o texto fixo uma vez e não de novo no mesmo período', async () => {
    const c = await cenario()
    const de = novoContato()
    try {
      m.relogio.agora = new Date('2026-12-20T15:00:00Z') // domingo
      await escreve(m, c.sessao, { de, texto: 'oi' })
      expect(await entregasDe(sql, c.esc)).toHaveLength(0)
      await ok(m, c.esc, 'u-admin', 'atendimento.configurar_horario', { ligado: true })
      await escreve(m, c.sessao, { de, texto: 'tem alguém?' })
      await escreve(m, c.sessao, { de, texto: 'alô?' })
      const [cv] = await conversasDe(sql, c.esc)
      const auto = (await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'saida')
      expect(auto).toHaveLength(1)
      expect(auto[0]).toMatchObject({ autor_tipo: 'sistema', extras: { tipo: 'fora_do_horario' } })
      expect(auto[0].corpo).toMatch(/segunda a sexta/)
      // Treze horas depois, ainda fechado: é o mesmo período.
      m.relogio.agora = new Date('2026-12-21T04:00:00Z')
      await escreve(m, c.sessao, { de, texto: 'e agora?' })
      expect(await entregasDe(sql, c.esc)).toHaveLength(1)
      m.relogio.agora = new Date('2026-12-21T15:00:00Z') // segunda, meio-dia em São Paulo
      await escreve(m, c.sessao, { de: novoContato(), texto: 'oi' })
      expect((await entregasDe(sql, c.esc))).toHaveLength(1)
      // Fechou de novo: outro período, outra resposta.
      m.relogio.agora = new Date('2026-12-22T01:00:00Z')
      await escreve(m, c.sessao, { de, texto: 'boa noite' })
      await escreve(m, c.sessao, { de, texto: 'oi?' })
      expect((await entregasDe(sql, c.esc))).toHaveLength(2)
    } finally { m.relogio.agora = null }
  })
})

describe('texto próprio de fora do horário', () => {
  it('sai com as variáveis preenchidas e assinado pelo número; fica guardado ao desligar; nulo volta ao padrão', async () => {
    const c = await cenario()
    await sql`update canal set nome = 'Atendimento Andrade' where escritorio_id = ${c.esc} and id = ${c.id}`
    const configurar = (e: Record<string, unknown>) => chamar(m, c.esc, 'u-admin', 'atendimento.configurar_horario', { ligado: true, ...e })
    expect(await configurar({ mensagem: 'Oi, {fulano}!' })).toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    expect(await configurar({ mensagem: 'Veja http://bit.ly/x' })).toMatchObject({ codigo: 'ENTRADA_INVALIDA' })
    const texto = 'Olá, {nome}! Nosso atendimento é {horario}.'
    expect(await configurar({ dias: [2, 3], inicio: '09:00', fim: '12:00', mensagem: texto })).toMatchObject({ resultado: 'ok', dados: { mensagem: texto, texto: 'de terça a quarta, das 9h às 12h' } })
    const chega = async () => {
      const de = novoContato()
      await contatoDoCliente(sql, c.esc, de)
      await escreve(m, c.sessao, { de, texto: 'oi' })
      const cv = (await conversasDe(sql, c.esc)).at(-1)
      return (await mensagensDe(sql, c.esc, cv.id)).filter((x) => x.direcao === 'saida').map((x) => x.corpo)
    }
    try {
      m.relogio.agora = new Date('2026-12-20T15:00:00Z') // domingo
      expect(await chega()).toEqual(['*Atendimento Andrade*\nOlá, Marina! Nosso atendimento é de terça a quarta, das 9h às 12h.'])
      expect(await configurar({ ligado: false })).toMatchObject({ dados: { ligado: false, mensagem: texto } })
      // Religar sem dizer nada mantém o texto e as horas.
      expect(await configurar({})).toMatchObject({ dados: { mensagem: texto, texto: 'de terça a quarta, das 9h às 12h' } })
      expect(await configurar({ mensagem: null })).toMatchObject({ dados: { mensagem: null } })
      expect((await chega())[0]).toMatch(/^\*Atendimento Andrade\*\nNosso horário de atendimento é de terça a quarta/)
    } finally { m.relogio.agora = null }
  })
})

describe('lote da Meta com um item torto', () => {
  it('o torto entra bruto e o resto do lote segue', () => {
    const lote = avisoMeta('123', { mensagens: [{ de: '5541999990001', texto: 'a', id: 'w1' }, { de: '5541999990002', texto: 'b', id: 'w2' }] }) as any
    lote.entry[0].changes[0].value.messages[0] = { from: 5, estranho: true }
    const meta = m.d.adaptadores.get('whatsapp_cloud')!
    const itens = meta.webhook!.extrair(pedidoMeta(lote))
    expect(itens).toHaveLength(2)
    expect(itens[0]!.id_externo).toMatch(/^bruto:/)
    expect(() => meta.normalizar({ tipo: itens[0]!.tipo, conteudo: JSON.parse(itens[0]!.conteudo) })).toThrow()
    expect(meta.normalizar({ tipo: itens[1]!.tipo, conteudo: JSON.parse(itens[1]!.conteudo) })).toMatchObject({ tipo: 'mensagem', texto: 'b' })
  })
})

describe('número oficial (Meta)', () => {
  async function oficial() {
    const s = await semear(sql)
    const numero = String(100_000_000 + Math.floor(Math.random() * 8e8))
    m.sim.numerosMeta.set(numero, '+1 555 000 1111')
    const c = await ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Oficial', conector: 'whatsapp_cloud', endereco: `+1${numero}`, phone_number_id: numero, triagem: 'manual' }).catch(async () =>
      ok(m, s.esc, 'u-admin', 'canal.criar', { nome: 'Oficial', conector: 'whatsapp_cloud', endereco: `5541${numero.slice(0, 8)}`, phone_number_id: numero, triagem: 'manual' }))
    return { ...s, numero, id: String(c.id), endereco: String(c.endereco) }
  }
  it('sem o token do número não liga; com ele, prova que a credencial é daquele número', async () => {
    const o = await oficial()
    expect(await chamar(m, o.esc, 'u-admin', 'canal.conectar', { canal_id: o.id })).toMatchObject({ resultado: 'erro', codigo: 'CREDENCIAL' })
    m.segredos[`HEILD_SEGREDO_CANAL_${o.id.replace(/\W/g, '_').toUpperCase()}_TOKEN`] = 'token-meta-1'
    // O identificador é de outro número: não liga e diz de qual é.
    expect(await chamar(m, o.esc, 'u-admin', 'canal.conectar', { canal_id: o.id })).toMatchObject({ codigo: 'NUMERO_DIFERENTE' })
    m.sim.numerosMeta.set(o.numero, `+${o.endereco}`)
    expect(await ok(m, o.esc, 'u-admin', 'canal.conectar', { canal_id: o.id })).toMatchObject({ situacao: 'conectado' })
  })
  it('recebe lote, responde na janela, cobra modelo fora dela e usa a referência para achar a mensagem', async () => {
    const o = await oficial()
    m.segredos[`HEILD_SEGREDO_CANAL_${o.id.replace(/\W/g, '_').toUpperCase()}_TOKEN`] = 'token-meta-1'
    m.sim.numerosMeta.set(o.numero, `+${o.endereco}`)
    await ok(m, o.esc, 'u-admin', 'canal.conectar', { canal_id: o.id })
    const de = novoContato().split('@')[0]!
    const aviso = avisoMeta(o.numero, { mensagens: [{ de, texto: 'bom dia', id: 'wamid.A' }, { de, texto: 'tudo bem?', id: 'wamid.B' }] })
    expect(await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(aviso, 'errada'))).toEqual({ situacao: 'assinatura' })
    expect(await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(aviso))).toEqual({ situacao: 'ok', recebidos: 2 })
    expect(await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(aviso))).toEqual({ situacao: 'ok', recebidos: 0 })
    await entregar(m)
    const [cv] = await conversasDe(sql, o.esc)
    expect((await mensagensDe(sql, o.esc, cv.id)).map((x) => x.corpo).sort()).toEqual(['bom dia', 'tudo bem?'])
    const r = await ok(m, o.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Bom dia!' })
    await drenar(m, o.esc, o.id)
    expect(m.sim.meta.at(-1)!.corpo).toMatchObject({ messaging_product: 'whatsapp', to: de, type: 'text', biz_opaque_callback_data: r.mensagem_id })
    await receberWebhook(m.d, 'whatsapp_cloud', pedidoMeta(avisoMeta(o.numero, { situacoes: [{ id: m.sim.meta.at(-1)!.id, status: 'delivered', ref: r.mensagem_id }] })))
    await entregar(m)
    expect((await mensagensDe(sql, o.esc, cv.id)).at(-1)).toMatchObject({ status_entrega: 'entregue' })
    await sql`update contato_canal set ultima_entrada_em = now() - interval '25 hours' where escritorio_id = ${o.esc}`
    expect(await chamar(m, o.esc, 'u-ana', 'conversa.responder', { conversa_id: cv.id, texto: 'Ainda aí?' })).toMatchObject({ resultado: 'erro', codigo: 'MODELO_OBRIGATORIO' })
    const mod = await ok(m, o.esc, 'u-gestora', 'modelo_mensagem.salvar', { setor: 'gestao_atendimento', nome: 'Retomar contato', textos: ['Olá, {nome}. Podemos continuar o seu atendimento?'], nome_externo: 'retomar_contato' })
    await ok(m, o.esc, 'u-ana', 'mensagem.enviar_modelo', { conversa_id: cv.id, modelo_id: mod.modelo_id ?? mod.id, variaveis: { nome: 'Paulo' } })
    await drenar(m, o.esc, o.id)
    expect(m.sim.meta.at(-1)!.corpo).toMatchObject({ type: 'template', template: { name: 'retomar_contato', language: { code: 'pt_BR' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Paulo' }] }] } })
  })
})
