import type { Ferramenta } from '@heild/processos'

const f = (nome: string, nivel: Ferramenta['nivel'], resto: Partial<Ferramenta> = {}): Ferramenta => ({ nome, modulo: 'painel', nivel, setor: 'notas', ...resto })

/** Ferramentas da API_INTERNA (seção 7.6) que o catálogo do wireframe ainda não tem. */
export const metasNotas: Ferramenta[] = [
  f('notas.capturar_agora', 'executar'),
  f('notas.verificar_completude', 'ler'),
  f('nota.listar_entradas', 'ler'),
  f('nota.listar_saidas', 'ler'),
  f('nota.obter', 'ler'),
  f('nota.listar_sem_conclusao', 'ler'),
  f('nota.marcar_nao_reconhecida', 'executar'),
  f('perfil_captura.obter', 'ler'),
  f('captura.saude', 'ler'),
  // Pode custar: integrante de leitura não gasta o dinheiro do escritório.
  f('cadastro.consultar_cnpj', 'executar', { setor: 'geral' }),
]
