import { z } from 'zod'
import { bancoAtual, registrarFerramentaTipada, type NomeTabela, type Repositorio } from '@heild/dominio'
import { repassarPastas, type PastasDoRepasse } from '@heild/agente-servidor'
import { operacoes } from '../../../../servidor/src/executor/operacoes.ts'

/**
 * No lugar do gancho de `armazenamento.configurar` (que entra com a BE-E2): uma ferramenta só
 * do teste que chama `repassarPastas` dentro de uma transação, pelo executor de verdade.
 */
export const REPASSE = 'teste.repassar_pastas'

const repositorio = { repassar: (e: PastasDoRepasse) => bancoAtual().transacao((tx) => (repassarPastas(tx, e), { id: e.dispositivo_id })) }
operacoes.set('testeAgente.repassar', { nome: 'testeAgente.repassar', metodo: 'repassar', repositorio: repositorio as unknown as Repositorio<NomeTabela> })
registrarFerramentaTipada({
  tipo: 'escrita',
  nome: REPASSE,
  versao: 1,
  descricao_modelo: 'Só dos testes do agente local.',
  entrada: z.object({ dispositivo_id: z.string(), raizes: z.array(z.object({ id: z.string(), localizacao: z.string(), gravaveis: z.array(z.string()) })) }),
  erros: ['NAO_ENCONTRADO'],
  exposta_mcp: false,
  chamada: (e) => ({ operacao: 'testeAgente.repassar', argumentos: [e] }),
})

/** As pastas como a conexão de armazenamento as mandaria (ids `rz…` estáveis por caminho). */
export const pastas = (caminhos: string[], gravaveis = ['Heild/Recebidos', 'Heild/Entregáveis']) =>
  caminhos.map((c) => ({ id: `rz${Buffer.from(c).toString('base64url').slice(-40)}`, localizacao: c, gravaveis }))
