import { useMemo, useState } from 'react'
import { Caixa } from '@/components/compostos/blocos'
import { CartaoAprovacao as CartaoAprovacaoVista } from '@/components/compostos/cartoes-chat'
import { PainelAprovacoes, type ItemAprovacao } from '@/ambiente/aprovacoes'
import type { FiltroAprovacoes } from '@/ambiente/cartoes-aprovacao'
import { useLoja } from '@/ambiente/loja'
import { Carregando, EstadoErro, EstadoVazio } from '@/components/kit'
import type { ConversaCrm, ItemConversa } from '@/dados/crm'
import type { AoCliente } from '@/dados/tipos'
import type { CartaoAprovacao } from '@/nucleo/modelo/entidades'
import { numerosDoCenario, perguntasDoCenario } from '@/nucleo/semente/cenarios/crm'
import { ConversasTela } from '@/telas/crm/ConversasTela'
import { ItemHistorico } from '@/telas/crm/itens'
import { AvisoRemetente, confirmarRemetente, contatoAOferecer, OfertaContato, pendenciaDe, SeloRemetente } from '@/telas/crm/remetente'
import { NumerosTela } from '@/telas/crm/NumerosTela'
import { comModo, type CanalNumero, type EstadoCanal, type ModoCanal } from '@/telas/crm/numero-unico/canais'
import { CartaoEnvioVista } from '@/telas/crm/numero-unico/CartaoEnvio'
import { CartaoNumero, SeletorModo } from '@/telas/crm/numero-unico/CartaoNumero'
import { AceiteDoRisco, QrDemonstracao } from '@/telas/crm/numero-unico/ConectarNumero'
import { ConstrutorFluxo, ProblemasDoFluxo } from '@/telas/crm/numero-unico/ConstrutorFluxo'
import { BasePerguntasVista } from '@/telas/crm/numero-unico/BasePerguntas'
import { LinhaCategoriaEnvio, SEM_PERGUNTAS } from '@/telas/crm/numero-unico/EnvioPorCategoria'
import { anexoDoEnvio, argumentosDoEnvio, categoriasEnvio, envioInicial, exemploEnvio, modoDe, textoDoEnvio, type ArgumentosEnvio } from '@/telas/crm/numero-unico/envio'
import { conferirFluxo, fluxoDePartida, type FluxoAtendimento } from '@/telas/crm/numero-unico/fluxo'
import { AvisoForaDoAr, ConversaAnterior, FaixaNumero } from '@/telas/crm/numero-unico/PecasConversa'
import { exemplosDePerguntas, type PerguntaFrequente } from '@/telas/crm/numero-unico/perguntas'
import { SimuladorFluxo } from '@/telas/crm/numero-unico/SimuladorFluxo'
import type { SetorIntegrante } from '@/theme/tipos'
import type { FichaLab } from './fichas'
import { quantos, textoDe, type ParamsLab } from './parametros'

/**
 * CRM com número único (04, adendo A.1 a A.13) no Lab: as mesmas peças de CRM ›
 * Números, Conversas e Configurações › Integrantes, com todos os estados, de 0 a
 * 200 itens, textos e valores extremos. O contrato de transbordo de cada uma
 * está na descrição.
 */
const nada = () => {}
const setoresFluxo: SetorIntegrante[] = ['fiscal', 'dp', 'contabil', 'societario', 'gestao_atendimento']

/** Os eixos do Lab no vocabulário do banco de cenário. */
const textoCenario = (p: ParamsLab) => (p.texto === 'sem-espaco' ? 'sem-espaco' : p.texto === 'curto' ? 'curto' : 'longo') as 'curto' | 'longo' | 'sem-espaco'

/* ---------- Cartão de número ---------- */

function FichaNumero({ p }: { p: ParamsLab }) {
  const estado = p.variante as EstadoCanal
  const [ns, setNs] = useState<CanalNumero[]>(() =>
    (numerosDoCenario({ itens: quantos(p.itens, 15), texto: textoCenario(p) }) as CanalNumero[]).map((n) => ({ ...n, estado, estado_detalhe: undefined, nome: p.texto === 'numeros' ? '11930000001 11930000002 11930000003' : n.nome })),
  )
  if (p.estado === 'carregando') return <Caixa><Carregando linhas={4} /></Caixa>
  if (p.estado === 'erro') return <EstadoErro titulo="Não deu para carregar os números" onTentar={nada} />
  if (!ns.length || p.estado === 'vazio') return <Caixa><EstadoVazio titulo="Nenhum número conectado" descricao="Conecte o WhatsApp do escritório para as conversas dos clientes entrarem no CRM." /></Caixa>
  return (
    <div className={ns.length > 1 ? '-mb-4 lg:columns-2 lg:gap-4' : undefined}>
      {ns.map((n) => (
        <CartaoNumero key={n.id} numero={n} temIntegrante={p.estado !== 'desabilitado'} podeMudar={p.estado !== 'sem-permissao' && p.estado !== 'so-leitura'} verificando={p.estado === 'selecionado'} className="mb-4 break-inside-avoid" onMudar={(x) => setNs((l) => l.map((y) => (y.id === x.id ? x : y)))} onLigar={nada} onDesligar={nada} onVerificar={nada} onVerAceite={nada} onAceitar={nada} onAbrirFluxo={nada} onPrincipal={nada} />
      ))}
    </div>
  )
}

/* ---------- Seletor de modo, aceite e QR ---------- */

function FichaModo({ p }: { p: ParamsLab }) {
  const [n, setN] = useState(() => comModo(numerosDoCenario({ itens: 1 })[0] as CanalNumero, p.variante as ModoCanal, true))
  return (
    <Caixa>
      <SeletorModo valor={n.modo} onMudar={(m) => setN((x) => comModo(x, m, true))} desabilitado={p.estado === 'desabilitado'} />
    </Caixa>
  )
}

function FichaAceite({ p }: { p: ParamsLab }) {
  const [aceito, setAceito] = useState(p.estado === 'selecionado')
  return (
    <Caixa>
      <AceiteDoRisco aceito={aceito} onAceitar={setAceito} podeAceitar={p.estado !== 'sem-permissao'} />
      {aceito && <QrDemonstracao semente="lab" />}
    </Caixa>
  )
}

/* ---------- Construtor do fluxo e o teste ---------- */

/** O fluxo de partida com a quantidade e os textos pedidos; `erro` traz opção sem destino, laço e beco sem saída. */
function fluxoDoLab(p: ParamsLab): FluxoAtendimento {
  const f = structuredClone(fluxoDePartida)
  const menu = f.blocos.find((b) => b.tipo === 'menu')
  if (!menu || menu.tipo !== 'menu') return f
  const n = p.estado === 'vazio' ? 0 : quantos(p.itens, 9)
  menu.opcoes = Array.from({ length: n }, (_, i) => {
    const o = menu.opcoes[i % menu.opcoes.length]
    return { ...o, id: `op${i}`, rotulo: p.texto === 'curto' ? o.rotulo : textoDe(p.texto, i), palavras: i < menu.opcoes.length ? o.palavras : [] }
  })
  if (p.texto !== 'curto') menu.texto = textoDe(p.texto, 1)
  if (p.estado === 'erro' && menu.opcoes.length) {
    menu.opcoes[0] = { ...menu.opcoes[0], destino: null }
    if (menu.opcoes[1]) menu.opcoes[1] = { ...menu.opcoes[1], destino: 'lab-m1' }
    if (menu.opcoes[2]) menu.opcoes[2] = { ...menu.opcoes[2], destino: 'lab-m3' }
    f.blocos.push({ id: 'lab-m1', tipo: 'mensagem', texto: textoDe(p.texto, 2), seguinte: 'lab-m2' }, { id: 'lab-m2', tipo: 'mensagem', texto: textoDe(p.texto, 3), seguinte: 'lab-m1' }, { id: 'lab-m3', tipo: 'coletar', texto: 'Qual é o CNPJ da empresa?', dado: 'cnpj', seguinte: null })
  }
  if (p.variante === 'niveis' && menu.opcoes[0]) {
    menu.opcoes[0] = { ...menu.opcoes[0], destino: 'lab-n2' }
    f.blocos.push(
      { id: 'lab-n2', tipo: 'menu', texto: textoDe(p.texto, 4), opcoes: [{ ...menu.opcoes[0], id: 'n2a', palavras: [], destino: 'lab-n3' }, { ...menu.opcoes[0], id: 'n2b', palavras: [], destino: 'r-dp' }] },
      { id: 'lab-n3', tipo: 'menu', texto: textoDe(p.texto, 5), opcoes: [{ ...menu.opcoes[0], id: 'n3a', palavras: [], destino: 'r-fiscal' }, { ...menu.opcoes[0], id: 'n3b', palavras: [], destino: 'r-contabil' }] },
    )
  }
  return f
}

function FichaFluxo({ p }: { p: ParamsLab }) {
  const [f, setF] = useState(() => fluxoDoLab(p))
  const problemas = useMemo(() => conferirFluxo(f, { setores: setoresFluxo, horarioLigado: false }), [f])
  if (p.estado === 'carregando') return <Caixa><Carregando linhas={6} /></Caixa>
  return (
    <div className="flex flex-col gap-4">
      <ProblemasDoFluxo problemas={problemas} />
      <ConstrutorFluxo fluxo={f} setores={setoresFluxo} setorEntrada="gestao_atendimento" problemas={problemas} onMudar={setF} somenteLeitura={p.estado === 'so-leitura' || p.estado === 'sem-permissao'} />
    </div>
  )
}

function FichaSimulador({ p }: { p: ParamsLab }) {
  const [f] = useState(() => fluxoDoLab(p))
  return <SimuladorFluxo fluxo={f} ctx={{ nome: 'João', escritorio: p.texto === 'curto' ? 'Andrade & Lima' : textoDe(p.texto, 0, 'detalhe'), setor_entrada: 'gestao_atendimento' }} bloqueado={p.estado === 'erro'} />
}

/* ---------- Envio ao cliente ---------- */

function FichaCategorias({ p }: { p: ParamsLab }) {
  const [cfg, setCfg] = useState(envioInicial)
  const linhas = Array.from({ length: p.estado === 'vazio' ? 0 : quantos(p.itens, categoriasEnvio.length) }, (_, i) => {
    const c = categoriasEnvio[i % categoriasEnvio.length]
    return p.texto === 'curto' ? { ...c, chave: `${c.id}-${i}` } : { ...c, chave: `${c.id}-${i}`, nome: textoDe(p.texto, i), quando: textoDe(p.texto, i + 1) }
  })
  if (p.estado === 'carregando') return <Caixa><Carregando linhas={4} /></Caixa>
  if (p.estado === 'erro') return <EstadoErro titulo="Não deu para carregar as categorias" onTentar={nada} />
  if (!linhas.length) return <Caixa><EstadoVazio titulo="Nenhuma categoria de envio" descricao="O integrante só envia com aprovação no cartão." /></Caixa>
  return (
    <Caixa>
      <div className="divide-y">
        {linhas.map((c) => (
          <LinhaCategoriaEnvio key={c.chave} categoria={c} modo={p.variante === 'cada' ? modoDe(cfg, c.id) : p.variante === 'sem-pilotos' || p.variante === 'sem-perguntas' ? 'cartao' : (p.variante as 'automatico' | 'desligado')} impedido={p.variante === 'sem-pilotos' ? 'Escolha antes os clientes-piloto.' : p.variante === 'sem-perguntas' ? SEM_PERGUNTAS : undefined} onMudar={(m) => setCfg((x) => ({ ...x, [c.id]: m }))} desabilitado={p.estado === 'desabilitado' || p.estado === 'sem-permissao'} />
        ))}
      </div>
    </Caixa>
  )
}

/** 0, 1, 3, 15 e 50 perguntas. */
const quantasPerguntas = { '0': 0, '1': 1, poucos: 3, muitos: 15, dobro: 50 } as const

function FichaPerguntas({ p }: { p: ParamsLab }) {
  const [xs, setXs] = useState<PerguntaFrequente[]>(() =>
    perguntasDoCenario({ itens: p.estado === 'vazio' ? 0 : quantasPerguntas[p.itens], texto: p.texto === 'curto' ? undefined : textoCenario(p) }).map((x, i) => (p.texto === 'muito-longo' || p.texto === 'numeros' ? { ...x, resposta: textoDe(p.texto, i) } : x)),
  )
  if (p.estado === 'carregando') return <Caixa><Carregando linhas={4} /></Caixa>
  if (p.estado === 'erro') return <EstadoErro titulo="Não deu para carregar as perguntas" onTentar={nada} />
  const mudar = (id: string, m: Partial<PerguntaFrequente>) => setXs((l) => l.map((x) => (x.id === id ? { ...x, aprovada: undefined, ...m } : x)))
  return (
    <Caixa>
      <BasePerguntasVista
        perguntas={xs}
        podeEditar={p.estado !== 'sem-permissao'}
        podeAprovar={p.estado !== 'sem-permissao' && p.estado !== 'so-leitura'}
        onCriar={(pergunta, resposta) => setXs((l) => [...l, { id: `lab-${l.length}`, pergunta, resposta }])}
        onExemplos={() => setXs((l) => [...l, ...exemplosDePerguntas])}
        onMudar={mudar}
        onAprovar={(id) => mudar(id, { aprovada: { por: 'Fernanda Lima', em: '2026-11-18T13:00:00.000Z' } })}
        onTirar={(id) => setXs((l) => l.filter((x) => x.id !== id))}
      />
    </Caixa>
  )
}

function FichaCartaoEnvio({ p }: { p: ParamsLab }) {
  const nome = p.texto === 'curto' ? 'João' : textoDe(p.texto, 0, 'detalhe')
  const args: ArgumentosEnvio = { ...exemploEnvio, categoria: p.variante, nome, ...(p.texto === 'numeros' ? { valor: 12345678901.23 } : {}), ...(p.texto === 'curto' ? {} : { documento: textoDe(p.texto, 3), servico: textoDe(p.texto, 4), funcionario: textoDe(p.texto, 1, 'detalhe') }) }
  const status: CartaoAprovacao['status'] = p.estado === 'selecionado' ? 'aprovado' : p.estado === 'erro' ? 'expirado' : p.estado === 'desabilitado' ? 'recusado' : 'pendente'
  const linha = { id: `lab-envio-${p.variante}`, escritorio_id: 'lab', criado_em: '2026-11-18T12:00:00.000Z', atualizado_em: '2026-11-18T12:00:00.000Z', ferramenta: 'mensagem.enviar_modelo', argumentos: args as unknown as Record<string, unknown>, resumo_humano: `Enviar a ${nome}: ${categoriasEnvio.find((c) => c.id === p.variante)?.nome.toLowerCase()}`, pedido_por_tipo: 'integrante', pode_aprovar: [], status, extras: { expira: 'expira em 2 dias', argumentos_exibidos: argumentosDoEnvio(args) } } as unknown as CartaoAprovacao
  const anexo = anexoDoEnvio(args)
  const falta = p.estado !== 'so-leitura' ? undefined : p.variante === 'resposta_factual' ? 'aprovar a resposta na base de perguntas' : 'confirmar o remetente'
  const aoCliente: AoCliente = { para: `${nome}, Metalúrgica Andrade Ltda`, canal: 'whatsapp', endereco: '+55 11 90000-0000', texto: `*Fiscal (IA):*\n${textoDoEnvio(args)}`, anexos: anexo ? [{ nome: anexo, tipo: 'guia', competencia: args.competencia }] : undefined, falta }
  return <CartaoEnvioVista linha={linha} aoCliente={aoCliente} nomeCliente={() => 'Metalúrgica Andrade Ltda'} podeDecidir={p.estado !== 'sem-permissao'} onDecidir={nada} />
}

/** O cartão dos outros módulos: um, o mesmo modelo para vários clientes, e com o boleto ou o Pix que o cliente recebe. */
function FichaCartaoModulos({ p }: { p: ParamsLab }) {
  const curto = p.texto === 'curto'
  const lote = p.variante !== 'cobranca'
  const modelo = curto ? 'Oi, {{contato}}! A fatura de {{competência}} vence em {{vencimento}}. Seguem o boleto e o Pix.' : `Oi, {{contato}}! ${textoDe(p.texto, 0)}. A fatura de {{competência}} vence em {{vencimento}}.`
  const envios = Array.from({ length: lote ? quantos(p.itens, 7) : 1 }, (_, i): AoCliente => {
    const nome = curto ? ['Rita', 'João', 'Sérgio', 'Beatriz'][i % 4] : textoDe(p.texto, i, 'rotulo')
    const cliente = curto ? ['Metalúrgica Andrade Ltda', 'Padaria Pão Quente ME', 'Loja Bela Vista Eireli', 'Studio Forma Arquitetura Ltda'][i % 4] : textoDe(p.texto, i, 'detalhe')
    const campos = { contato: nome, competência: 'dez/26', vencimento: '20/12' }
    const semEndereco = p.estado === 'so-leitura' || (p.variante === 'faltam' && i % 3 === 1)
    return {
      para: `${nome}, ${cliente}`,
      canal: 'whatsapp',
      endereco: semEndereco ? undefined : '+55 11 90000-0000',
      texto: modelo.replace(/\{\{([^}]+)\}\}/g, (_m, k: keyof typeof campos) => campos[k]),
      modelo: lote ? { texto: modelo, campos } : undefined,
      cobranca: { meio: i % 2 ? 'Pix Automático' : 'Boleto', valor: p.texto === 'numeros' ? 'R$ 12.345.678.901,23' : 'R$ 15.038,50', vencimento: '20/12/2026', pagador: cliente, documento: '12.345.678/0001-90' },
      falta: semEndereco ? `completar o WhatsApp de ${nome} na ficha do cliente` : undefined,
      ficha: semEndereco ? 'lab' : undefined,
      mais: lote && i === 0 ? 'E mais 134 clientes da carteira, R$ 132.311,50, com a mesma mensagem e a cobrança de cada um.' : undefined,
    }
  })
  return (
    <div className="w-full max-w-lg min-w-0">
      <CartaoAprovacaoVista cartao={{ tipo: 'aprovacao', id: `lab-modulos-${p.variante}-${p.itens}`, resumo: curto ? 'Gerar as cobranças de dezembro com NFS-e' : textoDe(p.texto, 2), argumentos: [{ rotulo: 'Total', valor: 'R$ 203.120,00' }], expiraEm: 'expira em 5 dias', aoCliente: envios }} onDecidir={nada} />
    </div>
  )
}

/** Mensagem com o tamanho exato, em parágrafos, terminando em "fim da mensagem." (para conferir que o fim aparece). */
function mensagemDe(n: number, p: ParamsLab, i: number): string {
  const fim = ' fim da mensagem.'
  let t = 'Oi, João!'
  for (let k = i; t.length < n; k++) t += `${k % 4 === 3 ? '\n\n' : ' '}${textoDe(p.texto === 'curto' ? 'longo' : p.texto, k)}.`
  return t.slice(0, n - fim.length).trimEnd() + fim
}

/** A central de aprovações só com envios a clientes: a mensagem inteira e o anexo antes dos botões. */
function FichaCentralEnvios({ p }: { p: ParamsLab }) {
  const [saiu, setSaiu] = useState<string[]>([])
  const [filtro, setFiltro] = useState<FiltroAprovacoes>({})
  const curto = p.texto === 'curto'
  const itens = Array.from({ length: p.estado === 'vazio' ? 0 : quantos(p.itens, 8) }, (_, i): ItemAprovacao => {
    const nome = curto ? 'João Batista' : textoDe(p.texto, i, 'detalhe')
    const email = i % 2 === 1
    return {
      setor: i % 3 === 2 ? 'dp' : 'fiscal',
      clienteId: null,
      origem: 'banco',
      corrigido: false,
      cartao: {
        tipo: 'aprovacao',
        id: `lab-central-${i}`,
        resumo: `Enviar a ${nome}: guia emitida`,
        expiraEm: 'expira em 2 dias',
        argumentos: argumentosDoEnvio({ ...exemploEnvio, categoria: 'guia_emitida', ...(p.texto === 'numeros' ? { valor: 12345678901.23 } : {}) }),
        aoCliente: {
          para: `${nome}, Metalúrgica Andrade Ltda`,
          canal: email ? 'email' : 'whatsapp',
          endereco: email ? (curto ? 'joao@padaria.example' : 'joao.batista.do.financeiro.da.matriz.e.das.filiais@metalurgica-andrade.example') : '+55 11 90000-0000',
          assunto: email ? (curto ? 'Guia de outubro' : textoDe(p.texto, i)) : undefined,
          texto: mensagemDe(Number(p.variante) || 60, p, i),
          anexos: [{ nome: curto ? 'DAS 10-2026.pdf' : `${textoDe(p.texto, i)}.pdf`, tipo: 'guia', competencia: '10/2026' }, ...(i % 3 === 0 ? [{ nome: 'DAS_10-2026_METALURGICA_ANDRADE_LTDA_MATRIZ_E_FILIAIS_12345678000190_segunda_via_com_juros_e_multa.pdf', tipo: 'guia', competencia: '10/2026' }] : [])],
          falta: p.estado === 'so-leitura' ? 'confirmar o remetente' : undefined,
        },
      },
    }
  }).filter((i) => !saiu.includes(i.cartao.id))
  return (
    // A folha de verdade: o mesmo cabeçalho, a mesma largura e a altura da tela (menos a margem da ficha).
    <div data-vitrine className="bg-popover text-popover-foreground shadow-campo rounded-cartao flex h-[calc(100dvh-3rem)] w-full max-w-lg min-w-0 flex-col border">
      <div className="flex flex-col gap-1 border-b p-4">
        <p className="font-semibold">Aprovações</p>
        <p className="text-muted-foreground text-sm">Tudo o que os integrantes prepararam e espera a sua decisão. Decidir aqui vale no chat, no sino e na Visão geral.</p>
      </div>
      <PainelAprovacoes itens={itens} filtro={filtro} onFiltro={setFiltro} onDecidir={(i) => setSaiu((x) => [...x, i.cartao.id])} nomeCliente={() => undefined} />
    </div>
  )
}

/* ---------- Na conversa: a faixa do número, quem fala, a conversa anterior ---------- */

function itensDoLab(p: ParamsLab): ItemConversa[] {
  const t = (i: number) => (p.texto === 'curto' ? ['Oi! Preciso de ajuda com a folha', '*Integrante de Atendimento (IA):*\nOi, Rogério! É admissão, férias ou o pagamento do mês?', 'Recebemos a sua mensagem. Atendemos de segunda a sexta, das 8h às 18h.', '*DP · Ana:*\nOi, Rogério! Já vou abrir a admissão.', 'Sobre o que você quer falar?\n1. Impostos\n2. Folha\n3. Falar com uma pessoa'][i % 5] : textoDe(p.texto, i))
  const de = [{ de: 'cliente', autor: 'Rogério' }, { de: 'integrante', autor: 'Integrante de Atendimento', setor: 'gestao_atendimento' }, { de: 'auto', automatico: 'horario' }, { de: 'atendente', autor: 'Ana Souza' }, { de: 'auto', automatico: 'fluxo' }]
  return Array.from({ length: quantos(p.itens, 25) }, (_, i) => ({ tipo: 'mensagem', id: `lab-${i}`, hora: '10:0' + (i % 10), canal: 'whatsapp', texto: t(i), entrega: 'entregue', ...de[i % 5] }) as unknown as ItemConversa)
}

function FichaConversa({ p }: { p: ParamsLab }) {
  const numero = numerosDoCenario({ itens: 1, texto: textoCenario(p) })[0] as CanalNumero
  const motivo = p.texto === 'curto' ? 'falou de admissão' : textoDe(p.texto, 2)
  const ponto: Partial<ConversaCrm> = p.variante === 'triagem' || p.variante === 'menu' || p.variante === 'aguardando_abertura' ? { no_fluxo: p.variante } : { origem_roteamento: p.variante as 'integrante', motivo_roteamento: motivo }
  const itens = itensDoLab(p)
  const c: ConversaCrm = { id: 'lab', cliente: 'Metalúrgica Andrade Ltda', pessoa: { nome: 'Rogério Silva', papel: 'sócio', contato: '+55 11 90000-0000' }, setor: 'dp', status: 'nova', canal: 'whatsapp', canal_id: numero.id, prazoMin: 40, etiquetas: [], previa: '', janelaAberta: true, itens, ...ponto }
  const render = (i: ItemConversa, k: number) => <ItemHistorico key={k} item={i} />
  return (
    <Caixa>
      <FaixaNumero c={c} numero={numero} onVerNumeros={nada} />
      {p.estado === 'erro' && <AvisoForaDoAr numero={{ ...numero, estado: 'caida' }} onVerNumeros={nada} />}
      {p.estado === 'so-leitura' ? <ConversaAnterior anterior={{ ...c, responsavel: 'Ana Souza' }} renderItem={render} /> : <div className="flex flex-col gap-3">{itens.map(render)}</div>}
    </Caixa>
  )
}

/* ---------- E-mail sem remetente confirmado e mensagem editada no aparelho ---------- */

function FichaRemetente({ p }: { p: ParamsLab }) {
  const nome = p.texto === 'curto' ? 'Fernanda Lima' : textoDe(p.texto, 1, 'detalhe')
  const deFora = p.variante.startsWith('nao-e-contato')
  const depois = p.variante === 'confirmado-depois' || p.variante === 'nao-e-contato-depois'
  const [c, setC] = useState<ConversaCrm>(() => {
    const itens = Array.from({ length: quantos(p.itens, 1) }, (_, i) => ({
      tipo: 'mensagem', id: `rem-${i}`, de: 'cliente', autor: 'Marcos', hora: '10:0' + (i % 10), canal: 'email', assunto: p.texto === 'curto' ? 'Novo e-mail' : textoDe(p.texto, i, 'detalhe'), texto: p.texto === 'curto' ? 'Oi, troquei de e-mail. Podem mandar a guia do DAS por aqui?' : textoDe(p.texto, i),
      ...(p.variante === 'confirmado' ? {} : { remetente_nao_confirmado: true }),
      ...(deFora ? { remetente_motivo: 'nao_e_contato', autor: 'Paula Reis', remetente: { nome: p.texto === 'curto' ? 'Paula Reis' : textoDe(p.texto, 2, 'detalhe'), contato: p.texto === 'sem-espaco' ? 'paula.reis.do.financeiro.da.matriz.e.das.filiais@metalurgica-andrade.example' : 'paula.reis@metalurgica-andrade.example' } } : {}),
      ...(depois ? { remetente_confirmado: { por: nome, em: '2026-11-18T13:00:00.000Z' } } : {}),
    }) as unknown as ItemConversa)
    return { id: 'lab', clienteId: 'lab', cliente: p.texto === 'curto' ? 'Metalúrgica Andrade Ltda' : textoDe(p.texto, 1, 'detalhe'), pessoa: { nome: 'Marcos Andrade', papel: 'sócio', contato: p.texto === 'sem-espaco' ? 'marcos.andrade.da.matriz.e.das.filiais.de.sorocaba.campinas@metalurgica-andrade.example' : 'marcos.andrade@metalurgica-andrade.example' }, setor: 'fiscal', status: 'nova', canal: 'email', prazoMin: 40, etiquetas: [], previa: '', janelaAberta: true, itens }
  })
  const pendencia = pendenciaDe(c)
  const oferta = pendencia ? null : contatoAOferecer(c, [])
  return (
    <Caixa>
      {pendencia && <AvisoRemetente pendencia={pendencia} onConfirmar={p.estado === 'so-leitura' || p.estado === 'sem-permissao' ? undefined : () => setC((x) => confirmarRemetente(x, pendencia, nome, '2026-11-18T13:00:00.000Z'))} />}
      {pendencia && <SeloRemetente motivo={pendencia.motivo} />}
      {oferta && <OfertaContato pessoa={oferta} cliente={c.cliente!} onAdicionar={nada} onDispensar={() => setC((x) => ({ ...x, contatos_dispensados: [oferta.contato] }))} />}
      <div className="flex flex-col gap-3">
        {c.itens.map((i, k) => <ItemHistorico key={k} item={i} />)}
      </div>
    </Caixa>
  )
}

function FichaNaFila({ p }: { p: ParamsLab }) {
  const espera = p.variante === 'saiu' ? { entrega: 'enviada' } : { na_fila: { sair_em: p.variante === 'hoje' ? new Date('2026-11-18T08:00').toISOString() : new Date('2026-11-19T08:00').toISOString() } }
  return (
    <Caixa>
      <div className="flex flex-col gap-3">
        {Array.from({ length: quantos(p.itens, 1) }, (_, i) => (
          <ItemHistorico key={i} item={{ tipo: 'mensagem', id: `fila-${i}`, de: 'integrante', autor: 'Fiscal', setor: 'fiscal', hora: p.variante === 'saiu' ? '08:00' : p.variante === 'hoje' ? '06:30' : '22:00', canal: 'whatsapp', modelo: 'guia_emitida', texto: p.texto === 'curto' ? 'Oi, Rogério! A sua guia de DAS de 10/2026 está pronta.' : textoDe(p.texto, i), anexos: [{ nome: 'DAS 10-2026.pdf', tipo: 'guia' }], ...espera } as ItemConversa} />
        ))}
      </div>
    </Caixa>
  )
}

function FichaEditada({ p }: { p: ParamsLab }) {
  const original = p.texto === 'curto' ? 'O DAS de outubro vence no dia 20.' : textoDe(p.texto, 0)
  const agora = p.texto === 'curto' ? 'O DAS de outubro vence no dia 21.' : textoDe(p.texto, 1)
  return (
    <Caixa>
      <div className="flex flex-col gap-3">
        {Array.from({ length: quantos(p.itens, 1) }, (_, i) => (
          <ItemHistorico
            key={i}
            item={{ tipo: 'mensagem', id: `ed-${i}`, hora: '10:00', canal: 'whatsapp', entrega: 'lida', ...(p.variante === 'cliente' ? { de: 'cliente', autor: 'Marcos', texto: agora, editadaDe: original } : { de: 'atendente', autor: 'Fernanda Lima', texto: original, ...(p.variante === 'equipe' ? { editada_no_aparelho: { texto: agora, em: '2026-11-18T13:05:00.000Z' } } : {}) }) }}
          />
        ))}
      </div>
    </Caixa>
  )
}

/* ---------- As telas inteiras com o banco do cenário ---------- */

function FichaTelas({ p }: { p: ParamsLab }) {
  const loja = useLoja()
  return <div className="h-[80vh] min-h-[600px]">{p.variante === 'conversas' ? <ConversasTela conversas={loja.conversas} clientes={loja.clientes} tarefas={loja.tarefas} onAbrirLead={nada} /> : <NumerosTela />}</div>
}

const grupo = 'CRM com número único'
const curta = [{ valor: 'guia_emitida', rotulo: 'Guia emitida' }, { valor: 'documento_faltando', rotulo: 'Documento faltando' }, { valor: 'admissao_feita', rotulo: 'Admissão feita' }, { valor: 'resposta_factual', rotulo: 'Pergunta frequente' }]

export const fichasCrm: FichaLab[] = [
  { id: 'crm-numero', nome: 'Cartão de número', grupo, descricao: 'Um número de WhatsApp: modo, setores, triagem, saúde e o aceite do risco, com os valores mudando no lugar. Altura do conteúdo; o telefone nunca quebra no meio; nome e setores quebram linha; acima de 6, a tela mostra “Ver todos”.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'selecionado', 'desabilitado', 'sem-permissao'], itens: true, texto: true, variantes: [{ valor: 'conectada', rotulo: 'Conectado' }, { valor: 'restrita', rotulo: 'Restrito' }, { valor: 'pedindo_qr', rotulo: 'Pede o QR' }, { valor: 'caida', rotulo: 'Caiu' }, { valor: 'desconectada', rotulo: 'Desligado' }] }, render: (p) => <FichaNumero p={p} /> },
  { id: 'crm-modo', nome: 'Seletor de modo do número', grupo, descricao: 'Compartilhado ou de um setor, com o que cada um significa para o cliente. Duas colunas a partir de 640 px; uma no celular.', eixos: { estados: ['padrao', 'desabilitado'], variantes: [{ valor: 'compartilhado', rotulo: 'Compartilhado' }, { valor: 'setor', rotulo: 'De um setor' }] }, render: (p) => <FichaModo p={p} /> },
  { id: 'crm-aceite', nome: 'Aceite do risco e QR', grupo, descricao: 'O texto inteiro do aceite, a caixa que só o Administrador marca e o QR, que só aparece depois. O texto rola com esmaecido.', eixos: { estados: ['padrao', 'selecionado', 'sem-permissao'] }, render: (p) => <FichaAceite p={p} /> },
  { id: 'crm-fluxo', nome: 'Construtor do fluxo do chatbot', grupo, descricao: 'Perguntas, opções, destinos e mensagens editados no lugar, com a conferência. Até 10 opções e 3 níveis; o que passa disso a conferência acusa, sem cortar nada. Cresce com o conteúdo.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'so-leitura', 'sem-permissao'], itens: true, texto: true, variantes: [{ valor: 'simples', rotulo: 'Um nível' }, { valor: 'niveis', rotulo: 'Três níveis' }] }, render: (p) => <FichaFluxo p={p} /> },
  { id: 'crm-simulador', nome: 'Teste do fluxo', grupo, descricao: 'A conversa de teste do chatbot, sem gravar nem enviar. A conversa rola com esmaecido; o campo fica fixo embaixo.', eixos: { estados: ['padrao', 'erro'], itens: true, texto: true }, render: (p) => <FichaSimulador p={p} /> },
  { id: 'crm-categoria', nome: 'Linha de categoria de envio', grupo, descricao: 'Cartão, automático ou desligado por tipo de mensagem, com a mensagem de exemplo. O seletor desce para a linha de baixo quando falta largura.', eixos: { estados: ['padrao', 'carregando', 'vazio', 'erro', 'desabilitado', 'sem-permissao'], itens: true, texto: true, variantes: [{ valor: 'cada', rotulo: 'Cada uma no seu modo' }, { valor: 'automatico', rotulo: 'Automático' }, { valor: 'desligado', rotulo: 'Desligado' }, { valor: 'sem-pilotos', rotulo: 'Sem clientes-piloto' }, { valor: 'sem-perguntas', rotulo: 'Sem pergunta aprovada' }] }, render: (p) => <FichaCategorias p={p} /> },
  { id: 'crm-perguntas', nome: 'Base de perguntas frequentes', grupo, descricao: 'Pergunta e resposta escritas e aprovadas pelo escritório, editadas no lugar. Mudar o texto volta a rascunho; só Gestor ou Administrador aprova; o que pede dado do cliente não pode ser aprovado. Até 8 na tela; acima disso, busca e “Ver todos”. Textos longos quebram. Só leitura = escreve, mas não aprova; sem permissão = só vê.', eixos: { estados: ['padrao', 'vazio', 'carregando', 'erro', 'so-leitura', 'sem-permissao'], itens: true, texto: true }, render: (p) => <FichaPerguntas key={`${p.itens}-${p.texto}-${p.estado}`} p={p} /> },
  { id: 'crm-cartao-envio', nome: 'Cartão de envio ao cliente', grupo, descricao: 'A aprovação de um envio: a mensagem como o cliente recebe e os valores editáveis no lugar. Selecionado = aprovado; erro = passou do prazo; desabilitado = recusado; só leitura = falta confirmar o remetente ou, na pergunta frequente, aprovar a resposta.', eixos: { estados: ['padrao', 'selecionado', 'erro', 'desabilitado', 'sem-permissao', 'so-leitura'], texto: true, variantes: curta }, render: (p) => <FichaCartaoEnvio p={p} /> },
  { id: 'crm-cartao-modulos', nome: 'Cartão que manda a vários clientes ou cobra', grupo, descricao: 'O que o cliente recebe, nos cartões de todos os módulos. Até três clientes, a mensagem de cada um; a partir de quatro com o mesmo modelo, a mensagem uma vez, com os campos marcados, e os dados de cada um em lista. A cobrança diz meio, valor, vencimento e pagador; o documento não quebra no meio. Quem não tem endereço fica de fora e o cartão diz quem; só leitura = ninguém tem endereço: abrir a ficha ou recusar.', eixos: { estados: ['padrao', 'so-leitura'], itens: true, texto: true, variantes: [{ valor: 'lote', rotulo: 'Em lote' }, { valor: 'cobranca', rotulo: 'Uma cobrança' }, { valor: 'faltam', rotulo: 'Alguns sem endereço' }] }, render: (p) => <FichaCartaoModulos key={`${p.variante}-${p.itens}`} p={p} /> },
  { id: 'crm-central', nome: 'Envios na central de aprovações', grupo, descricao: 'O que chega ao cliente, inteiro, antes dos botões: para quem e por onde, o assunto, a mensagem e cada anexo. O cartão cresce com o texto; nada corta nem rola por dentro. Só leitura = falta confirmar o remetente: explica e só deixa recusar.', eixos: { estados: ['padrao', 'vazio', 'so-leitura'], itens: true, texto: true, variantes: [{ valor: '60', rotulo: '60 caracteres' }, { valor: '600', rotulo: '600 caracteres' }, { valor: '3000', rotulo: '3.000 caracteres' }] }, render: (p) => <FichaCentralEnvios key={`${p.variante}-${p.itens}-${p.texto}`} p={p} /> },
  { id: 'crm-conversa', nome: 'Faixa do número e quem fala', grupo, descricao: 'Por qual número a conversa corre, quem repassou e por quê, e quem escreveu cada mensagem. Erro = número fora do ar; só leitura = conversa anterior, do outro setor.', eixos: { estados: ['padrao', 'erro', 'so-leitura'], itens: true, texto: true, variantes: [{ valor: 'integrante', rotulo: 'Repassada pelo integrante' }, { valor: 'triagem', rotulo: 'Em triagem' }, { valor: 'menu', rotulo: 'No chatbot' }, { valor: 'aguardando_abertura', rotulo: 'Fora do horário' }, { valor: 'pessoa', rotulo: 'Transferida por uma pessoa' }] }, render: (p) => <FichaConversa p={p} /> },
  { id: 'crm-remetente', nome: 'E-mail sem remetente confirmado', grupo, descricao: 'O aviso no alto da conversa, o selo da lista e a marca em cada mensagem. O aviso diz o que significa e o que fica travado; confirmar pede uma conversa por outro contato. Endereço longo quebra; o selo da lista trunca. Só leitura e sem permissão = sem o botão.', eixos: { estados: ['padrao', 'so-leitura', 'sem-permissao'], itens: true, texto: true, variantes: [{ valor: 'nao-confirmado', rotulo: 'Não confirmado' }, { valor: 'confirmado-depois', rotulo: 'Confirmado depois' }, { valor: 'confirmado', rotulo: 'Confirmado' }, { valor: 'nao-e-contato', rotulo: 'Não é contato' }, { valor: 'nao-e-contato-depois', rotulo: 'Não é contato, confirmado' }] }, render: (p) => <FichaRemetente key={p.variante} p={p} /> },
  { id: 'crm-na-fila', nome: 'Aviso na fila', grupo, descricao: 'Aviso automático fora das 8h às 20h: aparece na conversa já, com a hora em que sai e, se não for hoje, o dia. A linha quebra quando falta largura.', eixos: { estados: ['padrao'], itens: true, texto: true, variantes: [{ valor: 'hoje', rotulo: 'Sai hoje' }, { valor: 'amanha', rotulo: 'Sai amanhã' }, { valor: 'saiu', rotulo: 'Já saiu' }] }, render: (p) => <FichaNaFila p={p} /> },
  { id: 'crm-editada', nome: 'Mensagem editada', grupo, descricao: 'O balão mostra o que o cliente vê agora e diz quem editou; o original aparece num toque. Nada se apaga. Textos longos quebram dentro do balão.', eixos: { estados: ['padrao'], itens: true, texto: true, variantes: [{ valor: 'equipe', rotulo: 'Pela equipe, no celular' }, { valor: 'cliente', rotulo: 'Pelo cliente' }, { valor: 'nao', rotulo: 'Sem edição' }] }, render: (p) => <FichaEditada p={p} /> },
  { id: 'crm-telas', nome: 'Números e Conversas com o cenário', grupo, descricao: 'As telas inteiras lendo o banco do cenário: 0, 1, 3, 15, 50 ou 200 itens; textos e valores extremos; opcionais ausentes.', eixos: { estados: ['padrao'], cenario: true, variantes: [{ valor: 'numeros', rotulo: 'Números' }, { valor: 'conversas', rotulo: 'Conversas' }] }, render: (p) => <FichaTelas p={p} /> },
]
