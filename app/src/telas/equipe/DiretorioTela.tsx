import { UsersThreeIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useAcoesInternas } from '@/ambiente/interna'
import { useNavegacao } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { EstadoVazio } from '@/components/kit'
import { Busca } from '@/components/kit/pecas'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { CampoEscolha } from '@/components/ui/formulario'
import { rotuloSetor } from '@/dados/crm'
import { useTabela } from '@/nucleo/react'
import { extrasDaConta } from '@/nucleo/repositorios/equipe'
import type { SetorIntegrante } from '@/theme/tipos'
import { CartaoPessoa, type PessoaDoDiretorio } from './CartaoPessoa'

const LOTE = 60
const rotuloPapel = { administrador: 'Administrador', gestor: 'Gestor', colaborador: 'Membro' }
const nomeSetor = (s: string) => (s === 'financeiro_escritorio' ? 'Financeiro do escritório' : (rotuloSetor[s as SetorIntegrante] ?? s))
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')

/**
 * Quem está no diretório: as contas ativas, só com o que é de contato e de
 * organização. A lista é montada aqui, campo a campo, para nada restrito
 * (custo-hora, salário, horas, avaliações, exceções, carteira) ter como sair.
 */
export function useDiretorio(): PessoaDoDiretorio[] {
  const usuarios = useTabela('usuario')
  const vinculos = useTabela('vinculo_setor')
  return usuarios
    .filter((u) => u.situacao === 'ativo' && !u.arquivado_em)
    .map((u) => {
      const extras = extrasDaConta(u)
      return {
        id: u.id,
        nome: u.nome,
        email: u.email_login,
        papel: rotuloPapel[u.papel],
        cargo: u.cargo,
        setores: u.papel === 'administrador' ? ['Todos os setores'] : vinculos.filter((v) => v.usuario_id === u.id && !v.vigente_ate).map((v) => nomeSetor(v.setor_id)),
        telefone: extras.telefone,
        foto: extras.foto || undefined,
      }
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
}

/** A lista filtrada, sem estado de sessão: a tela e o UI Lab usam a mesma. */
export function ListaDiretorio({ pessoas, euId, onMensagem }: { pessoas: PessoaDoDiretorio[]; euId?: string; onMensagem?: (id: string) => void }) {
  const [busca, setBusca] = useState('')
  const [setor, setSetor] = useState('')
  const [teto, setTeto] = useState(LOTE)
  const setores = [...new Set(pessoas.flatMap((p) => p.setores))].filter((s) => s !== 'Todos os setores').sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const termo = semAcento(busca.trim())
  // Quem é Administrador aparece no filtro de qualquer setor: atende todos.
  const achadas = pessoas.filter((p) => (!setor || p.setores.includes(setor) || p.setores.includes('Todos os setores')) && (!termo || semAcento(`${p.nome} ${p.email} ${p.cargo ?? ''} ${p.papel} ${p.setores.join(' ')} ${p.telefone ?? ''}`).includes(termo)))

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Busca
          valor={busca}
          onMudar={(v) => {
            setBusca(v)
            setTeto(LOTE)
          }}
          rotulo="Buscar no diretório"
          placeholder="Nome, cargo, setor ou contato"
          className="h-10 grow basis-56 sm:max-w-sm"
        />
        <CampoEscolha
          rotulo="Filtrar por setor"
          valor={setor}
          onMudar={(v) => {
            setSetor(v)
            setTeto(LOTE)
          }}
          opcoes={[{ valor: '', rotulo: 'Todos os setores' }, ...setores.map((s) => ({ valor: s, rotulo: s }))]}
        />
        <span className="text-muted-foreground text-sm" role="status">
          {achadas.length.toLocaleString('pt-BR')} {achadas.length === 1 ? 'pessoa' : 'pessoas'}
        </span>
      </div>
      {!achadas.length ? (
        <EstadoVazio
          icone={UsersThreeIcon}
          titulo={pessoas.length ? 'Ninguém com esse filtro' : 'Ninguém na equipe ainda'}
          descricao={pessoas.length ? 'Tente outro nome ou setor.' : 'As pessoas aparecem aqui depois do primeiro acesso.'}
          acao={
            pessoas.length ? (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => {
                  setBusca('')
                  setSetor('')
                }}
              >
                Limpar o filtro
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] items-start gap-3">
          {achadas.slice(0, teto).map((p) => (
            <li key={p.id} className="min-w-0">
              <CartaoPessoa pessoa={p} voce={p.id === euId} onMensagem={onMensagem ? () => onMensagem(p.id) : undefined} />
            </li>
          ))}
        </ul>
      )}
      {achadas.length > teto && (
        <Button variant="ghost" size="sm" className="self-center rounded-full" onClick={() => setTeto((t) => t + LOTE)}>
          Mostrar mais ({(achadas.length - teto).toLocaleString('pt-BR')})
        </Button>
      )}
    </div>
  )
}

/** Comunicação interna › Diretório: a equipe, visível a todos. */
export function DiretorioTela() {
  const pessoas = useDiretorio()
  const { usuario } = useSessao()
  const acoes = useAcoesInternas()
  const { irPara } = useNavegacao()
  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-4 pt-1">
        <header className="min-w-0">
          <h1 className="text-2xl font-light tracking-tight sm:text-3xl">Diretório</h1>
          <p className="text-muted-foreground text-sm">A equipe do escritório e o contato de trabalho de cada um.</p>
        </header>
        <ListaDiretorio pessoas={pessoas} euId={usuario.id} onMensagem={(id) => irPara({ modulo: 'interna', aba: 'conversas', conversaInterna: acoes.pessoal(id) })} />
      </div>
    </AreaRolagem>
  )
}
