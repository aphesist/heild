import { useState } from 'react'
import { Marca } from '@/components/compostos/marca'
import { Button } from '@/components/ui/button'
import { banco } from '@/nucleo/banco'
import type { AdaptadorApi } from '@/nucleo/banco/api'
import { useTabela } from '@/nucleo/react'

/** A versão do termo mostrado aqui; o servidor recusa se o dele for outro (TERMO_EXTENSAO). */
const TERMO = '2026-11-07'

/**
 * Os IDs da extensão publicada (Chrome e Edge). O código de vínculo só vai para eles: o ID vem no
 * endereço, e um link forjado não pode entregar a credencial da pessoa a outra extensão.
 */
const IDS = String(import.meta.env.VITE_HEILD_EXTENSAO_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean)

interface Navegador {
  runtime?: { sendMessage: (id: string, mensagem: unknown, resposta: (r?: { ok: boolean; erro?: string }) => void) => void; lastError?: { message?: string } }
}

const entregar = (id: string, codigo: string) =>
  new Promise<void>((resolve, reject) => {
    const runtime = (window as unknown as { chrome?: Navegador }).chrome?.runtime
    if (!runtime) return reject(new Error('Não encontrei a extensão neste navegador. Instale-a no Chrome ou no Edge e comece pelo botão "Vincular" dela.'))
    runtime.sendMessage(id, { tipo: 'heild:vincular', codigo }, (r) => {
      if (r?.ok) resolve()
      else reject(new Error(r?.erro ?? 'A extensão não respondeu. Comece pelo botão "Vincular" dela.'))
    })
  })

const SECOES: [string, string[]][] = [
  ['O que é registrado', [
    'Um sinal por minuto, só com a aba de um portal da lista à frente e se houve tecla ou clique no último minuto (sim ou não).',
    'O portal da lista e o CNPJ ou a inscrição do cliente. A página é lida no próprio navegador só para achar esse identificador.',
    'As pausas, que aparecem só no seu Meu tempo.',
  ]],
  ['O que nunca é registrado', [
    'Conteúdo de página além do identificador, campos de formulário, senhas e certificado.',
    'Endereço completo, histórico, outras abas e sites fora da lista.',
    'Teclas digitadas, movimentos do mouse e imagens da tela.',
  ]],
]

/** `#/extensao/vincular` (EXTENSAO.md, 3.2): a lista, o que é lido, a ciência e o código de 60 s. */
export function VincularExtensao({ hash, usuarioId }: { hash: string; usuarioId: string }) {
  const id = new URLSearchParams(hash.split('?')[1] ?? '').get('extensao') ?? ''
  const portais = useTabela('portal_extensao').filter((p) => p.situacao === 'ativo')
  const [estado, setEstado] = useState<'ler' | 'vinculando' | 'vinculada'>('ler')
  const [erro, setErro] = useState<string | null>(null)
  const api = banco.adaptador as Partial<AdaptadorApi>

  const impedimento =
    api.nome !== 'api' ? 'A extensão só se vincula à Heild ligada ao servidor: esta é a demonstração, que fica no navegador.'
      : !IDS.includes(id) ? 'Este endereço não veio da extensão da Heild. Abra a extensão e clique em "Vincular".'
        : null

  const vincular = async () => {
    setErro(null)
    setEstado('vinculando')
    try {
      const navegador = /\bEdg\//.test(navigator.userAgent) ? 'edge' : 'chrome'
      const r = await api.chamarFerramenta!<{ codigo: string }>('extensao.vincular', { termo_versao: TERMO, navegador }, { escreve: true, usuarioId })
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
          {SECOES.map(([titulo, itens]) => (
            <section key={titulo} className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">{titulo}</h2>
              <ul className="text-muted-foreground list-disc pl-5 text-sm">
                {itens.map((i) => <li key={i}>{i}</li>)}
              </ul>
            </section>
          ))}
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">Portais da lista</h2>
            <ul className="text-muted-foreground list-disc pl-5 text-sm" data-portais>
              {portais.map((p) => <li key={p.id}>{p.portal}: {p.dominio}</li>)}
            </ul>
          </section>
          <p className="text-muted-foreground text-sm">O tempo registrado mede o esforço por cliente e não substitui o controle de ponto.</p>
          {impedimento ? (
            <p role="alert" className="text-sm" data-impedimento>{impedimento}</p>
          ) : estado === 'vinculada' ? (
            <p role="status" className="text-sm font-medium" data-vinculada>✓ Extensão vinculada. Você pode fechar esta aba.</p>
          ) : (
            <>
              {erro && <p role="alert" className="text-destructive text-sm">{erro}</p>}
              <Button type="button" size="lg" className="rounded-full" disabled={estado === 'vinculando'} onClick={() => void vincular()}>
                Li e estou ciente: vincular este navegador
              </Button>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
