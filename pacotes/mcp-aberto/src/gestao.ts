import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { derrubar, travarPropostas } from './concessoes.ts'
import { conectoresAtivos, fornecedorDoConector, MAXIMO_CONECTORES } from './conectores.ts'
import type { Configuracao } from './config.ts'
import { FORNECEDOR_LOCAL, FORNECEDORES, fornecedor, fornecedoresDisponiveis } from './fornecedores.ts'
import type { Pessoa, Portas } from './portas.ts'
import { umaLinha } from './texto.ts'

/**
 * A gestão, com o login normal da Heild (nunca com o token do MCP): a chave do escritório, as
 * conexões e o que cada assistente fez. Cada pessoa vê e revoga as suas; o Administrador, todas.
 */
export const EntradaLigar = z.object({ fornecedores: z.array(z.enum([FORNECEDOR_LOCAL.id, ...FORNECEDORES.map((f) => f.id)])).min(1).max(10), aceite: z.literal(true, 'O Administrador precisa aceitar que os dados consultados vão para estes fornecedores (LGPD).') }).strict()
export const EntradaDesligar = z.object({}).strict()
export const EntradaRevogarConexao = z.object({ conexao_id: z.string().min(1).max(80), recusar_pendentes: z.boolean().default(false) }).strict()
export const EntradaRevogarMinhas = z.object({ recusar_pendentes: z.boolean().default(false) }).strict()
export const EntradaCadastrarConector = z
  .object({ nome: z.string().min(1).max(60), retorno: z.string().min(8).max(500).optional(), client_id: z.string().min(8).max(500).optional() })
  .strict()
  .refine((d) => (d.retorno === undefined) !== (d.client_id === undefined), { path: ['retorno'], message: 'Informe o endereço de retorno ou o client_id do conector, um dos dois.' })
export const EntradaRemoverConector = z.object({ conector_id: z.string().min(1).max(80) }).strict()
const Pagina = z.object({ cursor: z.string().max(200).optional(), limite: z.coerce.number().int().min(1).max(100).default(50) }).strict()
const PaginaDeChamadas = Pagina.extend({ conexao_id: z.string().min(1).max(80).optional() }).strict()

export function rotasDeGestao(app: FastifyInstance, p: Portas, c: Configuracao): void {
  const pessoa = async (req: FastifyRequest): Promise<Pessoa> => {
    const u = await p.entrar(req.headers.authorization)
    const espera = p.consumir(`mcp-gestao:${u.escritorio_id}:${u.usuario_id}`, 120)
    if (espera) throw p.erro('LIMITE_TAXA', { detalhes: { tentar_de_novo_em: espera } })
    return u
  }
  const administrador = async (req: FastifyRequest): Promise<Pessoa> => {
    const u = await pessoa(req)
    if (u.perfil.papel !== 'administrador') throw p.erro('PAPEL_INSUFICIENTE', { mensagem: 'Só o Administrador configura o MCP aberto.' })
    return u
  }
  const entrada = <T>(esquema: z.ZodType<T>, bruto: unknown): T => {
    const r = esquema.safeParse(bruto ?? {})
    if (!r.success) throw p.erro('ENTRADA_INVALIDA', { campo: r.error.issues[0].path.map(String).join('.') || undefined, mensagem: r.error.issues[0].message })
    return r.data
  }

  app.get('/v1/mcp-aberto', async (req) => {
    const u = await pessoa(req)
    const [e] = await p.noEscritorio(u.escritorio_id, u.usuario_id, (tx) => tx`select ligado, fornecedores, aceite_por, aceite_em from mcp_escritorio`)
    const aceitos = new Set((e?.fornecedores as string[] | undefined) ?? [])
    return {
      ligado: e?.ligado ?? false,
      endereco: c.recurso,
      aceite_por: e?.aceite_por ?? null,
      aceite_em: e?.aceite_em ?? null,
      pode_ligar: u.perfil.papel === 'administrador',
      fornecedores: fornecedoresDisponiveis(c.aplicativoLocal).map((f) => ({ id: f.id, nome: f.nome, empresa: f.empresa, aceito: aceitos.has(f.id) })),
    }
  })

  app.post('/v1/mcp-aberto/ligar', async (req) => {
    const u = await administrador(req)
    const d = entrada(EntradaLigar, req.body)
    const lista = [...new Set(d.fornecedores)]
    if (lista.includes('local') && !c.aplicativoLocal) throw p.erro('ENTRADA_INVALIDA', { campo: 'fornecedores', mensagem: 'Fornecedor desconhecido.' })
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      await tx`insert into mcp_escritorio (escritorio_id, ligado, fornecedores, aceite_por, aceite_em) values (${u.escritorio_id}, true, ${lista}, ${u.usuario_id}, now())
        on conflict (escritorio_id) do update set ligado = true, fornecedores = excluded.fornecedores, aceite_por = excluded.aceite_por, aceite_em = excluded.aceite_em, atualizado_em = now()`
      // Tirar um fornecedor da lista revoga as conexões dele.
      const fora = await tx`select id from mcp_conexao where revogado_em is null and not (fornecedor = any(${lista})) order by id for update`
      await travarPropostas(tx, u.escritorio_id, fora.map((x) => String(x.id)))
      for (const x of fora) await derrubar(p, tx, { escritorio_id: u.escritorio_id, conexao_id: String(x.id), por: u.usuario_id, motivo: 'administrador', perfil: u.perfil })
      const nomes = lista.map((id) => `${fornecedor(id)!.nome} (${fornecedor(id)!.empresa})`).join(', ')
      await p.evento(tx, { ...u, sessao: null, origem: 'tela' }, { nome: 'mcp.escritorio.ligar', texto: `${u.perfil.nome} ligou o MCP aberto e aceitou que os dados consultados vão para: ${nomes}`, ref: u.escritorio_id })
      return { resultado: 'ok', dados: { ligado: true, fornecedores: lista, revogadas: fora.length } }
    })
  })

  app.post('/v1/mcp-aberto/desligar', async (req) => {
    const u = await administrador(req)
    entrada(EntradaDesligar, req.body)
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const antes = await tx`update mcp_escritorio set ligado = false, atualizado_em = now() where ligado returning escritorio_id`
      // Desligar é definitivo para o que estava ligado: religar pede autorização nova de cada pessoa.
      const vivas = await tx`select id from mcp_conexao where revogado_em is null order by id for update`
      await travarPropostas(tx, u.escritorio_id, vivas.map((x) => String(x.id)))
      for (const x of vivas) await derrubar(p, tx, { escritorio_id: u.escritorio_id, conexao_id: String(x.id), por: u.usuario_id, motivo: 'escritorio_desligado', perfil: u.perfil })
      if (antes.length) await p.evento(tx, { ...u, sessao: null, origem: 'tela' }, { nome: 'mcp.escritorio.desligar', texto: `${u.perfil.nome} desligou o MCP aberto`, ref: u.escritorio_id })
      return { resultado: 'ok', dados: { ligado: false, revogadas: vivas.length } }
    })
  })

  /* ---------- Conectores liberados ---------- */

  app.get('/v1/mcp-aberto/conectores', async (req) => {
    const u = await administrador(req)
    return { conectores: await p.noEscritorio(u.escritorio_id, u.usuario_id, (tx) => tx`select id, nome, fornecedor, tipo, valor, criado_por, criado_em from mcp_conector where removido_em is null order by nome, id limit ${MAXIMO_CONECTORES}`), maximo: MAXIMO_CONECTORES }
  })

  app.post('/v1/mcp-aberto/conectores/cadastrar', async (req) => {
    const u = await administrador(req)
    const d = entrada(EntradaCadastrarConector, req.body)
    const campo = d.retorno !== undefined ? 'retorno' : 'client_id'
    const [tipo, valor] = d.retorno !== undefined ? (['retorno', d.retorno] as const) : (['aplicativo', d.client_id!] as const)
    const nome = umaLinha(d.nome, 60)
    if (!nome) throw p.erro('ENTRADA_INVALIDA', { campo: 'nome', mensagem: 'Dê um nome ao conector.' })
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const de = await fornecedorDoConector(tx, c, { tipo, valor })
      if (!de) throw p.erro('ENTRADA_INVALIDA', { campo, mensagem: 'Este endereço não é de nenhum assistente aceito pela Heild. Copie de novo, inteiro, da tela do assistente.' })
      // A linha do escritório trava: dois cadastros ao mesmo tempo não passam do teto.
      const [e] = await tx`select fornecedores from mcp_escritorio for update`
      if (!(e?.fornecedores as string[] | undefined)?.includes(de)) throw p.erro('REGRA_DE_NEGOCIO', { campo, mensagem: `Antes, ligue o MCP aberto aceitando ${fornecedor(de)!.nome} (${fornecedor(de)!.empresa}).` })
      const ativos = await conectoresAtivos(tx)
      if (ativos.some((k) => k.valor === valor)) throw p.erro('REGRA_DE_NEGOCIO', { campo, mensagem: 'Este conector já está liberado.' })
      if (ativos.length >= MAXIMO_CONECTORES) throw p.erro('REGRA_DE_NEGOCIO', { mensagem: `O escritório já tem ${MAXIMO_CONECTORES} conectores liberados. Remova um antes.` })
      const [k] = await tx`insert into mcp_conector (escritorio_id, nome, fornecedor, tipo, valor, criado_por) values (${u.escritorio_id}, ${nome}, ${de}, ${tipo}, ${valor}, ${u.usuario_id}) returning id`
      await p.evento(tx, { ...u, sessao: null, origem: 'tela' }, { nome: 'mcp.conector.cadastrar', texto: `${u.perfil.nome} liberou o conector ${nome} (${fornecedor(de)!.nome}): ${valor}`, ref: String(k.id) })
      return { resultado: 'ok', dados: { conector_id: String(k.id), nome, fornecedor: de, tipo, valor } }
    })
  })

  app.post('/v1/mcp-aberto/conectores/remover', async (req) => {
    const u = await administrador(req)
    const d = entrada(EntradaRemoverConector, req.body)
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const [k] = await tx`update mcp_conector set removido_em = now(), removido_por = ${u.usuario_id} where id = ${d.conector_id} and removido_em is null returning nome`
      if (!k) throw p.erro('NAO_ENCONTRADO', { campo: 'conector_id', mensagem: 'Não encontrei esse conector.' })
      const vivas = await tx`select id from mcp_conexao where conector_id = ${d.conector_id} and revogado_em is null order by id for update`
      await travarPropostas(tx, u.escritorio_id, vivas.map((x) => String(x.id)))
      for (const x of vivas) await derrubar(p, tx, { escritorio_id: u.escritorio_id, conexao_id: String(x.id), por: u.usuario_id, motivo: 'conector_removido', perfil: u.perfil })
      await p.evento(tx, { ...u, sessao: null, origem: 'tela' }, { nome: 'mcp.conector.remover', texto: `${u.perfil.nome} removeu o conector ${k.nome}`, ref: d.conector_id })
      return { resultado: 'ok', dados: { conector_id: d.conector_id, revogadas: vivas.length } }
    })
  })

  /* ---------- Conexões ---------- */

  app.get('/v1/mcp-aberto/conexoes', async (req) => {
    const u = await pessoa(req)
    const q = entrada(Pagina, req.query)
    const depois = lerCursor(p, q.cursor)
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const linhas = await tx`
        select x.id, x.usuario_id, s.nome as pessoa, x.conector_id, x.aplicativo, x.fornecedor, x.destino, x.escopos, x.criado_em, x.expira_em, x.ultimo_uso_em, x.revogado_em, x.revogado_motivo
        from mcp_conexao x left join usuario s on s.escritorio_id = x.escritorio_id and s.id = x.usuario_id
        where true ${u.perfil.papel === 'administrador' ? tx`` : tx`and x.usuario_id = ${u.usuario_id}`}
        ${depois ? tx`and (x.criado_em, x.id) < (${depois[0]}::timestamptz, ${depois[1]})` : tx``}
        order by x.criado_em desc, x.id desc limit ${q.limite + 1}`
      const pagina = linhas.slice(0, q.limite)
      const ultima = pagina.at(-1)
      return {
        avisos: [SENHA_NAO_REVOGA],
        conexoes: pagina.map((x) => ({ ...x, situacao: x.revogado_em ? 'revogada' : new Date(String(x.expira_em)) <= new Date() ? 'vencida' : 'ativa' })),
        pagina: { ha_mais: linhas.length > q.limite, cursor: linhas.length > q.limite && ultima ? cursor(String(ultima.criado_em), String(ultima.id)) : null },
      }
    })
  })

  app.post('/v1/mcp-aberto/conexoes/revogar', async (req) => {
    const u = await pessoa(req)
    const d = entrada(EntradaRevogarConexao, req.body)
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const [x] = await tx`select usuario_id, aplicativo from mcp_conexao where id = ${d.conexao_id} for update`
      const minha = x?.usuario_id === u.usuario_id
      if (!x || (!minha && u.perfil.papel !== 'administrador')) throw p.erro('NAO_ENCONTRADO', { campo: 'conexao_id', mensagem: 'Não encontrei essa conexão.' })
      const revogou = await derrubar(p, tx, { escritorio_id: u.escritorio_id, conexao_id: d.conexao_id, por: u.usuario_id, motivo: minha ? 'pessoa' : 'administrador', perfil: u.perfil })
      // Vale também para a conexão já revogada: a suspeita pode aparecer depois.
      const recusadas = d.recusar_pendentes ? await p.recusarPropostas(tx, u, d.conexao_id, 'Recusada ao revogar a conexão do assistente.') : 0
      if (recusadas) await p.evento(tx, { ...u, sessao: null, origem: 'tela' }, { nome: 'mcp.conexao.recusar_pendentes', texto: `${u.perfil.nome} recusou ${recusadas === 1 ? 'a proposta pendente' : `as ${recusadas} propostas pendentes`} da conexão revogada do assistente ${x.aplicativo}`, ref: d.conexao_id })
      return { resultado: 'ok', dados: { conexao_id: d.conexao_id, revogada: true, ja_estava: !revogou, propostas_recusadas: recusadas } }
    })
  })

  app.post('/v1/mcp-aberto/conexoes/revogar-minhas', async (req) => {
    const u = await pessoa(req)
    const d = entrada(EntradaRevogarMinhas, req.body)
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const vivas = (await tx`select id from mcp_conexao where usuario_id = ${u.usuario_id} and revogado_em is null order by id for update`).map((x) => String(x.id))
      await travarPropostas(tx, u.escritorio_id, vivas)
      let recusadas = 0
      for (const conexao_id of vivas) {
        await derrubar(p, tx, { escritorio_id: u.escritorio_id, conexao_id, por: u.usuario_id, motivo: 'pessoa', perfil: u.perfil })
        if (d.recusar_pendentes) recusadas += await p.recusarPropostas(tx, u, conexao_id, 'Recusada ao revogar a conexão do assistente.')
      }
      return { resultado: 'ok', dados: { revogadas: vivas.length, propostas_recusadas: recusadas } }
    })
  })

  app.get('/v1/mcp-aberto/chamadas', async (req) => {
    const u = await pessoa(req)
    const q = entrada(PaginaDeChamadas, req.query)
    if (q.cursor !== undefined && !/^\d{1,18}$/.test(q.cursor)) throw p.erro('CURSOR_INVALIDO', { campo: 'cursor' })
    return p.noEscritorio(u.escritorio_id, u.usuario_id, async (tx) => {
      const linhas = await tx`
        select id, em, conexao_id, usuario_id, aplicativo, metodo, ferramenta, resultado, codigo, linhas, bytes, duracao_ms, cartao_id from mcp_chamada
        where true ${u.perfil.papel === 'administrador' ? tx`` : tx`and usuario_id = ${u.usuario_id}`}
        ${q.conexao_id ? tx`and conexao_id = ${q.conexao_id}` : tx``} ${q.cursor ? tx`and id < ${q.cursor}` : tx``}
        order by id desc limit ${q.limite + 1}`
      const pagina = linhas.slice(0, q.limite)
      return { chamadas: pagina, pagina: { ha_mais: linhas.length > q.limite, cursor: linhas.length > q.limite ? String(pagina.at(-1)!.id) : null } }
    })
  })
}

/** A tela mostra junto da lista: a pessoa costuma supor o contrário. */
const SENHA_NAO_REVOGA = 'Trocar a senha não desliga os assistentes. Para desligar, revogue a conexão aqui.'

const cursor = (data: string, id: string) => Buffer.from(JSON.stringify([data, id])).toString('base64url')
function lerCursor(p: Portas, v: string | undefined): [string, string] | null {
  if (!v) return null
  try {
    const c = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) as unknown
    if (Array.isArray(c) && c.length === 2 && typeof c[0] === 'string' && typeof c[1] === 'string' && !Number.isNaN(Date.parse(c[0]))) return [c[0], c[1]]
  } catch {
    // cai no erro abaixo
  }
  throw p.erro('CURSOR_INVALIDO', { campo: 'cursor' })
}
