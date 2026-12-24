import { avisar } from '@heild/cofre'
import type { Tx } from '@heild/processos'
import { ctxSistema, type Dependencias, type Linha } from './base.ts'
import type { DefinicaoConector, ErroConector } from './contrato.ts'

/** Deu certo: zera a contagem e, se a conexão estava em erro, avisa que voltou. */
export async function anotarSucesso(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha) {
  // Fonte global não tem conexão a marcar: a queda dela aparece na resposta e no diagnóstico.
  if (!conexao.id) return
  const [l] = await tx`select situacao, falhas_seguidas from conexao where id = ${conexao.id} for update`
  await tx`update conexao set ultimo_sucesso_em = ${d.agora()}, falhas_seguidas = 0, situacao = case when situacao in ('erro_fornecedor', 'erro_credencial') then 'ativa' else situacao end where id = ${conexao.id}`
  if (l?.situacao === 'erro_fornecedor' || l?.situacao === 'erro_credencial')
    await d.eventos.gravar(tx, ctxSistema(conexao.escritorio_id, 'Conectores'), { nome: 'conector.retomar', ferramenta: 'conector.retomar', nivel: 'executar', resultado: 'ok', texto: `${def.nome} voltou a responder`, resultado_ref: conexao.id, setor: null, argumentos_resumo: { conector: def.id } })
}

/**
 * Falhou por causa do outro lado. Na terceira seguida, a conexão vai a `erro_fornecedor` (segue
 * tentando) e o Administrador é avisado uma vez, não a cada tentativa.
 */
export async function anotarFalha(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha, erro: ErroConector) {
  if (!conexao.id) return
  const [l] = await tx`
    update conexao set ultima_falha_em = ${d.agora()}, ultima_falha_codigo = ${erro.codigo}, ultima_falha_texto = ${erro.message}, falhas_seguidas = falhas_seguidas + 1
    where id = ${conexao.id} returning falhas_seguidas, situacao`
  if (l?.falhas_seguidas !== 3) return
  if (l.situacao === 'ativa') await tx`update conexao set situacao = 'erro_fornecedor' where id = ${conexao.id}`
  await d.eventos.gravar(tx, ctxSistema(conexao.escritorio_id, 'Conectores'), { nome: 'conector.falhar', ferramenta: 'conector.falhar', nivel: 'executar', resultado: 'ok', texto: `${def.nome} falhou 3 vezes seguidas: ${erro.message}`, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, codigo: erro.codigo, codigo_externo: erro.codigo_externo } })
  await avisar(tx, { chave: `conector-falhou:${conexao.id}:${d.agora().toISOString().slice(0, 13)}`, prioridade: 'alta', categoria: 'conectores', cliente_id: null, setor_id: null, titulo: `${def.nome} não está respondendo`, corpo: `${erro.message} A plataforma continua tentando.` })
}

/** Algo parou de vez e só anda com uma pessoa. */
export async function avisarFilaMorta(d: Dependencias, tx: Tx, def: DefinicaoConector, conexao: Linha, o: { chave: string; oque: string; erro: string; cliente_id: string | null; para?: string[] }) {
  await d.eventos.gravar(tx, ctxSistema(conexao.escritorio_id, 'Conectores'), { nome: 'conector.fila_morta', ferramenta: 'conector.fila_morta', nivel: 'executar', resultado: 'ok', texto: `${def.nome}: ${o.oque} parou depois de todas as tentativas`, cliente_id: o.cliente_id, resultado_ref: conexao.id, argumentos_resumo: { conector: def.id, oque: o.oque, erro: o.erro } })
  await avisar(tx, { chave: `fila-morta:${o.chave}`, prioridade: 'alta', categoria: 'conectores', cliente_id: o.cliente_id, setor_id: null, para: o.para, titulo: `${def.nome}: ${o.oque} parou`, corpo: `${o.erro} Veja em Configurações, Conectores, e use "tentar de novo".` })
}
