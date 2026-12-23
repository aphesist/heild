import { PlusIcon, TrashIcon, WarningIcon } from '@phosphor-icons/react'
import { useState, type ReactNode } from 'react'
import { useEscritorioCfg } from '@/ambiente/configuracoes'
import { useLoja } from '@/ambiente/loja'
import { useSessao } from '@/ambiente/sessao'
import { Propriedade } from '@/components/compostos/blocos'
import { useConfirmar } from '@/components/kit'
import { ValorEditavel } from '@/components/kit/valor-editavel'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Campo, CampoArea, CampoEscolha, CampoTexto, GavetaFormulario, Segmentado } from '@/components/ui/formulario'
import { Sheet, SheetContent, SheetCorpo, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { telasSistema, type ExcecaoTela, type Papel, type UsuarioCfg, type Vinculo } from '@/dados/configuracoes'
import { rotuloSetor } from '@/dados/crm'
import { clientes } from '@/dados/exemplo'
import { cn } from '@/lib/utils'
import { useEscritorio, useRegistro, useTabela } from '@/nucleo/react'
import { atualizarPerfil, desativarConta, destinosDeRepasse, ehUnicoAdministrador, esperaDaSegundaEtapa, exigeSegundoFator, extrasDaConta, pendenciasDe, planoDeRepasse, redefinirVerificacao, type Contagem } from '@/nucleo/repositorios/equipe'
import { BlocoVerificacao } from '@/telas/login/BlocoVerificacao'
import { useFimDaEspera } from '@/telas/login/fim-da-espera'
import type { SetorIntegrante } from '@/theme/tipos'
import { perfilApoio, telasApoio } from './usuarios-s09'

export const setoresEquipe: SetorIntegrante[] = ['societario', 'fiscal', 'notas', 'dp', 'contabil', 'consultor', 'gestao_atendimento', 'financeiro_escritorio', 'bpo_financeiro']
export const rotuloPapel: Record<Papel, string> = {
  administrador: 'Administrador',
  gestor: 'Gestor',
  colaborador: 'Membro',
}
export const nomeSetor = (s: SetorIntegrante) => (s === 'financeiro_escritorio' ? 'Financeiro do escritório' : rotuloSetor[s])
export const descricaoDoPapel: Record<Papel, string> = {
  administrador: 'Vê e configura tudo o que a assinatura libera.',
  gestor: 'Aprova, reatribui e vê o timesheet da equipe nos setores em que tem gestão.',
  colaborador: 'Trabalha nos setores em que tem vínculo.',
}
export const textoDosSetores = (u: UsuarioCfg) => (u.papel === 'administrador' ? 'todos os setores' : u.vinculos.map((v) => `${nomeSetor(v.setor)}${v.modo === 'gestao' ? ' (gestão)' : ''}`).join(', ') || 'sem setor')

/** Vínculos por setor: sem vínculo, execução ou gestão. */
export function EditorVinculos({ vinculos, onMudar }: { vinculos: Vinculo[]; onMudar: (v: Vinculo[]) => void }) {
  const modoDe = (s: SetorIntegrante) => vinculos.find((v) => v.setor === s)?.modo ?? 'nenhum'
  const mudar = (s: SetorIntegrante, m: 'nenhum' | 'execucao' | 'gestao') => onMudar(m === 'nenhum' ? vinculos.filter((v) => v.setor !== s) : [...vinculos.filter((v) => v.setor !== s), { setor: s, modo: m }])
  return (
    <ul className="flex flex-col gap-1.5">
      {setoresEquipe.map((s) => (
        <li key={s} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{nomeSetor(s)}</span>
          <Segmentado
            rotulo={`Vínculo com ${nomeSetor(s)}`}
            valor={modoDe(s)}
            onMudar={(m) => mudar(s, m)}
            opcoes={[
              { valor: 'nenhum', rotulo: '—' },
              { valor: 'execucao', rotulo: 'Execução' },
              { valor: 'gestao', rotulo: 'Gestão' },
            ]}
          />
        </li>
      ))}
    </ul>
  )
}

function Secao({ titulo, acao, children }: { titulo: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{titulo}</h3>
        {acao}
      </div>
      {children}
    </section>
  )
}

/**
 * A ficha de uma pessoa da equipe: tudo no lugar (EDICAO_NO_LUGAR.md), cada
 * mudança grava na hora. `acesso` é o bloco de quem ainda não entrou (código
 * ou convite), montado por quem abre a ficha.
 */
/** "4 tarefas abertas", "1 conversa em atendimento"…: o que não for zero. */
const emPalavras = (c: Contagem) =>
  [
    c.tarefas && `${c.tarefas} ${c.tarefas === 1 ? 'tarefa aberta' : 'tarefas abertas'}`,
    c.conversas && `${c.conversas} ${c.conversas === 1 ? 'conversa em atendimento' : 'conversas em atendimento'}`,
    c.setores && `o lugar de responsável padrão de ${c.setores} ${c.setores === 1 ? 'setor' : 'setores'}`,
  ].filter(Boolean) as string[]
const listar = (itens: string[]) => new Intl.ListFormat('pt-BR').format(itens)

export function FichaPessoa({ u, acesso, onSalvar, onFechar }: { u: UsuarioCfg; acesso?: ReactNode; /** Grava a conta; lança em caso de erro. */ onSalvar: (u: UsuarioCfg) => void; onFechar: () => void }) {
  const loja = useLoja()
  const confirmar = useConfirmar()
  const { usuario } = useSessao()
  const linha = useRegistro('usuario', u.id)
  const [escritorio] = useEscritorioCfg()
  const politica = useEscritorio()?.configuracao.segundo_fator
  const [excecao, setExcecao] = useState<ExcecaoTela | null>(null)
  const [desativando, setDesativando] = useState(false)
  const [repasse, setRepasse] = useState(usuario.id)
  const extras = extrasDaConta(linha)
  const eu = u.id === usuario.id
  const pendente = u.situacao === 'convidado'
  const contasBanco = useTabela('usuario')
  const unicoAdmin = ehUnicoAdministrador(linha, contasBanco)
  const parada = esperaDaSegundaEtapa(linha)
  useFimDaEspera([parada])
  const nome = extras.sem_nome ? u.email : u.nome

  const tentar = (fazer: () => void) => {
    try {
      fazer()
    } catch (e) {
      loja.toastErro(e instanceof Error ? e.message : String(e))
    }
  }
  const salvar = (patch: Partial<UsuarioCfg>) => tentar(() => onSalvar({ ...u, ...patch }))

  if (excecao)
    return (
      <GavetaFormulario
        aberta
        onFechar={() => setExcecao(null)}
        titulo={`Exceção por tela · ${nome}`}
        descricao="Muda uma tela inteira, por cima dos setores: liberada aparece até o nível escolhido; bloqueada some mesmo com o setor. O motivo vai para o registro."
        acao="Adicionar exceção"
        acaoDesabilitada={!excecao.motivo.trim()}
        onAcao={() => {
          salvar({ excecoes: [...u.excecoes, { ...excecao, id: `x${Date.now()}` }] })
          setExcecao(null)
        }}
      >
        <Campo rotulo="Tela">{(id) => <CampoEscolha id={id} valor={excecao.tela} onMudar={(v) => setExcecao({ ...excecao, tela: v })} opcoes={telasSistema.map((t) => ({ valor: t.id, rotulo: t.rotulo }))} />}</Campo>
        <Campo rotulo="Efeito">
          {() => (
            <Segmentado
              rotulo="Efeito"
              valor={excecao.efeito}
              onMudar={(v) => setExcecao({ ...excecao, efeito: v })}
              opcoes={[
                { valor: 'liberar', rotulo: 'Liberar' },
                { valor: 'bloquear', rotulo: 'Bloquear' },
              ]}
            />
          )}
        </Campo>
        {excecao.efeito === 'liberar' && (
          <Campo rotulo="Até o nível" ajuda="Ler: vê sem botões. Rascunhar: prepara sem efeito externo. Executar: envia, conclui, altera.">
            {() => (
              <Segmentado
                rotulo="Nível"
                valor={excecao.nivel ?? 'ler'}
                onMudar={(v) => setExcecao({ ...excecao, nivel: v })}
                opcoes={[
                  { valor: 'ler', rotulo: 'Ler' },
                  { valor: 'rascunhar', rotulo: 'Rascunhar' },
                  { valor: 'executar', rotulo: 'Executar' },
                ]}
              />
            )}
          </Campo>
        )}
        <Campo rotulo="Motivo" erro={!excecao.motivo.trim() ? 'Obrigatório.' : undefined}>
          {(id) => <CampoArea id={id} linhas={2} valor={excecao.motivo} onMudar={(v) => setExcecao({ ...excecao, motivo: v })} />}
        </Campo>
        <Campo rotulo="Vale até (opcional)" ajuda="dd/mm; vazio = sem fim.">
          {(id) => <CampoTexto id={id} valor={excecao.ate ?? ''} onMudar={(v) => setExcecao({ ...excecao, ate: v || undefined })} placeholder="31/12" className="w-32" />}
        </Campo>
      </GavetaFormulario>
    )

  if (desativando) {
    const p = pendenciasDe(u.id)
    const itens = emPalavras({ tarefas: p.tarefas.length, conversas: p.conversas.length, setores: p.setores.length })
    const destinos = destinosDeRepasse(u.id)
    const escolhida = destinos.find((x) => x.id === repasse) ?? destinos[0]
    const para = escolhida?.id ?? ''
    const plano = planoDeRepasse(u.id, escolhida)
    const soltas = emPalavras({ tarefas: plano.tarefas.ficam.length, conversas: plano.conversas.ficam.length, setores: plano.setores.ficam.length })
    return (
      <GavetaFormulario
        aberta
        onFechar={() => setDesativando(false)}
        titulo={`Desativar ${nome}`}
        descricao="A pessoa perde o acesso na hora. Nada se apaga: sessões, tarefas feitas e horas continuam (são histórico e custo do cliente)."
        acao="Desativar"
        onAcao={() =>
          tentar(() => {
            const r = desativarConta(u.id, itens.length ? para : null)
            const passaram = emPalavras(r.passaram)
            const ficaram = emPalavras(r.soltas)
            loja.toast([`Conta de ${nome} desativada.`, passaram.length ? `Para ${escolhida?.nome}: ${listar(passaram)}.` : '', ficaram.length ? `Sem responsável: ${listar(ficaram)}.` : ''].filter(Boolean).join(' '))
            onFechar()
          })
        }
      >
        <p className="bg-warning/10 flex items-start gap-2 rounded-lg px-3 py-2.5 text-sm text-pretty">
          <WarningIcon className="text-warning mt-0.5 size-4 shrink-0" />
          <span>{itens.length ? `Está no nome de ${nome.split(' ')[0]}: ${listar(itens)}.` : `Não há tarefa aberta nem conversa em atendimento no nome de ${nome.split(' ')[0]}.`}</span>
        </p>
        {itens.length > 0 && (
          <Campo rotulo="Repassar para" ajuda="Só aparece quem atende ao menos um desses setores.">
            {(id) => <CampoEscolha id={id} valor={para} onMudar={setRepasse} opcoes={destinos.map((x) => ({ valor: x.id, rotulo: x.nome }))} />}
          </Campo>
        )}
        {soltas.length > 0 && (
          <p data-sem-destino className="text-muted-foreground text-sm text-pretty">
            Fica sem responsável o que é de setor que {escolhida?.nome.split(' ')[0]} não atende: {listar(soltas)}.
          </p>
        )}
      </GavetaFormulario>
    )
  }

  return (
    <Sheet open onOpenChange={(v) => !v && onFechar()}>
      <SheetContent
        className="gap-0 sm:max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <SheetHeader>
          <SheetTitle className="min-w-0 truncate" title={nome}>
            {nome}
          </SheetTitle>
          <SheetDescription className="min-w-0 truncate" title={u.email}>
            {u.email}
          </SheetDescription>
        </SheetHeader>
        <SheetCorpo data-ficha-pessoa={u.email}>
          <div className="flex min-w-0 items-center gap-3">
            <Avatar nome={nome} foto={extras.foto} tamanho="lg" />
            <div className="flex min-w-0 flex-wrap gap-1.5">
              <Badge variant={u.papel === 'administrador' ? 'default' : 'outline'}>{rotuloPapel[u.papel]}</Badge>
              {u.situacao === 'ativo' && <Badge variant="sucesso">Ativa</Badge>}
              {u.situacao === 'bloqueado' && <Badge variant="erro">Bloqueada</Badge>}
              {u.situacao === 'desativado' && <Badge variant="neutro">Desativada</Badge>}
              {pendente && <Badge variant="destaque">Aguardando primeiro acesso</Badge>}
            </div>
          </div>

          {pendente && acesso}

          <dl className="divide-border/70 flex flex-col divide-y">
            <Propriedade rotulo="Papel">
              {unicoAdmin ? (
                <span className="flex flex-col">
                  {rotuloPapel[u.papel]}
                  <span className="text-muted-foreground text-xs">É o único Administrador: dê o papel a outra pessoa antes de mudar.</span>
                </span>
              ) : (
                <ValorEditavel
                  rotulo="Papel"
                  valor={u.papel}
                  config={{ tipo: 'escolha', outra: false, opcoes: (Object.keys(rotuloPapel) as Papel[]).map((p) => ({ valor: p, rotulo: rotuloPapel[p], detalhe: descricaoDoPapel[p] })) }}
                  onMudar={(p) => onSalvar({ ...u, papel: p as Papel })}
                />
              )}
            </Propriedade>
            <Propriedade rotulo="Cargo">
              <ValorEditavel
                rotulo="Cargo"
                valor={u.cargo ?? '-'}
                config={{ tipo: 'escolha', opcoes: [{ valor: '-', rotulo: 'Sem cargo' }, ...['Sênior', 'Pleno', 'Júnior'].map((c) => ({ valor: c, rotulo: c }))] }}
                onMudar={(c) => onSalvar({ ...u, cargo: c === '-' ? undefined : String(c) })}
              />
            </Propriedade>
            <Propriedade rotulo="Telefone de trabalho">
              <ValorEditavel
                rotulo="Telefone de trabalho"
                valor={extras.telefone ?? ''}
                vazio="sem telefone"
                config={{ tipo: 'texto', placeholder: '(11) 90000-0000', validar: (v) => (v && v.replace(/\D/g, '').length < 8 ? 'Telefone incompleto.' : null) }}
                onMudar={(v) => atualizarPerfil(u.id, { telefone: String(v) })}
              />
            </Propriedade>
            {!pendente && (
              <Propriedade rotulo="Último acesso">
                <span className="break-words">{u.ultimoAcesso || '—'}</span>
              </Propriedade>
            )}
          </dl>

          {u.papel !== 'administrador' && (
            <Secao titulo="Setores">
              <EditorVinculos vinculos={u.vinculos} onMudar={(v) => salvar({ vinculos: v })} />
            </Secao>
          )}

          {!pendente && u.situacao !== 'desativado' && (
            <Secao titulo="Verificação em duas etapas">
              {parada && (
                <p data-parada className="bg-warning/15 rounded-md px-3 py-2 text-sm text-pretty">
                  Muitas tentativas erradas na entrada: dá para tentar de novo às {new Date(parada).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. Redefinir a verificação libera agora.
                </p>
              )}
              <BlocoVerificacao
                propria={false}
                nome={nome}
                ligada={u.segundoFator}
                obrigatoria={exigeSegundoFator(u.papel, politica)}
                ligadaEm={extras.verificacao?.ligada_em}
                onRedefinir={
                  eu
                    ? undefined
                    : async () => {
                        if (!(await confirmar({ titulo: `Redefinir a verificação de ${nome}?`, descricao: 'O aplicativo e os códigos de recuperação dela deixam de valer. Ela configura de novo na próxima entrada. Você não vê o segredo nem os códigos.', acao: 'Redefinir', perigo: true }))) return
                        tentar(() => {
                          const desfazer = redefinirVerificacao(u.id)
                          loja.toastDesfazer(`Verificação de ${nome} redefinida.`, desfazer)
                        })
                      }
                }
              />
              {eu && <p className="text-muted-foreground text-xs">A sua verificação se troca em Minha conta.</p>}
            </Secao>
          )}

          {u.papel !== 'administrador' && (
            <Secao
              titulo="Exceções por tela"
              acao={
                <Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={() => setExcecao({ id: '', tela: telasSistema[0].id, efeito: 'liberar', nivel: 'ler', motivo: '' })}>
                  <PlusIcon /> Exceção
                </Button>
              }
            >
              {u.vinculos.some((v) => v.setor === 'gestao_atendimento') && !telasApoio.every((t) => u.excecoes.some((x) => x.tela === t)) && (
                <button type="button" className="bg-sunken/60 hover:bg-sunken flex cursor-pointer items-start gap-2 rounded-md px-3 py-2 text-left text-sm" onClick={() => salvar({ excecoes: [...u.excecoes.filter((x) => !telasApoio.includes(x.tela)), ...perfilApoio()] })}>
                  <PlusIcon className="mt-0.5 size-4 shrink-0" />
                  <span>
                    Aplicar o perfil de apoio (Recepção)
                    <span className="text-muted-foreground block text-xs">Vê e conclui só o que é de apoio no Societário, Fiscal, DP e Contábil: separar, consultar, cobrar e digitalizar. Nunca transmite nem aprova (C2-26).</span>
                  </span>
                </button>
              )}
              {u.excecoes.length ? (
                u.excecoes.map((x) => (
                  <div key={x.id} className="bg-sunken/60 flex items-start gap-2 rounded-md px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block">
                        {x.efeito === 'liberar' ? `Libera até ${x.nivel}` : 'Bloqueia'}: {telasSistema.find((t) => t.id === x.tela)?.rotulo}
                      </span>
                      <span className="text-muted-foreground block text-xs break-words">
                        {x.motivo}
                        {x.ate && ` · até ${x.ate}`}
                      </span>
                    </span>
                    <Button type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-label="Tirar exceção" onClick={() => salvar({ excecoes: u.excecoes.filter((y) => y.id !== x.id) })}>
                      <TrashIcon />
                    </Button>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground text-xs">Nenhuma. Os setores decidem.</p>
              )}
            </Secao>
          )}

          {escritorio.carteiraLigada || u.carteira.length ? (
            <Secao titulo="Carteira de clientes">
              <p className="text-muted-foreground text-xs">Com a carteira ligada, a pessoa vê só estes clientes.</p>
              <div className="flex flex-wrap gap-1.5">
                {clientes.map((c) => {
                  const on = u.carteira.includes(c.id)
                  return (
                    <button key={c.id} type="button" aria-pressed={on} onClick={() => salvar({ carteira: on ? u.carteira.filter((x) => x !== c.id) : [...u.carteira, c.id] })} className={cn('max-w-full cursor-pointer truncate rounded-full border px-3 py-1 text-xs', on ? 'border-foreground/30 bg-raised font-medium' : 'text-muted-foreground')}>
                      {c.nome}
                    </button>
                  )
                })}
              </div>
            </Secao>
          ) : (
            <p className="text-muted-foreground text-xs">Carteira de clientes desligada no escritório: quem tem o setor vê todos os clientes.</p>
          )}

          {!pendente && !eu && !unicoAdmin && u.situacao !== 'desativado' && (
            <Secao titulo="Acesso">
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => salvar({ situacao: u.situacao === 'bloqueado' ? 'ativo' : 'bloqueado' })}>
                  {u.situacao === 'bloqueado' ? 'Desbloquear' : 'Bloquear'}
                </Button>
                <Button type="button" size="sm" variant="ghost" className="text-destructive-text rounded-full" onClick={() => setDesativando(true)}>
                  Desativar
                </Button>
              </div>
            </Secao>
          )}
        </SheetCorpo>
      </SheetContent>
    </Sheet>
  )
}
