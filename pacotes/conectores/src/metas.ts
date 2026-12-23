import type { Ferramenta } from '@heild/processos'

/** Ferramentas da F4 que o catálogo do wireframe ainda não tem (API_INTERNA, seções 5 e 6). */
const tela = 'config.conectores'
export const metasConectores: Ferramenta[] = [
  { nome: 'conector.habilitar', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', tela },
  { nome: 'conector.pausar', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', tela },
  { nome: 'credencial.listar', modulo: 'plataforma', nivel: 'ler', setor: 'configuracoes', tela },
  { nome: 'credencial.desfazer_revogacao', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', tela },
  { nome: 'consumo.por_cliente', modulo: 'plataforma', nivel: 'ler', setor: 'configuracoes', tela },
  // O cliente cuida do próprio certificado pelo app dele; o recorte é a empresa dele (13.4).
  { nome: 'credencial.listar_minhas', modulo: 'plataforma', nivel: 'ler', setor: 'configuracoes', exposta_ao_cliente: true },
  { nome: 'credencial.vincular_minha', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', exposta_ao_cliente: true },
  { nome: 'credencial.revogar_minha', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', exposta_ao_cliente: true },
  { nome: 'credencial.desfazer_revogacao_minha', modulo: 'plataforma', nivel: 'executar', setor: 'configuracoes', exposta_ao_cliente: true },
]
