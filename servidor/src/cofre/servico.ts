import { Cofre, redeDoAmbiente } from '@heild/cofre'
import { politicasDoCofre } from '@heild/conectores'
import { conectoresDeNotas } from '@heild/notas'
import { conectar, PortaEventos } from '@heild/processos'
import { config } from '../config.ts'
import { comTls, fecharConexoes, sqlApi } from '../banco/pg.ts'
import { criarCofreInterno, criarCofrePublico } from './app.ts'
import { guardaDoAmbiente } from './ambiente.ts'

/**
 * Sobe o cofre: npm run cofre -w @heild/servidor. Precisa de HEILD_COFRE_TOKEN (o mesmo do worker e
 * da API). A porta interna escuta só nesta máquina até alguém dizer o contrário
 * (HEILD_COFRE_HOST_INTERNO, na rede privada).
 */
const env = process.env
const sql = conectar(comTls(config.pgApi), 6)
// Os eventos do cofre não acordam ninguém (quem acorda é o aceite do termo, na API): sem fila aqui.
const semFila = { send: () => Promise.reject(new Error('O cofre não enfileira.')) } as never
const cofre = new Cofre({
  sql,
  eventos: new PortaEventos(semFila),
  ...guardaDoAmbiente(env, config.pgApi),
  politicas: politicasDoCofre(conectoresDeNotas()),
  rede: redeDoAmbiente(env),
  aoPerderTrilha: (d) => console.error('[cofre] uso sem trilha gravada', d),
})
const publico = criarCofrePublico({ cofre, sql: sqlApi() })
const interno = criarCofreInterno({ cofre, token: env.HEILD_COFRE_TOKEN ?? '' })
await interno.listen({ port: Number(env.HEILD_COFRE_PORTA_INTERNA ?? 8789), host: env.HEILD_COFRE_HOST_INTERNO ?? '127.0.0.1' })
await publico.listen({ port: Number(env.HEILD_COFRE_PORTA ?? 8788), host: env.HEILD_COFRE_HOST ?? '127.0.0.1' })

// Apaga o cifrado do que foi trocado, revogado ou nunca ganhou termo.
const faxina = setInterval(() => void cofre.faxina().catch((e: Error) => console.error('[cofre] faxina falhou:', e.name)), 15 * 60_000)

for (const sinal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sinal, () => {
    clearInterval(faxina)
    void Promise.all([publico.close(), interno.close()])
      .then(() => Promise.all([sql.end({ timeout: 5 }), fecharConexoes()]))
      .finally(() => process.exit(0))
  })
}
