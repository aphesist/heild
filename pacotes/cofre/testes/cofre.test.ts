import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac } from 'node:crypto'
import { inspect } from 'node:util'
import { KMSClient } from '@aws-sdk/client-kms'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { comEscritorio, type ContextoExec } from '@heild/processos'
import { atenderUso, ErroCofre, chamadorDoToken, CHAMADORES, KmsAws, KmsLocal, CofreRemoto, type PedidoUso } from '../src/index.ts'
import { cifrar, decifrar } from '../src/envelope.ts'
import { gerarA1, servidorHttps, type A1DeTeste, type RespostaSimulada } from './a1.ts'
import { conectarTeste, doCliente, montarCofre, pessoa, semear, type Semente } from './ambiente.ts'

const sql = conectarTeste()
let s: Semente
let admin: ContextoExec
let sefaz: Awaited<ReturnType<typeof servidorHttps>>
let asaas: Awaited<ReturnType<typeof servidorHttps>>
let tokensEmitidos = 0

beforeAll(async () => {
  sefaz = await servidorHttps(['www1.nfe.fazenda.gov.br'], (p) => ({ corpo: `oi ${p.certificado}` }), { mtls: true })
  asaas = await servidorHttps(['api.asaas.com', 'auth.asaas.com'], (p): RespostaSimulada => {
    if (p.caminho === '/token') return { corpo: JSON.stringify({ access_token: `tok-${++tokensEmitidos}-abcdefgh`, expires_in: 3600, refresh_token: 'renovado-abcdefgh' }) }
    if (p.caminho === '/token-recusado') return { status: 401, corpo: '{}' }
    if (p.caminho === '/longe') return { status: 302, cabecalhos: { location: 'https://outro.exemplo/' } }
    if (p.caminho === '/lento') return { atraso_ms: 5_000 }
    if (p.caminho === '/grande') return { corpo: Buffer.alloc(50_000, 'a') }
    // Eco: devolve o que recebeu, como fornecedor descuidado faz em mensagem de erro.
    return { cabecalhos: { 'x-eco': String(p.cabecalhos.authorization ?? p.cabecalhos['x-api-key'] ?? '') }, corpo: JSON.stringify({ caminho: p.caminho, cabecalhos: p.cabecalhos, corpo: p.corpo.toString() }) }
  })
})
afterAll(async () => {
  await Promise.all([sefaz.fechar(), asaas.fechar()])
  await sql.end()
})
beforeEach(async () => {
  s = await semear(sql)
  admin = await pessoa(sql, s.esc, 'u-admin', 'tela')
})

const rede = () => ({ resolver: (h: string) => sefaz.resolver(h) ?? asaas.resolver(h) })
const montar = (o: Parameters<typeof montarCofre>[1] = {}) => montarCofre(sql, { rede: rede(), ...o })
const usoHttps = (credencial_id: string, o: Partial<PedidoUso> = {}): PedidoUso => ({
  escritorio_id: s.esc, credencial_id, conector: 'dfe', capacidade: 'nfe.distribuir', conexao_id: `cx-${o.conector ?? 'dfe'}`, cliente_id: s.cliente,
  uso: { tipo: 'https', pedido: { metodo: 'GET', url: 'https://www1.nfe.fazenda.gov.br/ws' } }, ...o,
})
async function a1Ativo(m: ReturnType<typeof montar>, a1 = gerarA1({ cnpj: s.cnpj })) {
  const c = await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha })
  await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['captura'], termo_versao: 'v1' })
  return { id: c.id, a1 }
}
const codigo = (p: Promise<unknown>) => p.then(() => 'passou', (e) => (e as ErroCofre).codigo)

const daquiA = (dias: number) => new Date(Date.now() + dias * 86_400_000)

describe('envelope', () => {
  it('abre só com o mesmo escritório e a mesma credencial, e percebe adulteração', async () => {
    const kms = new KmsLocal()
    const c = { escritorio_id: 'a', credencial_id: '1' }
    const pacote = await cifrar(kms, c, Buffer.from('segredo'))
    expect((await decifrar(kms, c, pacote)).toString()).toBe('segredo')
    expect(pacote.toString()).not.toContain('segredo')
    await expect(decifrar(kms, { ...c, escritorio_id: 'b' }, pacote)).rejects.toThrow()
    await expect(decifrar(kms, { ...c, credencial_id: '2' }, pacote)).rejects.toThrow()
    const mexido = JSON.parse(pacote.toString())
    mexido.dados = Buffer.from('zzzzzzz').toString('base64')
    await expect(decifrar(kms, c, Buffer.from(JSON.stringify(mexido)))).rejects.toThrow()
  })

  it('destruir a chave de um escritório não toca no outro', async () => {
    const kms = new KmsLocal()
    const a = { escritorio_id: 'a', credencial_id: '1' }
    const b = { escritorio_id: 'b', credencial_id: '1' }
    const [pa, pb] = [await cifrar(kms, a, Buffer.from('x')), await cifrar(kms, b, Buffer.from('y'))]
    await kms.destruirChave('a')
    await expect(decifrar(kms, a, pa)).rejects.toThrow()
    expect((await decifrar(kms, b, pb)).toString()).toBe('y')
  })

  it('o adaptador da AWS fala o protocolo do KMS: cria a chave uma vez, manda o contexto e abre', async () => {
    const chamadas: { alvo: string; corpo: any }[] = []
    let criada = false
    const dek = Buffer.alloc(32, 7)
    const srv = http.createServer((req, res) => {
      let t = ''
      req.on('data', (d) => (t += d))
      req.on('end', () => {
        const alvo = String(req.headers['x-amz-target']).split('.')[1]!
        const corpo = JSON.parse(t)
        chamadas.push({ alvo, corpo })
        const ok = (o: object) => res.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' }).end(JSON.stringify(o))
        const arn = 'arn:aws:kms:sa-east-1:000000000000:key/teste'
        if (alvo === 'DescribeKey') return criada ? ok({ KeyMetadata: { KeyId: 'teste', Arn: arn } }) : res.writeHead(400, { 'content-type': 'application/x-amz-json-1.1' }).end(JSON.stringify({ __type: 'NotFoundException', message: 'x' }))
        if (alvo === 'CreateKey') return (criada = true), ok({ KeyMetadata: { KeyId: 'teste', Arn: arn } })
        if (alvo === 'GenerateDataKey') return ok({ KeyId: arn, Plaintext: dek.toString('base64'), CiphertextBlob: Buffer.from(JSON.stringify(corpo.EncryptionContext)).toString('base64') })
        if (alvo === 'Decrypt') {
          const igual = Buffer.from(corpo.CiphertextBlob, 'base64').toString() === JSON.stringify(corpo.EncryptionContext)
          return igual ? ok({ KeyId: arn, Plaintext: dek.toString('base64') }) : res.writeHead(400, { 'content-type': 'application/x-amz-json-1.1' }).end(JSON.stringify({ __type: 'InvalidCiphertextException' }))
        }
        return ok({})
      })
    })
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    const cliente = new KMSClient({ region: 'sa-east-1', endpoint: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, credentials: { accessKeyId: 'teste', secretAccessKey: 'teste' }, maxAttempts: 1 })
    const kms = new KmsAws({ ambiente: 'teste', cliente })
    const c = { escritorio_id: 'esc-1', credencial_id: 'c-1' }
    const pacote = await cifrar(kms, c, Buffer.from('segredo'))
    expect((await decifrar(kms, c, pacote)).toString()).toBe('segredo')
    await expect(decifrar(kms, { ...c, escritorio_id: 'esc-2' }, pacote)).rejects.toThrow()
    await cifrar(kms, { ...c, credencial_id: 'c-2' }, Buffer.from('outro'))
    expect(chamadas.filter((x) => x.alvo === 'CreateKey')).toHaveLength(1)
    expect(chamadas.find((x) => x.alvo === 'CreateAlias')!.corpo.AliasName).toBe('alias/heild-teste-esc-1')
    expect(chamadas.find((x) => x.alvo === 'GenerateDataKey')!.corpo.EncryptionContext).toEqual(c)
    await new Promise((ok) => srv.close(ok))
  })
})

describe('receber o certificado', () => {
  it.each(['3des', 'aes256'] as const)('lê titular, validade e emissor de um A1 em %s e guarda só o cifrado', async (algoritmo) => {
    const m = montar()
    const a1 = gerarA1({ cnpj: s.cnpj, nome: 'PADARIA EXEMPLO LTDA', algoritmo })
    const c = await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha })
    expect(c).toMatchObject({ tipo: 'a1_cliente', situacao: 'a_vincular', cliente_id: 'c-1', titular_nome: 'PADARIA EXEMPLO LTDA', titular_documento: s.cnpj, emissor: 'AC TESTE HEILD', usos: 0 })
    expect(c).not.toHaveProperty('cofre_ref')
    const guardado = [...m.guarda.objetos.values()].map(String).join()
    for (const x of a1.segredos) expect(guardado).not.toContain(x)
  })

  it('recusa senha errada, arquivo que não é PFX, vencido, de outra empresa e sem CNPJ da ICP-Brasil, sem guardar nada', async () => {
    const m = montar()
    const a1 = gerarA1({ cnpj: s.cnpj })
    const enviar = (pfx: Buffer, senha: string) => codigo(m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx, senha }))
    expect(await enviar(a1.pfx, 'errada')).toBe('SENHA_INCORRETA')
    expect(await enviar(Buffer.from('não é um certificado'), 'x')).toBe('PFX_INVALIDO')
    const velho = gerarA1({ cnpj: s.cnpj, de: new Date('2024-01-01'), ate: new Date('2025-01-01') })
    expect(await enviar(velho.pfx, velho.senha)).toBe('CREDENCIAL_VENCIDA')
    const outro = gerarA1({ cnpj: '99999999000191' })
    expect(await enviar(outro.pfx, outro.senha)).toBe('TITULAR_NAO_CONFERE')
    const comum = gerarA1({ cnpj: s.cnpj, sem_icp: true })
    expect(await enviar(comum.pfx, comum.senha)).toBe('CERTIFICADO_NAO_E_ICP')
    // Emitido por quem é confiável, com o CNPJ certo, mas que não é para se apresentar.
    const recusa = (a: A1DeTeste) => m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a.pfx, senha: a.senha }).then(() => 'passou', (e: ErroCofre) => `${e.codigo}: ${e.message}`)
    for (const [como, porque] of [['autoridade', 'de uma autoridade'], ['marcado', 'de uma autoridade'], ['servidor', 'é de servidor'], ['email', 'só para outro uso']] as const) expect(await recusa(gerarA1({ cnpj: s.cnpj, como })), como).toMatch(new RegExp(`^PFX_INVALIDO: .*${porque}`))
    // Assinatura que dá para imitar não prova quem emitiu.
    for (const resumo of ['sha1', 'md5'] as const) expect(await recusa(gerarA1({ cnpj: s.cnpj, resumo })), resumo).toMatch(/^PFX_INVALIDO: .*método antigo/)
    // Com mais de um da mesma chave e nenhum bom, a frase é a do melhor deles: o que está na validade.
    expect(await recusa(gerarA1({ cnpj: '99999999000191', junto_de: { de: new Date('2024-01-01'), ate: new Date('2025-01-01') } }))).toMatch(/^TITULAR_NAO_CONFERE/)
    expect(m.guarda.objetos.size).toBe(0)
    expect(await comEscritorio(sql, s.esc, (tx) => tx`select 1 from credencial`)).toHaveLength(0)
  })

  it('de vários certificados da mesma chave, fica o que serve, e não o que dura mais', async () => {
    const m = montar()
    const ate = new Date(Date.now() + 900 * 86_400_000)
    for (const junto_de of [{ ate, como: 'servidor' }, { ate, como: 'email' }, { ate, como: 'marcado' }, { ate, de_si: true }, { ate, cnpj: '99999999000191' }] as const) {
      const a = gerarA1({ cnpj: s.cnpj, junto_de })
      const c = await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a.pfx, senha: a.senha }).catch((e: Error) => e.message)
      expect(c, JSON.stringify(junto_de)).toMatchObject({ situacao: 'a_vincular' })
      // O que ficou é o de um ano, e não o de 900 dias.
      expect(new Date((c as { valido_ate: string }).valido_ate).getTime()).toBeLessThan(ate.getTime() - 86_400_000)
    }
  })

  it('aceita o certificado da matriz para a filial (mesma raiz de CNPJ)', async () => {
    const m = montar()
    const matriz = gerarA1({ cnpj: `${s.cnpj.slice(0, 8)}000271` })
    expect((await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: matriz.pfx, senha: matriz.senha })).situacao).toBe('a_vincular')
  })

  it('o cliente só envia o da própria empresa, e o integrante não envia nenhum', async () => {
    const m = montar()
    const a1 = gerarA1({ cnpj: s.cnpj })
    const d = { tipo: 'a1_cliente' as const, pfx: a1.pfx, senha: a1.senha }
    expect(await codigo(m.cofre.depositar(doCliente(s), { ...d, cliente_id: 'c-2' }))).toBe('NEGADO')
    expect(await codigo(m.cofre.depositar(doCliente(s), { ...d, tipo: 'ecnpj_escritorio' }))).toBe('NEGADO')
    expect(await codigo(m.cofre.depositar({ escritorio_id: s.esc, origem: 'chat', ator: { tipo: 'integrante', id: 'i-contabil', nome: 'Contábil' } }, { ...d, cliente_id: s.cliente }))).toBe('NEGADO')
  })
})

describe('usar sem entregar', () => {
  it('abre a conexão com o certificado do cliente, devolve a resposta e deixa o evento na trilha', async () => {
    const m = montar()
    const { id } = await a1Ativo(m)
    const r = await m.usar(usoHttps(id) as PedidoUso<{ tipo: 'https' } & PedidoUso['uso']>)
    expect(Buffer.from((r as { corpo: Uint8Array }).corpo).toString()).toBe(`oi EMPRESA DE TESTE LTDA:${s.cnpj}`)
    const u = await m.credenciais.usos(admin, id)
    expect(u.credencial.usos).toBe(1)
    expect(u.usos[0]).toMatchObject({ por: 'Conector dfe', resultado: 'ok', conector: 'dfe', capacidade: 'nfe.distribuir', servico: 'captura', host: 'www1.nfe.fazenda.gov.br', status: 200 })
  })

  it('recusa host fora da lista, http, porta estranha, serviço fora do termo, outro cliente e conector sem política; tudo na trilha', async () => {
    const m = montar()
    const { id } = await a1Ativo(m)
    const antes = sefaz.recebidos.length
    const url = (u: string) => codigo(m.usar(usoHttps(id, { uso: { tipo: 'https', pedido: { metodo: 'GET', url: u } } })))
    for (const u of ['https://evil.exemplo/', 'http://www1.nfe.fazenda.gov.br/', 'https://www1.nfe.fazenda.gov.br:8443/', 'https://www1.nfe.fazenda.gov.br@evil.exemplo/', 'https://www1.nfe.fazenda.gov.br.evil.exemplo/', 'https://www1.nfe.fazenda.gov.br/outro', 'https://www1.nfe.fazenda.gov.br/ws?a=1', 'nada']) expect(await url(u)).toBe('HOST_NAO_PERMITIDO')
    expect(await codigo(m.usar(usoHttps(id, { capacidade: 'nfe.emitir' })))).toBe('SERVICO_NAO_AUTORIZADO')
    expect(await codigo(m.usar(usoHttps(id, { cliente_id: 'c-2' })))).toBe('CREDENCIAL_INCOMPATIVEL')
    expect(await codigo(m.usar(usoHttps(id, { conector: 'asaas', capacidade: 'bearer', uso: { tipo: 'https', pedido: { metodo: 'POST', url: 'https://api.asaas.com/eco' } } })))).toBe('CREDENCIAL_INCOMPATIVEL')
    expect(await codigo(m.usar(usoHttps(id, { conector: 'inventado' })))).toBe('HOST_NAO_PERMITIDO')
    expect(sefaz.recebidos.length).toBe(antes)
    const negados = await comEscritorio(sql, s.esc, (tx) => tx`select 1 from evento where nome = 'credencial.usar' and resultado = 'negado'`)
    expect(negados).toHaveLength(12)
  })

  it('não usa a que ainda não tem termo, a vencida nem a revogada', async () => {
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const a1 = gerarA1({ cnpj: s.cnpj })
    const c = await m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx, senha: a1.senha })
    expect(await codigo(m.usar(usoHttps(c.id)))).toBe('CREDENCIAL_REVOGADA')
    await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['captura'], termo_versao: 'v1' })
    agora = new Date(Date.now() + 400 * 86_400_000)
    expect(await codigo(m.usar(usoHttps(c.id)))).toBe('CREDENCIAL_VENCIDA')
    agora = new Date()
    await m.credenciais.revogar(admin, { credencial_id: c.id, motivo: 'cliente pediu' })
    expect(await codigo(m.usar(usoHttps(c.id)))).toBe('CREDENCIAL_REVOGADA')
  })

  it('outro escritório não enxerga nem usa a credencial', async () => {
    const m = montar()
    const { id } = await a1Ativo(m)
    const outro = await semear(sql)
    const admin2 = await pessoa(sql, outro.esc, 'u-admin', 'tela')
    expect(await codigo(m.usar(usoHttps(id, { escritorio_id: outro.esc })))).toBe('CREDENCIAL_INEXISTENTE')
    expect((await m.credenciais.listar(admin2, {})).itens).toEqual([])
    expect(await codigo(m.credenciais.usos(admin2, id))).toBe('NAO_ENCONTRADO')
    expect(await codigo(m.credenciais.revogar(admin2, { credencial_id: id, motivo: 'x' }))).toBe('NAO_ENCONTRADO')
    const outroCliente = doCliente(s, 'c-2')
    expect((await m.credenciais.listar(outroCliente, {})).itens).toEqual([])
    expect(await codigo(m.credenciais.revogar(outroCliente, { credencial_id: id, motivo: 'x' }))).toBe('NAO_ENCONTRADO')
  })
})

describe('token, chave e OAuth', () => {
  const chave = 'chave-muito-secreta-123'
  async function token(m: ReturnType<typeof montar>, campos: Record<string, string>, tipo: 'token_api' | 'oauth' = 'token_api') {
    const c = await m.cofre.depositar(admin, { tipo, destino: 'asaas', campos })
    await m.credenciais.vincular(admin, { credencial_id: c.id, servicos_autorizados: ['cobranca'], termo_versao: 'v1' })
    return c.id
  }
  const pedir = (m: ReturnType<typeof montar>, id: string, caminho: string, capacidade: string, extra: object = {}) =>
    m.usar({ escritorio_id: s.esc, credencial_id: id, conector: 'asaas', capacidade, conexao_id: 'cx-asaas', cliente_id: null, uso: { tipo: 'https', pedido: { metodo: 'POST', url: `https://api.asaas.com${caminho}`, ...extra } } })

  it('põe o segredo onde o fornecedor pede, e o eco dele volta sem a chave', async () => {
    const m = montar()
    const id = await token(m, { token: chave })
    const formas: [string, (p: any) => string][] = [
      ['bearer', (p) => p.cabecalhos.authorization],
      ['cabecalho', (p) => p.cabecalhos['x-api-key']],
      ['query', (p) => p.caminho],
      ['formulario', (p) => p.corpo.toString()],
    ]
    for (const [f, ler] of formas) {
      const r = await pedir(m, id, '/eco', f)
      expect(ler(asaas.recebidos.at(-1))).toContain(chave)
      expect(Buffer.from(r.corpo).toString() + JSON.stringify(r.cabecalhos)).not.toContain(chave)
      expect(Buffer.from(r.corpo).toString()).toContain('[removido]')
    }
  })

  it('troca o token de OAuth dentro do cofre, guarda pelo prazo e regrava o refresh que girou', async () => {
    const kms = new KmsLocal()
    const m = montar({ kms })
    const id = await token(m, { client_id: 'cid', client_secret: 'segredo-do-cliente', refresh_token: 'antigo-abcdefgh' }, 'oauth')
    const antes = tokensEmitidos
    await pedir(m, id, '/eco', 'renovacao')
    await pedir(m, id, '/eco', 'renovacao')
    expect(tokensEmitidos).toBe(antes + 1)
    expect(asaas.recebidos.filter((p) => p.caminho === '/token').at(-1)!.corpo.toString()).toContain('refresh_token=antigo-abcdefgh')
    // Um cofre novo (processo reiniciado) lê o refresh novo do cifrado.
    const reiniciado = montar({ guarda: m.guarda, kms })
    await pedir(reiniciado, id, '/eco', 'renovacao')
    expect(asaas.recebidos.filter((p) => p.caminho === '/token').at(-1)!.corpo.toString()).toContain('refresh_token=renovado-abcdefgh')
    expect(await codigo(pedir(m, id, '/eco', 'renovacao_recusada'))).toBe('CREDENCIAL_RECUSADA')
  })

  it('não segue redirecionamento e respeita tempo e tamanho', async () => {
    const m = montar()
    const id = await token(m, { token: chave })
    expect((await pedir(m, id, '/longe', 'bearer')).status).toBe(302)
    expect(await codigo(pedir(m, id, '/lento', 'bearer', { tempo_ms: 200 }))).toBe('TEMPO_ESGOTADO')
    expect(await codigo(pedir(m, id, '/grande', 'bearer', { max_bytes: 1000 }))).toBe('RESPOSTA_GRANDE_DEMAIS')
  })

  it('confere a assinatura de um webhook', async () => {
    const m = montar()
    const id = await token(m, { segredo: 'segredo-do-webhook' })
    const mensagem = Buffer.from('{"a":1}')
    const certa = createHmac('sha256', 'segredo-do-webhook').update(mensagem).digest('hex')
    const conferir = (assinatura: string) => m.usar({ escritorio_id: s.esc, credencial_id: id, conector: 'asaas', capacidade: 'webhook', conexao_id: 'cx-asaas', cliente_id: null, uso: { tipo: 'verificar_hmac', mensagem, assinatura } })
    expect(await conferir(certa)).toEqual({ confere: true })
    expect(await conferir(certa.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')))).toEqual({ confere: false })
    expect(await conferir('00')).toEqual({ confere: false })
  })
})

describe('ciclo de vida', () => {
  it('trocar substitui a antiga; a faxina apaga o cifrado do que não vale mais', async () => {
    let dias = 0
    const m = montar({ agora: () => daquiA(dias) })
    const velho = await a1Ativo(m)
    const novo = await a1Ativo(m)
    const { itens } = await m.credenciais.listar(admin, { cliente_id: s.cliente })
    expect(itens.map((c) => [c.id, c.situacao, c.versao])).toEqual([[novo.id, 'ativa', 2], [velho.id, 'substituida', 1]])
    expect(m.guarda.objetos.size).toBe(2)
    // A antiga só vai embora depois que a nova funcionar uma vez: até lá a troca pode ser desfeita.
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    await m.usar(usoHttps(novo.id))
    // HTTP 200 não basta: só quem leu a resposta sabe se o órgão aceitou o certificado.
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    await m.cofre.confirmar({ escritorio_id: s.esc, credencial_id: novo.id, conector: 'dfe', capacidade: 'nfe.distribuir' }, CHAMADORES.worker)
    await m.cofre.faxina()
    expect(m.guarda.objetos.size).toBe(2)
    // E nem então na hora: sete dias depois de sair de uso.
    dias = 8
    await m.cofre.faxina()
    expect([...m.guarda.objetos.keys()]).toEqual([`${s.esc}/${novo.id}`])
    // Repetir o vínculo não gera segunda rotação.
    await m.credenciais.vincular(admin, { credencial_id: novo.id, servicos_autorizados: ['captura'], termo_versao: 'v1' })
    const ev = await comEscritorio(sql, s.esc, (tx) => tx`select nome from evento where nome in ('credencial.vincular', 'credencial.rotacionar') order by seq`)
    expect(ev.map((e) => e.nome)).toEqual(['credencial.vincular', 'credencial.rotacionar'])
  })

  it('avisa em 30, 15 e 5 dias, uma vez cada, e marca a vencida', async () => {
    const vence = new Date(Date.now() + 100 * 86_400_000)
    let agora = new Date()
    const m = montar({ agora: () => agora })
    const { id } = await a1Ativo(m, gerarA1({ cnpj: s.cnpj, ate: vence }))
    const em = async (dias: number) => {
      agora = new Date(vence.getTime() - dias * 86_400_000 + 3_600_000)
      return m.rotina.rondaDeValidade(s.esc)
    }
    expect(await em(40)).toEqual({ vencidas: 0, avisos: 0 })
    expect(await em(30)).toEqual({ vencidas: 0, avisos: 1 })
    expect(await em(29)).toEqual({ vencidas: 0, avisos: 0 })
    expect(await em(15)).toEqual({ vencidas: 0, avisos: 1 })
    expect(await em(4)).toEqual({ vencidas: 0, avisos: 1 })
    expect(await em(3)).toEqual({ vencidas: 0, avisos: 0 })
    expect(await em(0)).toEqual({ vencidas: 1, avisos: 0 })
    expect(await em(0)).toEqual({ vencidas: 0, avisos: 0 })
    expect((await m.credenciais.listar(admin, {})).itens.find((c) => c.id === id)!.situacao).toBe('vencida')
    const avisos = await comEscritorio(sql, s.esc, (tx) => tx`select titulo from notificacao order by criado_em, titulo`)
    expect(avisos).toHaveLength(4)
  })
})

describe('o fio entre o worker e o cofre', () => {
  it('leva o pedido e a resposta sem mudar nada, só com o token de serviço', async () => {
    const m = montar()
    const { id } = await a1Ativo(m)
    const token = 'token-de-servico-de-teste-com-mais-de-32'
    const srv = http.createServer((req, res) => {
      let t = ''
      req.on('data', (d) => (t += d))
      req.on('end', async () => {
        const quem = chamadorDoToken(req.headers.authorization, { worker: token })
        if (!quem) return res.writeHead(401).end('{}')
        const r = await atenderUso(m.cofre, JSON.parse(t), quem)
        res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.corpo))
      })
    })
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
    const remoto = new CofreRemoto({ url, token })
    const p = usoHttps(id) as PedidoUso<any>
    const r = (await remoto.usar(p)) as { status: number; corpo: Uint8Array }
    expect(r.status).toBe(200)
    expect(Buffer.from(r.corpo).toString()).toContain(s.cnpj)
    expect(await codigo(remoto.usar({ ...p, capacidade: 'nfe.emitir' }))).toBe('SERVICO_NAO_AUTORIZADO')
    expect(await codigo(new CofreRemoto({ url, token: 'x'.repeat(40) }).usar(p))).toBe('COFRE_INDISPONIVEL')
    expect(chamadorDoToken('Bearer curto', { worker: 'curto' })).toBeNull()
    expect((await atenderUso(m.cofre, { ...p, obter: true }, CHAMADORES.worker)).status).toBe(400)
    await new Promise((ok) => srv.close(ok))
  })
})

describe('o segredo não vaza', () => {
  it('nenhum erro, evento, linha do banco, saída de log ou resposta traz a chave, a senha ou o token', async () => {
    const saida: string[] = []
    const originais = { o: process.stdout.write, e: process.stderr.write }
    const capturar = (d: unknown) => (saida.push(String(d)), true)
    process.stdout.write = capturar as never
    process.stderr.write = capturar as never
    const tudo: string[] = []
    const guardar = async (p: Promise<unknown>) => tudo.push(await p.then((r) => JSON.stringify(r) + (r && typeof r === 'object' && 'corpo' in r ? Buffer.from(r.corpo as Uint8Array).toString() : ''), (e) => `${e.stack} ${JSON.stringify(e)} ${JSON.stringify(e.cause ?? null)}`))
    const chave = 'chave-de-api-ultrassecreta'
    const a1 = gerarA1({ cnpj: s.cnpj })
    try {
      const m = montar()
      await guardar(m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx, senha: `${a1.senha}x` }))
      await guardar(m.cofre.depositar(doCliente(s), { tipo: 'a1_cliente', pfx: a1.pfx.subarray(0, 900), senha: a1.senha }))
      const { id } = await a1Ativo(m, a1)
      await guardar(m.usar(usoHttps(id)))
      await guardar(m.usar(usoHttps(id, { capacidade: 'nfe.emitir' })))
      await guardar(m.usar(usoHttps(id, { capacidade: 'nfe.ciencia', uso: { tipo: 'assinar_evento_nfe', evento: { nome: 'ciencia', chave: 'torta', justificativa: null } } })))
      await guardar(m.usar(usoHttps(id, { uso: { tipo: 'https', pedido: { metodo: 'GET', url: 'https://www1.nfe.fazenda.gov.br/' } } })))
      const t = await m.cofre.depositar(admin, { tipo: 'token_api', destino: 'asaas', campos: { token: chave } })
      await m.credenciais.vincular(admin, { credencial_id: t.id, servicos_autorizados: ['cobranca'], termo_versao: 'v1' })
      const uso = (caminho: string) => m.usar({ escritorio_id: s.esc, credencial_id: t.id, conector: 'asaas', capacidade: 'dois', conexao_id: 'cx-asaas', cliente_id: null, uso: { tipo: 'https', pedido: { metodo: 'GET', url: `https://api.asaas.com${caminho}`, tempo_ms: 200 } } })
      await guardar(uso('/eco'))
      await guardar(uso('/lento'))
      await guardar(m.credenciais.listar(admin, {}))
      await guardar(m.credenciais.usos(admin, id))
      // Servidor que não confia no certificado, e cofre com o cifrado estragado.
      m.guarda.objetos.set(`${s.esc}/${id}`, Buffer.from('{"v":1}'))
      await guardar(m.usar(usoHttps(id)))
    } finally {
      process.stdout.write = originais.o
      process.stderr.write = originais.e
    }
    const banco = await sql`select (select string_agg(e::text, ' ') from evento e where escritorio_id = ${s.esc}) as eventos, (select string_agg(c::text, ' ') from credencial c where escritorio_id = ${s.esc}) as credenciais, (select string_agg(n::text, ' ') from notificacao n where escritorio_id = ${s.esc}) as avisos, (select string_agg(u::text, ' ') from credencial_uso u where escritorio_id = ${s.esc}) as usos`
    const mundo = [tudo.join('\n'), saida.join('\n'), JSON.stringify(banco)].join('\n')
    expect(tudo).toHaveLength(11)
    for (const x of [...a1.segredos, chave, Buffer.from(chave).toString('base64'), 'BEGIN RSA PRIVATE KEY', 'BEGIN PRIVATE KEY']) expect(mundo).not.toContain(x)
  })

  it('o cofre não tem método que devolva segredo, nem para quem está no mesmo processo', () => {
    const kms = new KmsLocal(Buffer.alloc(32, 'M'))
    const m = montar({ kms })
    const metodos = Object.getOwnPropertyNames(Object.getPrototypeOf(m.cofre)).filter((n) => n !== 'constructor')
    // Os que abrem, executam e montam com o segredo são `#`: não existem para quem está de fora.
    expect(metodos.sort()).toEqual(['anunciar', 'autorizar', 'cartaoServe', 'confirmar', 'dadosDoUso', 'depositar', 'faxina', 'fechar', 'fecharPendentes', 'insistir', 'perguntaServe', 'recusar', 'usar'])
    for (const x of [kms, m.cofre]) for (const texto of [JSON.stringify(Object.keys(x)), inspect(x, { depth: 8, showHidden: true })]) expect(texto).not.toMatch(/M{8}|4d 4d 4d|77, *77, *77/)
    expect(JSON.stringify(kms)).toBe('{"nome":"local","destruidas":{}}')
  })
})
