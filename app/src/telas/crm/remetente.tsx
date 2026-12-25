import { SemQuebra } from '@/lib/siglas'
import { SealCheckIcon, UserPlusIcon, WarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Aviso } from '@/components/kit'
import { Button } from '@/components/ui/button'
import { Campo, CampoEscolha, CampoTexto, GavetaFormulario } from '@/components/ui/formulario'
import type { ContatoCliente } from '@/ambiente/clientes'
import type { ConversaCrm, ItemConversa } from '@/dados/crm'
import { cn } from '@/lib/utils'

/**
 * E-mail de quem a equipe ainda não sabe se fala pelo cliente
 * (`remetente_nao_confirmado` em cada mensagem). Dois casos: o provedor não
 * comprovou o endereço, e alguém pode estar se passando pelo cliente; ou o
 * endereço é verdadeiro, mas de alguém que não é contato dele. Enquanto uma
 * pessoa não confirma, a conversa não oferece enviar documento nem mudar cadastro.
 */

export const diaEHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ', às ')

type Mensagem = Extract<ItemConversa, { tipo: 'mensagem' }>
export type MotivoRemetente = NonNullable<Mensagem['remetente_motivo']>
export interface Pendencia {
  motivo: MotivoRemetente
  nome: string
  contato: string
}

const pendente = (i: ItemConversa): i is Mensagem => i.tipo === 'mensagem' && !!i.remetente_nao_confirmado && !i.remetente_confirmado
const motivoDe = (m: Mensagem): MotivoRemetente => m.remetente_motivo ?? 'sem_prova'
const quemEscreveu = (c: Pick<ConversaCrm, 'pessoa'>, m: Mensagem) => m.remetente ?? { nome: c.pessoa.nome, contato: c.pessoa.contato }

/** Há mensagem de remetente que ninguém confirmou ainda. */
export const semConfirmacao = (c: Pick<ConversaCrm, 'itens'>) => c.itens.some(pendente)

/** O que confirmar agora: primeiro o endereço sem prova, que é o mais grave; depois, quem não é contato. */
export function pendenciaDe(c: Pick<ConversaCrm, 'itens' | 'pessoa'>): Pendencia | null {
  const abertas = c.itens.filter(pendente)
  const m = abertas.find((x) => motivoDe(x) === 'sem_prova') ?? abertas[0]
  return m ? { motivo: motivoDe(m), ...quemEscreveu(c, m) } : null
}

/** Confirma as mensagens que já chegaram desta pessoa, por este motivo; as outras e as próximas continuam a pedir. */
export const confirmarRemetente = (c: ConversaCrm, p: Pendencia, por: string, em: string): ConversaCrm => ({
  ...c,
  itens: c.itens.map((i) => (pendente(i) && motivoDe(i) === p.motivo && quemEscreveu(c, i).contato === p.contato ? { ...i, remetente_confirmado: { por, em } } : i)),
})

/** Quem foi confirmado, não é contato do cliente e ainda pode virar um. */
export function contatoAOferecer(c: ConversaCrm, contatos: ContatoCliente[]): Pendencia | null {
  if (!c.clienteId) return null
  const m = c.itens.find((i): i is Mensagem => i.tipo === 'mensagem' && i.remetente_motivo === 'nao_e_contato' && !!i.remetente_confirmado && !!i.remetente && !c.contatos_dispensados?.includes(i.remetente.contato) && !contatos.some((k) => k.email?.toLowerCase() === i.remetente!.contato.toLowerCase()))
  return m?.remetente ? { motivo: 'nao_e_contato', ...m.remetente } : null
}

export const TRAVA_REMETENTE = 'depois de confirmar o remetente'

/** O que a pessoa precisa saber e o que ela afirma, em cada caso. */
export const pedidoDeConfirmacao = (p: Pendencia, cliente = 'o cliente') =>
  p.motivo === 'nao_e_contato'
    ? {
        titulo: `${p.nome} fala por ${cliente}?`,
        descricao: `O e-mail veio de ${p.contato}, que não está nos contatos do cliente. Confira por outro meio: pergunte a um contato do cadastro, por telefone, se essa pessoa fala pela empresa. Vale só para as mensagens que já chegaram e fica registrado com o seu nome.`,
        acao: 'Conferi: esta pessoa fala pelo cliente',
      }
    : {
        titulo: `Foi mesmo ${p.nome} quem escreveu?`,
        descricao: `O e-mail veio de ${p.contato}. Confira por outro meio: fale com ${p.nome} por um telefone do cadastro, nunca pelo que veio na mensagem. Vale só para as mensagens que já chegaram e fica registrado com o seu nome.`,
        acao: 'Conferi: este e-mail é do cliente',
      }
export const porQueTravou = (p: Pendencia | null) => (p?.motivo === 'nao_e_contato' ? 'Confirme o remetente antes: quem escreveu não é contato do cliente.' : 'Confirme o remetente antes: alguém pode estar se passando pelo cliente.')

/** O aviso no alto da conversa, com o que significa, o que fica travado e a saída. */
export function AvisoRemetente({ pendencia, onConfirmar, className }: { pendencia: Pendencia; /** Ausente para quem não pode confirmar. */ onConfirmar?: () => void; className?: string }) {
  return (
    <Aviso tom="atencao" className={cn('[&>span]:basis-full', className)}>
      <span className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row">
        <span className="min-w-0">
          {pendencia.motivo === 'nao_e_contato' ? (
            <>
              <strong className="font-medium">Este endereço não é de um contato do cliente;</strong> confira quem é antes de mandar documento ou mudar cadastro.
            </>
          ) : (
            <>
              <strong className="font-medium">O endereço não foi confirmado;</strong> alguém pode estar se passando pelo cliente. Documento e cadastro ficam travados até a confirmação.
            </>
          )}
          <span className="text-muted-foreground block text-xs wrap-anywhere">{pendencia.motivo === 'nao_e_contato' ? `${pendencia.nome}, ${pendencia.contato}` : pendencia.contato}</span>
        </span>
        {onConfirmar && (
          <Button size="sm" variant="outline" className="shrink-0 rounded-full sm:ml-auto" onClick={onConfirmar}>
            Confirmar remetente
          </Button>
        )}
      </span>
    </Aviso>
  )
}

/** Passo à parte, depois de confirmar: pôr a pessoa nos contatos do cliente. Nunca acontece sozinho. */
export function OfertaContato({ pessoa, cliente, onAdicionar, onDispensar }: { pessoa: Pendencia; cliente: string; onAdicionar: () => void; onDispensar: () => void }) {
  return (
    <Aviso tom="neutro" icone={<UserPlusIcon className="text-muted-foreground size-4" aria-hidden />} className="[&>span]:basis-full">
      <span className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row sm:items-center">
        <span className="min-w-0 wrap-anywhere">
          {pessoa.nome} não está nos contatos de {cliente}<SemQuebra>. Sem isso, o próximo e-mail volta a pedir confirmação.</SemQuebra>
        </span>
        <span className="flex shrink-0 flex-wrap gap-1.5 sm:ml-auto">
          <Button size="sm" variant="outline" className="rounded-full" onClick={onAdicionar}>
            Adicionar como contato
          </Button>
          <Button size="sm" variant="ghost" className="rounded-full" onClick={onDispensar}>
            Agora não
          </Button>
        </span>
      </span>
    </Aviso>
  )
}

const papeis: ContatoCliente['papel'][] = ['financeiro', 'RH', 'fiscal da empresa', 'diretor financeiro', 'sócio', 'sócia', 'titular']

/** Nome e papel do contato novo. Os assuntos que ele recebe se escolhem na ficha: aqui entra sem nenhum. */
export function GavetaContato({ pessoa, cliente, onFechar, onSalvar }: { pessoa: Pendencia; cliente: string; onFechar: () => void; onSalvar: (c: ContatoCliente) => void }) {
  const [nome, setNome] = useState(pessoa.nome)
  const [papel, setPapel] = useState<ContatoCliente['papel']>('financeiro')
  return (
    <GavetaFormulario aberta onFechar={onFechar} titulo="Adicionar contato" descricao={`${cliente}. Entra sem receber guia nem aviso: os assuntos se escolhem na ficha do cliente.`} acao="Adicionar contato" acaoDesabilitada={!nome.trim()} onAcao={() => onSalvar({ nome: nome.trim(), papel, email: pessoa.contato, assuntos: [] })}>
      <Campo rotulo="Nome">{(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} />}</Campo>
      <Campo rotulo="Papel na empresa">{(id) => <CampoEscolha id={id} valor={papel} onMudar={setPapel} opcoes={papeis.map((x) => ({ valor: x, rotulo: x }))} />}</Campo>
      <p className="text-muted-foreground text-sm wrap-anywhere">E-mail: {pessoa.contato}</p>
    </GavetaFormulario>
  )
}

/** Na lista de conversas e na mensagem: por extenso, não só um ícone. */
export function SeloRemetente({ motivo = 'sem_prova', className }: { motivo?: MotivoRemetente; className?: string }) {
  return (
    <span className={cn('text-warning-text flex min-w-0 items-center gap-1 text-xs font-medium', className)}>
      <WarningIcon className="size-3.5 shrink-0" aria-hidden /> <span className="min-w-0 truncate">{motivo === 'nao_e_contato' ? 'não é contato do cliente' : 'remetente não confirmado'}</span>
    </span>
  )
}

/** Na mensagem: o que falta confirmar, ou quem confirmou e quando. */
export function MarcaRemetente({ m }: { m: Mensagem }) {
  if (!m.remetente_nao_confirmado) return null
  if (!m.remetente_confirmado) return <SeloRemetente motivo={motivoDe(m)} />
  return (
    <span className="text-muted-foreground flex min-w-0 items-start gap-1 text-xs">
      <SealCheckIcon className="text-success mt-px size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">
        {motivoDe(m) === 'nao_e_contato' ? 'fala pelo cliente: confirmado' : 'remetente confirmado'} por {m.remetente_confirmado.por}, {diaEHora(m.remetente_confirmado.em)}
      </span>
    </span>
  )
}
