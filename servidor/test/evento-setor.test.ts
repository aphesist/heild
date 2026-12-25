import { comEscritorio, PortaEventos, type ContextoExec } from '@heild/processos'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sqlApi } from '../src/banco/pg.ts'
import { api, banco, entrar, ferramenta } from './ajuda.ts'

/**
 * O motor conhece o setor pelo código; quem lê o evento, pelo identificador do vínculo. Nos setores que o
 * escritório cria os dois diferem, e o evento gravado com o código não chegava a quem trabalha neles.
 */
const ESC = 'esc-andrade'
const app = api()
const porta = new PortaEventos(null as never)
const ctx: ContextoExec = { escritorio_id: ESC, origem: 'job', ator: { tipo: 'sistema', nome: 'Motor' } }
const gravar = (setor: string, texto: string) => comEscritorio(sqlApi(), ESC, (tx) => porta.gravar(tx, ctx, { nome: 'execucao.concluir', ferramenta: 'execucao.concluir', nivel: 'executar', resultado: 'ok', texto, setor, despachar: false }))
const setorDo = async (id: string) => (await banco()`select setor_id from evento where escritorio_id = ${ESC} and id = ${id}`)[0].setor_id
const ve = async (usuario_id: string, id: string) => {
  const r = await ferramenta(app, await entrar(app, { escritorio_id: ESC, usuario_id }), 'evento.listar', { limite: 100, visao: 'tela' }, { chave: null })
  expect(r.status, JSON.stringify(r.corpo)).toBe(200)
  return (r.corpo.dados.linhas as { id: string }[]).some((e) => e.id === id)
}

beforeAll(async () => {
  await banco()`insert into setor (escritorio_id, id, codigo, nome_padrao, nome_exibido, tem_equipe) values (${ESC}, 'st-pericia', 'pericia', 'Perícia', 'Perícia', true)`
  await banco()`insert into vinculo_setor (escritorio_id, usuario_id, setor_id, modo, vigente_de) values (${ESC}, 'u3', 'st-pericia', 'execucao', current_date - 1)`
})
afterAll(() => app.close())

describe('o setor do evento do motor', () => {
  it('num setor criado pelo escritório: sai com o identificador, quem é do setor o vê, e quem não é, não', async () => {
    // Pelo código, como o motor manda, e pelo identificador, como o CRM manda.
    for (const setor of ['pericia', 'st-pericia']) {
      const id = await gravar(setor, `Laudo entregue (${setor})`)
      expect(await setorDo(id), setor).toBe('st-pericia')
      expect([await ve('u3', id), await ve('u1', id), await ve('u7', id)], setor).toEqual([true, true, false])
    }
    const cadeia = await ferramenta(app, await entrar(app, { escritorio_id: ESC }), 'auditoria.verificar_cadeia', {}, { chave: null })
    expect(cadeia.corpo, JSON.stringify(cadeia.corpo)).toMatchObject({ dados: { ok: true } })
  })

  it('nos setores padrão nada muda, e em todos os da demonstração o código é o identificador', async () => {
    expect(await setorDo(await gravar('fiscal', 'Guia conferida'))).toBe('fiscal')
    expect(await banco()`select id, codigo from setor where id <> codigo and id <> 'st-pericia'`).toHaveLength(0)
  })
})
