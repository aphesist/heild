import { z } from 'zod'
import type { Tx } from '../banco.ts'
import { hashDe } from '../banco.ts'
import type { ContextoExec, Origem } from '../contexto.ts'
import type { PortaEventos } from '../eventos.ts'
import type { Contrato } from '../operarios/contrato.ts'
import { campoDeId, exigeCartaoSempre, metadadosDoCatalogo, type Ferramenta, type Nivel } from '../dominio.ts'
import { validador } from '../validadores/registro.ts'

/** O que um passo enxerga: a entrada, as saídas compactas dos passos anteriores e a memória (só leitura). */
export interface Estado<E = any> {
  readonly entrada: E
  readonly execucao: InfoExecucao
  readonly saidas: Readonly<Record<string, any>>
  readonly memoria: Readonly<Record<string, unknown>>
}

export interface InfoExecucao {
  id: string
  escritorio_id: string
  procedimento_id: string
  versao: number
  setor: string
  cliente_id: string | null
  tarefa_id: string | null
  origem: Origem
  responsavel_id: string | null
}

/** Facilidades de um passo determinístico: a transação (RLS do escritório) e o contexto do ator. */
export interface Facilidades {
  tx: Tx
  ctx: ContextoExec
  /**
   * Enfileira um job no pg-boss na MESMA transação do passo (some junto se o passo desfizer, como na
   * sombra). Para retomar trabalho mais tarde (ex.: a triagem que espera o expediente abrir).
   */
  enfileirar?: (fila: string, dados: object, opcoes?: { depois?: Date; singleton?: string }) => Promise<unknown>
  /** Para a operação que grava o próprio evento de dentro do passo (`desistirDaExecucaoParada`). */
  eventos?: PortaEventos
}

/** Cartão visual gerado pelo sistema (AGENTICO 8 e 13): o modelo nunca escreve tabela nem número. */
export type CartaoVisual =
  | { tipo: 'tabela'; titulo: string; colunas: string[]; linhas: (string | number)[][] }
  | { tipo: 'lista'; titulo: string; itens: string[] }
  | { tipo: 'aviso'; titulo: string; texto: string }

export interface ResumoParaIntegrante {
  titulo: string
  cartoes?: CartaoVisual[]
  dados?: Record<string, unknown>
}

export type Passo<E = any> =
  | { tipo: 'deterministico'; nome: string; executar: (s: Estado<E>, f: Facilidades) => unknown | Promise<unknown> }
  | {
      tipo: 'operario'
      nome: string
      contrato: Contrato
      /** Só isto vai ao modelo: contexto vazio, nada de histórico, memória ou transcript. */
      recebe: (s: Estado<E>) => unknown
      /** Pula o passo (sem modelo) quando o código já resolveu. */
      pular_se?: (s: Estado<E>) => boolean
    }
  | {
      tipo: 'validar'
      nome: string
      validadores: string[]
      /** Os dados que os validadores conferem (cada validador declara o esquema do que lê). */
      dados: (s: Estado<E>) => unknown
      /** Passo de operário cuja saída está sendo conferida (para escalar a ele). */
      sobre?: string
      /** `falhar`: erro de regra encerra (sem modelo). `escalar`: uma vez ao escritor, depois cartão "não consegui". */
      ao_falhar: 'falhar' | 'escalar'
    }
  | {
      tipo: 'aprovacao'
      nome: string
      ferramenta: string
      /**
       * `sempre`: cartão em qualquer caso. `por_regra`: cartão salvo se a lista do escritório liberar e a ferramenta deixar.
       * `por_categoria`: mensagem padronizada ao cliente; o escritório escolhe por categoria (subplano 02, "Envio ao
       * cliente: configurável por categoria"): cartão (padrão), envio automático ou desligado. Vale também para
       * ferramenta irreversível, porque quem libera é o Administrador, categoria por categoria.
       */
      exigida: 'sempre' | 'por_regra' | 'por_categoria'
      /** Com `por_categoria`: a categoria da mensagem (chave de `escritorio.configuracao.envio_ao_cliente`). */
      categoria?: string
      /** Com `por_categoria` em automático: esta mensagem, pelo conteúdo dela, ainda pede o cartão. Só aperta, nunca dispensa. */
      cartao_se?: (s: Estado<E>) => boolean
      /** Na hora de aprovar o cartão: por que ele não vale mais (o que ele mostra mudou), ou nulo. */
      ainda_vale?: (tx: Tx, s: Estado<E>, argumentos: Record<string, unknown>) => Promise<string | null>
      argumentos: (s: Estado<E>) => Record<string, unknown>
      /** Esquema dos argumentos (também valida a edição feita pela pessoa no cartão). */
      esquema: z.ZodType
      resumo: (s: Estado<E>) => string
      cartoes?: (s: Estado<E>) => CartaoVisual[]
      /**
       * Os campos que quem aprova pode mudar no cartão. Sem declarar, nenhum: mudar outro é `CAMPO_NAO_EDITAVEL`.
       * Declare só o que `revalidar` confere de novo e o que o efeito lê do cartão. O que diz sobre
       * quem ou o quê o ato recai (id, CNPJ, CPF, chave) não se declara. Mudar esta lista pede versão nova.
       */
      editaveis?: string[]
      /** Validadores que rodam de novo sobre os argumentos do cartão em toda decisão, com ou sem edição, e logo antes do ato. */
      revalidar?: string[]
      expira_horas?: number
      /** Pula o cartão quando o caminho do procedimento não passa por ele (o efeito ligado deve pular junto). */
      pular_se?: (s: Estado<E>) => boolean
    }
  | {
      tipo: 'externo'
      nome: string
      ferramenta: string
      conector: string
      metodo: string
      /** Passo de aprovação cujos argumentos aprovados são exatamente o que sai. */
      aprovacao: string
      /** Chave natural do efeito: a mesma chave nunca sai duas vezes, nem de outra execução. */
      chave: (s: Estado<E>) => string
      /** O que identifica, nos argumentos aprovados, o conteúdo que o órgão mostra (o hash do arquivo): diz de qual pedido é o envio achado. */
      marca?: (argumentos: any) => string
      /** Esquema da resposta do órgão: fora dele é `ESQUEMA_EXTERNO` (OWASP API10; 08, 2.5). */
      resultado: z.ZodObject
      /**
       * Até quando insistir com o órgão fora do ar (erro `INDISPONIVEL`). O passo volta em 5, 15 e
       * 60 minutos, e depois de hora em hora. Passado o prazo, o ato não sai mais (`PRAZO_ENCERRADO`), nem na
       * primeira tentativa. Sem o prazo, repete poucas vezes e falha, como qualquer outro erro.
       */
      esperar_ate?: (s: Estado<E>) => Date
      /** No modo sombra o órgão nunca é chamado: o que o passo devolve no lugar (marcado como sombra). */
      sombra?: (s: Estado<E>) => Record<string, unknown>
    }
  | {
      tipo: 'efeito'
      nome: string
      ferramenta: string
      /** Grava pelo `tx` do passo: efeito, evento, checkpoint e próximo job numa transação só. */
      executar: (s: Estado<E>, f: Facilidades) => Promise<{ dados: unknown; texto_evento: string }>
      /** Exigido quando a ferramenta pede aprovação: o passo de aprovação que a liberou. */
      aprovacao?: string
      /** O passo externo de que este efeito é só o recibo: feito aquele, grava-se mesmo que quem pediu tenha perdido o acesso. */
      registra?: string
      /** Pula o efeito (sem evento) quando o caminho do procedimento não passa por ele. */
      pular_se?: (s: Estado<E>) => boolean
    }
  | {
      tipo: 'concluir'
      nome: string
      saida: (s: Estado<E>) => unknown
      /** Devolve o resumo para acordar o integrante, ou null se não há nada a dizer. */
      acordar?: (s: Estado<E>) => ResumoParaIntegrante | null
    }

export interface GatilhoDeEvento<E> {
  evento: string
  /** Monta a entrada do procedimento a partir do evento (ou null: não é para este procedimento). */
  entrada: (evento: { id: string; cliente_id: string | null; argumentos_resumo: any; resultado_ref: string | null }) => E | null
  /** Checagem sem modelo (AGENTICO 12, encaixe 4): há trabalho? */
  condicao?: (tx: Tx, entrada: E) => Promise<boolean>
}

export interface DefinicaoProcedimento<E extends z.ZodObject = z.ZodObject> {
  id: string
  versao: number
  nome: string
  setor: string
  nivel_maximo: Nivel
  /** Operação de processo que expõe o procedimento (AGENTICO 2). */
  operacao: string
  descricao_modelo: string
  entrada: E
  saida: z.ZodType
  orcamento: { centavos: number; tokens: number }
  /** Chaves da memória do setor que a execução lê (congeladas na admissão). */
  memoria?: string[]
  /** Cliente do pedido (trava, autorização por carteira, contexto). */
  cliente: (entrada: z.infer<E>) => string | null
  passos: Passo<z.infer<E>>[]
  gatilho?: GatilhoDeEvento<z.infer<E>>
}

export interface Procedimento<E extends z.ZodObject = z.ZodObject> extends DefinicaoProcedimento<E> {
  hash: string
  /** Metadados para autorizar a operação de processo pela mesma função `autorizar`. */
  ferramenta: Ferramenta
}

/** Metadados de autorização de uma ferramenta citada num passo (catálogo do wireframe ou da B2). */
export type ResolverFerramenta = (nome: string) => Ferramenta | undefined

/**
 * Define um procedimento e confere as regras que o CI cobraria (AGENTICO 3 e 4.5). Recusa na hora:
 *  - entrada não estrita;
 *  - nome de passo repetido, `sobre`/`aprovacao` apontando para passo inexistente ou posterior;
 *  - validador não registrado;
 *  - efeito ou externo com ferramenta irreversível (ou `exige_aprovacao: sempre`) sem um passo de
 *    aprovação `sempre` da MESMA ferramenta antes dele. Nenhum ato que a regra exija aprovação
 *    pode sair de um procedimento sem cartão humano.
 */
export function definirProcedimento<E extends z.ZodObject>(d: DefinicaoProcedimento<E>, resolver: ResolverFerramenta = metadadosDoCatalogo): Procedimento<E> {
  const erros: string[] = []
  if (!/^[A-Z]{2,4}-[A-Z0-9-]+$/.test(d.id)) erros.push(`id fora do padrão do catálogo: ${d.id}`)
  if (!isStrict(d.entrada)) erros.push('a entrada precisa ser z.object(...).strict()')
  const nomes = new Map<string, number>()
  d.passos.forEach((p, i) => {
    if (nomes.has(p.nome)) erros.push(`passo repetido: ${p.nome}`)
    nomes.set(p.nome, i)
  })
  const antes = (nome: string, i: number) => nomes.has(nome) && nomes.get(nome)! < i
  d.passos.forEach((p, i) => {
    if (p.tipo === 'validar') {
      for (const v of p.validadores) if (!validador(v)) erros.push(`${p.nome}: validador não registrado ${v}`)
      if (p.sobre && (!antes(p.sobre, i) || d.passos[nomes.get(p.sobre)!]!.tipo !== 'operario')) erros.push(`${p.nome}: 'sobre' precisa ser um operário anterior`)
      if (p.ao_falhar === 'escalar' && !p.sobre) erros.push(`${p.nome}: escalar exige 'sobre'`)
    }
    if (p.tipo === 'aprovacao') {
      if (!resolver(p.ferramenta)) erros.push(`${p.nome}: ferramenta desconhecida ${p.ferramenta}`)
      for (const v of p.revalidar ?? []) if (!validador(v)) erros.push(`${p.nome}: validador não registrado ${v}`)
      for (const c of p.editaveis ?? []) if (campoDeId(c)) erros.push(`${p.nome}: ${c} é id, CNPJ, CPF ou chave, e a edição não muda sobre quem ou o quê o ato recai`)
      const f = resolver(p.ferramenta)
      if (f && exigeCartaoSempre(f) && p.exigida === 'por_regra') erros.push(`${p.nome}: ${p.ferramenta} exige aprovação sempre`)
      if (p.exigida === 'por_categoria' && !p.categoria) erros.push(`${p.nome}: aprovação por categoria sem a categoria`)
    }
    if (p.tipo === 'externo' || p.tipo === 'efeito') {
      const f = resolver(p.ferramenta)
      if (!f) erros.push(`${p.nome}: ferramenta desconhecida ${p.ferramenta}`)
      const ref = p.aprovacao
      const precisa = p.tipo === 'externo' || (f && (exigeCartaoSempre(f) || f.exige_aprovacao === 'se_integrante'))
      if (precisa) {
        const ap = ref ? d.passos[nomes.get(ref) ?? -1] : undefined
        if (!ref || !antes(ref, i) || !ap || ap.tipo !== 'aprovacao') erros.push(`${p.nome}: precisa de um passo de aprovação anterior`)
        else if (ap.ferramenta !== p.ferramenta) erros.push(`${p.nome}: a aprovação ${ref} é de outra ferramenta (${ap.ferramenta})`)
        else if (f && exigeCartaoSempre(f) && ap.exigida === 'por_regra') erros.push(`${p.nome}: ${p.ferramenta} é irreversível; a aprovação tem de ser 'sempre' ou por categoria`)
      }
    }
  })
  if (d.passos.at(-1)?.tipo !== 'concluir') erros.push('o último passo precisa ser concluir')
  if (erros.length) throw new Error(`Procedimento ${d.id} v${d.versao} inválido:\n- ${erros.join('\n- ')}`)

  const forma = {
    id: d.id,
    versao: d.versao,
    entrada: z.toJSONSchema(d.entrada),
    saida: z.toJSONSchema(d.saida),
    passos: descreverPassos(d.passos),
  }
  return {
    ...d,
    hash: hashDe(forma),
    ferramenta: { nome: d.operacao, modulo: 'painel', nivel: d.nivel_maximo, setor: d.setor },
  }
}

export function descreverPassos(passos: Passo[]) {
  return passos.map((p) => ({
    nome: p.nome,
    tipo: p.tipo,
    ...(p.tipo === 'operario' ? { contrato: `${p.contrato.id}@${p.contrato.versao}` } : {}),
    ...(p.tipo === 'validar' ? { validadores: p.validadores, ao_falhar: p.ao_falhar } : {}),
    ...(p.tipo === 'aprovacao' ? { ferramenta: p.ferramenta, exigida: p.exigida, ...(p.categoria ? { categoria: p.categoria } : {}) } : {}),
    ...(p.tipo === 'externo' ? { ferramenta: p.ferramenta, conector: `${p.conector}.${p.metodo}` } : {}),
    ...(p.tipo === 'efeito' ? { ferramenta: p.ferramenta } : {}),
  }))
}

function isStrict(o: z.ZodObject) {
  const js = z.toJSONSchema(o, { io: 'input' }) as { additionalProperties?: unknown }
  return js.additionalProperties === false
}
