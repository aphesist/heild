import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { comEscritorio, ErroHeild, ErroPermissao, type ContextoExec, type PortaEventos, type Sql } from '@heild/processos'
import { assinarXml } from './assinatura.ts'
import { ErroCofre, type Autenticacao, type CredencialPublica, type PedidoHttps, type PedidoUso, type RespostaHttps, type ResultadoUso, type TipoCredencial, type UsoCofre, type UsoDoCofre } from './contrato.ts'
import { exigirPessoa, NOME_DO_TIPO, publica } from './credenciais.ts'
import { cifrar, decifrar } from './envelope.ts'
import type { GuardaCifrado } from './guarda.ts'
import type { Kms } from './kms.ts'
import { abrirPfx, soDocumento, type CertificadoAberto } from './pfx.ts'
import { pedirHttps, type OpcoesRede } from './rede.ts'

/** O que fica dentro do envelope. Só este arquivo e a memória de uma chamada enxergam isto. */
const Segredo = z.discriminatedUnion('forma', [
  z.object({ forma: z.literal('certificado'), chave_pem: z.string(), certificados_pem: z.array(z.string()).min(1) }).strict(),
  z.object({ forma: z.literal('campos'), campos: z.record(z.string(), z.string()) }).strict(),
])
type Segredo = z.infer<typeof Segredo>

/** O que cada conector pode pedir ao cofre: hosts exatos e tipos de credencial. Vem do código, nunca do pedido. */
export interface PoliticaConector {
  hosts: string[]
  tipos: TipoCredencial[]
}

export type Deposito =
  | { tipo: 'a1_cliente' | 'ecnpj_escritorio'; cliente_id?: string | null; pfx: Buffer; senha: string }
  | { tipo: 'token_api' | 'oauth' | 'chave_nuvem'; destino: string; campos: Record<string, string>; valido_ate?: Date | null }

export interface OpcoesCofre {
  sql: Sql
  eventos: PortaEventos
  kms: Kms
  guarda: GuardaCifrado
  politicas: ReadonlyMap<string, PoliticaConector>
  rede?: OpcoesRede
  agora?: () => Date
  /** Onde cai o aviso de que um uso saiu e a trilha dele não gravou. Nunca recebe material. */
  aoPerderTrilha?: (d: { escritorio_id: string; credencial_id: string; conector: string }) => void
}

const CABECALHO = /^[A-Za-z0-9-]{1,60}$/
const CAMPO = /^[a-z][a-z0-9_]{0,39}$/

/**
 * O cofre (STACK 9). Recebe segredo, guarda cifrado e USA o segredo a pedido; não existe método que
 * o devolva. Todo uso, o recusado inclusive, vira evento `credencial.usar` na cadeia do escritório.
 */
export class Cofre implements UsoDoCofre {
  private readonly o: OpcoesCofre
  private readonly agora: () => Date
  /** Token de OAuth em memória, pelo prazo que o fornecedor deu. */
  private readonly tokens = new Map<string, { token: string; ate: number }>()

  constructor(o: OpcoesCofre) {
    this.o = o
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

    let segredo: Segredo
    let dados: ReturnType<typeof abrirPfx>['dados'] | null = null
    if ('pfx' in d) {
      const r = abrirPfx(d.pfx, d.senha)
      dados = r.dados
      if (dados.valido_ate <= this.agora()) throw new ErroCofre('CREDENCIAL_VENCIDA', `Este certificado venceu em ${dados.valido_ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}. Envie o novo.`)
      segredo = { forma: 'certificado', ...r.aberto }
    } else {
      for (const [k, v] of Object.entries(d.campos)) if (!CAMPO.test(k) || !v || v.length > 20_000) throw new ErroHeild('ENTRADA_INVALIDA', 'Um dos campos da credencial é inválido.', 'campos')
      const politica = this.o.politicas.get(d.destino)
      if (!politica?.tipos.includes(d.tipo)) throw new ErroHeild('ENTRADA_INVALIDA', 'Este conector não usa esse tipo de credencial.', 'destino')
      segredo = { forma: 'campos', campos: d.campos }
    }

    // Confere o titular antes de cifrar: certificado de outra empresa não entra.
    const titular = await comEscritorio(this.o.sql, ctx.escritorio_id, async (tx) => {
      if (cliente_id) {
        const [c] = await tx`select nome, documento from cliente where id = ${cliente_id}`
        if (!c) throw new ErroHeild('NAO_ENCONTRADO', 'Cliente não encontrado.', 'cliente_id')
        return c as unknown as { nome: string; documento: string }
      }
      const [e] = await tx`select razao_social as nome, cnpj as documento from escritorio where id = escritorio_atual()`
      return e as unknown as { nome: string; documento: string }
    })
    if (dados) {
      const esperado = soDocumento(titular.documento)
      const veio = dados.titular_documento
      // CNPJ confere pela raiz (o certificado da matriz serve às filiais); CPF, inteiro.
      const confere = esperado.length === 14 && veio.length === 14 ? esperado.slice(0, 8) === veio.slice(0, 8) : esperado === veio
      if (!confere) throw new ErroCofre('TITULAR_NAO_CONFERE', `O certificado é de ${dados.titular_nome}, e não de ${titular.nome}.`)
    }

    const id = randomUUID()
    const ref = `${ctx.escritorio_id.replaceAll(/[^A-Za-z0-9_-]/g, '_')}/${id}`
    const claro = Buffer.from(JSON.stringify(segredo))
    try {
      await this.o.guarda.gravar(ref, await cifrar(this.o.kms, { escritorio_id: ctx.escritorio_id, credencial_id: id }, claro))
    } catch {
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não respondeu. Tente de novo em instantes; nada foi guardado.')
    } finally {
      claro.fill(0)
    }
    try {
      return await comEscritorio(this.o.sql, ctx.escritorio_id, async (tx) => {
        const [l] = await tx`
          insert into credencial (escritorio_id, id, criado_em, tipo, titular_tipo, cliente_id, destino, titular_nome, titular_documento, emissor, impressao, valido_de, valido_ate, cofre_ref)
          values (${ctx.escritorio_id}, ${id}, ${this.agora()}, ${d.tipo}, ${cliente_id ? 'cliente' : 'escritorio'}, ${cliente_id}, ${'destino' in d ? d.destino : null}, ${dados?.titular_nome ?? titular.nome},
            ${dados?.titular_documento ?? null}, ${dados?.emissor ?? null}, ${dados?.impressao ?? null}, ${dados?.valido_de ?? null}, ${dados?.valido_ate ?? ('valido_ate' in d ? (d.valido_ate ?? null) : null)}, ${ref})
          returning *`
        await this.o.eventos.gravar(tx, ctx, {
          nome: 'credencial.receber', ferramenta: 'credencial.vincular', nivel: 'executar', resultado: 'ok', visivel: false, despachar: false, cliente_id, resultado_ref: id,
          texto: `O cofre recebeu ${NOME_DO_TIPO[d.tipo]}${dados ? ` de ${dados.titular_nome}` : ''}`, argumentos_resumo: { credencial_id: id, tipo: d.tipo, valido_ate: dados?.valido_ate.toISOString() ?? null },
        })
        return publica(l!)
      })
    } catch (e) {
      await this.o.guarda.apagar(ref).catch(() => {})
      throw e
    }
  }

  /* ---------- Uso ---------- */

  async usar<U extends UsoCofre>(p: PedidoUso<U>): Promise<ResultadoUso<U>> {
    let extra: Record<string, unknown> = {}
    try {
      const { ref, versao } = await this.autorizar(p)
      const segredo = await this.abrir(p, ref)
      const { resultado, resumo } = await this.executar(p, segredo, { ref, versao })
      extra = resumo
      await this.trilha(p, 'ok', null, extra)
      return resultado as ResultadoUso<U>
    } catch (e) {
      // Fora do tipo próprio nada sai: a causa poderia trazer material.
      const erro = e instanceof ErroCofre ? e : new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu usar a credencial.')
      const recusado = erro.codigo === 'SERVICO_NAO_AUTORIZADO' || erro.codigo === 'HOST_NAO_PERMITIDO' || erro.codigo === 'CREDENCIAL_INCOMPATIVEL'
      await this.trilha(p, recusado ? 'negado' : 'erro', erro.codigo, extra)
      throw erro
    }
  }

  private async autorizar(p: PedidoUso): Promise<{ ref: string; versao: number }> {
    const politica = this.o.politicas.get(p.conector)
    if (!politica) throw new ErroCofre('HOST_NAO_PERMITIDO', 'Este conector não tem política no cofre.')
    if (p.uso.tipo === 'https') {
      const urls = [p.uso.pedido.url, ...p.uso.autenticacao.flatMap((a) => ('url_token' in a ? [a.url_token] : []))]
      for (const u of urls) {
        const url = URL.canParse(u) ? new URL(u) : null
        if (!url || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !politica.hosts.includes(url.hostname)) throw new ErroCofre('HOST_NAO_PERMITIDO', 'O endereço não está na lista do conector.')
      }
    }
    return comEscritorio(this.o.sql, p.escritorio_id, async (tx) => {
      const [l] = await tx`select id, tipo, titular_tipo, cliente_id, situacao, servicos_autorizados, valido_ate, cofre_ref, versao from credencial where id = ${p.credencial_id}`
      if (!l) throw new ErroCofre('CREDENCIAL_INEXISTENTE', 'Credencial não encontrada.')
      if (l.situacao === 'vencida' || (l.valido_ate && l.valido_ate <= this.agora())) throw new ErroCofre('CREDENCIAL_VENCIDA', 'A credencial venceu.')
      if (l.situacao !== 'ativa' || !l.cofre_ref) throw new ErroCofre('CREDENCIAL_REVOGADA', 'A credencial não está mais ativa.')
      if (!politica.tipos.includes(l.tipo)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Este conector não usa esse tipo de credencial.')
      // O certificado de um cliente só fala por ele.
      if (l.titular_tipo === 'cliente' && l.cliente_id !== p.cliente_id) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'A credencial é de outro cliente.')
      if (!(l.servicos_autorizados as string[]).includes(p.servico)) throw new ErroCofre('SERVICO_NAO_AUTORIZADO', 'O termo desta credencial não autoriza este serviço.')
      return { ref: l.cofre_ref as string, versao: l.versao as number }
    })
  }

  private async abrir(p: PedidoUso, ref: string): Promise<Segredo> {
    let claro: Buffer | null = null
    try {
      claro = await decifrar(this.o.kms, { escritorio_id: p.escritorio_id, credencial_id: p.credencial_id }, await this.o.guarda.ler(ref))
      return Segredo.parse(JSON.parse(claro.toString('utf8')))
    } catch {
      throw new ErroCofre('COFRE_INDISPONIVEL', 'O cofre não conseguiu abrir a credencial.')
    } finally {
      claro?.fill(0)
    }
  }

  private async executar(p: PedidoUso, s: Segredo, c: { ref: string; versao: number }): Promise<{ resultado: unknown; resumo: Record<string, unknown> }> {
    const u = p.uso
    if (u.tipo === 'assinar_xml') return { resultado: { xml: assinarXml(u.xml, u.id, certificado(s), u.algoritmo) }, resumo: { assinou: u.id } }
    if (u.tipo === 'verificar_hmac') {
      const calculado = createHmac(u.algoritmo, campo(s, u.campo ?? 'segredo')).update(u.mensagem).digest()
      const veio = Buffer.from(u.assinatura, u.codificacao)
      const confere = veio.length === calculado.length && timingSafeEqual(veio, calculado)
      return { resultado: { confere }, resumo: { confere } }
    }
    const { pedido, material, segredos } = await this.montar(p, u.pedido, u.autenticacao, s, c)
    const r = await pedirHttps(pedido, material, this.o.rede)
    return { resultado: limpar(r, segredos), resumo: { host: new URL(u.pedido.url).hostname, metodo: u.pedido.metodo, status: r.status } }
  }

  private async montar(p: PedidoUso, base: PedidoHttps, formas: Autenticacao[], s: Segredo, c: { ref: string; versao: number }) {
    const url = new URL(base.url)
    const cabecalhos: Record<string, string> = {}
    for (const [k, v] of Object.entries(base.cabecalhos ?? {})) {
      if (!CABECALHO.test(k) || /[\r\n\0]/.test(v)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'Um cabeçalho do pedido é inválido.')
      cabecalhos[k.toLowerCase()] = v
    }
    let corpo = base.corpo
    let material: CertificadoAberto | null = null
    const segredos: string[] = []
    const ler = (nome: string) => {
      const v = campo(s, nome)
      segredos.push(v)
      return v
    }
    for (const f of formas) {
      if (f.forma === 'mtls') material = certificado(s)
      else if (f.forma === 'bearer') cabecalhos.authorization = `Bearer ${ler(f.campo ?? 'token')}`
      else if (f.forma === 'cabecalho') {
        if (!CABECALHO.test(f.nome)) throw new ErroCofre('CREDENCIAL_INCOMPATIVEL', 'O nome do cabeçalho é inválido.')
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
        const token = await this.token(p, f, s, c, segredos)
        segredos.push(token)
        cabecalhos.authorization = `Bearer ${token}`
      }
    }
    return { pedido: { ...base, url: url.toString(), cabecalhos, corpo }, material, segredos }
  }

  /** Troca de token de OAuth dentro do cofre. O token fica em memória, por credencial e versão. */
  private async token(p: PedidoUso, f: Extract<Autenticacao, { url_token: string }>, s: Segredo, c: { ref: string; versao: number }, segredos: string[]): Promise<string> {
    const escopo = f.forma === 'oauth2_cliente' ? (f.escopo ?? '') : ''
    const chave = [p.escritorio_id, p.credencial_id, c.versao, f.forma, f.url_token, escopo].join('|')
    const guardado = this.tokens.get(chave)
    if (guardado && guardado.ate > this.agora().getTime()) return guardado.token
    const id = campo(s, 'client_id')
    const segredo = campo(s, 'client_secret')
    segredos.push(segredo)
    const form = new URLSearchParams({ grant_type: f.forma === 'oauth2_cliente' ? 'client_credentials' : 'refresh_token', ...(escopo ? { scope: escopo } : {}), ...(f.forma === 'oauth2_renovacao' ? { refresh_token: campo(s, 'refresh_token') } : {}) })
    const r = await pedirHttps(
      { metodo: 'POST', url: f.url_token, cabecalhos: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(segredo)}`).toString('base64')}` }, corpo: form.toString(), max_bytes: 100_000 },
      p.uso.tipo === 'https' && p.uso.autenticacao.some((a) => a.forma === 'mtls') ? certificado(s) : null,
      this.o.rede,
    )
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new ErroCofre('CREDENCIAL_RECUSADA', 'O fornecedor recusou a credencial. Conecte de novo.')
    if (r.status !== 200) throw new ErroCofre('FALHA_DE_REDE', 'O fornecedor não devolveu a autorização.')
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
      await this.o.guarda.gravar(c.ref, await cifrar(this.o.kms, { escritorio_id: p.escritorio_id, credencial_id: p.credencial_id }, claro)).finally(() => claro.fill(0))
    }
    if (this.tokens.size > 5_000) this.tokens.clear()
    this.tokens.set(chave, { token: v.access_token, ate: this.agora().getTime() + Math.max(v.expires_in - 60, 10) * 1000 })
    return v.access_token
  }

  private async trilha(p: PedidoUso, resultado: 'ok' | 'negado' | 'erro', codigo: string | null, resumo: Record<string, unknown>) {
    const ctx: ContextoExec = { escritorio_id: p.escritorio_id, origem: 'job', ator: { tipo: 'sistema', nome: `Conector ${p.conector}` } }
    const gravar = () =>
      comEscritorio(this.o.sql, p.escritorio_id, async (tx) => {
        const [l] = resultado === 'ok'
          ? await tx`update credencial set ultimo_uso_em = ${this.agora()}, usos = usos + 1 where id = ${p.credencial_id} returning titular_nome, tipo, cliente_id`
          : await tx`select titular_nome, tipo, cliente_id from credencial where id = ${p.credencial_id}`
        const nome = l ? `${NOME_DO_TIPO[l.tipo as TipoCredencial]}${l.titular_nome ? ` de ${l.titular_nome}` : ''}` : 'credencial desconhecida'
        await this.o.eventos.gravar(tx, ctx, {
          nome: 'credencial.usar', ferramenta: 'credencial.usar', nivel: 'executar', resultado, visivel: false, despachar: false,
          cliente_id: l?.cliente_id ?? null, resultado_ref: p.credencial_id,
          texto: `${resultado === 'ok' ? 'Uso' : resultado === 'negado' ? 'Uso recusado' : 'Uso com falha'}: ${nome} (${p.conector}, ${p.capacidade})`,
          argumentos_resumo: { conector: p.conector, capacidade: p.capacidade, servico: p.servico, cliente_id: p.cliente_id, uso: p.uso.tipo, ...(codigo ? { codigo } : {}), ...resumo },
        })
      })
    // O uso já aconteceu lá fora: a trilha insiste uma vez e, se não gravar, avisa. Falhar aqui faria
    // o chamador repetir um envio que saiu.
    await gravar().catch(() => gravar().catch(() => this.o.aoPerderTrilha?.({ escritorio_id: p.escritorio_id, credencial_id: p.credencial_id, conector: p.conector })))
  }

  /* ---------- Faxina e saída ---------- */

  /** Apaga o cifrado do que foi revogado, trocado ou enviado e nunca confirmado. */
  async faxina(limite = 200): Promise<number> {
    const alvos = await this.o.sql.begin(async (tx) => {
      await tx`select set_config('role', 'api_executor', true)`
      return tx`select escritorio_id, credencial_id from heild_interno.cifrados_a_apagar(${this.agora()}, ${limite})`
    })
    let n = 0
    for (const a of alvos) {
      const ref = await comEscritorio(this.o.sql, a.escritorio_id, async (tx) => (await tx`select cofre_ref from credencial where id = ${a.credencial_id}`)[0]?.cofre_ref as string | undefined)
      if (!ref) continue
      await this.o.guarda.apagar(ref)
      await comEscritorio(this.o.sql, a.escritorio_id, (tx) => tx`update credencial set cofre_ref = null, situacao = case when situacao = 'a_vincular' then 'revogada' else situacao end where id = ${a.credencial_id}`)
      n++
    }
    return n
  }
}

function certificado(s: Segredo): CertificadoAberto {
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
