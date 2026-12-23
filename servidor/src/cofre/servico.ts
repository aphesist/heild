import type { FastifyInstance } from 'fastify'
import { chaveDoSelo, Cofre, redeDoAmbiente } from '@heild/cofre'
import { confirmadosDoAmbiente, politicasDoCofre } from '@heild/conectores'
import { conectoresDeNotas } from '@heild/notas'
import { comPapel, conectar, PAPEL_COFRE, PortaEventos } from '@heild/processos'
import { config } from '../config.ts'
import { comTls, conectar as conectarDaApi } from '../banco/pg.ts'
import { criarCofreInterno, criarCofrePublico } from './app.ts'
import { autoridadesDoCofre, guardaDoAmbiente, papelDoAmbiente } from './ambiente.ts'

/**
 * Sobe o cofre: npm run cofre -w @heild/servidor (os dois papéis, só no desenvolvimento), ou
 * `cofre:deposito` e `cofre:uso`, um processo para cada. O de uso precisa de um token por processo que
 * o chama: HEILD_COFRE_TOKEN_WORKER e HEILD_COFRE_TOKEN_API. A porta interna escuta só nesta máquina
 * até alguém dizer o contrário (HEILD_COFRE_HOST_INTERNO, na rede privada).
 */
const env = process.env
const papel = papelDoAmbiente(env, config.pgCofre)
const sql = conectar(comTls(config.pgCofre), 6)
// Os eventos do cofre não acordam ninguém (quem acorda é o aceite do termo, na API): sem fila aqui.
const semFila = { send: () => Promise.reject(new Error('O cofre não enfileira.')) } as never
const cofre = new Cofre({
  sql,
  eventos: new PortaEventos(semFila),
  ...guardaDoAmbiente(env, config.pgCofre),
  politicas: politicasDoCofre(conectoresDeNotas()),
  autoridades: autoridadesDoCofre(env, config.pgCofre, papel),
  rede: redeDoAmbiente(env),
  // Conector sem ensaio não usa credencial nem que o worker peça: a mesma lista vale nos dois processos.
  confirmados: new Set(confirmadosDoAmbiente(env)),
  chave_do_selo: chaveDoSelo(env),
  aoPerderTrilha: (d) => console.error('[cofre] desfecho de uso sem gravar', d),
})
// A sessão de quem envia é a da API (datas em texto), com o login e o papel do cofre.
const sqlSessao = papel === 'uso' ? null : comPapel(conectarDaApi(config.pgCofre, 'heild-cofre', 2), PAPEL_COFRE)
const portas: FastifyInstance[] = []
let faxina: NodeJS.Timeout | undefined
if (papel !== 'deposito') {
  const interno = criarCofreInterno({ cofre, tokens: { worker: env.HEILD_COFRE_TOKEN_WORKER, api: env.HEILD_COFRE_TOKEN_API } })
  portas.push(interno)
  await interno.listen({ port: Number(env.HEILD_COFRE_PORTA_INTERNA ?? 8789), host: env.HEILD_COFRE_HOST_INTERNO ?? '127.0.0.1' })
  // Fecha o uso que começou e não terminou, e apaga o cifrado que já não serve.
  faxina = setInterval(() => void Promise.all([cofre.fecharPendentes(), cofre.faxina()]).catch((e: Error) => console.error('[cofre] faxina falhou:', e.name)), 15 * 60_000)
}
if (papel !== 'uso') {
  const publico = criarCofrePublico({ cofre, sql: sqlSessao! })
  portas.push(publico)
  await publico.listen({ port: Number(env.HEILD_COFRE_PORTA ?? 8788), host: env.HEILD_COFRE_HOST ?? '127.0.0.1' })
}

for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    clearInterval(faxina)
    void Promise.all(portas.map((p) => p.close()))
      .then(() => Promise.all([sql.end({ timeout: 5 }), sqlSessao?.end({ timeout: 5 })]))
      .finally(() => process.exit(0))
  })
}
