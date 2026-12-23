import type { Fotografia, Id } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { opcional, texto } from './fin-bpo'

/**
 * A equipe nos cenários de volume, num lugar só: o módulo que precisa de mais
 * gente chama `completarEquipe`, e o mesmo pedido dá sempre as mesmas pessoas
 * (ids `cn-u<n>`). "Tamanho" é o número de contas ativas. Só acrescenta: não
 * remove nem desativa ninguém, e não faz nada quando a equipe já tem o tamanho.
 * Devolve os ids das contas ativas, as da semente primeiro.
 */
const NOMES = ['Paulo Teixeira', 'Camila Rocha', 'Igor Menezes', 'Sofia Andrade', 'Tiago Barros', 'Larissa Campos', 'Murilo Freitas', 'Beatriz Nogueira', 'Diego Farias', 'Helena Prado']
const SETORES = ['fiscal', 'contabil', 'dp', 'societario', 'notas', 'gestao_atendimento', 'bpo_financeiro']

export function completarEquipe(foto: Fotografia, tamanho: number, c: Cenario = {}): Id[] {
  const ativos = foto.usuario.filter((u) => u.situacao === 'ativo').map((u) => u.id)
  if (ativos.length >= tamanho) return ativos
  const molde = foto.usuario.find((u) => u.papel === 'colaborador' && u.situacao === 'ativo') ?? foto.usuario[0]
  const moldePessoa = foto.pessoa.find((p) => p.id === molde.pessoa_id) ?? foto.pessoa[0]
  const existentes = new Set(foto.usuario.map((u) => u.id))
  for (let i = ativos.length; ativos.length < tamanho; i++) {
    const id = `cn-u${i}`
    if (existentes.has(id)) continue
    const nome = texto(c, `${NOMES[i % NOMES.length]}${i >= NOMES.length * 2 ? ` ${Math.floor(i / NOMES.length)}` : ''}`, i)
    foto.pessoa.push({ ...moldePessoa, id: `pe-${id}`, nome, tipo: 'equipe' })
    foto.usuario.push({ ...molde, id, pessoa_id: `pe-${id}`, nome, email_login: `pessoa${i}@contabilandrade.com.br`, situacao: 'ativo', papel: 'colaborador', cargo: opcional(c, 'Analista') ?? undefined, segundo_fator: false, extras: {} })
    foto.vinculo_setor.push({ ...foto.vinculo_setor[0], id: `vs-${id}`, usuario_id: id, setor_id: SETORES[i % SETORES.length], modo: 'execucao', vigente_ate: null })
    ativos.push(id)
  }
  return ativos
}
