import type { FastifyInstance } from 'fastify'
import { Cofre, redeDoAmbiente } from '@heild/cofre'
import { confirmadosDoAmbiente, politicasDoCofre } from '@heild/conectores'
import { conectoresDeNotas } from '@heild/notas'
import { comPapel, conectar, exigirChavesDoSelo, PAPEL_DEPOSITO, PortaEventos } from '@heild/processos'
import { config } from '../config.ts'
import { comTls, conectar as conectarDaApi } from '../banco/pg.ts'
import { criarCofreInterno, criarCofrePublico } from './app.ts'
import { autoridadesDoCofre, conferirBancoFechado, conferirDemonstracao, desenvolvimento, guardaDoAmbiente, papelDoAmbiente } from './ambiente.ts'

/**
 * Sobe o cofre: npm run cofre -w @heild/servidor (os dois papéis, só no desenvolvimento), ou
 * `cofre:deposito` e `cofre:uso`, um processo para cada. O de uso precisa de um token por processo que
 * o chama: HEILD_COFRE_TOKEN_WORKER e HEILD_COFRE_TOKEN_API. A porta interna escuta só nesta máquina
 * até alguém dizer o contrário (HEILD_COFRE_HOST_INTERNO, na rede privada).
 */
const env = process.env
const papel = papelDoAmbiente(env, config.pgCofre)
// Os dois juntos só com os dois bancos nesta máquina.
papelDoAmbiente(env, config.pgDeposito)
conferirDemonstracao(env, papel, config.demonstracao)
// Cada metade entra com o login dela: a que recebe arquivo de fora não abre nem lê o que está guardado.
const url = papel === 'deposito' ? config.pgDeposito : config.pgCofre
const sql = conectar(comTls(url), 6)
const sqlDeposito = papel === 'os_dois' ? conectar(comTls(config.pgDeposito), 3) : sql
await conferirBancoFechado(sql)
// Os eventos do cofre não acordam ninguém (quem acorda é o aceite do termo, na API): sem fila aqui.
const semFila = { send: () => Promise.reject(new Error('O cofre não enfileira.')) } as never
const cofre = new Cofre({
  sql,
  sql_deposito: sqlDeposito,
  eventos: new PortaEventos(semFila),
  ...guardaDoAmbiente(env, url),
  politicas: politicasDoCofre(conectoresDeNotas()),
  autoridades: autoridadesDoCofre(env, url, papel),
  rede: redeDoAmbiente(env),
  // Conector sem ensaio não usa credencial nem que o worker peça: a mesma lista vale nos dois processos.
  confirmados: new Set(confirmadosDoAmbiente(env)),
  // Quem só recebe arquivo não confere cartão nenhum.
  chaves_do_selo: papel === 'deposito' ? null : exigirChavesDoSelo({ desenvolvimento: desenvolvimento(env, url), quem: 'cofre' }, env),
  aoPerderTrilha: (d) => console.error('[cofre] desfecho de uso sem gravar', d),
})
// A sessão de quem envia é a da API (datas em texto), com o login e o papel do depósito.
const sqlSessao = papel === 'uso' ? null : comPapel(conectarDaApi(config.pgDeposito, 'heild-deposito', 2), PAPEL_DEPOSITO)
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
      .then(() => Promise.all([...new Set([sql, sqlDeposito])].map((x) => x.end({ timeout: 5 })).concat(sqlSessao ? [sqlSessao.end({ timeout: 5 })] : [])))
      .finally(() => process.exit(0))
  })
}
