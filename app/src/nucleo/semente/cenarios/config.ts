import type { IdConector } from '@/dados/conectores'
import type { ModuloDeCenario } from './comum'

/**
 * Cenários de Configurações. As listas que crescem no uso (manutenção das
 * pastas, cofre, rotinas, feriados, memória a revisar…) seguem a quantidade do
 * cenário; o que é configuração fixa (tipos de destino, assuntos liberados,
 * modelos de documento) só muda de texto e valor. Dois eixos a mais:
 *   arm-<provedor|todos|nenhum|erro|offline|migrando>  onde ficam os arquivos
 *   con-<estado|misto>                                 todos os conectores num estado
 */

// Sem importar de src/dados: este arquivo carrega junto com o banco.
const CONECTORES: IdConector[] = ['integra_contador', 'ecac', 'esocial', 'reinf', 'dfe', 'nfse_nacional', 'cnpj', 'certidoes', 'sefaz_sp', 'dte_estadual', 'prefeitura_sp', 'prefeituras', 'alterdata', 'dominio', 'questor', 'open_finance', 'cobranca', 'assinatura', 'conta_azul', 'omie', 'bling', 'google_drive', 'onedrive', 's3', 'dropbox', 'box', 'servidor_local', 'drive_antigo', 'whatsapp', 'email']
// A carteira do escritório de exemplo, na ordem da tabela de clientes.
const CARTEIRA = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c-s03-mei'].map((id) => ({ id }))
const ESTADOS = ['ativo', 'somente_leitura', 'erro_credencial', 'certificado_vencido', 'fora_do_ar', 'limite', 'captcha', 'timeout', 'pausado_teto', 'desconectado']

interface Armazenamento {
  id: string
  nome: string
  tipo: string
  raiz: string
  padrao: boolean
  situacao: string
  sincronizacao: string
  arquivos: number
  usadoGb?: number
  cotaGb?: number
  agente_id?: string
  workspace?: boolean
}

const PROVEDORES: Armazenamento[] = [
  { id: 'a1', nome: 'Plataforma', tipo: 'plataforma', raiz: '/', padrao: false, situacao: 'ativo', sincronizacao: 'nativa', arquivos: 18420, usadoGb: 46.8, cotaGb: 50 },
  { id: 'a2', nome: 'Drive antigo do escritório', tipo: 'google_drive', raiz: 'Meu Drive/Clientes', padrao: false, situacao: 'somente_leitura', sincronizacao: 'notificação da nuvem', arquivos: 96210, workspace: true },
  { id: 'a3', nome: 'OneDrive / SharePoint', tipo: 'onedrive_sharepoint', raiz: 'Documentos compartilhados/Clientes', padrao: false, situacao: 'ativo', sincronizacao: 'notificação da nuvem', arquivos: 41380 },
  { id: 'a4', nome: 'Dropbox', tipo: 'dropbox', raiz: '/Equipe/Clientes', padrao: false, situacao: 'ativo', sincronizacao: 'notificação da nuvem', arquivos: 12904 },
  { id: 'a5', nome: 'Box', tipo: 'box', raiz: 'Todos os arquivos/Clientes', padrao: false, situacao: 'ativo', sincronizacao: 'notificação da nuvem', arquivos: 2210 },
  { id: 'a-srv', nome: 'Servidor local · SRV-ESCRITORIO', tipo: 'servidor_local', raiz: 'D:\\Clientes ; \\\\SERVIDOR\\Fiscal', padrao: false, situacao: 'ativo', sincronizacao: 'agente: alterações em tempo real', arquivos: 18440, agente_id: 'ag1' },
  { id: 'a6', nome: 'S3 compatível', tipo: 's3_compativel', raiz: 's3://escritorio-documentos/clientes', padrao: false, situacao: 'ativo', sincronizacao: 'varredura a cada 15 min', arquivos: 8100 },
  { id: 'a7', nome: 'WebDAV', tipo: 'webdav', raiz: 'https://arquivos.escritorio.com.br/remote.php/dav', padrao: false, situacao: 'ativo', sincronizacao: 'varredura a cada 15 min', arquivos: 930 },
  { id: 'a8', nome: 'SFTP', tipo: 'sftp', raiz: '/srv/arquivos/clientes', padrao: false, situacao: 'ativo', sincronizacao: 'varredura a cada 15 min', arquivos: 0 },
]
const porApelido: Record<string, string> = { google: 'google_drive', onedrive: 'onedrive_sharepoint', dropbox: 'dropbox', box: 'box', servidor: 'servidor_local', s3: 's3_compativel', webdav: 'webdav', sftp: 'sftp', plataforma: 'plataforma' }

function armazenamentos(qual: string): Armazenamento[] {
  const padrao = (l: Armazenamento[], id: string) => l.map((x) => ({ ...x, padrao: x.id === id }))
  if (qual === 'nenhum') return []
  if (qual === 'todos') return padrao(PROVEDORES, 'a3')
  if (qual === 'erro') return padrao([{ ...PROVEDORES[2], situacao: 'erro_credencial' }, PROVEDORES[1]], 'a3')
  if (qual === 'offline') return padrao([{ ...PROVEDORES[5], situacao: 'offline' }, PROVEDORES[1]], 'a-srv')
  if (qual === 'migrando') return padrao([{ ...PROVEDORES[1], situacao: 'migrando' }, PROVEDORES[2]], 'a3')
  const p = PROVEDORES.find((x) => x.tipo === porApelido[qual])
  return p ? padrao([p], p.id) : padrao(PROVEDORES.slice(0, 2), 'a1')
}

const agente = (online: boolean, i: number) => ({
  id: i ? `ag${i + 1}` : 'ag1',
  dispositivo: i ? `SRV-FILIAL-${i}` : 'SRV-ESCRITORIO',
  so: i % 2 ? 'linux' : 'windows',
  versao: '1.4.2',
  online,
  ultima_sincronizacao: new Date(Date.now() - (online ? 4 : 2880) * 60_000).toISOString(),
  pastas: ['D:\\Clientes', '\\\\SERVIDOR\\Fiscal'],
  pareado_em: '2026-11-10T14:20:00.000Z',
  pareado_por: 'Fernanda Lima',
  arquivos: 18440,
})

/** Configuração fixa: muda o texto e o valor, não o tamanho. */
const FIXAS = new Set([
  'cfg.arm.destinos',
  'cfg.int.padrao',
  'cfg.int.limites',
  's09:int:teto',
  's09:escritorio:plantao',
  'cfg.tema.modelos',
  'cfg.tema.dominios',
  'cfg.tema.remetente',
  's09:tema:modelos_doc',
  'cfg.ass.modulos',
  's09:assinatura:juridico',
  's09:assinatura:planos_ia',
  's09:conectores:teto',
  's09:raiox',
  's09:implantacao',
])
/** Listas que crescem com o uso. */
const LISTAS = new Set(['cfg.arm.semCliente', 's09:arm:manutencao', 'cfg.int.perguntas', 'cfg.int.modelos', 'cfg.int.memoria', 'cfg.int.lista', 'cfg.esc.subs', 's09:escritorio:feriados', 'cfg.ass.a', 's09:cofre:credenciais', 's09:conectores:rotinas'])

export const cenarioConfig: ModuloDeCenario = {
  foto(foto, c, escritorioId, a) {
    if (c.itens !== undefined && c.itens > 0) foto.escritorio = foto.escritorio.map((e) => ({ ...e, modo_bpo: true }))
    const con = c.extra?.con
    if (!con) return
    const valor = Object.fromEntries(
      CONECTORES.map((id, i) => {
        const estado = con === 'misto' ? ESTADOS[i % ESTADOS.length] : con
        const parado = estado !== 'ativo' && estado !== 'somente_leitura' && estado !== 'desconectado'
        return [id, { estado, ultima_execucao: estado === 'desconectado' ? null : new Date(Date.now() - 3_600_000).toISOString(), fila: parado ? 128 : 0, erros: parado ? 37 : 0, ...(parado && i % 3 === 0 ? { mensagem: a.texto('Recusado pelo portal: a senha venceu e o certificado não foi aceito na última execução.') } : {}) }]
      }),
    )
    const quando = '2026-11-18T08:00:00.000Z'
    foto.registro_tela = [...foto.registro_tela.filter((r) => r.id !== 's09:conectores:estado'), { id: 's09:conectores:estado', escritorio_id: escritorioId, criado_em: quando, atualizado_em: quando, valor }]
  },
  tela(chave, inicial, c, a) {
    if (chave === 'cfg.arm.conectores') return c.extra?.arm ? a.semQuantidade(armazenamentos(c.extra.arm)) : a.semQuantidade(inicial)
    if (chave === 's09:arm:agentes') {
      const arm = c.extra?.arm
      if (arm === 'servidor' || arm === 'todos' || arm === 'offline') return a.semQuantidade(Array.from({ length: Math.max(1, Math.min(c.itens ?? 1, 3)) }, (_, i) => agente(arm !== 'offline', i)))
      return a.semQuantidade(inicial)
    }
    if (chave === 'cfg.arm.arvore') {
      const arvore = a.semQuantidade(inicial) as { caminho: string; nivel: number; visivel: boolean }[]
      if ((c.itens ?? 0) < 15) return arvore
      // Árvore funda: subpastas até o sétimo nível.
      return [...arvore, ...['conciliação bancária', 'Banco Itaú, agência 0456', 'conta movimento 12345-6', 'lotes importados do extrato', 'lote 2026-10-A', 'conferidos e assinados'].map((x, i) => ({ caminho: a.texto(x), nivel: 2 + i, visivel: i % 2 === 0 }))]
    }
    // Clientes-piloto (CRM › Números e Configurações › Integrantes): 0, 1 ou a carteira toda do cenário.
    // Os ids saem da mesma repetição que monta a tabela de clientes.
    if (chave === 's05:crm:atendimento') return c.itens === undefined ? undefined : { ...(inicial as object), pilotos: a.redimensionar(CARTEIRA, c.itens).map((x) => x.id) }
    if (chave === 'cfg.tema.versoes') {
      // Sempre há ao menos a versão publicada.
      const l = inicial as { versao: number }[]
      const n = c.itens === undefined ? l.length : Math.max(1, c.itens)
      return a.semQuantidade(Array.from({ length: n }, (_, i) => ({ ...l[i % l.length], versao: n - i })))
    }
    if (FIXAS.has(chave)) return a.semQuantidade(inicial)
    if (!LISTAS.has(chave)) return undefined
    if (chave === 'cfg.int.perguntas' || chave === 'cfg.int.memoria') return (a.transformar(inicial) as object[]).map((x) => ({ ...x, decisao: undefined }))
    const v = a.transformar(inicial)
    // Os clones não podem repetir o que a tela usa como identidade (o caminho da pasta).
    if (chave === 'cfg.arm.semCliente') return (v as { pasta: string }[]).map((x, i) => ({ ...x, pasta: i < (inicial as unknown[]).length ? x.pasta : `${x.pasta} (${i + 1})` }))
    return v
  },
}
