import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { generateKeyPairSync, sign } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { api, entrar, ferramenta } from '../../../servidor/test/ajuda.ts'
import { fecharConexoes } from '../../../servidor/src/banco/pg.ts'
import { ligarFila } from '../../../servidor/src/executor/jobs.ts'

// O gancho de `armazenamento.configurar` (BE-E2) é quem leva as pastas ao agente. Enquanto
// ninguém fora deste pacote chama `repassarPastas`, este teste fica pulado; no dia em que o
// gancho existir, ele tem de entregar de verdade ou o teste falha.
const RAIZ_DO_REPO = path.resolve(import.meta.dirname, '../../..')
const fontes = [path.join(RAIZ_DO_REPO, 'servidor/src'), ...readdirSync(path.join(RAIZ_DO_REPO, 'pacotes')).filter((p) => p !== 'agente-servidor').map((p) => path.join(RAIZ_DO_REPO, 'pacotes', p, 'src'))]
const temGancho = fontes.some((dir) => {
  let nomes: string[]
  try {
    nomes = readdirSync(dir, { recursive: true, encoding: 'utf8' })
  } catch {
    return false
  }
  return nomes.some((n) => n.endsWith('.ts') && readFileSync(path.join(dir, n), 'utf8').includes('repassarPastas'))
})
const MOTIVO = 'o gancho de armazenamento.configurar (BE-E2) ainda não existe: ninguém chama repassarPastas'

const ESC = 'esc-andrade'

describe.skipIf(!temGancho)(`gancho de armazenamento.configurar${temGancho ? '' : ` [pulado: ${MOTIVO}]`}`, () => {
  const app = api()
  // Configurar pede a varredura da pasta; aqui a fila só engole, o assunto é o repasse.
  ligarFila({ enfileirar: async () => {}, aoGravarEvento: async () => {} })
  afterAll(async () => {
    ligarFila(null)
    await app.close()
    await fecharConexoes()
  })

  it('entrega ao agente todas as pastas ativas da conexão, e tira a pausada', async () => {
    await app.ready()
    const admin = await entrar(app, { escritorio_id: ESC, papel: 'administrador' })
    const codigo = (await ferramenta(app, admin, 'agente.gerar_codigo', {})).corpo.dados.codigo as string
    const par = generateKeyPairSync('ed25519')
    const chave_publica = par.publicKey.export({ format: 'jwk' }).x!
    const prova = sign(null, Buffer.from(`heild-vinculo:${codigo.replace('-', '')}:${chave_publica}`), par.privateKey).toString('base64url')
    const v = await app.inject({ method: 'POST', url: '/v1/agentes/vinculo', payload: { codigo, chave_publica, prova, nome_dispositivo: 'Gancho', sistema: 'linux', arquitetura: 'amd64', versao_agente: '1.0.0' } })
    const dispositivo = v.json().dados.dispositivo_id as string

    const configurar = async (raizes: Record<string, unknown>[], situacao = 'ativa') => {
      const r = await ferramenta(app, admin, 'armazenamento.configurar', { tipo: 'agente_local', nome: 'Servidor da sala', credencial_ref: dispositivo, situacao, raizes })
      expect(r.status, JSON.stringify(r.corpo)).toBe(200)
      return r.corpo.dados.raizes as string[]
    }
    const noDispositivo = async () => {
      const r = await ferramenta(app, admin, 'agente.saude', { dispositivo_id: dispositivo }, { chave: null })
      const d = r.corpo.dados.linhas[0] as { raizes: { id: string; caminho: string; pastas_de_gravacao: string[] }[]; estado: string }
      return { estado: d.estado, raizes: [...d.raizes].sort((x, y) => x.caminho.localeCompare(y.caminho)) }
    }
    const gravaveis = ['Heild/Recebidos', 'Heild/Entregáveis']

    const [contab] = await configurar([{ localizacao: '/srv/contabilidade' }])
    expect(await noDispositivo()).toEqual({ estado: 'vinculado', raizes: [{ id: contab, caminho: '/srv/contabilidade', pastas_de_gravacao: gravaveis }] })

    // Configurar só a segunda não tira a primeira: vão todas as ativas, não só as do pedido.
    const [fiscal] = await configurar([{ localizacao: '/srv/fiscal' }])
    expect((await noDispositivo()).raizes.map((r) => r.id)).toEqual([contab, fiscal])

    await configurar([{ localizacao: '/srv/fiscal', situacao: 'pausada' }])
    expect((await noDispositivo()).raizes.map((r) => r.id)).toEqual([contab])

    await configurar([], 'pausada')
    expect(await noDispositivo()).toEqual({ estado: 'vinculado, sem pastas repassadas', raizes: [] })
  })
})
