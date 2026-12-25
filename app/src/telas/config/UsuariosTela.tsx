import { SemQuebra } from '@/lib/siglas'
import { ArrowCounterClockwiseIcon, EyeIcon, KeyIcon, ShieldCheckIcon, UserPlusIcon, UsersThreeIcon, XIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { useEscritorioCfg } from '@/ambiente/configuracoes'
import { salvarContas, useContas, useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Caixa, TituloBloco } from '@/components/compostos/blocos'
import { EstadoVazio, useConfirmar } from '@/components/kit'
import { Busca } from '@/components/kit/pecas'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Campo, CampoTexto, GavetaFormulario, Segmentado } from '@/components/ui/formulario'
import { telasSistema, type Papel, type UsuarioCfg, type Vinculo } from '@/dados/configuracoes'
import { modelosPapel } from '@/dados/implantacao'
import { agoraDemo } from '@/dados/timesheet-tempo'
import { cn } from '@/lib/utils'
import type { Convite } from '@/nucleo/modelo/entidades'
import { useEscritorio, useTabela } from '@/nucleo/react'
import { repos } from '@/nucleo/repositorios'
import { cancelarContaPendente, conferirVoltaDoCodigo, codigoVigente, criarContaComCodigo, ehConviteDeCodigo, estadoDoCodigo, exigeSegundoFator, extrasDaConta, gerarCodigoAcesso, reativarConta, revogarCodigoAcesso, type CodigoGerado } from '@/nucleo/repositorios/equipe'
import type { SetorIntegrante } from '@/theme/tipos'
import { CabecalhoConfig } from './EscritorioTela'
import { CartaoCodigoAcesso, quandoCompleto, SeloAcesso, venceu, type EstadoAcesso } from './equipe-codigo'
import { descricaoDoPapel, EditorVinculos, FichaPessoa, nomeSetor, rotuloPapel, textoDosSetores } from './equipe-ficha'
import { perfilApoio } from './usuarios-s09'
import { useFimDaEspera } from '@/telas/login/fim-da-espera'
import { comMilhar, plural } from '@/lib/plural'

const LOTE = 50

/**
 * Configurações › Equipe (Fundações 2.2 a 2.5, 3 e o adendo "contas da
 * equipe"): quem entra, com que papel, em que setores, com que exceções por
 * tela e, com a carteira ligada, que clientes vê. A conta nasce por convite
 * por e-mail ou criada na mão, com um código de acesso de 48 horas.
 */
export function UsuariosTela() {
  // As contas moram no banco (usuário, vínculos, exceções, carteira): mudar aqui muda o que a pessoa vê.
  const usuarios = useContas()
  const linhas = useTabela('usuario')
  const loja = useLoja()
  const [escritorio] = useEscritorioCfg()
  const politica = useEscritorio()?.configuracao.segundo_fator
  const { usuario } = useSessao()
  const confirmar = useConfirmar()
  // Convites são a entidade `convite` (01, 2.4): reenviar renova os 7 dias; cancelar exclui (com desfazer).
  const convitesBanco = useTabela('convite')
  // numero: teto do plano, gravado por nós
  const limite = Number(useTabela('assinatura').find((a) => a.dono_tipo === 'escritorio')?.limites.usuarios ?? 0)
  const convites = convitesBanco.filter((c) => c.tipo === 'usuario_escritorio' && !ehConviteDeCodigo(c) && !c.aceito_em && !c.recusado_em)
  useFimDaEspera(convitesBanco.map((c) => (c.extras as { bloqueado_ate?: string | null } | undefined)?.bloqueado_ate))
  const [convidando, setConvidando] = useState(false)
  const [criando, setCriando] = useState(false)
  const [gerado, setGerado] = useState<CodigoGerado | null>(null)
  const [gerando, setGerando] = useState(false)
  const [ficha, setFicha] = useState<string | null>(null)
  const [vendo, setVendo] = useState<UsuarioCfg | null>(null)
  const [mostrarInativos, setMostrarInativos] = useState(false)
  const [busca, setBusca] = useState('')
  const [teto, setTeto] = useState(LOTE)

  const extras = (u: UsuarioCfg) => extrasDaConta(linhas.find((l) => l.id === u.id))
  const nomeDe = (u: UsuarioCfg) => (extras(u).sem_nome ? u.email : u.nome)
  const salvar = (u: UsuarioCfg) => salvarContas(usuarios.map((x) => (x.id === u.id ? u : x)))
  const mudarConta = (u: UsuarioCfg) => {
    try {
      salvar(u)
    } catch (e) {
      loja.toastErro(e instanceof Error ? e.message : String(e))
    }
  }
  const avisar = (e: unknown) => loja.toastErro(e instanceof Error ? e.message : String(e))
  const tentar = (fazer: () => void) => {
    try {
      fazer()
    } catch (e) {
      avisar(e)
    }
  }

  /* ---------- Quem ainda não entrou ---------- */

  /** Contas aguardando o primeiro acesso por código (as de convite por e-mail aparecem pelo convite). */
  const porCodigo = usuarios.filter((u) => u.situacao === 'convidado' && !convites.some((c) => c.destino === u.email))
  const acessoDe = (u: UsuarioCfg): { estado: EstadoAcesso; codigo?: Convite } => {
    if (u.situacao !== 'convidado') return { estado: 'ativa' }
    const c = codigoVigente(convitesBanco, u.email)
    return c ? { estado: estadoDoCodigo(c), codigo: c } : { estado: 'sem_codigo' }
  }

  const gerarOutro = async (u: { id: string; email: string }, estado: EstadoAcesso) => {
    if (estado === 'aguardando' && !(await confirmar({ titulo: `Gerar outro código para ${u.email}?`, descricao: 'O código que você entregou deixa de valer na hora.', acao: 'Gerar outro' }))) return
    try {
      setGerando(true)
      setGerado(await gerarCodigoAcesso(u.id))
    } catch (e) {
      avisar(e)
    } finally {
      setGerando(false)
    }
  }

  const cancelarPorCodigo = async (u: UsuarioCfg) => {
    if (!(await confirmar({ titulo: `Cancelar a conta de ${u.email}?`, descricao: 'O código deixa de funcionar na hora. A conta fica desativada.', acao: 'Cancelar conta', perigo: true }))) return
    try {
      loja.fazerComDesfazer('equipe/conta/cancelar', `Conta de ${u.email} cancelada.`, () => cancelarContaPendente(u.id), { conferir: () => conferirVoltaDoCodigo(u.id, 'desativado') })
      setFicha(null)
    } catch (e) {
      avisar(e)
    }
  }

  const revogar = async (u: UsuarioCfg) => {
    if (!(await confirmar({ titulo: `Revogar o código de ${u.email}?`, descricao: 'O código deixa de funcionar na hora. A conta continua aguardando o primeiro acesso, até você gerar outro.', acao: 'Revogar código', perigo: true }))) return
    try {
      loja.fazerComDesfazer('equipe/codigo/revogar', `Código de ${u.email} revogado.`, () => revogarCodigoAcesso(u.id), { conferir: () => conferirVoltaDoCodigo(u.id, 'convidado') })
    } catch (e) {
      avisar(e)
    }
  }

  const reativar = (u: UsuarioCfg) =>
    tentar(() => {
      const situacao = reativarConta(u.id)
      loja.toast(situacao === 'ativo' ? `Conta de ${nomeDe(u)} reativada.` : `${u.email} volta a aguardar o primeiro acesso: gere um código.`)
    })

  const reenviar = (c: Convite) => {
    try {
      repos.convites.atualizar(c.id, { expira_em: new Date(Date.parse(agoraDemo()) + 7 * 86_400_000).toISOString() }, { texto: `Reenviou o convite para ${c.destino}` })
      loja.toast(`Convite reenviado para ${c.destino}; vale por mais 7 dias.`)
    } catch (e) {
      avisar(e)
    }
  }

  const cancelarConvite = async (c: Convite) => {
    if (!(await confirmar({ titulo: `Cancelar o convite de ${c.destino}?`, descricao: 'O link deixa de funcionar na hora. A conta convidada fica desativada.', acao: 'Cancelar convite', perigo: true }))) return
    try {
      loja.fazerComDesfazer('equipe/convite/cancelar', `Convite de ${c.destino} cancelado.`, () => {
        repos.convites.excluir(c.id, { texto: `Cancelou o convite de ${c.destino}` })
        const u = usuarios.find((x) => x.email === c.destino && x.situacao === 'convidado')
        if (u) mudarConta({ ...u, situacao: 'desativado', ultimoAcesso: 'convite cancelado' })
      })
      setFicha(null)
    } catch (e) {
      avisar(e)
    }
  }

  /* ---------- Quem já entra ---------- */

  const termo = busca.trim().toLocaleLowerCase('pt-BR')
  const pessoas = usuarios
    .filter((u) => u.situacao !== 'convidado' && (mostrarInativos || u.situacao !== 'desativado'))
    .filter((u) => !termo || `${u.nome} ${u.email} ${textoDosSetores(u)} ${rotuloPapel[u.papel]}`.toLocaleLowerCase('pt-BR').includes(termo))
  const ativos = usuarios.filter((u) => u.situacao === 'ativo').length
  const temPendentes = convites.length > 0 || porCodigo.length > 0
  const conta = usuarios.find((u) => u.id === ficha)

  const acessoNaFicha = (u: UsuarioCfg) => {
    const convite = convites.find((c) => c.destino === u.email)
    if (convite)
      return (
        <div className="bg-raised shadow-contorno flex min-w-0 flex-col gap-2 rounded-lg p-4 text-sm">
          <p className="text-pretty"><SemQuebra>Convite por e-mail</SemQuebra> {venceu(convite.expira_em) ? `venceu em ${quandoCompleto(convite.expira_em)}` : `vale até ${quandoCompleto(convite.expira_em)}`}.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => reenviar(convite)}>
              Reenviar convite
            </Button>
            <Button type="button" size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={() => void cancelarConvite(convite)}>
              Cancelar convite
            </Button>
          </div>
        </div>
      )
    const a = acessoDe(u)
    return (
      <div className="flex flex-col gap-2">
        <CartaoCodigoAcesso email={u.email} estado={a.estado} expiraEm={a.codigo?.expira_em} liberaEm={(a.codigo?.extras as { bloqueado_ate?: string } | undefined)?.bloqueado_ate} gerando={gerando} onGerar={() => void gerarOutro(u, a.estado)} onRevogar={() => void revogar(u)} />
        <Button type="button" size="sm" variant="ghost" className="text-muted-foreground w-fit rounded-full" onClick={() => void cancelarPorCodigo(u)}>
          <XIcon /> Cancelar conta
        </Button>
      </div>
    )
  }

  return (
    <AreaRolagem className="h-full px-4 pe-pagina sm:px-5">
      <div className="pagina flex flex-col gap-4 pt-1">
        <CabecalhoConfig
          titulo="Equipe"
          sub={`${plural(ativos, 'ativo', 'ativos')}${limite ? ` · o plano inclui ${limite}` : ''} · carteira de clientes ${escritorio.carteiraLigada ? 'ligada' : 'desligada'}`}
          acao={
            <div className="flex flex-wrap items-center gap-2">
              {limite > 0 && ativos > limite && <Badge variant="destaque">{ativos - limite} acima do plano</Badge>}
              <Button size="sm" variant="outline" className="rounded-full" onClick={() => setCriando(true)}>
                <KeyIcon /> Criar com código
              </Button>
              <Button size="sm" className="rounded-full" onClick={() => setConvidando(true)}>
                <UserPlusIcon /> Convidar
              </Button>
            </div>
          }
        />

        {temPendentes && (
          <Caixa data-bloco="pendentes">
            <TituloBloco descricao="O código de acesso vale 48 horas; o convite por e-mail, 7 dias.">Aguardando o primeiro acesso</TituloBloco>
            <ul className="divide-border/70 flex flex-col divide-y">
              {porCodigo.map((u) => {
                const a = acessoDe(u)
                const prazo = a.codigo ? (venceu(a.codigo.expira_em) ? `venceu em ${quandoCompleto(a.codigo.expira_em)}` : `vale até ${quandoCompleto(a.codigo.expira_em)}`) : 'não gerado'
                return (
                  <li key={u.id} data-codigo={u.email} data-estado={a.estado} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3 first:pt-0 last:pb-0">
                    <Pessoa nome={u.email} detalhe={`${rotuloPapel[u.papel]} · ${textoDosSetores(u)}`} quando={`código ${prazo}`} onAbrir={() => setFicha(u.id)} />
                    <SeloAcesso estado={a.estado} />
                    <span className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" className="rounded-full" disabled={gerando} onClick={() => void gerarOutro(u, a.estado)}>
                        {a.estado === 'sem_codigo' ? 'Gerar código' : 'Gerar outro'}
                      </Button>
                      {a.codigo && a.estado !== 'vencido' && (
                        <Button size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={() => void revogar(u)}>
                          Revogar
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={() => void cancelarPorCodigo(u)}>
                        <XIcon /> Cancelar
                      </Button>
                    </span>
                  </li>
                )
              })}
              {convites.map((c) => {
                const vencido = venceu(c.expira_em)
                const u = usuarios.find((x) => x.email === c.destino && x.situacao === 'convidado')
                const setores = (c.setores_propostos ?? []).map((x) => nomeSetor(x as SetorIntegrante)).join(', ')
                return (
                  <li key={c.id} data-convite={c.destino} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3 first:pt-0 last:pb-0">
                    <Pessoa nome={c.destino} detalhe={`${c.papel_proposto ? rotuloPapel[c.papel_proposto] : 'Membro'} · ${setores || (c.papel_proposto === 'administrador' ? 'todos os setores' : 'sem setor')}`} quando={`convite por e-mail ${vencido ? 'vencido' : `vale até ${quandoCompleto(c.expira_em)}`}`} onAbrir={u ? () => setFicha(u.id) : undefined} />
                    {vencido ? <Badge variant="erro">Convite vencido</Badge> : <Badge variant="destaque">Aguardando primeiro acesso</Badge>}
                    <span className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" className="rounded-full" onClick={() => reenviar(c)}>
                        Reenviar
                      </Button>
                      <Button size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={() => void cancelarConvite(c)}>
                        <XIcon /> Cancelar
                      </Button>
                    </span>
                  </li>
                )
              })}
            </ul>
          </Caixa>
        )}

        <Caixa data-bloco="pessoas">
          <TituloBloco
            acao={
              <Button data-leitura-livre size="sm" variant="ghost" className="rounded-full" onClick={() => setMostrarInativos((v) => !v)}>
                {mostrarInativos ? 'Esconder desativados' : 'Mostrar desativados'}
              </Button>
            }
          >
            Pessoas
          </TituloBloco>
          {(usuarios.length > 8 || busca) && (
            <Busca
              valor={busca}
              onMudar={(v) => {
                setBusca(v)
                setTeto(LOTE)
              }}
              rotulo="Buscar pessoa"
              placeholder="Nome, e-mail ou setor"
              className="max-w-sm"
            />
          )}
          {!pessoas.length && <EstadoVazio compacto icone={UsersThreeIcon} titulo={termo ? `Ninguém com “${busca.trim()}”` : 'Ninguém entrou ainda'} descricao={termo ? 'Confira o nome ou o setor.' : 'Convide por e-mail ou crie a conta com um código.'} />}
          <ul className="divide-border/70 flex flex-col divide-y">
            {pessoas.slice(0, teto).map((u) => {
              const pendencia = u.situacao === 'ativo' && !u.segundoFator && exigeSegundoFator(u.papel, politica)
              return (
                <li key={u.id} data-pessoa={u.email} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3', u.situacao === 'desativado' && 'text-muted-foreground grayscale')}>
                  <Pessoa
                    nome={nomeDe(u)}
                    foto={extras(u).foto}
                    detalhe={[textoDosSetores(u), u.excecoes.length ? `${plural(u.excecoes.length, 'exceção', 'exceções')}` : ''].filter(Boolean).join(' · ')}
                    quando={u.ultimoAcesso}
                    onAbrir={() => setFicha(u.id)}
                    selos={
                      <>
                        <Badge variant={u.papel === 'administrador' ? 'default' : 'outline'}>{rotuloPapel[u.papel]}</Badge>
                        {u.situacao === 'bloqueado' && <Badge variant="erro">bloqueado</Badge>}
                        {u.situacao === 'desativado' && <Badge variant="neutro">desativado</Badge>}
                        {pendencia && <Badge variant="destaque">Verificação pendente</Badge>}
                        {u.segundoFator && <ShieldCheckIcon className="text-success size-4 shrink-0" aria-label="verificação em duas etapas ligada" />}
                      </>
                    }
                  />
                  <span className="flex gap-1">
                    {u.papel !== 'administrador' && u.situacao === 'ativo' && (
                      <Button data-leitura-livre size="sm" variant="ghost" className="rounded-full" onClick={() => setVendo(u)}>
                        <EyeIcon /> O que vê
                      </Button>
                    )}
                    {u.situacao === 'desativado' && (
                      <Button size="sm" variant="ghost" className="rounded-full" onClick={() => reativar(u)}>
                        <ArrowCounterClockwiseIcon /> Reativar
                      </Button>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
          {pessoas.length > teto && (
            <Button data-leitura-livre size="sm" variant="ghost" className="self-start rounded-full" onClick={() => setTeto((t) => t + LOTE)}>
              Mostrar mais ({comMilhar(pessoas.length - teto)})
            </Button>
          )}
        </Caixa>
      </div>

      {convidando && (
        <Convidar
          existentes={usuarios}
          onFechar={() => setConvidando(false)}
          onConvidar={(u) => {
            try {
              salvarContas([u])
              repos.convites.criar({ tipo: 'usuario_escritorio', destino: u.email, papel_proposto: u.papel, setores_propostos: u.vinculos.map((v) => v.setor), expira_em: new Date(Date.parse(agoraDemo()) + 7 * 86_400_000).toISOString(), enviado_por: usuario.id }, { texto: `Convidou ${u.email}` })
              loja.toast(`Convite enviado para ${u.email}. Vale 7 dias.`)
            } catch (e) {
              avisar(e)
            }
            setConvidando(false)
          }}
        />
      )}
      {criando && (
        <CriarComCodigo
          existentes={usuarios}
          onFechar={() => setCriando(false)}
          onCriado={(g) => {
            setCriando(false)
            setGerado(g)
          }}
        />
      )}
      {conta && !gerado && <FichaPessoa key={conta.id} u={conta} acesso={conta.situacao === 'convidado' ? acessoNaFicha(conta) : undefined} onSalvar={salvar} onFechar={() => setFicha(null)} />}
      {gerado && <DialogoCodigo key={gerado.codigo} gerado={gerado} gerando={gerando} onGerar={() => void gerarOutro({ id: gerado.usuarioId, email: gerado.email }, 'vencido')} onFechar={() => setGerado(null)} />}
      {vendo && <OQueVe u={vendo} onFechar={() => setVendo(null)} />}
    </AreaRolagem>
  )
}

/** A pessoa na linha: avatar, nome, selos e detalhe; a área toda abre a ficha. */
function Pessoa({ nome, foto, detalhe, quando, selos, onAbrir }: { nome: string; foto?: string; detalhe: string; /** Validade ou último acesso: nunca se corta. */ quando?: string; selos?: React.ReactNode; onAbrir?: () => void }) {
  return (
    <span className="relative flex min-w-0 grow basis-56 items-center gap-3 pointer-coarse:min-h-11">
      <Avatar nome={nome} foto={foto} />
      <span className="@container min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {onAbrir ? (
            // O botão cobre o bloco inteiro (after), sem aninhar os selos dentro dele. No toque ele segue
            // estático, para a área continuar sendo a do bloco, e não só a do nome.
            <button type="button" onClick={onAbrir} title={nome} className="max-w-full cursor-pointer text-left text-sm font-medium underline-offset-2 after:absolute after:inset-0 hover:underline pointer-coarse:static">
              <span className="block truncate">{nome}</span>
            </button>
          ) : (
            <span className="max-w-full truncate text-sm font-medium" title={nome}>
              {nome}
            </span>
          )}
          {selos}
        </span>
        {/* Estreito, são duas linhas; largo, uma. Só o que vem antes da data pode ser cortado: a data
            quebra a linha, sem passar por cima do que está ao lado. */}
        <span className="text-muted-foreground flex min-w-0 flex-col text-xs @md:flex-row @md:gap-x-1">
          <span className="min-w-0 truncate" title={detalhe}>
            {detalhe}
          </span>
          {quando && <span className="min-w-0 [overflow-wrap:anywhere] @md:max-w-3/5 @md:shrink-0 @md:before:mr-1 @md:before:content-['·']">{quando}</span>}
        </span>
      </span>
    </span>
  )
}

/** O código recém-gerado: a única vez em que ele aparece. */
function DialogoCodigo({ gerado, gerando, onGerar, onFechar }: { gerado: CodigoGerado; gerando: boolean; onGerar: () => void; onFechar: () => void }) {
  const confirmar = useConfirmar()
  const fecharSemEntregar = async () => {
    if (await confirmar({ titulo: 'Fechar o código?', descricao: 'Ele não aparece de novo: se ainda não entregou, será preciso gerar outro.', acao: 'Fechar o código' })) onFechar()
  }
  return (
    <Dialog open onOpenChange={(v) => !v && void fecharSemEntregar()}>
      {/* Clicar fora não fecha: o código não volta. */}
      <DialogContent className="bg-surface sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Entregue o código de acesso</DialogTitle>
          <DialogDescription>A pessoa escolhe “Primeiro acesso com código” na tela de entrada e digita o e-mail e este código.</DialogDescription>
        </DialogHeader>
        <CartaoCodigoAcesso email={gerado.email} estado="aguardando" codigo={gerado.codigo} expiraEm={gerado.expiraEm} gerando={gerando} onGerar={onGerar} />
        <DialogFooter>
          <Button type="button" className="rounded-full" onClick={onFechar}>
            Já entreguei
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Modelo, papel e setores: o que o convite e a criação com código pedem. */
function CamposDoPapel({ papel, vinculos, modelo, onModelo, onPapel, onVinculos, erroSetores }: { papel: Papel; vinculos: Vinculo[]; modelo: string; onModelo: (id: string) => void; onPapel: (p: Papel) => void; onVinculos: (v: Vinculo[]) => void; erroSetores?: string }) {
  return (
    <>
      <Campo rotulo="Começar de um modelo (opcional)" ajuda="Recepção, Supervisão e Direção são papéis, não abas (E-05). O modelo preenche papel, setores e exceções; dá para ajustar.">
        {() => (
          <div className="flex flex-wrap gap-1.5">
            {modelosPapel.map((m) => (
              <button key={m.id} type="button" aria-pressed={modelo === m.id} title={m.descricao} onClick={() => onModelo(m.id)} className={cn('cursor-pointer rounded-full border px-3 py-1 text-xs', modelo === m.id ? 'border-foreground/30 bg-raised font-medium' : 'text-muted-foreground')}>
                {m.nome}
              </button>
            ))}
          </div>
        )}
      </Campo>
      <Campo rotulo="Papel" ajuda={descricaoDoPapel[papel]}>
        {() => <Segmentado rotulo="Papel" valor={papel} onMudar={onPapel} opcoes={(Object.keys(rotuloPapel) as Papel[]).map((p) => ({ valor: p, rotulo: rotuloPapel[p] }))} />}
      </Campo>
      {papel !== 'administrador' && (
        <Campo rotulo="Setores" ajuda="Gestão libera as ferramentas de gestão do setor; execução, só o trabalho. Uma pessoa pode ter gestão num setor e execução em outro." erro={erroSetores}>
          {() => <EditorVinculos vinculos={vinculos} onMudar={onVinculos} />}
        </Campo>
      )}
    </>
  )
}

function useDadosDoPapel() {
  const [papel, setPapel] = useState<Papel>('colaborador')
  const [vinculos, setVinculos] = useState<Vinculo[]>([])
  const [modelo, setModelo] = useState('')
  const escolherModelo = (id: string) => {
    const m = modelosPapel.find((x) => x.id === id)!
    setModelo(id)
    setPapel(m.papel)
    setVinculos(m.vinculos)
  }
  const excecoes = () => (modelosPapel.find((m) => m.id === modelo)?.apoio ? perfilApoio() : [])
  return { papel, setPapel, vinculos, setVinculos, modelo, escolherModelo, excecoes }
}

const emailValido = (e: string) => /^\S+@\S+\.\S+$/.test(e.trim())

/** O porquê de um e-mail já usado, com a saída quando a conta está desativada. */
function erroDeRepetido(existentes: UsuarioCfg[], email: string) {
  const u = existentes.find((x) => x.email === email.trim().toLowerCase())
  if (!u) return undefined
  return u.situacao === 'desativado' ? 'Conta desativada com esse e-mail: em Pessoas, mostre os desativados e reative.' : 'Já existe uma pessoa com esse e-mail.'
}

function Convidar({ existentes, onFechar, onConvidar }: { existentes: UsuarioCfg[]; onFechar: () => void; onConvidar: (u: UsuarioCfg) => void }) {
  const [nome, setNome] = useState('')
  const [email, setEmail] = useState('')
  const d = useDadosDoPapel()
  const repetido = erroDeRepetido(existentes, email)
  const ok = nome.trim() && emailValido(email) && !repetido && (d.papel === 'administrador' || d.vinculos.length > 0)
  return (
    <GavetaFormulario
      aberta
      largura="lg"
      onFechar={onFechar}
      titulo="Convidar pessoa"
      descricao="O convite vai por e-mail e vale 7 dias. Administrador não precisa de setores. Administrador e Gestor sempre usam a verificação em duas etapas."
      acao="Enviar convite"
      acaoDesabilitada={!ok}
      onAcao={() =>
        onConvidar({
          id: `u${Date.now()}`,
          nome: nome.trim(),
          email: email.trim().toLowerCase(),
          papel: d.papel,
          situacao: 'convidado',
          vinculos: d.papel === 'administrador' ? [] : d.vinculos,
          excecoes: d.excecoes(),
          carteira: [],
          segundoFator: false,
          ultimoAcesso: 'convite enviado agora',
        })
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo rotulo="Nome">{(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} />}</Campo>
        <Campo rotulo="E-mail" erro={repetido}>
          {(id) => <CampoTexto id={id} tipo="email" valor={email} onMudar={setEmail} />}
        </Campo>
      </div>
      <CamposDoPapel papel={d.papel} vinculos={d.vinculos} modelo={d.modelo} onModelo={d.escolherModelo} onPapel={d.setPapel} onVinculos={d.setVinculos} erroSetores={!d.vinculos.length ? 'Escolha ao menos um setor.' : undefined} />
    </GavetaFormulario>
  )
}

/** Criação manual: só o e-mail é obrigatório; o resto a pessoa (ou a ficha) completa depois. */
function CriarComCodigo({ existentes, onFechar, onCriado }: { existentes: UsuarioCfg[]; onFechar: () => void; onCriado: (g: CodigoGerado) => void }) {
  const loja = useLoja()
  const [email, setEmail] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const d = useDadosDoPapel()
  const repetido = erroDeRepetido(existentes, email)
  return (
    <GavetaFormulario
      aberta
      largura="lg"
      onFechar={onFechar}
      titulo="Criar conta com código"
      descricao="Sem e-mail de convite: o sistema gera um código de uso único, válido por 48 horas, para você entregar por fora. Só o e-mail é obrigatório."
      acao="Criar e gerar código"
      acaoDesabilitada={!emailValido(email) || !!repetido || ocupado}
      onAcao={async () => {
        try {
          setOcupado(true)
          onCriado(await criarContaComCodigo({ email, papel: d.papel, vinculos: d.papel === 'administrador' ? [] : d.vinculos, excecoes: d.excecoes().map((x) => ({ tela: x.tela, efeito: x.efeito, nivel: x.nivel, motivo: x.motivo })) }))
        } catch (e) {
          setOcupado(false)
          loja.toastErro(e instanceof Error ? e.message : String(e))
        }
      }}
    >
      <Campo rotulo="E-mail" erro={repetido} ajuda="A pessoa escreve o nome no primeiro acesso.">
        {(id) => <CampoTexto id={id} tipo="email" valor={email} onMudar={setEmail} />}
      </Campo>
      <CamposDoPapel papel={d.papel} vinculos={d.vinculos} modelo={d.modelo} onModelo={d.escolherModelo} onPapel={d.setPapel} onVinculos={d.setVinculos} />
      {d.papel !== 'administrador' && !d.vinculos.length && <p className="text-muted-foreground -mt-2 text-xs">Sem setor, a pessoa entra mas não vê o Painel. Dá para escolher depois, na ficha dela.</p>}
    </GavetaFormulario>
  )
}

/** "O que Fulano vê?" (03, 6.9): o escopo calculado, aba por aba, com a regra que decidiu. */
function OQueVe({ u, onFechar }: { u: UsuarioCfg; onFechar: () => void }) {
  const linhas = telasSistema.map((t) => {
    const ex = u.excecoes.find((x) => x.tela === t.id)
    if (ex)
      return {
        t,
        nivel: ex.efeito === 'bloquear' ? 'não vê' : ex.nivel!,
        regra: `exceção: ${ex.motivo}`,
      }
    const setor = t.id.split('.')[1]
    const map: Record<string, SetorIntegrante> = {
      societario: 'societario',
      fiscal: 'fiscal',
      dp: 'dp',
      contabil: 'contabil',
      gestao: 'gestao_atendimento',
      comunicados: 'gestao_atendimento',
      equipe: 'fiscal',
    }
    const v = u.vinculos.find((x) => x.setor === map[setor])
    if (t.id === 'timesheet.equipe')
      return {
        t,
        nivel: u.vinculos.some((x) => x.modo === 'gestao') ? 'ler' : 'não vê',
        regra: u.vinculos.some((x) => x.modo === 'gestao') ? 'gestão em algum setor' : 'só gestores',
      }
    if (t.id.startsWith('aba.financeiro'))
      return {
        t,
        nivel: 'não vê',
        regra: 'Financeiro do escritório: só Administrador e Gestor do setor',
      }
    return v
      ? {
          t,
          nivel: 'executar',
          regra: `setor ${nomeSetor(v.setor)} (${v.modo === 'gestao' ? 'gestão' : 'execução'})`,
        }
      : { t, nivel: 'não vê', regra: 'sem o setor' }
  })
  return (
    <GavetaFormulario aberta largura="lg" onFechar={onFechar} titulo={`O que ${u.nome.split(' ')[0]} vê`} descricao="Calculado agora, pela mesma regra que o sistema usa em cada ação. Os integrantes dela nunca veem mais do que isto." acao="Fechar" onAcao={onFechar}>
      <ul className="divide-border/70 flex flex-col divide-y">
        {linhas.map((l) => (
          <li key={l.t.id} className="grid grid-cols-[1fr_auto] gap-x-3 py-2 text-sm">
            <span>{l.t.rotulo}</span>
            <Badge variant={l.nivel === 'não vê' ? 'outline' : l.nivel === 'executar' ? 'sucesso' : 'destaque'}>{l.nivel}</Badge>
            <span className="text-muted-foreground col-span-2 text-xs">{l.regra}</span>
          </li>
        ))}
      </ul>
    </GavetaFormulario>
  )
}
