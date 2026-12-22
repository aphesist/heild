import { z } from 'zod'
import { captura, definirConector, envio, ErroConector, type ContextoConector, type DefinicaoConector, type FacilidadesProcessamento, type ItemGuardado } from '@heild/conectores'
import { aplicarEvento, anunciarLote, processarDocumento, type DepositarOriginal } from '../gravar.ts'
import { dataHora, escapar, foraDoFormato, texto, type No } from '../xml.ts'
import { chamarSoap, distribuir, recusaDaSefaz, type ServicoDistribuicao } from './dfe.ts'

const NS = 'http://www.portalfiscal.inf.br/nfe'
const WSDL_EVENTO = `${NS}/wsdl/NFeRecepcaoEvento4`
const DISTRIBUICAO: ServicoDistribuicao = {
  sigla: 'NF-e', namespace: NS, wsdl: `${NS}/wsdl/NFeDistribuicaoDFe`, operacao: 'nfeDistDFeInteresse', dados: 'nfeDadosMsg', versao: '1.01',
  url: { producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx', teste: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx' },
}
const URL_EVENTO = { producao: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx', teste: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx' }

export const TIPO_MANIFESTACAO = {
  ciencia: { tipo: '210210', descricao: 'Ciencia da Operacao' },
  confirmada: { tipo: '210200', descricao: 'Confirmacao da Operacao' },
  desconhecida: { tipo: '210220', descricao: 'Desconhecimento da Operacao' },
  nao_realizada: { tipo: '210240', descricao: 'Operacao nao Realizada' },
} as const
type NomeManifestacao = keyof typeof TIPO_MANIFESTACAO

/** Prazos do Ajuste SINIEF 07/05, contados da autorização: ciência em 10 dias, conclusiva em 180. */
export const PRAZO_CIENCIA_DIAS = 10
export const PRAZO_CONCLUSIVA_DIAS = 180

export const Chave = z.string().regex(/^[0-9]{6}[0-9A-Z]{12}[0-9]{26}$/)
export const Justificativa = z.string().trim().min(15).max(255)
const Registro = z.object({ protocolo: z.string().nullable(), registrado_em: z.string().nullable(), repetido: z.boolean() })
export const RegistroManifestacao = Registro

/** Hora local de Brasília com o fuso escrito, como o leiaute pede. */
const horaDeBrasilia = (d: Date) => `${new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 19)}-03:00`

async function registrarEvento(x: ContextoConector, chave: string, nome: NomeManifestacao, justificativa: string | null): Promise<z.input<typeof Registro>> {
  const { tipo, descricao } = TIPO_MANIFESTACAO[nome]
  const documento = x.cliente!.documento
  const id = `ID${tipo}${chave}01`
  const evento = `<evento xmlns="${NS}" versao="1.00"><infEvento Id="${id}"><cOrgao>91</cOrgao><tpAmb>${x.ambiente === 'producao' ? 1 : 2}</tpAmb>${documento.length === 11 ? `<CPF>${documento}</CPF>` : `<CNPJ>${documento}</CNPJ>`}<chNFe>${chave}</chNFe><dhEvento>${horaDeBrasilia(x.agora())}</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${descricao}</descEvento>${justificativa ? `<xJust>${escapar(justificativa)}</xJust>` : ''}</detEvento></infEvento></evento>`
  const assinado = (await x.assinarXml({ xml: evento, id })).replace(/^<\?xml[^>]*\?>/, '')
  const lote = String(x.agora().getTime()).slice(-15)
  const corpo = await chamarSoap(x, { url: URL_EVENTO[x.ambiente], acao: `${WSDL_EVENTO}/nfeRecepcaoEventoNF`, sigla: 'NF-e', corpo: `<nfeDadosMsg xmlns="${WSDL_EVENTO}"><envEvento xmlns="${NS}" versao="1.00"><idLote>${lote}</idLote>${assinado}</envEvento></nfeDadosMsg>` })
  const ret = corpo.nfeResultMsg?.retEnvEvento as No | undefined
  if (!ret?.cStat) throw foraDoFormato('A resposta da manifestação')
  if (ret.cStat !== '128') throw recusaDaSefaz(ret.cStat, texto(ret.xMotivo), x)
  const inf = (ret.retEvento as No[] | undefined)?.[0]?.infEvento as No | undefined
  const cStat = texto(inf?.cStat)
  if (!inf || !cStat) throw foraDoFormato('A resposta da manifestação')
  // 135 e 136: registrado. 573: este mesmo evento já estava lá (o pedido anterior chegou).
  if (cStat !== '135' && cStat !== '136' && cStat !== '573') throw recusaDaSefaz(cStat, texto(inf.xMotivo), x)
  return { protocolo: texto(inf.nProt), registrado_em: dataHora(inf.dhRegEvento)?.toISOString() ?? null, repetido: cStat === '573' }
}

/** Grava a manifestação que saiu, sem esperar o evento voltar pela distribuição. */
async function gravarManifestacao(r: { chave: string; nome: NomeManifestacao; dados: z.output<typeof Registro>; cliente_id: string | null }, f: FacilidadesProcessamento) {
  if (!r.cliente_id) return
  const { tipo, descricao } = TIPO_MANIFESTACAO[r.nome]
  const em = r.dados.registrado_em ? new Date(r.dados.registrado_em) : f.agora()
  await f.tx`
    insert into nota_evento (escritorio_id, cliente_id, chave, tipo, sequencia, descricao, registrado_em, protocolo)
    select escritorio_id, ${r.cliente_id}, ${r.chave}, ${tipo}, 1, ${descricao}, ${em}, ${r.dados.protocolo} from cliente where id = ${r.cliente_id}
    on conflict (escritorio_id, cliente_id, chave, tipo, sequencia) do nothing`
  await aplicarEvento(f.tx, r.cliente_id, r.chave, 'nfe', tipo, em)
}

/** O resumo só vira XML inteiro depois da ciência. Ela sai sozinha quando o termo do certificado autorizou, e só então. */
async function pedirCiencia(item: ItemGuardado, nota_id: string | null | undefined, f: FacilidadesProcessamento) {
  if (!item.cliente_id || !nota_id) return
  const desde = new Date(f.agora().getTime() - PRAZO_CIENCIA_DIAS * 86_400_000)
  const [n] = await f.tx`
    select n.chave from nota n where n.id = ${nota_id} and n.completude = 'resumo' and n.papel = 'destinatario' and n.situacao = 'autorizada' and n.manifestacao = 'nenhuma' and n.emitida_em > ${desde}
      and exists (select 1 from credencial c where c.cliente_id = n.cliente_id and c.tipo = 'a1_cliente' and c.situacao = 'ativa' and 'manifestacao_ciencia' = any(c.servicos_autorizados))`
  if (n) await f.pedir({ capacidade: 'nfe.ciencia', entrada: { chave: n.chave as string } })
}

export const conectorNFe = (o: { depositar?: DepositarOriginal } = {}): DefinicaoConector =>
  definirConector({
    id: 'nfe_distribuicao', nome: 'NF-e (Ambiente Nacional)', familia: 'governo_federal', perfil: 'nacional', versao_adaptador: '1.0.0', versao_api_externa: 'NT 2014.002 (distDFeInt 1.01)', setor: 'notas',
    hosts: ['www1.nfe.fazenda.gov.br', 'www.nfe.fazenda.gov.br'], hosts_teste: ['hom1.nfe.fazenda.gov.br'],
    credenciais_aceitas: ['a1_cliente', 'ecnpj_escritorio'], modo_teste: 'producao_restrita', risco_mudanca: 'medio',
    capacidades: {
      'nfe.distribuir': captura({
        nome: 'nfe.distribuir', nivel: 'A', descricao: 'NF-e de interesse do cliente, pelo certificado dele', servico: 'captura', credencial: ['a1_cliente'], por: 'cliente', cursor_inicial: { ult_nsu: '0' }, frequencia_segundos: 3 * 3600,
        buscar: (cursor, x) => distribuir(DISTRIBUICAO, x.cliente!.documento, cursor, x),
        processar: async (item, f) => {
          const r = await processarDocumento(item, f, { origem: 'nfe_distribuicao', depositar: o.depositar })
          if (item.tipo === 'resNFe' && r.situacao === 'novo') await pedirCiencia(item, r.ref, f)
          return r
        },
        aoConcluirLote: (r, f) => anunciarLote('nfe', r, f),
      }),
      'nfe.distribuir_autxml': captura({
        nome: 'nfe.distribuir_autxml', nivel: 'A', descricao: 'NF-e em que o escritório está autorizado a baixar o XML (autXML)', servico: 'captura', credencial: ['ecnpj_escritorio'], por: 'conexao', cursor_inicial: { ult_nsu: '0' }, frequencia_segundos: 3 * 3600,
        buscar: (cursor, x) => {
          if (!x.titular?.documento) throw new ErroConector('CREDENCIAL', 'O certificado do escritório está sem o CNPJ do titular.')
          return distribuir(DISTRIBUICAO, x.titular.documento, cursor, x)
        },
        processar: (item, f) => processarDocumento(item, f, { origem: 'nfe_autxml', depositar: o.depositar }),
        aoConcluirLote: (r, f) => anunciarLote('nfe', r, f),
      }),
      'nfe.ciencia': envio({
        nome: 'nfe.ciencia', nivel: 'A', descricao: 'Ciência da operação, que libera o XML inteiro', servico: 'manifestacao_ciencia', credencial: ['a1_cliente'],
        entrada: z.object({ chave: Chave }).strict(), saida: Registro, chave: (e) => `${e.chave}:ciencia`,
        executar: (e, x) => registrarEvento(x, e.chave, 'ciencia', null),
        // Repetir é seguro: a SEFAZ recusa o mesmo evento com 573, que conta como registrado.
        consultar: () => Promise.resolve(null),
        aoConcluir: (r, f) => gravarManifestacao({ chave: r.entrada.chave, nome: 'ciencia', dados: r.dados, cliente_id: r.cliente_id }, f),
      }),
      'nfe.manifestar': envio({
        nome: 'nfe.manifestar', nivel: 'A', descricao: 'Manifestação conclusiva do destinatário', servico: 'manifestacao_conclusiva', irreversivel: true, credencial: ['a1_cliente'],
        entrada: z.object({ nota_id: z.string().min(1).max(80).optional(), chave: Chave, evento: z.enum(['confirmada', 'desconhecida', 'nao_realizada']), justificativa: Justificativa.nullable() }).strict(), saida: Registro, chave: (e) => `${e.chave}:${e.evento}`,
        executar: (e, x) => {
          if (e.evento === 'nao_realizada' && !e.justificativa) throw new ErroConector('ENTRADA_INVALIDA', 'Operação não realizada pede uma justificativa.')
          return registrarEvento(x, e.chave, e.evento, e.evento === 'nao_realizada' ? e.justificativa : null)
        },
        consultar: () => Promise.resolve(null),
        aoConcluir: (r, f) => gravarManifestacao({ chave: r.entrada.chave, nome: r.entrada.evento, dados: r.dados, cliente_id: r.cliente_id }, f),
      }),
    },
  })
