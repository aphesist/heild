import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { comEscritorio, ErroPermissao, ErroRegra, nomeDoAtor, type ContextoExec, type Tx } from '@heild/processos'
import { HORARIO_PADRAO, horarioDe, HorarioAtendimento, mensagemForaDoHorario, semVariaveis, SETORES_DE_DESTINO, temTexto, textoDoHorario } from '@heild/integrantes'
import { CONECTORES } from '../adaptadores/contrato.ts'
import { adaptadorDe, CLAUSULA_RISCO, conferirSaude, conforme, contextoDoCanal, ehEmail, encerrarSessao, enderecoEmUso, hashDaClausula, lerCanal, mudarSituacao, NUMERO_EM_USO, situacaoDoAceite, triagemDo, type Canal } from '../canal.ts'
import { fluxoDoCanal } from '../atendimento.ts'
import { ErroConector } from '../externo.ts'
import { ehNaoAchou, ve } from '../alcance.ts'
import { contatoDaIdentidade } from '../conversa.ts'
import { ferramentaCrm, Id, requisicaoAtual, type DepsCrm, type FerramentaCrm } from '../nucleo.ts'
import { chaveDoFornecedor, ehTelefone, problemaDoTexto } from '../texto.ts'

const Setor = z.enum(SETORES_DE_DESTINO)
const EMAILS = ['gmail', 'graph', 'email_local']

/** Falha do fornecedor vira erro de regra: a pessoa lê o que fazer, sem pilha nem corpo da resposta. */
export async function paraPessoa<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ErroConector) throw new ErroRegra(e.codigo, e.message)
    throw e
  }
}

export function normalizarEndereco(conector: string, bruto: string): string {
  if (EMAILS.includes(conector)) {
    const v = z.email().safeParse(bruto.trim().toLowerCase())
    if (!v.success) throw new ErroRegra('ENDERECO_INVALIDO', 'Informe um e-mail válido.', 'endereco')
    return v.data
  }
  if (!ehTelefone(bruto)) throw new ErroRegra('ENDERECO_INVALIDO', 'Informe o número com DDD.', 'endereco')
  const n = bruto.replace(/\D/g, '')
  return n.length <= 11 ? `55${n}` : n
}

const Atendimento = z.object({
  nome: z.string().trim().min(2).max(80).optional(),
  modo: z.enum(['setor', 'compartilhado']).optional(),
  setores_atendidos: z.array(Setor).min(1).max(5).optional(),
  setor_entrada_id: Setor.optional(),
  triagem: z.enum(['integrante', 'menu', 'manual']).nullable().optional(),
  quem_passa_pelo_menu: z.enum(['todos', 'desconhecidos', 'por_contexto']).optional(),
  principal: z.boolean().optional(),
})

/** Confere a combinação antes do banco, com a frase de quem configura. */
async function conferirAtendimento(tx: Tx, c: { modo: string; setores_atendidos: string[]; setor_entrada_id: string }) {
  if (new Set(c.setores_atendidos).size !== c.setores_atendidos.length) throw new ErroRegra('SETOR_REPETIDO', 'Há setor repetido na lista.', 'setores_atendidos')
  if (c.modo === 'setor' && c.setores_atendidos.length !== 1) throw new ErroRegra('MODO_INVALIDO', 'Número de setor atende um setor só. Para vários, use o modo compartilhado.', 'setores_atendidos')
  if (c.modo === 'compartilhado' && !c.setores_atendidos.includes(c.setor_entrada_id)) throw new ErroRegra('ENTRADA_NAO_ATENDIDA', 'O setor de entrada precisa estar entre os atendidos.', 'setor_entrada_id')
  const existem = await tx`select id from setor where id = any(${[...c.setores_atendidos, c.setor_entrada_id]}) and arquivado_em is null`
  if (existem.length !== new Set([...c.setores_atendidos, c.setor_entrada_id]).size) throw new ErroRegra('SETOR_INEXISTENTE', 'O escritório não tem um dos setores escolhidos.', 'setores_atendidos')
}

const publico = (c: Canal) => ({
  id: c.id, nome: c.nome, conector: c.conector, endereco: c.endereco, modo: c.modo, setores_atendidos: c.setores_atendidos, setor_entrada_id: c.setor_entrada_id, triagem: c.triagem, quem_passa_pelo_menu: c.quem_passa_pelo_menu, fluxo_id: c.fluxo_id, principal: c.principal,
  situacao: c.situacao, situacao_desde: c.situacao_desde, situacao_motivo: c.situacao_motivo, restrito_ate: c.restrito_ate, restrito_codigo: c.restrito_codigo, aquecimento_ate: c.aquecimento_ate,
})
const MensagemFora = z.string().trim().min(3).max(600).refine(temTexto, 'A mensagem não pode ficar em branco.').superRefine((t, x) => {
  const estranha = [...t.matchAll(/\{([^{}]*)\}/g)].find(([, v]) => !/^(nome|hor[aá]rio|escrit[oó]rio)$/i.test(v!))
  if (estranha) x.addIssue({ code: 'custom', message: `A variável ${estranha[0]} não existe. Use {nome}, {horario} ou {escritorio}.` })
  // Quem escreve pode não ter nome: o texto tem de dizer algo sem ele.
  else if (!temTexto(semVariaveis(t))) x.addIssue({ code: 'custom', message: 'Escreva algo além das variáveis: quem não tem nome no cadastro receberia uma mensagem vazia.' })
  else if (problemaDoTexto(semVariaveis(t))) x.addIssue({ code: 'custom', message: problemaDoTexto(semVariaveis(t))!.mensagem })
})
const administrador = (nivel: 'ler' | 'executar') => ({ nivel, setor: 'geral', papel_minimo: 'administrador' as const })
const alvoDoCanal = async (tx: Tx, id: string) => ({ alvo: {}, s: await lerCanal(tx, id, true) })

/** Só uma pessoa liga, desliga ou aceita: nada disto entra em recorte de integrante (WHATSAPP.md, 4.1). */
const soPessoa = (nome: string) => (ctx: ContextoExec) => {
  if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao(nome, 'Só o Administrador do escritório faz isto.')
}

export function ferramentasDeCanal(d: DepsCrm): FerramentaCrm[] {
  return [
    ferramentaCrm(d, {
      nome: 'canal.listar',
      descricao: 'Números de WhatsApp e caixas de e-mail do escritório: modo, setores atendidos, triagem em vigor e situação.',
      meta: { nivel: 'ler', setor: 'geral' },
      mcp: true,
      entrada: z.object({}),
      executar: async ({ tx }) => {
        const l = (await tx`select * from canal where arquivado_em is null order by principal desc, criado_em limit 100`) as unknown as Canal[]
        const linhas = []
        for (const c of l) linhas.push({ ...publico(c), triagem_em_vigor: ehEmail(c) ? null : await triagemDo(tx, c) })
        return { linhas }
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.criar',
      descricao: 'Cadastra um número de WhatsApp ou uma caixa de e-mail, ainda desligado.',
      meta: administrador('executar'),
      entrada: Atendimento.extend({ nome: z.string().trim().min(2).max(80), conector: z.enum(CONECTORES), endereco: z.string().min(5).max(200), phone_number_id: z.string().regex(/^\d{5,30}$/).optional() }),
      conferir: soPessoa('canal.criar'),
      executar: async ({ tx, ctx, e, evento }) => {
        if (!d.adaptadores.has(e.conector)) throw new ErroRegra('CONECTOR_INDISPONIVEL', 'Este tipo de canal não está disponível aqui.', 'conector')
        const endereco = normalizarEndereco(e.conector, e.endereco)
        if (e.conector === 'whatsapp_cloud' && !e.phone_number_id) throw new ErroRegra('FALTA_CAMPO', 'Informe o identificador do número na Meta (phone_number_id).', 'phone_number_id')
        const setores = e.setores_atendidos ?? [...SETORES_DE_DESTINO]
        const modo = e.modo ?? (setores.length === 1 ? 'setor' : 'compartilhado')
        const entrada = e.setor_entrada_id ?? (modo === 'setor' || setores.includes('gestao_atendimento') ? 'gestao_atendimento' : setores[0]!)
        await conferirAtendimento(tx, { modo, setores_atendidos: setores, setor_entrada_id: entrada })
        const [ja] = await tx`select nome from canal where endereco = ${endereco} and arquivado_em is null`
        if (ja) throw new ErroRegra('ENDERECO_JA_CADASTRADO', `${endereco} já está cadastrado (${ja.nome}).`, 'endereco')
        // O nome da sessão no gateway é nosso e não se adivinha; o cliente nunca o escolhe.
        const ref = e.conector === 'whatsapp_web' ? `h_${randomBytes(12).toString('hex')}` : e.conector === 'whatsapp_cloud' ? e.phone_number_id! : endereco
        const familia = EMAILS.includes(e.conector)
        const [primeiro] = await tx`select 1 from canal where arquivado_em is null and principal and (conector in ('gmail', 'graph', 'email_local')) = ${familia}`
        if (e.principal && primeiro) await tx`update canal set principal = false where principal and arquivado_em is null and (conector in ('gmail', 'graph', 'email_local')) = ${familia}`
        const [c] = await tx`
          insert into canal (escritorio_id, nome, conector, endereco, modo, setores_atendidos, setor_entrada_id, triagem, quem_passa_pelo_menu, principal, ref_externa)
          values (${ctx.escritorio_id}, ${e.nome}, ${e.conector}, ${endereco}, ${modo}, ${setores}, ${entrada}, ${e.triagem ?? null}, ${e.quem_passa_pelo_menu ?? 'por_contexto'}, ${e.principal ?? !primeiro}, ${ref}) returning *`
        await evento({ nome: 'canal.criar', texto: `Canal ${e.nome} cadastrado (${e.conector})`, resultado_ref: String(c!.id), argumentos_resumo: { conector: e.conector, modo, setores } })
        return publico(c as unknown as Canal)
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.configurar',
      descricao: 'Muda o modo do número (próprio do setor ou compartilhado), os setores atendidos, o setor de entrada, a triagem, quem passa pelo menu e o horário de atendimento.',
      meta: administrador('executar'),
      entrada: Atendimento.extend({ canal_id: Id, horario_ligado: z.boolean().optional() }),
      carregar: (tx, e) => alvoDoCanal(tx, e.canal_id),
      conferir: soPessoa('canal.configurar'),
      executar: async ({ tx, e, s, evento }) => {
        const { canal_id, horario_ligado, ...m } = e
        const novo = { ...s, ...Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) } as Canal
        await conferirAtendimento(tx, novo)
        if (m.principal && !s.principal) await tx`update canal set principal = false where principal and arquivado_em is null and (conector in ('gmail', 'graph', 'email_local')) = ${ehEmail(s)}`
        const [c] = await tx`
          update canal set nome = ${novo.nome}, modo = ${novo.modo}, setores_atendidos = ${novo.setores_atendidos}, setor_entrada_id = ${novo.setor_entrada_id}, triagem = ${novo.triagem}, quem_passa_pelo_menu = ${novo.quem_passa_pelo_menu}, principal = ${novo.principal}
          where id = ${canal_id} returning *`
        // O fluxo publicado que roteia a setor que o número deixou de atender não pode continuar no ar.
        const retirados = s.setores_atendidos.filter((x) => !novo.setores_atendidos.includes(x))
        if (retirados.length && s.fluxo_id) {
          const [v] = await tx`select definicao from fluxo_versao where fluxo_id = ${s.fluxo_id} and estado = 'publicado'`
          const usados = Object.values((v?.definicao as { blocos: Record<string, { setor?: string }> } | undefined)?.blocos ?? {}).map((b) => b.setor)
          const preso = retirados.find((x) => usados.includes(x))
          if (preso) throw new ErroRegra('SETOR_NO_FLUXO', `O fluxo publicado manda clientes ao setor ${preso}. Publique um fluxo sem ele antes de tirá-lo do número.`, 'setores_atendidos')
        }
        if (horario_ligado !== undefined) await gravarHorario(tx, { ligado: horario_ligado })
        await evento({ nome: 'canal.configurar', texto: `Canal ${novo.nome} configurado`, resultado_ref: canal_id, argumentos_resumo: { ...m, horario_ligado } })
        return publico(c as unknown as Canal)
      },
    }),
    ferramentaCrm(d, {
      nome: 'atendimento.configurar_horario',
      descricao: 'Liga ou desliga o horário de atendimento do escritório (desligado por padrão). Ligado, fora dele o cliente recebe a resposta automática: o texto próprio do escritório, que aceita {nome}, {horario} e {escritorio}, ou o padrão.',
      meta: administrador('executar'),
      entrada: z.object({ ligado: z.boolean(), dias: HorarioAtendimento.shape.dias.optional(), inicio: HorarioAtendimento.shape.inicio.optional(), fim: HorarioAtendimento.shape.fim.optional(), mensagem: MensagemFora.nullable().optional() }),
      conferir: soPessoa('atendimento.configurar_horario'),
      executar: async ({ tx, e, evento }) => {
        const h = await gravarHorario(tx, e)
        const [g] = await tx`select configuracao from escritorio where id = escritorio_atual()`
        await evento({ nome: 'atendimento.configurar_horario', texto: h ? `Horário de atendimento ligado: ${textoDoHorario(h)}` : 'Horário de atendimento desligado', argumentos_resumo: e })
        return { ligado: h !== null, horario: h, texto: h ? textoDoHorario(h) : null, mensagem: mensagemForaDoHorario(g!.configuracao) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.saude',
      descricao: 'Situação de cada número e caixa: sessão, restrição, aquecimento, aceite do risco, fila de saída e falhas recentes.',
      meta: { nivel: 'ler', setor: 'geral' },
      mcp: true,
      entrada: z.object({ canal_id: Id.optional() }),
      executar: async ({ tx, e }) => {
        const l = (await tx`select * from canal where arquivado_em is null ${e.canal_id ? tx`and id = ${e.canal_id}` : tx``} order by principal desc, criado_em limit 100`) as unknown as Canal[]
        if (e.canal_id && !l.length) throw new ErroRegra('NAO_ENCONTRADO', 'Número ou caixa não encontrado.', 'canal_id')
        const ids = l.map((c) => c.id)
        const fila = await tx`select canal_id, count(*) filter (where estado = 'na_fila')::int as na_fila, count(*) filter (where estado = 'em_duvida')::int as em_duvida, min(criado_em) filter (where estado = 'na_fila') as mais_antiga from entrega_mensagem where canal_id = any(${ids}) and estado in ('na_fila', 'em_duvida') group by canal_id`
        const falhas = await tx`select canal_id, count(*)::int as n from entrega_mensagem where canal_id = any(${ids}) and estado = 'falhou' and criado_em > now() - interval '24 hours' group by canal_id`
        const entrada = await tx`select canal_id, count(*)::int as n from webhook_recebido where canal_id = any(${ids}) and situacao = 'pendente' and processar_em < now() - interval '1 minute' group by canal_id`
        const aceite = await situacaoDoAceite(tx, d.agora())
        return {
          aceite_risco: aceite,
          linhas: l.map((c) => {
            const f = fila.find((x) => x.canal_id === c.id)
            return { ...publico(c), precisa_aceite: c.conector === 'whatsapp_web' && (aceite.situacao === 'sem_aceite' || aceite.situacao === 'vencido'), na_fila: f?.na_fila ?? 0, em_duvida: f?.em_duvida ?? 0, mais_antiga_na_fila: f?.mais_antiga ?? null, falhas_24h: falhas.find((x) => x.canal_id === c.id)?.n ?? 0, entradas_atrasadas: entrada.find((x) => x.canal_id === c.id)?.n ?? 0 }
          }),
        }
      },
    }),
    ferramentaCrm(d, {
      nome: 'whatsapp_web.clausula_risco',
      descricao: 'O texto do aceite de risco da integração não oficial do WhatsApp e a situação do aceite do escritório.',
      meta: administrador('ler'),
      entrada: z.object({}),
      executar: async ({ tx }) => ({ versao: CLAUSULA_RISCO.versao, texto: CLAUSULA_RISCO.texto, hash: hashDaClausula(), ...(await situacaoDoAceite(tx, d.agora())) }),
    }),
    ferramentaCrm(d, {
      nome: 'whatsapp_web.aceitar_risco',
      descricao: 'Registra o aceite do risco da integração não oficial, com a versão e o hash do texto que a pessoa leu. Só o Administrador; não se desfaz.',
      meta: { ...administrador('executar'), irreversivel: true },
      entrada: z.object({ versao: z.number().int(), hash: z.string().regex(/^[0-9a-f]{64}$/), li_e_aceito: z.literal(true) }),
      conferir: soPessoa('whatsapp_web.aceitar_risco'),
      executar: async ({ tx, ctx, e, evento }) => {
        if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('whatsapp_web.aceitar_risco', 'Só o Administrador aceita.')
        // O que se aceita é o que foi lido: hash de outro texto não vale.
        if (e.versao !== CLAUSULA_RISCO.versao || e.hash !== hashDaClausula()) throw new ErroRegra('CLAUSULA_MUDOU', 'O texto mudou desde que a página foi aberta. Leia a versão atual e aceite de novo.', 'hash')
        const r = requisicaoAtual()
        const p = ctx.ator.perfil
        const evento_id = await evento({ nome: 'whatsapp_web.risco_aceito', texto: `${nomeDoAtor(ctx.ator)} aceitou o risco da integração não oficial do WhatsApp (versão ${e.versao})`, argumentos_resumo: { versao: e.versao, hash: e.hash, usuario_id: p.usuario_id, ip: r?.ip ?? null, agente_navegador: r?.agente?.slice(0, 300) ?? null } })
        const [a] = await tx`insert into aceite_risco_whatsapp (escritorio_id, clausula_versao, clausula_hash, usuario_id, usuario_nome, ip, agente_navegador, evento_id) values (${ctx.escritorio_id}, ${e.versao}, ${e.hash}, ${p.usuario_id}, ${p.nome}, ${r?.ip ?? null}, ${r?.agente?.slice(0, 300) ?? null}, ${evento_id}) returning id, aceito_em`
        return { aceite_id: a!.id, aceito_em: a!.aceito_em, versao: e.versao }
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.conectar',
      descricao: 'Liga o canal. No WhatsApp não oficial, abre a sessão para ler o QR (exige o aceite do risco); nos outros, prova que a credencial é desse número ou caixa.',
      meta: administrador('executar'),
      entrada: z.object({ canal_id: Id }),
      carregar: (tx, e) => alvoDoCanal(tx, e.canal_id),
      conferir: soPessoa('canal.conectar'),
      fora: async (_e, ctx, s) => {
        await comEscritorio(d.sql, ctx.escritorio_id, async (tx) => {
          if (s.conector === 'whatsapp_web') {
            const a = await situacaoDoAceite(tx, d.agora())
            if (a.situacao === 'sem_aceite' || a.situacao === 'vencido') throw new ErroRegra('SEM_ACEITE', 'Antes de ligar o número, o Administrador precisa ler e aceitar o risco da integração não oficial.', null as never, 'Abra CRM › Números e aceite o texto.')
          }
          if (await enderecoEmUso(tx, s)) throw new ErroRegra('CANAL_EM_USO', NUMERO_EM_USO)
          // Reserva a referência antes de ir lá fora: o webhook já acha o canal, e o mesmo número em outro escritório é recusado.
          try {
            await tx.savepoint((sp) => sp`update canal set situacao = 'conectando', situacao_desde = now(), situacao_motivo = null where id = ${s.id} and situacao not in ('conectado', 'aguardando_qr')`)
          } catch (e) {
            if ((e as { code?: string }).code === '23505') throw new ErroRegra('CANAL_EM_USO', NUMERO_EM_USO)
            throw e
          }
        })
        try {
          if (s.sessao_a_encerrar) {
            // O worker pode estar encerrando agora: quem marcar a visita primeiro encerra.
            const [minha] = await comEscritorio(d.sql, ctx.escritorio_id, (tx) => tx`update canal set proxima_leitura_em = now() + interval '60 seconds' where id = ${s.id} and (proxima_leitura_em is null or proxima_leitura_em <= now()) returning id`)
            if (!minha) throw new ErroRegra('SESSAO_ENCERRANDO', 'A sessão anterior ainda está sendo encerrada. Tente de novo em um minuto.')
            await paraPessoa(() => encerrarSessao(d, s))
          }
          const r = await paraPessoa(() => adaptadorDe(d, s).conectar(contextoDoCanal(d, s)))
          if (s.conector === 'whatsapp_cloud' && chaveDoFornecedor(r.endereco ?? '') !== chaveDoFornecedor(s.endereco)) throw new ErroRegra('NUMERO_DIFERENTE', `Na Meta, este identificador é do número +${r.endereco ?? '?'}, e não do cadastrado. Confira o phone_number_id.`, 'phone_number_id')
          return r
        } catch (e) {
          await comEscritorio(d.sql, ctx.escritorio_id, (tx) => tx`update canal set situacao = ${s.situacao}, situacao_motivo = ${(e as Error).message.slice(0, 200)} where id = ${s.id} and situacao = 'conectando'`)
          throw e
        }
      },
      executar: async ({ tx, e, r, evento }) => {
        const c = await lerCanal(tx, e.canal_id, true)
        await evento({ nome: 'canal.ligar', texto: `Pediu para ligar ${c.nome}`, resultado_ref: c.id, argumentos_resumo: { conector: c.conector } })
        const s = conforme(c, { situacao: r.situacao, motivo: null as string | null, numero: r.endereco })
        await mudarSituacao(d, tx, c, s.situacao, s.motivo)
        if (c.modo === 'compartilhado' && !ehEmail(c) && (await triagemDo(tx, c)) === 'menu') await fluxoDoCanal(d, tx, c)
        return publico(await lerCanal(tx, e.canal_id))
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.qr',
      descricao: 'O QR do momento para ler com o celular do escritório. Vale poucos segundos; a tela pede de novo.',
      meta: administrador('ler'),
      entrada: z.object({ canal_id: Id }),
      carregar: async (tx, e) => ({ alvo: {}, s: await lerCanal(tx, e.canal_id) }),
      conferir: soPessoa('canal.qr'),
      fora: async (_e, _ctx, s) => {
        const a = adaptadorDe(d, s)
        if (!a.qr) throw new ErroRegra('SEM_QR', 'Este canal não usa QR.')
        if (s.situacao !== 'conectando' && s.situacao !== 'aguardando_qr') return null
        return paraPessoa(() => a.qr!(contextoDoCanal(d, s)))
      },
      executar: async ({ s, r }) => ({ situacao: s.situacao, qr: r }),
    }),
    ferramentaCrm(d, {
      nome: 'canal.desconectar',
      descricao: 'Desliga o canal: encerra a sessão no WhatsApp e apaga as chaves dela no gateway. O histórico das conversas fica.',
      meta: { ...administrador('executar'), irreversivel: true },
      entrada: z.object({ canal_id: Id }),
      carregar: (tx, e) => alvoDoCanal(tx, e.canal_id),
      conferir: soPessoa('canal.desconectar'),
      fora: (_e, _ctx, s) => paraPessoa(async () => void (await adaptadorDe(d, s).desconectar?.(contextoDoCanal(d, s)))),
      executar: async ({ tx, e, evento }) => {
        const c = await lerCanal(tx, e.canal_id, true)
        await tx`update canal set cursor_externo = null, proxima_leitura_em = null, conectado_em = null, sessao_a_encerrar = false where id = ${c.id}`
        await mudarSituacao(d, tx, c, 'desligado', 'Desligado pelo Administrador.')
        await evento({ nome: 'canal.desconectar', texto: `${c.nome} desligado`, resultado_ref: c.id })
        return publico(await lerCanal(tx, e.canal_id))
      },
    }),
    ferramentaCrm(d, {
      nome: 'canal.pausar',
      descricao: 'Pausa ou retoma os envios de um canal sem apagar a sessão. As mensagens esperam na fila.',
      meta: administrador('executar'),
      entrada: z.object({ canal_id: Id, pausado: z.boolean() }),
      carregar: (tx, e) => alvoDoCanal(tx, e.canal_id),
      conferir: soPessoa('canal.pausar'),
      executar: async ({ tx, e, s, evento }) => {
        if (['nao_conectado', 'desligado'].includes(s.situacao)) throw new ErroRegra('CANAL_DESLIGADO', 'O canal não está ligado.')
        if (!e.pausado && s.situacao !== 'pausado') return publico(s)
        if (!e.pausado && s.conector === 'whatsapp_web') {
          const a = await situacaoDoAceite(tx, d.agora())
          if (a.situacao === 'sem_aceite' || a.situacao === 'vencido') throw new ErroRegra('SEM_ACEITE', 'Falta o aceite do risco da integração não oficial.')
        }
        // Volta como "conectando": quem diz que está conectado é o fornecedor, na próxima leitura.
        await mudarSituacao(d, tx, s, e.pausado ? 'pausado' : 'conectando', e.pausado ? 'Pausado pelo Administrador.' : null)
        if (!e.pausado) await tx`update canal set proxima_leitura_em = null where id = ${s.id}`
        await evento({ nome: e.pausado ? 'canal.pausar' : 'canal.retomar', texto: `${s.nome} ${e.pausado ? 'pausado' : 'retomado'}`, resultado_ref: s.id })
        return publico(await lerCanal(tx, e.canal_id))
      },
    }),
    ferramentaCrm(d, {
      nome: 'whatsapp_web.sessao_saude',
      descricao: 'Confere agora a sessão de um número no gateway e devolve a situação atualizada.',
      meta: { nivel: 'ler', setor: 'geral' },
      entrada: z.object({ canal_id: Id }),
      carregar: async (tx, e) => ({ alvo: {}, s: await lerCanal(tx, e.canal_id) }),
      fora: async (_e, ctx, s) => {
        if (s.conector !== 'whatsapp_web') throw new ErroRegra('CANAL_ERRADO', 'Este canal não usa a integração não oficial.', 'canal_id')
        await conferirSaude(d, ctx.escritorio_id, s.id)
      },
      executar: async ({ tx, e }) => publico(await lerCanal(tx, e.canal_id)),
    }),
    ferramentaCrm(d, {
      nome: 'whatsapp_cloud.janela',
      descricao: 'Se a janela de 24 h da API oficial está aberta para um contato e até quando.',
      meta: { nivel: 'ler', setor: 'geral' },
      entrada: z.object({ canal_id: Id, identidade_id: Id }),
      executar: async ({ tx, ctx, e }) => {
        const c = await lerCanal(tx, e.canal_id)
        if (c.conector !== 'whatsapp_cloud') return { aberta: true, ate: null }
        // De contato que quem pede não vê, a resposta é a de quem nunca escreveu.
        const contato = await contatoDaIdentidade(tx, e.identidade_id).catch((x) => { if (ehNaoAchou(x)) return null; throw x })
        const visto = contato !== null && ve(ctx, { cliente_id: contato.cliente_id })
        const [k] = visto ? await tx`select max(ultima_entrada_em) as em from contato_canal where canal_id = ${c.id} and identidade_id = ${e.identidade_id}` : []
        const ate = k?.em ? new Date(new Date(k.em).getTime() + 24 * 3_600_000) : null
        return { aberta: ate !== null && ate > d.agora(), ate }
      },
    }),
  ]
}

async function gravarHorario(tx: Tx, h: { ligado: boolean; dias?: number[]; inicio?: string; fim?: string; mensagem?: string | null }) {
  const [e] = await tx`select configuracao from escritorio where id = escritorio_atual() for update`
  const antes = ((e?.configuracao as { horario_atendimento?: Record<string, unknown> } | null)?.horario_atendimento ?? {}) as Partial<z.infer<typeof HorarioAtendimento>>
  const horas = HorarioAtendimento.safeParse({ dias: h.dias ?? antes.dias ?? HORARIO_PADRAO.dias, inicio: h.inicio ?? antes.inicio ?? HORARIO_PADRAO.inicio, fim: h.fim ?? antes.fim ?? HORARIO_PADRAO.fim })
  if (!horas.success) throw new ErroRegra('HORARIO_INVALIDO', horas.error.issues[0]!.message, 'inicio')
  // Sem `mensagem` no pedido, o texto guardado fica; nulo volta ao padrão. Desligar não apaga nada.
  const mensagem = h.mensagem === undefined ? mensagemForaDoHorario(e?.configuracao) : h.mensagem
  const novo = { ligado: h.ligado, ...horas.data, ...(mensagem ? { mensagem } : {}) }
  await tx`update escritorio set configuracao = coalesce(configuracao, '{}'::jsonb) || ${tx.json({ horario_atendimento: novo } as never)} where id = escritorio_atual()`
  return horarioDe({ horario_atendimento: novo })
}
