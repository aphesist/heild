import { describe, expect, it } from 'vitest'
import { DefinicaoFluxo, fluxoDePartida, validarFluxo } from '../src/fluxo/definicao.ts'
import { passoDoFluxo, type AmbienteFluxo } from '../src/fluxo/motor.ts'

const SETORES = ['fiscal', 'dp', 'contabil', 'societario', 'gestao_atendimento']
const amb: AmbienteFluxo = { nome: 'Marina', escritorio: 'Escritório Teste', horario: 'de segunda a sexta, das 8h às 18h', dentroDoHorario: () => true }
const f = (blocos: unknown, inicio = 'a') => DefinicaoFluxo.parse({ inicio, blocos })
const codigos = (x: ReturnType<typeof f>, s = SETORES) => validarFluxo(x, s).map((p) => p.codigo)
const pessoa = { tipo: 'pessoa', texto: 'Vou chamar alguém.' }

describe('validação do fluxo', () => {
  it('o fluxo de partida é válido para qualquer combinação de setores', () => {
    for (let i = 1; i < 2 ** SETORES.length; i++) {
      const s = SETORES.filter((_, n) => i & (1 << n))
      expect(validarFluxo(fluxoDePartida(s), s), s.join()).toEqual([])
    }
  })
  it('recusa laço, beco sem saída, bloco solto e setor que o número não atende', () => {
    expect(codigos(f({ a: { tipo: 'mensagem', texto: 'Oi', proximo: 'b' }, b: { tipo: 'mensagem', texto: 'Oi', proximo: 'a' } }))).toContain('LACO')
    expect(codigos(f({ a: { tipo: 'mensagem', texto: 'Oi', proximo: 'nada' } }))).toContain('BLOCO_INEXISTENTE')
    expect(codigos(f({ a: pessoa, b: pessoa }))).toContain('BLOCO_SOLTO')
    expect(codigos(f({ a: { tipo: 'rotear', setor: 'fiscal' } }), ['dp'])).toContain('SETOR_NAO_ATENDIDO')
  })
  it('recusa menu sem saída para uma pessoa e palavra repetida ou reservada', () => {
    const menu = (opcoes: unknown[]) => f({ a: { tipo: 'menu', texto: 'Escolha', opcoes }, r: { tipo: 'rotear', setor: 'fiscal' }, p: pessoa })
    expect(codigos(menu([{ numero: 1, rotulo: 'Pessoa', palavras: [], proximo: 'p' }, { numero: 2, rotulo: 'Fiscal', palavras: [], proximo: 'r' }]))).toContain('SEM_PESSOA')
    expect(codigos(menu([{ numero: 1, rotulo: 'Fiscal', palavras: ['nota'], proximo: 'r' }, { numero: 2, rotulo: 'Outra', palavras: ['nota'], proximo: 'r' }, { numero: 3, rotulo: 'Pessoa', palavras: [], proximo: 'p' }]))).toContain('PALAVRA_REPETIDA')
    expect(codigos(menu([{ numero: 1, rotulo: 'Fiscal', palavras: ['menu'], proximo: 'r' }, { numero: 2, rotulo: 'Pessoa', palavras: [], proximo: 'p' }]))).toContain('PALAVRA_RESERVADA')
  })
  it('recusa variável que não existe, link sem https e mensagens demais em sequência', () => {
    expect(codigos(f({ a: { tipo: 'pessoa', texto: 'Oi {cpf}' } }))).toContain('VARIAVEL')
    expect(codigos(f({ a: { tipo: 'pessoa', texto: 'Veja http://exemplo.com' } }))).toContain('LINK')
    const blocos: Record<string, unknown> = { fim: pessoa }
    for (let i = 0; i < 6; i++) blocos[`m${i}`] = { tipo: 'mensagem', texto: 'Oi', proximo: i === 5 ? 'fim' : `m${i + 1}` }
    expect(codigos(f(blocos, 'm0'))).toContain('AUTOMATICAS')
  })
})

describe('motor do fluxo', () => {
  const fluxo = fluxoDePartida(SETORES)
  const inicio = passoDoFluxo(fluxo, null, { tipo: 'iniciar' }, amb)
  const responde = (texto: string, e = inicio.estado!) => passoDoFluxo(fluxo, e, { tipo: 'mensagem', texto }, amb)

  it('começa com o menu, com o nome do cliente e do escritório', () => {
    expect(inicio.enviar.map((m) => m.texto).join('\n')).toMatch(/Olá, Marina! Aqui é o atendimento do Escritório Teste/)
    expect(inicio.fim).toBeNull()
  })
  it('entende número e palavra-chave, com acento e maiúscula', () => {
    expect(responde('1').fim).toMatchObject({ resultado: 'roteado', setor: 'fiscal' })
    expect(responde('FÉRIAS').fim).toMatchObject({ resultado: 'roteado', setor: 'dp' })
  })
  it('de qualquer ponto, "atendente" chama uma pessoa', () => {
    expect(responde('quero um atendente').fim).toMatchObject({ resultado: 'pediu_pessoa' })
  })
  it('resposta que não entende repete uma vez e depois chama uma pessoa', () => {
    const um = responde('blá blá')
    expect(um.fim).toBeNull()
    const dois = responde('xyz', um.estado!)
    const tres = dois.fim ? dois : responde('zzz', dois.estado!)
    expect(tres.fim).toMatchObject({ resultado: 'fora_do_menu' })
  })
  it('lembra uma vez e expira sem mandar mais nada', () => {
    const l = passoDoFluxo(fluxo, inicio.estado, { tipo: 'lembrar' }, amb)
    expect(l.enviar).toHaveLength(1)
    const e = passoDoFluxo(fluxo, l.estado, { tipo: 'expirar' }, amb)
    expect(e.enviar).toHaveLength(0)
    expect(e.fim).toMatchObject({ resultado: 'expirou' })
  })
})
