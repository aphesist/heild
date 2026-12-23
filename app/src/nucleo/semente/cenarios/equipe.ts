/**
 * Cenários da equipe no UI Lab (WF-EQUIPE): equipes de 1, 3, 15, 50 e 200
 * pessoas, nomes, cargos e e-mails extremos, e as contas em cada estado do
 * acesso. Tudo fictício. A equipe é estrutura no cenário geral (não muda de
 * tamanho lá, para não mexer nas telas dos outros), então os volumes moram aqui.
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
