import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { mkdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { abrirConector, ErroConector, type ConectorArmazenamento, type ItemOrigem } from '@heild/arquivos/contrato'
import { conexaoDoDispositivo } from '@heild/agente-servidor'
import { api, banco, entrar, ferramenta } from '../../../servidor/test/ajuda.ts'
import { portasDoAgente } from '../../../servidor/src/agente.ts'
import { fecharConexoes, sqlApi } from '../../../servidor/src/banco/pg.ts'
import { enfileirarComando, aguardarResultado, concluirComando } from '../src/comandos.ts'
import { Agente, compilar, criarArquivo, esperarAte, Objetos, Rede, sha256 } from './apoio/ambiente.ts'
import { pastas, REPASSE } from './apoio/repasse.ts'

const ESC = 'esc-andrade'
const QUANTOS = Number(process.env.HEILD_E4B_ARQUIVOS ?? 5000)
const arq = process.arch === 'arm64' ? 'arm64' : 'amd64'

const base = mkdtempSync(path.join(tmpdir(), 'heild-e4b-'))
const raiz = path.join(base, 'Contabilidade São José')
const fora = path.join(base, 'fora-do-compartilhamento')
const publicacao = path.join(base, 'publicacao')
const binarios = path.join(base, 'binarios')

let app: FastifyInstance
let rede: Rede
let objetos: Objetos
let admin: string
let agente: Agente
let dispositivo: string
let conector: ConectorArmazenamento
let raizId: string
let chaveDePublicacao: string
let esperados = 0

/** Caminho relativo → SHA-256 do que foi escrito. */
const somas = new Map<string, string>()
const medidas: Record<string, number> = {}

const longo = `${Array.from({ length: 8 }, (_, i) => `pasta muito comprida de nível ${i} ${'x'.repeat(50)}`).join('/')}/${'declaração '.repeat(12)}.pdf`
const grande = 'grande/escritura digitalizada.pdf'
const pontual = 'Clientes/Padaria Pão & Açúcar/2026/05/balancete de verificação.pdf'
const nomeLatin1 = Buffer.concat([Buffer.from(`${raiz}/latin1/relat`), Buffer.from([0xf3]), Buffer.from('rio.pdf')])

async function escrever(rel: string, conteudo: Buffer | string) {
  await criarArquivo(raiz, rel, conteudo)
  somas.set(rel, sha256(conteudo))
}

async function montarArvore() {
  const nomes = ['Indústria São João', 'Mercearia Três Irmãos', 'Clínica Vitória', 'Oficina do Zé', 'Ótica Conceição']
  const n = QUANTOS - 6
  for (let i = 0; i < n; i += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, n - i) }, (_, j) => {
        const k = i + j
        return escrever(`Clientes/${nomes[k % 5]} ${k % 40}/2026/${String((k % 12) + 1).padStart(2, '0')}/nota fiscal nº ${k}.xml`, `<nfe n="${k}">${'ç'.repeat(k % 50)}</nfe>`)
      }),
    )
  }
  await escrever(longo, 'caminho longo')
  await escrever(grande, randomBytes(45 * 1024 * 1024))
  await escrever('grande/video da posse.bin', randomBytes(60 * 1024 * 1024))
  await escrever(pontual, randomBytes(300 * 1024))
  await escrever('Heild/Recebidos/leia.txt', 'pasta de recebidos')
  await mkdir(path.join(raiz, 'latin1'), { recursive: true })
  await writeFile(nomeLatin1, 'nome em latin-1')
  // Não entram: temporários e atalhos (um para dentro de /etc, outro para um arquivo de fora).
  await criarArquivo(raiz, '~$aberto.docx', 'x')
  await criarArquivo(raiz, 'Thumbs.db', 'x')
  await criarArquivo(fora, 'segredo.txt', 'não é da Heild')
  await symlink('/etc', path.join(raiz, 'atalho para o sistema'))
  await symlink(path.join(fora, 'segredo.txt'), path.join(raiz, 'atalho.txt'))
  esperados = somas.size + 1 // o de nome em latin-1
}

const vivos = async () => {
  const [r] = await banco()`select count(*)::int as n from agente_arquivo where escritorio_id = ${ESC} and dispositivo_id = ${dispositivo} and removido_em is null`
  return r.n as number
}
const linha = async (caminho: string) => (await banco()`select * from agente_arquivo where escritorio_id = ${ESC} and dispositivo_id = ${dispositivo} and caminho = ${caminho} and removido_em is null`)[0]
const saude = async () => (await ferramenta(app, admin, 'agente.saude', { dispositivo_id: dispositivo }, { chave: null })).corpo.dados.linhas[0]
const online = () => esperarAte(async () => (await saude())?.online, 30_000, 'agente online')

const noLog = async (texto: string) => (await readFile(agente.log, 'utf8')).split(texto).length - 1

/** Espera uma varredura que começou depois de agora (são uma de cada vez) e a fila dela sair. */
async function outraVarredura() {
  const terminadaDepoisDe = (quando: string) => esperarAte(async () => {
    const x = (await saude()).saude
    return x?.ultima_varredura_em > quando && x.fila_envio === 0 && (x.ultima_varredura_em as string)
  }, 60_000, 'mais uma varredura')
  // A primeira a terminar pode ter começado antes; a que termina depois dela, não.
  await terminadaDepoisDe(await terminadaDepoisDe(new Date().toISOString()))
}

// Folgado: numa máquina com várias suítes em paralelo a gravação já passou de 30 s.
const sinal = () => ({ sinal: AbortSignal.timeout(60_000) })
const pedidoObter = async (rel: string, destino: string) => {
  const l = await linha(rel)
  return { raiz_id: raizId, id_externo: l.id as string, caminho: 'qualquer', destino: objetos.assinada('PUT', destino), tamanho_maximo: 50 * 1024 * 1024 }
}
async function obter(rel: string, destino = `obter-${randomBytes(6).toString('hex')}`) {
  const inicio = Date.now()
  const r = await conector.obter(await pedidoObter(rel, destino), sinal())
  const ms = Date.now() - inicio
  return { r, ms, bytes: objetos.dados.get(`/${destino}`)! }
}
/** O que o gancho de `armazenamento.configurar` fará. */
const compartilhar = (caminhos: string[], gravaveis?: string[]) => ferramenta(app, admin, REPASSE, { dispositivo_id: dispositivo, raizes: pastas(caminhos, gravaveis) })
const erro = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x) => x,
  )
  expect(e).toBeInstanceOf(ErroConector)
  return (e as ErroConector).codigo
}

beforeAll(async () => {
  await mkdir(raiz, { recursive: true })
  await mkdir(binarios, { recursive: true })
  process.env.HEILD_AGENTE_ATUALIZACOES = publicacao
  await montarArvore()

  // A chave de publicação do teste (a de verdade é do dono e não existe no repositório).
  compilar(path.join(binarios, 'assinar'), './cmd/heild-assinar')
  const saida = execFileSync(path.join(binarios, 'assinar'), ['chave', '--saida', path.join(binarios, 'chave')], { encoding: 'utf8' })
  chaveDePublicacao = saida.trim().split(' ').at(-1)!
  compilar(path.join(binarios, 'agente'), './cmd/agente-heild', { versao: '0.1.0', chave: chaveDePublicacao })

  app = api()
  await app.listen({ port: 0, host: '127.0.0.1' })
  rede = new Rede(() => (app.server.address() as AddressInfo).port)
  await rede.ligar()
  objetos = new Objetos()
  await objetos.ligar()
  process.env.HEILD_AGENTE_HOSTS_DE_ARQUIVO = new URL(objetos.url).host
  admin = await entrar(app, { escritorio_id: ESC, papel: 'administrador' })
  agente = new Agente(path.join(binarios, 'agente'), path.join(base, 'dados'), path.join(base, 'agente.log'))
})

afterAll(async () => {
  console.log('medidas (ms):', JSON.stringify(medidas))
  await agente?.parar()
  rede?.desligar()
  objetos?.desligar()
  await app?.close()
  await fecharConexoes()
  if (process.env.HEILD_E4B_GUARDAR !== '1') rmSync(base, { recursive: true, force: true })
  else console.log('arquivos do teste em', base)
})

describe('agente local de ponta a ponta', () => {
  it('vincula com código de uso único, gerado só por quem configura o armazenamento', async () => {
    const colaborador = await entrar(app, { escritorio_id: ESC, papel: 'colaborador' })
    const negado = await ferramenta(app, colaborador, 'agente.gerar_codigo', {})
    expect(negado.status).toBe(403)

    const k = `teste-codigo-${Date.now()}`
    const gerado = await ferramenta(app, admin, 'agente.gerar_codigo', { nome: 'Servidor da sala' }, { chave: k })
    expect(gerado.status).toBe(200)
    const codigo = gerado.corpo.dados.codigo as string
    expect(codigo).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    // Repetir o pedido devolve o mesmo código; o banco não o guarda.
    expect((await ferramenta(app, admin, 'agente.gerar_codigo', { nome: 'Servidor da sala' }, { chave: k })).corpo.dados.codigo).toBe(codigo)
    const [guardado] = await banco()`select (select count(*) from codigo_agente c where row_to_json(c)::text like ${`%${codigo}%`}) + (select count(*) from idempotencia i where resposta::text like ${`%${codigo}%`}) as n`
    expect(Number(guardado.n)).toBe(0)
    expect(gerado.corpo.linhas.codigo_agente).toBeUndefined()

    // Sem declarar na própria máquina o que pode ser compartilhado, não há vínculo (e o código
    // continua valendo).
    const semPastas = await agente.vincular(rede.url, codigo)
    expect(semPastas.status).not.toBe(0)
    expect(semPastas.saida).toContain('--pasta-permitida')

    const v = await agente.vincular(rede.url, codigo, [raiz])
    expect(v.saida).toContain('Vinculado como "Servidor da sala"')
    // O armazenamento de objetos chega fixado no vínculo, como o balde em produção.
    expect(v.saida).toContain(new URL(objetos.url).host)
    const [d] = await banco()`select id, nome, sistema, chave_publica from dispositivo_agente where escritorio_id = ${ESC}`
    dispositivo = d.id
    expect(d.sistema).toBe('linux')
    // A privada ficou na máquina, só para o dono do arquivo.
    const outro = new Agente(agente.programa, path.join(base, 'outra-maquina'), agente.log)
    const reuso = await outro.vincular(rede.url, codigo, [raiz])
    expect(reuso.status).not.toBe(0)
    expect(reuso.saida).toContain('CODIGO_INVALIDO')
  })

  it(`indexa ${QUANTOS} arquivos e retoma depois de cair no meio`, async () => {
    await agente.ajustar({ varredura_minutos: 0.05, atualizacao_minutos: 0.02, disco_mib_s: 40, assentar_segundos: -1 })
    agente.iniciar()
    await online()
    // Vinculado e de pé, mas sem pasta nenhuma: aparece no estado e no log do agente.
    expect((await saude()).estado).toBe('vinculado, sem pastas repassadas')
    await esperarAte(async () => (await readFile(agente.log, 'utf8')).includes('vinculado, sem pastas repassadas'), 30_000, 'aviso no log do agente')
    const inicio = Date.now()
    const r = await compartilhar([raiz])
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    raizId = (await saude()).raizes[0].id
    expect((await saude()).estado).toBe('vinculado')

    // Queda no meio: rede cortada e processo morto sem aviso.
    await esperarAte(async () => (await vivos()) >= 200, 60_000, 'primeiros lotes')
    medidas.ate_o_primeiro_lote = Date.now() - inicio
    rede.derrubar()
    await agente.parar('SIGKILL')
    const noMeio = await vivos()
    agente.iniciar()
    await esperarAte(async () => (await vivos()) === esperados, 120_000, `índice completo (${esperados})`)
    medidas.indice_completo = Date.now() - inicio
    medidas.ja_no_servidor_na_queda = noMeio
    await outraVarredura() // nada muda, nada duplica
    expect(await vivos()).toBe(esperados)
    const [repetidos] = await banco()`select count(*)::int as n from (select caminho from agente_arquivo where dispositivo_id = ${dispositivo} group by caminho having count(*) > 1) x`
    expect(repetidos.n).toBe(0)

    for (const rel of [pontual, longo, grande]) expect((await linha(rel)).hash_sha256, rel).toBe(somas.get(rel))
    expect((await linha('latin1/relat\ufffdrio.pdf')).tamanho_bytes).toBe('nome em latin-1'.length)
    const [proibidos] = await banco()`select count(*)::int as n from agente_arquivo where dispositivo_id = ${dispositivo} and (caminho like 'atalho%' or caminho like '~$%' or caminho = 'Thumbs.db' or caminho like '%passwd%')`
    expect(proibidos.n).toBe(0)

    const s = await esperarAte(async () => {
      const x = await saude()
      return x.saude?.arquivos === esperados && x
    }, 30_000, 'saúde com o total')
    expect(s.saude.pastas).toEqual([{ raiz_id: raizId, ok: true }])
    expect(s.versao_agente).toBe('0.1.0')
  })

  it('o conector lista o índice inteiro em páginas', async () => {
    const conexao = await conexaoDoDispositivo(portasDoAgente(sqlApi()), ESC, dispositivo)
    expect(conexao!.raizes).toEqual([{ id: raizId, localizacao: raiz, gravaveis: ['Heild/Recebidos', 'Heild/Entregáveis'] }])
    // O agente é o de `credencial_ref`; o id da conexão é de quem a criou.
    expect((await abrirConector({ ...conexao!, conexao_id: 'cn-qualquer' }).saude(sinal())).disponivel).toBe(true)
    expect(() => abrirConector({ ...conexao!, credencial_ref: null })).toThrow(ErroConector)
    conector = abrirConector(conexao!)
    expect((await conector.saude(sinal())).disponivel).toBe(true)
    const itens: ItemOrigem[] = []
    let cursor: string | null = null
    do {
      const p: Awaited<ReturnType<ConectorArmazenamento['listar']>> = await conector.listar({ raiz_id: raizId, cursor, limite: 500 }, sinal())
      itens.push(...p.itens)
      cursor = p.proximo
      if (!cursor) expect(p.cursor_mudancas).not.toBeNull()
    } while (cursor)
    expect(itens).toHaveLength(esperados)
    expect(new Set(itens.map((i) => i.id_externo)).size).toBe(esperados)
    for (const i of itens) if (somas.has(i.caminho.normalize('NFC'))) expect(i.sha256).toBe(somas.get(i.caminho))
  })

  // Os tempos vão para as medidas, sem limiar: máquina carregada não é defeito.
  it('busca o original sob demanda, inclusive com quedas', async () => {
    for (const rel of [pontual, longo, grande, 'latin1/relat\ufffdrio.pdf']) {
      const { r, ms, bytes } = await obter(rel)
      medidas[`obter ${rel === grande ? '45 MiB' : rel === pontual ? '300 KiB' : rel === longo ? 'caminho longo' : 'latin-1'}`] = ms
      expect(sha256(bytes)).toBe(r.sha256)
      expect(r.tamanho).toBe(bytes.length)
      if (somas.has(rel)) expect(r.sha256).toBe(somas.get(rel))
    }
    expect(await erro(conector.obter(await pedidoObter('grande/video da posse.bin', 'grande-demais'), sinal()))).toBe('ARQUIVO_GRANDE')

    // O envio cai no meio: o agente manda de novo.
    objetos.cortarPuts = 1
    const cortado = await obter(grande)
    expect(objetos.cortados).toBe(1)
    expect(sha256(cortado.bytes)).toBe(somas.get(grande))
    medidas['obter 45 MiB com envio cortado'] = cortado.ms

    // A rede do escritório cai e volta.
    rede.derrubar()
    const depois = await obter(pontual)
    medidas['obter logo depois de a rede cair'] = depois.ms
    expect(sha256(depois.bytes)).toBe(somas.get(pontual))
  })

  it('funciona por espera longa quando o proxy não deixa passar WebSocket', async () => {
    rede.semWebSocket = true
    await agente.parar()
    const antes = await noLog('usando a espera longa')
    agente.iniciar()
    await esperarAte(async () => (await noLog('usando a espera longa')) > antes, 60_000, 'o agente passar para a espera longa')
    const { ms, r } = await obter(pontual)
    medidas['obter por espera longa'] = ms
    expect(r.sha256).toBe(somas.get(pontual))
    rede.semWebSocket = false
    await agente.parar()
    agente.iniciar()
    await online()
  })

  it('arquivo que muda durante a leitura nunca chega pela metade', async () => {
    const vivo = 'Clientes/extrato sendo gravado.ofx'
    await criarArquivo(raiz, vivo, Buffer.alloc(8 * 1024 * 1024, 'a'))
    await esperarAte(async () => linha(vivo), 30_000, 'arquivo novo no índice')
    const escrevendo = setInterval(() => appendFileSync(path.join(raiz, vivo), 'mais uma linha\n'), 2)
    try {
      for (let i = 0; i < 3; i++) {
        try {
          const { r, bytes } = await obter(vivo)
          expect(sha256(bytes)).toBe(r.sha256)
          expect(bytes.length).toBe(r.tamanho)
        } catch (e) {
          expect((e as ErroConector).codigo).toBe('TRANSFERENCIA_FALHOU')
        }
      }
    } finally {
      clearInterval(escrevendo)
    }
    const inteiro = await readFile(path.join(raiz, vivo))
    const { r } = await obter(vivo)
    expect(r.sha256).toBe(sha256(inteiro))
  })

  it('reflete novo, alterado, movido e removido; movido mantém o id', async () => {
    let cursor = String((await banco()`select max(versao) as v from agente_arquivo where dispositivo_id = ${dispositivo}`)[0].v)
    await outraVarredura() // o índice já reflete o disco
    const antes = await linha(pontual)
    const removido = await linha(longo)
    const destino = 'arquivo morto/balancete antigo.pdf'
    const inicio = Date.now()
    await mkdir(path.join(raiz, 'arquivo morto'), { recursive: true })
    await rename(path.join(raiz, pontual), path.join(raiz, destino))
    await unlink(path.join(raiz, longo))
    await criarArquivo(raiz, 'entrada/boleto.pdf', 'novo')
    await writeFile(path.join(raiz, 'Heild/Recebidos/leia.txt'), 'pasta de recebidos, alterada')
    const vistas = new Map<string, { tipo: string; caminho?: string }>()
    await esperarAte(async () => {
      const p = await conector.mudancas({ raiz_id: raizId, cursor, limite: 500 }, sinal())
      cursor = p.cursor
      for (const m of p.mudancas) vistas.set(m.tipo === 'gravado' ? m.item.id_externo : m.id_externo, m.tipo === 'gravado' ? { tipo: m.tipo, caminho: m.item.caminho } : { tipo: m.tipo })
      const novo = await linha('entrada/boleto.pdf')
      return novo && vistas.has(novo.id as string) && vistas.get(antes.id as string)?.caminho === destino && vistas.get(removido.id as string)?.tipo === 'removido'
    }, 30_000, 'as quatro mudanças')
    medidas.mudanca_refletida = Date.now() - inicio
    expect((await linha(destino)).id).toBe(antes.id)
    somas.set(destino, somas.get(pontual)!)
  })

  it('nada fora das pastas autorizadas', async () => {
    for (const caminho of ['/', `${raiz}/../fora-do-compartilhamento`, 'relativa/pasta']) expect((await compartilhar([caminho])).status, caminho).toBe(400)
    expect((await compartilhar([raiz], ['../fora'])).status).toBe(400)

    // O que o servidor mandar não amplia a lista da máquina: pasta do sistema e pasta que não
    // foi declarada aqui são recusadas pelo próprio agente.
    const antes = await vivos()
    expect((await compartilhar([raiz, '/etc', fora])).status).toBe(200)
    const recusadas = await esperarAte(async () => {
      const x = (await saude()).saude?.pastas.filter((p: { ok: boolean }) => !p.ok)
      return x?.length === 2 && x
    }, 30_000, 'recusas na saúde')
    expect(recusadas.map((p: { motivo: string }) => p.motivo).join(' | ')).toMatch(/pasta do sistema/)
    expect(recusadas.map((p: { motivo: string }) => p.motivo).join(' | ')).toMatch(/permitidas/)
    const [vazado] = await banco()`select count(*)::int as n from agente_arquivo where dispositivo_id = ${dispositivo} and caminho = 'segredo.txt'`
    expect(vazado.n).toBe(0)
    await compartilhar([raiz])
    expect((await saude()).raizes[0].id).toBe(raizId)
    expect(await vivos()).toBe(antes)

    // Um servidor mal-intencionado (ou um defeito) pedindo caminhos de fora: o agente recusa.
    const portas = portasDoAgente(sqlApi())
    const alvo = { escritorio_id: ESC, dispositivo_id: dispositivo }
    const pedir = async (tipo: 'buscar' | 'gravar', dados: Record<string, unknown>) => {
      const id = await enfileirarComando(portas, alvo, { tipo, dados: { raiz_id: raizId, url: objetos.assinada('PUT', 'nunca').url, ...dados }, prazo_ms: 60_000 })
      return aguardarResultado(portas, ESC, id, AbortSignal.timeout(60_000))
    }
    for (const chave of ['../fora-do-compartilhamento/segredo.txt', 'Clientes/../../fora-do-compartilhamento/segredo.txt', '/etc/passwd', 'atalho.txt', 'atalho para o sistema/passwd'])
      expect(await pedir('buscar', { chave }), chave).toMatchObject({ ok: false, codigo: 'FORA_DAS_PASTAS' })
    expect(objetos.dados.has('/nunca')).toBe(false)
    objetos.dados.set('/intruso', Buffer.from('intruso'))
    const intruso = { url: objetos.assinada('GET', 'intruso').url, tamanho: 7, sha256: sha256('intruso') }
    expect(await pedir('gravar', { ...intruso, chave: 'Clientes/intruso.txt' })).toMatchObject({ codigo: 'PASTA_NAO_GRAVAVEL' })
    expect(await pedir('gravar', { ...intruso, chave: 'Heild/Recebidos/../../intruso.txt' })).toMatchObject({ codigo: 'FORA_DAS_PASTAS' })
  })

  it('grava só na pasta designada, sem nunca sobrescrever', async () => {
    const gravar = (caminho: string, texto: string, soma = sha256(texto)) => {
      const chave = `gravar-${randomBytes(6).toString('hex')}`
      objetos.dados.set(`/${chave}`, Buffer.from(texto))
      return conector.gravar({ raiz_id: raizId, caminho, origem: objetos.assinada('GET', chave), tamanho: Buffer.byteLength(texto), sha256: soma, tipo_conteudo: 'application/pdf' }, sinal())
    }
    const destino = 'Heild/Recebidos/Clínica Vitória/guia DAS março.pdf'
    expect((await gravar('Heild/Entregáveis/relatório.pdf', 'entrega')).situacao).toBe('criado')
    const primeiro = await gravar(destino, 'guia 1')
    expect(primeiro).toMatchObject({ situacao: 'criado', item: { caminho: destino, tamanho: 6 } })
    expect(await gravar(destino, 'guia 1')).toMatchObject({ situacao: 'ja_existia', item: { id_externo: primeiro.item.id_externo } })
    const outro = await gravar(destino, 'guia 2 (retificada)')
    expect(outro).toMatchObject({ situacao: 'com_sufixo', item: { caminho: 'Heild/Recebidos/Clínica Vitória/guia DAS março (2).pdf' } })
    expect(await readFile(path.join(raiz, destino), 'utf8')).toBe('guia 1')
    expect(await readFile(path.join(raiz, outro.item.caminho), 'utf8')).toBe('guia 2 (retificada)')

    expect(await erro(gravar('Clientes/fora.pdf', 'x'))).toBe('FORA_DA_RAIZ')
    expect(await erro(gravar('Heild/Recebidos/ruim.pdf', 'x', sha256('outra coisa')))).toBe('CONTEUDO_DIVERGENTE')
    await expect(readFile(path.join(raiz, 'Heild/Recebidos/ruim.pdf'))).rejects.toThrow()

    // Quem pediu desistiu antes da resposta: o que foi gravado continua indo para a trilha.
    const gravados = async () => (await banco()`select count(*)::int as n from evento where escritorio_id = ${ESC} and nome = 'agente.arquivo.gravado'`)[0].n as number
    const antesDoTardio = await gravados()
    objetos.dados.set('/tardio', Buffer.from('tardio'))
    const portas = portasDoAgente(sqlApi())
    const alvo = { escritorio_id: ESC, dispositivo_id: dispositivo }
    // O download fica preso: o agente já tem o comando e não o termina antes da desistência.
    const download = objetos.segurar('tardio')
    const id = await enfileirarComando(portas, alvo, { tipo: 'gravar', dados: { raiz_id: raizId, chave: 'Heild/Recebidos/tardio.pdf', pasta: 'Heild/Recebidos', nome: 'tardio.pdf', url: objetos.assinada('GET', 'tardio').url, cabecalhos: {}, tamanho: 6, sha256: sha256('tardio') }, prazo_ms: 60_000 })
    await download.pedido
    await expect(aguardarResultado(portas, ESC, id, AbortSignal.abort())).rejects.toThrow(ErroConector)
    expect(await gravados()).toBe(antesDoTardio)
    download.soltar()
    await esperarAte(async () => (await gravados()) > antesDoTardio, 60_000, 'a gravação tardia na trilha')
    expect(await gravados()).toBe(antesDoTardio + 1)
    // O estado sai na mesma transação do evento, e a resposta repetida não faz outra linha.
    const [tardio] = await banco()`select estado, resultado from agente_comando where id = ${id}`
    expect(tardio.estado).toBe('concluido')
    expect(await concluirComando(portas, alvo, id, tardio.resultado)).toBe(false)
    expect(await gravados()).toBe(antesDoTardio + 1)

    const c = await ferramenta(app, admin, 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(c.corpo.dados).toMatchObject({ ok: true, fora_da_cadeia: 0 })
    // Uma linha por arquivo que de fato nasceu no disco, com o nome que ficou.
    // O que saiu do servidor do escritório também fica na trilha, sem o endereço do envio.
    const lidos = (await banco()`select texto from evento where escritorio_id = ${ESC} and nome = 'agente.arquivo.lido'`).map((e) => e.texto as string)
    expect(lidos.length).toBeGreaterThan(0)
    expect(lidos.join('\n')).not.toMatch(/https?:|X-Amz/i)
    const trilha = (await banco()`select texto from evento where escritorio_id = ${ESC} and nome = 'agente.arquivo.gravado' order by seq`).map((e) => e.texto as string)
    expect(trilha).toHaveLength(4)
    expect(trilha[2]).toBe('O agente gravou "guia DAS março (2).pdf" em "Heild/Recebidos/Clínica Vitória" no servidor do escritório')
    expect(trilha[3]).toContain('"tardio.pdf"')
  })

  it('atualiza só o que foi assinado, e volta atrás se a versão nova não sobe', async () => {
    const assinar = path.join(binarios, 'assinar')
    const publicar = (versao: string, programa: string, chave = 'chave', confia = chaveDePublicacao) =>
      execFileSync(assinar, ['manifesto', '--chave', path.join(binarios, chave), '--confia', confia, '--versao', versao, '--canal', 'estavel', '--pasta', path.join(publicacao, 'estavel'), `linux-${arq}=${programa}`])
    const atualizacao = (estado: string) => esperarAte(async () => {
      const x = await saude()
      return x.saude?.atualizacao?.estado === estado && x
    }, 60_000, `atualização ${estado}`)

    // Assinada com outra chave: não entra.
    const deOutro = execFileSync(assinar, ['chave', '--saida', path.join(binarios, 'chave-de-outro')], { encoding: 'utf8' }).trim().split(' ').at(-1)!
    compilar(path.join(binarios, 'v2'), './cmd/agente-heild', { versao: '0.2.0', chave: chaveDePublicacao })
    publicar('0.2.0', path.join(binarios, 'v2'), 'chave-de-outro', deOutro)
    expect((await atualizacao('recusada')).versao_agente).toBe('0.1.0')

    const inicio = Date.now()
    publicar('0.2.0', path.join(binarios, 'v2'))
    await esperarAte(async () => (await saude()).versao_agente === '0.2.0', 60_000, 'versão 0.2.0 no ar')
    medidas.atualizacao_aplicada = Date.now() - inicio
    await atualizacao('aplicada')

    // Assinada, mas quebrada: o supervisor volta para a anterior.
    await writeFile(path.join(binarios, 'quebrada'), '#!/bin/sh\n# heild-versao{0.3.0}\nexit 3\n', { mode: 0o755 })
    publicar('0.3.0', path.join(binarios, 'quebrada'))
    const depois = await atualizacao('revertida')
    expect(depois.versao_agente).toBe('0.2.0')
    await rm(publicacao, { recursive: true, force: true })
    await online()
    expect((await obter('entrada/boleto.pdf')).r.tamanho).toBe(4)
    const eventos = (await banco()`select nome from evento where escritorio_id = ${ESC} and nome like 'agente.atualiza%'`).map((e) => e.nome)
    expect(eventos).toEqual(expect.arrayContaining(['agente.atualizacao_recusada', 'agente.atualizado', 'agente.atualizacao_revertida']))
  })

  // Que o aviso é empurrado pelo canal, sem o agente pedir nada, está provado em rotas.test.ts.
  it('revogado, perde o canal e não entra mais', async () => {
    const inicio = Date.now()
    const r = await ferramenta(app, admin, 'agente.revogar', { dispositivo_id: dispositivo, motivo: 'troca de servidor' })
    expect(r.status).toBe(200)
    // O agente só escreve isto depois de todas as rotinas dele terminarem.
    await esperarAte(async () => (await noLog('não lê nem envia mais nada')) > 0, 60_000, 'o agente parar de ler e enviar')
    medidas.revogacao = Date.now() - inicio
    expect(await erro(conector.obter(await pedidoObter('entrada/boleto.pdf', 'depois'), sinal()))).toBe('CREDENCIAL_RECUSADA')
    expect((await saude()).online).toBe(false)
    // O que mudar depois não chega ao servidor.
    await criarArquivo(raiz, 'depois-da-revogacao.pdf', 'x')
    expect(await linha('depois-da-revogacao.pdf')).toBeUndefined()
  })
})
