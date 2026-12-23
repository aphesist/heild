import { describe, expect, it } from 'vitest'
import { validarFluxo } from '../src/fluxo/definicao.ts'
import { passoDoFluxo } from '../src/fluxo/motor.ts'
import { daTela, FluxoTela, paraTela } from '../src/fluxo/tela.ts'
import { hashDaClausula } from '../src/canal.ts'

/** O fluxo de partida da tela, copiado de `app/src/telas/crm/numero-unico/fluxo.ts` (branch wf-crm-numero-unico). */
const PARTIDA_DA_TELA = {
  inicio: 'menu-1',
  tempos: { lembrete: 10, expiracao: 30 },
  texto_pessoa: 'Certo! Uma pessoa da equipe já vai falar com você por aqui.',
  blocos: [
    {
      id: 'menu-1',
      tipo: 'menu',
      texto: 'Olá, {nome}! Aqui é o atendimento do {escritório}. Sobre o que você quer falar?',
      opcoes: [
        { id: 'o1', rotulo: 'Impostos, guias e notas', palavras: ['fiscal', 'imposto', 'guia', 'nota'], destino: 'r-fiscal' },
        { id: 'o2', rotulo: 'Funcionários, folha e férias', palavras: ['dp', 'folha', 'férias', 'funcionário'], destino: 'r-dp' },
        { id: 'o3', rotulo: 'Contabilidade, balanço e documentos do mês', palavras: ['contábil', 'balanço', 'extrato'], destino: 'r-contabil' },
        { id: 'o4', rotulo: 'Abertura, alteração ou encerramento da empresa', palavras: ['societário', 'contrato social', 'abrir empresa'], destino: 'r-societario' },
        { id: 'o5', rotulo: 'Financeiro, boletos e outros assuntos', palavras: ['financeiro', 'boleto', 'honorário', 'outro'], destino: 'r-gestao_atendimento' },
      ],
    },
    { id: 'r-fiscal', tipo: 'rotear', setor: 'fiscal', responsavel: 'carteira' },
    { id: 'r-dp', tipo: 'rotear', setor: 'dp', responsavel: 'carteira' },
    { id: 'r-contabil', tipo: 'rotear', setor: 'contabil', responsavel: 'carteira' },
    { id: 'r-societario', tipo: 'rotear', setor: 'societario', responsavel: 'carteira' },
    { id: 'r-gestao_atendimento', tipo: 'rotear', setor: 'gestao_atendimento', responsavel: 'carteira' },
  ],
}
const SETORES = ['fiscal', 'dp', 'contabil', 'societario', 'gestao_atendimento']
const amb = { nome: 'Marina', escritorio: 'Andrade', horario: null, dentroDoHorario: () => true }
const com = (blocos: unknown[], inicio = 'a') => FluxoTela.parse({ inicio, blocos, tempos: { lembrete: 10, expiracao: 30 }, texto_pessoa: 'Já chamo alguém.' })

describe('fluxo gravado pelo construtor da tela', () => {
  it('o de partida passa na conferência, roda no motor e volta igual', () => {
    const t = FluxoTela.parse(PARTIDA_DA_TELA)
    const f = daTela(t)
    expect(validarFluxo(f, SETORES)).toEqual([])
    const p = passoDoFluxo(f, null, { tipo: 'iniciar' }, amb)
    expect(p.enviar[0]!.texto).toBe('Olá, Marina! Aqui é o atendimento do Andrade. Sobre o que você quer falar?\n1. Impostos, guias e notas\n2. Funcionários, folha e férias\n3. Contabilidade, balanço e documentos do mês\n4. Abertura, alteração ou encerramento da empresa\n5. Financeiro, boletos e outros assuntos\n6. Falar com uma pessoa')
    expect(passoDoFluxo(f, p.estado, { tipo: 'mensagem', texto: 'quero mudar o contrato social' }, amb).fim).toMatchObject({ resultado: 'roteado', setor: 'societario', responsavel: 'carteira' })
    const pessoa = passoDoFluxo(f, p.estado, { tipo: 'mensagem', texto: '6' }, amb)
    expect(pessoa.fim).toMatchObject({ resultado: 'pediu_pessoa' })
    expect(pessoa.enviar[0]!.texto).toBe('Certo! Uma pessoa da equipe já vai falar com você por aqui.')
    expect(paraTela(f)).toEqual(t)
  })
  it('todos os tipos de bloco vão e voltam; o segundo menu oferece voltar', () => {
    const t = com([
      { id: 'a', tipo: 'menu', texto: 'Oi', opcoes: [{ id: 'o1', rotulo: 'Folha', palavras: ['folha'], destino: 'b' }, { id: 'o2', rotulo: 'Pessoa', palavras: [], destino: 'pessoa' }] },
      { id: 'b', tipo: 'menu', texto: 'Qual?', opcoes: [{ id: 'o1', rotulo: 'Férias', palavras: [], destino: 'c' }, { id: 'o2', rotulo: 'Outra', palavras: [], destino: 'd' }] },
      { id: 'c', tipo: 'coletar', texto: 'De quem?', dado: 'funcionario', seguinte: 'h' },
      { id: 'h', tipo: 'horario', setor: 'dp', seguinte: 'r' },
      { id: 'r', tipo: 'rotear', setor: 'dp', etiqueta: 'ferias', responsavel: 'fila' },
      { id: 'd', tipo: 'mensagem', texto: 'Certo.', seguinte: 'f' },
      { id: 'f', tipo: 'fim', texto: 'Obrigado!' },
    ])
    const f = daTela(t)
    expect(validarFluxo(f)).toEqual([])
    expect(paraTela(f)).toEqual(t)
    const um = passoDoFluxo(f, null, { tipo: 'iniciar' }, amb)
    expect(um.enviar[0]!.texto).not.toContain('Voltar')
    const dois = passoDoFluxo(f, um.estado, { tipo: 'mensagem', texto: '1' }, amb)
    expect(dois.enviar[0]!.texto).toMatch(/0\. Voltar$/)
    const tres = passoDoFluxo(f, dois.estado, { tipo: 'mensagem', texto: '1' }, amb)
    expect(passoDoFluxo(f, tres.estado, { tipo: 'mensagem', texto: 'Carlos Lima' }, { ...amb, dentroDoHorario: () => false })).toMatchObject({ fim: { setor: 'dp', etiquetas: ['ferias'], responsavel: 'fila' }, estado: { dados: { nome_funcionario: 'Carlos Lima' } } })
  })
  it('destino por escolher guarda como rascunho e a conferência acusa; laço também; bloco solto não entra', () => {
    const f = daTela(com([{ id: 'a', tipo: 'mensagem', texto: 'Oi', seguinte: null }, { id: 'solto', tipo: 'fim', texto: 'Ninguém chega' }]))
    expect(Object.keys(f.blocos)).toEqual(['a', 'pessoa'])
    expect(validarFluxo(f).map((p) => p.codigo)).toEqual(['BLOCO_INEXISTENTE'])
    expect(paraTela(f)!.blocos[0]).toMatchObject({ seguinte: null })
    const laco = daTela(com([{ id: 'a', tipo: 'mensagem', texto: 'Oi', seguinte: 'b' }, { id: 'b', tipo: 'mensagem', texto: 'Oi', seguinte: 'a' }]))
    expect(validarFluxo(laco).map((p) => p.codigo)).toContain('LACO')
  })
  it('o que a tela não desenha volta nulo, sem inventar', () => {
    const f = daTela(FluxoTela.parse(PARTIDA_DA_TELA))
    expect(paraTela({ ...f, blocos: { ...f.blocos, 'r-dp': { tipo: 'rotear', setor: 'dp', responsavel: 'carteira', texto: 'Já passo.' } } })).toBeNull()
  })
  it('a cláusula do aceite é a mesma da tela, letra por letra', () => {
    expect(hashDaClausula()).toBe('1e2b089abe8bdc2f6693632a4aa2ba0007712faa5b44e81fbb94b6fa8c029e6e')
  })
})
