import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { api, ateCodigo, ateConsentimento, banco, chamar, chamarApi, CLAUDE, conectar, ligar, renovarToken, postar, CLAUDE_WEB, rpc, sessao, trocar } from './ajuda.ts'

const app = api()
beforeAll(async () => {
  await banco()`delete from mcp_escritorio`
})
afterAll(() => app.close())
const como = async (u: string, m: 'GET' | 'POST', url: string, corpo?: Record<string, unknown>, esc = 'esc-andrade') => chamarApi(app, await sessao(app, u, esc), m, `/v1/mcp-aberto${url}`, corpo)
const tarefaDoDp = async () => (await banco()`select * from tarefa where escritorio_id = 'esc-andrade' and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`)[0]
const propor = async (acesso: string, titulo: string): Promise<string> => {
  const r = await chamar(app, acesso, 'propor_tarefa_atualizar', { tarefa_id: (await tarefaDoDp()).id, campos: { titulo } })
  expect(r.corpo.resultado, r.texto).toBe('aguardando_aprovacao')
  return r.corpo.cartao_id
}
const cartaoDe = async (id: string) => (await banco()`select * from cartao_aprovacao where id = ${id} and escritorio_id = 'esc-andrade'`)[0]
const decidir = async (u: string, cartao_id: string, mais: Record<string, unknown> = {}) => chamarApi(app, await sessao(app, u), 'POST', '/v1/ferramentas/aprovacao.decidir', { cartao_id, decisao: 'aprovado', ...mais })

describe('a chave do escritório', () => {
  it('nasce desligada: ninguém autoriza, nem o Administrador', async () => {
    expect((await como('u2', 'GET', '')).corpo).toMatchObject({ ligado: false, pode_ligar: false })
    const { tela } = await ateConsentimento(app)
    expect(tela.statusCode).toBe(403)
    expect(tela.body).toContain('não ligou a conexão com assistentes de IA')
  })

  it('só o Administrador liga, e só com o aceite', async () => {
    for (const u of ['u2', 'u3']) expect((await como(u, 'POST', '/ligar', { fornecedores: ['anthropic'], aceite: true })).status).toBe(403)
    for (const corpo of [{ fornecedores: ['anthropic'] }, { fornecedores: ['anthropic'], aceite: false }, { fornecedores: [], aceite: true }, { fornecedores: ['n8n'], aceite: true }]) expect((await como('u1', 'POST', '/ligar', corpo)).status).toBe(400)
    expect((await como('u1', 'POST', '/ligar', { fornecedores: ['anthropic'], aceite: true })).status).toBe(200)
    const s = (await como('u1', 'GET', '')).corpo
    expect(s).toMatchObject({ ligado: true, aceite_por: 'u1', endereco: 'http://localhost:8787/mcp/aberto' })
    expect(s.fornecedores.filter((f: { aceito: boolean }) => f.aceito).map((f: { id: string }) => f.id)).toEqual(['anthropic'])
    const [e] = await banco()`select texto, ator_id, hash is not null as na_cadeia from evento where nome = 'mcp.escritorio.ligar' order by seq desc limit 1`
    expect(e).toMatchObject({ ator_id: 'u1', na_cadeia: true })
    expect(e.texto).toContain('Claude (Anthropic)')
    // Ligado e sem conector liberado, ainda ninguém autoriza.
    await banco()`update mcp_conector set removido_em = now() where removido_em is null`
    expect((await ateConsentimento(app)).tela.body).toContain('não foi liberado pelo seu escritório')
    await ligar(app, 'esc-andrade', ['anthropic'])
  })

  it('fornecedor não aceito não passa do consentimento', async () => {
    const { tela } = await ateConsentimento(app, { client_id: 'https://chatgpt.com/oauth/client.json', retorno: 'https://chatgpt.com/connector_platform_oauth_redirect' })
    expect(tela.statusCode).toBe(403)
    expect(tela.body).toContain('OpenAI')
  })

  it('ligar um escritório não liga o outro', async () => {
    expect((await como('h-u1', 'GET', '', undefined, 'esc-horizonte')).corpo.ligado).toBe(false)
  })

  it('desligar corta tudo na hora, e religar não ressuscita', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    expect((await como('u3', 'POST', '/desligar', {})).status).toBe(403)
    const r = await como('u1', 'POST', '/desligar', {})
    expect(r.corpo.dados.revogadas).toBeGreaterThan(0)
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
    await ligar(app)
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await renovarToken(app, c.renovacao)).json().error).toBe('invalid_grant')
  })

  it('tirar um fornecedor revoga as conexões dele', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    await ligar(app, 'esc-andrade', ['openai'])
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    await ligar(app)
  })
})

describe('conexões', () => {
  it('cada um vê e revoga as suas; o Administrador, todas; de outro escritório, nenhuma', async () => {
    await ligar(app, 'esc-horizonte')
    const [a, b] = [await conectar(app, { usuario: 'u3' }), await conectar(app, { usuario: 'u7' })]
    const ids = async (u: string, esc?: string) => (await como(u, 'GET', '/conexoes?limite=100', undefined, esc)).corpo.conexoes.map((x: { id: string }) => x.id)
    expect(await ids('u3')).toContain(a.id)
    expect(await ids('u3')).not.toContain(b.id)
    expect(await ids('u1')).toEqual(expect.arrayContaining([a.id, b.id]))
    for (const x of [a, b]) expect(await ids('h-u1', 'esc-horizonte')).not.toContain(x.id)
    expect((await como('u3', 'POST', '/conexoes/revogar', { conexao_id: b.id })).status).toBe(422)
    expect((await como('u2', 'POST', '/conexoes/revogar', { conexao_id: b.id })).status).toBe(422)
    expect((await como('h-u1', 'POST', '/conexoes/revogar', { conexao_id: b.id }, 'esc-horizonte')).status).toBe(422)
    expect((await rpc(app, b.acesso, 'tools/list')).statusCode).toBe(200)

    expect((await como('u3', 'POST', '/conexoes/revogar', { conexao_id: a.id })).status).toBe(200)
    expect((await rpc(app, a.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await como('u1', 'POST', '/conexoes/revogar', { conexao_id: b.id })).status).toBe(200)
    expect((await rpc(app, b.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await como('u1', 'POST', '/conexoes/revogar', { conexao_id: b.id })).corpo.dados.ja_estava).toBe(true)
    const linha = (await como('u1', 'GET', '/conexoes?limite=100')).corpo.conexoes.find((x: { id: string }) => x.id === b.id)
    expect(linha).toMatchObject({ situacao: 'revogada', revogado_motivo: 'administrador', aplicativo: 'Claude', fornecedor: 'anthropic', destino: 'claude.ai' })
    expect(JSON.stringify(linha)).not.toMatch(/hash|hmcp_|auth_id/)
  })

  it('revogar deixa as propostas pendentes visíveis, com o aviso no cartão, e quem autorizou só pode recusar', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const id = await propor(c.acesso, 'Depois de revogada')
    const r = await como('u1', 'POST', '/conexoes/revogar', { conexao_id: c.id })
    expect(r.corpo.dados).toMatchObject({ revogada: true, ja_estava: false, propostas_recusadas: 0 })
    const cartao = await cartaoDe(id)
    const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())
    expect(cartao.status).toBe('pendente')
    expect(cartao.extras.argumentos_tela[0]).toEqual({ rotulo: 'Atenção', valor: `Conexão revogada em ${hoje}; peça de novo ao assistente depois de reconectar. Só dá para recusar.` })
    expect(cartao.extras.argumentos_tela.length).toBeGreaterThan(1)
    expect(Date.parse(cartao.extras.mcp_aberto.conexao_revogada_em)).toBeGreaterThan(Date.now() - 60_000)
    // Revogar de novo não repete o aviso.
    await como('u1', 'POST', '/conexoes/revogar', { conexao_id: c.id })
    expect((await cartaoDe(id)).extras).toEqual(cartao.extras)
    expect(await banco()`select 1 from evento where nome = 'mcp.conexao.revogar' and resultado_ref = ${c.id}`).toHaveLength(1)
    expect((await decidir('u1', id)).status).toBe(403)
    const aprovada = await decidir('u3', id)
    expect([aprovada.status, aprovada.corpo.codigo]).toEqual([422, 'REGRA_DE_NEGOCIO'])
    expect(aprovada.corpo.mensagem).toContain('revogada ou venceu')
    expect((await cartaoDe(id)).status).toBe('pendente')
    expect((await decidir('u3', id, { decisao: 'recusado' })).status).toBe(200)
  })

  it('só a proposta de conexão viva se aprova, e só por quem autorizou: nem outra pessoa do mesmo papel, nem a Administradora', async () => {
    const titulos = { viva: 'De conexão viva', vencida: 'De conexão vencida', revogada: 'De conexão revogada' }
    const comTitulo = async (titulo: string) => (await banco()`select 1 from tarefa where escritorio_id = 'esc-andrade' and titulo = ${titulo}`).length
    const editar = { decisao: 'editado_e_aprovado', argumentos_editados: { campos: { titulo: 'Editado sem conexão' } } }
    for (const [caso, titulo] of Object.entries(titulos)) {
      const c = await conectar(app, { usuario: 'u3' })
      const id = await propor(c.acesso, titulo)
      if (caso === 'vencida') await banco()`update mcp_conexao set expira_em = now() - interval '1 second' where id = ${c.id}`
      if (caso === 'revogada') await como('u3', 'POST', '/conexoes/revogar', { conexao_id: c.id })
      for (const outra of ['u4', 'u1']) expect((await decidir(outra, id)).status, `${caso} ${outra}`).toBe(403)
      if (caso !== 'viva') {
        for (const mais of [{}, editar]) expect((await decidir('u3', id, mais)).corpo, caso).toMatchObject({ codigo: 'REGRA_DE_NEGOCIO', mensagem: expect.stringContaining('só dá para recusar') })
        expect((await cartaoDe(id)).status).toBe('pendente')
        expect((await decidir('u3', id, { decisao: 'recusado' })).status).toBe(200)
      } else expect((await decidir('u3', id)).status).toBe(200)
      expect(await comTitulo(titulo), caso).toBe(caso === 'viva' ? 1 : 0)
    }
    expect(await comTitulo('Editado sem conexão')).toBe(0)
  })

  it('revogar recusando as pendentes: uma decisão e um evento por cartão, só as desta conexão', async () => {
    const [c, outra] = [await conectar(app, { usuario: 'u3' }), await conectar(app, { usuario: 'u3' })]
    const ids = [await propor(c.acesso, 'Suspeita 1'), await propor(c.acesso, 'Suspeita 2')]
    const deFora = await propor(outra.acesso, 'De outra conexão')
    const t = await tarefaDoDp()
    // Quem não pode revogar também não recusa.
    expect((await como('u2', 'POST', '/conexoes/revogar', { conexao_id: c.id, recusar_pendentes: true })).status).toBe(422)
    expect((await como('u1', 'POST', '/conexoes/revogar', { conexao_id: c.id, recusar_pendentes: 'sim' })).status).toBe(400)
    const r = await como('u1', 'POST', '/conexoes/revogar', { conexao_id: c.id, recusar_pendentes: true })
    expect(r.corpo.dados).toMatchObject({ ja_estava: false, propostas_recusadas: 2 })
    for (const id of ids) {
      expect(await cartaoDe(id)).toMatchObject({ status: 'recusado', decidido_por: 'u1', comentario: 'Recusada ao revogar a conexão do assistente.' })
      const ev = await banco()`select ator_id, resultado from evento where nome = 'aprovacao.decidir' and aprovacao_id = ${id}`
      expect(ev).toEqual([{ ator_id: 'u1', resultado: 'recusado' }])
      expect((await decidir('u3', id)).corpo.codigo).toBe('JA_DECIDIDO')
    }
    expect((await cartaoDe(deFora)).status).toBe('pendente')
    expect(await tarefaDoDp()).toEqual(t)
    const [e] = await banco()`select texto from evento where nome = 'mcp.conexao.recusar_pendentes' and resultado_ref = ${c.id}`
    expect(e.texto).toContain('2 propostas pendentes')
  })

  it('a suspeita aparece depois: revogada antes, a própria pessoa ainda recusa as pendentes', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const id = await propor(c.acesso, 'Descoberta depois')
    await como('u3', 'POST', '/conexoes/revogar', { conexao_id: c.id })
    expect((await como('u3', 'POST', '/conexoes/revogar', { conexao_id: c.id, recusar_pendentes: true })).corpo.dados).toMatchObject({ ja_estava: true, propostas_recusadas: 1 })
    expect((await cartaoDe(id)).status).toBe('recusado')
  })

  it('revogar todas as minhas: só as minhas, na hora, com ou sem recusa das pendentes', async () => {
    const [a, b, doJoao] = [await conectar(app, { usuario: 'u3' }), await conectar(app, { usuario: 'u3' }), await conectar(app, { usuario: 'u2' })]
    const pendente = await propor(a.acesso, 'Fica de pé')
    expect((await como('u3', 'POST', '/conexoes/revogar-minhas', { usuario_id: 'u2' })).status).toBe(400)
    const r = await como('u3', 'POST', '/conexoes/revogar-minhas', {})
    expect(r.corpo.dados).toMatchObject({ propostas_recusadas: 0 })
    expect(r.corpo.dados.revogadas).toBeGreaterThanOrEqual(2)
    for (const c of [a, b]) expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await rpc(app, doJoao.acesso, 'tools/list')).statusCode).toBe(200)
    expect((await cartaoDe(pendente)).status).toBe('pendente')
    const c = await conectar(app, { usuario: 'u3' })
    const outra = await propor(c.acesso, 'Vai junto')
    expect((await como('u3', 'POST', '/conexoes/revogar-minhas', { recusar_pendentes: true })).corpo.dados).toEqual({ revogadas: 1, propostas_recusadas: 1 })
    expect((await cartaoDe(outra))).toMatchObject({ status: 'recusado', decidido_por: 'u3' })
    expect((await como('u3', 'POST', '/conexoes/revogar-minhas', {})).corpo.dados.revogadas).toBe(0)
  })

  it('a gestão e o consentimento dizem que trocar a senha não desliga o assistente', async () => {
    expect((await como('u3', 'GET', '/conexoes')).corpo.avisos[0]).toContain('Trocar a senha não desliga')
    expect((await ateConsentimento(app, { usuario: 'u3' })).tela.body).toContain('Trocar a senha não desliga')
  })

  it('conexão nova avisa a pessoa e os Administradores ativos, com o atalho; renovar não avisa de novo', async () => {
    const avisos = (id: string) => banco()`select * from notificacao where escritorio_id = 'esc-andrade' and acao ->> 'conexao_mcp' = ${id}`
    const [ana] = await banco()`select nome from usuario where escritorio_id = 'esc-andrade' and id = 'u3'`
    const c = await conectar(app, { usuario: 'u3' })
    const [a, ...resto] = await avisos(c.id)
    expect(resto).toHaveLength(0)
    expect(a).toMatchObject({ destinatario_tipo: 'usuario', destinatario_ids: ['u1', 'u3'], titulo: `Um assistente foi conectado à conta de ${ana.nome}`, prioridade: 'alta', publicada_por_tipo: 'sistema', lida_por: [], acao: { modulo: 'config', aba: 'conectores', conexao_mcp: c.id } })
    expect(a.corpo).toMatch(/^Conector: Claude\. Autorizado em \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}, do endereço 10\.9\.\d+\.\d+\. /)
    // E o evento fica à vista, na linha do tempo.
    expect(await banco()`select ator_id, visivel_na_linha_do_tempo as visivel from evento where nome = 'mcp.conexao.autorizar' and resultado_ref = ${c.id}`).toEqual([{ ator_id: 'u3', visivel: true }])
    expect((await renovarToken(app, c.renovacao)).statusCode).toBe(200)
    expect(await avisos(c.id)).toHaveLength(1)
    // Chega ao sino de quem deve, e só a eles.
    const chega = async (u: string) => {
      const r = await chamarApi(app, await sessao(app, u), 'GET', '/v1/sincronizar')
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      return JSON.stringify(r.corpo).includes(a.id)
    }
    for (const [u, deve] of [['u3', true], ['u1', true], ['u2', false]] as const) expect(await chega(u), u).toBe(deve)
    // O Administrador que liga o próprio assistente recebe um aviso só.
    const doAdm = await conectar(app, { usuario: 'u1' })
    expect((await avisos(doAdm.id)).map((x) => x.destinatario_ids)).toEqual([['u1']])
  })

  it('se o aviso não grava, a conexão não nasce', async () => {
    const { codigo, verificador } = await ateCodigo(app, { usuario: 'u3' })
    const vivas = async () => (await banco()`select count(*)::int n from mcp_conexao where usuario_id = 'u3'`)[0].n
    const antes = await vivas()
    await banco()`revoke insert on notificacao from api_executor`
    try {
      expect((await trocar(app, { code: codigo, code_verifier: verificador })).statusCode).toBe(500)
    } finally {
      await banco()`grant insert on notificacao to api_executor`
    }
    expect(await vivas()).toBe(antes)
  })

  it('as duas telas dizem, em destaque, para só continuar quem começou a ligação', async () => {
    const { inicio, tela } = await ateConsentimento(app, { usuario: 'u3' })
    for (const t of [inicio, tela]) expect(t.body).toContain('<strong>Só continue se foi você que iniciou esta conexão agora, no seu assistente.</strong>')
  })

  it('o consentimento diz quantas conexões a pessoa já tem com aquele conector: só as dela, vivas e dele', async () => {
    const tela = async () => (await ateConsentimento(app, { usuario: 'u7' })).tela.body
    expect(await tela()).not.toContain('Você já tem')
    const a = await conectar(app, { usuario: 'u7' })
    await conectar(app, { usuario: 'u7', client_id: CLAUDE, retorno: 'http://localhost:4000/callback' })
    expect(await tela()).toContain('Você já tem uma conexão ativa com este conector')
    await conectar(app, { usuario: 'u7' })
    expect(await tela()).toContain('Você já tem 2 conexões ativas com este conector')
    expect((await como('u7', 'POST', '/conexoes/revogar', { conexao_id: a.id, recusar_pendentes: false })).status).toBe(200)
    expect(await tela()).toContain('Você já tem uma conexão ativa')
  })

  it('proposta e revogação ao mesmo tempo: não sobra pendente de conexão revogada, nem trava', async () => {
    for (let i = 0; i < 5; i++) {
      const c = await conectar(app, { usuario: 'u3' })
      const t = await tarefaDoDp()
      const [r] = await Promise.all([
        como('u1', 'POST', '/conexoes/revogar', { conexao_id: c.id, recusar_pendentes: true }),
        ...[1, 2, 3].map((n) => rpc(app, c.acesso, 'tools/call', { name: 'propor_tarefa_atualizar', arguments: { tarefa_id: t.id, campos: { titulo: `Corrida ${i}.${n}` } } })),
      ])
      expect((r as { status: number }).status).toBe(200)
      expect(await banco()`select 1 from cartao_aprovacao where status = 'pendente' and extras -> 'mcp_aberto' ->> 'conexao_id' = ${c.id}`).toHaveLength(0)
    }
  })

  it('desligar o escritório também avisa nos cartões', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const id = await propor(c.acesso, 'Escritório desligou')
    await como('u1', 'POST', '/desligar', {})
    await ligar(app)
    expect(await cartaoDe(id)).toMatchObject({ status: 'pendente', extras: { argumentos_tela: expect.arrayContaining([{ rotulo: 'Atenção', valor: expect.stringContaining('Conexão revogada em') }]) } })
  })

  it('o próprio assistente desconecta (RFC 7009)', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    expect((await postar(app, '/oauth/revogar', { token: c.renovacao, client_id: CLAUDE_WEB })).statusCode).toBe(200)
    expect((await rpc(app, c.acesso, 'tools/list')).statusCode).toBe(401)
    expect((await postar(app, '/oauth/revogar', { token: 'nada', client_id: CLAUDE_WEB })).statusCode).toBe(200)
  })

  it('a lista pagina sem repetir', async () => {
    for (let i = 0; i < 3; i++) await conectar(app, { usuario: 'u7' })
    const vistos: string[] = []
    let cursor: string | null = null
    do {
      const r: { corpo: { conexoes: { id: string }[]; pagina: { cursor: string | null } } } = (await como('u7', 'GET', `/conexoes?limite=2${cursor ? `&cursor=${cursor}` : ''}`)) as never
      vistos.push(...r.corpo.conexoes.map((x) => x.id))
      cursor = r.corpo.pagina.cursor
    } while (cursor)
    const [{ n }] = await banco()`select count(*)::int n from mcp_conexao where escritorio_id = 'esc-andrade' and usuario_id = 'u7'`
    expect(vistos).toHaveLength(n)
    expect(new Set(vistos).size).toBe(n)
    expect((await como('u7', 'GET', '/conexoes?cursor=lixo')).status).toBe(400)
  })
})

describe('trilha e ritmo', () => {
  it('toda chamada fica registrada: quem, qual assistente, qual ferramenta e quanto saiu', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    const lista = await chamar(app, c.acesso, 'tarefa_listar', { limite: 3 })
    await chamar(app, c.acesso, 'nao_existe')
    const r = await como('u3', 'GET', `/chamadas?conexao_id=${c.id}`)
    expect(r.corpo.chamadas).toHaveLength(2)
    expect(r.corpo.chamadas[1]).toMatchObject({ usuario_id: 'u3', aplicativo: 'Claude', metodo: 'tools/call', ferramenta: 'tarefa_listar', resultado: 'ok', linhas: 3 })
    expect(r.corpo.chamadas[1].bytes).toBeGreaterThan(lista.texto.length)
    expect(r.corpo.chamadas[0]).toMatchObject({ ferramenta: 'nao_existe', resultado: 'negado', linhas: 0 })
    expect((await como('u7', 'GET', `/chamadas?conexao_id=${c.id}`)).corpo.chamadas).toEqual([])
    expect((await como('u1', 'GET', `/chamadas?conexao_id=${c.id}&limite=1`)).corpo).toMatchObject({ chamadas: [{ ferramenta: 'nao_existe' }], pagina: { ha_mais: true } })
  })

  it('se a trilha não grava, o dado não sai', async () => {
    const c = await conectar(app, { usuario: 'u3' })
    await banco()`alter table mcp_chamada rename to mcp_chamada_fora`
    try {
      const r = await rpc(app, c.acesso, 'tools/call', { name: 'tarefa_listar', arguments: {} })
      expect(r.statusCode).toBe(500)
      expect(r.body).not.toMatch(/proveniencia|mcp_chamada/)
    } finally {
      await banco()`alter table mcp_chamada_fora rename to mcp_chamada`
    }
  })

  it('limite por conexão: 429 com Retry-After, e uma linha só na trilha', async () => {
    const curto = api({ porConexaoMinuto: 3 })
    const [c, outra] = [await conectar(curto, { usuario: 'u3' }), await conectar(curto, { usuario: 'u3' })]
    const status = []
    for (let i = 0; i < 6; i++) status.push(await rpc(curto, c.acesso, 'tools/list'))
    expect(status.map((x) => x.statusCode)).toEqual([200, 200, 200, 429, 429, 429])
    expect(Number(status[3].headers['retry-after'])).toBeGreaterThan(0)
    expect((await rpc(curto, outra.acesso, 'tools/list')).statusCode).toBe(200)
    const [{ n }] = await banco()`select count(*)::int n from mcp_chamada where conexao_id = ${c.id} and resultado = 'limite'`
    expect(n).toBe(1)
    await curto.close()
  })

  it('limite por escritório soma as conexões', async () => {
    const curto = api({ porEscritorioMinuto: 4 })
    const [a, b] = [await conectar(curto, { usuario: 'u3' }), await conectar(curto, { usuario: 'u7' })]
    const r = []
    // O balde é por processo: outra suíte pode ter gasto parte dele, então conta-se o teto, não o exato.
    for (let i = 0; i < 6; i++) r.push((await rpc(curto, i % 2 ? a.acesso : b.acesso, 'tools/list')).statusCode)
    expect(r.filter((x) => x === 200).length).toBeLessThanOrEqual(4)
    expect(r.at(-1)).toBe(429)
    await curto.close()
  })
})
