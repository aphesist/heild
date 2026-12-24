import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { marcaDaLinha } from '../src/executor/sincronizar.ts'
import { podeLerLinha } from '@heild/dominio'
import { carregarPerfil } from '../src/auth/sessao.ts'
import { noEscritorio, sqlApi } from '../src/banco/pg.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * Sigilo na leitura (BE-SYNC). O dado financeiro do escritório é do Administrador e do Gestor
 * com o setor Financeiro; o Membro só recebe a aba que uma exceção na conta dele libera
 * (09, R8 e 10.6). O honorário do BPO e a margem seguem a mesma regra (10, 5.4), e o tempo de
 * cada pessoa é dela, do Gestor e do Administrador (05, 8.1). Tudo pelo `sincronizar`, que é o
 * que o navegador de cada conta recebe.
 */

const app = api()
const ESC = 'esc-andrade'
type Foto = { tabelas: Record<string, Record<string, any>[]>; removidas: { tabela: string; marca: string; versao: number }[]; versao: number }
const sinc = async (t: string, q = ''): Promise<Foto> => {
  const r = await app.inject({ method: 'GET', url: `/v1/sincronizar${q}`, headers: { authorization: `Bearer ${t}` } })
  expect(r.statusCode).toBe(200)
  return r.json()
}
/** Um login por conta no arquivo: a entrada de demonstração tem limite por minuto. */
const tokens = new Map<string, Promise<string>>()
const conta = (usuario_id: string) => {
  if (!tokens.has(usuario_id)) tokens.set(usuario_id, entrar(app, { escritorio_id: ESC, usuario_id }))
  return tokens.get(usuario_id)!
}

const CONTRATOS = ['contrato_honorarios', 'item_contrato', 'aditivo', 'item_tabela_avulsos', 'servico_avulso', 'despesa_adiantada']
const COBRANCAS = ['lote_faturamento', 'cobranca', 'parcela', 'recebimento', 'nota_servico_escritorio']
const PAGAR = ['conta_pagar']
const CONCILIACAO = ['conta_bancaria', 'lancamento', 'regra_categorizacao']
const GERAL = ['cenario_caixa', 'centro_custo', 'categoria_gerencial', 'politica_financeira']
const RESULTADO = ['fechamento_financeiro', 'custo_hora', 'fechamento_timesheet']
const FINANCEIRO = [...CONTRATOS, ...COBRANCAS, ...PAGAR, ...CONCILIACAO, ...GERAL, ...RESULTADO]
const comLinha = (f: Foto, tabelas: string[]) => tabelas.filter((t) => f.tabelas[t].length > 0)

/** Muda o banco só durante o caso (vínculo, exceção, carteira) e desfaz no fim. */
async function durante(preparar: () => Promise<unknown>, desfazer: () => Promise<unknown>, caso: () => Promise<void>) {
  await preparar()
  try {
    await caso()
  } finally {
    await desfazer()
  }
}
/** Financeiro e cartão não aceitam DELETE (09, 3.3; Fundações R7): a linha do teste sai como na restauração, sem os gatilhos. */
const apagar = (tabela: string, id: string) =>
  banco().begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`delete from ${tx(tabela)} where escritorio_id = ${ESC} and id = ${id}`
  })
const comVinculo = (usuario: string, modo: string, caso: () => Promise<void>) =>
  durante(
    () => banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-teste-sigilo', ${usuario}, 'financeiro_escritorio', ${modo}, '2026-01-01')`,
    () => banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-teste-sigilo'`,
    caso,
  )
const comExcecao = (usuario: string, tela: string, nivel: string, caso: () => Promise<void>) =>
  durante(
    () => banco()`insert into excecao_tela (escritorio_id, id, usuario_id, tela_ou_ferramenta, efeito, nivel_max, motivo, vigente_de) values (${ESC}, 'x-teste-sigilo', ${usuario}, ${tela}, 'liberar', ${nivel}, 'teste', '2026-01-01')`,
    () => banco()`delete from excecao_tela where escritorio_id = ${ESC} and id = 'x-teste-sigilo'`,
    caso,
  )

let adm: string
let carteiraAntes: boolean
beforeAll(async () => {
  adm = await conta('u1')
  // A demonstração pode vir com a carteira ligada: aqui ela só liga no caso que a testa.
  carteiraAntes = (await banco()`select carteira_ligada from escritorio where id = ${ESC}`)[0].carteira_ligada
  await banco()`update escritorio set carteira_ligada = false where id = ${ESC}`
})
afterAll(async () => {
  await banco()`update escritorio set carteira_ligada = ${carteiraAntes} where id = ${ESC}`
  await app.close()
})

describe('Financeiro do escritório', () => {
  it('o Administrador recebe todas as tabelas (há o que esconder)', async () => {
    expect(comLinha(await sinc(adm), FINANCEIRO)).toEqual(FINANCEIRO)
  })

  it('o Colaborador do Fiscal com o cliente na carteira não recebe nenhum valor do escritório', async () => {
    const sql = banco()
    await durante(
      async () => {
        await sql`update escritorio set carteira_ligada = true where id = ${ESC}`
        await sql`insert into carteira_cliente (escritorio_id, id, usuario_id, cliente_id) select ${ESC}, 'cc-sigilo-' || id, 'u7', id from cliente where escritorio_id = ${ESC} and id in ('c1', 'c2', 'c3') and not exists (select 1 from carteira_cliente c where c.escritorio_id = ${ESC} and c.usuario_id = 'u7' and c.cliente_id = cliente.id)`
      },
      async () => {
        await sql`delete from carteira_cliente where escritorio_id = ${ESC} and id like 'cc-sigilo-%'`
        await sql`update escritorio set carteira_ligada = false where id = ${ESC}`
      },
      async () => {
        const f = await sinc(await conta('u7'))
        expect(f.tabelas.cliente.map((c) => c.id)).toEqual(expect.arrayContaining(['c1', 'c2', 'c3']))
        expect(comLinha(f, FINANCEIRO)).toEqual([])
      },
    )
  })

  it('nem com a carteira desligada, nem o Membro de outro setor, nem o Gestor sem o Financeiro', async () => {
    for (const u of ['u7', 'u3', 'u4']) expect(comLinha(await sinc(await conta(u)), FINANCEIRO), u).toEqual([])
    // A Gestora do BPO lê o custo e o fechamento do timesheet (decisão de 15/11/2026), e nada do Financeiro.
    expect(comLinha(await sinc(await conta('u8')), FINANCEIRO)).toEqual(['custo_hora', 'fechamento_timesheet'])
  })

  it('o Gestor com o setor Financeiro recebe tudo; o Membro com o setor só em execução, nada', async () => {
    await comVinculo('u8', 'gestao', async () => expect(comLinha(await sinc(await conta('u8')), FINANCEIRO)).toEqual(FINANCEIRO))
    await comVinculo('u7', 'execucao', async () => expect(comLinha(await sinc(await conta('u7')), FINANCEIRO)).toEqual([]))
  })

  it('a exceção por tela libera a aba, com as tabelas de apoio, e só ela', async () => {
    const apoio = ['centro_custo', 'categoria_gerencial', 'politica_financeira']
    const recebe = async (u: string) => comLinha(await sinc(await conta(u)), FINANCEIRO).filter((t) => !['custo_hora', 'fechamento_timesheet'].includes(t)).sort()
    // João já tem, na demonstração, `aba.financeiro.honorarios` em leitura (o nome antigo da aba Contratos).
    expect(await recebe('u2')).toEqual([...CONTRATOS, ...apoio].sort())
    await comExcecao('u7', 'aba.financeiro.contratos', 'ler', async () => expect(await recebe('u7')).toEqual([...CONTRATOS, ...apoio].sort()))
    await comExcecao('u7', 'aba.financeiro.cobrancas', 'executar', async () => expect(await recebe('u7')).toEqual([...COBRANCAS, ...apoio].sort()))
    await comExcecao('u7', 'aba.financeiro.contas_pagar', 'ler', async () => expect(await recebe('u7')).toEqual([...PAGAR, ...apoio].sort()))
    await comExcecao('u7', 'aba.financeiro.conciliacao', 'ler', async () => expect(await recebe('u7')).toEqual([...CONCILIACAO, ...apoio].sort()))
    // Resultado não se libera por exceção (09, 10.6 e P5).
    await comExcecao('u7', 'aba.financeiro.resultado', 'executar', async () => expect(await recebe('u7')).toEqual([]))
  })

  it('o que é do caixa da empresa do BPO (titular empresa) segue o setor do BPO, não o Financeiro', async () => {
    const [b] = await banco()`select cliente_id from bpo_perfil where escritorio_id = ${ESC} order by id limit 1`
    await durante(
      () => banco()`insert into conta_pagar (escritorio_id, id, titular_tipo, titular_cliente_id, fornecedor, valor, vencimento, competencia, origem, categoria, situacao) select ${ESC}, 'cp-teste-sigilo', 'empresa', ${b.cliente_id}, 'Fornecedor da empresa', 10, vencimento, competencia, origem, categoria, situacao from conta_pagar where escritorio_id = ${ESC} limit 1`,
      () => apagar('conta_pagar', 'cp-teste-sigilo'),
      async () => {
        expect((await sinc(await conta('u8'))).tabelas.conta_pagar.map((c) => c.id)).toEqual(['cp-teste-sigilo'])
        expect((await sinc(await conta('u7'))).tabelas.conta_pagar).toEqual([])
      },
    )
  })

  it('o cartão, o evento e a conversa do integrante do Financeiro não levam o valor por outro caminho', async () => {
    const sql = banco()
    const rafael = await conta('u7')
    await durante(
      async () => {
        await sql`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pedido_por_id, pode_aprovar, status) values (${ESC}, 'ca-teste-sigilo', 'contrato.aditar', '{"valor": 4736}', 'Reajustar para R$ 4.736', 'integrante', 'i-financeiro', '{}', 'pendente')`
      },
      () => apagar('cartao_aprovacao', 'ca-teste-sigilo'),
      async () => {
        const f = await sinc(rafael)
        expect(f.tabelas.cartao_aprovacao.map((c) => c.id)).not.toContain('ca-teste-sigilo')
        expect((await ferramenta(app, rafael, 'aprovacao.listar', {})).corpo.dados.linhas.map((c: { id: string }) => c.id)).not.toContain('ca-teste-sigilo')
        expect((await sinc(adm)).tabelas.cartao_aprovacao.map((c) => c.id)).toContain('ca-teste-sigilo')
        const doTime = (x: Foto) => x.tabelas.mensagem_integrante.filter((m) => m.sessao_chave === 'time:i-financeiro').length
        expect(doTime(f)).toBe(0)
        expect(doTime(await sinc(adm))).toBeGreaterThan(0)
      },
    )
    // O aditivo feito pelo Administrador vira evento do cliente: a linha do tempo do Fiscal não o mostra.
    const [c] = await sql`select id, cliente_id, versao_linha from contrato_honorarios where escritorio_id = ${ESC} order by id limit 1`
    const r = await app.inject({ method: 'POST', url: '/v1/operacoes', headers: { authorization: `Bearer ${adm}`, 'idempotency-key': `sigilo-${Date.now()}` }, payload: { comando: { tipo: 'operacao', operacao: 'contratosHonorarios.atualizar', argumentos: [c.id, { dia_vencimento: 7 }] } } })
    expect(r.statusCode, r.body).toBe(200)
    const eventos = async (t: string) => (await ferramenta(app, t, 'evento.listar', { cliente_id: c.cliente_id, resultado_ref: c.id, so_linha_do_tempo: false })).corpo.dados.linhas.length
    expect(await eventos(adm)).toBeGreaterThan(0)
    expect(await eventos(rafael)).toBe(0)
  })

  it('no delta, a linha do Financeiro que mudou não chega: vem só como removida', async () => {
    const rafael = await conta('u7')
    const { versao } = await sinc(rafael)
    const [c] = await banco()`update cobranca set atualizado_em = now() where escritorio_id = ${ESC} and id = (select id from cobranca where escritorio_id = ${ESC} order by id limit 1) returning id`
    const f = await sinc(rafael, `?desde=${versao}`)
    expect(f.tabelas.cobranca).toEqual([])
    expect(f.removidas).toContainEqual({ tabela: 'cobranca', marca: marcaDaLinha('cobranca', c.id), versao: expect.any(Number) })
    expect(JSON.stringify(f)).not.toContain(c.id)
  })
})

describe('BPO: honorário e margem', () => {
  it('o Membro do BPO vê a empresa sem o honorário; a Gestora vê o honorário sem a margem; o Administrador vê os dois', async () => {
    const vinculo = 'vs-teste-bpo'
    await durante(
      () => banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, ${vinculo}, 'u7', 'bpo_financeiro', 'execucao', '2026-01-01')`,
      () => banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = ${vinculo}`,
      async () => {
        const membro = await sinc(await conta('u7'))
        const gestora = await sinc(await conta('u8'))
        const tudo = await sinc(adm)
        expect(membro.tabelas.bpo_perfil.length).toBe(tudo.tabelas.bpo_perfil.length)
        expect(tudo.tabelas.bpo_perfil.some((p) => p.honorario > 0)).toBe(true)
        expect(membro.tabelas.bpo_perfil.every((p) => p.honorario === null)).toBe(true)
        expect(gestora.tabelas.bpo_perfil).toEqual(tudo.tabelas.bpo_perfil)
        expect(membro.tabelas.subinquilino.every((s) => s.honorario_mes === null && s.margem === null)).toBe(true)
        expect(gestora.tabelas.subinquilino.some((s) => s.honorario_mes > 0)).toBe(true)
        expect(gestora.tabelas.subinquilino.every((s) => s.margem === null)).toBe(true)
        expect(tudo.tabelas.subinquilino.some((s) => s.margem > 0)).toBe(true)
        expect(membro.tabelas.bpo_volume.every((v) => v.extra_valor === null)).toBe(true)
        // A resposta da escrita do Membro também não devolve o campo.
        const v = tudo.tabelas.bpo_volume[0]
        const r = await operacao(app, await conta('u7'), { tipo: 'operacao', operacao: 'bpo.volumes.atualizar', argumentos: [v.id, { contestacoes: [...v.contestacoes, { id: `ct-${Date.now()}`, unidade: 'documentos', quantidade: 1, motivo: 'teste do sigilo', por: 'Rafael Nunes', situacao: 'aberta' }] }] })
        expect(r.status, JSON.stringify(r.corpo)).toBe(200)
        expect(r.corpo.linhas.bpo_volume.map((x: { extra_valor: unknown }) => x.extra_valor)).toEqual([null])
      },
    )
  })
})

describe('CRM: a conversa é do setor (04, 10.1)', () => {
  it('a mensagem segue a conversa dela, também quando chega no delta', async () => {
    const tudo = await sinc(adm)
    const rafael = await conta('u7')
    const f = await sinc(rafael)
    const dele = new Set(f.tabelas.conversa.map((c) => c.id))
    expect(dele.size).toBeLessThan(tudo.tabelas.conversa.length)
    expect(f.tabelas.mensagem.length).toBeGreaterThan(0)
    expect(f.tabelas.mensagem.map((m) => m.id).sort()).toEqual(tudo.tabelas.mensagem.filter((m) => dele.has(m.conversa_id)).map((m) => m.id).sort())
    const alheia = tudo.tabelas.mensagem.find((m) => !dele.has(m.conversa_id))!
    await banco()`update mensagem set atualizado_em = now() where escritorio_id = ${ESC} and id = ${alheia.id}`
    const d = await sinc(rafael, `?desde=${f.versao}`)
    expect(d.tabelas.mensagem.map((m) => m.id)).not.toContain(alheia.id)
  })

  it('a conversa chega a quem tem o setor dela, e à pessoa do cliente só a dela', async () => {
    const tudo = (await sinc(adm)).tabelas.conversa
    const setores = (await banco()`select setor_id from vinculo_setor where escritorio_id = ${ESC} and usuario_id = 'u7' and vigente_ate is null`).map((v) => v.setor_id)
    const f = (await sinc(await conta('u7'))).tabelas.conversa
    expect(f.map((c) => c.id).sort()).toEqual(tudo.filter((c) => setores.includes(c.setor_id)).map((c) => c.id).sort())
    const cliente = await sinc(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' }))
    expect(cliente.tabelas.conversa.every((c) => c.cliente_id === 'c1')).toBe(true)
  })

  it('a conversa que troca de setor leva as mensagens ao novo e as tira do antigo no delta', async () => {
    const [cv] = await banco()`select c.id, c.setor_id from conversa c where c.escritorio_id = ${ESC} and c.setor_id = 'gestao_atendimento' and exists (select 1 from mensagem m where m.escritorio_id = c.escritorio_id and m.conversa_id = c.id) limit 1`
    const ids = (await banco()`select id from mensagem where escritorio_id = ${ESC} and conversa_id = ${cv.id} order by id`).map((m) => m.id)
    const [atendimento, fiscal] = [await conta('u4'), await conta('u7')]
    const antes = (await sinc(fiscal)).versao
    expect((await sinc(atendimento)).tabelas.mensagem.filter((m) => m.conversa_id === cv.id).length).toBe(ids.length)
    await durante(
      () => banco()`update conversa set setor_id = 'fiscal' where escritorio_id = ${ESC} and id = ${cv.id}`,
      () => banco()`update conversa set setor_id = ${cv.setor_id} where escritorio_id = ${ESC} and id = ${cv.id}`,
      async () => {
        const novo = await sinc(fiscal, `?desde=${antes}`)
        expect(novo.tabelas.mensagem.filter((m) => m.conversa_id === cv.id).map((m) => m.id).sort()).toEqual(ids)
        const velho = await sinc(atendimento, `?desde=${antes}`)
        expect(velho.tabelas.mensagem.filter((m) => m.conversa_id === cv.id)).toEqual([])
        expect(velho.removidas.filter((x) => x.tabela === 'mensagem').map((x) => x.marca)).toEqual(expect.arrayContaining(ids.map((id) => marcaDaLinha('mensagem', id))))
      },
    )
  })

  it('a conversa sem setor está na triagem: só Gestão e Atendimento e o Administrador', async () => {
    const semSetor = { id: 'cv-triagem', setor_id: null, cliente_id: null } as never
    const le = async (u: string) => {
      const perfil = await noEscritorio(sqlApi(), { sub: u, escritorio_id: ESC }, (tx) => carregarPerfil(tx, u))
      return podeLerLinha({ ctx: { ator: { tipo: 'pessoa', perfil: perfil! }, origem: 'tela' } }, 'conversa', semSetor)
    }
    expect([await le('u1'), await le('u4'), await le('u7')]).toEqual([true, true, false])
  })

  it('transferida: o destino lê o histórico da origem; a origem fica com o que já tinha e não lê o que veio depois', async () => {
    const [cv] = await banco()`select c.id from conversa c where c.escritorio_id = ${ESC} and c.setor_id = 'gestao_atendimento' and exists (select 1 from mensagem m where m.escritorio_id = c.escritorio_id and m.conversa_id = c.id) limit 1`
    const [atendimento, fiscal] = [await conta('u4'), await conta('u7')]
    const desde = (await sinc(fiscal)).versao
    const daOrigem = (await sinc(atendimento)).tabelas.mensagem.filter((m) => m.conversa_id === cv.id).map((m) => m.id).sort()
    const nova = `cv-teste-${Date.now()}`
    await durante(
      async () => {
        await banco()`insert into conversa (escritorio_id, id, cliente_id, setor_id, status, canal_resposta_atual, conversa_anterior_id, ultima_mensagem_em) select escritorio_id, ${nova}, cliente_id, 'fiscal', 'nova', canal_resposta_atual, id, now() from conversa where escritorio_id = ${ESC} and id = ${cv.id}`
        await banco()`insert into mensagem (escritorio_id, id, conversa_id, direcao, canal, autor_tipo, corpo, origem_externa) values (${ESC}, ${`${nova}-m`}, ${nova}, 'entrada', 'whatsapp', 'pessoa', 'Depois da transferência', true)`
      },
      async () => {
        await apagar('mensagem', `${nova}-m`)
        await apagar('conversa', nova)
      },
      async () => {
        for (const q of ['', `?desde=${desde}`]) {
          const d = await sinc(fiscal, q)
          expect(d.tabelas.conversa.map((c) => c.id), q).toEqual(expect.arrayContaining([cv.id, nova]))
          expect(d.tabelas.mensagem.filter((m) => m.conversa_id === cv.id).map((m) => m.id).sort(), q).toEqual(daOrigem)
          expect(d.tabelas.mensagem.some((m) => m.conversa_id === nova), q).toBe(true)
        }
        const o = await sinc(atendimento)
        expect(o.tabelas.mensagem.filter((m) => m.conversa_id === cv.id).map((m) => m.id).sort()).toEqual(daOrigem)
        expect(o.tabelas.conversa.some((c) => c.id === nova) || o.tabelas.mensagem.some((m) => m.conversa_id === nova)).toBe(false)
      },
    )
  })

  it('transferida e depois reaberta e encerrada na origem: o destino continua lendo o histórico', async () => {
    const [antiga, nova] = [`cv-elo-a-${Date.now()}`, `cv-elo-b-${Date.now()}`]
    const fiscal = await conta('u7')
    const criar = (id: string, setor: string, status: string, motivo: string | null, anterior: string | null) =>
      banco()`insert into conversa (escritorio_id, id, cliente_id, setor_id, status, motivo_resolucao, canal_resposta_atual, conversa_anterior_id, ultima_mensagem_em) values (${ESC}, ${id}, 'c1', ${setor}, ${status}, ${motivo}, 'chat_app', ${anterior}, now())`
    await durante(
      async () => {
        await criar(antiga, 'dp', 'resolvida', 'transferida', null)
        await criar(nova, 'fiscal', 'nova', null, antiga)
        await banco()`update conversa set motivo_resolucao = 'atendida' where escritorio_id = ${ESC} and id = ${antiga}`
      },
      async () => {
        await apagar('conversa', nova)
        await apagar('conversa', antiga)
      },
      async () => expect((await sinc(fiscal)).tabelas.conversa.map((c) => c.id)).toEqual(expect.arrayContaining([antiga, nova])),
    )
  })

  it('ligar a própria conversa à de outro setor não abre o histórico dela', async () => {
    const fiscal = await conta('u7')
    const [cv] = await banco()`select id from conversa where escritorio_id = ${ESC} and setor_id = 'dp' limit 1`
    const linha = { id: `cv-forjada-${Date.now()}`, setor_id: 'fiscal', status: 'nova', canal_resposta_atual: 'whatsapp', etiquetas: [], conversa_anterior_id: cv.id, ultima_mensagem_em: new Date().toISOString() }
    const r = await operacao(app, fiscal, { tipo: 'operacao', operacao: 'conversas.criar', argumentos: [linha] })
    expect([r.status, r.corpo.codigo]).toEqual([422, 'NAO_ENCONTRADO'])
    expect((await sinc(fiscal)).tabelas.conversa.some((c) => c.id === cv.id)).toBe(false)
  })

  it('o lead é só de Gestão e Atendimento', async () => {
    await durante(
      () => banco()`insert into lead (escritorio_id, id, pessoa_id, empresa_nome, etapa, origem) select ${ESC}, 'l-teste-sigilo', id, 'Empresa nova', 'lead', 'site' from pessoa where escritorio_id = ${ESC} limit 1`,
      () => apagar('lead', 'l-teste-sigilo'),
      async () => {
        const le = async (u: string) => (await sinc(await conta(u))).tabelas.lead.map((l) => l.id)
        expect(await le('u1')).toEqual(['l-teste-sigilo'])
        expect(await le('u4')).toEqual(['l-teste-sigilo']) // Bruno tem Gestão e Atendimento
        expect(await le('u7')).toEqual([])
      },
    )
  })
})

describe('App do cliente: nada interno do escritório', () => {
  it('da tarefa, só o pedido dele e o que se espera dele, sem descrição, responsável nem anotação', async () => {
    const id = `tk-teste-${Date.now()}`
    const outra = `${id}-interna`
    const orgao = `${id}-orgao`
    await durante(
      () => banco()`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, descricao, origem, quem_conclui, status, status_desde, prioridade, risco, extras, aguardando_detalhe) values
        (${ESC}, ${id}, 'c1', 'dp', 'DP-027', 'Férias do João', 'SEGREDO: cliente reclama de tudo', 'pedido_cliente', 'pessoa', 'a_fazer', now(), 'normal', false, ${banco().json({ pedido: { tipo: 'ferias', nota: 'SEGREDO' }, responsavel_nome: 'SEGREDO' })}, null),
        (${ESC}, ${outra}, 'c1', 'fiscal', 'FIS-009', 'SEGREDO: revisar erro nosso', null, 'pessoa', 'pessoa', 'a_fazer', now(), 'normal', false, null, null),
        (${ESC}, ${orgao}, 'c1', 'fiscal', 'FIS-009', 'SEGREDO: protocolo na Receita', null, 'pessoa', 'pessoa', 'a_fazer', now(), 'normal', false, null, '{"orgao":"Receita"}')`,
      async () => {
        await apagar('tarefa', id)
        await apagar('tarefa', outra)
        await apagar('tarefa', orgao)
      },
      async () => {
        const token = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
        for (const q of ['', '?desde=0']) {
          const f = await sinc(token, q)
          expect(JSON.stringify(f.tabelas), q).not.toContain('SEGREDO')
          const t = f.tabelas.tarefa.find((x) => x.id === id)!
          expect(t).toMatchObject({ titulo: 'Férias do João', status: 'a_fazer', extras: { pedido: { tipo: 'ferias' } } })
          for (const c of ['descricao', 'responsavel_id', 'cancelada_motivo', 'risco', 'prioridade']) expect(t, c).not.toHaveProperty(c)
          expect(t.checklist ?? []).toEqual([])
          expect(f.tabelas.tarefa.some((x) => x.id === outra)).toBe(false)
          expect(f.tabelas.tarefa.every((x) => x.origem === 'pedido_cliente' || x.status === 'aguardando_cliente' || x.aguardando_detalhe)).toBe(true)
          expect(f.tabelas.tarefa.some((x) => x.id === orgao), 'protocolo de órgão não é pendência dele').toBe(false)
        }
        // Pela ferramenta de leitura ele nem entra; a que abrir para ele já passa por `projetarLinha`.
        expect((await ferramenta(app, token, 'tarefa.listar', { visao: 'tela' })).corpo.codigo).toBe('FORA_DO_APP_CLIENTE')
      },
    )
  })

  it('nem o resumo da conversa, a fila interna do BPO, a régua de cobrança ou `extras`', async () => {
    const clientes = (await banco()`select distinct cliente_id from bpo_item_fila where escritorio_id = ${ESC} and visibilidade <> 'compartilhada'`).map((c) => c.cliente_id)
    expect(clientes.length).toBeGreaterThan(0)
    const f = await sinc(await entrar(app, { escritorio_id: ESC, cliente_id: clientes[0] }))
    expect(f.tabelas.bpo_item_fila.every((x) => x.visibilidade === 'compartilhada')).toBe(true)
    for (const c of f.tabelas.conversa) expect([c.resumo, c.etiquetas ?? [], c.responsavel_id]).toEqual([undefined, [], undefined])
    for (const c of f.tabelas.cobranca) expect([c.historico ?? [], c.regua_etapa, c.regua_pausa_motivo, c.motivo]).toEqual([[], undefined, undefined, undefined])
    // Nem como o escritório está configurado, o integrante por dentro ou onde o arquivo mora.
    for (const e of f.tabelas.escritorio) expect(e.configuracao).toEqual({})
    expect(f.tabelas.integrante ?? []).toEqual([])
    for (const d of f.tabelas.documento ?? []) expect([d.caminho, d.backend_id]).toEqual([undefined, undefined])
    for (const [t, linhas] of Object.entries(f.tabelas)) if (t !== 'tarefa') expect(linhas.filter((l) => l.extras && !Object.keys(l.extras).every((k) => ({ documento: ['area'], bpo_volume: ['extrato_enviado_em', 'prazo_contestacao'], bpo_alcada: ['modo_pagamento', 'teto_m2'] } as Record<string, string[]>)[t]?.includes(k))), t).toEqual([])
  })
})

describe('o honorário na versão do perfil', () => {
  it('não chega a quem só tem a carteira, e a versão nova que essa pessoa cria não o apaga', async () => {
    const [v] = await banco()`select id, cliente_id from versao_perfil where escritorio_id = ${ESC} and cliente_id = 'c1' order by vigente_de desc limit 1`
    const honorario = { valor: 1234, vencimento: 10 }
    await banco()`update versao_perfil set honorario = ${banco().json(honorario)} where escritorio_id = ${ESC} and id = ${v.id}`
    const de = async (t: string) => (await sinc(t)).tabelas.versao_perfil.find((x) => x.id === v.id)
    const daEquipe = await de(await conta('u7'))
    expect(daEquipe).toBeDefined()
    expect(daEquipe!.honorario).toBeNull()
    expect((await de(adm))!.honorario).toEqual(honorario)
    expect((await de(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })))).not.toHaveProperty('honorario')
    const r = await ferramenta(app, await conta('u7'), 'versao_perfil.criar', { id: 'vp-teste-nova', cliente_id: 'c1', vigente_de: '2026-12-20', regime: daEquipe!.regime, uf: daEquipe!.uf, cnaes: daEquipe!.cnaes ?? [], servicos_contratados: daEquipe!.servicos_contratados ?? [], fonte: 'manual', motivo_versao: 'Teste' })
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    expect(r.corpo.linhas.versao_perfil[0].honorario).toBeNull()
    expect((await banco()`select honorario from versao_perfil where escritorio_id = ${ESC} and id = 'vp-teste-nova'`)[0].honorario).toEqual(honorario)
  })
})

describe('App do cliente: o que ainda está em preparo', () => {
  it('o documento não liberado e a cobrança em rascunho não chegam; os liberados, sim', async () => {
    const [d] = await banco()`select d.id, d.cliente_id, d.visivel_ao_cliente from documento d where d.escritorio_id = ${ESC} and d.enviado_por_tipo is distinct from 'pessoa' and d.origem <> 'upload_cliente_app'
      and exists (select 1 from cobranca c where c.escritorio_id = d.escritorio_id and c.cliente_id = d.cliente_id) order by d.id limit 1`
    const [c] = await banco()`select id, situacao from cobranca where escritorio_id = ${ESC} and cliente_id = ${d.cliente_id} order by id limit 1`
    const token = await entrar(app, { escritorio_id: ESC, cliente_id: d.cliente_id })
    const recebe = async () => {
      const { tabelas } = await sinc(token)
      return [tabelas.documento.some((x) => x.id === d.id), tabelas.cobranca.some((x) => x.id === c.id)]
    }
    const por = (visivel: boolean, situacao: string) =>
      banco().begin(async (tx) => {
        await tx`set local session_replication_role = replica`
        await tx`update documento set visivel_ao_cliente = ${visivel} where escritorio_id = ${ESC} and id = ${d.id}`
        await tx`update cobranca set situacao = ${situacao} where escritorio_id = ${ESC} and id = ${c.id}`
      })
    await durante(
      () => por(false, 'rascunho'),
      () => por(d.visivel_ao_cliente, c.situacao),
      async () => {
        expect(await recebe()).toEqual([false, false])
        await por(true, 'emitida')
        expect(await recebe()).toEqual([true, true])
      },
    )
  })
})

describe('Timesheet: o tempo é da pessoa', () => {
  it('o Membro só recebe o próprio portal, extensão e ausência; o Gestor e o Administrador recebem os da equipe', async () => {
    const f = await sinc(await conta('u7'))
    const tudo = await sinc(adm)
    for (const t of ['sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'vinculo_extensao', 'ausencia']) {
      expect(tudo.tabelas[t].some((l) => (l.usuario_dono_id ?? l.usuario_id) !== 'u7'), t).toBe(true)
      // Da ausência do colega vem só "ausente" (05, 8.2): quem e quando, nunca o motivo.
      const alheias = f.tabelas[t].filter((l) => (l.usuario_dono_id ?? l.usuario_id) !== 'u7')
      expect(alheias.filter((l) => l.tipo !== 'ausente'), t).toEqual([])
      for (const l of alheias) {
        expect(t).toBe('ausencia')
        expect(Object.keys(l).sort()).toEqual(['atualizado_em', 'criado_em', 'escritorio_id', 'fim', 'id', 'inicio', 'tipo', 'usuario_id', 'versao_linha'])
      }
    }
    expect((await sinc(await conta('u8'))).tabelas.ausencia.length).toBe(tudo.tabelas.ausencia.length)
  })

  it('a pessoa do cliente não recebe o tempo da equipe nem o custo dela', async () => {
    const [c] = await banco()`select cliente_id from fechamento_timesheet where escritorio_id = ${ESC} group by 1 order by count(*) desc limit 1`
    const f = await sinc(await entrar(app, { escritorio_id: ESC, cliente_id: c.cliente_id }))
    expect(comLinha(f, ['fechamento_timesheet', 'custo_hora', 'sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'conta_pagar', 'lancamento'])).toEqual([])
  })
})
