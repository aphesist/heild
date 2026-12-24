import { ErroAprovacao, type Contexto } from '@heild/dominio'
import { extensaoFinanceiro, type PortaCartoes } from '@heild/financeiro'
import type { Tx } from './banco/pg.ts'
// Pelas operações que ele registra na carga: o cartão guarda uma delas.
import './b2.ts'
import { config, exigirSegredosDoWorker, foraDoLocal, modoDemonstracao } from './config.ts'
import { BancoServidor } from './executor/banco-servidor.ts'
import { cancelarCartoesDoSistema, vencerCartoesDoSistema } from './executor/cancelar-cartao.ts'
import { ErroApi } from './executor/erro.ts'
import { pedirAprovacao, rodar, traduzir, type Pedido } from './executor/executor.ts'

/**
 * Os cartões que a fila pede (a régua de cobrança): o sistema roda a operação no executor, ela para
 * na alçada e o cartão nasce por `pedirAprovacao`, como o de uma pessoa. Quem decide, o resumo e a
 * alçada saem da regra da operação, não de quem chama. Tudo na transação do passo da fila.
 */
export function cartoesDoSistema(nome: string): PortaCartoes {
  return {
    async pedir(txDaFila, escritorio_id, operacao, entrada) {
      const tx = txDaFila as unknown as Tx
      const ctx: Contexto = { ator: { tipo: 'sistema', nome }, origem: 'job' }
      const p: Pedido = {
        sessao: { claims: { sub: 'sistema', escritorio_id, tipo: 'equipe', sid: 'fila' }, perfil: null, ctx },
        comando: { tipo: 'operacao', operacao: `financeiro.${operacao}`, argumentos: [entrada], ids: [] },
        chave: null,
        validarApenas: false,
        rotulo: operacao,
        confiavel: true,
        entradaOriginal: entrada,
      }
      try {
        await rodar(tx, new BancoServidor(escritorio_id), p)
      } catch (e) {
        // Sem as versões lidas: o que mudar até a decisão, a própria operação confere ao rodar.
        const r = e instanceof ErroAprovacao ? await pedirAprovacao(tx, p, e).catch((x: unknown) => x) : e
        if (!(r instanceof Error)) return { cartao_id: (r as { corpo: { cartao_id: string } }).corpo.cartao_id }
        const erro = traduzir(r)
        // Trava, prazo e falha do banco voltam para a fila tentar de novo; recusa é só a da regra.
        if (erro.status !== 403 && erro.status !== 422) throw r
        return { recusa: erro.message, codigo: erro.codigo }
      }
      // `rodar` não grava nada: sem parar na alçada, não há o que fazer valer.
      throw new ErroApi('ERRO_INTERNO', { mensagem: `${operacao} não pediu aprovação: a fila só pede o que uma pessoa decide.` })
    },
    vencer: (tx, escritorio_id, ids, agora) => vencerCartoesDoSistema(tx as unknown as Tx, escritorio_id, ids, agora),
    cancelar: async (tx, escritorio_id, ids, motivo) => {
      await cancelarCartoesDoSistema(tx as unknown as Tx, escritorio_id, ids, motivo)
    },
  }
}

/**
 * O Financeiro no worker, com os cartões que a régua pede. Ele só tem a chave dos cartões do
 * sistema: a API confere com ela o que a régua pede, e nada mais (executor/assinatura.ts). Com o banco em outra máquina, `HEILD_DEMONSTRACAO` tem de estar escrita.
 */
export function financeiroDoWorker(url: string, env: NodeJS.ProcessEnv = process.env) {
  const ambiente = { ...env, HEILD_PG_URL_ADMIN: url }
  exigirSegredosDoWorker({ demonstracao: modoDemonstracao(ambiente), foraDoLocal: foraDoLocal(ambiente), segredoCartaoSistema: config.segredoCartaoSistema }, env)
  // As portas da cobrança e da nota entram aqui quando as conexões delas forem ligadas (BE-E7B.md).
  return extensaoFinanceiro({ conectores: null, notas: null, cartoes: cartoesDoSistema('Financeiro') })
}
