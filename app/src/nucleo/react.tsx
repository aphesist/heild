import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Carregando, EstadoErro } from '@/components/kit/estados'
import { Button } from '@/components/ui/button'
import { banco } from './banco'
import type { AdaptadorApi } from './banco/api'
import type { Id, NomeTabela, Tabelas } from './modelo/entidades'
import { algunsNomes } from './banco/recusa'
import { contaGuardada } from './sessao-guardada'
import { escritorioAtivoGuardado, escritorioDeExemplo, escritoriosDeExemplo, guardarEscritorioAtivo, type EscritorioDeExemplo } from './semente'

/**
 * Ponte entre o banco e o React. O `BancoProvider` abre o escritório de
 * exemplo ativo antes de mostrar o app; os hooks leem tabelas e linhas e
 * renderizam de novo só quando a tabela lida muda.
 */

interface BancoContexto {
  escritorio: EscritorioDeExemplo
  /** Abre outro escritório de exemplo (os dados de cada um ficam guardados à parte). */
  trocarEscritorio: (id: Id) => Promise<void>
  /** Volta o escritório ativo aos dados de exemplo. */
  restaurar: () => Promise<void>
  /** Nome do adaptador em uso e a frase para o painel. */
  armazenamento: { nome: string; descricao: string }
}

const Ctx = createContext<BancoContexto | null>(null)

function useEstadoBanco() {
  return useSyncExternalStore(
    (f) => banco.assinar(f),
    () => banco.estado,
  )
}

export function BancoProvider({ children, aoSair, escritorioInicial, escritorioFixo }: { children: ReactNode; /** Sai da conta guardada sem o escritório aberto. */ aoSair?: () => void; escritorioInicial?: Id; /** Escritório controlado por fora (o UI Lab troca de cenário pelo endereço); nada fica guardado. */ escritorioFixo?: Id }) {
  const [idLivre, setId] = useState(() => escritorioInicial ?? escritorioAtivoGuardado())
  const id = escritorioFixo ?? idLivre
  const estado = useEstadoBanco()
  const [tentativa, setTentativa] = useState(0)
  useEffect(() => {
    void banco.abrir(id, escritorioDeExemplo(id).semente)
  }, [id, tentativa])
  const trocarEscritorio = useCallback(async (novo: Id) => {
    guardarEscritorioAtivo(novo)
    setId(novo)
  }, [])
  const restaurar = useCallback(() => banco.restaurar(escritorioDeExemplo(id).semente), [id])
  const valor = useMemo<BancoContexto>(() => ({ escritorio: escritorioDeExemplo(id), trocarEscritorio, restaurar, armazenamento: { nome: banco.adaptador.nome, descricao: banco.adaptador.descricao } }), [id, trocarEscritorio, restaurar])
  if (estado === 'erro')
    return (
      <EstadoErro className="min-h-dvh" titulo="Não foi possível abrir os dados do escritório" descricao={banco.erro} onTentar={() => setTentativa((n) => n + 1)}>
        {aoSair && contaGuardada() && (
          <Button variant="ghost" size="sm" className="rounded-full" onClick={() => (aoSair(), setTentativa((n) => n + 1))}>
            Sair
          </Button>
        )}
      </EstadoErro>
    )
  // Enquanto abre (ou troca de escritório), nada da tela antiga aparece misturado com a nova.
  if (estado === 'pronto' && banco.escritorioId !== null && banco.escritorioId !== id) return <EnviandoOQueFalta />
  if (estado !== 'pronto' || banco.escritorioId !== id) return <Carregando className="min-h-dvh" rotulo="Abrindo o escritório" />
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>
}

/** Abre o banco só se ainda não houver um provider acima (stories isoladas). */
export function BancoOpcional({ children }: { children: ReactNode }) {
  return useContext(Ctx) ? <>{children}</> : <BancoProvider>{children}</BancoProvider>
}

export function useBanco(): BancoContexto {
  const c = useContext(Ctx)
  if (!c) return { escritorio: escritoriosDeExemplo[0], trocarEscritorio: async () => {}, restaurar: async () => {}, armazenamento: { nome: banco.adaptador.nome, descricao: banco.adaptador.descricao } }
  return c
}

export const temBanco = () => banco.estado === 'pronto'

/** Antes de encerrar a sessão ou trocar de escritório: o que a pessoa fez e ainda não foi respondido vai agora, com prazo. */
export function EnviandoOQueFalta({ outro = 'Abrindo o escritório', agora, onAgora }: { outro?: string; /** Encerra sem esperar: o que não foi fica guardado para quando a pessoa voltar. */ agora?: string; onAgora?: () => void }) {
  const aCada = (f: () => void) => {
    const relogio = window.setInterval(f, 150)
    return () => window.clearInterval(relogio)
  }
  const falta = useSyncExternalStore(aCada, () => (banco.adaptador as Partial<AdaptadorApi>).faltaEnviar?.() ?? 0)
  // O efeito de uma decisão que ainda espera um serviço: este não fica guardado, e a pessoa sabe antes de sair.
  const porConcluir = useSyncExternalStore(aCada, () => algunsNomes([...new Set((banco.adaptador as Partial<AdaptadorApi>).efeitosPorConcluir?.() ?? [])]))
  const rotulo = falta ? `Enviando o que falta (${falta})` : outro
  if (!onAgora) return <Carregando className="min-h-dvh" rotulo={rotulo} />
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center">
      <Carregando rotulo={rotulo} />
      <Button variant="outline" className="rounded-full" onClick={onAgora}>
        {agora}
      </Button>
      {porConcluir && (
        <p role="alert" className="mt-4 max-w-sm px-4 text-center text-sm text-pretty">
          Falta concluir {porConcluir}. Se sair agora, isso não será feito, e você terá de refazer. Esperando, a saída termina sozinha, em até um minuto.
        </p>
      )}
      {falta > 0 && !porConcluir && <p className="text-muted-foreground mt-3 max-w-sm px-4 text-center text-sm text-pretty">O que não der tempo de enviar fica guardado neste navegador e vai quando você entrar de novo. Decisão de cartão não fica para depois: você decide de novo.</p>}
    </div>
  )
}

/** Todas as linhas de uma tabela (com as arquivadas). Re-renderiza só quando ela muda. */
export function useTabela<K extends NomeTabela>(tabela: K): Tabelas[K][] {
  return useSyncExternalStore(
    (avisar) => banco.assinar((mudou) => (mudou.size === 0 || mudou.has(tabela)) && avisar()),
    () => banco.ler(tabela),
  )
}

/** Uma linha pelo id (ou `undefined`). */
export function useRegistro<K extends NomeTabela>(tabela: K, id: Id | null | undefined): Tabelas[K] | undefined {
  const linhas = useTabela(tabela)
  return useMemo(() => (id ? linhas.find((r) => r.id === id) : undefined), [linhas, id])
}

/** Versão do banco inteiro: muda a cada escrita (para memos que leem várias tabelas). */
export function useVersaoBanco(): number {
  return useSyncExternalStore(
    (f) => banco.assinar(f),
    () => banco.versao,
  )
}

/** O escritório ativo (linha da tabela `escritorio`). */
export function useEscritorio() {
  return useTabela('escritorio')[0]
}

