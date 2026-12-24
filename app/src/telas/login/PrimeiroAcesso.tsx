import { SemQuebra, semQuebrarCodigo } from '@/lib/siglas'
import { concorda, plural } from '@/lib/plural'
import { ArrowLeftIcon, ClockCounterClockwiseIcon, KeyIcon, LockKeyIcon, WarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Campo, CampoTexto, Passos } from '@/components/ui/formulario'
import type { UsuarioCfg } from '@/dados/configuracoes'
import { rotuloSetorCurto } from '@/nucleo/permissoes'
import { concluirPrimeiroAcesso, conferirCodigo, exigeSegundoFator, extrasDaConta, formatarCodigo, type Conferencia, type MotivoRecusa } from '@/nucleo/repositorios/equipe'
import { banco } from '@/nucleo/banco'
import { CamposSenha, erroDaSenha, motivoSeguranca, NavegacaoPasso, PassoSeguranca, TermoDaEquipe } from './passos'

const rotuloPapel = { administrador: 'Administrador', gestor: 'Gestor', colaborador: 'Membro' }
const PASSOS_PRIMEIRO_ACESSO = ['Código', 'Você', 'Senha', 'Segurança', 'Termo']

export interface Recusa {
  motivo: MotivoRecusa
  restantes?: number
  liberaEm?: string
}

/** O aviso de cada recusa do código: o que houve e o que fazer agora. */
export function AvisoRecusa({ recusa, onEntrada }: { recusa: Recusa; onEntrada: () => void }) {
  const hora = recusa.liberaEm ? new Date(recusa.liberaEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''
  const textos: Record<MotivoRecusa, string> = {
    CODIGO_INVALIDO: `E-mail ou código não conferem. Confira as letras e os números; se recebeu mais de um código, vale o mais novo.${recusa.restantes !== undefined ? ` ${concorda(recusa.restantes, 'Resta', 'Restam')} ${plural(recusa.restantes, 'tentativa', 'tentativas')}.` : ''}`,
    CODIGO_VENCIDO: 'Este código venceu: ele vale 48 horas. Peça um novo ao Administrador do escritório.',
    CODIGO_JA_USADO: 'Este código já foi usado. Se foi você, entre com o e-mail e a senha; se não foi, avise o Administrador.',
    LIMITE_TAXA: `Muitas tentativas. Tente de novo${hora ? ` depois das ${hora}` : ' mais tarde'} ou peça um código novo ao Administrador.`,
  }
  const Icone = { CODIGO_INVALIDO: WarningIcon, CODIGO_VENCIDO: ClockCounterClockwiseIcon, CODIGO_JA_USADO: KeyIcon, LIMITE_TAXA: LockKeyIcon }[recusa.motivo]
  return (
    <div role="alert" data-recusa={recusa.motivo} className="bg-warning/15 flex min-w-0 items-start gap-2 rounded-md px-3 py-2.5 text-sm">
      <Icone className="text-warning mt-0.5 size-4 shrink-0" />
      <span className="flex min-w-0 flex-col items-start gap-1">
        <span className="text-pretty">{semQuebrarCodigo(textos[recusa.motivo])}</span>
        {recusa.motivo === 'CODIGO_JA_USADO' && (
          <button type="button" className="cursor-pointer font-medium underline underline-offset-2" onClick={onEntrada}>
            Ir para a entrada
          </button>
        )}
      </span>
    </div>
  )
}

export interface InicioPrimeiroAcesso {
  passo?: number
  recusa?: Recusa
  conta?: UsuarioCfg
}

/**
 * Primeiro acesso por código (adendo de 15/11): e-mail e código, quem você é,
 * senha, verificação em duas etapas (quando o papel exige) e o termo.
 */
export function PrimeiroAcesso({ emailInicial = '', escritorio, politica, contas, onVoltar, onEntrar, inicio }: { emailInicial?: string; escritorio: string; politica?: string; contas: UsuarioCfg[]; onVoltar: () => void; onEntrar: (usuarioId: string) => void; /** UI Lab: abre num passo ou numa recusa. */ inicio?: InicioPrimeiroAcesso }) {
  const [passo, setPasso] = useState(inicio?.passo ?? 0)
  const [email, setEmail] = useState(inicio?.conta?.email ?? emailInicial)
  const [codigo, setCodigo] = useState('')
  const [recusa, setRecusa] = useState<Recusa | null>(inicio?.recusa ?? null)
  const [acesso, setAcesso] = useState<Extract<Conferencia, { ok: true }> | null>(inicio?.conta ? { ok: true, usuarioId: inicio.conta.id, conviteId: '' } : null)
  const [nome, setNome] = useState('')
  const [telefone, setTelefone] = useState('')
  const [senha, setSenha] = useState('')
  const [senha2, setSenha2] = useState('')
  const [codigos, setCodigos] = useState<string[] | null>(null)
  const [termo, setTermo] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const conta = inicio?.conta ?? contas.find((u) => u.id === acesso?.usuarioId)
  const obrigatoria = conta ? exigeSegundoFator(conta.papel, politica) : false

  const voltar = () => {
    setErro(null)
    if (passo <= 1) {
      setPasso(0)
      setAcesso(null)
      if (passo === 0) onVoltar()
    } else setPasso((p) => p - 1)
  }

  const conferir = async () => {
    setRecusa(null)
    setOcupado(true)
    const r = await conferirCodigo(email, codigo)
    setOcupado(false)
    if (!r.ok) return setRecusa(r)
    setAcesso(r)
    const linha = banco.obter('usuario', r.usuarioId)
    const extras = extrasDaConta(linha)
    setNome(extras.sem_nome ? '' : (linha?.nome ?? ''))
    setTelefone(extras.telefone ?? '')
    setPasso(1)
  }

  const avancar = async () => {
    setErro(null)
    if (passo === 1) {
      if (!nome.trim()) return setErro('Diga o seu nome.')
      return setPasso(2)
    }
    if (passo === 2) {
      const e = erroDaSenha(senha, senha2)
      if (e) return setErro(e)
      return setPasso(3)
    }
    if (!termo) return setErro('Para entrar, aceite o termo da equipe.')
    try {
      setOcupado(true)
      await concluirPrimeiroAcesso({ usuarioId: acesso!.usuarioId, conviteId: acesso!.conviteId, nome, telefone, codigosRecuperacao: codigos })
      onEntrar(acesso!.usuarioId)
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e))
    } finally {
      setOcupado(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm" data-primeiro-acesso={passo}>
      <p className="text-muted-foreground text-pretty">
        {passo === 0 || !conta
          ? <SemQuebra>{'Use o e-mail do trabalho e o código que o Administrador do escritório entregou. O código vale uma vez, por 48 horas.'}</SemQuebra>
          : `${conta.email} entra como ${rotuloPapel[conta.papel]}${conta.vinculos.length ? ` em ${conta.vinculos.map((v) => `${rotuloSetorCurto[v.setor]}${v.modo === 'gestao' ? ' (gestão)' : ''}`).join(', ')}` : ''}.`}
      </p>
      <Passos passos={PASSOS_PRIMEIRO_ACESSO} atual={passo} />
      {passo === 3 && conta ? (
        <PassoSeguranca
          email={conta.email}
          escritorio={escritorio}
          obrigatoria={obrigatoria}
          motivo={motivoSeguranca(conta.papel, obrigatoria)}
          onVoltar={voltar}
          onPronto={(c) => {
            setCodigos(c)
            setPasso(4)
          }}
        />
      ) : (
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void (passo === 0 ? conferir() : avancar())
          }}
        >
          {passo === 0 && (
            <>
              <Campo rotulo="E-mail">{(id) => <CampoTexto id={id} tipo="email" valor={email} onMudar={setEmail} />}</Campo>
              <Campo rotulo="Código de acesso" ajuda="12 letras e números; maiúsculas e hífens entram sozinhos.">
                {(id) => <CampoTexto id={id} valor={codigo} onMudar={(v) => setCodigo(formatarCodigo(v))} mono placeholder="XXXX-XXXX-XXXX" />}
              </Campo>
              {recusa && <AvisoRecusa recusa={recusa} onEntrada={onVoltar} />}
            </>
          )}
          {passo === 1 && (
            <>
              <Campo rotulo="Seu nome" erro={erro ?? undefined}>
                {(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} />}
              </Campo>
              <Campo rotulo="Telefone de trabalho (opcional)" ajuda="Aparece no diretório da equipe.">
                {(id) => <CampoTexto id={id} tipo="tel" valor={telefone} onMudar={setTelefone} />}
              </Campo>
            </>
          )}
          {passo === 2 && <CamposSenha senha={senha} repetida={senha2} onSenha={setSenha} onRepetida={setSenha2} erro={erro} />}
          {passo === 4 && <TermoDaEquipe aceito={termo} onAceito={setTermo} erro={erro} />}
          {passo === 0 ? (
            <>
              <Button type="submit" className="rounded-full" disabled={!email || formatarCodigo(codigo).length < 14 || ocupado}>
                Continuar
              </Button>
              <button type="button" className="text-muted-foreground flex cursor-pointer items-center gap-1 self-center text-sm" onClick={onVoltar}>
                <ArrowLeftIcon className="size-3.5" /> Voltar para entrar
              </button>
            </>
          ) : (
            <NavegacaoPasso onVoltar={voltar} acao={passo === 4 ? 'Aceitar e entrar' : 'Continuar'} ocupado={ocupado} />
          )}
        </form>
      )}
    </div>
  )
}
