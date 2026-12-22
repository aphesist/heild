import type { ModeloEmail } from '../filas.ts'
import type { Mensagem } from './envio.ts'

/**
 * Os e-mails da E2. Sem nome de documento, valor nem dado do cliente: o e-mail só chama para o app.
 * HTML mínimo, sem imagem nem estilo próprio, até a marca ter um modelo de e-mail no design system.
 */
const escapar = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const linha = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120)

export interface DadosEmail {
  escritorio: string
  nome: string
  empresa: string
  url: string
  quantidade?: number
}

export function montarEmail(modelo: ModeloEmail, para: string, d: DadosEmail): Mensagem {
  const e = { ...d, escritorio: linha(d.escritorio), nome: linha(d.nome), empresa: linha(d.empresa) }
  const n = d.quantidade ?? 1
  const m: Record<ModeloEmail, { assunto: string; frases: string[]; botao: string; fim: string[] }> = {
    convite_app: {
      assunto: `${e.escritorio} convidou você para o app do cliente`,
      frases: [`Olá, ${e.nome}.`, `${e.escritorio} abriu o seu acesso ao app do cliente de ${e.empresa}. Por ele você envia o que o escritório pede, baixa guias e documentos e abre pedidos.`],
      botao: 'Criar meu acesso',
      fim: ['O link vale por 7 dias e só pode ser usado uma vez.', 'Se você não esperava este convite, ignore este e-mail.'],
    },
    empresa_nova: {
      assunto: `Você agora acompanha ${e.empresa} no app do cliente`,
      frases: [`Olá, ${e.nome}.`, `${e.escritorio} incluiu ${e.empresa} no seu acesso. Entre com a mesma senha e troque de empresa no alto da tela.`],
      botao: 'Abrir o app',
      fim: [],
    },
    documento_disponivel: {
      assunto: `${e.escritorio} enviou um documento de ${e.empresa}`,
      frases: [`Olá, ${e.nome}.`, `Há um documento novo de ${e.empresa} no app do cliente.`],
      botao: 'Ver o documento',
      fim: ['Por segurança, o arquivo não vai no e-mail.'],
    },
    documentos_para_mim: {
      assunto: `${n === 1 ? 'O documento que você pediu' : `Os ${n} documentos que você pediu`} no app do cliente`,
      frases: [`Olá, ${e.nome}.`, `${n === 1 ? 'O documento está' : 'Os documentos estão'} no app, em ${e.empresa}.`],
      botao: 'Abrir no app',
      fim: ['Por segurança, o arquivo não vai no e-mail.'],
    },
  }
  const x = m[modelo]
  return {
    para,
    assunto: x.assunto,
    texto: [...x.frases, `${x.botao}: ${d.url}`, ...x.fim, e.escritorio].join('\n\n'),
    html: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escapar(x.assunto)}</title></head><body>${x.frases.map((f) => `<p>${escapar(f)}</p>`).join('')}<p><a href="${escapar(d.url)}">${escapar(x.botao)}</a></p>${x.fim.map((f) => `<p>${escapar(f)}</p>`).join('')}<p>${escapar(e.escritorio)}</p></body></html>`,
  }
}
