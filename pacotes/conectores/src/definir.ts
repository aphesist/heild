import { z } from 'zod'
import { errosDaPolitica, type PoliticaConector } from '@heild/cofre'
import type { Capacidade, Captura, Consulta, DefinicaoConector, Envio } from './contrato.ts'

export const consulta = <E extends z.ZodObject, S extends z.ZodType>(c: Omit<Consulta<E, S>, 'tipo'>): Capacidade => ({ tipo: 'consulta', ...c }) as unknown as Capacidade
export const envio = <E extends z.ZodObject, S extends z.ZodType>(c: Omit<Envio<E, S>, 'tipo'>): Capacidade => ({ tipo: 'envio', ...c }) as unknown as Capacidade
export const captura = (c: Omit<Captura, 'tipo'>): Capacidade => ({ tipo: 'captura', ...c })

const estrito = (o: z.ZodObject) => (z.toJSONSchema(o, { io: 'input' }) as { additionalProperties?: unknown }).additionalProperties === false
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/** Nome da pseudo capacidade de `conector.testar` na política do cofre. */
export const TESTAR = 'testar'

/** A política do cofre sai das definições: o mesmo código que declara o pedido é o que libera. */
export const politicaDe = (d: DefinicaoConector): PoliticaConector => ({
  hosts: d.hosts,
  hosts_teste: d.hosts_teste ?? [],
  a_confirmar: Boolean(d.a_confirmar),
  capacidades: {
    ...Object.fromEntries(
      Object.values(d.capacidades).map((c) => {
        const doWebhook = d.webhook?.capacidade === c.nome ? d.webhook.hmac : undefined
        return [c.nome, { servico: c.servico, tipos: c.credencial ?? (doWebhook ? d.credenciais_aceitas : []), pedidos: c.pedidos ?? [], assina: c.assina, cartao: c.cartao, hmac: doWebhook }]
      }),
    ),
    ...(d.testar ? { [TESTAR]: { servico: d.testar.servico, tipos: d.credenciais_aceitas, pedidos: d.testar.pedidos ?? [] } } : {}),
  },
})

/** Define um conector e recusa na hora o que quebraria uma regra do 08 (C1 a C10). */
export function definirConector(d: DefinicaoConector): DefinicaoConector {
  const erros: string[] = []
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(d.id)) erros.push(`id inválido: ${d.id}`)
  for (const h of [...d.hosts, ...(d.hosts_teste ?? [])]) if (!HOST.test(h)) erros.push(`host tem de ser exato, sem curinga, porta ou caminho: ${h}`)
  if (d.configuracao && !estrito(d.configuracao)) erros.push('configuracao precisa ser z.object(...).strict()')
  if (d.a_confirmar === undefined || d.a_confirmar === '') erros.push('a_confirmar: diga o que falta conferir com o serviço real, ou `null` se o formato veio de fonte oficial')
  const global = d.escopo === 'global'
  if (global && (d.credenciais_aceitas.length || d.webhook || d.testar || d.configuracao)) erros.push('conector global não tem credencial, webhook, teste nem configuração')
  for (const [chave, c] of Object.entries(d.capacidades)) {
    if (chave === TESTAR) erros.push(`${chave}: nome reservado`)
    if ((c.irreversivel || c.da_ciencia) && !c.cartao) erros.push(`${chave}: ato sem volta ou que dá ciência precisa declarar a ferramenta do cartão`)
    if (c.pedidos?.length && !c.credencial?.length) erros.push(`${chave}: pedido autenticado sem credencial`)
    if (c.tipo === 'envio' && c.excludentes && !c.consultar) erros.push(`${chave}: envio que se contradiz com outro precisa perguntar ao órgão antes de sair`)
    if (c.tipo === 'envio' && c.cartao && c.consultar && c.pedidos?.length && !c.pedidos.some((q) => q.so_pergunta)) erros.push(`${chave}: diga quais pedidos só perguntam (\`so_pergunta\`): a dúvida se resolve sem cartão novo`)
    if (c.da_ciencia && c.pedidos?.some((q) => q.so_pergunta)) erros.push(`${chave}: o que dá ciência não é só pergunta`)
    if (c.nome !== chave) erros.push(`capacidade ${chave}: o nome tem de ser igual à chave`)
    if (c.nivel === 'A$' && !c.custo) erros.push(`${chave}: nível A$ sem custo declarado`)
    if (c.custo && !(c.custo.centavos > 0)) erros.push(`${chave}: custo tem de ser maior que zero`)
    for (const t of c.credencial ?? []) if (!d.credenciais_aceitas.includes(t)) erros.push(`${chave}: a credencial ${t} não está em credenciais_aceitas`)
    if (c.tipo !== 'captura' && !estrito(c.entrada)) erros.push(`${chave}: entrada precisa ser z.object(...).strict()`)
    if (c.tipo === 'consulta' && c.da_ciencia && c.cache_segundos) erros.push(`${chave}: leitura que dá ciência não se guarda em cache`)
    if (c.tipo === 'consulta' && c.dado_vencido && !(c.cache_segundos && c.dado_vencido.ate_segundos > 0)) erros.push(`${chave}: dado_vencido precisa de cache_segundos e de um prazo maior que zero`)
    if (global && (c.tipo !== 'consulta' || c.da_ciencia)) erros.push(`${chave}: conector global só tem consulta, e ela não dá ciência`)
    if (c.tipo === 'captura') {
      // Rotina automática nunca dá ciência (C7).
      if (c.da_ciencia || c.irreversivel) erros.push(`${chave}: captura não pode dar ciência nem ser irreversível`)
      if (c.preencher && c.custo) erros.push(`${chave}: captura paga não preenche lacuna sozinha`)
      if (c.frequencia_segundos < 60) erros.push(`${chave}: frequência mínima de 60 s`)
    }
    for (const r of c.ritmo ?? []) if (r.maximo < 1 || r.maximo > 5000 || r.janela_segundos < 1) erros.push(`${chave}: limite de ritmo inválido`)
    for (const r of c.ritmo ?? []) if (global ? r.escopo !== 'fonte' && r.escopo !== 'escritorio' : r.escopo === 'fonte') erros.push(`${chave}: ritmo por ${r.escopo} não existe em conector ${global ? 'global' : 'de escritório'}`)
  }
  if (d.webhook && d.capacidades[d.webhook.capacidade]?.tipo !== 'captura') erros.push('webhook: a capacidade tem de ser uma captura')
  erros.push(...errosDaPolitica(d.id, politicaDe(d)))
  if (erros.length) throw new Error(`Conector ${d.id} inválido:\n- ${erros.join('\n- ')}`)
  return d
}
