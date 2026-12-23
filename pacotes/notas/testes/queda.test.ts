import { randomBytes } from 'node:crypto'
import { fork, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { GuardaPasta, KmsLocal } from '@heild/cofre'
import { AC_TESTE_PEM } from '../../cofre/testes/a1.ts'
import { conectoresDeNotas } from '../src/index.ts'
import { comA1, esperar, eventosDe, montar, notas, rodar, semearNotas } from './ambiente.ts'
import { procNFe } from './documentos.ts'
import { simulador, type Simulador } from './simulador.ts'

/**
 * A queda de verdade na manifestação conclusiva: o processo do worker é morto (SIGKILL) depois que a
 * SEFAZ registrou o evento e antes de a resposta chegar. Outro worker sobe, o motor retoma o passo, a
 * estrutura pergunta à SEFAZ antes de repetir, e o ato sai uma vez só.
 */
const pasta = mkdtempSync(path.join(tmpdir(), 'heild-queda-'))
const mestra = randomBytes(32)
let filho: ChildProcess | null = null
afterAll(() => {
  filho?.kill('SIGKILL')
  rmSync(pasta, { recursive: true, force: true })
})

/** O que a UF responde quando o outro worker pergunta, e quantos envios isso dá. O evento registrado é sempre um. */
const casos = {
  'a UF já tem o evento: conclui sem enviar de novo': { ao_voltar: (_m: Simulador) => {}, depois: null, envios: 1, protocolo: expect.stringMatching(/^891/) },
  'a UF ainda não recebeu o evento: repete o mesmo, que volta como repetido e sem o protocolo': { ao_voltar: (m: Simulador) => void (m.estado.uf_atrasada = true), depois: null, envios: 2, protocolo: null },
  'a consulta está fora do ar: espera, e só conclui quando ela responde': {
    ao_voltar: (m: Simulador) => void (m.estado.antes = (p) => (/nfeconsulta/i.test(p.caminho) ? { status: 503 } : null)),
    depois: (m: Simulador) => void (m.estado.antes = () => null), envios: 1, protocolo: expect.stringMatching(/^891/),
  },
}

it.each(Object.entries(casos))('worker morto depois de a SEFAZ registrar o evento; %s', async (_nome, caso) => {
  const m = await simulador()
  const cofre = { guarda: new GuardaPasta(pasta), kms: new KmsLocal(mestra) }
  const filas = { filas: { expiraPassoSegundos: 3, esperaInicialSegundos: 1 }, supervisaoSegundos: 1 }
  const a = await montar(m, { ...cofre, ...filas })
  let b: Awaited<ReturnType<typeof montar>> | null = null
  try {
    const s = await semearNotas(a)
    await a.sql`delete from pgboss.job`
    m.publicar('nfe', s.cnpj, 'procNFe_v4.00.xsd', procNFe({ destinatario: s.cnpj, numero: 1, em: `${new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 11)}10:00:00-03:00` }))
    await comA1(a, s)
    await rodar(a, s.esc)
    const [n] = await notas(a, s.esc)
    const conectores = conectoresDeNotas()
    const portas = Object.fromEntries(conectores.flatMap((c) => [...c.hosts, ...(c.hosts_teste ?? [])]).map((h) => [h, m.rede.resolver(h)]))
    filho = fork(path.join(import.meta.dirname, 'worker-filho.ts'), { execArgv: ['--import', 'tsx'], env: { ...process.env, HEILD_TESTE_FILHO: JSON.stringify({ portas, ca: [AC_TESTE_PEM], pasta, mestra: mestra.toString('base64'), filas }) }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    const morreu = new Promise<string | null>((r) => filho!.once('exit', (_c, sinal) => r(sinal)))
    await new Promise<void>((ok, falhou) => (filho!.once('message', () => ok()), filho!.once('exit', (c) => falhou(new Error(`o worker filho não subiu (${c})`)))))

    m.estado.segurar_evento = true
    const { execucao_id } = (await a.registro.chamar(s.admin, 'notas.manifestar', { cliente_id: s.cliente, nota_id: n!.id, evento: 'desconhecida' })) as unknown as { execucao_id: string }
    const execucao = async () => (await a.sql`select estado, cartao_id, erro, saida from execucao where id = ${execucao_id}`)[0]!
    await esperar(async () => (await execucao()).estado === 'aguardando_cartao')
    const cartao_id = (await execucao()).cartao_id as string
    await a.motor.decidirCartao(s.admin, { cartao_id, decisao: 'aprovar' })
    await esperar(async () => m.eventos.size === 1)
    filho.kill('SIGKILL')
    expect(await morreu).toBe('SIGKILL')
    expect((await execucao()).estado).toBe('aguardando_externo')
    expect((await a.sql`select situacao, pode_ter_saido from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]).toEqual({ situacao: 'em_andamento', pode_ter_saido: true })

    m.estado.segurar_evento = false
    caso.ao_voltar(m)
    b = await montar(m, { ...cofre, ...filas, workers: 'retomando' })
    // Passou o prazo em que o envio ainda poderia estar em andamento no outro processo.
    b.relogio.passar(300)
    if (caso.depois) {
      // A primeira pergunta foi antes do envio; a segunda é a de quem retomou.
      await esperar(async () => m.pedidos('nfe').filter((p) => /nfeconsulta/i.test(p.caminho)).length > 1, 40_000)
      await esperar(async () => (await a.sql`select situacao from conexao_execucao where escritorio_id = ${s.esc} and capacidade = 'nfe.manifestar'`)[0]!.situacao === 'em_duvida')
      // Sem resposta, ninguém dá o ato como feito nem como perdido, e nada sai de novo.
      expect((await execucao()).estado).not.toBe('concluida')
      expect(m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento'))).toHaveLength(1)
      caso.depois(m)
    }
    await esperar(async () => (await execucao()).estado === 'concluida', 40_000).catch(async () => { throw new Error(JSON.stringify(await execucao())) })
    expect((await execucao()).saida).toMatchObject({ manifestacao: 'desconhecida', protocolo: caso.protocolo })
    expect(m.pedidos('nfe').filter((p) => p.caminho.includes('RecepcaoEvento'))).toHaveLength(caso.envios)
    expect(m.eventos.size).toBe(1)
    expect((await notas(a, s.esc))[0]!.manifestacao).toBe('desconhecida')
    expect(await eventosDe(a, s.esc, 'notas.manifestar').then((l) => l.filter((e) => e.resultado === 'ok' && e.aprovacao_id === cartao_id))).toHaveLength(1)
    // O cofre soube da resposta boa: o cartão está gasto.
    expect((await a.sql`select count(*)::int as n from credencial_uso where escritorio_id = ${s.esc} and cartao_id = ${cartao_id} and aceito_em is not null`)[0]!.n).toBe(1)
  } finally {
    filho?.kill('SIGKILL')
    await b?.parar()
    await a.parar()
    await m.fechar()
  }
}, 90_000)
