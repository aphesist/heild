import { atividadesInternas, catalogoTs, pacoteDaAtividade, rotuloAtividade } from '@/dados/timesheet-catalogo'
import { dh, diasUteis, HOJE_TS, somarDias, somarMeses } from '@/dados/timesheet-tempo'
import type { ConfiancaSessao, Fotografia, ItemConfirmacao, OrigemSessao, SessaoTrabalho } from '../../modelo/entidades'
import type { Cenario } from '../cenario'
import { opcional, recomecar, texto, valor } from './fin-bpo'

/**
 * Timesheet nos cenários do Lab: `itens` sessões no dia de quem abre (u1, a
 * Fernanda), `itens` itens a confirmar, contestações, sessões anômalas,
 * arquivos sem pessoa, tipos do core sem equivalente, calibrações, ausências,
 * portais e clientes na rentabilidade. A equipe cresce até 50 pessoas (o maior
 * escritório das personas), com poucos dias cada uma, para o banco caber na
 * memória. As horas seguem o relógio: a transformação genérica não consegue
 * manter início e fim coerentes.
 */

const EU = 'u1'
const MAX_PESSOAS = 50
const NOMES = ['Paulo Teixeira', 'Camila Rocha', 'Igor Menezes', 'Sofia Andrade', 'Tiago Barros', 'Larissa Campos', 'Murilo Freitas', 'Beatriz Nogueira', 'Diego Farias', 'Helena Prado']
const SETORES = ['fiscal', 'contabil', 'dp', 'societario', 'notas', 'gestao_atendimento', 'bpo_financeiro']
const ORIGENS: OrigemSessao[] = ['plataforma', 'core', 'extensao', 'artefato', 'confirmacao', 'manual']
const CONFIANCAS: ConfiancaSessao[] = ['automatica', 'automatica', 'confirmada', 'automatica', 'estimada', 'contestada']
const TIPOS_ITEM: ItemConfirmacao['tipo'][] = ['buraco', 'portal', 'artefato', 'conflito', 'sem_pista', 'nao_era_esta', 'sessao_longa', 'espera']
const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

export function cenarioTimesheet(foto: Fotografia, base: Fotografia, c: Cenario, escritorioId: string) {
  if (c.itens === undefined && !c.texto && !c.valores && !c.datas && !c.opcionais) return
  const n = c.itens ?? 8
  const add = recomecar(
    foto,
    base,
    escritorioId,
    ['custo_hora', 'vinculo_extensao', 'conector_core', 'portal_extensao'],
    ['sessao_trabalho', 'item_confirmacao', 'ausencia', 'pulso_portal', 'equivalencia_core', 'duracao_padrao', 'fechamento_timesheet'],
  )
  const clientes = foto.cliente.slice(0, n)
  const cliente = (i: number) => (i % 9 === 8 || !clientes.length ? null : clientes[i % clientes.length].id)

  // A equipe: as pessoas da semente e, nos volumes grandes, colegas novos (até 50), cada um num setor.
  const pessoas = foto.usuario.filter((u) => u.situacao === 'ativo').map((u) => u.id)
  if (n > pessoas.length) {
    const molde = foto.usuario.find((u) => u.papel === 'colaborador' && u.situacao === 'ativo') ?? foto.usuario[0]
    for (let i = pessoas.length; i < Math.min(n, MAX_PESSOAS); i++) {
      const id = `cn-u${i}`
      const nome = texto(c, `${NOMES[i % NOMES.length]}${i >= NOMES.length * 2 ? ` ${Math.floor(i / NOMES.length)}` : ''}`, i)
      foto.pessoa.push({ ...foto.pessoa[0], id: `pe-${id}`, nome, tipo: 'equipe' })
      foto.usuario.push({ ...molde, id, pessoa_id: `pe-${id}`, nome, email_login: `pessoa${i}@contabilandrade.com.br`, papel: 'colaborador', cargo: opcional(c, 'Analista') ?? undefined })
      foto.vinculo_setor.push({ ...foto.vinculo_setor[0], id: `vs-${id}`, usuario_id: id, setor_id: SETORES[i % SETORES.length], modo: 'execucao', vigente_ate: null })
      pessoas.push(id)
    }
  }
  if (!n) return

  let s = 0
  const sessao = (u: string, dia: string, de: number, dur: number, i: number, extra: Partial<SessaoTrabalho> = {}): SessaoTrabalho => {
    const at = i % 11 === 10 ? { id: atividadesInternas[i % atividadesInternas.length].id, setor: 'gestao_atendimento' } : catalogoTs[(i * 5) % catalogoTs.length]
    const cid = at.id.startsWith('INT-') ? null : cliente(i)
    const confianca = extra.confianca ?? CONFIANCAS[i % CONFIANCAS.length]
    const origem = extra.origem ?? ORIGENS[i % ORIGENS.length]
    return add('sessao_trabalho', {
      id: `cn-ss${s++}`,
      ator_tipo: 'pessoa',
      ator_id: u,
      usuario_dono_id: u,
      cliente_id: cid,
      setor_id: at.setor,
      atividade_id: at.id,
      rotulo: texto(c, rotuloAtividade(at.id), i),
      tarefa_id: null,
      conversa_id: origem === 'plataforma' && i % 4 === 0 ? `conversa-${cid ?? 'fila'}` : null,
      origem,
      inicio: dh(dia, hh(de)),
      fim: dh(dia, hh(Math.min(1439, de + dur))),
      confianca,
      evidencias: [texto(c, 'tarefa aberta na plataforma', i), `${2 + (i % 9)} ações na plataforma`],
      pacote: pacoteDaAtividade(at.id),
      fora_da_jornada: de < 480 || de + dur > 1080,
      descricao: origem === 'manual' ? opcional(c, texto(c, 'Ligação com o cliente sobre o alvará', i)) : null,
      faturavel: origem === 'manual' ? i % 2 === 0 : null,
      contestacao: confianca === 'contestada' ? contestacao(c, u, i, 'pendente') : null,
      ...(i % 7 === 3 ? { extras: { servico_extra: { descricao: 'Serviço fora do contrato (comanda digital)' } } } : {}),
      ...extra,
    })
  }

  // O meu dia: `itens` sessões das 8h às 20h, sem sobrepor. Com volume, blocos curtos, como num dia picado de verdade.
  const passo = Math.max(3, Math.floor(720 / (n + Math.min(n, 6))))
  for (let i = 0; i < n; i++) sessao(EU, HOJE_TS, 480 + i * passo, Math.max(3, Math.min(passo, 95) - (i % 5 === 4 && passo > 20 ? 12 : 0)), i, i === n - 1 ? { ao_vivo: true, confianca: 'automatica', contestacao: null } : {})
  // Os outros dias do mês e a equipe: três ou quatro blocos por dia.
  const dias = diasUteis('2026-11-02', somarDias(HOJE_TS, -1))
  pessoas.slice(0, Math.max(1, n)).forEach((u, p) => {
    dias.slice(p > 10 ? -4 : 0).forEach((dia, d) => {
      for (let k = 0; k < 3 + (p % 2); k++) sessao(u, dia, 485 + k * 135, 60 + ((p * 17 + d * 11 + k * 23) % 65), p * 3 + d * 5 + k, p % 9 === 7 ? { confianca: 'estimada', origem: 'artefato', contestacao: null } : {})
    })
    if (u !== EU) sessao(u, HOJE_TS, 500, 90, p, { contestacao: null, confianca: 'automatica' })
  })
  // Integrantes, em série separada.
  for (let i = 0; i < n; i++) {
    const setor = SETORES[i % SETORES.length]
    const trabalho = (u: string, dia: string) =>
      sessao(u, dia, 400 + ((i * 7) % 600), 3 + (i % 28), i, {
        ator_tipo: 'integrante',
        ator_id: `i-${setor.replace('gestao_', '').replace('bpo_financeiro', 'bpo')}`,
        setor_id: setor,
        origem: 'plataforma',
        confianca: 'automatica',
        contestacao: null,
        rotulo: texto(c, ['Preparou o PGDAS-D de 14 clientes do Simples', 'Classificou 412 linhas do extrato', 'Conferiu o ponto de outubro', 'Leu 6 caixas postais e abriu 1 tarefa'][i % 4], i),
        custo: { maquina_seg: c.valores === 'extremos' ? 359_940 : 180 + i * 20, centavos: Math.round(valor(c, i, 90)), passos: c.valores === 'extremos' ? 1_234_567 : 40 + i, poupadas_min: c.valores === 'extremos' ? 99_999 : 30 + i },
      })
    trabalho(EU, HOJE_TS)
    trabalho(pessoas[i % pessoas.length], dias[i % dias.length])
  }
  // Contestações e anomalias da equipe, com todas as situações e tipos.
  for (let i = 0; i < n; i++) {
    const dono = pessoas[1 + (i % Math.max(1, Math.min(n, pessoas.length) - 1))] ?? pessoas[1]
    const dia = dias[(i * 3) % dias.length]
    const status = (['pendente', 'aceita', 'pendente', 'recusada'] as const)[i % 4]
    sessao(dono, dia, 1085 + (i % 10) * 6, 5, i, { confianca: status === 'pendente' ? 'contestada' : 'automatica', contestacao: contestacao(c, dono, i, status) })
    const tipo = (['sessao_longa', 'dia_longo', 'sobreposta', 'sem_evento'] as const)[i % 4]
    sessao(dono, dia, 1150 + (i % 10) * 6, 5, i + 1, { confianca: 'automatica', contestacao: null, anomalia: { tipo, texto: texto(c, ['6h30 seguidas; nenhum evento depois das 15:40', 'Dia com 13h registradas', 'Sobreposta à conversa das 14:20 às 14:45', 'Tarefa aberta 2h sem nenhuma ação'][i % 4], i), revisada_em: i % 5 === 4 ? dh(HOJE_TS, '09:00') : null, ...(i % 5 === 4 ? { revisao: 'mantida' as const } : {}) } })
  }

  // Itens de confirmação: os meus dos últimos 7 dias, os sem pessoa e os resolvidos da equipe.
  const recentes = dias.slice(-4)
  for (let i = 0; i < n; i++) {
    const dia = c.datas === 'vencidas' ? recentes[0] : c.datas === 'hoje' ? HOJE_TS : [HOJE_TS, ...recentes][i % 5]
    const tipo = TIPOS_ITEM[i % TIPOS_ITEM.length]
    const at = catalogoTs[(i * 3) % catalogoTs.length]
    const de = 490 + ((i * 25) % 560)
    const semPista = tipo === 'sem_pista'
    const item = (id: string, extra: Partial<ItemConfirmacao>) =>
      add('item_confirmacao', {
        id,
        usuario_id: EU,
        setor_id: at.setor,
        dia,
        inicio: dh(dia, hh(de)),
        fim: tipo === 'artefato' ? null : dh(dia, hh(de + 12 + (i % 50))),
        tipo,
        texto: texto(c, { buraco: '45 min sem registro', portal: 'e-CAC com o CNPJ do cliente, sem tarefa aberta', artefato: 'Guia DAS emitida', conflito: 'A tarefa era de um cliente; o portal mostrou outro', sem_pista: 'Sem registro e sem pista', nao_era_esta: 'Você disse que não era esta tarefa', sessao_longa: '6h30 seguidas na mesma tarefa', espera: 'Entrou em espera às 14:10', foi_voce: '' }[tipo] || 'Item', i),
        pista: semPista ? '—' : texto(c, 'antes e depois: a mesma tarefa', i),
        sugestao: semPista ? null : { atividade_id: at.id, rotulo: at.rotulo, cliente_id: cliente(i), minutos: 12 + (i % 50), tarefa_id: null },
        alternativa_cliente_id: tipo === 'conflito' ? (clientes[(i + 1) % clientes.length]?.id ?? null) : null,
        situacao: i % 3 ? 'pendente' : 'marcado',
        expira_em: dh(somarDias(dia, 7), '23:59'),
        ...extra,
      })
    item(`cn-ic${i}`, {})
    item(`cn-if${i}`, { usuario_id: null, tipo: 'foi_voce', fim: null, situacao: i % 6 === 5 ? 'atribuido' : 'pendente', atribuido_a: i % 6 === 5 ? 'u2' : null, texto: texto(c, `Balancete de outubro salvo na pasta ${i + 1}`, i), pista: `${at.id} · sugestão: ${texto(c, 'João Pereira', i)}` })
    const dono = pessoas[i % pessoas.length]
    const antigo = dias[i % Math.max(1, dias.length - 4)]
    item(`cn-ir${i}`, { usuario_id: dono, dia: antigo, inicio: dh(antigo, '17:00'), fim: dh(antigo, '17:30'), tipo: 'buraco', situacao: (['confirmado', 'expirado', 'confirmado', 'descartado'] as const)[i % 4], resultado: i % 4 === 0 ? 'confirmado como sugerido' : null })
    const portal = ['e-CAC', 'Simples Nacional', 'eSocial', 'SEFAZ-SP', 'Prefeitura de Sorocaba'][i % 5]
    add('pulso_portal', { id: `cn-pp${i}`, usuario_id: EU, dia: HOJE_TS, portal: texto(c, i > 4 ? `${portal} ${i}` : portal, i), cliente_id: cliente(i), metodo: 'identificacao', minutos: c.valores === 'extremos' ? 1_440 : 3 + ((i * 7) % 70), primeiro: dh(HOJE_TS, '08:40'), ultimo: dh(HOJE_TS, '10:08') })
    add('equivalencia_core', { id: `cn-eq${i}`, core_sistema: ['Alterdata', 'Domínio', 'Contmatic'][i % 3], core_tipo_tarefa: texto(c, ['Conferência de retenções', 'Fechamento da folha', 'Entrega de SPED', 'Conciliar cartão'][i % 4], i), departamento: ['Fiscal', 'Pessoal', 'Contábil'][i % 3], ocorrencias: c.valores === 'extremos' ? 1_234_567 : 3 + i, sugestoes: [`${at.id} · ${at.rotulo}`, 'FIS-004 · Conferência', 'CTB-015 · Conciliação'].slice(0, 1 + (i % 3)), atividade_id: i % 4 === 3 ? at.id : null, situacao: (['sem_equivalente', 'sem_equivalente', 'nao_medido', 'equivalente'] as const)[i % 4] })
    if (i < pessoas.length) add('ausencia', { id: `cn-au${i}`, usuario_id: pessoas[i], tipo: (['ferias', 'licenca', 'atestado', 'folga', 'treinamento_externo'] as const)[i % 5], inicio: somarDias(HOJE_TS, -6 + (i % 14)), fim: somarDias(HOJE_TS, -2 + (i % 14)), registrada_por: EU, substituto_id: opcional(c, i % 2 ? 'u2' : null), observacao: opcional(c, texto(c, 'avisado com 30 dias', i)) ?? undefined })
  }
  catalogoTs.slice(0, n).forEach((at, i) => add('duracao_padrao', { id: `cn-dp${at.id}`, atividade_id: at.id, rotulo: texto(c, at.rotulo, i), catalogo_min: 15 + i, mediana_min: c.valores === 'extremos' ? 14_400 : 11 + i * 2, n: 12 + i, adotada_min: opcional(c, i % 3 === 2 ? 20 : null), origem: i % 3 === 2 ? 'calibracao' : 'catalogo' }))

  // Rentabilidade: os doze meses fechados de cada cliente, com margem boa, apertada e negativa.
  clientes.forEach((cli, i) => {
    for (let m = 1; m <= 12; m++) {
      const honorario = i % 8 === 7 ? null : valor(c, i, 1_800)
      const horas = c.valores === 'extremos' ? [9_999.9, 0, 0.1][i % 3] : +(2 + ((i * 7 + m * 3) % 40) / 4).toFixed(1)
      add('fechamento_timesheet', { id: `cn-ft${i}-${m}`, competencia: somarMeses(HOJE_TS.slice(0, 7), -m), cliente_id: cli.id, pacote: i % 6 === 5 ? 'bpo' : 'contabil', horas, horas_estimadas: +(horas * 0.12).toFixed(1), honorario, variaveis: valor(c, i + m, 40), custo_hora: 120 + (i % 5) * 60, marcos: i % 5 === 1 && m === 6 ? [texto(c, 'reajuste de 8%', i)] : [] })
    }
  })
}

function contestacao(c: Cenario, por: string, i: number, status: 'pendente' | 'aceita' | 'recusada'): NonNullable<SessaoTrabalho['contestacao']> {
  const motivo = (['cliente', 'tempo', 'nao_era_trabalho'] as const)[i % 3]
  return {
    por,
    em: dh('2026-11-17', '17:30'),
    motivo,
    correcao: motivo === 'cliente' ? texto(c, 'Clínica Sorriso Ltda', i) : motivo === 'tempo' ? '14:00–15:10' : 'descartar',
    nota: opcional(c, texto(c, 'Estava com a tarefa de um cliente aberta, mas trabalhei em outro.', i)) ?? undefined,
    status,
    confianca_antes: 'automatica',
    ...(status === 'pendente' ? {} : { decidido_por: EU, decidido_por_nome: 'Fernanda Lima', decidido_em: dh('2026-11-17', '18:00') }),
    ...(status === 'recusada' ? { motivo_recusa: texto(c, 'o horário bate com os eventos', i) } : {}),
  }
}
