import { usePersistente } from '@/ambiente/loja'
import type { ArgumentoCartao } from '@/dados/tipos'
import type { SetorIntegrante } from '@/theme/tipos'

/**
 * Envio ao cliente por categoria (04, A.11; 02, adendo "Envio ao cliente"):
 * cada categoria de mensagem padronizada tem um de três modos. O cartão é o
 * padrão. A triagem conversando sai sem aprovação; o que não é padronizado
 * sempre pede aprovação. Uma configuração só, usada em Configurações ›
 * Integrantes e em CRM › Números.
 */
export type ModoEnvio = 'cartao' | 'automatico' | 'desligado'

export const rotuloModoEnvio: Record<ModoEnvio, string> = { cartao: 'Cartão', automatico: 'Automático', desligado: 'Desligado' }

export interface CategoriaEnvio {
  id: string
  /** `aviso`: o escritório manda quando algo acontece. `resposta`: o cliente pergunta. */
  grupo: 'aviso' | 'resposta'
  nome: string
  quando: string
  setor: SetorIntegrante
  /** A mensagem padronizada, com variáveis. */
  modelo: string
  anexo?: string
  /** Quando o que se manda é outro documento, não uma guia. */
  comDocumento?: { modelo: string; anexo: string }
}

/**
 * Perguntas frequentes: a resposta é o texto fixo e aprovado da base do setor,
 * sem dado do cliente. Se a resposta depende de dado dele, vale outra categoria.
 */
export const perguntasFrequentes: { id: string; pergunta: string; resposta: string; reconhece: RegExp }[] = [
  { id: 'segunda_via_boleto', pergunta: 'Como pego a segunda via do boleto de honorários?', resposta: 'A segunda via do boleto de honorários fica no app, em Financeiro › Boletos. Se preferir, respondemos com o PDF por aqui.', reconhece: /boleto.{0,30}(honor[áa]rio|mensalidade|contabilidade)|segunda via do boleto/i },
  { id: 'prazo_guias', pergunta: 'Quando recebo as guias do mês?', resposta: 'As guias do mês são enviadas até o dia 10, pelo app e por aqui. Avisamos se alguma depender de documento seu.', reconhece: /quando.{0,25}(receb|chega|mandam).{0,25}guia/i },
  { id: 'enviar_documentos', pergunta: 'Como envio os documentos do mês?', resposta: 'Os documentos do mês podem ser enviados pelo app, em Arquivos › Enviar, ou respondendo esta conversa com os arquivos.', reconhece: /(como|por onde).{0,20}(envio|mando|enviar|mandar).{0,30}(documento|nota|extrato)/i },
  { id: 'certidao_negativa', pergunta: 'Como consigo uma certidão negativa?', resposta: 'Pedimos a certidão negativa para você. Ela fica no app, em Arquivos › Certidões, assim que for emitida.', reconhece: /certid[ãa]o|\bcnd\b/i },
]

export const categoriasEnvio: CategoriaEnvio[] = [
  { id: 'guia_emitida', grupo: 'aviso', nome: 'Guia emitida', quando: 'a guia do cliente fica pronta', setor: 'fiscal', modelo: 'Oi, {nome}! A sua guia de {guia} de {competencia} está pronta: {valor}, vence em {vencimento}. Segue em anexo.', anexo: '{guia} {competencia}.pdf' },
  { id: 'documento_faltando', grupo: 'aviso', nome: 'Documento faltando', quando: 'falta algo para fechar o mês', setor: 'contabil', modelo: 'Oi, {nome}! Para fechar {competencia}, falta {documento}. Pode mandar por aqui mesmo.' },
  { id: 'prazo_chegando', grupo: 'aviso', nome: 'Prazo chegando', quando: 'faltam 2 dias para vencer', setor: 'fiscal', modelo: 'Oi, {nome}! Passando para lembrar: {guia} de {competencia} vence em {vencimento}.' },
  { id: 'tarefa_concluida', grupo: 'aviso', nome: 'Serviço concluído', quando: 'termina uma tarefa que o cliente acompanha', setor: 'societario', modelo: 'Oi, {nome}! {servico}: concluído. Os documentos estão no app.' },
  { id: 'admissao_feita', grupo: 'aviso', nome: 'Admissão feita', quando: 'o registro no eSocial é aceito', setor: 'dp', modelo: 'Oi, {nome}! A admissão de {funcionario} está feita, com início em {vencimento}.' },
  { id: 'resposta_guia', grupo: 'resposta', nome: 'Guia ou documento já emitido', quando: '“Pode mandar o DAS de novo?”', setor: 'fiscal', modelo: 'Oi, {nome}! Segue de novo a guia de {guia} de {competencia}, que vence em {vencimento}.', anexo: '{guia} {competencia}.pdf', comDocumento: { modelo: 'Oi, {nome}! Segue de novo: {documento}.', anexo: '{documento}.pdf' } },
  { id: 'resposta_prazo', grupo: 'resposta', nome: 'Data de vencimento', quando: '“Até quando pago o ISS?”', setor: 'fiscal', modelo: 'Oi, {nome}! {guia} de {competencia} vence em {vencimento}.' },
  { id: 'resposta_documento', grupo: 'resposta', nome: 'Documento recebido', quando: '“Chegou o extrato que mandei?”', setor: 'contabil', modelo: 'Oi, {nome}! Chegou sim: {documento}. Já está com o setor.' },
  { id: 'resposta_andamento', grupo: 'resposta', nome: 'Andamento de um serviço', quando: '“Como está a alteração contratual?”', setor: 'societario', modelo: 'Oi, {nome}! {servico} está em andamento. Aviso por aqui quando terminar.' },
  { id: 'resposta_factual', grupo: 'resposta', nome: 'Pergunta frequente', quando: '“Como envio os documentos do mês?”', setor: 'gestao_atendimento', modelo: '{resposta}' },
]

export type ConfigEnvio = Record<string, ModoEnvio>

/** Toda categoria começa no cartão. */
export const envioInicial: ConfigEnvio = Object.fromEntries(categoriasEnvio.map((c) => [c.id, 'cartao']))

export const CHAVE_ENVIO = 'crm.envio.categorias'
export const useEnvio = () => usePersistente<ConfigEnvio>(CHAVE_ENVIO, envioInicial)
export const modoDe = (cfg: ConfigEnvio, id: string): ModoEnvio => cfg[id] ?? 'cartao'

/** O que os argumentos do cartão carregam (a ação guardada; aprovar executa com eles). */
export interface ArgumentosEnvio {
  tipo: 'enviar_modelo'
  categoria: string
  conversa_id: string
  cliente_id: string
  nome: string
  guia?: string
  competencia?: string
  valor?: number
  vencimento?: string
  documento?: string
  servico?: string
  funcionario?: string
  /** Qual das perguntas frequentes; a resposta é o texto aprovado dela. */
  pergunta?: string
  canal: 'whatsapp' | 'email' | 'app'
}

const ddmm = (iso?: string) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : (iso ?? ''))
const brl = (v?: number) => (v === undefined ? '' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' '))

const respostaPronta = (id?: string) => perguntasFrequentes.find((x) => x.id === id)?.resposta ?? ''

const trocar = (t: string, a: Partial<ArgumentosEnvio>) =>
  t.replace(/\{(\w+)\}/g, (_m, k: string) => (k === 'valor' ? brl(a.valor) : k === 'vencimento' ? ddmm(a.vencimento) : k === 'resposta' ? respostaPronta(a.pergunta) : String((a as Record<string, unknown>)[k] ?? '')))

/** O modelo que vale: de guia ou de outro documento, conforme o que está no envio. */
const modeloDe = (a: ArgumentosEnvio) => {
  const c = categoriasEnvio.find((x) => x.id === a.categoria)
  return c?.comDocumento && !a.guia ? c.comDocumento : c
}

/** O texto puro que sai para o cliente, com os argumentos do cartão. */
export function textoDoEnvio(a: ArgumentosEnvio): string {
  const m = modeloDe(a)
  return m ? trocar(m.modelo, a) : ''
}
export function anexoDoEnvio(a: ArgumentosEnvio): string | undefined {
  const m = modeloDe(a)
  return m?.anexo ? trocar(m.anexo, a).replace(/\//g, '-') : undefined
}

/** Valores de exemplo, para mostrar como a mensagem sai. */
export const exemploEnvio: Omit<ArgumentosEnvio, 'categoria'> = { tipo: 'enviar_modelo', conversa_id: '', cliente_id: 'c2', nome: 'João', pergunta: 'enviar_documentos', guia: 'DAS', competencia: '10/2026', valor: 1284.1, vencimento: '2026-11-20', documento: 'o extrato do banco', servico: 'Alteração contratual', funcionario: 'Carla Dias', canal: 'whatsapp' }

/** As linhas do cartão: só o que a mensagem da categoria usa, cada valor editável no lugar. */
export function argumentosDoEnvio(args: ArgumentosEnvio, para: string): ArgumentoCartao[] {
  const cat = categoriasEnvio.find((x) => x.id === args.categoria)
  if (!cat) return [{ rotulo: 'Para', valor: para }]
  const m = modeloDe(args) ?? cat
  const usa = (k: string) => new RegExp(`\\{${k}\\}`).test(`${m.modelo} ${m.anexo ?? ''}`)
  return [
    { rotulo: 'Para', valor: para },
    ...(usa('resposta') ? [{ rotulo: 'Pergunta', valor: perguntasFrequentes.find((x) => x.id === args.pergunta)?.pergunta ?? '', campo: 'pergunta', bruto: args.pergunta, editavel: { tipo: 'escolha' as const, opcoes: perguntasFrequentes.map((x) => ({ valor: x.id, rotulo: x.pergunta })) } }] : []),
    ...(usa('guia') ? [{ rotulo: 'Guia', valor: args.guia!, campo: 'guia', bruto: args.guia, editavel: { tipo: 'escolha' as const, opcoes: ['DAS', 'ISS', 'ICMS', 'PIS/COFINS', 'FGTS', 'INSS'].map((v) => ({ valor: v, rotulo: v })) } }] : []),
    ...(usa('competencia') ? [{ rotulo: 'Competência', valor: args.competencia!, campo: 'competencia', bruto: args.competencia, editavel: { tipo: 'competencia' as const } }] : []),
    ...(usa('valor') ? [{ rotulo: 'Valor', valor: brl(args.valor), campo: 'valor', bruto: args.valor, editavel: { tipo: 'dinheiro' as const, min: 0.01 } }] : []),
    ...(usa('vencimento') ? [{ rotulo: cat.id === 'admissao_feita' ? 'Início' : 'Vencimento', valor: args.vencimento!.split('-').reverse().join('/'), campo: 'vencimento', bruto: args.vencimento, editavel: { tipo: 'data' as const } }] : []),
    ...(usa('documento') ? [{ rotulo: 'Documento', valor: args.documento!, campo: 'documento', bruto: args.documento, editavel: { tipo: 'texto' as const } }] : []),
    ...(usa('servico') ? [{ rotulo: 'Serviço', valor: args.servico!, campo: 'servico', bruto: args.servico, editavel: { tipo: 'texto' as const } }] : []),
    ...(usa('funcionario') ? [{ rotulo: 'Funcionário', valor: args.funcionario!, campo: 'funcionario', bruto: args.funcionario, editavel: { tipo: 'texto' as const } }] : []),
  ]
}
