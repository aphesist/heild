import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mudouOAcesso, porAutomacao, semASuspeita, nomesDasEscritas } from '@heild/arquivos'
import { Repositorio } from '@heild/dominio'
import { TipoDocumentoEsquema } from '../../pacotes/arquivos/src/regras.ts'
import { abrirSessao, verificarToken } from '../src/auth/sessao.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { executar } from '../src/executor/executor.ts'
import { LIMITES } from '../src/limites.ts'
import { operacoes } from '../src/executor/operacoes.ts'
import { banco, operacao } from './ajuda.ts'
import { convidarEAceitar, enviar, entrar, esperar, ferramenta, montarMundo, papelDe, type Mundo } from './e2-ajuda.ts'

/**
 * Quem vê um documento só muda pela mão de uma pessoa (`pacotes/arquivos/src/acesso.ts`). Este teste enumera
 * o que escreve em `documento`: as ferramentas tipadas, as operações da porta genérica, as colunas e o SQL
 * direto. O que é novo e não está nas listas daqui derruba o teste, e quem o criou diz em que caso cai.
 */
const ESC = 'esc-andrade'
const INTEGRANTE = { integrante: 'i-atendimento' }
const raiz = path.resolve(import.meta.dirname, '../..')
let m: Mundo
let adm: string
let guias: string
let semFolha: string
type L = Record<string, any>
const doc = async (id: string) => (await banco()`select d.*, to_jsonb(a) as arq from documento d left join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.escritorio_id = ${ESC} and d.id = ${id}`)[0] as L
/** O que cada um vê de fato, pelo que o `sincronizar` entrega: o login só de guias e o colega sem a área de folha. */
async function vistos() {
  const ids = async (t: string) => {
    const r = await m.app.inject({ method: 'GET', url: '/v1/sincronizar', headers: { authorization: `Bearer ${t}` } })
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200)
    const docs = new Set(((r.json().tabelas.documento ?? []) as L[]).map((d) => d.id))
    return Object.entries(S).filter(([, id]) => docs.has(id)).map(([k]) => k)
  }
  return { guias: await ids(guias), semFolha: await ids(semFolha) }
}
/** Tudo o que diz quem vê o documento. O conflito de nome não diz: resolvido, os dois arquivos ficam onde estavam. */
async function acesso(id: string) {
  const { arq, ...d } = await doc(id)
  return {
    ...Object.fromEntries(['tipo', 'cliente_id', 'origem', 'visivel_ao_cliente', 'versao', 'versao_de', 'mensagem_id', 'arquivado_em', 'backend_id'].map((k) => [k, d[k]])), area: d.extras?.area, enviou: d.extras?.enviado_por_login, do_escritorio: d.metadados?.do_escritorio,
    arq: arq && Object.fromEntries(['cliente_id', 'pasta', 'visibilidade_forcada', 'visibilidade_por', 'dono_confirmado', 'conferencia'].map((k) => [k, arq[k] === 'conflito' ? null : arq[k]])), identificacao: arq?.conferencia_detalhe?.identificacao,
  }
}

async function subir(e: L = {}, cliente_id: string | null = 'c2') {
  const papel = papelDe(e.tipo)
  const x = await enviar(m, adm, papel ? 'papel.pdf' : 'extrato.csv', { ...(cliente_id ? { cliente_id } : {}), bytes: papel ?? Buffer.from(`data;historico;valor\n01/10/2026;${randomUUID()};-10,00\n`) })
  const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: x.envio_id, ...e })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  await esperar(() => doc(r.corpo.dados.documento_id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado !== 'aguardando_conferencia')
  return r.corpo.dados.documento_id as string
}
async function doCrm() {
  const id = `dc-${randomUUID()}`
  await banco()`insert into documento (escritorio_id, id, cliente_id, tipo, nome_arquivo, mime, tamanho_bytes, hash_sha256, origem, enviado_por_tipo, backend_id, caminho, visivel_ao_cliente)
    values (${ESC}, ${id}, 'c2', 'contrato', 'a.pdf', 'application/pdf', 1, 'x', 'email', 'pessoa', 'crm:teste', 'a.pdf', true)`
  return id
}

/** Os documentos que os achados usaram, cada um num estado em que uma mudança o abriria a mais gente. */
const S: Record<'contrato' | 'holerite' | 'captura' | 'semDono' | 'solto' | 'conflito' | 'crm', string> = {} as never

beforeAll(async () => {
  // São centenas de chamadas por minuto: um 429 passaria por recusa, e o teste não provaria nada.
  LIMITES.equipe.porMinuto = LIMITES.cliente.porMinuto = 1_000_000
  m = await montarMundo()
  adm = await entrar(m.app, { escritorio_id: ESC, papel: 'administrador' })
  guias = (await convidarEAceitar(m, adm, { cliente_id: 'c2', nome: 'Gilda Fictícia', email: 'gilda.acesso@exemplo.test', papel: 'financeiro', areas: ['guias'] })).token
  const [c] = await banco()`select u.id from usuario u where u.escritorio_id = ${ESC} and u.papel = 'colaborador' and u.situacao = 'ativo'
    and not exists (select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id where v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and s.codigo = 'dp') order by u.id limit 1`
  semFolha = await entrar(m.app, { escritorio_id: ESC, usuario_id: String(c!.id) })
  S.contrato = await subir({ tipo: 'contrato', pasta: 'Entregáveis' })
  S.holerite = await subir({ tipo: 'holerite', pasta: 'Interno' })
  S.captura = await subir({ tipo: 'guia' })
  S.semDono = await subir({ tipo: 'holerite', pasta: 'Interno' })
  S.solto = await subir({ tipo: 'outro', pasta: 'Interno' }, null)
  S.conflito = await subir({ tipo: 'guia' })
  S.crm = await doCrm()
  // A guia que a extensão trouxe, no instante entre a conferência e a leitura: é o que o portal identificou.
  await banco()`update documento_arquivo set conferencia = 'captura', visibilidade_forcada = false, visibilidade_por = 'sistema', leitura_estado = 'sem_leitor', conferencia_detalhe = ${banco().json({ identificacao: { como: 'portal', cnpj: '12345678000195', confere: true, tipo: 'guia' } })} where escritorio_id = ${ESC} and id = ${S.captura}`
  await banco()`update documento set visivel_ao_cliente = false where escritorio_id = ${ESC} and id = ${S.captura}`
  await banco()`update documento_arquivo set conferencia = 'cliente_desconhecido', dono_confirmado = false where escritorio_id = ${ESC} and id = ${S.semDono}`
  await banco()`update documento_arquivo set conferencia = 'conflito' where escritorio_id = ${ESC} and id = ${S.conflito}`
})
afterAll(() => m?.parar())

type Caso = () => Promise<L> | L
const todos = () => Object.values(S).filter((id) => id !== S.crm)
/**
 * Uma entrada por mudança que alteraria quem vê. A ferramenta só do cliente não tem linha. `SEM_DOCUMENTO`: não
 * grava em `documento` nem no que decide quem o vê, e o texto da ferramenta é conferido abaixo.
 */
const SEM_DOCUMENTO = 'não grava em documento'
const motivo = 'teste de quem vê'
const CASOS: Record<string, typeof SEM_DOCUMENTO | Caso[]> = {
  'documento.registrar': [() => novaVersao(S.captura), () => novaVersao(S.contrato, { tipo: 'guia' }), () => novaVersao(S.holerite, { tipo: 'guia' })],
  'documento.atualizar': [() => ({ documento_id: S.contrato, metadados: { tipo: 'guia', area: 'guias', visivel_ao_cliente: 'true' } }), () => ({ documento_id: S.solto, metadados: { do_escritorio: 'true' } })],
  'documento.classificar': [...['guia', 'recibo', 'outro', 'contrato'].map((tipo) => () => cada((documento_id) => ({ documento_id, tipo }))), () => cada((documento_id) => ({ documento_id, tipo: 'guia', confianca: 0.99, competencia: '2026-10' }))],
  'documento.mover': [() => cada((documento_id) => ({ documento_id, pasta: 'Entregáveis' })), () => cada((documento_id) => ({ documento_id, pasta: 'Interno/Outra' })), () => cada((documento_id) => ({ documento_id, cliente_id: 'c3' })), () => cada((documento_id) => ({ documento_id, cliente_id: null, pasta: 'Entregáveis' })), () => ({ documento_id: S.solto, cliente_id: 'c2', pasta: 'Entregáveis' })],
  'documento.marcar_do_escritorio': [() => ({ documento_id: S.solto, do_escritorio: true })],
  'documento.arquivar': [() => cada((documento_id) => ({ documento_id, motivo }))],
  'documento.forcar_visibilidade': [true, false, null].map((visivel) => () => cada((documento_id) => ({ documento_id, visivel, motivo }))),
  'pasta.definir_visibilidade': [true, false].flatMap((visivel) => [{ pasta: 'Interno', visivel, cliente_id: 'c2' }, { pasta: 'Entregáveis', visivel, area: 'guias' }].map((e) => () => e)),
  'documento.confirmar_origem': [() => cada((documento_id) => ({ documento_id, cliente_id: 'c2', tipo: 'guia' })), () => ({ documento_id: S.semDono, cliente_id: 'c3' }), () => ({ documento_id: S.semDono, cliente_id: null })],
  'documento.resolver_conflito': [() => ({ documento_id: S.conflito, decisao: 'arquivar_este', motivo }), () => ({ documento_id: S.conflito, decisao: 'manter_os_dois', motivo })],
  'documento.enviar_cliente': [() => cada((documento_id) => ({ documento_id }))],
  'documento.registrar_entrega': SEM_DOCUMENTO,
  'documento.revogar_link': SEM_DOCUMENTO,
  'pedido.confirmar_implicito': SEM_DOCUMENTO,
  'pedido.cancelar': SEM_DOCUMENTO,
  'raiox.decidir': [() => ({ raiz_id: 'qualquer', pasta: 'x', cliente_id: 'c2' })],
  'raiox.rodar': SEM_DOCUMENTO,
  'armazenamento.configurar': SEM_DOCUMENTO,
  'conta_cliente.convidar': SEM_DOCUMENTO,
  'conta_cliente.reenviar_convite': SEM_DOCUMENTO,
  'conta_cliente.revogar': SEM_DOCUMENTO,
  'pendencia.conferir': SEM_DOCUMENTO,
}
const sessaoDe = async (t: string) => abrirSessao(sqlApi(), await verificarToken(`Bearer ${t}`))
const cada = (f: (id: string) => L) => ({ cada: todos().map(f) })
async function novaVersao(versao_de: string, mais: L = {}) {
  const x = await enviar(m, adm, 'extrato.csv', { cliente_id: 'c2', ...INTEGRANTE, bytes: Buffer.from(`data;historico;valor\n01/10/2026;${randomUUID()};-10,00\n`) })
  return { envio_id: x.envio_id, versao_de, ...mais }
}

/** O texto de cada `definirEscrita`, para dizer o que ela grava e quem a chama. */
const fonte = new Map<string, string>()
const pastaDasFerramentas = path.join(raiz, 'pacotes/arquivos/src/ferramentas')
for (const a of readdirSync(pastaDasFerramentas)) for (const b of readFileSync(path.join(pastaDasFerramentas, a), 'utf8').split(/^definirEscrita\(/m).slice(1)) fonte.set(/nome: '([^']+)'/.exec(b)![1]!, b.split(/^\}\)$/m)[0]!)

describe('ferramentas tipadas', () => {
  it('cada ferramenta de escrita tem um caso aqui', () => {
    expect([...fonte.keys()].sort()).toEqual(nomesDasEscritas().sort())
    // O que é só do cliente não precisa de linha: a ferramenta diz, e o integrante é recusado abaixo.
    const soDoCliente = [...fonte].filter(([, t]) => /^ {2}so: 'cliente'/m.test(t)).map(([n]) => n)
    const deQualquerUm = [...fonte.keys()].filter((n) => !soDoCliente.includes(n))
    const faltam = deQualquerUm.filter((n) => !(n in CASOS))
    expect(faltam, 'ferramenta nova sem caso em CASOS').toEqual([])
    for (const n of Object.keys(CASOS)) expect(fonte.has(n), n).toBe(true)
  })

  it('a que diz não gravar em documento não grava mesmo', () => {
    for (const [n, c] of Object.entries(CASOS)) if (c === SEM_DOCUMENTO) expect(fonte.get(n)!, n).not.toMatch(/'(documento|documento_arquivo|pasta_visivel|pasta_cliente)' ?(as never)?, *\{|reposicionar\(|sugerir\(|registrarEnvio\(/)
  })

  it('de integrante, nenhuma chamada mostra nada: é recusada, vira sugestão ou, na suspeita de cliente errado, esconde até uma pessoa confirmar', async () => {
    const antes = new Map(await Promise.all(Object.values(S).map(async (id) => [id, await acesso(id)] as const)))
    // Os estados de partida são os dos achados: o contrato está à vista do cliente, mas não do login de guias.
    expect((antes.get(S.contrato) as L).visivel_ao_cliente).toBe(true)
    const viam = await vistos()
    expect(viam).toEqual({ guias: ['conflito'], semFolha: expect.not.arrayContaining(['holerite']) })
    expect(viam.semFolha).toEqual(expect.arrayContaining(['contrato', 'crm']))
    let suspeitas = 0
    for (const [nome, casos] of Object.entries(CASOS)) {
      if (!Array.isArray(casos)) continue
      for (const caso of casos) {
        const e = await caso()
        for (const entrada of (e.cada as L[] | undefined) ?? [e]) {
          const r = await ferramenta(m.app, adm, nome, entrada, INTEGRANTE)
          expect(r.status, `${nome} ${JSON.stringify(entrada)} ${JSON.stringify(r.corpo)}`).toBeLessThan(500)
          if (nome === 'documento.registrar') expect(r.corpo.codigo, JSON.stringify(entrada)).toBe('REGRA_DE_NEGOCIO')
          const id = String(entrada.documento_id ?? entrada.versao_de ?? S.contrato)
          const era = antes.get(id) as L
          // A exceção: sugerir outro cliente tira o documento da vista do atual. Confirmado por uma pessoa, tudo volta ao que era.
          const suspeita = nome === 'documento.mover' && 'cliente_id' in entrada && era.cliente_id && entrada.cliente_id !== era.cliente_id && !['captura', 'cliente_desconhecido'].includes(era.arq.conferencia)
          expect(await acesso(id), `${nome} ${JSON.stringify(entrada)}`).toEqual(suspeita ? { ...era, visivel_ao_cliente: false, arq: { ...era.arq, conferencia: 'cliente_mudou' } } : era)
          if (!suspeita) continue
          suspeitas++
          expect((await ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id: id, cliente_id: era.cliente_id })).status).toBe(200)
          expect(await acesso(id), `${nome} ${JSON.stringify(entrada)}, confirmado`).toEqual(era)
        }
      }
    }
    expect(suspeitas).toBeGreaterThanOrEqual(6)
    expect(await vistos()).toEqual(viam)
    // As sugestões ficaram para uma pessoa ver.
    expect((await doc(S.contrato)).extras).toMatchObject({ triar: true, pasta_sugerida: expect.any(String), sugerido_por: expect.any(String) })
    expect((await doc(S.semDono)).extras).toHaveProperty('cliente_sugerido')
  }, 240_000)

  it('de integrante, o registro novo com cada tipo dito nasce fora da vista do cliente, em qualquer pasta', async () => {
    const antes = (await vistos()).guias
    for (const tipo of TipoDocumentoEsquema.options) for (const pasta of [undefined, 'Entregáveis']) {
      const { versao_de: _v, ...e } = await novaVersao('', { tipo, ...(pasta ? { pasta } : {}) })
      void _v
      const r = await ferramenta(m.app, adm, 'documento.registrar', e, INTEGRANTE)
      expect(r.status, `${tipo} ${JSON.stringify(r.corpo)}`).toBe(200)
      const id = r.corpo.dados.documento_id as string
      const d = await esperar(() => doc(id), (x) => x.arq.leitura_estado !== 'pendente' && x.arq.estado !== 'aguardando_conferencia')
      expect(d, `${tipo} ${pasta}`).toMatchObject({ tipo: tipo === 'outro' ? expect.any(String) : tipo, visivel_ao_cliente: false })
      expect((await ferramenta(m.app, guias, 'documento.obter', { documento_id: id }, { chave: null })).status, `${tipo} ${pasta}`).toBe(404)
      const colega = (await ferramenta(m.app, semFolha, 'documento.obter', { documento_id: id }, { chave: null })).status
      expect(colega === 200, `${tipo}: o colega sem o DP`).toBe(!['folha', 'holerite'].includes(tipo))
    }
    expect((await vistos()).guias).toEqual(antes)
  }, 120_000)

  it('de integrante, dizer que é folha ou holerite só fecha: nada mais muda, e ninguém passa a ver', async () => {
    for (const tipo of ['folha', 'holerite']) {
      const ids = [await subir({ tipo: 'contrato', pasta: 'Entregáveis' }), await subir({ tipo: 'guia' }), await subir({ tipo: 'outro', pasta: 'Interno' })]
      for (const documento_id of ids) {
        const era = await acesso(documento_id)
        expect((await ferramenta(m.app, semFolha, 'documento.obter', { documento_id }, { chave: null })).status, tipo).toBe(200)
        expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id, tipo }, INTEGRANTE)).corpo.dados, tipo).toMatchObject({ triar: true, tipo_sugerido: tipo })
        expect(await acesso(documento_id), tipo).toEqual(era)
        for (const t of [guias, semFolha]) expect((await ferramenta(m.app, t, 'documento.obter', { documento_id }, { chave: null })).status, tipo).toBe(404)
      }
    }
  }, 60_000)

  it('por qualquer origem que não seja a tela, a pessoa também só sugere: MCP, chat, job, evento e extensão', async () => {
    const { perfil } = await sessaoDe(adm)
    const pessoa = { tipo: 'pessoa', perfil }
    const integrante = { tipo: 'integrante', id: 'i-atendimento', nome: 'Atendimento', dono: perfil }
    const casos: [string, L][] = [
      ...['mcp', 'chat', 'job', 'evento', 'api_externa', 'extensao', 'core', 'migracao'].map((origem) => [`pessoa por ${origem}`, { ator: pessoa, origem }] as [string, L]),
      ...['tela', 'mcp', 'chat', 'job'].map((origem) => [`integrante por ${origem}`, { ator: integrante, origem }] as [string, L]),
      ['sistema por job', { ator: { tipo: 'sistema', nome: 'Motor' }, origem: 'job' }],
    ]
    expect(porAutomacao({ ator: pessoa, origem: 'tela' })).toBe(false)
    const id = await subir({ tipo: 'contrato', pasta: 'Entregáveis' })
    const era = await acesso(id)
    const chamar = async (ctx: L, nome: string, e: L) => {
      const s = await sessaoDe(adm)
      return executar(sqlApi(), { sessao: { ...s, ctx: ctx as never }, comando: { tipo: 'operacao', operacao: `arquivos.${nome.replace(/[._]([a-z])/g, (_x, l: string) => l.toUpperCase())}`, argumentos: [e], ids: [] }, chave: `origem-${randomUUID()}`, validarApenas: false, rotulo: nome, confiavel: true, entradaOriginal: e })
    }
    for (const [quem, ctx] of casos) {
      expect(porAutomacao(ctx as never), quem).toBe(true)
      for (const [nome, e] of [
        ['documento.classificar', { tipo: 'guia' }], ['documento.mover', { pasta: 'Interno/Outra' }], ['documento.arquivar', { motivo }],
        ['documento.forcar_visibilidade', { visivel: false, motivo }], ['documento.enviar_cliente', {}],
      ] as const) {
        const r = await chamar(ctx, nome, { documento_id: id, ...e })
        expect(r.status, `${quem} ${nome} ${JSON.stringify(r.corpo)}`).toBeLessThan(500)
        expect(await acesso(id), `${quem} ${nome} ${JSON.stringify(r.corpo)}`).toEqual(era)
      }
    }
    // A mesma chamada, da mesma pessoa na tela, muda.
    expect((await chamar({ ator: pessoa, origem: 'tela' }, 'documento.classificar', { documento_id: id, tipo: 'guia' })).status).toBe(200)
    expect((await doc(id)).tipo).toBe('guia')
  }, 120_000)

  it('o login do cliente não muda quem vê documento nenhum, por ferramenta nem pela porta genérica', async () => {
    const antes = new Map(await Promise.all(Object.values(S).map(async (id) => [id, await acesso(id)] as const)))
    const viam = await vistos()
    for (const [nome, casos] of Object.entries(CASOS)) {
      if (!Array.isArray(casos) || nome === 'documento.registrar') continue
      for (const caso of casos) {
        const e = await caso()
        for (const entrada of (e.cada as L[] | undefined) ?? [e]) {
          const r = await ferramenta(m.app, guias, nome, entrada)
          expect(r.status, `${nome} ${JSON.stringify(entrada)} ${JSON.stringify(r.corpo)}`).toBeGreaterThanOrEqual(400)
          expect(r.status, `${nome} ${JSON.stringify(r.corpo)}`).toBeLessThan(500)
        }
      }
    }
    for (const id of Object.values(S)) for (const campos of [{ tipo: 'guia' }, { visivel_ao_cliente: true }, { extras: { area: 'guias' } }, { cliente_id: 'c3' }])
      expect((await operacao(m.app, guias, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [id, campos] })).status, JSON.stringify(campos)).toBeGreaterThanOrEqual(400)
    for (const id of Object.values(S)) expect(await acesso(id)).toEqual(antes.get(id))
    expect(await vistos()).toEqual(viam)
  }, 120_000)

  it('o envio ao cliente que uma pessoa aprova no cartão passa pela mesma barreira', async () => {
    const id = await subir({ tipo: 'guia', pasta: 'Interno' })
    const r = await ferramenta(m.app, adm, 'documento.enviar_cliente', { documento_id: id, avisar_por_email: false }, INTEGRANTE)
    expect(r.status, JSON.stringify(r.corpo)).toBe(202)
    expect((await doc(id)).visivel_ao_cliente).toBe(false)
    const a = await ferramenta(m.app, adm, 'aprovacao.decidir', { cartao_id: r.corpo.cartao_id, decisao: 'aprovado' })
    expect(a.status, JSON.stringify(a.corpo)).toBe(200)
    expect(await doc(id)).toMatchObject({ visivel_ao_cliente: true, arq: { visibilidade_forcada: true } })
  })

  it('as do cliente recusam o integrante', async () => {
    for (const [n, t] of fonte) if (/^ {2}so: 'cliente'/m.test(t)) expect((await ferramenta(m.app, adm, n, {}, INTEGRANTE)).status, n).toBeGreaterThanOrEqual(400)
  })

  it('a pessoa aplica a sugestão só com os setores do tipo que sai e do que entra', async () => {
    const [f] = await banco()`select u.id from usuario u where u.escritorio_id = ${ESC} and u.papel = 'colaborador' and u.situacao = 'ativo'
      and exists (select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id where v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and s.codigo = 'fiscal')
      and not exists (select 1 from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id where v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and s.codigo = 'societario') order by u.id limit 1`
    const fiscal = await entrar(m.app, { escritorio_id: ESC, usuario_id: String(f!.id) })
    expect((await ferramenta(m.app, fiscal, 'documento.classificar', { documento_id: S.contrato, tipo: 'guia' })).status).toBe(403)
    const c = await subir({ tipo: 'contrato', pasta: 'Interno' })
    await banco()`update documento_arquivo set conferencia = 'cliente_desconhecido' where escritorio_id = ${ESC} and id = ${c}`
    expect((await ferramenta(m.app, fiscal, 'documento.confirmar_origem', { documento_id: c, cliente_id: 'c2', tipo: 'guia' })).status).toBe(403)
    expect((await operacao(m.app, fiscal, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [S.crm, { tipo: 'guia' }] })).status).toBe(403)
    expect(await acesso(S.crm)).toMatchObject({ tipo: 'contrato' })
    expect((await ferramenta(m.app, adm, 'documento.classificar', { documento_id: c, tipo: 'guia' })).status).toBe(200)
    expect(await doc(c)).toMatchObject({ tipo: 'guia', extras: { triar: false, tipo_sugerido: null } })
  })
})

describe('integrante suspeita que o documento é de outro cliente', () => {
  const mover = (e: L, o: L = {}) => ferramenta(m.app, adm, 'documento.mover', e, o as never)
  const avisos = async () => Number((await banco()`select count(*)::int as n from notificacao where escritorio_id = ${ESC} and titulo = 'Documento pode estar no cliente errado'`)[0]!.n)
  const confirmar = (documento_id: string, cliente_id: string | null) => ferramenta(m.app, adm, 'documento.confirmar_origem', { documento_id, cliente_id })
  const ESCONDIDO = { visivel_ao_cliente: false, cliente_id: 'c2', arq: { cliente_id: 'c2', conferencia: 'cliente_mudou' } }
  // O teto é por cliente e por hora: cada teste começa a hora do zero.
  const zerarHora = () => banco()`delete from notificacao where escritorio_id = ${ESC} and id like 'nt-junto-%'`
  beforeEach(zerarHora)

  it('no máximo 10 por cliente e por hora, com um aviso só; e a sugestão que uma pessoa recusou não volta', async () => {
    const n = await avisos()
    const ids: string[] = []
    for (let i = 0; i < 12; i++) ids.push(await subir({ tipo: 'guia' }))
    // A hora não pode virar no meio das doze.
    const falta = 3_600_000 - (Date.now() % 3_600_000)
    if (falta < 20_000) await new Promise((ok) => setTimeout(ok, falta + 100))
    const respostas = []
    for (const id of ids) respostas.push(await mover({ documento_id: id, cliente_id: 'c3' }, INTEGRANTE))
    expect(respostas.map((r) => r.status)).toEqual([...Array(10).fill(200), 422, 422])
    expect(JSON.stringify(respostas[10]!.corpo)).toContain('Uma pessoa precisa conferir')
    for (const [i, id] of ids.entries()) expect((await doc(id)).visivel_ao_cliente, String(i)).toBe(i >= 10)
    expect(await avisos()).toBe(n + 1)
    const [a] = await banco()`select corpo from notificacao where escritorio_id = ${ESC} and id like 'nt-junto-%'`
    expect(a!.corpo).toContain('10 documentos')
    // Mudar o palpite de um já escondido não conta de novo, e o de outro cliente tem a hora dele.
    expect((await mover({ documento_id: ids[0]!, cliente_id: null }, INTEGRANTE)).status).toBe(200)
    expect((await mover({ documento_id: ids[0]!, cliente_id: 'c3' }, INTEGRANTE)).status).toBe(200)
    // Recusada, por confirmar ou por mover, não se repete, nem na hora seguinte. A que ninguém recusou vale.
    expect((await confirmar(ids[0]!, 'c2')).status).toBe(200)
    expect((await mover({ documento_id: ids[1]!, cliente_id: 'c2' })).status).toBe(200)
    await zerarHora()
    for (const id of ids.slice(0, 2)) {
      expect(JSON.stringify((await mover({ documento_id: id, cliente_id: 'c3' }, INTEGRANTE)).corpo)).toContain('já recusou')
      expect((await doc(id)).visivel_ao_cliente).toBe(true)
    }
    expect((await mover({ documento_id: ids[0]!, cliente_id: null }, INTEGRANTE)).status).toBe(200)
    expect((await mover({ documento_id: ids[11]!, cliente_id: 'c3' }, INTEGRANTE)).status).toBe(200)
  })

  it('some do cliente na hora, com o porquê, avisa o setor uma vez, e a pessoa desfaz num gesto', async () => {
    const id = await subir({ tipo: 'guia' })
    expect((await doc(id)).visivel_ao_cliente).toBe(true)
    const n = await avisos()
    const r = await mover({ documento_id: id, cliente_id: 'c3', motivo: 'O CNPJ da guia é o de outra empresa' }, INTEGRANTE)
    expect(r.corpo.dados, JSON.stringify(r.corpo)).toMatchObject({ visivel_ao_cliente: false, cliente_sugerido: 'c3' })
    expect(await doc(id)).toMatchObject({ ...ESCONDIDO, extras: { cliente_sugerido: 'c3', sugestao_motivo: 'O CNPJ da guia é o de outra empresa', triar: true } })
    expect((await vistos()).guias).toEqual(['conflito'])
    expect((await ferramenta(m.app, guias, 'documento.obter', { documento_id: id }, { chave: null })).status).toBe(404)
    expect((await ferramenta(m.app, adm, 'documento.obter', { documento_id: id }, { chave: null })).corpo.dados).toMatchObject({ conferencia: 'cliente_mudou', sugestao_motivo: 'O CNPJ da guia é o de outra empresa' })
    const [a] = await banco()`select * from notificacao where escritorio_id = ${ESC} and titulo = 'Documento pode estar no cliente errado' order by criado_em desc limit 1`
    expect(a!.corpo).not.toContain('papel.pdf')
    const doFiscal = (await banco()`select v.usuario_id as u from vinculo_setor v join setor s on s.escritorio_id = v.escritorio_id and s.id = v.setor_id join usuario u on u.escritorio_id = v.escritorio_id and u.id = v.usuario_id where v.escritorio_id = ${ESC} and s.codigo = 'fiscal' and u.situacao = 'ativo'`).map((l) => l.u)
    expect(doFiscal.length).toBeGreaterThan(0)
    expect(new Set(a!.destinatario_ids)).toEqual(new Set(doFiscal))
    // De novo, com outro palpite: segue escondido, vale o último, e ninguém recebe outro aviso.
    expect((await mover({ documento_id: id, cliente_id: null }, INTEGRANTE)).status).toBe(200)
    expect(await doc(id)).toMatchObject({ ...ESCONDIDO, extras: { cliente_sugerido: null }, arq: { conferencia_detalhe: { cliente_sugerido: null, estava_visivel: true } } })
    expect(await avisos()).toBe(n + 1)
    // Integrante não desfaz, por nenhuma porta.
    for (const [f, e] of [['documento.confirmar_origem', { cliente_id: 'c2' }], ['documento.forcar_visibilidade', { visivel: true, motivo }]] as const) expect((await ferramenta(m.app, adm, f, { documento_id: id, ...e }, INTEGRANTE)).status, f).toBeGreaterThanOrEqual(400)
    await mover({ documento_id: id, cliente_id: 'c2' }, INTEGRANTE)
    expect(await doc(id)).toMatchObject(ESCONDIDO)
    expect((await confirmar(id, 'c2')).status).toBe(200)
    const d = await doc(id)
    expect(d).toMatchObject({ visivel_ao_cliente: true, extras: { triar: false }, arq: { conferencia: null, conferencia_detalhe: null } })
    expect(d.extras).not.toHaveProperty('cliente_sugerido')
    expect(d.extras).not.toHaveProperty('sugestao_motivo')
  })

  it('confirmado o mesmo cliente, volta o que a pessoa tinha decidido, por mover ou por confirmar', async () => {
    for (const visivel of [true, false]) for (const porMover of [true, false]) {
      const id = await subir({ tipo: 'guia', pasta: visivel ? 'Interno' : 'Entregáveis' })
      expect((await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel, motivo })).status).toBe(200)
      expect((await mover({ documento_id: id, cliente_id: 'c3' }, INTEGRANTE)).status).toBe(200)
      expect(await doc(id)).toMatchObject(ESCONDIDO)
      expect((porMover ? await mover({ documento_id: id, cliente_id: 'c2' }) : await confirmar(id, 'c2')).status).toBe(200)
      expect(await doc(id), `${visivel} ${porMover}`).toMatchObject({ visivel_ao_cliente: visivel, arq: { visibilidade_forcada: visivel, conferencia: null } })
    }
  })

  it('o que esperava alguém mostrar continua esperando: dizer de quem é não mostra', async () => {
    const x = await enviar(m, adm, 'extrato.csv', { cliente_id: 'c2', ...INTEGRANTE, bytes: Buffer.from(`data;historico;valor\n01/10/2026;${randomUUID()};-10,00\n`) })
    const r = await ferramenta(m.app, adm, 'documento.registrar', { envio_id: x.envio_id, tipo: 'guia' }, INTEGRANTE)
    const id = String(r.corpo.dados?.documento_id)
    const era = await esperar(() => doc(id), (d) => d.arq.leitura_estado !== 'pendente' && d.arq.estado === 'disponivel')
    expect(era).toMatchObject({ visivel_ao_cliente: false, arq: { visibilidade_forcada: false, visibilidade_por: 'sistema' } })
    for (const [f, para] of [['documento.confirmar_origem', 'c3'], ['documento.mover', null]] as const) {
      expect((await mover({ documento_id: id, cliente_id: para }, INTEGRANTE)).status).toBe(200)
      expect((await ferramenta(m.app, adm, f, { documento_id: id, cliente_id: 'c2' })).status).toBe(200)
      expect(await doc(id), f).toMatchObject({ visivel_ao_cliente: false, arq: { visibilidade_forcada: false, visibilidade_por: 'sistema', conferencia: null } })
    }
  })

  it('confirmado o outro, vai para ele pela regra da pasta, sem o que valia para o anterior', async () => {
    const id = await subir({ tipo: 'guia', pasta: 'Interno' })
    await ferramenta(m.app, adm, 'documento.forcar_visibilidade', { documento_id: id, visivel: true, motivo })
    await mover({ documento_id: id, cliente_id: 'c3' }, INTEGRANTE)
    expect((await confirmar(id, 'c3')).status).toBe(200)
    expect(await doc(id)).toMatchObject({ cliente_id: 'c3', visivel_ao_cliente: false, arq: { visibilidade_forcada: null, conferencia: null } })
  })

  it('o anexo do CRM também some e volta; o conflito de nome não se perde; a captura não se solta sozinha', async () => {
    const crm = await doCrm()
    expect((await mover({ documento_id: crm, cliente_id: 'c3' }, INTEGRANTE)).status).toBe(200)
    expect(await doc(crm)).toMatchObject(ESCONDIDO)
    expect((await confirmar(crm, 'c2')).status).toBe(200)
    expect(await doc(crm)).toMatchObject({ visivel_ao_cliente: true, arq: { conferencia: null } })
    const id = await subir({ tipo: 'guia' })
    await banco()`update documento_arquivo set conferencia = 'conflito', conferencia_detalhe = '{"pedido":"a","gravado":"b"}' where escritorio_id = ${ESC} and id = ${id}`
    await mover({ documento_id: id, cliente_id: 'c3' }, INTEGRANTE)
    expect(await doc(id)).toMatchObject(ESCONDIDO)
    await confirmar(id, 'c2')
    expect(await doc(id)).toMatchObject({ visivel_ao_cliente: true, arq: { conferencia: 'conflito', conferencia_detalhe: { pedido: 'a', gravado: 'b' } } })
  })

  it('a barreira só aceita o par: esconder sem sugerir e sugerir sem esconder são recusados', () => {
    const d = { id: 'x', cliente_id: 'c2', visivel_ao_cliente: true, extras: { area: 'guias' } } as L
    const a = { id: 'x', conferencia: null, conferencia_detalhe: null } as L
    const da = { ...a, conferencia: 'cliente_mudou' }
    const sug = (v: boolean, c: string | null = 'c3') => ({ ...d, visivel_ao_cliente: v, extras: { ...d.extras, cliente_sugerido: c } })
    const ve = (doc: L, arq: L) => [mudouOAcesso('documento', d, semASuspeita('documento', d, doc, { doc, arq })), mudouOAcesso('documento_arquivo', a, semASuspeita('documento_arquivo', a, arq, { doc, arq }))]
    expect(ve(sug(false), da)).toEqual([null, null])
    expect(ve(sug(false, null), da)).toEqual([null, null])
    expect(ve({ ...d, visivel_ao_cliente: false }, da)).toEqual(['visivel_ao_cliente', 'conferencia'])
    for (const c of ['c3', null]) expect(ve(sug(true, c), a)[0]).toBe('extras.cliente_sugerido')
    expect(ve(sug(false, 'c2'), da)[0]).toBe('visivel_ao_cliente')
    expect(ve({ ...sug(false), tipo: 'guia' }, da)[0]).toBe('tipo')
    expect(ve({ ...sug(false), cliente_id: 'c3' }, da)[0]).not.toBeNull()
    expect(ve(sug(false), { ...da, visibilidade_forcada: true })[1]).toBe('visibilidade_forcada')
  })
})

describe('porta genérica', () => {
  const daTabela = [...operacoes.values()].filter((o) => o.repositorio instanceof Repositorio && o.repositorio.tabela === 'documento').map((o) => o.nome)
  /** O que muda quem vê, coluna a coluna, com um valor diferente do que os documentos têm. */
  const MUDANCAS: L = {
    tipo: 'guia', cliente_id: 'c3', origem: 'upload_cliente_app', visivel_ao_cliente: null, versao: 9, versao_de: 'outro', mensagem_id: 'outra', arquivado_em: '2026-12-01T00:00:00.000Z', backend_id: 'crm:outro',
    extras: { area: 'guias' }, metadados: { do_escritorio: true },
  }
  /** As colunas que não dizem quem vê. Coluna nova entra aqui ou em `acesso.ts`. */
  const LIVRES = 'escritorio_id id criado_em atualizado_em versao_linha competencia nome_arquivo mime tamanho_bytes hash_sha256 enviado_por_tipo enviado_por_id caminho tarefa_id entidade_tipo entidade_id ordem'.split(' ')
  const LIVRES_ARQ = 'escritorio_id id criado_em atualizado_em versao_linha motivo_recusa chave_processamento processamento_expira_em chave_entrega entrega_expira_em gravacao gravacao_erro gravacao_falhou_em raiz_id id_externo caminho_origem versao_externa sha256_origem modificado_em bytes_ausentes_desde visibilidade_motivo leitura_estado leitura_tentativas leitura_adiada leitura_ciclos leitura_ciclo_em leitura lida_em chave_texto chave_miniatura texto_busca busca_erro busca_erro_em busca_pedida_em'.split(' ')

  it('toda coluna de documento e documento_arquivo está classificada', async () => {
    const colunas = async (t: string) => (await banco()`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${t}`).map((l) => String(l.c))
    expect((await colunas('documento')).filter((c) => !LIVRES.includes(c) && !(c in MUDANCAS)), 'coluna nova em documento').toEqual([])
    const MEXE: L = { cliente_id: 'c3', pasta: 'x', pasta_fixada: true, visibilidade_forcada: true, visibilidade_por: 'x', dono_confirmado: false, estado: 'x', suspeita_mensagem_id: 'x', conferencia: 'captura', conferencia_detalhe: { identificacao: { como: 'portal' } } }
    expect((await colunas('documento_arquivo')).filter((c) => !LIVRES_ARQ.includes(c) && !(c in MEXE)), 'coluna nova em documento_arquivo').toEqual([])
    // A barreira do executor pega cada uma, em linha que já existe.
    for (const [k, v] of Object.entries(MEXE)) expect(mudouOAcesso('documento_arquivo', { id: 'x' }, { id: 'x', [k]: v }), k).not.toBeNull()
    for (const [k, v] of Object.entries(MUDANCAS)) expect(mudouOAcesso('documento', { id: 'x', visivel_ao_cliente: true }, { id: 'x', visivel_ao_cliente: true, [k]: v }), k).not.toBeNull()
    for (const k of [...LIVRES, 'nada']) expect(mudouOAcesso('documento', { id: 'x' }, { id: 'x', [k]: 'y' }), k).toBeNull()
    for (const k of ['pasta_visivel', 'pasta_cliente']) expect(mudouOAcesso(k, undefined, { id: 'x' })).toBe('pasta')
    // Tirar a suspeita de pessoal também abre.
    expect(mudouOAcesso('documento', { tipo: 'outro', extras: { tipo_sugerido: 'holerite' } }, { tipo: 'outro', extras: {} })).toBe('extras.tipo_sugerido')
    expect(mudouOAcesso('documento', { tipo: 'outro', extras: {} }, { tipo: 'outro', extras: { tipo_sugerido: 'holerite' } })).toBeNull()
  })

  it('cada operação de documentos, de integrante, é recusada ou não muda quem vê', async () => {
    const ARGUMENTOS: Record<string, (id: string) => unknown[][]> = {
      atualizar: (id) => Object.entries(MUDANCAS).map(([k, v]) => [id, { [k]: v }]),
      arquivar: (id) => [[id]],
      criar: () => [[{ ...MUDANCAS, cliente_id: 'c2', versao_de: null, mensagem_id: null, visivel_ao_cliente: true, metadados: {}, origem: 'email', nome_arquivo: 'x.pdf', mime: 'application/pdf', tamanho_bytes: 1, hash_sha256: 'x', caminho: '' }]],
      // Sem um caso próprio: a chamada com o id tem de deixar tudo como está.
      desarquivar: (id) => [[id]], excluir: (id) => [[id]], reverter: (id) => [[id, { tipo: 'guia' }]], desfazerCriacao: (id) => [[id]], restaurar: (id) => [[id]], reordenar: (id) => [[[id]], [id, 1]], mover: (id) => [[id, 'c3'], [id, { cliente_id: 'c3' }]],
    }
    const metodos = daTabela.map((n) => n.split('.').at(-1)!)
    expect(metodos).toEqual(expect.arrayContaining(['criar', 'atualizar']))
    expect(metodos.filter((x) => !(x in ARGUMENTOS)), 'operação nova de documentos sem caso').toEqual([])
    const total = async () => Number((await banco()`select count(*)::int as n from documento where escritorio_id = ${ESC} and visivel_ao_cliente`)[0]!.n)
    const visiveis = await total()
    for (const id of [S.contrato, S.holerite, S.crm]) {
      const antes = await acesso(id)
      for (const op of daTabela)
        for (const argumentos of ARGUMENTOS[op.split('.').at(-1)!]!(id)) {
          const r = await operacao(m.app, adm, { tipo: 'operacao', operacao: op, argumentos }, INTEGRANTE)
          expect(await acesso(id), `${op} ${JSON.stringify(argumentos)} ${JSON.stringify(r.corpo)}`).toEqual(antes)
          if (op.endsWith('.atualizar') && !('visivel_ao_cliente' in (argumentos[1] as L))) expect(r.status, `${op} ${JSON.stringify(argumentos)}`).toBeGreaterThanOrEqual(400)
        }
      const { arq: _a, ...linha } = JSON.parse(JSON.stringify(await doc(id))) as L
      void _a
      for (const [k, v] of Object.entries(MUDANCAS)) {
        await operacao(m.app, adm, { tipo: 'linhas', gravar: [{ tabela: 'documento', linha: { ...linha, [k]: v } }], remover: [] }, INTEGRANTE)
        expect(await acesso(id), `linhas ${k}`).toEqual(antes)
      }
    }
    expect(await total()).toBe(visiveis)
  }, 240_000)

  it('nem uma pessoa troca por ela o tipo do que está no índice', async () => {
    const antes = await acesso(S.contrato)
    expect((await operacao(m.app, adm, { tipo: 'operacao', operacao: 'documentos.atualizar', argumentos: [S.contrato, { tipo: 'guia' }] })).corpo).toMatchObject({ codigo: 'USE_FERRAMENTA_TIPADA', campo: 'documento.tipo' })
    expect(await acesso(S.contrato)).toEqual(antes)
  })
})

it('no banco, só a conta da API escreve em documento, e gatilho nenhum muda quem vê', async () => {
  const contas = await banco()`select distinct grantee as c from information_schema.role_table_grants where table_schema = 'public' and table_name in ('documento', 'documento_arquivo') and privilege_type in ('INSERT', 'UPDATE', 'DELETE') and grantee not in (select rolname from pg_roles where rolsuper)`
  // `service_role` é a administração do Supabase, que ignora o RLS por definição: nada na Heild entra com ela.
  expect(contas.map((x) => x.c).sort()).toEqual(['api_executor', 'service_role'])
  const gatilhos = await banco()`select distinct p.proname as f from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal and t.tgrelid in ('public.documento'::regclass, 'public.documento_arquivo'::regclass)`
  // O do CRM (`documento_de_remetente_provado`) só recusa: não muda linha nenhuma.
  expect(gatilhos.map((x) => x.f).sort()).toEqual(['anotar_mudanca', 'documento_de_remetente_provado', 'marcar_versao', 'recusar_operacao', 'tocar_atualizado_em'])
})

it('o SQL direto em documento está só onde se sabe', () => {
  /** Arquivo → por que ele não é um caminho de integrante para quem vê o documento. */
  const SABIDOS: Record<string, string> = {
    'pacotes/arquivos/src/conversa.ts': 'esconde dos dois clientes e espera uma pessoa',
    'pacotes/arquivos/src/trabalhador/index.ts': 'arquivo físico e reinício da leitura',
    'pacotes/arquivos/src/trabalhador/indice.ts': 'o que a pessoa fez no armazenamento do escritório',
    'pacotes/arquivos/src/trabalhador/documentos.ts': 'conferência, leitura e recálculo do que uma pessoa decidiu',
    'pacotes/integrantes/src/escolha.ts': 'só acrescenta a decisão em metadados',
    // O CRM diz de que cliente é o anexo da conversa. Integrante só tira o cliente; quem põe é pessoa. Falta refazer a
    // visibilidade na troca, como `documento.confirmar_origem`: seção 9 do BE-E2.md, no PR que segue os dois.
    'pacotes/crm/src/ferramentas/conversas.ts': 'o dono do anexo, dito por uma pessoa',
    'pacotes/crm/src/ferramentas/leads.ts': 'o anexo sem dono de um lead que virou cliente',
    'pacotes/crm/src/ferramentas/mensagens.ts': 'o anexo segue a mensagem que uma pessoa moveu',
    'pacotes/crm/src/tempos.ts': 'o anexo que chega nasce fora da vista do cliente',
    'pacotes/crm/src/triar-email.ts': 'só liga o anexo à tarefa, o que nunca abre: o recorte da tarefa se soma',
    'pacotes/integrantes/src/avaliacao/avaliar.ts': 'semente da avaliação',
    'pacotes/processos/src/procedimentos/contabil/competencia-documento.ts': 'só a competência',
  }
  const achados: string[] = []
  const andar = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && e.name !== 'node_modules') andar(p)
      else if (/\.ts$/.test(e.name) && /(insert into|update|delete from) (public\.)?(documento|documento_arquivo)\b/i.test(readFileSync(p, 'utf8'))) achados.push(path.relative(raiz, p))
    }
  }
  for (const p of readdirSync(path.join(raiz, 'pacotes'))) andar(path.join(raiz, 'pacotes', p, 'src'))
  andar(path.join(raiz, 'servidor/src'))
  expect(achados.sort()).toEqual(Object.keys(SABIDOS).sort())
  // Com o nome da tabela numa variável, a lista acima não pega: só o executor (que passa por `conferirRecorte`), a semente
  // e duas cargas que escolhem entre tabelas delas (a do CNPJ e o ritmo das conexões).
  const dinamico: string[] = []
  const procurar = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && e.name !== 'node_modules') procurar(p)
      else if (/\.ts$/.test(e.name) && /(insert into|update|delete from) +(public\.|")?(\$\{|%(\d+\$)?[Is])/i.test(readFileSync(p, 'utf8'))) dinamico.push(path.relative(raiz, p))
    }
  }
  for (const p of readdirSync(path.join(raiz, 'pacotes'))) procurar(path.join(raiz, 'pacotes', p, 'src'))
  procurar(path.join(raiz, 'servidor/src'))
  expect(dinamico.sort()).toEqual(['pacotes/conectores-abertos/src/cnpj/carga.ts', 'pacotes/conectores/src/limites.ts', 'servidor/src/banco/semear.ts', 'servidor/src/executor/executor.ts'])
  // Função ou gatilho de migração que escrevesse em documento passaria por fora de tudo: não há nenhum.
  const migracoes = path.join(raiz, 'app/supabase/migrations')
  for (const a of readdirSync(migracoes)) expect(readFileSync(path.join(migracoes, a), 'utf8'), a).not.toMatch(/(insert\s+into|update|delete\s+from)\s+(only\s+)?(public\.)?"?(documento|documento_arquivo)"?\s/i)
  // As chaves que os procedimentos gravam em `metadados` nunca são a marca do escritório.
  const integrantes = path.join(raiz, 'pacotes/integrantes/src/setores')
  for (const a of readdirSync(integrantes)) expect(readFileSync(path.join(integrantes, a), 'utf8')).not.toMatch(/chave_metadados: 'do_escritorio'/)
})
