import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { Dominio, EntradaPulso, hashDaConfiguracao, type Configuracao } from '../../src/contrato.ts'
import { acharCnpjs, cnpjValido, formatarCnpj, normalizarCnpj } from '../../src/nucleo/cnpj.ts'
import { daUrl, doTexto, doTitulo } from '../../src/nucleo/deteccao.ts'
import { classificar, competenciaDoNome, copiaConfere, nomeBase, podeRepetir, portalDoDownload } from '../../src/nucleo/downloads.ts'
import { downloadsLigados, estadoDe, type Fatos } from '../../src/nucleo/estado.ts'
import { desfecho, enfileirar, esperaDoRecuo, FILA_MAXIMO, podar, type ItemFila } from '../../src/nucleo/fila.ts'
import { cnpjsDoArquivo } from '../../src/nucleo/leitor.ts'
import { emPausa, NA_API, novaPausa, pausaDoServidor } from '../../src/nucleo/pausa.ts'
import { casaDominio, dominiosForaDoManifesto, portaisDoServidor, portalDaUrl, PORTAIS_PADRAO } from '../../src/nucleo/portais.ts'
import { devePulsar, type Condicoes } from '../../src/nucleo/pulso.ts'

const CNPJ = '11222333000181'
const agora = Date.parse('2026-12-22T15:00:30Z')

describe('CNPJ', () => {
  it('valida o numérico e o alfanumérico', () => {
    expect(cnpjValido(CNPJ)).toBe(true)
    expect(cnpjValido('12ABC34501DE35')).toBe(true)
    expect(cnpjValido('11222333000182')).toBe(false)
    expect(cnpjValido('00000000000000')).toBe(false)
  })
  it('acha com e sem máscara, sem repetir e sem pegar pedaço de número maior', () => {
    expect(acharCnpjs(`a 11.222.333/0001-81 b ${CNPJ} c 45723174000110`)).toEqual([CNPJ, '45723174000110'])
    expect(acharCnpjs(`9${CNPJ}`)).toEqual([])
  })
})

/** Os casos de `servidor/test/cnpj.test.ts` do domínio (d2f621c), para as funções que a extensão usa. */
describe('CNPJ: a mesma regra do domínio', () => {
  const ALFA = '12ABC34501DE35'
  it('normaliza sem tirar as letras', () => {
    for (const t of ['12.ABC.345/01DE-35', ' 12.abc.345/01de-35 ']) expect(normalizarCnpj(t)).toBe(ALFA)
    expect(normalizarCnpj('11.222.333/0001-81')).toBe(CNPJ)
    for (const ruim of ['', null, undefined, '1122233300018', '112223330001811', '12ABC34501DE3X', '12ABC34501DEAB', '11.222.333/0001_81', '12ÃBC34501DE35'])
      expect(normalizarCnpj(ruim)).toBeNull()
  })
  it('valida os dois formatos', () => {
    for (const bom of [ALFA, '12.ABC.345/01DE-35', '12.abc.345/01de-35', '11.222.333/0001-81', '00.000.000/0001-91']) expect(cnpjValido(bom), bom).toBe(true)
    for (const ruim of ['12ABC34501DE36', '12ABD34501DE35', '11.222.333/0001-82', '00000000000000', '11111111111111', 'AAAAAAAAAAAA00', '', null])
      expect(cnpjValido(ruim), String(ruim)).toBe(false)
  })
  it('formata, e devolve como veio o que não é CNPJ', () => {
    expect(formatarCnpj(ALFA)).toBe('12.ABC.345/01DE-35')
    expect(formatarCnpj(' 123 ')).toBe('123')
    expect(formatarCnpj(null)).toBe('')
  })
  it('acha num texto corrido, sem confundir palavra com CNPJ', () => {
    const texto = 'Tomador: Padaria Pão Quente Ltda, CNPJ 11.222.333/0001-81. Prestador 12.abc.345/01de-35 (filial). Protocolo 11222333000182; RESPONSABILIDADE; de novo 11222333000181.'
    expect(acharCnpjs(texto)).toEqual([CNPJ, ALFA])
    expect(acharCnpjs('https://portal.exemplo.gov.br/empresa/12ABC34501DE35/guias?ie=123456789')).toEqual([ALFA])
    expect(acharCnpjs('sem nada aqui')).toEqual([])
    expect(acharCnpjs(null)).toEqual([])
  })
})

describe('lista de portais', () => {
  it('casa host exato e subdomínio, sem sufixo enganoso', () => {
    expect(casaDominio('dte.fazenda.sp.gov.br', '*.fazenda.sp.gov.br')).toBe(true)
    expect(casaDominio('fazenda.sp.gov.br', '*.fazenda.sp.gov.br')).toBe(true)
    expect(casaDominio('falsofazenda.sp.gov.br', '*.fazenda.sp.gov.br')).toBe(false)
    expect(casaDominio('cav.receita.fazenda.gov.br.exemplo.com', 'cav.receita.fazenda.gov.br')).toBe(false)
  })
  it('só https e só portal ligado', () => {
    expect(portalDaUrl('https://cav.receita.fazenda.gov.br/x', PORTAIS_PADRAO)?.id).toBe('ecac')
    expect(portalDaUrl('http://cav.receita.fazenda.gov.br/x', PORTAIS_PADRAO)).toBeNull()
    expect(portalDaUrl('https://www.gov.br/', PORTAIS_PADRAO)).toBeNull()
    expect(portalDaUrl('https://cav.receita.fazenda.gov.br/', PORTAIS_PADRAO.map((p) => ({ ...p, ligado: false })))).toBeNull()
  })
  it('o contrato recusa domínio solto', () => {
    for (const d of ['*', '*.br', '*.com', '*.com.br', '*.gov.br', 'gov.br', '*.sp.gov.br', 'https://x.gov.br', 'x.gov.br/caminho', 'outros'])
      expect(Dominio.safeParse(d).success, d).toBe(false)
    for (const p of PORTAIS_PADRAO) for (const d of p.dominios) expect(Dominio.safeParse(d).success).toBe(true)
  })
  it('lê o domínio em texto livre do servidor e só fica com o que é domínio', () => {
    const [p, ...resto] = portaisDoServidor([
      { id: 'px-1', portal: 'eSocial e FGTS Digital', dominio: 'login.esocial.gov.br, fgtsdigital.sistema.gov.br e *.gov.br' },
      { id: 'px-2', portal: 'Sem domínio', dominio: 'lista municipal' },
    ])
    expect(resto).toEqual([])
    expect(p!.dominios).toEqual(['login.esocial.gov.br', 'fgtsdigital.sistema.gov.br', 'www.esocial.gov.br'])
    expect(p!.identificacao.rotulos).toEqual(['empregador'])
  })
  it('só há o que pedir ao navegador para domínio da lista fora do manifesto', () => {
    const manifesto = PORTAIS_PADRAO.flatMap((p) => p.dominios)
    const lista = portaisDoServidor([{ id: 'px-1', portal: 'X', dominio: 'portal.fazenda.sp.gov.br www.nfse.gov.br iss.exemplo.com.br *.onvio.com.br *.com.br' }])
    expect(dominiosForaDoManifesto(lista, manifesto)).toEqual([{ dominio: 'iss.exemplo.com.br', portal: 'X' }])
    expect(dominiosForaDoManifesto([], manifesto)).toEqual([])
  })
})

describe('identificação do cliente', () => {
  it('URL: CNPJ ou IE', () => {
    expect(daUrl(`https://x.gov.br/a?cnpj=${CNPJ}`)).toEqual({ metodo_deteccao: 'url', cnpj_detectado: CNPJ })
    expect(daUrl('https://x.gov.br/a?ie=110.042.490.114')).toEqual({ metodo_deteccao: 'url', inscricao_detectada: '110042490114' })
    expect(daUrl('https://x.gov.br/a?protocolo=110042490114')).toBeNull()
  })
  it('título', () => expect(doTitulo('DAS · 11.222.333/0001-81')?.cnpj_detectado).toBe(CNPJ))
  it('texto da página: só depois do rótulo, e nunca se houver dois clientes', () => {
    expect(doTexto('Você é procurador de 11.222.333/0001-81', ['procurador de'])).toBe(CNPJ)
    expect(doTexto(`Fornecedor ${CNPJ}`, ['procurador de'])).toBeNull()
    expect(doTexto(`CNPJ ${CNPJ} ... CNPJ 45723174000110`, ['CNPJ'])).toBeNull()
  })
  it('o contrato do pulso não aceita campo a mais', () => {
    const base = { versao_extensao: '1.0.0', portal: 'px-1', metodo_deteccao: 'nenhum', em: new Date(agora).toISOString() }
    expect(EntradaPulso.safeParse(base).success).toBe(true)
    expect(EntradaPulso.safeParse({ ...base, url: 'https://x' }).success).toBe(false)
  })
})

describe('pulso', () => {
  const c: Condicoes = { capturando: true, abaAtiva: true, janelaEmFoco: true, ultimaEntrada: agora - 59_000, ultimoMinutoEnviado: null, agora }
  it('exige captura, aba ativa, foco, entrada no último minuto e um por minuto', () => {
    expect(devePulsar(c)).toBe(true)
    for (const m of [{ capturando: false }, { abaAtiva: false }, { janelaEmFoco: false }, { ultimaEntrada: null }, { ultimaEntrada: agora - 61_000 }, { ultimoMinutoEnviado: '2026-12-22T15:00' }])
      expect(devePulsar({ ...c, ...m })).toBe(false)
  })
})

describe('pausa', () => {
  it('30 min, fim do dia e até religar', () => {
    const d = new Date(agora)
    expect(emPausa(novaPausa('30_min', d), agora + 29 * 60_000)).toBe(true)
    expect(emPausa(novaPausa('30_min', d), agora + 31 * 60_000)).toBe(false)
    const fim = new Date(novaPausa('fim_do_dia', d).ate!)
    expect([fim.getHours(), fim.getMinutes()]).toEqual([0, 0])
    expect(emPausa(novaPausa('ate_religar', d), agora + 1e10)).toBe(true)
  })
  it('na API, "até religar" é religar e voltar é retomar', () => {
    expect([NA_API.ate_religar, NA_API.religar]).toEqual(['religar', 'retomar'])
  })
  it('segue a pausa feita na plataforma', () => {
    expect(pausaDoServidor(null, agora)).toBeNull()
    expect(pausaDoServidor('2026-12-22T14:00:00Z', agora)).toBeNull()
    expect(pausaDoServidor('2026-12-22T16:00:00Z', agora)).toEqual({ modo: '30_min', ate: '2026-12-22T16:00:00.000Z' })
    expect(pausaDoServidor('9999-01-01T00:00:00.000Z', agora)).toEqual({ modo: 'ate_religar', ate: null })
  })
})

describe('fila', () => {
  const item = (chave: string, criado_em = agora): ItemFila => ({ ferramenta: 'extensao.pulso', entrada: {}, chave, criado_em })
  it('não repete chave, expira em 24 h e tem teto', () => {
    expect(enfileirar([item('a')], item('a'), agora)).toHaveLength(1)
    expect(podar([item('velho', agora - 25 * 3_600_000), item('novo')], agora).map((i) => i.chave)).toEqual(['novo'])
    const cheia = podar(Array.from({ length: FILA_MAXIMO + 10 }, (_, i) => item(String(i))), agora)
    expect(cheia).toHaveLength(FILA_MAXIMO)
    expect(cheia[0]!.chave).toBe('10')
  })
  it('só descarta o que não vai mudar', () => {
    expect(desfecho(200)).toBe('enviado')
    for (const s of [null, 401, 429, 500, 503]) expect(desfecho(s)).toBe('tentar_depois')
    for (const s of [400, 403, 409, 422]) expect(desfecho(s)).toBe('descartar')
  })
})

describe('recuo', () => {
  it('espera cada vez mais, até 15 min', () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => esperaDoRecuo(n) / 60_000)).toEqual([1, 2, 4, 8, 15, 15])
  })
})

describe('estado', () => {
  const vinculo = { dispositivo_id: 'd' }
  const configuracao: Configuracao = { versao: 1, hash: '', ligada: true, portais: PORTAIS_PADRAO, captura_downloads: { ligada: true, termo_versao: 'd1', ciencia_aceita_em: '2026-12-01T00:00:00Z' } }
  const f: Fatos = { vinculo, revogada: false, desatualizada: false, vinculandoDesde: null, semConexao: false, pausa: null, configuracao, agora }
  it('precedência', () => {
    expect(estadoDe({ ...f, vinculo: null })).toBe('desvinculada')
    expect(estadoDe({ ...f, vinculo: null, vinculandoDesde: agora - 1000 })).toBe('aguardando_ciencia')
    expect(estadoDe({ ...f, configuracao: { ...configuracao, ligada: false } })).toBe('desligada')
    expect(estadoDe({ ...f, revogada: true })).toBe('revogada')
    expect(estadoDe({ ...f, pausa: novaPausa('ate_religar', new Date(agora)), semConexao: true })).toBe('pausada')
    expect(estadoDe({ ...f, semConexao: true })).toBe('sem_conexao')
    expect(estadoDe(f)).toBe('capturando')
  })
  it('downloads: desligados por padrão, sem ciência própria ou em pausa', () => {
    expect(downloadsLigados(f)).toBe(true)
    expect(downloadsLigados({ ...f, configuracao: null })).toBe(false)
    expect(downloadsLigados({ ...f, configuracao: { ...configuracao, captura_downloads: { ligada: true, termo_versao: 'd1', ciencia_aceita_em: null } } })).toBe(false)
    expect(downloadsLigados({ ...f, pausa: novaPausa('30_min', new Date(agora)) })).toBe(false)
  })
  it('o hash é o do servidor: o corpo na ordem em que veio, sem versão e hash', async () => {
    const corpo = { ligada: true, pulso_segundos: 60, portais: [{ id: 'px-1', portal: 'e-CAC' }] }
    const esperado = createHash('sha256').update(JSON.stringify(corpo)).digest('hex').slice(0, 16)
    expect(await hashDaConfiguracao({ ...corpo, versao: 3, hash: 'x' })).toBe(esperado)
  })
})

describe('downloads', () => {
  it('só de portal da lista, inclusive blob criado no portal', () => {
    expect(portalDoDownload({ url: 'https://cav.receita.fazenda.gov.br/g.pdf' }, PORTAIS_PADRAO)?.id).toBe('ecac')
    expect(portalDoDownload({ url: 'blob:https://cav.receita.fazenda.gov.br/uuid' }, PORTAIS_PADRAO)?.id).toBe('ecac')
    expect(portalDoDownload({ url: 'data:application/pdf;base64,AA==', referrer: 'https://www.nfse.gov.br/x' }, PORTAIS_PADRAO)?.id).toBe('nfse')
    // Saiu do portal para outro site: o arquivo não é do portal.
    expect(portalDoDownload({ url: 'https://exemplo.com/a.pdf', referrer: 'https://www.nfse.gov.br/' }, PORTAIS_PADRAO)).toBeNull()
  })
  it('só repete https da lista', () => {
    expect(podeRepetir('https://www.nfse.gov.br/a.pdf', PORTAIS_PADRAO)).toBe(true)
    expect(podeRepetir('blob:https://www.nfse.gov.br/1', PORTAIS_PADRAO)).toBe(false)
  })
  it('a cópia tem de ser o arquivo baixado', () => {
    const c = { tamanhoBaixado: 10, tamanho: 10, tipo: 'application/pdf', nome: 'a.pdf' }
    expect(copiaConfere(c)).toBe(true)
    expect(copiaConfere({ ...c, tamanho: 11 })).toBe(false)
    expect(copiaConfere({ ...c, tipo: 'text/html' })).toBe(false)
  })
  it('classifica pelo nome e pelo portal, sem inventar competência', () => {
    expect(classificar('DARF 10-2026.pdf', 'ecac')).toBe('guias')
    expect(classificar('Recibo DCTFWeb.pdf', 'ecac')).toBe('recibos')
    expect(classificar('certidão negativa.pdf', 'sefaz_sp')).toBe('certidões')
    expect(classificar('nota.xml', 'nfse')).toBe('XML')
    expect(classificar('dados.pdf', 'ecac')).toBe('outros')
    expect(competenciaDoNome('das_102026.pdf')).toBe('2026-10')
    expect(competenciaDoNome('das 2026-10.pdf')).toBe('2026-10')
    expect(competenciaDoNome('recibo 123456789.pdf')).toBeUndefined()
    expect(nomeBase('C:\\Users\\x\\Downloads\\a.pdf')).toBe('a.pdf')
  })
  it('lê o CNPJ do PDF comprimido e do XML', async () => {
    const fluxo = deflateSync(Buffer.from('BT [(CNPJ 11.222.333/) 5 (0001-81)] TJ ET'))
    const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj <</Filter /FlateDecode>>\nstream\n`), fluxo, Buffer.from('\nendstream\nendobj')])
    expect(await cnpjsDoArquivo(new Uint8Array(pdf), 'a.pdf')).toEqual([CNPJ])
    expect(await cnpjsDoArquivo(new TextEncoder().encode(`<CNPJ>${CNPJ}</CNPJ>`), 'n.xml')).toEqual([CNPJ])
    expect(await cnpjsDoArquivo(new Uint8Array([1, 2, 3]), 'a.zip')).toEqual([])
  })
})
