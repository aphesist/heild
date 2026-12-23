import type { Fotografia, Usuario } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { completarEquipe } from './equipe-base'

/**
 * Cenários da equipe no UI Lab (WF-EQUIPE): equipes de 1, 3, 15, 50 e 200
 * pessoas, nomes, cargos e e-mails extremos, e as contas em cada estado do
 * acesso. Tudo fictício. Nas telas reais (`cen:iN`), quem muda o tamanho da
 * equipe é o `cenarioEquipe`, no fim do arquivo.
 */
export const TAMANHOS_EQUIPE = [1, 3, 15, 50, 200] as const
export type TextoEquipe = 'curto' | 'longo' | 'muito-longo' | 'sem-espaco' | 'numeros'

export interface PessoaDoCenario {
  id: string
  nome: string
  email: string
  papel: string
  cargo?: string
  setores: string[]
  telefone?: string
  foto?: string
}

const NOMES = ['Ana Souza', 'Bruno Costa', 'Fernanda Lima', 'João Pereira', 'Lucas Prado', 'Marina Teixeira', 'Rafael Nunes', 'Sofia Ribeiro']
const CARGOS = ['Sênior', 'Pleno', 'Júnior', undefined]
const SETORES = ['Fiscal', 'DP', 'Contábil', 'Societário', 'BPO Financeiro', 'Notas', 'Consultoria', 'Gestão e Atendimento', 'Financeiro do escritório']
const PAPEIS = ['Membro', 'Membro', 'Gestor', 'Membro', 'Administrador']
const DOMINIO = 'contabilandrade.com.br'

const nomeDe = (texto: TextoEquipe, i: number) => {
  const base = NOMES[i % NOMES.length]
  if (texto === 'longo') return `${base} de Albuquerque Figueiredo`
  if (texto === 'muito-longo') return `${base} Maria das Dores de Albuquerque Figueiredo Sampaio e Vasconcelos Neto`
  if (texto === 'sem-espaco') return `${base.replace(/\s/g, '')}DeAlbuquerqueFigueiredoSampaioVasconcelos`
  return base
}
const cargoDe = (texto: TextoEquipe, i: number) => {
  if (texto === 'muito-longo') return 'Coordenação de obrigações acessórias, parcelamentos e atendimento ao cliente'
  if (texto === 'sem-espaco') return 'CoordenadoriaDeObrigaçõesAcessóriasEParcelamentos'
  return CARGOS[i % CARGOS.length]
}
const emailDe = (texto: TextoEquipe, i: number) => {
  const nome = NOMES[i % NOMES.length].split(' ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (texto === 'curto' || texto === 'numeros') return `${nome}${i || ''}@${DOMINIO}`
  return `${nome}.de.albuquerque.figueiredo.sampaio.vasconcelos${i || ''}@departamento-fiscal.${DOMINIO}`
}

export function pessoasDaEquipe(n: number, texto: TextoEquipe = 'curto'): PessoaDoCenario[] {
  return Array.from({ length: n }, (_, i) => {
    const papel = i === 0 ? 'Administrador' : PAPEIS[i % PAPEIS.length]
    return {
      id: `eq-${i}`,
      nome: nomeDe(texto, i),
      email: emailDe(texto, i),
      papel,
      cargo: cargoDe(texto, i),
      setores: papel === 'Administrador' ? ['Todos os setores'] : texto === 'muito-longo' ? SETORES : i % 7 === 6 ? [] : [SETORES[i % SETORES.length], ...(i % 3 === 0 ? [SETORES[(i + 1) % SETORES.length]] : [])],
      telefone: i % 4 === 3 ? undefined : texto === 'numeros' ? '+55 (11) 90000-0000 ramal 123456' : `(11) 90000-${String(1000 + i).slice(-4)}`,
    }
  })
}

/** Uma conta para o primeiro acesso e o cartão do código, do papel pedido. */
export function contaDoCenario(papel: 'administrador' | 'gestor' | 'colaborador', texto: TextoEquipe = 'curto') {
  return {
    id: 'eq-conta',
    nome: nomeDe(texto, 3),
    email: emailDe(texto, 3),
    papel,
    situacao: 'convidado' as const,
    vinculos: papel === 'administrador' ? [] : [{ setor: 'fiscal' as const, modo: papel === 'gestor' ? ('gestao' as const) : ('execucao' as const) }],
    excecoes: [],
    carteira: [],
    segundoFator: false,
    ultimoAcesso: 'aguardando o primeiro acesso',
  }
}

/** Códigos fictícios, só para desenhar o cartão no Lab. */
export const CODIGO_DE_EXEMPLO = 'DEMO-2345-6789'
export const CODIGOS_DE_EXEMPLO = ['AB23-CD45', 'EF67-GH89', 'JK23-LM45', 'NP67-QR89', 'ST23-UV45', 'WX67-YZ89', 'BC34-DE56', 'FG78-HJ92']

/* ---------- A equipe nas telas reais (`cen:iN`) ---------- */

const EU = 'u1'
const CARGOS_DO_CENARIO = ['Analista', 'Sênior', 'Pleno', 'Júnior', 'Coordenação de obrigações acessórias, parcelamentos e atendimento ao cliente']
const ESTADOS_DO_ACESSO = ['aguardando', 'vencido', 'bloqueado', 'sem_codigo'] as const

/**
 * De 1 a 200 contas ativas, sempre com a Fernanda Lima. Para menos gente, quem
 * sobra fica desativado, para o que já é dele continuar com nome. Nos volumes,
 * entram contas esperando o primeiro acesso em cada estado do código, gestores,
 * verificação em duas etapas e cargos e contatos extremos.
 */
export function cenarioEquipe(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined) return
  // Convite não é lista que cresce com o cenário: ficam os da semente (o genérico os copia e troca o tipo).
  const daEquipe = new Set(base.convite.filter((x) => x.tipo === 'usuario_escritorio').map((x) => x.id))
  foto.convite = [...foto.convite.filter((x) => x.tipo !== 'usuario_escritorio' && !daEquipe.has(x.id.split('~')[0])), ...base.convite.filter((x) => daEquipe.has(x.id)).map((x) => ({ ...x, escritorio_id: escritorioId }))]
  const n = Math.min(200, Math.max(1, c.itens))
  let ficam = 1
  for (const u of foto.usuario) {
    if (u.situacao !== 'ativo' || u.id === EU) continue
    if (ficam < n) ficam++
    else u.situacao = 'desativado'
  }
  const aguardando = Math.min(12, Math.floor(n / 10))
  const semConta = new Set(completarEquipe(foto, n + aguardando, c).slice(n))
  const longo = c.texto === 'longo' || c.texto === 'sem-espaco'
  const completos = c.opcionais !== 'ausentes'

  foto.usuario
    .filter((u) => u.id.startsWith('cn-u'))
    .forEach((u, i) => {
      if (longo) u.email_login = `pessoa${i}.de.albuquerque.figueiredo.sampaio.vasconcelos@departamento-fiscal.contabilandrade.com.br`
      u.cargo = completos ? CARGOS_DO_CENARIO[i % CARGOS_DO_CENARIO.length] : undefined
      if (semConta.has(u.id)) return aguardandoAcesso(foto, u, ESTADOS_DO_ACESSO[i % ESTADOS_DO_ACESSO.length], escritorioId)
      if (i % 8 === 3) {
        u.papel = 'gestor'
        const v = foto.vinculo_setor.find((x) => x.usuario_id === u.id)
        if (v) v.modo = 'gestao'
      }
      // Um gestor em cada três ainda sem a verificação: a lista mostra a pendência.
      u.segundo_fator = i % 8 === 3 ? i % 3 !== 0 : i % 4 === 0
      u.extras = {
        ...(completos && i % 5 !== 4 ? { telefone: c.valores === 'extremos' ? '+55 (11) 90000-0000 ramal 123456' : `(11) 90000-${String(2000 + i)}` } : {}),
        ...(u.segundo_fator ? { verificacao: { codigos: [], ligada_em: '2026-11-02T12:00:00.000Z' } } : {}),
      }
    })
  canaisDaEquipe(foto, base, escritorioId)
}

/**
 * Os canais (o Geral e um por setor) com a equipe já dentro, pela mesma regra
 * de `useSincronizarCanais`. Sem isto a comunicação interna inclui um por um ao
 * abrir, e com 200 pessoas a tela trava.
 */
function canaisDaEquipe(foto: Fotografia, base: Fotografia, escritorioId: string) {
  const canais = base.conversa_interna.filter((x) => x.tipo === 'canal_geral' || x.tipo === 'canal_setor')
  const idsDosCanais = new Set(canais.map((x) => x.id))
  const ativos = foto.usuario.filter((u) => u.situacao === 'ativo')
  const idsAtivos = new Set(ativos.map((u) => u.id))
  const setoresDe = new Map<string, Set<string>>()
  for (const v of foto.vinculo_setor) if (!v.vigente_ate) setoresDe.set(v.usuario_id, (setoresDe.get(v.usuario_id) ?? new Set()).add(v.setor_id))
  const quando = '2026-11-18T08:00:00.000Z'
  foto.conversa_interna = [...canais.map((x) => ({ ...x, escritorio_id: escritorioId })), ...foto.conversa_interna.filter((x) => !idsDosCanais.has(x.id) && !x.tipo.startsWith('canal'))]
  foto.participacao = [
    ...foto.participacao.filter((x) => !idsDosCanais.has(x.conversa_interna_id) && idsAtivos.has(x.usuario_id)),
    ...canais.flatMap((canal) =>
      ativos
        .filter((u) => canal.tipo === 'canal_geral' || u.papel === 'administrador' || setoresDe.get(u.id)?.has(canal.setor_id ?? ''))
        .map((u) => ({ id: `cn-pa-${canal.id}-${u.id}`, escritorio_id: escritorioId, criado_em: quando, atualizado_em: quando, conversa_interna_id: canal.id, usuario_id: u.id, entrou_em: quando, extras: { automatica: true } })),
    ),
  ]
}

/** Conta criada só com o e-mail, ainda sem primeiro acesso. */
function aguardandoAcesso(foto: Fotografia, u: Usuario, estado: (typeof ESTADOS_DO_ACESSO)[number], escritorioId: string) {
  u.situacao = 'convidado'
  u.nome = u.email_login
  u.cargo = undefined
  u.segundo_fator = false
  u.ultimo_acesso = 'aguardando o primeiro acesso'
  u.extras = { sem_nome: true, forma_criacao: 'codigo' }
  const pessoa = foto.pessoa.find((p) => p.id === u.pessoa_id)
  if (pessoa) pessoa.nome = u.email_login
  if (estado === 'sem_codigo') return
  const gerado = '2026-11-18T08:00:00.000Z'
  foto.convite.push({
    id: `cn-cv-${u.id}`,
    escritorio_id: escritorioId,
    criado_em: gerado,
    atualizado_em: gerado,
    tipo: 'usuario_escritorio',
    destino: u.email_login,
    papel_proposto: u.papel,
    expira_em: estado === 'vencido' ? '2026-11-17T12:00:00.000Z' : '2026-11-20T23:00:00.000Z',
    enviado_por: EU,
    extras: { forma: 'codigo', codigo_hash: 's-0', gerado_em: gerado, tentativas: 0, ...(estado === 'bloqueado' ? { bloqueado_ate: '2099-01-01T12:00:00.000Z' } : {}) },
  })
}
