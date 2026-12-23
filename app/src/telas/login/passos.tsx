import { ArrowLeftIcon, CheckIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto, Interruptor } from '@/components/ui/formulario'
import { ConfigurarVerificacao } from './VerificacaoDuasEtapas'

/** Peças que o convite por e-mail e o primeiro acesso por código dividem. */

/** Termo de uso da equipe (01, 2.4; 11, 5): o que a pessoa aceita antes de entrar. */
export const termoEquipe = [
  'As mensagens internas não se apagam: editar guarda a versão anterior, com autor e data (11, 1).',
  'O tempo de trabalho é registrado por cliente para saber o custo de cada um; você vê os seus dados primeiro e confirma o que o sistema deduziu (05).',
  'Os integrantes de IA agem em seu nome dentro do que a sua conta pode; o que sai ao cliente, paga, transmite ou assina passa por aprovação.',
  'Documentos e dados dos clientes ficam no escritório: nada de baixar para uso pessoal (LGPD).',
]

export const erroDaSenha = (senha: string, repetida: string) => (senha.length < 8 || !/\d/.test(senha) ? 'Pelo menos 8 caracteres, com um número.' : senha !== repetida ? 'As duas senhas não batem.' : null)

export function NavegacaoPasso({ onVoltar, acao = 'Continuar', ocupado }: { onVoltar: () => void; acao?: string; ocupado?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" className="rounded-full" onClick={onVoltar}>
        <ArrowLeftIcon /> Voltar
      </Button>
      <Button type="submit" className="ml-auto rounded-full" disabled={ocupado}>
        {acao}
      </Button>
    </div>
  )
}

export function CamposSenha({ senha, repetida, onSenha, onRepetida, erro }: { senha: string; repetida: string; onSenha: (v: string) => void; onRepetida: (v: string) => void; erro?: string | null }) {
  return (
    <>
      <Campo rotulo="Senha" ajuda="Pelo menos 8 caracteres, com um número.">
        {(id) => <CampoTexto id={id} tipo="password" valor={senha} onMudar={onSenha} />}
      </Campo>
      <Campo rotulo="Repita a senha" erro={erro ?? undefined}>
        {(id) => <CampoTexto id={id} tipo="password" valor={repetida} onMudar={onRepetida} />}
      </Campo>
    </>
  )
}

export function TermoDaEquipe({ aceito, onAceito, erro }: { aceito: boolean; onAceito: (v: boolean) => void; erro?: string | null }) {
  return (
    <>
      <ul className="bg-sunken/60 flex flex-col gap-2 rounded-md p-3">
        {termoEquipe.map((t) => (
          <li key={t} className="flex items-start gap-2">
            <CheckIcon className="mt-0.5 size-3.5 shrink-0" /> <span className="min-w-0">{t}</span>
          </li>
        ))}
      </ul>
      <Interruptor ligado={aceito} onMudar={onAceito} rotulo="Li e aceito o termo de uso da equipe" />
      {erro && (
        <p role="alert" className="text-destructive-text text-sm">
          {erro}
        </p>
      )}
    </>
  )
}

/**
 * O passo de segurança do primeiro acesso: obrigatório para Administrador e
 * Gestor (e para todos, se o escritório quiser); os demais podem ligar já ou
 * depois, em "Minha conta".
 */
export function PassoSeguranca({ email, escritorio, obrigatoria, motivo, ligarInicial, onVoltar, onPronto }: { email: string; escritorio: string; obrigatoria: boolean; motivo: string; ligarInicial?: boolean; onVoltar: () => void; /** `null`: seguiu sem ligar. */ onPronto: (codigos: string[] | null) => void }) {
  const [ligar, setLigar] = useState(obrigatoria || !!ligarInicial)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {obrigatoria ? (
        <div className="flex min-w-0 items-start gap-2" data-verificacao-obrigatoria>
          <ShieldCheckIcon className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
          <p className="min-w-0 text-pretty">
            <span className="font-medium">Verificação em duas etapas.</span> {motivo}
          </p>
        </div>
      ) : (
        <Interruptor ligado={ligar} onMudar={setLigar} rotulo="Verificação em duas etapas" detalhe={motivo} />
      )}
      {ligar ? (
        <ConfigurarVerificacao conta={email} escritorio={escritorio} onPronto={onPronto} onVoltar={onVoltar} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onPronto(null)
          }}
        >
          <NavegacaoPasso onVoltar={onVoltar} />
        </form>
      )}
    </div>
  )
}

export const motivoSeguranca = (papel: string, obrigatoria: boolean) => (!obrigatoria ? 'Recomendada. Dá para ligar depois, em Minha conta.' : papel === 'administrador' ? 'Obrigatória para Administrador.' : papel === 'gestor' ? 'Obrigatória para Gestor.' : 'Este escritório exige de toda a equipe.')
