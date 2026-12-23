import { ArrowLeftIcon, WarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto, Passos } from '@/components/ui/formulario'
import type { UsuarioCfg } from '@/dados/configuracoes'
import { agoraDemo } from '@/dados/timesheet-tempo'
import type { Convite } from '@/nucleo/modelo/entidades'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { exigeSegundoFator } from '@/nucleo/repositorios/equipe'
import { CamposSenha, erroDaSenha, motivoSeguranca, NavegacaoPasso, PassoSeguranca, TermoDaEquipe } from './passos'

const rotuloPapel = { administrador: 'Administrador', gestor: 'Gestor', colaborador: 'Membro' }

/**
 * Primeiro acesso por convite (S09-A90; 01, 2.4): link de 7 dias, confirmar a
 * identidade, definir a senha, ligar a verificação em duas etapas (obrigatória
 * para Administrador e Gestor) e aceitar o termo de uso da equipe.
 */
export function AceitarConvite({ conta, convite, escritorio, politica, onVoltar, onAceito }: { conta: UsuarioCfg; convite?: Convite; escritorio: string; politica?: string; onVoltar: () => void; onAceito: (u: UsuarioCfg, codigosRecuperacao: string[] | null) => void }) {
  const [passo, setPasso] = useState(0)
  const [nome, setNome] = useState(conta.nome)
  const [senha, setSenha] = useState('')
  const [senha2, setSenha2] = useState('')
  const [codigos, setCodigos] = useState<string[] | null>(null)
  const [termo, setTermo] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const expirado = convite ? new Date(convite.expira_em).getTime() < Date.parse(agoraDemo()) : false
  const obrigatoria = exigeSegundoFator(conta.papel, politica)
  const passos = ['Você', 'Senha', 'Segurança', 'Termo']

  if (expirado)
    return (
      <div className="flex flex-col gap-4 text-sm">
        <p className="bg-warning/15 flex items-start gap-2 rounded-md px-3 py-2.5">
          <WarningIcon className="text-warning mt-0.5 size-4 shrink-0" /> Este convite venceu em {new Date(convite!.expira_em).toLocaleDateString('pt-BR')}. Peça ao Administrador do escritório para reenviar: o novo vale mais 7 dias.
        </p>
        <Button variant="ghost" className="rounded-full" onClick={onVoltar}>
          <ArrowLeftIcon /> Voltar
        </Button>
      </div>
    )

  const voltar = () => {
    setErro(null)
    if (passo === 0) onVoltar()
    else setPasso((p) => p - 1)
  }
  const avancar = () => {
    setErro(null)
    if (passo === 0 && !nome.trim()) return setErro('Diga o seu nome.')
    if (passo === 1) {
      const e = erroDaSenha(senha, senha2)
      if (e) return setErro(e)
    }
    if (passo === 3) {
      if (!termo) return setErro('Para entrar, aceite o termo da equipe.')
      return onAceito({ ...conta, nome: nome.trim(), situacao: 'ativo', segundoFator: !!codigos, ultimoAcesso: 'agora (primeiro acesso)' }, codigos)
    }
    setPasso((p) => p + 1)
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="text-muted-foreground text-pretty">
        Convite de {escritorio} para {conta.email}: {rotuloPapel[conta.papel]}
        {conta.vinculos.length ? ` em ${conta.vinculos.map((v) => `${rotuloSetorCurto[v.setor]}${v.modo === 'gestao' ? ' (gestão)' : ''}`).join(', ')}` : ''}.{convite ? ` Vale até ${new Date(convite.expira_em).toLocaleDateString('pt-BR')}.` : ''}
      </p>
      <Passos passos={passos} atual={passo} />
      {passo === 2 ? (
        <PassoSeguranca
          email={conta.email}
          escritorio={escritorio}
          obrigatoria={obrigatoria}
          motivo={motivoSeguranca(conta.papel, obrigatoria)}
          onVoltar={voltar}
          onPronto={(c) => {
            setCodigos(c)
            setPasso(3)
          }}
        />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            avancar()
          }}
        >
          {passo === 0 && (
            <>
              <Campo rotulo="Seu nome" erro={erro ?? undefined}>
                {(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} />}
              </Campo>
              <Campo rotulo="E-mail">{(id) => <CampoTexto id={id} valor={conta.email} onMudar={() => {}} />}</Campo>
            </>
          )}
          {passo === 1 && <CamposSenha senha={senha} repetida={senha2} onSenha={setSenha} onRepetida={setSenha2} erro={erro} />}
          {passo === 3 && <TermoDaEquipe aceito={termo} onAceito={setTermo} erro={erro} />}
          <NavegacaoPasso onVoltar={voltar} acao={passo === 3 ? 'Aceitar e entrar' : 'Continuar'} />
        </form>
      )}
    </div>
  )
}
