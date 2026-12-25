import { ErroAprovacao, podeLerLinha, type Alvo, type Contexto, type NomeTabela, type Perfil, type Registro } from '@heild/dominio'
import type { PedidoDeProposta, Resultado, SessaoExterna } from '@heild/mcp-aberto'
import type { Sessao } from '../auth/sessao.ts'
import { gravarNoEscritorio, paraJson, type Sql, type Tx } from '../banco/pg.ts'
import { alvoDaAcao } from './alvo.ts'
import { BancoServidor } from './banco-servidor.ts'
import { ErroApi } from './erro.ts'
import { pedirAprovacao, rodar, traduzir, type CartaoDeFora, type Pedido } from './executor.ts'
import { escopoDaSessao } from './sincronizar.ts'

/**
 * A proposta do MCP aberto (docs/backend/entregas/BE-MCP.md). O pedido roda no executor só para
 * conferir (esquema, `autorizar`, regras), com o resultado descartado, e vira o mesmo cartão dos
 * integrantes. Aqui não há caminho que aplique a escrita: `aplicar` só grava o cartão e o evento.
 */

/** O pedido de aprovação da própria proposta (a pessoa decide o que o assistente dela sugeriu), com o setor e o cliente da ação: quem gere o setor vê o cartão. */
export const propostaDe = (ferramenta: string, alvo: Alvo) => new ErroAprovacao(ferramenta, 'Proposta do MCP aberto.', alvo)

/** O contexto da ação aprovada: a pessoa que autorizou o assistente, com a origem marcada. */
export const sessaoDaProposta = (perfil: Perfil): Contexto => ({ ator: { tipo: 'pessoa', perfil }, origem: 'api_externa' })

/**
 * O cartão nasceu de uma conexão do MCP? Confere a conexão no banco (só a API grava lá): um cartão
 * criado à mão com a mesma marca não passa por proposta. Conexão
 * revogada ou vencida devolve `viva: false`: a proposta não se aprova mais, só se recusa.
 */
export async function propostaDeFora(tx: Tx, c: Registro & Record<string, unknown>): Promise<(CartaoDeFora & { sid: string; viva: boolean }) | null> {
  const marca = (c.extras as { mcp_aberto?: { conexao_id?: unknown } } | null)?.mcp_aberto
  if (c.pedido_por_tipo !== 'usuario' || typeof marca?.conexao_id !== 'string') return null
  const [x] = await tx`select usuario_id, revogado_em is null and expira_em > now() as viva from mcp_conexao where id = ${marca.conexao_id}`
  if (!x || x.usuario_id !== c.usuario_dono_id) return null
  return { usuario_id: String(x.usuario_id), resumo_humano: String(c.resumo_humano), extras: c.extras as Record<string, unknown>, sid: `mcp:${marca.conexao_id}`, viva: x.viva === true }
}

export async function propor(sql: Sql, sessao: Sessao, s: SessaoExterna, p: PedidoDeProposta): Promise<Resultado> {
  const f = p.ferramenta
  try {
    const lida = f.entrada.parse(p.entrada)
    const ch = f.chamada(lida as never, {})
    const pedido: Pedido = {
      sessao,
      comando: { tipo: 'operacao', operacao: ch.operacao, argumentos: ch.argumentos, ids: [] },
      chave: null,
      validarApenas: false,
      rotulo: f.nome,
      confiavel: true,
      entradaOriginal: p.entrada,
    }
    return await gravarNoEscritorio(sql, { sub: s.usuario_id, escritorio_id: s.escritorio_id }, async (tx) => {
      // Uma proposta por vez da mesma conexão: o repetido e o teto não têm corrida.
      await tx`select pg_advisory_xact_lock(hashtextextended(${'heild-mcp-proposta:' + s.origem.conexao_id}, 0))`
      // A revogação pega a mesma trava: depois dela, nenhuma proposta nasce.
      const [viva] = await tx`select 1 from mcp_conexao where id = ${s.origem.conexao_id} and revogado_em is null`
      if (!viva) throw new ErroApi('NEGADO', { mensagem: 'Esta conexão foi revogada.' })
      const pendentes = await tx`select id, expira_em, extras -> 'mcp_aberto' ->> 'impressao' as impressao from cartao_aprovacao
        where status = 'pendente' and extras ? 'mcp_aberto' and extras -> 'mcp_aberto' ->> 'conexao_id' = ${s.origem.conexao_id} and expira_em > now()`
      const igual = pendentes.find((c) => c.impressao === p.impressao)
      if (igual) return { status: 202, corpo: { cartao_id: igual.id, expira_em: igual.expira_em, repetida: true } }
      if (pendentes.length >= p.maximoPendentes) throw new ErroApi('LIMITE_TAXA', { mensagem: `Esta conexão já tem ${pendentes.length} propostas esperando decisão na Heild. Decida essas antes de criar outras.` })

      await conferirCitados(tx, sessao, p)
      const bs = new BancoServidor(s.escritorio_id)
      try {
        await conferir(tx, bs, pedido)
      } catch (e) {
        // O erro da regra pode citar o registro: só sai se a conexão pode ver o registro.
        exigirRecorte(bs, p, true)
        throw e
      }
      exigirRecorte(bs, p, false)
      const campos = camposDoComando(ch.argumentos, lida, (e) => f.chamada(e as never, {}).argumentos)
      const resumo = `${s.perfil.nome}, pelo assistente ${s.origem.aplicativo}, propôs ${p.titulo}`
      const r = await pedirAprovacao(tx, pedido, propostaDe(f.nome, alvoDaAcao(bs, f.nome)), bs, {
        resumo_humano: resumo,
        usuario_id: s.usuario_id,
        extras: { mcp_aberto: { ...s.origem, autorizado_por: s.usuario_id, impressao: p.impressao }, ...previa(campos) },
      })
      const c = r.corpo as { cartao_id: string; expira_em: string }
      return { status: r.status, corpo: { cartao_id: c.cartao_id, expira_em: c.expira_em, repetida: false } }
    })
  } catch (e) {
    const erro = traduzir(e)
    if (erro.status === 500) console.error('[heild] erro interno na proposta do MCP aberto:', e)
    return { status: erro.status, corpo: erro.corpo() }
  }
}

/**
 * Roda a ação inteira só para conferir, sem o que o `preparar` da operação gravaria. Se a regra pede a aprovação de outra pessoa, a pessoa pode
 * pedir (então pode propor): segue conferindo o resto. A liberação vale só aqui, com o resultado
 * descartado; ao decidir, a regra é aplicada de novo.
 */
export async function conferir(tx: Tx, bs: BancoServidor, p: Pedido) {
  const aprovadas: string[] = []
  for (;;) {
    try {
      return await rodar(tx, bs, { ...p, aprovadas, validarApenas: true })
    } catch (e) {
      if (!(e instanceof ErroAprovacao) || aprovadas.includes(e.ferramenta)) throw e
      aprovadas.push(e.ferramenta)
    }
  }
}

/**
 * O cliente, o documento e a conversa citados existem e a pessoa os vê? O processo só os abre quando
 * roda (depois da aprovação): sem isto, a proposta com id inventado viraria cartão.
 */
const REFERENCIAS = { cliente_id: 'cliente', documento_id: 'documento', conversa_id: 'conversa' } as const
async function conferirCitados(tx: Tx, sessao: Sessao, p: PedidoDeProposta) {
  const escopo = await escopoDaSessao(tx, sessao)
  for (const [campo, tabela] of Object.entries(REFERENCIAS)) {
    const id = p.entrada[campo]
    if (typeof id !== 'string') continue
    const [linha] = await tx`select * from ${tx(tabela)} where id = ${id}`
    const l = linha && (paraJson(linha) as unknown as Registro & Record<string, unknown>)
    if (!l || !podeLerLinha(escopo, tabela, l) || (typeof l.setor_id === 'string' && !p.recorte(tabela, l))) throw new ErroApi('NAO_ENCONTRADO')
  }
}

/**
 * Os setores da conexão valem para a proposta: o registro citado na entrada e o que a ação gravaria
 * precisam caber neles. Quando deu erro, também tudo que foi lido um a um (a mensagem pode citar).
 */
function exigirRecorte(bs: BancoServidor, p: PedidoDeProposta, comErro: boolean) {
  const citados = textosDe(p.entrada)
  const fora = (tabela: NomeTabela, l: Registro, tudo: boolean) => {
    // Linha sem setor (aviso, vínculo) não é de nenhum: só o cadastro e a obrigação contam como `geral`.
    const temLugar = tabela === 'obrigacao' || (tabela === 'cliente' && tudo) || typeof (l as unknown as Record<string, unknown>).setor_id === 'string'
    return temLugar && !p.recorte(tabela, l as never)
  }
  const naoAchei = () => new ErroApi('NAO_ENCONTRADO')
  for (const [tabela, linhas] of bs.base) for (const [id, l] of linhas) if ((citados.has(id) || (comErro && !bs.completas.has(tabela))) && fora(tabela, l, comErro)) throw naoAchei()
  for (const e of bs.escritas) if (e.linha && e.tabela !== 'evento' && fora(e.tabela, e.linha, true)) throw naoAchei()
}

function textosDe(v: unknown, r = new Set<string>()): Set<string> {
  if (typeof v === 'string') r.add(v)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) textosDe(x, r)
  return r
}

interface Campo {
  rotulo: string
  valor: string
}

/** Cada valor simples de um objeto, com o caminho até ele. Lista conta como um valor. */
function achatar(v: unknown, caminho: string): { caminho: string; valor: unknown }[] {
  if (v === undefined) return []
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [{ caminho, valor: v }]
  return Object.entries(v).flatMap(([k, x]) => achatar(x, caminho ? `${caminho}.${k}` : k))
}

/** A mesma entrada com um campo trocado por um valor que não aparece em mais nenhum. */
function trocar(entrada: unknown, caminho: string[]): { entrada: unknown; valor: unknown } {
  const copia = structuredClone(entrada) as Record<string, unknown>
  const ultimo = caminho.at(-1)!
  const onde = caminho.slice(0, -1).reduce((o, k) => o[k] as Record<string, unknown>, copia)
  onde[ultimo] = `\u0000${caminho.join('.')}`
  return { entrada: copia, valor: onde[ultimo] }
}

/**
 * O que a pessoa vê antes de aprovar, tirado do comando que vai rodar (os argumentos da operação, já
 * com o que o esquema completou), e não do que o assistente escreveu. O nome do campo é o da
 * ferramenta quando o valor veio de lá; o que o servidor acrescentou aparece com o nome da operação.
 *
 * Dois campos com o mesmo valor não se distinguem pelo valor. Quem diz de qual veio é a própria
 * ferramenta: troca-se um campo da entrada por vez e olha-se se aquele argumento mudou. Sem resposta
 * certa, sai "argumento N", que não engana.
 */
export function camposDoComando(argumentos: unknown[], entrada: unknown, montar: (entrada: unknown) => unknown[]): Campo[] {
  const daEntrada = achatar(entrada, '')
  const veioDe = (origem: string, i: number, caminho: string, texto: string) => {
    try {
      const troca = trocar(entrada, origem.split('.'))
      const agora = achatar(montar(troca.entrada)[i], '').find((x) => x.caminho === caminho)
      return JSON.stringify(agora?.valor) === JSON.stringify(troca.valor) && JSON.stringify(agora?.valor) !== texto
    } catch {
      return false
    }
  }
  return argumentos.flatMap((a, i) =>
    achatar(a, '').map(({ caminho, valor }) => {
      const texto = JSON.stringify(valor)
      const nome = daEntrada.find((e) => JSON.stringify(e.valor) === texto && veioDe(e.caminho, i, caminho, texto))
      return { rotulo: nome?.caminho || caminho || `argumento ${i + 1}`, valor: valor === null ? '(vazio)' : typeof valor === 'string' ? valor : texto }
    }),
  )
}

/** O cartão mostra os primeiros campos; se houver mais, diz quantos, e a lista inteira vai junto. */
const NA_TELA = 40
export function previa(campos: Campo[]): { argumentos_tela: Campo[]; argumentos_todos?: Campo[] } {
  const resto = campos.length - NA_TELA
  if (resto <= 0) return { argumentos_tela: campos }
  return { argumentos_tela: [...campos.slice(0, NA_TELA), { rotulo: `e mais ${resto} ${resto === 1 ? 'campo' : 'campos'}`, valor: 'Veja a lista completa antes de decidir.' }], argumentos_todos: campos }
}
