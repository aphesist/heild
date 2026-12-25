# BE-MCP · O MCP aberto a assistentes de IA (parte da E8)

O escritório liga na Heild o assistente que já usa (Claude, ChatGPT, Copilot Studio). O assistente **consulta** dentro do que a pessoa autorizou e **propõe**: a proposta vira cartão de aprovação na Heild, e só a pessoa que autorizou decide, lá dentro. Pelo MCP nada executa. Sem n8n, Make nem Zapier.

Vem **desligado por escritório**. Nada foi aplicado em nuvem.

## O que há

| Parte | Onde |
|---|---|
| Servidor MCP, OAuth, telas e gestão | `pacotes/mcp-aberto/src` |
| Encaixe na API (sessão, leitura, evento) | `servidor/src/mcp-aberto.ts` |
| Proposta (confere e cria o cartão) | `servidor/src/executor/proposta.ts` |
| Trava do cartão que guarda ação | `servidor/src/executor/cartao.ts` e o gatilho `cartao_so_pela_decisao` (BE-SYNC) |
| Tabelas `mcp_*` | `app/supabase/migrations/20261222160000_mcp_aberto.sql` |
| Testes | `pacotes/mcp-aberto/testes` (`npm run test:mcp`) |

### Endereços

- `POST /mcp/aberto`: o MCP (especificação de 28/07/2026, sem sessão; atende também clientes das de 2025).
- `/.well-known/oauth-protected-resource[/mcp/aberto]` e `/.well-known/oauth-authorization-server`. Não há descoberta do OpenID: a Heild não é provedor de identidade.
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
- Se a regra exigir a aprovação de outra pessoa, nada executa: nasce o mesmo cartão que o pedido pela tela criaria, com quem pode aprovar já escolhido (nunca quem pediu), e a resposta traz `dados.executado: null` e `dados.aguardando_aprovacao`. Esse segundo cartão, aprovado, roda como quem pediu. Se ninguém puder aprovar, a decisão é recusada com `SEM_APROVADOR` e a proposta segue pendente. A segregação que mora nas regras do domínio também é conferida de novo.
- O assistente só vê a proposta que a pessoa poderia pedir hoje, inclusive nos processos de setor.
- **Limite de hoje:** `autorizar` ainda não pede a aprovação de outra pessoa quando quem age é uma pessoa (só quando é integrante). Os testes (`testes/alcada.test.ts`) ligam a regra dentro do próprio `autorizar`. A escolha de quem aprova é a da BE-E7B (`02a1ac1`, PR #64), trazida para cá no caminho comum; a proposta de fora pula essa escolha, porque quem a decide é só quem autorizou.

### Revogação e propostas pendentes

Com a conexão **revogada ou vencida**, aprovar é recusado, com ou sem edição: a pessoa só pode recusar, ou deixar o cartão expirar (48 h). Revogar costuma ser reação a uma suspeita, e a proposta de uma conexão suspeita não deve ser aprovada por engano; o custo é refazer o pedido. **Isto revê o item 3 da primeira leitura**, que deixava aprovar com o aviso (decisão da coordenação, 23/12/2026). No vencimento, o cartão não muda sozinho: o motivo aparece ao tentar aprovar.

Na revogação comum, o cartão continua visível e a prévia dele ganha uma primeira linha: "Atenção: Conexão revogada em DD/MM/AAAA; peça de novo ao assistente depois de reconectar. Só dá para recusar." O resumo do cartão não muda, porque o gatilho da BE-SYNC o congela. A data também fica em `extras.mcp_aberto.conexao_revogada_em`.

Quando a Heild revoga **por sinal de vazamento** (código ou renovação reusados), as pendentes da conexão são recusadas junto, pelo sistema, com o motivo no cartão e um evento por cartão. A proposta pode não ter vindo do assistente da pessoa. Vale também quando o sinal chega com a conexão já revogada. Cada recusa é isolada: se uma falhar, a revogação e as outras valem, e o evento diz quantas ficaram. Com `recusar_pendentes: true`, quem revoga (a pessoa ou o Administrador) recusa junto todas as daquela conexão, com um evento por cartão e um da recusa em conjunto. Funciona também em conexão já revogada. A pessoa pode revogar todas as suas de uma vez. Proposta e revogação usam a mesma trava: depois de revogar, nenhuma proposta nasce.

**Trocar a senha não revoga a conexão**, nem encerrar as sessões no Supabase: o token do MCP é da Heild. A lista de conexões e a tela de consentimento dizem isso. A cada renovação (15 min) a Heild confere se o login que autorizou ainda é o daquela conta em `conta_auth`; se não for, a conexão cai. Desligar a pessoa corta na chamada seguinte.

### Conectores liberados

Aceitar o fornecedor não basta. O Administrador cadastra **cada conector**, com um nome, por um destes dois:

- **Endereço de retorno**, inteiro e exato (com o sufixo). É o caminho normal.
- **`client_id`**: a URL do documento do aplicativo, ou o código que saiu do registro dinâmico.

Sem conector cadastrado ninguém autoriza: depois do login, a tela diz "Este conector não foi liberado pelo seu escritório", e nada é emitido. A tela não mostra o endereço recusado, para ninguém ser convencido a pedir a liberação dele. No consentimento, o título é o nome dado pelo Administrador e o retorno aparece inteiro; o nome que o aplicativo declara não aparece em tela nenhuma. Remover um conector revoga na hora as conexões dele. O teto é de 50 por escritório.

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

**O que ainda não fica provado.** Na Microsoft o sufixo separa um conector do outro, e o cadastro resolve. No Claude, e no retorno único do ChatGPT, o endereço é o mesmo para todos os clientes: o cadastro prova o fornecedor, não a conta. Quem protege aí é o fornecedor, ao conferir o `state` de quem começou a ligação, e a própria pessoa. Por isso as duas telas dizem em destaque para só continuar quem iniciou a conexão, a de consentimento diz quantas conexões a pessoa já tem com aquele conector, e toda conexão nova vira um evento na linha do tempo e um aviso no sino da pessoa e dos Administradores ativos (conector, hora, endereço de onde autorizou), com o atalho para revogar. O aviso grava junto com a conexão: se ele falhar, ela não nasce. No ChatGPT, prefira cadastrar `https://chatgpt.com/connector/oauth/<id>`, se for esse o retorno mostrado. Com localhost, a prova é só de que o código fica na máquina de quem autorizou.

**O comportamento real dos retornos não foi conferido** em nenhum dos três: a lista vem da documentação oficial. Se o sufixo da Microsoft mudar a cada conexão, o cadastro pelo retorno não serve, e o caminho é o `client_id`.

## Segurança

Cada linha tem teste, quase todas em `testes/seguranca.test.ts`.

| Risco | Defesa |
|---|---|
| Redirecionamento aberto | Retorno comparado letra por letra antes de qualquer redirecionamento; em localhost só a porta varia |
| Troca de servidor ou aplicativo (mix-up) | `iss` em toda resposta de autorização, também no erro; código e renovação presos ao aplicativo |
| Reuso de código | Uso único, 60 s; o segundo uso derruba a conexão; PKCE errado consome o código |
| Reuso de renovação | Rotativa. Por 60 s, e enquanto nenhum sucessor foi usado, o token velho dá mais um par, no máximo dois ao todo (duas trocas ao mesmo tempo, ou resposta perdida). O primeiro sucessor usado descarta o irmão, que fica marcado: se voltar, não vale, grava evento e avisa a pessoa e o Administrador. Fora disso, o velho de volta derruba a conexão |
| Phishing pelo retorno compartilhado | Conector cadastrado pelo Administrador, um a um; nome dele na tela |
| Prévia adulterada | O que a pessoa lê sai do comando que vai rodar, e ninguém edita o cartão de proposta (nem a dona) |
| Cartão desviado ou decidido à mão | No cartão de proposta, a prévia, o comando e quem decide não mudam. A decisão, só por `aprovacao.decidir`; o comentário, só por quem decide. O motor só retoma a execução pelo cartão que ela espera |
| Cartão falso com poder de outra pessoa | Vale para todos os cartões, não só os do MCP. Cartão que guarda ação só nasce pelo executor; por fora, nada do que foi pedido muda. `argumentos_hash` é uma assinatura com segredo do servidor, que cobre o comando, quem pediu, o dono, quem decide, a validade e o id: linha plantada no banco não executa e fica no log (`CARTAO_SEM_ASSINATURA`). E quem decide precisa poder fazer aquilo agora |
| Cartão corrigido para outro registro | A edição é fechada por padrão: só muda o campo declarado, e id, setor e cliente não mudam nunca ([regra abaixo](#o-que-quem-aprova-pode-mudar)) |
| Token de outro recurso | O do MCP não abre `/v1`, o login não abre o MCP, e o `resource` é conferido |
| CSRF e roubo de clique | Pedido assinado (10 min) preso a cookie `HttpOnly; SameSite=Strict`, `Origin` conferido, CSP sem script e sem moldura |
| SSRF na leitura do documento do aplicativo | Domínio da lista, só https/443, endereço público fixado na conexão, sem redirecionamento, 32 KB, 5 s |
| Aplicativo falso | Lista fechada de fornecedores e retornos; a tela mostra o domínio e o destino |
| Instrução em dado de cliente | Envelope `proveniencia` antes de `dados`, caracteres invisíveis removidos, e nenhuma ferramenta que execute |
| Vazamento entre escritórios e setores | RLS forçada, `autorizar` e o recorte da conexão; registro proibido e inexistente dão a mesma resposta |
| Segredo em log, erro ou banco | Só hash no banco; log sem query, corpo ou token; erro interno com frase fixa |
| Atalho para alçada | A decisão não libera a ferramenta: a regra é conferida de novo como se a pessoa pedisse |
| Cartão forjado | A marca `mcp_aberto` só nasce no caminho interno da proposta; decidir confere a conexão no banco e o dono do cartão |
| Segundo fator | Quem tem fator verificado, de qualquer tipo, só autoriza em `aal2`. A tela aceita aplicativo autenticador; com outro tipo, recusa e explica |
| Consumo | Depois do token, 120 chamadas/min por conexão e 600 por escritório. Antes dele, um freio de 30.000/min por endereço, alto porque todos os escritórios chegam pelos poucos endereços do fornecedor; 30 propostas pendentes por conexão, 10 logins/min por conta. Documento de aplicativo: uma busca por vez, falha guardada por 3 min, 10 endereços novos/min por IP e 120 no total. Registro dinâmico: sai após 30 dias sem uso, teto de 5.000; o que tem conexão ou foi liberado pelo Administrador não conta nem sai |

Prazos: acesso 15 min, conexão 90 dias sem esticar. A trilha `mcp_chamada` (quem, assistente, ferramenta, linhas, bytes, resultado) é só de inserção e gravada **antes** de responder: se falhar, o dado não sai. Autorizar, revogar, ligar, desligar, propor e decidir são eventos na cadeia. As leituras também entram em `evento_leitura`.

## Para ligar em produção

1. Aplicar a migração pelo caminho de sempre (`aplicar-projeto`).
2. Dar à API um endereço público em https, na porta 443, e as variáveis:

| Variável | Valor |
|---|---|
| `HEILD_MCP_URL_PUBLICA` | só a origem, ex. `https://api.exemplo.com.br` |
| `HEILD_MCP_SEGREDO` | próprio, sorteado, 32 caracteres ou mais (`openssl rand -hex 32`). Obrigatório também na demonstração fora do ambiente local, pela mesma regra do segredo dos cartões. O padrão do repositório só serve na máquina de quem desenvolve; escrito na variável, derruba a subida |
| `HEILD_SUPABASE_PUBLISHABLE_KEY` | chave publicável do projeto (login na tela de consentimento) |
| `HEILD_PROXIES_CONFIAVEIS` | os IPs ou redes do proxy, ou `nenhum` |
| `HEILD_SEGREDO_CARTAO` | **obrigatória fora da demonstração, e também na demonstração com `HEILD_API_HOST` aberto à rede, banco em outra máquina, projeto Supabase ou `NODE_ENV=production`** (a mesma regra do token), com 32 caracteres ou mais (`openssl rand -hex 32`), a mesma em todas as instâncias. Assina os cartões de aprovação; sem ela a API não sobe |
| `HEILD_DEMONSTRACAO` e `HEILD_SEGREDO_TOKEN` | `0` escrito e um segredo próprio de 32 caracteres ou mais. Com `HEILD_API_HOST` aberto à rede (`0.0.0.0`), banco em outra máquina, projeto Supabase ou `NODE_ENV=production`, a API não sobe sem as duas (regra da BE-SYNC) |
| `HEILD_MCP_LIMITE_ENDERECO`, `HEILD_MCP_LIMITE_CONEXAO`, `HEILD_MCP_LIMITE_ESCRITORIO`, `HEILD_MCP_PROPOSTAS_PENDENTES`, `HEILD_MCP_REGISTROS_MAXIMO` | opcionais (30000, 120, 600, 30, 5000) |

   Sem as duas primeiras ou sem a dos proxies, fora da demonstração, o MCP não sobe (na demonstração fora do ambiente local, basta faltar o segredo) e o resto da API segue normal. Valor malformado (vazio, texto, zero, negativo) derruba a subida da API e a mensagem diz qual variável.
3. **Atrás de proxy**, preencher `HEILD_PROXIES_CONFIAVEIS` com os IPs ou redes do proxy, por vírgula (ex.: `10.0.0.5, 10.1.0.0/16`). Sem proxy na frente, escrever `nenhum`. Vazio, que é o padrão, a API ignora o `X-Forwarded-For`, enxerga todo mundo com o endereço do proxy, e os limites por endereço (login 30/min, registro 60/min, autorização 60/min) ficam divididos entre todos. "Confiar em todos" (`true`, `*`, `/0`, número de saltos, ou a faixa `::ffff:0:0/96`, que é todo o IPv4) derruba a subida: cada um escolheria o próprio endereço. Vale para a API inteira.
4. **Limite de login do Supabase.** Os logins da tela de consentimento saem todos do IP da API, e o Supabase limita `/token` e a verificação do segundo fator **por IP**, sem ajuste nesses dois. Muita gente entrando junto recebe 429; a tela diz que a senha não foi recusada e pede para esperar. Para o limite contar por pessoa é preciso **as duas coisas**: ligar "IP address forwarding" (Authentication › Rate Limits) e a API mandar `Sb-Forwarded-For` com uma chave secreta `sb_secret_...`. Hoje a API usa a chave publicável, e só ligar a opção não muda nada. Fica como está: a troca põe uma chave secreta do projeto na API, e é decisão do dono. Fonte: `supabase.com/docs/guides/auth/rate-limits`.
5. O Administrador liga em Configurações, aceitando cada fornecedor, e cadastra os conectores.

**Uma instância só, por enquanto.** Os limites de ritmo, a memória das falhas e a busca única por documento ficam na memória de cada processo. Com N instâncias, cada limite vale até N vezes e cada uma busca por si. Nada disso afeta código, token, revogação, proposta ou teto de registros, que são conferidos no banco. Antes de subir a segunda instância, levar `consumir` (`servidor/src/limites.ts`) para um lugar comum, como uma tabela no Postgres ou o limite do proxy.

## Roteiro por assistente

Conferido na documentação oficial em 22/12/2026, **não testado com os assistentes de verdade** (falta o endereço público). A URL a colar é sempre `https://<api>/mcp/aberto`. Depois, a pessoa entra com a conta da Heild, escolhe os setores e autoriza.

**Antes**, o Administrador cadastra o conector:

| Assistente | O que cadastrar |
|---|---|
| Claude (web e desktop) | retorno `https://claude.ai/api/mcp/auth_callback` |
| Claude Code | `client_id` `https://claude.ai/oauth/claude-code-client-metadata` |
| ChatGPT | o retorno mostrado na criação: `https://chatgpt.com/connector_platform_oauth_redirect` ou `https://chatgpt.com/connector/oauth/<id>` |
| Copilot Studio | o retorno mostrado no conector: `https://global.consent.azure-apim.net/redirect/<sufixo>` |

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
| Conectores liberados (Administrador) | `GET /v1/mcp-aberto/conectores` |
| Cadastrar conector (Administrador): nome e **um** dos dois campos | `POST /v1/mcp-aberto/conectores/cadastrar` `{ nome, retorno }` ou `{ nome, client_id }` |
| Remover conector (Administrador); avisar que revoga as conexões dele | `POST /v1/mcp-aberto/conectores/remover` `{ conector_id }`, devolve `revogadas` |
| Conexões: assistente, pessoa, setores, último uso, validade, situação | `GET /v1/mcp-aberto/conexoes?cursor&limite`; mostrar os textos de `avisos` (trocar a senha não desliga) |
| Revogar; oferecer "recusar também as propostas pendentes" | `POST /v1/mcp-aberto/conexoes/revogar` `{ conexao_id, recusar_pendentes: false }`, devolve `propostas_recusadas` |
| Revogar todas as minhas | `POST /v1/mcp-aberto/conexoes/revogar-minhas` `{ recusar_pendentes: false }` |
| Aviso "Um assistente foi conectado à conta de..." no sino: abrir a lista de conexões na conexão citada | `notificacao.acao`: `{ modulo: "config", aba: "conectores", conexao_mcp }`. Hoje o clique abre a aba; falta destacar a conexão |
| O que este aplicativo fez | `GET /v1/mcp-aberto/chamadas?conexao_id&cursor&limite` |

O Administrador vê todas as conexões; as demais pessoas, só as suas. No cartão, `extras.mcp_aberto` traz `aplicativo` e `fornecedor` (para o selo "pelo Claude") e `extras.argumentos_tela`, os campos do comando que vai rodar. Acima de 40, a última linha diz "e mais N campos" e a lista inteira está em `extras.argumentos_todos`: **a central de aprovações precisa mostrar essa lista antes de liberar o botão de aprovar**. Falta também rótulo em português para esses campos (hoje sai o nome técnico, como `campos.prioridade`).

## Decisões

As cinco primeiras foram aceitas pela coordenação em 22/12/2026; a 1 e a 4 com as condições descritas acima. As demais seguem como proposta.

1. **Só quem autorizou decide a proposta**, nem o Administrador.
2. **Fornecedores em lista fechada** (Anthropic, OpenAI, Microsoft). Outro entra por código, não por configuração.
3. **Desligar revoga** todas as conexões: religar pede autorização nova de cada pessoa. Tirar um fornecedor revoga as dele.
4. **Revogar não cancela** as propostas já pendentes: elas seguem visíveis até a pessoa recusar ou vencer (48 h), mas não se aprovam mais. A exceção é a revogação por sinal de vazamento, que recusa todas.
5. **Evento sem setor e sem cliente** (contas, permissões, conectores) não sai pelo MCP.
6. A tela de consentimento usa a fonte da marca se estiver no aparelho e, se não, a do sistema: servir a fonte pediria arquivo e regra a mais.
7. Sem `private_key_jwt` nem aplicativo pré-registrado: nenhum dos três exige.

## Arquivos compartilhados alterados

- `servidor/src/executor/executor.ts`: `pedirAprovacao` ganha o parâmetro opcional `deFora`, e o cartão sai assinado. A trava na gravação (`protegerCartao`) é a da BE-SYNC.
- `servidor/src/executor/aprovacao.ts`: decidir reconhece a proposta de fora; `recusarPropostas`, e a gravação da decisão virou função própria (`gravarDecisao`). O sistema só pode recusar (`recusarPorSeguranca`).
- `pacotes/processos/src/motor/motor.ts`, em `decidirCartao`: a execução precisa esperar aquele cartão; e nos cartões `orcamento`, `nao_consegui` e `escolha_responsavel`, quem decide (e quem é escolhido) precisa poder agora, pela mesma regra que montou a lista. Antes só valia a lista gravada. No cartão de ato, os argumentos e o hash precisam ser os que a execução preparou (calculados de novo do que ela gravou nos passos), na decisão e antes de o efeito sair. Trocar os dois juntos no cartão dá `CARTAO_ALTERADO`, e só resta recusar. A edição de quem aprova fica à parte, em `argumentos_editados`, como no executor: `argumentos` e o hash continuam os do pedido, o efeito sai com os editados e o evento registra a diferença, campo a campo. Vale também para o `nao_consegui` (o rascunho do integrante continua no cartão) e para a escolha do responsável. Editar sem mudar nada conta como aprovar. Junto, um defeito antigo: a edição no cartão de competência era sempre recusada, porque o validador não recebia o campo editado.
- **Copiado da BE-E7B (`02a1ac1`, PR #64), sem o Financeiro:** `pacotes/dominio/src/{alcada,erros,index}.ts`, `carregarPerfis` em `servidor/src/auth/sessao.ts`, `quemDecide` e `exigirAlcada` no executor, e `servidor/test/alcada.test.ts`. Ao juntar, há conflito esperado em `pedirAprovacao`, `decidir` e `pedirDeNovo`: ficam as duas partes, a de fora antes. Mantenha também a exigência de `a.alcada` para rodar como pessoa.
- **Cartão pedido por uma pessoa** (`aprovacao.ts`): a BE-SYNC recusava todos por enquanto, até haver quem pediu gravado no cartão, a execução com o perfil de agora dessa pessoa e a recusa sem exigir quem execute. As três estão aqui, então a recusa provisória dela saiu: o cartão roda como quem pediu, só com a assinatura do servidor e a alçada, e quem pediu não decide. O teste dela passou a provar que a cópia de um cartão com o pedido trocado para uma pessoa não executa.
- `servidor/src/executor/leitura.ts`: `ler` ganha o parâmetro opcional `recorte`.
- `servidor/src/executor/assinatura.ts` e `servidor/test/cartao-assinatura.test.ts` (novos); ajustes em `servidor/test/aprovacao-executor.test.ts` e casos em `pacotes/processos/testes/{ecd,competencia}.test.ts`.
- `pacotes/processos/testes/cartao-lido.test.ts` (novo): o cartão trocado pelo papel do worker, o texto refeito ao aprovar e os cartões que já esperavam.
- `pacotes/integrantes/src/execucao.ts` (`aprenderComCartao` lê `argumentos_editados`), com o teste em `feedforward.test.ts`.
- `app/src/nucleo/permissoes/regras-leitura.ts`: as sete tabelas `mcp_*` em `TABELAS_DO_SERVIDOR`, e `entrega_a_confirmar`.
- `pacotes/cofre/src/cartao.ts`: as duas recusas (marca e prazo), combinadas com a BE-E4A; `pacotes/conectores/src/{contrato,estrutura,extensao,chamada}.ts`: `DADO_COMO_NAO_SAIDO`, `repetir_e_seguro` (e `comoOMotorTrata`, no lugar da constante) e a frase de onde responder; `pacotes/notas/src/conectores/nfe.ts`: a declaração na manifestação; `pacotes/integrantes/src/integrantes.ts`: a frase da ECD sem autor.
- `servidor/src/config.ts` (`HEILD_PROXIES_CONFIAVEIS`), `servidor/src/app.ts` (montagem e `trustProxy`) e `contratos.ts` (rotas de gestão no OpenAPI; `openapi.json` regenerado).
- `servidor/{package.json,tsconfig.json,vitest.config.ts}`, `package.json`, `package-lock.json` e `.github/workflows/backend.yml` (suíte nova).
- **Regra do que se edita:** `pacotes/dominio/src/edicao.ts` (novo) e o código `CAMPO_NAO_EDITAVEL` em `erros.ts`; `editaveis` na interface e nas ferramentas da tabela, em `app/src/nucleo/permissoes/ferramentas.ts`; `motor/{definicao,motor}.ts`, `dominio.ts` e `procedimentos/contabil/competencia-documento.ts` em `pacotes/processos`; `setores/{triagem,triagem-v1,triagem-conversa}.ts` em `pacotes/integrantes`.
- **Da BE-E4A (#65), na junção com o motor:** `Conector.executar` recebe `ao_sair` (`pacotes/conectores/src/{contrato,chamada,estrutura}.ts`, uma linha em cada, e um teste); `orienta` em `validadores/registro.ts` e nos dois validadores de `pacotes/notas/src/manifestar.ts`; `desistir.ts` guarda a origem do envio anterior.
- **Na junção com o CRM (#67):** os dois lados criaram `pacotes/processos/src/motor/envio.ts`, para coisas diferentes. O do CRM (o modo por categoria) fica com o nome; o do motor virou `motor/envio-externo.ts`, sem mudar o conteúdo. Em `falhar`, o aviso do CRM a quem aprovou virou `avisarQuemAprovou` e convive com o da aprovação que cai: um ou outro, nunca os dois. Ele agora só vai a quem ainda alcança o assunto, e não a toda conta ativa; senão, à gestão, a quem pediu, ou guardado até haver gestão. A recusa que chega atrasada tem aviso próprio e não repete o dele.
- **Dois envios e avisos sem dono:** `avisos.ts`, `contexto.ts` (a ordem das exceções) e `procedimentos/contabil/ecd.ts` em `pacotes/processos/src`; testes em `ecd.test.ts`, `queda.test.ts`, `mcp-passada-unica.test.ts` e `repetir-e-seguro.test.ts`. O aviso passa a guardar o identificador do setor, e não o código: nos setores que o escritório cria, os dois diferem. `desistir.ts` tinha o mesmo defeito, e ganhou a correção e o teste num setor criado pelo escritório.
- **Na junção com o cofre (#94):** os dois lados acrescentaram um teste no fim de `pacotes/processos/testes/selo.test.ts`; ficaram os dois. Com o #96, `pacotes/notas/testes/ambiente.ts` ficou com a conferência do ato daqui e o par de chaves de lá. O motor desta entrega pergunta ao órgão pela chave antes de parar, que era a lacuna registrada no `BE-E4A.md`: com a chave do selo vazada, retomar a manifestação que tinha chegado agora a registra e conclui, sem enviar nada. O teste `pacotes/notas/testes/chave-vazada.test.ts` e dois parágrafos daquele documento descreviam a parada sem pergunta, e foram ajustados.
- **O ato registrado com a aprovação que não se garante** (pedido da coordenação, na mesma junção). A execução concluída assim fica ligada a um cartão assinado pela chave retirada, e o histórico não pode dizer só "feito com aprovação". Quando o ato se registra e o selo do cartão não confere com nenhuma chave em uso, o evento, o texto da entrega, a conclusão e o que o integrante conta dizem isso ("o selo da aprovação não confere com nenhuma chave em uso, e falta conferir se ela foi legítima"), e cada Administrador recebe um aviso de prioridade alta por ato. A frase não diz que a chave vazou: o motor não distingue a chave retirada do cartão alterado. O aviso sai também quando quem descobre é o conector (pedido novo, pergunta de todo dia) ou a captura, uma vez só. Quando o órgão não diz de qual envio é o registro (o "duplicado" da SEFAZ não diz), confere-se a aprovação de cada um que pode ser, e o aviso diz que não se sabe qual entrou. O que veio de fora não avisa.
- **A mesma marca no dado, e não só no texto** (pedido da releitura). O campo `aprovacao_a_conferir` leva o motivo ao lado de quem aprovou: no cartão, na entrega (também a atribuída por uma pessoa), na nota e em `execucao.saida`; e em `conexao_execucao`, de onde a nota o lê. Nulo quer dizer que não é o caso. `aprovacao.listar`, `nota.listar_entradas`, `nota.obter` e `obrigacao.autorias_a_confirmar` o devolvem.
  - No cartão, a marca não se tira nem muda (gatilho `a_conferir_fica`), e o status continua `aprovado`: é o que está gravado, e o motivo ao lado diz por que não basta.
  - Sem saber com qual aprovação o ato saiu, o cartão marcado é só o que não confere. A nota e a execução dizem que não se sabe qual é.
  - O evento da nota não leva o campo: ele é o que o órgão mandou, e o banco não deixa mudá-lo depois de gravado.
  - Ainda não há a ação de dizer "conferi, foi legítima", e a tela do app ainda não mostra o campo.
- **Os avisos a quem aprovou** (parou, disseram que não chegou, chegou) só dizem "sua aprovação" com o selo em ordem. Sem ele, falam de "uma aprovação registrada em seu nome".
- **O pedido parado que já está no órgão** não fica dizendo "ele sai de novo, se a aprovação ainda valer". Quando a captura ou outra pergunta acha o ato, o erro da execução parada passa a ser `JA_NO_ORGAO`: "O órgão já tem este ato registrado (número): a Heild o achou depois de o pedido parar. Não peça outro. Retome para ela conferir de qual envio ele é e terminar o pedido: nada é enviado de novo."
- **Retomar antes de poder perguntar de novo.** A SEFAZ não aceita a mesma pergunta em seguida. Se ela já respondeu há menos de dez minutos, ou pediu para esperar, retomar não pergunta, não envia e não solta a reserva: a execução para de novo dizendo que o envio pode ter chegado e que não se peça outro. A frase agora diz a hora em que o órgão respondeu de verdade (`perguntado_em`, novo no contrato do conector), e não a da retomada. E `CARTAO_SEM_SELO` diz que a decisão "não tem selo que confira com as chaves em uso", e não mais que ela não foi assinada pela API: com a chave retirada, ela foi.
- Arquivos dos itens acima: `avisos.ts`, `desistir.ts`, `entregas.ts`, `motor/{motor,envio-externo}.ts` e `procedimentos/contabil/ecd.ts` em `pacotes/processos/src`; `base.ts`, `chamada.ts`, `contrato.ts`, `estrutura.ts` e `extensao.ts` em `pacotes/conectores/src` (`conferirAprovacao` e `contarQueEstaNoOrgao`, nas facilidades de quem processa); `gravar.ts` e `consultas.ts` em `pacotes/notas/src`; uma linha em `pacotes/dominio/src/ferramentas.ts` (o campo em `aprovacao.listar`). O roteiro da troca de chave, no `BE-E4A.md`, ganhou a consulta que lista esses atos, e o teste a executa como está escrita lá.
- `pacotes/processos/src/eventos.ts` e `servidor/test/evento-setor.test.ts` (novo): o evento do motor guarda o identificador do setor, venha ele como código (o motor) ou como identificador (o CRM). A leitura compara com o identificador do vínculo: num setor criado pelo escritório, o evento gravado com o código não chegava a quem trabalha nele. Vale daqui para a frente, porque a cadeia de hash não se reescreve. Os eventos anteriores do motor são de setores padrão, os únicos que os procedimentos têm; na semente, a única que cria escritórios hoje, o código de todos eles é o identificador, e um teste confere isso.
- `servidor/src/executor/alvo.ts` (novo): o setor e o cliente da ação. `carregarPerfis`, em `sessao.ts`, traz a carteira inteira quando a consulta é de uma pessoa só. `.github/workflows/backend-nuvem.yml`: sorteia também os segredos dos cartões e do MCP.

## Revisão de segurança independente (22/12/2026)

A revisão leu o `da2c025`. O que faltava entrou no `2daf3bc`.

| # | Achado | Já resolvido antes da revisão? | O que foi feito | Teste |
|---|---|---|---|---|
| 1 | Phishing pelo retorno compartilhado | Em parte (`821a8d8`): o nome mostrado já vinha do dono do retorno | Conector cadastrado pelo Administrador, exigido no consentimento, na troca, na renovação e em cada chamada | `conectores` |
| 2a | Limite por endereço sem saber do proxy | Em parte (`821a8d8`): lista de proxies, nunca "todos" | Fora da demonstração, o MCP só sobe com `HEILD_PROXIES_CONFIAVEIS` preenchida (lista ou `nenhum`) | `unidade`, `ponta-a-ponta`, `proxies` |
| 2b | Token inventado chegava ao banco | Não | Limite por endereço antes de conferir o token | `seguranca` |
| 2c | Busca de documento repetida à vontade | Não | Falha guardada, busca única por endereço e limite próprio. Aplicativo conhecido segue por um dia se o fornecedor cair | `seguranca` |
| 2d | Login sai do IP da API | Não | 429 com mensagem própria em todos os passos; o que configurar está em "Para ligar em produção" | `ponta-a-ponta` |
| 3 | Renovação concorrente derrubava a conexão | Não | Janela de 60 s até o primeiro sucessor usado | `renovacao` |
| 4 | Vazamento deixava proposta de pé | Em parte (`821a8d8`): aviso no cartão e recusa pedida por quem revoga | Revogação por segurança recusa as pendentes, com motivo e evento | `renovacao` |
| 5 | Login trocado e senha trocada | Não | Vínculo conferido a cada renovação, aviso na gestão e na tela, "revogar todas as minhas" | `ponta-a-ponta`, `gestao` |
| 6 | Fator que não é autenticador passava sem `aal2` | Não | Qualquer fator verificado exige `aal2`; sem autenticador, recusa explicando | `ponta-a-ponta` |
| 7 | Prévia vinha do assistente, cortada em 60, e editável | Não | Sai do comando validado, sem corte silencioso, e o cartão não se edita | `ferramentas` |
| 8 | Limpeza contava da criação | Não | Conta do último uso | `oauth` |
| 9 | Número malformado virava limite que não limita | Não | Esquema na subida | `unidade` |
| 10 | `aal2` presumido | Não | O nível é o do login que autorizou | `ferramentas`, `ponta-a-ponta` |
| 11 | Erro ao conferir permissão | Não | `alcanca` devolve não | `ferramentas` |
| 12 | Registros e tokens sem teto | Não | Teto global de registros; renovação usada sai em 30 dias e token vencido, na próxima conexão | `seguranca`, `renovacao` |
| 13 | OpenID e `redirect_uri` | Não | Descoberta do OpenID removida; `redirect_uri` opcional na troca, igual se vier | `oauth`, `seguranca` |
| 14 | Testes que podiam passar sem provar | Não | Cartão forjado e editado pela API; RLS com linhas dos dois escritórios em todas as tabelas | `ferramentas`, `seguranca` |

- **Achado 7, conferido:** `cartao.atualizar` pede `aprovacao.decidir`, que não tem papel mínimo, e aceita `extras` inteiro. Qualquer conta ativa da equipe podia trocar a prévia do cartão de outra. A trava vale para todos os caminhos de escrita, porque fica no ponto único de gravação.
- **Fechado pela BE-SYNC (#77):** qualquer conta da equipe apagava ou marcava como lido o aviso de outra pessoa.
- **Achado 14, conferido:** o teste antigo de RLS mandava o escritório no lugar errado do token e recebia lista vazia: passava sem provar nada. A separação em si estava certa.
- **Os oito processos de setor** rodam a operação para conferir a proposta. O teste compara todas as tabelas antes e depois: só mudam o cartão, o evento, a trilha e o aviso de sincronização, e nada sai pela rede.
- Seis das travas foram desligadas uma a uma, e em todas os testes delas falharam.

### Segunda leitura (23/12/2026)

Leu o `01950a6`.

| # | Achado | O que foi feito | Teste |
|---|---|---|---|
| N1 | Outra conta decidia ou desviava o cartão de proposta | Lista do que pode mudar, no ponto único de gravação; o motor confere o cartão da execução | `ferramentas`, `ecd` |
| N2 | `::ffff:0:0/96` fazia confiar em todo o IPv4 | Rede IPv6 que alcança o IPv4 mapeado exige /104 ou mais | `proxies` |
| N3 | Janela da renovação apagava o sinal de roubo | No máximo dois pares; o descartado fica marcado e avisa se voltar | `renovacao` |
| N4 | Conexão nova sem aviso | Aviso no sino, evento visível e contagem na tela | `gestao` |
| N5 | Vazamento depois de revogar não recusava as pendentes | Recusa e grava evento próprio | `renovacao` |
| N6 | Falha ao recusar desfazia a revogação | Um ponto de retorno por cartão | `renovacao` |
| N7 | Registro liberado podia sair no teto | Não conta nem sai enquanto o conector existir | `seguranca` |
| N8 | Segundo cartão nascia sem aprovador | Alçada da BE-E7B; ponta a ponta até executar | `alcada` (MCP e API) |
| N9 | Limite por endereço dividido entre escritórios | Virou só freio; reparte por conexão e por escritório | `seguranca` |
| N10 | Nome do campo escolhido por valor igual | A própria ferramenta diz de que campo veio; na dúvida, "argumento N" | `ferramentas` |

**Achado além da lista, grave.** Pela porta genérica (`/v1/operacoes`, comando `linhas`), qualquer conta da equipe criava um cartão com um comando à escolha, o próprio nome em `pode_aprovar` e a Administradora como dona do integrante. Aprovava, e o comando rodava com o poder dela. **Reproduzido no `backend` limpo, em `229ca67`**, com um Colaborador que recebe 403 pelo caminho normal. Com a alçada do #64 dava para fazer o mesmo pondo a Administradora como quem pediu.

A trava na gravação é a da BE-SYNC (`servidor/src/executor/cartao.ts` e um gatilho). A que este PR tinha saiu. Ficam por cima, porque são só daqui:

- a assinatura (`assinatura.ts`), a conferência de quem decide (`exigirPoderDeQuemDecide`) e as três do motor;
- a recusa em massa ao revogar uma conexão (`gravarRecusa`): quem revoga pode não estar em `pode_aprovar`, então o servidor grava a recusa, com o autor de verdade no cartão e no evento. Só recusa, nunca aprova, e passa pela marca `heild.cartao = 'decisao'` que o gatilho exige;
- as sete tabelas `mcp_*` declaradas em `TABELAS_DO_SERVIDOR`: não vão à sincronização e a porta genérica não as conhece.

Na demonstração, quem decide ainda pode reordenar e comentar o próprio cartão, pela regra da BE-SYNC. Nada disso muda o que roda. Fora dela, só o comentário.

**Quem pediu não decide o próprio pedido** (regra da BE-SYNC, entre pessoas) não vale para a proposta do MCP: quem decide é a pessoa que autorizou o assistente, e a ação roda com o poder dela. A regra comum isenta o cartão pela marca `extras.mcp_aberto`; aqui a marca é conferida contra a conexão no banco, que precisa ser da mesma pessoa e estar viva. O segundo cartão, quando a ação exige outra pessoa, é comum e segue a regra.

### Interface para o selo da decisão (BE-E4A, #65)

Neste PR o cartão tem só a assinatura do pedido (HMAC), que o executor cria e confere. O selo da decisão, em Ed25519, entra no #65: coluna, funções e chamadas. O servidor assina com a chave privada; worker e cofre só conferem, com a pública. O que o #65 encontra aqui:

- **Onde chamar.** Executor: `gravarDecisao`, em `servidor/src/executor/aprovacao.ts`. Motor: a função interna `decidir` de `Motor.decidirCartao`, por onde passam todos os tipos de cartão. `gravarRecusa` nunca aprova e não precisa de selo.
- **`argumentos_hash` tem dois sentidos.** No cartão do executor é o HMAC do pedido, e não se compara com o hash dos argumentos. No do motor (com `execucao_id`), no cartão de ato, é `hashDe(argumentos)` do pedido original, também depois de editado.
- **O que cobrir além do pedido.** O `tipo` do cartão e, em `editado_e_aprovado`, o hash do que vai de fato executar.
- **`decidido_em`.** O motor grava `now()` do Postgres, em microssegundos. O selo precisa do horário gerado no servidor, em milissegundos, gravado igual.
- **Partida.** `exigirSegredos()`, em `servidor/src/config.ts`, já derruba a subida sem segredo fora da demonstração ou do ambiente local: a chave privada entra ali.

### O que quem aprova pode mudar

Vale para todo cartão com ação, do motor e do executor, não só os do MCP.

- **O padrão é nada.** O passo de aprovação declara em `editaveis` os campos que quem aprova pode mudar; no executor, quem declara é a ferramenta do catálogo (`app/src/nucleo/permissoes/ferramentas.ts`). O caminho usa ponto (`campos.titulo`), e o que está dentro de um campo declarado vai junto.
- **Mudar outro campo é `CAMPO_NAO_EDITAVEL`** (422), com o nome do campo, antes de qualquer validador. Mandar o campo como estava, em qualquer ordem, não é mudar. Ausente e `null` são coisas diferentes: `null` escrito apaga o que está no registro, e só passa em campo declarado. No motor, a conferência se repete antes de o efeito sair.
- **Id, CNPJ, CPF e chave nunca mudam, nem declarados.** Vale pelo nome do campo, em qualquer nível (`cliente_id`, `clienteID`, `prestador_cnpj`, `nota_chave`). Declarar um deles num procedimento é erro de definição. No executor, a ação corrigida é conferida de novo, e o setor e o cliente têm de ser os do cartão: um campo comum que leve o ato para outro setor também é recusado.

| Cartão | O que se corrige |
|---|---|
| `tarefa.criar` | título, descrição, competência, prazo interno e legal |
| `tarefa.atualizar` | os mesmos, dentro de `campos` |
| `tarefa.cancelar`, `tarefa.arquivar`, `cliente.arquivar`, `obrigacao.cancelar` | motivo |
| `cliente.criar`, `cliente.atualizar` | nome |
| `conversa.responder` | texto da mensagem |
| Competência de documento | competência, com a conferência de futura e de fechada |
| Triagem | setor de destino e resumo; na pergunta ao cliente, o texto. O aviso ao cliente, a saída e o aviso ao integrante seguem o setor aprovado |

Todo o resto está fechado, até o dono declarar: a transmissão da ECD, Financeiro, BPO, NFS-e, Timesheet e os procedimentos feitos por `escolha.ts`, cuja fábrica ainda não recebe `editaveis`. O setor de destino da triagem é o conteúdo do ato, e não o alvo do cartão. `prioridade` ficou de fora porque a tela não a oferece. A tela deixar de oferecer campo fechado fica para a ligação das telas; a recusa já traz a lista em `detalhes.editaveis` no executor.

**Para quem escreve procedimento:**

- **Campo que determina sobre quem ou sobre o quê o ato recai não se declara**, qualquer que seja o nome dele. A trava pelo nome pega id, CNPJ, CPF e chave; no motor ela é a única, porque lá o alvo não é recalculado como no executor. Período, exercício ou número de contrato que escolhem o registro também contam.
- Declare só o que **tudo** o que vem depois lê do cartão: o ato, os avisos, a saída e o evento. E o que `revalidar` confere de novo, em toda decisão e antes do ato; ele enxerga a entrada, o editado e as saídas dos passos.
- **Mudar `editaveis` pede versão nova do procedimento.** A execução em andamento é conferida com a lista de agora: uma edição já aprovada num campo que saiu da lista para em `CARTAO_ALTERADO`.
- **Mudar a conta de `argumentos(s)` também pede versão nova.** O recalculado deixa de bater, as execuções que já esperam cartão travam, e só resta recusar. Isso inclui o texto de um resumo que entra nos argumentos, como o da triagem. O texto de `resumo()` e de `cartoes()` não pede versão nova: ao subir, o worker refaz os cartões que já esperavam (veja "O cartão que se lê é o que se aprova").

`argumentos(s)` do passo de aprovação é calculado de novo na decisão e antes do efeito; `resumo(s)` e `cartoes(s)`, na decisão. Precisam dar sempre o mesmo resultado para a mesma execução: sem relógio, sorteio nem leitura do que pode mudar. O que varia vai antes, para a saída de um passo, que fica gravada. Quem lê o que foi aprovado num cartão editado lê `argumentos_editados`; `argumentos` é o pedido.

### Terceira leitura (23/12/2026)

| Achado | O que mudou | Teste |
|---|---|---|
| Editar o cartão gravava documento em competência fechada | A edição confere de novo a competência fechada, com o cliente da entrada | `competencia` |
| A edição aceitava outro registro: ECD de outro cliente e ano, triagem de conversa do DP, `conversa_id` de mensagem | Regra acima | `ecd`, `triagem`, `aprovacao-executor`, `alcada`, `ferramentas`, `edicao` |
| Cartão com assinatura que não confere não saía da fila | A assinatura só é exigida para aprovar. Recusar, só quem está na lista, e nada do que o cartão guarda é executado. O log de segurança continua | `cartao-assinatura` |
| Quem pediu e foi arquivado ainda valia | Quem pediu e o dono do integrante são lidos como pessoa ativa, com os vínculos vigentes | `alcada` |
| A proposta nascia sem setor nem cliente | O cartão leva os da ação, e quem gere o setor o vê. Decidir continua só com quem autorizou | `ferramentas` |
| `HEILD_MCP_SEGREDO` tinha padrão público | Mesma regra dos outros dois, e o `backend-nuvem.yml` sorteia os três | `unidade` |
| O dono decidia o que pediu pelo próprio integrante | Se a regra pede outra pessoa quando o próprio dono faz a ação, o cartão do integrante segue a mesma alçada, com o dono fora. Hoje essa regra está desligada, e nada muda na prática; a BE-E7B pode ligá-la | `alcada` |

Cada defesa foi retirada uma a uma, e em todas o teste dela falhou.

**Leitura do que mudou acima** (o delta até `52516d1`), com cada correção também provada por retirada:

| Achado | O que mudou | Teste |
|---|---|---|
| `null` acrescentado apagava campo não declarado, inclusive o vínculo da tarefa e os `extras` do cliente | Ausente e `null` são diferentes; objeto que vira `null` é mudança do próprio campo | `edicao`, `ferramentas` |
| Na triagem v3, trocar o setor no cartão avisava o cliente com o setor antigo | Aviso, saída, evento e aviso ao integrante usam o setor aprovado; trocado, sai o aviso fixo | `triagem` |
| Chave herdada (`constructor`, `toString`) dava 500 | Só contam as chaves do próprio objeto: 422 | `edicao`, `ferramentas` |
| As mesmas chaves em outra ordem viravam "aprovado com alterações" | Comparação pela forma canônica | `ferramentas` |
| O segredo padrão de um servia no outro, e 32 espaços serviam | Fora do ambiente local, nenhum dos três do repositório serve em nenhum dos três, e espaço nas pontas não conta (`pacotes/dominio/src/segredo.ts`) | `config`, `unidade` |
| CNPJ, CPF, chave e `clienteID` podiam ser declarados | A trava pelo nome cobre todos | `edicao`, `definicao` |

**Junção com o Timesheet (#66).** A resposta da decisão devolvia o custo da hora ao Gestor mesmo com "só o Administrador vê": passou a usar a mesma restrição da escrita comum (`restringirCusto`). As duas conferências que rodam a ação sem gravar vão com `validarApenas`, porque algumas operações do Timesheet gravam ao se preparar.

**Fica declarado:**

- **A prévia não entra na assinatura.** A assinatura cobre o que roda e quem decide, e não `extras`. Quem escrevesse por SQL com o papel da API trocaria o texto que a pessoa lê num cartão pendente, sem mudar o que executa. A leva 2 da BE-SYNC fecha isso no banco (#84, gatilho `previa_nao_muda`, migração `20261223090000_sync_restauracao.sql`): a prévia do pendente não muda, salvo o aviso de conexão revogada.

**Cartão que ficou para trás durante a espera** (PR à parte, depois do #58). O que o passo declara em `revalidar` é conferido em toda decisão, com ou sem edição, e de novo logo antes do ato, porque entre os dois passa a fila. Se não vale mais, a decisão é recusada com `CARTAO_DESATUALIZADO`. Aprovando, editando ou mandando igual, a frase é a mesma: recuse e peça de novo. Depois da decisão, a execução para com o mesmo código e a frase é só "Peça de novo", porque o cartão decidido não se recusa. Se a obrigação já foi entregue, a mensagem traz só o recibo. O que a pessoa estragou ao editar, e que no pedido valia, continua falhando com o código do validador (`COMPETENCIA_FECHADA`), e ela corrige. Não se confere outra vez quando um ato do mesmo cartão já saiu. O validador que já diz à pessoa o que fazer (`orienta`, os dois da manifestação) mantém o próprio código e a própria frase.

É uma implementação só com a do #65: por baixo ficam o selo, `pode_aprovar`, o esquema conferido de novo e o `execucao_id` passado ao conector, que são de lá.

- **ECD:** confere de novo o arquivo (dono, tipo e hash, relidos no banco), o CNPJ do cliente, as doze competências e se já foi entregue. O que mudou na espera para a transmissão.
- **A porta de saída (`ao_sair`).** Logo antes de mandar, numa transação só, o motor confere de novo: a execução ainda está neste passo e nesta tentativa, a reserva é desta tentativa (`resultado.posse`), o cartão vale, **quem aprovou ainda pode aprovar** (conta, setor e cliente de agora; senão, `APROVADOR_SEM_PERMISSAO`) e o que `revalidar` confere. Só então o envio é anotado e sai. Quem perdeu a vez não manda e não derruba quem a tem.
- **Todos os envios incertos ficam guardados** (`resultado.envios`), e não só o último, e também os que alguém deu como não enviados (`resultado.desistidos`). De quem é o que o órgão mostra se decide pelo cartão que o conector aponta (`envio.cartao_id`), depois pela `marca` (na ECD, o hash do arquivo), procurada entre todos, e, sem nada disso, por haver um candidato só, que não seja um desistido.
- **Candidato único sem prova.** Quando o órgão mostra o recibo e não diz qual arquivo tem, a entrega fica com o único pedido que podia ter feito, marcada como **atribuída por candidato único, sem prova do órgão** (`entrega_obrigacao.autoria_sem_prova`). Pode ter sido um envio por fora. Quem aprovou e a gestão do setor são avisados para conferir, o evento diz isso, e a lista `sem_prova` de `obrigacao.autorias_a_confirmar` as mostra.
- **Na dúvida, está entregue, com a autoria a confirmar.** Ninguém leva o recibo sozinho e nada sai de novo: a entrega fica em `entrega_a_confirmar`, com o recibo, o hash que o órgão mostrou e os candidatos. Para a Heild, a obrigação está entregue: a tarefa fecha e um pedido novo dá "já entregue". São avisados quem pediu, quem aprovou e a gestão do setor. Uma pessoa com direito diz de qual pedido é, ou que foi por fora; a entrega guarda quem disse (`atestada_por`). Uma vez só, sem agente. **Se o órgão mostra o hash e ele não é o do candidato, esse pedido não é aceito** (`ARQUIVO_NAO_CONFERE`; na lista, `desmentido`): sobra dizer que foi por fora.
- **A chave só se solta com certeza, ou pela palavra de uma pessoa.** `consultar` devolve o envio, `NAO_SAIU` (nada desta chave ficou em dúvida), `DADO_COMO_NAO_SAIDO` (alguém encerrou a dúvida: a chave solta, e os envios seguem guardados como candidatos) ou `null` ("não mostra agora", que não prova nada e mantém `reservado`). Resposta fora do esquema e `EM_DUVIDA` também mantêm. A recusa do órgão, depois da porta, solta. Se nada tinha saído e o cartão não vale mais, solta na hora, sem precisar desistir.
- **Quem diz que não chegou é uma pessoa.** `execucao.retomar` aceita `confirmo_que_nao_saiu`: só pessoa, pela Heild (nem integrante nem assistente externo), para aquela tentativa. A frase que ela lê diz o que o órgão respondeu e quando foi perguntado, e o evento guarda o texto lido. A Heild pergunta outra vez antes de acreditar, o cartão precisa valer na hora, e quem aprovou é avisado. Nos conectores da estrutura, a resposta é em Configurações, Conectores, e a frase diz isso.
- **Com `null`, só repete sozinha onde repetir é seguro.** O conector declara, por método, que mandar o mesmo envio outra vez não faz dois atos (`repetir_e_seguro`): o órgão recusa o repetido, ou o `null` dele prova que nada entrou. Sem a declaração, que é o padrão, um envio que pode ter chegado e que o órgão não mostra para em dúvida, e uma pessoa decide. Vale na repetição pela fila, ao retomar sem a palavra de ninguém e na volta do órgão fora do ar. A manifestação da NF-e declara (a SEFAZ recusa o mesmo evento com 573, e a pergunta antes de repetir tem de ser de menos de 60 segundos). **A ECD não declara**, até haver um conector de verdade que prove. A fila da estrutura de conectores segue a mesma regra.
- **Conector que não sabe perguntar** (sem `consultar` nem `pergunta_antes`): o que pode ter saído nunca se repete sozinho, nunca se solta e nunca manda "peça de novo".
- **A frase da dúvida diz o que vai acontecer.** Quem decide a promessa é se o ato ainda vale (cartão, o que ele conferiu, prazo), conferido na hora de escrever, e não o erro que o conector deu. O teste `frases da dúvida` cruza como a dúvida nasceu (3) × se o ato vale (3) × o que o conector sabe (6), lê a frase, faz o que ela manda e conta as transmissões que o órgão recebeu:

| O ato | A frase promete, se a pessoa diz que não chegou | O que acontece |
|---|---|---|
| Vale | "ele sai de novo, se a aprovação ainda valer" | Sai uma vez |
| O cartão não vale | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; a chave fica livre, e o pedido novo sai uma vez |
| O prazo acabou | "ele conta como não enviado, e não sai mais" | Não sai; a chave fica livre |
| Conector com resposta em outra tela | o lugar, dito por ele, e o desfecho de uma das três linhas acima, dito pelo motor | O da linha |
| Ainda sem perguntar | "Retome para a Heild perguntar", e se ela manda de novo ou não. Também de quem só pergunta no envio, com o prazo acabado | Só manda onde repetir é seguro e o ato vale |
| Pedido novo, com o prazo acabado | 'O prazo de "Conferir e transmitir a ECD" acabou: este pedido não sairia, e nada foi enviado. Confira com o órgão o que ainda dá para fazer.' | Para antes do cartão: ninguém aprova o que não sai |
| Cartão pendente, com o prazo acabado | '… acabou: aprovar não adianta mais, e nada foi enviado. Recuse o cartão e confira com o órgão…' | A aprovação é recusada, e o cartão continua pendente |

  As frases usam o nome do procedimento, nunca o da ferramenta.

- **O órgão respondeu depois de o pedido parar.** Se o job expira com o envio em voo, a execução para com `FALHA_TECNICA`, e a frase diz que o envio pode ter chegado (ou que já está no órgão). Quando a resposta chega, o pedido volta sozinho, a entrega (ou a autoria a confirmar) se registra e quem pediu, quem aprovou e a gestão são avisados. "Não chegou", dito com o envio ainda em voo, espera o prazo dele antes de valer.
- **O órgão aceitou depois do prazo do envio** (`teto_ms`). A resposta não se perde: registra-se o recibo, em nome de quem enviou, e o pedido volta sozinho, mesmo que alguém já tenha dito que não chegou ou que a chave esteja com outro pedido. Quem afirmou que não tinha chegado também é avisado, mesmo que o segundo ainda não tenha saído. Isso só quando o envio que chegou é o da palavra: se outro saiu depois dela e o órgão só mostra um, ou se ele mostra um recibo sem dizer de qual arquivo é (pode ter sido feito por fora), não se sabe qual é, e ninguém é desmentido. Só vale enquanto o processo que mandou está de pé: depois de uma queda, quem descobre é a pergunta ao órgão (veja o risco que fica, abaixo).
- **Dois envios do mesmo ato, e cada um com a sua resposta.** Antes de parar qualquer tentativa, o motor olha se a chave já está confirmada. Se está, o pedido não falha: relê o que ficou lá, registra a entrega e conta o que houve com o envio dele. O motor anota isso por envio, em `execucao.contexto.envios_deste`. Vale nas duas ordens e nos três tipos de conector (o que pergunta pela chave, o que só pergunta no envio e o que não pergunta).

| O órgão | O que fica registrado | O que a pessoa lê |
|---|---|---|
| Aceitou o 1º e recusou o 2º, do mesmo pedido | A entrega do 1º; a recusa é um evento | "a um envio deste pedido, o órgão respondeu que não aceita: (frase do órgão). O registrado deste ato é o do recibo (número), deste mesmo pedido. O ato está no órgão. Não envie de novo, nem por fora". O título só diz que o registrado é outro quando há outro envio registrado; com um envio só, recusado depois de já estar lá, diz "o ato está registrado lá" |
| Aceitou o 1º e recusou o 2º, de outro pedido | A entrega de quem chegou | No outro pedido: "O órgão recusou este envio. Ao envio deste pedido, o órgão respondeu: (frase do órgão). A ECD registrada deste exercício é a do recibo (número), do pedido de (nome)." |
| Aceitou os dois, de pedidos diferentes | A entrega do que respondeu primeiro; o outro aceite é um evento | "O órgão aceitou dois envios. O recibo (número) é do pedido de (nome), e é o que ficou registrado. O envio deste pedido também foi aceito, com o recibo (número) e outro arquivo. Confira no órgão qual vale. Se não for o arquivo certo, é preciso retificar" |
| Aceitou os dois, do mesmo pedido | O que respondeu primeiro | "Os dois são deste pedido, com o mesmo arquivo: …" |
| Aceitou um, e o outro ficou sem resposta | O aceito | "Este também saiu, e o órgão não respondeu: confira lá se ele tem os dois e qual vale" |
| Mostra um recibo, e não se sabe de quem é | A entrega, com a autoria a confirmar | "O recibo (número) é de um envio que a Heild não sabe de quem é, e pode ser o deste pedido, que saiu e ficou sem resposta. Confira no órgão qual arquivo ele tem, e se há mais de um" |

  **As frases não dizem ordem nem causa que o motor não sabe.** A recusa pode ter vindo antes de existir outra ECD, e por outro motivo: conta-se o que o órgão respondeu a este pedido e o que está registrado, e só. "Este arquivo não foi enviado" só aparece quando nada deste pedido passou pela porta. O pedido que tinha parado com a chave na mão volta sozinho quando o aceite do outro chega: a frase em que ele parou deixou de ser verdade. Quem cuida dele é avisado de que se resolveu, e de que não é para retomar. O aviso de dois aceites vai também a quem pediu e a quem aprovou o que ficou registrado. Se o órgão responde a um envio depois de o pedido concluir, os passos concluídos não mudam: o integrante recebe a conclusão outra vez, com o que se sabe agora. Se o segundo envio nunca responde, num conector que só pergunta no envio, o pedido espera até o prazo do job (15 minutos); aí a fila o devolve, ele relê o que está registrado e conclui dizendo que um envio ficou sem resposta. Pedido novo é recusado, porque a obrigação já está entregue.
- **O órgão recusou depois de o pedido parar** (ou de alguém retomar). A frase da dúvida dá lugar ao que o órgão disse e ao que retomar faz (manda de novo, com a aprovação que já tem; ou por que não sai mais), a chave se solta e as mesmas pessoas são avisadas. Com o pedido já retomado e nada novo enviado, ele para com a recusa: ninguém manda de novo sem ter lido. A recusa só vale para o último envio que passou pela porta (`resultado.ultima`): a do primeiro não solta o segundo. No conector que não sabe perguntar, ela pode ser a de um repetido: a chave continua presa, e a frase traz o que o órgão disse, também quando o cartão já não vale ("O órgão respondeu: …"), na tela e no aviso.
- **Órgão fora do ar com prazo** (`esperar_ate`, do #86): a porta de saída confere o prazo por último. Prazo vencido sem nada ter saído solta a chave (`PRAZO_ENCERRADO`); com um envio que pode ter chegado, ela continua presa, e a frase diz que o prazo acabou e que o envio está em dúvida. `INDISPONIVEL` depois da porta é "pode ter saído": o passo espera e, na volta, pergunta; só repete sozinho onde repetir é seguro. O conector que não sabe perguntar não espera: para em dúvida.
- **Envio em voo.** O motor dá 2 minutos a cada envio (`teto_ms`). O mesmo job entregue de novo espera esse prazo na fila; passado ele, pergunta. Quem declara `pergunta_antes` cuida do próprio prazo.
- **A entrega fica registrada na hora**, na mesma transação, com a execução, o cartão, o aprovador e o arquivo de quem enviou, desde que o cartão dele ainda esteja aprovado; senão, a autoria fica a confirmar. O aviso só vai a quem tem a conta ativa e alcança o cliente; sem ninguém, vai à gestão do setor.
- **Nenhum aviso se perde calado.** Quando um ato aprovado para, o aviso vai a quem aprovou; se essa pessoa já não alcança o assunto, à gestão; sem gestão, a quem pediu. Sem ninguém que alcance o assunto, o aviso fica guardado no escritório, sem destinatário, e o banco o entrega à primeira conta de gestão que passar a alcançá-lo: o Administrador, ou quem gere o setor e tem o cliente na carteira. Até lá ninguém o lê, porque ele tem o nome do cliente.
- **O recibo não depende do direito atual de quem pediu** (`registra`, no passo): o ato já está no órgão.
- **Pedido novo por cima de um que parou com o envio:** `RETOMAR_ANTERIOR`, no pedido, na decisão e no ato.
- **Fora dos passos** (`rotina.reprocessar`): a estrutura de conectores chama a mesma conferência (`Motor.conferirAto`), ao tomar a vez e logo antes de mandar. Ela confere também o prazo do ato (`esperar_ate`).
- **Falha atrasada** só mexe na reserva da própria execução e na tentativa em andamento.
- **`propor` e `pedirDeNovo`** conferem com `validarApenas`: a operação não grava nada ao se preparar.

**O cartão que se lê é o que se aprova.** O motor conferia os argumentos do cartão de procedimento, e não o texto. Quem gravasse com o papel do worker podia inserir outro cartão da mesma execução, com os argumentos certos e o resumo "Só arquivar a guia, sem mandar nada.", e apontar a execução para ele. No lote, o resumo é tudo o que a pessoa lê.

- **Ao aprovar, a API refaz o que o cartão mostra e compara:** o resumo, a prévia inteira (um campo a mais também conta), as opções, quem pediu e a ferramenta. Se difere, recusa com `CARTAO_DESATUALIZADO`: "O cartão mudou (…). Recuse e peça de novo." Vale também para editar e aprovar; recusar sempre dá. Argumentos trocados continuam em `CARTAO_ALTERADO`.
- **E lê de novo o arquivo que seria enviado.** O resumo sai do que o passo `carregar` guardou, e o que vai ao órgão é o documento. Ao aprovar, e outra vez antes de enviar, a API lê a escrituração do documento apontado e a compara com o que o cartão mostra (contas, totais, CNPJ e exercício), e repete as conferências do arquivo. Se difere, `CARTAO_DESATUALIZADO`: "As contas ou os totais que o cartão mostra não são os do arquivo que seria enviado."
- **O cartão tem de ser o do passo que espera.** Ele, o passo e a ligação com a execução nascem juntos, num lugar só do motor, e o passo guarda qual é o dele. Outro cartão, até uma cópia fiel, é recusado com `CARTAO_FORA_DE_HORA`.
- **O banco segura a troca:** a execução não larga um cartão pendente, só passa a esperar um cartão dela, pendente e citado pelo passo que espera, e esse passo não muda de cartão nem de lugar, nem saindo da espera e voltando a ela.
- **O que já esperava com o texto antigo é refeito quando o worker sobe:** o antigo é encerrado, com o motivo escrito nele, e outro toma o lugar, com o mesmo pedido, o mesmo prazo e o texto de agora. É no worker, e não na migração, porque o texto sai do código. Pedido com argumentos trocados não é refeito. Até o worker passar, aprovar diz que o cartão mudou.
- **O que isto não fecha.** Quem cria o cartão é o motor, no worker, com o papel do worker: não há assinatura da API nem coluna fora do alcance dele que provem de onde o cartão veio. A garantia é a comparação feita pela API, com o código dela. O motor grava com o mesmo papel, então quem o tiver ainda pode imitar um passo inteiro. Os totais que a pessoa lê têm de ser os da leitura guardada no documento, porque a API os compara; mas esse papel também grava o documento, e nada confere aqui os bytes do arquivo contra a leitura. Os pontos de atenção vêm do passo da IA, e não são refeitos. Por isso a condição do primeiro órgão que recebe arquivo, em "Para depois". Os cartões de orçamento, "não consegui" e escolha de responsável têm a trava do banco, mas o texto deles não é refeito. Nenhum vale como aprovação de um ato, e aprovar um deles não envia nada a cliente nem a órgão:
  - *Escolha de responsável:* grava quem responde e quem paga, e põe a atividade na fila, do começo.
  - *Orçamento:* repete o passo em que a IA parou por falta de saldo.
  - *"Não consegui":* a resposta da pessoa entra no lugar da resposta da IA, e os validadores a conferem.
  - Depois de qualquer um dos três, o procedimento segue e para no cartão do ato dele, que é refeito e comparado. O passo que envia a um órgão só sai com esse cartão. A mensagem ao cliente só dispensa o cartão quando o Administrador pôs a categoria em envio automático e o cliente está entre os pilotos: aí quem autorizou foi essa escolha, e não um destes cartões.

**A aprovação que cai** (migração `20261224150000_mcp_aprovacao_que_cai.sql`). O cofre lê só o cartão, e continua assim: nenhuma leitura nova foi aberta ao papel dele. Quem perde o acesso marca o próprio cartão.

- **Na perda, na mesma transação.** Gatilhos do banco marcam `decisao_revogada_em` nas decisões daquela pessoa cujo ato ainda não saiu, quando ela perde a conta, o papel, o setor, o cliente da carteira ou uma liberação, quando ganha um bloqueio, quando o escritório passa a limitar por carteira e quando a assinatura perde o módulo. Encurtar um prazo conta como perda. Ganhar acesso não derruba nada, nem perder um de dois vínculos que dão o mesmo.
- **Não se desfaz.** Só as funções da migração escrevem a marca; a API, o worker e o cofre não a põem nem a tiram. Recuperar o acesso não devolve a aprovação: é preciso pedir de novo.
- **O que já tem data para acabar vai na decisão.** `decisao_vale_ate` é calculado ao aprovar, com o acesso daquela hora (o caminho que dura mais, o bloqueio que ainda vai começar e o fim da assinatura), e entra no selo: mudar, tirar ou pôr um prazo desfaz a assinatura. O selo de cartões anteriores, sem prazo, continua valendo.
- **Quem já tinha perdido o acesso antes da migração.** Ao ser aplicada, ela marca uma vez as decisões por cumprir de quem, pela regra que o motor aplica antes do ato, já não alcança o assunto: conta inativa, módulo fora da assinatura, bloqueio no setor, ou, sem liberação, falta de vínculo ou cliente fora da carteira ligada. A mais, só o bloqueio marcado para começar. O cartão de antes não guarda o módulo: a migração o tira da ferramenta, e um teste confere todas as que têm cartão.
- **Liberado no setor alcança também fora da carteira.** A liberação em vigor para o setor dispensa vínculo e carteira: é a ordem de `autorizarPerfil`, no motor. Com a carteira ligada no escritório, e um cliente que sai da carteira das duas pessoas do exemplo:
  - *Alcança:* Ana tem a tela do Contábil liberada até sexta. A decisão dela sobre a ECD desse cliente continua valendo até sexta.
  - *Não alcança:* Bruno só tem o vínculo com o Contábil. A decisão dele cai na hora, e o motor recusa o ato.

  A regra em SQL está numa função só (`liberado_no_setor_ate`), usada pela passada e pelos gatilhos da carteira, que antes derrubavam a decisão de quem tinha a liberação. Ela só segura a decisão se durar tanto quanto a decisão. O motor está em TypeScript e não chama função do banco: o que garante que as duas dizem o mesmo é o teste, que compara a passada com o motor em cada caso (`queda.test.ts`). Com duas exceções para o mesmo setor, vale a que restringe mais, nos dois lados.
- **Aplicar como dono das tabelas** (na nuvem, `postgres`), sem RLS por cima. Com outro papel, a passada veria zero linha e terminaria calada: a migração confere antes, nas dez tabelas que lê, e recusa. No fim, reconta, e recusa também se sobrar alguma.
- **Decidir e perder o acesso não se cruzam:** as duas transações usam a mesma trava do escritório.
- O motor recusa com `APROVADOR_SEM_PERMISSAO` e o cofre com `SEM_CARTAO`. São avisados quem pediu, a gestão do setor e quem aprovou; se quem aprovou já não alcança o assunto, o aviso dessa pessoa vai sem o nome do cliente.

**Para depois**, antes de um conector de verdade:

- **Ganho e perda pela tela:** a tela troca o modo do vínculo excluindo um e criando outro, em duas operações. Promover alguém de execução a gestão por ali tira o vínculo por um instante, e as aprovações pendentes daquela pessoa caem: é preciso pedir de novo.
- **A revogação derruba mais do que precisava** em três casos, nos gatilhos, sempre para o lado seguro (a pessoa pede de novo): bloqueio numa tela sem relação com o ato, liberação retirada em outra tela, e bloqueio marcado para começar no futuro. A regra a estreitar depois: só derruba o que toca a ferramenta do ato, e o bloqueio futuro vira `decisao_vale_ate`.
- **Condição do piloto: na ECD, qualquer falha de rede depois da porta para e pede uma pessoa.** Não é só o órgão fora do ar: a porta se abre antes de a conexão se abrir, então um DNS que não resolve, uma conexão recusada ou um tempo esgotado, mesmo sem um byte ter chegado ao órgão, contam como "pode ter chegado". Na volta a Heild pergunta; se nada aparece, uma pessoa confere no órgão e diz. O conector de verdade evita isso respondendo `NAO_SAIU` quando sabe que a conexão nem se abriu, ou declarando que repetir é seguro, com prova.
- **Condição antes de ligar o primeiro órgão que recebe arquivo (decisão da coordenação, vai às pendências do dono):** o selo da aprovação leva o hash do arquivo, e quem envia confere o hash dos bytes que saem contra o selo. Hoje a API confere, ao aprovar, a leitura guardada do arquivo, e não os bytes.
- **O aviso sem dono pode chegar velho.** Fora da demonstração, a sincronização só leva avisos dos últimos 60 dias, contados da criação (`app/src/nucleo/permissoes/leitura.ts`). Se a primeira conta de gestão que alcança o assunto aparecer depois disso, o aviso é dela no banco, mas pode não aparecer na tela.
- **Quem declara que repetir é seguro** está numa lista fechada, com a prova de cada um (`servidor/test/repetir-e-seguro.test.ts`): hoje, `nfe.ciencia` e `nfe.manifestar`, pelo 573 da SEFAZ. Capacidade nova que declare, mesmo copiada de outra, quebra o teste até alguém escrever a prova. O teste sobe o motor da API e o do worker e lê os conectores registrados em cada um, e recusa quem monte o motor com conector feito à mão, em qualquer forma de escrever (o atalho `conectores,` e o campo de classe inclusive).
- **Condição do piloto: o risco que fica com dois envios.** Depois de uma queda do processo que enviou, se o órgão ainda não mostra o envio ou o conector não consulta, a palavra de que não chegou manda o segundo; se o órgão aceitar os dois, a Heild registra só o segundo recibo, e o primeiro não ganha evento nem aviso.
  - *Conectores de hoje:* nenhum chega a isso. Só dois envios estão registrados, `nfe.ciencia` e `nfe.manifestar`, e a SEFAZ recusa o repetido (573), então nunca há dois aceites. `nfe.ciencia` não consulta; `nfe.manifestar` consulta. A ECD não tem conector registrado: o dela é o simulado dos testes. O risco começa com o primeiro conector de um órgão que aceite dois envios, consulte ele ou não.
  - *O que a pessoa lê antes de afirmar,* sem consulta: "O envio aprovado pode ter chegado ao órgão, e não há como perguntar daqui. Não peça outro. Se ele chegou, guarde o recibo e não retome: daqui não há como registrar. Se você conferiu no órgão que ele não chegou, retome com `confirmo_que_nao_saiu`: ele sai de novo, se a aprovação ainda valer." Com consulta: "…mas o órgão não o mostra agora (perguntado em …): pode estar em processamento. Não peça outro. Retome para perguntar de novo: se ele aparecer, a Heild o registra. Se você conferiu…"
- **Troca normal da chave, sem vazamento.** Se a pública anterior já saiu e um evento completo chega depois, para um registro que não tinha o hash, os Administradores são avisados de um ato que era legítimo (`pacotes/notas/src/gravar.ts`). O motor não distingue os dois casos.
- **Uma conta trocada com a mesma contagem e os mesmos totais.** Quem tem o papel do worker no banco pode trocar, entre os passos já gravados, uma conta por outra. No cartão, só mudam os 12 caracteres do hash, e os pontos de atenção não são refeitos. Está no limite já declarado do selo com a identidade do arquivo (acima).
- **Corrigir uma entrega sem prova.** A marca e o aviso existem; trocar a autoria depois de gravada, não: `entrega_obrigacao` só aceita inserção.
- **O aviso da queda sai quando o ato ia sair**, e não na hora da perda. O gatilho do banco só marca o cartão.
- **Prazo pedido pelo órgão** (`tentar_de_novo_em`): o motor ainda não o respeita ao perguntar de novo. Muitos envios incertos ao mesmo tempo podem gastar as cinco tentativas no teto de 60 perguntas por minuto; param com o envio guardado, e nada se repete.
- **Condição do conector de verdade da ECD:** a consulta devolve o hash do arquivo entregue. Sem ele, com mais de um envio incerto, a autoria fica para uma pessoa confirmar.
- **A tela da autoria a confirmar** não existe ainda: a lista e a confirmação estão prontas como ferramentas (`obrigacao.autorias_a_confirmar` e `obrigacao.confirmar_autoria`), fora do MCP aberto.
- A tarefa ligada ao pedido que enviou só é concluída quando ele é retomado; o aviso diz isso.
- "Já saiu" conta também o ato que outra execução fez (`ja_feito`) e não tem prazo. Nenhum procedimento de hoje tem dois atos no mesmo cartão.
- A conferência não trava a competência entre a leitura do validador e a gravação: sobra uma janela de milissegundos.
- `fechar_mes` confere sem derivar as pendências.

Na subida, cartões do executor ainda pendentes deixam de valer, porque têm o hash antigo: é preciso pedir de novo. Eles duram 48 h.

**Prova dos testes.** Cada defesa desta tabela, a do cartão falso e a da prévia foram retiradas uma a uma, com o arquivo de teste verde antes: em todas, o teste dela falhou. O mesmo com a assinatura (inteira, e campo a campo: id, dono, quem decide, validade e comando), a conferência de quem decide e o segredo na partida. Os três testes que a revisão apontou foram refeitos: o do cartão forjado exige o código e o motivo certos; o da edição cobre as três portas de escrita e todos os campos; o da prévia compara com uma lista escrita à mão.

## Testes

Rodados em 25/12/2026 (UTC), contra Postgres 16 local com RLS, uma suíte por vez, todas inteiras e numa rodada só, sobre o commit `b7d48c9d`, que tem o `backend` em `2d5b3864` (#93). Depois dele só mudaram documentos.

**Uma queda sem causa achada, na tela.** Antes do #93, na primeira rodada sobre a junção com o `012d8f90`, `s06-timesheet` parou depois de sete checagens: o botão "Classificar" do primeiro intervalo sem registro não apareceu em 30 s, e os outros 21 roteiros passaram. O mesmo roteiro passou depois 12 vezes: uma sozinho, nove em três faixas ao mesmo tempo, uma com o relógio do navegador na hora da queda e uma na segunda rodada inteira, que é a da tabela. (Mais dois ensaios, num banco reaproveitado sem semear de novo, passaram desse ponto e pararam adiante, no aceite do termo que já constava.) A API não registrou erro. Nem esta entrega nem o #91 mexem na tela ou nos dados do timesheet, mas a causa não é conhecida. Com o #93, que mexe no timesheet, o roteiro passou inteiro na rodada da tabela e em mais cinco seguidas. Isso não prova que a queda se foi.

| Suíte | Resultado |
|---|---|
| MCP aberto (`npm run test:mcp`) | 171 passaram |
| API (`npm test`) | 723 passaram, 2 pulados (os da nuvem) |
| Agente local (`npm run test:e4b`) | 23 passaram, 1 pulado |
| Fontes públicas (`npm run test:abertos`) | 80 passaram |
| Motor (`npm run test:b2`) | 189 passaram |
| Integrantes (`npm run test:b3`) | 216 passaram |
| CRM (`npm run test:e6`) | 628 passaram |
| Cofre, conectores e notas (`npm run test:e4a`) | 191, 96 e 167 passaram |
| Tela no modo `api` (`npm run suite -- --modo=api`, em `app/`) | 22 de 22 roteiros, 1160 checagens |
| `s06-timesheet` no modo `api`, cinco vezes | 5 de 5, 400 checagens |
| Tela no modo `local` | 17 de 17 roteiros, 817 checagens |
| Typecheck, lint, tipos do app e contratos | sem erro |

**Prova por retirada do motor e da aprovação que cai:** cada defesa foi tirada sozinha, 106 no total (91 antes de juntar o CRM, 2 da junção e 13 do cartão que se lê; as de antes não foram repetidas depois), incluídos os gatilhos do banco, a passada única, as respostas atrasadas do órgão e os dois avisos que a junção com o CRM pôs lado a lado. Em todas, o teste dela caiu. Três só caíram depois de ganhar teste próprio: o aceite que chega com a chave já com outro pedido, o "já tinha" depois da palavra da pessoa, e o prazo que o conector que explica a própria dúvida não conhece.

Mais 37 defesas entraram com os dois envios e os avisos sem dono, 143 ao todo, e o teste de cada uma caiu ao tirá-la. As 106 de antes não foram repetidas. Quatro das novas só caíram depois de ganhar teste próprio: a recusa que chega quando o aceite já está registrado, o envio que passou pela porta e nunca teve resposta, reler o que ficou no órgão com o cartão já caído, e o aviso guardado que só interessa ao setor certo.

Mais 23 entraram depois, 166 ao todo, e o teste de cada uma também caiu: 12 das correções da leitura do `155a7b1c` (o que o motor afirma do envio, o arquivo relido ao aprovar) e 11 do ato registrado com a aprovação a conferir. As 143 de antes não foram repetidas.

Mais 19 entraram com a releitura do `1f43c3f8` (as frases do envio único e do recibo sem dono, a palavra não desmentida, os avisos em nome de quem aprovou, a marca em cada lugar e o pedido parado que já está no órgão), 185 ao todo, e o teste de cada uma também caiu. As 166 de antes não foram repetidas.

**Espera ou corrida?** Os testes acordam a fila a cada 100 ms para terminar logo, e isso podia esconder uma corrida. O `ecd.test.ts` inteiro rodou sem o despertar (`HEILD_TESTE_SEM_DESPERTAR=1`), em cinco cópias ao mesmo tempo, com 12 processos ocupando os 4 núcleos (carga entre 10 e 14). Com a espera de 20 s, as cinco falharam, em 14 casos, todos da tabela das combinações e todos do mesmo jeito: o pedido ainda se preparava, em passos diferentes e sem erro, porque a fila sozinha olha de tempos em tempos. Com a espera de 60 s, dez de dez passaram. É só espera, não corrida: 60 s passou a ser o padrão dos testes do motor (`HEILD_TESTE_ESPERA_MS` muda).

**As 54 combinações da dúvida**, como o teste `frases da dúvida` as viu (as de mesma frase e mesmo desfecho estão juntas). "As três" são: a resposta se perdeu, o conector ficou em dúvida, a resposta veio ilegível. Em todas, até a última etapa o órgão não tinha recebido nada, e em nenhuma recebeu mais de uma transmissão, contada por chave e pelo hash do arquivo. Nas de prazo acabado, um pedido novo para antes do cartão.

| O conector | O ato | Como a dúvida nasceu | A frase | O que o motor faz | Chegadas ao órgão |
|---|---|---|---|---|---|
| Pergunta | Vale | a resposta se perdeu | "ele sai de novo, se a aprovação ainda valer" | Sai depois da palavra | 1 |
| Pergunta | Vale | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele sai de novo, se a aprovação ainda valer" | Sai depois da palavra | 1 |
| Pergunta | Cartão não vale | a resposta se perdeu | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Pergunta | Cartão não vale | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Pergunta | Prazo acabou | a resposta se perdeu | "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Pergunta | Prazo acabou | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Pergunta, e repetir é seguro | Vale | a resposta se perdeu | Nenhuma: não há dúvida a explicar | A fila pergunta e repete sozinha | 1 |
| Pergunta, e repetir é seguro | Vale | o conector ficou em dúvida ou a resposta veio ilegível | "se ele não aparecer e a aprovação ainda valer, ela manda de novo, porque este órgão não aceita o mesmo envio duas vezes" | Sai ao retomar | 1 |
| Pergunta, e repetir é seguro | Cartão não vale | a resposta se perdeu | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Pergunta, e repetir é seguro | Cartão não vale | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Pergunta, e repetir é seguro | Prazo acabou | a resposta se perdeu | "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Pergunta, e repetir é seguro | Prazo acabou | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Só pergunta no envio | Vale | a resposta se perdeu | "ele sai de novo, se a aprovação ainda valer" | Sai depois da palavra | 1 |
| Só pergunta no envio | Vale | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele sai de novo, se a aprovação ainda valer" | Sai depois da palavra | 1 |
| Só pergunta no envio | Cartão não vale | as três | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Só pergunta no envio | Prazo acabou | a resposta se perdeu | "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Só pergunta no envio | Prazo acabou | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Só pergunta no envio, e repetir é seguro | Vale | a resposta se perdeu | Nenhuma: não há dúvida a explicar | A fila pergunta e repete sozinha | 1 |
| Só pergunta no envio, e repetir é seguro | Vale | o conector ficou em dúvida ou a resposta veio ilegível | "se ele não aparecer e a aprovação ainda valer, ela manda de novo, porque este órgão não aceita o mesmo envio duas vezes" | Sai ao retomar | 1 |
| Só pergunta no envio, e repetir é seguro | Cartão não vale | as três | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Só pergunta no envio, e repetir é seguro | Prazo acabou | a resposta se perdeu | "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Só pergunta no envio, e repetir é seguro | Prazo acabou | o conector ficou em dúvida ou a resposta veio ilegível | "Retome para a Heild perguntar: ela não manda de novo sozinha"; depois, "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| Não pergunta | Vale | as três | "ele sai de novo, se a aprovação ainda valer" | Sai depois da palavra | 1 |
| Não pergunta | Cartão não vale | as três | "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| Não pergunta | Prazo acabou | as três | "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |
| A pessoa responde noutra tela | Vale | as três | o lugar, e "ele sai de novo, se a aprovação ainda valer" | Sai depois da resposta | 1 |
| A pessoa responde noutra tela | Cartão não vale | as três | o lugar, e "ele não se repete enquanto a aprovação não valer, e dá para pedir outro" | Não sai; chave livre, e o pedido novo sai | 1 |
| A pessoa responde noutra tela | Prazo acabou | as três | o lugar, e "ele conta como não enviado, e não sai mais" | Não sai; chave livre | 0 |

O teste de ponta a ponta usa o cliente oficial (`@modelcontextprotocol/client`) por HTTP: descobre os metadados, autoriza com PKCE, entra com senha e segundo fator (Supabase falso, com o contrato do verdadeiro), consente, lista, lê, propõe e renova. No fim, confere que as tarefas não mudaram e que o cartão nasceu.

**Não testado:** os assistentes de verdade (inclusive os retornos), o Supabase Auth de verdade na tela de consentimento e a API atrás de proxy.
