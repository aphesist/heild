/**
 * Cláusula de aceite do WhatsApp não oficial (docs/planos/apis/WHATSAPP.md,
 * 4.1, no `main`). O texto é o do contrato, sem mudar uma palavra. Mudou o
 * texto, muda a versão: o número segue por 30 dias, com aviso, até o novo aceite.
 */
export const VERSAO_CLAUSULA = 1
export const DIAS_PARA_NOVO_ACEITE = 30

export const CLAUSULA_TITULO = 'WhatsApp por integração não oficial.'
export const CLAUSULA_TEXTO =
  'O Contratante declara ciência de que a integração com o WhatsApp oferecida pela Heild no plano padrão usa conexão não oficial com o WhatsApp Web, que não é autorizada pela Meta e está em desacordo com os Termos de Serviço do WhatsApp. Em consequência, (i) a Meta pode, a qualquer momento e sem aviso, restringir, suspender ou banir o número conectado, inclusive de forma definitiva; (ii) a Heild não garante a disponibilidade da integração, que pode parar quando o WhatsApp mudar; (iii) o risco de banimento aumenta com o envio de mensagens em massa, para contatos que não pediram para receber mensagens ou com conteúdo repetido; (iv) o Contratante é responsável por obter e registrar o consentimento dos destinatários e por respeitar os pedidos de descadastro. (v) o Contratante assume a responsabilidade pelo banimento ou restrição do número decorrente de mau uso, em especial envio em massa, envio sem consentimento ou descumprimento das boas práticas de envio que o sistema aplica e informa. A Heild mantém o histórico das conversas na plataforma, mas não responde pela perda do número nem pelo conteúdo armazenado no aparelho. Para envios em massa ou para quem não aceitar esses riscos, a Heild oferece a integração com a API oficial do WhatsApp Business, contratada e paga pelo Contratante diretamente à Meta. O aceite desta cláusula no sistema, pelo Administrador do Contratante, fica registrado com data, hora e versão do texto.'

/** SHA-256 de `título + texto` da versão 1 (para os aceites do escritório de exemplo). */
export const HASH_CLAUSULA_V1 = '1e2b089abe8bdc2f6693632a4aa2ba0007712faa5b44e81fbb94b6fa8c029e6e'

/** Impressão digital do texto aceito (SHA-256; sem `crypto.subtle`, uma soma simples, marcada como tal). */
export async function hashDoTexto(texto: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
  }
  let h = 0x811c9dc5
  for (let i = 0; i < texto.length; i++) h = Math.imul(h ^ texto.charCodeAt(i), 0x01000193)
  return `fnv1a-${(h >>> 0).toString(16)}`
}
