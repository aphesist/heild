import type { Id, Usuario } from '../modelo/entidades'
import { ErroRegra } from '../permissoes/autorizar'
import { Repositorio, type OpcoesEscrita } from './repositorio'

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

/**
 * O repositório de contas passa pela mesma regra também nas portas que não usam
 * `antesDeAtualizar`: desfazer, mover, arquivar e desfazer a criação.
 */
export class RepositorioContas extends Repositorio<'usuario'> {
  private conferir(id: Id, depois: (antes: Usuario) => Usuario): Usuario | undefined {
    const antes = this.obter(id)
    return antes && regraDaConta(antes, depois(antes), this.banco().ler('usuario'))
  }

  /** Sair da lista de contas vale como desativar, para a regra. */
  private conferirSaida(id: Id) {
    this.conferir(id, (antes) => ({ ...antes, situacao: 'desativado' }))
  }

  override reverter(anterior: Usuario, op: OpcoesEscrita = {}): void {
    super.reverter(this.conferir(anterior.id, () => anterior) ?? anterior, op)
  }

  override mover<C extends keyof Usuario>(id: Id, campo: C, valor: Usuario[C], posicao?: number, op: OpcoesEscrita = {}): Usuario {
    this.conferir(id, (antes) => ({ ...antes, [campo]: valor }))
    return super.mover(id, campo, valor, posicao, op)
  }

  override arquivar(id: Id, op: OpcoesEscrita & { motivo?: string } = {}): Usuario {
    this.conferirSaida(id)
    return super.arquivar(id, op)
  }

  override desfazerCriacao(id: Id, op: OpcoesEscrita = {}): void {
    this.conferirSaida(id)
    super.desfazerCriacao(id, op)
  }
}
