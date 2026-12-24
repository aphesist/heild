import { dpDe } from '@/dados/painel'
import { fluxos } from '@/dados/simulacao'
import { banco } from '@/nucleo/banco'
import { plural } from '@/lib/plural'
import type { SetorIntegrante } from '@/theme/tipos'
import { comModelo, destinoDo, type Canal } from './envios'
import { registrarEnvio, registrarLeitor } from './envios-registro'

/** O que mandam os cartões prontos da demonstração (os do chat dos integrantes e os dos pedidos sugeridos). */

const fixo = (id: string) => registrarLeitor(id, (x) => (x === id ? { acao: id, dados: {} } : undefined))
fixo('k3')
fixo('sk2')
fixo('sim-fis1')
fixo('sim-dp1')
fixo('sim-pix')
fixo('sim-docs')

registrarEnvio('k3', () => {
  const p = destinoDo({ cliente: 'Café Central ME', setor: 'fiscal', contato: 'João Batista' })
  return { ...p, texto: `Oi, ${p.nome}! O PGDAS-D de outubro do Café Central foi transmitido. O DAS de R$ 1.390,00 vence em 20/11; segue a guia.`, anexos: [{ nome: 'DAS 10-2026 Café Central.pdf', tipo: 'guia', competencia: '10/2026' }] }
})

registrarEnvio('sk2', () => {
  const p = destinoDo({ cliente: 'Metalúrgica Andrade Ltda', setor: 'societario', contato: 'Helena Andrade' })
  return { ...p, texto: `Oi, ${p.nome}! A JUCESP pediu a sua assinatura no instrumento da alteração contratual. É assinatura eletrônica, pelo link do documento; leva 2 minutos.`, anexos: [{ nome: 'Alteração contratual · Metalúrgica Andrade.pdf', tipo: 'para assinar' }] }
})

registrarEnvio('sim-fis1', () => {
  const p = destinoDo({ cliente: 'Metalúrgica Andrade Ltda', setor: 'fiscal', contato: 'Rita Campos', canal: 'app' })
  return {
    ...p,
    texto: `Oi, ${p.nome}! Seguem as guias de 10/2026: ISS de R$ 4.812,40, vence em 20/11, e PIS/COFINS de R$ 7.215,90, vence em 25/11. Quando pagar, toque em “Recebi e paguei” no app.`,
    anexos: [
      { nome: 'ISS 10-2026.pdf', tipo: 'guia', competencia: '10/2026' },
      { nome: 'PIS-COFINS 10-2026.pdf', tipo: 'guia', competencia: '10/2026' },
    ],
  }
})

// A pergunta e a cobrança que o Atendimento prepara: o que o fluxo escreve é o que o cartão mostra e o que sai.
registrarEnvio('sim-pix', () => ({
  ...destinoDo({ cliente: 'Metalúrgica Andrade Ltda', setor: 'gestao_atendimento', contato: 'Rita Campos', conversa: 'cv1' }),
  texto: fluxos['atd-pix'].fim.crm!.texto,
}))

registrarEnvio('sim-docs', () => {
  const joao = destinoDo({ cliente: 'Padaria Pão Quente ME', setor: 'dp', contato: 'João Batista', conversa: 'cv2' })
  const cobrar = (cliente: string, setor: SetorIntegrante, falta: string, canal?: Canal) => {
    const p = destinoDo({ cliente, setor, canal })
    return { ...p, texto: `Oi, ${p.nome}! ${falta} Pode mandar por aqui ou pelo app, em Pendências.` }
  }
  return [
    { ...joao, texto: fluxos['atd-docs'].fim.crm!.texto },
    cobrar('Metalúrgica Andrade Ltda', 'contabil', 'Para fechar 10/2026, falta o extrato bancário de outubro.'),
    cobrar('Loja Bela Vista Eireli', 'notas', 'Faltam os XML de 3 notas de compra de outubro.', 'app'),
    cobrar('Transportes Rota Sul S.A.', 'fiscal', 'Para responder à SEFAZ-RS, falta o comprovante da operação do CT-e 0912.'),
    cobrar('Clínica Sorriso Ltda', 'societario', 'O certificado digital A1 da empresa está para vencer e falta o arquivo novo.', 'app'),
  ]
})

/** Clientes com folha no pedido da demonstração: os que o escritório tem cadastrados e, nos totais, o resto da carteira. */
const COM_FOLHA = 9
registrarEnvio('sim-dp1', () => {
  const comFolha = banco
    .ler('cliente')
    .map((c) => ({ id: c.id, ativos: dpDe(c.id).quadro.ativos }))
    .filter((c) => c.ativos > 0)
    .slice(0, COM_FOLHA)
  const envios = comFolha.map((c) => {
    const p = destinoDo({ clienteId: c.id, setor: 'dp' })
    return { ...p, ...comModelo('Oi, {{contato}}! A prévia da folha de 11/2026 está pronta para a sua conferência, com {{empregados}}. Se estiver tudo certo, responda por aqui; se algo mudou, conte o quê.', { contato: p.nome, empregados: plural(c.ativos, 'empregado', 'empregados') }), anexos: [{ nome: 'Prévia da folha 11-2026.pdf', tipo: 'folha', competencia: '11/2026' }] }
  })
  const resto = COM_FOLHA - envios.length
  return envios.map((e, i) => (i === 0 && resto > 0 ? { ...e, mais: `E mais ${plural(resto, 'cliente', 'clientes')} da carteira, com a mesma mensagem.` } : e))
})
