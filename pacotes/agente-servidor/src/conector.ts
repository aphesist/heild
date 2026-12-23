import {
  ErroConector,
  LIMITES_CONECTOR,
  registrarConector,
  type ChamadaConector,
  type CodigoErroConector,
  type ConectorArmazenamento,
  type ConexaoArmazenamento,
  type ItemOrigem,
  type PaginaItens,
  type PaginaMudancas,
  type PedidoGravar,
  type PedidoObter,
  type PedidoPagina,
  type RaizConexao,
  type RespostaGravar,
  type RespostaObter,
  type SaudeOrigem,
} from '@heild/arquivos/contrato'
import { aguardarResultado, enfileirarComando, ONLINE_ATE_MS } from './comandos.ts'
import { gravarArquivos, travarIndice } from './indice.ts'
import type { Portas, Tx } from './portas.ts'
import { limpar, naPastaPedida } from './protocolo.ts'
import type { Raiz, ResultadoComando } from './protocolo.ts'

/**
 * O agente local como conector de armazenamento (contrato da BE-E2). O dispositivo é o que
 * está em `credencial_ref`; o `conexao_id` é da conexão e não interessa aqui. `listar` e `mudancas` leem o índice que o agente mandou (não acordam o servidor
 * do escritório); `obter` e `gravar` viram comando no canal, e os bytes vão direto do agente
 * para a URL pré-assinada, sem passar pela API.
 */

/** Gravar espera o agente baixar o arquivo: teto maior que o da busca. */
const PRAZO_GRAVAR_MS = 60_000

const ERRO_DO_AGENTE: Record<NonNullable<ResultadoComando['codigo']>, CodigoErroConector> = {
  NAO_ENCONTRADO: 'ARQUIVO_NAO_ENCONTRADO',
  // Mudou enquanto era lido: tentar de novo resolve.
  ARQUIVO_MUDOU: 'TRANSFERENCIA_FALHOU',
  FORA_DAS_PASTAS: 'FORA_DA_RAIZ',
  ACESSO_NEGADO: 'SEM_PERMISSAO',
  GRANDE_DEMAIS: 'ARQUIVO_GRANDE',
  FALHA_ENVIO: 'TRANSFERENCIA_FALHOU',
  FALHA_DOWNLOAD: 'TRANSFERENCIA_FALHOU',
  HASH_NAO_CONFERE: 'CONTEUDO_DIVERGENTE',
  PASTA_NAO_GRAVAVEL: 'FORA_DA_RAIZ',
  ERRO: 'ORIGEM_INDISPONIVEL',
}

/**
 * O caminho como o contrato aceita (NFC, sem `\` nem controle, até 1024). É só o nome mostrado:
 * quem acha o arquivo é o `id_externo`, que leva à chave exata guardada no índice.
 */
export function caminhoDoContrato(caminho: string): string {
  // eslint-disable-next-line no-control-regex
  const c = caminho.normalize('NFC').replace(/[\\\u0000-\u001f\u007f]/g, '\ufffd')
  if (c.length <= 1024) return c
  const primeiro = c.split('/')[0].slice(0, 100)
  const fim = c.slice(-(1024 - primeiro.length - 3))
  return `${primeiro}/…/${fim.slice(fim.indexOf('/') + 1)}`
}

const item = (l: Record<string, unknown>): ItemOrigem => {
  const modificado_em = new Date(String(l.modificado_em)).toISOString()
  return {
    raiz_id: String(l.raiz_id),
    id_externo: String(l.id),
    caminho: caminhoDoContrato(String(l.caminho)),
    tamanho: Number(l.tamanho_bytes),
    modificado_em,
    tipo_conteudo: null,
    sha256: (l.hash_sha256 as string | null) ?? null,
    versao_externa: `${Number(l.tamanho_bytes)}:${Date.parse(modificado_em)}`,
  }
}

const cursorDe = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
function lerCursorDeLista(c: string): { a: string; m: number } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString()) as { a: unknown; m: unknown }
    if (typeof v.a === 'string' && typeof v.m === 'number') return v as { a: string; m: number }
  } catch {
    // cai no erro abaixo
  }
  throw new ErroConector('CURSOR_VENCIDO', 'O cursor da listagem não vale: recomece.')
}

/** As pastas do dispositivo no formato da conexão. */
export const raizesDaConexao = (raizes: Raiz[]): RaizConexao[] => raizes.map((r) => ({ id: r.id, localizacao: r.caminho, gravaveis: r.pastas_de_gravacao }))

export async function conexaoDoDispositivo(portas: Portas, escritorioId: string, dispositivoId: string): Promise<ConexaoArmazenamento | null> {
  const [d] = await portas.noEscritorio({ sub: 'sistema', escritorio_id: escritorioId }, (tx) => tx`select raizes from dispositivo_agente where id = ${dispositivoId} and revogado_em is null`)
  return d ? { escritorio_id: escritorioId, conexao_id: dispositivoId, credencial_ref: dispositivoId, tipo: 'agente_local', raizes: raizesDaConexao(d.raizes as Raiz[]) } : null
}

export class ConectorAgenteLocal implements ConectorArmazenamento {
  readonly tipo = 'agente_local' as const

  private readonly dispositivoId: string

  constructor(
    private readonly portas: Portas,
    readonly conexao: ConexaoArmazenamento,
  ) {
    if (!conexao.credencial_ref) throw new ErroConector('CREDENCIAL_RECUSADA', 'Essa conexão não diz qual é o servidor do escritório: vincule o agente e escolha-o.')
    this.dispositivoId = conexao.credencial_ref
  }

  private banco<T>(fazer: (tx: Tx) => Promise<T>) {
    return this.portas.noEscritorio({ sub: 'sistema', escritorio_id: this.conexao.escritorio_id }, fazer)
  }

  private get alvo() {
    return { escritorio_id: this.conexao.escritorio_id, dispositivo_id: this.dispositivoId }
  }

  private async dispositivo(tx: Tx) {
    const [d] = await tx`select raizes, revogado_em, ultimo_contato_em from dispositivo_agente where id = ${this.dispositivoId}`
    if (!d) throw new ErroConector('CREDENCIAL_RECUSADA', 'O servidor do escritório não está vinculado.')
    return d as unknown as { raizes: Raiz[]; revogado_em: string | null; ultimo_contato_em: string | null }
  }

  private async raiz(tx: Tx, raizId: string): Promise<Raiz> {
    const r = (await this.dispositivo(tx)).raizes.find((x) => x.id === raizId)
    if (!r) throw new ErroConector('RAIZ_DESCONHECIDA', 'Essa pasta não está mais compartilhada.')
    return r
  }

  async saude(): Promise<SaudeOrigem> {
    const d = await this.banco((tx) => this.dispositivo(tx))
    const visto = d.ultimo_contato_em ? new Date(d.ultimo_contato_em).toISOString() : null
    const disponivel = !d.revogado_em && !!visto && Date.now() - Date.parse(visto) <= ONLINE_ATE_MS
    const detalhe = d.revogado_em ? 'Agente revogado.' : !disponivel ? 'Servidor do escritório desligado ou sem rede.' : d.raizes.length ? null : 'Agente vinculado, sem pastas repassadas.'
    return { disponivel, visto_em: visto, detalhe }
  }

  async listar(p: PedidoPagina): Promise<PaginaItens> {
    return this.banco(async (tx) => {
      await this.raiz(tx, p.raiz_id)
      let cursor = p.cursor ? lerCursorDeLista(p.cursor) : null
      if (!cursor) {
        // De onde `mudancas` continua: o estado do INÍCIO da listagem.
        const [m] = await tx`select coalesce(max(versao), 0) as v from agente_arquivo where dispositivo_id = ${this.dispositivoId}`
        cursor = { a: '', m: Number(m.v) }
      }
      // Ordem pelo id, que não muda quando o arquivo é movido: nada é pulado no meio.
      const linhas = await tx`select * from agente_arquivo where dispositivo_id = ${this.dispositivoId} and raiz_id = ${p.raiz_id} and removido_em is null and id > ${cursor.a}
        order by id limit ${p.limite + 1}`
      const pagina = linhas.slice(0, p.limite)
      const mais = linhas.length > p.limite
      return {
        itens: pagina.map(item),
        proximo: mais ? cursorDe({ a: String(pagina.at(-1)!.id), m: cursor.m }) : null,
        cursor_mudancas: mais ? null : String(cursor.m),
      }
    })
  }

  async mudancas(p: PedidoPagina): Promise<PaginaMudancas> {
    const desde = p.cursor === null ? 0 : /^\d{1,15}$/.test(p.cursor) ? Number(p.cursor) : -1
    if (desde < 0) throw new ErroConector('CURSOR_VENCIDO', 'O cursor das mudanças não vale: recomece pela listagem.')
    const linhas = await this.banco(
      (tx) => tx`select * from agente_arquivo where dispositivo_id = ${this.dispositivoId} and raiz_id = ${p.raiz_id} and versao > ${desde} order by versao limit ${p.limite + 1}`,
    )
    const pagina = linhas.slice(0, p.limite)
    return {
      mudancas: pagina.map((l) =>
        l.removido_em
          ? { tipo: 'removido' as const, raiz_id: p.raiz_id, id_externo: String(l.id), em: new Date(String(l.removido_em)).toISOString() }
          : { tipo: 'gravado' as const, item: item(l) },
      ),
      cursor: String(pagina.length ? pagina.at(-1)!.versao : desde),
      tem_mais: linhas.length > p.limite,
    }
  }

  private async pedir(tipo: 'buscar' | 'gravar', dados: Record<string, unknown>, c: ChamadaConector, prazoMs: number) {
    const sinal = AbortSignal.any([c.sinal, AbortSignal.timeout(prazoMs)])
    const id = await enfileirarComando(this.portas, this.alvo, { tipo, dados, prazo_ms: prazoMs })
    const r = await aguardarResultado(this.portas, this.conexao.escritorio_id, id, sinal)
    if (!r.ok) throw new ErroConector(ERRO_DO_AGENTE[r.codigo ?? 'ERRO'], r.mensagem?.slice(0, 300) || 'O agente não conseguiu atender o pedido.')
    return r.dados ?? {}
  }

  async obter(p: PedidoObter, c: ChamadaConector): Promise<RespostaObter> {
    const linha = await this.banco(async (tx) => {
      await this.raiz(tx, p.raiz_id)
      const [l] = await tx`select chave, tamanho_bytes from agente_arquivo where id = ${p.id_externo} and dispositivo_id = ${this.dispositivoId} and raiz_id = ${p.raiz_id} and removido_em is null`
      return l
    })
    if (!linha) throw new ErroConector('ARQUIVO_NAO_ENCONTRADO', 'O arquivo não está mais nessa pasta.')
    const maximo = Math.min(p.tamanho_maximo, LIMITES_CONECTOR.tamanho_maximo)
    if (Number(linha.tamanho_bytes) > maximo) throw new ErroConector('ARQUIVO_GRANDE', 'O arquivo passa do tamanho máximo.')
    const d = await this.pedir('buscar', { raiz_id: p.raiz_id, chave: String(linha.chave), tamanho_maximo: maximo, url: p.destino.url, cabecalhos: p.destino.cabecalhos }, c, LIMITES_CONECTOR.prazo_obter_ms)
    if (d.tamanho === undefined || !d.sha256 || !d.modificado_em) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O agente respondeu incompleto.')
    return { tamanho: d.tamanho, sha256: d.sha256, modificado_em: new Date(d.modificado_em).toISOString(), versao_externa: `${d.tamanho}:${Date.parse(d.modificado_em)}` }
  }

  async gravar(p: PedidoGravar, c: ChamadaConector): Promise<RespostaGravar> {
    const raiz = await this.banco((tx) => this.raiz(tx, p.raiz_id))
    if (!raiz.pastas_de_gravacao.some((g) => p.caminho.startsWith(`${g}/`))) throw new ErroConector('FORA_DA_RAIZ', 'A Heild só grava nas pastas de gravação escolhidas pelo escritório.')
    const d = await this.pedir('gravar', { raiz_id: p.raiz_id, chave: p.caminho, url: p.origem.url, cabecalhos: p.origem.cabecalhos, tamanho: p.tamanho, sha256: p.sha256 }, c, PRAZO_GRAVAR_MS)
    if (!d.chave || !d.situacao || !d.modificado_em) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O agente respondeu incompleto.')
    if (!naPastaPedida(p.caminho, d.chave)) throw new ErroConector('ORIGEM_INDISPONIVEL', 'O agente respondeu com uma pasta que não foi a pedida.')
    // O arquivo entra no índice já (o `id_externo` é desta linha); a varredura do agente confirma depois.
    const linha = await this.banco(async (tx) => {
      await travarIndice(tx, this.conexao.escritorio_id)
      await gravarArquivos(tx, this.conexao.escritorio_id, this.dispositivoId, p.raiz_id, [{ chave: d.chave!, caminho: limpar(d.chave!), tamanho: p.tamanho, modificado_em: d.modificado_em!, sha256: p.sha256 }], null)
      const [l] = await tx`select * from agente_arquivo where dispositivo_id = ${this.dispositivoId} and raiz_id = ${p.raiz_id} and chave_sha256 = public.agente_hash_chave(${d.chave!}) and chave = ${d.chave!}`
      return l
    })
    return { item: item(linha), situacao: d.situacao }
  }
}

/** Liga o `agente_local` ao registro de conectores da BE-E2. */
export function ligarConectorDoAgente(portas: Portas) {
  registrarConector('agente_local', (conexao) => new ConectorAgenteLocal(portas, conexao))
}
