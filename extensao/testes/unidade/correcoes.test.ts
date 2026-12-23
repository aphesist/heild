/** As regras que a revisão de segurança pediu: destino do arquivo, competência, detecção e domínios. */
import { describe, expect, it } from 'vitest'
import * as dominio from '../../../app/src/nucleo/cnpj.ts'
import { Dominio } from '../../src/contrato.ts'
import { acharCnpjs, cnpjValido, formatarCnpj, normalizarCnpj } from '../../src/nucleo/cnpj.ts'
import { cpfValido, daUrl, doTitulo, identificar } from '../../src/nucleo/deteccao.ts'
import { competenciaDoNome, conferirDestino, hostDeArmazenamento, type SituacaoDoDestino } from '../../src/nucleo/downloads.ts'
import { dominiosForaDoManifesto, dominiosIgnorados, portaisDoServidor, portalDaUrl, PORTAIS_PADRAO } from '../../src/nucleo/portais.ts'

const A = { id: 'a', nome: 'Empresa A', cnpj: '11222333000181' }
const B = { id: 'b', nome: 'Empresa B', cnpj: '45723174000110' }
const PF = { id: 'p', nome: 'Pessoa', cnpj: null }
const s: SituacaoDoDestino = { noDownload: A, agora: A, cnpjPortal: A.cnpj, cnpjsAntes: [] }
const bloqueio = (o: Partial<SituacaoDoDestino>, cnpjs?: string[]) => {
  const d = conferirDestino({ ...s, ...o }, cnpjs)
  return 'bloqueio' in d ? d.bloqueio : null
}

describe('destino do arquivo', () => {
  it('vale o cliente da hora do download: se a tarefa mudou, não sugere', () => {
    expect(bloqueio({ agora: B })).toBe('cliente_mudou')
    expect(bloqueio({ agora: B }, [B.cnpj])).toBe('cliente_mudou')
    expect(bloqueio({ noDownload: null })).toBe('sem_cliente')
    expect(bloqueio({ agora: null })).toBe('sem_cliente')
  })
  it('portal com outra empresa só passa se o arquivo confirmar o cliente', () => {
    expect(bloqueio({ cnpjPortal: B.cnpj }, [])).toBe('portal_diverge')
    expect(bloqueio({ cnpjPortal: null, cnpjsAntes: [B.cnpj] }, [])).toBe('portal_diverge')
    expect(bloqueio({ cnpjsAntes: [B.cnpj] }, [])).toBe('varias_empresas')
    expect(conferirDestino({ ...s, cnpjPortal: B.cnpj, cnpjsAntes: [A.cnpj] }, [A.cnpj])).toEqual({ cliente: A, conferido: true })
  })
  it('a pista guardada nunca confirma: só o que a aba mostra no download', () => {
    expect(bloqueio({ cnpjPortal: null, cnpjsAntes: [A.cnpj] }, [])).toBe('sem_confirmacao')
    expect(conferirDestino({ ...s, cnpjsAntes: [A.cnpj] }, [])).toEqual({ cliente: A, conferido: false })
  })
  it('CNPJ no arquivo que o cliente não tem é divergência', () => {
    expect(bloqueio({}, [B.cnpj])).toBe('arquivo_diverge')
  })
  it('pessoa física: nem se busca o arquivo', () => {
    expect(bloqueio({ noDownload: PF, agora: PF })).toBe('sem_cnpj')
    expect(bloqueio({ noDownload: PF, agora: PF }, [B.cnpj])).toBe('sem_cnpj')
  })
  it('sem confirmação do arquivo nem do portal, não sugere', () => {
    expect(bloqueio({ cnpjPortal: null }, [])).toBe('sem_confirmacao')
    expect(conferirDestino(s, [])).toEqual({ cliente: A, conferido: false })
    // Tamanho desconhecido: o portal sozinho não basta.
    expect(bloqueio({ exigirArquivo: true }, [])).toBe('sem_confirmacao')
    expect(bloqueio({ exigirArquivo: true }, [A.cnpj])).toBeNull()
  })
  it('arquivo com dois CNPJ não confirma nem anula o portal', () => {
    expect(bloqueio({ cnpjPortal: B.cnpj }, [B.cnpj, A.cnpj])).toBe('portal_diverge')
    expect(bloqueio({ cnpjPortal: null }, [B.cnpj, A.cnpj])).toBe('sem_confirmacao')
    expect(conferirDestino(s, [B.cnpj, A.cnpj])).toEqual({ cliente: A, conferido: false })
  })
})

describe('competência', () => {
  it('não sai de uma data completa', () => {
    for (const n of ['DAS_2026-12-20.pdf', 'guia 20-12-2026.pdf', 'recibo 20.12.2026.pdf', 'x_2026_12_01.pdf', 'x_20261220.pdf', 'DAS_2026-12-20153000.pdf']) expect(competenciaDoNome(n), n).toBeUndefined()
    expect(competenciaDoNome('DARF 10-2026 (15).pdf')).toBe('2026-10')
    expect(competenciaDoNome('das_2026-11.pdf')).toBe('2026-11')
  })
})

describe('detecção', () => {
  it('CPF não sai como inscrição', () => {
    expect(cpfValido('12345678909')).toBe(true)
    expect(cpfValido('11111111111')).toBe(false)
    expect(daUrl('https://x.gov.br/a?ie=123.456.789-09')).toBeNull()
    expect(daUrl('https://x.gov.br/a?inscricao=110042490114')).toBeNull()
    expect(daUrl('https://x.gov.br/a?ie=00012345678909')).toBeNull()
  })
  it('dois CNPJ na URL ou no título: nenhum, sem procurar em outro lugar', () => {
    expect(daUrl(`https://x.gov.br/a?de=${A.cnpj}&para=${B.cnpj}`)).toEqual({ metodo_deteccao: 'nenhum' })
    expect(doTitulo(`${A.cnpj} e ${B.cnpj}`)).toEqual({ metodo_deteccao: 'nenhum' })
    const doc = { title: `${A.cnpj} e ${B.cnpj}` } as Document
    expect(identificar('https://x.gov.br/', doc, { identificacao: { seletores: [], rotulos: ['CNPJ'] } })).toEqual({ metodo_deteccao: 'nenhum' })
  })
})

describe('domínios da lista', () => {
  it('recusa sufixo público, banco, e-mail, mensageiro e o .test fora do pacote de teste', () => {
    for (const d of ['*.adv.br', '*.app.br', 'adv.br', '*.amazonaws.com', 'x.s3.amazonaws.com', '*.google.com', 'mail.google.com', 'web.whatsapp.com', '*.itau.com.br', 'portal.heild.test', 'c6bank.com.br', 'bancopan.com.br', 'itau.com', 'hotmail.com', 'sso.acesso.gov.br'])
      expect(Dominio.safeParse(d).success, d).toBe(false)
  })
  it('portal acrescentado não usa curinga, e o recusado aparece', () => {
    const lista = [{ id: 'px-1', portal: 'ISS', dominio: '*.prefeitura.exemplo.com.br, iss.exemplo.com.br, *.fazenda.sp.gov.br e outros' }]
    const portais = portaisDoServidor(lista)
    expect(portais[0]!.dominios).toEqual(['iss.exemplo.com.br', '*.fazenda.sp.gov.br'])
    expect(dominiosIgnorados(lista)).toEqual(['ISS: *.prefeitura.exemplo.com.br outros'])
    expect(dominiosForaDoManifesto(portais, PORTAIS_PADRAO.flatMap((p) => p.dominios))).toEqual([{ dominio: 'iss.exemplo.com.br', portal: 'ISS' }])
  })
  it('host escrito pelo Administrador não encolhe o portal embutido', () => {
    const lista = [{ portal: 'Sefaz SP', id: 'px-5', dominio: 'portal.fazenda.sp.gov.br e outros' }]
    expect(portaisDoServidor(lista)[0]!.dominios).toEqual(['portal.fazenda.sp.gov.br', '*.fazenda.sp.gov.br'])
    expect(dominiosIgnorados(lista)).toEqual(['Sefaz SP: outros'])
  })
  it('o bloqueio acompanha o do servidor', () => {
    for (const d of ['xn--ita-gla.com.br', 'sicoobcredisul.com.br', 'www.cresol.com.br', 'banco.b.br', 'www.caixa.gov.br', 'onedrive.com'])
      expect(portaisDoServidor([{ id: 'px-9', portal: 'Novo', dominio: d }]), d).toEqual([])
    expect(portaisDoServidor([{ id: 'px-9', portal: 'FGTS', dominio: 'conectividadesocial.caixa.gov.br' }])).toHaveLength(1)
  })
  it('a lista estruturada do servidor vale, pelo mesmo crivo', () => {
    const [p] = portaisDoServidor([{ id: 'px-6', portal: 'Sefaz SC', dominio: 'conforme a unidade', dominios: ['*.sef.sc.gov.br', '*.com.br'] }])
    expect(p!.dominios).toEqual(['*.sef.sc.gov.br'])
  })
  it('com os endereços um a um, mede só eles, e não os embutidos do mesmo portal', () => {
    const [p] = portaisDoServidor([{ id: 'px-7', portal: 'Sefaz SP', dominio: 'nfe.fazenda.sp.gov.br', dominios: ['nfe.fazenda.sp.gov.br'] }])
    expect(p!.dominios).toEqual(['nfe.fazenda.sp.gov.br'])
    expect(portalDaUrl('https://www.fazenda.sp.gov.br/x', [p!])).toBeNull()
    expect(portaisDoServidor([{ id: 'px-8', portal: 'Sefaz SP', dominio: 'nfe.fazenda.sp.gov.br', dominios: [] }])).toEqual([])
  })
  it('o host escrito por extenso ganha do curinga de outro portal', () => {
    const portais = portaisDoServidor([{ id: 'px-1', portal: 'Sefaz SP', dominio: 'portal.fazenda.sp.gov.br' }, { id: 'px-2', portal: 'NF-e SP', dominio: 'nfe.fazenda.sp.gov.br' }])
    expect(portalDaUrl('https://nfe.fazenda.sp.gov.br/x', portais)?.id).toBe('px-2')
    expect(portalDaUrl('https://portal.fazenda.sp.gov.br/x', portais)?.id).toBe('px-1')
  })
  it('o arquivo só sobe para https no host exato do armazenamento', () => {
    const hosts = ['balde.s3.sa-east-1.amazonaws.com']
    expect(hostDeArmazenamento('https://balde.s3.sa-east-1.amazonaws.com/k?x=1', hosts)).toBe(true)
    for (const u of ['http://balde.s3.sa-east-1.amazonaws.com/k', 'https://exemplo.com/k', 'https://outro.s3.sa-east-1.amazonaws.com/k', 'nada'])
      expect(hostDeArmazenamento(u, hosts), u).toBe(false)
  })
})

describe('CNPJ igual ao do domínio', () => {
  it('as duas implementações respondem o mesmo', () => {
    const casos = ['12.ABC.345/01DE-35', ' 12.abc.345/01de-35 ', '11.222.333/0001-81', '11222333000182', '00000000000000', '12ÃBC34501DE35', '12ABC34501DE3X', 'AAAAAAAAAAAA00', '', null]
    for (const c of casos) {
      expect(normalizarCnpj(c), String(c)).toBe(dominio.normalizarCnpj(c))
      expect(cnpjValido(c), String(c)).toBe(dominio.cnpjValido(c))
      expect(formatarCnpj(c), String(c)).toBe(dominio.formatarCnpj(c))
    }
    const texto = `a ${casos.join(' ; ')} b 45723174000110 c 912ABC34501DE35 /empresa/12ABC34501DE35/`
    expect(acharCnpjs(texto)).toEqual(dominio.acharCnpjs(texto))
  })
})
