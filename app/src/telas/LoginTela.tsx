import { SemQuebra } from '@/lib/siglas'
import { ArrowLeftIcon, BuildingsIcon, EnvelopeOpenIcon, EyeIcon, EyeSlashIcon, KeyIcon, LockKeyIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { usePersistente } from '@/ambiente/loja'
import { subinquilinos as subIniciais, type UsuarioCfg } from '@/dados/configuracoes'
import { useTabela } from '@/nucleo/react'
import { banco } from '@/nucleo/banco'
import { aceitarConvite, codigoVigente, conviteDeEmailPendente, exigeSegundoFator, extrasDaConta, salvarVerificacao } from '@/nucleo/repositorios/equipe'
import { AceitarConvite } from './login/AceitarConvite'
import { motivoSeguranca } from './login/passos'
import { PrimeiroAcesso } from './login/PrimeiroAcesso'
import { SegundaEtapa } from './login/SegundaEtapa'
import { ConfigurarVerificacao } from './login/VerificacaoDuasEtapas'
import { Marca } from '@/components/compostos/marca'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto } from '@/components/ui/formulario'
import { useEscritorio } from '@/nucleo/react'
import { cn } from '@/lib/utils'
import { papelExibido, permissoesDe, useSessao } from '@/ambiente/sessao'
import { plural } from '@/lib/plural'

/**
 * Entrada do painel da equipe (Fundações 2.1): e-mail e senha, verificação em
 * duas etapas para quem tem (obrigatória para Administrador e Gestor, que a
 * configuram aqui se ainda não configuraram), primeiro acesso com o código de
 * 48 horas, conta desativada ou pendente barrada com o motivo. O tema carrega
 * pelo endereço, antes do login (Fundações 10).
 */
export function LoginTela({ onEntrar }: { onEntrar: (id: string) => void }) {
  const usuariosCfg = useSessao().contas
  // S09: convite aberto pelo link (#/...?convite=email). Só o convite por e-mail sem resposta abre o
  // aceite; o resto cai no primeiro acesso com o e-mail preenchido, exista a conta ou não.
  const [link] = useState(() => {
    const m = window.location.hash.match(/[?&]convite=([^&]+)/)
    if (!m) return null
    const endereco = decodeURIComponent(m[1])
    const conta = usuariosCfg.find((u) => u.email === endereco && u.situacao === 'convidado')
    return { endereco, convidada: conta && conviteDeEmailPendente(banco.ler('convite'), conta.email) ? conta : null }
  })
  const [email, setEmail] = useState(() => (link && !link.convidada ? link.endereco : ''))
  const [senha, setSenha] = useState('')
  const [ver, setVer] = useState(false)
  const [passo, setPasso] = useState<'senha' | 'codigo' | 'configurar' | 'primeiro' | 'esqueci' | 'enviado' | 'nova_senha' | 'contexto'>(() => (link && !link.convidada ? 'primeiro' : 'senha'))
  const [erro, setErro] = useState<string | null>(null)
  const entidade = useEscritorio()
  const escritorio = { razaoSocial: entidade?.razao_social ?? '' }
  const politica = entidade?.configuracao.segundo_fator
  // O endereço do painel sai do domínio do escritório (marca branca, Fundações 10).
  const dominio = usuariosCfg[0]?.email.split('@')[1] ?? 'escritorio.com.br'
  const titulo = { senha: 'Entrar', codigo: 'Verificação', configurar: 'Proteja a conta', primeiro: 'Primeiro acesso', esqueci: 'Trocar a senha', enviado: 'Confira o e-mail', nova_senha: 'Nova senha', contexto: 'Onde você vai trabalhar' }
  // Convite aberto pelo link ou pela lista da demonstração; contexto quando a pessoa tem mais de um (modo BPO).
  const [convite, setConvite] = useState<UsuarioCfg | null>(() => link?.convidada ?? null)
  const convites = useTabela('convite')
  const linhas = useTabela('usuario')
  /** Entra por código (criada com código, ou sem convite por e-mail pendente). */
  const porCodigo = (u: UsuarioCfg) => extrasDaConta(linhas.find((l) => l.id === u.id)).forma_criacao === 'codigo' || !!codigoVigente(convites, u.email) || !conviteDeEmailPendente(convites, u.email)
  const [subs] = usePersistente('cfg.esc.subs', subIniciais)
  const modoBpo = entidade?.modo_bpo ?? false
  const [codigoEmail, setCodigoEmail] = useState('')
  const [novaSenha, setNovaSenha] = useState('')
  const [senhaTrocada, setSenhaTrocada] = useState(false)
  /** Mais de um contexto: equipe do BPO com subinquilino (01, 2.5). */
  const contextos = (u: UsuarioCfg) => (u.vinculos.some((v) => v.setor === 'bpo_financeiro') && (modoBpo || subs.length > 0) ? [{ id: 'mae', nome: escritorio.razaoSocial, sub: 'escritório principal' }, ...subs.map((x) => ({ id: x.id, nome: x.nome, sub: `subinquilino · ${plural(x.clientes, 'cliente', 'clientes')}` }))] : [])
  const concluirEntrada = (u: UsuarioCfg) => (contextos(u).length > 1 ? setPasso('contexto') : onEntrar(u.id))
  const conta = usuariosCfg.find((u) => u.email.toLowerCase() === email.trim().toLowerCase())

  const entrar = () => {
    setErro(null)
    // Uma resposta só para e-mail sem conta, conta que ainda não entrou e senha errada: a situação
    // da conta só aparece para quem acerta a senha.
    // Conta cancelada antes do primeiro acesso responde como as outras que nunca entraram.
    const nuncaEntrou = !!conta && (conta.situacao === 'convidado' || !!extrasDaConta(linhas.find((l) => l.id === conta.id)).sem_primeiro_acesso)
    if (!conta || nuncaEntrou || senha.length < 4) return setErro('E-mail ou senha não conferem. No primeiro acesso, use o código ou o link do convite.')
    if (conta.situacao === 'desativado') return setErro('Esta conta foi desativada pelo Administrador do escritório.')
    if (conta.situacao === 'bloqueado') return setErro('Acesso bloqueado temporariamente. Fale com o Administrador.')
    if (conta.segundoFator) return setPasso('codigo')
    if (exigeSegundoFator(conta.papel, politica)) return setPasso('configurar')
    concluirEntrada(conta)
  }

  const abrirPrimeiroAcesso = (endereco: string) => {
    setEmail(endereco)
    setSenha('')
    setErro(null)
    setPasso('primeiro')
  }

  const preencher = (id: string) => {
    const u = usuariosCfg.find((x) => x.id === id)!
    setEmail(u.email)
    setSenha('demonstracao')
    setErro(null)
    setPasso('senha')
  }

  return (
    <div className="from-background to-background-end text-foreground flex min-h-dvh flex-col bg-gradient-to-b">
      {/* Marca no mesmo lugar e no mesmo desenho da barra lateral do sistema. */}
      <header className="flex h-12 shrink-0 items-center gap-2.5 px-[16px] pt-4 sm:mt-4">
        <Marca />
      </header>

      <main className="flex flex-1 flex-col items-center px-4 py-10 sm:py-14">
        <div className="flex w-full max-w-sm flex-col gap-6">
          <div className="flex flex-col gap-1 text-center">
            <h1 className="text-muted-foreground text-3xl font-light tracking-tight sm:text-4xl">{convite ? 'Primeiro acesso' : titulo[passo]}</h1>
            <p className="text-muted-foreground text-sm">{escritorio.razaoSocial}</p>
          </div>
          {convite && (
            <AceitarConvite
              conta={convite}
              convite={conviteDeEmailPendente(convites, convite.email)}
              escritorio={escritorio.razaoSocial}
              politica={politica}
              onVoltar={() => setConvite(null)}
              onAceito={async (u, codigos) => {
                try {
                  await aceitarConvite(u.id, { nome: u.nome, codigosRecuperacao: codigos })
                  setConvite(null)
                  onEntrar(u.id)
                } catch (e) {
                  setConvite(null)
                  setPasso('senha')
                  setErro(e instanceof Error ? e.message : String(e))
                }
              }}
            />
          )}
          {!convite && passo === 'senha' && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                entrar()
              }}
            >
              {senhaTrocada && <p className="bg-success/15 rounded-md px-3 py-2 text-sm">Senha trocada. Entre com a senha nova.</p>}
              <Campo rotulo="E-mail">{(id) => <CampoTexto id={id} tipo="email" valor={email} onMudar={setEmail} placeholder={`voce@${dominio}`} />}</Campo>
              <Campo rotulo="Senha" erro={erro ?? undefined}>
                {(id) => (
                  <span className="relative">
                    <CampoTexto id={id} tipo={ver ? 'text' : 'password'} valor={senha} onMudar={setSenha} className="pr-10" />
                    <button type="button" aria-label={ver ? 'Esconder senha' : 'Mostrar senha'} onClick={() => setVer(!ver)} className="text-muted-foreground absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer">
                      {ver ? <EyeSlashIcon className="size-4" /> : <EyeIcon className="size-4" />}
                    </button>
                  </span>
                )}
              </Campo>
              <Button type="submit" className="rounded-full" disabled={!email || !senha}>
                Entrar
              </Button>
              <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
                <button type="button" className="text-muted-foreground cursor-pointer py-1 text-sm underline-offset-2 hover:underline" onClick={() => setPasso('esqueci')}>
                  Esqueci a senha
                </button>
                <button type="button" className="text-muted-foreground cursor-pointer py-1 text-sm underline-offset-2 hover:underline" onClick={() => abrirPrimeiroAcesso(email)}>
                  Primeiro acesso com código
                </button>
              </div>
            </form>
          )}

          {!convite && passo === 'codigo' && conta && (
            <SegundaEtapa
              key={conta.id}
              usuarioId={conta.id}
              motivo={exigeSegundoFator(conta.papel, politica) ? motivoSeguranca(conta.papel, true) : 'Você ligou a verificação em duas etapas na sua conta.'}
              onConfirmado={() => concluirEntrada(conta)}
              onVoltar={() => setPasso('senha')}
            />
          )}

          {!convite && passo === 'configurar' && conta && (
            <ConfigurarVerificacao
              conta={conta.email}
              escritorio={escritorio.razaoSocial}
              motivo={`${motivoSeguranca(conta.papel, true)} Configure o aplicativo autenticador para entrar.`}
              rotuloFinal="Ligar e entrar"
              onVoltar={() => setPasso('senha')}
              onPronto={async (codigos) => {
                await salvarVerificacao(conta.id, codigos, { naEntrada: true })
                concluirEntrada(conta)
              }}
            />
          )}

          {!convite && passo === 'primeiro' && (
            <PrimeiroAcesso
              emailInicial={email}
              escritorio={escritorio.razaoSocial}
              politica={politica}
              contas={usuariosCfg}
              onVoltar={() => setPasso('senha')}
              onEntrar={(id) => {
                const u = usuariosCfg.find((x) => x.id === id)
                if (!u) return onEntrar(id)
                setEmail(u.email)
                concluirEntrada(u)
              }}
            />
          )}

          {!convite && passo === 'esqueci' && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                setPasso('enviado')
              }}
            >
              <p className="text-muted-foreground text-sm"><SemQuebra>Mandamos um código para o seu e-mail. Ele vale por 30 minutos.</SemQuebra></p>
              <Campo rotulo="E-mail">{(id) => <CampoTexto id={id} tipo="email" valor={email} onMudar={setEmail} />}</Campo>
              <Button type="submit" className="rounded-full" disabled={!email}>
                Enviar código
              </Button>
              <button type="button" className="text-muted-foreground flex cursor-pointer items-center gap-1 self-center text-sm" onClick={() => setPasso('senha')}>
                <ArrowLeftIcon className="size-3.5" /> Voltar
              </button>
            </form>
          )}

          {!convite && passo === 'enviado' && (
            <form
              className="flex flex-col gap-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault()
                if (/^\d{6}$/.test(codigoEmail)) {
                  setErro(null)
                  setPasso('nova_senha')
                } else setErro('Digite os 6 números que chegaram no e-mail.')
              }}
            >
              <p className="text-muted-foreground">Se {email} <SemQuebra>tiver conta aqui, chega um código de 6 números em instantes (vale 30 minutos). Por segurança, não dizemos se o e-mail existe.</SemQuebra></p>
              <Campo rotulo="Código do e-mail" erro={erro ?? undefined} ajuda="Na demonstração, qualquer sequência de 6 números segue.">
                {(id) => <CampoTexto id={id} valor={codigoEmail} onMudar={(v) => setCodigoEmail(v.replace(/\D/g, '').slice(0, 6))} mono placeholder="000000" />}
              </Campo>
              <Button type="submit" className="rounded-full">
                Continuar
              </Button>
              <button type="button" className="text-muted-foreground flex cursor-pointer items-center gap-1 self-center" onClick={() => setPasso('senha')}>
                <ArrowLeftIcon className="size-3.5" /> Voltar para entrar
              </button>
            </form>
          )}

          {!convite && passo === 'nova_senha' && (
            <form
              className="flex flex-col gap-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault()
                if (novaSenha.length < 8 || !/\d/.test(novaSenha)) return setErro('Pelo menos 8 caracteres, com um número.')
                setErro(null)
                setSenhaTrocada(true)
                setSenha('')
                setNovaSenha('')
                setCodigoEmail('')
                setPasso('senha')
              }}
            >
              <p className="text-muted-foreground">Escolha a senha nova. As outras sessões abertas desta conta caem.</p>
              <Campo rotulo="Senha nova" erro={erro ?? undefined} ajuda="Pelo menos 8 caracteres, com um número.">
                {(id) => <CampoTexto id={id} tipo="password" valor={novaSenha} onMudar={setNovaSenha} />}
              </Campo>
              <Button type="submit" className="rounded-full">
                Salvar senha
              </Button>
            </form>
          )}

          {!convite && passo === 'contexto' && conta && (
            <div className="flex flex-col gap-3">
              <p className="text-muted-foreground text-sm">Sua conta trabalha em mais de um lugar. Dá para trocar depois pelo seletor de cliente.</p>
              {contextos(conta).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    try {
                      window.sessionStorage.setItem('s09:contexto', c.id)
                    } catch {
                      /* sem armazenamento */
                    }
                    onEntrar(conta.id)
                  }}
                  className="bg-surface hover:bg-raised shadow-contorno flex cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-left"
                >
                  <BuildingsIcon className="text-muted-foreground size-6 shrink-0" weight="duotone" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">{c.nome}</span>
                    <span className="text-muted-foreground block text-xs">{c.sub}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <section className="mt-12 flex w-full max-w-3xl flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-muted-foreground text-xs">Contas desta demonstração</h2>
            <span className="text-muted-foreground text-xs">toque para preencher</span>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {/* Administradora na linha inteira; as que não entram fecham a grade em par. */}
            {[...usuariosCfg.filter((u) => u.situacao === 'ativo'), ...usuariosCfg.filter((u) => u.situacao !== 'ativo')].map((u, i) => {
              const p = u.situacao === 'ativo' ? permissoesDe(u) : null
              return (
                <li key={u.id} className={cn(i === 0 && usuariosCfg.length % 2 === 1 && 'sm:col-span-2')}>
                  <button
                    type="button"
                    onClick={() => {
                      if (u.situacao !== 'convidado') return preencher(u.id)
                      const porEmail = !porCodigo(u)
                      setConvite(porEmail ? u : null)
                      if (!porEmail) abrirPrimeiroAcesso(u.email)
                      window.scrollTo({ top: 0 })
                    }}
                    aria-pressed={conta?.id === u.id}
                    className={cn(
                      'bg-surface hover:bg-raised shadow-contorno flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                      conta?.id === u.id && 'bg-raised ring-foreground/25 ring-1',
                      u.situacao === 'desativado' && 'text-muted-foreground grayscale',
                    )}
                  >
                    <Avatar nome={u.nome} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm" title={u.nome}>
                        {u.nome}
                      </span>
                      <span className="text-muted-foreground block truncate text-xs">
                        {u.situacao === 'ativo' ? `${u.papel === 'gestor' ? 'Gestor' : papelExibido(u)} · ${p!.resumo}` : u.situacao === 'convidado' ? (porCodigo(u) ? 'primeiro acesso por código' : 'convite pendente: toque para abrir') : u.situacao === 'bloqueado' ? 'conta bloqueada (não entra)' : 'conta desativada (não entra)'}
                      </span>
                    </span>
                    {u.situacao === 'convidado' && (porCodigo(u) ? <KeyIcon className="text-muted-foreground size-4 shrink-0" aria-hidden /> : <EnvelopeOpenIcon className="text-muted-foreground size-4 shrink-0" aria-label="convite" />)}
                    {u.segundoFator && <ShieldCheckIcon className="text-muted-foreground size-4 shrink-0" aria-label="verificação em duas etapas" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      </main>

      <footer className="text-muted-foreground flex items-center justify-center gap-1.5 px-4 pb-4 text-center text-xs">
        <LockKeyIcon className="size-3.5 shrink-0" /> painel.{dominio} · conexão protegida
      </footer>
    </div>
  )
}
