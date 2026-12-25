import { ClockIcon, ChatsCircleIcon, ChatsTeardropIcon, DeviceMobileIcon, EnvelopeSimpleIcon, EyeSlashIcon, HourglassIcon, LinkBreakIcon, MoonIcon, NewspaperIcon, PencilSimpleIcon, QuestionIcon, ReceiptIcon, SunHorizonIcon, TrafficSignalIcon, UserPlusIcon, WarningIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { ItemConversa } from '@/dados/crm'
import { registrar, repos } from '@/nucleo/repositorios'
import { numeroNoAr, useNumeros } from '@/telas/crm/numero-unico/canais'
import { passarTempoNoFluxo, retomarTriagem, prepararEnvio, proximaSaida, proximoExpediente, receber, soltarFila } from '@/telas/crm/numero-unico/motor'
import { useAcoesInternas } from './interna'
import { useLoja } from './loja'
import { useSessaoBruta } from './sessao'
import { agoraCrm, dataDoMomento, horaDoCrm, useMomento } from '@/telas/crm/numero-unico/relogio'

const hora = horaDoCrm

/**
 * S05 no painel Demonstração: o que de fora acontece com o CRM e com a
 * comunicação interna (o cliente apaga ou edita, o e-mail volta, o documento
 * fica sem abrir, um colega escreve, o resumo da manhã sai).
 */
export function LabS05({ onFeito }: { onFeito: () => void }) {
  const loja = useLoja()
  const sessao = useSessaoBruta()
  const acoes = useAcoesInternas()
  const [numeros, setNumeros] = useNumeros()
  const [momento, setMomento] = useMomento()
  if (!sessao?.usuario) return null
  const eu = sessao.usuario
  const conversa = (id: string) => loja.conversas.find((c) => c.id === id) ?? loja.conversas.find((c) => !c.lead && !c.transferidaPara)
  const mudarUltimaDoCliente = (f: (i: Extract<ItemConversa, { tipo: 'mensagem' }>) => Extract<ItemConversa, { tipo: 'mensagem' }>, texto: string) => {
    const c = conversa('cv2')
    if (!c) return
    const idx = c.itens.map((i) => i.tipo === 'mensagem' && i.de === 'cliente').lastIndexOf(true)
    if (idx < 0) return
    loja.salvarConversa({ ...c, itens: c.itens.map((i, k) => (k === idx && i.tipo === 'mensagem' ? f(i) : i)) })
    loja.toast(texto, { modulo: 'crm', aba: 'conversas', conversa: c.id }, 'Ver')
  }
  // Número único (04, adendo): o que o cliente faz no compartilhado e o que acontece com o número.
  const chega = (m: Parameters<typeof receber>[1]) => {
    const id = receber(loja, m)
    loja.toast(`${m.nome ?? m.contato} escreveu no número do escritório.`, { modulo: 'crm', aba: 'conversas', conversa: id }, 'Ver')
  }
  const irPara = (d: Date) => setMomento({ dia: d.toLocaleDateString('sv-SE'), hora: d.toTimeString().slice(0, 5) })
  /** A guia do c1 sai e o aviso segue o modo da categoria; à noite, no automático, fica na fila. */
  const avisarGuia = (quando?: Date) => {
    const r = prepararEnvio(loja, { categoria: 'guia_emitida', clienteId: 'c1', quando })
    if (r.modo === 'desligado') return loja.toast('O aviso de guia emitida está desligado: nada foi ao cliente.')
    loja.toast(r.modo === 'cartao' ? 'A guia saiu e o aviso espera aprovação.' : r.sair_em ? 'A guia saiu e o aviso ficou na fila até as 8h.' : 'A guia saiu e o aviso foi ao cliente.', { modulo: 'crm', aba: 'conversas', conversa: r.conversa }, 'Ver')
  }
  const compartilhado = numeros.find((n) => n.modo === 'compartilhado')
  const numeroUnico: [ReactNode, string, () => void][] = [
    [<ChatsCircleIcon key="n1" />, 'Cliente escreve no número compartilhado', () => chega({ texto: 'Oi, bom dia! Preciso de uma ajuda aí', nome: 'Rogério Silva', papel: 'sócio', contato: '+55 11 96001-7788', clienteId: 'c1' })],
    [<ChatsCircleIcon key="n2" />, 'O mesmo cliente responde: é da folha', () => chega({ texto: 'É sobre a folha: contratei um funcionário novo e ele começa segunda', nome: 'Rogério Silva', papel: 'sócio', contato: '+55 11 96001-7788', clienteId: 'c1' })],
    [<QuestionIcon key="n3" />, 'Número desconhecido escreve', () => chega({ texto: 'Olá, vocês fazem abertura de empresa? Quero abrir uma empresa', contato: '+55 11 95550-3344' })],
    [<WarningIcon key="n4" />, 'Cliente reclama no compartilhado', () => chega({ texto: 'Isso é um absurdo, ninguém me responde desde ontem', nome: 'Sandra Melo', papel: 'financeiro', contato: '+55 11 96002-1199', clienteId: 'c2' })],
    [<HourglassIcon key="n5" />, 'Cliente some no meio do chatbot', () => {
      const c = [...loja.conversas].reverse().find((x) => x.no_fluxo === 'menu')
      if (!c) throw new Error('Nenhuma conversa no chatbot agora. Ponha a triagem do número no chatbot e mande uma mensagem.')
      const lembrou = !!(c.execucao_fluxo as { lembrete_enviado?: boolean } | undefined)?.lembrete_enviado
      passarTempoNoFluxo(loja, c.id, lembrou ? 30 : 10)
      loja.toast(lembrou ? 'Passou o tempo: a conversa foi para uma pessoa.' : 'Passaram 10 minutos: saiu o lembrete.', { modulo: 'crm', aba: 'conversas', conversa: c.id }, 'Ver')
    }],
    [<ClockIcon key="n8" />, 'O expediente abre', () => {
      const esperando = loja.conversas.filter((x) => x.no_fluxo === 'aguardando_abertura')
      if (!esperando.length) throw new Error('Nenhuma conversa à espera de abrir. Ligue o horário de atendimento e mande uma mensagem fora dele.')
      const abre = proximoExpediente(esperando.at(-1)!.setor)
      if (abre) {
        irPara(abre)
        soltarFila(loja, abre)
      }
      for (const c of esperando) retomarTriagem(loja, c.id)
      loja.toast('O escritório abriu: a triagem começou de onde o cliente parou.', { modulo: 'crm', aba: 'conversas', conversa: esperando.at(-1)!.id }, 'Ver')
    }],
    [<ReceiptIcon key="n6" />, 'Guia emitida: avisar o cliente', () => avisarGuia()],
    [<MoonIcon key="n11" />, 'Guia emitida às 22h: avisar o cliente', () => {
      const noite = dataDoMomento({ ...momento, hora: '22:00' })
      irPara(noite)
      avisarGuia(noite)
    }],
    [<SunHorizonIcon key="n12" />, 'Dão 8h: sai o que estava na fila', () => {
      const em = proximaSaida()
      if (!em) throw new Error('Nenhum aviso na fila. Ponha a guia emitida no automático e emita uma às 22h.')
      irPara(new Date(em))
      loja.toast('Deu 8h: o aviso saiu.', { modulo: 'crm', aba: 'conversas', conversa: soltarFila(loja, new Date(em))[0] }, 'Ver')
    }],
    [<EnvelopeSimpleIcon key="n9" />, 'E-mail chega sem o endereço confirmado', () => {
      const id = `cvr${Date.now()}`
      const texto = 'Oi, troquei de e-mail. Podem mandar de novo a guia do DAS por aqui e atualizar o meu cadastro?'
      loja.novaConversa({ id, clienteId: 'c1', cliente: loja.clientes.find((k) => k.id === 'c1')?.nome, pessoa: { nome: 'Marcos Andrade', papel: 'sócio', contato: 'marcos.andrade@metalurgica-andrade.example' }, setor: 'fiscal', status: 'nova', canal: 'email', prazoMin: 60, etiquetas: [], previa: texto, naoLidas: 1, janelaAberta: false, itens: [{ tipo: 'dia', texto: 'hoje · e-mail' }, { tipo: 'mensagem', id: `${id}-m`, de: 'cliente', autor: 'Marcos', hora: hora(), canal: 'email', assunto: 'Novo e-mail', texto, remetente_nao_confirmado: true }] })
      prepararEnvio(loja, { categoria: 'resposta_guia', clienteId: 'c1', conversaId: id })
      loja.toast('Chegou um e-mail de um endereço não confirmado.', { modulo: 'crm', aba: 'conversas', conversa: id }, 'Ver')
    }],
    [<UserPlusIcon key="n13" />, 'Outra pessoa responde o e-mail do cliente', () => {
      const id = `cvo${Date.now()}`
      const texto = 'Oi, assumi o financeiro este mês. Podem me mandar a guia do DAS?'
      loja.novaConversa({ id, clienteId: 'c1', cliente: loja.clientes.find((k) => k.id === 'c1')?.nome, pessoa: { nome: 'Marcos Andrade', papel: 'sócio', contato: 'marcos@metalurgica-andrade.example' }, setor: 'fiscal', status: 'nova', canal: 'email', prazoMin: 60, etiquetas: [], previa: texto, naoLidas: 1, janelaAberta: true, itens: [
        { tipo: 'dia', texto: 'hoje · e-mail' },
        { tipo: 'mensagem', id: `${id}a`, de: 'cliente', autor: 'Marcos', hora: hora(), canal: 'email', assunto: 'Guias do mês', texto: 'Bom dia! A partir de agora a Paula acompanha as guias.' },
        { tipo: 'mensagem', id: `${id}b`, de: 'cliente', autor: 'Paula Reis', hora: hora(), canal: 'email', assunto: 'Re: Guias do mês', texto, remetente_nao_confirmado: true, remetente_motivo: 'nao_e_contato', remetente: { nome: 'Paula Reis', contato: 'paula.reis@metalurgica-andrade.example' } },
      ] })
      prepararEnvio(loja, { categoria: 'resposta_guia', clienteId: 'c1', conversaId: id })
      loja.toast('Outra pessoa respondeu o e-mail do cliente.', { modulo: 'crm', aba: 'conversas', conversa: id }, 'Ver')
    }],
    [<DeviceMobileIcon key="n10" />, 'A equipe edita uma mensagem no celular', () => {
      const c = [conversa('cv2'), ...loja.conversas].find((x) => x?.itens.some((i) => i.tipo === 'mensagem' && i.de === 'atendente' && i.canal === 'whatsapp' && i.texto && !i.editada_no_aparelho))
      if (!c) throw new Error('Nenhuma mensagem da equipe no WhatsApp para editar.')
      const k = c.itens.map((i) => i.tipo === 'mensagem' && i.de === 'atendente' && i.canal === 'whatsapp' && !!i.texto && !i.editada_no_aparelho).lastIndexOf(true)
      loja.salvarConversa({ ...c, itens: c.itens.map((i, n) => (n === k && i.tipo === 'mensagem' ? { ...i, editada_no_aparelho: { texto: `${i.texto} (corrigido: vale a data do boleto)`, em: agoraCrm() } } : i)) })
      loja.toast('A mensagem foi editada no celular; o original fica guardado.', { modulo: 'crm', aba: 'conversas', conversa: c.id }, 'Ver')
    }],
    ...([['Cliente faz uma pergunta frequente', 'Como mando os documentos do mês para vocês?'], ['Cliente pergunta quando vence o DAS', 'Quando vence o DAS?']] as const).map(([rotulo, texto]): [ReactNode, string, () => void] => [<QuestionIcon key={rotulo} />, rotulo, () => {
      const c = conversa('cv1')
      if (c) chega({ texto, nome: c.pessoa.nome, papel: c.pessoa.papel, contato: c.pessoa.contato, clienteId: c.clienteId, conversaId: c.id })
    }]),
    [<LinkBreakIcon key="n7" />, compartilhado && !numeroNoAr(compartilhado) ? 'O número compartilhado volta' : 'O número compartilhado cai', () => {
      if (!compartilhado) throw new Error('Nenhum número compartilhado ligado.')
      const cai = numeroNoAr(compartilhado)
      setNumeros((xs) => xs.map((n) => (n.id === compartilhado.id ? { ...n, estado: cai ? 'caida' : 'conectada', estado_desde: agoraCrm(), estado_detalhe: undefined } : n)))
      registrar(cai ? `O número ${compartilhado.numero} caiu` : `O número ${compartilhado.numero} voltou`, 'whatsapp_web.sessao_saude')
      if (cai) loja.avisar({ para: [], titulo: `${compartilhado.numero} caiu há 15 minutos`, detalhe: 'Nada entra nem sai por ele. Reconecte pelo QR em CRM › Números.', tipo: 'sistema', destino: { modulo: 'crm', aba: 'numeros' } })
      loja.toast(cai ? 'O número compartilhado caiu; a triagem está em pausa.' : 'O número compartilhado voltou.', { modulo: 'crm', aba: 'numeros' }, 'Ver')
    }],
  ]
  const botoes: [ReactNode, string, () => void][] = [
    [
      <ChatsTeardropIcon key="a" />,
      'Um colega menciona você no Geral',
      () => {
        const autor = eu.id === 'u2' ? 'u1' : 'u2'
        const nome = autor === 'u1' ? 'Fernanda Lima' : 'João Pereira'
        repos.mensagensInternas.criar({ conversa_interna_id: 'ci-geral', autor_id: autor, corpo: `@${eu.nome}, consegue revisar a alteração contratual da Metalúrgica Andrade Ltda hoje?`, versoes: [], extras: { mencoes: [{ tipo: 'pessoa', id: eu.id, rotulo: eu.nome }], citacoes: [{ tipo: 'cliente', id: 'c1', rotulo: 'Metalúrgica Andrade Ltda', cliente_id: 'c1' }] } }, { texto: `${nome} escreveu no Geral` })
        loja.avisar({ para: [eu.id], titulo: `${nome} mencionou você em Geral`, detalhe: 'consegue revisar a alteração contratual da Metalúrgica Andrade Ltda hoje?', tipo: 'conversa', destino: { modulo: 'interna', aba: 'conversas', conversaInterna: 'ci-geral' } })
      },
    ],
    [
      <NewspaperIcon key="b" />,
      'Resumo da manhã no canal do Fiscal',
      () => {
        acoes.resumoDaManha('ci-fiscal', 'fiscal', true)
        loja.toast('O integrante do Fiscal está escrevendo o resumo da manhã.', { modulo: 'interna', aba: 'conversas', conversaInterna: 'ci-fiscal' }, 'Ver')
      },
    ],
    [<EyeSlashIcon key="c" />, 'Cliente apaga a última mensagem (CRM)', () => mudarUltimaDoCliente((i) => ({ ...i, apagada: true }), 'O cliente apagou a mensagem no WhatsApp; o texto original fica guardado.')],
    [<PencilSimpleIcon key="d" />, 'Cliente edita a última mensagem (CRM)', () => mudarUltimaDoCliente((i) => ({ ...i, editadaDe: i.texto, texto: `${i.texto ?? ''} (corrigindo: é a filial de Sorocaba)` }), 'O cliente editou a mensagem; as duas versões ficam.')],
    [
      <EnvelopeSimpleIcon key="e" />,
      'E-mail ao cliente voltou (CRM)',
      () => {
        const c = conversa('cv1')
        if (!c) return
        loja.salvarConversa({ ...c, itens: [...c.itens, { tipo: 'mensagem', id: `dv${Date.now()}`, de: 'atendente', autor: eu.nome, hora: hora(), canal: 'email', assunto: 'Guia do ICMS 10/2026', texto: 'Segue a guia do ICMS de outubro.', anexos: [{ nome: 'Guia ICMS 10-2026.pdf', tipo: 'pdf' }], entrega: 'falhou', devolvido: 'caixa do destinatário cheia (o servidor devolveu)' }] })
        loja.toast('O e-mail voltou: a entrega ficou como falha.', { modulo: 'crm', aba: 'conversas', conversa: c.id }, 'Ver')
      },
    ],
    [
      <TrafficSignalIcon key="f" />,
      'Documento enviado há 3 dias úteis sem abrir',
      () => {
        const c = conversa('cv2')
        if (!c) return
        loja.salvarConversa({ ...c, itens: [...c.itens, { tipo: 'dia', texto: 'há 3 dias úteis' }, { tipo: 'mensagem', id: `fv${Date.now()}`, de: 'atendente', autor: eu.nome, hora: '09:12', canal: 'whatsapp', texto: 'Segue o DAS de outubro, vence dia 20.', anexos: [{ nome: 'DAS 10-2026.pdf', tipo: 'pdf' }], entrega: 'entregue', farol: 'vermelho' }] })
        loja.toast('Farol vermelho: o documento passou 3 dias úteis sem ser aberto.', { modulo: 'crm', aba: 'conversas', conversa: c.id }, 'Ver')
      },
    ],
  ]
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground px-2 pt-1 text-xs">CRM e comunicação interna (S05)</span>
      {[...botoes, ...numeroUnico].map(([icone, rotulo, fazer], i) => (
        <button
          key={`${i}-${rotulo}`}
          type="button"
          onClick={() => {
            try {
              fazer()
            } catch (e) {
              loja.toastErro(e instanceof Error ? e.message : String(e))
            }
            onFeito()
          }}
          className="text-muted-foreground hover:bg-sunken/70 flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm [&_svg]:size-4 [&_svg]:shrink-0"
        >
          {icone} {rotulo}
        </button>
      ))}
    </div>
  )
}

