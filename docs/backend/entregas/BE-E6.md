# Entrega BE-E6 · CRM, WhatsApp e e-mail (fase F5)

Branch `be-e6-crm`, a partir de `backend`. Fonte: `docs/planos/subplanos/04-CRM.md` (com o adendo A.1 a A.13) e `docs/planos/apis/WHATSAPP.md`, no `main`.

**Situação:** pronto para ligar, testado só contra simuladores. Nenhum número, conta da Meta, caixa de e-mail ou modelo de IA de verdade foi usado, e nada foi aplicado em nuvem. O critério do plano (dois números estáveis por 14 dias e o aceite dos dois escritórios) é do piloto; o roteiro está no fim.

## O que foi feito

| Item | Como ficou |
| --- | --- |
| Núcleo do CRM | 54 ferramentas novas em `/v1/ferramentas/{nome}`: `conversa.*`, `mensagem.*`, `lead.*`, `canal.*`, `fluxo.*`, `identidade.*`, `email.*`, `modelo_mensagem.*`. Cursor, visão compacta, autorização por setor e carteira, evento na cadeia e idempotência. Escrita pela rota sem `Idempotency-Key` é recusada. |
| Mensagem | Nunca é apagada (gatilho no banco). O que o contato apaga ou edita no WhatsApp fica marcado, com o texto original. Toda saída diz quem falou: pessoa, integrante "(IA)" ou, na resposta automática, o nome do número. |
| Número único | Modo por número (de um setor ou compartilhado). Transferir fecha na origem, abre no destino com a conversa anterior ligada e mantém o número. |
| Triagem | Padrão: o integrante de Atendimento conversa, com o procedimento da B3. Sem integrante ativo: fluxo de menu, sem IA. Ou manual. |
| Fluxo sem IA | Motor em função pura. Aceita e devolve o formato que o construtor da tela grava. Não publica com laço, beco sem saída, mais de 3 mensagens seguidas, mais de 3 níveis, palavra repetida ou setor que o número não atende. |
| Horário | Desligado por padrão. Ligado, quem escreve fora dele recebe a resposta automática, uma vez por período fechado: o texto próprio do escritório, com `{nome}`, `{horario}` e `{escritorio}`, ou o padrão. |
| Envio por categoria | Usa a configuração da B3, agora com as quatro categorias de resposta da tela: cartão por padrão, automático ou desligado. Aprovar o cartão envia uma vez só. |
| WhatsApp não oficial | Adaptador do WAHA: sessão por QR, saúde, ritmo, opt-out e webhook com HMAC. Sem aceite do Administrador não há QR. Compose em `pacotes/crm/compose/wa-gateway`. |
| WhatsApp oficial | Adaptador da Cloud API: assinatura, desafio, envio, modelos e janela de 24 h. |
| E-mail | Adaptadores Gmail, Microsoft Graph e caixa local. `email.triar` transforma o e-mail em tarefa e pede a uma pessoa quando há dúvida. |
| Cliente pelo CNPJ | O contato escreve o CNPJ, com ou sem letras: se já fala por aquele cliente, a conversa se liga a ele. Se não fala, vira sugestão (`cliente_sugerido` em `conversa.obter`) para uma pessoa confirmar. `identidade.resolver` também busca por CNPJ. |
| Mesmo número em dois lugares | O número só fica no ar para quem provou primeiro, em qualquer escritório ou provedor. Se o celular que leu o QR for de outro número, o canal não liga e nada entra por ele. |

## Como rodar

```bash
npm run pg                                   # Postgres local
npm run migrar -w @heild/servidor && npm run semear -w @heild/servidor
npm run worker -w @heild/crm                 # motor, integrantes e CRM
npm run dev                                  # API, em outro terminal
```

**O worker.** Enquanto não existe o ponto único de registro das filas, roda o `worker` de `@heild/crm` no lugar do da B2 ou da B3: ele faz o trabalho dos dois e também a entrada e a saída dos canais. Com o worker antigo, o webhook grava e ninguém processa.

Para o ponto único, `@heild/crm` exporta `criarFilasDoCrm(boss)` e `registrarFilasDoCrm(boss, deps, { intervalo_s, laco })`. A segunda registra tudo num worker que já existe e devolve `parar()`, a chamar antes de parar o pg-boss. As `deps` são `extensaoCrm().deps`, prontas depois do `criarProcessos`. Quem usa `extensaoCrm` em `extensoes` já tem as duas chamadas feitas por ela.

| Fila ou laço | O que faz |
| --- | --- |
| `crm.triar` | Chama a triagem pelo integrante, depois de juntar as mensagens em sequência |
| `crm.email_triar` | E-mail que chegou vira tarefa |
| `crm.midia` | Baixa e guarda o arquivo recebido |
| `crm.lembrete` | Lembrete de conversa na hora marcada |
| Laço de entrada (0,5 s) | Processa `webhook_recebido` |
| Laço de saída (0,5 s) | Envia `entrega_mensagem`, com o ritmo |
| Laço de tempos (15 s) | Prazos do fluxo, esperas vencidas e envios presos |
| Laço de canais (15 s) | Saúde dos números e leitura das caixas de e-mail |

Os quatro laços leem tabelas, não filas: precisam rodar junto. Mais de um worker ao mesmo tempo é seguro.

### Variáveis

| Variável | Onde | Para quê |
| --- | --- | --- |
| `HEILD_WAHA_URL` | API, worker | Endereço do gateway. Padrão `http://wa-gateway:3000` |
| `HEILD_HOSTS_INTERNOS` | API, worker | **Obrigatória para o WAHA.** Hosts da rede privada com que se fala HTTP, separados por vírgula. Com o compose: `wa-gateway:3000` |
| `HEILD_WAHA_WEBHOOK_URL` | API, worker | Para onde o WAHA avisa. Padrão `http://api:8787/v1/webhooks/whatsapp_web` |
| `HEILD_SEGREDO_WHATSAPP_WEB_API_KEY` | API, worker | Chave do gateway |
| `HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC` | API, worker | Assinatura dos avisos do WAHA |
| `HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET`, `_VERIFY_TOKEN` | API | Assinatura e desafio da Meta |
| `HEILD_SEGREDO_CANAL_<ID>_TOKEN`, `_REFRESH_TOKEN` | API, worker | Token do número oficial; autorização da caixa de e-mail |
| `HEILD_SEGREDO_GMAIL_CLIENT_ID`, `_CLIENT_SECRET` (e `GRAPH_`) | API, worker | Aplicativo OAuth |
| `HEILD_CRM_ARQUIVOS_DIR`, `HEILD_EMAIL_LOCAL_DIR` | API, worker | Pastas da mídia e da caixa local. A da mídia precisa ser a mesma nos dois |

**HTTP na rede interna** é uma exceção declarada, só do WAHA. O pedido sai apenas se o host está na lista, se todos os endereços dele são privados e se leva a chave da API. Qualquer outro caso é recusado, mesmo que o host público esteja na lista por engano. Todo o resto só fala HTTPS.

`<ID>` é o id do canal em maiúsculas, com `_` no lugar do que não é letra nem número.

## Como testar

```bash
npm run test:e6      # CRM
npm test             # API, com a rota de webhook e o cartão do CRM
npm run typecheck && npm run lint && npm run contratos:conferir
```

| Suíte | Resultado |
| --- | --- |
| CRM (`test:e6`) | 116 de 116, em três rodadas completas seguidas |
| API (`npm test`) | 165 de 165, com 2 pulados, em três rodadas completas seguidas |
| Motor (`test:b2`) | 38 de 38 |
| Integrantes (`test:b3`) | 78 de 78 |
| Typecheck, lint e contratos | sem aviso |

Os 2 testes pulados da API são os que exigem o projeto na nuvem; já eram pulados antes.

Os simuladores (`pacotes/crm/testes/simuladores.ts`) respondem no formato da documentação de cada serviço, e os adaptadores validam tudo por esquema. Cobrem: entrada repetida, fora de ordem, mídia, sessão que cai, ritmo estourado, opt-out, número sem aceite, número de outro celular, fora do horário, transferência e vazamento entre escritórios e entre setores.

Índices conferidos com `EXPLAIN ANALYZE` e a RLS ligada, em 400 mil mensagens e 60 mil conversas: a consulta mais lenta (contagem por setor) levou 13 ms, e nenhuma varre a tabela inteira.

## O que o adaptador `api` da tela precisa chamar

Conferido com o branch `wf-crm-numero-unico` em `1ddd917`; os nomes e níveis das ferramentas, em `a26d9cc`. Leitura sem chave; escrita com `Idempotency-Key`.

| Na tela | Ferramenta |
| --- | --- |
| Lista e contadores de Conversas | `conversa.listar` (`visao: "tela"`, `cursor`), `conversa.contar` |
| Abrir a conversa e rolar para trás | `conversa.obter`, `mensagem.listar` |
| Responder, nota, rascunho | `conversa.responder`, `conversa.nota_interna`, `conversa.rascunhar_resposta` |
| Assumir, repassar a alguém, transferir de setor | `conversa.assumir`, `conversa.repassar`, `conversa.transferir` |
| Aguardando, resolver, etiquetas, lembrete | `conversa.marcar_aguardando`, `conversa.resolver`, `conversa.etiquetar`, `conversa.agendar_lembrete` |
| Confirmar o cliente sugerido pelo CNPJ | `cliente_sugerido` de `conversa.obter` → `conversa.ligar_cliente` |
| Identificar o contato, bloquear, autorizar avisos | `identidade.resolver`, `conversa.ligar_cliente`, `identidade.bloquear`, `identidade.registrar_consentimento` |
| Virar tarefa, mover mensagem, transcrever | `conversa.virar_tarefa`, `mensagem.mover`, `mensagem.transcrever` |
| Começar conversa com modelo; antes, ver a janela do oficial | `mensagem.enviar_modelo`, `modelo_mensagem.listar`, `whatsapp_cloud.janela` |
| Cartão da mensagem do integrante | `aprovacao.decidir`, a mesma rota de sempre |
| Números: lista, saúde, criar, mudar | `canal.listar`, `canal.saude`, `canal.criar`, `canal.configurar` |
| Conectar | `whatsapp_web.clausula_risco` → `whatsapp_web.aceitar_risco` → `canal.conectar` → `canal.qr` a cada poucos segundos, até a situação ser `conectado` |
| Pausar, desconectar | `canal.pausar`, `canal.desconectar` |
| Construtor do fluxo | `fluxo.obter` (campo `tela`) → `fluxo.editar` com `tela` → `fluxo.simular` → `fluxo.publicar` com a `versao` devolvida. Números: `fluxo.metricas` |
| Horário | `atendimento.configurar_horario` |
| Envio por categoria | `envio_cliente.listar`, `envio_cliente.configurar` (B3) |
| Leads | `lead.listar`, `lead.criar`, `lead.atualizar`, `lead.avancar`, `lead.perder`, `lead.fechar_contrato`, `lead.fundir_com_cliente` |

### Diferenças entre a tela e o backend

| Assunto | Tela | Backend | Quem ajusta |
| --- | --- | --- | --- |
| Situação do número | `conectada`, `pedindo_qr`, `caida`, `restrita`, `desconectada` | `conectado`, `aguardando_qr`, `caido`, `desligado`, mais `conectando`, `pausado` e `nao_conectado`. Restrição vem em `restrito_ate` | Adaptador |
| Dias do horário | `seg` a `dom` | 0 (domingo) a 6 | Adaptador |
| Mensagem de fora do horário | Editável, com `{nome}` | `mensagem` em `atendimento.configurar_horario`; nulo volta ao padrão | Nada |
| Horário por setor e feriados | Tem | Ainda não: um horário por escritório. Decidido deixar para depois; os feriados virão do calendário do escritório, que já existe | A tela não deve prometer os dois até lá |
| Categorias de envio | Nove | As mesmas nove e mais `resposta_factual`, das perguntas frequentes (GES-FAQ-RESPONDER) | A tela precisa mostrar a décima, ou o escritório não a controla |
| Bloco Horário no fluxo | Um caminho | Dois (`dentro`, `fora`). O da tela vira os dois iguais | Nada |
| Limite de 3 mensagens seguidas | Não conta o aviso de fora do horário | Conta | Nada: a API devolve o problema em `problemas` |
| Clientes-piloto | O automático vale só para eles | Não existe: automático vale para todo cliente. A triagem já vale para todos, como decidido | Decidir, na B3. Até lá, manter as categorias em cartão, que é o padrão |
| Operação de triagem | `atendimento.triar_numero_compartilhado` (A.7) | `atendimento.conversa.triar_e_repassar` (B3). A tela não a chama: ela roda sozinha | Decidir, na B3 |

O texto da cláusula é igual nos dois lados, letra por letra; há teste do hash.

## Propostas a confirmar

Segui com estas decisões para não parar:

1. **Contato com várias conversas abertas no mesmo número:** vale a citada, depois a do assunto. Sem pista, vai à última, marcada `conversa_em_duvida`, e `mensagem.mover` corrige.
2. **Fora do horário**, a automática não sai se uma pessoa falou na última hora.
3. **Responder conversa sem dono** faz de quem respondeu o responsável.
4. **Mensagem digitada no celular do escritório** entra como "Celular do escritório".
5. **WhatsApp:** um arquivo por mensagem, o primeiro com o texto. No e-mail vão todos juntos.
6. **E-mail de desconhecido** cria uma pessoa do tipo `terceiro`, sem lead. A tarefa sai com origem `conversa`, porque `email` não existe na lista de origens.
7. **Dado pedido no fluxo:** depois de duas tentativas erradas, o fluxo segue sem ele.
8. **CNPJ de cliente escrito por desconhecido** não liga a conversa sozinho, porque o CNPJ é público.
9. **Nomes que o plano não tem:** `modelo_mensagem.*`, `conversa.contar`, `canal.pausar`, `atendimento.configurar_horario`, `identidade.registrar_consentimento`.

## O que falta

**Depende de outra trilha**

- **Cofre e conectores (BE-E4A):** os adaptadores já usam os mesmos nomes do contrato dela (`http`, `autenticacao`, `verificar`, `extrair`, códigos de erro). Para encaixar: trocar `segredosDoAmbiente` pelo cofre (a porta `PortaSegredos` tem um método só) e declarar cada adaptador com `definirConector`. Falta no contrato a exceção do HTTP interno, já aceita pela coordenação e pedida à BE-E4A.
- **Arquivos (BE-E2):** a mídia vai para uma pasta local pela porta `Armazem`. Com a API e o worker em máquinas separadas, essa pasta não serve.
- **Sincronização (BE-SYNC):** as regras de leitura de `conversa`, `mensagem` e `lead` foram passadas a ela. As 11 tabelas novas são lidas só por ferramenta e não entram na cauda de mudanças. Quando o `be-sync` entrar no `backend`, elas precisam de uma linha cada em `TABELAS_DO_SERVIDOR`.
- **Fechar contrato (encaixe):** `lead.fechar_contrato` cria o cliente e o perfil. Faltam o convite ao app (BE-E2) e a trilha de entrada (Painel), que devem reagir ao evento `lead.fechar_contrato`.

**Não entregue**

- Prazo de resposta por setor, mensagem de espera e pesquisa de satisfação.
- Comunicados em massa e réguas. O ritmo, o teto diário e o opt-in que eles usarão já valem.
- Transcrição: a porta está pronta, sem fornecedor escolhido.
- Consentimento OAuth do Google e da Microsoft: os adaptadores recebem a autorização pronta.

**Visto fora da minha pasta, sem mexer**

- `aprovacao.decidir` com um id que não existe no escritório responde 200 e cria um cartão já decidido (comportamento da B1). Não vaza nem altera cartão de outro escritório. A BE-SYNC vai confirmar e corrigir.

## Arquivos compartilhados tocados

- `servidor/src/app.ts`: cartão do CRM, dados do pedido (IP, navegador, chave) e registro das rotas. `servidor/src/b2.ts`: extensão e procedimento. Novo: `servidor/src/crm.ts`.
- `servidor/package.json`, `servidor/tsconfig.json`, `servidor/vitest.config.ts`, `package.json`, `package-lock.json`: o pacote novo.
- `.github/workflows/backend.yml`: um passo de teste.
- `pacotes/integrantes` (B3), a pedido da coordenação:
  - `src/index.ts`: só exportações.
  - `src/envio.ts`: quatro categorias novas, em commit próprio.
  - `src/horario.ts`, `src/identificacao.ts` e `src/setores/triagem-conversa.ts`: texto próprio de fora do horário e assinatura com o nome do número.
  - `testes/envio.test.ts` e `testes/triagem.test.ts`.
- `servidor/contratos/*`: gerados pelo script.
- Migração `20261222130000_e6_crm.sql`: tabelas novas e colunas em `identidade`, `conversa` e `mensagem`.

## Roteiro do ensaio real

### 1. Subir o gateway

1. Escolher uma máquina sem entrada pública. `docker network create heild-interna`, com a API e o worker nela.
2. Em `pacotes/crm/compose/wa-gateway`, copiar `exemplo.env` para `.env` e preencher como o arquivo explica. `docker compose --env-file .env up -d`.
3. Pôr a chave da API, o HMAC e `HEILD_HOSTS_INTERNOS=wa-gateway:3000` nas variáveis da API e do worker. Conferir que nenhuma porta ficou publicada: `docker compose ps`.

### 2. Um número de teste da Heild, antes de qualquer escritório (2 dias)

1. Usar um chip só para isto, com foto e nome preenchidos. Nunca um número que esteja na API oficial.
2. Aceitar o risco como Administrador, criar o canal e ler o QR. Conferir o aceite na auditoria.
3. Conferir, cada um com outro celular:
   - texto, foto, PDF e áudio, nos dois sentidos;
   - mensagem apagada e editada pelo contato;
   - mensagem digitada no próprio celular do número;
   - "SAIR": nenhum aviso novo sai, e responder continua possível;
   - transferência de setor, com o contato vendo o mesmo número;
   - triagem sem integrante, pelo menu.
4. Derrubar de propósito: reiniciar o gateway (deve voltar sozinho, sem QR) e tirar o aparelho pelo celular (deve pedir QR e avisar depois de 15 minutos).
5. Tentar o mesmo número em outro escritório: deve recusar.

### 3. Dois escritórios, 14 dias

1. Cada Administrador lê e aceita a cláusula. Avisar que o número novo só responde nas duas primeiras semanas.
2. Começar com triagem `manual`. Passar para `menu` ou `integrante` a partir do terceiro dia.
3. Anotar por dia e por número: quedas e minutos fora do ar, mensagens recebidas e enviadas, falhas, itens em dúvida e sinais 463 e 475 (`canal.saude`).
4. **Passa** se os dois números ficarem 14 dias sem QR novo não planejado, sem mensagem perdida ou repetida, e com o aceite dos dois escritórios.
5. **Para na hora** com restrição da Meta, mensagem no escritório ou setor errado, ou mensagem repetida ao cliente. Desligar por `canal.desconectar`, que também apaga a sessão.

### 4. Número oficial de teste

1. O dono cria o aplicativo na Meta e o número de teste.
2. Preencher o segredo do aplicativo e o token de verificação. Cadastrar a URL `https://<api>/v1/webhooks/whatsapp_cloud`, assinando o campo `messages`.
3. `canal.criar` com `phone_number_id`, gravar o token do canal e `canal.conectar`.
4. Conferir texto, mídia, modelo aprovado e o aviso de janela fechada depois de 24 h.

### 5. IA de verdade

Só com a confirmação do dono, pelas variáveis já descritas na B3. Repetir a triagem com as conversas do ensaio e comparar o setor escolhido com o que uma pessoa escolheria.
