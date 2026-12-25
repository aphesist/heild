/**
 * @heild/dominio: o que roda igual no navegador e no servidor (STACK 2.4; R8: uma regra só).
 *
 * Duas partes:
 *  1. O núcleo do wireframe, re-exportado daqui (entidades, `autorizar`, catálogo de
 *     ferramentas, perfil, regras dos repositórios). Ele continua morando em
 *     app/src/nucleo enquanto as sessões do wireframe ainda mexem nesses arquivos: mover
 *     agora daria conflito em todo merge do `wireframe` para o `backend`. O servidor
 *     importa só deste pacote, nunca de `@/` direto; quando o wireframe congelar, os
 *     arquivos mudam de pasta e só este índice muda (docs/backend/IMPLEMENTACAO.md, B1).
 *  2. O que é novo do backend: contratos (comando, envelope, erros acionáveis), as
 *     ferramentas tipadas com Zod estrito e a canonização com a cadeia de hash.
 */

// 1. Núcleo do wireframe (fonte única de autorização, catálogo, entidades e regras)
export * from '@/nucleo/modelo/entidades'
export { autorizar, autorizarPerfil, ErroPermissao, ErroRegra, type Alvo, type Decisao } from '@/nucleo/permissoes/autorizar'
export { alvoDoCartao, estaNaLista, motivoParaNaoDecidir, quemPodeAprovar, type CartaoADecidir } from '@/nucleo/permissoes/decisao'
export { ferramentas as catalogo, ferramenta as ferramentaDoCatalogo, type EdicaoDoCartao, type Ferramenta } from '@/nucleo/permissoes/ferramentas'
export { permissoesDoPerfil, type Permissoes } from '@/nucleo/permissoes/telas'
export { rotuloSetorCurto } from '@/nucleo/permissoes/setores'
export { acharCnpjs, cnpjValido, digitosDoCnpj, formatarCnpj, localizarCnpjs, mesmaRaizDeCnpj, mesmoCnpj, normalizarCnpj, raizDoCnpj, type CnpjNoTexto } from '@/nucleo/cnpj'
export { nomeDoAtor, idDoAtor, type Ator, type Contexto, type Perfil } from '@/nucleo/permissoes/perfil'
export { contaParaTela, perfilDeConta } from '@/nucleo/mapeadores'
export { Banco, bancoAtual, comBanco, type Transacao } from '@/nucleo/banco'
export { adaptadorMemoria, fotografiaVazia } from '@/nucleo/banco/navegador'
export { contextoAtual } from '@/nucleo/repositorios/contexto'
export { exigirCorrigivel, exigirItemAberto, exigirPeriodoLido, exigirSessaoLida, exigirCronometroParado, aposentarPerguntasDaEdicao, LANCAMENTO_EDITADO, saiuSemResposta, FOLGA_DA_SESSAO_MS, type PeriodoLido } from '@/nucleo/repositorios/s06-timesheet'
export { novoId } from '@/nucleo/repositorios/repositorio'
export { repos, operacoesS08b, comoAtor, definirGeradorId, definirModoAprovacao, ErroAprovacao, motivoDaPessoa, novoIdPadrao, registrarEvento, Repositorio, type Repos, type RegrasEntidade, SEM_ADMINISTRADOR } from '@/nucleo/repositorios'
export { escritoriosDeExemplo, escritorioDeExemplo } from '@/nucleo/semente'
export { configTimesheet, type ConfigTimesheet, type Parte } from '@/nucleo/repositorios/s06-timesheet'
export { atividadeTs } from '@/dados/timesheet-catalogo'
export { HOJE_TS } from '@/dados/timesheet-tempo'
export { catalogoServicos } from '@/dados/servicos-extras'

// 2. Novo do backend
export * from './alcada'
export * from './canonico'
export * from './cadeia'
export * from './contrato'
export * from './edicao'
export * from './erros'
export * from './ferramentas'
export * from './jobs'
export * from './leitura'
export * from './portais'
export * from './segredo'
export * from './ferramentas-entidade'
export * from './traducao'
