import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Carregando } from '@/components/kit/estados'
import { Button } from '@/components/ui/button'
import { usuariosCfg, type UsuarioCfg } from '@/dados/configuracoes'
import { banco } from '@/nucleo/banco'
import { PRAZO_DE_ESCOAR_MS, type AdaptadorApi } from '@/nucleo/banco/api'
import type { Papel } from '@/nucleo/modelo/entidades'
import { permissoesDoPerfil, rotuloSetorCurto, type Contexto, type Perfil, type Permissoes } from '@/nucleo/permissoes'
import { perfilDeConta } from '@/nucleo/mapeadores'
import { contextoAtual, definirContexto } from '@/nucleo/repositorios'
import { EnviandoOQueFalta, useTabela } from '@/nucleo/react'
import { avisarSaida, contaGuardada, guardarConta, motivoAoAbrir, pedirSaida, SAIU, saiuPorOutraAba } from '@/nucleo/sessao-guardada'
import type { SetorIntegrante } from '@/theme/tipos'
import { useContas } from './loja'
import { revogacoesPendentes, revogarExtensao, type ApiDaSaida } from './saida'

/**
 * Sessão do escritório de demonstração: quem entrou e o que essa conta pode
 * ver. As permissões saem da função única das Fundações (3.4), em
 * src/nucleo/permissoes: o mesmo perfil decide o que a tela mostra e o que o
 * repositório aceita gravar.
 *
 * "Ver como" (painel da demonstração): mostra o sistema com outro papel e
 * outros setores sem trocar de pessoa, para os contadores verem o que cada um
 * enxerga. Fica marcado no topo e não muda a conta guardada.
 */

export { integrantesBpo, rotuloSetorCurto, setoresContabeis } from '@/nucleo/permissoes'
export type { IdModuloSessao, Permissoes } from '@/nucleo/permissoes'

/** Visibilidade de uma conta (a lista de Configurações e a tela de entrada usam). */
export function permissoesDe(u: UsuarioCfg, extra: Pick<Perfil, 'carteira_ligada' | 'modulos'> = { carteira_ligada: false, modulos: ['painel', 'crm', 'timesheet', 'agentes', 'consultor', 'app_cliente', 'financeiro', 'arquivos', 'bpo'] }): Permissoes {
  return permissoesDoPerfil(perfilDe(u, extra))
}

export function perfilDe(u: UsuarioCfg, extra: Pick<Perfil, 'carteira_ligada' | 'modulos'>): Perfil {
  return perfilDeConta(u, extra)
}

/** Nome do papel nas telas: Administrador, Gestor (com os setores que gere) e Membro. */
export const papelExibido = (u: UsuarioCfg) =>
  u.papel === 'administrador'
    ? 'Administradora'
    : u.papel === 'gestor'
      ? `Gestor · ${u.vinculos
          .filter((v) => v.modo === 'gestao')
          .map((v) => rotuloSetorCurto[v.setor])
          .join(', ')}`
      : 'Membro'

/** Papel e setores de faz de conta, escolhidos no painel da demonstração. */
export interface VerComo {
  papel: Papel
  vinculos: { setor: SetorIntegrante; modo: 'gestao' | 'execucao' }[]
}

interface Sessao {
  usuario: UsuarioCfg | null
  permissoes: Permissoes | null
  perfil: Perfil | null
  /** Contas do escritório (do banco). */
  contas: UsuarioCfg[]
  entrar: (id: string) => void
  sair: () => void
  verComo: VerComo | null
  definirVerComo: (v: VerComo | null) => void
}

const Ctx = createContext<Sessao | null>(null)
const lembrar = (id: string | null) => guardarConta(id, banco.escritorioId ?? '')
const api = () => banco.adaptador as Partial<AdaptadorApi>
const temServidor = () => api().nome === 'api'

/**
 * `contextoExterno`: quem age quando a tela não é do escritório (o app do
 * cliente passa a pessoa do cliente); sem ele, é a conta que entrou.
 */
export function SessaoProvider({ children, inicial = null, contextoExterno = null }: { children: ReactNode; inicial?: string | null; contextoExterno?: Contexto | null }) {
  // A conta fica guardada no navegador: recarregar a página continua na mesma pessoa.
  const [id, setId] = useState<string | null>(() => inicial ?? contaGuardada()?.conta ?? null)
  const [verComo, setVerComo] = useState<VerComo | null>(null)
  /** O servidor deixou de aceitar a conta: a tela de entrada diz por que a pessoa saiu. */
  const [perdeuConta, setPerdeuConta] = useState<string | null>(() => (id ? null : motivoAoAbrir))
  const [falhouRevogar, setFalhouRevogar] = useState(false)
  /** Modo api: a sessão acaba depois de mandar o que falta. `para`: quem entra no lugar (`null`, ninguém). `porOutraAba`: a pessoa saiu em outra aba. */
  const [encerrando, setEncerrando] = useState<{ para: string | null; porOutraAba?: boolean } | null>(null)
  // Revogação que não saiu: só com a pessoa de volta há credencial para pedir. Tenta quando ela entra, quando a
  // conexão volta e de tempos em tempos; na tela de entrada, fica o aviso.
  useEffect(() => {
    const tentar = async () => {
      if (!id) return setFalhouRevogar(revogacoesPendentes().length > 0)
      const pendentes = revogacoesPendentes().filter((u) => u === id)
      if (!pendentes.length) return setFalhouRevogar(false)
      const feitas = await Promise.all(pendentes.map((u) => revogarExtensao(banco.adaptador as ApiDaSaida, u)))
      setFalhouRevogar(feitas.includes(false))
    }
    void tentar()
    // não é da sessão: desliga a extensão de quem já saiu
    const relogio = window.setInterval(() => void tentar(), 30_000)
    window.addEventListener('online', tentar)
    return () => {
      window.clearInterval(relogio)
      window.removeEventListener('online', tentar)
    }
  }, [id])
  useEffect(() => {
    const caiu = (motivo: string) => {
      lembrar(null)
      setVerComo(null)
      setId(null)
      setPerdeuConta(motivo)
    }
    const parar = api().aoPerderConta?.((motivo = 'Sua conta não está mais ativa neste escritório. Fale com o Administrador.') => {
      const eu = contaGuardada()
      if (eu) avisarSaida(eu, motivo)
      caiu(motivo)
    })
    // "Sair" vale para todas as abas da conta neste navegador: cada uma manda o que falta dela e encerra. A que estava
    // suspensa não recebe o aviso na hora: confere ao voltar.
    const conferir = () => {
      if (!temServidor()) return
      const saida = saiuPorOutraAba()
      if (saida?.motivo) caiu(saida.motivo)
      else if (saida) setEncerrando((e) => e ?? { para: null, porOutraAba: true })
    }
    const noAviso = (e: StorageEvent) => e.key === SAIU && conferir()
    window.addEventListener('storage', noAviso)
    window.addEventListener('pageshow', conferir)
    document.addEventListener('visibilitychange', conferir)
    return () => {
      parar?.()
      window.removeEventListener('storage', noAviso)
      window.removeEventListener('pageshow', conferir)
      document.removeEventListener('visibilitychange', conferir)
    }
  }, [])
  const contas = useContas()
  const escritorio = useTabela('escritorio')[0]
  const assinatura = useTabela('assinatura')[0]
  const valor = useMemo<Sessao>(() => {
    const real = contas.find((u) => u.id === id && u.situacao === 'ativo') ?? null
    const usuario = real && verComo ? { ...real, papel: verComo.papel, vinculos: verComo.vinculos, excecoes: [] } : real
    const extra = { carteira_ligada: escritorio?.carteira_ligada ?? false, modulos: assinatura?.modulos ?? [] }
    const perfil = usuario ? perfilDe(usuario, extra) : null
    const passarPara = (novo: string | null) => {
      setVerComo(null)
      lembrar(novo)
      setId(novo)
    }
    // Gravado antes de mandar o que falta: se a página recarregar no meio, a saída se completa ao abrir.
    const encerrar = (para: string | null) => {
      pedirSaida(para, banco.escritorioId ?? '')
      setEncerrando({ para })
    }
    return {
      usuario,
      perfil,
      permissoes: perfil ? permissoesDoPerfil(perfil) : null,
      contas,
      entrar: (novo) => {
        setPerdeuConta(null)
        if (temServidor() && id && id !== novo) encerrar(novo)
        else passarPara(novo)
      },
      sair: () => (temServidor() && id ? encerrar(null) : passarPara(null)),
      verComo,
      definirVerComo: setVerComo,
    }
  }, [id, contas, escritorio, assinatura, verComo])
  // A página já saiu da tela (e gravou o que grava ao fechar): o que falta vai agora, e só então a sessão acaba.
  const encerrarJa = useRef<() => void>(() => {})
  useEffect(() => {
    if (!encerrando) return
    let vivo = true
    const api = banco.adaptador as AdaptadorApi
    // O "Sair" também revoga a extensão da pessoa, no mesmo prazo: depois dele não há mais credencial para isso.
    const revogar = encerrando.para === null && !encerrando.porOutraAba && id ? revogarExtensao(api, id, PRAZO_DE_ESCOAR_MS) : null
    encerrarJa.current = () => {
      if (!vivo) return
      vivo = false
      setVerComo(null)
      lembrar(encerrando.para)
      // A sessão acaba já, e não só quando a tela se redesenhar com a próxima pessoa.
      definirContexto(null)
      api.quemEstaNaTela()
      setId(encerrando.para)
      setEncerrando(null)
    }
    void Promise.all([api.escoar(), revogar]).then(() => encerrarJa.current())
    return () => {
      vivo = false
    }
  }, [encerrando]) // eslint-disable-line react-hooks/exhaustive-deps
  // Os repositórios conferem a permissão de quem está na tela: vale já nesta renderização, para os filhos.
  const ctx = useMemo<Contexto | null>(() => contextoExterno ?? (valor.perfil ? { ator: { tipo: 'pessoa', perfil: valor.perfil }, origem: 'tela' } : null), [contextoExterno, valor.perfil])
  definirContexto(ctx)
  // E de novo ao montar: o React pode desmontar e montar o efeito sem renderizar (StrictMode), e a limpeza
  // deixaria a tela agindo como sistema. A limpeza só tira o que é deste provedor, não o do que o substituiu.
  useLayoutEffect(() => {
    definirContexto(ctx)
    // Antes de a tela aparecer: se a pessoa é outra, a memória da anterior sai agora.
    ;(banco.adaptador as Partial<AdaptadorApi>).quemEstaNaTela?.()
    return () => {
      if (ctx && contextoAtual() === ctx) definirContexto(null)
    }
  }, [ctx])
  return (
    <Ctx.Provider value={valor}>
      {encerrando ? <EnviandoOQueFalta outro={encerrando.para ? 'Trocando de conta' : 'Saindo'} agora={encerrando.para ? 'Trocar agora' : 'Sair agora'} onAgora={() => encerrarJa.current()} /> : children}
      {perdeuConta && !falhouRevogar && (
        <p role="alert" className="bg-card text-foreground border-destructive fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg rounded-lg border px-3 py-2.5 text-sm">
          {perdeuConta}
        </p>
      )}
      {falhouRevogar && (
        <p role="alert" data-revogacao-pendente className="bg-card text-foreground border-destructive fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg rounded-lg border px-3 py-2.5 text-sm">
          Não consegui desligar a extensão de quem saiu: o navegador vinculado pode seguir registrando. Ela é desligada quando a pessoa entrar de novo aqui. Se for urgente, peça ao Administrador.
        </p>
      )}
    </Ctx.Provider>
  )
}

/**
 * Entre uma pessoa e outra (modo `api`), nada aparece até a leitura da que entrou: nem o da anterior, nem uma tela
 * vazia. A página monta uma vez só, já com a leitura: se montasse antes, o link com que a pessoa abriu se perderia.
 * `entrada`: sem ninguém dentro, a página é a tela de entrada, e ela aparece sempre: sair não depende do servidor.
 */
export function EsperaSessao({ children, entrada }: { children: ReactNode; entrada?: boolean }) {
  const sessao = useContext(Ctx)
  const trocando = useSyncExternalStore(
    (f) => banco.assinar(f),
    () => banco.trocando,
  )
  if (trocando ? entrada && !sessao?.usuario && api().naEntrada?.() : !api().outraNaTela?.()) return <>{children}</>
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center">
      <Carregando rotulo={trocando === 'sem_resposta' ? 'O servidor não respondeu. Tentando de novo' : trocando === 'nao_abriu' ? 'O servidor respondeu, mas não abriu o escritório. Tentando de novo' : 'Abrindo o escritório'} />
      {sessao?.usuario && (
        <Button variant="outline" onClick={sessao.sair}>
          Sair
        </Button>
      )}
    </div>
  )
}

/** Sessão atual. Fora do provider (stories antigas), cai na Administradora. */
export function useSessao(): Sessao & { usuario: UsuarioCfg; permissoes: Permissoes } {
  const s = useContext(Ctx)
  const u = s?.usuario ?? usuariosCfg[0]
  return { entrar: () => {}, sair: () => {}, contas: usuariosCfg, verComo: null, definirVerComo: () => {}, perfil: null, ...s, usuario: u, permissoes: s?.permissoes ?? permissoesDe(u) }
}

export function useSessaoBruta() {
  return useContext(Ctx)
}

/** Contas que conseguem entrar (ativas). */
export const contasAtivas = (contas: UsuarioCfg[]) => contas.filter((u) => u.situacao === 'ativo')
