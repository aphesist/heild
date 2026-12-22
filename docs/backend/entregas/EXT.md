# EXT · Extensão de navegador, versão 1

**22/12/2026 · branch `ext-navegador` · pasta `extensao/`.** Entrega E7 (extensão): v1 e captura de downloads, conforme `docs/planos/apis/EXTENSAO.md` e o subplano 05, seção 3.

## Feito

- **Manifest V3** em TypeScript, um código para Chrome e Edge. Service worker sem estado próprio (só o token de acesso em memória); nenhum código remoto.
- **Vínculo:** o botão "Vincular" abre `painel…/extensao/vincular?extensao=<id>`; a página manda o código de uso único por `externally_connectable`. A extensão só aceita nos 10 minutos depois do clique.
- **Ciência:** é dada na página de vínculo; o servidor só gera o código com o termo aceito (`termo_versao` obrigatório), e sem código a extensão fica parada. A captura de downloads tem chave e ciência próprias, desligada por padrão.
- **Pulso:** aba ativa de portal da lista, janela em foco, tecla ou clique nos últimos 60 s, no máximo 1 por minuto. Vai o id do portal, o método e o CNPJ; nunca URL, título ou conteúdo.
- **Pausa** a um clique (30 min, até o fim do dia, até religar); também desliga os downloads.
- **Fila local** com reenvio, 24 h e 1.500 itens no máximo. O pulso do minuto vai sozinho; o atraso vai em lote (um por minuto, até 60); em erro, a espera cresce (1, 2, 4, 8, 15 min). Lote recusado em definitivo é dividido até sobrar o item ruim, que sai.
- **Renovação do token:** o novo é gravado antes de qualquer uso; o pedido tem prazo curto, com uma nova tentativa imediata; se o service worker morrer no meio, ele repete ao acordar, com o que está gravado.
- **Desvincular** revoga o próprio dispositivo no servidor e apaga chave, token e fila mesmo que a chamada falhe.
- **Downloads:** só de portal da lista; a extensão busca de novo o arquivo, lê o CNPJ no navegador, mostra o destino e só envia com o clique. `blob:`, `data:` e o que não se repete vão para a página de arrastar. CNPJ divergente não sugere destino.
- **Interface** em português com tokens, fontes e `<heild-logo>` do design system. Estados: desvinculada, aguardando ciência, capturando, pausada, sem conexão, credencial revogada, desligada pelo escritório e versão desatualizada.
- **Pacotes** `.zip` por loja (`npm run empacotar`).

## Testes

`npm run typecheck`, `npm test` (28 de unidade) e `npm run test:e2e` (20 ponta a ponta contra o servidor simulado, com a extensão desempacotada no Chromium e os domínios reais dos portais resolvidos para um servidor local).

**Contra o servidor da BE-E7A** (`be-e7a-timesheet` em 5c62fc0, em demonstração, com Postgres local): 7 cenários em `testes/e2e/real.e2e.ts`, todos passando: vínculo, lista de portais com o hash conferido, pulso aceito, lote aceito, renovação do token, pausa e volta, `timesheet.contexto_atual`, desvincular e revogação pela plataforma. Para repetir, subir aquele servidor (`npm run preparar && npm start`, Node 24) e rodar `HEILD_API_REAL=http://127.0.0.1:8787 npm run test:e2e`.

**Só contra o simulado** (o servidor publicado ainda não tem): giro do token e tolerância de 10 s, incluindo a resposta perdida com o service worker encerrado; captura de downloads.

**Não testado:**

- Contra os portais de verdade (exigem login). Os seletores do elemento de identificação estão **vazios**; os rótulos ("procurador de", "empregador", "CNPJ") são suposição a conferir no piloto.
- No Edge e no Chrome de marca (só o Chromium do contêiner).
- O pedido de permissão do navegador na janela de verdade (`downloads` e portal novo): o teste confere **o que** se pede, não a janela. Conferir à mão antes de publicar.
- O CI não roda a extensão: o workflow fica fora de `extensao/`.

## O que falta no servidor

| # | Falta | Hoje, na extensão | Trilha |
| --- | --- | --- | --- |
| 1 | `documento.preparar_envio` e `documento.registrar` para o token do dispositivo (o publicado recusa) e o campo `captura_downloads` na configuração | A captura fica **desligada** contra o servidor atual | BE-E2 e BE-E7A |
| 2 | Lote de 120 pulsos com resultado por item | Lote de 60, o máximo publicado; é a constante `LOTE_MAXIMO` | BE-E7A |
| 3 | Giro do token, tolerância de 10 s e revogação no reuso | Já aceita `renovacao` nova na resposta; sem ela, mantém a atual | BE-E7A |
| 4 | `extensao.desvincular` | Usa `extensao.revogar` com o próprio `dispositivo_id` | BE-E7A |
| 5 | CORS do PUT de upload para `chrome-extension://<id>` do Chrome e do Edge, por configuração | O domínio do armazenamento **não** está nas permissões | BE-E2 |
| 6 | CNPJ alfanumérico: o servidor tira as letras e exige 14 dígitos | Envia como leu; o cliente não é reconhecido | BE-E7A |
| 7 | Inscrição estadual no pulso | Não é enviada (o esquema não tem o campo) | BE-E7A |
| 8 | Seletores e rótulos de identificação na lista (o publicado manda só `leitura`, em texto) | Usa os rótulos embutidos de mesmo domínio | BE-E7A |

**Risco que sobra no giro do token:** se o service worker morrer entre a resposta e a gravação e nada o acordar em 10 s, a próxima renovação usa o token antigo e o dispositivo é revogado. A pessoa vincula de novo; nada vaza. Se isso aparecer no piloto, a correção é no servidor: aceitar o anterior enquanto o novo nunca tiver sido usado.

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
| `https://*/*` (opcional) | Só quando o Administrador acrescenta um portal | **Nada é concedido na instalação.** Cada domínio novo vem da lista que o Administrador do escritório mantém e passa pelo pedido do navegador à pessoa; a extensão não pede domínio que não esteja na lista enviada pelo servidor do escritório, nem domínio amplo. |

Não pede `tabs`, `history`, `cookies`, `webRequest`, `<all_urls>`, `clipboardRead` nem `nativeMessaging`.

**Como o `https://*/*` opcional é contido** (a revisão da loja vai olhar): o único pedido de domínio sai da tela de opções, depois de um clique, e leva só o que `dominiosForaDoManifesto` tira da configuração guardada. A configuração só é aceita se passar no esquema e no hash, e `*.com.br`, `*.gov.br`, `*.sp.gov.br` e afins são descartados. Há teste de unidade e teste de ponta a ponta que interceptam o pedido e conferem os domínios. O hash confere integridade; **não é assinatura**: a origem é garantida pelo HTTPS autenticado. Se quiserem assinatura de verdade, o servidor precisa publicar uma chave.

## A credencial: o que protege e o que não protege

- O token de renovação fica cifrado (AES-GCM) com chave **não extraível** no IndexedDB; o de acesso, só na memória; os scripts dos portais não leem o armazenamento.
- **Protege** contra leitura do token por página, por outra extensão e por quem copia só o `chrome.storage`; com o giro no servidor (falta, item 3 acima), o reuso de um token já girado revoga o dispositivo.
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
| 7 | Os esquemas estão em `extensao/src/contrato.ts`, não em `pacotes/dominio` | As ferramentas diretas moram em `@heild/timesheet`, que puxa código de servidor; a pasta não é desta trilha |
| 8 | Sem nome da pessoa e do escritório no popup | O servidor não manda |
| 9 | Retomada feita na plataforma só vale quando a pausa local vence ou a pessoa clica em "Religar" | Por cautela, a extensão segue a pausa do servidor, mas não a desfaz sozinha |

O formato das chamadas segue o servidor da BE-E7A, como manda o adendo do EXTENSAO.md. A minha proposta anterior (nomes dos campos, `extensao.renovar`) foi abandonada.

## Publicação não listada (depende das contas do dono)

1. **Contas:** Chrome Web Store (taxa única de US$ 5 [a confirmar]) e Partner Center (Edge), no e-mail da Heild, com verificação em duas etapas.
2. **Antes:** comprar o domínio, publicar a página de vínculo, a API e a política de privacidade; conferir os portais com um escritório.
3. `npm ci && npm run typecheck && npm test && npm run test:e2e && npm run empacotar`.
4. **Chrome:** Novo item › enviar `heild-extensao-1.0.0-chrome.zip` › ficha (abaixo) › Privacidade (finalidade única, justificativas, dados coletados) › Distribuição: **Não listada** › enviar para revisão.
5. **Edge:** Partner Center › Extensões › Nova › enviar o `.zip` do Edge › visibilidade **Oculta** › notas para certificação (como testar, com uma conta de demonstração) › publicar.
6. Anotar o **id** de cada loja: a plataforma recebe o id na URL de vínculo, mas a política de instalação pelo escritório (`ExtensionInstallForcelist`) precisa dele.
7. **Versão nova:** subir `version` no `package.json`, empacotar, enviar. Permissão nova entra como opcional, para não desligar a extensão de ninguém. Versão mínima aceita: `HEILD_EXTENSAO_MINIMA` no servidor.

## Ficha da loja

**Nome:** Heild para escritórios

**Resumo (até 132 caracteres):** Registra o tempo de trabalho nos portais do governo e ajuda a guardar guias e recibos no arquivo do cliente.

**Descrição:**

> Para equipes de escritórios que usam a Heild. Funciona só com uma conta do escritório e depois que você lê e aceita o que será registrado.
>
> Nos portais da lista (e-CAC, Simples Nacional, eSocial, FGTS Digital, Sefaz de SP, MG, PR, SC e RS, NFS-e e Onvio), a extensão avisa a plataforma que você está trabalhando e para qual cliente, pelo CNPJ que o portal mostra. Ninguém precisa apontar horas.
>
> Ao instalar, ela só tem acesso a esses portais. Se o Administrador do escritório acrescentar um portal à lista, o navegador pergunta a você antes, domínio por domínio; nada novo é liberado sozinho.
>
> Se o escritório ligar a captura, ao baixar uma guia ou recibo ela pergunta se é para guardar no arquivo do cliente. Nada sobe sem o seu clique.
>
> O que ela nunca registra: conteúdo de página, campos de formulário, senhas, certificado, endereço completo, histórico, outros sites, teclas, mouse ou imagens da tela.
>
> Você pausa quando quiser, pelo ícone. O registro mede o esforço por cliente e não substitui o controle de ponto.

**Finalidade única:** registrar o trabalho feito para cada cliente do escritório nos portais do governo, incluindo guardar os documentos baixados neles.

**Dados coletados (formulário de privacidade):** informação de identificação do cliente do escritório (CNPJ); atividade da pessoa (houve entrada, sim ou não, por minuto e por portal); conteúdo de site (só o arquivo que a pessoa confirma enviar e o identificador do cliente). Não vende nem transfere dados a terceiros, não usa para outra finalidade e não usa para crédito. **Código remoto:** não.

**Política de privacidade:** ainda não existe. Publicar em `https://painel.heild.com.br/privacidade/extensao` (endereço proposto), com o mesmo texto do termo de ciência (subplano 05, 10.1): finalidade, o que é coletado, o que nunca é, quem vê, retenção (pulsos brutos 90 dias; fila local 24 h), pausa, contestação e contato do escritório como controlador.
