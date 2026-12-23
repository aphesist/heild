import type { montador } from './comum'

/**
 * Contas de exemplo nos estados do acesso que o calendário não produz sozinho
 * (o "hoje" da demonstração é 18/11/2026): código vencido, código já usado e
 * convite vencido. Tudo fictício. Entra no fim da semente, para essas contas
 * não ganharem canal de conversa nem tempo de trabalho.
 */
export const CODIGO_VENCIDO_DE_DEMONSTRACAO = 'VENC-2345-6789'
export const CODIGO_USADO_DE_DEMONSTRACAO = 'USAD-2345-6789'

/** Resumo de apoio, síncrono: o da semente e o de quando não há contexto seguro. Recebe o código já sem hífens. */
export function resumoSimples(codigo: string): string {
  return `s-${new TextEncoder()
    .encode(codigo)
    .reduce((h, b) => Math.imul(h ^ b, 16777619) >>> 0, 2166136261)
    .toString(16)}`
}

const doCodigo = (codigo: string, gerado_em: string) => ({ forma: 'codigo', codigo_hash: resumoSimples(codigo.replace(/-/g, '')), gerado_em, tentativas: 0 })

export function sementeContasDeExemplo(add: ReturnType<typeof montador>['add']) {
  const conta = (id: string, nome: string, email: string, setor: string, extras: Record<string, unknown>) => {
    add('pessoa', { id: `pe-${id}`, nome, tipo: 'equipe' })
    add('identidade', { id: `id-${id}`, pessoa_id: `pe-${id}`, tipo: 'email', valor: email, principal: true, ativa: true })
    add('usuario', { id, pessoa_id: `pe-${id}`, nome, papel: 'colaborador', email_login: email, situacao: 'convidado', segundo_fator: false, ultimo_acesso: 'aguardando o primeiro acesso', preferencias: {}, extras })
    add('vinculo_setor', { id: `vs-${id}-${setor}`, usuario_id: id, setor_id: setor, modo: 'execucao', vigente_de: '2026-11-01' })
  }

  // Criada só com o e-mail; o código venceu sem ser usado.
  const julia = 'julia.ramos@contabilandrade.com.br'
  conta('u10', julia, julia, 'dp', { sem_nome: true, forma_criacao: 'codigo' })
  add('convite', { id: 'cv-julia', tipo: 'usuario_escritorio', destino: julia, papel_proposto: 'colaborador', expira_em: '2026-11-17T12:00:00.000Z', enviado_por: 'u1', extras: doCodigo(CODIGO_VENCIDO_DE_DEMONSTRACAO, '2026-11-15T12:00:00.000Z') })

  // Convite por e-mail que venceu sem resposta.
  const tiago = 'tiago.moraes@contabilandrade.com.br'
  conta('u11', 'Tiago Moraes', tiago, 'contabil', { forma_criacao: 'convite' })
  add('convite', { id: 'cv-tiago', tipo: 'usuario_escritorio', destino: tiago, papel_proposto: 'colaborador', setores_propostos: ['contabil'], expira_em: '2026-11-12T12:00:00.000Z', enviado_por: 'u1' })

  // O código com que Lucas entrou: tentar de novo responde "já usado".
  add('convite', { id: 'cv-lucas', tipo: 'usuario_escritorio', destino: 'lucas@contabilandrade.com.br', papel_proposto: 'colaborador', expira_em: '2026-11-06T12:00:00.000Z', aceito_em: '2026-11-04T13:00:00.000Z', enviado_por: 'u1', extras: doCodigo(CODIGO_USADO_DE_DEMONSTRACAO, '2026-11-04T12:00:00.000Z') })
}
