/**
 * Os logins do banco, um para cada processo. Nenhum tem BYPASSRLS nem privilégio próprio em tabela
 * (noinherit): cada um só assume o papel dele, por transação, e é o papel que grava.
 */
export const LOGINS = { api: ['app_api', 'api_executor'], worker: ['app_worker', 'worker_executor'], cofre: ['app_cofre', 'cofre_executor'], deposito: ['app_deposito', 'deposito_executor'] } as const
export type Processo = keyof typeof LOGINS

/** `trocar_senha: false` (local) só define a senha de quem nasce agora. */
export function sqlDoLogin(processo: Processo, senha: string, o: { usuario?: string; trocar_senha: boolean }): string {
  const [padrao, papel] = LOGINS[processo]
  const usuario = `"${(o.usuario ?? padrao).replaceAll('"', '""')}"`
  const literal = `'${senha.replaceAll("'", "''")}'`
  const existe = `exists (select 1 from pg_roles where rolname = '${(o.usuario ?? padrao).replaceAll("'", "''")}')`
  return `do $login$ begin if not ${existe} then create role ${usuario} login noinherit nobypassrls password ${literal}; end if; end $login$;
    ${o.trocar_senha ? `alter role ${usuario} with password ${literal};` : ''} grant ${papel} to ${usuario}; grant usage on schema public to ${usuario};`
}

/** As senhas dos logins na nuvem: a da API é obrigatória; as outras, quando o worker e o cofre forem para o ar. */
export function senhasDosLogins(env: NodeJS.ProcessEnv): Partial<Record<Processo, string>> {
  const senhas: Partial<Record<Processo, string>> = {}
  for (const [p, nome] of [['worker', 'HEILD_PG_SENHA_WORKER'], ['cofre', 'HEILD_PG_SENHA_COFRE'], ['deposito', 'HEILD_PG_SENHA_DEPOSITO']] as const) {
    const senha = env[nome]
    if (!senha) continue
    if (senha.length < 24) throw new Error(`${nome}: a senha do login ${LOGINS[p][0]}, com 24 caracteres ou mais.`)
    senhas[p] = senha
  }
  return senhas
}
