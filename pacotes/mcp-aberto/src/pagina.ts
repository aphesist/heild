import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { escapar } from './texto.ts'

/**
 * As telas do consentimento, servidas pela API: HTML sem script, com os tokens do design system
 * (`marca/tokens.css`, cópia de `design-system/tokens.css` sem as fontes) e a logo estática de
 * `design-system/logos/`. Claro e escuro seguem a preferência da pessoa.
 */
const pasta = path.join(import.meta.dirname, 'marca')
const ler = (a: string) => readFileSync(path.join(pasta, a), 'utf8')
const comoImagem = (a: string) => `data:image/svg+xml;base64,${Buffer.from(ler(a)).toString('base64')}`
const LOGO_CLARO = comoImagem('heild-wordmark-tinta.svg')
const LOGO_ESCURO = comoImagem('heild-wordmark-papel.svg')

const ESTILO = `${ler('tokens.css')}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: var(--espaco-4); background: var(--fundo); color: var(--texto); font: 400 14px/20px var(--font-texto); }
main { width: 100%; max-width: 460px; background: var(--superficie); border-radius: var(--raio-painel); box-shadow: var(--sombra-painel); padding: var(--espaco-8); }
.logo { display: block; width: 112px; margin-bottom: var(--espaco-8); }
h1 { margin: 0 0 var(--espaco-2); font: 300 24px/32px var(--font-titulo); letter-spacing: -0.025em; }
p { margin: 0 0 var(--espaco-4); }
.suave { color: var(--texto-suave); }
.rotulo { font-size: 12px; line-height: 16px; color: var(--texto-suave); }
label.campo { display: block; margin-bottom: var(--espaco-4); font-weight: 500; }
input[type=text], input[type=email], input[type=password] { display: block; width: 100%; margin-top: var(--espaco-1); padding: var(--espaco-3) var(--espaco-4); border: 1px solid var(--borda); border-radius: var(--raio-lg); background: var(--elevada); color: var(--texto); font: 400 16px/20px var(--font-texto); }
fieldset { margin: 0 0 var(--espaco-4); padding: var(--espaco-4); border: 1px solid var(--borda); border-radius: var(--raio-lg); }
legend { padding: 0 var(--espaco-1); font-weight: 500; }
label.opcao { display: flex; gap: var(--espaco-2); align-items: flex-start; padding: var(--espaco-1) 0; min-height: 28px; }
input[type=checkbox] { width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--primaria); flex: none; }
dl { margin: 0 0 var(--espaco-4); display: grid; grid-template-columns: auto 1fr; gap: var(--espaco-1) var(--espaco-4); }
dt { color: var(--texto-suave); } dd { margin: 0; overflow-wrap: anywhere; }
.botoes { display: flex; flex-wrap: wrap; gap: var(--espaco-2); margin-top: var(--espaco-6); }
button { min-height: 44px; padding: 0 var(--espaco-6); border: 1px solid var(--borda); border-radius: var(--raio-pilula); background: var(--elevada); color: var(--texto); font: 500 14px/20px var(--font-texto); cursor: pointer; }
button.principal { background: var(--primaria); color: var(--texto-sobre-primaria); border-color: var(--primaria); }
:focus-visible { outline: 2px solid var(--anel-foco); outline-offset: 2px; }
.erro { color: var(--erro-texto); font-weight: 500; } .atencao { color: var(--atencao-texto); }
`
const HASH_ESTILO = createHash('sha256').update(ESTILO).digest('base64')

/**
 * CSP da tela: sem script, sem moldura (clickjacking) e com o formulário indo só para a Heild e,
 * no fim, para o retorno já validado (o navegador aplica `form-action` também ao redirecionamento).
 */
export function cabecalhosDaPagina(retorno?: string): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${HASH_ESTILO}'; img-src data:; form-action 'self'${retorno ? ` ${new URL(retorno).origin}` : ''}; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    // `same-origin` e não `no-referrer`: com este o navegador manda `Origin: null` no formulário.
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
  }
}

const casca = (titulo: string, corpo: string) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapar(titulo)} · Heild</title><style>${ESTILO}</style></head>
<body><main><picture><source media="(prefers-color-scheme: dark)" srcset="${LOGO_ESCURO}"><img class="logo" src="${LOGO_CLARO}" alt="Heild"></picture>
${corpo}
</main></body></html>`

export const paginaDeErro = (titulo: string, mensagem: string) => casca(titulo, `<h1>${escapar(titulo)}</h1><p>${escapar(mensagem)}</p><p class="suave">Volte ao assistente e tente de novo. Se continuar, fale com o Administrador do escritório.</p>`)

/** O retorno do Claude é igual para todos os clientes dele: só a pessoa sabe se a ligação é dela. */
const SO_SE_FOI_VOCE = '<p class="atencao"><strong>Só continue se foi você que iniciou esta conexão agora, no seu assistente.</strong> Se alguém mandou este link, feche a página.</p>'

export function paginaDeEntrada(o: { pedido: string; fornecedor: string; demonstracao: boolean; erro?: string; email?: string }): string {
  return casca(
    'Entrar',
    `<h1>Entre para ligar um assistente</h1>
${SO_SE_FOI_VOCE}
<p class="suave">O pedido chegou pelo ${escapar(o.fornecedor)}. Use a sua conta da Heild. No próximo passo você vê o que o assistente poderá consultar e propor, e decide.</p>
${o.erro ? `<p class="erro" role="alert">${escapar(o.erro)}</p>` : ''}
<form method="post" action="/oauth/autorizar/entrar" autocomplete="on">
<input type="hidden" name="pedido" value="${escapar(o.pedido)}">
${
  o.demonstracao
    ? `<label class="campo">Escritório<input type="text" name="escritorio_id" value="esc-andrade" required maxlength="80"></label>
<label class="campo">Conta<input type="text" name="usuario_id" value="u1" required maxlength="80"></label>
<p class="rotulo">Entrada de demonstração: só existe no ambiente local.</p>`
    : `<label class="campo">E-mail<input type="email" name="email" value="${escapar(o.email ?? '')}" required maxlength="200" autocomplete="username"></label>
<label class="campo">Senha<input type="password" name="senha" required maxlength="200" autocomplete="current-password"></label>
<label class="campo">Código do autenticador<input type="text" name="codigo" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
<p class="rotulo">Administrador e Gestor precisam do código de seis números. Os demais, só se ligaram a verificação em duas etapas.</p>`
}
<div class="botoes"><button class="principal" type="submit">Continuar</button></div>
</form>`,
  )
}

export interface DadosDoConsentimento {
  pedido: string
  /** O nome que o Administrador deu ao conector (o declarado pelo aplicativo não aparece). */
  aplicativo: string
  fornecedor: string
  empresa: string
  origem: string
  /** O retorno completo. */
  destino: string
  local: boolean
  pessoa: string
  escritorio: string
  setores: { id: string; nome: string }[]
  propor: boolean
  dias: number
  /** Quantas conexões vivas a pessoa já tem com este conector. */
  jaTem: number
  erro?: string
}

export function paginaDeConsentimento(o: DadosDoConsentimento): string {
  return casca(
    'Autorizar assistente',
    `<h1>Ligar o ${escapar(o.aplicativo)} à Heild?</h1>
${SO_SE_FOI_VOCE}
<p class="suave">Ele passa a consultar os dados abaixo em seu nome, nunca além do que a sua conta já vê.</p>
<dl><dt>Conta</dt><dd>${escapar(o.pessoa)}, ${escapar(o.escritorio)}</dd>
<dt>Conector</dt><dd>${escapar(o.aplicativo)}, liberado pelo Administrador (${escapar(o.fornecedor)}, ${escapar(o.empresa)})</dd>
<dt>Identificação</dt><dd>${escapar(o.origem)}</dd>
<dt>Volta para</dt><dd><strong>${escapar(o.destino)}</strong></dd></dl>
${o.jaTem ? `<p class="atencao">Você já tem ${o.jaTem === 1 ? 'uma conexão ativa' : `${o.jaTem} conexões ativas`} com este conector. Autorizar cria outra, e não troca a anterior.</p>` : ''}
${o.local ? '<p class="atencao">Este aplicativo roda no seu computador.</p>' : ''}
${o.erro ? `<p class="erro" role="alert">${escapar(o.erro)}</p>` : ''}
<form method="post" action="/oauth/autorizar/decidir">
<input type="hidden" name="pedido" value="${escapar(o.pedido)}">
<fieldset><legend>Poderá consultar</legend>
${o.setores.map((s) => `<label class="opcao"><input type="checkbox" name="setor" value="${escapar(s.id)}" checked><span>${escapar(s.nome)}</span></label>`).join('\n')}
</fieldset>
${
  o.propor
    ? `<fieldset><legend>Poderá propor</legend>
<label class="opcao"><input type="checkbox" name="propor" value="1" checked><span>Criar propostas nesses setores. Cada uma vira um cartão de aprovação na Heild, e nada acontece até você aprovar lá.</span></label>
</fieldset>`
    : ''
}
<p class="rotulo">O que o assistente consultar vai para ${escapar(o.empresa)}, com quem o seu escritório já aceitou compartilhar. A autorização vale ${o.dias} dias, e você pode revogar quando quiser em Configurações. Trocar a senha não desliga o assistente. Toda consulta fica registrada.</p>
<div class="botoes"><button class="principal" type="submit" name="decisao" value="autorizar">Autorizar</button><button type="submit" name="decisao" value="recusar">Recusar</button></div>
</form>`,
  )
}
