import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { podeLerLinha, type EscopoLeitura } from '@heild/dominio'
import { ferramentas } from '@/nucleo/permissoes/ferramentas'
import { marcaDaLinha } from '../src/executor/sincronizar.ts'
import { sqlApi } from '../src/banco/pg.ts'
import { TROCAR_MARCA } from '../src/banco/conexao.ts'
import { migrar } from '../src/banco/migrar.ts'
import { config } from '../src/config.ts'
import { limparCachePerfil } from '../src/auth/cache-perfil.ts'
import { api, banco, entrar, ferramenta, operacao } from './ajuda.ts'

/**
 * O que cada conta alcança depois da segunda leva do BE-SYNC: a restauração da demonstração, a conversa
 * interna privada, o aviso por pessoa, o lote do BPO, o estado de tela e quem perde o acesso.
 */
const ESC = 'esc-andrade'
const app = api()
let adm: string, ana: string, rafael: string, c1: string
const op = (t: string, nome: string, ...argumentos: unknown[]) => operacao(app, t, { tipo: 'operacao', operacao: nome, argumentos })
const linhas = (t: string, gravar: object[], remover: object[] = []) => operacao(app, t, { tipo: 'linhas', gravar, remover } as never)
const sinc = async (t: string, q = '') => {
  const r = await app.inject({ method: 'GET', url: `/v1/sincronizar${q}`, headers: { authorization: `Bearer ${t}` } })
  expect(r.statusCode).toBe(200)
  return r.json() as { tabelas: Record<string, Record<string, any>[]>; removidas: { tabela: string; marca: string; versao: number }[]; completa: boolean; versao: number; acesso: string }
}

beforeAll(async () => {
  adm = await entrar(app, { escritorio_id: ESC, usuario_id: 'u1' })
  ana = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' }) // DP
  rafael = await entrar(app, { escritorio_id: ESC, usuario_id: 'u7' }) // Fiscal e Notas
  c1 = await entrar(app, { escritorio_id: ESC, cliente_id: 'c1' })
})
afterAll(() => app.close())

describe('restaurar a demonstração', () => {
  it('nenhum gatilho confia na marca crua: todos perguntam a `heild.em_restauracao()`', async () => {
    const gatilhos = await banco()`select t.tgname, pg_get_triggerdef(t.oid) as def, p.prosrc from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal`
    expect(gatilhos.filter((g) => `${g.def} ${g.prosrc}`.includes('heild.restaurando')).map((g) => g.tgname)).toEqual([])
    expect(gatilhos.filter((g) => String(g.def).includes('em_restauracao')).length).toBeGreaterThan(20)
  })

  /** Os gatilhos como a migração de um módulo que entrou depois os escreve (é a forma da do Financeiro). */
  const MODULO_DEPOIS = `
    create table public.t_modulo (escritorio_id text, id text);
    create function public.t_modulo_aberto() returns trigger language plpgsql as $$ begin
      if current_setting('heild.restaurando', true) = 'sim' then return old; end if;
      raise exception 'mês fechado';
    end $$;
    create trigger mes_aberto before delete on public.t_modulo for each row execute function public.t_modulo_aberto();
    create trigger nunca_apagar before delete on public.t_modulo for each row when (current_setting('heild.restaurando', true) is distinct from 'sim') execute function public.recusar_operacao('não se apaga');`
  const crus = async (tx: ReturnType<typeof banco>) => (await tx`select t.tgname, pg_get_triggerdef(t.oid) || p.prosrc as texto from pg_trigger t join pg_proc p on p.oid = t.tgfoid where not t.tgisinternal`).filter((g) => String(g.texto).includes('heild.restaurando')).map((g) => String(g.tgname)).sort()

  it('a migração de um módulo que entra depois não reabre a marca: `migrar` troca de novo no fim', async () => {
    await banco().unsafe(MODULO_DEPOIS)
    try {
      expect(await crus(banco())).toEqual(['mes_aberto', 'nunca_apagar'])
      expect(await migrar(config.pgAdmin, { silencioso: true })).toEqual([])
      expect(await crus(banco())).toEqual([])
    } finally {
      await banco().unsafe('drop table public.t_modulo; drop function public.t_modulo_aberto()')
    }
  })

  it('forma que a troca não conhece para a migração, em vez de passar; e só o dono a chama', async () => {
    const estranho = banco().begin(async (tx) => {
      await tx.unsafe(MODULO_DEPOIS.replace("= 'sim' then", "like 's%' then"))
      await tx.unsafe(TROCAR_MARCA)
    })
    await expect(estranho).rejects.toThrow(/t_modulo_aberto usa a marca/)
    const [pode] = await banco()`select has_function_privilege('api_executor', 'heild_interno.trocar_marca_da_restauracao()', 'execute') as pode`
    expect(pode.pode).toBe(false)
  })

  it('o login da API, com a marca ligada à mão, continua sem apagar o que não se apaga', async () => {
    const tentar = (tabela: string) =>
      sqlApi().begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ escritorio_id: ESC, sub: 'u1', app_metadata: { escritorio_id: ESC } })}, true), set_config('heild.restaurando', 'sim', true)`
        await tx`set local role api_executor`
        expect((await tx`select heild.em_restauracao() as em`)[0].em).toBe(false)
        await tx`delete from ${tx(tabela)}`
      })
    expect((await ferramenta(app, adm, 'tarefa.criar', { setor_id: 'fiscal', atividade_id: 'FIS-001', titulo: 'Deixa um evento no histórico' })).status).toBe(200)
    for (const t of ['cartao_aprovacao', 'evento', 'cobranca']) {
      const [antes] = await banco()`select count(*)::int as n from ${banco()(t)} where escritorio_id = ${ESC}`
      expect(antes.n, t).toBeGreaterThan(0)
      await tentar(t).catch((e: { code?: string }) => expect(e.code, `${t}: ${e}`).toBe('42501'))
      const [depois] = await banco()`select count(*)::int as n from ${banco()(t)} where escritorio_id = ${ESC}`
      expect(depois.n, t).toBe(antes.n)
    }
  })

  it('nem abre a competência fechada do Timesheet', async () => {
    const [aberta] = await banco()`select id, to_char(inicio at time zone 'America/Sao_Paulo', 'YYYY-MM') as mes from sessao_trabalho where escritorio_id = ${ESC} order by inicio limit 1`
    await banco()`insert into fechamento_timesheet (escritorio_id, id, competencia, cliente_id, pacote, horas, custo_hora) values (${ESC}, 'ft-fronteira', ${aberta.mes}, 'c1', 'contabil', 1, 0)`
    const tentar = sqlApi().begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ escritorio_id: ESC, sub: 'u1', app_metadata: { escritorio_id: ESC } })}, true), set_config('heild.restaurando', 'sim', true)`
      await tx`set local role api_executor`
      await tx`update sessao_trabalho set rotulo = 'mudou depois de fechar' where id = ${aberta.id}`
    })
    await expect(tentar).rejects.toMatchObject({ code: 'HE001' })
  })

  it('a função só é do login da API, e recusa em banco que o dono não marcou como demonstração', async () => {
    const pode = await banco()`select r.rolname, has_function_privilege(r.rolname, 'public.restaurar_demonstracao()', 'execute') as pode from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'api_executor') order by 1`
    expect(pode.map((p) => [p.rolname, p.pode])).toEqual([['anon', false], ['api_executor', true], ['authenticated', false], ['service_role', false]])
    const [marca] = await banco()`select has_table_privilege('api_executor', 'heild_interno.ambiente', 'insert, update, delete') as grava`
    expect(marca.grava).toBe(false)
    const recusa = banco().begin(async (tx) => {
      await tx`update heild_interno.ambiente set demonstracao = false`
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ escritorio_id: ESC, app_metadata: { escritorio_id: ESC } })}, true)`
      await tx`select restaurar_demonstracao()`
    })
    await expect(recusa).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('não é de demonstração') })
    expect((await banco()`select demonstracao from heild_interno.ambiente`)[0].demonstracao).toBe(true)
  })
})

describe('catálogo de ferramentas', () => {
  it('nenhum nome se repete, e o Financeiro do escritório e o BPO decidem cada um o seu', () => {
    const nomes = ferramentas.map((f) => f.nome)
    expect(nomes.filter((n, i) => nomes.indexOf(n) !== i)).toEqual([])
    const setorDe = (n: string) => ferramentas.find((f) => f.nome === n)?.setor
    for (const [doEscritorio, doBpo] of [['conta_pagar.capturar', 'bpo.conta.capturar'], ['conta_pagar.cancelar', 'bpo.conta.cancelar'], ['conciliacao.confirmar', 'bpo.conciliacao.confirmar']])
      expect([setorDe(doEscritorio), setorDe(doBpo)]).toEqual(['financeiro_escritorio', 'bpo_financeiro'])
  })

  it('o que aconteceu com a conta do escritório não chega a quem só tem o BPO, nem o contrário', () => {
    const gestorDe = (setor: string): EscopoLeitura =>
      ({ ctx: { ator: { tipo: 'pessoa', perfil: { usuario_id: 'u-teste', papel: 'gestor', vinculos: [{ setor, modo: 'gestao' }], excecoes: [], modulos: [...new Set(ferramentas.map((f) => f.modulo))], carteira_ligada: false, carteira: [] } } } }) as unknown as EscopoLeitura
    const le = (setor: string, tabela: 'evento' | 'cartao_aprovacao', nome: string) => podeLerLinha(gestorDe(setor), tabela, { id: 'x', escritorio_id: ESC, nome, ferramenta: nome, setor_id: setor, extras: {}, argumentos: {}, pode_aprovar: [] } as never)
    for (const t of ['evento', 'cartao_aprovacao'] as const) {
      expect([le('financeiro_escritorio', t, 'conta_pagar.capturar'), le('bpo_financeiro', t, 'conta_pagar.capturar')], t).toEqual([true, false])
      expect(le('bpo_financeiro', t, 'bpo.conta.capturar'), t).toBe(true)
    }
  })
})

describe('conversa interna privada', () => {
  const nova = (id: string, conversa_interna_id: string, usuario_id: string) => ({ tabela: 'participacao', linha: { id, conversa_interna_id, usuario_id, entrou_em: '2026-12-01T12:00:00Z' } })
  const criar = (t: string, conversa_interna_id: string, usuario_id: string) => ferramenta(app, t, 'participacao.criar', { conversa_interna_id, usuario_id, entrou_em: '2026-12-01T12:00:00Z' })
  it('ninguém se põe na conversa dos outros, nem por linha solta; quem está nela chama mais gente, menos na pessoal', async () => {
    for (const conversa of ['ci-s05-pessoal-u1-u2', 'ci-s05-grupo-fechamento']) {
      const eu = conversa.includes('pessoal') ? 'u7' : 'u8'
      const intruso = eu === 'u7' ? rafael : await entrar(app, { escritorio_id: ESC, usuario_id: 'u8' })
      expect((await criar(intruso, conversa, eu)).status, conversa).toBe(403)
      expect((await linhas(intruso, [nova(`pa-teste-${eu}`, conversa, eu)])).status, conversa).toBeGreaterThanOrEqual(400)
      const [n] = await banco()`select count(*)::int as n from participacao where escritorio_id = ${ESC} and conversa_interna_id = ${conversa} and usuario_id = ${eu}`
      expect(n.n, conversa).toBe(0)
    }
    expect((await criar(adm, 'ci-s05-pessoal-u1-u2', 'u7')).status, 'nem quem está na pessoal chama um terceiro').toBe(403)
    const r = await criar(rafael, 'ci-s05-grupo-fechamento', 'u8')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  })

  it('quem cria chama os primeiros, e ninguém cria em nome de outra pessoa', async () => {
    const c = await ferramenta(app, ana, 'conversa_interna.criar', { id: 'ci-teste-nova', tipo: 'pessoal', criada_por: 'u3' })
    expect(c.status, JSON.stringify(c.corpo)).toBe(200)
    expect((await criar(rafael, 'ci-teste-nova', 'u7')).status, 'quem não criou não entra antes').toBe(403)
    for (const u of ['u3', 'u7']) expect((await criar(ana, 'ci-teste-nova', u)).status, u).toBe(200)
    expect((await criar(ana, 'ci-teste-nova', 'u8')).status, 'o terceiro').toBe(403)
    const deOutra = await ferramenta(app, rafael, 'conversa_interna.criar', { id: 'ci-teste-forjada', tipo: 'grupo', nome: 'X', criada_por: 'u1' })
    expect(deOutra.corpo.codigo, JSON.stringify(deOutra.corpo)).toBe('IMUTAVEL')
  })
})

describe('o aviso do cliente', () => {
  it('só o de `pessoa` com a empresa dela, e só para quem ele nomeia', async () => {
    const aviso = (id: string, destinatario_tipo: string, cliente_id: string | null, ids: string[]) =>
      banco()`insert into notificacao (escritorio_id, id, destinatario_tipo, destinatario_ids, cliente_id, categoria, prioridade, titulo, corpo, publicada_por_tipo, quando, lida_por) values (${ESC}, ${id}, ${destinatario_tipo}, ${ids}, ${cliente_id}, 'aviso', 'normal', ${id}, 'Corpo', 'usuario', now(), '{}')`
    await aviso('av-t-interna', 'usuario', 'c1', ['u1'])
    await aviso('av-t-todos', 'todos', null, [])
    await aviso('av-t-outra', 'pessoa', 'c2', [])
    await aviso('av-t-empresa', 'pessoa', 'c1', [])
    await aviso('av-t-maria', 'pessoa', 'c1', ['p-maria'])
    const ve = async (t: string) => (await sinc(t)).tabelas.notificacao.map((n) => String(n.id)).filter((id) => id.startsWith('av-t-')).sort()
    expect(await ve(c1)).toEqual(['av-t-empresa'])
    expect(await ve(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: 'p-maria' }))).toEqual(['av-t-empresa', 'av-t-maria'])
    expect(await ve(await entrar(app, { escritorio_id: ESC, cliente_id: 'c1', pessoa_id: 'p-joao' }))).toEqual(['av-t-empresa'])
    // A quem mais ele foi e quem já leu não é dele.
    const dela = (await sinc(c1)).tabelas.notificacao.find((n) => n.id === 'av-t-empresa')!
    expect([dela.destinatario_ids, dela.lida_por ?? []]).toEqual([[], []])
    expect(await ve(ana)).toContain('av-t-todos')
  })
})

describe('o app do cliente escreve só o que é dele', () => {
  it('na tarefa que lê, não muda prazo nem título', async () => {
    const id = 'tk-teste-prazo'
    await banco()`insert into tarefa (escritorio_id, id, cliente_id, setor_id, atividade_id, titulo, origem, quem_conclui, status, status_desde, prioridade, risco, prazo_legal) values (${ESC}, ${id}, 'c1', 'dp', 'DP-027', 'Enviar atestado', 'pedido_cliente', 'pessoa', 'aguardando_cliente', now(), 'normal', false, '2026-12-28')`
    for (const campos of [{ prazo_legal: '2027-03-01' }, { titulo: 'Outro' }]) {
      const r = await ferramenta(app, c1, 'tarefa.atualizar', { tarefa_id: id, campos })
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([403, 'NEGADO'])
    }
    const [t] = await banco()`select titulo, prazo_legal::text from tarefa where escritorio_id = ${ESC} and id = ${id}`
    expect(t).toEqual({ titulo: 'Enviar atestado', prazo_legal: '2026-12-28' })
  })

  it('o estado de tela dele é o `s10:`, e a conversa do Assistente de outra pessoa não se apaga', async () => {
    const lembrar = (t: string, id: string) => ferramenta(app, t, 'tela.lembrar', { chave: id, valor: { a: 1 } })
    const [negado, aceito] = [await lembrar(c1, 's09:config'), await lembrar(c1, 's10:lidos:teste')]
    expect(negado.status, JSON.stringify(negado.corpo)).toBe(403)
    expect(aceito.status, JSON.stringify(aceito.corpo)).toBe(200)
    expect((await lembrar(rafael, 's01:assistente:u7')).status).toBe(200)
    expect((await lembrar(ana, 's01:assistente:u7')).status).toBe(403)
    expect((await ferramenta(app, ana, 'tela.esquecer', { chave: 's01:assistente:u7' })).status).toBe(403)
  })
})

describe('o lote do BPO', () => {
  it('recusar não alcança a conta que já foi para outro lote', async () => {
    const [antes] = await banco()`select etapa from bpo_conta where escritorio_id = ${ESC} and id = 'mc2'`
    await banco()`update bpo_conta set lote_id = 'lt1' where escritorio_id = ${ESC} and id = 'mc2'`
    const [cartao] = await banco()`select pode_aprovar from cartao_aprovacao where escritorio_id = ${ESC} and id = 'ca-lt3'`
    const nome = String(cartao.pode_aprovar[0])
    const r = await op(await entrar(app, { escritorio_id: ESC, cliente_id: 'c8', nome }), 'bpo.lotes.recusar', 'lt3', nome, 'Valor errado')
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const depois = await banco()`select id, etapa, lote_id from bpo_conta where escritorio_id = ${ESC} and id in ('mc1', 'mc2') order by id`
    expect(depois.map((c) => ({ ...c }))).toEqual([{ id: 'mc1', etapa: 'recusada', lote_id: 'lt3' }, { id: 'mc2', etapa: antes.etapa, lote_id: 'lt1' }])
    await banco()`update bpo_conta set lote_id = 'lt3' where escritorio_id = ${ESC} and id = 'mc2'`
  })
})

describe('o cartão decidido', () => {
  it('a resposta, a edição e a prévia guardadas não se reescrevem, nem por quem opera o banco', async () => {
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, argumentos_hash, resumo_humano, pedido_por_tipo, pode_aprovar, status, extras) values (${ESC}, 'ca-t-fechado', 'tarefa.concluir', '{}', 'hash', 'Fechado', 'integrante', '{u1}', 'pendente', '{"setor":"dp"}')`
    await banco().begin(async (tx) => {
      await tx`select set_config('heild.cartao', 'decisao', true)`
      await tx`update cartao_aprovacao set status = 'aprovado', decidido_por = 'u1', decidido_em = now() where escritorio_id = ${ESC} and id = 'ca-t-fechado'`
      await tx`update cartao_aprovacao set resposta = '{"ok":1}', argumentos_editados = '{"a":1}' where escritorio_id = ${ESC} and id = 'ca-t-fechado'`
    })
    const mudar = (campo: string, valor: object) =>
      banco().begin(async (tx) => {
        if (campo !== 'extras') await tx`select set_config('heild.cartao', 'decisao', true)`
        await tx`update cartao_aprovacao set ${tx({ [campo]: tx.json(valor as never) })} where escritorio_id = ${ESC} and id = 'ca-t-fechado'`
      })
    for (const [campo, valor] of [['resposta', { ok: 2 }], ['argumentos_editados', { a: 2 }], ['extras', { setor: 'fiscal' }]] as const) await expect(mudar(campo, valor), campo).rejects.toMatchObject({ code: '42501' })
  })
})

describe('último Administrador', () => {
  const mudada = async (id: string, mudar: object) => {
    const [u] = await banco()`select id, pessoa_id, nome, papel, email_login, situacao, cargo from usuario where escritorio_id = ${ESC} and id = ${id}`
    return [{ tabela: 'usuario', linha: { ...u, ...mudar } }]
  }
  const conta = async (id: string, mudar: object) => linhas(adm, await mudada(id, mudar))

  it('não se desativa nem muda de papel; com outro ativo, sim', async () => {
    for (const mudar of [{ papel: 'gestor' }, { situacao: 'desativado' }]) {
      const r = await conta('u1', mudar)
      expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([422, 'REGRA_DE_NEGOCIO'])
      expect(r.corpo.mensagem).toMatch(/sem Administrador ativo/)
    }
    expect((await conta('u1', { cargo: 'Sócia' })).status).toBe(200)
    expect((await conta('u2', { papel: 'administrador' })).status).toBe(200)
    expect((await conta('u2', { papel: 'gestor' })).status).toBe(200)
  })

  it('dois que saem ao mesmo tempo: um fica', async () => {
    expect((await conta('u2', { papel: 'administrador' })).status).toBe(200)
    limparCachePerfil()
    const joao = await entrar(app, { escritorio_id: ESC, usuario_id: 'u2' })
    try {
      const [deU1, deU2] = [await mudada('u1', { papel: 'gestor' }), await mudada('u2', { papel: 'gestor' })]
      const r = await Promise.all([linhas(adm, deU1), linhas(joao, deU2)])
      expect(r.map((x) => x.status).sort()).toEqual([200, 422])
      expect(await banco()`select id from usuario where escritorio_id = ${ESC} and papel = 'administrador' and situacao = 'ativo'`).toHaveLength(1)
    } finally {
      await banco()`update usuario set papel = case id when 'u1' then 'administrador' else 'gestor' end where escritorio_id = ${ESC} and id in ('u1', 'u2')`
      limparCachePerfil()
    }
  })
})

describe('escrita com o tipo errado e alvo do item da fila', () => {
  it('a conversa da mensagem do integrante é texto: número é recusado, não 500', async () => {
    const r = await linhas(rafael, [{ tabela: 'mensagem_integrante', linha: { id: 'mi-t-num', sessao_chave: 12, autor_tipo: 'usuario', autor_id: 'x', corpo: 'oi', extras: {} } }])
    expect([r.status, r.corpo.codigo], JSON.stringify(r.corpo)).toEqual([400, 'ENTRADA_INVALIDA'])
  })

  it('o setor e o cliente são os do trabalho, mesmo que quem escreve diga outros', async () => {
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pode_aprovar, status) values (${ESC}, 'ca-t-alvo', 'tarefa.criar', '{"alvo":{"setor_id":"dp","cliente_id":"c1"}}', 'Alvo', 'usuario', '{u1}', 'pendente')`
    const [i] = await banco()`insert into item_fila (escritorio_id, id, integrante_id, tipo, status, enfileirado_em, resumo, setor_id, cliente_id) values (${ESC}, 'if-t-alvo', 'i-fiscal', 'aprovacao', 'pendente', now(), '{"cartao_id":"ca-t-alvo"}', 'fiscal', 'c2') returning setor_id, cliente_id`
    expect([i.setor_id, i.cliente_id]).toEqual(['dp', 'c1'])
    // O cartão que não diz o alvo: vale o que veio, e sem nada, o setor do integrante. Nunca fica sem setor.
    await banco()`insert into cartao_aprovacao (escritorio_id, id, ferramenta, argumentos, resumo_humano, pedido_por_tipo, pode_aprovar, status) values (${ESC}, 'ca-t-semalvo', 'tarefa.criar', '{}', 'Sem alvo', 'usuario', '{u1}', 'pendente')`
    const [j] = await banco()`insert into item_fila (escritorio_id, id, integrante_id, tipo, status, enfileirado_em, resumo) values (${ESC}, 'if-t-semalvo', 'i-fiscal', 'aprovacao', 'pendente', now(), '{"cartao_id":"ca-t-semalvo"}') returning setor_id`
    expect(j.setor_id).toBe('fiscal')
  })
})

describe('quem perde o acesso', () => {
  it('recebe tudo de novo, sem o que não lê mais, e uma vez só', async () => {
    await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'vs-t-perde', 'u3', 'contabil', 'execucao', '2026-01-01')`
    const ana2 = await entrar(app, { escritorio_id: ESC, usuario_id: 'u3' })
    const com = await sinc(ana2)
    const doContabil = (f: typeof com) => f.tabelas.tarefa.filter((t) => t.setor_id === 'contabil').length
    expect(doContabil(com)).toBeGreaterThan(0)
    expect((await sinc(ana2, `?desde=${com.versao}`)).completa).toBe(false)
    // Como a ferramenta das contas faz: apaga e anota a remoção.
    await banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-t-perde'`
    await banco()`insert into remocao (escritorio_id, tabela, id) values (${ESC}, 'vinculo_setor', 'vs-t-perde')`
    const sem = await sinc(ana2, `?desde=${com.versao}`)
    expect(sem.completa).toBe(true)
    expect(sem.tabelas.tarefa.length).toBeGreaterThan(0)
    expect(doContabil(sem)).toBe(0)
    expect((await sinc(ana2, `?desde=${sem.versao}`)).completa).toBe(false)
  })

  /** Muda a linha sem mudar a versão dela: como o prazo que venceu, ou a gravação que confirmou depois da leitura. */
  const calado = (fazer: (tx: Parameters<Parameters<ReturnType<typeof banco>['begin']>[1]>[0]) => Promise<unknown>) =>
    banco().begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await fazer(tx)
    })
  const volta = (f: { versao: number; acesso: string }) => `?desde=${f.versao}&acesso=${f.acesso}`

  it('o vínculo com fim marcado vale até o dia, e quando vence a pessoa perde o que ele abria sem linha nenhuma mudar', async () => {
    await banco()`insert into vinculo_setor (escritorio_id, id, usuario_id, setor_id, modo, vigente_de, vigente_ate) values (${ESC}, 'vs-t-prazo', 'u3', 'contabil', 'execucao', '2026-01-01', current_date + 3)`
    limparCachePerfil()
    const com = await sinc(ana)
    const doContabil = (f: typeof com) => f.tabelas.tarefa.filter((t) => t.setor_id === 'contabil').length
    expect(doContabil(com)).toBeGreaterThan(0)
    expect((await sinc(ana, volta(com))).completa).toBe(false)
    await calado((tx) => tx`update vinculo_setor set vigente_ate = current_date - 1 where escritorio_id = ${ESC} and id = 'vs-t-prazo'`)
    limparCachePerfil()
    const sem = await sinc(ana, volta(com))
    expect(sem.completa).toBe(true)
    expect(doContabil(sem)).toBe(0)
    expect((await sinc(ana, volta(sem))).completa).toBe(false)
    await banco()`delete from vinculo_setor where escritorio_id = ${ESC} and id = 'vs-t-prazo'`
  })

  it('o integrante que troca de setor e o membro que sai da equipe também contam, mesmo com a versão já passada', async () => {
    limparCachePerfil()
    const antes = await sinc(ana)
    await calado((tx) => tx`update integrante set setor = 'fiscal' where escritorio_id = ${ESC} and id = 'i-dp'`)
    expect((await sinc(ana, volta(antes))).completa).toBe(true)
    await calado((tx) => tx`update integrante set setor = 'dp' where escritorio_id = ${ESC} and id = 'i-dp'`)
    expect((await sinc(ana, volta(antes))).completa).toBe(false)

    const [gestor] = await banco()`select v.usuario_id, v.setor_id, m.id as membro from vinculo_setor v join usuario u on u.escritorio_id = v.escritorio_id and u.id = v.usuario_id and u.papel = 'gestor' and u.situacao = 'ativo'
      join vinculo_setor m on m.escritorio_id = v.escritorio_id and m.setor_id = v.setor_id and m.usuario_id <> v.usuario_id
      where v.escritorio_id = ${ESC} and v.modo = 'gestao' and not exists (select 1 from vinculo_setor o join vinculo_setor g on g.escritorio_id = o.escritorio_id and g.setor_id = o.setor_id and g.usuario_id = v.usuario_id and g.modo = 'gestao' where o.usuario_id = m.usuario_id and o.escritorio_id = v.escritorio_id and o.id <> m.id) limit 1`
    const g = await entrar(app, { escritorio_id: ESC, usuario_id: gestor.usuario_id })
    const com = await sinc(g)
    expect((await sinc(g, volta(com))).completa).toBe(false)
    await calado((tx) => tx`update vinculo_setor set arquivado_em = now() where escritorio_id = ${ESC} and id = ${gestor.membro}`)
    expect((await sinc(g, volta(com))).completa).toBe(true)
    await calado((tx) => tx`update vinculo_setor set arquivado_em = null where escritorio_id = ${ESC} and id = ${gestor.membro}`)
  })

  it('a linha que saiu do alcance vem como marca, sem o id', async () => {
    const { versao } = await sinc(rafael)
    await banco()`update tarefa set titulo = titulo || ' (dp)' where escritorio_id = ${ESC} and id = (select id from tarefa where escritorio_id = ${ESC} and setor_id = 'dp' and status = 'a_fazer' order by id limit 1)`
    const [t] = await banco()`select id from tarefa where escritorio_id = ${ESC} and setor_id = 'dp' and status = 'a_fazer' order by id limit 1`
    const delta = await sinc(rafael, `?desde=${versao}`)
    expect(delta.removidas).toContainEqual({ tabela: 'tarefa', marca: marcaDaLinha('tarefa', t.id), versao: expect.any(Number) })
    expect(JSON.stringify(delta)).not.toContain(`"${t.id}"`)
  })

  it('a pessoa do cliente só sabe da saída do que é dela: nem marca, nem contagem dos outros', async () => {
    // Com a versão do escritório inteiro para trás, tudo é "mudança": o que não é dela não aparece.
    const tudo = await sinc(c1, '?desde=0')
    expect(tudo.completa).toBe(false)
    expect(tudo.tabelas.cliente.map((c) => c.id)).toEqual(['c1'])
    const deC1 = new Set<string>()
    for (const t of new Set(tudo.removidas.map((x) => x.tabela))) {
      expect(t).not.toBe('cliente')
      for (const l of await banco()`select id from ${banco()(t)} where escritorio_id = ${ESC} and cliente_id = 'c1'`) deC1.add(marcaDaLinha(t, String(l.id)))
    }
    expect(tudo.removidas.filter((x) => !deC1.has(x.marca))).toEqual([])
    // A tarefa dela que deixa de esperar por ela continua saindo da tela.
    const [t] = await banco()`select id from tarefa where escritorio_id = ${ESC} and cliente_id = 'c1' and status = 'aguardando_cliente' and origem is distinct from 'pedido_cliente' order by id limit 1`
    const { versao } = await sinc(c1)
    await banco()`update tarefa set status = 'em_andamento', aguardando_detalhe = null where escritorio_id = ${ESC} and id = ${t.id}`
    await banco()`update cobranca set atualizado_em = now() where escritorio_id = ${ESC} and cliente_id = 'c2'`
    // Exclusões: a da própria empresa vai; a de outra, a sem dono e a da equipe, não.
    await banco()`insert into remocao (escritorio_id, tabela, id, cliente_id) values (${ESC}, 'notificacao', 'av-dela', 'c1'), (${ESC}, 'notificacao', 'av-outra', 'c2'), (${ESC}, 'notificacao', 'av-sem', null), (${ESC}, 'excecao_tela', 'x-equipe', null), (${ESC}, 'carteira_cliente', 'cc-dela', 'c1')`
    const delta = await sinc(c1, `?desde=${versao}`)
    expect(delta.removidas.map((x) => [x.tabela, x.marca]).sort()).toEqual([['notificacao', marcaDaLinha('notificacao', 'av-dela')], ['tarefa', marcaDaLinha('tarefa', t.id)]])
    // A equipe continua sabendo de todas.
    expect((await sinc(adm, `?desde=${versao}`)).completa).toBe(true)
  })

  it('a exclusão feita pela API guarda de que cliente era', async () => {
    const [n] = await banco()`select id, cliente_id from bpo_rotina where escritorio_id = ${ESC} and cliente_id is not null order by id limit 1`
    const r = await linhas(adm, [], [{ tabela: 'bpo_rotina', id: n.id }])
    expect(r.status, JSON.stringify(r.corpo)).toBe(200)
    const [saida] = await banco()`select cliente_id from remocao where escritorio_id = ${ESC} and tabela = 'bpo_rotina' and id = ${n.id}`
    expect(saida.cliente_id).toBe(n.cliente_id)
  })
})
