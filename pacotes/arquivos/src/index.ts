import { registrarFerramentaTipada } from '@heild/dominio'
import './ferramentas/documentos.ts'
import './ferramentas/cliente.ts'
import './ferramentas/bpo.ts'
import './ferramentas/armazenamento.ts'
import { ferramentas, operacoes } from './nucleo.ts'

export * from './armazenamento/contrato.ts'
export * from './objetos/contrato.ts'
export * from './regras.ts'
export * from './segredo.ts'
export * from './filas.ts'
export * from './ambiente.ts'
export * from './extensao.ts'
export { abrirLink, type LinkAberto } from './links.ts'
export { conectorPastaLocal, ligarPastaLocal } from './armazenamento/pasta-local.ts'
export { iniciarObjetosLocais, type ObjetosLocais } from './objetos/local.ts'
export { corsEmXml, regrasDeCors, type RegraCors } from './objetos/cors.ts'
export { armazenamentoS3 } from './objetos/s3.ts'
export { emailLocal, emailSes, type EnvioEmail, type Mensagem } from './email/envio.ts'
export { isolamentoDaMaquina, LeitorForaDoAr, LeitorOcupado, leitorPython, leitorRemoto, LeituraFalhou, rodarIsolado, type Leitor, type Lido } from './trabalhador/leitor.ts'
export { avisarGravacoesParadas, avisarLeiturasParadas, limpar, retomarLeituras, registrarFilasDeArquivos, relogio } from './trabalhador/index.ts'
export { varrer } from './trabalhador/indice.ts'
export { buscarOrigem, conferir as conferirDocumento, copiaValida, ler as lerDocumento, recalcular } from './trabalhador/documentos.ts'
export { VALIDADE } from './trabalhador/comum.ts'
export { atorCliente, clienteVeDocumento, clienteVePedido, clienteVeSetor, tarefaAVista, temArea, type AtorCliente } from './nucleo.ts'
export { alcadaDe } from './ferramentas/bpo.ts'
export { idDaConta, idDaPendencia, idDoLogin, notaDaTransferencia, TIPOS_PEDIDO } from './ferramentas/cliente.ts'
export { aoMudarPastas, idDaRaiz, type PastasDaConexao } from './ferramentas/armazenamento.ts'
export { soltarDocumentosDaConversa } from './conversa.ts'

/** Registra as escritas tipadas no catálogo da API. Chamado na carga do módulo do servidor. */
export function registrarFerramentasDeArquivos(guardar: (o: (typeof operacoes)[number]) => void) {
  for (const f of ferramentas) registrarFerramentaTipada(f)
  for (const o of operacoes) guardar(o)
}
export const nomesDasEscritas = () => ferramentas.map((f) => f.nome)
/** Tabelas que só o servidor vê: nunca voltam na resposta nem na idempotência. */
export const TABELAS_INTERNAS = new Set(['conexao_armazenamento', 'raiz_armazenamento', 'pasta_cliente', 'documento_arquivo', 'envio_arquivo', 'pasta_visivel', 'login_cliente', 'conta_cliente', 'convite_cliente', 'pendencia_resposta', 'link_compartilhado', 'pacote_documentos', 'email_enviado'])
export { porAutomacao } from './remetente.ts'
export { mudouOAcesso, recusaDaTroca, semASuspeita, suspeitaDePessoal } from './acesso.ts'
