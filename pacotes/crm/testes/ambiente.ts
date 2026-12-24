import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { comEscritorio, contextoDeIntegrante, criarProcessos, integranteDoSetor, selarCartao, type ContextoExec, type Envelope, type Sql } from '@heild/processos'
import { extensaoIntegrantes, procedimentosDosIntegrantes } from '@heild/integrantes'
import { documento, esperar, fornecedorSimulado, pessoa, semear, sqlAdmin, URL_BANCO, type Semente } from '../../integrantes/testes/ambiente.ts'
import { assinarCartao, assinaturaConfere } from '../../../servidor/src/executor/assinatura.ts'
import { adaptadorEmailLocal } from '../src/adaptadores/local.ts'
import { armazemLocal } from '../src/armazem.ts'
import { processarEntradas, receberWebhook } from '../src/entrada.ts'
import { segredosDoAmbiente } from '../src/externo.ts'
import { adaptadoresPadrao, extensaoCrm, gesEmailTriar, type ConfigCrm } from '../src/index.ts'
import { comRequisicao } from '../src/nucleo.ts'
import { avisarCanceladas, drenarCanal } from '../src/saida.ts'
import { estadoWaha, mensagemWaha, pedidoWaha, SEGREDOS, Simulador } from './simuladores.ts'

export { documento, esperar, fornecedorSimulado, pessoa, semear, sqlAdmin, type Semente }

/** O par do selo: a API assina a decisão, e o teste confere com a pública. */
export const PAR = generateKeyPairSync('ed25519')

/** Ritmo de teste: sem digitação, intervalo nem hora de aviso, salvo onde o teste mede o ritmo. */
export const RITMO_ZERO: Partial<ConfigCrm> = { digitando: { ms_por_letra: 0, minimo_ms: 0, maximo_ms: 0 }, intervalo_iniciadas_s: [0, 0], juntar_mensagens_s: 1, avisos: { inicio: '00:00', fim: '24:00', dias: [0, 1, 2, 3, 4, 5, 6] } }

export async function montar(o: { workers?: boolean; /** Com os workers no ar, a entrada e a saída só andam por `entregar` e `drenar`: um laço no meio pegaria a trava do canal que o teste está drenando. */ saida_parada?: boolean; config?: Partial<ConfigCrm>; responder?: (f: ReturnType<typeof fornecedorSimulado>) => void; transcrever?: (a: { bytes: Uint8Array; mime: string }) => Promise<string> } = {}) {
  const raiz = await mkdtemp(path.join(process.env.HEILD_CRM_PASTA!, 'montagem-'))
  const sim = new Simulador()
  const relogio = { agora: null as Date | null }
  const segredos: Record<string, string> = { ...SEGREDOS }
  const crm = extensaoCrm({
    assinatura: { assinar: assinarCartao, confere: assinaturaConfere, selar: (tx, id) => selarCartao(tx, id, PAR.privateKey) },
    adaptadores: [...adaptadoresPadrao({ NODE_ENV: 'development' }).filter((a) => a.conector !== 'email_local'), adaptadorEmailLocal(path.join(raiz, 'email'))],
    segredos: segredosDoAmbiente(segredos), armazem: armazemLocal(path.join(raiz, 'arquivos')), buscar: sim.buscar, hosts_internos: ['wa-gateway:3000'], resolver: async () => ['172.20.0.5'], transcrever: o.transcrever,
    agora: () => relogio.agora ?? new Date(), config: { ...RITMO_ZERO, ...o.config }, laco: { mensagens_ms: o.saida_parada ? Infinity : 50, tempos_ms: 300, canais_ms: 300 },
  })
  const fornecedor = fornecedorSimulado()
  o.responder?.(fornecedor)
  const p = await criarProcessos({ url: URL_BANCO, selo: { privada: PAR.privateKey, publicas: [PAR.publicKey] }, fornecedor, procedimentos: [...procedimentosDosIntegrantes, gesEmailTriar], filas: { esperaInicialSegundos: 1 }, extensoes: [extensaoIntegrantes({ aguardar_ms: 0 }), crm] })
  if (o.workers) await p.iniciarWorkers({ intervalo: 0.5, concorrenciaOperarios: 6, concorrenciaPassos: 6 })
  const d = crm.deps!
  return {
    ...p, crm, d, sim, relogio, segredos, raiz, fornecedor,
    fechar: async () => {
      await crm.parar()
      // O banco é um só para todos os arquivos, e cada um tem a sua chave do selo: o que ficou na fila seria recusado pelo worker do próximo.
      const admin = sqlAdmin()
      await admin`update entrega_mensagem set estado = 'falhou', erro_codigo = 'FIM_DO_TESTE' where estado = 'na_fila'`.finally(() => admin.end())
      await p.parar()
      await rm(raiz, { recursive: true, force: true })
    },
  }
}
export type Montagem = Awaited<ReturnType<typeof montar>>

/** Chama como uma pessoa do escritório, pela mesma porta da API. */
export async function chamar(m: Montagem, esc: string, usuario: string, nome: string, entrada: unknown = {}, chave: string | null = null): Promise<any> {
  const ctx = await pessoa(m.sql, esc, usuario, 'tela')
  return comRequisicao({ ip: '203.0.113.7', agente: 'Navegador de Teste/1.0', chave }, () => m.registro.chamar(ctx, nome, entrada))
}
export async function ok(m: Montagem, esc: string, usuario: string, nome: string, entrada: unknown = {}): Promise<any> {
  const r = await chamar(m, esc, usuario, nome, entrada)
  if (r.resultado !== 'ok') throw new Error(`${nome}: ${JSON.stringify(r)}`)
  return r.dados
}
export const comoIntegrante = (m: Montagem, esc: string, setor = 'gestao_atendimento'): Promise<ContextoExec> => comEscritorio(m.sql, esc, async (tx) => contextoDeIntegrante(tx, esc, (await integranteDoSetor(tx, setor))!, 'evento'))
export const decidir = async (m: Montagem, esc: string, usuario: string, corpo: unknown): Promise<Envelope> => m.crm.decidirCartao(await pessoa(m.sql, esc, usuario, 'tela'), corpo)

export async function aceitar(m: Montagem, esc: string) {
  const c = await ok(m, esc, 'u-admin', 'whatsapp_web.clausula_risco')
  return ok(m, esc, 'u-admin', 'whatsapp_web.aceitar_risco', { versao: c.versao, hash: c.hash, li_e_aceito: true })
}

let numero = 30_000_000 + Math.floor(Math.random() * 9_000_000)
export const novoNumero = () => `5541${numero++}`

/** Um número do WAHA ligado de ponta a ponta: aceite, cadastro, sessão, QR lido, aviso de conectado. */
export async function ligarNumero(m: Montagem, sql: Sql, esc: string, o: Record<string, unknown> = {}, aquecer = false): Promise<{ id: string; sessao: string; endereco: string }> {
  await aceitar(m, esc)
  const c = await ok(m, esc, 'u-admin', 'canal.criar', { nome: 'Atendimento', conector: 'whatsapp_web', endereco: novoNumero(), ...o })
  await ok(m, esc, 'u-admin', 'canal.conectar', { canal_id: c.id })
  const [k] = await sql`select ref_externa from canal where escritorio_id = ${esc} and id = ${c.id}`
  const sessao = String(k!.ref_externa)
  m.sim.parear(sessao, c.endereco)
  await entregar(m, estadoWaha(sessao, 'WORKING'))
  // As duas primeiras semanas de aquecimento têm teste próprio.
  if (!aquecer) await sql`update canal set aquecimento_ate = null where escritorio_id = ${esc} and id = ${c.id}`
  return { id: c.id, sessao, endereco: c.endereco }
}

/** Webhook do WAHA assinado e processado na hora. */
export async function entregar(m: Montagem, ...eventos: unknown[]) {
  for (const e of eventos) {
    const r = await receberWebhook(m.d, 'whatsapp_web', pedidoWaha(e))
    if (r.situacao !== 'ok') throw new Error(`webhook: ${JSON.stringify(r)}`)
  }
  while (await processarEntradas(m.d)) { /* até esvaziar */ }
}
export const escreve = (m: Montagem, sessao: string, o: Parameters<typeof mensagemWaha>[1]) => entregar(m, mensagemWaha(sessao, o))
/** Uma volta do laço de saída para um canal: os avisos do que o banco cancelou e o que está na fila. */
export async function drenar(m: Montagem, esc: string, canal: string) {
  await avisarCanceladas(m.d)
  return drenarCanal(m.d, esc, canal)
}

/** Documento do cliente com o arquivo no armazenamento e o hash dele, como o upload grava. */
export async function arquivo(m: Montagem, sql: Sql, s: Semente, bytes: Buffer = Buffer.from(`pdf ${randomUUID()}`)) {
  const id = await documento(sql, s, 'guia', {})
  const g = (await m.d.armazem.guardar({ escritorio_id: s.esc, documento_id: id, bytes })) as string | { caminho: string }
  await sql`update documento set caminho = ${typeof g === 'string' ? g : g.caminho}, hash_sha256 = ${createHash('sha256').update(bytes).digest('hex')} where escritorio_id = ${s.esc} and id = ${id}`
  return id
}

/**
 * Mexe num cartão como quem tem a credencial do banco e desliga os gatilhos: por qualquer outro caminho
 * o banco já recusa. É assim que se confere que a assinatura pega a troca.
 */
export const adulterar = (sql: Sql, cartao_id: string, caminho: string[], valor: unknown) =>
  sql.begin(async (t) => {
    await t`set local session_replication_role = replica`
    await t`update cartao_aprovacao set argumentos = jsonb_set(argumentos, ${caminho}, ${t.json(valor as never)}) where id = ${cartao_id}`
  })

/** A guia que o cliente já pode ver: o registro que a categoria `guia_emitida` pede para sair sozinha. */
export async function guiaLiberada(m: Montagem, sql: Sql, s: Semente, metadados: Record<string, unknown> = {}) {
  const id = await arquivo(m, sql, s)
  await sql`update documento set visivel_ao_cliente = true, metadados = ${sql.json(metadados as never)} where escritorio_id = ${s.esc} and id = ${id}`
  return id
}

let contato = 10_000_000 + Math.floor(Math.random() * 80_000_000)
export const novoContato = () => `554199${String(contato++).slice(-7)}`.padEnd(13, '0') + '@c.us'

/** Um contato que já é do cliente (pessoa, telefone e vínculo). */
export async function contatoDoCliente(sql: Sql, esc: string, chat: string, clientes = ['c-1'], nome = 'Marina Souza') {
  const n = chat.split('@')[0]!
  const [p] = await sql`insert into pessoa (escritorio_id, nome, tipo) values (${esc}, ${nome}, 'cliente') returning id`
  const [i] = await sql`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${esc}, ${p!.id}, 'telefone', ${`+${n}`}, true, true) returning id`
  for (const c of clientes) await sql`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id) values (${esc}, ${p!.id}, ${c})`
  return { pessoa_id: String(p!.id), identidade_id: String(i!.id) }
}
export const conversasDe = async (sql: Sql, esc: string) => (await sql`select * from conversa where escritorio_id = ${esc} order by criado_em, id`) as any[]
export const mensagensDe = async (sql: Sql, esc: string, conversa_id: string) => (await sql`select * from mensagem where escritorio_id = ${esc} and conversa_id = ${conversa_id} order by criado_em, id`) as any[]
export const entregasDe = async (sql: Sql, esc: string) => (await sql`select * from entrega_mensagem where escritorio_id = ${esc} order by criado_em, mensagem_id`) as any[]
