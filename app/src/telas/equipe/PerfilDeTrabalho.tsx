import { CameraIcon, TrashIcon } from '@phosphor-icons/react'
import { useRef } from 'react'
import { useLoja } from '@/ambiente/loja'
import { ValorEditavel } from '@/components/kit/valor-editavel'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { useRegistro } from '@/nucleo/react'
import { atualizarPerfil, extrasDaConta } from '@/nucleo/repositorios/equipe'

/** Reduz a foto escolhida a um quadrado de 192 px (cabe no registro, sem serviço de arquivo). */
async function quadrado(arquivo: File, lado = 192): Promise<string> {
  const img = await createImageBitmap(arquivo)
  const corte = Math.min(img.width, img.height)
  const tela = document.createElement('canvas')
  tela.width = tela.height = lado
  tela.getContext('2d')!.drawImage(img, (img.width - corte) / 2, (img.height - corte) / 2, corte, corte, 0, 0, lado, lado)
  img.close()
  return tela.toDataURL('image/jpeg', 0.82)
}

/** O que a própria pessoa mostra no diretório: foto e telefone de trabalho. */
export function PerfilDeTrabalho({ usuarioId }: { usuarioId: string }) {
  const loja = useLoja()
  const linha = useRegistro('usuario', usuarioId)
  const entrada = useRef<HTMLInputElement>(null)
  if (!linha) return null
  const extras = extrasDaConta(linha)
  const avisar = (e: unknown) => loja.toastErro(e instanceof Error ? e.message : String(e))
  const tirarFoto = () => {
    try {
      atualizarPerfil(usuarioId, { foto: '' })
    } catch (e) {
      avisar(e)
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <Avatar nome={linha.nome} foto={extras.foto} tamanho="lg" />
      <div className="flex min-w-0 grow basis-40 flex-col items-start gap-1">
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => entrada.current?.click()}>
            <CameraIcon /> {extras.foto ? 'Trocar foto' : 'Escolher foto'}
          </Button>
          {extras.foto && (
            <Button type="button" size="sm" variant="ghost" className="text-muted-foreground rounded-full" onClick={tirarFoto}>
              <TrashIcon /> Tirar
            </Button>
          )}
        </div>
        <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
          <span className="text-muted-foreground shrink-0">Telefone de trabalho:</span>
          <ValorEditavel
            rotulo="Telefone de trabalho"
            valor={extras.telefone ?? ''}
            vazio="sem telefone"
            config={{ tipo: 'texto', placeholder: '(11) 90000-0000', validar: (v) => (v && v.replace(/\D/g, '').length < 8 ? 'Telefone incompleto.' : null) }}
            onMudar={(v) => atualizarPerfil(usuarioId, { telefone: String(v) })}
          />
        </span>
        <input
          ref={entrada}
          type="file"
          accept="image/*"
          className="sr-only"
          aria-label="Foto de perfil"
          onChange={async (e) => {
            const arquivo = e.target.files?.[0]
            e.target.value = ''
            if (!arquivo) return
            try {
              atualizarPerfil(usuarioId, { foto: await quadrado(arquivo) })
            } catch (x) {
              avisar(x instanceof DOMException ? new Error('Não consegui ler essa imagem. Escolha um JPG ou PNG.') : x)
            }
          }}
        />
      </div>
    </div>
  )
}
