# BE-E2 · Documentos, arquivos e app do cliente

Fase F2 da `ARQUITETURA.md` e o "índice sem cópia" do `ARMAZENAMENTO.md` (seção 1). Branch `be-e2-arquivos`, criado de `backend`. Nada foi aplicado em nuvem.

## 1. O que está pronto

| Parte | O que faz | Onde |
| --- | --- | --- |
| Armazenamento de objetos | Uma interface, dois destinos: S3 com KMS (assinatura SigV4 própria, sem SDK) e servidor local com o mesmo protocolo. A URL pré-assinada vale 5 minutos e confere tamanho, tipo, SHA-256 e uso único no envio | `pacotes/arquivos/src/objetos` |
| Documentos e entrega | 22 ferramentas `documento.*`, mais pastas visíveis e `guia.informar_pagamento`. O arquivo nunca passa pela API | `src/ferramentas/documentos.ts`, `src/extensao.ts` |
| Índice sem cópia | Varredura da pasta do escritório, raio-X, versões, arquivos movidos e sumidos; cópia de processamento de 72 h, cópia de entrega de 7 dias, busca do original sob demanda, gravação em `Heild/Recebidos` e `Heild/Entregáveis` | `src/trabalhador`, `src/armazenamento` |
| Leitor em Python | OCR em português, texto de PDF, extrato (OFX, CSV e PDF), XML de nota, miniatura. Tem teto de memória, CPU e tamanho; não executa nada do arquivo | `trabalhadores/documentos` |
| E-mail de saída | Interface com adaptador SES v2 e caixa de saída local em pasta | `src/email` |
| App do cliente | Convite por link de uso único, login por pessoa, troca de empresa, pendências, pedidos, conversa, ciência, link compartilhado, zip do mês | `src/ferramentas/cliente.ts`, `servidor/src/arquivos.ts` |
| Captura de downloads da extensão | `documento.preparar_envio` e `documento.registrar` aceitam o token de dispositivo, com o recorte da pessoa dona dele | `servidor/src/dispositivo.ts` |
| Recorte de acesso | O que a pessoa do cliente lê e grava, por empresa, área e visibilidade, em todas as portas | `servidor/src/executor/recorte.ts` |

São 49 ferramentas novas (`servidor/contratos/ferramentas.json`) e três rotas sem sessão: `POST /v1/app-cliente/convite/ver`, `POST /v1/app-cliente/convite/aceitar` e `POST /v1/links/abrir`.

## 2. Falhas que já existiam e foram fechadas

O recorte do app do cliente tinha cinco furos no código anterior à E2:

1. Uma sessão de cliente gravava linha de **outro cliente** por `/v1/operacoes`.
2. O `sincronizar` e o fluxo de eventos entregavam ao cliente **documento não visível** e de área restrita.
3. `fechamento_timesheet` (custo-hora e honorário), `sessao_trabalho`, `item_confirmacao`, `lead` e `pulso_portal` iam para o cliente no `sincronizar`.
4. `documentos.atualizar`, pela porta genérica, deixava um Colaborador trocar visibilidade, hash e dono. Fechado para os documentos do índice (`backend_id` `arq:`); os da semente continuam como eram, porque a tela ainda usa essa porta.
5. O cliente recebia **texto interno do escritório**: a tarefa inteira (descrição, checklist, responsável, risco), a observação da ficha, o resumo da conversa e os avisos dirigidos à equipe que citassem a empresa. Agora ele só recebe a tarefa que é pedido dele ou espera algo dele, com os campos dessas telas; os outros três ficam de fora. Vale no `sincronizar`, no aviso do SSE, na leitura e na resposta das escritas (`projetar`, em `recorte.ts`). Se o navegador regravar a linha cortada, o que ele não vê fica como estava.

**Continua aberto, para o dono decidir:** holerite e folha são vistos por toda a equipe que tem o cliente, de qualquer setor, porque `documento.listar` só confere a carteira. É regra anterior à E2 e vale também no `documento.obter_link`. Recomendo restringir a DP, Gestor e Administrador.

## 3. Como rodar

```bash
npm run preparar -w @heild/servidor        # Postgres local, migrações (com a 20261222100000_e2_arquivos.sql) e semente
npm run objetos -w @heild/arquivos         # objetos locais (porta 8790)
npm run cors -w @heild/arquivos            # mostra a regra de CORS; com -- --aplicar, grava no bucket
npm run worker -w @heild/integrantes       # inclui o worker de arquivos
npm run dev                                # API
```

O leitor precisa do Tesseract com português (`apt install tesseract-ocr tesseract-ocr-por`) e de `pip install -r trabalhadores/documentos/requirements.txt`. Para usar uma pasta como armazenamento do escritório, defina `HEILD_PASTA_LOCAL_BASE`: cada escritório só enxerga `<base>/<id do escritório>/`. Os e-mails saem em `.heild/caixa-de-saida`.

O worker cria as filas. Suba o worker antes da API na primeira vez. Isso muda quando houver um ponto único de registro das filas: para ele, o pacote exporta `registrarFilasDeArquivos(boss)`, que registra as filas da E2 num pg-boss já aberto, sem criar processo.

## 4. Como testar

| Suíte | Comando | Cenários |
| --- | --- | --- |
| Ponta a ponta, índice, vazamento, produção e extensão | `npm test` (arquivos `servidor/test/e2-*.test.ts`) | 51 |
| Assinatura, objetos locais, CORS e CNPJ nas pastas | `npm run test:e2` | 13 |
| Leitor em Python | `npm run test:leitor` (também dentro do `test:e2`) | 15 |

`HEILD_TESTE_BANCO=heild_teste_<nome>` roda partes da suíte do servidor ao mesmo tempo, cada uma no seu banco.

O teste de vazamento chama 31 combinações de ferramenta e id alheio, com três sessões: administrador de outro escritório, cliente de outro escritório e outro cliente do mesmo escritório. Confere que nada muda no banco e que a recusa é por dono, não por entrada malfeita.

O envio pelo navegador foi conferido também num Chromium: a origem da lista envia, a de fora é bloqueada.

**Desempenho**, com 60 mil documentos num escritório: lista 0,6 ms, lista do app do cliente 1,3 ms, busca no texto 1,9 ms. A busca levava 389 ms porque, sob a RLS, o Postgres não leva o operador de busca ao índice; ela passou para `heild_interno.documentos_com_texto`, que fixa o escritório por dentro e devolve só ids.

## 5. Desvios do desenho, com o motivo

| Desvio | Motivo |
| --- | --- |
| O leitor Python é um processo por documento, chamado pelo worker em Node, e não um consumidor próprio da fila | Assim ele roda sem rede, sem banco e sem credencial: um arquivo malicioso não alcança nada. A fila continua a da B2 |
| `documento.registrar_leitura` não é ferramenta chamável | Só o worker grava leitura, na própria transação; o evento tem esse nome |
| A cópia de 72 h só some depois que o original foi gravado na pasta do escritório | Antes disso ela é o único exemplar |
| `documento.listar_no_app` separada de `documento.listar` | O cliente não recebe pasta, conferência nem filtros da equipe |
| Conteúdo novo na origem vira documento novo com `versao_de`; o anterior é arquivado | O registro de entrega e o hash do anterior continuam valendo como prova |
| O aceite do convite é rota sem sessão, e não a ferramenta `conta_cliente.aceitar_convite` | Quem aceita ainda não tem conta |
| O tipo deduzido do nome cede ao lido no conteúdo, menos holerite e folha | O acesso a esses dois é mais restrito; a leitura nunca o afrouxa |
| A migração fica em `app/supabase/migrations` | É a pasta que `migrar.ts` lê. Nada mais foi tocado em `app/` |
| E-mail entregue ao menos uma vez | Se o worker cair entre o envio e a anotação, o mesmo convite pode chegar duas vezes, com o mesmo link |
| O evento da extensão sai com origem `api_externa`, e `extensao` vai no resumo com o `dispositivo_id` | `evento.origem` tem lista fechada no banco (Fundações), sem `extensao` |

**Árvore de gravação (aceita pela coordenação como padrão):** `Heild/Recebidos/<CNPJ - Nome>/<AAAA-MM>/` e `Heild/Entregáveis/…`. Cada escritório pode trocar os dois nomes por raiz, em `armazenamento.configurar` (`pasta_recebidos`, `pasta_entregas`).

**Proposta a confirmar pela coordenação:** o teto de 60 envios abertos por pessoa.

**Limite conhecido:** um e-mail só pode ter login do app em um escritório, porque `conta_auth` guarda uma linha por login do Supabase.

## 6. Encaixe com as outras trilhas

- **BE-E7A (token da extensão).** A porta está em `servidor/src/dispositivo.ts` e só atende `documento.preparar_envio` e `documento.registrar`. Quem entrar por último no `backend` liga, no começo de `registrarRotasDoTimesheet`:

  ```ts
  ligarDispositivos({ sessao: sessaoDaExtensao, captura: async (tx, d) => (await configuracaoDaExtensao(tx, d.usuario_id)).captura_downloads })
  ```

  Sem essa linha, o token de dispositivo é recusado. A junção dos dois branches foi testada com o token de verdade; quem ligar a porta transforma esse teste em teste do repositório. A captura só vale com o escritório ligado e o termo aceito, exige cliente, SHA-256 e portal ativo, e só o dispositivo que pediu a URL registra o envio.
- **EXT.** Formato: `documento.preparar_envio {cliente_id, nome_arquivo, tipo_conteudo, tamanho_bytes, sha256}` e `documento.registrar {envio_id, origem_portal, nome_arquivo?, competencia?, tipo?}`.
- **BE-E4B (agente local).** O conector recebe `credencial_ref`, que no `agente_local` guarda o id do dispositivo. Decidido com a coordenação: `raiz_armazenamento` é a fonte das pastas, com o mesmo id de raiz no agente, e `armazenamento.raizes_definir` deixa de existir. Falta o repasse ao dispositivo: um gancho em `armazenamento.configurar` que entrega, na mesma transação, o dispositivo e todas as raízes ativas da conexão (assim o agente também para de indexar a pasta pausada). A E2 faz esse gancho depois que os PRs #62 e #68 entrarem.
- **BE-SYNC (quem lê o quê).** As duas correções se somam: a regra por tabela da BE-SYNC decide se a linha é de quem pede; `recorte.ts` tira, por cima dela, o que é da área, da visibilidade ou interno. A junção com o `be-sync` (`6535bb4`) foi testada com as suítes das duas trilhas, todas verdes. Quem entrar por último faz:
  1. `sincronizar.ts`: fica `podeLer(escopo, t, l)` com `projetar(escopo, t, l)`; `podeLerLinha` continua importado, para o conjunto de conversas.
  2. `executor.ts`: sai a `comoAContaVe` de lá e fica a de `recorte.ts`.
  3. `recorte.ts`: `projetarParaCliente(t, l)` vira `projetarLinha(e, t, l)`, também para quem não é cliente (é o que esconde o honorário do BPO), e `comoAContaVe` passa as linhas da equipe por `projetar`.
  4. `app.ts`: ficam os dois blocos de `USE_FERRAMENTA_TIPADA`. `package.json`: a união das listas do lint. Contratos: `npm run contratos`.
  5. `TABELAS_DO_SERVIDOR` ganha as treze tabelas da E2, todas sem gatilho em `mudanca`: `conexao_armazenamento`, `raiz_armazenamento`, `pasta_cliente`, `documento_arquivo`, `envio_arquivo`, `pasta_visivel`, `login_cliente`, `conta_cliente`, `convite_cliente`, `pendencia_resposta`, `link_compartilhado`, `pacote_documentos` e `email_enviado`.

## 7. O que a tela precisa chamar (para a trilha BE-SYNC)

Escritas com `Idempotency-Key`. O `sincronizar` continua trazendo `documento`, já recortado.

| Ação na tela | Chamada |
| --- | --- |
| Enviar arquivo | `documento.preparar_envio` → `PUT` na `url` com os `cabecalhos` devolvidos (o navegador põe o `content-length` sozinho) → `documento.registrar {envio_id}`. `412` no `PUT` significa que o arquivo já subiu: siga para o registro |
| Acompanhar a conferência | `documento.obter`: `estado` (`aguardando_conferencia`, `disponivel`, `recusado` com `motivo_recusa`) e `leitura` |
| Abrir ou baixar | `documento.obter_link {baixar}`. `202` com `em_execucao`: chame de novo. `503 ORIGEM_INDISPONIVEL`: mostre a miniatura que vem em `acao_sugerida` |
| Lista e busca | Equipe: `documento.listar`. Cliente: `documento.listar_no_app`. Páginas por `cursor` |
| Organizar | `documento.atualizar`, `.classificar`, `.mover`, `.arquivar`, `.forcar_visibilidade`, `pasta.listar`, `pasta.definir_visibilidade` |
| Entregas | `documento.enviar_cliente`, `.registrar_entrega`, `.listar_entregas`, `.assinar_ciencia` |
| Configurações › Armazenamento | `armazenamento.configurar`, `armazenamento.obter`, `raiox.rodar`, `raiox.obter`, `raiox.ver_nomes`, `raiox.decidir`, `documento.confirmar_origem`, `documento.resolver_conflito` |
| Acesso do cliente | `conta_cliente.convidar`, `.listar`, `.reenviar_convite`, `.revogar` |
| Tela do convite (`/convite#<token>`) | `POST /v1/app-cliente/convite/ver` e `/aceitar`. Depois, entrar pelo Supabase com o e-mail e a senha; na demonstração, o `token` vem na resposta |
| Pendências | `pendencia.listar`, `.enviar`, `.nao_tenho`, `.ja_fiz`; a equipe confere com `pendencia.conferir` |
| Pedidos e conversa | `pedido.abrir`, `.listar`, `.cancelar`, `.confirmar_implicito`, `servico_avulso.autorizar`, `conversa.responder` |
| Guia paga | `guia.informar_pagamento` |
| Zip do mês | `documento.baixar_mes` (`202` até ficar pronto) |
| Compartilhar com terceiro | `documento.compartilhar` (a `url` vem na resposta), `.listar_links`, `.revogar_link`. A página `/compartilhado#<token>` chama `POST /v1/links/abrir` |
| Trocar de empresa | `sessao.empresas` e `sessao.trocar_empresa`; com `renovar_sessao: true`, renove a sessão do Supabase |

O token vai depois do `#` para não chegar a log de servidor nem ao `Referer`. Com login próprio, o app do cliente **não grava** `documento`, `tarefa`, `conversa`, `mensagem`, `registro_entrega` nem `pessoa` por `/v1/operacoes`: responde `USE_FERRAMENTA_TIPADA`.

## 8. Como ligar em produção

Sem estas variáveis, com `HEILD_DEMONSTRACAO=0`, a API e o worker sobem com os documentos desligados e dizem o motivo no log. Os valores são os mesmos nos dois processos.

| Variável | Valor |
| --- | --- |
| `HEILD_OBJETOS=s3`, `HEILD_OBJETOS_BUCKET`, `HEILD_OBJETOS_KMS_ALIAS`, `HEILD_AWS_REGIAO` | Bucket em `sa-east-1` e a chave do KMS |
| `HEILD_EMAIL=ses`, `HEILD_EMAIL_REMETENTE`, `HEILD_EMAIL_CONJUNTO` | Remetente verificado e conjunto de configuração |
| `HEILD_SEGREDO_LINKS` | Pelo menos 32 caracteres aleatórios, no cofre. Trocar invalida convites e links abertos |
| `HEILD_URL_APP` | Endereço do app, usado nos links dos e-mails |
| `HEILD_ORIGENS`, `HEILD_ORIGENS_EXTENSAO` | Endereço do app (`https://…`) e, por loja, `chrome-extension://<id>`. Separadas por vírgula; curinga é recusado |
| `HEILD_PYTHON`, `HEILD_LEITOR`, `HEILD_LEITURAS_SIMULTANEAS` | Opcionais; o padrão são 2 leituras ao mesmo tempo |

Credencial da AWS: papel da tarefa no ECS ou as variáveis padrão da AWS.

O bucket precisa de:

- acesso público bloqueado;
- CORS: `npm run cors -w @heild/arquivos -- --aplicar`, com as duas variáveis de origem definidas. O app lê e envia; a extensão só envia. A credencial precisa de `s3:PutBucketCORS` só nessa hora;
- ciclo de vida como rede de segurança: `tmp/entrega/` em 30 dias. Em `tmp/processamento/`, só com folga sobre as 72 h, porque a cópia ainda não gravada na pasta do escritório é o único exemplar.

No banco: aplicar a migração (cria a extensão `btree_gin`) e manter o gancho `heild_interno.gancho_token` ligado no Supabase Auth, que agora põe `login_id` no token.

## 9. O que falta

**Depende de fora:**

- S3 e KMS de verdade: o código foi testado contra o servidor local, nunca contra a AWS. Conferir no bucket se ele aceita `chrome-extension://` como origem de CORS.
- Ids da extensão publicada no Chrome e no Edge.
- SES: a **saída do sandbox ainda não foi pedida**. Sem ela, o convite só chega a endereço verificado, e o critério "convite chegando a endereço não verificado" da E2 não fecha.
- Migração no HEILD-BACKEND.

**Fica para outra entrega:**

- Conectores de Drive, OneDrive, Dropbox e o agente local. A interface está em `src/armazenamento/contrato.ts`; cada um se registra com `registrarConector`.
- Tratar devolução e reclamação do SES (avisos por SNS).
- Do grupo do app do cliente na `API_INTERNA` 6.6: agenda e reuniões, certificado e credenciais, serviços extras, financeiro com o escritório, `atendimento.avaliar`, `cliente.perfil_em`, `pessoa.listar_da_empresa`, `acesso.listar` e `preferencia.salvar`. São de outros domínios ou dependem deles.
- `documento.ocr` por fornecedor externo: o OCR é o Tesseract. Foto ruim e manuscrito leem mal.

## 10. Arquivos compartilhados tocados

| Arquivo | Acréscimo |
| --- | --- |
| `pacotes/dominio/src/erros.ts` | Código `ORIGEM_INDISPONIVEL` (503) |
| `pacotes/processos/src/contexto.ts`, `ligacao-api.ts` | Evento de pessoa do cliente sai como `pessoa`; status HTTP de quatro códigos |
| `pacotes/integrantes/scripts/worker.ts`, `package.json`, `tsconfig.json` | O worker soma a extensão de arquivos |
| `servidor/src/app.ts`, `b2.ts`, `contratos.ts`, `fluxo.ts` | Rotas, extensão, porta do dispositivo, retrato e conexões do cliente refeitas quando a conta muda |
| `servidor/src/auth/sessao.ts`, `contas.ts` | `login_id` no token e conta conferida a cada pedido; duas funções exportadas |
| `servidor/src/executor/executor.ts`, `sincronizar.ts`, `leitura.ts` | Chamada ao recorte; tabela interna fora da resposta |
| `servidor/test/preparar.ts`, `vitest.config.ts`, `tsconfig.json`, `package.json` | Nome do banco de teste por variável; o pacote novo |
| `servidor/contratos/*` | Gerados por `npm run contratos` |
| `package.json`, `package-lock.json`, `.gitignore`, `.github/workflows/backend.yml` | Scripts, dependência entre pacotes, pasta `.heild/`, Tesseract e Python no CI |
