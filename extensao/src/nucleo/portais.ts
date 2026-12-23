import { Dominio, type Portal } from '../contrato.ts'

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
  // Só o rótulo da empresa declarante: um "CNPJ" solto pegaria qualquer um da página.
  p('simples', 'Simples Nacional', ['www8.receita.fazenda.gov.br'], ['CNPJ Matriz']),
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
  const ligados = portais.filter((x) => x.ligado)
  // O host escrito por extenso ganha do curinga de outro portal.
  return ligados.find((x) => x.dominios.includes(u.hostname)) ?? ligados.find((x) => x.dominios.some((d) => casaDominio(u.hostname, d))) ?? null
}

export const padraoDeHost = (dominio: string) => `https://${dominio}/*`

/** O manifesto (a lista embutida) já cobre este domínio? */
const coberto = (d: string, doManifesto: string[]) =>
  doManifesto.some((b) => b === d || (d.startsWith('*.') ? b.startsWith('*.') && casaDominio(d.slice(2), b) : casaDominio(d, b)))

const EMBUTIDOS = PORTAIS_PADRAO.flatMap((x) => x.dominios)

const pedacos = (texto: string) => [...new Set(texto.toLowerCase().split(/[\s,;]+/))].filter(Boolean)

/** Curinga só no que a lista embutida já cobre: portal acrescentado é host exato. */
const aceito = (d: string) => Dominio.safeParse(d).success && (!d.startsWith('*.') || coberto(d, EMBUTIDOS))

/** Os portais embutidos que já cobrem algum destes domínios. */
const embutidosDe = (dominios: string[]) =>
  PORTAIS_PADRAO.filter((b) => b.dominios.some((bd) => dominios.some((d) => casaDominio(d.replace(/^\*\./, ''), bd))))

/**
 * A lista do servidor virando portais. Com `dominios` (os endereços um a um, que a página de
 * ciência mostra), mede só eles: é o que a pessoa aceitou. Sem `dominios` (servidor antigo), o
 * texto do Administrador, somado aos endereços embutidos do mesmo portal. Só entra o que passa por
 * `aceito`. Os rótulos de identificação vêm dos embutidos, porque o servidor ainda não os manda.
 */
export function portaisDoServidor(lista: { id: string; portal: string; dominio: string; dominios?: string[] | undefined }[]): Portal[] {
  return lista.flatMap((x) => {
    const escritos = [...new Set(x.dominios ?? pedacos(x.dominio))].filter(aceito)
    if (!escritos.length) return []
    const base = embutidosDe(escritos)
    const dominios = x.dominios ? escritos : [...new Set([...escritos, ...base.flatMap((b) => b.dominios)])]
    const rotulos = [...new Set(base.flatMap((b) => b.identificacao.rotulos))]
    return [{ id: x.id, nome: x.portal.trim() || escritos[0]!, dominios, ligado: true, identificacao: { seletores: [], rotulos } }]
  })
}

/** O texto da lista que não foi entendido, por portal, para a pessoa ver em vez de sumir calado. */
export const dominiosIgnorados = (lista: { portal: string; dominio: string }[]) =>
  lista.flatMap((x) => {
    const sobra = pedacos(x.dominio).filter((d) => d !== 'e' && !aceito(d))
    return sobra.length ? [`${x.portal}: ${sobra.join(' ')}`] : []
  })

/**
 * Os domínios que se pode pedir ao navegador: só os da lista que o servidor mandou e que o
 * manifesto ainda não cobre. É a única fonte do `permissions.request` de domínios.
 */
export function dominiosForaDoManifesto(portais: Portal[], doManifesto: string[]): { dominio: string; portal: string }[] {
  return portais.filter((p) => p.ligado).flatMap((p) => p.dominios.filter((d) => aceito(d) && !coberto(d, doManifesto)).map((dominio) => ({ dominio, portal: p.nome })))
}
