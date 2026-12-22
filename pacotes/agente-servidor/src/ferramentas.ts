import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  autorizar,
  bancoAtual,
  contextoAtual,
  ErroPermissao,
  ErroRegra,
  IdEsquema,
  nomeDoAtor,
  registrarEvento,
  Visao,
  type FerramentaTipada,
  type NomeTabela,
  type Registro,
} from '@heild/dominio'
import { codigoDe, hashDoCodigo, VALIDADE_CODIGO_MS } from './codigo.ts'
import { ONLINE_ATE_MS } from './comandos.ts'
import type { Raiz } from './protocolo.ts'

/**
 * As ferramentas da tela de Armazenamento para o servidor local: passam pelo executor como as
 * outras (idempotência, `validar_apenas`, evento na cadeia). Fora do MCP: vincular e revogar
 * um computador do escritório é gesto de pessoa (ARMAZENAMENTO 3.2).
 */

const PERMISSAO = 'armazenamento.configurar'
const PASTA_PADRAO = 'Heild/Recebidos'
const DISPOSITIVO = 'dispositivo_agente' as NomeTabela
const CODIGO = 'codigo_agente' as NomeTabela

type Linha = Registro & Record<string, unknown>

const Motivo = z.string().trim().min(3, 'Escreva o motivo (vai para o evento).').max(500)

const EntradaCodigo = z.object({ nome: z.string().trim().min(1).max(80).optional() }).strict()
const EntradaRevogar = z.object({ dispositivo_id: IdEsquema, motivo: Motivo.optional() }).strict()
const EntradaRaizes = z
  .object({
    dispositivo_id: IdEsquema,
    raizes: z
      .array(z.object({ caminho: z.string().min(1).max(1000), pastas_de_gravacao: z.array(z.string().min(1).max(300)).max(5).optional() }).strict())
      .max(20),
    canal_atualizacao: z.enum(['estavel', 'piloto']).optional(),
  })
  .strict()
const EntradaSaude = z.object({ dispositivo_id: IdEsquema.optional(), visao: Visao, limite: z.number().int().min(1).max(100).optional(), cursor: z.string().max(400).optional() }).strict()

/** A entrada chega também por `/v1/operacoes`: cada método confere a sua. */
function conferir<E extends z.ZodType>(esquema: E, valor: unknown): z.output<E> {
  const r = esquema.safeParse(valor ?? {})
  if (!r.success) throw new ErroRegra(`Entrada inválida: ${r.error.issues[0]?.path.join('.') || 'argumentos'}: ${r.error.issues[0]?.message}`, 'ENTRADA_INVALIDA')
  return r.data
}

function exigirPessoaQueConfigura() {
  const ctx = contextoAtual()
  const d = autorizar(ctx, PERMISSAO)
  if (!d.permitido) throw new ErroPermissao(PERMISSAO, d.motivo)
  if (ctx.ator.tipo !== 'pessoa') throw new ErroPermissao(PERMISSAO, 'Só uma pessoa da equipe administra o servidor do escritório.')
  return { ctx, usuarioId: ctx.ator.perfil.usuario_id, nome: nomeDoAtor(ctx.ator) }
}

function dispositivoAtivo(id: string): Linha {
  const d = bancoAtual().obter(DISPOSITIVO, id) as unknown as Linha | undefined
  if (!d) throw new ErroRegra('Não encontrei esse servidor neste escritório.', 'NAO_ENCONTRADO')
  if (d.revogado_em) throw new ErroRegra('Esse servidor já foi revogado; vincule de novo.', 'REGRA_DE_NEGOCIO')
  return d
}

/* ---------- Pastas ---------- */

const recusar = (caminho: string, motivo: string): never => {
  throw new ErroRegra(`Pasta recusada (${caminho}): ${motivo}.`, 'ENTRADA_INVALIDA')
}

/** Caminho absoluto, sem `..`, e nunca o disco inteiro. O agente confere de novo, no disco. */
export function normalizarRaiz(caminho: string, sistema: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(caminho)) recusar('…', 'tem caractere de controle')
  const windows = sistema === 'windows'
  const sep = windows ? '\\' : '/'
  const bruto = windows ? caminho.trim().replaceAll('/', '\\') : caminho.trim()
  let prefixo: string
  let resto: string
  if (windows) {
    const disco = /^([A-Za-z]):\\(.*)$/.exec(bruto)
    const rede = /^\\\\([^\\?.][^\\]*)\\([^\\]+)(.*)$/.exec(bruto)
    if (disco) {
      prefixo = `${disco[1].toUpperCase()}:\\`
      resto = disco[2]
    } else if (rede) {
      prefixo = `\\\\${rede[1]}\\${rede[2]}\\`
      resto = rede[3]
    } else return recusar(caminho, 'use o caminho completo, como D:\\Contabilidade ou \\\\servidor\\pasta')
  } else {
    if (!bruto.startsWith('/')) recusar(caminho, 'use o caminho completo, como /srv/contabilidade')
    prefixo = '/'
    resto = bruto.slice(1)
  }
  const partes = resto.split(sep).filter((p) => p !== '')
  if (partes.some((p) => p === '.' || p === '..')) recusar(caminho, 'não use "." nem ".."')
  if (!partes.length && !prefixo.startsWith('\\\\')) recusar(caminho, 'o disco inteiro não pode ser compartilhado; escolha uma pasta')
  return partes.length ? prefixo + partes.join(sep) : prefixo.slice(0, -1)
}

function normalizarGravacao(pasta: string): string {
  const partes = pasta.replaceAll('\\', '/').split('/').filter((p) => p !== '')
  // eslint-disable-next-line no-control-regex
  if (/^([A-Za-z]:|[\\/])/.test(pasta.trim()) || !partes.length || partes.some((p) => p === '.' || p === '..' || /[\u0000-\u001f:]/.test(p)))
    recusar(pasta, 'a pasta de gravação fica dentro da pasta compartilhada (ex.: Heild/Recebidos)')
  return partes.join('/')
}

export function montarRaizes(pedidas: z.output<typeof EntradaRaizes>['raizes'], anteriores: Raiz[], sistema: string, novoId = () => `rz_${randomUUID()}`): Raiz[] {
  const comparar = (c: string) => (sistema === 'windows' ? c.toLowerCase() : c)
  const sep = sistema === 'windows' ? '\\' : '/'
  const raizes = pedidas.map((p) => {
    const caminho = normalizarRaiz(p.caminho, sistema)
    const antes = anteriores.find((a) => comparar(a.caminho) === comparar(caminho))
    return { id: antes?.id ?? novoId(), caminho, pastas_de_gravacao: [...new Set((p.pastas_de_gravacao ?? antes?.pastas_de_gravacao ?? [PASTA_PADRAO]).map(normalizarGravacao))] }
  })
  for (const [i, a] of raizes.entries())
    for (const [j, b] of raizes.entries()) {
      if (i !== j && (comparar(b.caminho) === comparar(a.caminho) || comparar(b.caminho).startsWith(comparar(a.caminho) + sep)))
        recusar(b.caminho, `está repetida ou dentro de ${a.caminho}`)
    }
  return raizes
}

/* ---------- Operações ---------- */

export function operacoesDoAgente(segredo: () => string) {
  const agenteLocal = {
    gerarCodigo(argumentos: unknown) {
      const e = conferir(EntradaCodigo, argumentos)
      const quem = exigirPessoaQueConfigura()
      return bancoAtual().transacao((tx) => {
        const agora = Date.now()
        // Um código aberto por vez: gerar outro cancela o anterior.
        for (const c of tx.ler(CODIGO) as unknown as Linha[]) {
          if (!c.usado_em && !c.revogado_em && Date.parse(String(c.expira_em)) > agora) tx.gravar(CODIGO, { ...c, revogado_em: new Date(agora).toISOString() } as never)
        }
        const id = randomUUID()
        const quando = new Date(agora).toISOString()
        const expira_em = new Date(agora + VALIDADE_CODIGO_MS).toISOString()
        tx.gravar(CODIGO, {
          id,
          criado_em: quando,
          atualizado_em: quando,
          codigo_hash: hashDoCodigo(segredo(), codigoDe(segredo(), bancoAtual().escritorioId!, id)),
          expira_em,
          criado_por: quem.usuarioId,
          extras: e.nome ? { nome: e.nome } : null,
        } as never)
        registrarEvento(tx, quem.ctx, { nome: 'agente.codigo_gerado', ferramenta: 'agente.gerar_codigo', texto: `${quem.nome} gerou um código para vincular o servidor do escritório` })
        return { id }
      })
    },

    revogar(argumentos: unknown) {
      const e = conferir(EntradaRevogar, argumentos)
      const quem = exigirPessoaQueConfigura()
      const d = dispositivoAtivo(e.dispositivo_id)
      return bancoAtual().transacao((tx) => {
        tx.gravar(DISPOSITIVO, { ...d, revogado_em: new Date().toISOString(), revogado_por: quem.usuarioId } as never)
        registrarEvento(tx, quem.ctx, {
          nome: 'agente.revogado',
          ferramenta: 'agente.revogar',
          texto: `${quem.nome} revogou o agente do servidor "${d.nome}"${e.motivo ? `: ${e.motivo}` : ''}`,
          resultado_ref: d.id,
        })
        return { id: d.id }
      })
    },

    definirRaizes(argumentos: unknown) {
      const e = conferir(EntradaRaizes, argumentos)
      const quem = exigirPessoaQueConfigura()
      const d = dispositivoAtivo(e.dispositivo_id)
      const antes = (d.raizes ?? []) as Raiz[]
      const raizes = montarRaizes(e.raizes, antes, String(d.sistema))
      return bancoAtual().transacao((tx) => {
        tx.gravar(DISPOSITIVO, { ...d, raizes, raizes_versao: Number(d.raizes_versao) + 1, canal_atualizacao: e.canal_atualizacao ?? d.canal_atualizacao } as never)
        registrarEvento(tx, quem.ctx, {
          nome: 'armazenamento.raizes_definidas',
          ferramenta: 'armazenamento.raizes_definir',
          texto: `${quem.nome} definiu ${raizes.length === 1 ? '1 pasta compartilhada' : `${raizes.length} pastas compartilhadas`} no servidor "${d.nome}"`,
          argumentos_resumo: { pastas: raizes.map((r) => r.caminho) },
          resultado_ref: d.id,
        })
        return { id: d.id }
      })
    },
  }
  return {
    repositorio: agenteLocal,
    operacoes: (Object.keys(agenteLocal) as (keyof typeof agenteLocal)[]).map((metodo) => ({ nome: `agenteLocal.${metodo}`, metodo })),
  }
}

/* ---------- Ferramentas tipadas ---------- */

const escrita = (nome: string, metodo: string, descricao_modelo: string, entrada: z.ZodObject, erros: string[]): FerramentaTipada => ({
  tipo: 'escrita',
  nome,
  versao: 1,
  descricao_modelo,
  entrada,
  erros: erros as FerramentaTipada['erros'],
  exposta_mcp: false,
  chamada: (e) => ({ operacao: `agenteLocal.${metodo}`, argumentos: [e] }),
})

export const estaOnline = (d: Record<string, unknown>, agora = Date.now()) => !d.revogado_em && !!d.ultimo_contato_em && agora - Date.parse(String(d.ultimo_contato_em)) <= ONLINE_ATE_MS

export const ferramentasDoAgente: FerramentaTipada[] = [
  escrita('agente.gerar_codigo', 'gerarCodigo', 'Gera o código de uso único (1 hora) para instalar o agente no servidor do escritório.', EntradaCodigo, []),
  escrita('agente.revogar', 'revogar', 'Revoga o agente do servidor do escritório: o canal cai na hora e ele não entra mais.', EntradaRevogar, ['NAO_ENCONTRADO']),
  escrita('armazenamento.raizes_definir', 'definirRaizes', 'Define as pastas do servidor do escritório que a Heild indexa e onde pode gravar.', EntradaRaizes, ['NAO_ENCONTRADO']),
  {
    tipo: 'leitura',
    nome: 'agente.saude',
    versao: 1,
    descricao_modelo: 'Mostra os servidores do escritório vinculados: se estão ligados, a versão do agente, as pastas e os erros recentes.',
    entrada: EntradaSaude,
    erros: ['CURSOR_INVALIDO'],
    exposta_mcp: false,
    tabela: DISPOSITIVO,
    autorizar_com: 'conector.ver',
    alvo: () => ({}),
    filtros: (e) => {
      const id = (e as z.output<typeof EntradaSaude>).dispositivo_id
      return id ? [{ coluna: 'id', op: '=', valor: id }] : []
    },
    compacta: (d) => ({
      id: d.id,
      nome: d.nome,
      sistema: d.sistema,
      versao_agente: d.versao_agente,
      canal_atualizacao: d.canal_atualizacao,
      online: estaOnline(d),
      ultimo_contato_em: d.ultimo_contato_em,
      pareado_em: d.pareado_em,
      revogado_em: d.revogado_em,
      raizes: d.raizes,
      saude: d.saude,
    }),
  },
]
