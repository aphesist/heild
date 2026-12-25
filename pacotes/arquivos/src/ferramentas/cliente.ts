import { bancoAtual, ErroPermissao, IdEsquema as Id, novoIdPadrao, pedirJob, type Transacao } from '@heild/dominio'
import { z } from 'zod'
import { FILAS_ARQUIVOS } from '../filas.ts'
import { agora, clienteVePedido, clienteVeSetor, conversaSeguinte, definirEscrita, ehSocio, erro, gravar, naoEncontrei, obter, pedidoDoSocio, SETORES_DO_CLIENTE, temArea, tipoDoPedido, type ChamadaEscrita, type Linha } from '../nucleo.ts'
import { AreaEsquema, areasDoPapel, nomeSeguro, PAPEIS_CLIENTE, protocolo, resumo, SERVICOS, type Area } from '../regras.ts'
import { hashDoToken, tokenDe } from '../segredo.ts'
import { EnvioEsquema, registrarEnvio } from './documentos.ts'

const DIA = 86_400_000
const Texto = (n: number) => z.string().trim().min(1).max(n)

/* ---------- Contas do app (06, 2.3 e 2.4; Fundações 2.3) ---------- */

/** O login é a pessoa neste escritório: o id sai do e-mail, então o mesmo e-mail é sempre o mesmo login. */
export const idDoLogin = (email: string) => `lc${resumo(email.trim().toLowerCase())}`
export const idDaConta = (login_id: string, cliente_id: string, servico: string) => `cc${resumo(`${login_id}\u0000${cliente_id}\u0000${servico}`)}`
const VALIDADE_CONVITE = 7 * DIA
const contasDoLogin = (login_id: string) => (bancoAtual().ler('conta_cliente' as never) as unknown as Linha[]).filter((x) => x.login_id === login_id)

const CONTAS = { modulo: 'plataforma' as const, papel_minimo: 'gestor' as const }

function novoConvite(tx: Transacao, c: ChamadaEscrita, login: Linha, cliente_id: string) {
  const quando = agora()
  const esc = bancoAtual().escritorioId ?? ''
  const base = { escritorio_id: esc, criado_em: quando, atualizado_em: quando }
  const expira_em = new Date(Date.now() + VALIDADE_CONVITE).toISOString()
  const convite_id = novoIdPadrao('cv')
  const id = novoIdPadrao('cx')
  gravar(tx, 'convite', { ...base, id: convite_id, tipo: 'conta_cliente', destino: login.email, cliente_id, expira_em, enviado_por: c.quem })
  gravar(tx, 'convite_cliente', { ...base, id, convite_id, login_id: login.id, cliente_id, token_hash: hashDoToken(tokenDe('convite', esc, id)), expira_em })
  // O job leva só o id: o link é montado pelo worker na hora de enviar.
  pedirJob({ fila: FILAS_ARQUIVOS.email, dados: { escritorio_id: esc, modelo: 'convite_app', referencia: id }, prioridade: 30 })
  return expira_em
}

definirEscrita({
  nome: 'conta_cliente.convidar',
  descricao: 'Dá acesso ao app do cliente a uma pessoa da empresa: papel e áreas por serviço contratado. Quem ainda não tem login recebe o convite por e-mail (7 dias, uso único); quem já tem só ganha a empresa.',
  entrada: z.object({
    cliente_id: Id, nome: Texto(120), email: z.email().max(200).transform((e) => e.toLowerCase()), papel: z.enum(PAPEIS_CLIENTE), servico: z.enum(SERVICOS).default('contabil'),
    areas: z.array(AreaEsquema).min(1).max(8).optional().describe('Sem isto, valem as áreas padrão do papel.'), pessoa_id: Id.optional(),
  }),
  meta: CONTAS,
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    c.autorizar({ cliente_id: e.cliente_id })
    const cli = obter('cliente', e.cliente_id)
    if (!cli) throw naoEncontrei('esse cliente')
    const quando = agora()
    const esc = bancoAtual().escritorioId ?? ''
    const base = { escritorio_id: esc, criado_em: quando, atualizado_em: quando }
    const antes = obter('login_cliente', idDoLogin(e.email))
    // O cadastro diz quem decide no app: um acesso vivo por pessoa, e nunca o de alguém da equipe.
    const pessoa = antes?.pessoa_id ?? e.pessoa_id
    if (e.pessoa_id && ((obter('pessoa', e.pessoa_id)?.tipo ?? 'equipe') === 'equipe')) throw naoEncontrei('essa pessoa')
    if (antes && e.pessoa_id && e.pessoa_id !== antes.pessoa_id) throw erro('REGRA_DE_NEGOCIO', 'Este e-mail já é o acesso de outra pessoa.')
    if (pessoa && (bancoAtual().ler('login_cliente' as never) as unknown as Linha[]).some((x) => x.pessoa_id === pessoa && x.id !== antes?.id && x.situacao !== 'revogado')) throw erro('REGRA_DE_NEGOCIO', 'Essa pessoa já tem acesso ao app com outro e-mail: revogue o anterior antes.')
    const areas = [...new Set<Area>(e.areas ?? areasDoPapel(e.papel, e.servico))]
    const conta_id = idDaConta(antes?.id ?? idDoLogin(e.email), e.cliente_id, e.servico)
    const contaAntes = obter('conta_cliente', conta_id)
    return bancoAtual().transacao((tx) => {
      let pessoa_id = pessoa
      if (!pessoa_id) {
        pessoa_id = novoIdPadrao('pe')
        gravar(tx, 'pessoa', { ...base, id: pessoa_id, nome: e.nome, tipo: 'cliente' })
        gravar(tx, 'identidade', { ...base, id: novoIdPadrao('id'), pessoa_id, tipo: 'email', valor: e.email, principal: true, ativa: true })
      }
      const ativo = antes?.situacao === 'ativo'
      const login = { ...base, ...antes, id: antes?.id ?? idDoLogin(e.email), pessoa_id, nome: antes?.nome ?? e.nome, email: e.email, situacao: ativo ? 'ativo' : 'convidado', cliente_ativo_id: antes?.cliente_ativo_id ?? e.cliente_id } as Linha
      gravar(tx, 'login_cliente', login)
      // Volta de um login revogado: só a empresa deste convite. As outras não voltam junto.
      if (antes?.situacao === 'revogado') for (const x of contasDoLogin(login.id)) if (x.id !== conta_id && x.situacao !== 'revogada') gravar(tx, 'conta_cliente', { ...x, situacao: 'revogada', atualizado_em: quando })
      gravar(tx, 'conta_cliente', { ...base, ...contaAntes, id: conta_id, login_id: login.id, cliente_id: e.cliente_id, servico: e.servico, papel_cliente: e.papel, areas, situacao: ativo ? 'ativa' : 'convidada' })
      const expira_em = ativo ? null : novoConvite(tx, c, login, e.cliente_id)
      if (ativo && !contaAntes) pedirJob({ fila: FILAS_ARQUIVOS.email, dados: { escritorio_id: esc, modelo: 'empresa_nova', referencia: conta_id, login_id: login.id } })
      c.evento(tx, { texto: `deu acesso ao app de ${cli.nome} a ${e.nome} (${e.papel})`, ref: login.id, cliente_id: e.cliente_id, resumo: { papel: e.papel, servico: e.servico, areas, convite: !ativo } })
      return { login_id: login.id, conta_id, situacao: ativo ? 'ativa' : 'convidada', convite_expira_em: expira_em, areas }
    })
  },
})

definirEscrita({
  nome: 'conta_cliente.reenviar_convite',
  descricao: 'Manda outro convite do app por e-mail. O link anterior deixa de valer.',
  entrada: z.object({ login_id: Id, cliente_id: Id }),
  meta: CONTAS,
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    c.autorizar({ cliente_id: e.cliente_id })
    const l = obter('login_cliente', e.login_id)
    if (!l || !SERVICOS.some((s) => obter('conta_cliente', idDaConta(e.login_id, e.cliente_id, s))?.situacao === 'convidada')) throw naoEncontrei('esse convite')
    if (l.situacao === 'ativo') throw erro('REGRA_DE_NEGOCIO', 'Essa pessoa já entrou no app.')
    return bancoAtual().transacao((tx) => {
      const expira_em = novoConvite(tx, c, l, e.cliente_id)
      c.evento(tx, { texto: `reenviou o convite do app a ${l.nome}`, ref: l.id, cliente_id: e.cliente_id })
      return { login_id: l.id, convite_expira_em: expira_em }
    })
  },
})

definirEscrita({
  nome: 'conta_cliente.revogar',
  descricao: 'Tira o acesso de uma pessoa ao app: de um serviço, da empresa inteira ou de tudo. Vale no pedido seguinte dela.',
  entrada: z.object({ login_id: Id, cliente_id: Id.optional().describe('Sem isto, revoga o login inteiro.'), servico: z.enum(SERVICOS).optional(), motivo: z.string().trim().min(3).max(280) }),
  meta: CONTAS,
  so: 'equipe',
  erros: ['NAO_ENCONTRADO', 'ENTRADA_INVALIDA'],
  executar: (e, c) => {
    c.autorizar({ cliente_id: e.cliente_id ?? null })
    if (e.servico && !e.cliente_id) throw erro('ENTRADA_INVALIDA', 'Diga a empresa do serviço.')
    // O login inteiro alcança empresas que quem tem carteira não atende.
    const p = c.ctx.ator.tipo === 'pessoa' ? c.ctx.ator.perfil : null
    if (!e.cliente_id && p?.carteira_ligada && p.papel !== 'administrador') throw new ErroPermissao('conta_cliente.revogar', 'Sua conta atende só a sua carteira: diga de qual empresa tirar o acesso.')
    const l = obter('login_cliente', e.login_id)
    if (!l) throw naoEncontrei('esse acesso')
    const contas = e.cliente_id ? SERVICOS.filter((s) => !e.servico || s === e.servico).map((s) => obter('conta_cliente', idDaConta(l.id, e.cliente_id!, s))).filter((x): x is Linha => !!x) : contasDoLogin(l.id)
    if (e.cliente_id && !contas.length) throw naoEncontrei('esse acesso')
    return bancoAtual().transacao((tx) => {
      for (const x of contas) gravar(tx, 'conta_cliente', { ...x, situacao: 'revogada' })
      if (!e.cliente_id) gravar(tx, 'login_cliente', { ...l, situacao: 'revogado' })
      c.evento(tx, { texto: `tirou o acesso de ${l.nome} ao app: ${e.motivo}`, ref: l.id, cliente_id: e.cliente_id ?? null, resumo: { motivo: e.motivo, tudo: !e.cliente_id, servico: e.servico ?? null } })
      return { login_id: l.id, revogado: true }
    })
  },
})

const meuLogin = (c: ChamadaEscrita): Linha => {
  const l = c.cliente?.login_id ? obter('login_cliente', c.cliente.login_id) : undefined
  if (!l) throw erro('REGRA_DE_NEGOCIO', 'Essa sessão não tem login do app.')
  return l
}

definirEscrita({
  nome: 'conta_cliente.aceitar_termo',
  descricao: 'Registra o aceite do termo de uso do app, com a versão e a hora.',
  entrada: z.object({ versao: z.string().regex(/^[\w.-]{1,30}$/) }),
  so: 'cliente',
  executar: (e, c) => {
    const l = meuLogin(c)
    if (l.termo_versao === e.versao) return { versao: e.versao, aceito_em: l.termo_aceito_em }
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'login_cliente', { ...l, termo_versao: e.versao, termo_aceito_em: agora() })
      c.evento(tx, { texto: `aceitou o termo de uso do app (${e.versao})`, ref: l.id, cliente_id: c.cliente!.cliente_id, resumo: { versao: e.versao } })
      return { versao: e.versao, aceito_em: agora() }
    })
  },
})

definirEscrita({
  nome: 'sessao.trocar_empresa',
  descricao: 'Troca a empresa ativa de quem tem conta em mais de uma. O token novo vem na resposta (demonstração) ou na renovação do login (produção).',
  entrada: z.object({ cliente_id: Id }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO'],
  executar: (e, c) => {
    const l = meuLogin(c)
    if (!SERVICOS.some((s) => obter('conta_cliente', idDaConta(l.id, e.cliente_id, s))?.situacao === 'ativa')) throw naoEncontrei('essa empresa')
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'login_cliente', { ...l, cliente_ativo_id: e.cliente_id })
      c.evento(tx, { texto: 'trocou a empresa ativa no app', ref: l.id, cliente_id: e.cliente_id, interno: true })
      return { cliente_id: e.cliente_id }
    })
  },
})

/* ---------- Pendências (06, 4) ---------- */

export const idDaPendencia = (tarefa_id: string, item: string) => `pd${resumo(`${tarefa_id}\u0000${item.trim().toLowerCase()}`)}`
const RESPONDIDA = new Set(['recebida', 'ja_fiz', 'nao_tenho', 'validada'])

function pendencia(c: ChamadaEscrita, tarefa_id: string, item: string) {
  const t = obter('tarefa', tarefa_id)
  if (!t || (c.cliente && (t.cliente_id !== c.cliente.cliente_id || !clienteVePedido(c.cliente, t)))) throw naoEncontrei('essa pendência')
  c.autorizar({ setor_id: t.setor_id, cliente_id: t.cliente_id ?? null })
  const itens: string[] = t.aguardando_detalhe?.itens ?? []
  const nome = itens.find((i) => i.trim().toLowerCase() === item.trim().toLowerCase())
  if (!nome || !t.cliente_id) throw naoEncontrei('essa pendência')
  return { t, itens, nome, atual: obter('pendencia_resposta', idDaPendencia(t.id, nome)) }
}

/** Grava a resposta; quando nada mais falta do cliente, a tarefa volta ao escritório. */
function responder(tx: Transacao, c: ChamadaEscrita, p: ReturnType<typeof pendencia>, m: Record<string, unknown>) {
  const quando = agora()
  const id = idDaPendencia(p.t.id, p.nome)
  const linha = {
    criado_em: quando, documento_ids: [], informacao: null, justificativa: null, ...(p.atual?.situacao === 'devolvida' ? {} : p.atual), ...(p.atual ? { criado_em: p.atual.criado_em, versao_linha: p.atual.versao_linha } : {}),
    id, escritorio_id: p.t.escritorio_id, atualizado_em: quando, cliente_id: p.t.cliente_id, tarefa_id: p.t.id, item: p.nome, devolvida_motivo: null, respondida_por: c.quem, respondida_em: quando,
    protocolo: protocolo(quando, [id, quando]), ...m,
  } as Linha
  gravar(tx, 'pendencia_resposta', linha)
  const faltam = p.itens.filter((i) => i !== p.nome && !RESPONDIDA.has(obter('pendencia_resposta', idDaPendencia(p.t.id, i))?.situacao)).length
  const volta = !faltam && p.t.status === 'aguardando_cliente'
  if (volta) gravar(tx, 'tarefa', { ...p.t, status: 'em_andamento', status_desde: quando, atualizado_em: quando })
  return { linha, faltam, tarefa_status: volta ? 'em_andamento' : p.t.status }
}
const exigirAberta = (p: ReturnType<typeof pendencia>) => {
  if (['concluida', 'cancelada'].includes(p.t.status)) throw erro('TAREFA_FINAL', 'Essa tarefa já foi encerrada.')
  if (p.atual?.situacao === 'validada') throw erro('REGRA_DE_NEGOCIO', 'O escritório já conferiu esse item.')
}
const Pendencia = z.object({ tarefa_id: Id, item: Texto(300) })

definirEscrita({
  nome: 'pendencia.enviar',
  descricao: 'Responde um item que o escritório pediu, com arquivos ou com uma informação. Devolve o recibo com protocolo.',
  entrada: Pendencia.extend({ envios: z.array(EnvioEsquema).max(10).default([]), informacao: Texto(4000).optional() }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'CAMPO_OBRIGATORIO', 'TAREFA_FINAL', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const p = pendencia(c, e.tarefa_id, e.item)
    exigirAberta(p)
    if (!e.envios.length && !e.informacao) throw erro('CAMPO_OBRIGATORIO', 'Informe o arquivo ou a informação pedida.')
    return bancoAtual().transacao((tx) => {
      const ds = e.envios.map((x) => registrarEnvio(tx, c, { competencia: p.t.competencia && /^(\d{4}-\d{2}|\d{2}\/\d{4})$/.test(p.t.competencia) ? p.t.competencia : undefined, ...x, tarefa_id: p.t.id }))
      const anteriores: string[] = p.atual?.situacao === 'recebida' ? p.atual.documento_ids : []
      const r = responder(tx, c, p, { situacao: 'recebida', documento_ids: [...anteriores, ...ds.map((d) => d.id)], ...(e.informacao ? { informacao: e.informacao } : {}) })
      c.evento(tx, { texto: `enviou "${p.nome}" (${p.t.titulo})`, ref: p.t.id, cliente_id: p.t.cliente_id, setor_id: p.t.setor_id, resumo: { item: p.nome, documentos: ds.map((d) => d.id), protocolo: r.linha.protocolo, faltam: r.faltam } })
      return { protocolo: r.linha.protocolo, recebido_em: r.linha.respondida_em, documentos: ds.map((d) => d.id), faltam: r.faltam, tarefa_status: r.tarefa_status }
    })
  },
})

definirEscrita({
  nome: 'pendencia.nao_tenho',
  descricao: 'Diz que não tem o que foi pedido, com a justificativa. Quem decide se o item cai é o escritório.',
  entrada: Pendencia.extend({ justificativa: z.string().trim().min(5).max(1000) }),
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'TAREFA_FINAL', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const p = pendencia(c, e.tarefa_id, e.item)
    exigirAberta(p)
    return bancoAtual().transacao((tx) => {
      const r = responder(tx, c, p, { situacao: 'nao_tenho', justificativa: e.justificativa })
      c.evento(tx, { texto: `disse que não tem "${p.nome}" (${p.t.titulo})`, ref: p.t.id, cliente_id: p.t.cliente_id, setor_id: p.t.setor_id, resumo: { item: p.nome, faltam: r.faltam } })
      return { protocolo: r.linha.protocolo, faltam: r.faltam, tarefa_status: r.tarefa_status }
    })
  },
})

definirEscrita({
  nome: 'pendencia.ja_fiz',
  descricao: 'Avisa que fez a ação pedida fora do app (autorizar no e-CAC, por exemplo). O escritório confere.',
  entrada: Pendencia,
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'TAREFA_FINAL', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const p = pendencia(c, e.tarefa_id, e.item)
    exigirAberta(p)
    return bancoAtual().transacao((tx) => {
      const r = responder(tx, c, p, { situacao: 'ja_fiz' })
      c.evento(tx, { texto: `avisou que fez "${p.nome}" (${p.t.titulo})`, ref: p.t.id, cliente_id: p.t.cliente_id, setor_id: p.t.setor_id, resumo: { item: p.nome, faltam: r.faltam } })
      return { protocolo: r.linha.protocolo, faltam: r.faltam, tarefa_status: r.tarefa_status }
    })
  },
})

definirEscrita({
  nome: 'pendencia.conferir',
  descricao: 'O escritório confere o que o cliente respondeu: aceita ou devolve com o motivo. Devolvida, a tarefa volta a aguardar o cliente.',
  entrada: Pendencia.extend({ decisao: z.enum(['aceitar', 'devolver']), motivo: z.string().trim().min(5).max(500).optional() }),
  meta: { modulo: 'painel', setor: 'alvo' },
  erros: ['NAO_ENCONTRADO', 'MOTIVO_OBRIGATORIO', 'TAREFA_FINAL', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const p = pendencia(c, e.tarefa_id, e.item)
    if (['concluida', 'cancelada'].includes(p.t.status)) throw erro('TAREFA_FINAL', 'Essa tarefa já foi encerrada.')
    if (!p.atual) throw erro('REGRA_DE_NEGOCIO', 'O cliente ainda não respondeu esse item.')
    if (e.decisao === 'devolver' && !e.motivo) throw erro('MOTIVO_OBRIGATORIO', 'Diga ao cliente por que está devolvendo.')
    const quando = agora()
    return bancoAtual().transacao((tx) => {
      const devolve = e.decisao === 'devolver'
      gravar(tx, 'pendencia_resposta', { ...p.atual!, situacao: devolve ? 'devolvida' : 'validada', devolvida_motivo: devolve ? e.motivo : null })
      if (devolve && p.t.status !== 'aguardando_cliente') gravar(tx, 'tarefa', { ...p.t, status: 'aguardando_cliente', status_desde: quando, atualizado_em: quando })
      c.evento(tx, { texto: devolve ? `devolveu "${p.nome}" ao cliente: ${e.motivo}` : `conferiu "${p.nome}"`, ref: p.t.id, cliente_id: p.t.cliente_id, setor_id: p.t.setor_id, resumo: { item: p.nome, decisao: e.decisao, motivo: e.motivo ?? null } })
      return { tarefa_id: p.t.id, item: p.nome, situacao: devolve ? 'devolvida' : 'validada' }
    })
  },
})

/* ---------- Pedidos (06, 4.3) ---------- */

interface TipoPedido { titulo: string; atividade: string; setor: string; area: Area | null; dias: number; obrigatorios: string[] }
/** Os tipos do app (`tiposPedido` da tela): atividade do catálogo, setor, área que pode pedir e prazo. */
export const TIPOS_PEDIDO = {
  admissao: { titulo: 'Admissão', atividade: 'DP-001', setor: 'dp', area: 'folha', dias: 3, obrigatorios: ['nome', 'cargo', 'salario', 'inicio'] },
  ferias: { titulo: 'Férias', atividade: 'DP-024', setor: 'dp', area: 'folha', dias: 2, obrigatorios: ['empregado', 'inicio', 'dias'] },
  simulado_rescisao: { titulo: 'Simulado de rescisão', atividade: 'C2-02', setor: 'dp', area: 'folha', dias: 1, obrigatorios: ['empregado', 'data', 'tipo'] },
  rescisao: { titulo: 'Rescisão', atividade: 'DP-026', setor: 'dp', area: 'folha', dias: 2, obrigatorios: ['empregado', 'data', 'tipo'] },
  variaveis_folha: { titulo: 'Variáveis da folha', atividade: 'DP-009', setor: 'dp', area: 'folha', dias: 1, obrigatorios: ['competencia', 'detalhe'] },
  certidao: { titulo: 'Certidão', atividade: 'FIS-036', setor: 'fiscal', area: 'guias', dias: 1, obrigatorios: ['qual'] },
  documento_vigente: { titulo: 'Documento vigente', atividade: 'SOC-034', setor: 'societario', area: 'societario', dias: 1, obrigatorios: ['qual'] },
  nota_fiscal: { titulo: 'Nota fiscal', atividade: 'NFE-039', setor: 'notas', area: 'guias', dias: 1, obrigatorios: ['tomador', 'servico', 'valor'] },
  recalculo_guia: { titulo: 'Recálculo de guia vencida', atividade: 'FIS-201', setor: 'fiscal', area: 'guias', dias: 1, obrigatorios: ['guia', 'data'] },
  alteracao_empresa: { titulo: 'Alteração da empresa', atividade: 'SOC-002', setor: 'societario', area: 'societario', dias: 10, obrigatorios: ['oque', 'detalhe'] },
  declaracao_faturamento: { titulo: 'Declaração de faturamento', atividade: 'C2-14', setor: 'contabil', area: 'guias', dias: 2, obrigatorios: ['finalidade', 'periodo'] },
  duvida: { titulo: 'Dúvida', atividade: 'CON-001', setor: 'consultor', area: null, dias: 2, obrigatorios: ['pergunta'] },
  segunda_via: { titulo: '2ª via ou contestação', atividade: 'FIN-010', setor: 'financeiro_escritorio', area: 'financeiro', dias: 1, obrigatorios: ['fatura', 'oque'] },
  // Quem convida e quem revoga é a equipe (`conta_cliente.*`): aqui o sócio só pede.
  acesso_novo: { titulo: 'Acesso novo ao app', atividade: 'GES-041', setor: 'gestao_atendimento', area: null, dias: 1, obrigatorios: ['nome', 'email', 'papel'] },
  acesso_retirar: { titulo: 'Retirar acesso ao app', atividade: 'GES-041', setor: 'gestao_atendimento', area: null, dias: 1, obrigatorios: ['nome', 'motivo'] },
  outro: { titulo: 'Outro', atividade: 'GES-025', setor: 'gestao_atendimento', area: null, dias: 2, obrigatorios: ['detalhe'] },
} satisfies Record<string, TipoPedido>
export type ChavePedido = keyof typeof TIPOS_PEDIDO

const Pedido = z.object({
  tipo: z.enum(Object.keys(TIPOS_PEDIDO) as [ChavePedido, ...ChavePedido[]]),
  campos: z.record(z.string().regex(/^[a-z_]{1,30}$/), z.string().trim().max(1000)).refine((c) => Object.keys(c).length <= 20, 'No máximo 20 campos'),
  envios: z.array(EnvioEsquema).max(10).default([]),
})

function abrirPedido(tx: Transacao, c: ChamadaEscrita, e: z.output<typeof Pedido>, o: { cliente_id: string; conversa_id?: string | null; implicito?: boolean }) {
  const tp = TIPOS_PEDIDO[e.tipo] as TipoPedido
  if (c.cliente && tp.area && !temArea(c.cliente, tp.area)) throw erro('FORA_DO_APP_CLIENTE', 'Seu acesso não abre esse tipo de pedido.')
  if (c.cliente && pedidoDoSocio(e.tipo) && !ehSocio(c.cliente)) throw erro('FORA_DO_APP_CLIENTE', 'Quem pede acesso para outra pessoa, ou a retirada dele, é o sócio da empresa.')
  const falta = tp.obrigatorios.filter((k) => !e.campos[k])
  if (falta.length) throw erro('CAMPO_OBRIGATORIO', `Informe: ${falta.join(', ')}.`)
  const quando = agora()
  const id = novoIdPadrao('tk')
  // O título aparece em mais lugares que o pedido: o de acesso não diz de quem.
  const alvo = pedidoDoSocio(e.tipo) ? null : (e.campos.nome ?? e.campos.empregado ?? e.campos.qual ?? e.campos.tomador ?? e.campos.guia ?? e.campos.fatura ?? e.campos.oque)
  const t = {
    id, escritorio_id: bancoAtual().escritorioId ?? '', criado_em: quando, atualizado_em: quando, cliente_id: o.cliente_id, setor_id: tp.setor, atividade_id: tp.atividade,
    titulo: `${tp.titulo}${alvo ? ` · ${nomeSeguro(alvo, 80)}` : ''}`, descricao: Object.entries(e.campos).map(([k, v]) => `${k}: ${v}`).join('\n'), origem: 'pedido_cliente', origem_ref: null,
    quem_conclui: 'agente_prepara_pessoa_conclui', status: 'a_fazer', status_desde: quando, prazo_interno: diasUteis(tp.dias), prioridade: 'normal', checklist: [], conversa_id: o.conversa_id ?? null, risco: false,
    extras: { pedido: { tipo: e.tipo, campos: e.campos, por: c.cliente?.nome ?? null, login_id: c.cliente?.login_id ?? null, implicito: !!o.implicito } },
  } as Linha
  gravar(tx, 'tarefa', t)
  const ds = e.envios.map((x) => registrarEnvio(tx, c, { ...x, tarefa_id: id }))
  c.evento(tx, { texto: `abriu o pedido "${t.titulo}"`, ref: id, cliente_id: o.cliente_id, setor_id: tp.setor, resumo: { tipo: e.tipo, atividade: tp.atividade, documentos: ds.map((d) => d.id) }, interno: pedidoDoSocio(e.tipo) })
  return { pedido_id: id, titulo: t.titulo, previsao: t.prazo_interno, documentos: ds.map((d) => d.id) }
}

/** Dias úteis a partir de hoje no fuso de São Paulo (sem feriados: a régua do calendário é do Painel). */
export function diasUteis(n: number, de = new Date()): string {
  const d = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(de)}T12:00:00Z`)
  for (let faltam = n; faltam > 0; ) {
    d.setUTCDate(d.getUTCDate() + 1)
    if (d.getUTCDay() % 6) faltam--
  }
  return d.toISOString().slice(0, 10)
}

definirEscrita({
  nome: 'pedido.abrir',
  descricao: 'Abre um pedido do cliente ao escritório (admissão, férias, certidão, nota, dúvida...). Vira tarefa no setor certo, com previsão.',
  entrada: Pedido,
  so: 'cliente',
  areas: ['pedidos'],
  erros: ['CAMPO_OBRIGATORIO', 'FORA_DO_APP_CLIENTE', 'NAO_ENCONTRADO'],
  executar: (e, c) => bancoAtual().transacao((tx) => abrirPedido(tx, c, e, { cliente_id: c.cliente!.cliente_id! })),
})

definirEscrita({
  nome: 'pedido.confirmar_implicito',
  descricao: 'Confirma o pedido que o integrante percebeu na conversa ("contratei dois funcionários"). Nada abre sem essa confirmação, do cliente ou de alguém da equipe.',
  areas: ['pedidos'],
  entrada: Pedido.extend({ conversa_id: Id }),
  meta: { modulo: 'painel', setor: 'alvo', exposta_ao_cliente: true, exige_aprovacao: 'sempre' },
  exposta_mcp: false,
  erros: ['CAMPO_OBRIGATORIO', 'FORA_DO_APP_CLIENTE', 'NAO_ENCONTRADO', 'SO_PESSOA_DECIDE'],
  executar: (e, c) => {
    if (!c.cliente && c.ctx.ator.tipo !== 'pessoa') throw erro('SO_PESSOA_DECIDE', 'Confirmar o pedido é decisão de uma pessoa.')
    const cv = obter('conversa', e.conversa_id)
    if (!cv?.cliente_id || (c.cliente && cv.cliente_id !== c.cliente.cliente_id)) throw naoEncontrei('essa conversa')
    c.autorizar({ setor_id: TIPOS_PEDIDO[e.tipo].setor, cliente_id: cv.cliente_id })
    return bancoAtual().transacao((tx) => abrirPedido(tx, c, e, { cliente_id: cv.cliente_id, conversa_id: cv.id, implicito: true }))
  },
})

definirEscrita({
  nome: 'pedido.cancelar',
  descricao: 'Cancela um pedido que ninguém começou. Depois de iniciado, fale com o escritório.',
  areas: ['pedidos'],
  entrada: z.object({ pedido_id: Id, motivo: z.string().trim().min(3).max(280) }),
  erros: ['NAO_ENCONTRADO', 'TAREFA_FINAL', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const t = obter('tarefa', e.pedido_id)
    if (!t || t.origem !== 'pedido_cliente' || (c.cliente && (t.cliente_id !== c.cliente.cliente_id || !clienteVePedido(c.cliente, t)))) throw naoEncontrei('esse pedido')
    c.autorizar({ setor_id: t.setor_id, cliente_id: t.cliente_id })
    if (t.status === 'cancelada' || t.status === 'concluida') throw erro('TAREFA_FINAL', 'Esse pedido já foi encerrado.')
    if (t.status !== 'a_fazer') throw erro('REGRA_DE_NEGOCIO', 'O escritório já começou esse pedido. Fale com a equipe pela conversa.')
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'tarefa', { ...t, status: 'cancelada', status_desde: agora(), cancelada_motivo: e.motivo, atualizado_em: agora() })
      c.evento(tx, { texto: `cancelou o pedido "${t.titulo}": ${e.motivo}`, ref: t.id, cliente_id: t.cliente_id, setor_id: t.setor_id, resumo: { motivo: e.motivo }, interno: pedidoDoSocio(tipoDoPedido(t)) })
      return { pedido_id: t.id, status: 'cancelada' }
    })
  },
})

/** O serviço que ainda espera a resposta. Quem decide pela empresa é o sócio, como na tela; o financeiro só o vê. */
function avulsoProposto(c: ChamadaEscrita, id: string): Linha {
  const s = obter('servico_avulso', id)
  if (!s || s.cliente_id !== c.cliente!.cliente_id || !temArea(c.cliente!, 'financeiro')) throw naoEncontrei('esse serviço')
  if (!ehSocio(c.cliente!)) throw erro('FORA_DO_APP_CLIENTE', 'Quem autoriza ou recusa um serviço avulso é o sócio da empresa.')
  if (s.situacao !== 'proposto') throw erro('REGRA_DE_NEGOCIO', s.situacao === 'cancelado' ? 'Essa proposta já foi encerrada.' : 'Esse serviço já foi autorizado.')
  return s
}

definirEscrita({
  nome: 'servico_avulso.autorizar',
  descricao: 'O sócio autoriza o serviço avulso pelo valor proposto. O aceite fica com nome, hora e valor, e o pedido que esperava por ele começa, a não ser que o escritório ainda espere algum item do cliente.',
  entrada: z.object({ servico_avulso_id: Id, valor_centavos: z.number().int().positive().describe('O valor que apareceu na tela: se mudou, não autoriza.') }),
  meta: { modulo: 'financeiro' },
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'FORA_DO_APP_CLIENTE', 'REGRA_DE_NEGOCIO', 'VERSAO_DESATUALIZADA'],
  executar: (e, c) => {
    const s = avulsoProposto(c, e.servico_avulso_id)
    if (Math.round(Number(s.valor) * 100) !== e.valor_centavos) throw erro('VERSAO_DESATUALIZADA', 'O valor mudou desde que a tela abriu. Confira de novo.')
    const quando = agora()
    const recibo = protocolo(quando, [s.id, String(e.valor_centavos), c.quem])
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'servico_avulso', { ...s, situacao: 'aceito', aceite_ref: recibo, extras: { ...s.extras, aceite: { por: c.cliente!.nome, login_id: c.cliente!.login_id ?? null, em: quando } }, atualizado_em: quando })
      // Só o pedido do próprio cliente que ninguém começou, ou que esperava por ele: o resto quem move é o escritório.
      const t = s.tarefa_id ? obter('tarefa', s.tarefa_id) : undefined
      // Com item pendente, ele continua esperando: o aceite do valor não é a resposta do que falta.
      const comeca = !!t && t.cliente_id === s.cliente_id && t.origem === 'pedido_cliente' && !t.arquivado_em && ['a_fazer', 'aguardando_cliente'].includes(t.status) && !t.aguardando_detalhe?.itens?.length
      if (comeca) gravar(tx, 'tarefa', { ...t, status: 'em_andamento', status_desde: quando, aguardando_detalhe: null, atualizado_em: quando })
      c.evento(tx, { texto: `autorizou o serviço avulso "${s.descricao}"`, ref: s.id, cliente_id: s.cliente_id, setor_id: 'financeiro_escritorio', resumo: { valor_centavos: e.valor_centavos, protocolo: recibo } })
      return { servico_avulso_id: s.id, situacao: 'aceito', protocolo: recibo, pedido_iniciado: comeca }
    })
  },
})

definirEscrita({
  nome: 'servico_avulso.recusar',
  descricao: 'O sócio recusa o serviço avulso proposto. A proposta se encerra; para voltar atrás, o escritório propõe de novo.',
  entrada: z.object({ servico_avulso_id: Id, motivo: z.string().trim().min(3).max(280).optional() }),
  meta: { modulo: 'financeiro' },
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'FORA_DO_APP_CLIENTE', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const s = avulsoProposto(c, e.servico_avulso_id)
    const quando = agora()
    return bancoAtual().transacao((tx) => {
      gravar(tx, 'servico_avulso', { ...s, situacao: 'cancelado', motivo: e.motivo ?? 'Recusado pelo cliente', extras: { ...s.extras, recusa: { por: c.cliente!.nome, login_id: c.cliente!.login_id ?? null, em: quando } }, atualizado_em: quando })
      c.evento(tx, { texto: `recusou o serviço avulso "${s.descricao}"${e.motivo ? `: ${e.motivo}` : ''}`, ref: s.id, cliente_id: s.cliente_id, setor_id: 'financeiro_escritorio', resumo: { motivo: e.motivo ?? null } })
      return { servico_avulso_id: s.id, situacao: 'cancelado' }
    })
  },
})

/* ---------- Conversa ---------- */

/**
 * A conversa que o app abre tem o id tirado de a quem ela pertence: a mensagem seguinte cai na mesma, sem procurar na
 * tabela inteira. Se a equipe a levou para onde ela não serve mais, vale a próxima. `qual` diz a que serve no lugar dela.
 */
function conversaDoApp(dono: string[], qual: (x: Linha) => Linha | undefined, primeira = 1): { id: string; antes?: Linha } {
  for (let n = primeira; ; n++) {
    const id = `cv${resumo([...dono, n].join('\u0000'))}`
    const achada = obter('conversa', id)
    const antes = achada && qual(achada)
    if (!achada || antes) return { id: antes?.id ?? id, antes }
  }
}

/**
 * A conversa de agora: a transferida ficou só para leitura, e quem atende está na que a continua. É a mesma regra da entrada
 * única do CRM (`seguirTransferencia`), que levaria a mensagem para lá sem perguntar se esta pessoa a alcança.
 */
function aDeAgora(x: Linha | undefined): Linha | undefined {
  let c = x
  for (let n = 0; c && n < 20 && c.status === 'resolvida'; n++) {
    const proxima = conversaSeguinte(c.id)
    if (!proxima) return c
    c = proxima
  }
  return c
}

/**
 * A equipe do setor de antes precisa saber que o assunto já corre noutro, para os dois não responderem. É nota interna, que
 * não chega a cliente nenhum: diz um setor que esta pessoa não alcança. Uma por transferência. A porta do servidor monta a
 * mesma linha e só deixa passar a igual (`conferirCliente`): é a única nota que nasce da sessão do cliente.
 */
export function notaDaTransferencia(cv: Linha, de: Linha, para: Linha, nomeDoSetor: unknown, quando: unknown): Linha {
  const id = `m${resumo(['transferida', cv.id, para.id].join('\u0000'))}`
  const texto = `O cliente continuou por aqui um assunto que foi transferido para ${nomeDoSetor ?? para.setor_id}. A conversa transferida segue lá: combinem quem responde.`
  return { escritorio_id: cv.escritorio_id, criado_em: quando, atualizado_em: quando, id, conversa_id: cv.id, direcao: 'nota_interna', canal: 'sistema', autor_tipo: 'sistema', corpo: texto, origem_externa: false, extras: { transferida: { de: de.id, para: para.id }, item: { tipo: 'marco', id, texto } } } as Linha
}

function avisarTransferida(tx: Transacao, cv: Linha, de: Linha, para: Linha, quando: string) {
  const nota = notaDaTransferencia(cv, de, para, obter('setor', String(para.setor_id))?.nome_exibido, quando)
  if (!obter('mensagem', String(nota.id))) gravar(tx, 'mensagem', nota)
}

definirEscrita({
  // `conversa.responder` é a resposta do escritório (BE-E6): nome próprio, para as duas conviverem.
  nome: 'conversa.escrever_no_app',
  descricao: 'A pessoa do cliente escreve ao escritório pelo app. Com conversa_id, continua essa conversa, ou a que a continua, se ela foi transferida (a resposta diz em qual ficou); com pedido_id, a do pedido (a primeira mensagem a abre, no setor dele; se a do pedido é de WhatsApp ou e-mail, ou está com um setor que a pessoa não alcança, abre outra, ligada ao mesmo pedido); sem os dois, a da pessoa no app com o setor dito, ou com o Atendimento, que abre se ainda não há.',
  entrada: z.object({
    conversa_id: Id.optional(), pedido_id: Id.optional(), setor: z.enum(SETORES_DO_CLIENTE).optional().describe('Escreve a esse setor pelo app. É o caminho de quem está lendo uma conversa de WhatsApp ou de e-mail: mande o setor dela.'),
    corpo: Texto(4000), envios: z.array(EnvioEsquema).max(10).default([]),
  }).refine((e) => [e.conversa_id, e.pedido_id, e.setor].filter(Boolean).length <= 1, 'Diga só um: conversa_id, pedido_id ou setor.'),
  meta: { modulo: 'crm', setor: 'alvo' },
  so: 'cliente',
  erros: ['NAO_ENCONTRADO', 'FORA_DO_APP_CLIENTE', 'REGRA_DE_NEGOCIO'],
  executar: (e, c) => {
    const a = c.cliente!
    if (!temArea(a, 'chat')) throw erro('FORA_DO_APP_CLIENTE', 'Seu acesso não inclui a conversa.')
    const quando = agora()
    const base = { escritorio_id: bancoAtual().escritorioId ?? '', criado_em: quando, atualizado_em: quando }
    const pedido = e.pedido_id ? obter('tarefa', e.pedido_id) : undefined
    if (e.pedido_id && (!pedido || pedido.origem !== 'pedido_cliente' || pedido.cliente_id !== a.cliente_id || !clienteVePedido(a, pedido))) throw naoEncontrei('esse pedido')
    // A conversa é da empresa: os colegas a leriam.
    if (pedido && pedidoDoSocio(tipoDoPedido(pedido))) throw erro('REGRA_DE_NEGOCIO', 'Pedido sobre o acesso de outra pessoa não tem conversa, porque os colegas a veriam. O escritório responde no próprio pedido.')
    if (e.setor && !clienteVeSetor(a, e.setor)) throw erro('FORA_DO_APP_CLIENTE', 'Seu acesso não fala com esse setor.')
    const visivel = (x: Linha | undefined) => (x && x.cliente_id === a.cliente_id && clienteVeSetor(a, x.setor_id) ? x : undefined)
    // A conversa de WhatsApp ou e-mail (`canal_id`) só muda pelas ferramentas do CRM: a resposta sairia por lá, e não pelo app.
    const alcanca = (x: Linha | undefined) => (x?.canal_id ? undefined : visivel(x))
    if (e.conversa_id && visivel(obter('conversa', e.conversa_id))?.canal_id) throw erro('REGRA_DE_NEGOCIO', 'Essa conversa é de WhatsApp ou de e-mail. Responda por lá, ou escreva pelo app com o setor dela no lugar de conversa_id.')
    const achada = e.conversa_id ?? pedido?.conversa_id
    const pedida = alcanca(achada ? obter('conversa', achada) : undefined)
    if (e.conversa_id && !pedida) throw naoEncontrei('essa conversa')
    const continua = aDeAgora(pedida)
    const dele = alcanca(continua)
    const pessoa_id = a.login_id ? (obter('login_cliente', a.login_id)?.pessoa_id ?? null) : null
    // Transferida a um setor que esta pessoa não alcança: a mensagem fica com o setor de antes, em outra conversa, e a transferida não muda.
    const destino = e.setor ?? (e.conversa_id ? pedida?.setor_id : undefined) ?? 'gestao_atendimento'
    const noApp = dele ? undefined
      : pedido ? (pedido.conversa_id ? conversaDoApp(['pedido', pedido.id], (x) => alcanca(aDeAgora(x)), 2) : undefined)
      // A que a equipe transferiu ficou só para leitura no setor de antes: escrever a ele abre outra. E a que ela passou a outra pessoa é dela.
      : pessoa_id ? conversaDoApp(['app', a.cliente_id, pessoa_id, destino], (x) => (alcanca(x) && x.setor_id === destino && x.pessoa_id === pessoa_id && !x.arquivado_em && x.motivo_resolucao !== 'transferida' && aDeAgora(x)?.id === x.id ? x : undefined)) : undefined
    const antes = dele ?? noApp?.antes
    const setor_id = antes?.setor_id ?? pedido?.setor_id ?? destino
    c.autorizar({ setor_id, cliente_id: a.cliente_id })
    return bancoAtual().transacao((tx) => {
      const cv = antes ?? { ...base, id: noApp?.id ?? novoIdPadrao('cv'), cliente_id: a.cliente_id, pessoa_id, setor_id, tarefa_id: pedido?.id ?? null, etiquetas: [], extras: { pessoa_nome: a.nome } }
      const id = novoIdPadrao('m')
      // Só a mensagem, e a conversa quando nasce: status, prévia, hora, não lidas e aviso a quem atende são da entrada única do CRM (`chegouPeloApp`), que o executor chama.
      if (!antes) gravar(tx, 'conversa', { ...cv, status: 'nova', canal_resposta_atual: 'chat_app', ultima_mensagem_em: quando })
      if (pedida && continua && !dele && continua.id !== pedida.id) avisarTransferida(tx, cv, pedida, continua, quando)
      const ds = e.envios.map((x) => registrarEnvio(tx, c, { ...x, mensagem_id: id }))
      // O item que a tela da equipe desenha (`extras.item`) quem monta é o servidor (`itemDoCliente`), com o nome do cadastro: daqui vão só os anexos.
      gravar(tx, 'mensagem', { ...base, id, conversa_id: cv.id, direcao: 'entrada', canal: 'chat_app', autor_tipo: 'pessoa', autor_id: pessoa_id, corpo: e.corpo, origem_externa: true, enviada_em: quando, extras: { autor_nome: a.nome, ...(ds.length ? { anexos: ds.map((d) => ({ documento_id: d.id, nome: d.nome_arquivo })), item: { tipo: 'mensagem', de: 'cliente', anexos: ds.map((d) => ({ nome: d.nome_arquivo, tipo: String(d.nome_arquivo).split('.').pop() })) } } : {}) } })
      // O vínculo que o escritório já tem com o pedido não muda por aqui: a nova fica ligada pelo lado dela (`conversa.tarefa_id`).
      if (pedido && !pedido.conversa_id) gravar(tx, 'tarefa', { ...pedido, conversa_id: cv.id, atualizado_em: quando })
      // O mesmo evento do repositório de mensagens. A triagem só olha conversa de canal: a do app já nasce com setor, cliente e pessoa.
      c.evento(tx, { nome: 'mensagem.criar', texto: 'escreveu pelo app', ref: id, cliente_id: a.cliente_id, setor_id: cv.setor_id, resumo: { conversa_id: cv.id, documentos: ds.map((d) => d.id) }, interno: true })
      return { conversa_id: cv.id, mensagem_id: id, documentos: ds.map((d) => d.id) }
    })
  },
})

