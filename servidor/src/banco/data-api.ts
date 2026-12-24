/**
 * A Data API (PostgREST) do Supabase é outra porta para o mesmo banco, e a chave de serviço passa nela
 * por cima da RLS. As tabelas já estão fechadas pelas migrações; isto confere a outra metade, a do
 * painel. Desligada, ela responde 503 com `PGRST002` a qualquer tabela, porque não tem esquema exposto.
 * O 503 sozinho não prova nada: com o banco fora (`PGRST000`, `PGRST001`) ou o serviço caído também é 503.
 * E o `PGRST002` aparece por instantes quando ela recarrega o esquema: por isso são duas perguntas. Só com
 * um projeto configurado e fora da demonstração.
 */
export async function conferirDataApi(o: { url: string | null; chave: string | null; demonstracao: boolean; buscar?: typeof fetch; espera_ms?: number }): Promise<'nao_se_aplica' | 'desligada' | 'sem_resposta'> {
  if (!o.url || !o.chave || o.demonstracao) return 'nao_se_aplica'
  const { url, chave } = o
  const perguntar = async (): Promise<'desligada' | 'sem_resposta'> => {
    let status: number
    let corpo: string
    try {
      // `limit=0`: pergunta se a porta existe, sem trazer linha nenhuma.
      const r = await (o.buscar ?? fetch)(`${url}/rest/v1/credencial?select=id&limit=0`, { headers: { apikey: chave, authorization: `Bearer ${chave}` }, signal: AbortSignal.timeout(5_000) })
      status = r.status
      corpo = status === 503 ? await r.text() : ''
      if (status !== 503) await r.body?.cancel()
    } catch {
      return 'sem_resposta'
    }
    if (status === 503 && /"code"\s*:\s*"PGRST002"/.test(corpo)) return 'desligada'
    if (status >= 500) return 'sem_resposta'
    throw new Error(`A Data API do projeto está ligada (respondeu ${status}). Desligue em Settings › API antes de subir a API.`)
  }
  if ((await perguntar()) === 'sem_resposta') return 'sem_resposta'
  await new Promise((r) => setTimeout(r, o.espera_ms ?? 3_000))
  return perguntar()
}
