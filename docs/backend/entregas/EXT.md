# EXT · Extensão de navegador, versão 1

**22/12/2026 · branch `ext-navegador` · pasta `extensao/`.** Entrega E7 (extensão): v1 e captura de downloads, conforme `docs/planos/apis/EXTENSAO.md` e o subplano 05, seção 3.

## Feito

- **Manifest V3** em TypeScript, um código para Chrome e Edge. Service worker sem estado próprio (só o token de acesso em memória); nenhum código remoto.
- **Vínculo:** o botão "Vincular" abre `painel…/extensao/vincular?extensao=<id>`; a página manda o código de uso único por `externally_connectable`. A extensão só aceita nos 10 minutos depois do clique.
- **Ciência:** sem `ciencia.aceito_em`, ou quando o termo muda de versão, a extensão fica parada. A captura de downloads tem chave e ciência próprias, desligada por padrão.
- **Pulso:** aba ativa de portal da lista, janela em foco, tecla ou clique nos últimos 60 s, no máximo 1 por minuto. Vai o nome do portal, o método e o CNPJ ou a inscrição; nunca URL, título ou conteúdo.
- **Pausa** a um clique (30 min, até o fim do dia, até religar); também desliga os downloads.
- **Fila local** com reenvio, 24 h e 1.500 itens no máximo.
- **Downloads:** só de portal da lista; a extensão busca de novo o arquivo, lê o CNPJ no navegador, mostra o destino e só envia com o clique. `blob:`, `data:` e o que não se repete vão para a página de arrastar. CNPJ divergente não sugere destino.
- **Interface** em português com tokens, fontes e `<heild-logo>` do design system. Estados: desvinculada, aguardando ciência, capturando, pausada, sem conexão, credencial revogada e versão desatualizada.
- **Pacotes** `.zip` por loja (`npm run empacotar`).

## Testes

`npm run typecheck`, `npm test` (23 de unidade) e `npm run test:e2e` (15 ponta a ponta, com a extensão desempacotada no Chromium e os domínios reais dos portais resolvidos para um servidor local, que valida cada chamada pelos esquemas e recusa o que estiver fora deles).

**Não testado:**

- Contra a API de verdade: a BE-E7A ainda não publicou o branch, e a BE-E2 publicou só o contrato de armazenamento.
- Contra os portais de verdade (exigem login). Os seletores do elemento de identificação estão **vazios**; os rótulos ("procurador de", "empregador", "CNPJ") são suposição a conferir no piloto. Os domínios são os do subplano 05, ainda "a conferir".
- No Edge e no Chrome de marca (só o Chromium do contêiner).
- O pedido de permissão do navegador (`downloads` e portal novo): o pacote de teste já nasce com `downloads`. Conferir à mão antes de publicar.
- O CI não roda a extensão: o workflow fica fora de `extensao/`.

## Permissões e justificativas

Os textos da coluna da direita vão, como estão, nas fichas das lojas.

| Permissão | Quando | Justificativa |
| --- | --- | --- |
| `storage` | Instalação | Guardar neste navegador a credencial cifrada do vínculo, a lista de portais e a fila de sinais por enviar (até 24 h). |
| `alarms` | Instalação | Reenviar a fila a cada minuto e atualizar a lista de portais e a situação do vínculo a cada 15 minutos. |
| `scripting` | Instalação | Só para ligar o script de conteúdo nos portais novos da lista que a pessoa autorizar. Nenhum código vem de fora. |
| `downloads` (opcional) | Quando o escritório liga a captura e a pessoa aceita | Perceber que um arquivo foi baixado de um portal da lista, para perguntar se deve ser guardado no arquivo do cliente. |
| Portais da lista (`host_permissions`) | Instalação | Identificar o cliente (CNPJ ou inscrição) nos portais do governo e do Onvio, saber se a pessoa está ativa neles e buscar de novo o arquivo que ela baixou. |
| API da Heild (`host_permissions`) | Instalação | Falar com a plataforma do escritório. |
| `https://*/*` (opcional) | Só quando o Administrador acrescenta um portal | A lista de portais cresce por dado (portais municipais). Nada é concedido na instalação; o navegador pergunta domínio por domínio. |

Não pede `tabs`, `history`, `cookies`, `webRequest`, `<all_urls>`, `clipboardRead` nem `nativeMessaging`.

## A credencial: o que protege e o que não protege

- O token de renovação fica cifrado (AES-GCM) com chave **não extraível** no IndexedDB; o de acesso, só na memória; os scripts dos portais não leem o armazenamento.
- **Protege** contra leitura do token por página, por outra extensão e por quem copia só o `chrome.storage`; o token gira a cada uso e o reuso de um já girado revoga o dispositivo (lado do servidor).
- **Não protege** contra quem tem acesso ao perfil do navegador em disco ou à máquina destravada: pode copiar o perfil inteiro, chave junto, e usá-lo até a revogação.

## Desvios do desenho

A coordenação registra 1 a 3 como adendo no EXTENSAO.md.

| # | Desvio | Motivo |
| --- | --- | --- |
| 1 | Chave do token no IndexedDB, não em `chrome.storage.session` (aceito) | A área de sessão some ao fechar o navegador: seria um vínculo novo por dia |
| 2 | Permissão `scripting` (aceito) | Sem ela não há como rodar em portal acrescentado depois da instalação |
| 3 | Domínios como variáveis do build (aceito) | Não estavam decididos no desenho |
| 4 | O aviso do download é o popup (com número no ícone), não uma faixa na página | Não mexe na página do governo nem expõe o nome do cliente a ela. O navegador pode recusar abrir o popup sozinho; o número fica |
| 5 | O CNPJ do arquivo é lido no navegador, pelo melhor esforço (PDF simples e XML) | O desenho quer o CNPJ no aviso, antes de guardar. Sem leitura, o aviso diz isso e pede conferência |
| 6 | O arquivo é buscado de novo quando o aviso abre, antes do clique em "Guardar" | Para ler o CNPJ. Nada sai do navegador antes do clique, mas o portal recebe um segundo pedido |
| 7 | Os esquemas estão em `extensao/src/contrato.ts`, não em `pacotes/dominio` | As ferramentas `extensao.*` ainda não existem lá, e a pasta não é desta trilha |
| 8 | Inscrição estadual só quando vem na URL, no campo `inscricao_detectada` | A tabela `pulso_portal` do wireframe não tem esse campo: a BE-E7A decide |
| 9 | Cabeçalho `X-Heild-Extensao-Versao`; ferramenta nova `extensao.renovar` | O desenho não diz como mandar a versão nem como renovar o token |

## Formato proposto para o servidor

Em `extensao/src/contrato.ts` (entrada e saída de cada ferramenta). Enviado à coordenação, que repassou à BE-E7A e à BE-E2; as convenções do servidor prevalecem e a troca se faz só nesse arquivo. Pontos que o servidor precisa atender:

- `extensao.pulso` aceita `em` de até 24 h atrás (reenvio da fila) e nunca no futuro.
- O limite de 2 chamadas por minuto por dispositivo não pode travar o reenvio: uma queda de 1 h são 60 pulsos. A extensão para no 429 e tenta no minuto seguinte, e o que passar de 24 h se perde.
- A rotação do token deve tolerar, por alguns segundos, o token anterior: se o service worker morrer entre a resposta e a gravação, o dispositivo seria revogado sem culpa.
- O destino do upload (`documento.preparar_envio`) precisa aceitar CORS de `chrome-extension://<id>`, porque o domínio do armazenamento não está nas permissões.
- "Desvincular" apaga só o lado do navegador; falta uma ferramenta para a extensão revogar o próprio dispositivo (proposta: `extensao.desvincular`).

## Publicação não listada (depende das contas do dono)

1. **Contas:** Chrome Web Store (taxa única de US$ 5 [a confirmar]) e Partner Center (Edge), no e-mail da Heild, com verificação em duas etapas.
2. **Antes:** comprar o domínio, publicar a página de vínculo, a API e a política de privacidade; conferir os portais com um escritório.
3. `npm ci && npm run typecheck && npm test && npm run test:e2e && npm run empacotar`.
4. **Chrome:** Novo item › enviar `heild-extensao-1.0.0-chrome.zip` › ficha (abaixo) › Privacidade (finalidade única, justificativas, dados coletados) › Distribuição: **Não listada** › enviar para revisão.
5. **Edge:** Partner Center › Extensões › Nova › enviar o `.zip` do Edge › visibilidade **Oculta** › notas para certificação (como testar, com uma conta de demonstração) › publicar.
6. Anotar o **id** de cada loja: a plataforma recebe o id na URL de vínculo, mas a política de instalação pelo escritório (`ExtensionInstallForcelist`) precisa dele.
7. **Versão nova:** subir `version` no `package.json`, empacotar, enviar. Permissão nova entra como opcional, para não desligar a extensão de ninguém. Conta mínima aceita: `versao_minima` na configuração.

## Ficha da loja

**Nome:** Heild para escritórios

**Resumo (até 132 caracteres):** Registra o tempo de trabalho nos portais do governo e ajuda a guardar guias e recibos no arquivo do cliente.

**Descrição:**

> Para equipes de escritórios que usam a Heild. Funciona só com uma conta do escritório e depois que você lê e aceita o que será registrado.
>
> Nos portais da lista (e-CAC, Simples Nacional, eSocial, FGTS Digital, Sefaz de SP, MG, PR, SC e RS, NFS-e e Onvio), a extensão avisa a plataforma que você está trabalhando e para qual cliente, pelo CNPJ que o portal mostra. Ninguém precisa apontar horas.
>
> Se o escritório ligar a captura, ao baixar uma guia ou recibo ela pergunta se é para guardar no arquivo do cliente. Nada sobe sem o seu clique.
>
> O que ela nunca registra: conteúdo de página, campos de formulário, senhas, certificado, endereço completo, histórico, outros sites, teclas, mouse ou imagens da tela.
>
> Você pausa quando quiser, pelo ícone. O registro mede o esforço por cliente e não substitui o controle de ponto.

**Finalidade única:** registrar o trabalho feito para cada cliente do escritório nos portais do governo, incluindo guardar os documentos baixados neles.

**Dados coletados (formulário de privacidade):** informação de identificação do cliente do escritório (CNPJ ou inscrição); atividade da pessoa (houve entrada, sim ou não, por minuto e por portal); conteúdo de site (só o arquivo que a pessoa confirma enviar e o identificador do cliente). Não vende nem transfere dados a terceiros, não usa para outra finalidade e não usa para crédito. **Código remoto:** não.

**Política de privacidade:** ainda não existe. Publicar em `https://painel.heild.com.br/privacidade/extensao` (endereço proposto), com o mesmo texto do termo de ciência (subplano 05, 10.1): finalidade, o que é coletado, o que nunca é, quem vê, retenção (pulsos brutos 90 dias; fila local 24 h), pausa, contestação e contato do escritório como controlador.
