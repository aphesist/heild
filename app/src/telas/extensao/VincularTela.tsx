import { useEffect, useState } from 'react'
import { revogacoesPendentes, revogarExtensao } from '@/ambiente/saida'
import { Marca } from '@/components/compostos/marca'
import { Button } from '@/components/ui/button'
import { banco } from '@/nucleo/banco'
import { daSessao } from '@/nucleo/continuar'
import type { AdaptadorApi } from '@/nucleo/banco/api'
import { useTabela } from '@/nucleo/react'
import type { UsuarioCfg } from '@/dados/configuracoes'
import { TextoDoTermo, VERSAO_TERMO } from '@/telas/timesheet/termo'
import { idPermitido } from './ids'

interface PortalMedido {
  id: string
  portal: string
  dominios: string[]
}

interface Navegador {
  runtime?: { sendMessage: (id: string, mensagem: unknown, resposta: (r?: { ok: boolean; erro?: string }) => void) => void; lastError?: { message?: string } }
}

const entregar = (id: string, codigo: string) =>
  daSessao(
    new Promise<void>((resolve, reject) => {
      const runtime = (window as unknown as { chrome?: Navegador }).chrome?.runtime
      if (!runtime) return reject(new Error('Não encontrei a extensão neste navegador. Instale-a no Chrome ou no Edge e comece pelo botão "Vincular" dela.'))
      runtime.sendMessage(id, { tipo: 'heild:vincular', codigo }, (r) => {
        if (r?.ok) resolve()
        else reject(new Error(r?.erro ?? 'A extensão não respondeu. Comece pelo botão "Vincular" dela.'))
      })
    }),
  )

/** `#/extensao/vincular` (EXTENSAO.md, 3.2): a lista, o que é lido, a ciência e o código de 60 s. */
export function VincularExtensao({ hash, usuario, onTrocar }: { hash: string; usuario: UsuarioCfg; onTrocar: () => void }) {
  const id = new URLSearchParams(hash.split('?')[1] ?? '').get('extensao') ?? ''
  const escritorio = useTabela('escritorio')[0]
  const [portais, setPortais] = useState<PortalMedido[] | null>(null)
  const [estado, setEstado] = useState<'ler' | 'vinculando' | 'vinculada'>('ler')
  const [erro, setErro] = useState<string | null>(null)
  const api = banco.adaptador as Partial<AdaptadorApi>

  const impedimento =
    api.nome !== 'api' ? 'A extensão só se vincula à Heild ligada ao servidor: esta é a demonstração, que fica no navegador.'
      : !idPermitido(id, import.meta.env.VITE_HEILD_EXTENSAO_IDS) ? 'Este endereço não veio da extensão da Heild. Abra a extensão e clique em "Vincular".'
        : null

  // Os endereços que serão medidos, um a um, como o servidor os manda à extensão.
  useEffect(() => {
    if (api.nome !== 'api') return
    let vivo = true
    api.chamarFerramenta!<{ portais: PortalMedido[] }>('extensao.configuracao', {}, { usuarioId: usuario.id })
      .then((r) => {
        if (!vivo) return
        if (r.dados) setPortais(r.dados.portais)
        else setErro(r.mensagem ?? 'Não consegui ler a lista de portais.')
      })
      .catch(() => vivo && setErro('Sem conexão: não consegui ler a lista de portais. Recarregue a página.'))
    return () => {
      vivo = false
    }
  }, [api, usuario.id])

  const vincular = async () => {
    setErro(null)
    setEstado('vinculando')
    try {
      // Um "Sair" que ficou por revogar sai antes: depois, derrubaria o vínculo novo.
      if (revogacoesPendentes().includes(usuario.id) && !(await revogarExtensao(api, usuario.id))) throw new Error('Há um desligamento anterior da extensão que não saiu. Tente de novo com conexão.')
      const navegador = /\bEdg\//.test(navigator.userAgent) ? 'edge' : 'chrome'
      const r = await api.chamarFerramenta!<{ codigo: string }>('extensao.vincular', { termo_versao: VERSAO_TERMO, navegador }, { escreve: true, usuarioId: usuario.id, oque: 'o vínculo da extensão', naDuvida: 'Se a extensão não mostrar a sua conta, vincule de novo.' })
      if (!r.dados) throw new Error(r.mensagem ?? 'Não consegui gerar o código de vínculo.')
      await entregar(id, r.dados.codigo)
      setEstado('vinculada')
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não consegui vincular.')
      setEstado('ler')
    }
  }

  return (
    <div className="from-background to-background-end text-foreground flex min-h-dvh flex-col bg-gradient-to-b">
      <header className="flex h-12 shrink-0 items-center gap-2.5 px-[16px] pt-4 sm:mt-4">
        <Marca />
      </header>
      <main className="flex flex-1 flex-col items-center px-4 py-10 sm:py-14">
        <div className="flex w-full max-w-lg flex-col gap-6">
          <h1 className="text-muted-foreground text-center text-3xl font-light tracking-tight">Vincular a extensão</h1>
          <section className="bg-sunken flex flex-col items-start gap-1 rounded-lg px-3 py-2.5 text-sm" data-conta>
            <p>
              A extensão será vinculada a <strong className="font-medium">{usuario.nome}</strong> ({usuario.email}), de {escritorio?.nome_fantasia}.
            </p>
            <Button type="button" variant="link" className="h-auto p-0" onClick={onTrocar}>
              Não é você? Trocar de conta
            </Button>
          </section>
          <TextoDoTermo />
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">Endereços medidos</h2>
            <ul className="text-muted-foreground list-disc pl-5 text-sm break-words" data-portais>
              {portais?.filter((p) => p.dominios.length).map((p) => <li key={p.id}>{p.portal}: {p.dominios.join(', ')}</li>)}
            </ul>
          </section>
          {impedimento ? (
            <p role="alert" className="text-sm" data-impedimento>{impedimento}</p>
          ) : estado === 'vinculada' ? (
            <p role="status" className="text-sm font-medium" data-vinculada>✓ Extensão vinculada. Você pode fechar esta aba.</p>
          ) : (
            <>
              {erro && <p role="alert" className="text-destructive text-sm">{erro}</p>}
              <Button type="button" size="lg" className="rounded-full" disabled={estado === 'vinculando' || !portais} onClick={() => void vincular()}>
                Li e estou ciente: vincular este navegador
              </Button>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
