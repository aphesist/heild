import { z } from 'zod'
import { captura, definirConector, envio, ErroConector, quemCuida, type ContextoConector, type DefinicaoConector, type FacilidadesProcessamento, type ItemGuardado } from '@heild/conectores'
import { avisar, CHAVE_NFE, EVENTOS_NFE, NS_NFE as NS, type NomeEventoNfe } from '@heild/cofre'
import { anunciarLote, avisarContrario, avisarDeOutro, conclusivasContrarias, NOME_CONCLUSIVA, processarDocumento, recalcularManifestacao, type DepositarOriginal } from '../gravar.ts'
import { daChave } from '../documentos.ts'
import { dataHora, digestDe, foraDoFormato, lerXml, texto, type No } from '../xml.ts'
import { avisarPrazos, diaEmBrasilia, limiteDe, PRAZO_CIENCIA_DIAS, PRAZO_PASSOU } from '../prazo.ts'
import { HOSTS_CONSULTA, notaNaSefaz, PEDIDOS_CONSULTA } from './protocolo.ts'
import { buscarNsu, chamarSoap, comCertificado, distribuir, GUARDA_DIAS, LACUNAS_POR_HORA, pedidosDaDistribuicao, recusaDaSefaz, type ServicoDistribuicao } from './dfe.ts'

const WSDL_EVENTO = `${NS}/wsdl/NFeRecepcaoEvento4`
const DISTRIBUICAO: ServicoDistribuicao = {
  sigla: 'NF-e', namespace: NS, wsdl: `${NS}/wsdl/NFeDistribuicaoDFe`, operacao: 'nfeDistDFeInteresse', dados: 'nfeDadosMsg', versao: '1.01',
  url: { producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx', teste: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx' },
}
const URL_EVENTO = { producao: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx', teste: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx' }

/** De um escritório, somados o envio e a pergunta: folga para quem aprova várias de uma vez, sem despejar tudo na SEFAZ. */
const MANIFESTACOES_POR_MINUTO = 60

const PEDIDOS_EVENTO = [comCertificado('POST', URL_EVENTO.producao), comCertificado('POST', URL_EVENTO.teste)]

export const Chave = z.string().regex(CHAVE_NFE)
export const Justificativa = z.string().trim().min(15).max(255)
const Registro = z.object({
  protocolo: z.string().nullable(), registrado_em: z.string().nullable(), repetido: z.boolean(),
  /** O digest do evento que a SEFAZ tem: diz qual envio é. Nulo quando ela não o mostra (573, ou a palavra de uma pessoa). */
  marca: z.string().nullable().default(null),
  /** A justificativa que está registrada lá. */
  justificativa: z.string().nullable().default(null),
  /** De que cartão é o envio que está lá; nulo, veio de fora. Ausente, não se sabe. */
  envio: z.object({ cartao_id: z.string().nullable() }).optional(),
  /** As conclusivas de outro tipo que a SEFAZ mostrou junto com esta. */
  outras: z.array(z.object({ tipo: z.string(), sequencia: z.number(), protocolo: z.string().nullable(), registrado_em: z.string().nullable() })).optional(),
})
export const RegistroManifestacao = Registro
const CONCLUSIVAS = new Set([EVENTOS_NFE.confirmada.tipo, EVENTOS_NFE.desconhecida.tipo, EVENTOS_NFE.nao_realizada.tipo])

async function registrarEvento(x: ContextoConector & { anotarEnvio: (marca: string) => Promise<void> }, chave: string, nome: NomeEventoNfe, justificativa: string | null): Promise<z.input<typeof Registro>> {
  // O evento nasce e é assinado dentro do cofre, com o CNPJ que está no cadastro do cliente.
  const assinado = await x.assinarEventoNfe({ nome, chave, justificativa })
  const marca = digestDe(lerXml(assinado, 'O evento assinado').evento as No)
  if (!marca) throw foraDoFormato('O evento assinado')
  if (nome !== 'ciencia') await x.anotarEnvio(marca)
  const lote = String(x.agora().getTime()).slice(-15)
  const corpo = await chamarSoap(x, { url: URL_EVENTO[x.ambiente], acao: `${WSDL_EVENTO}/nfeRecepcaoEventoNF`, sigla: 'NF-e', corpo: `<nfeDadosMsg xmlns="${WSDL_EVENTO}"><envEvento xmlns="${NS}" versao="1.00"><idLote>${lote}</idLote>${assinado}</envEvento></nfeDadosMsg>` })
  const ret = corpo.nfeResultMsg?.retEnvEvento as No | undefined
  if (!ret?.cStat) throw foraDoFormato('A resposta da manifestação')
  if (ret.cStat !== '128') throw recusaDaSefaz(ret.cStat, texto(ret.xMotivo), x)
  const inf = (ret.retEvento as No[] | undefined)?.[0]?.infEvento as No | undefined
  const cStat = texto(inf?.cStat)
  if (!inf || !cStat) throw foraDoFormato('A resposta da manifestação')
  // 135 e 136: registrado. 573: este mesmo evento já estava lá (o pedido anterior chegou, ou outro programa
  // mandou). A hora da resposta é a da recusa, e não a do registro: a data certa vem pela distribuição.
  if (cStat !== '135' && cStat !== '136' && cStat !== '573') throw recusaDaSefaz(cStat, texto(inf.xMotivo), x)
  return { protocolo: texto(inf.nProt), registrado_em: cStat === '573' ? null : (dataHora(inf.dhRegEvento)?.toISOString() ?? null), repetido: cStat === '573', ...(cStat === '573' ? {} : { marca, justificativa }) }
}

/**
 * Perguntado antes de toda conclusiva: a nota já tem uma, a nossa ou a que outro programa registrou? Vale
 * a última, então mandar às cegas passaria por cima do que o cliente já declarou.
 *
 * E o envio incerto, entrou? Quem responde é a SEFAZ que autorizou a nota. Não achar não prova que não
 * entrou (o evento é registrado no Ambiente Nacional e chega à UF depois), mas repetir é seguro: sai o
 * mesmo evento, com a mesma sequência, e o Ambiente Nacional devolve 573. O que não pode é passar por
 * cima do que alguém declarou por fora nesse meio tempo: aí para e uma pessoa decide.
 *
 * Só o destinatário manifesta, então toda conclusiva da nota conta, assinada pela matriz ou pela filial. E
 * nota cancelada não se manifesta, mesmo que o cancelamento ainda não tenha chegado pela captura.
 */
async function conclusivaRegistrada(x: ContextoConector & { primeira: boolean; marcas: string[] }, chave: string, nome: 'confirmada' | 'desconhecida' | 'nao_realizada'): Promise<z.input<typeof Registro> | null> {
  const { cStat, situacao, eventos } = await notaNaSefaz(x, chave)
  const conclusivas = eventos.filter((e) => CONCLUSIVAS.has(e.tipo))
  // Da mesma podem estar lá várias, com sequências diferentes: conta a que saiu daqui, e entre iguais a mais recente.
  const daqui = (e: { marca: string | null }) => Number(e.marca !== null && x.marcas.includes(e.marca))
  const nosso = conclusivas.filter((e) => e.tipo === EVENTOS_NFE[nome].tipo).sort((p, q) => daqui(q) - daqui(p) || (q.registrado_em?.getTime() ?? 0) - (p.registrado_em?.getTime() ?? 0))[0]
  const contrarias = conclusivas.filter((e) => e.tipo !== EVENTOS_NFE[nome].tipo)
  // A mesma já estava lá, mas outra veio depois: o que vale hoje é a outra, e não a que se está pedindo.
  const superada = x.primeira && nosso && contrarias.some((e) => !e.registrado_em || !nosso.registrado_em || e.registrado_em > nosso.registrado_em)
  if (nosso && !superada) return { protocolo: nosso.protocolo, registrado_em: nosso.registrado_em?.toISOString() ?? null, repetido: true, marca: nosso.marca, justificativa: nosso.justificativa, ...(contrarias.length ? { outras: contrarias.map((e) => ({ tipo: e.tipo, sequencia: e.sequencia, protocolo: e.protocolo, registrado_em: e.registrado_em?.toISOString() ?? null })) } : {}) }
  // Antes das contrárias: a recusa de uma manifestação uma pessoa pode mandar passar por cima; esta, não.
  if (situacao !== 'autorizada') throw notaFora(situacao, cStat, x.primeira ? '' : ' agora')
  if (contrarias.length) {
    // O código leva todas: se aparecer mais uma depois que a pessoa olhou, a recusa é outra.
    const codigo_externo = [...new Set(contrarias.map((e) => e.tipo))].sort().join(',')
    const quais = contrarias.map((e) => `${NOME_CONCLUSIVA[e.tipo]}${e.registrado_em ? ` (${diaEmBrasilia(e.registrado_em).split('-').reverse().join('/')})` : ''}`).join(' e ')
    throw new ErroConector('RECUSADO', `A SEFAZ já tem outra manifestação conclusiva para esta nota: ${quais}. ${x.primeira ? 'Nada foi enviado.' : 'Confira qual vale antes de repetir.'}`, { codigo_externo })
  }
  return null
}

const notaFora = (situacao: string, codigo_externo: string, agora = '') => new ErroConector('RECUSADO', `A nota está ${situacao} na SEFAZ, e não se manifesta. Nada foi enviado${agora}.`, { codigo_externo })
/** O que a SEFAZ responderia para a nota que a captura já trouxe cancelada ou denegada. */
const CSTAT_DA_SITUACAO: Record<string, string> = { cancelada: '101', denegada: '110' }


const DESCRICAO: Record<string, string> = Object.fromEntries(Object.values(EVENTOS_NFE).map((e) => [e.tipo, e.descricao]))

/** Grava a manifestação que saiu, sem esperar o evento voltar pela distribuição. */
async function gravarManifestacao(r: { chave: string; nome: NomeEventoNfe; dados: z.output<typeof Registro>; cliente_id: string | null; cartao_id?: string | null; envio?: { cartao_id: string | null } | null; justificativa?: string | null; por_cima_de?: string | null; pessoa_id?: string | null }, f: FacilidadesProcessamento) {
  if (!r.cliente_id) return
  const { tipo, descricao } = EVENTOS_NFE[r.nome]
  // Sem a data do órgão, fica sem data: a de agora venceria um registro contrário que é mais novo.
  const em = r.dados.registrado_em ? new Date(r.dados.registrado_em) : null
  await f.tx`
    insert into nota_evento (escritorio_id, cliente_id, chave, tipo, sequencia, descricao, registrado_em, protocolo)
    select escritorio_id, ${r.cliente_id}, ${r.chave}, ${tipo}, 1, ${descricao}, ${em}, ${r.dados.protocolo} from cliente where id = ${r.cliente_id}
    on conflict (escritorio_id, cliente_id, chave, tipo, sequencia) do update set registrado_em = excluded.registrado_em, protocolo = coalesce(excluded.protocolo, nota_evento.protocolo) where nota_evento.registrado_em is null and excluded.registrado_em is not null`
  // As contrárias que vieram na mesma resposta entram já: a captura pode levar horas, e a que vale pode ser uma delas.
  for (const o of r.dados.outras ?? [])
    await f.tx`
      insert into nota_evento (escritorio_id, cliente_id, chave, tipo, sequencia, descricao, registrado_em, protocolo)
      select escritorio_id, ${r.cliente_id}, ${r.chave}, ${o.tipo}, ${o.sequencia}, ${DESCRICAO[o.tipo] ?? null}, ${o.registrado_em ? new Date(o.registrado_em) : null}, ${o.protocolo} from cliente where id = ${r.cliente_id}
      on conflict (escritorio_id, cliente_id, chave, tipo, sequencia) do update set registrado_em = excluded.registrado_em, protocolo = coalesce(excluded.protocolo, nota_evento.protocolo) where nota_evento.registrado_em is null and excluded.registrado_em is not null`
  await recalcularManifestacao(f.tx, r.cliente_id, r.chave)
  const depois = (r.dados.outras ?? []).filter((o) => !em || !o.registrado_em || new Date(o.registrado_em) > em)
  // Quem mandou passar por cima já sabia das outras: o aviso dele é o de baixo.
  if (depois.length && !r.por_cima_de) await avisarContrario({ chave: r.chave, cliente_id: r.cliente_id, tipo, outras: depois.map((o) => ({ tipo: o.tipo, em: o.registrado_em ? new Date(o.registrado_em) : null })), cartao_id: r.envio?.cartao_id ?? r.cartao_id ?? null, pessoa_id: r.pessoa_id ?? null, deFora: r.envio?.cartao_id === null }, f)
  // A SEFAZ já tinha esta manifestação, de antes: a ordem de passar por cima não registrou nada, e a
  // contrária que a pessoa viu pode ser a mais nova. Quem mandou precisa saber que não teve efeito.
  if (!r.dados.repetido) return
  if (!r.por_cima_de) return avisarDeOutro({ chave: r.chave, tipo, cliente_id: r.cliente_id, envio: r.envio ?? null, registrada: r.dados.justificativa, pedido: { cartao_id: r.cartao_id ?? null, justificativa: r.justificativa ?? null }, pessoa_id: r.pessoa_id ?? null }, f)
  const [n] = await f.tx`select n.numero, c.nome from cliente c left join nota n on n.escritorio_id = c.escritorio_id and n.cliente_id = c.id and n.chave = ${r.chave} where c.id = ${r.cliente_id}`
  await avisar(f.tx, {
    chave: `manifestacao-sem-efeito:${r.chave}:${tipo}`, prioridade: 'urgente', categoria: 'notas', cliente_id: r.cliente_id, setor_id: null, para: await quemCuida(f.tx, { setor: 'notas', cartao_id: r.cartao_id, pessoa_id: r.pessoa_id }),
    titulo: `A ordem de repetir não teve efeito: ${(n?.nome as string | undefined) ?? 'cliente'}`,
    corpo: `NF-e ${(n?.numero as string | null) ?? r.chave}: a SEFAZ já tinha a ${NOME_CONCLUSIVA[tipo]}, e não registrou outra. Continua lá também: ${r.por_cima_de.split(',').map((t) => NOME_CONCLUSIVA[t] ?? t).join(' e ')}. Vale a que foi registrada por último: confira as datas no portal e, se não for a certa, procure a SEFAZ do estado.`,
  })
}

/** O resumo só vira XML inteiro depois da ciência. Ela sai sozinha quando o termo do certificado autorizou, e só então. */
async function pedirCiencia(item: ItemGuardado, nota_id: string | null | undefined, f: FacilidadesProcessamento) {
  if (!item.cliente_id || !nota_id) return
  const desde = new Date(f.agora().getTime() - PRAZO_CIENCIA_DIAS * 86_400_000)
  const [n] = await f.tx`
    select n.chave from nota n where n.id = ${nota_id} and n.completude = 'resumo' and n.papel = 'destinatario' and n.situacao = 'autorizada' and n.manifestacao = 'nenhuma' and coalesce(n.autorizada_em, n.emitida_em) > ${desde}
      and exists (select 1 from credencial c where c.cliente_id = n.cliente_id and c.tipo = 'a1_cliente' and c.situacao = 'ativa' and 'manifestacao_ciencia' = any(c.servicos_autorizados))`
  if (n) await f.pedir({ capacidade: 'nfe.ciencia', entrada: { chave: n.chave as string } })
}

const documentoDoEscritorio = (x: ContextoConector) => {
  if (!x.titular?.documento) throw new ErroConector('CREDENCIAL', 'O certificado do escritório está sem o CNPJ do titular.')
  return x.titular.documento
}

export const conectorNFe = (o: { depositar?: DepositarOriginal } = {}): DefinicaoConector =>
  definirConector({
    id: 'nfe_distribuicao', nome: 'NF-e (Ambiente Nacional)', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1.0.0', versao_api_externa: 'NT 2014.002 (distDFeInt 1.01)', setor: 'notas',
    hosts: ['www1.nfe.fazenda.gov.br', 'www.nfe.fazenda.gov.br', ...HOSTS_CONSULTA.producao], hosts_teste: ['hom1.nfe.fazenda.gov.br', ...HOSTS_CONSULTA.teste],
    credenciais_aceitas: ['a1_cliente', 'ecnpj_escritorio'], modo_teste: 'producao_restrita', risco_mudanca: 'medio', a_confirmar: null,
    ronda: (f) => avisarPrazos(f.tx, f.agora()),
    capacidades: {
      'nfe.distribuir': captura({
        nome: 'nfe.distribuir', nivel: 'A', descricao: 'NF-e de interesse do cliente, pelo certificado dele', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', cursor_inicial: { ult_nsu: '0' }, frequencia_segundos: 3 * 3600, fila_unica: true, guarda_dias: GUARDA_DIAS, pedidos: pedidosDaDistribuicao(DISTRIBUICAO),
        buscar: (cursor, x) => distribuir(DISTRIBUICAO, x.cliente!.documento, cursor, x),
        preencher: { maximo_por_hora: LACUNAS_POR_HORA, buscar: (nsu, x) => buscarNsu(DISTRIBUICAO, x.cliente!.documento, nsu, x) },
        processar: async (item, f) => {
          const r = await processarDocumento(item, f, { origem: 'nfe_distribuicao', depositar: o.depositar })
          if (item.tipo === 'resNFe' && r.situacao === 'novo') await pedirCiencia(item, r.ref, f)
          return r
        },
        aoConcluirLote: (r, f) => anunciarLote('nfe', r, f),
      }),
      'nfe.distribuir_autxml': captura({
        nome: 'nfe.distribuir_autxml', nivel: 'A', descricao: 'NF-e em que o escritório está autorizado a baixar o XML (autXML)', servico: 'captura', credencial: ['ecnpj_escritorio'], por: 'conexao', cursor_inicial: { ult_nsu: '0' }, frequencia_segundos: 3 * 3600, fila_unica: true, guarda_dias: GUARDA_DIAS, pedidos: pedidosDaDistribuicao(DISTRIBUICAO),
        buscar: (cursor, x) => distribuir(DISTRIBUICAO, documentoDoEscritorio(x), cursor, x),
        preencher: { maximo_por_hora: LACUNAS_POR_HORA, buscar: (nsu, x) => buscarNsu(DISTRIBUICAO, documentoDoEscritorio(x), nsu, x) },
        processar: (item, f) => processarDocumento(item, f, { origem: 'nfe_autxml', depositar: o.depositar }),
        aoConcluirLote: (r, f) => anunciarLote('nfe', r, f),
      }),
      'nfe.ciencia': envio({
        nome: 'nfe.ciencia', nivel: 'A', descricao: 'Ciência da operação, que libera o XML inteiro', servico: 'manifestacao_ciencia', credencial: ['a1_cliente'], pedidos: PEDIDOS_EVENTO, assina: { evento_nfe: ['ciencia'] },
        entrada: z.object({ chave: Chave }).strict(), saida: Registro, chave: (e) => `${e.chave}:ciencia`,
        executar: (e, x) => registrarEvento(x, e.chave, 'ciencia', null),
        // Repetir é seguro: a SEFAZ recusa o mesmo evento com 573, que conta como registrado.
        repetivel: true,
        consultar: () => Promise.resolve(null),
        aoConcluir: (r, f) => gravarManifestacao({ chave: r.entrada.chave, nome: 'ciencia', dados: r.dados, cliente_id: r.cliente_id }, f),
      }),
      'nfe.manifestar': envio({
        nome: 'nfe.manifestar', nivel: 'A', descricao: 'Manifestação conclusiva do destinatário', servico: 'manifestacao_conclusiva', irreversivel: true, cartao: { ferramenta: 'notas.manifestar' }, credencial: ['a1_cliente'], pedidos: [...PEDIDOS_EVENTO, ...PEDIDOS_CONSULTA], assina: { evento_nfe: ['confirmada', 'desconhecida', 'nao_realizada'] },
        ritmo: [{ escopo: 'escritorio', maximo: MANIFESTACOES_POR_MINUTO, janela_segundos: 60 }],
        entrada: z.object({ nota_id: z.string().min(1).max(80).optional(), chave: Chave, evento: z.enum(['confirmada', 'desconhecida', 'nao_realizada']), justificativa: Justificativa.nullable() }).strict(), saida: Registro, chave: (e) => `${e.chave}:${e.evento}`,
        executar: (e, x) => {
          if (e.evento === 'nao_realizada' && !e.justificativa) throw new ErroConector('ENTRADA_INVALIDA', 'Operação não realizada pede uma justificativa.')
          return registrarEvento(x, e.chave, e.evento, e.justificativa)
        },
        referencia: (e) => `NF-e ${daChave(e.chave).numero}, série ${daChave(e.chave).serie}, chave ${e.chave}`,
        excludentes: (e) => ['confirmada', 'desconhecida', 'nao_realizada'].map((x) => `${e.chave}:${x}`),
        consultar: (_chave, e, x) => conclusivaRegistrada(x, e.chave, e.evento),
        marca: (r) => r.marca ?? null,
        // O que a captura já trouxe vale tanto quanto a resposta da SEFAZ do estado, que recebe o evento depois.
        impedimento: async (tx, r) => {
          const [nota] = r.cliente_id ? await tx`select situacao, conclusiva_ate, emitida_em from nota where cliente_id = ${r.cliente_id} and chave = ${r.entrada.chave}` : []
          if (nota && nota.situacao !== 'autorizada') return notaFora(nota.situacao as string, CSTAT_DA_SITUACAO[nota.situacao as string] ?? '101')
          const contrarias = r.cliente_id ? await conclusivasContrarias(tx, r.cliente_id, r.entrada.chave, EVENTOS_NFE[r.entrada.evento].tipo) : []
          if (!contrarias.length) return nota && r.agora > limiteDe(nota) ? new ErroConector('PRAZO_ENCERRADO', PRAZO_PASSOU) : null
          return new ErroConector('RECUSADO', `Esta nota já tem outra manifestação conclusiva registrada: ${contrarias.map((t) => NOME_CONCLUSIVA[t]).join(' e ')}. Nada foi enviado.`, { codigo_externo: contrarias.join(',') })
        },
        recusaVencivel: (codigo) => codigo.split(',').every((t) => CONCLUSIVAS.has(t)),
        // O protocolo de autorização da nota tem os mesmos 15 números, e é o que aparece primeiro no portal.
        recusarProtocolo: async (tx, r) => {
          const [n] = await tx`select 1 from nota where cliente_id = ${r.cliente_id} and chave = ${r.entrada.chave} and protocolo = ${r.protocolo}`
          return n ? 'Este é o protocolo de autorização da nota, e não o da manifestação. No portal, abra os eventos da nota e copie o protocolo do evento.' : null
        },
        conferidoPorPessoa: ({ protocolo }) => ({ protocolo, registrado_em: null, repetido: true }),
        aoConcluir: (r, f) => gravarManifestacao({ chave: r.entrada.chave, nome: r.entrada.evento, dados: r.dados, cliente_id: r.cliente_id, cartao_id: r.cartao_id, envio: r.envio, justificativa: r.entrada.justificativa, por_cima_de: r.por_cima_de, pessoa_id: r.pessoa_id }, f),
      }),
    },
  })
