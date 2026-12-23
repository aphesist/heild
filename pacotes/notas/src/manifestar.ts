import { z } from 'zod'
import { definirProcedimento, definirValidador, ErroRegra, type Procedimento } from '@heild/processos'
import { Chave, Justificativa, RegistroManifestacao } from './conectores/nfe.ts'
import { conclusivaAte, EM_DUVIDA, PRAZO_CONCLUSIVA_DIAS } from './prazo.ts'

const Evento = z.enum(['confirmada', 'desconhecida', 'nao_realizada'])
const NOME = { confirmada: 'Confirmar a operação', desconhecida: 'Declarar desconhecimento da operação', nao_realizada: 'Declarar operação não realizada' } as const
const Argumentos = z.object({ cliente_id: z.string(), nota_id: z.string(), chave: Chave, evento: Evento, justificativa: Justificativa.nullable() }).strict()
const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const conferidor = definirValidador({
  nome: 'manifestacao_confere',
  versao: 1,
  descricao: 'O cartão manifesta exatamente a nota conferida; operação não realizada tem justificativa.',
  dados: z.object({ argumentos: Argumentos, carregar: z.object({ nota_id: z.string(), chave: z.string(), cliente_id: z.string() }) }),
  conferir: ({ argumentos: a, carregar: c }) => {
    if (a.nota_id !== c.nota_id || a.chave !== c.chave || a.cliente_id !== c.cliente_id) return { ok: false, codigo: 'NOTA_DIFERENTE_DA_CONFERIDA', mensagem: 'A nota do cartão não é a que foi conferida; comece de novo.' }
    if (a.evento === 'nao_realizada' && !a.justificativa) return { ok: false, codigo: 'JUSTIFICATIVA_OBRIGATORIA', mensagem: 'Operação não realizada pede uma justificativa de 15 letras ou mais.', campo: 'justificativa' }
    return { ok: true }
  },
})

/**
 * NOT-MANIFESTAR · Manifestação conclusiva do destinatário (NFE-015, NFE-016). O ato vale perante o
 * fisco e o fornecedor, e não se desfaz: só sai com o cartão aprovado por uma pessoa.
 */
export const manifestar = definirProcedimento({
  id: 'NOT-MANIFESTAR',
  versao: 1,
  nome: 'Manifestar o destinatário da NF-e',
  setor: 'notas',
  nivel_maximo: 'rascunhar',
  operacao: 'notas.manifestar',
  descricao_modelo: 'Manifestação conclusiva de uma NF-e recebida (confirmar, desconhecer ou não realizada). Prepara e pede o cartão; só sai depois que uma pessoa aprova. A ciência não precisa: é automática.',
  entrada: z.object({ cliente_id: z.string().min(1).max(80), nota_id: z.string().min(1).max(80), evento: Evento, justificativa: Justificativa.optional() }).strict(),
  saida: z.object({ nota_id: z.string(), manifestacao: Evento, protocolo: z.string().nullable() }).strict(),
  orcamento: { centavos: 0, tokens: 0 },
  cliente: (e) => e.cliente_id,
  passos: [
    {
      tipo: 'deterministico',
      nome: 'carregar',
      executar: async (s, { tx }) => {
        const [n] = await tx`select n.id, n.cliente_id, n.chave, n.modelo, n.papel, n.situacao, n.manifestacao, n.emitida_em, n.conclusiva_ate, ${EM_DUVIDA(tx)} as aguardando, n.numero, n.serie, n.emitente_nome, n.emitente_documento, n.valor_centavos, c.nome as cliente from nota n join cliente c on c.escritorio_id = n.escritorio_id and c.id = n.cliente_id where n.id = ${s.entrada.nota_id}`
        if (!n) throw new ErroRegra('NAO_ENCONTRADO', 'Nota não encontrada.', 'nota_id')
        // Quem pode mexer num cliente não alcança a nota de outro trocando o id.
        if (n.cliente_id !== s.entrada.cliente_id) throw new ErroRegra('NAO_ENCONTRADO', 'Nota não encontrada.', 'nota_id')
        if (n.modelo !== 'nfe' || n.papel !== 'destinatario') throw new ErroRegra('NAO_MANIFESTAVEL', 'Só o destinatário manifesta, e só em NF-e.', 'nota_id')
        if (n.situacao !== 'autorizada') throw new ErroRegra('NAO_MANIFESTAVEL', `A nota está ${n.situacao}.`, 'nota_id')
        if (n.manifestacao !== 'nenhuma' && n.manifestacao !== 'ciencia') throw new ErroRegra('JA_MANIFESTADA', 'Esta nota já tem uma manifestação conclusiva.', 'nota_id')
        if (n.aguardando) throw new ErroRegra('MANIFESTACAO_EM_DUVIDA', 'Já saiu uma manifestação desta nota e o órgão ainda não confirmou. Ela se resolve quando o evento voltar pela distribuição; se demorar, confira no portal e responda em Configurações, Conectores.', 'nota_id')
        const limite = n.conclusiva_ate ? new Date(n.conclusiva_ate as string) : conclusivaAte(new Date(n.emitida_em as string))
        if (Date.now() > limite.getTime()) throw new ErroRegra('PRAZO_VENCIDO', `O prazo de ${PRAZO_CONCLUSIVA_DIAS} dias da autorização passou, e o silêncio vale como confirmação da operação. Procure a SEFAZ do estado.`, 'nota_id')
        if (s.entrada.evento === 'nao_realizada' && !s.entrada.justificativa) throw new ErroRegra('JUSTIFICATIVA_OBRIGATORIA', 'Operação não realizada pede uma justificativa.', 'justificativa')
        const [c] = await tx`select 1 from credencial where cliente_id = ${n.cliente_id} and tipo = 'a1_cliente' and situacao = 'ativa' and 'manifestacao_conclusiva' = any(servicos_autorizados)`
        if (!c) throw new ErroRegra('CREDENCIAL', 'O termo do certificado deste cliente não autoriza a manifestação conclusiva.')
        return { nota_id: n.id, cliente_id: n.cliente_id, cliente: n.cliente, chave: n.chave, numero: n.numero, serie: n.serie, emitente: n.emitente_nome ?? n.emitente_documento, emitente_documento: n.emitente_documento, valor_centavos: Number(n.valor_centavos), emitida_em: new Date(n.emitida_em as string).toISOString().slice(0, 10), prazo_ate: limite.toISOString().slice(0, 10) }
      },
    },
    {
      tipo: 'aprovacao',
      nome: 'aprovar',
      ferramenta: 'notas.manifestar',
      exigida: 'sempre',
      esquema: Argumentos,
      revalidar: [conferidor.nome],
      argumentos: (s) => ({ cliente_id: s.saidas.carregar.cliente_id, nota_id: s.saidas.carregar.nota_id, chave: s.saidas.carregar.chave, evento: s.entrada.evento, justificativa: s.entrada.justificativa ?? null }),
      resumo: (s) => {
        const n = s.saidas.carregar
        return `${NOME[s.entrada.evento]}: NF-e ${n.numero} de ${n.emitente}, ${reais(n.valor_centavos)}, para ${n.cliente}. Não se desfaz.`
      },
      cartoes: (s) => {
        const n = s.saidas.carregar
        return [{ tipo: 'tabela', titulo: 'A nota', colunas: ['Item', 'Valor'], linhas: [['Emitente', `${n.emitente} (${n.emitente_documento})`], ['Número e série', `${n.numero} / ${n.serie}`], ['Emissão', n.emitida_em], ['Prazo para manifestar', n.prazo_ate], ['Valor', reais(n.valor_centavos)], ['Chave', n.chave], ...(s.entrada.justificativa ? [['Justificativa', s.entrada.justificativa]] : [])] }]
      },
    },
    {
      tipo: 'externo',
      nome: 'registrar',
      ferramenta: 'notas.manifestar',
      conector: 'nfe_distribuicao',
      metodo: 'nfe.manifestar',
      aprovacao: 'aprovar',
      // O evento do cartão: quem aprova pode ter trocado o do pedido.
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

export const procedimentosDeNotas = [manifestar] as unknown as Procedimento[]
