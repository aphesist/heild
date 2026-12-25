import { z } from 'zod'
import { autorizarFerramenta, ErroPermissao, ErroRegra, hashDe, metadadosDoCatalogo, type Tx } from '@heild/processos'
import { exigirVer, naoAchou, quemLe, ve, type CtxDaLeitura } from '../alcance.ts'
import { acharIdentidade, atendeSetor, documentoLimpo } from '../conversa.ts'
import { Cursor, cursorDe, ferramentaCrm, Id, instante, lerCursor, type DepsCrm, type FerramentaCrm } from '../nucleo.ts'
import { cnpjCerto, ehTelefone } from '../texto.ts'
import { normalizarEndereco } from './canais.ts'

const GA = 'gestao_atendimento'
export const ETAPAS = ['lead', 'qualificado', 'proposta', 'contrato', 'implantacao', 'perdido'] as const
type Etapa = (typeof ETAPAS)[number]
/** O funil (6.1). Fechar e perder são atos próprios: não se chega a eles arrastando. */
const PASSAGENS: Record<Etapa, Etapa[]> = { lead: ['qualificado'], qualificado: ['proposta', 'lead'], proposta: ['contrato', 'qualificado'], contrato: ['proposta'], implantacao: [], perdido: ['lead', 'qualificado'] }

interface Lead {
  id: string; escritorio_id: string; pessoa_id: string; empresa_nome: string | null; cnpj: string | null; etapa: Etapa; origem: string; responsavel_id: string | null; motivo_perda: string | null; cliente_id: string | null; extras: Record<string, unknown> | null
}
const Regime = z.enum(['simples', 'presumido', 'real', 'mei', 'imune_isento', 'pf'])
const Qualificacao = z.object({ regime: Regime.optional(), porte: z.string().max(60).optional(), servicos: z.array(z.string().min(2).max(80)).max(20).optional(), contabilidade_atual: z.string().max(200).optional(), observacao: z.string().max(1000).optional() }).strict()
const Dados = z.object({ empresa_nome: z.string().trim().min(2).max(200).optional(), cnpj: z.string().max(20).optional(), responsavel_id: Id.optional(), qualificacao: Qualificacao.optional(), valor_proposta: z.number().int().min(0).max(100_000_000).optional(), servicos_propostos: z.array(z.string().min(2).max(80)).max(30).optional(), proxima_acao_em: z.iso.datetime({ offset: true }).optional() })

const lerLead = async (tx: Tx, e: { lead_id: string }, ctx: CtxDaLeitura) => {
  const [l] = await tx`select * from lead where id = ${e.lead_id} and arquivado_em is null for update`
  const ausente = naoAchou('Lead não encontrado.', 'lead_id')
  if (!l) throw ausente
  const lead = l as unknown as Lead
  const alvo = { setor_id: GA, cliente_id: lead.cliente_id }
  exigirVer(ctx, alvo, ausente)
  return { alvo, s: lead }
}
const vivo = (l: Lead) => {
  if (l.cliente_id) throw new ErroRegra('LEAD_JA_CLIENTE', 'Este lead já virou cliente.', 'lead_id')
}
const cnpjOuErro = (v: string | undefined) => {
  if (v === undefined) return undefined
  const c = cnpjCerto(v)
  if (!c) throw new ErroRegra('CNPJ_INVALIDO', 'O CNPJ não confere.', 'cnpj')
  return c
}
async function gravarDados(tx: Tx, l: Lead, e: z.infer<typeof Dados>) {
  if (e.responsavel_id && !(await atendeSetor(tx, e.responsavel_id, GA))) throw new ErroRegra('DESTINO_INVALIDO', 'Essa pessoa não atende o setor Gestão e Atendimento.', 'responsavel_id')
  const extras = { ...(e.qualificacao ? { qualificacao: { ...((l.extras?.qualificacao as object) ?? {}), ...e.qualificacao } } : {}), ...(e.valor_proposta !== undefined ? { valor_proposta: e.valor_proposta } : {}), ...(e.servicos_propostos ? { servicos_propostos: e.servicos_propostos } : {}), ...(e.proxima_acao_em ? { proxima_acao_em: e.proxima_acao_em } : {}) }
  const [n] = await tx`
    update lead set empresa_nome = coalesce(${e.empresa_nome ?? null}, empresa_nome), cnpj = coalesce(${cnpjOuErro(e.cnpj) ?? null}, cnpj), responsavel_id = coalesce(${e.responsavel_id ?? null}, responsavel_id), extras = coalesce(extras, '{}'::jsonb) || ${tx.json(extras as never)}
    where id = ${l.id} returning *`
  return n as unknown as Lead
}
const publico = (l: Lead) => ({ id: l.id, pessoa_id: l.pessoa_id, empresa_nome: l.empresa_nome, cnpj: l.cnpj, etapa: l.etapa, origem: l.origem, responsavel_id: l.responsavel_id, motivo_perda: l.motivo_perda, cliente_id: l.cliente_id, qualificacao: l.extras?.qualificacao ?? null, valor_proposta: l.extras?.valor_proposta ?? null, servicos_propostos: l.extras?.servicos_propostos ?? null, proxima_acao_em: l.extras?.proxima_acao_em ?? null })

/** O que era do lead passa ao cliente: conversas, documentos recebidos e a pessoa como contato (6.2, regra 1). Quem chama é uma pessoa, ou um cartão que ela aprovou: o contato nasce confirmado. */
async function religar(tx: Tx, l: Lead, cliente_id: string, papel: string | null) {
  const conversas = await tx`update conversa set cliente_id = ${cliente_id}, cliente_inferido = false, etiquetas = array_remove(etiquetas, 'lead') where lead_id = ${l.id} and cliente_id is null returning id`
  const ids = conversas.map((c) => String(c.id))
  if (ids.length) await tx`update documento set cliente_id = ${cliente_id} where cliente_id is null and mensagem_id in (select id from mensagem where conversa_id = any(${ids}) and not coalesce(extras ? 'conversa_em_duvida', false) and not (extras ? 'remetente_nao_confirmado' and not extras ? 'remetente_confirmado'))`
  await tx`insert into contato_cliente (escritorio_id, pessoa_id, cliente_id, papel, confirmado) values (${l.escritorio_id}, ${l.pessoa_id}, ${cliente_id}, ${papel}, true) on conflict (escritorio_id, pessoa_id, cliente_id) do update set arquivado_em = null, confirmado = true, papel = coalesce(contato_cliente.papel, excluded.papel)`
  await tx`update pessoa set tipo = 'cliente' where id = ${l.pessoa_id} and tipo in ('lead', 'terceiro')`
  return ids.length
}

export function ferramentasDeLead(d: DepsCrm): FerramentaCrm[] {
  return [
    ferramentaCrm(d, {
      nome: 'lead.listar',
      descricao: 'Leads do funil, com etapa, origem, responsável e próxima ação, com cursor. Traz a contagem por etapa na primeira página.',
      meta: { nivel: 'ler', setor: GA },
      mcp: true,
      entrada: z.object({ etapa: z.enum(ETAPAS).optional(), origem: z.enum(['whatsapp', 'site', 'indicacao', 'instagram', 'manual']).optional(), responsavel_id: Id.optional(), busca: z.string().trim().min(2).max(80).optional(), cursor: Cursor, limite: z.number().int().min(1).max(100).default(20) }),
      executar: async ({ tx, e }) => {
        const cur = lerCursor(e.cursor)
        const busca = e.busca ? `%${e.busca.replace(/[\\%_]/g, '\\$&')}%` : null
        const l = await tx`
          select l.*, p.nome as contato, u.nome as responsavel, ${instante(tx, 'l.criado_em')} as marca, (select max(c.ultima_mensagem_em) from conversa c where c.escritorio_id = l.escritorio_id and c.lead_id = l.id) as ultimo_contato_em
          from lead l join pessoa p on p.escritorio_id = l.escritorio_id and p.id = l.pessoa_id left join usuario u on u.escritorio_id = l.escritorio_id and u.id = l.responsavel_id
          where l.arquivado_em is null ${e.etapa ? tx`and l.etapa = ${e.etapa}` : tx``} ${e.origem ? tx`and l.origem = ${e.origem}` : tx``} ${e.responsavel_id ? tx`and l.responsavel_id = ${e.responsavel_id}` : tx``} ${busca ? tx`and (p.nome ilike ${busca} or l.empresa_nome ilike ${busca})` : tx``}
            ${cur ? tx`and (l.criado_em, l.id) < (${cur.em}::text::timestamptz, ${cur.id})` : tx``}
          order by l.criado_em desc, l.id desc limit ${e.limite + 1}`
        const ult = l[e.limite - 1]
        const etapas = e.cursor ? null : Object.fromEntries((await tx`select etapa, count(*)::int as n from lead where arquivado_em is null group by etapa`).map((x) => [x.etapa, x.n]))
        return { linhas: l.slice(0, e.limite).map((x) => ({ ...publico(x as unknown as Lead), contato: x.contato, responsavel: x.responsavel, criado_em: x.criado_em, ultimo_contato_em: x.ultimo_contato_em })), por_etapa: etapas, proximo_cursor: l.length > e.limite && ult ? cursorDe(String(ult.marca), String(ult.id)) : null }
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.criar',
      descricao: 'Cadastra um lead que veio de indicação, site, Instagram ou contato direto. Se o contato já tem lead aberto, devolve esse.',
      entrada: Dados.extend({ nome: z.string().trim().min(2).max(120), telefone: z.string().max(30).optional(), email: z.email().max(200).optional(), origem: z.enum(['whatsapp', 'site', 'indicacao', 'instagram', 'manual']).default('manual') }),
      executar: async ({ tx, ctx, e, evento }) => {
        if (!e.telefone && !e.email) throw new ErroRegra('FALTA_CAMPO', 'Informe telefone ou e-mail do contato.', 'telefone')
        if (e.telefone && !ehTelefone(e.telefone)) throw new ErroRegra('TELEFONE_INVALIDO', 'Informe o telefone com DDD.', 'telefone')
        // Dois cadastros do mesmo contato ao mesmo tempo dão um lead só.
        await tx`select pg_advisory_xact_lock(hashtextextended(${`lead:${ctx.escritorio_id}:${hashDe([e.telefone?.replace(/\D/g, '').slice(-8) ?? null, e.telefone ? null : e.email?.toLowerCase()])}`}, 0))`
        const conhecida = (e.telefone ? await acharIdentidade(tx, { telefone: e.telefone }) : null) ?? (e.email ? await acharIdentidade(tx, { email: e.email }) : null)
        let pessoa_id: string
        if (conhecida) {
          const [i] = await tx`select i.pessoa_id, p.tipo from identidade i join pessoa p on p.id = i.pessoa_id where i.id = ${conhecida}`
          pessoa_id = String(i!.pessoa_id)
          const [ja] = await tx`select * from lead where pessoa_id = ${pessoa_id} and arquivado_em is null and etapa <> 'perdido' and cliente_id is null order by criado_em desc limit 1`
          if (ja) return { ...publico(ja as unknown as Lead), novo: false }
          if (i!.tipo === 'cliente') throw new ErroRegra('JA_E_CLIENTE', 'Este contato já é de um cliente do escritório.', 'telefone')
          if (i!.tipo === 'terceiro') await tx`update pessoa set tipo = 'lead' where id = ${pessoa_id}`
        } else {
          const [p] = await tx`insert into pessoa (escritorio_id, nome, tipo) values (${ctx.escritorio_id}, ${e.nome}, 'lead') returning id`
          pessoa_id = String(p!.id)
          // Quem escreveu o nome e cada endereço fica no registro: é por ele que se sabe se alguém os confirmou.
          await evento({ nome: 'pessoa.criar', texto: `Contato novo: ${e.nome}`, resultado_ref: pessoa_id, visivel: false, despachar: false })
          const criou = async (l: readonly Record<string, unknown>[]) => void (await evento({ nome: 'identidade.criar', texto: 'Endereço do contato cadastrado', resultado_ref: String(l[0]!.id), argumentos_resumo: { pessoa_id }, visivel: false, despachar: false }))
          if (e.telefone) await criou(await tx`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${ctx.escritorio_id}, ${pessoa_id}, 'telefone', ${`+${normalizarEndereco('whatsapp_web', e.telefone)}`}, true, true) returning id`)
          if (e.email) await criou(await tx`insert into identidade (escritorio_id, pessoa_id, tipo, valor, principal, ativa) values (${ctx.escritorio_id}, ${pessoa_id}, 'email', ${e.email.toLowerCase()}, ${!e.telefone}, true) returning id`)
        }
        const [l] = await tx`insert into lead (escritorio_id, pessoa_id, etapa, origem) values (${ctx.escritorio_id}, ${pessoa_id}, 'lead', ${e.origem}) returning *`
        const lead = await gravarDados(tx, l as unknown as Lead, e)
        await evento({ nome: 'lead.criar', texto: `Lead novo: ${e.nome}`, resultado_ref: lead.id, argumentos_resumo: { origem: e.origem } })
        return { ...publico(lead), novo: true }
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.atualizar',
      descricao: 'Muda os dados do lead: empresa, qualificação, proposta, responsável e próxima ação.',
      entrada: Dados.extend({ lead_id: Id }),
      carregar: lerLead,
      executar: async ({ tx, e, s, evento }) => {
        const { lead_id, ...dados } = e
        const l = await gravarDados(tx, s, dados)
        await evento({ nome: 'lead.atualizar', texto: 'Dados do lead atualizados', resultado_ref: lead_id, argumentos_resumo: { campos: Object.keys(dados) } })
        return publico(l)
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.avancar',
      descricao: 'Muda a etapa do lead no funil (qualificado, proposta, contrato) ou reabre um perdido. Qualificar exige a qualificação preenchida.',
      meta: { nivel: 'executar', setor: GA },
      entrada: z.object({ lead_id: Id, etapa: z.enum(['lead', 'qualificado', 'proposta', 'contrato']) }),
      carregar: lerLead,
      executar: async ({ tx, e, s, evento }) => {
        vivo(s)
        if (s.etapa === e.etapa) return publico(s)
        if (!PASSAGENS[s.etapa].includes(e.etapa)) throw new ErroRegra('PASSAGEM_INVALIDA', `De "${s.etapa}" o lead não vai direto a "${e.etapa}".`, 'etapa')
        const q = (s.extras?.qualificacao ?? {}) as z.infer<typeof Qualificacao>
        if (e.etapa === 'qualificado' && s.etapa === 'lead' && !(q.regime && q.servicos?.length)) throw new ErroRegra('FALTA_QUALIFICACAO', 'Preencha regime e serviços de interesse antes de qualificar.', 'qualificacao')
        const [l] = await tx`update lead set etapa = ${e.etapa}, motivo_perda = null, extras = coalesce(extras, '{}'::jsonb) || jsonb_build_object('etapa_desde', now()) where id = ${s.id} returning *`
        await evento({ nome: s.etapa === 'perdido' ? 'lead.reabrir' : 'lead.avancar', texto: `Lead de ${s.etapa} para ${e.etapa}`, resultado_ref: s.id, argumentos_resumo: { de: s.etapa, para: e.etapa } })
        return publico(l as unknown as Lead)
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.perder',
      descricao: 'Marca o lead como perdido, com o motivo. Ele fica guardado e pode ser reaberto.',
      meta: { nivel: 'executar', setor: GA },
      entrada: z.object({ lead_id: Id, motivo: z.enum(['preco', 'sem_contato', 'escolheu_outro', 'fora_do_perfil', 'outro']), detalhe: z.string().trim().max(300).optional() }),
      carregar: lerLead,
      executar: async ({ tx, e, s, evento }) => {
        vivo(s)
        const [l] = await tx`update lead set etapa = 'perdido', motivo_perda = ${e.detalhe ? `${e.motivo}: ${e.detalhe}` : e.motivo}, extras = coalesce(extras, '{}'::jsonb) || jsonb_build_object('etapa_desde', now()) where id = ${s.id} returning *`
        await evento({ nome: 'lead.perder', texto: `Lead perdido: ${e.motivo}`, resultado_ref: s.id, argumentos_resumo: { de: s.etapa, motivo: e.motivo } })
        return publico(l as unknown as Lead)
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.fechar_contrato',
      descricao: 'Fecha o contrato num ato só: cria o cliente com a primeira versão do perfil, leva as conversas e os documentos do lead para ele e registra a pessoa como contato.',
      meta: { nivel: 'executar', setor: GA, exige_aprovacao: 'se_integrante' },
      entrada: z.object({
        lead_id: Id,
        perfil_inicial: z.object({ tipo: z.enum(['pj', 'pf', 'mei', 'condominio', 'entidade_terceiro_setor', 'produtor_rural']).default('pj'), documento: z.string().min(11).max(20), nome: z.string().trim().min(2).max(200), regime: Regime, uf: z.string().regex(/^[A-Z]{2}$/), cnaes: z.array(z.string().min(4).max(12)).max(100).default([]), servicos_contratados: z.array(z.string().min(2).max(80)).max(30).default([]), honorario_centavos: z.number().int().min(0).max(100_000_000).optional(), vigente_de: z.iso.date().optional() }).strict(),
      }),
      carregar: lerLead,
      resumo: (e) => `Fechar o contrato e cadastrar o cliente ${e.perfil_inicial.nome}`,
      executar: async ({ tx, ctx, e, s, evento, aprovada_por }) => {
        vivo(s)
        if (s.etapa === 'perdido') throw new ErroRegra('LEAD_PERDIDO', 'Reabra o lead antes de fechar o contrato.', 'lead_id')
        const dec = autorizarFerramenta(ctx, metadadosDoCatalogo('cliente.criar')!, {})
        if (!dec.permitido) throw new ErroPermissao('cliente.criar', dec.motivo)
        const p = e.perfil_inicial
        // CPF só tem algarismos: um CNPJ com letras nunca é lido como CPF.
        const digitos = p.documento.replace(/[.\s-]/g, '')
        const documento = p.tipo === 'pf' || p.tipo === 'produtor_rural' ? (cpfValido(digitos) ? digitos : cnpjCerto(p.documento)) : cnpjCerto(p.documento)
        if (!documento) throw new ErroRegra('DOCUMENTO_INVALIDO', 'O CPF ou CNPJ não confere.', 'perfil_inicial.documento')
        // O código é sequencial por escritório: a trava evita dois iguais.
        await tx`select pg_advisory_xact_lock(hashtextextended(${`cliente_codigo:${ctx.escritorio_id}`}, 0))`
        const [ja] = await tx`select c.id, c.nome, c.arquivado_em, d.id as fundido_id, d.nome as fundido_em from cliente c left join cliente d on d.id = c.fundido_em where ${documentoLimpo(tx, 'c.documento')} = ${documento} limit 1`
        // O documento é único no cadastro, e o arquivado conta (BE-SYNC): não dá para criar outro.
        // O nome é para juntar o lead ao cliente certo: só o lê quem tem esse cliente, e o da fusão, na carteira.
        if (ja) {
          const le = await quemLe(tx, ctx, aprovada_por)
          if (![ja.id, ja.fundido_id].every((id) => !id || ve(le, { cliente_id: String(id) }))) throw new ErroRegra('CLIENTE_JA_EXISTE', 'Já existe cadastro com esse documento. Fale com quem gere a carteira.', 'perfil_inicial.documento')
        }
        if (ja?.fundido_em) throw new ErroRegra('CLIENTE_JA_EXISTE', `${ja.nome} tem esse documento e foi fundido em ${ja.fundido_em}. Junte o lead a ${ja.fundido_em}.`, 'perfil_inicial.documento', 'Use lead.fundir_com_cliente.')
        if (ja?.arquivado_em) throw new ErroRegra('CLIENTE_JA_EXISTE', `${ja.nome} tem esse documento e está arquivado. Desarquive o cliente e junte o lead a ele.`, 'perfil_inicial.documento')
        if (ja) throw new ErroRegra('CLIENTE_JA_EXISTE', `${ja.nome} já é cliente com esse documento. Junte o lead a ele.`, 'perfil_inicial.documento', 'Use lead.fundir_com_cliente.')
        const [n] = await tx`select coalesce(max(codigo::bigint), 0) + 1 as codigo from cliente where codigo ~ '^[0-9]{1,9}$'`
        const de = p.vigente_de ?? d.agora().toISOString().slice(0, 10)
        const [c] = await tx`
          insert into cliente (escritorio_id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime, servicos_contratados)
          values (${ctx.escritorio_id}, ${p.tipo}, ${String(n!.codigo).padStart(4, '0')}, ${documento}, ${p.nome}, 'aceito', ${de}, ${p.regime}, ${p.servicos_contratados}) returning id, codigo`
        const cliente_id = String(c!.id)
        await tx`insert into versao_perfil (escritorio_id, cliente_id, vigente_de, regime, cnaes, uf, servicos_contratados, honorario, motivo_versao, fonte) values (${ctx.escritorio_id}, ${cliente_id}, ${de}, ${p.regime}, ${p.cnaes}, ${p.uf}, ${p.servicos_contratados}, ${p.honorario_centavos !== undefined ? tx.json({ valor_centavos: p.honorario_centavos }) : null}, 'Contrato fechado', 'lead')`
        const conversas = await religar(tx, s, cliente_id, 'socio')
        await tx`update lead set etapa = 'implantacao', cliente_id = ${cliente_id}, empresa_nome = coalesce(empresa_nome, ${p.nome}), extras = coalesce(extras, '{}'::jsonb) || jsonb_build_object('etapa_desde', now()) where id = ${s.id}`
        await evento({ nome: 'cliente.criar', texto: `Cliente ${p.nome} criado do lead`, cliente_id, resultado_ref: cliente_id, argumentos_resumo: { lead_id: s.id, estado: 'aceito' } })
        await evento({ nome: 'lead.fechar_contrato', texto: `Contrato fechado com ${p.nome}`, cliente_id, resultado_ref: s.id, argumentos_resumo: { cliente_id, conversas } })
        return { lead_id: s.id, cliente_id, codigo: c!.codigo, conversas_religadas: conversas }
      },
    }),
    ferramentaCrm(d, {
      nome: 'lead.fundir_com_cliente',
      descricao: 'O lead já é cliente: liga a pessoa e as conversas dele ao cliente que existe e arquiva o lead. O integrante só propõe, por cartão.',
      meta: { nivel: 'executar', setor: GA, exige_aprovacao: 'se_integrante' },
      entrada: z.object({ lead_id: Id, cliente_id: Id, papel: z.string().trim().min(2).max(60).optional() }),
      carregar: async (tx, e, ctx) => {
        const { s } = await lerLead(tx, e, ctx)
        return { alvo: { setor_id: GA, cliente_id: e.cliente_id }, s }
      },
      resumo: async (e, s, tx) => {
        const [n] = await tx`select (select nome from pessoa where id = ${s.pessoa_id}) as contato, (select nome from cliente where id = ${e.cliente_id}) as cliente`
        if (!n?.cliente) throw new ErroRegra('CLIENTE_INEXISTENTE', 'Cliente não encontrado.', 'cliente_id')
        return `Fundir o lead ${n.contato ?? 'sem nome'}${s.empresa_nome ? ` (${s.empresa_nome})` : ''} em ${n.cliente}: a pessoa passa a ser contato do cliente e a receber o que é dele. Confira se ela pode falar por ele`
      },
      executar: async ({ tx, e, s, evento }) => {
        vivo(s)
        const [c] = await tx`select nome from cliente where id = ${e.cliente_id} and arquivado_em is null and fundido_em is null`
        if (!c) throw new ErroRegra('CLIENTE_INEXISTENTE', 'Cliente não encontrado.', 'cliente_id')
        const conversas = await religar(tx, s, e.cliente_id, e.papel ?? null)
        await tx`update lead set cliente_id = ${e.cliente_id}, arquivado_em = now() where id = ${s.id}`
        await evento({ nome: 'lead.fundir_com_cliente', texto: `Lead juntado ao cliente ${c.nome}`, cliente_id: e.cliente_id, resultado_ref: s.id, argumentos_resumo: { cliente_id: e.cliente_id, conversas } })
        return { lead_id: s.id, cliente_id: e.cliente_id, conversas_religadas: conversas }
      },
    }),
  ]
}

function cpfValido(c: string): boolean {
  if (!/^\d{11}$/.test(c) || /^(\d)\1+$/.test(c)) return false
  const dv = (n: number) => {
    let s = 0
    for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i)
    return ((s * 10) % 11) % 10
  }
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10])
}
