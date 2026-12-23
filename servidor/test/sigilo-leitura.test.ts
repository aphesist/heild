import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
type Foto = { tabelas: Record<string, Record<string, any>[]>; removidas: { tabela: string; id: string }[]; versao: number }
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
    expect(f.removidas).toContainEqual({ tabela: 'cobranca', id: c.id })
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

  it('a conversa chega a quem tem o setor dela; sem setor, a toda a equipe; à pessoa do cliente, só a dela', async () => {
    const tudo = (await sinc(adm)).tabelas.conversa
    const setores = (await banco()`select setor_id from vinculo_setor where escritorio_id = ${ESC} and usuario_id = 'u7' and vigente_ate is null`).map((v) => v.setor_id)
    const f = (await sinc(await conta('u7'))).tabelas.conversa
    expect(f.map((c) => c.id).sort()).toEqual(tudo.filter((c) => !c.setor_id || setores.includes(c.setor_id)).map((c) => c.id).sort())
    const cliente = await sinc(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' }))
    expect(cliente.tabelas.conversa.every((c) => c.cliente_id === 'c1')).toBe(true)
  })

  it('na transferência, as mensagens antigas chegam ao setor novo e saem do antigo no delta', async () => {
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
        expect(velho.removidas.filter((x) => x.tabela === 'mensagem').map((x) => x.id)).toEqual(expect.arrayContaining(ids))
      },
    )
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

describe('Timesheet: o tempo é da pessoa', () => {
  it('o Membro só recebe o próprio portal, extensão e ausência; o Gestor e o Administrador recebem os da equipe', async () => {
    const f = await sinc(await conta('u7'))
    const tudo = await sinc(adm)
    for (const t of ['sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'vinculo_extensao', 'ausencia']) {
      expect(tudo.tabelas[t].some((l) => (l.usuario_dono_id ?? l.usuario_id) !== 'u7'), t).toBe(true)
      expect(f.tabelas[t].filter((l) => (l.usuario_dono_id ?? l.usuario_id) !== 'u7'), t).toEqual([])
    }
    expect((await sinc(await conta('u8'))).tabelas.ausencia.length).toBe(tudo.tabelas.ausencia.length)
  })

  it('a pessoa do cliente não recebe o tempo da equipe nem o custo dela', async () => {
    const [c] = await banco()`select cliente_id from fechamento_timesheet where escritorio_id = ${ESC} group by 1 order by count(*) desc limit 1`
    const f = await sinc(await entrar(app, { escritorio_id: ESC, cliente_id: c.cliente_id }))
    expect(comLinha(f, ['fechamento_timesheet', 'custo_hora', 'sessao_trabalho', 'item_confirmacao', 'pulso_portal', 'conta_pagar', 'lancamento'])).toEqual([])
  })
})
