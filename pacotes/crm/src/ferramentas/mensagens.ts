import { z } from 'zod'
import { normalizarCnpj } from '@heild/dominio'
import { autorizarFerramenta, comEscritorio, ErroPermissao, ErroRegra, idDoAtor, metadadosDoCatalogo, nomeDoAtor } from '@heild/processos'
import { CATEGORIAS_DE_ENVIO, CategoriaEnvio, type Destinatario, modeloPedePessoa, modoDeEnvioPara, modosDeEnvio, temTexto, VARIAVEIS_DO_SISTEMA } from '@heild/integrantes'
import { ehEmail, lerCanal, type Canal } from '../canal.ts'
import { anexosDe, contatoDe, conversaDe, exigirVer, naoAchou, ve } from '../alcance.ts'
import { alvoDa, assuntoDaConversa, canalDoSetor, clienteCerto, contatoDaIdentidade, criarConversa, descadastro, documentoLimpo, exigirRemetente, lerConversa, liberarMudanca, nomeDeQuemFala, quemFala, responsavelDaCarteira, semProva, type Contato, type Conversa } from '../conversa.ts'
import { destinatarioDe } from '../destino.ts'
import { ErroConector } from '../externo.ts'
import { ferramentaCrm, Id, setoresVisiveis, type Carregado, type DepsCrm, type FerramentaCrm } from '../nucleo.ts'
import { lerDoRegistro, pedePessoa, type DoRegistro } from '../registro.ts'
import { abertaDoAviso, conversaDoAviso } from '../saida-integrantes.ts'
import { ASSUNTO_PADRAO, assuntoDe, chaveTelefone, conferirTexto, cortar, normal, problemaDoAssunto } from '../texto.ts'
import { anexosNoCartao, Assunto, canalParaResponder, conferirAnexos, conferirCongelado, conferirEnvio, mandar, conversaPorNascer, quemEOque, Setor, Texto, umaConversa } from './conversas.ts'

const Variavel = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/)
/** O valor não pode virar o texto: uma linha curta, para a mensagem padronizada continuar padronizada. */
const Valor = z.string().trim().min(1).max(200).regex(/^[^\n\r{}]*$/, 'Uma linha, sem chaves.').refine(temTexto, 'O valor não pode ficar em branco.')

export function preencher(modelo: { variaveis: string[] }, redacao: string, valores: Record<string, string>): string {
  const falta = modelo.variaveis.find((v) => !valores[v])
  if (falta) throw new ErroRegra('FALTA_VARIAVEL', `Falta preencher {${falta}}.`, 'variaveis')
  const sobra = Object.keys(valores).find((v) => !modelo.variaveis.includes(v))
  if (sobra) throw new ErroRegra('VARIAVEL_DESCONHECIDA', `O modelo não usa {${sobra}}.`, 'variaveis')
  return redacao.replace(/\{([a-z0-9_]+)\}/g, (_, v: string) => valores[v] ?? `{${v}}`)
}
const soma = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)

/** O assunto do e-mail quando o modelo não tem um: o nome do modelo é da equipe ("Cobrar 3a vez") e nunca sai. */
const ASSUNTO_DA_CATEGORIA: Record<CategoriaEnvio, string> = {
  guia_emitida: 'Guia disponível', resposta_factual: 'Resposta do escritório', documento_faltando: 'Falta um documento', prazo_chegando: 'Aviso de prazo', tarefa_concluida: 'Serviço concluído', admissao_feita: 'Admissão concluída',
  resposta_guia: 'Sobre a sua guia', resposta_prazo: 'Sobre o vencimento', resposta_documento: 'Documento recebido', resposta_andamento: 'Andamento do serviço',
}
const assuntoDo = (m: Modelo) => m.assunto ?? ASSUNTO_DA_CATEGORIA[m.categoria as CategoriaEnvio] ?? ASSUNTO_PADRAO

interface Destino { conversa: Conversa | null; contato: Contato | null; setor_id: string; cliente_id: string | null; registro: DoRegistro | null; redacao: string; /** O assunto do e-mail que sai: o da conversa em que ele entra ou, na que nasce, o do modelo. Vazio no WhatsApp. */ assunto: string; /** O assunto é de uma conversa que um integrante abriu: sem cartão, ninguém o leu. */ assunto_de_integrante: boolean; /** O contato e o endereço em que ela vai entrar. */ destino: Destinatario | null }
type Modelo = { id: string; nome: string; assunto: string | null; setor_id: string; textos: string[]; variaveis: string[]; nome_externo: string | null; categoria: string | null; idioma: string }

export function ferramentasDeMensagem(d: DepsCrm): FerramentaCrm[] {
  return [
    ferramentaCrm(d, {
      nome: 'mensagem.enviar_modelo',
      descricao: 'Envia ao cliente uma mensagem padronizada do escritório, com as variáveis preenchidas. Do integrante, segue o modo da categoria: cartão, automático ou desligado. No automático, só com o registro do cliente (`registro_id`: o documento ou a tarefa), de onde vem toda variável, e com anexo nenhum além do próprio documento do registro.',
      meta: { nivel: 'executar', irreversivel: true, exige_aprovacao: 'se_integrante' },
      entrada: z
        .object({ conversa_id: Id.optional(), identidade_id: Id.optional(), setor: Setor.optional(), modelo_id: Id, registro_id: Id.optional(), variaveis: z.record(Variavel, Valor).default({}), documento_ids: z.array(Id).max(5).default([]), quando: z.iso.datetime({ offset: true }).optional(), em_lote: z.boolean().default(false) }),
      carregar: async (tx, e, ctx): Promise<Carregado<Destino & { modelo: Modelo }>> => {
        const [m] = await tx`select id, nome, assunto, setor_id, textos, variaveis, nome_externo, categoria, idioma from modelo_mensagem where id = ${e.modelo_id} and arquivado_em is null`
        const ausente = naoAchou('Modelo de mensagem não encontrado.', 'modelo_id')
        if (!m) throw ausente
        exigirVer(ctx, { setor_id: String(m.setor_id) }, ausente)
        const modelo = m as unknown as Modelo
        // Entre as redações do modelo, a do dia; a que o cartão mostrou é a que sai.
        const redacao = modelo.textos[soma(`${e.conversa_id ?? e.identidade_id}:${d.agora().toISOString().slice(0, 10)}`) % modelo.textos.length]!
        const doRegistro = async (cliente_id: string | null, certo: boolean) => {
          if (!e.registro_id) return null
          const c = CategoriaEnvio.safeParse(modelo.categoria)
          if (!c.success) throw new ErroRegra('REGISTRO_INVALIDO', 'Este modelo não tem categoria: escreva as variáveis dele.', 'registro_id')
          // A tarefa de um setor que quem pede não vê responde como a que não existe.
          const [t] = ctx.pelo_cartao ? [] : await tx`select setor_id, cliente_id from tarefa where id = ${e.registro_id}`
          const visto = !t || ve(ctx, { setor_id: t.setor_id, cliente_id: t.cliente_id })
          const r = await lerDoRegistro(tx, { categoria: c.data, id: visto ? e.registro_id : '', cliente_id: certo ? cliente_id : null, variaveis: modelo.variaveis })
          const sobrepoe = Object.keys(r.valores).find((v) => v in e.variaveis)
          if (sobrepoe) throw new ErroRegra('VARIAVEL_DO_SISTEMA', `{${sobrepoe}} vem do registro do cliente: não a escreva.`, 'variaveis')
          return r
        }
        const paraOnde = async (c: Conversa | null, identidade_id: string | null, setor_id: string) => {
          const aberta = c?.canal_id && c.status !== 'resolvida' ? null : identidade_id ? await abertaDoAviso(tx, identidade_id, setor_id) : null
          const k = aberta ? (aberta.id ? await lerConversa(tx, aberta.id) : null) : c
          const assunto = k ? await assuntoDaConversa(tx, k, assuntoDo(modelo)) : aberta?.email ? assuntoDe(assuntoDo(modelo), false) : ''
          const canal = aberta ? aberta.canal : k?.canal_id ? await lerCanal(tx, k.canal_id) : null
          const assunto_de_integrante = Boolean(assunto && k?.assunto && k.extras?.de_integrante)
          return { assunto, assunto_de_integrante, destino: await destinatarioDe(tx, { canal, identidade_id, assunto, assunto_de_integrante }) }
        }
        if (e.conversa_id) {
          const c = await conversaDe(tx, ctx, e.conversa_id)
          await anexosDe(tx, ctx, e.documento_ids)
          if (ctx.ator.tipo === 'integrante') await exigirRemetente(tx, c.id)
          const registro = await doRegistro(c.cliente_id, clienteCerto(c))
          return { alvo: alvoDa(c), certo: clienteCerto(c), dados: registro?.valores, s: { conversa: c, contato: null, setor_id: c.setor_id, cliente_id: c.cliente_id, modelo, registro, redacao, ...(await paraOnde(c, c.identidade_id, c.setor_id)) } }
        }
        if (!e.identidade_id) throw new ErroRegra('FALTA_CAMPO', 'Diga a conversa ou o contato.', 'conversa_id')
        const setor_id = e.setor ?? modelo.setor_id
        const k = await contatoDe(tx, ctx, e.identidade_id, setor_id, 'mensagem.enviar_modelo')
        await anexosDe(tx, ctx, e.documento_ids)
        const certo = k.cliente_id !== null && !k.cliente_inferido
        const registro = await doRegistro(k.cliente_id, certo)
        return { alvo: { setor_id, cliente_id: k.cliente_id }, certo, dados: registro?.valores, s: { conversa: null, contato: k, setor_id, cliente_id: k.cliente_id, modelo, registro, redacao, ...(await paraOnde(null, k.identidade_id, setor_id)) } }
      },
      resumo: async (e, s, tx, { destino, assunto }) => {
        const texto = preencher(s.modelo, s.redacao, { ...e.variaveis, ...s.registro?.valores })
        const q = await quemEOque(tx, s.conversa ?? conversaPorNascer(s.contato!), e.documento_ids, texto, JSON.parse(destino!))
        return `Enviar a ${q.para}, o modelo “${s.modelo.nome}”${assunto ? `, no e-mail “${assunto}”` : ''}: “${texto}”${q.anexos}`
      },
      pedido: 'enviar um modelo de mensagem ao cliente',
      // Quem escolhe o registro não digita as variáveis: antes de enviar, lê o texto com o dado do cliente dentro.
      previa: (r) => ({ texto: r.texto, assunto: r.assunto }),
      // A redação é a do dia do pedido, e o cartão espera até três dias: aprovado amanhã, vale a que ele mostrou.
      fixar: (s, { redacao }) => {
        if (!s.modelo.textos.includes(redacao!)) throw new ErroRegra('MODELO_MUDOU', 'O modelo mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
        return { ...s, redacao: redacao! }
      },
      congelar: async (e, s, tx, ctx) => ({ quem_fala: nomeDeQuemFala(ctx), modelo: s.modelo.nome, redacao: s.redacao, nome_externo: s.modelo.nome_externo ?? '', idioma: s.modelo.idioma, assunto: s.assunto, anexos: await anexosNoCartao(tx, s.conversa ?? conversaPorNascer(s.contato!), e.documento_ids), texto: preencher(s.modelo, s.redacao, { ...e.variaveis, ...s.registro?.valores }), destino: JSON.stringify(s.destino) }),
      quem_aprova: (s) => ({ responsavel_id: s.conversa?.responsavel_id ?? null, setor_id: s.setor_id }),
      dispensa_cartao: async (tx, e, s) => {
        const c = CategoriaEnvio.safeParse(s.modelo.categoria)
        if (!c.success) return false
        const modo = await modoDeEnvioPara(tx, c.data, (s.conversa ?? s.contato)?.cliente_inferido ? null : s.cliente_id)
        if (modo === 'desligado') throw new ErroRegra('ENVIO_DESLIGADO', `O envio de "${CATEGORIAS_DE_ENVIO[c.data].nome}" pela IA está desligado: o aviso fica com uma pessoa.`)
        // Pergunta frequente sai sozinha só da base aprovada, pela trava dela: um modelo com texto livre a contornaria.
        if (modo !== 'automatico' || c.data === 'resposta_factual') return false
        // O que o integrante escreve ou escolhe passa por uma pessoa: sozinho, só o texto do escritório com o dado do registro.
        if (modeloPedePessoa(c.data, s.modelo) || s.assunto_de_integrante || s.destino?.a_confirmar) return false
        return !(await pedePessoa(tx, { registro: s.registro, documento_ids: e.documento_ids, pessoa_id: (s.conversa ?? s.contato)!.pessoa_id, cliente_id: s.cliente_id }))
      },
      executar: async ({ tx, ctx, e, s, aprovada_por, congelado, evento }) => {
        const redacao = congelado?.redacao ?? s.redacao
        const trocado = congelado && (congelado.nome_externo !== (s.modelo.nome_externo ?? '') || congelado.idioma !== s.modelo.idioma)
        if (trocado || !s.modelo.textos.includes(redacao)) throw new ErroRegra('MODELO_MUDOU', 'O modelo mudou depois que este cartão foi pedido. Recuse e peça outro.', 'cartao_id')
        const variaveis = { ...e.variaveis, ...s.registro?.valores }
        const texto = preencher(s.modelo, redacao, variaveis)
        conferirTexto(texto)
        let c = s.conversa && s.conversa.status !== 'resolvida' ? s.conversa : null
        if (s.conversa && !c && s.conversa.motivo_resolucao === 'transferida') throw new ErroRegra('CONVERSA_RESOLVIDA', 'Esta conversa foi transferida: aqui ela é só leitura.', 'conversa_id')
        let canal: Canal
        if (c) canal = await canalParaResponder(tx, c)
        else {
          const k = s.contato ?? (await contatoDaIdentidade(tx, s.conversa!.identidade_id ?? ''))
          const r = await conversaDoAviso(tx, { contato: k, setor_id: s.setor_id, assunto: s.assunto })
          c = r.conversa
          canal = r.canal
          if (ctx.ator.tipo === 'integrante') await exigirRemetente(tx, c.id)
        }
        const natureza = await conferirEnvio(d, tx, c, canal, { tem_modelo: Boolean(s.modelo.nome_externo), categoria: s.modelo.categoria, modelo: true })
        if (e.em_lote) {
          // Muitos destinatários só com consentimento registrado (WHATSAPP.md, 3).
          const [i] = await tx`select opt_in_em, ${descadastro(tx, tx`${c.identidade_id}`)} as opt_out_em from identidade where id = ${c.identidade_id}`
          if (!i?.opt_in_em || i.opt_out_em) throw new ErroRegra('SEM_OPT_IN', 'O contato não autorizou receber avisos em lote.', 'identidade_id')
        }
        const anexos = await conferirAnexos(tx, c, e.documento_ids)
        // O assunto muda com o modelo, ou se a mensagem entraria em outra conversa.
        conferirCongelado(congelado, { assunto: s.assunto, anexos, destino: s.destino })
        const quando = e.quando ? new Date(e.quando) : null
        if (quando && quando.getTime() > d.agora().getTime() + 90 * 86_400_000) throw new ErroRegra('DATA_INVALIDA', 'Agende para no máximo 90 dias.', 'quando')
        const agendada = quando !== null && quando > d.agora()
        // A resposta sem cartão é da hora em que perguntaram: agendada, seria sempre descartada na saída.
        if (agendada && ctx.ator.tipo === 'integrante' && !aprovada_por && String(s.modelo.categoria).startsWith('resposta_')) throw new ErroRegra('DATA_INVALIDA', 'Resposta automática sai na hora: não dá para agendar.', 'quando')
        const { quem, autor } = quemFala(ctx, c.setor_id, congelado?.quem_fala)
        const mensagem_id = await mandar(tx, c, canal, quem, autor, texto, {
          // O que sai depois é sempre iniciativa do escritório: descadastro, restrição e ritmo valem na hora de sair.
          tipo: 'modelo', modelo_id: s.modelo.id, categoria: s.modelo.categoria, natureza: e.em_lote || agendada ? 'iniciada' : natureza, ...(e.em_lote ? { em_lote: true } : {}), ...(agendada ? { sair_em: quando.toISOString() } : {}), ...(aprovada_por ? { aprovada_por } : {}),
          ...(s.registro ? { registro: s.registro } : {}), ...(s.assunto ? { assunto: s.assunto } : {}),
          ...(s.modelo.nome_externo && canal.conector === 'whatsapp_cloud' ? { modelo: { nome: s.modelo.nome_externo, idioma: s.modelo.idioma, variaveis: s.modelo.variaveis.map((v) => variaveis[v]!) } } : {}),
        }, anexos)
        await evento({ nome: 'mensagem.enviar', texto: `${nomeDoAtor(ctx.ator)} enviou o modelo ${s.modelo.nome}`, cliente_id: c.cliente_id, setor: c.setor_id, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, mensagem_id, modelo_id: s.modelo.id, registro_id: s.registro?.id ?? null, categoria: s.modelo.categoria, natureza, quando: e.quando ?? null, aprovada_por: aprovada_por?.usuario_id ?? null } })
        return { mensagem_id, conversa_id: c.id, texto, assunto: s.assunto || null, entrega: 'na_fila' }
      },
    }),
    ferramentaCrm(d, {
      nome: 'modelo_mensagem.listar',
      descricao: 'Mensagens padronizadas do escritório, com variáveis e categoria de envio.',
      meta: { nivel: 'ler', setor: 'geral' },
      mcp: true,
      entrada: z.object({ setor: Setor.optional() }),
      executar: async ({ tx, ctx, e }) => {
        const v = await setoresVisiveis(tx, ctx, metadadosDoCatalogo('conversa.listar')!)
        return { linhas: await tx`select id, nome, assunto, setor_id, textos, variaveis, nome_externo, categoria, idioma from modelo_mensagem where arquivado_em is null and setor_id = any(${[...v.livres, ...v.restritos]}) ${e.setor ? tx`and setor_id = ${e.setor}` : tx``} order by nome limit 200` }
      },
    }),
    ferramentaCrm(d, {
      nome: 'modelo_mensagem.salvar',
      descricao: 'Cria ou muda uma mensagem padronizada do setor. O nome é da equipe; o `assunto` é o que o cliente lê no e-mail (sem ele, vai o da categoria). Só quem gere o setor.',
      meta: { nivel: 'executar', gestao: true },
      entrada: z.object({ modelo_id: Id.optional(), setor: Setor, nome: z.string().trim().min(3).max(80), assunto: z.string().trim().min(3).max(120).refine((v) => !problemaDoAssunto(v), 'O assunto é uma linha só, com texto, sem variável e sem link que não seja https.').nullable().default(null), textos: z.array(z.string().trim().min(5).max(1024).refine(temTexto, 'A redação não pode ficar em branco.')).min(1).max(5), nome_externo: z.string().regex(/^[a-z0-9_]{1,512}$/).nullable().default(null), categoria: CategoriaEnvio.nullable().default(null), idioma: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default('pt_BR'), arquivar: z.boolean().default(false) }),
      carregar: async (tx, e, ctx) => {
        if (e.modelo_id) {
          const [m] = await tx`select setor_id from modelo_mensagem where id = ${e.modelo_id} for update`
          const ausente = naoAchou('Modelo não encontrado.', 'modelo_id')
          if (!m) throw ausente
          exigirVer(ctx, { setor_id: String(m.setor_id) }, ausente)
          // Trazer o modelo de outro setor exige gerir os dois.
          const dec = autorizarFerramenta(ctx, { nome: 'modelo_mensagem.salvar', modulo: 'crm', nivel: 'executar', setor: 'alvo', gestao: true }, { setor_id: String(m.setor_id) })
          if (!dec.permitido) throw new ErroPermissao('modelo_mensagem.salvar', dec.motivo)
        }
        return { alvo: { setor_id: e.setor }, s: null }
      },
      conferir: (ctx) => {
        if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('modelo_mensagem.salvar', 'Modelo de mensagem é escrito por uma pessoa.')
      },
      executar: async ({ tx, ctx, e, evento }) => {
        if (e.categoria === 'resposta_factual' && !e.arquivar) throw new ErroRegra('CATEGORIA_DA_BASE', 'Resposta a pergunta frequente sai da base de perguntas, não de um modelo. Escolha outra categoria.', 'categoria', 'Escreva a pergunta com base_perguntas.salvar.')
        // Quem escreve o que chega é a Meta: aqui fica o texto aprovado lá, um só, e é ele que as travas leem.
        if (e.nome_externo && e.textos.length > 1) throw new ErroRegra('MODELO_DA_META', 'O modelo aprovado na Meta tem uma redação só: escreva aqui o texto aprovado lá.', 'textos')
        const porTexto = e.textos.map((t) => [...new Set([...t.matchAll(/\{([^{}]*)\}/g)].map((x) => x[1]!))])
        const ruim = porTexto.flat().find((v) => !Variavel.safeParse(v).success)
        if (ruim !== undefined) throw new ErroRegra('VARIAVEL_INVALIDA', `A variável {${ruim}} só pode ter letras minúsculas, números e _.`, 'textos')
        const variaveis = porTexto[0]!
        // Redação que pede outra variável sairia incompleta em parte dos envios.
        if (porTexto.some((x) => [...x].sort().join() !== [...variaveis].sort().join())) throw new ErroRegra('VARIAVEIS_DIFERENTES', 'Todas as redações usam as mesmas variáveis.', 'textos')
        const ruimSozinho = e.categoria && !e.arquivar ? modeloPedePessoa(e.categoria, { textos: e.textos, variaveis, assunto: e.assunto }) : null
        if (ruimSozinho && (await modosDeEnvio(tx))[e.categoria!] === 'automatico')
          throw new ErroRegra(ruimSozinho.codigo, `A categoria está em envio automático, e ${ruimSozinho.motivo}.`, 'textos', `Use só ${VARIAVEIS_DO_SISTEMA[e.categoria!].variaveis.map((v) => `{${v}}`).join(', ')}, ou volte a categoria para o cartão.`)
        for (const t of e.textos) conferirTexto(t, true)
        const [m] = e.modelo_id
          ? await tx`update modelo_mensagem set nome = ${e.nome}, assunto = ${e.assunto}, setor_id = ${e.setor}, textos = ${e.textos}, variaveis = ${variaveis}, nome_externo = ${e.nome_externo}, categoria = ${e.categoria}, idioma = ${e.idioma}, arquivado_em = ${e.arquivar ? d.agora() : null} where id = ${e.modelo_id} returning id`
          : await tx`insert into modelo_mensagem (escritorio_id, nome, assunto, setor_id, textos, variaveis, nome_externo, categoria, idioma) values (${ctx.escritorio_id}, ${e.nome}, ${e.assunto}, ${e.setor}, ${e.textos}, ${variaveis}, ${e.nome_externo}, ${e.categoria}, ${e.idioma}) returning id`
        await evento({ nome: 'modelo_mensagem.salvar', texto: `Modelo de mensagem ${e.nome} ${e.arquivar ? 'arquivado' : 'guardado'}`, resultado_ref: String(m!.id), argumentos_resumo: { categoria: e.categoria, variaveis } })
        return { modelo_id: m!.id, variaveis }
      },
    }),
    ferramentaCrm(d, {
      nome: 'mensagem.mover',
      descricao: 'Leva uma mensagem que caiu na conversa errada (recebida, ou enviada pelo celular do escritório) para outra conversa da mesma pessoa, com os documentos dela. Com a própria conversa como destino, confirma a mensagem marcada em dúvida. O documento a que alguém já deu outro cliente fica como está.',
      meta: { nivel: 'executar' },
      entrada: z.object({ mensagem_id: Id, conversa_destino_id: Id }),
      carregar: async (tx, e, ctx) => {
        const ausente = naoAchou('Mensagem não encontrada.', 'mensagem_id')
        const [m] = await tx`select id, conversa_id, direcao, origem_externa, extras from mensagem where id = ${e.mensagem_id}`
        if (!m) throw ausente
        await conversaDe(tx, ctx, String(m.conversa_id), { travar: false, ausente })
        // Trava as duas na mesma ordem sempre.
        const ids = [String(m.conversa_id), e.conversa_destino_id].sort()
        const l: Conversa[] = []
        for (const id of new Set(ids)) l.push(await conversaDe(tx, ctx, id))
        const origem = l.find((c) => c.id === m.conversa_id)!
        return { alvo: alvoDa(origem), s: { m, origem, destino: l.find((c) => c.id === e.conversa_destino_id)! } }
      },
      executar: async ({ tx, ctx, e, s, evento }) => {
        const dec = autorizarFerramenta(ctx, { nome: 'mensagem.mover', modulo: 'crm', nivel: 'executar', setor: 'alvo' }, alvoDa(s.destino))
        if (!dec.permitido) throw new ErroPermissao('mensagem.mover', dec.motivo)
        const extras = (s.m.extras ?? {}) as Record<string, unknown>
        const pessoa = ctx.ator.tipo === 'pessoa'
        const confirma = s.origem.id === s.destino.id
        if (confirma && !(pessoa && extras.conversa_em_duvida)) throw new ErroRegra('MESMA_CONVERSA', 'A mensagem já está nessa conversa.', 'conversa_destino_id')
        if (!s.origem.pessoa_id || s.origem.pessoa_id !== s.destino.pessoa_id) throw new ErroRegra('OUTRA_PESSOA', 'Só se move mensagem entre conversas da mesma pessoa.', 'conversa_destino_id')
        // A que saiu por aqui fica onde foi enviada. A do celular do escritório caiu na conversa por palpite, como a recebida.
        if (s.m.direcao !== 'entrada' && !(s.m.direcao === 'saida' && s.m.origem_externa)) throw new ErroRegra('SO_ENTRADA', 'Só se move mensagem recebida ou enviada pelo celular: a que saiu por aqui fica onde foi enviada.', 'mensagem_id')
        await liberarMudanca(tx, e.mensagem_id)
        // Só uma pessoa tira a dúvida; levada pelo integrante, a mensagem fica em dúvida, tenha chegado com ela ou não.
        await tx`update mensagem set conversa_id = ${s.destino.id}, extras = (coalesce(extras, '{}'::jsonb) - ${pessoa ? ['conversa_em_duvida', 'cliente_anterior_id'] : []}::text[]) || ${tx.json({ ...(pessoa ? {} : { conversa_em_duvida: true }), ...(confirma ? {} : { movida_de: s.origem.id, movida_por: idDoAtor(ctx.ator) }) } as never)} where id = ${e.mensagem_id}`
        // O arquivo segue a mensagem. Só é de um cliente se uma pessoa disse a conversa e ela tem cliente certo.
        const cliente_id = pessoa && !s.destino.cliente_inferido && !semProva(extras) ? s.destino.cliente_id : null
        // Em dúvida, o documento nasceu sem cliente: se tem um, foi alguém que pôs, e fica. Fora disso, muda o que era da conversa de origem.
        const daOrigem = extras.conversa_em_duvida ? null : s.origem.cliente_id
        await tx`update documento set cliente_id = ${cliente_id} where mensagem_id = ${e.mensagem_id} and (cliente_id is null or cliente_id = ${daOrigem}) and cliente_id is distinct from ${cliente_id}`
        const docs = await tx`select id, cliente_id from documento where mensagem_id = ${e.mensagem_id} order by criado_em, id`
        await tx`update conversa c set ultima_mensagem_em = coalesce((select max(criado_em) from mensagem m where m.escritorio_id = c.escritorio_id and m.conversa_id = c.id and m.direcao <> 'nota_interna'), c.criado_em) where c.id = any(${[s.origem.id, s.destino.id]})`
        await evento({ nome: 'mensagem.mover', texto: confirma ? 'Mensagem em dúvida confirmada nesta conversa' : 'Mensagem levada a outra conversa da mesma pessoa', cliente_id: s.destino.cliente_id, setor: s.destino.setor_id, resultado_ref: s.destino.id, argumentos_resumo: { mensagem_id: e.mensagem_id, de: s.origem.id, para: s.destino.id, documentos: docs.map((x) => x.id), documentos_do_cliente: cliente_id } })
        return { mensagem_id: e.mensagem_id, conversa_id: s.destino.id, documentos: docs.map((x) => ({ documento_id: String(x.id), cliente_id: x.cliente_id as string | null })) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'mensagem.transcrever',
      descricao: 'Transcreve o áudio de uma mensagem recebida, pelo serviço de transcrição ligado.',
      meta: { nivel: 'executar' },
      entrada: z.object({ mensagem_id: Id }),
      carregar: async (tx, e, ctx) => {
        const ausente = naoAchou('Mensagem não encontrada.', 'mensagem_id')
        const [m] = await tx`select id, conversa_id, transcricao, extras from mensagem where id = ${e.mensagem_id}`
        if (!m) throw ausente
        return { alvo: alvoDa(await conversaDe(tx, ctx, String(m.conversa_id), { travar: false, ausente })), s: m }
      },
      fora: async (_e, ctx, m) => {
        if (m.transcricao) return null
        if (!d.transcrever) throw new ErroRegra('TRANSCRICAO_DESLIGADA', 'Ainda não há serviço de transcrição ligado.')
        const [doc] = await comEscritorio(d.sql, ctx.escritorio_id, (tx) => tx`select caminho, mime from documento where mensagem_id = ${m.id} and mime like 'audio/%' order by criado_em limit 1`)
        if (!doc) throw new ErroRegra('SEM_AUDIO', 'Esta mensagem não tem áudio guardado.', 'mensagem_id')
        try {
          return await d.transcrever({ bytes: await d.armazem.ler({ escritorio_id: ctx.escritorio_id, caminho: String(doc.caminho) }), mime: String(doc.mime) })
        } catch (erro) {
          if (erro instanceof ErroConector) throw new ErroRegra(erro.codigo, erro.message)
          throw erro
        }
      },
      executar: async ({ tx, e, s, r, evento }) => {
        if (r === null) return { mensagem_id: e.mensagem_id, transcricao: s.transcricao }
        const texto = cortar(r.trim(), 20_000)
        await liberarMudanca(tx, e.mensagem_id)
        await tx`update mensagem set transcricao = ${texto} where id = ${e.mensagem_id}`
        await evento({ nome: 'mensagem.transcrever', texto: 'Áudio transcrito', resultado_ref: String(s.conversa_id), argumentos_resumo: { mensagem_id: e.mensagem_id, letras: texto.length } })
        return { mensagem_id: e.mensagem_id, transcricao: texto }
      },
    }),
    ferramentaCrm(d, {
      nome: 'email.enviar',
      descricao: 'Escreve um e-mail novo a um contato, pela caixa do setor. Para responder um e-mail recebido, use conversa.responder. Do integrante, vira cartão.',
      meta: { nivel: 'executar', irreversivel: true, exige_aprovacao: 'se_integrante' },
      entrada: z.object({ setor: Setor, identidade_id: Id, assunto: Assunto.refine((v) => v.length >= 3, 'Escreva o assunto.'), texto: Texto, documento_ids: z.array(Id).max(5).default([]) }),
      carregar: async (tx, e, ctx) => {
        const k = await contatoDe(tx, ctx, e.identidade_id, e.setor, 'email.enviar')
        await anexosDe(tx, ctx, e.documento_ids)
        const destino = await destinatarioDe(tx, { canal: await canalDoSetor(tx, e.setor, true), identidade_id: k.identidade_id })
        return { alvo: { setor_id: e.setor, cliente_id: k.cliente_id }, certo: k.cliente_id !== null && !k.cliente_inferido, s: { ...k, destino } }
      },
      resumo: async (e, k, tx, { destino }) => {
        const q = await quemEOque(tx, conversaPorNascer(k), e.documento_ids, e.texto, JSON.parse(destino!))
        return `Enviar a ${q.para}, o e-mail “${e.assunto}”: “${e.texto}”${q.anexos}`
      },
      congelar: async (e, k, tx, ctx) => ({ quem_fala: nomeDeQuemFala(ctx), assunto: e.assunto, anexos: await anexosNoCartao(tx, conversaPorNascer(k), e.documento_ids), destino: JSON.stringify(k.destino) }),
      pedido: 'enviar um e-mail novo',
      quem_aprova: () => ({ responsavel_id: null, setor_id: null }),
      executar: async ({ tx, ctx, e, s: k, aprovada_por, congelado, evento }) => {
        conferirTexto(e.texto)
        const [i] = await tx`select tipo from identidade where id = ${e.identidade_id}`
        if (i!.tipo !== 'email') throw new ErroRegra('IDENTIDADE_SEM_CANAL', 'Escolha um e-mail do contato.', 'identidade_id')
        const canal = await canalDoSetor(tx, e.setor, true)
        if (!canal || !ehEmail(canal)) throw new ErroRegra('SEM_CANAL', 'O setor não tem caixa de e-mail ligada.')
        const dono = ctx.ator.tipo === 'pessoa' ? ctx.ator.perfil.usuario_id : await responsavelDaCarteira(tx, k.cliente_id, e.setor)
        const c = await criarConversa(tx, { canal, setor_id: e.setor, identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, cliente_id: k.cliente_id, cliente_inferido: k.cliente_inferido, lead_id: k.lead_id, responsavel_id: dono, status: 'aguardando_cliente', etiquetas: ['triada'], origem: 'pessoa', assunto: e.assunto, de_integrante: ctx.ator.tipo !== 'pessoa' && !aprovada_por })
        const natureza = await conferirEnvio(d, tx, c, canal, { a_mao: ctx.ator.tipo === 'pessoa' && !aprovada_por })
        const anexos = await conferirAnexos(tx, c, e.documento_ids)
        conferirCongelado(congelado, { assunto: e.assunto, anexos, destino: k.destino })
        const { quem, autor } = quemFala(ctx, e.setor, congelado?.quem_fala)
        const mensagem_id = await mandar(tx, c, canal, quem, autor, e.texto, { assunto: e.assunto, natureza, ...(aprovada_por ? { aprovada_por } : {}) }, anexos)
        await evento({ nome: 'mensagem.enviar', texto: `${nomeDoAtor(ctx.ator)} escreveu um e-mail: ${e.assunto}`, resultado_ref: c.id, argumentos_resumo: { conversa_id: c.id, mensagem_id, natureza, aprovada_por: aprovada_por?.usuario_id ?? null } })
        return { mensagem_id, conversa_id: c.id, entrega: 'na_fila' }
      },
    }),
    ferramentaCrm(d, {
      nome: 'identidade.resolver',
      descricao: 'De um número, e-mail, CPF, CNPJ do cliente ou nome, acha a pessoa, os clientes por quem ela responde e a conversa aberta.',
      meta: { nivel: 'ler', setor: 'geral' },
      mcp: true,
      entrada: z.object({ busca: z.string().trim().min(3).max(120) }),
      executar: async ({ tx, ctx, e }) => {
        const v = await setoresVisiveis(tx, ctx, metadadosDoCatalogo('conversa.listar')!)
        const cnpj = normalizarCnpj(e.busca)
        const so_digitos = cnpj ? '' : e.busca.replace(/\D/g, '')
        const cpf = so_digitos.length === 11 ? so_digitos : null
        const chave = e.busca.includes('@') ? e.busca.toLowerCase() : so_digitos.length >= 8 ? chaveTelefone(e.busca) : null
        const nome = !chave && normal(e.busca).length >= 3 ? `%${e.busca.replace(/[\\%_]/g, '\\$&')}%` : null
        // Pessoa que só fala por cliente fora da carteira de quem busca não aparece.
        const visivelCliente = v.livres.length ? tx`true` : tx`cc.cliente_id = any(${v.carteira})`
        const l = await tx`
          select p.id as pessoa_id, p.nome, p.tipo from pessoa p where p.arquivado_em is null and p.tipo <> 'equipe' and (
            ${chave ? tx`p.id in (select pessoa_id from identidade where identidade_chave(tipo, valor) = ${chave} and ativa and arquivado_em is null)` : tx`false`} or ${cnpj ? tx`p.id in (select cc.pessoa_id from contato_cliente cc join cliente cl on cl.escritorio_id = cc.escritorio_id and cl.id = cc.cliente_id where ${documentoLimpo(tx, 'cl.documento')} = ${cnpj} and cc.arquivado_em is null and ${visivelCliente})` : tx`false`} or ${cpf ? tx`regexp_replace(coalesce(p.cpf, ''), '\\D', '', 'g') = ${cpf}` : tx`false`} or ${nome ? tx`p.nome ilike ${nome}` : tx`false`})
          order by p.nome, p.id limit 10`
        const ids = l.map((x) => String(x.pessoa_id))
        const clientes = await tx`select cc.pessoa_id, cl.id, cl.nome, ${visivelCliente} as visivel from contato_cliente cc join cliente cl on cl.escritorio_id = cc.escritorio_id and cl.id = cc.cliente_id where cc.pessoa_id = any(${ids}) and cc.arquivado_em is null order by cl.nome limit 100`
        const identidades = await tx`select id, pessoa_id, tipo, valor, opt_in_em, ${descadastro(tx, tx`identidade.id`)} as opt_out_em, bloqueada_em from identidade where pessoa_id = any(${ids}) and tipo in ('telefone', 'whatsapp_id', 'email') and ativa and arquivado_em is null order by principal desc limit 100`
        const conversas = await tx`select c.id, c.pessoa_id, c.setor_id, c.status from conversa c where c.pessoa_id = any(${ids}) and c.status <> 'resolvida' and c.arquivado_em is null and (c.setor_id = any(${v.livres}) or (c.setor_id = any(${v.restritos}) and (c.cliente_id is null or c.cliente_id = any(${v.carteira})))) order by c.ultima_mensagem_em desc limit 50`
        const da = (x: Iterable<Record<string, unknown>>, id: unknown) => [...x].filter((y) => y.pessoa_id === id).map(({ pessoa_id: _p, visivel: _v, ...r }) => r)
        const some = (id: unknown) => { const c = clientes.filter((x) => x.pessoa_id === id); return c.length > 0 && !c.some((x) => x.visivel) }
        return { linhas: l.filter((p) => !some(p.pessoa_id)).map((p) => ({ ...p, clientes: da(clientes.filter((x) => x.visivel), p.pessoa_id), identidades: da(identidades, p.pessoa_id), conversas: da(conversas, p.pessoa_id) })) }
      },
    }),
    ferramentaCrm(d, {
      nome: 'identidade.confirmar',
      descricao: 'Uma pessoa confirma o telefone ou o e-mail que um integrante cadastrou ou mudou e, se disser, o nome do contato. Até lá, nada sai sozinho para esse endereço, e o nome não entra em mensagem automática. Repita o endereço como está no cadastro: é o que se está conferindo.',
      meta: { nivel: 'executar' },
      entrada: z.object({ setor: Setor, identidade_id: Id, valor: z.string().trim().min(3).max(200), nome: z.string().trim().min(1).max(120).optional() }),
      carregar: async (tx, e, ctx) => {
        const k = await contatoDe(tx, ctx, e.identidade_id, e.setor, 'identidade.confirmar')
        return { alvo: { setor_id: e.setor, cliente_id: k.cliente_id }, s: k }
      },
      conferir: (ctx) => {
        if (ctx.ator.tipo !== 'pessoa' || ctx.origem === 'mcp') throw new ErroPermissao('identidade.confirmar', 'Só uma pessoa da equipe, na tela, confirma o endereço de um contato.')
      },
      executar: async ({ tx, ctx, e, s: k, evento }) => {
        const [i] = await tx`select i.valor, p.nome, identidade_chave(i.tipo, i.valor) = identidade_chave(i.tipo, ${e.valor}) as confere from identidade i join pessoa p on p.id = i.pessoa_id where i.id = ${k.identidade_id} for update of i, p`
        if (!i!.confere) throw new ErroRegra('ENDERECO_DIFERENTE', 'O endereço do cadastro não é este. Abra o contato de novo e confira.', 'valor')
        if (e.nome !== undefined && e.nome !== i!.nome) throw new ErroRegra('NOME_DIFERENTE', 'O nome do cadastro não é este. Abra o contato de novo e confira.', 'nome')
        await evento({ nome: 'identidade.confirmar', texto: `${nomeDoAtor(ctx.ator)} confirmou o endereço do contato`, resultado_ref: k.identidade_id, argumentos_resumo: { pessoa_id: k.pessoa_id } })
        if (e.nome !== undefined) await evento({ nome: 'pessoa.confirmar', texto: `${nomeDoAtor(ctx.ator)} confirmou o nome do contato`, resultado_ref: k.pessoa_id, argumentos_resumo: { identidade_id: k.identidade_id } })
        return { identidade_id: k.identidade_id, pessoa_id: k.pessoa_id, nome_confirmado: e.nome !== undefined }
      },
    }),
    ferramentaCrm(d, {
      nome: 'identidade.bloquear',
      descricao: 'Bloqueia (ou desbloqueia) o contato de uma conversa: o que ele mandar não entra mais, e nada sai para ele. Só quem gere o setor.',
      meta: { nivel: 'executar', gestao: true },
      entrada: z.object({ conversa_id: Id, bloquear: z.boolean().default(true), motivo: z.string().trim().min(3).max(200).optional() }),
      carregar: umaConversa,
      conferir: (ctx) => {
        if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('identidade.bloquear', 'Só quem gere o setor bloqueia um contato.')
      },
      executar: async ({ tx, ctx, e, s: c, evento }) => {
        if (!c.identidade_id) throw new ErroRegra('SEM_CONTATO', 'A conversa não tem contato para bloquear.', 'conversa_id')
        if (e.bloquear && !e.motivo) throw new ErroRegra('FALTA_CAMPO', 'Diga o motivo do bloqueio.', 'motivo')
        await tx`update identidade set bloqueada_em = ${e.bloquear ? d.agora() : null}, bloqueada_motivo = ${e.bloquear ? e.motivo! : null}, bloqueada_por = ${e.bloquear ? idDoAtor(ctx.ator) : null} where id = ${c.identidade_id}`
        await evento({ nome: e.bloquear ? 'identidade.bloquear' : 'identidade.desbloquear', texto: e.bloquear ? `Contato bloqueado: ${e.motivo}` : 'Contato desbloqueado', resultado_ref: c.identidade_id })
        return { identidade_id: c.identidade_id, bloqueada: e.bloquear }
      },
    }),
    ferramentaCrm(d, {
      nome: 'identidade.registrar_consentimento',
      descricao: 'Registra que o contato autorizou (ou deixou de autorizar) receber avisos, com o texto e a origem.',
      meta: { nivel: 'executar' },
      entrada: z.object({ conversa_id: Id, autorizou: z.boolean(), origem: z.string().trim().min(3).max(200) }),
      carregar: umaConversa,
      conferir: (ctx) => {
        if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao('identidade.registrar_consentimento', 'O consentimento é registrado por uma pessoa.')
      },
      executar: async ({ tx, e, s: c, evento }) => {
        if (!c.identidade_id) throw new ErroRegra('SEM_CONTATO', 'A conversa não tem contato.', 'conversa_id')
        if (e.autorizou) {
          await tx`update identidade set opt_in_em = ${d.agora()}, opt_in_origem = ${e.origem} where id = ${c.identidade_id}`
          // O descadastro é do número: autorizar de novo o tira de todo cadastro que o tenha.
          await tx`update identidade set opt_out_em = null, opt_out_texto = null where opt_out_em is not null and identidade_chave(tipo, valor) = (select identidade_chave(i.tipo, i.valor) from identidade i where i.id = ${c.identidade_id})`
        }
        else await tx`update identidade set opt_out_em = ${d.agora()}, opt_out_texto = ${cortar(e.origem, 60)} where id = ${c.identidade_id}`
        await evento({ nome: e.autorizou ? 'opt_in.registrar' : 'opt_in.revogar', texto: e.autorizou ? 'Consentimento para avisos registrado' : 'Consentimento para avisos revogado', resultado_ref: c.identidade_id, argumentos_resumo: { conversa_id: c.id, origem: e.origem } })
        return { identidade_id: c.identidade_id, autorizou: e.autorizou }
      },
    }),
  ]
}
