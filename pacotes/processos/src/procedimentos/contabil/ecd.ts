import { z } from 'zod'
import { avisarPessoas, gestaoDoSetor, quemAindaAlcanca } from '../../avisos.ts'
import type { Tx } from '../../banco.ts'
import { ErroRegra } from '../../contexto.ts'
import { metadadosDoCatalogo } from '../../dominio.ts'
import { concluirTarefas, entregueSemAutor, type CandidatoDaEntrega } from '../../entregas.ts'
import { definirProcedimento } from '../../motor/definicao.ts'
import type { DesteEnvio, OrigemDoEnvio } from '../../motor/envio-externo.ts'
import { definirContrato } from '../../operarios/contrato.ts'
import { lerEcd, type Conta } from '../../validadores/contabil.ts'
import { contratoRevisar, linhaDaRevisao } from '../revisor.ts'

/**
 * CTB-ECD-TRANSMITIR · Conferir e transmitir a ECD do cliente (Contábil).
 *
 * Por que este é de referência: é o ato irreversível típico do setor. O caminho todo é código:
 * carregar o arquivo já lido, conferir por regra (CNPJ, exercício, partidas, saldos, competências
 * fechadas, entrega repetida), separar as contas com variação atípica e só então pedir a um
 * operário barato que aponte, entre ELAS, o que merece atenção (texto curto, sem número). O cartão
 * de aprovação é sempre humano (a ferramenta é irreversível) e a transmissão sai com os argumentos
 * exatos que a pessoa aprovou, uma vez só, pela chave (cliente, exercício).
 */

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

export const contratoApontarAtencao = definirContrato({
  id: 'ctb.ecd.apontar_atencao',
  versao: 1,
  classe: 'operario',
  // Provisória: o prompt é da frente de IA (pacotes/contratos-ia).
  instrucao:
    'Você confere a ECD de um cliente. Recebe só as contas com variação atípica que o sistema separou. ' +
    'Aponte no máximo 10 que uma pessoa deve olhar antes de transmitir, com um motivo curto. ' +
    'Use apenas códigos da lista. Não escreva números no motivo.',
  recebe: z
    .object({
      exercicio: z.string().regex(/^\d{4}$/),
      contas_atipicas: z.array(z.object({ conta_codigo: z.string(), nome: z.string(), variacao_percentual: z.number() }).strict()).min(1).max(30),
    })
    .strict(),
  devolve: z
    .object({
      apontamentos: z.array(z.object({ conta_codigo: z.string(), motivo: z.string().min(3).max(140) }).strict()).max(10),
    })
    .strict(),
  max_tokens_saida: 600,
})

const ArgumentosTransmissao = z
  .object({ cliente_id: z.string(), exercicio: z.string().regex(/^\d{4}$/), documento_id: z.string(), hash_arquivo: z.string().length(64) })
  .strict()

/**
 * v2 (B3b): antes do cartão, o revisor de risco (Opus) confere o compacto do que vai ser transmitido
 * (decisão 3; só nos atos irreversíveis). Se ele devolver, o caso vai ao cartão "não consegui" com
 * o motivo. A v1 continua carregada para as execuções em andamento.
 */
const passosRevisor = [
  {
    tipo: 'operario' as const,
    nome: 'revisar',
    contrato: contratoRevisar,
    recebe: (s: { entrada: { exercicio: string }; saidas: Record<string, any> }) => ({
      ato: 'contabil.ecd_ecf.transmitir',
      resumo: resumoTransmissao(s),
      decisao: { exercicio: s.entrada.exercicio, contas: s.saidas.carregar.contas.length as number, pontos_de_atencao: (s.saidas.apontar_atencao?.apontamentos ?? []).length as number },
      evidencias: [
        { rotulo: 'Conferências por regra', valor: 'CNPJ, exercício, partidas, saldos por conta, competências fechadas e entrega anterior: todas passaram' },
        ...(s.saidas.separar_atipicas.contas_atipicas as { conta_codigo: string; nome: string; variacao_percentual: number }[]).slice(0, 15).map((c) => ({ rotulo: `Atípica ${c.conta_codigo}`, valor: `${c.nome}, variação ${c.variacao_percentual}%` })),
        ...((s.saidas.apontar_atencao?.apontamentos ?? []) as { conta_codigo: string; motivo: string }[]).slice(0, 10).map((a) => ({ rotulo: `Apontada ${a.conta_codigo}`, valor: a.motivo })),
      ],
    }),
  },
  {
    tipo: 'validar' as const,
    nome: 'conferir_revisao',
    validadores: ['revisao_aprovou'],
    dados: (s: { saidas: Record<string, any> }) => ({ revisao: s.saidas.revisar ?? null }),
    sobre: 'revisar',
    ao_falhar: 'escalar' as const,
  },
]

function resumoTransmissao(s: { entrada: { exercicio: string }; saidas: Record<string, any> }) {
  const c = s.saidas.carregar
  const n = (s.saidas.apontar_atencao?.apontamentos ?? []).length
  return `Transmitir a ECD ${s.entrada.exercicio} de ${c.cliente_nome} (CNPJ ${c.cnpj_cliente}): ${c.contas.length} contas, débitos ${reais(c.total_debitos_centavos)} = créditos ${reais(c.total_creditos_centavos)}, arquivo ${String(c.hash).slice(0, 12)}. ${n ? `${n} ponto(s) de atenção.` : 'Sem pontos de atenção.'}`
}

/**
 * O arquivo e a aprovação do envio que chegou ao órgão com esta chave: os do cartão com que ele saiu. Sem a
 * aprovação de uma pessoa gravada nele (cancelado depois, por exemplo), só o arquivo: a entrega não se registra sozinha.
 */
async function envioAprovado(tx: Tx, execucao_id: string, chave: string) {
  const [c] = await tx`
    select c.id as cartao_id, c.decidido_por as aprovado_por, c.status in ('aprovado', 'editado_e_aprovado') and c.decidido_por is not null as aprovado, coalesce(c.argumentos_editados, c.argumentos) ->> 'hash_arquivo' as hash_arquivo
    from efeito_externo f join cartao_aprovacao c on c.escritorio_id = f.escritorio_id and c.id = f.cartao_id
    where f.chave = ${chave} and f.execucao_id = ${execucao_id} and c.execucao_id = f.execucao_id`
  return c as { cartao_id: string; aprovado_por: string; aprovado: boolean; hash_arquivo: string } | undefined
}

const SEM_PROVA = ', atribuída por candidato único, sem prova do órgão'

/** Uma entrega por cliente e exercício: se já existe, devolve a que está lá. */
async function registrarEntrega(tx: Tx, e: { escritorio_id: string; cliente_id: string; exercicio: string; recibo: string; hash_arquivo: string; execucao_id: string; cartao_id: string; aprovado_por: string; sem_prova: boolean; a_conferir?: string | null }) {
  const [nova] = await tx`
    insert into entrega_obrigacao (escritorio_id, cliente_id, obrigacao, periodo, recibo, hash_arquivo, execucao_id, cartao_id, aprovado_por, autoria_sem_prova, aprovacao_a_conferir)
    values (${e.escritorio_id}, ${e.cliente_id}, 'ECD', ${e.exercicio}, ${e.recibo}, ${e.hash_arquivo}, ${e.execucao_id}, ${e.cartao_id}, ${e.aprovado_por}, ${e.sem_prova}, coalesce(${e.a_conferir ?? null}, (select aprovacao_a_conferir from cartao_aprovacao where id = ${e.cartao_id})))
    on conflict (escritorio_id, cliente_id, obrigacao, periodo) do nothing returning id, execucao_id`
  const linha = nova ?? (await tx`select id, execucao_id from entrega_obrigacao where cliente_id = ${e.cliente_id} and obrigacao = 'ECD' and periodo = ${e.exercicio}`)[0]!
  if (nova && e.sem_prova) await avisarSemProva(tx, e)
  return { id: linha.id as string, execucao_id: linha.execucao_id as string, nova: Boolean(nova) }
}

/** A entrega ficou com o único pedido que podia ter feito, e o órgão não disse qual arquivo tem: quem gere o setor confere. */
async function avisarSemProva(tx: Tx, e: { escritorio_id: string; cliente_id: string; exercicio: string; recibo: string; execucao_id: string; aprovado_por: string }) {
  const [c] = await tx`select nome from cliente where id = ${e.cliente_id}`
  const para = await quemAindaAlcanca(tx, [e.aprovado_por, ...(await gestaoDoSetor(tx, 'contabil'))], metadadosDoCatalogo('contabil.ecd_ecf.transmitir')!, { setor_id: 'contabil', cliente_id: e.cliente_id })
  await avisarPessoas(tx, {
    escritorio_id: e.escritorio_id, id: `sem-prova:${e.execucao_id}`, para, cliente_id: e.cliente_id, setor: 'contabil', titulo: 'ECD atribuída ao único pedido possível, sem prova do órgão',
    corpo: `A ECD ${e.exercicio} de ${c?.nome as string} está no órgão, com o recibo ${e.recibo}, e ele não diz qual arquivo tem. A entrega ficou com o único pedido da Heild que podia ter feito. Confira no órgão se o arquivo é o que foi aprovado: pode ter sido um envio feito por fora.`,
  })
}

/** O pedido que enviou tinha parado sem saber que chegou: quem pediu e quem aprovou ficam sabendo. */
async function avisarQueChegou(tx: Tx, e: { escritorio_id: string; cliente_id: string; exercicio: string; recibo: string; execucao_id: string; cartao_id: string; aprovado_por: string }) {
  const [x] = await tx`select e.solicitante_id, e.estado, c.nome as cliente from execucao e join cliente c on c.escritorio_id = e.escritorio_id and c.id = e.cliente_id where e.id = ${e.execucao_id}`
  if (!x) return
  const alcanca = (ids: (string | null)[]) => quemAindaAlcanca(tx, ids, metadadosDoCatalogo('contabil.ecd_ecf.transmitir')!, { setor_id: 'contabil', cliente_id: e.cliente_id })
  // Quem perdeu a conta ou o setor não recebe o nome do cliente; sem ninguém dos dois, quem gere o setor cuida.
  const deles = await alcanca([x.solicitante_id as string | null, e.aprovado_por])
  const [a_conferir] = await tx`select 1 from cartao_aprovacao where id = ${e.cartao_id} and aprovacao_a_conferir is not null`
  const retomar = ['falhou', 'parcial'].includes(x.estado as string) ? ' O pedido ainda aparece parado: retome para ele terminar. Nada é enviado de novo.' : ''
  await avisarPessoas(tx, {
    escritorio_id: e.escritorio_id, id: `entrega:${e.execucao_id}`, para: deles.length ? deles : await alcanca(await gestaoDoSetor(tx, 'contabil')), cliente_id: e.cliente_id, setor: 'contabil',
    titulo: !deles.length ? 'Uma ECD aprovada antes chegou' : a_conferir ? 'Chegou uma ECD com o pedido ou a aprovação em seu nome' : 'A ECD que você pediu ou aprovou chegou',
    corpo: `A ECD ${e.exercicio} de ${x.cliente as string} chegou ao órgão, com o recibo ${e.recibo}, e a entrega está registrada.${retomar}`,
  })
}

/** Os pedidos que podem ter feito a entrega, cada um com o arquivo que a pessoa aprovou. */
async function comArquivo(tx: Tx, origens: { execucao_id: string; cartao_id: string | null }[]): Promise<CandidatoDaEntrega[]> {
  const cartoes = await tx`select id, coalesce(argumentos_editados, argumentos) ->> 'hash_arquivo' as hash from cartao_aprovacao where id = any(${origens.flatMap((o) => o.cartao_id ?? [])})`
  return origens.map((o) => ({ execucao_id: o.execucao_id, cartao_id: o.cartao_id, hash_arquivo: (cartoes.find((c) => c.id === o.cartao_id)?.hash as string) ?? null }))
}

/** O envio está no órgão, e a aprovação com que ele saiu não vale mais no banco: uma pessoa diz de quem é a entrega. */
async function avisarQueFalta(tx: Tx, e: { escritorio_id: string; cliente_id: string; exercicio: string; recibo: string; execucao_id: string; pediu: string }) {
  const linhas = await tx`select solicitante_id from execucao where id = any(${[e.execucao_id, e.pediu]})`
  const [c] = await tx`select nome from cliente where id = ${e.cliente_id}`
  const para = await quemAindaAlcanca(tx, [...linhas.map((l) => l.solicitante_id as string | null), ...(await gestaoDoSetor(tx, 'contabil'))], metadadosDoCatalogo('contabil.ecd_ecf.transmitir')!, { setor_id: 'contabil', cliente_id: e.cliente_id })
  await avisarPessoas(tx, {
    escritorio_id: e.escritorio_id, id: `falta-registrar:${e.execucao_id}`, para, cliente_id: e.cliente_id, setor: 'contabil', titulo: 'Uma ECD chegou, e falta confirmar de quem é o envio',
    corpo: `A ECD ${e.exercicio} de ${c?.nome as string} está no órgão, com o recibo ${e.recibo}, mas o cartão com que ela saiu não está mais aprovado. A obrigação conta como entregue: confira no órgão qual arquivo está lá e diga de qual pedido é, ou que foi feito por fora.`,
  })
}

const recibo = (numero: string | null | undefined) => (numero ? `o recibo ${numero}` : 'um recibo que não se conseguiu ler')

/** Este pedido também enviou, e o recibo registrado é de outro envio: o que o órgão fez com o dele, e o que fazer. */
function doOutroEnvio(t: { recibo: string; sem_autor?: boolean; de_fora?: boolean }, r: { este_envio?: DesteEnvio | null; outro_arquivo?: boolean | null; ja_entregue_por: string | null; enviou?: string | null }): { titulo: string; aviso: string; texto: string } | null {
  const este = r.este_envio
  const de = r.enviou ? `do pedido de ${r.enviou}` : r.ja_entregue_por ? 'de outro pedido' : 'de um envio que a Heild não sabe de quem é'
  // Sem autor, e sem o órgão dizer que é de fora: o recibo pode ser o do próprio envio deste pedido.
  const pode_ser_este = t.sem_autor === true && !t.de_fora
  const troca = ' Para trocar o que foi entregue, é preciso retificar.'
  if (este?.situacao === 'aceito') {
    const meus = r.enviou === undefined
    return {
      titulo: 'O órgão ficou com dois envios da ECD', aviso: 'O órgão aceitou dois envios',
      texto: meus
        ? `Os dois são deste pedido, com o mesmo arquivo: ${recibo(t.recibo)}, que ficou registrado, e ${recibo(este.recibo)}. Confira no órgão qual vale.`
        : `O recibo ${t.recibo} é ${de}, e é o que ficou registrado. O envio deste pedido também foi aceito, com ${recibo(este.recibo)}${r.outro_arquivo ? ' e outro arquivo' : r.outro_arquivo === false ? ' e o mesmo arquivo' : ''}. Confira no órgão qual vale. Se não for o arquivo certo, é preciso retificar.`,
    }
  }
  if (este?.situacao === 'sem_resposta' && pode_ser_este) return { titulo: 'A ECD está no órgão, e falta conferir o envio deste pedido', aviso: 'Um envio ficou sem resposta', texto: `O recibo ${t.recibo} é ${de}, e pode ser o deste pedido, que saiu e ficou sem resposta. Confira no órgão qual arquivo ele tem, e se há mais de um.` }
  if (este?.situacao === 'sem_resposta') return { titulo: 'A ECD está no órgão, e falta conferir o envio deste pedido', aviso: 'Um envio ficou sem resposta', texto: `O recibo ${t.recibo} é ${r.enviou === undefined ? 'de outro envio deste pedido' : de}. Este também saiu${r.outro_arquivo ? ', com outro arquivo' : ''}, e o órgão não respondeu: confira lá se ele tem os dois e qual vale.` }
  if (r.enviou === undefined) return null
  // O que veio antes, e por que ele recusou, não se sabe: conta-se o que ele respondeu e o que está registrado.
  if (este?.situacao === 'recusado') return { titulo: pode_ser_este ? 'O órgão recusou o envio deste pedido, e tem uma ECD deste exercício' : 'O órgão recusou o envio deste pedido, e a ECD registrada é de outro', aviso: 'O órgão recusou este envio', texto: `Ao envio deste pedido, o órgão respondeu: ${este.resposta ?? 'recusado.'} A ECD registrada deste exercício é a do recibo ${t.recibo}, ${de}.${r.outro_arquivo ? ` O arquivo deste pedido é outro, e não ficou lá.${troca}` : ''}` }
  if (!r.outro_arquivo) return null
  if (este) return { titulo: 'A ECD está no órgão, e falta conferir com qual arquivo', aviso: 'O órgão respondeu com o recibo de outro envio', texto: `O recibo ${t.recibo} é ${de}, com outro arquivo, e o órgão devolveu o mesmo ao envio deste pedido. Confira lá qual arquivo ele tem.${troca}` }
  return { titulo: 'ECD já estava transmitida, com outro arquivo', aviso: 'Este arquivo não foi enviado', texto: `O recibo é ${de}, com outro arquivo.${troca}` }
}

const emFrase = (o: { aviso: string; texto: string }) => `${o.aviso}. ${o.texto.replace(/\.$/, '')}`

const definirEcd = (versao: number, comRevisor: boolean) => definirProcedimento({
  id: 'CTB-ECD-TRANSMITIR',
  versao,
  nome: 'Conferir e transmitir a ECD',
  setor: 'contabil',
  nivel_maximo: 'rascunhar',
  operacao: 'contabil.ecd.conferir_e_transmitir',
  descricao_modelo: 'Confere a ECD do exercício e, com cartão aprovado por uma pessoa, transmite. Devolve o recibo.',
  entrada: z.object({ cliente_id: z.string().min(1), exercicio: z.string().regex(/^\d{4}$/), documento_id: z.string().min(1) }).strict(),
  saida: z.object({ recibo: z.string(), entrega_id: z.string().nullable(), ja_entregue_por: z.string().nullable() }).strict(),
  orcamento: { centavos: 40, tokens: 60_000 },
  cliente: (e) => e.cliente_id,
  passos: [
    {
      tipo: 'deterministico',
      nome: 'carregar',
      executar: async (s, { tx }) => {
        const [doc] = await tx`select id, cliente_id, tipo, hash_sha256, metadados from documento where id = ${s.entrada.documento_id}`
        if (!doc) throw new ErroRegra('DOCUMENTO_INEXISTENTE', 'O arquivo da ECD não foi encontrado.', 'documento_id')
        if (doc.cliente_id !== s.entrada.cliente_id) throw new ErroRegra('DOCUMENTO_DE_OUTRO_CLIENTE', 'O arquivo é de outro cliente.', 'documento_id')
        if (doc.tipo !== 'ecd') throw new ErroRegra('DOCUMENTO_NAO_E_ECD', `O documento é do tipo ${doc.tipo}, não ECD.`, 'documento_id')
        const ecd = lerEcd(doc.metadados)
        if (!ecd) throw new ErroRegra('ECD_ILEGIVEL', 'A leitura da ECD não está completa; reprocesse o arquivo.', 'documento_id')
        const [cli] = await tx`select documento, nome from cliente where id = ${s.entrada.cliente_id}`
        if (!cli) throw new ErroRegra('CLIENTE_INEXISTENTE', 'Cliente não encontrado.', 'cliente_id')
        return {
          documento_id: doc.id,
          hash: doc.hash_sha256,
          cnpj_cliente: cli.documento,
          cliente_nome: cli.nome,
          ...ecd,
        }
      },
    },
    {
      tipo: 'validar',
      nome: 'conferir',
      // Regra dura: se falhar, para aqui. Nenhum modelo é chamado com arquivo errado.
      validadores: ['cnpj_confere_cliente', 'exercicio_confere', 'partidas_fecham', 'saldos_fecham_por_conta', 'competencias_fechadas', 'ainda_nao_entregue:ECD'],
      dados: (s) => ({ entrada: s.entrada, carregar: s.saidas.carregar }),
      ao_falhar: 'falhar',
    },
    {
      tipo: 'deterministico',
      nome: 'separar_atipicas',
      executar: (s) => {
        const contas = s.saidas.carregar.contas as Conta[]
        const atipicas = contas
          .map((c) => {
            const dif = Math.abs(c.saldo_final_centavos - c.saldo_inicial_centavos)
            // v2: conta que começa o exercício zerada (receita, custo, conta nova) mede contra o saldo
            // final (100%); a v1 dividia por 1 centavo e mostrava variações absurdas ao operário.
            const base = comRevisor && c.saldo_inicial_centavos === 0 ? Math.max(Math.abs(c.saldo_final_centavos), 1) : Math.max(Math.abs(c.saldo_inicial_centavos), 1)
            return { conta_codigo: c.codigo, nome: c.nome, dif, variacao_percentual: Math.round((dif / base) * 1000) / 10 }
          })
          .filter((c) => c.dif >= 100_000 && c.variacao_percentual >= 50)
          .sort((a, b) => b.dif - a.dif)
          .slice(0, 30)
        return { contas_atipicas: atipicas.map(({ conta_codigo, nome, variacao_percentual }) => ({ conta_codigo, nome, variacao_percentual })) }
      },
    },
    {
      tipo: 'operario',
      nome: 'apontar_atencao',
      contrato: contratoApontarAtencao,
      pular_se: (s) => s.saidas.separar_atipicas.contas_atipicas.length === 0,
      recebe: (s) => ({ exercicio: s.entrada.exercicio, contas_atipicas: s.saidas.separar_atipicas.contas_atipicas }),
    },
    {
      tipo: 'validar',
      nome: 'conferir_apontamentos',
      validadores: ['apontamentos_nas_candidatas', 'texto_sem_numero'],
      dados: (s) => {
        const a = (s.saidas.apontar_atencao?.apontamentos ?? []) as { conta_codigo: string; motivo: string }[]
        return { apontamentos: a, candidatas: s.saidas.separar_atipicas.contas_atipicas.map((c: { conta_codigo: string }) => c.conta_codigo), textos: a.map((x) => x.motivo) }
      },
      sobre: 'apontar_atencao',
      ao_falhar: 'escalar',
    },
    ...(comRevisor ? passosRevisor : []),
    {
      tipo: 'aprovacao',
      nome: 'aprovar_transmissao',
      ferramenta: 'contabil.ecd_ecf.transmitir',
      exigida: 'sempre',
      esquema: ArgumentosTransmissao,
      // O conteúdo também: quem grava com o papel do worker pode apontar outro arquivo e manter os totais do cartão.
      revalidar: ['arquivo_aprovado_confere', 'registro_nao_mudou', 'cnpj_confere_cliente', 'exercicio_confere', 'partidas_fecham', 'saldos_fecham_por_conta', 'competencias_fechadas', 'ainda_nao_entregue:ECD'],
      argumentos: (s) => ({ cliente_id: s.entrada.cliente_id, exercicio: s.entrada.exercicio, documento_id: s.saidas.carregar.documento_id, hash_arquivo: s.saidas.carregar.hash }),
      // Texto do cartão montado pelo sistema, com números do arquivo (nunca do modelo).
      resumo: (s) => resumoTransmissao(s) + (comRevisor ? linhaDaRevisao(s.saidas.revisar) : ''),
      cartoes: (s) => [
        {
          tipo: 'tabela',
          titulo: 'Totais conferidos',
          colunas: ['Item', 'Valor'],
          linhas: [
            ['Contas', s.saidas.carregar.contas.length],
            ['Débitos', reais(s.saidas.carregar.total_debitos_centavos)],
            ['Créditos', reais(s.saidas.carregar.total_creditos_centavos)],
          ],
        },
        { tipo: 'lista', titulo: 'Pontos de atenção', itens: (s.saidas.apontar_atencao?.apontamentos ?? []).map((a: { conta_codigo: string; motivo: string }) => `${a.conta_codigo}: ${a.motivo}`) },
      ],
    },
    {
      tipo: 'externo',
      nome: 'transmitir',
      ferramenta: 'contabil.ecd_ecf.transmitir',
      conector: 'sped',
      metodo: 'transmitir_ecd',
      aprovacao: 'aprovar_transmissao',
      chave: (s) => `ECD:${s.entrada.cliente_id}:${s.entrada.exercicio}`,
      marca: (a: { hash_arquivo: string }) => a.hash_arquivo,
      resultado: z.object({ recibo: z.string().regex(/^[A-Za-z0-9.-]{4,80}$/) }).strict(),
      sombra: () => ({ recibo: 'SOMBRA' }),
    },
    {
      tipo: 'efeito',
      nome: 'registrar_entrega',
      ferramenta: 'obrigacao.anexar_recibo',
      registra: 'transmitir',
      executar: async (s, { tx }) => {
        const t = s.saidas.transmitir as { recibo: string; ja_feito: boolean; por_execucao: string | null; candidatos?: OrigemDoEnvio[]; hash_do_orgao?: string | null; autoria_sem_prova?: boolean; aprovacao_a_conferir?: string; este_envio?: DesteEnvio | null }
        const ap = s.saidas.aprovar_transmissao as { cartao_id: string; decidido_por: string; argumentos: { hash_arquivo: string } }
        const sem_prova = t.autoria_sem_prova === true
        const este_envio = t.este_envio ?? null
        if (t.ja_feito) {
          const onde = { ...s.entrada, escritorio_id: s.execucao.escritorio_id, recibo: t.recibo }
          // O recibo é do outro, e o arquivo dele pode não ser este. O que houve com o envio deste pedido, se houve, é `este_envio`.
          const envio = t.por_execucao ? await envioAprovado(tx, t.por_execucao, `ECD:${s.entrada.cliente_id}:${s.entrada.exercicio}`) : undefined
          const outro_arquivo = envio ? envio.hash_arquivo !== ap.argumentos.hash_arquivo : null
          // O órgão tem a escrituração: a entrega fica registrada já, em nome de quem a enviou, mesmo que aquele pedido tenha parado.
          const de = t.por_execucao && envio?.aprovado ? { ...onde, execucao_id: t.por_execucao, hash_arquivo: envio.hash_arquivo, cartao_id: envio.cartao_id, aprovado_por: envio.aprovado_por, sem_prova } : null
          const registrou = de ? (await registrarEntrega(tx, de)).nova : false
          if (de && registrou) await avisarQueChegou(tx, de)
          if (de) await concluirTarefas(tx, [de.execucao_id])
          // Sem a aprovação de quem enviou, uma pessoa resolve: a Heild não escolhe em nome de quem grava.
          const [entrega] = de ? [] : await tx`select id, execucao_id from entrega_obrigacao where cliente_id = ${s.entrada.cliente_id} and obrigacao = 'ECD' and periodo = ${s.entrada.exercicio}`
          const falta_registrar = !de && !entrega
          if (falta_registrar) {
            const candidatos = await comArquivo(tx, t.por_execucao ? [{ execucao_id: t.por_execucao, cartao_id: envio?.cartao_id ?? null }] : (t.candidatos ?? []))
            await entregueSemAutor(tx, { ...onde, setor: s.execucao.setor, obrigacao: 'ECD', periodo: s.entrada.exercicio, hash_do_orgao: t.hash_do_orgao ?? null, candidatos, execucao_id: s.execucao.id })
          }
          if (falta_registrar && t.por_execucao) await avisarQueFalta(tx, { ...onde, execucao_id: t.por_execucao, pediu: s.execucao.id })
          // Uma pessoa já confirmou que a entrega é deste pedido.
          if (entrega?.execucao_id === s.execucao.id) return { dados: { entrega_id: entrega.id, ja_entregue_por: null }, texto_evento: `A ECD ${s.entrada.exercicio} deste pedido já estava registrada (recibo ${t.recibo})` }
          const [enviou] = t.por_execucao ? await tx`select u.nome from execucao e join usuario u on u.escritorio_id = e.escritorio_id and u.id = e.solicitante_id where e.id = ${t.por_execucao}` : []
          const dados = { entrega_id: null, ja_entregue_por: t.por_execucao, outro_arquivo, falta_registrar, este_envio, enviou: (enviou?.nome as string) ?? null }
          const outro = este_envio || outro_arquivo ? doOutroEnvio(t, dados) : null
          return {
            dados,
            texto_evento: `${este_envio ? `A ECD ${s.entrada.exercicio} está no órgão` : `ECD ${s.entrada.exercicio} já tinha sido transmitida`} (recibo ${t.recibo})${outro ? `. ${emFrase(outro)}` : ''}${registrou ? `. A entrega ficou registrada em nome do pedido que enviou${sem_prova ? SEM_PROVA : ''}` : falta_registrar ? '. A obrigação conta como entregue, e falta uma pessoa confirmar de quem é o envio' : ''}`,
          }
        }
        // Outro pedido pode ter descoberto este envio antes, e a entrega já está registrada em nome deste.
        const e = await registrarEntrega(tx, { ...s.entrada, escritorio_id: s.execucao.escritorio_id, recibo: t.recibo, hash_arquivo: ap.argumentos.hash_arquivo, execucao_id: s.execucao.id, cartao_id: ap.cartao_id, aprovado_por: ap.decidido_por, sem_prova, a_conferir: t.aprovacao_a_conferir })
        if (e.execucao_id !== s.execucao.id) throw new ErroRegra('JA_ENTREGUE', `A ECD ${s.entrada.exercicio} já tem uma entrega registrada, de outro pedido.`)
        await concluirTarefas(tx, [s.execucao.id])
        const dados = { entrega_id: e.id, ja_entregue_por: null, este_envio }
        const outro = doOutroEnvio(t, dados)
        return { dados, texto_evento: `Recibo da ECD ${s.entrada.exercicio} anexado (${t.recibo})${sem_prova ? SEM_PROVA : ''}${outro ? `. ${emFrase(outro)}` : ''}` }
      },
    },
    {
      tipo: 'concluir',
      nome: 'concluir',
      saida: (s) => ({ recibo: s.saidas.transmitir.recibo, entrega_id: s.saidas.registrar_entrega.entrega_id, ja_entregue_por: s.saidas.registrar_entrega.ja_entregue_por }),
      acordar: (s) => {
        const [t, r] = [s.saidas.transmitir, s.saidas.registrar_entrega]
        const outro = doOutroEnvio(t, r)
        return {
          titulo: r.falta_registrar ? 'ECD já está no órgão, e falta confirmar de quem é o envio' : outro ? outro.titulo : r.ja_entregue_por ? 'ECD já estava transmitida' : 'ECD transmitida',
          cartoes: [
            { tipo: 'aviso', titulo: 'Recibo', texto: t.recibo },
            ...(r.falta_registrar ? [{ tipo: 'aviso' as const, titulo: 'Falta confirmar de quem é o envio', texto: 'O órgão tem uma ECD deste exercício, e não dá para saber de qual pedido. A obrigação conta como entregue: confira lá qual arquivo está e diga de quem é, ou que foi feito por fora.' }] : []),
            ...(outro ? [{ tipo: 'aviso' as const, titulo: outro.aviso, texto: outro.texto }] : []),
          ],
          dados: { recibo: t.recibo },
        }
      },
    },
  ],
})

export const ctbEcd = definirEcd(1, false)
export const ctbEcdV2 = definirEcd(2, true)
