import type { Usuario } from '../modelo/entidades'
import { ErroRegra } from '../permissoes/autorizar'

/**
 * O que a gravação de uma conta recusa, venha de que tela vier (Fundações 2.2
 * e 2.5): o escritório não fica sem Administrador ativo, e quem nunca fez o
 * primeiro acesso não vira "ativa" por uma edição. A ativação é do primeiro
 * acesso por código ou do aceite do convite (equipe.ts).
 */
export function regraDaConta(antes: Usuario, depois: Usuario, contas: Usuario[]): Usuario {
  const eraAdmin = antes.papel === 'administrador' && antes.situacao === 'ativo'
  const deixaDeSer = depois.papel !== 'administrador' || depois.situacao !== 'ativo'
  if (eraAdmin && deixaDeSer && !contas.some((u) => u.id !== antes.id && u.papel === 'administrador' && u.situacao === 'ativo')) {
    throw new ErroRegra('Este é o único Administrador ativo: dê o papel a outra pessoa antes.')
  }
  const nuncaEntrou = antes.situacao === 'convidado' || !!antes.extras?.sem_primeiro_acesso
  if (nuncaEntrou && depois.situacao === 'ativo') throw new ErroRegra('Esta pessoa ainda não fez o primeiro acesso: a conta só fica ativa quando ela entrar.')
  if (antes.situacao === 'convidado' && depois.situacao !== 'convidado') return { ...depois, extras: { ...depois.extras, sem_primeiro_acesso: true } }
  return depois
}
