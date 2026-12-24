import type { Citacao, ExtrasMensagem } from '@/dados/interna'
import type { Fotografia, MensagemInterna } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { montador } from '../comum'
import { opcional, texto } from './fin-bpo'

/**
 * Comunicação interna nos cenários do Lab: `itens` conversas pessoais e grupos
 * na lista, e no grupo do fechamento (`?conversaInterna=ci-s05-grupo-fechamento`)
 * `itens` mensagens com tudo o que uma bolha pode ter (fio, menção, citação,
 * anexo, áudio, integrante, linha do sistema, editada, fixada). A transformação
 * genérica repetia as mensagens sem ligar uma à outra.
 */

const EU = 'u1'
const GRUPO = 'ci-s05-grupo-fechamento'
const CANAIS = ['ci-geral', 'ci-fiscal']
const ASSUNTOS = ['Fechamento de novembro', 'Folha e 13º', 'Clientes novos', 'Reforma tributária', 'Plantão de sexta', 'Certificados vencendo']

export function cenarioInterna(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined && !c.texto && !c.valores && !c.datas && !c.opcionais) return
  const n = c.itens ?? 8
  const { foto: nova, add } = montador(escritorioId)
  const mesmo = <T extends object>(l: T) => ({ ...l, escritorio_id: escritorioId })
  // Os canais são estrutura (um por setor e o Geral) e o grupo da rota existe sempre; o resto da lista é o cenário.
  foto.conversa_interna = base.conversa_interna.filter((x) => x.tipo.startsWith('canal') || x.id === GRUPO).map((x) => ({ ...mesmo(x), ...(x.id === GRUPO ? { nome: texto(c, x.nome ?? 'Fechamento de novembro') } : {}) }))
  const ficam = new Set(foto.conversa_interna.map((x) => x.id))
  foto.participacao = base.participacao.filter((p) => ficam.has(p.conversa_interna_id)).map(mesmo)
  foto.mensagem_interna = []

  const agora = Date.now() - 20 * 60 * 1000
  const quando = (minutosAtras: number) => new Date(agora - minutosAtras * 60_000).toISOString()
  const colegas = foto.usuario.filter((u) => u.situacao === 'ativo' && u.id !== EU).map((u) => u.id)
  if (n) for (const u of colegas.slice(0, Math.max(3, n))) if (!foto.participacao.some((p) => p.conversa_interna_id === GRUPO && p.usuario_id === u)) add('participacao', { id: `cn-pa-g-${u}`, conversa_interna_id: GRUPO, usuario_id: u, entrou_em: quando(9_000) })

  const citacao = (i: number): Citacao[] => [{ tipo: 'cliente', id: 'c2', rotulo: texto(c, 'Padaria Pão Quente ME', i), cliente_id: 'c2' }, ...(i % 2 ? [{ tipo: 'tarefa' as const, id: 't1', rotulo: texto(c, 'Transmitir PGDAS-D 10/2026', i), cliente_id: 'c2', setor_id: 'fiscal' }] : [])]
  const extras = (i: number): ExtrasMensagem => {
    switch (i % 10) {
      case 1:
        return { citacoes: citacao(i) }
      case 2:
        return { anexos: Array.from({ length: 1 + (i % 4) }, (_, k) => ({ nome: c.texto === 'longo' || c.texto === 'sem-espaco' ? 'NFe35261112345678000190550010000088121000088120-controle-fechamento.xlsx' : `controle-fechamento-${k + 1}.xlsx`, tamanho: '48 KB', mime: 'application/vnd.ms-excel' })) }
      case 4:
        return { audio: { duracao_seg: 42, estado: (['pronta', 'transcrevendo', 'indisponivel'] as const)[i % 3], transcricao: texto(c, 'Pessoal, amanhã cedo eu chego mais tarde, tenho consulta.', i) } }
      case 5:
        return { ia: { setor: 'fiscal', nome: 'Fiscal', demonstracao: true } }
      case 6:
        return { mencoes: [{ tipo: 'pessoa', id: EU, rotulo: 'Fernanda Lima' }] }
      case 7:
        return { sistema: true }
      case 8:
        return { proposta: { titulo: texto(c, 'Cobrar o extrato de outubro da Padaria', i), setor: 'fiscal', cliente_id: 'c2', situacao: (['aberta', 'criada', 'recusada'] as const)[i % 3] } }
      default:
        return {}
    }
  }
  const corpo = (i: number) =>
    texto(c, ['Segue a planilha de controle. Cada um marca os seus clientes.', 'A Padaria Pão Quente ME ainda não mandou o extrato de outubro.', 'Anexei os controles.', 'Ok', 'Áudio', 'Olhei as tarefas do Fiscal: dois clientes ainda não mandaram o que falta.', '@Fernanda Lima, pode olhar até amanhã?', 'Bruno Costa saiu do grupo', 'Alguém cobra o extrato da Padaria até sexta?', 'Link da reunião: https://meet.google.com/abc-defg-hij'][i % 10], i)
  const mensagem = (id: string, conversa: string, i: number, atras: number, o: Partial<MensagemInterna> = {}) => {
    const ex = extras(i)
    const criado_em = quando(atras)
    add('mensagem_interna', {
      id,
      conversa_interna_id: conversa,
      autor_id: ex.ia ? 'i-fiscal' : i % 3 === 0 ? EU : (colegas[i % Math.max(1, Math.min(colegas.length, 12))] ?? EU),
      corpo: corpo(i),
      responde_a_id: null,
      fixada: false,
      versoes: i % 9 === 3 ? [{ corpo: 'Okk', ate: criado_em, por: EU }] : [],
      ...(i % 9 === 3 ? { editada_em: criado_em } : {}),
      criado_em,
      extras: ex as Record<string, unknown>,
      ...o,
    })
  }

  for (let i = 0; i < n; i++) {
    // Uma a cada cinco respostas abre fio na segunda mensagem; as outras seguem na conversa.
    mensagem(`cn-mg${i}`, GRUPO, i, (n - i) * 37, { fixada: i === 1, responde_a_id: i > 2 && i % 5 === 3 ? 'cn-mg1' : null })
    for (const canal of CANAIS) if (i < 50) mensagem(`cn-m-${canal}-${i}`, canal, i + 1, (n - i) * 53)
    const id = `cn-ci${i}`
    const grupo = i % 2 === 0
    add('conversa_interna', { id, tipo: grupo ? 'grupo' : 'pessoal', ...(grupo ? { nome: texto(c, `${ASSUNTOS[i % ASSUNTOS.length]}${i > 11 ? ` ${i}` : ''}`, i) } : {}), criada_por: opcional(c, EU), criado_em: quando(9_000 - i) })
    const outros = grupo ? colegas.slice(0, 2 + (i % 5)) : [colegas[Math.floor(i / 2) % colegas.length]]
    for (const u of [EU, ...outros]) add('participacao', { id: `cn-pa${i}-${u}`, conversa_interna_id: id, usuario_id: u, entrou_em: quando(9_000 - i) })
    // Algumas conversas sem mensagem nenhuma: é um estado real (acabou de criar).
    if (i % 7 !== 6) for (let k = 0; k < 1 + (i % 3); k++) mensagem(`cn-mc${i}-${k}`, id, i + k, i * 95 + (3 - k) * 4)
  }
  for (const t of ['conversa_interna', 'participacao', 'mensagem_interna'] as const) (foto[t] as object[]).push(...nova[t])
}
