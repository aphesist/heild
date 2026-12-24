import type { Tx } from '@heild/processos'

/**
 * O dado de contato que um integrante escreveu não é confirmado até uma pessoa confirmar. Quem escreveu sai
 * do registro de eventos (o ator), nunca de marca no cadastro, que quem escreve também apaga. O assistente
 * externo de alguém (`api_externa`) escreve por conta própria: conta como integrante, e não confirma nada.
 */
const deIntegrante = (tx: Tx) => tx`(v.ator_tipo = 'integrante' or (v.ator_tipo = 'pessoa' and v.origem = 'api_externa'))`
const dePessoa = (tx: Tx) => tx`(o.ator_tipo = 'pessoa' and o.origem <> 'api_externa')`

/**
 * Quem escreveu o nome desta pessoa, se foi um integrante e ninguém confirmou depois; ou nulo. Confirma quem
 * escreve o nome à mão ou usa `identidade.confirmar`. `pessoa` é a coluna com o id. Com `ja_confirmado`, diz
 * quem foi mesmo que alguém já o tenha confirmado.
 */
export const nomeAConfirmar = (tx: Tx, pessoa: ReturnType<Tx>, ja_confirmado = false) => tx`(
  select v.ator_nome from evento v where v.escritorio_id = escritorio_atual() and v.resultado_ref = ${pessoa} and v.resultado = 'ok' and ${deIntegrante(tx)}
    and v.nome like 'pessoa.%' and (v.nome <> 'pessoa.atualizar' or v.argumentos_resumo is null or v.argumentos_resumo ? 'nome')
    and (${ja_confirmado} or not exists (select 1 from evento o where o.escritorio_id = v.escritorio_id and o.resultado_ref = v.resultado_ref and o.resultado = 'ok' and o.seq > v.seq and ${dePessoa(tx)}
      and (o.nome = 'pessoa.confirmar' or (o.nome = 'pessoa.atualizar' and o.argumentos_resumo ? 'nome'))))
  order by v.seq desc limit 1)`

/**
 * O mesmo, do endereço: telefone, e-mail ou qualquer identidade que um integrante criou, mudou, trocou de
 * dono ou trouxe de volta. O evento não diz o valor, então só `identidade.confirmar`, que o repete, confirma.
 */
export const enderecoAConfirmar = (tx: Tx, identidade: ReturnType<Tx>, ja_confirmado = false) => tx`(
  select v.ator_nome from evento v where v.escritorio_id = escritorio_atual() and v.resultado_ref = ${identidade} and v.resultado = 'ok' and ${deIntegrante(tx)} and v.nome like 'identidade.%'
    and (${ja_confirmado} or not exists (select 1 from evento o where o.escritorio_id = v.escritorio_id and o.resultado_ref = v.resultado_ref and o.resultado = 'ok' and o.seq > v.seq and ${dePessoa(tx)} and o.nome = 'identidade.confirmar'))
  order by v.seq desc limit 1)`
