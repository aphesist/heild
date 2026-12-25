import { z } from 'zod'
import { ENTRE_PERGUNTAS_SEGUNDOS, type Conectores } from '@heild/conectores'
import { definirProcedimento, definirValidador, desistirDaExecucaoParada, ErroRegra, type ContextoExec, type PortaEventos, type Procedimento, type Tx } from '@heild/processos'
import { Chave, Justificativa, RegistroManifestacao } from './conectores/nfe.ts'
import { dataBr, diaEmBrasilia, EM_DUVIDA, enviosSemProva, limiteDe, PRAZO_PASSOU } from './prazo.ts'

const Evento = z.enum(['confirmada', 'desconhecida', 'nao_realizada'])
const NOME = { confirmada: 'Confirmar a operação', desconhecida: 'Declarar desconhecimento da operação', nao_realizada: 'Declarar operação não realizada' } as const
const Argumentos = z.object({ cliente_id: z.string(), nota_id: z.string(), chave: Chave, evento: Evento, justificativa: Justificativa.nullable() }).strict()
const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const conferidor = definirValidador({
  nome: 'manifestacao_confere',
  versao: 1,
  orienta: true,
  descricao: 'O cartão manifesta exatamente o que esta execução preparou: a nota, o evento e a justificativa.',
  dados: z.object({ argumentos: Argumentos, carregar: z.object({ nota_id: z.string(), chave: z.string(), cliente_id: z.string(), evento: Evento, justificativa: z.string().nullable() }) }),
  conferir: ({ argumentos: a, carregar: c }) => {
    if (a.nota_id !== c.nota_id || a.chave !== c.chave || a.cliente_id !== c.cliente_id) return { ok: false, codigo: 'NOTA_DIFERENTE_DA_CONFERIDA', mensagem: 'A nota do cartão não é a que foi conferida; comece de novo.' }
    // Confirmar e desconhecer são o contrário um do outro, e não têm volta: quem quer outro recusa este
    // cartão e pede de novo. Trocar o evento de um cartão, pela tela ou pelo banco, não passa daqui.
    if (a.evento !== c.evento || a.justificativa !== c.justificativa) return { ok: false, codigo: 'ATO_DIFERENTE_DO_PEDIDO', mensagem: 'O cartão não é mais o ato que foi pedido. Para manifestar outra coisa, recuse este cartão e peça de novo.', campo: a.evento !== c.evento ? 'evento' : 'justificativa' }
    if (a.evento === 'nao_realizada' && !a.justificativa) return { ok: false, codigo: 'JUSTIFICATIVA_OBRIGATORIA', mensagem: 'Operação não realizada pede uma justificativa de 15 letras ou mais.', campo: 'justificativa' }
    return { ok: true }
  },
})

/**
 * O cartão pode esperar dias. Na decisão e de novo na hora de sair, o banco diz se o ato ainda cabe: a
 * nota segue autorizada e sem conclusiva, o prazo não passou e nenhum ato contrário saiu, nem pode ter
 * saído. O que já saiu DESTE ato não impede: a retomada pergunta ao órgão e conclui.
 */
const aindaCabe = definirValidador({
  nome: 'manifestacao_ainda_cabe',
  versao: 1,
  orienta: true,
  descricao: 'A nota ainda aceita esta manifestação: autorizada, no prazo e sem outra registrada ou em dúvida.',
  dados: z.object({ argumentos: Argumentos, carregar: z.object({ sem_prova: z.array(z.object({ id: z.string(), encerrado_em: z.string() })).default([]) }) }),
  conferir: async ({ argumentos: a, carregar: c }, { tx }) => {
    if (!tx) return { ok: false, codigo: 'SEM_BANCO', mensagem: 'Validador precisa do banco.' }
    const [n] = await tx`select situacao, manifestacao, conclusiva_ate, emitida_em from nota where id = ${a.nota_id} and cliente_id = ${a.cliente_id} and chave = ${a.chave}`
    if (!n) return { ok: false, codigo: 'NAO_ENCONTRADO', mensagem: 'Nota não encontrada.', campo: 'nota_id' }
    const envios = await tx`
      select e.chave = ${`${a.chave}:${a.evento}`} as deste from conexao x join conexao_execucao e on e.escritorio_id = x.escritorio_id and e.conexao_id = x.id
      where x.conector_id = 'nfe_distribuicao' and e.capacidade = 'nfe.manifestar' and e.chave = any(${Evento.options.map((o) => `${a.chave}:${o}`)}) and e.cliente_id = ${a.cliente_id} and (e.situacao = 'ok' or e.pode_ter_saido or e.situacao = 'na_fila')`
    if (envios.some((e) => !e.deste)) return { ok: false, codigo: 'MANIFESTACAO_EM_DUVIDA', mensagem: 'Já saiu, ou pode ter saído, outra manifestação desta nota. Resolva aquela antes.', campo: 'nota_id' }
    if (envios.length || n.manifestacao === a.evento) return { ok: true }
    if (n.situacao !== 'autorizada') return { ok: false, codigo: 'NAO_MANIFESTAVEL', mensagem: `A nota está ${n.situacao as string}.`, campo: 'nota_id' }
    if (n.manifestacao !== 'nenhuma' && n.manifestacao !== 'ciencia') return { ok: false, codigo: 'JA_MANIFESTADA', mensagem: 'Esta nota já tem uma manifestação conclusiva.', campo: 'nota_id' }
    if (Date.now() > limiteDe(n).getTime()) return { ok: false, codigo: 'PRAZO_VENCIDO', mensagem: PRAZO_PASSOU, campo: 'nota_id' }
    // Quem aprovou leu o cartão: o que apareceu depois dele, e pode ser o ato contrário, pede outro cartão.
    const aVista = new Set(c.sem_prova.map((p) => `${p.id}|${p.encerrado_em}`))
    const novo = (await enviosSemProva(tx, a.cliente_id, a.chave)).find((p) => !aVista.has(`${p.id}|${p.encerrado_em}`))
    if (novo) return { ok: false, codigo: 'CARTAO_DESATUALIZADO', mensagem: `${novo.frase}, e este cartão não dizia isso. Peça de novo.`, campo: 'nota_id' }
    return { ok: true }
  },
})

/**
 * Um cartão de manifestação aberto por nota: com dois, uma pessoa confirma e a outra desconhece. A linha
 * da nota é a trava (`for update` em `carregar`), então de dois pedidos ao mesmo tempo só um passa.
 */
async function exigirUnicoPedido(tx: Tx, nota_id: string, cliente_id: string, execucao_id: string) {
  const [outro] = await tx`
    select 1 from execucao e join passo_execucao p on p.escritorio_id = e.escritorio_id and p.execucao_id = e.id and p.nome = 'carregar' and p.estado = 'concluido'
    where e.cliente_id = ${cliente_id} and e.procedimento_id = 'NOT-MANIFESTAR' and e.id <> ${execucao_id} and e.estado not in ('concluida', 'falhou', 'cancelada', 'parcial') and not e.sombra and e.entrada ->> 'nota_id' = ${nota_id} limit 1`
  if (outro) throw new ErroRegra('CARTAO_ABERTO', 'Já há um pedido de manifestação desta nota esperando decisão. Decida ou recuse aquele cartão antes de pedir outro.', 'nota_id')
}

/**
 * O pedido anterior do mesmo ato parou com o cartão aprovado e sem resposta (a SEFAZ fora do ar em todas as
 * tentativas). O envio continua reservado para ele, e um cartão novo seria aprovado para falhar: quem anda é
 * aquele, retomado, com a aprovação que já tem.
 */
async function exigirEfeitoLivre(tx: Tx, chave: string, execucao_id: string, justificativa: string | null) {
  const [r] = await tx`select e.id, e.entrada ->> 'justificativa' as justificativa from efeito_externo f join execucao e on e.escritorio_id = f.escritorio_id and e.id = f.execucao_id where f.chave = ${chave} and f.estado = 'reservado' and f.execucao_id <> ${execucao_id} and e.estado in ('falhou', 'parcial')`
  if (!r) return
  const antiga = r.justificativa as string | null
  throw new ErroRegra(
    'RETOMAR_ANTERIOR',
    `Esta manifestação já foi aprovada e parou sem resposta do órgão. Retome aquela execução (${r.id as string}) em vez de pedir outro cartão: ela confere na SEFAZ e segue com a aprovação que já tem.${antiga && antiga !== justificativa ? ` Ela envia a justificativa que foi aprovada ("${antiga}"), e não a deste pedido.` : ''} Se não é mais isso que se quer, peça de novo com \`desistir_da_parada\`: nada dela saiu. Retomar ou desistir é de quem pediu aquela, ou da gestão do setor.`,
    'nota_id',
    { ferramenta: 'execucao.retomar', argumentos: { execucao_id: r.id as string } },
  )
}

/**
 * Desistir do que foi aprovado e parou antes de sair, para pedir outra coisa. Só depois de conferido que
 * nenhum envio desta nota saiu nem está na fila (`carregar` confere, com a nota presa), e quem solta a
 * parada é a operação do motor, que confere de novo com o envio preso. A desistida não se retoma, e a SEFAZ
 * é perguntada antes de sair qualquer outra.
 */
async function desistirDaParada(tx: Tx, eventos: PortaEventos, ctx: ContextoExec, chave: string, execucao_id: string) {
  const paradas = await tx`
    select e.id, f.chave, f.atualizado_em from efeito_externo f join execucao e on e.escritorio_id = f.escritorio_id and e.id = f.execucao_id
    where f.chave = any(${Evento.options.map((o) => `${chave}:${o}`)}) and f.estado = 'reservado' and f.execucao_id <> ${execucao_id} and e.estado in ('falhou', 'parcial')`
  if (!paradas.length) return []
  if (ctx.ator.tipo !== 'pessoa') throw new ErroRegra('SO_PESSOA', 'Desistir de uma manifestação que já foi aprovada só uma pessoa faz.', 'desistir_da_parada')
  // Na sombra nada muda de verdade: diz o que faria.
  const [eu] = await tx`select sombra from execucao where id = ${execucao_id}`
  if (!eu?.sombra) for (const p of paradas) await desistirDaExecucaoParada(tx, eventos, ctx, { execucao_id: p.id as string, motivo: 'pediu outra manifestação desta nota no lugar.' })
  return paradas.map((p) => ({ evento: String(p.chave).split(':')[1]!, em: dataBr(new Date(p.atualizado_em as string)) }))
}

/**
 * O pedido será recusado porque já saiu uma manifestação da nota: a SEFAZ é perguntada sobre a que saiu. Só
 * perguntada, porque quem pede outro ato não quer que o primeiro se repita. Em transação própria: a do passo
 * se desfaz na recusa. Devolve o que a pessoa lê: se vai perguntar agora, ou quando foi a última e quando
 * pode ser a próxima.
 */
async function perguntarDaNota(conectores: (() => Conectores) | undefined, tx: Tx, e: { id: string; escritorio_id: string }, chave: string): Promise<string> {
  const chaves = Evento.options.map((x) => `${chave}:${x}`)
  const [eu] = await tx`select sombra from execucao where id = ${e.id}`
  if (!eu?.sombra && (await conectores?.().perguntarDeNovo(e.escritorio_id, { conector: 'nfe_distribuicao', capacidade: 'nfe.manifestar', chaves }))) return 'A Heild está perguntando à SEFAZ agora, por causa deste pedido: se ela chegou, a nota aparece manifestada em instantes.'
  const [l] = await tx`select situacao, perguntado_em from conexao_execucao where capacidade = 'nfe.manifestar' and tipo = 'envio' and chave = any(${chaves}) and (pode_ter_saido or situacao = 'na_fila') order by perguntado_em desc nulls last limit 1`
  if (l?.situacao === 'na_fila' || l?.situacao === 'em_andamento') return 'A pergunta à SEFAZ já está na fila, e a resposta aparece na nota assim que vier.'
  if (!l?.perguntado_em) return 'A Heild pergunta à SEFAZ todo dia.'
  const ultima = new Date(l.perguntado_em as string)
  return `A última pergunta à SEFAZ foi às ${horaBr(ultima)} de ${dataBr(ultima)}, e ela não aceita a mesma pergunta em seguida: um pedido novo depois das ${horaBr(new Date(ultima.getTime() + ENTRE_PERGUNTAS_SEGUNDOS * 1000))} pergunta de novo. Sem isso, a próxima é a de todo dia.`
}
const horaBr = (d: Date) => d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })

/**
 * NOT-MANIFESTAR · Manifestação conclusiva do destinatário (NFE-015, NFE-016). O ato vale perante o
 * fisco e o fornecedor, e não se desfaz: só sai com o cartão aprovado por uma pessoa.
 */
const montar = (conectores?: () => Conectores) => definirProcedimento({
  id: 'NOT-MANIFESTAR',
  versao: 1,
  nome: 'Manifestar o destinatário da NF-e',
  setor: 'notas',
  nivel_maximo: 'rascunhar',
  operacao: 'notas.manifestar',
  descricao_modelo: 'Manifestação conclusiva de uma NF-e recebida (confirmar, desconhecer ou não realizada). Prepara e pede o cartão; só sai depois que uma pessoa aprova. A ciência não precisa: é automática. `desistir_da_parada` larga a que foi aprovada e parou sem sair, para pedir outra (com outra justificativa, por exemplo).',
  entrada: z.object({ cliente_id: z.string().min(1).max(80), nota_id: z.string().min(1).max(80), evento: Evento, justificativa: Justificativa.optional(), desistir_da_parada: z.boolean().optional() }).strict(),
  saida: z.object({ nota_id: z.string(), manifestacao: Evento, protocolo: z.string().nullable() }).strict(),
  orcamento: { centavos: 0, tokens: 0 },
  cliente: (e) => e.cliente_id,
  passos: [
    {
      tipo: 'deterministico',
      nome: 'carregar',
      executar: async (s, { tx, ctx, eventos }) => {
        const [n] = await tx`select n.id, n.cliente_id, n.chave, n.modelo, n.papel, n.situacao, n.manifestacao, n.emitida_em, n.conclusiva_ate, ${EM_DUVIDA(tx)} as aguardando, n.numero, n.serie, n.emitente_nome, n.emitente_documento, n.valor_centavos, c.nome as cliente from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id where n.id = ${s.entrada.nota_id} for update of n`
        if (!n) throw new ErroRegra('NAO_ENCONTRADO', 'Nota não encontrada.', 'nota_id')
        // Quem pode mexer num cliente não alcança a nota de outro trocando o id.
        if (n.cliente_id !== s.entrada.cliente_id) throw new ErroRegra('NAO_ENCONTRADO', 'Nota não encontrada.', 'nota_id')
        if (n.modelo !== 'nfe' || n.papel !== 'destinatario') throw new ErroRegra('NAO_MANIFESTAVEL', 'Só o destinatário manifesta, e só em NF-e.', 'nota_id')
        if (n.situacao !== 'autorizada') throw new ErroRegra('NAO_MANIFESTAVEL', `A nota está ${n.situacao}.`, 'nota_id')
        if (n.manifestacao !== 'nenhuma' && n.manifestacao !== 'ciencia') throw new ErroRegra('JA_MANIFESTADA', 'Esta nota já tem uma manifestação conclusiva.', 'nota_id')
        if (n.aguardando) {
          // Lido antes de perguntar: o que o órgão já respondeu não se esconde atrás de "ainda não confirmou".
          const [r] = await tx`select erro_texto from conexao_execucao where capacidade = 'nfe.manifestar' and tipo = 'envio' and pode_ter_saido and erro_codigo = 'RECUSADO' and codigo_externo is not null and cliente_id = ${n.cliente_id} and chave = any(${Evento.options.map((o) => `${n.chave as string}:${o}`)}) limit 1`
          const pergunta = await perguntarDaNota(conectores, tx, s.execucao, n.chave as string)
          throw new ErroRegra('MANIFESTACAO_EM_DUVIDA', `Já saiu uma manifestação desta nota, e o órgão ${r ? `respondeu outra coisa: ${r.erro_texto as string}` : 'ainda não confirmou.'} ${pergunta} Se ela não aparecer, confira no portal e responda em Configurações, Conectores, se ela entrou ou não.`, 'nota_id')
        }
        await exigirUnicoPedido(tx, n.id as string, n.cliente_id as string, s.execucao.id)
        const limite = limiteDe(n)
        if (Date.now() > limite.getTime()) throw new ErroRegra('PRAZO_VENCIDO', PRAZO_PASSOU, 'nota_id')
        if (s.entrada.evento === 'nao_realizada' && !s.entrada.justificativa) throw new ErroRegra('JUSTIFICATIVA_OBRIGATORIA', 'Operação não realizada pede uma justificativa.', 'justificativa')
        const [c] = await tx`select 1 from credencial where cliente_id = ${n.cliente_id} and tipo = 'a1_cliente' and situacao = 'ativa' and 'manifestacao_conclusiva' = any(servicos_autorizados)`
        if (!c) {
          // O que o cliente aceitou no app só ele amplia: mandar a equipe tentar de novo faria o prazo correr à toa.
          const [app] = await tx`select 1 from credencial where cliente_id = ${n.cliente_id} and tipo = 'a1_cliente' and termo_aceito_por = 'pessoa_cliente' limit 1`
          throw new ErroRegra('CREDENCIAL', `O termo do certificado deste cliente não autoriza a manifestação conclusiva. ${app ? 'Foi o cliente que aceitou o termo pelo app, e só ele amplia: peça que abra Certificado no app e autorize a manifestação conclusiva' : 'Inclua este serviço em Configurações, Conectores, no certificado do cliente'}. O prazo é ${diaEmBrasilia(limite).split('-').reverse().join('/')}.`)
        }
        // Por último: só desiste da anterior quem já pode pedir a nova.
        const desistiu = s.entrada.desistir_da_parada ? await desistirDaParada(tx, eventos!, ctx, n.chave as string, s.execucao.id) : []
        if (!desistiu.length) await exigirEfeitoLivre(tx, `${n.chave as string}:${s.entrada.evento}`, s.execucao.id, s.entrada.justificativa ?? null)
        const sem_prova = (await enviosSemProva(tx, n.cliente_id as string, n.chave as string)).map((p) => ({ ...p, contrario: p.evento !== s.entrada.evento }))
        return { desistiu, sem_prova, evento: s.entrada.evento, justificativa: s.entrada.justificativa ?? null, nota_id: n.id, cliente_id: n.cliente_id, cliente: n.cliente, chave: n.chave, numero: n.numero, serie: n.serie, emitente: n.emitente_nome ?? n.emitente_documento, emitente_documento: n.emitente_documento, valor_centavos: Number(n.valor_centavos), emitida_em: diaEmBrasilia(new Date(n.emitida_em as string)), prazo_ate: diaEmBrasilia(limite) }
      },
    },
    {
      tipo: 'aprovacao',
      nome: 'aprovar',
      ferramenta: 'notas.manifestar',
      exigida: 'sempre',
      esquema: Argumentos,
      revalidar: [conferidor.nome, aindaCabe.nome],
      argumentos: (s) => ({ cliente_id: s.saidas.carregar.cliente_id, nota_id: s.saidas.carregar.nota_id, chave: s.saidas.carregar.chave, evento: s.entrada.evento, justificativa: s.entrada.justificativa ?? null }),
      resumo: (s) => {
        const n = s.saidas.carregar
        // A primeira coisa que se lê: outro ato desta nota pode já estar registrado.
        const antes = n.sem_prova.filter((p: { contrario: boolean }) => p.contrario).map((p: { frase: string }) => `Atenção: ${p.frase}.\n`).join('')
        return `${antes}${NOME[s.entrada.evento]}: NF-e ${n.numero} de ${n.emitente}, ${reais(n.valor_centavos)}, para ${n.cliente}. Não se desfaz.`
      },
      cartoes: (s) => {
        const n = s.saidas.carregar
        const avisos = [
          ...n.sem_prova.map((p: { frase: string; contrario: boolean }) => ({ tipo: 'aviso' as const, titulo: p.contrario ? 'Outro ato desta nota pode já estar registrado' : 'Este ato pode já estar registrado', texto: `${p.frase}. ${p.contrario ? 'Se entrou, a SEFAZ fica com os dois, e vale o último. Confira os eventos da nota no portal nacional antes de aprovar.' : 'A SEFAZ é perguntada de novo antes de sair.'}` })),
          ...n.desistiu.map((p: { evento: keyof typeof NOME; em: string }) => ({ tipo: 'aviso' as const, titulo: 'No lugar de outra que foi aprovada', texto: `"${NOME[p.evento]}", aprovada antes, parou em ${p.em} sem sair, e quem pediu esta desistiu dela.` })),
        ]
        return [...avisos, { tipo: 'tabela', titulo: 'A nota', colunas: ['Item', 'Valor'], linhas: [['Emitente', `${n.emitente} (${n.emitente_documento})`], ['Número e série', `${n.numero} / ${n.serie}`], ['Emissão', n.emitida_em], ['Prazo para manifestar', n.prazo_ate], ['Valor', reais(n.valor_centavos)], ['Chave', n.chave], ...(s.entrada.justificativa ? [['Justificativa', s.entrada.justificativa]] : [])] }]
      },
    },
    {
      tipo: 'externo',
      nome: 'registrar',
      ferramenta: 'notas.manifestar',
      conector: 'nfe_distribuicao',
      metodo: 'nfe.manifestar',
      aprovacao: 'aprovar',
      chave: (s) => `${s.saidas.aprovar.argumentos.chave}:${s.saidas.aprovar.argumentos.evento}`,
      resultado: RegistroManifestacao,
      sombra: () => ({ protocolo: null, registrado_em: null, repetido: false }),
    },
    {
      tipo: 'concluir',
      nome: 'concluir',
      saida: (s) => ({ nota_id: s.saidas.carregar.nota_id, manifestacao: s.saidas.aprovar.argumentos.evento, protocolo: s.saidas.registrar.protocolo }),
      acordar: (s) => ({ titulo: `Manifestação registrada: NF-e ${s.saidas.carregar.numero}` }),
    },
  ],
})

export const manifestar = montar()

/** Os procedimentos de quem roda os passos. Sem `conectores` (publicar, API), a lista é a mesma. */
export const procedimentosDeNotasCom = (conectores?: () => Conectores) => [montar(conectores)] as unknown as Procedimento[]
export const procedimentosDeNotas = procedimentosDeNotasCom()
