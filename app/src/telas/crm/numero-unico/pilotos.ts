import { useLoja } from '@/ambiente/loja'
import { useCfgAtendimento } from '../s05/config'
import { useEnvio } from './envio'

/**
 * Clientes-piloto (D-31): uma lista só, lida em CRM › Números e em
 * Configurações › Integrantes. O envio automático só existe com a lista
 * definida e vale só para quem está nela; para os outros, a mensagem vai no
 * cartão. A triagem do número compartilhado não depende dela.
 */
export function usePilotos() {
  const loja = useLoja()
  const [cfg, setCfg] = useCfgAtendimento()
  const [envio, setEnvio] = useEnvio()
  const daLista = loja.clientes.filter((c) => cfg.pilotos.includes(c.id))
  const definir = (novos: string[]) => {
    setCfg((x) => ({ ...x, pilotos: novos }))
    const automaticas = Object.keys(envio).filter((k) => envio[k] === 'automatico')
    // Sem lista não há automático: a categoria volta ao cartão, e escolher clientes depois não religa nada sozinho.
    if (!novos.length && automaticas.length) {
      setEnvio((x) => Object.fromEntries(Object.entries(x).map(([k, m]) => [k, m === 'automatico' ? 'cartao' : m])))
      loja.toast(`Sem clientes-piloto, ${automaticas.length === 1 ? 'a categoria no automático voltou' : `as ${automaticas.length} categorias no automático voltaram`} ao cartão.`)
      return automaticas
    }
    return []
  }
  /** Desfazer de uma troca de lista: devolve os clientes e religa só as categorias que ela desligou. */
  const restaurar = (ids: string[], categorias: string[]) => {
    setCfg((x) => ({ ...x, pilotos: ids }))
    if (categorias.length) setEnvio((x) => ({ ...x, ...Object.fromEntries(categorias.map((k) => [k, 'automatico' as const])) }))
  }
  const alternar = (id: string) => {
    const ids = daLista.map((c) => c.id)
    definir(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])
  }
  return { ids: daLista.map((c) => c.id), nomes: daLista.map((c) => c.nome), definida: daLista.length > 0, alternar, definir, restaurar }
}
