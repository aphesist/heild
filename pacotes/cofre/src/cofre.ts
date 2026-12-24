import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { mesmaRaizDeCnpj } from '@heild/dominio'
import { autorizarFerramenta, comEscritorio, comPapel, ErroHeild, ErroPermissao, metadadosDoCatalogo, PAPEL_COFRE, PAPEL_DEPOSITO, papelDe, type ChavesDoSelo, type ContextoExec, type PortaEventos, type Sql, type Tx } from '@heild/processos'
import { conferirCadeia } from './cadeia.ts'
import { cartaoAutoriza } from './cartao.ts'
import { ErroCofre, type Ambiente, type Autenticacao, type Chamador, type Confirmacao, type CredencialPublica, type PedidoDoToken, type PedidoHttps, type PedidoUso, type PoliticaCapacidade, type PoliticaConector, type RespostaHttps, type ResultadoUso, type ServicoAutorizado, type TipoCredencial, type UsoCofre } from './contrato.ts'
import { carteiraDe, emDia, exigirPessoa, NOME_DO_TIPO, publica } from './credenciais.ts'
import { cifrar, decifrar } from './envelope.ts'
import { assinarEventoNfe } from './evento-nfe.ts'
import type { GuardaCifrado } from './guarda.ts'
import type { Kms } from './kms.ts'
import { abrirCertificadoDoFornecedor, abrirPfx, soDocumento, type ArquivoDoFornecedor, type CertificadoAberto } from './pfx.ts'
import { acharPedido, assuntoDaPergunta, certificadoDoFornecedor, eCertificado, errosDaPolitica, pedeCertificadoDoFornecedor } from './politica.ts'
import { pedirHttps, type OpcoesRede } from './rede.ts'

/** O que fica dentro do envelope. Só este arquivo e a memória de uma chamada enxergam isto. */
const Material = z.object({ chave_pem: z.string(), certificados_pem: z.array(z.string()).min(1) }).strict()
const Segredo = z.discriminatedUnion('forma', [
  Material.extend({ forma: z.literal('certificado') }).strict(),
  z.object({ forma: z.literal('campos'), campos: z.record(z.string(), z.string()), /** O que o fornecedor emitiu para esta conta. */ certificado: Material.optional(), /** De que conta ela é. Fica aqui dentro porque a linha da conexão, a API e o worker escrevem. Sem ele, é de produção. */ ambiente: z.enum(['producao', 'teste']).optional() }).strict(),
])
type Segredo = z.infer<typeof Segredo>

export type Deposito =
  | { tipo: 'a1_cliente' | 'ecnpj_escritorio'; cliente_id?: string | null; pfx: Buffer; senha: string }
  | { tipo: 'token_api' | 'oauth' | 'chave_nuvem'; destino: string; campos: Record<string, string>; /** Obrigatório quando o conector tem ambiente de teste. */ ambiente?: Ambiente; valido_ate?: Date | null; /** O que o fornecedor emite para a conta, quando os pedidos dele exigem (Efí Pix, Inter). */ certificado?: ArquivoDoFornecedor }

export interface OpcoesCofre {
  sql: Sql
  /** A conexão de quem recebe (`app_deposito`). Padrão: a mesma, com o papel do depósito (testes). */
  sql_deposito?: Sql
  eventos: PortaEventos
  kms: Kms
  guarda: GuardaCifrado
  /** Tirada das definições pelo próprio cofre (`politicasDoCofre`), nunca do pedido. */
  politicas: ReadonlyMap<string, PoliticaConector>
  /**
   * As autoridades da ICP-Brasil (PEM). Certificado que não sobe até uma delas não entra.
   * `dispensada`: só na máquina de desenvolvimento, sem a lista.
   */
  autoridades: string[] | 'dispensada'
  /** Conectores que já passaram pelo ensaio, pela configuração do PRÓPRIO cofre. Padrão: nenhum. */
  confirmados?: ReadonlySet<string> | 'todos'
  /** Conferem o selo da decisão dos cartões. Sem elas, nenhum ato com cartão usa a credencial. */
  chaves_do_selo?: ChavesDoSelo | null
  rede?: OpcoesRede
  agora?: () => Date
  /** Onde cai o aviso de que o desfecho de um uso não gravou (o início dele está gravado). Nunca recebe material. */
  aoPerderTrilha?: (d: { escritorio_id: string; credencial_id: string; conector: string }) => void
}

/** Cabeçalhos que são da conexão, e não de quem pede. */
const CABECALHO_DA_CONEXAO = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'expect'])
/** Depois disto, o uso que começou e não fechou vira "sem desfecho" na trilha. */
const SEM_DESFECHO_MS = 10 * 60_000
const CABECALHO = /^[A-Za-z0-9-]{1,60}$/
/** O relógio de quem emitiu pode estar adiantado: até aqui, "ainda não vale" é só diferença de relógio. */
const FOLGA_DO_RELOGIO_MS = 60 * 60_000
/** O 403 repetido derruba o token no máximo uma vez neste intervalo, por credencial. */
const ENTRE_QUEDAS_MS = 10 * 60_000
/** O token fica guardado no máximo isto, diga o fornecedor o que disser. */
const TOKEN_ATE_S = 3_600
const CAMPO = /^[a-z][a-z0-9_]{0,39}$/
/** Quanto tempo depois do uso ainda se aceita a confirmação dele. */
const CONFIRMAR_ATE_MS = 10 * 60_000
/** O que a trilha escreve no lugar de um id que não existe aqui. */
const DESCONHECIDO = 'desconhecido'
const CONEXAO_PARADA = new Set(['nao_habilitada', 'desligada', 'pausada'])

/**
 * O cofre (STACK 9). Recebe segredo, guarda cifrado e USA o segredo a pedido; não existe método que
 * o devolva. Todo uso é anotado antes de acontecer e, o recusado inclusive, vira evento
 * `credencial.usar` na cadeia do escritório. O que lida com o segredo é privado de verdade (`#`):
 * nem quem está no mesmo processo alcança.
 */
export class Cofre {
  readonly #o: OpcoesCofre & { sql_deposito: Sql }
  private readonly agora: () => Date
  /** Token de OAuth em memória, pelo prazo que o fornecedor deu. */
  readonly #tokens = new Map<string, { token: string; ate: number }>()
  /** O pedido de token em andamento: quem chega no meio espera por ele, em vez de pedir outro. */
  readonly #pedindo = new Map<string, Promise<string>>()
  /** Por credencial: quantos 403 seguidos o fornecedor respondeu, e quando eles derrubaram o token pela última vez. */
  readonly #negados = new Map<string, { seguidos: number; caiu_em: number }>()

  constructor(o: OpcoesCofre) {
    const erros = [...o.politicas].flatMap(([id, p]) => errosDaPolitica(id, p))
    if (erros.length) throw new Error(`Política do cofre inválida:\n- ${erros.join('\n- ')}`)
    // O papel do cofre, mesmo que a conexão seja dividida com outro (só nos testes).
    this.#o = { ...o, sql: comPapel(o.sql, PAPEL_COFRE), sql_deposito: comPapel(o.sql_deposito ?? o.sql, PAPEL_DEPOSITO) }
    this.agora = o.agora ?? (() => new Date())
  }

  /* ---------- Entrada do segredo ---------- */

  /**
   * Recebe o arquivo ou o token, valida (abre, é do titular, está na validade), cifra e guarda. A
   * credencial nasce `a_vincular`: só passa a valer com o aceite do termo (`credencial.vincular`).
   */
  async depositar(ctx: ContextoExec, d: Deposito): Promise<CredencialPublica> {
    exigirPessoa(ctx, 'credencial.vincular')
    const cliente_id = ctx.ator.tipo === 'pessoa_cliente' ? (ctx.ator.cliente_id ?? null) : 'cliente_id' in d ? (d.cliente_id ?? null) : null
    if (ctx.ator.tipo === 'pessoa_cliente' && (d.tipo !== 'a1_cliente' || !cliente_id || (d.cliente_id && d.cliente_id !== cliente_id))) throw new ErroPermissao('credencial.vincular', 'Você só pode enviar o certificado da sua empresa.')
    if (d.tipo === 'a1_cliente' && !cliente_id) throw new ErroHeild('ENTRADA_INVALIDA', 'Diga de que cliente é o certificado.', 'cliente_id')
    if (d.tipo === 'ecnpj_escritorio' && d.cliente_id) throw new ErroHeild('ENTRADA_INVALIDA', 'O e-CNPJ do escritório não é de um cliente.', 'cliente_id')

    // A mesma conta que a ferramenta faz: setor da tela e carteira, com o cliente como alvo.
    if (ctx.ator.tipo !== 'pessoa_cliente') {
      const pode = autorizarFerramenta(ctx, metadadosDoCatalogo('credencial.vincular')!, { cliente_id })
      if (!pode.permitido) throw new ErroPermissao('credencial.vincular', pode.motivo)
      // Quem recebeu a tela por exceção também fica na própria carteira.
      const carteira = carteiraDe(ctx)
      if (carteira && cliente_id && !carteira.includes(cliente_id)) throw new ErroPermissao('credencial.vincular', 'Esse cliente não está na sua carteira.')
    }

    let segredo: Segredo | null = null
    const abertos = 'pfx' in d ? await abrirPfx(d.pfx, d.senha) : []
    let dados: Awaited<ReturnType<typeof abrirPfx>>[number]['dados'] | null = null
    let doFornecedor: Awaited<ReturnType<typeof abrirCertificadoDoFornecedor>>['dados'] | null = null
    if (!('pfx' in d)) {
      for (const [k, v] of Object.entries(d.campos)) if (!CAMPO.test(k) || !v || v.length > 20_000) throw new ErroHeild('ENTRADA_INVALIDA', 'Um dos campos da credencial é inválido.', 'campos')
      const politica = this.#o.politicas.get(d.destino)
      if (!politica || !Object.values(politica.capacidades).some((c) => c.tipos.includes(d.tipo))) throw new ErroHeild('ENTRADA_INVALIDA', 'Este conector não usa esse tipo de credencial.', 'destino')
      const temTeste = Boolean(politica.hosts_teste?.length)
      if (temTeste && !d.ambiente) throw new ErroHeild('ENTRADA_INVALIDA', 'Diga se esta credencial é da conta de produção ou da de teste do fornecedor.', 'ambiente')
      if (!temTeste && d.ambiente === 'teste') throw new ErroHeild('ENTRADA_INVALIDA', 'Este conector não tem ambiente de teste.', 'ambiente')
      const uso = certificadoDoFornecedor(politica, d.tipo)
      if (d.certificado && uso === 'nao_usa') throw new ErroHeild('ENTRADA_INVALIDA', 'Este conector não usa certificado.', 'certificado')
      if (!d.certificado && uso === 'exige') throw new ErroHeild('ENTRADA_INVALIDA', 'Este fornecedor só atende com o certificado que ele emite para a conta. Envie os dois juntos.', 'certificado')
      segredo = { forma: 'campos', campos: d.campos, ambiente: d.ambiente ?? 'producao' }
      if (d.certificado) {
        const r = await abrirCertificadoDoFornecedor(d.certificado)
        doFornecedor = r.dados
        this.#emDia(doFornecedor)
        segredo.certificado = r.aberto
      }
    }

    // Confere o titular antes de cifrar: certificado de outra empresa não entra.
    const titular = await comEscritorio(this.#o.sql_deposito, ctx.escritorio_id, async (tx) => {
      if (cliente_id) {
        const [c] = await tx`select nome, documento from cliente where id = ${cliente_id}`
        if (!c) throw new ErroHeild('NAO_ENCONTRADO', 'Cliente não encontrado.', 'cliente_id')
        return c as unknown as { nome: string; documento: string }
      }
      const [e] = await tx`select razao_social as nome, cnpj as documento from escritorio where id = escritorio_atual()`
      return e as unknown as { nome: string; documento: string }
    })
    if (!segredo) {
      const a1 = this.#escolher(abertos, titular)
      dados = a1.dados
      segredo = { forma: 'certificado', ...a1.aberto }
    }

    // A credencial vale até a primeira data que chegar: a do certificado ou a que veio dita.
    const validades = [dados?.valido_ate, doFornecedor?.valido_ate, 'valido_ate' in d ? d.valido_ate : null].filter((x): x is Date => Boolean(x)).sort((a, b) => a.getTime() - b.getTime())
    const publicos = dados ?? doFornecedor
    const id = randomUUID()
    const ref = refDe(ctx.escritorio_id, id)
    // A linha vem antes do objeto: o que cair no meio deixa uma referência que a faxina acha e apaga,
    // e nunca um cifrado que ninguém conhece. Quem recebe não apaga, não muda e não lê credencial:
    // só inclui, e por isso a resposta sai do que foi incluído, e não de uma leitura.
    const linha = {
      escritorio_id: ctx.escritorio_id, id, tipo: d.tipo, titular_tipo: cliente_id ? 'cliente' : 'escritorio', cliente_id, destino: 'destino' in d ? d.destino : null, titular_nome: dados?.titular_nome ?? titular.nome,
      titular_documento: dados?.titular_documento ?? null, emissor: publicos?.emissor ?? null, impressao: publicos?.impressao ?? null, valido_de: publicos?.valido_de ?? null, valido_ate: validades[0] ?? null, cofre_ref: ref,
    }
    await comEscritorio(this.#o.sql_deposito, ctx.escritorio_id, (tx) => tx`insert into credencial ${tx(linha as never)}`)
    const claro = Buffer.from(JSON.stringify(segredo))
    try {
      await this.#o.guarda.criar(ref, await cifrar(this.#o.kms, { escritorio_id: ctx.escritorio_id, credencial_id: id }, claro))
    } catch {
      await this.#desistir(ctx.escritorio_id, id)
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não respondeu. Tente de novo em instantes; nada foi guardado.')
    } finally {
      claro.fill(0)
    }
    try {
      return await comEscritorio(this.#o.sql_deposito, ctx.escritorio_id, async (tx) => {
        await this.#o.eventos.gravar(tx, ctx, {
          nome: 'credencial.receber', ferramenta: 'credencial.vincular', nivel: 'executar', resultado: 'ok', visivel: false, despachar: false, cliente_id, resultado_ref: id,
          texto: `O cofre recebeu ${NOME_DO_TIPO[d.tipo]}${dados ? ` de ${dados.titular_nome}` : ''}`, argumentos_resumo: { credencial_id: id, tipo: d.tipo, valido_ate: linha.valido_ate?.toISOString() ?? null, ...(doFornecedor ? { com_certificado: true } : {}), ...(segredo.forma === 'campos' ? { ambiente: segredo.ambiente } : {}) },
        })
        return publica({ ...linha, situacao: 'a_vincular', servicos_autorizados: [], termo_versao: null, compartilhada_com: [], versao: 1, outro_sistema: null, confirmada_em: null, ultimo_uso_em: null, usos: 0, apagar_em: null })
      })
    } catch (e) {
      await this.#desistir(ctx.escritorio_id, id)
      throw e
    }
  }

  /** O primeiro que passa em tudo. Se nenhum passa, a recusa é a do primeiro, que é o melhor deles. */
  #escolher(abertos: Awaited<ReturnType<typeof abrirPfx>>, titular: { nome: string; documento: string }) {
    let recusa: unknown
    for (const x of abertos)
      try {
        this.#conferirA1(x, titular)
        return x
      } catch (e) {
        recusa ??= e
      }
    throw recusa
  }

  #conferirA1({ aberto, dados }: Awaited<ReturnType<typeof abrirPfx>>[number], titular: { nome: string; documento: string }) {
    this.#emDia(dados)
    const cadeia = this.#o.autoridades === 'dispensada' ? 'ok' : conferirCadeia(aberto.certificados_pem, this.#o.autoridades, this.agora())
    if (cadeia === 'assinatura_fraca') throw new ErroCofre('PFX_INVALIDO', 'Este certificado, ou o da autoridade que o emitiu, foi assinado com um método antigo (SHA-1 ou MD5), que não prova mais quem o emitiu. Peça um A1 novo à certificadora.')
    if (cadeia !== 'ok') throw new ErroCofre('CERTIFICADO_NAO_E_ICP', 'Este certificado não foi emitido por uma autoridade da ICP-Brasil. Envie o A1 que a certificadora entregou.')
    // CNPJ confere pela raiz (o certificado da matriz serve às filiais); CPF, inteiro.
    const confere = mesmaRaizDeCnpj(titular.documento, dados.titular_documento) || soDocumento(titular.documento) === dados.titular_documento
    if (!confere) throw new ErroCofre('TITULAR_NAO_CONFERE', `O certificado é de ${dados.titular_nome}, e não de ${titular.nome}.`)
  }

  #emDia({ valido_de, valido_ate: ate }: { valido_de: Date; valido_ate: Date }) {
    if (valido_de.getTime() > this.agora().getTime() + FOLGA_DO_RELOGIO_MS) throw new ErroHeild('ENTRADA_INVALIDA', `Este certificado só começa a valer em ${valido_de.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}. Envie o que vale hoje.`, 'certificado')
    if (!emDia(ate, this.agora())) throw new ErroCofre('CREDENCIAL_VENCIDA', `Este certificado venceu em ${ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}. Envie o novo.`)
  }

  /** O envio não terminou: a credencial morre aqui, e a faxina apaga o que tiver sido guardado. Se nem isto gravar, ela vence em um dia. */
  async #desistir(escritorio_id: string, id: string) {
    await comEscritorio(this.#o.sql_deposito, escritorio_id, (tx) => tx`select heild_interno.desistir_do_deposito(${id})`).catch(() => {})
  }

  /* ---------- Uso ---------- */

  /** `quem` diz que processo pede, e não tem padrão: a porta interna passa o do token. */
  async usar<U extends UsoCofre>(p: PedidoUso<U>, quem: Chamador): Promise<ResultadoUso<U>> {
    let aut: Autorizado
    try {
      aut = await this.autorizar(p, quem)
    } catch (e) {
      const erro = limpo(e)
      await this.recusar(p, quem, erro)
      throw erro
    }
    try {
      const segredo = await this.#abrir(p, aut.ref)
      // Quem escreve a conexão não escolhe para onde vai a credencial: a de produção não sai para o endereço de teste.
      if (segredo.forma === 'campos' && (segredo.ambiente ?? 'producao') !== aut.ambiente) throw new NegadoNoUso('CREDENCIAL_INCOMPATIVEL', `Esta credencial é da conta de ${segredo.ambiente === 'teste' ? 'teste' : 'produção'}, e a conexão está em ${aut.ambiente === 'teste' ? 'teste' : 'produção'}.`)
      // Ler e abrir o segredo leva tempo. Daqui ao envio só se espera pelo token, e depois dele se confere de novo.
      await this.#aindaVale(p, aut)
      const { resultado, status } = await this.#executar(p, segredo, aut)
      await this.fechar(p, quem, aut, 'ok', null, status)
      return resultado as ResultadoUso<U>
    } catch (e) {
      const erro = limpo(e)
      await this.fechar(p, quem, aut, erro instanceof NegadoNoUso ? 'negado' : 'erro', erro.codigo, erro.status_http)
      throw erro
    }
  }

  /**
   * Decide pelo que o cofre sabe (política, credencial, termo, cartão) e anota que o uso vai começar,
   * na mesma transação: sem a anotação gravada, o segredo nem é aberto. Fica fora da cadeia, que tem
   * fila própria por escritório.
   */
  private async autorizar(p: PedidoUso, quem: Chamador): Promise<Autorizado> {
    const politica = this.#o.politicas.get(p.conector)
    const cap = politica && Object.hasOwn(politica.capacidades, p.capacidade) ? politica.capacidades[p.capacidade]! : null
    if (!politica || !cap) throw new ErroCofre('HOST_NAO_PERMITIDO', 'O cofre não conhece esta capacidade.')
    if (!quem.usos.includes(p.uso.tipo)) throw new ErroCofre('CHAMADOR_NAO_AUTORIZADO', 'Este processo não pode pedir este uso ao cofre.')
    if (politica.a_confirmar && this.#o.confirmados !== 'todos' && !this.#o.confirmados?.has(p.conector)) throw new ErroCofre('AGUARDANDO_ENSAIO', 'O cofre só usa a credencial neste conector depois do ensaio (HEILD_CONECTORES_CONFIRMADOS no processo do cofre).')
    if (p.uso.tipo === 'assinar_evento_nfe' && !cap.assina?.evento_nfe.includes(p.uso.evento.nome)) throw new ErroCofre('SERVICO_NAO_AUTORIZADO', 'Esta capacidade não assina este evento.')
    if (p.uso.tipo === 'verificar_hmac' && !cap.hmac) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Esta capacidade não confere assinatura de webhook.')
    return comEscritorio(this.#o.sql, p.escritorio_id, async (tx) => {
      const [x] = await tx`select conector_id, ambiente, situacao from conexao where id = ${p.conexao_id}`
      if (!x || x.conector_id !== p.conector || CONEXAO_PARADA.has(x.situacao)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'A conexão deste pedido não existe, é de outro conector ou está parada.')
      const ambiente = x.ambiente as Ambiente
      const pedido = p.uso.tipo === 'https' ? acharPedido(politica, cap, p.uso.pedido, ambiente) : null
      const autenticacao = pedido?.autenticacao ?? []
      const alvo = p.uso.tipo === 'https' ? { host: new URL(p.uso.pedido.url).hostname, metodo: p.uso.pedido.metodo } : null
      const [l] = await tx`select id, tipo, titular_tipo, cliente_id, destino, situacao, servicos_autorizados, valido_ate, impressao, cofre_ref, versao from credencial where id = ${p.credencial_id}`
      if (!l) throw new ErroCofre('CREDENCIAL_INEXISTENTE', 'Credencial não encontrada.')
      if (l.situacao === 'vencida' || (l.valido_ate !== null && !emDia(l.valido_ate, this.agora()))) throw new ErroCofre('CREDENCIAL_VENCIDA', 'A credencial venceu.')
      if (l.situacao !== 'ativa' || !l.cofre_ref) throw new ErroCofre('CREDENCIAL_REVOGADA', 'A credencial não está mais ativa.')
      if (!cap.tipos.includes(l.tipo)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Esta capacidade não usa esse tipo de credencial.')
      if (eCertificado(l.tipo)) {
        if (!quem.certificado) throw new ErroCofre('CHAMADOR_NAO_AUTORIZADO', 'Este processo não usa certificado.')
      } else {
        if (l.destino !== p.conector) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Esta credencial é de outro conector.')
        // O certificado do fornecedor também identifica o escritório: a API não o apresenta.
        if (pedeCertificadoDoFornecedor(autenticacao)) {
          if (!quem.certificado) throw new ErroCofre('CHAMADOR_NAO_AUTORIZADO', 'Este processo não usa certificado.')
          if (!l.impressao) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Este pedido precisa do certificado que o fornecedor emite para a conta, e a credencial foi enviada sem ele. Envie de novo, com o certificado.')
        }
      }
      // O certificado de um cliente só fala por ele.
      if (l.titular_tipo === 'cliente' && l.cliente_id !== p.cliente_id) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'A credencial é de outro cliente.')
      if (!(l.servicos_autorizados as string[]).includes(cap.servico)) throw new ErroCofre('SERVICO_NAO_AUTORIZADO', 'O termo desta credencial não autoriza este serviço.')
      // Perguntar não muda nada no órgão, e é o que resolve o envio em dúvida cuja aprovação não vale mais.
      if (cap.cartao && pedido?.so_pergunta) {
        if (!(await this.perguntaServe(tx, p, cap.cartao, pedido.so_pergunta))) throw new ErroCofre('SEM_CARTAO', 'Sem cartão, só se pergunta sobre um envio deste cliente que está registrado e pode ter saído.')
      } else if (cap.cartao && !(await this.cartaoServe(tx, p, cap.cartao))) throw new ErroCofre('SEM_CARTAO', 'Este ato só sai com o cartão aprovado por uma pessoa, com estes mesmos dados.')
      const [c] = p.uso.tipo === 'assinar_evento_nfe' ? await tx`select documento from cliente where id = ${p.cliente_id ?? ''}` : []
      if (p.uso.tipo === 'assinar_evento_nfe' && !c) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'O evento precisa do cliente que manifesta.')
      const [u] = await tx`
        insert into credencial_uso (escritorio_id, criado_em, credencial_id, conector_id, capacidade, servico, cliente_id, uso, chamador, host, metodo, cartao_id, situacao)
        values (${p.escritorio_id}, ${this.agora()}, ${p.credencial_id}, ${p.conector}, ${p.capacidade}, ${cap.servico}, ${p.cliente_id}, ${p.uso.tipo}, ${quem.nome}, ${alvo?.host ?? null}, ${alvo?.metodo ?? null}, ${p.cartao_id ?? null}, 'iniciado') returning id`
      return { uso_id: u!.id as string, ref: l.cofre_ref as string, versao: l.versao as number, cap, autenticacao, documento: (c?.documento as string | undefined) ?? null, alvo, ambiente }
    })
  }

  /** O cartão é desta ferramenta e desta entrada; e o que se vai assinar é o que está na entrada. */
  private async cartaoServe(tx: Tx, p: PedidoUso, cartao: { ferramenta: string }): Promise<boolean> {
    if (!(await cartaoAutoriza(tx, { cartao_id: p.cartao_id, ferramenta: cartao.ferramenta, cliente_id: p.cliente_id, entrada: p.entrada, chaves_do_selo: this.#o.chaves_do_selo }))) return false
    if (p.uso.tipo !== 'assinar_evento_nfe') return true
    const { evento } = p.uso
    return p.entrada!.chave === evento.chave && p.entrada!.evento === evento.nome && (p.entrada!.justificativa ?? null) === evento.justificativa
  }

  /**
   * A pergunta é sobre um envio que esta conexão registrou para este cliente e que pode ter saído (o que vai
   * sair agora já está marcado assim). O cartão citado fica gasto se a resposta for boa: tem de ser o daquele
   * envio, deste ato, deste cliente e deste mesmo documento.
   */
  private async perguntaServe(tx: Tx, p: PedidoUso, cartao: { ferramenta: string }, q: { elemento: string; campo: string }): Promise<boolean> {
    const assunto = p.uso.tipo === 'https' ? assuntoDaPergunta(p.uso.pedido.corpo, q.elemento) : null
    if (!assunto || !p.cliente_id) return false
    const [envio] = await tx`
      select 1 from conexao_execucao where conexao_id = ${p.conexao_id} and capacidade = ${p.capacidade} and tipo = 'envio' and pode_ter_saido and cliente_id = ${p.cliente_id} and entrada ->> ${q.campo} = ${assunto}
        and (${p.cartao_id ?? null}::text is null or cartao_id = ${p.cartao_id ?? null}) limit 1`
    if (!envio || !p.cartao_id) return Boolean(envio)
    const [c] = await tx`select 1 from cartao_aprovacao where id = ${p.cartao_id} and ferramenta = ${cartao.ferramenta} and argumentos ->> 'cliente_id' = ${p.cliente_id} and argumentos ->> ${q.campo} = ${assunto}`
    return Boolean(c)
  }

  async #abrir(p: PedidoUso, ref: string): Promise<Segredo> {
    let claro: Buffer | null = null
    try {
      claro = await decifrar(this.#o.kms, { escritorio_id: p.escritorio_id, credencial_id: p.credencial_id }, await this.#o.guarda.ler(ref))
      return Segredo.parse(JSON.parse(claro.toString('utf8')))
    } catch {
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu abrir a credencial.')
    } finally {
      claro?.fill(0)
    }
  }

  async #executar(p: PedidoUso, s: Segredo, c: Autorizado): Promise<{ resultado: unknown; status: number | null }> {
    const u = p.uso
    if (u.tipo === 'assinar_evento_nfe') return { resultado: { xml: assinarEventoNfe(u.evento, { documento: c.documento!, aberto: certificado(s), agora: this.agora(), ambiente: c.ambiente }) }, status: null }
    if (u.tipo === 'verificar_hmac') {
      const h = c.cap.hmac!
      const calculado = createHmac(h.algoritmo, campo(s, h.campo)).update(u.mensagem).digest()
      const veio = Buffer.from(u.assinatura, h.codificacao)
      return { resultado: { confere: veio.length === calculado.length && timingSafeEqual(veio, calculado) }, status: null }
    }
    const { pedido, material, segredos, esperou } = await this.#montar(p, u.pedido, s, c)
    if (esperou) await this.#aindaVale(p, c)
    const r = await pedirHttps(pedido, material, this.#o.rede)
    this.#ouvir(p, r.status)
    return { resultado: limpar(r, segredos), status: r.status }
  }

  async #montar(p: PedidoUso, base: PedidoHttps, s: Segredo, c: Autorizado) {
    const url = new URL(base.url)
    const cabecalhos: Record<string, string> = {}
    for (const [k, v] of Object.entries(base.cabecalhos ?? {})) {
      if (!CABECALHO.test(k) || CABECALHO_DA_CONEXAO.has(k.toLowerCase()) || /[\r\n\0]/.test(v)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Um cabeçalho do pedido é inválido.')
      cabecalhos[k.toLowerCase()] = v
    }
    let corpo = base.corpo
    let material: CertificadoAberto | null = null
    let esperou = false
    const segredos: string[] = []
    const ler = (nome: string) => {
      const v = campo(s, nome)
      segredos.push(v)
      return v
    }
    for (const f of c.autenticacao) {
      if (f.forma === 'mtls') material = certificado(s, f)
      else if (f.forma === 'bearer') cabecalhos.authorization = `Bearer ${ler(f.campo ?? 'token')}`
      else if (f.forma === 'cabecalho') {
        cabecalhos[f.nome.toLowerCase()] = `${f.prefixo ?? ''}${ler(f.campo ?? 'token')}`
      } else if (f.forma === 'basic') cabecalhos.authorization = `Basic ${Buffer.from(`${ler(f.usuario ?? 'usuario')}:${ler(f.senha ?? 'senha')}`).toString('base64')}`
      else if (f.forma === 'parametro') {
        if (f.onde === 'query') url.searchParams.set(f.nome, ler(f.campo ?? 'token'))
        else {
          const form = new URLSearchParams(typeof corpo === 'string' ? corpo : '')
          form.set(f.nome, ler(f.campo ?? 'token'))
          corpo = form.toString()
          cabecalhos['content-type'] ??= 'application/x-www-form-urlencoded'
        }
      } else {
        const { token, guardado } = await this.#token(p, f, s, c, segredos)
        esperou ||= !guardado
        segredos.push(token)
        cabecalhos.authorization = `Bearer ${token}`
      }
    }
    return { pedido: { ...base, url: url.toString(), cabecalhos, corpo }, material, segredos, esperou }
  }

  /** Enquanto o cofre esperava, alguém pode ter revogado ou trocado a credencial, tirado o serviço do termo ou parado a conexão: aí nada mais sai. */
  async #aindaVale(p: PedidoUso, c: Autorizado) {
    const [l] = await comEscritorio(this.#o.sql, p.escritorio_id, (tx) => tx`select k.situacao, k.versao, k.servicos_autorizados, x.situacao as conexao from credencial k join conexao x on x.id = ${p.conexao_id} where k.id = ${p.credencial_id}`)
    if (l?.situacao !== 'ativa' || l.versao !== c.versao) throw new NegadoNoUso('CREDENCIAL_REVOGADA', 'A credencial não está mais ativa.')
    if (!(l.servicos_autorizados as string[]).includes(c.cap.servico)) throw new NegadoNoUso('SERVICO_NAO_AUTORIZADO', 'O termo desta credencial não autoriza mais este serviço.')
    if (CONEXAO_PARADA.has(l.conexao)) throw new NegadoNoUso('CREDENCIAL_INCOMPATIVEL', 'A conexão deste pedido foi parada.')
  }

  /**
   * O 401 diz que o token não vale mais: o próximo uso pede outro. O 403 pode ser só falta de permissão: dois
   * seguidos também o derrubam, mas não de novo antes de `ENTRE_QUEDAS_MS`, senão a permissão que falta sempre
   * faria pedir token a cada dois usos.
   */
  #ouvir(p: PedidoUso, status: number) {
    const dela = `${p.escritorio_id}|${p.credencial_id}`
    if (status === 401) this.#esquecer(p)
    const antes = this.#negados.get(dela) ?? { seguidos: 0, caiu_em: -Infinity }
    if (status !== 403) return void (this.#negados.has(dela) && this.#negados.set(dela, { ...antes, seguidos: 0 }))
    const agora = this.agora().getTime()
    const cai = antes.seguidos >= 1 && agora - antes.caiu_em >= ENTRE_QUEDAS_MS
    if (cai) this.#esquecer(p)
    if (this.#negados.size > 5_000) this.#negados.clear()
    this.#negados.set(dela, cai ? { seguidos: 0, caiu_em: agora } : { seguidos: antes.seguidos + 1, caiu_em: antes.caiu_em })
  }

  /** Os tokens guardados desta credencial, em qualquer versão, deixam de valer. */
  #esquecer(p: Pick<PedidoUso, 'escritorio_id' | 'credencial_id'>) {
    const dela = `${p.escritorio_id}|${p.credencial_id}|`
    for (const k of this.#tokens.keys()) if (k.startsWith(dela)) this.#tokens.delete(k)
  }

  /** Troca de token de OAuth dentro do cofre. O token fica em memória, por credencial e versão. */
  async #token(p: PedidoUso, f: Extract<Autenticacao, { url_token: string }>, s: Segredo, c: Autorizado, segredos: string[]): Promise<{ token: string; guardado: boolean }> {
    const escopo = f.forma === 'oauth2_cliente' ? (f.escopo ?? '') : ''
    const chave = [p.escritorio_id, p.credencial_id, c.versao, f.forma, f.url_token, escopo].join('|')
    const guardado = this.#tokens.get(chave)
    if (guardado && guardado.ate > this.agora().getTime()) return { token: guardado.token, guardado: true }
    const emCurso = this.#pedindo.get(chave) ?? this.#pedirToken(p, f, s, c, chave, segredos).finally(() => this.#pedindo.delete(chave))
    this.#pedindo.set(chave, emCurso)
    return { token: await emCurso, guardado: false }
  }

  async #pedirToken(p: PedidoUso, f: Extract<Autenticacao, { url_token: string }>, s: Segredo, c: Autorizado, chave: string, segredos: string[]): Promise<string> {
    const escopo = f.forma === 'oauth2_cliente' ? (f.escopo ?? '') : ''
    const id = campo(s, 'client_id')
    const segredo = campo(s, 'client_secret')
    segredos.push(segredo)
    const jeito: PedidoDoToken = f.forma === 'oauth2_cliente' ? (f.pedido_do_token ?? 'basic') : 'basic'
    const corpo = { grant_type: f.forma === 'oauth2_cliente' ? 'client_credentials' : 'refresh_token', ...(escopo ? { scope: escopo } : {}), ...(f.forma === 'oauth2_renovacao' ? { refresh_token: campo(s, 'refresh_token') } : {}), ...(jeito === 'formulario' ? { client_id: id, client_secret: segredo } : {}) }
    // A norma manda codificar o id e o segredo no Basic; quem pede JSON documenta os dois como são.
    const [u, senha] = jeito === 'basic_json' ? [id, segredo] : [encodeURIComponent(id), encodeURIComponent(segredo)]
    const mtls = c.autenticacao.find((a) => a.forma === 'mtls')
    const r = await pedirHttps(
      { metodo: 'POST', url: f.url_token, cabecalhos: { 'content-type': jeito === 'basic_json' ? 'application/json' : 'application/x-www-form-urlencoded', accept: 'application/json', ...(jeito === 'formulario' ? {} : { authorization: `Basic ${Buffer.from(`${u}:${senha}`).toString('base64')}` }) }, corpo: jeito === 'basic_json' ? JSON.stringify(corpo) : new URLSearchParams(corpo).toString(), max_bytes: 100_000 },
      mtls ? certificado(s, mtls) : null,
      this.#o.rede,
    )
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new ErroCofre('CREDENCIAL_RECUSADA', 'O fornecedor recusou a credencial. Conecte de novo.', r.status)
    if (r.status !== 200) throw new ErroCofre('FALHA_DE_REDE', 'O fornecedor não devolveu a autorização.', r.status)
    const Resposta = z.object({ access_token: z.string().min(1), expires_in: z.coerce.number().positive().default(300), refresh_token: z.string().optional() })
    let v: z.infer<typeof Resposta>
    try {
      v = Resposta.parse(JSON.parse(Buffer.from(r.corpo).toString('utf8')))
    } catch {
      throw new ErroCofre('FALHA_DE_REDE', 'O fornecedor não devolveu a autorização.')
    }
    // Fornecedor que gira o refresh token: o novo entra no lugar do antigo, dentro do cofre.
    if (v.refresh_token && s.forma === 'campos' && v.refresh_token !== s.campos.refresh_token) {
      s.campos.refresh_token = v.refresh_token
      const claro = Buffer.from(JSON.stringify(s))
      await this.#o.guarda.trocar(c.ref, await cifrar(this.#o.kms, { escritorio_id: p.escritorio_id, credencial_id: p.credencial_id }, claro)).finally(() => claro.fill(0))
    }
    if (this.#tokens.size > 5_000) this.#tokens.clear()
    this.#tokens.set(chave, { token: v.access_token, ate: this.agora().getTime() + Math.min(Math.max(v.expires_in - 60, 10), TOKEN_ATE_S) * 1000 })
    return v.access_token
  }

  /** Evento na cadeia do escritório, na transação de quem fecha o uso. */
  private async anunciar(tx: Tx, u: { escritorio_id: string; credencial_id: string; conector: string; capacidade: string; servico: string | null; cliente_id: string | null; uso: string; chamador: string; host: string | null; metodo: string | null; cartao_id: string | null }, resultado: 'ok' | 'negado' | 'erro', codigo: string | null, status: number | null) {
    const [l] = await tx`select titular_nome, tipo, cliente_id from credencial where id = ${u.credencial_id}`
    const nome = l ? `${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}` : 'credencial desconhecida'
    const ctx: ContextoExec = { escritorio_id: u.escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome: `Conector ${u.conector}` } }
    await this.#o.eventos.gravar(tx, ctx, {
      nome: 'credencial.usar', ferramenta: 'credencial.usar', nivel: 'executar', resultado, visivel: false, despachar: false, cliente_id: l?.cliente_id ?? null, resultado_ref: u.credencial_id,
      texto: `${resultado === 'ok' ? 'Uso' : resultado === 'negado' ? 'Uso recusado' : codigo === 'SEM_DESFECHO' ? 'Uso sem desfecho conhecido' : 'Uso com falha'}: ${nome} (${u.conector}, ${u.capacidade})`,
      argumentos_resumo: { conector: u.conector, capacidade: u.capacidade, servico: u.servico, cliente_id: u.cliente_id, uso: u.uso, por: u.chamador, ...(u.host ? { host: u.host, metodo: u.metodo } : {}), ...(status ? { status } : {}), ...(codigo ? { codigo } : {}), ...(u.cartao_id ? { cartao_id: u.cartao_id } : {}) },
    })
  }

  private dadosDoUso(p: PedidoUso, quem: Chamador, servico: ServicoAutorizado | null, alvo: Autorizado['alvo']) {
    return { escritorio_id: p.escritorio_id, credencial_id: p.credencial_id, conector: p.conector, capacidade: p.capacidade, servico, cliente_id: p.cliente_id, uso: p.uso.tipo, chamador: quem.nome, host: alvo?.host ?? null, metodo: alvo?.metodo ?? null, cartao_id: p.cartao_id ?? null }
  }

  /**
   * O uso que não chegou a começar: fica a recusa, só com o que existe neste escritório. Id de
   * credencial, cliente, cartão ou capacidade inventado por quem pediu não entra na trilha como fato.
   */
  private async recusar(p: PedidoUso, quem: Chamador, erro: ErroCofre) {
    const resultado = NEGADOS.has(erro.codigo) ? 'negado' : 'erro'
    const alvo = p.uso.tipo === 'https' && URL.canParse(p.uso.pedido.url) ? { host: new URL(p.uso.pedido.url).hostname.slice(0, 253), metodo: p.uso.pedido.metodo } : null
    const politica = this.#o.politicas.get(p.conector)
    const cap = politica && Object.hasOwn(politica.capacidades, p.capacidade) ? politica.capacidades[p.capacidade]! : null
    const servico = cap?.servico ?? null
    await this.insistir(p, () =>
      comEscritorio(this.#o.sql, p.escritorio_id, async (tx) => {
        const [ha] = await tx`
          select exists (select 1 from credencial where id = ${p.credencial_id}) as credencial, exists (select 1 from cliente where id = ${p.cliente_id ?? ''}) as cliente, exists (select 1 from cartao_aprovacao where id = ${p.cartao_id ?? ''}) as cartao`
        const u = { ...this.dadosDoUso(p, quem, servico, alvo), conector: politica ? p.conector : DESCONHECIDO, capacidade: cap ? p.capacidade : DESCONHECIDO, credencial_id: ha!.credencial ? p.credencial_id : DESCONHECIDO, cliente_id: ha!.cliente ? p.cliente_id : null, cartao_id: ha!.cartao ? (p.cartao_id ?? null) : null }
        await tx`
          insert into credencial_uso (escritorio_id, criado_em, credencial_id, conector_id, capacidade, servico, cliente_id, uso, chamador, host, metodo, cartao_id, situacao, codigo, terminado_em)
          values (${p.escritorio_id}, ${this.agora()}, ${u.credencial_id}, ${u.conector}, ${u.capacidade}, ${servico}, ${u.cliente_id}, ${u.uso}, ${u.chamador}, ${u.host}, ${u.metodo}, ${u.cartao_id}, ${resultado}, ${erro.codigo}, ${this.agora()})`
        await this.anunciar(tx, u, resultado, erro.codigo, null)
      }),
    )
  }

  /** Fecha o que `autorizar` abriu, com o que o outro lado respondeu. */
  private async fechar(p: PedidoUso, quem: Chamador, a: Autorizado, resultado: 'ok' | 'negado' | 'erro', codigo: string | null, status: number | null) {
    const agora = this.agora()
    await this.insistir(p, () =>
      comEscritorio(this.#o.sql, p.escritorio_id, async (tx) => {
        await tx`update credencial_uso set situacao = ${resultado}, codigo = ${codigo}, status_http = ${status}, terminado_em = ${agora} where id = ${a.uso_id} and situacao = 'iniciado'`
        if (resultado === 'ok') await tx`update credencial set ultimo_uso_em = ${agora}, usos = usos + 1 where id = ${p.credencial_id}`
        await this.anunciar(tx, this.dadosDoUso(p, quem, a.cap.servico, a.alvo), resultado, codigo, status)
      }),
    )
  }

  /**
   * Quem pediu leu a resposta e ela é boa. Vale para um uso de verdade, deste mesmo processo e recente:
   * a credencial fica confirmada (a anterior já pode ser apagada) e o cartão, gasto.
   */
  async confirmar(p: Confirmacao, quem: Chamador): Promise<void> {
    const agora = this.agora()
    await comEscritorio(this.#o.sql, p.escritorio_id, async (tx) => {
      const [u] = await tx`
        select id, aceito_em from credencial_uso
        where credencial_id = ${p.credencial_id} and conector_id = ${p.conector} and capacidade = ${p.capacidade} and chamador = ${quem.nome} and uso = 'https' and situacao = 'ok'
          and cartao_id is not distinct from ${p.cartao_id ?? null} and criado_em > ${new Date(agora.getTime() - CONFIRMAR_ATE_MS)}
        order by ordem desc limit 1`
      if (!u) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Não há uso recente desta credencial para confirmar.')
      if (u.aceito_em) return
      await tx`update credencial_uso set aceito_em = ${agora} where id = ${u.id} and aceito_em is null`
      await tx`update credencial set confirmada_em = ${agora} where id = ${p.credencial_id} and confirmada_em is null`
    })
  }

  /**
   * O uso já aconteceu lá fora: insiste uma vez e, se não gravar, avisa. Falhar aqui faria o chamador
   * repetir um envio que saiu. O início já está gravado, e a faxina fecha como "sem desfecho".
   */
  private async insistir(p: PedidoUso, gravar: () => Promise<unknown>) {
    await gravar().catch(() => gravar().catch(() => this.#o.aoPerderTrilha?.({ escritorio_id: p.escritorio_id, credencial_id: p.credencial_id, conector: p.conector })))
  }

  /* ---------- Faxina e saída ---------- */

  /** O uso que começou e nunca fechou (o processo caiu, o banco sumiu) entra na cadeia como "sem desfecho". */
  async fecharPendentes(limite = 200): Promise<number> {
    const antes = new Date(this.agora().getTime() - SEM_DESFECHO_MS)
    const alvos = await this.#o.sql.begin(async (tx) => {
      await tx`select set_config('role', ${papelDe(this.#o.sql)}, true)`
      return tx`select escritorio_id, uso_id from heild_interno.usos_sem_desfecho(${antes}, ${limite})`
    })
    let n = 0
    for (const a of alvos)
      n += await comEscritorio(this.#o.sql, a.escritorio_id, async (tx) => {
        const [u] = await tx`update credencial_uso set situacao = 'sem_desfecho', codigo = 'SEM_DESFECHO', terminado_em = ${this.agora()} where id = ${a.uso_id} and situacao = 'iniciado' returning *`
        if (!u) return 0
        await this.anunciar(tx, { ...(u as unknown as Parameters<Cofre['anunciar']>[1]), conector: u.conector_id }, 'erro', 'SEM_DESFECHO', null)
        return 1
      })
    return n
  }

  /** Apaga o cifrado do que foi revogado, venceu, foi enviado e nunca aceito, ou trocado por um que já funcionou. */
  async faxina(limite = 200): Promise<number> {
    const alvos = await this.#o.sql.begin(async (tx) => {
      await tx`select set_config('role', ${papelDe(this.#o.sql)}, true)`
      return tx`select escritorio_id, credencial_id from heild_interno.cifrados_a_apagar(${this.agora()}, ${limite})`
    })
    let n = 0
    for (const a of alvos) {
      n += await comEscritorio(this.#o.sql, a.escritorio_id, async (tx) => {
        // Entre a lista e agora ela pode ter sido aceita, ou a troca desfeita: com a linha presa, confere de novo.
        const [l] = await tx`
          select 1 from credencial where id = ${a.credencial_id} and cofre_ref is not null
            and (situacao = 'a_vincular' or (situacao in ('revogada', 'vencida', 'substituida') and apagar_em <= ${this.agora()})) for update`
        if (!l) return 0
        // O arquivo apagado é sempre o da própria credencial, diga a linha o que disser.
        await this.#o.guarda.apagar(refDe(a.escritorio_id, a.credencial_id))
        await tx`update credencial set cofre_ref = null, situacao = case when situacao = 'a_vincular' then 'revogada' else situacao end where id = ${a.credencial_id}`
        return 1
      })
    }
    return n
  }
}

/** Onde fica o cifrado de uma credencial: a pasta do escritório e o id dela. O banco confere a mesma regra. */
const refDe = (escritorio_id: string, credencial_id: string) => `${escritorio_id.replaceAll(/[^A-Za-z0-9_-]/g, '_')}/${credencial_id}`

interface Autorizado {
  uso_id: string
  ref: string
  versao: number
  cap: PoliticaCapacidade
  autenticacao: Autenticacao[]
  documento: string | null
  alvo: { host: string; metodo: string } | null
  ambiente: Ambiente
}

const NEGADOS = new Set(['SERVICO_NAO_AUTORIZADO', 'HOST_NAO_PERMITIDO', 'CREDENCIAL_INCOMPATIVEL', 'SEM_CARTAO', 'CHAMADOR_NAO_AUTORIZADO', 'AGUARDANDO_ENSAIO'])
/** Recusa do próprio cofre depois de o uso começar: na trilha é `negado`, e não falha do outro lado. */
class NegadoNoUso extends ErroCofre {}
/** Fora do tipo próprio nada sai: a causa poderia trazer material. */
const limpo = (e: unknown) => (e instanceof ErroCofre ? e : new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu usar a credencial.'))

function certificado(s: Segredo, a?: Autenticacao): CertificadoAberto {
  if (a?.forma === 'mtls' && a.emissor === 'fornecedor') {
    if (s.forma !== 'campos' || !s.certificado) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Este uso precisa do certificado que o fornecedor emite.')
    return s.certificado
  }
  if (s.forma !== 'certificado') throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Este uso precisa de um certificado.')
  return s
}

function campo(s: Segredo, nome: string): string {
  const v = s.forma === 'campos' ? s.campos[nome] : undefined
  if (!v) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'A credencial não tem o dado que este conector pede. Conecte de novo.')
  return v
}

/** Fornecedor que devolve a chave no eco da resposta: o trecho sai antes de chegar a quem pediu. */
function limpar(r: RespostaHttps, segredos: string[]): RespostaHttps {
  const longos = [...new Set(segredos.flatMap((x) => [x, encodeURIComponent(x), Buffer.from(x).toString('base64')]))].filter((x) => x.length >= 8)
  if (!longos.length) return r
  const tirar = (t: string) => longos.reduce((a, x) => a.replaceAll(x, '[removido]'), t)
  const corpo = Buffer.from(r.corpo)
  const contem = longos.some((x) => corpo.includes(x))
  return {
    status: r.status,
    cabecalhos: Object.fromEntries(Object.entries(r.cabecalhos).map(([k, v]) => [k, tirar(v)])),
    // latin1 preserva os bytes que não são texto.
    corpo: contem ? new Uint8Array(Buffer.from(tirar(corpo.toString('latin1')), 'latin1')) : r.corpo,
  }
}
