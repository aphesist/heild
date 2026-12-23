# EXT · Extensão de navegador, versão 1

**23/12/2026 · branch `ext-navegador` · pasta `extensao/`.** Entrega E7 (extensão): v1 e captura de downloads, conforme `docs/planos/apis/EXTENSAO.md` e o subplano 05, seção 3.

## Feito

- **Manifest V3** em TypeScript, um código para Chrome e Edge. Service worker sem estado próprio (só o token de acesso em memória); nenhum código remoto.
- **Vínculo:** o botão "Vincular" abre `painel…/#/extensao/vincular?extensao=<id>`, página do aplicativo ligado à API (`app/src/telas/extensao/`): pede o login, mostra a conta (com "Trocar de conta"), o termo de ciência (o mesmo texto da plataforma, `telas/timesheet/termo.tsx`) e os endereços um a um como o servidor os manda à extensão (`extensao.configuracao`), e no clique de ciência pede o código de 60 s e o entrega por `externally_connectable`. **O código só vai para os ids de `VITE_HEILD_EXTENSAO_IDS`**: o id vem no endereço, e sem essa trava um link forjado entregaria a credencial da pessoa a outra extensão. A extensão só aceita nos 10 minutos depois do clique.
- **"Sair" da plataforma** limpa a sessão na hora e revoga os dispositivos da pessoa (`extensao.revogar` sem id) em segundo plano, fora da fila de escrita (`app/src/ambiente/saida.ts`). Sem resposta em 10 s ou com erro do servidor, a pessoa fica guardada no navegador, aparece um aviso e a tentativa se repete (ao abrir, quando a conexão volta e a cada 30 s). Antes de um vínculo novo, a revogação pendente da mesma pessoa sai primeiro.
- **Endereços medidos:** com `portais[].dominios`, só eles; sem (servidor antigo), o texto mais os embutidos do mesmo portal.
- **Ciência:** é dada na página de vínculo; o servidor só gera o código com o termo aceito (`termo_versao` obrigatório), e sem código a extensão fica parada. A captura de downloads tem chave e ciência próprias, desligada por padrão.
- **Pulso:** aba ativa de portal da lista, janela em foco, tecla ou clique nos últimos 60 s, no máximo 1 por minuto. Vai o id do portal, o método e o CNPJ ou a inscrição; nunca URL, título ou conteúdo.
- **Pausa** a um clique (30 min, até o fim do dia, até religar); também desliga os downloads.
- **Fila local** com reenvio, 24 h e 1.500 itens no máximo. O pulso do minuto vai sozinho; o atraso vai em lote (um por minuto, até 60); em erro, a espera cresce (1, 2, 4, 8, 15 min). Lote recusado em definitivo é dividido até sobrar o item ruim, que sai.
- **Renovação do token:** o novo é gravado antes de qualquer uso; se o service worker morrer no meio, a próxima renovação usa o que está gravado. As renovações são em série; no 409 `RENOVACAO_EM_ANDAMENTO` espera 5,5 s, relê o gravado e tenta de novo, sem tirar nada da fila.
- **Desvincular** revoga o próprio dispositivo no servidor e apaga chave, token e fila mesmo que a chamada falhe.
- **Downloads:** só de portal da lista; no clique em "Conferir" a extensão busca o arquivo mais uma vez, lê o CNPJ no navegador, mostra o destino e a competência (editável, vazia quando não se sabe) e só envia no clique em "Guardar". `blob:`, `data:` e o que não se repete vão para a página de arrastar. O cliente é o da hora do download.
- **Só sugere destino com confirmação:** o CNPJ do cliente como único no arquivo, ou a aba do download mostrando esse CNPJ naquele momento (consultada com prazo de 1,5 s). O que foi visto antes no portal, em qualquer aba, só bloqueia (outra empresa ou mais de uma). Nunca sugere quando não se sabe a tarefa do download, não havia tarefa ou ela não tinha cliente; quando a tarefa mudou; quando o cliente não tem CNPJ; quando o arquivo tem CNPJ que não é o dele. Nesses casos manda guardar pelo Arquivos. Na página de arrastar só entra arquivo do mesmo tamanho; sem tamanho conhecido, só o CNPJ lido no arquivo confirma.
- **Várias abas:** o navegador não diz de qual aba veio o download. Com mais de uma aba do mesmo portal aberta, nenhuma confirma: só o arquivo. A consulta é só pelos endereços do portal, coberta pela permissão de host, sem `tabs`.
- **Busca de cliente:** quando não há sugestão, a pessoa busca na própria carteira (`extensao.clientes`, só no clique ou Enter) e escolhe; só então o arquivo é pedido e o "Guardar" aparece. É o que atende a pessoa física. Arquivo com CNPJ que não inclui o do escolhido não sobe para ele; CNPJ diferente visto no portal é avisado. Se o servidor não tiver a ferramenta, a tela mostra a recusa e resta o Arquivos.
- **Lista de bloqueio** igual à do servidor (há teste que compara as duas) (bancos, meios de pagamento, armazenamento, e-mail, cooperativas pelo nome, `xn--`, com os quatro endereços de FGTS da Caixa de exceção) e os endereços de `portais[].dominios`.
- **Popup:** mostra o CNPJ reconhecido na aba e o cliente da tarefa em andamento, e avisa quando a Heild descarta sinais. A hora do pulso é acertada pelo cabeçalho `Date` da API.
- **Interface** em português com tokens e `<heild-logo>` do design system e a pilha de fontes do sistema (ver "Fonte da marca"). Estados: desvinculada, aguardando ciência, capturando, pausada, sem conexão, credencial revogada, desligada pelo escritório e versão desatualizada.
- **Pacotes** `.zip` por loja (`npm run empacotar`).

## Testes

`npm run typecheck`, `npm test` (88 de unidade, incluídos o pacote de produção e a comparação com o CNPJ do domínio; parte deles abre um Chromium sem janela, para a leitura da página e a tela do aviso) e `npm run test:e2e` (26 ponta a ponta contra o servidor simulado, com a extensão desempacotada no Chromium e os domínios reais dos portais resolvidos para um servidor local).

**Contra o servidor do `backend`** (11899cf, com o Timesheet, em demonstração, com Postgres local): 9 cenários em `testes/e2e/real.e2e.ts`, todos passando: vínculo, lista de portais com o hash conferido, pulso aceito, lote aceito, renovação com giro do token, captura ligada pelo Administrador e com ciência chegando na configuração, pausa e volta, `timesheet.contexto_atual`, desvincular, revogação pela plataforma e a busca de clientes com o limite por minuto. **As duas partes juntas** (`testes/e2e/pagina-vinculo.e2e.ts`, `HEILD_APP=1`): o aplicativo deste branch construído no modo `api`, contra aquele servidor: login, ciência, vínculo na conta que entrou, "Sair" revogando, a conta, o termo e os endereços na tela iguais aos que a extensão passa a medir, e id estranho sem código. Os do simulado também passam no Chrome 140, a versão mínima (`HEILD_CHROME=<executável>`). Para repetir, subir aquele servidor (`npm run preparar && npm start`, Node 24) e rodar `HEILD_API_REAL=http://127.0.0.1:8787 npm run test:e2e`.

**No CI do `backend`** (`servidor/test/extensao-tela.test.ts`): o "Sair" sobre o adaptador real do aplicativo, com a fila de escrita presa (sem resposta, 429, 500) e com o token preso, e a trava dos ids.

**Só contra o simulado:** resposta de renovação perdida com o service worker encerrado, reapresentação de token morto e o envio de arquivos (esquemas da BE-E2 em 621db90; o token do dispositivo só vale neles quando a BE-E7A ligar a porta). Depois das correções, o envio de um download normal e de um arquivo arrastado foi conferido (BE-E2 em 07011a8, antes da busca e da regra de abas) à parte contra o código dela (preparo, PUT no armazenamento local com CORS e registro), com uma porta de dispositivos de mentira no lugar da do Timesheet.

**Não testado:**

- Contra os portais de verdade (exigem login). Os seletores do elemento de identificação estão **vazios**; os rótulos ("procurador de", "empregador", "CNPJ Matriz") são suposição a conferir no piloto.
- Com login real: se o arquivo buscado de novo é o mesmo (a comparação é por tamanho e tipo) e se o e-CAC abre serviços em quadros de outros hosts (subcontaria).
- No Edge e no Chrome de marca (Chromium do contêiner e Chrome for Testing 140).
- O pedido de permissão do navegador na janela de verdade (`downloads` e portal novo): o teste confere **o que** se pede, não a janela. Conferir à mão antes de publicar.
- No CI não rodam os de ponta a ponta.

## O que falta

| # | Falta | Até lá | Quem |
| --- | --- | --- | --- |
| 1 | Ligar o token do dispositivo à porta de `documento.*` (`ligarDispositivos`, do #68) e repetir o envio contra a BE-E2 | O aviso aparece e o envio falha com erro na tela | BE-E2 (#68); o reteste, EXT |
| 2 | `VITE_HEILD_EXTENSAO_IDS` no build do aplicativo e `HEILD_ORIGENS_EXTENSAO` no servidor, com os ids publicados | Sem o primeiro a página não entrega código a ninguém | Implantação |
| 3 | Seletores e rótulos de identificação na lista (o publicado manda só `leitura`, em texto) | Usa os rótulos embutidos de mesmo domínio | BE-E7A |
| 4 | No aplicativo, o contexto de quem age volta para "sistema" depois do primeiro render (limpeza de efeito em `ambiente/sessao.tsx`) até o próximo re-render; no modo `api` de demonstração, uma chamada nesse intervalo sai como o Administrador. Aqui o vínculo e o "Sair" dizem quem age (`usuarioId`) | Outras chamadas feitas logo ao abrir uma tela podem sair com a conta errada | Dono do aplicativo (BE-SYNC) |
| 5 | Tela "Minha conta › Dispositivos" no aplicativo (listar e revogar um dispositivo; o `extensao.revogar` já aceita `dispositivo_id`) | Revoga-se pelo "Sair" (todos da pessoa) ou pedindo ao Administrador, que também não tem tela | Trilha das telas |

## Arquivos compartilhados

Fora de `extensao/`: `app/src/telas/extensao/VincularTela.tsx` (novo); `app/src/telas/timesheet/termo.tsx` e `app/src/ambiente/saida.ts` (novos); em `app/src/telas/timesheet/configuracao.tsx`, o texto do termo passou para `termo.tsx`; `servidor/test/extensao-tela.test.ts` (novo); acréscimos em `app/src/App.tsx` (a rota), `app/src/nucleo/rotas.ts` (a página `extensao`), `app/src/ambiente/sessao.tsx` (o "Sair"), `app/src/nucleo/banco/api.ts` (`usuarioId` e `foraDaFila` na chamada de ferramenta) e `app/.env.exemplo`; `.github/workflows/extensao.yml`.

O lote fica em 60 pulsos por chamada, o máximo do servidor (a coordenação tinha pedido 120). O servidor responde o resultado por item; como todo item recusado é definitivo, a extensão tira o lote inteiro da fila.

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

**Como o `https://*/*` opcional é contido** (a revisão da loja vai olhar): o único pedido de domínio sai da tela de opções, depois de um clique, e leva só o que `dominiosForaDoManifesto` tira da configuração guardada. A configuração só é aceita se passar no esquema e no hash, sufixos da Public Suffix List (`*.com.br`, `*.adv.br`, `*.sp.gov.br`), bancos, e-mail, mensageiros e nuvem de arquivos são descartados, e portal acrescentado não usa curinga. A permissão de um portal que sai da lista (ou no desvínculo) é devolvida. Há teste de unidade e teste de ponta a ponta que interceptam o pedido e conferem os domínios. O hash confere integridade; **não é assinatura**: a origem é garantida pelo HTTPS autenticado. Se quiserem assinatura de verdade, o servidor precisa publicar uma chave.

## A credencial: o que protege e o que não protege

- O token de renovação fica cifrado (AES-GCM) com chave **não extraível** no IndexedDB; o de acesso, só na memória; os scripts dos portais não leem o armazenamento.
- **Protege** contra leitura do token por página, por outra extensão e por quem copia só o `chrome.storage`; o token de renovação gira a cada uso, o anterior vale enquanto o sucessor nunca foi usado, e um token morto reapresentado revoga o dispositivo.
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
| 6 | O arquivo é buscado de novo, uma vez, no clique em "Conferir" | Para ler o CNPJ. A cópia fica só na memória da sessão (até 2 MB); acima disso, reabrir o aviso pede para arrastar |
| 7 | Os esquemas estão em `extensao/src/contrato.ts`, não em `pacotes/dominio` | As ferramentas diretas moram em `@heild/timesheet`, que puxa código de servidor; a pasta não é desta trilha |
| 8 | Sem nome da pessoa e do escritório no popup | O servidor não manda |
| 9 | Sem a PP Neue Montreal no pacote | Ver "Fonte da marca" |
| 10 | Retomada feita na plataforma só vale quando a pausa local vence ou a pessoa clica em "Religar" | Por cautela, a extensão segue a pausa do servidor, mas não a desfaz sozinha |

O formato das chamadas segue o servidor da BE-E7A, como manda o adendo do EXTENSAO.md. A minha proposta anterior (nomes dos campos, `extensao.renovar`) foi abandonada.

## CI

`.github/workflows/extensao.yml` (arquivo fora de `extensao/`, pedido pela coordenação): tipos, unidade (com Chromium), build de produção e `empacotar` (com um bucket de exemplo, e a prova de que falha sem a variável) quando `extensao/`, o CNPJ ou os portais do domínio mudam. Os de ponta a ponta continuam locais.

## Fonte da marca

O design system registra licença de uso **web** da PP Neue Montreal; dentro de um pacote de loja ela pode não estar coberta. O pacote sai sem os arquivos da fonte e sem `@font-face`, com a pilha do sistema dos tokens. **Para o dono:** confirmar se a licença cobre a distribuição na extensão.

## Publicação não listada (depende das contas do dono)

1. **Contas:** Chrome Web Store (taxa única de US$ 5 [a confirmar]) e Partner Center (Edge), no e-mail da Heild, com verificação em duas etapas.
2. **Antes:** comprar o domínio, publicar a página de vínculo, a API e a política de privacidade; conferir os portais com um escritório.
3. Definir `HEILD_HOSTS_ARMAZENAMENTO` com o host exato do bucket (sem ela o `empacotar` falha). `npm ci && npm run typecheck && npm test && npm run test:e2e && npm run empacotar`.
4. **Chrome:** Novo item › enviar `heild-extensao-1.0.0-chrome.zip` › ficha (abaixo) › Privacidade (finalidade única, justificativas, dados coletados) › Distribuição: **Não listada** › enviar para revisão.
5. **Edge:** Partner Center › Extensões › Nova › enviar o `.zip` do Edge › visibilidade **Oculta** › notas para certificação (como testar, com uma conta de demonstração) › publicar.
6. Anotar o **id** de cada loja: vai em `HEILD_ORIGENS_EXTENSAO` (CORS do upload) em `VITE_HEILD_EXTENSAO_IDS` (aplicativo), mas a política de instalação pelo escritório (`ExtensionInstallForcelist`) precisa dele.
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

**Dados coletados (formulário de privacidade):** informação de identificação do cliente do escritório (CNPJ ou inscrição); atividade da pessoa (houve entrada, sim ou não, por minuto e por portal); conteúdo de site (só o arquivo que a pessoa confirma enviar e o identificador do cliente). Não vende nem transfere dados a terceiros, não usa para outra finalidade e não usa para crédito. **Código remoto:** não.

**Política de privacidade:** ainda não existe. Publicar em `https://painel.heild.com.br/privacidade/extensao` (endereço proposto), com o mesmo texto do termo de ciência (subplano 05, 10.1): finalidade, o que é coletado, o que nunca é, quem vê, retenção (pulsos brutos 90 dias; fila local 24 h), pausa, contestação e contato do escritório como controlador.
