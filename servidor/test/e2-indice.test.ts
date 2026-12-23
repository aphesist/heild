import { copyFile, mkdir, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ErroConector, lerDocumento, limpar, registrarConector, varrer, type Base, type ItemOrigem, type MudancaOrigem } from '@heild/arquivos'
import { naoLido } from '@heild/dominio'
import { banco } from './ajuda.ts'
import { convidarEAceitar, entrar, esperar, ferramenta, montarMundo, sha, type Mundo } from './e2-ajuda.ts'

/** O índice sem cópia: os arquivos ficam na pasta do escritório; aqui só o índice, o texto e as miniaturas. */
const ESC = 'esc-horizonte'
const CASA = 'Contabilidade'
const c1 = '81.234.567-0001-10 - Oficina Ponte Alta'
let m: Mundo
let adm: string
let base: Base
let raiz_id: string
let clientes: string
const linhas = async () => (await banco()`select d.*, to_jsonb(a) as arq from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} order by d.nome_arquivo, d.versao`) as unknown as Record<string, any>[]
const um = async (nome: string) => (await linhas()).filter((d) => d.nome_arquivo === nome && !d.arquivado_em)[0]!
const passar = () => varrer(base, { escritorio_id: ESC, raiz_id })
const lerTool = async (nome: string, e: Record<string, unknown>) => (await ferramenta(m.app, adm, nome, e, { chave: null })).corpo.dados

beforeAll(async () => {
  m = await montarMundo()
  base = { ...m.recursos, sql: m.worker.sql, boss: m.worker.boss, eventos: m.worker.eventos } as Base
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  clientes = path.join(m.pasta, ESC, CASA)
  const mes = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis')
  await mkdir(mes, { recursive: true })
  await mkdir(path.join(clientes, 'Farmácia Vida Plena Ltda', '2026-10', 'Interno'), { recursive: true })
  await mkdir(path.join(clientes, 'Pasta sem dono'), { recursive: true })
  await copyFile(path.join(m.exemplos, 'das-10-2026.pdf'), path.join(mes, 'arquivo.pdf'))
  await copyFile(path.join(m.exemplos, 'extrato.csv'), path.join(clientes, 'Farmácia Vida Plena Ltda', '2026-10', 'Interno', 'banco.csv'))
  await copyFile(path.join(m.exemplos, 'nota.xml'), path.join(clientes, 'Pasta sem dono', 'nota.xml'))
  await writeFile(path.join(clientes, c1, 'programa.exe'), 'MZ')
  // Um atalho para fora da raiz não é seguido.
  await writeFile(path.join(m.pasta, 'segredo.pdf'), 'fora')
  await symlink(path.join(m.pasta, 'segredo.pdf'), path.join(clientes, c1, 'atalho.pdf'))
  const r = await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'pasta_local', nome: 'Servidor', raizes: [{ localizacao: CASA }] })
  raiz_id = r.corpo.dados.raizes[0]
  await esperar(async () => (await banco()`select varrida_em from raiz_armazenamento where escritorio_id = ${ESC} and id = ${raiz_id}`)[0], (x) => Boolean(x?.varrida_em))
})
afterAll(() => m?.parar())

describe('pasta local', () => {
  it('a primeira varredura monta o índice e reconhece o cliente pela pasta', async () => {
    const ls = await linhas()
    expect(ls.map((d) => d.nome_arquivo)).toEqual(['arquivo.pdf', 'banco.csv', 'nota.xml', 'programa.exe'])
    const a = await esperar(() => um('arquivo.pdf'), (d) => d.arq.leitura_estado === 'lida')
    // O tipo saiu do conteúdo (o nome não dizia), e o hash, dos bytes.
    expect(a).toMatchObject({ cliente_id: 'h-c1', tipo: 'guia', competencia: '10/2026', origem: 'nuvem_escritorio', visivel_ao_cliente: false })
    expect(a.hash_sha256).toMatch(/^[0-9a-f]{64}$/)
    const b = await um('banco.csv')
    expect(b).toMatchObject({ cliente_id: 'h-c2', visivel_ao_cliente: false })
    expect((await um('programa.exe')).arq.leitura_estado).toBe('sem_leitor')
  })

  it('o cliente só vê a pasta Entregáveis depois que uma pessoa confirma de quem ela é', async () => {
    const x = await lerTool('raiox.obter', { raiz_id })
    expect(x.a_confirmar).toEqual(expect.arrayContaining([{ pasta: c1, cliente_id: 'h-c1', cliente: expect.any(String), arquivos: 2 }]))
    expect((await lerTool('raiox.ver_nomes', { raiz_id, pasta: c1 }))).toBeTruthy()
    // Varrer de novo não confirma nada sozinho.
    await passar()
    expect((await um('arquivo.pdf'))).toMatchObject({ visivel_ao_cliente: false, arq: { dono_confirmado: false } })
    expect((await ferramenta(m.app, adm, 'raiox.decidir', { raiz_id, pasta: c1, cliente_id: 'h-c1' })).status).toBe(200)
    expect(await esperar(() => um('arquivo.pdf'), (d) => d.visivel_ao_cliente)).toMatchObject({ cliente_id: 'h-c1', arq: { dono_confirmado: true, conferencia_detalhe: null } })
    // A pasta que ninguém confirmou continua fora.
    expect((await um('banco.csv')).arq.dono_confirmado).toBe(false)
  })

  it('a cópia de processamento vive 72 horas; o índice, o texto e a miniatura ficam', async () => {
    const a = await um('arquivo.pdf')
    const chave = a.arq.chave_processamento
    const horas = (Date.parse(a.arq.processamento_expira_em) - Date.now()) / 3_600_000
    expect(horas).toBeGreaterThan(71)
    expect(horas).toBeLessThanOrEqual(72)
    await limpar(base)
    expect(await m.recursos.objetos.ler(chave, 1e8)).not.toBeNull()
    await limpar(base, new Date(Date.now() + 73 * 3_600_000))
    expect(await m.recursos.objetos.ler(chave, 1e8)).toBeNull()
    const d = await um('arquivo.pdf')
    expect(d.arq.chave_processamento).toBeNull()
    expect(await m.recursos.objetos.ler(d.arq.chave_texto, 1e8)).not.toBeNull()
    expect(await m.recursos.objetos.ler(d.arq.chave_miniatura, 1e8)).not.toBeNull()
  })

  it('abrir busca o original e guarda a cópia de entrega por 7 dias', async () => {
    const a = await um('arquivo.pdf')
    const r = await ferramenta(m.app, adm, 'documento.obter_link', { documento_id: a.id }, { chave: null })
    expect(r.status).toBe(200)
    expect(sha(new Uint8Array(await (await fetch(r.corpo.dados.url)).arrayBuffer()))).toBe(a.hash_sha256)
    const d = await um('arquivo.pdf')
    const dias = (Date.parse(d.arq.entrega_expira_em) - Date.now()) / 86_400_000
    expect(dias).toBeGreaterThan(6.9)
    expect(dias).toBeLessThanOrEqual(7)
    await limpar(base, new Date(Date.now() + 8 * 86_400_000))
    expect((await um('arquivo.pdf')).arq.chave_entrega).toBeNull()
  })

  it('pasta sem dono espera o raio-X; decidida, entra no cliente e é lida', async () => {
    const x = await lerTool('raiox.obter', { raiz_id })
    expect(x).toMatchObject({ arquivos: 4, em_conferencia: 1, sem_cliente: [{ pasta: 'Pasta sem dono', arquivos: 1 }] })
    expect((await um('nota.xml'))).toMatchObject({ cliente_id: null, visivel_ao_cliente: false })
    expect((await um('nota.xml')).arq.leitura_estado).toBe('sem_leitor')
    await ferramenta(m.app, adm, 'raiox.decidir', { raiz_id, pasta: 'Pasta sem dono', cliente_id: 'h-c4' })
    const n = await esperar(() => um('nota.xml'), (d) => d.cliente_id === 'h-c4' && d.arq.leitura_estado === 'lida')
    expect(n.tipo).toBe('nfse')
    expect((await lerTool('raiox.obter', { raiz_id })).sem_cliente).toEqual([])
  })

  it('na pasta que o cliente vê, a planilha espera uma pessoa, e a versão anterior fica até a nova ser lida', async () => {
    const mes = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis')
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)])
    await writeFile(path.join(mes, 'resumo.xlsx'), zip)
    await writeFile(path.join(mes, 'das e salarios.xlsx'), Buffer.concat([zip, Buffer.from('b')]))
    await copyFile(path.join(m.exemplos, 'das-10-2026.pdf'), path.join(mes, 'das trocado.pdf'))
    await passar()
    expect((await um('resumo.xlsx')).extras).toMatchObject({ leitura: 'a_confirmar', triar: true })
    // O tipo saiu do nome como guia; o sinal de pessoal vale assim mesmo.
    expect(await um('das e salarios.xlsx')).toMatchObject({ tipo: 'guia', extras: { leitura: 'a_confirmar', tipo_sugerido: 'folha', triar: true } })
    expect(naoLido(await um('resumo.xlsx'))).toBe(true)
    const v1 = await esperar(() => um('das trocado.pdf'), (d) => d.extras.leitura === 'lida')
    expect(v1.visivel_ao_cliente).toBe(true)

    // Sem o worker por perto: a varredura vê a versão nova, e o leitor ainda não.
    await copyFile(path.join(m.exemplos, 'guia-digitalizada.pdf'), path.join(mes, 'das trocado.pdf'))
    const mudo = { ...base, boss: { send: async () => null, insert: async () => null } } as unknown as Base
    expect(await varrer(mudo, { escritorio_id: ESC, raiz_id })).toMatchObject({ versoes: 1 })
    const deles = async () => (await linhas()).filter((d) => d.nome_arquivo === 'das trocado.pdf')
    const [a, b] = await deles()
    expect(a).toMatchObject({ id: v1.id, arquivado_em: null, visivel_ao_cliente: true, extras: { versao_nova: b!.id } })
    expect(b).toMatchObject({ versao: 2, extras: { leitura: 'pendente' } })
    // Terceira versão antes de a segunda ser lida: a que o cliente vê continua sendo a primeira.
    await copyFile(path.join(m.exemplos, 'extrato.pdf'), path.join(mes, 'das trocado.pdf'))
    expect(await varrer(mudo, { escritorio_id: ESC, raiz_id })).toMatchObject({ versoes: 1 })
    expect((await deles()).map((d) => Boolean(d.arquivado_em))).toEqual([false, false, false])
    // Tirar o arquivo da pasta do cliente é decisão: as três saem da vista dele na hora.
    await rename(path.join(mes, 'das trocado.pdf'), path.join(clientes, c1, '2026', '2026-10', 'Interno', 'das trocado.pdf')).catch(async () => {
      await mkdir(path.join(clientes, c1, '2026', '2026-10', 'Interno'), { recursive: true })
      await rename(path.join(mes, 'das trocado.pdf'), path.join(clientes, c1, '2026', '2026-10', 'Interno', 'das trocado.pdf'))
    })
    await varrer(mudo, { escritorio_id: ESC, raiz_id })
    expect((await deles()).map((d) => [Boolean(d.arquivado_em), d.visivel_ao_cliente])).toEqual([[true, false], [true, false], [false, false]])
    for (const f of ['resumo.xlsx', 'das e salarios.xlsx']) await rm(path.join(mes, f))
    await rm(path.join(clientes, c1, '2026', '2026-10', 'Interno', 'das trocado.pdf'))
    await passar()
  })

  it('o arquivo novo na pasta já confirmada só aparece lido, e o de pessoal avisa o DP', async () => {
    const mes = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis')
    const mudo = { ...base, boss: { send: async () => null, insert: async () => null } } as unknown as Base
    const avisos = async (id: string) => (await banco()`select corpo from notificacao where escritorio_id = ${ESC} and id = ${`nt-pessoal-${id}`}`).length
    const horas = 'Funcionario;Horas normais;HE 50%;Faltas;Atrasos\nQuiteria Ventura Fictícia;220;12;0;1\nBelmiro Souza Fictício;212;0;1;0\nEdna Lima Fictícia;220;4;0;0\n'
    await copyFile(path.join(m.exemplos, 'holerite-foto.png'), path.join(mes, 'das novo.png'))
    await writeFile(path.join(mes, 'das horas.csv'), horas)
    await writeFile(path.join(mes, 'das e folha.xlsx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(80)]))
    expect(await varrer(mudo, { escritorio_id: ESC, raiz_id })).toMatchObject({ novos: 3 })
    // A pasta já é do cliente e o nome diz guia: sem a leitura, nenhum aparece.
    const lido = async (nome: string) => {
      const a = await um(nome)
      expect(a, nome).toMatchObject({ tipo: 'guia', extras: { leitura: 'pendente' } })
      expect(naoLido(a), nome).toBe(true)
      await lerDocumento(base, { escritorio_id: ESC, documento_id: String(a.id) })
      return esperar(() => um(nome), (d) => d.arq.leitura_estado === 'lida')
    }
    // O leitor tem certeza: o tipo que saiu do nome cai, e o documento já entra como de pessoal.
    const certo = await lido('das novo.png')
    expect(certo).toMatchObject({ tipo: 'holerite', extras: { area: 'folha' } })
    expect(certo.metadados).not.toHaveProperty('valor_centavos')
    // Não tem: fecha e avisa o DP.
    const duvida = await lido('das horas.csv')
    expect(duvida).toMatchObject({ extras: { tipo_sugerido: 'folha', triar: true }, arq: { leitura: { pessoal: 'folha' } } })
    expect(duvida.extras).not.toHaveProperty('primeira_varredura')
    expect(await avisos(String(duvida.id))).toBe(1)
    // A que o leitor não abre é julgada pelo nome.
    expect(await avisos(String((await um('das e folha.xlsx')).id))).toBe(1)
    // Na primeira varredura seriam milhares de avisos: lá, o mesmo achado fica só na triagem.
    expect((await um('banco.csv')).extras.primeira_varredura).toBe(true)
    await writeFile(path.join(mes, 'das antigo.csv'), `${horas}Tadeu Reis Fictício;200;0;0;0\n`)
    await varrer(mudo, { escritorio_id: ESC, raiz_id })
    const antigo = await um('das antigo.csv')
    await banco()`update documento set extras = extras || '{"primeira_varredura": true}' where escritorio_id = ${ESC} and id = ${antigo.id}`
    expect((await lido('das antigo.csv')).extras).toMatchObject({ tipo_sugerido: 'folha', triar: true })
    expect(await avisos(String(antigo.id))).toBe(0)
    for (const f of ['das novo.png', 'das horas.csv', 'das antigo.csv', 'das e folha.xlsx']) await rm(path.join(mes, f))
    await passar()
  })

  it('sem cópia da versão anterior, o cliente a vê "sendo atualizada", sem erro nem a nova, e a equipe é avisada', async () => {
    const mes = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis')
    const mudo = { ...base, boss: { send: async () => null, insert: async () => null } } as unknown as Base
    const avisos = () => banco()`select titulo, corpo from notificacao where escritorio_id = ${ESC} and id like 'nt-sem-copia-%'`
    const semAviso = () => banco()`delete from notificacao where escritorio_id = ${ESC} and id like 'nt-sem-copia-%'`
    const socio = (await convidarEAceitar(m, adm, { cliente_id: 'h-c1', nome: 'Ivo Fictício', email: 'ivo.ind@exemplo.test', papel: 'socio' })).token
    const dele = async (nome: string, e: Record<string, unknown>) => (await ferramenta(m.app, socio, nome, e, { chave: null })).corpo
    await copyFile(path.join(m.exemplos, 'das-10-2026.pdf'), path.join(mes, 'das sem copia.pdf'))
    await passar()
    const v1 = await esperar(() => um('das sem copia.pdf'), (d) => d.extras.leitura === 'lida')
    const id = String(v1.id)
    const naLista = async () => (await dele('documento.listar_no_app', { limite: 100 })).dados.documentos.filter((d: { nome_arquivo: string }) => d.nome_arquivo === 'das sem copia.pdf')
    expect(await naLista()).toMatchObject([{ id, sendo_atualizado: false }])
    const { url } = (await ferramenta(m.app, socio, 'documento.compartilhar', { documento_ids: [id], destinatario_nome: 'Banco Fictício' })).corpo.dados
    const abrir = async () => (await m.app.inject({ method: 'POST', url: '/v1/links/abrir', payload: { token: url.split('#')[1] } })).json()

    // Com cópia, a anterior continua inteira.
    await copyFile(path.join(m.exemplos, 'guia-digitalizada.pdf'), path.join(mes, 'das sem copia.pdf'))
    expect(await varrer(mudo, { escritorio_id: ESC, raiz_id })).toMatchObject({ versoes: 1 })
    expect((await dele('documento.obter_link', { documento_id: id, baixar: true })).dados.sha256).toBe(v1.hash_sha256)
    expect(await avisos()).toHaveLength(0)

    // A cópia vence com a nova ainda na fila: quem limpa avisa.
    await banco()`update documento_arquivo set processamento_expira_em = now() - interval '1 minute', entrega_expira_em = now() - interval '1 minute' where escritorio_id = ${ESC} and id = ${id}`
    await limpar(base)
    expect(await avisos()).toHaveLength(1)
    expect(await naLista()).toMatchObject([{ id, sendo_atualizado: true }])
    for (const baixar of [true, false]) {
      const r = await dele('documento.obter_link', { documento_id: id, baixar })
      expect(r.dados, JSON.stringify(r)).toEqual({ sendo_atualizado: true, mensagem: 'Este documento está sendo atualizado pelo escritório.', nome_arquivo: 'das sem copia.pdf' })
    }
    expect((await abrir()).documentos ?? (await abrir()).dados.documentos).toMatchObject([{ url: null, sendo_atualizado: true }])
    // Baixar e não conseguir não conta como entrega.
    expect(await banco()`select 1 from registro_entrega where escritorio_id = ${ESC} and documento_id = ${id} and acao = 'baixado'`).toHaveLength(1)

    // Lida a nova, ela toma o lugar e baixa.
    const v2 = String((await linhas()).find((d) => d.versao_de === id)!.id)
    await lerDocumento(base, { escritorio_id: ESC, documento_id: v2 })
    await esperar(() => um('das sem copia.pdf'), (d) => d.id === v2 && d.extras.leitura === 'lida')
    expect(await naLista()).toMatchObject([{ id: v2, sendo_atualizado: false }])
    expect((await dele('documento.obter_link', { documento_id: v2 })).dados.url).toBeTruthy()

    // Já sem cópia quando a varredura acha a versão nova: avisa na hora.
    await semAviso()
    await banco()`update documento_arquivo set chave_processamento = null, chave_entrega = null where escritorio_id = ${ESC} and id = ${v2}`
    await copyFile(path.join(m.exemplos, 'extrato.pdf'), path.join(mes, 'das sem copia.pdf'))
    expect(await varrer(mudo, { escritorio_id: ESC, raiz_id })).toMatchObject({ versoes: 1 })
    expect(await avisos()).toHaveLength(1)
    await rm(path.join(mes, 'das sem copia.pdf'))
    await passar()
  })

  it('mover acompanha; outro conteúdo vira versão; sumir não apaga', async () => {
    const antes = await um('arquivo.pdf')
    const de = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis', 'arquivo.pdf')
    const para = path.join(clientes, c1, '2026', '2026-10', 'Interno', 'das outubro.pdf')
    await mkdir(path.dirname(para), { recursive: true })
    await rename(de, para)
    expect(await passar()).toMatchObject({ movidos: 1, novos: 0, versoes: 0, ausentes: 0 })
    const movido = await um('das outubro.pdf')
    // A pasta nova é interna: some do app do cliente junto.
    expect(movido).toMatchObject({ id: antes.id, visivel_ao_cliente: false })
    await copyFile(path.join(m.exemplos, 'guia-digitalizada.pdf'), para)
    expect(await passar()).toMatchObject({ versoes: 1 })
    const nova = await esperar(() => um('das outubro.pdf'), (d) => d.versao === 2 && d.arq.leitura_estado === 'lida')
    expect(nova).toMatchObject({ versao_de: antes.id, tipo: 'guia' })
    const velho = (await linhas()).find((d) => d.id === antes.id)!
    expect(velho.arquivado_em).not.toBeNull()
    expect(velho.hash_sha256).toBe(antes.hash_sha256)
    await rm(para)
    expect(await passar()).toMatchObject({ ausentes: 1 })
    const sumiu = await um('das outubro.pdf')
    expect(sumiu.arq.bytes_ausentes_desde).not.toBeNull()
    // Sem mudança nenhuma, a passada seguinte não mexe em nada.
    expect(await passar()).toEqual({ novos: 0, versoes: 0, movidos: 0, ausentes: 0, em_conferencia: 0 })
  })

  it('foi para a pasta de outro cliente: fica com o dono, some do app e espera conferência', async () => {
    const de = path.join(clientes, c1, '2026', '2026-10', 'Entregáveis', 'guia fgts.pdf')
    await copyFile(path.join(m.exemplos, 'das-10-2026.pdf'), de)
    await passar()
    expect((await um('guia fgts.pdf'))).toMatchObject({ cliente_id: 'h-c1', visivel_ao_cliente: true })
    await mkdir(path.join(clientes, 'Farmácia Vida Plena Ltda', '2026-10', 'Entregáveis'), { recursive: true })
    await rename(de, path.join(clientes, 'Farmácia Vida Plena Ltda', '2026-10', 'Entregáveis', 'guia fgts.pdf'))
    expect(await passar()).toMatchObject({ em_conferencia: 1 })
    const d = await um('guia fgts.pdf')
    expect(d).toMatchObject({ cliente_id: 'h-c1', visivel_ao_cliente: false })
    expect(d.arq).toMatchObject({ conferencia: 'cliente_mudou', conferencia_detalhe: { cliente_sugerido: 'h-c2' } })
  })

  it('pasta do escritório fora do ar: o índice fica e o erro aparece', async () => {
    const n = (await linhas()).length
    const semBytes = async () => (await linhas()).filter((d) => d.arq.bytes_ausentes_desde && !d.arquivado_em).map((d) => d.id)
    const antes = await semBytes()
    await rename(clientes, `${clientes}-fora`)
    expect(await passar()).toBeNull()
    expect((await lerTool('armazenamento.obter', {})).conexoes[0].ultimo_erro).toBe('ORIGEM_INDISPONIVEL')
    expect(await linhas()).toHaveLength(n)
    expect(await semBytes()).toEqual(antes)
    await rename(`${clientes}-fora`, clientes)
    await passar()
    expect((await lerTool('armazenamento.obter', {})).conexoes[0].ultimo_erro).toBeNull()
    // Nada foi gravado nem apagado na pasta do escritório pela varredura.
    expect(await readdir(clientes)).not.toContain('Heild')
  })
})

describe('origem que avisa mudança (conector falso no lugar do Drive)', () => {
  it('lê só o que mudou, uma vez, e recomeça quando o cursor vence', async () => {
    const arquivos = new Map<string, ItemOrigem>()
    const fila: MudancaOrigem[] = []
    let venceu = false
    let listagens = 0
    const item = (n: string, versao: string): ItemOrigem => ({ raiz_id: rz, id_externo: `f-${n}`, caminho: `Farmácia Vida Plena Ltda/2026-11/Entregáveis/${n}`, tamanho: 0, modificado_em: '2026-11-20T10:00:00Z', tipo_conteudo: null, sha256: sha(Buffer.from(n + versao)), versao_externa: versao })
    registrarConector('google_drive', (conexao) => ({
      tipo: 'google_drive', conexao,
      saude: async () => ({ disponivel: true, visto_em: null, detalhe: null }),
      listar: async () => (listagens++, { itens: [...arquivos.values()], proximo: null, cursor_mudancas: `c${fila.length}` }),
      mudancas: async (p) => {
        if (venceu) {
          venceu = false
          throw new ErroConector('CURSOR_VENCIDO', 'venceu')
        }
        const i = Number(p.cursor!.slice(1))
        return { mudancas: fila.slice(i, i + 1), cursor: `c${Math.min(i + 1, fila.length)}`, tem_mais: i + 1 < fila.length }
      },
      obter: async () => { throw new Error('sem bytes') },
      gravar: async () => { throw new Error('sem bytes') },
    }))
    const cfg = await ferramenta(m.app, adm, 'armazenamento.configurar', { tipo: 'google_drive', nome: 'Drive', raizes: [{ localizacao: 'drive' }] })
    const rz: string = cfg.corpo.dados.raizes[0]
    const passarDrive = () => varrer(base, { escritorio_id: ESC, raiz_id: rz })
    await esperar(async () => (await banco()`select varrida_em from raiz_armazenamento where escritorio_id = ${ESC} and id = ${rz}`)[0], (x) => Boolean(x?.varrida_em))
    const antes = listagens
    for (const [n, v] of [['a.pdf', '1'], ['b.pdf', '1'], ['a.pdf', '2']] as const) {
      arquivos.set(n, item(n, v))
      fila.push({ tipo: 'gravado', item: item(n, v) })
    }
    expect(await passarDrive()).toMatchObject({ novos: 2, versoes: 1 })
    // O hash que o conector diz fica só no índice: o do documento sai dos bytes, quando alguém os lê.
    expect(await um('b.pdf')).toMatchObject({ hash_sha256: 'nao_calculado', arq: { sha256_origem: sha(Buffer.from('b.pdf1')) } })
    expect(await passarDrive()).toMatchObject({ novos: 0, versoes: 0 })
    expect(listagens).toBe(antes)
    arquivos.delete('b.pdf')
    fila.push({ tipo: 'removido', raiz_id: rz, id_externo: 'f-b.pdf', em: new Date().toISOString() })
    expect(await passarDrive()).toMatchObject({ ausentes: 1 })
    venceu = true
    arquivos.set('c.pdf', item('c.pdf', '1'))
    expect(await passarDrive()).toMatchObject({ novos: 1, versoes: 0, ausentes: 0 })
    expect(listagens).toBe(antes + 1)
    // Item de outra raiz, vindo de um conector com defeito, é ignorado.
    fila.push({ tipo: 'gravado', item: { ...item('x.pdf', '1'), raiz_id } })
    await banco()`update raiz_armazenamento set cursor_mudancas = 'c4' where escritorio_id = ${ESC} and id = ${rz}`
    expect(await passarDrive()).toMatchObject({ novos: 0 })
  })
})
