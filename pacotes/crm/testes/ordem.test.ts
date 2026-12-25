import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContextoExec } from '@heild/processos'
import { arquivo, contatoDoCliente, chamar, comoIntegrante, guiaLiberada, ligarNumero, montar, novoContato, novoNumero, pessoa, semear, sqlAdmin, type Montagem, type Semente } from './ambiente.ts'

/**
 * A regra do pacote: autorização (quem pede vê a coisa), dono, estado, nesta ordem. O que a conta não vê responde
 * igual ao que não existe, sem nome, texto nem setor.
 *
 * O teste percorre o catálogo: em cada ferramenta, troca cada id do pedido pelo de algo que existe e a conta não vê, em
 * todos os estados que mudam a resposta, e compara com o mesmo pedido feito com um id que não existe. Ferramenta nova
 * com id que não estiver em `PEDIDOS` derruba o teste.
 */
const sql = sqlAdmin()
let m: Montagem
let s: Semente
let canal: { id: string }
let oficial: string
beforeAll(async () => {
  m = await montar({ workers: true, saida_parada: true })
  s = await semear(sql)
  canal = await ligarNumero(m, sql, s.esc, { triagem: 'manual' })
  oficial = await novo('canal', { nome: 'Oficial', conector: 'whatsapp_cloud', endereco: novoNumero(), ref_externa: randomUUID(), setores_atendidos: ['gestao_atendimento'], triagem: 'manual' })
  await sql`insert into cliente (escritorio_id, id, tipo, codigo, documento, nome, estado_ciclo, estado_ciclo_desde, regime) values (${s.esc}, 'c-2', 'pj', '002', '11222333000181', ${SEGREDO.nome}, 'ativo', '2024-01-01', 'presumido')`
  // Todos com a mesma carteira, sem o c-2. A gestora do Fiscal gere só o Fiscal.
  await sql`update escritorio set carteira_ligada = true where id = ${s.esc}`
  await sql`insert into usuario (escritorio_id, id, pessoa_id, nome, papel, email_login, situacao) values (${s.esc}, 'u-gere', 'p-gere', 'Gestora do Fiscal', 'gestor', 'u-gere@teste.invalid', 'ativo')`
  await sql`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${s.esc}, 'u-gere', 'fiscal', 'gestao', '2026-01-01')`
  for (const u of ['u-ana', 'u-gestora', 'u-fiscal', 'u-gere']) await sql`insert into carteira_cliente (escritorio_id, usuario_id, cliente_id) values (${s.esc}, ${u}, 'c-1')`
})
afterAll(async () => { await m.fechar(); await sql.end() })

const novo = async (tabela: string, linha: object) => String((await sql`insert into ${sql(tabela)} ${sql({ escritorio_id: s.esc, ...linha } as never)} returning id`)[0]!.id)

/** O que não pode aparecer em resposta nenhuma a quem não vê. */
const SEGREDO = { nome: 'Mercado Reservado Ltda', contato: 'Contato Reservado', arquivo: 'folha-reservada.pdf', texto: 'Texto reservado', assunto: 'Assunto reservado' }

/** Os estados que as ferramentas conferem: cada um tem a sua recusa, e nenhuma pode chegar a quem não vê. */
const ESTADOS: Record<string, { conversa?: object; mensagem?: object; documento?: object }> = {
  aberta: {},
  transferida: { conversa: { status: 'resolvida', motivo_resolucao: 'transferida', resolvida_em: new Date() } },
  'remetente a confirmar': { mensagem: { extras: sql.json({ remetente_nao_confirmado: true }) } },
  'cliente a confirmar': { conversa: { cliente_inferido: true } },
  'documento a confirmar': { mensagem: { extras: sql.json({ conversa_em_duvida: true }) }, documento: { cliente_id: null } },
  'do app': { conversa: { canal_id: null, identidade_id: null, canal_resposta_atual: 'chat_app' } },
  arquivada: { conversa: { arquivado_em: new Date() } },
}
interface Mundo { conversa: string; mensagem: string; identidade: string; pessoa: string; lead: string; documento: string; interesse: string; tarefa: string; modelo: string; de_guia: string; de_andamento: string; cliente: string }
/** Uma coisa de cada, do cliente e do setor pedidos. */
async function mundo(cliente_id: string, setor_id: string, estado: keyof typeof ESTADOS = 'aberta'): Promise<Mundo> {
  const e = ESTADOS[estado]!
  const k = await contatoDoCliente(sql, s.esc, novoContato(), [cliente_id], SEGREDO.contato)
  const lead = await novo('lead', { pessoa_id: k.pessoa_id, empresa_nome: SEGREDO.nome, etapa: 'lead', origem: 'manual', cliente_id: cliente_id === 'c-2' ? 'c-2' : null })
  await sql`insert into contato_canal ${sql({ escritorio_id: s.esc, canal_id: oficial, chat_id: randomUUID(), identidade_id: k.identidade_id, ultima_entrada_em: new Date() } as never)}`
  const conversa = await novo('conversa', { lead_id: lead, canal_id: canal.id, setor_id, status: 'em_atendimento', assunto: SEGREDO.assunto, identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, cliente_id, canal_resposta_atual: 'whatsapp', ultima_mensagem_em: new Date(), ...e.conversa })
  const mensagem = randomUUID()
  await sql.begin(async (tx) => {
    await tx`select set_config('heild.mensagem_do_crm', ${mensagem}, true)`
    await tx`insert into mensagem ${tx({ escritorio_id: s.esc, id: mensagem, conversa_id: conversa, direcao: 'entrada', canal: 'whatsapp', autor_tipo: 'pessoa', autor_id: k.pessoa_id, corpo: SEGREDO.texto, ...e.mensagem } as never)}`
  })
  const documento = await arquivo(m, sql, s)
  await sql`update documento set ${sql({ cliente_id, nome_arquivo: SEGREDO.arquivo, mensagem_id: estado === 'remetente a confirmar' ? null : mensagem, ...e.documento } as never)} where escritorio_id = ${s.esc} and id = ${documento}`
  const modelo = (x: object = {}) => novo('modelo_mensagem', { nome: `${SEGREDO.texto} ${randomUUID()}`, setor_id, textos: ['Temos uma novidade sua.'], variaveis: [], ...x })
  await sql`delete from interesse_servico where escritorio_id = ${s.esc} and cliente_id = ${cliente_id}`
  return {
    conversa, mensagem, documento, identidade: k.identidade_id, pessoa: k.pessoa_id, cliente: cliente_id,
    lead,
    interesse: await novo('interesse_servico', { cliente_id, servico_id: 'certificado', pessoa_nome: SEGREDO.contato }),
    tarefa: await novo('tarefa', { cliente_id, setor_id, atividade_id: 'FIS-001', titulo: SEGREDO.texto, origem: 'core', quem_conclui: 'pessoa', status: 'a_fazer', status_desde: new Date(), prioridade: 'normal' }),
    modelo: await modelo(), de_guia: await modelo({ categoria: 'resposta_guia' }), de_andamento: await modelo({ categoria: 'resposta_andamento' }),
  }
}

/** Que coisa do mundo cada campo de id aponta. O que toda a equipe vê (canais, colegas) não tem o que esconder. */
const APONTA: Record<string, keyof Mundo> = {
  conversa_id: 'conversa', conversa_ids: 'conversa', conversa_destino_id: 'conversa', mensagem_id: 'mensagem', ate_mensagem_id: 'mensagem', mensagem_ids: 'mensagem', responde_a: 'mensagem', identidade_id: 'identidade', pessoa_id: 'pessoa',
  lead_id: 'lead', documento_id: 'documento', documento_ids: 'documento', registro_id: 'documento', interesse_id: 'interesse', tarefa_id: 'tarefa', modelo_id: 'modelo', cliente_id: 'cliente',
}
const DE_TODOS = new Set(['canal_id', 'usuario_id', 'responsavel_id', 'mencoes', 'atividade_id', 'servico_id', 'setor_entrada_id', 'phone_number_id'])

/** Um pedido válido de cada ferramenta com id, sobre o que a conta vê. */
const PEDIDOS: Record<string, (w: Mundo, setor: string) => Record<string, unknown>> = {
  'conversa.listar': () => ({}), 'conversa.obter': (w) => ({ conversa_id: w.conversa }), 'mensagem.listar': (w) => ({ conversa_id: w.conversa }),
  'conversa.criar': (w, setor) => ({ setor, identidade_id: w.identidade }),
  'conversa.assumir': (w) => ({ conversa_id: w.conversa }), 'conversa.marcar_lida': (w) => ({ conversa_id: w.conversa, ate_mensagem_id: w.mensagem }),
  'conversa.repassar': (w) => ({ conversa_ids: [w.conversa], usuario_id: 'u-ana' }), 'conversa.transferir': (w) => ({ conversa_ids: [w.conversa], setor: 'contabil' }),
  'conversa.rotear': (w) => ({ conversa_id: w.conversa, setor: 'contabil' }), 'conversa.resolver': (w) => ({ conversa_id: w.conversa, motivo: 'atendido' }),
  'conversa.marcar_aguardando': (w) => ({ conversa_id: w.conversa, quem: 'interno', tarefa_id: w.tarefa }), 'conversa.etiquetar': (w) => ({ conversa_id: w.conversa, por: ['urgente'] }),
  'conversa.agendar_lembrete': (w) => ({ conversa_id: w.conversa, quando: new Date(Date.now() + 86_400_000).toISOString(), texto: 'Ver' }),
  'conversa.virar_tarefa': (w) => ({ conversa_id: w.conversa, titulo: 'Ver isto' }), 'conversa.ligar_cliente': (w) => ({ conversa_id: w.conversa, cliente_id: w.cliente }),
  'conversa.confirmar_remetente': (w) => ({ conversa_id: w.conversa, mensagem_ids: [w.mensagem] }), 'conversa.confirmar_documento': (w) => ({ conversa_id: w.conversa, documento_id: w.documento, cliente_id: w.cliente }),
  'conversa.adicionar_contato': (w) => ({ conversa_id: w.conversa, mensagem_id: w.mensagem }), 'conversa.tirar_contato': (w) => ({ conversa_id: w.conversa }),
  'conversa.registrar_autorizacao': (w) => ({ conversa_id: w.conversa, mensagem_id: w.mensagem, tarefa_id: w.tarefa, ato: 'Transmitir' }),
  'conversa.responder': (w) => ({ conversa_id: w.conversa, texto: 'Oi' }), 'conversa.rascunhar_resposta': (w) => ({ conversa_id: w.conversa, texto: 'Oi' }), 'conversa.nota_interna': (w) => ({ conversa_id: w.conversa, texto: 'Oi' }),
  'mensagem.enviar_modelo': (w) => ({ conversa_id: w.conversa, modelo_id: w.modelo }), 'modelo_mensagem.salvar': (_w, setor) => ({ setor, nome: 'Modelo novo', textos: ['Temos uma novidade sua.'] }),
  'mensagem.mover': (w) => ({ mensagem_id: w.mensagem, conversa_destino_id: w.conversa }), 'mensagem.transcrever': (w) => ({ mensagem_id: w.mensagem }),
  'email.enviar': (w, setor) => ({ setor, identidade_id: w.identidade, assunto: 'Aviso', texto: 'Oi' }),
  'identidade.confirmar': (w, setor) => ({ setor, identidade_id: w.identidade, valor: '(41) 99999-0000' }), 'identidade.bloquear': (w) => ({ conversa_id: w.conversa, motivo: 'Golpe' }),
  'identidade.registrar_consentimento': (w) => ({ conversa_id: w.conversa, autorizou: true, origem: 'telefone' }),
  'whatsapp_cloud.janela': (w) => ({ canal_id: oficial, identidade_id: w.identidade }),
  'lead.atualizar': (w) => ({ lead_id: w.lead, empresa_nome: 'Oficina' }), 'lead.avancar': (w) => ({ lead_id: w.lead, etapa: 'qualificado' }), 'lead.perder': (w) => ({ lead_id: w.lead, motivo: 'preco' }),
  'lead.fechar_contrato': (w) => ({ lead_id: w.lead, perfil_inicial: { documento: '11444777000161', nome: 'Oficina Nova', regime: 'simples', uf: 'PR', cnaes: ['1091102'], servicos_contratados: ['contabil'] } }), 'lead.fundir_com_cliente': (w) => ({ lead_id: w.lead, cliente_id: w.cliente }),
  'servico_extra.interesses': () => ({}), 'servico_extra.encerrar_interesse': (w) => ({ interesse_id: w.interesse, desfecho: 'sem_interesse' }),
}

/** O que se configura num canal. */
const DO_CANAL: Record<string, object> = { 'fluxo.obter': {}, 'fluxo.editar': {}, 'fluxo.publicar': { versao: 1 }, 'fluxo.metricas': {}, 'fluxo.simular': {}, 'canal.configurar': {}, 'canal.conectar': {}, 'canal.qr': {}, 'canal.desconectar': {}, 'canal.pausar': { pausado: true } }

type Quem = (nome: string, entrada: object) => Promise<any>
const comoPessoa = (u: string): Quem => (nome, e) => chamar(m, s.esc, u, nome, e).catch(erro)
const comCtx = (ctx: () => Promise<ContextoExec>): Quem => async (nome, e) => m.registro.chamar(await ctx(), nome, e).catch(erro)
const erro = (e: { codigo?: string; message: string }) => ({ resultado: 'erro', codigo: e.codigo ?? 'EXCECAO', mensagem: e.message })
const integranteDe = (dono: string) => comCtx(async () => {
  const i = await comoIntegrante(m, s.esc)
  const p = await pessoa(m.sql, s.esc, dono, 'tela')
  return { ...i, ator: { ...i.ator, dono: (p.ator as { perfil: unknown }).perfil } } as ContextoExec
})
const cliente = comCtx(async () => ({ escritorio_id: s.esc, origem: 'tela', ator: { tipo: 'pessoa_cliente', nome: 'Login', cliente_id: 'c-1', cliente_ids: ['c-1'], permissoes: ['conversar'] } }) as never)

/** Quem pede, o que ele vê e o que não vê: por setor, por carteira e pelos dois caminhos de quem age por outro. */
const CONTAS: { conta: string; quem: Quem; setor: string; nao_ve: [cliente: string, setor: string] }[] = [
  { conta: 'colaborador de outro setor', quem: comoPessoa('u-fiscal'), setor: 'fiscal', nao_ve: ['c-1', 'dp'] },
  { conta: 'gestora de outro setor', quem: comoPessoa('u-gere'), setor: 'fiscal', nao_ve: ['c-1', 'dp'] },
  { conta: 'colaborador sem o cliente na carteira', quem: comoPessoa('u-ana'), setor: 'fiscal', nao_ve: ['c-2', 'fiscal'] },
  { conta: 'gestora sem o cliente na carteira', quem: comoPessoa('u-gestora'), setor: 'gestao_atendimento', nao_ve: ['c-2', 'gestao_atendimento'] },
  { conta: 'integrante de quem não vê o setor', quem: integranteDe('u-fiscal'), setor: 'fiscal', nao_ve: ['c-1', 'dp'] },
  { conta: 'integrante de quem não tem o cliente', quem: integranteDe('u-ana'), setor: 'fiscal', nao_ve: ['c-2', 'fiscal'] },
  { conta: 'login do cliente', quem: cliente, setor: 'fiscal', nao_ve: ['c-2', 'fiscal'] },
]
/** O que não se esconde de quem tem a carteira e só não tem o setor: é do cliente, não do setor. */
const SO_DA_CARTEIRA = new Set(['identidade_id', 'pessoa_id', 'cliente_id', 'documento_id', 'documento_ids', 'registro_id', 'interesse_id', 'lead_id'])
/** E o que não se esconde de quem tem o setor e só não tem o cliente. */
const SO_DO_SETOR = new Set(['modelo_id'])

const idsDe = (nome: string) => Object.keys((m.d.ferramentas!.get(nome)!.definicao.entrada as unknown as { shape: object }).shape).filter((k) => /_ids?$/.test(k) || k === 'responde_a' || k === 'mencoes')
const trocar = (pedido: Record<string, unknown>, campo: string, id: string) => ({ ...pedido, [campo]: campo.endsWith('_ids') ? [id] : id, ...(campo === 'identidade_id' && pedido.conversa_id ? { conversa_id: undefined, setor: 'fiscal' } : {}) })
const semId = (r: unknown, id: string) => JSON.stringify(r).replaceAll(id, '•')

describe('autorização, dono, estado', () => {
  it('toda ferramenta do CRM com id de algo que se esconde está na lista deste teste', () => {
    const nomes = [...m.d.ferramentas!.keys()]
    const campos = nomes.flatMap((n) => idsDe(n).map((k) => [n, k] as const))
    expect(campos.filter(([, k]) => !(k in APONTA) && !DE_TODOS.has(k))).toEqual([])
    expect([...new Set(campos.filter(([, k]) => k in APONTA).map(([n]) => n))].filter((n) => !PEDIDOS[n])).toEqual([])
    expect(Object.keys(PEDIDOS).filter((n) => !nomes.includes(n))).toEqual([])
  })

  it.each(CONTAS)('$conta: o que não vê responde como o que não existe, em todo id de toda ferramenta', async ({ quem, setor, nao_ve }) => {
    const diferentes: string[] = []
    const vazou: string[] = []
    for (const estado of Object.keys(ESTADOS)) {
      const [ve, oculto] = [await mundo('c-1', setor), await mundo(...nao_ve, estado)]
      const comparar = async (nome: string, campo: string, pedido: Record<string, unknown>, id: string) => {
        const nada = randomUUID()
        const a = semId(await quem(nome, trocar(pedido, campo, id)), id)
        const b = semId(await quem(nome, trocar(pedido, campo, nada)), nada)
        if (a !== b) diferentes.push(`${nome}.${campo} (${estado}): ${a.slice(0, 160)} ≠ ${b.slice(0, 160)}`)
        if (Object.values(SEGREDO).some((x) => a.includes(x))) vazou.push(`${nome}.${campo} (${estado}): ${a.slice(0, 160)}`)
      }
      for (const [nome, pedir] of Object.entries(PEDIDOS))
        for (const campo of idsDe(nome)) {
          if (!(campo in APONTA) || (nao_ve[0] === 'c-1' ? SO_DA_CARTEIRA : SO_DO_SETOR).has(campo)) continue
          const id = oculto[APONTA[campo]!]
          // O id escondido no meio do que a conta vê, e o pedido inteiro sobre o que ela não vê.
          if (campo !== 'registro_id') await comparar(nome, campo, pedir(ve, setor), id)
          if (campo in pedir(ve, setor)) await comparar(nome, campo, pedir(oculto, nao_ve[1]), id)
        }
      // O registro (documento ou tarefa) só é lido pelo modelo da categoria dele.
      for (const [modelo, registro] of [['de_guia', 'documento'], ['de_andamento', 'tarefa']] as const) {
        if (registro === 'tarefa' || nao_ve[0] === 'c-2') await comparar('mensagem.enviar_modelo', 'registro_id', { conversa_id: ve.conversa, modelo_id: ve[modelo] }, oculto[registro])
        await comparar('mensagem.enviar_modelo', 'conversa_id', { modelo_id: ve[modelo], registro_id: oculto[registro] }, oculto.conversa)
      }
    }
    expect(diferentes).toEqual([])
    expect(vazou).toEqual([])
  })

  it('o login do cliente é recusado em tudo o que é da equipe, também sobre a conversa e o contato da empresa dele', async () => {
    const w = await mundo('c-1', 'fiscal', 'remetente a confirmar')
    for (const [nome, pedir] of Object.entries(PEDIDOS)) expect([nome, await cliente(nome, pedir(w, 'fiscal'))]).toEqual([nome, expect.objectContaining({ resultado: 'negado', ...(['conversa.responder', 'conversa.criar'].includes(nome) ? { motivo: 'O atendimento do escritório não está disponível na conta de cliente.' } : {}) })])
  })

  it('quem vê e não pode ouve que não pode, antes do estado; o setor que a pessoa mesma escreveu, idem; e a tentativa sobre o que não se vê fica na trilha', async () => {
    const w = await mundo('c-1', 'gestao_atendimento', 'transferida')
    await novo('excecao_tela', { usuario_id: 'u-gestora', tela_ou_ferramenta: 'aba.gestao_atendimento', efeito: 'liberar', nivel_max: 'ler', motivo: 'Em treinamento', vigente_de: '2026-01-01' })
    const gestora = comoPessoa('u-gestora')
    expect(await gestora('conversa.obter', { conversa_id: w.conversa })).toMatchObject({ resultado: 'ok' })
    expect(await gestora('mensagem.enviar_modelo', { conversa_id: w.conversa, modelo_id: w.modelo, registro_id: w.documento })).toMatchObject({ resultado: 'negado', motivo: 'Sua conta só pode ver aqui.' })
    await sql`update excecao_tela set arquivado_em = now() where escritorio_id = ${s.esc}`
    for (const identidade_id of [w.identidade, randomUUID()]) expect(await comoPessoa('u-fiscal')('conversa.criar', { setor: 'dp', identidade_id })).toMatchObject({ resultado: 'negado' })
    const negados = async () => (await sql`select count(*)::int as n from evento where escritorio_id = ${s.esc} and nome = 'conversa.assumir' and resultado = 'negado'`)[0]!.n as number
    const antes = await negados()
    for (const conversa_id of [w.conversa, randomUUID()]) await comoPessoa('u-fiscal')('conversa.assumir', { conversa_id })
    expect(await negados()).toBe(antes + 2)
  })

  it('a comparação não é vazia: a quem vê tudo, o que existe e o que não existe respondem diferente', async () => {
    const admin = comoPessoa('u-admin')
    const iguais: string[] = []
    for (const [nome, pedir] of Object.entries(PEDIDOS))
      for (const campo of idsDe(nome).filter((k) => k in APONTA && k !== 'registro_id')) {
        let b = ''
        // Basta um estado em que o que existe faça diferença.
        const difere = async (estado: string) => {
          const [w, outro] = [await mundo('c-1', 'fiscal', estado), await mundo('c-2', 'fiscal', estado)]
          for (const id of [w, outro].map((x) => x[APONTA[campo]!])) {
            // Primeiro o que não existe: a outra chamada muda o estado do que existe.
            const [pedido, nada] = [pedir(w, 'fiscal'), randomUUID()]
            b = semId(await admin(nome, trocar(pedido, campo, nada)), nada)
            if (semId(await admin(nome, trocar(pedido, campo, id)), id) !== b) return true
          }
          return false
        }
        let algum = false
        for (const estado of Object.keys(ESTADOS)) if ((algum = await difere(estado))) break
        if (!algum) iguais.push(`${nome}.${campo}: ${b.slice(0, 200)}`)
      }
    expect(iguais).toEqual([])
  })

  it('a guia mais nova, ainda não liberada, não diz o nome a quem não vê a conversa', async () => {
    const guia = (liberada: boolean, valor: number) => guiaLiberada(m, sql, s, { codigo_receita: '2089', competencia: '2026-10', valor_centavos: valor, apuracao: { IRPJ: { '2026-10': valor } } }).then(async (id) => {
      await sql`update documento set visivel_ao_cliente = ${liberada}, nome_arquivo = ${liberada ? 'darf.pdf' : SEGREDO.arquivo}, criado_em = now() + ${liberada ? '0' : '1'}::int * interval '1 minute' where escritorio_id = ${s.esc} and id = ${id}`
      return id
    })
    const [antiga, w] = [await guia(true, 100), await mundo('c-1', 'dp')]
    await guia(false, 200)
    const pedido = (conversa_id: string) => ({ conversa_id, modelo_id: w.de_guia, registro_id: antiga })
    expect(JSON.stringify(await comoPessoa('u-gestora')('mensagem.enviar_modelo', pedido(w.conversa)))).toContain(SEGREDO.arquivo)
    for (const quem of [comoPessoa('u-fiscal'), integranteDe('u-fiscal'), cliente]) {
      const r = await quem('mensagem.enviar_modelo', { ...pedido(w.conversa), modelo_id: (await mundo('c-1', 'fiscal')).de_guia })
      expect(JSON.stringify(r)).not.toContain(SEGREDO.arquivo)
      expect(r.codigo).not.toBe('REGISTRO_INVALIDO')
    }
  })

  it('fechar contrato com documento de cliente fora da carteira diz só que ele já existe; quem o vê lê o nome, para juntar o lead', async () => {
    const fechar = async (u: string) => comoPessoa(u)('lead.fechar_contrato', { lead_id: (await mundo('c-1', 'gestao_atendimento')).lead, perfil_inicial: { documento: '11222333000181', nome: 'Oficina Nova', regime: 'simples', uf: 'PR', cnaes: ['1091102'], servicos_contratados: ['contabil'] } })
    const so_que_existe = { resultado: 'erro', codigo: 'CLIENTE_JA_EXISTE', campo: 'perfil_inicial.documento', mensagem: 'Já existe cadastro com esse documento. Fale com quem gere a carteira.' }
    expect(await fechar('u-gestora')).toMatchObject(so_que_existe)
    expect((await fechar('u-admin')).mensagem).toContain(SEGREDO.nome)
    // Fundido num cliente fora da carteira: nem o nome dele, nem o do destino.
    await novo('cliente', { id: 'c-3', tipo: 'pj', codigo: '003', documento: '19131243000197', nome: 'Destino Reservado Ltda', estado_ciclo: 'ativo', estado_ciclo_desde: '2024-01-01', regime: 'presumido' })
    await sql`update cliente set fundido_em = 'c-3', arquivado_em = now() where escritorio_id = ${s.esc} and id = 'c-2'`
    await sql`insert into carteira_cliente (escritorio_id, id, usuario_id, cliente_id) values (${s.esc}, 'so-aqui', 'u-gestora', 'c-2')`
    expect(await fechar('u-gestora')).toMatchObject(so_que_existe)
    expect((await fechar('u-admin')).mensagem).toContain('Destino Reservado Ltda')
    await sql`update carteira_cliente set arquivado_em = now() where escritorio_id = ${s.esc} and id = 'so-aqui'`
    await sql`update cliente set fundido_em = null, arquivado_em = null where escritorio_id = ${s.esc} and id = 'c-2'`
  })

  it('o canal e o fluxo: quem não os configura ouve só isso, e não de que tipo é o canal nem se ele existe', async () => {
    const email = await novo('canal', { nome: 'Caixa', conector: 'email_local', endereco: `caixa-${randomUUID()}@teste.invalid`, ref_externa: randomUUID(), setores_atendidos: ['gestao_atendimento'] })
    for (const quem of [comoPessoa('u-ana'), comoPessoa('u-fiscal'), integranteDe('u-gestora')])
      for (const [nome, mais] of Object.entries(DO_CANAL)) {
        const r = await Promise.all([canal.id, email, randomUUID()].map(async (id) => semId(await quem(nome, { canal_id: id, ...mais }), id)))
        expect([nome, new Set(r).size, r[0]]).toEqual([nome, 1, expect.stringContaining('"negado"')])
      }
  })
})
