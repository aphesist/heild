import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { buscadorSeguro, enderecoPublico } from '../src/busca-segura.ts'
import { configuracaoDoAmbiente } from '../src/index.ts'
import { lerEscopo } from '../src/escopos.ts'
import { fornecedorDoRetorno } from '../src/fornecedores.ts'
import { limpar, umaLinha } from '../src/texto.ts'

describe('busca do documento do aplicativo (SSRF)', () => {
  it('só endereço público', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'nada']) expect(enderecoPublico(ip), ip).toBe(false)
    for (const ip of ['8.8.8.8', '160.79.104.10', '2606:4700::1111', '2001:4860:4860::8888']) expect(enderecoPublico(ip), ip).toBe(true)
  })

  it('recusa antes de conectar: outro esquema, porta, usuário, IP e nome que resolve para dentro', async () => {
    let conexoes = 0
    const dentro = createServer((_req, res) => (conexoes++, res.end('{}')))
    await new Promise<void>((ok) => dentro.listen(0, '127.0.0.1', ok))
    const buscar = buscadorSeguro({ resolver: async (nome) => (nome === 'misto.exemplo' ? [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]) })
    for (const u of ['http://claude.ai/c.json', 'https://claude.ai:8443/c.json', 'https://a:b@claude.ai/c.json', 'https://127.0.0.1/c.json', 'https://[::1]/c.json', 'https://2130706433/c.json', 'https://claude.ai/c.json', 'https://misto.exemplo/c.json', 'file:///etc/passwd']) await expect(buscar(u), u).rejects.toThrow()
    expect(conexoes).toBe(0)
    await new Promise((ok) => dentro.close(ok))
  })
})

describe('configuração', () => {
  const producao = { demonstracao: false, foraDoLocal: true, porta: 8787, supabaseUrl: 'https://x.supabase.co', proxiesDeclarados: true }
  const segredo = 'x'.repeat(40)
  it('fora da demonstração, sem endereço ou segredo o MCP não sobe, e valor fraco derruba', () => {
    expect(configuracaoDoAmbiente(producao, {})).toBeNull()
    expect(configuracaoDoAmbiente(producao, { HEILD_MCP_URL_PUBLICA: 'https://api.exemplo.com.br' })).toBeNull()
    for (const url of ['http://api.exemplo.com.br', 'https://api.exemplo.com.br/v1']) expect(() => configuracaoDoAmbiente(producao, { HEILD_MCP_URL_PUBLICA: url, HEILD_MCP_SEGREDO: segredo })).toThrow()
    expect(() => configuracaoDoAmbiente(producao, { HEILD_MCP_URL_PUBLICA: 'https://api.exemplo.com.br', HEILD_MCP_SEGREDO: 'curto' })).toThrow()
    expect(configuracaoDoAmbiente(producao, { HEILD_MCP_URL_PUBLICA: 'https://api.exemplo.com.br/', HEILD_MCP_SEGREDO: segredo })).toMatchObject({ recurso: 'https://api.exemplo.com.br/mcp/aberto', aplicativoLocal: false })
  })
  const certo = { HEILD_MCP_URL_PUBLICA: 'https://api.exemplo.com.br', HEILD_MCP_SEGREDO: segredo }
  it('sem dizer quais são os proxies (ou que não há), o MCP não sobe fora da demonstração', () => {
    expect(configuracaoDoAmbiente({ ...producao, proxiesDeclarados: false }, certo)).toBeNull()
    expect(configuracaoDoAmbiente({ ...producao, demonstracao: true, foraDoLocal: false, proxiesDeclarados: false }, {})).not.toBeNull()
  })
  it('o segredo do repositório não vale fora do ambiente local, nem na demonstração', () => {
    const local = configuracaoDoAmbiente({ ...producao, demonstracao: true, foraDoLocal: false }, {})!.segredo
    const demonstracao = { ...producao, demonstracao: true }
    expect(configuracaoDoAmbiente(demonstracao, {})).toBeNull()
    // Nem o dos outros dois, nem só espaço.
    for (const o of [demonstracao, producao]) for (const s of [local, 'segredo-local-de-desenvolvimento-nao-usar-fora-daqui', 'segredo-local-dos-cartoes-nao-usar-fora-daqui', ` ${local} `, ' '.repeat(40)]) expect(() => configuracaoDoAmbiente(o, { ...certo, HEILD_MCP_SEGREDO: s }), s).toThrow('HEILD_MCP_SEGREDO')
    expect(configuracaoDoAmbiente(demonstracao, { HEILD_MCP_SEGREDO: segredo })).toMatchObject({ segredo })
  })
  it('número malformado derruba a subida, dizendo a variável e nunca o valor', () => {
    for (const nome of ['HEILD_MCP_LIMITE_ENDERECO', 'HEILD_MCP_LIMITE_CONEXAO', 'HEILD_MCP_LIMITE_ESCRITORIO', 'HEILD_MCP_PROPOSTAS_PENDENTES', 'HEILD_MCP_REGISTROS_MAXIMO'])
      for (const v of ['', 'muitas', '0', '-5', '1.5', '1e3', '120 por minuto', '999999999', 'NaN', 'Infinity']) expect(() => configuracaoDoAmbiente(producao, { ...certo, [nome]: v }), `${nome}=${v}`).toThrow(nome)
    expect(configuracaoDoAmbiente(producao, { ...certo, HEILD_MCP_LIMITE_CONEXAO: '77' })).toMatchObject({ porConexaoMinuto: 77, porEscritorioMinuto: 600 })
    let mensagem = ''
    try {
      configuracaoDoAmbiente(producao, { ...certo, HEILD_MCP_SEGREDO: 'segredo-curto' })
    } catch (e) {
      mensagem = (e as Error).message
    }
    expect(mensagem).toContain('HEILD_MCP_SEGREDO')
    expect(mensagem).not.toContain('segredo-curto')
  })
  it('aplicativo da própria máquina só registra na demonstração', () => {
    expect(fornecedorDoRetorno('http://127.0.0.1:9000/cb', false)).toBeNull()
    expect(fornecedorDoRetorno('http://127.0.0.1:9000/cb', true)?.id).toBe('local')
  })
})

describe('texto e escopo', () => {
  it('tira o que esconde instrução e preserva o português', () => {
    expect(umaLinha('Ação\n\n é\u200b \u202eJoão\u0000', 80)).toBe('Ação é João')
    expect(limpar({ a: ['x\u{E0041}y', 1, null], 'b\u200b': true })).toEqual({ a: ['xy', 1, null], b: true })
    expect(umaLinha('a'.repeat(50), 10)).toHaveLength(10)
  })
  it('escopo desconhecido junto de um conhecido é ignorado; sozinho, é erro', () => {
    expect(lerEscopo('leitura:fiscal inventado')).toEqual({ setores: ['fiscal'], propor: false })
    expect(lerEscopo('inventado')).toBeNull()
    expect(lerEscopo('offline_access')).toEqual({ setores: null, propor: true })
  })
})
