import { CHAMADORES, Cofre, GuardaMemoria, KmsLocal, type GuardaCifrado, type Kms, type ServicoAutorizado } from '@heild/cofre'
import { extensaoConectores, politicasDoCofre } from '@heild/conectores'
import { comEscritorio, conectar, contextoDeIntegrante, criarProcessos, FornecedorDemonstracao, type ContextoExec, type OpcoesFila, type Selo } from '@heild/processos'
import { pessoa, semear, type Semente } from '../../processos/testes/ambiente.ts'
import { AC_TESTE_PEM, gerarA1 } from '../../cofre/testes/a1.ts'
import { conferirAtoDosTestes } from '../../cofre/testes/ambiente.ts'
import { conectoresDeNotas, extensaoNotas, procedimentosDeNotasCom, type DepositarOriginal, type DependenciasNotas } from '../src/index.ts'
import type { Simulador } from './simulador.ts'

export const URL_BANCO = process.env.DATABASE_URL!
export { pessoa, type Semente }

/** Espera a fila até a condição valer. */
export async function esperar(ok: () => Promise<boolean>, ms = 15_000) {
  for (const fim = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > fim) throw new Error('Tempo esgotado esperando a condição.')
    await new Promise((r) => setTimeout(r, 100))
  }
}
/** Mês fechado, contado de hoje para trás, e uma data dentro dele: nenhum prazo do sistema alcança um teste. */
export const mesPassado = (n: number) => {
  const hoje = new Date()
  return new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - n, 1)).toISOString().slice(0, 7)
}
export const noMes = (n: number, dia: number) => `${mesPassado(n)}-${String(dia).padStart(2, '0')}T10:00:00-03:00`
export const integrante = (a: Ambiente, esc: string, id: string) => comEscritorio(a.sql, esc, (tx) => contextoDeIntegrante(tx, esc, id, 'chat', null))

/** O worker inteiro com as notas, sobre o banco de teste e o governo simulado, com relógio que o teste adianta. */
export async function montar(m: Simulador, o: { workers?: boolean | 'retomando'; guarda?: GuardaCifrado; kms?: Kms; filas?: OpcoesFila; supervisaoSegundos?: number; depositar?: DepositarOriginal; fonte_aberta?: DependenciasNotas['fonte_aberta']; confirmados?: string[] | 'todos'; /** O par que assina e confere a decisão, no motor e no cofre. Padrão: o do ambiente no motor, e o cofre não confere. */ selo?: Selo } = {}) {
  const relogio = { adiantado: 0, agora: () => new Date(Date.now() + relogio.adiantado), passar: (segundos: number) => void (relogio.adiantado += segundos * 1000) }
  m.estado.agora = relogio.agora
  const conectores = conectoresDeNotas({ depositar: o.depositar })
  const sql = conectar(URL_BANCO, 12)
  const registros: Record<string, unknown>[] = []
  let cofre: Cofre | null = null
  const ext = extensaoConectores({ conectores, confirmados: o.confirmados ?? 'todos', sem_agenda: true, agora: relogio.agora, rede: m.rede, conferir_ato: conferirAtoDosTestes(() => p.motor), registrar: (d) => void registros.push(d), cofre: { usar: (p) => cofre!.usar(p, CHAMADORES.worker) as never, confirmar: (p) => cofre!.confirmar(p, CHAMADORES.worker) } })
  const p = await criarProcessos({ url: URL_BANCO, sql, ...(o.selo ? { selo: o.selo } : {}), filas: o.filas, supervisaoSegundos: o.supervisaoSegundos, fornecedor: new FornecedorDemonstracao(), procedimentos: procedimentosDeNotasCom(() => ext.conectores), extensoes: [ext, extensaoNotas({ conectores: () => ext.conectores, fonte_aberta: o.fonte_aberta })], conectores: ext.paraOMotor })
  const doCofre = { sql, eventos: p.eventos, kms: o.kms ?? new KmsLocal(), guarda: o.guarda ?? new GuardaMemoria(), politicas: politicasDoCofre(conectores), confirmados: o.confirmados === undefined || o.confirmados === 'todos' ? ('todos' as const) : new Set(o.confirmados), autoridades: [AC_TESTE_PEM], chaves_do_selo: o.selo?.publicas ?? ('dispensado' as const), agora: relogio.agora, rede: m.rede }
  cofre = new Cofre(doCofre)
  if (o.workers) {
    // `retomando`: pega o que outro worker deixou pela metade.
    if (o.workers === true && !process.env.HEILD_TESTE_FILHO) await sql`delete from pgboss.job`
    await p.iniciarWorkers({ intervalo: 0.5 })
  }
  /** O mesmo cofre, sem conhecer a chave de quem decidiu (a troca do par fora de ordem), ou de volta ao normal. */
  const cofreConhece = (sim: boolean) => void (cofre = new Cofre({ ...doCofre, chaves_do_selo: sim ? doCofre.chaves_do_selo : [] }))
  return { ...p, c: ext.conectores, cofre, cofreConhece, relogio, registros, workers: Boolean(o.workers), parar: async () => (await p.parar({ fecharSql: false }), await sql.end()) }
}
export type Ambiente = Awaited<ReturnType<typeof montar>>

/** Escritório com o setor de Notas e uma pessoa nele. */
export async function semearNotas(a: Ambiente): Promise<Semente & { admin: ContextoExec }> {
  const s = await semear(a.sql)
  await a.sql`insert into setor (escritorio_id, id, codigo, nome_padrao, nome_exibido, tem_equipe) values (${s.esc}, 'notas', 'notas', 'Notas', 'Notas', true)`
  await a.sql`insert into versao_perfil (escritorio_id, cliente_id, vigente_de, regime, uf, motivo_versao, fonte) values (${s.esc}, ${s.cliente}, '2024-01-01', 'simples', 'SP', 'cadastro', 'manual')`
  // Como o app grava: com máscara.
  await a.sql`update cliente set documento = regexp_replace(documento, '^(\\d{2})(\\d{3})(\\d{3})(\\d{4})(\\d{2})$', '\\1.\\2.\\3/\\4-\\5') where escritorio_id = ${s.esc}`
  return { ...s, admin: await pessoa(a.sql, s.esc, 'u-admin', 'tela') }
}

export const TODOS: ServicoAutorizado[] = ['captura', 'manifestacao_ciencia', 'manifestacao_conclusiva']

/** O cliente envia o A1 e aceita o termo. É tudo o que alguém faz para a captura ligar. */
export async function comA1(a: Ambiente, s: Semente & { admin: ContextoExec }, o: { cliente_id?: string; cnpj?: string; ate?: Date; servicos?: ServicoAutorizado[]; tipo?: 'a1_cliente' | 'ecnpj_escritorio'; ligar?: boolean; outro_sistema?: 'nao' | 'sim' | 'nao_sei' } = {}) {
  const a1 = gerarA1({ cnpj: o.cnpj ?? s.cnpj, ate: o.ate })
  const tipo = o.tipo ?? 'a1_cliente'
  const d = await a.cofre.depositar(s.admin, { tipo, ...(tipo === 'a1_cliente' ? { cliente_id: o.cliente_id ?? s.cliente } : {}), pfx: a1.pfx, senha: a1.senha } as never)
  const c = await a.c.credenciais.vincular(s.admin, { credencial_id: d.id, servicos_autorizados: o.servicos ?? TODOS, termo_versao: 'v1', outro_sistema: o.outro_sistema ?? 'nao' })
  // Com os workers no ar, é o evento `credencial.vincular` que liga (testado em `ferramentas.test.ts`).
  if (o.ligar !== false) {
    // O worker também reage ao evento, e remarca a captura para agora. Se fizer isso depois de o teste ler a
    // hora, a captura fica para a agenda do minuto seguinte, que aqui não roda: espera ele terminar.
    if (a.workers) await esperar(async () => !(await a.sql`select 1 from pgboss.job where name = 'evento.despachar' and state < 'completed' and data ->> 'escritorio_id' = ${s.esc} limit 1`).length)
    await a.c.ligarPelaCredencial(s.esc, c.id)
  }
  return { credencial: c, segredos: a1.segredos }
}

/** Faz à mão o que a agenda e os workers fazem: captura o que venceu, processa e envia o que foi pedido. */
export async function rodar(a: Ambiente, esc: string) {
  const agora = a.relogio.agora()
  const capturas = []
  for (const k of await a.sql`select escritorio_id, conexao_id, capacidade, alvo from conexao_cursor where escritorio_id = ${esc} and situacao <> 'pausado' and proxima_em <= ${agora} order by capacidade, alvo`) capturas.push({ capacidade: k.capacidade as string, ...(await a.c.capturar({ ...(k as never as Parameters<typeof a.c.capturar>[0]) })) })
  for (const k of await a.sql`select distinct escritorio_id, conexao_id, capacidade, alvo from conexao_item where escritorio_id = ${esc} and situacao = 'recebido'`) while ((await a.c.processar({ ...(k as never as Parameters<typeof a.c.processar>[0]) })).resta);
  for (const l of await a.sql`select escritorio_id, id as lacuna_id from conexao_lacuna where escritorio_id = ${esc} and situacao = 'aberta' and proxima_em <= ${agora}`) await a.c.lacuna(l as never)
  for (const p of await a.sql`select escritorio_id, id as execucao_id from conexao_execucao where escritorio_id = ${esc} and tipo <> 'captura' and situacao = 'na_fila' order by criado_em`) await a.c.pedido(p as never)
  return capturas
}

export const notas = (a: Ambiente, esc: string) => a.sql`select * from nota where escritorio_id = ${esc} order by modelo, sentido, numero::bigint`
export const eventosDe = (a: Ambiente, esc: string, nome: string) => a.sql`select * from evento where escritorio_id = ${esc} and nome = ${nome} order by seq`
export const doBanco = comEscritorio
