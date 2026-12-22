# BE-MCP · O MCP aberto a assistentes de IA (parte da E8)

O escritório liga na Heild o assistente que já usa (Claude, ChatGPT, Copilot Studio). O assistente **consulta** dentro do que a pessoa autorizou e **propõe**: a proposta vira cartão de aprovação na Heild, e só a pessoa que autorizou decide, lá dentro. Pelo MCP nada executa. Sem n8n, Make nem Zapier.

Vem **desligado por escritório**. Nada foi aplicado em nuvem.

## O que há

| Parte | Onde |
|---|---|
| Servidor MCP, OAuth, telas e gestão | `pacotes/mcp-aberto/src` |
| Encaixe na API (sessão, leitura, evento) | `servidor/src/mcp-aberto.ts` |
| Proposta (confere e cria o cartão) | `servidor/src/executor/proposta.ts` |
| Tabelas `mcp_*` | `app/supabase/migrations/20261222160000_mcp_aberto.sql` |
| Testes | `pacotes/mcp-aberto/testes` (`npm run test:mcp`) |

### Endereços

- `POST /mcp/aberto`: o MCP (especificação de 28/07/2026, sem sessão; atende também clientes das de 2025).
- `/.well-known/oauth-protected-resource[/mcp/aberto]`, `/.well-known/oauth-authorization-server` e `/.well-known/openid-configuration`.
- `/oauth/autorizar`, `/oauth/token`, `/oauth/revogar`, `/oauth/registrar`.
- `/v1/mcp-aberto...`: a gestão, com o login normal da Heild (tabela mais abaixo).

### Ferramentas

- **Leitura (7):** `tarefa_listar`, `tarefa_obter`, `cliente_listar`, `cliente_obter`, `obrigacao_listar`, `evento_listar`, `aprovacao_listar` (só as propostas da própria conexão).
- **Proposta (23), todas `propor_*`:** 10 de tarefa, 4 de cliente, cancelar obrigação e 8 processos de setor: atendimento (2), contábil (2), DP, fiscal (2) e societário.
- A lista é fechada em `ferramentas.ts`. Ferramenta nova do catálogo não aparece aqui sozinha. Ficam fora: decidir aprovação, configuração, contas, cofre, conectores, comunicação interna, fusão de clientes e reordenação.
- Cada pessoa só vê as que alcança. A resposta tem teto de 6.000 caracteres (a página encolhe, com o cursor certo).

### Escopo

`leitura:geral` (cadastro de clientes e itens sem setor), `leitura:<setor>` e `propor`. O escopo só estreita: cada linha passa antes por `autorizar` com o perfil **de agora** (setor, carteira, papel). Perder um setor, ser desligado ou virar Gestor sem segundo fator vale na chamada seguinte.

### Quem decide, e o que a decisão vale

- Só quem autorizou o assistente decide a proposta, e a decisão **vale como a própria pessoa pedir a ação pela tela**: roda como ela, com o perfil de agora, sem nada pré-liberado.
- Se a regra exigir a aprovação de outra pessoa, nada executa: nasce o mesmo cartão que o pedido pela tela criaria, e a resposta traz `dados.executado: null` e `dados.aguardando_aprovacao`. A segregação que mora nas regras do domínio também é conferida de novo.
- O assistente só vê a proposta que a pessoa poderia pedir hoje, inclusive nos processos de setor.
- **Limite de hoje:** `autorizar` ainda não pede a aprovação de outra pessoa quando quem age é uma pessoa (só quando é integrante), e o cartão do caminho normal nasceria sem ninguém em `pode_aprovar`. Quem criar a alçada entre pessoas precisa preencher esse campo em `pedirAprovacao`; o MCP herda sem mudança. O teste (`testes/alcada.test.ts`) liga a regra dentro do próprio `autorizar`.

### Revogação e propostas pendentes

As pendentes continuam, e o cartão passa a dizer "(conexão revogada em DD/MM/AAAA)", com a data também em `extras.mcp_aberto.conexao_revogada_em`. Vale para qualquer revogação. Com `recusar_pendentes: true`, quem revoga (a pessoa ou o Administrador) recusa junto todas as daquela conexão, com um evento por cartão e um da recusa em conjunto. Funciona também em conexão já revogada. Proposta e revogação usam a mesma trava: depois de revogar, nenhuma proposta nasce.

### Como um aplicativo prova de quem é

O nome declarado não vale nada. Há dois caminhos, e nos dois o código de autorização só vai para um endereço do fornecedor:

| Caminho | A prova |
|---|---|
| Documento do aplicativo (Claude, ChatGPT) | O `client_id` é uma URL em `claude.ai` ou `chatgpt.com`, lida por https, e o documento só pode trazer retornos da lista do mesmo fornecedor (ou localhost, para aplicativo instalado) |
| Registro dinâmico (Copilot Studio) | Todos os retornos precisam ser do mesmo fornecedor da lista; o nome mostrado é o do dono do retorno, mesmo que o pedido declare outro |

| Fornecedor | Retornos aceitos |
|---|---|
| Anthropic | `https://claude.ai/api/mcp/auth_callback` |
| OpenAI | `https://chatgpt.com/connector_platform_oauth_redirect` e `https://chatgpt.com/connector/oauth/<id>` |
| Microsoft | `https://global.consent.azure-apim.net/redirect/<sufixo>` |

O que isso **não** prova: em qual conta do fornecedor o assistente está. O caso mais fraco é o da Microsoft, porque qualquer cliente do Power Platform recebe um retorno nesse endereço. A pessoa que autoriza precisa ter começado a ligação ela mesma. Com localhost, a prova é só de que o código fica na máquina de quem autorizou.

## Segurança

Cada linha tem teste, quase todas em `testes/seguranca.test.ts`.

| Risco | Defesa |
|---|---|
| Redirecionamento aberto | Retorno comparado letra por letra antes de qualquer redirecionamento; em localhost só a porta varia |
| Troca de servidor ou aplicativo (mix-up) | `iss` em toda resposta de autorização, também no erro; código e renovação presos ao aplicativo |
| Reuso de código | Uso único, 60 s; o segundo uso derruba a conexão; PKCE errado consome o código |
| Reuso de renovação | Rotativa; o token velho de volta derruba a conexão |
| Token de outro recurso | O do MCP não abre `/v1`, o login não abre o MCP, e o `resource` é conferido |
| CSRF e roubo de clique | Pedido assinado (10 min) preso a cookie `HttpOnly; SameSite=Strict`, `Origin` conferido, CSP sem script e sem moldura |
| SSRF na leitura do documento do aplicativo | Domínio da lista, só https/443, endereço público fixado na conexão, sem redirecionamento, 32 KB, 5 s |
| Aplicativo falso | Lista fechada de fornecedores e retornos; a tela mostra o domínio e o destino |
| Instrução em dado de cliente | Envelope `proveniencia` antes de `dados`, caracteres invisíveis removidos, e nenhuma ferramenta que execute |
| Vazamento entre escritórios e setores | RLS forçada, `autorizar` e o recorte da conexão; registro proibido e inexistente dão a mesma resposta |
| Segredo em log, erro ou banco | Só hash no banco; log sem query, corpo ou token; erro interno com frase fixa |
| Atalho para alçada | A decisão não libera a ferramenta: a regra é conferida de novo como se a pessoa pedisse |
| Cartão forjado | Decidir confere a conexão no banco e o dono do cartão |
| Consumo | 120 chamadas/min por conexão, 600 por escritório, 30 propostas pendentes por conexão, 10 logins/min por conta |

Prazos: acesso 15 min, conexão 90 dias sem esticar. A trilha `mcp_chamada` (quem, assistente, ferramenta, linhas, bytes, resultado) é só de inserção e gravada **antes** de responder: se falhar, o dado não sai. Autorizar, revogar, ligar, desligar, propor e decidir são eventos na cadeia. As leituras também entram em `evento_leitura`.

## Para ligar em produção

1. Aplicar a migração pelo caminho de sempre (`aplicar-projeto`).
2. Dar à API um endereço público em https, na porta 443, e as variáveis:

| Variável | Valor |
|---|---|
| `HEILD_MCP_URL_PUBLICA` | só a origem, ex. `https://api.exemplo.com.br` |
| `HEILD_MCP_SEGREDO` | aleatório, 32 caracteres ou mais |
| `HEILD_SUPABASE_PUBLISHABLE_KEY` | chave publicável do projeto (login na tela de consentimento) |
| `HEILD_MCP_LIMITE_CONEXAO`, `HEILD_MCP_LIMITE_ESCRITORIO`, `HEILD_MCP_PROPOSTAS_PENDENTES` | opcionais (120, 600, 30) |

   Sem as duas primeiras, fora da demonstração, o MCP não sobe e o resto da API segue normal.
3. **Atrás de proxy**, preencher `HEILD_PROXIES_CONFIAVEIS` com os IPs ou redes do proxy, por vírgula (ex.: `10.0.0.5, 10.1.0.0/16`). Vazio, que é o padrão, a API ignora o `X-Forwarded-For`, enxerga todo mundo com o endereço do proxy, e os limites por endereço (login 30/min, registro 60/min, autorização 60/min) ficam divididos entre todos. "Confiar em todos" (`true`, `*`, `/0`, número de saltos) derruba a subida: cada um escolheria o próprio endereço. Vale para a API inteira.
4. O Administrador liga em Configurações, aceitando cada fornecedor.

## Roteiro por assistente

Conferido na documentação oficial em 22/12/2026, **não testado com os assistentes de verdade** (falta o endereço público). A URL a colar é sempre `https://<api>/mcp/aberto`. Depois, a pessoa entra com a conta da Heild, escolhe os setores e autoriza.

**Claude** (o plano gratuito aceita um conector)
- Team e Enterprise: Organization settings › Connectors › Add › Custom › Web, nome e URL; em OAuth, "Claude's OAuth client (CIMD)"; Add. Depois cada membro clica em Connect.
- Pro e Max: + Add › Add custom connector.
- Claude Code também conecta, com retorno em localhost.
- Fontes: `claude.com/docs/connectors/building/authentication`, `support.claude.com/en/articles/11175166`.

**ChatGPT** (Business, Enterprise e Edu, na web)
- `chatgpt.com/plugins` › + › Add custom MCP server › nome › Server URL › OAuth › aceitar o aviso › Create as a plugin.
- Fontes: `developers.openai.com/apps-sdk/build/auth`, `help.openai.com/en/articles/12584461`.

**Copilot Studio** (exige generative orchestration)
- Tools › Add a tool › New tool › Model Context Protocol › nome, descrição e URL › OAuth 2.0 › Dynamic discovery › Create › Next › Create a new connection › Add to agent.
- **Duas suposições a confirmar no piloto:** a Microsoft não publica o retorno do assistente de MCP nem diz se ele manda PKCE. Aceitamos `https://global.consent.azure-apim.net/redirect/<sufixo>`, o do conector personalizado. Se o retorno for outro, é uma linha em `fornecedores.ts`; se não mandar PKCE, não conecta, e a exigência não deve cair.
- Fonte: `learn.microsoft.com/microsoft-copilot-studio/mcp-add-existing-server-to-agent`.

M365 e Google Workspace ficam para depois.

## O que a tela de Configurações vai precisar

Nada foi mexido em `app/`. Em Configurações › Integrações:

| Tela | Chamada |
|---|---|
| Situação, endereço para copiar, quem aceitou, fornecedores | `GET /v1/mcp-aberto` |
| Ligar (Administrador), com o aceite de cada fornecedor | `POST /v1/mcp-aberto/ligar` `{ fornecedores: ["anthropic"], aceite: true }` |
| Desligar (Administrador); avisar que revoga todas as conexões | `POST /v1/mcp-aberto/desligar` `{}` |
| Conexões: assistente, pessoa, setores, último uso, validade, situação | `GET /v1/mcp-aberto/conexoes?cursor&limite` |
| Revogar; oferecer "recusar também as propostas pendentes" | `POST /v1/mcp-aberto/conexoes/revogar` `{ conexao_id, recusar_pendentes: false }`, devolve `propostas_recusadas` |
| O que este aplicativo fez | `GET /v1/mcp-aberto/chamadas?conexao_id&cursor&limite` |

O Administrador vê todas as conexões; as demais pessoas, só as suas. No cartão, `extras.mcp_aberto` traz `aplicativo` e `fornecedor` (para o selo "pelo Claude") e `extras.argumentos_tela`, os campos propostos. Falta também rótulo em português para esses campos (hoje sai o nome técnico, como `campos.prioridade`).

## Decisões

As cinco primeiras foram aceitas pela coordenação em 22/12/2026; a 1 e a 4 com as condições descritas acima. As demais seguem como proposta.

1. **Só quem autorizou decide a proposta**, nem o Administrador.
2. **Fornecedores em lista fechada** (Anthropic, OpenAI, Microsoft). Outro entra por código, não por configuração.
3. **Desligar revoga** todas as conexões: religar pede autorização nova de cada pessoa. Tirar um fornecedor revoga as dele.
4. **Revogar não cancela** as propostas já pendentes: elas seguem na Heild até a pessoa decidir ou vencer (48 h).
5. **Evento sem setor e sem cliente** (contas, permissões, conectores) não sai pelo MCP.
6. A tela de consentimento usa a fonte da marca se estiver no aparelho e, se não, a do sistema: servir a fonte pediria arquivo e regra a mais.
7. Sem `private_key_jwt` nem aplicativo pré-registrado: nenhum dos três exige.

## Arquivos compartilhados alterados

- `servidor/src/executor/executor.ts`: `pedirAprovacao` ganha o parâmetro opcional `deFora`.
- `servidor/src/executor/aprovacao.ts`: decidir reconhece a proposta de fora; `recusarPropostas`, e a gravação da decisão virou função própria (`gravarDecisao`), sem mudar o caminho dos integrantes.
- `servidor/src/executor/leitura.ts`: `ler` ganha o parâmetro opcional `recorte`.
- `servidor/src/config.ts` (`HEILD_PROXIES_CONFIAVEIS`), `servidor/src/app.ts` (montagem e `trustProxy`) e `contratos.ts` (rotas de gestão no OpenAPI; `openapi.json` regenerado).
- `servidor/{package.json,tsconfig.json,vitest.config.ts}`, `package.json`, `package-lock.json` e `.github/workflows/backend.yml` (suíte nova).

## Testes

Rodados em 22/12/2026, contra Postgres 16 local com RLS:

| Suíte | Resultado |
|---|---|
| MCP aberto (`npm run test:mcp`) | 107 passaram, três rodadas seguidas iguais |
| API (`npm test`) | 149 passaram, 2 pulados (os da nuvem) |
| Motor (`npm run test:b2`) | 38 passaram |
| Integrantes (`npm run test:b3`) | 77 passaram, **1 falha que já existia** |
| Typecheck, lint, tipos do app e contratos | sem erro |

A falha é `triagem.test.ts`, "horário ligado: fora dele...". O teste espera uma tarefa agendada para 23/11/2026, data que já passou, e a fila a executa na hora. Falha igual em `backend` sem este trabalho, e a coordenação já a corrigiu no PR #60, que entra antes deste.

O teste de ponta a ponta usa o cliente oficial (`@modelcontextprotocol/client`) por HTTP: descobre os metadados, autoriza com PKCE, entra com senha e segundo fator (Supabase falso, com o contrato do verdadeiro), consente, lista, lê, propõe e renova. No fim, confere que as tarefas não mudaram e que o cartão nasceu.

**Não testado:** os assistentes de verdade, o Supabase Auth de verdade na tela de consentimento e a API atrás de proxy.
