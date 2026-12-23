/**
 * A Data API (PostgREST) do Supabase é outra porta para o mesmo banco, e a chave de serviço passa nela
 * por cima da RLS. As tabelas já estão fechadas pelas migrações; isto confere a outra metade, a do
 * painel. Desligada, ela responde 503 a qualquer tabela. Só com um projeto configurado e fora da
 * demonstração.
 */
export async function conferirDataApi(o: { url: string | null; chave: string | null; demonstracao: boolean; buscar?: typeof fetch }): Promise<'nao_se_aplica' | 'desligada' | 'sem_resposta'> {
  if (!o.url || !o.chave || o.demonstracao) return 'nao_se_aplica'
  let status: number
  try {
    // `limit=0`: pergunta se a porta existe, sem trazer linha nenhuma.
    const r = await (o.buscar ?? fetch)(`${o.url}/rest/v1/credencial?select=id&limit=0`, { headers: { apikey: o.chave, authorization: `Bearer ${o.chave}` }, signal: AbortSignal.timeout(5_000) })
    await r.body?.cancel()
    status = r.status
  } catch {
    return 'sem_resposta'
  }
  if (status === 503) return 'desligada'
  if (status >= 500) return 'sem_resposta'
  throw new Error(`A Data API do projeto está ligada (respondeu ${status}). Desligue em Settings › API antes de subir a API.`)
}
