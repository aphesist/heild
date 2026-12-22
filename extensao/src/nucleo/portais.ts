import type { Portal } from '../contrato.ts'

/** Os portais da primeira versão (subplano 05, 3.2). Depois do vínculo, vale a lista da plataforma. */
const p = (id: string, nome: string, dominios: string[], rotulos: string[] = []): Portal => ({
  id,
  nome,
  dominios,
  ligado: true,
  identificacao: { seletores: [], rotulos },
})

export const PORTAIS_PADRAO: Portal[] = [
  p('ecac', 'e-CAC', ['cav.receita.fazenda.gov.br'], ['procurador de']),
  p('simples', 'Simples Nacional', ['www8.receita.fazenda.gov.br'], ['CNPJ']),
  p('esocial', 'eSocial', ['login.esocial.gov.br', 'www.esocial.gov.br'], ['empregador']),
  p('fgts_digital', 'FGTS Digital', ['fgtsdigital.sistema.gov.br'], ['empregador']),
  p('sefaz_sp', 'Sefaz SP', ['*.fazenda.sp.gov.br']),
  p('sefaz_mg', 'Sefaz MG', ['*.fazenda.mg.gov.br']),
  p('sefaz_pr', 'Sefaz PR', ['*.fazenda.pr.gov.br']),
  p('sefaz_sc', 'Sefaz SC', ['*.sef.sc.gov.br']),
  p('sefaz_rs', 'Sefaz RS', ['*.sefaz.rs.gov.br']),
  p('nfse', 'NFS-e nacional', ['*.nfse.gov.br']),
  p('onvio', 'Onvio', ['*.onvio.com.br']),
]

export const casaDominio = (host: string, dominio: string) =>
  dominio.startsWith('*.') ? host === dominio.slice(2) || host.endsWith(dominio.slice(1)) : host === dominio

/** O portal ligado da lista em que a URL está, ou `null`. Só `https` conta. */
export function portalDaUrl(url: string | undefined, portais: Portal[]): Portal | null {
  if (!url) return null
  let u: URL
  try {
    u = new URL(url.startsWith('blob:') ? url.slice(5) : url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  return portais.find((x) => x.ligado && x.dominios.some((d) => casaDominio(u.hostname, d))) ?? null
}

export const padraoDeHost = (dominio: string) => `https://${dominio}/*`
