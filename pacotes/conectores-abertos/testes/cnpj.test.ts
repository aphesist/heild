import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { conteudoDoZip, registros } from '../src/cnpj/arquivo.ts'
import { lerListagem, baixar } from '../src/cnpj/baixar.ts'
import { carregar } from '../src/cnpj/carga.ts'
import { consultarBase, estabelecimentosDaRaiz } from '../src/cnpj/consulta.ts'
import { ARQUIVOS_DO_MES } from '../src/cnpj/leiaute.ts'
import { CachePostgres } from '../src/nucleo/cache.ts'
import { URL_ADMIN } from './preparar.ts'

// Dados inventados, no leiaute da Receita. Nenhuma empresa nem pessoa de verdade.
const csv = (linhas: string[][]) => Buffer.from(linhas.map((l) => l.map((c) => `"${c.replace(/"/g, '""')}"`).join(';')).join('\n') + '\n', 'latin1')

/** Zip de uma entrada, com diretório central. `descritor`: CRC e tamanhos zerados no cabeçalho local. */
function zip(conteudo: Buffer, o: { crc?: number; descritor?: boolean } = {}) {
  const nome = Buffer.from('DADOS')
  const dados = deflateRawSync(conteudo)
  const crc = (o.crc ?? crc32(conteudo)) >>> 0
  const cab = Buffer.alloc(30)
  cab.writeUInt32LE(0x04034b50, 0)
  cab.writeUInt16LE(o.descritor ? 8 : 0, 6)
  cab.writeUInt16LE(8, 8)
  if (!o.descritor) {
    cab.writeUInt32LE(crc, 14)
    cab.writeUInt32LE(dados.length, 18)
    cab.writeUInt32LE(conteudo.length, 22)
  }
  cab.writeUInt16LE(nome.length, 26)
  const entrada = Buffer.alloc(46)
  entrada.writeUInt32LE(0x02014b50, 0)
  entrada.writeUInt32LE(crc, 16)
  entrada.writeUInt16LE(nome.length, 28)
  const fim = Buffer.alloc(22)
  fim.writeUInt32LE(0x06054b50, 0)
  fim.writeUInt32LE(30 + nome.length + dados.length, 16)
  return Buffer.concat([cab, nome, dados, entrada, nome, fim])
}

const estab = (basico: string, ordem: string, dv: string, o: Partial<Record<'fantasia' | 'situacao' | 'email' | 'logradouro', string>> = {}) => [
  basico, ordem, dv, ordem === '0001' ? '1' : '2', o.fantasia ?? '', o.situacao ?? '02', '20200101', '00', '', '', '20150310', '6920601', '8211300,6920602', 'RUA', o.logradouro ?? 'DAS FLORES', '10', '', 'CENTRO', '90000000', 'RS', '8801', '51', '30000000', '', '', '', '', o.email ?? '', '', '00000000',
]

const MES: Record<string, string[][]> = {
  'Cnaes.zip': [['6920601', 'Atividades de contabilidade'], ['6920602', 'Consultoria contábil'], ['8211300', 'Apoio administrativo']],
  'Municipios.zip': [['8801', 'PORTO ALEGRE']],
  'Naturezas.zip': [['2062', 'Sociedade Empresária Limitada']],
  'Qualificacoes.zip': [['49', 'Sócio-Administrador']],
  'Motivos.zip': [['00', 'SEM MOTIVO']],
  'Paises.zip': [['105', 'BRASIL']],
  'Empresas0.zip': [['11222333', 'CONTAS "EXEMPLO"; LTDA', '2062', '49', '1500,50', '01', ''], ['12ABC345', 'ALFA NUMÉRICA LTDA', '2062', '49', '0,00', '03', '']],
  'Estabelecimentos0.zip': [
    estab('11222333', '0001', '81', { fantasia: 'Exemplo', email: 'CONTATO@EXEMPLO.INVALID', logradouro: 'SÃO JOÃO; FUNDOS\nSALA "A" \\ B\t2' }),
    estab('11222333', '0002', '62', { situacao: '08' }),
    estab('12ABC345', '01DE', '35'),
    ['linha', 'torta'],
  ],
  'Socios0.zip': [['11222333', '2', 'PESSOA DE EXEMPLO', '***000000**', '49', '20150310', '', '***000000**', '', '00', '5']],
  'Simples.zip': [['11222333', 'S', '20150310', '00000000', 'N', '00000000', '00000000']],
}

let pasta: string
let sql: postgres.Sql
let arquivos: string[]
const escrever = (nome: string, linhas: string[][], dir = pasta) => {
  const p = path.join(dir, nome)
  writeFileSync(p, zip(csv(linhas)))
  return p
}

beforeAll(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'cnpj-'))
  sql = postgres(URL_ADMIN, { onnotice: () => {}, max: 3 })
  arquivos = ARQUIVOS_DO_MES.map((n) => escrever(n, MES[n] ?? []))
})
afterAll(async () => {
  await sql.end()
  rmSync(pasta, { recursive: true, force: true })
})

const tudo = async (g: AsyncIterable<string[]>) => {
  const r = []
  for await (const x of g) r.push(x)
  return r
}
async function* pedacos(b: Buffer, n: number) {
  for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n)
}

describe('leitura do arquivo', () => {
  it('o CSV sai igual seja qual for o corte dos pedaços', async () => {
    const texto = Buffer.from('"a;b";"c\nd";"e""f";"g "h" i";""\r\n"j";"ç";k;;\n', 'latin1')
    const esperado = [['a;b', 'c\nd', 'e"f', 'g "h" i', ''], ['j', 'ç', 'k', '', '']]
    for (const n of [1, 2, 3, 7, 1000]) expect(await tudo(registros(pedacos(texto, n)))).toEqual(esperado)
  })
  it('recusa zip com CRC errado', async () => {
    const p = path.join(pasta, 'ruim.zip')
    writeFileSync(p, zip(csv([['1', '2']]), { crc: 123 }))
    await expect(tudo(registros(conteudoDoZip(p)))).rejects.toThrow('CRC')
  })
  it('com descritor de dados (bit 3), o CRC vem do diretório central e também é conferido', async () => {
    const p = path.join(pasta, 'descritor.zip')
    writeFileSync(p, zip(csv([['1', '2']]), { descritor: true }))
    expect(await tudo(registros(conteudoDoZip(p)))).toEqual([['1', '2']])
    writeFileSync(p, zip(csv([['1', '2']]), { descritor: true, crc: 123 }))
    await expect(tudo(registros(conteudoDoZip(p)))).rejects.toThrow('CRC')
    writeFileSync(p, zip(csv([['1', '2']])).subarray(0, 40))
    await expect(tudo(registros(conteudoDoZip(p)))).rejects.toThrow('incompleto')
  })
})

describe('carga e consulta', () => {
  it('sem carga, a base diz que não existe', async () => {
    expect(await consultarBase(sql, '11222333000181', 'basica')).toEqual({ versao: null, cadastro: null })
  })

  it('mês incompleto não é publicado', async () => {
    const r = await carregar(sql, { mes: '2026-11', arquivos: arquivos.slice(0, 3) })
    expect(r.publicada).toBe(false)
    expect((await sql`select 1 from fontes.cnpj_versao`).length).toBe(0)
  })

  it('retoma do último lote confirmado depois de uma queda, sem repetir linha', async () => {
    let lotes = 0
    const queda = carregar(sql, {
      mes: '2026-12',
      arquivos,
      lote: 1,
      aposLote: (a) => {
        if (a === 'Estabelecimentos0.zip' && ++lotes === 2) throw new Error('queda')
      },
    })
    await expect(queda).rejects.toThrow('queda')
    const [p] = await sql`select linhas, concluido_em from fontes.cnpj_carga where arquivo = 'Estabelecimentos0.zip'`
    expect(p).toMatchObject({ concluido_em: null })
    expect(Number(p!.linhas)).toBe(2)

    const r = await carregar(sql, { mes: '2026-12', arquivos, lote: 1 })
    expect(r.publicada).toBe(true)
    expect(r.arquivos.map((a) => a.arquivo)).not.toContain('Cnaes.zip')
    expect((await sql`select count(*)::int as n from fontes.cnpj_estabelecimento`)[0]!.n).toBe(3)
    expect(r.arquivos.find((a) => a.arquivo === 'Estabelecimentos0.zip')).toMatchObject({ descartadas: 1 })
  })

  it('consulta por CNPJ, com os nomes dos códigos e o nível pedido', async () => {
    const { versao, cadastro } = await consultarBase(sql, '11222333000181', 'empresa')
    expect(versao).toEqual({ mes: '2026-12', amostra: false })
    expect(cadastro).toMatchObject({
      razao_social: 'CONTAS "EXEMPLO"; LTDA',
      nome_fantasia: 'Exemplo',
      situacao: { codigo: '02', descricao: 'ATIVA' },
      data_inicio: '2015-03-10',
      natureza: { codigo: '2062', descricao: 'Sociedade Empresária Limitada' },
      porte: 'MICRO EMPRESA',
      capital_social: '1500.50',
      cnae_principal: { codigo: '6920601', descricao: 'Atividades de contabilidade' },
      endereco: { logradouro: 'RUA SÃO JOÃO; FUNDOS\nSALA "A" \\ B\t2', municipio: 'PORTO ALEGRE', uf: 'RS' },
      email: 'contato@exemplo.invalid',
      telefone: '51 30000000',
      simples: true,
      mei: false,
      socios: [{ nome: 'PESSOA DE EXEMPLO', qualificacao: { descricao: 'Sócio-Administrador' } }],
      cnaes_secundarios: [{ codigo: '8211300' }, { codigo: '6920602', descricao: 'Consultoria contábil' }],
    })
    expect((await consultarBase(sql, '11222333000181', 'basica')).cadastro!.socios).toBeUndefined()
    expect((await consultarBase(sql, '12ABC34501DE35', 'basica')).cadastro!.razao_social).toBe('ALFA NUMÉRICA LTDA')
    expect((await estabelecimentosDaRaiz(sql, '12ABC345', '', 1)).map((e) => e.cnpj)).toEqual(['12ABC34501DE35'])
    expect((await consultarBase(sql, '11222333000999', 'basica')).cadastro).toBeNull()
  })

  it('lista os estabelecimentos da raiz, paginados', async () => {
    expect((await estabelecimentosDaRaiz(sql, '11222333', '', 1)).map((e) => e.cnpj)).toEqual(['11222333000181', '11222333000262'])
    expect((await estabelecimentosDaRaiz(sql, '11222333', '0001', 1)).map((e) => e.situacao)).toEqual(['BAIXADA'])
  })

  it('o mês seguinte substitui a base inteira; o mesmo mês não recarrega', async () => {
    expect((await carregar(sql, { mes: '2026-12', arquivos })).arquivos).toEqual([])
    const outra = mkdtempSync(path.join(tmpdir(), 'cnpj2-'))
    try {
      const novos = ARQUIVOS_DO_MES.map((n) => escrever(n, n === 'Estabelecimentos0.zip' ? [estab('11222333', '0001', '81', { fantasia: 'Novo nome' })] : (MES[n] ?? []), outra))
      await carregar(sql, { mes: '2027-01', arquivos: novos })
    } finally {
      rmSync(outra, { recursive: true, force: true })
    }
    expect((await consultarBase(sql, '11222333000181', 'basica'))).toMatchObject({ versao: { mes: '2027-01' }, cadastro: { nome_fantasia: 'Novo nome' } })
    expect((await consultarBase(sql, '11222333000262', 'basica')).cadastro).toBeNull()
  })

  it('a API (api_executor) só lê a base e não grava; o navegador nem vê o esquema', async () => {
    await sql.begin(async (tx) => {
      await tx`set local role api_executor`
      await expect(tx.savepoint((s) => s`delete from fontes.cnpj_empresa`)).rejects.toThrow(/permission denied/)
    })
    for (const papel of ['anon', 'authenticated'])
      await sql.begin(async (tx) => {
        await tx.unsafe(`set local role ${papel}`)
        await expect(tx.savepoint((s) => s`select 1 from fontes.cnpj_empresa`)).rejects.toThrow(/permission denied/)
      })
  })

  it('o cache no Postgres grava e lê como api_executor', async () => {
    const c = new CachePostgres(sql)
    const g = { dados: [{ a: 'ç' }], obtido_em: '2026-12-22T10:00:00.000Z', expira_em: '2026-12-23T10:00:00.000Z' }
    await c.gravar('f', 'k', g)
    await c.gravar('f', 'k', g)
    expect(await c.ler('f', 'k')).toEqual(g)
    expect(await c.ler('f', 'x')).toBeNull()
  })
})

describe('carga com arquivo ruim', () => {
  const comArquivos = async (troca: Record<string, string[][]>, f: (arquivos: string[], dir: string) => Promise<void>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cnpj3-'))
    try {
      await f(ARQUIVOS_DO_MES.map((n) => escrever(n, troca[n] ?? MES[n] ?? [], dir)), dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const tortas = Array.from({ length: 6 }, () => ['linha', 'torta'])
  const versao = async () => (await sql`select mes from fontes.cnpj_versao`)[0]!.mes

  it('arquivo reprovado pelo leiaute reprova de novo na segunda rodada e não é publicado', async () => {
    await comArquivos({ 'Estabelecimentos0.zip': [estab('11222333', '0001', '81'), ...tortas] }, async (arquivos) => {
      for (const rodada of [1, 2]) await expect(carregar(sql, { mes: '2027-02', arquivos, lote: 2 }), `rodada ${rodada}`).rejects.toThrow('fora do leiaute')
    })
    const [p] = await sql`select concluido_em, descartadas from fontes.cnpj_carga where mes = '2027-02' and arquivo = 'Estabelecimentos0.zip'`
    expect(p).toMatchObject({ concluido_em: null })
    expect(Number(p!.descartadas)).toBe(6)
    expect(await versao()).toBe('2027-01')
  })

  it('arquivo trocado no mesmo mês recomeça o preparo em vez de emendar', async () => {
    await comArquivos({}, async (arquivos) => {
      const ditos: string[] = []
      const r = await carregar(sql, { mes: '2027-02', arquivos, dizer: (m) => ditos.push(m) })
      expect(r.publicada).toBe(true)
      expect(ditos[0]).toContain('recomeça do zero')
      expect((await sql`select count(*)::int as n from fontes.cnpj_estabelecimento`)[0]!.n).toBe(3)
    })
  })

  it('poucas chaves repetidas são removidas na publicação; muitas param a carga', async () => {
    const empresa = MES['Empresas0.zip']![0]!
    await comArquivos({ 'Empresas0.zip': Array.from({ length: 8 }, () => empresa) }, async (arquivos) => {
      await expect(carregar(sql, { mes: '2027-03', arquivos })).rejects.toThrow('chave repetida')
    })
    expect(await versao()).toBe('2027-02')
    await comArquivos({ 'Empresas0.zip': [...MES['Empresas0.zip']!, empresa] }, async (arquivos) => {
      const r = await carregar(sql, { mes: '2027-03', arquivos, recomecar: true })
      expect(r).toMatchObject({ publicada: true, duplicadas: 1 })
    })
    expect((await sql`select count(*)::int as n from fontes.cnpj_empresa`)[0]!.n).toBe(2)
  })
})

describe('carga: o que ficou no preparo não contamina a publicação', () => {
  const nomes = (n: string) => Array.from({ length: 10 }, (_, i) => [`5000000${i}`, `EMPRESA ${n === 'ruim' && i === 3 ? '0' : i}`, '2062', '49', '0,00', '01', ''])
  const pasta2 = () => mkdtempSync(path.join(tmpdir(), 'cnpj4-'))
  const conjunto = (dir: string, empresas: string[][]) => ARQUIVOS_DO_MES.map((n) => escrever(n, n === 'Empresas0.zip' ? empresas : (MES[n] ?? []), dir))
  const razoes = async () => (await sql`select razao_social from fontes.cnpj_empresa order by cnpj_basico`).map((l) => l.razao_social as string)

  it('linha de arquivo corrompido não sobrevive ao arquivo baixado de novo', async () => {
    const dir = pasta2()
    try {
      const arquivos = conjunto(dir, nomes('bom'))
      const alvo = path.join(dir, 'Empresas0.zip')
      const tamanho = statSync(alvo).size
      // Um byte trocado: o mesmo tamanho e o mesmo CRC no diretório central.
      writeFileSync(alvo, zip(csv(nomes('ruim')), { crc: crc32(csv(nomes('bom'))) }))
      expect(statSync(alvo).size).toBe(tamanho)
      await expect(carregar(sql, { mes: '2028-01', arquivos, lote: 4 })).rejects.toThrow('CRC')
      escrever('Empresas0.zip', nomes('bom'), dir)
      expect((await carregar(sql, { mes: '2028-01', arquivos, lote: 4 })).publicada).toBe(true)
      expect(await razoes()).toContain('EMPRESA 3')
      expect((await razoes()).filter((r) => r === 'EMPRESA 0')).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('amostra não publicada não vira base completa, e `--recomecar` refaz mês publicado', async () => {
    const dir = pasta2()
    try {
      const arquivos = conjunto(dir, nomes('bom'))
      const parcial = arquivos.filter((a) => a.endsWith('Empresas0.zip'))
      // Sem publicar: o preparo de amostra (3 linhas, arquivo dado por concluído) fica para trás.
      await sql`delete from fontes.cnpj_carga`
      const n = ARQUIVOS_DO_MES.length
      expect(n).toBeGreaterThan(parcial.length)
      expect((await carregar(sql, { mes: '2028-02', arquivos: parcial, amostra: 3 })).publicada).toBe(false)
      const [antes] = await sql`select amostra from fontes.cnpj_carga where mes = '2028-02' and arquivo = 'Empresas0.zip'`
      expect(Number(antes!.amostra)).toBe(3)
      await carregar(sql, { mes: '2028-02', arquivos })
      expect(await razoes()).toHaveLength(10)

      escrever('Empresas0.zip', nomes('ruim'), dir)
      expect((await carregar(sql, { mes: '2028-02', arquivos })).arquivos).toEqual([])
      await carregar(sql, { mes: '2028-02', arquivos, recomecar: true })
      expect((await razoes()).filter((r) => r === 'EMPRESA 0')).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('amostra com os 37 arquivos não substitui a base completa sem pedir', async () => {
    const dir = pasta2()
    try {
      const arquivos = conjunto(dir, nomes('bom'))
      await carregar(sql, { mes: '2028-02', arquivos, recomecar: true })
      expect((await carregar(sql, { mes: '2028-03', arquivos, amostra: 3 })).publicada).toBe(false)
      expect(await razoes()).toHaveLength(10)
      expect((await carregar(sql, { mes: '2028-03', arquivos, amostra: 3, publicarParcial: true })).publicada).toBe(true)
      expect(await razoes()).toHaveLength(3)
      await carregar(sql, { mes: '2028-02', arquivos, recomecar: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('recarregar o mês publicado não apaga o preparo de outro mês', async () => {
    const dir = pasta2()
    try {
      const arquivos = conjunto(dir, nomes('bom'))
      const queda = carregar(sql, { mes: '2028-04', arquivos, lote: 4, aposLote: (a) => { if (a === 'Empresas0.zip') throw new Error('queda') } })
      await expect(queda).rejects.toThrow('queda')
      const preparado = async () => (await sql`select count(*)::int as n from fontes.cnpj_carga where mes = '2028-04'`)[0]!.n as number
      const antes = await preparado()
      expect(antes).toBeGreaterThan(0)
      expect((await carregar(sql, { mes: '2028-02', arquivos })).arquivos).toEqual([])
      expect(await preparado()).toBe(antes)
      await sql`drop schema fontes_carga cascade`
      await sql`delete from fontes.cnpj_carga`
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a mesma chave com dados diferentes para a carga e diz qual', async () => {
    const dir = pasta2()
    try {
      const arquivos = conjunto(dir, [...nomes('bom'), ['50000003', 'OUTRA RAZÃO', '2062', '49', '0,00', '01', '']])
      await expect(carregar(sql, { mes: '2028-03', arquivos })).rejects.toThrow('dados diferentes (50000003)')
      expect((await sql`select mes from fontes.cnpj_versao`)[0]!.mes).toBe('2028-02')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('download', () => {
  const xml = `<d:multistatus><d:response><d:href>/dav/x/2026-12/Cnaes.zip</d:href><d:propstat><d:prop><d:getcontentlength>10</d:getcontentlength><d:getetag>&quot;abc&quot;</d:getetag></d:prop></d:propstat></d:response></d:multistatus>`
  it('lê a listagem e retoma o arquivo de onde parou', async () => {
    const [a] = lerListagem(xml)
    expect(a).toEqual({ nome: 'Cnaes.zip', bytes: 10, etag: 'abc' })
    const dir = mkdtempSync(path.join(tmpdir(), 'baixa-'))
    try {
      writeFileSync(path.join(dir, 'Cnaes.zip.abc.parcial'), '01234')
      let cabecalhos: Record<string, string> = {}
      const f = (async (_u: unknown, o: RequestInit) => {
        cabecalhos = o.headers as Record<string, string>
        return new Response('56789', { status: 206 })
      }) as typeof fetch
      const destino = await baixar('2026-12', a!, dir, f)
      expect(cabecalhos).toMatchObject({ range: 'bytes=5-', 'if-range': '"abc"' })
      expect(readFileSync(destino, 'utf8')).toBe('0123456789')
      cabecalhos = {}
      await baixar('2026-12', a!, dir, f)
      expect(cabecalhos).toEqual({})
      const republicado = (async () => new Response('abcdefghij')) as typeof fetch
      expect(readFileSync(await baixar('2026-12', { ...a!, etag: 'def' }, dir, republicado), 'utf8')).toBe('abcdefghij')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
