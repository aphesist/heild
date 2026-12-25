# Entrega BE-E6 · CRM, WhatsApp e e-mail (fase F5)

Branch `be-e6-crm`, a partir de `backend`. Fonte: `docs/planos/subplanos/04-CRM.md` (com o adendo A.1 a A.13) e `docs/planos/apis/WHATSAPP.md`, no `main`.

**Situação:** pronto para ligar, testado só contra simuladores. Nenhum número, conta da Meta, caixa de e-mail ou modelo de IA de verdade foi usado, e nada foi aplicado em nuvem. O critério do plano (dois números estáveis por 14 dias e o aceite dos dois escritórios) é do piloto; o roteiro está no fim.

## O que foi feito

| Item | Como ficou |
| --- | --- |
| Núcleo do CRM | 62 ferramentas novas em `/v1/ferramentas/{nome}`: `conversa.*`, `mensagem.*`, `lead.*`, `canal.*`, `fluxo.*`, `identidade.*`, `email.*`, `modelo_mensagem.*`, `servico_extra.*`. Cursor, visão compacta, autorização por setor e carteira, evento na cadeia e idempotência. Escrita pela rota sem `Idempotency-Key` é recusada. |
| Mensagem | Nunca é apagada nem reescrita (gatilhos no banco). O que o contato apaga no WhatsApp fica marcado; o que ele edita guarda as versões em `mensagem_versao`, só de inserção. Toda saída diz quem falou: pessoa, integrante "(IA)" ou, na resposta automática, o nome do número. |
| Número único | Modo por número (de um setor ou compartilhado). Transferir fecha na origem, abre no destino com a conversa anterior ligada e mantém o número. |
| Triagem | Padrão: o integrante de Atendimento conversa, com o procedimento da B3. Sem integrante ativo: fluxo de menu, sem IA. Ou manual. |
| Fluxo sem IA | Motor em função pura. Aceita e devolve o formato que o construtor da tela grava. Não publica com laço, beco sem saída, mais de 3 mensagens seguidas, mais de 3 níveis, palavra repetida ou setor que o número não atende. |
| Horário | Desligado por padrão. Ligado, quem escreve fora dele recebe a resposta automática, uma vez por período fechado: o texto próprio do escritório, com `{nome}`, `{horario}` e `{escritorio}`, ou o padrão. |
| Envio por categoria | Usa a configuração da B3, agora com as quatro categorias de resposta da tela: cartão por padrão, automático ou desligado. O automático exige a lista de clientes-piloto e só vale para eles. Aprovar o cartão envia uma vez só. Modo, piloto, descadastro, restrição e horário são relidos na hora de cada envio. |
| Aviso automático | O que o sistema manda sozinho só sai entre 8h e 20h, no fuso do escritório; fora disso, espera. Quem escreveu na última hora recebe resposta a qualquer hora, mas aviso (guia, prazo, documento) espera as 8h. O que uma pessoa escreveu ou aprovou também sai. |
| WhatsApp não oficial | **Não liga fora de desenvolvimento** até a exceção do HTTP interno entrar no contrato dos conectores. Adaptador do WAHA: sessão por QR, saúde, ritmo, opt-out e webhook com HMAC. Sem aceite do Administrador não há QR. Compose em `pacotes/crm/compose/wa-gateway`. |
| WhatsApp oficial | Adaptador da Cloud API: assinatura, desafio, envio, modelos e janela de 24 h. |
| E-mail | Adaptadores Gmail, Microsoft Graph e caixa local. `email.triar` transforma o e-mail em tarefa e pede a uma pessoa quando há dúvida. |
| Cliente pelo CNPJ | O contato escreve o CNPJ, com ou sem letras: se já fala por aquele cliente, a conversa se liga a ele. Se não fala, vira sugestão (`cliente_sugerido` em `conversa.obter`) para uma pessoa confirmar. `identidade.resolver` também busca por CNPJ. |
| Mesmo número em dois lugares | O número só fica no ar para quem provou primeiro, em qualquer escritório ou provedor. Se o celular que leu o QR for de outro número, o canal não liga, a sessão é apagada no gateway e nada entra por ele. |

## Como rodar

```bash
npm run pg                                   # Postgres local
npm run migrar -w @heild/servidor && npm run semear -w @heild/servidor
export HEILD_DEMONSTRACAO=1                   # sem isto, o WAHA e a caixa local não ligam
npm run publicar -w @heild/crm               # filas, versões dos procedimentos e catálogo; de novo a cada versão do código
HEILD_WORKER_LOCAL=1 npm run worker -w @heild/crm   # motor, integrantes, conectores, notas e CRM
npm run dev                                  # API, em outro terminal
```

**O worker.** Com o CRM, roda o `worker` de `@heild/crm` no lugar do de `@heild/notas`: ele faz tudo o que aquele faz e também a entrada e a saída dos canais. Entra com o login `app_worker`, que não é dono de nada, e por isso a publicação vem antes, com o dono do banco. **A publicação também troca:** `npm run publicar -w @heild/crm` no lugar da de `@heild/notas`. Sem ela, o worker não sobe e diz o que falta. Com o worker de Notas no ar, o webhook dos canais grava e ninguém processa. O cofre, os certificados e as variáveis dele estão em `BE-E4A.md`; sem `HEILD_COFRE_URL`, nada sai para o governo.

Para o ponto único, `@heild/crm` exporta `criarFilasDoCrm(boss)` e `registrarFilasDoCrm(boss, deps, { intervalo_s, laco })`. A segunda registra tudo num worker que já existe e devolve `parar()`, a chamar antes de parar o pg-boss. As `deps` são as de `extensaoCrm({ assinatura }).deps`, prontas depois do `criarProcessos`. Quem usa `extensaoCrm` em `extensoes` já tem as duas chamadas feitas por ela.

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
| `WAHA_HOOK_URL` | `.env` do gateway | Para onde o WAHA avisa. Padrão `http://api:8787/v1/webhooks/whatsapp_web`. O webhook é global: endereço, eventos e chave ficam no compose, não na sessão |
| `HEILD_SEGREDO_WHATSAPP_WEB_API_KEY` | API, worker | Chave do gateway |
| `HEILD_SEGREDO_WHATSAPP_WEB_WEBHOOK_HMAC` | API, worker | Assinatura dos avisos do WAHA |
| `HEILD_SEGREDO_WHATSAPP_CLOUD_APP_SECRET`, `_VERIFY_TOKEN` | API | Assinatura e desafio da Meta |
| `HEILD_SEGREDO_CANAL_<ID>_TOKEN`, `_REFRESH_TOKEN` | API, worker | Token do número oficial; autorização da caixa de e-mail |
| `HEILD_SEGREDO_GMAIL_CLIENT_ID`, `_CLIENT_SECRET` (e `GRAPH_`) | API, worker | Aplicativo OAuth |
| `HEILD_SEGREDO_TOKEN` | Só API | Da fundação: fora da máquina local, a API não sobe sem um valor próprio, de 32 caracteres ou mais, nem sem `HEILD_DEMONSTRACAO` escrita (`BE-SYNC.md`). O worker do CRM não precisa dele |
| `HEILD_SEGREDO_CARTAO` | Só API | Do #58: assina o cartão que nasce. **O worker não sobe com ela no ambiente:** quem a tem assina um cartão em nome de qualquer um |
| `HEILD_SEGREDO_CARTAO_SISTEMA` | API, worker | Assina o cartão que o sistema pede no worker (a resposta automática que virou cartão). **A mesma nos dois processos**, com 32 caracteres ou mais, e diferente da `HEILD_SEGREDO_CARTAO`. A API só a aceita com o sistema como quem pede e nas operações de `OPERACOES_DO_SISTEMA`: `conversa.responder` e `mensagem.enviar_modelo`. Fora do desenvolvimento, nem a API nem o worker sobem sem ela. O mecanismo é o da BE-E7B |
| `HEILD_CARTAO_CHAVE_PRIVADA` | Só API | Do #65: sela a decisão, também a do cartão do CRM. O worker não sobe com ela no ambiente (`BE-E4A.md`) |
| `HEILD_CARTAO_CHAVE_PUBLICA` | Worker | Do #65: confere a decisão. Obrigatória fora do desenvolvimento declarado |
| `HEILD_WORKER_LOCAL=1` | Worker | Declara a máquina de desenvolvimento. Só vale com o banco na própria máquina, sem `NODE_ENV` de produção e sem `HEILD_AMBIENTE` |
| `HEILD_PG_URL_WORKER` | Worker | A conexão do login `app_worker`. A publicação usa `DATABASE_URL`, com o dono |
| `HEILD_DEMONSTRACAO=1` ou `NODE_ENV=development` | API, worker | Declara desenvolvimento. Vale só o valor escrito, nunca o padrão da API; com `NODE_ENV=production` não vale em nenhum caso. Sem uma das duas, o WAHA (`whatsapp_web`) e a caixa de e-mail em pasta (`email_local`) não existem: o cadastro é recusado e o webhook responde 404 |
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
| CRM (`test:e6`) | 528 de 528, em três rodadas completas seguidas |
| API (`npm test`) | 659 de 659, com 2 pulados, em três rodadas completas seguidas |
| Motor (`test:b2`) | 59 de 59 |
| Integrantes (`test:b3`) | 214 de 214 |
| Cofre, conectores e captura de notas | 98, 90 e 154, todos certos |
| Conectores abertos (`test:abertos`) | 80 de 80 |
| Agente local (`test:e4b`) | 22 de 22, com 1 pulado, que já era (espera o gancho de `armazenamento.configurar`) |
| Acesso de assistentes externos (`test:mcp`) | 170 de 170 |
| Tela no modo `api` (`cd app && npm run suite -- --modo=api`) | 21 de 22 roteiros na bateria: o `s06-timesheet` parou por defeito que já está no `backend` (abaixo). Sozinho, passou inteiro |
| Tela no modo `local` (`--modo=local`) | 17 de 17 roteiros, 817 checagens certas |
| Typecheck, lint e contratos | sem aviso |

**Sobre o `backend` em `29cab568`.** O #87 e o #88 entraram sem conflito de texto. Todas as suítes da tabela rodaram com os dois juntos. Na primeira bateria da tela, o `s10-app-cliente` e o `app-conta-do-cliente` não abriram: a junção deixou no primeiro duas variáveis de mesmo nome, a minha e a do #88. Renomeei a minha e rodei os dois de novo, certos.

**O `s06-timesheet` cai às vezes no modo `api`, e não é deste branch.** O servidor trata o dia da demonstração (18/11) como passado e transforma as lacunas em itens "sem registro" (`pacotes/timesheet/src/derivar.ts`, BE-E7A). Se isso acontece durante o roteiro, o botão "Classificar" que ele ia apertar vira "Corrigir". Só esse trecho, em 100 repetições com seis de cada vez: 3 quedas neste branch e 1 no `backend` em `29cab568`, sem nada meu. Nas mesmas 100, o contador de pendências faltou 2 vezes em cada um. Não mexi no roteiro nem no pacote, que são da BE-E7A.

Os 2 testes pulados da API são os que exigem o projeto na nuvem; já eram pulados antes.

Os simuladores (`pacotes/crm/testes/simuladores.ts`) respondem no formato da documentação de cada serviço, e os adaptadores validam tudo por esquema. Cobrem: entrada repetida, fora de ordem, mídia, sessão que cai, ritmo estourado, opt-out, número sem aceite, número de outro celular, fora do horário, transferência e vazamento entre escritórios e entre setores.

Índices conferidos com `EXPLAIN ANALYZE` e a RLS ligada, em 400 mil mensagens e 60 mil conversas: a consulta mais lenta (contagem por setor) levou 13 ms, e nenhuma varre a tabela inteira.

## O que o adaptador `api` da tela precisa chamar

Conferido com o branch `wf-crm-numero-unico` em `1ddd917`; os nomes e níveis das ferramentas, em `a26d9cc`. As categorias, o remetente e a mensagem editada, com o `wireframe` em `0603271` (#72). Leitura sem chave; escrita com `Idempotency-Key`.

| Na tela | Ferramenta |
| --- | --- |
| Lista e contadores de Conversas | `conversa.listar` (`visao: "tela"`, `cursor`), `conversa.contar` |
| Abrir a conversa e rolar para trás | `conversa.obter`, `mensagem.listar` |
| Responder, nota, rascunho | `conversa.responder`, `conversa.nota_interna`, `conversa.rascunhar_resposta` |
| Assumir, repassar a alguém, transferir de setor | `conversa.assumir`, `conversa.repassar`, `conversa.transferir` |
| Aguardando, resolver, etiquetas, lembrete | `conversa.marcar_aguardando`, `conversa.resolver`, `conversa.etiquetar`, `conversa.agendar_lembrete` |
| Confirmar o cliente sugerido pelo CNPJ | `cliente_sugerido` de `conversa.obter` → `conversa.ligar_cliente` |
| Confirmar quem escreveu um e-mail marcado | `conversa.confirmar_remetente` (`conversa_id`, `mensagem_ids` conferidos por outro canal). Só pessoa, com acesso ao setor da conversa. Cada mensagem ganha `remetente_confirmado` (quem e quando); os anexos dela passam ao cliente se a conversa já está ligada a ele. As próximas mensagens chegam marcadas de novo. Mensagem marcada nunca serve de prova em `conversa.registrar_autorizacao`, nem depois de confirmada |
| Cadastrar quem escreveu como contato do cliente | `conversa.adicionar_contato` (`conversa_id`, `mensagem_id`), num passo separado, depois de confirmar o remetente e com o cliente da conversa certo. Só pessoa. As próximas mensagens dela deixam de chegar como `nao_e_contato` (nome proposto) |
| Tirar uma pessoa dos contatos do cliente | `conversa.tirar_contato` (`conversa_id`; `pessoa_id` se não for a da conversa; `cliente_id` se não for o da conversa, como o anterior de uma religada). Só pessoa. Todas as conversas dela com esse cliente, também as resolvidas, voltam a pedir confirmação (`conversas_a_confirmar`). `documentos_a_conferir` traz os que ela mandou e já estão no cliente: a tela avisa que podem ser de outro (nome proposto) |
| Mensagem em dúvida (`conversa_em_duvida`) | `mensagem.mover`: leva a mensagem, recebida ou enviada pelo celular do escritório, e os documentos dela, e devolve `documentos` com o cliente de cada um. Se era dali mesmo, a própria conversa como destino confirma e tira a marca. Documento a que alguém já deu outro cliente fica como está |
| Documento com o dono por confirmar | `documentos_a_confirmar` (número) em `conversa.listar` (`visao: "tela"`) e `conversa.obter`. Em cada mensagem, `conversa_em_duvida` e `cliente_anterior_id` (de quem era antes de religar). `conversa.confirmar_documento` (`conversa_id`, `documento_id`, `cliente_id`) diz de quem é, um a um. Só pessoa. Devolve quantos faltam (nome proposto) |
| Ligar a conversa a um cliente | `conversa.ligar_cliente`. Chamada por integrante, pode só sugerir (`sugerido: true`): a conversa não muda, e a sugestão vem em `cliente_sugerido`, com `motivo: "integrante"` (nome proposto), para uma pessoa ligar. Devolve `segue_contato_do_anterior` (id do cliente anterior, se a pessoa continua cadastrada como contato dele, ou nulo: a tela pode oferecer `conversa.tirar_contato` com o `cliente_id` dele; nome proposto), `fila_do_anterior` (as mensagens que ainda vão sair em outras conversas da pessoa com o cliente anterior, até 50, com `mensagem_id`, `conversa_id` e `sair_em`, só das conversas que a pessoa lê: nada é cancelado sozinho, alguém decide; nome proposto), `fila_do_anterior_oculta` (quantas outras há em conversas que ela não lê; nome proposto), `contato_cadastrado` (falso quando falta a prova de quem escreveu), `documentos_a_confirmar` (os ids dos que eram do cliente anterior e agora não são de nenhum) e `documentos_de_outro_cliente` (os que estão num terceiro e não mudam: a tela mostra para conferir) |
| Responder com dado do cliente | `mensagem.enviar_modelo` com `registro_id` (o documento ou a tarefa): o servidor preenche as variáveis do sistema. Mandar o valor de uma delas junto é recusado (`VARIAVEL_DO_SISTEMA`). Ao salvar o modelo de uma categoria no automático: `MODELO_COM_VARIAVEL_LIVRE` e `MODELO_COM_NUMERO`. Com `nome_externo`, uma redação só (`MODELO_DA_META`) |
| Mostrar o modelo antes de enviar | `mensagem.enviar_modelo` com `validar_apenas: true` devolve `texto` e `assunto` como o cliente vai receber, e nada sai. **A tela precisa mostrar isso antes do envio:** `{servico}` é o título interno da tarefa, e só a pessoa sabe se ele pode ir |
| Cliente arquivado | `cliente_arquivado` em `conversa.obter` e `conversa.listar` (`visao: "tela"`). A tela avisa na conversa e deixa só a resposta escrita à mão; o resto volta `CLIENTE_ARQUIVADO`. A mensagem dele chega e a equipe recebe um aviso |
| Texto recusado | `TEXTO_VAZIO` (nada que se veja) e `TEXTO_COM_LACUNA` (qualquer chave no texto), em toda resposta, modelo e e-mail. O assunto segue a mesma regra, com `ENTRADA_INVALIDA` no campo `assunto`. No construtor do fluxo, os problemas `TEXTO` e `LINK` |
| Assunto do e-mail em `conversa.criar` | Só de pessoa. Do integrante, volta `ASSUNTO_DE_INTEGRANTE` |
| Mensagem que não saiu | `falhou` com um código. Novos: `PESSOA_ASSUMIU` e `PERDEU_A_HORA` (resposta automática descartada), `ANEXO_SEM_CLIENTE`, `CLIENTE_MUDOU` (a conversa passou a outro cliente depois de escrita), `DADO_MUDOU` (o registro mudou depois de escrita, também na mensagem aprovada ou agendada), `DADO_DE_INTEGRANTE`, `TITULO_INTERNO`, `ANEXO_PEDE_PESSOA` e `NAO_E_CONTATO`. `CLIENTE_ARQUIVADO` (só sai o que uma pessoa escreve à mão depois do arquivamento). `CLIENTE_FUNDIDO` (o cadastro foi fundido em outro antes de sair), `CLIENTE_ESCREVEU_DE_NOVO` (a resposta automática virou cartão) e `TEXTO_COM_LACUNA` (o assunto ou o texto não passou na última conferência). `PESSOA_ASSUMIU` e `PERDEU_A_HORA` também voltam de `aprovacao.decidir`: o cartão ainda pode ser recusado. O aviso de `PERDEU_A_HORA` junta as conversas do número em `acao.conversa_ids`. Ao pedir o envio: `ANEXO_SEM_CLIENTE` e `ANEXO_EM_CONFERENCIA` (tentar de novo em instantes) |
| Identificar o contato, bloquear, autorizar avisos | `identidade.resolver`, `conversa.ligar_cliente`, `identidade.bloquear`, `identidade.registrar_consentimento` |
| Virar tarefa, mover mensagem, transcrever | `conversa.virar_tarefa`, `mensagem.mover`, `mensagem.transcrever` |
| Começar conversa com modelo; antes, ver a janela do oficial | `mensagem.enviar_modelo`, `modelo_mensagem.listar` (com `assunto`, nulo quando vai o da categoria), `whatsapp_cloud.janela`. Em `modelo_mensagem.salvar`, `assunto` é opcional: sem ele, o que havia é apagado |
| Contato com dado que um integrante escreveu | `endereco_a_confirmar` e `nome_a_confirmar` em `conversa.obter` (o nome de quem escreveu, ou nulo) → `identidade.confirmar` (`setor`, `identidade_id`, `valor` como está no cadastro e, para confirmar o nome, `nome`). Só pessoa, na tela. Se o cadastro mudou: `ENDERECO_DIFERENTE` ou `NOME_DIFERENTE` |
| A quem o cartão manda | Está no resumo. Separado, em `argumentos.para.texto.destino` (JSON) nos cartões do CRM e em `argumentos.para` nos dos procedimentos: `nome`, `canal`, `endereco` e `a_confirmar` (quem cadastrou o endereço novo). Se mudou antes de aprovar, volta `DESTINO_MUDOU`: recusar e pedir outro |
| Cartão pedido pelo sistema | `pedido_por_tipo: "sistema"`, com o integrante em `argumentos.em_nome_de`. Decide-se como os outros |
| Códigos novos em mensagem que falhou | `DESTINO_MUDOU`, `ENDERECO_A_CONFIRMAR`, `CARTAO_SEM_SELO` e `FORA_DO_APROVADO` |
| Cartão da mensagem do integrante | `aprovacao.decidir`, a mesma rota de sempre. No cartão de `mensagem.enviar_modelo`, o texto inteiro que vai ao cliente está em `argumentos.para.texto.texto`. O assunto está em `argumentos.para.texto.assunto`, vazio no WhatsApp. Se o texto, o `nome_externo` ou o idioma do modelo mudou depois, aprovar é recusado (`MODELO_MUDOU`); se o assunto mudou, `ASSUNTO_MUDOU`; se o arquivo, ou o nome dele, mudou, `ANEXO_MUDOU`; se o cliente foi arquivado, `CLIENTE_ARQUIVADO` (na pergunta frequente e na guia, `CARTAO_DESATUALIZADO`). Os campos que se corrigem vêm em `extras.edicao.editaveis`. No cartão da guia do Fiscal, o que mudou na guia também impede (`CARTAO_DESATUALIZADO`). Corrigir pede `argumentos_editados`, só com `texto` e `variaveis`: outro campo que mude é `CAMPO_NAO_EDITAVEL` (422), com o nome em `campo`. Repetir o pedido inteiro vale, e editar sem mudar nada é aprovar. No cartão da pergunta frequente, o texto da resposta está em `argumentos.texto` e é o único que se corrige; no da guia, nada se corrige: errado o tributo ou a competência, recuse. Com "recusar", a correção é erro. Sem o motor no ar, a resposta é `SERVICO_INDISPONIVEL` (503) e o cartão continua pendente |
| Números: lista, saúde, criar, mudar | `canal.listar`, `canal.saude`, `canal.criar`, `canal.configurar` |
| Conectar | `whatsapp_web.clausula_risco` → `whatsapp_web.aceitar_risco` → `canal.conectar` → `canal.qr` a cada poucos segundos, até a situação ser `conectado` |
| Pausar, desconectar | `canal.pausar`, `canal.desconectar` |
| Construtor do fluxo | `fluxo.obter` (campo `tela`) → `fluxo.editar` com `tela` → `fluxo.simular` → `fluxo.publicar` com a `versao` devolvida. Números: `fluxo.metricas` |
| Horário | `atendimento.configurar_horario` |
| Envio por categoria e clientes-piloto | `envio_cliente.listar`, `envio_cliente.configurar`, `envio_cliente.pilotos`, `envio_cliente.definir_pilotos` (B3) |
| Base de perguntas frequentes | `base_perguntas.listar` (perguntas, com situação, versão e quem aprovou; e os três exemplos para "Começar com 3 exemplos"), `base_perguntas.salvar` (cria ou corrige; sempre em rascunho), `base_perguntas.aprovar` (`id` e a `versao` que a pessoa leu), `base_perguntas.tirar` (B3). Cada pergunta traz `variantes` (`texto`, `situacao`, `aprovada`) |
| "Guardar esta pergunta", junto do Aprovar no cartão da pergunta frequente | `aprovacao.decidir` e, em seguida, `base_perguntas.guardar_variante` com `id` (o `argumentos.faq_id` do cartão) e `documento_id` (o do cartão). Na tela da base, `id` e `texto`. Para aprovar a que espera, quem gere o setor chama a mesma ferramenta com o mesmo texto. Tirar: `base_perguntas.tirar_variante` (`id`, `texto`). Se voltar `PEDE_DADO_DO_CLIENTE`, `PERGUNTA_REPETIDA` ou `MENSAGEM_INVALIDA` (mensagem longa demais), a aprovação do cartão continua valendo: a tela só avisa que a frase não foi guardada (nomes propostos) |
| Leads | `lead.listar`, `lead.criar`, `lead.atualizar`, `lead.avancar`, `lead.perder`, `lead.fechar_contrato`, `lead.fundir_com_cliente` |

### Diferenças entre a tela e o backend

| Assunto | Tela | Backend | Quem ajusta |
| --- | --- | --- | --- |
| Situação do número | `conectada`, `pedindo_qr`, `caida`, `restrita`, `desconectada` | `conectado`, `aguardando_qr`, `caido`, `desligado`, mais `conectando`, `pausado` e `nao_conectado`. Restrição vem em `restrito_ate` | Adaptador |
| Dias do horário | `seg` a `dom` | 0 (domingo) a 6 | Adaptador |
| Mensagem de fora do horário | Editável, com `{nome}` | `mensagem` em `atendimento.configurar_horario`; nulo volta ao padrão | Nada |
| Horário por setor e feriados | Tem | Ainda não: um horário por escritório. Decidido deixar para depois; os feriados virão do calendário do escritório, que já existe | A tela não deve prometer os dois até lá |
| Categorias de envio | Dez | As mesmas dez. `resposta_factual` só fica automática com ao menos uma pergunta aprovada (`SEM_BASE_PROPRIA`) | A tela mostra esse motivo ao recusar |
| Bloco Horário no fluxo | Um caminho | Dois (`dentro`, `fora`). O da tela vira os dois iguais | Nada |
| Limite de 3 mensagens seguidas | Não conta o aviso de fora do horário | Conta | Nada: a API devolve o problema em `problemas` |
| Clientes-piloto | O automático vale só para eles | Igual: `envio_cliente.pilotos` e `envio_cliente.definir_pilotos` (`cliente_ids`). Sem lista, ligar o automático é recusado (`SEM_CLIENTES_PILOTO`). A triagem vale para todos | A tela troca `cfg.pilotos` pelas duas ferramentas |
| Operação de triagem | `atendimento.triar_numero_compartilhado` (A.7) | `atendimento.conversa.triar_e_repassar` (B3), nome decidido pela coordenação | A tela troca no catálogo |
| E-mail sem remetente confirmado | Mostra o aviso e a confirmação | `remetente_a_confirmar` na conversa (`conversa.obter` e `conversa.listar` na visão `tela`), enquanto a última recebida estiver sem prova; `remetente_nao_confirmado`, `remetente_motivo` (`sem_prova`: o provedor não confirmou; `nao_e_contato`: outra pessoa entrou na conversa do cliente) e `remetente_confirmado` em cada mensagem; o cliente provável em `cliente_sugerido` | Adaptador. Falta na tela o caso `nao_e_contato`, cujo texto é outro |
| Base de perguntas: permissões | `memoria.propor` (escrever) e `memoria.aprovar` (aprovar) | `base_perguntas.salvar` e `base_perguntas.tirar` (quem é do setor), `base_perguntas.aprovar` (só pessoa que gere Gestão e Atendimento, ou o Administrador). **`memoria.propor` já existe no motor com outro sentido:** propõe a memória inteira de um setor e vira cartão. Se a linha da tela entrar no catálogo, muda a autorização dela | A tela troca os dois nomes |
| Base de perguntas: quem aprovou | `aprovada: { por: nome, em }` | `aprovada: { por: id, nome, em }` | Adaptador |
| Telefone digitado com "+" | Grava sem dizer o país | O "+" diz o país: "+41 99277-4581" é da Suíça | A tela mostra o país que entendeu ("Suíça, +41 …") antes de gravar |
| Saída editada no aparelho | Mostra os dois textos | `editada_no_aparelho` na mensagem; o texto original fica | Nada |

O texto da cláusula é igual nos dois lados, letra por letra; há teste do hash.

### Categorias de envio ao cliente

Os mesmos ids nos dois lados. Todas nascem em `cartao`.

| Id | Nome | O que cobre |
| --- | --- | --- |
| `guia_emitida` | Guia emitida | Aviso de que a guia do mês saiu, com tributo, valor e vencimento |
| `documento_faltando` | Documento faltando | Cobrança do que o cliente ainda não mandou |
| `prazo_chegando` | Prazo chegando | Lembrete antes do vencimento |
| `tarefa_concluida` | Serviço concluído (tarefa visível ao cliente) | Aviso de que uma tarefa visível terminou |
| `admissao_feita` | Admissão feita | Aviso de que a admissão foi registrada |
| `resposta_guia` | Guia ou documento já emitido | Reenvio do que o cliente já pode ver |
| `resposta_prazo` | Data de vencimento | "Quando vence?", com o dado dele |
| `resposta_documento` | Documento recebido | "Chegou o extrato que mandei?" |
| `resposta_andamento` | Andamento de um serviço | "Como está a minha alteração?" |
| `resposta_factual` | Pergunta frequente | Texto fixo do escritório, igual para todo cliente. Não serve para modelo de mensagem (`CATEGORIA_DA_BASE`) |

**De onde vem o dado, no automático** (decisão da coordenação). Vale para as nove categorias que falam de um cliente (todas menos a pergunta frequente), nos avisos e nas respostas, e também na porta por onde os procedimentos falam com ele. Só sai sem cartão o modelo em que toda variável é preenchida pelo sistema, a partir de um registro daquele cliente (`VARIAVEIS_DO_SISTEMA`, em `pacotes/integrantes/src/envio.ts`). **Estes são os nomes que um modelo pode usar:**

| Categorias | Registro | Variáveis |
| --- | --- | --- |
| `guia_emitida`, `resposta_guia`, `resposta_documento` | Documento | `{cliente}`, `{documento}`, `{competencia}`, `{recebido_em}` |
| `documento_faltando`, `prazo_chegando`, `tarefa_concluida`, `admissao_feita`, `resposta_prazo`, `resposta_andamento` | Tarefa | `{cliente}`, `{servico}`, `{competencia}`, `{vencimento}`, `{situacao}`, `{concluido_em}` |

- Qualquer outra variável é livre e pede cartão. Categoria com modelo assim não vai para o automático, e categoria no automático não aceita modelo assim (`MODELO_COM_VARIAVEL_LIVRE`).
- **Os exemplos da tela usam `{nome}`, `{valor}`, `{data}`, `{lista}` e `{empresa}`, que não são do sistema.** Com eles, nenhuma categoria vai ao automático. `{nome}` e `{empresa}` viram `{cliente}`; `{data}`, `{vencimento}`; `{valor}` e `{lista}` não têm equivalente. A troca na tela fica para o encaixe com a API.
- **`{servico}` nunca sai sozinho** (`TITULO_INTERNO`): é o título da tarefa, escrito para a equipe ("Garantir que o S-2200 foi transmitido até a véspera"), venha de onde vier. O modelo que o usa vai a cartão. O catálogo de obrigações e trilhas ainda não tem o nome público do serviço; quando tiver, `{servico}` passa a lê-lo pela ligação da tarefa com o catálogo.
- Texto fixo com número, data, dia, hora, véspera, feriado, mês, valor, atraso ou multa ("vence dia 20", "a guia já está vencida") também não serve ao automático (`MODELO_COM_NUMERO`): nenhum registro o confere. A data entra por `{vencimento}`.
- O registro é pedido mesmo quando o modelo não tem variável: "a sua guia já saiu" também afirma algo.
- **Anexo, no automático: só o próprio documento do registro, e só se o cliente já pode vê-lo.** Qualquer outro vai a cartão, e a saída confere de novo (`ANEXO_PEDE_PESSOA`).
- **Guia do Fiscal, no cartão:** tributo, competência e valor são lidos de novo ao aprovar e ao sair, também na guia sem código de receita. Se a guia mudou de cliente, foi arquivada, substituída ou escondida, ou se o valor ou a apuração mudou, não sai.
- **Guia do Fiscal:** sozinha, só a que está liberada ao cliente e em que o tributo saiu do código de receita e o valor é o da apuração (`dadosDaGuia`). Se foi o modelo de IA que escolheu o tributo ou a competência, vai a cartão.
- O registro precisa servir à categoria (documento do tipo `guia`, na versão que vale e que o cliente já pode ver; tarefa aberta com prazo; em `admissao_feita`, a DP-006, que transmite ao eSocial) e ser do cliente da conversa, e a pessoa precisa ser contato cadastrado dele. Na saída, tudo é lido de novo: se mudou, não sai.
- Registro escrito por integrante vai com cartão: criado, alterado ou concluído por ele, ou com a competência escolhida pelo modelo de IA. Também vai a tarefa que não nasceu de obrigação, trilha ou core.
- **Falta o valor da guia nos modelos.** `documento` não tem coluna de valor, então nenhum modelo com valor sai sozinho. Quando a BE-E2 gravar esse campo, ele entra na lista.

**Fronteira, em código** (`pedeDadoDoCliente`, na B3): mensagem que pede data, valor ou situação de um cliente nunca recebe a pergunta frequente, nem com cartão, mesmo abreviada ou com erro de digitação. O modelo nem é chamado, e uma pessoa responde. **Sozinha, só sai a resposta a quem escreveu a pergunta da base ou uma redação dela que o escritório aprovou** (`perguntaDeProcesso`). A comparação é com o texto, em minúsculas, sem acento, pontuação e cortesia. Qualquer outra redação vai a cartão. Texto com mais de 4.000 letras vai sempre a uma pessoa. **E o texto da base não pode ter número (em algarismo ou por extenso), dia, mês, semana, feriado, hora, porcentagem ou moeda, contar o que já aconteceu nem afirmar a situação de alguém** ("sua empresa está…", `respostaPedePessoa`). Qualquer outra vira cartão, mesmo com a categoria em automático. A pergunta `prazo_guias` saiu dos exemplos, e uma igual na base do escritório é ignorada.

**A base é do escritório, pergunta a pergunta** (decisão da coordenação, igual à tela):

- Toda pergunta nasce em rascunho. Só quem gere o setor ou o Administrador aprova, e fica registrado quem e quando. Mudar o texto volta a rascunho.
- **Sem pergunta aprovada que trate do assunto, nada é proposto, nem no cartão:** uma pessoa responde, e o modelo nem é chamado. Os exemplos da Heild são só ponto de partida e nunca vão ao cliente como estão.
- Pergunta que pede dado do cliente não se aprova (`PEDE_DADO_DO_CLIENTE`). Se o texto mudou enquanto a pessoa lia, a aprovação é recusada (`TEXTO_MUDOU`).
- **Outras redações da pergunta** (decisão da coordenação): o automático nasce pequeno e cresce pelo uso. Ao aprovar o cartão, a pessoa pode guardar a frase do cliente como redação da pergunta, e a próxima igual sai sozinha. De quem gere o setor, já nasce aprovada; dos outros, espera a aprovação. Redação que pede dado do cliente não entra (`PEDE_DADO_DO_CLIENTE`), nem a que já é de outra pergunta (`PERGUNTA_REPETIDA`). Mudar a pergunta devolve as redações dela a rascunho; mudar só a resposta, não. Guardar ou tirar uma redação não muda a versão da pergunta nem o cartão que espera.
- Cartão à espera cuja resposta voltou a rascunho, mudou ou saiu da base não se aprova (`CARTAO_DESATUALIZADO`). Dá para recusar.
- O automático só liga com ao menos uma aprovada (`SEM_BASE_PROPRIA`) e volta ao cartão quando a última sai.
- Guardada na memória do setor (`gestao_atendimento`, chave `faq`), que a proposta genérica `memoria.propor` não escreve mais: ela gravaria a aprovação junto. Base gravada antes disto conta como rascunho.

As quatro primeiras `resposta_*` ainda não têm procedimento que as use: valem para modelo de mensagem com a categoria.

A regra é larga de propósito: "o boleto dos honorários venceu, gera outro?" também vai a uma pessoa. O horário de atendimento também saiu dos exemplos, porque é configuração do escritório: quem quiser essa resposta a escreve na própria base. Limite: o texto da base própria vale como está, sem ser comparado com o horário configurado. A tela poderia avisar quando a resposta fala em horário e o configurado é outro. No gabarito, onze casos passaram a esperar uma pessoa. A medição com modelo de verdade (55 de 60) é de antes disso e precisa ser refeita.

## Revisão independente: achado → o que foi feito

Testes em `pacotes/crm/testes/revisao.test.ts`, salvo onde a linha diz outro lugar.

| Achado | O que foi feito |
| --- | --- |
| 1. Porta genérica envia e reescreve | O banco só aceita mensagem marcada pelo CRM em conversa com canal, seja saída, entrada ou "já enviada". Corpo, direção, autor, data e conversa não mudam por fora; a versão antiga vai para `mensagem_versao`. `/v1/operacoes` recusa `conversas.*`, `mensagens.*` e linhas delas quando há canal (`servidor/test/crm.test.ts`). O anexo é conferido de novo ao enviar. |
| 2. Sincronização entrega `mensagem` inteira | A BE-SYNC fecha isso: fora da demonstração a mensagem não sincroniza, e na demonstração segue o setor e a carteira da conversa. Já está neste branch, com o teste ("Junção com a fundação"). Deste lado: o endereço interno da mídia não é mais gravado na mensagem. |
| 3. B3 grava direto | Triagem e procedimentos falam por uma porta que o CRM assume: texto, link, opt-out, aquecimento, restrição, teto e cliente certo. Recusada, nada sai e a equipe é avisada. Sem natureza declarada, vale `iniciada`. |
| 4. Teto diário em laço | Espera a abertura do dia seguinte. Nenhum adiamento volta antes de 30 segundos. Teste com o relógio numa terça às 10h. |
| 5. Número de outro escritório | O canal desliga, a sessão é apagada no gateway (com nova tentativa se falhar) e o que chega por ela é ignorado. Sem número legível, o canal e as mensagens esperam a prova. |
| 6. `email_local` em produção | Só em desenvolvimento declarado por escrito, e nunca com `NODE_ENV=production`. `canal.criar` recusa conector não disponível. |
| 7. Cartão troca o alvo | Só `texto` e `variaveis` mudam. Na aprovação, categoria desligada recusa. |
| 8. Clientes-piloto | Lista na B3 (`pacotes/integrantes/testes/envio.test.ts`). |
| 9. Remetente de e-mail forjado | Lê o `Authentication-Results` do próprio provedor. Sem `dmarc=pass` do domínio do remetente: sem cliente, sem documento do cliente, tarefa com aviso, não serve de prova de autorização, e só uma pessoa liga ao cliente (`email.test.ts`). |
| 9. E-mail forjado em fio já ligado ao cliente | A conversa continua ligada, sem mudar de setor, responsável, tarefa ou situação, com `remetente_a_confirmar`. Enquanto a última recebida estiver sem prova, nenhum integrante escreve ao cliente: nem automático, nem com cartão, nem por procedimento; quem atende é avisado. O anexo fica sem cliente até uma pessoa confirmar aquela mensagem; ligar a conversa não basta, e o banco recusa o documento no cliente, venha da ferramenta que vier (`email.test.ts`). |
| 10. Oficial com número diferente | Recusa ligar e diz de qual número é (`entrada.test.ts`). |
| 10. Fora do horário a cada 12 h | Uma por período fechado e por contato, até a próxima abertura (`entrada.test.ts`). |
| 10. `conversa.criar` em canal de outro setor | Recusado, salvo o número principal. |
| 10. `editada` reescreve a saída | O original fica; a edição vira registro e evento. |
| 10. Integrante transfere e avisa | O integrante transfere calado e mantém o número. |
| 10. Fala da triagem sem conferir link | Passa pela mesma conferência de texto. |
| 10. Tipo de mídia sem lista | Lista de formatos aceitos; página, SVG e programa ficam de fora. |
| 10. `Depois` desiste em 5 | 12 tentativas, uns doze minutos. |
| 10. Imagem por tag | As duas imagens do compose fixadas por digest. |
| P1. HMAC no webhook da sessão | **Não provado em gateway de verdade.** Tratado como confirmado pelo esquema da API: o webhook passou a ser global. O passo 2.3 do roteiro confere. |
| P2. `id` próprio no `sendText` | Não se confirma: a versão fixada declara o campo `id` ("Pre-generated message id") e o motor o repassa. Arquivo não tem esse campo; por isso, em dúvida, ele nunca é reenviado. |
| P4. Triagem dupla | A retomada usa a mesma entrada da mensagem nova e só fala se a última fala é do cliente; no envio, a conversa é travada. |
| P5. Item malformado derruba o lote | Entra bruto e falha no processamento, com alerta (WAHA e Meta). |
| P6. `@lid` e `@c.us` | Viram uma pessoa, um lead e uma conversa quando o telefone aparece; o opt-out e o bloqueio vão junto. |
| P7. Worker antigo | `registrarFilasDoCrm` exposta. |
| Testes instáveis | Um banco por rodada, com nome sorteado, em CRM, B3, B2 e API. |

## Segunda revisão independente: achado → o que foi feito

Testes em `pacotes/crm/testes/segunda-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção, uma de cada vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| A1. Remetente do Gmail forjável | O `From` é lido pela gramática da RFC 5322: aspas e comentários não valem como endereço. Dois endereços, dois `From` ou dois resultados de DMARC são "sem prova". Texto entre aspas no resultado do provedor não conta. |
| A2. Mensagem agendada fura o descadastro | Toda agendada é iniciativa do escritório. Na hora de sair, tudo é decidido de novo: natureza, descadastro, categoria, piloto, restrição, teto, janela e horário. |
| A3. Mensagem adiada trava a conversa | Só segura a vez quem já podia sair, quem está saindo e quem falhou há pouco e volta em até 5 minutos e meio (para a ordem não se perder). |
| A4. Reenvio a cada 5 s na restrição | WAHA 463 e Meta 368 e 131031 esperam o prazo da restrição, também para contato antigo. Conta como tentativa; no limite (5), falha com aviso. |
| A5. Cartão forjado pela sincronização | Fechado pela BE-SYNC. O teste cruzado está em `servidor/test/crm.test.ts`. |
| M1. 5xx no envio repetia a mensagem | No passo final, 5xx é dúvida: não repete, confere e, sem resposta em 15 minutos, avisa. Falha antes dele (subir o arquivo, criar o rascunho, renovar o acesso) tenta de novo. |
| M2. Número sem prova parava a entrada de todos | A função do banco devolve só a primeira mensagem de cada conversa. Mensagem de número sem prova sai da fila até ele provar, e a equipe é avisada depois de 5 minutos, uma vez. |
| M3. Outra pessoa no fio do cliente | A mensagem é marcada (`nao_e_contato`), o anexo fica sem cliente, não serve de prova de autorização e nenhum integrante responde até alguém confirmar. |
| M4. Triagem atropela quem assumiu | Cada mensagem ou repasse relê a conversa com trava. Se alguém assumiu ou encaminhou, a triagem se cala e nada muda (`triagem.test.ts`, com a pessoa assumindo durante a chamada do modelo). |
| M5. E-mail forjado muda a conversa | Vira tarefa para conferir, sem tocar na conversa que já existia (`email.test.ts`). |
| M6. Anexo mudava depois da aprovação | O hash do arquivo fica na mensagem e é conferido no cadastro e nos bytes ao enviar (`ANEXO_MUDOU`). O banco congela anexos, quem fala, aprovação, categoria, modo e modelo; canal, id externo, transcrição e remetente só mudam pelo CRM. |
| B1. Dúvida voltava à fila sem limite | Conta como tentativa, com espera crescente, e falha com aviso no limite. |
| B2. Envio confirmado pelo eco fora do teto | Teto e ritmo contam na primeira notícia de que saiu, venha de onde vier. |
| B3. Uma dúvida com defeito parava as outras | Cada uma falha sozinha. |
| B4. Descadastro ficava no cadastro | Vale para o número, ou endereço, no escritório inteiro, com ou sem o nono dígito. Autorizar de novo limpa todos. |
| "SAIR" por e-mail | A primeira linha igual a um pedido de saída descadastra o endereço dos avisos por e-mail. Só de remetente com prova. O e-mail continua na caixa. |
| Gmail fora do formato | Entra bruto e falha com aviso; a caixa segue. |
| Número oficial antes da prova | Nada entra por ele até a Meta confirmar de quem é. |
| Limite do webhook | 4 MB. A Meta manda até 3 MB por aviso e repete por até 7 dias o que não for aceito ([documentação](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview), lida em 23/12/2026) (`servidor/test/crm.test.ts`). |

## Terceira leitura independente: achado → o que foi feito

Testes em `pacotes/crm/testes/terceira-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| 1. Forjado muda setor e tarefa depois de uma confirmação | Mensagem confirmada conta como provada. O e-mail sem prova também não mexe em conversa que já tem cliente ou responsável (`email.test.ts`). |
| 2. Automática adiada sai por cima de quem atendeu | As automáticas do CRM nunca são adiadas. Se uma pessoa assumiu, escreveu ou encerrou depois, são descartadas em silêncio (`PESSOA_ASSUMIU`). Se passou uma hora, ou se teriam de esperar, são descartadas e a equipe é avisada de que o cliente ficou sem resposta (`PERDEU_A_HORA`). |
| 3. E-mail sem prova reabre o canal descadastrado | Não conta mais como entrada do contato. Confirmado o remetente, passa a contar, e dá para responder. |
| 4. Trava da pergunta frequente deixa passar | Lista ampliada, com abreviações e erros de digitação. No automático, a trava olha também a resposta, e a pergunta tem de ser de como se faz (refeito na leitura do delta, abaixo) (`pacotes/integrantes/testes/envio.test.ts`). |
| 5. Anexo sem cliente sai para qualquer um | Recusado se chegou por outra conversa ou de remetente por confirmar, ao pedir e ao sair (`ANEXO_SEM_CLIENTE`). |
| 6. Microsoft 365 para Gmail fica sem prova | O resumo do ARC, em comentário, não conta como segundo resultado. Falta ver em caixa real (roteiro, 6). |
| 7. Hash ainda não calculado | `ANEXO_EM_CONFERENCIA` até o hash existir. Pronto para a BE-E2. |
| 8. "SAIR" sem prova ignorado em silêncio | A equipe é avisada para conferir e registrar o consentimento. |
| 9 e 10. Limite do fornecedor | A resposta que espera segura a vez da conversa; um aviso iniciado, só se volta em até 5 minutos e meio. A espera dobra até uma hora e, depois de 24 vezes, falha com aviso. |
| 11. Agendada na pausa do bloco | A que espera o ritmo das iniciadas não segura a resposta escrita depois. |
| 12. Forjado reabre a conversa | A resolvida continua resolvida: nasce outra, sem cliente, ligada a ela. A que aguarda o cliente continua aguardando. |
| 13. Anexo se soltava da mensagem | O gatilho recusa trocar ou apagar a `mensagem_id` (`email.test.ts`). |
| 14. Recusa do gatilho virava erro interno | Vira `REGRA_DE_NEGOCIO`, com o motivo escrito (`servidor/test/crm.test.ts`). |
| 15. Cliente ligado enquanto o arquivo desce | O cliente é lido na hora de gravar o documento, com a conversa travada. |
| 16. Aspas coladas ao endereço | O remetente fica sem prova. |
| 17. Número arquivado na fila de entrada | Fica de fora, e uma conversa com defeito não para as outras. |
| Marca de restauração | Só vale para apagar em cascata, e só para quem não é papel de sessão (`api_executor`, `authenticated`, `anon`). Reescrever mensagem, mudar anexo e criar mensagem de canal são recusados mesmo com ela. Quando a BE-SYNC criar `heild.em_restauracao()`, a minha função dá lugar à dela. |

**Achado meu, ao mexer na base:** no cartão da pergunta frequente, trocar a pergunta escolhida mandava ao cliente a resposta da escolha antiga. Agora vai a da escolhida (`pacotes/integrantes/testes/envio.test.ts`).

## Leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/quarta-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção e conferi que o teste dela cai, menos nas duas linhas marcadas.

| Achado | O que foi feito |
| --- | --- |
| A1. Mover a mensagem deixava o documento no cliente errado | Mensagem em dúvida gera documento sem cliente. `mensagem.mover` leva os documentos: vão ao cliente do destino se uma pessoa moveu e o cliente é certo; senão, ficam sem cliente. Vale também se a mensagem é levada enquanto o arquivo desce. |
| A2. Integrante ligava o contato a qualquer cliente | Só escolhe entre os clientes por quem a pessoa já fala. |
| A3. Ligar cadastrava contato sem prova | Com o remetente por confirmar, a conversa é ligada e o contato não é cadastrado. `conversa.tirar_contato` desfaz. O histórico de quem não é contato só sugere o cliente. |
| A4. A trava deixava sair data, valor e situação | Reescrita (ver a fronteira, acima). As catorze frases listadas viraram casos de teste, com mais variações minhas (`pacotes/integrantes/testes/envio.test.ts`). |
| A5. Modelo na categoria da pergunta frequente | Não se escreve modelo nela, e um que já exista sempre vira cartão. |
| M1. A da pergunta frequente não vencia | Toda `resposta_*` em automático é tratada como automática: sai na hora ou é descartada. |
| M2. Transferência escondia quem atendeu | Pela conversa transferida, das automáticas só sai o aviso de transferência. |
| M3. Aviso a quem mandou "SAIR" | Aviso do escritório nunca sai a quem se descadastrou, mesmo que a pessoa escreva depois. Resposta sai. |
| M4. Confirmar um "SAIR" reabria o canal | Descadastra, com a data do e-mail, e só o endereço que escreveu. |
| M5. Texto não conferido ao sair | A mensagem guarda para qual cliente foi escrita. Se a conversa mudou de cliente, ou ele voltou a ser dúvida, não sai (`CLIENTE_MUDOU`), e quem escreveu é avisado. |
| M6. Automática presa segurava a da pessoa | A automática que espera não segura a vez. |
| M7. Espera do limite sem teto | Teto de 24 horas (`limite_max_horas`). Se a próxima tentativa passa de uma hora, quem escreveu é avisado já, uma vez. |
| M8. Lembrete de menu que o cliente não viu | Menu descartado interrompe o fluxo; menu na fila adia o lembrete (`entrada.test.ts`). Os avisos de uma queda se juntam por número. |
| M9. Documento sem dono saía | Recusado, salvo com a marca de modelo do escritório (proposta 12). |
| Proposta 8 | A exceção de quem acabou de escrever vale só para respostas. |
| "SAIR" entre canais | Vale para o número ou endereço por onde veio, e a equipe é avisada para combinar por onde o cliente recebe as guias. |
| Baixo: iniciada com erro | Não segura a resposta enquanto espera o ritmo (`terceira-revisao.test.ts`). |
| Baixo: fio no Graph | A conversa do e-mail forjado não toma o fio da do cliente. O rascunho que nasce para outro endereço é apagado, e a mensagem falha. |
| Baixo: `dmarc=` em comentário | Só é aceito dentro do `arc=`. |
| Baixo: esperas e fluxos vencidos | A conversa arquivada fica de fora, e uma com defeito não para as outras. |
| Baixo: cartão da resposta | Mostra o cliente e o nome do arquivo. Anexo que não pode sair nem vira cartão. |
| Baixo: `assumida_em` | Usa `clock_timestamp()`. **Sem teste próprio:** a diferença é de milissegundos. |
| Avisos à gestão | Destinatários em ordem fixa, para juntar avisos. **Sem teste próprio.** |

**Testes que afirmavam menos do que o nome**, corrigidos: o do papel da API confere anexo e cliente; o do aviso em espera usa a recusa do fornecedor, não estado escrito por SQL; o da agendada inclui um erro anterior; a espera com prazo longo tem teste próprio; o do e-mail forjado no fio parado roda também no Graph.

**Diferença do que foi pedido:** o teto de 24 horas conta da primeira recusa do fornecedor, não da criação. Contado da criação, uma mensagem agendada com dois dias de antecedência falharia na primeira recusa.

**Fica por fazer:** o cartão de um e-mail novo e o do modelo mandado a contato sem conversa ainda não mostram o nome do arquivo.

**O que os gatilhos protegem.** Eles seguram engano de código e a porta genérica, não quem tem a credencial do banco: a marca `heild.mensagem_do_crm` é uma variável de transação, e qualquer SQL consegue ligá-la.

**Muda para quem usa:** se o cliente manda "SAIR" com uma resposta ainda na fila, ela também não sai, e quem escreveu é avisado.

## Segunda leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/quinta-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| N1. O cartão pendente não via a troca de cliente | O cartão guarda o cliente e se ele era certo, dentro do hash. Aprovar depois da troca é recusado (`CLIENTE_MUDOU`), na resposta, no modelo e no e-mail novo (este em `quarta-revisao.test.ts`). |
| N2. Tirar o contato ignorava a conversa resolvida | Vale para todas as conversas da pessoa com o cliente, também a de origem da transferência. A mensagem na fila não sai, e a conversa reaberta volta com o cliente por confirmar. |
| N3. Documento no cliente errado sem marca | De quem fala por mais de um cliente, o arquivo nasce sem cliente e em dúvida, seja qual for o número de conversas abertas, salvo se cita uma mensagem que não está em dúvida ou segue o fio do e-mail. Vale para o celular do escritório, e `mensagem.mover` corrige essa saída. |
| N4. Integrante escrevia o dado da resposta automática | O dado vem do registro (ver "De onde vem o dado", acima). |
| Conversa religada | Os documentos do cliente anterior, na conversa e nas de origem por transferência, ficam sem cliente e em dúvida, inclusive o arquivo que ainda descia. Somem dos dois clientes e de qualquer envio até uma pessoa confirmar, um a um. |
| N5. Mover pelo integrante | A mensagem fica sempre em dúvida. |
| N6. Lista vazia depois de transferir | Procura também nas conversas de origem. |
| N7. O prazo do limite corria com a mensagem parada por outro motivo | O prazo para enquanto ela está adiada ou o número está fora do ar (ver "Diferença", abaixo). |
| N8. Fila de uma conversa somava 24 horas por mensagem | As de trás contam o mesmo prazo da primeira, e quem as escreveu é avisado, uma vez cada. Se a primeira sai, o prazo das outras recomeça. |
| N9. A trava ainda deixava passar | As frases listadas viraram casos de teste (`pacotes/integrantes/testes/envio.test.ts`), e as respostas e perguntas úteis continuam saindo. |
| Baixo: anexo em dúvida | Não sai nem na conversa em que caiu. |
| Baixo: cliente posto à mão | `mensagem.mover` não troca. |
| Baixo: resposta automática agendada | Recusada ao pedir (`DATA_INVALIDA`). |
| Baixo: modelo sem categoria | Conta como aviso: não vai a quem mandou "SAIR". |
| Baixo: contato tirado | A ferramenta devolve os documentos que ele já mandou, para conferir. |
| Lead que vira cliente | Leva os documentos das conversas dele, menos os que estão em dúvida. |

**Diferença do que foi pedido (N7):** pediram zerar o prazo ao adiar ou ao cair o número. Em vez de zerar, ele para e continua depois. Zerando, um envio em lote recusado de dia e adiado toda noite nunca chegaria ao fim. O caso relatado (recusada na sexta às 17h59, adiada para segunda às 8h) fica resolvido.

**Quanto dura a espera de verdade:** sem um `Retry-After` longo do fornecedor, as 24 tentativas acabam em cerca de 19 horas. As 24 horas só são alcançadas quando ele pede esperas maiores.

## Terceira leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/sexta-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| 1. O anexo escolhido pelo integrante saía sem cartão | No automático, só o documento do registro e visível ao cliente, conferido ao pedir e de novo na saída. |
| 2. Religar não alcançava a fila da conversa de origem | As conversas de onde ela veio por transferência vão junto para o cliente novo, à mão ou pelo CNPJ. O que foi escrito para o anterior não sai (`CLIENTE_MUDOU`). |
| 3. A regra do dado não valia para os avisos | Vale para as nove categorias, também em `saidaDosIntegrantes`. A guia do Fiscal vai a cartão sem código de receita (`pacotes/integrantes/testes/envio.test.ts`). Modelo com número ou data no texto fixo é recusado ao salvar e ao ligar o automático. |
| 4. N7: a queda encurtava o prazo de quem estava adiado | O prazo nunca volta para antes de onde estava. O aviso de espera não se repete depois de uma queda (coluna `limite_avisado_em`). |
| 5. O mesmo telefone em dois cadastros | Os clientes são contados pela `identidade_chave`. |
| 6. Citar mensagem de antes da religação | A citação só vale se a mensagem era do cliente atual da conversa. Senão, o arquivo fica em dúvida. |
| 7. O que os procedimentos escrevem | Contam a competência escolhida pelo modelo de IA, a tarefa concluída pelo integrante e as transições de tarefa. As transições e o título são testados pela API, com o evento gravado por ela (`servidor/test/crm.test.ts`). |
| 8. O título interno ia ao cliente | Só tarefa de obrigação, trilha ou core, com o título original. Depois, nenhum título: ver a leitura seguinte. |
| 9. O cartão do modelo não congelava o texto | A redação e o texto final ficam no cartão, dentro do hash. |
| 10. O segundo anexo falhava no WhatsApp | O automático só tem um anexo. No cartão aprovado saem todos. Cada um guarda o registro, para que nenhum saia se o dado mudar. |
| 11. O integrante religava uma conversa certa | Ele só liga conversa sem cliente ou com o cliente por confirmar. |
| Baixo: guia substituída, tipo do registro | Só a versão que vale; `guia_emitida` pede uma guia, e `admissao_feita`, a DP-006. |
| Baixo: contato do cliente anterior | `conversa.ligar_cliente` devolve `segue_contato_do_anterior`. |
| Baixo: arquivo descendo na conversa de origem | Religar espera o arquivo terminar e o inclui nos que ficam sem dono. |
| Baixo: áudio | Não conta em `documentos_a_confirmar`. |
| Baixo: aprovada e agendada | O registro é lido de novo na saída. |
| Baixo: trava com texto longo | Mais de 4.000 letras vai a uma pessoa, sem análise. |

**Muda para quem usa:** a conversa transferida não aceita mais ser ligada a um cliente. Liga-se a que continua dela, e a de origem acompanha.

## Quarta leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/setima-revisao.test.ts`, com o motor, o cartão e a fila de verdade, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| 1. A guia aprovada saía com o valor de quando o cartão nasceu | O registro acompanha a mensagem também com cartão, e a saída o relê. Ao aprovar, relê cliente, arquivamento, versão, visibilidade, valor e apuração, com ou sem código de receita. Seis mudanças testadas, com o cartão esperando e com a mensagem na fila. O teste que fixava o contrário foi invertido (`sexta-revisao.test.ts`). |
| O cliente recebia o texto original, não o corrigido | A mensagem é montada com o que a pessoa aprovou: o tributo e a competência na guia, o texto na pergunta frequente. Trocar só a pergunta continua mandando a resposta da escolhida. Texto em branco não se aprova. |
| 2. O título interno saía sozinho | `{servico}` vai sempre a cartão (`TITULO_INTERNO`), qualquer que seja a origem declarada. |
| 5. O cartão não congelava o modelo da Meta | `nome_externo` e idioma ficam no cartão, dentro do hash. O modelo da Meta tem uma redação só, a aprovada lá, e ela passa pela trava de número e data. |
| 3. A fila das outras conversas ao religar | `conversa.ligar_cliente` devolve `fila_do_anterior`. Nada é cancelado sozinho. |
| 4. Tirar o contato do cliente anterior | `conversa.tirar_contato` aceita `cliente_id`. |
| 6. Trava do texto fixo | Pega hora, véspera, feriado, atraso, multa e dívida. "Pendente" continua permitido, porque é como se pede documento. |
| 7. Dois assuntos sem "e" | "&", "bem como", "além de" e a lista só com vírgula vão a uma pessoa. |
| 8. No automático, o Fiscal quase nunca fala | Declarado em "O que falta": falha para o lado seguro. |
| Religar e a conta do cliente novo | Vale a leitura do `backend`: por `/v1/sincronizar`, ela recebe as conversas sem resumo, assunto, rascunho nem aviso da equipe (`servidor/test/crm.test.ts`). |

**Edição do cartão:** a regra dos campos que quem aprova pode mudar (`editaveis`) entrou na junção com o #58, abaixo.

## Quinta leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/oitava-revisao.test.ts`, com o motor, o cartão e a fila de verdade, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| B1. Pedido composto com cortesia no meio recebia resposta automática | A trava junta os espaços depois de tirar o "por favor" ou o "desde já". As duas frases do achado estão em `setima-revisao.test.ts`. |
| B2. Cliente arquivado ainda recebia | A leitura da guia e a do registro recusam o cliente arquivado, ao pedir, ao aprovar e na saída (`CLIENTE_ARQUIVADO`). |
| B3. O nome interno do modelo ia no assunto do e-mail | `modelo_mensagem` ganhou `assunto`: uma linha, sem variável, com a mesma trava do texto, e congelado no cartão. Sem ele, vai um assunto fixo da categoria. |
| B4. Retificadora solta não invalidava a guia antiga | A guia não sai se houver outra mais nova do mesmo cliente, tributo e competência, com ou sem código de receita. Vale também quando as duas têm o mesmo valor: a mensagem à equipe diz qual é a repetida e que basta arquivá-la. |
| B5. Falha depois de aprovar deixava a equipe sem caminho | Quem aprovou recebe um aviso que diz o que mudou, nos dois casos: a guia muda antes do efeito (aviso do motor, para todo procedimento) ou com a mensagem na fila. Neste, o responsável da conversa também recebe. O documento volta a poder ser conferido. |
| B6. Texto invisível ou com chave passava | O texto do cartão precisa de ao menos uma letra ou número e não aceita campo entre chaves. A base de perguntas segue a mesma regra. |
| B7. `fila_do_anterior` mostrava conversa que a pessoa não lê | Só vem o que ela lê. O resto vira número, em `fila_do_anterior_oculta`. |
| B8. O teste do worker não via um consumidor sumir | `worker.test.ts` envia um trabalho a cada fila e confere que alguém o pegou; e confere que os laços leram a entrada, a saída e os relógios. |
| Erro do banco na releitura segurava a conversa sem aviso | Tenta de novo com espera crescente. Na quinta vez a mensagem falha, quem escreveu e a gestão são avisados, e a seguinte da conversa sai. |

**Quando não se sabe se a mensagem saiu**, a guia segue como enviada: conferir de novo poderia mandá-la duas vezes. O aviso manda olhar o aparelho antes.

## Sexta leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/nona-revisao.test.ts`, com o motor, o cartão e a fila de verdade, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| 1. Cliente arquivado continuava recebendo | Só sai o que uma pessoa escreveu à mão depois do arquivamento. O resto é recusado com `CLIENTE_ARQUIVADO` na saída (`separar`), ao pedir, ao aprovar e ao editar o cartão. Vale para a pergunta frequente, o texto do integrante, a agendada, o menu, o "Ainda está aí?", a triagem, o aviso de fora do horário, o aviso de mudança de setor, a mensagem de pessoa que estava na fila, o modelo e a resposta no chat do app. Quem escreveu ou aprovou é avisado do que não saiu. |
| 1. O que chega de um cliente arquivado | Entra na conversa e avisa a equipe ("Mensagem de cliente arquivado"), sem fluxo, sem triagem e sem resposta. O fluxo que estava no meio é encerrado. `cliente_arquivado` vem em `conversa.obter` e em `conversa.listar`. |
| 2. Mensagem invisível saía | `conferirTexto` recusa o texto sem nada que se veja (`TEXTO_VAZIO`) e o campo entre chaves por preencher (`TEXTO_COM_LACUNA`). Toda saída passa por ela: pessoa, integrante, cartão editado, modelo e e-mail. A mesma regra vale no valor da variável, em cada redação do modelo, no assunto, no texto do chatbot e no de fora do horário. Dez casos de caractere, por caminho. |
| 3. Pedido composto ainda saía sozinho | A regra foi invertida: tirada a cortesia, a frase inteira tem de ser a pergunta da base. Palavra desconhecida, sinal, emoji, verbo de pedido ou outra oração, antes ou depois, vai a cartão. As sete frases do achado, mais as que inventei contra a própria regra, estão em `pacotes/integrantes/testes/envio.test.ts`. |
| 4. Aviso de falha ia a quem já saiu | O aviso vai a quem está ativo. Sem ninguém, vai a quem gere o setor; na execução que parou depois de aprovada, também aos administradores. |
| 5. O assunto do cartão podia não ser o que sai | O cartão congela o assunto que vai: o da conversa de e-mail aberta (com "Re:" se o cliente já escreveu nela) ou, sem conversa, o do modelo. Se ele muda enquanto o cartão espera, aprovar é recusado (`ASSUNTO_MUDOU`). |
| Pessoa enviava modelo sem ver o valor de `{servico}` | `validar_apenas` em `mensagem.enviar_modelo` devolve `texto` e `assunto` já resolvidos, sem enviar nada. No cartão, o texto já vinha pronto. |

O item 3 mudou na leitura seguinte: a trava deixou de ser gramática.

## Sétima leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/decima-revisao.test.ts`, com o motor, o cartão e a fila de verdade, salvo onde a linha diz outro lugar. O pedido foi corrigir a classe de cada achado, não o caso. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

| Achado | O que foi feito |
| --- | --- |
| 1. O integrante escrevia o assunto, e ele saía sem cartão | O que chega ao cliente é texto aprovado ou aparece, congelado, no cartão: a tabela abaixo diz de onde vem cada campo, e um teste cai se aparecer campo novo. `conversa.criar` de integrante recusa assunto (`ASSUNTO_DE_INTEGRANTE`). A conversa que ele abriu leva uma marca, que segue na transferência, e o assunto dela nunca dispensa cartão, ao pedir nem ao sair. |
| 1. O cartão da resposta não mostrava o assunto | `conversa.responder`, `mensagem.enviar_modelo` e `email.enviar` mostram e congelam assunto e anexos, com o nome de cada arquivo; o de responder mostra também a mensagem citada. Se mudam antes de aprovar, o cartão não vale. Se mudam depois, sai o que foi aprovado. |
| 1. Outros textos de integrante que chegavam pelo cadastro | O nome do contato que ele cadastra não entra em mensagem automática. O nome do cliente ou do arquivo que ele escreveu leva a guia automática a cartão. O nome do contato saiu do pedido ao provedor de e-mail. |
| 2. Assunto invisível ou com chave | A regra do corpo vale no assunto, ao escrever e ao sair. Qualquer chave é lacuna: sem fechar, de largura inteira, com quebra de linha. O texto é conferido depois de preenchido, dentro de `falar`. O de fora do horário e o do chatbot feitos só de variáveis não se salvam; os já gravados dão lugar ao texto fixo. |
| 3. Contato que só responde por arquivados | Sem cliente na conversa, vale quem escreve: se todos os clientes por quem ele responde estão arquivados, a regra é a do arquivado. Uma conta só (`arquivadoDesde`), usada ao pedir, na entrada e na saída. |
| 4. A resposta pronta saía para outra pergunta | A trava compara com texto aprovado: a pergunta da base ou uma redação dela que o escritório aprovou. As seis frases do achado estão no teste. |
| 5. E-mail de cliente arquivado era triado e podia sumir | Não entra na fila da triagem; se já estava nela, não é triado. No e-mail e no WhatsApp, o aviso vai ao dono da conversa, se ainda trabalha no escritório, ou a quem gere o setor. |
| 6. Fundir cliente deixava o contato preso ao arquivado | Fundir leva os contatos e as conversas para o cliente que fica. É um gatilho em `cliente`: vale para a ferramenta, a tela e a sincronização. |
| 7. Arquivar não cancelava o agendado | O mesmo gatilho cancela na hora o que está na fila ou agendado. O worker avisa quem escreveu ou aprovou na volta seguinte dele. Desarquivar não solta mensagem velha. Na fusão, também (`CLIENTE_FUNDIDO`). |
| 8. Pergunta seguida de outro pedido | Se o cliente escreveu depois da mensagem que motivou a resposta automática, ela não sai e vira cartão. No chat do app, que não tem fila, ela não é escrita e a equipe é avisada. |
| 9. Mensagem de conversa inexistente | O banco recusa, também a nota interna. |
| Achado nas rodadas: e-mail que esperava um minuto | Quando duas leituras da mesma caixa se cruzavam, a que perdia desistia, e o e-mail só entrava na visita seguinte. Agora ela lê de novo. |

**De onde vem cada campo que vai ao provedor:**

| Campo | Origem |
| --- | --- |
| Texto, legenda, nome do modelo, idioma e variáveis | Modelo aprovado, base aprovada, registro do cliente ou pessoa. De integrante, só com cartão |
| Assunto | Modelo, categoria, o próprio cliente ou pessoa. De integrante, só com cartão |
| Anexo e nome do arquivo | Documento do cliente, com o nome congelado ao escrever. Escolhido por integrante, só com cartão, salvo o próprio documento do registro |
| Citação, fio e identificadores | O que o provedor mandou e o que o sistema gera |
| Remetente | O endereço da caixa, sem nome. Quem fala vai no texto: nome da pessoa ou do integrante, do cadastro |
| Responder para, botões e nome do contato | Não existem em nenhum pedido |

**Exceção declarada:** as perguntas da triagem conversando são escritas pelo integrante e saem sem cartão, por decisão do dono.

**Limites do item 8:**

- Quando um integrante envia um modelo por fora de um procedimento, não se sabe qual mensagem o motivou: conta a que chegar depois de ele escrever.
- O relógio do provedor marca só os segundos. Duas mensagens do cliente no mesmo segundo levam a resposta a cartão.

### Depois da leitura, a pedido da coordenação

| Assunto | Como ficou |
| --- | --- |
| Integrante e o cliente da conversa | Só liga a conversa sem cliente de um contato que fala por um cliente só. Se o contato fala por mais de um, ou se a conversa já tem um palpite, ele grava a sugestão e uma pessoa liga. Conversa ligada com certeza, ele não troca. |
| Documentos que chegaram por ela | Integrante nenhum diz de quem são: ficam sem dono até uma pessoa confirmar (`conversa.confirmar_documento`). |
| Assunto do cliente que não passa na regra | O cartão mostra o padrão, que é o que sai. |
| Sequências da migração | O acesso de `anon` e `authenticated` sai na própria migração. |

## Oitava leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/decima-primeira-revisao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada correção, uma por vez, e conferi que o teste dela cai.

**A regra dos itens 1 e 2:** o dado de contato que um integrante escreve não é confirmado até uma pessoa confirmar. Quem escreveu sai do registro de eventos, não de marca no cadastro (`pacotes/integrantes/src/contato.ts`). O assistente externo de alguém conta como integrante, e não confirma nada.

| Achado | O que foi feito |
| --- | --- |
| 1. O integrante cadastrava um telefone, e a guia ia sozinha para lá | Para endereço que um integrante criou ou mudou, nada dele sai sem cartão, ao pedir e na hora de sair. O cartão diz que o endereço é novo e quem o cadastrou. Aprovar vale para aquela mensagem; quem libera o endereço é uma pessoa, em `identidade.confirmar`, repetindo o endereço que leu. O caminho inteiro pela API está em `servidor/test/crm.test.ts`. |
| 2. O nome que ele escrevia saía na mensagem automática | O nome fica de fora, em toda saudação, até uma pessoa confirmar (`identidade.confirmar` com `nome`) ou escrever o nome à mão. A marca `nome_de_integrante` deixou de existir. Um teste declara todas as colunas do contato e cai se nascer coluna nova; outro escreve "GOLPE" em todas as de texto e prova que nada chega ao provedor. |
| 3. O cartão não dizia a quem vai | O resumo traz nome, canal e endereço, no cartão do CRM e no dos procedimentos. Se o contato ou o endereço muda antes de aprovar, o cartão não vale (`DESTINO_MUDOU`). Se o endereço muda depois, a mensagem não sai. O destinatário está nos argumentos, que o selo cobre. |
| 4. O worker não conferia o selo antes de enviar | Mensagem nascida de cartão só sai depois de o worker conferir a decisão assinada e comparar com ela o texto, quem assina, o assunto, os anexos, o modelo e o destinatário (`pacotes/crm/src/aprovado.ts`). Sem chave, sem cartão ou sem selo, não sai (`CARTAO_SEM_SELO`); diferente do aprovado, também não (`FORA_DO_APROVADO`). |
| 4. O worker tinha o segredo dos cartões | Agora ele recebe só o `HEILD_SEGREDO_CARTAO_SISTEMA`. O cartão que ele pede sai com o sistema como quem pede, começa com "Pedido pelo sistema, em nome de …", e o resumo também é assinado. O integrante citado não é prova: ao pedir e ao executar, confere-se que ele existe, está ativo e é do setor da conversa. O resumo também não é prova: ao aprovar, o CRM refaz o que a ação diria agora e recusa se for outro (`CARTAO_ALTERADO`). O contato que uma pessoa confirmou nesse meio só perde o aviso de endereço novo. Todo cartão do CRM, do sistema ou de um integrante, traz no resumo o texto inteiro da mensagem. A tela também não corta: mostra tudo, e o botão de aprovar vem depois. Quem aprova precisa poder fazer aquilo naquela conversa, mesmo que a lista do cartão o nomeie. |
| 5. A trava da resposta pronta lia o documento | Lê a mensagem do cliente. Sem o texto dela, uma pessoa decide. |
| 6. Pergunta editada, ou outra mensagem sem resposta | Editada ou apagada antes do envio, a resposta vira cartão. Também vira se há outra mensagem do cliente sem resposta desde a última fala da equipe, mesmo de antes da pergunta. |
| 7. Desarquivar soltava a que estava a caminho | O gatilho marca também as que estão `enviando` e `em_duvida`. Se ficar provado que não saíram, elas não saem mais. |
| 8. O teste dos campos não via o arquivo que sobe à Meta | O teste confere tudo o que se escreve no fornecedor, em qualquer formato. Corpo que ele não sabe abrir o derruba. |
| 9. Automática recusada em vez de virar cartão | A conversa que nasce de um `email.enviar` aprovado não leva a marca de assunto de integrante. A fala automática barrada pelo assunto vira cartão. |
| 10. O log mascarava só a forma exata do endereço | A consulta de qualquer caminho sai mascarada. A chave do conector, no caminho, também: com outra caixa, barra dobrada ou escapada. |
| 11. Direção e invisível no assunto | Recusados. Emoji composto continua valendo. |
| 12. O cartão da fusão não dizia quem | "Fundir o lead X em Y". |
| 13. A fusão devolvia o contato que alguém tinha tirado | A retirada feita por uma pessoa vale. |

**Dois achados meus no caminho:**

- Se o contato passasse a escrever de outro número, a mensagem já escrita iria para o novo. Ela vai para o endereço que tinha quando foi escrita.
- Documento do tipo mensagem preso a uma fala do escritório respondia sozinho pelo texto do documento. Vai a cartão.

**Limite:** na demonstração, a porta genérica aberta aceita gravar o contato com um evento escrito pela tela, e aí o registro não diz que ele mudou. Fora da demonstração a porta é fechada, e a escrita passa pela ferramenta, que sempre registra.

**Cartões e mensagens de antes:** o cartão pendente que não diz a quem vai, e a mensagem que já estava na fila, não saem depois desta versão. Quem aprovou ou escreveu é avisado. Nada disto roda em produção ainda.

## Nona leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/decima-primeira-revisao.test.ts`; os da tela, em `app/scripts/api-tela-ligada.cjs`. Retirei cada correção, uma por vez, e o teste dela caiu. Duas conferências do modelo (redação que não é dele e modelo da Meta trocado) são feitas também ao executar, e só cairiam com as duas camadas retiradas.

| Achado | O que foi feito |
| --- | --- |
| 1. O cartão cortava o texto, e a tela não o mostrava | O resumo leva o texto inteiro na resposta, no modelo e no e-mail novo, peça quem pedir. A tela reconhece o cartão do CRM e mostra, antes do botão, para quem vai, os avisos de endereço e nome não confirmados, o assunto, a mensagem inteira e os anexos. Tudo sai de `argumentos`, que é assinado. O roteiro usa um texto de 600 caracteres, confere que o final está à vista acima do botão e que o que se escreve em `extras.argumentos_exibidos` não aparece. **Antes, na tela ligada à API, este cartão mostrava "Crm: conversa.responder" e a decisão nem chegava ao servidor.** |
| 2. Cartão legítimo do sistema recusado no dia seguinte | Ao aprovar, vale a redação guardada no cartão, depois de conferir que ela é do modelo. |
| 3. A conferência comparava só o resumo | Ao aprovar cartão do sistema, a API refaz da entrada tudo o que ele guarda (cliente, dados, texto, redação, assunto, anexos com hash, destinatário, modelo e quem fala) e exige igualdade (`conferirPedido`, em `pacotes/crm/src/destino.ts`). O que muda sozinho em três dias é recusado dizendo o que mudou; o que nada explica dá `CARTAO_ALTERADO`, com registro de segurança. O anexo aparece com nome, tipo, competência e tamanho, e isso e o hash ficam no selo. |
| 4. O que sai sem cartão para endereço não confirmado | Só o texto fixo do escritório: fora do horário, menu e mudança de setor (`TIPOS_FIXOS`). A fala que pode levar o nome do contato nasce marcada (`com_cadastro`) e não sai para esse endereço. A resposta que a IA da triagem escreve vira cartão; o aviso de repasse dela não sai nem vira cartão, e a conversa muda de setor do mesmo jeito. A fala do sistema com o nome, se o endereço mudou enquanto ela esperava na fila, não sai, e quem atende é avisado. Um teste manda cada fala a dois contatos de cadastros diferentes e exige textos iguais; outro percorre todos os tipos automáticos. |
| 5. O teste dos campos não caía com uso novo | Cada campo é testado sozinho, num contato só dele, com o nome confirmado. As colunas saem do banco (pessoa, identidade, vínculo, contato do canal, lead e cliente), e as chaves de `extras`, do que o código do CRM e dos integrantes lê. Cai com `extras.apelido`, com uma chave inventada na hora e com `lead.empresa_nome`. |
| Mensagem atrasada encerrava a espera | Mensagem fora de ordem não encerra a espera: só a mais nova que a nossa última fala encerra. Conversa encerrada reabre também com a atrasada, para mensagem não lida não ficar escondida. Aceito pela coordenação. |
| Guia aprovada contava como resposta da equipe | Conta o que alguém escreveu ou aprovou como resposta na conversa. Aviso, lote e mensagem agendada, não. |
| O cartão não avisava do nome escrito por integrante | "NOME escrito por … e ainda não confirmado", como já fazia com o endereço. Escrito depois do pedido, o cartão não vale. |
| Integrante renomeado dava `FORA_DO_APROVADO` | O nome fica no cartão, e a mensagem sai com ele. No cartão do sistema, a mudança de nome antes de aprovar é recusada (`INTEGRANTE_MUDOU`): ali o nome foi escrito pelo worker. |

**Limite do anexo:** dois arquivos do mesmo cliente com o mesmo nome, tipo, competência e tamanho aparecem iguais no cartão. O hash garante que sai o que foi pedido, mas a pessoa não vê a diferença. No PR seguinte, havendo outro documento do mesmo cliente igual nos quatro, o cartão mostra também a data e a hora do registro.

**Condição antes de ligar um provedor de verdade (PR seguinte, com a BE-E4A, no desenho da cobrança pelo cofre):** com o papel do worker, uma mensagem plantada com `autor_tipo = 'usuario'`, ou de integrante com `tipo: 'fluxo'`, sai sem cartão. O selo só protege a mensagem que declara cartão, e a marca `heild.mensagem_do_crm` qualquer sessão liga. A saída pelo cofre passa a exigir prova de origem assinada pela API: a mensagem de pessoa, assinada no pedido dela; a de cartão, o selo; a fala fixa, uma lista fechada do escritório. Quem confere é quem guarda a credencial do provedor, não o worker.

**Aviso na reabertura:** quando o cliente reabre a conversa pelo app, o servidor ainda não avisa ninguém. Entra com a entrada única de mensagens, no PR pequeno depois deste.

## Décima leitura do delta: achado → o que foi feito

Testes em `pacotes/crm/testes/decima-primeira-revisao.test.ts` e `oitava-revisao.test.ts`; os da tela, em `app/scripts/api-tela-ligada.cjs`. Retirei cada correção, uma por vez, e o teste dela caiu.

| Achado | O que foi feito |
| --- | --- |
| 1. O cartão do sistema podia esconder "ENDEREÇO NOVO" e "NOME" | Ao aprovar, os avisos são refeitos do registro de eventos e precisam ser os do cartão. Em branco, ausente ou de autor que nunca existiu, `CARTAO_ALTERADO`; aviso que existe agora e o cartão não traz, `DESTINO_MUDOU`. O endereço é comparado com o de agora, e no WhatsApp só vale `+` e dígitos: recado colado nele é recusado. Passam só duas diferenças: o nono dígito, que é o mesmo número, e o aviso que alguém confirmou enquanto o cartão esperava, se o autor bate com o registro. |
| 2. Quem perdeu o setor ainda aprovava cartão de integrante | Todo cartão do CRM confere, ao aprovar, se quem aprova pode fazer aquilo agora, no setor em que a conversa está agora. O cartão continua pendente para quem pode. |
| 3. Cartão da guia e cartão no chat do app sem destinatário na tela | Os dois mostram para quem vai ("quem fala pelo app", no chat), os avisos, o assunto, a mensagem inteira e o arquivo. O resumo do cartão de procedimento passa a levar a mensagem inteira. |
| 4. Direção e invisíveis no corpo | A troca de direção (U+202A a U+202E e U+2066 a U+2069) e os caracteres "tag" são recusados no que a pessoa escreve, no que o integrante escreve, no modelo e na correção do cartão (`TEXTO_DISFARCADO`). Junção de emoji, seletor de variação e as bandeiras feitas de "tag" continuam. No nome do contato e na mensagem citada, que vêm de fora, eles são tirados do que o cartão mostra. Largura zero no corpo continua aceita: não muda a ordem da leitura, e texto feito só dela já era recusado. |
| 5. O teste das falas fixas só via a primeira | Ele percorre um fluxo com todos os tipos de bloco, em 14 caminhos (cada opção, resposta inválida, voltar, pedir pessoa, lembrete, prazo vencido), com dois contatos de cadastros diferentes, e exige os mesmos textos. Pela cobertura do próprio Node, confere que toda chamada que fala com o cliente foi executada: bloco ou fala que nascer sem caminho no teste o derruba. O teste dos campos vê também `extras['x']` e `{ x } = extras`. |
| 6. "Ver tudo" no documento | Frase corrigida: a tela não tem esse botão, porque nunca corta. |

**Aprovar vários de uma vez:** o diálogo "Aprovar os N" mostra o resumo inteiro de cada cartão, com destinatário e mensagem, e diz quais levam correção da pessoa. A lista rola, e o botão vem depois dela. O roteiro da tela confere o texto inteiro, o destinatário, a rolagem e a posição do botão; a marca de correção não tem checagem própria.

**Para o PR seguinte:** no caso dos dois arquivos iguais, além da data e da hora do registro no cartão, a tela deixa abrir o anexo antes de aprovar. A data e a hora entraram; o resto está em "Segundo PR".

## Junção com a fundação (BE-SYNC)

Testes em `pacotes/crm/testes/fundacao.test.ts` e no bloco "sigilo" de `servidor/test/crm.test.ts`. Retirei as correções do cartão, do aviso e da mensagem, uma por vez, e conferi que o teste de cada uma cai.

| Ponto | Como ficou |
| --- | --- |
| Decisão do cartão | Muda de estado dentro de `naDecisaoDoCartao`. Quem decide segue a regra única, `motivoParaNaoDecidir`. "Editar" sem correção, ou correção com outra decisão, é erro. |
| De quem é o cartão | O setor e o cliente vão em `argumentos.alvo`, dentro da assinatura, e decidem quem lê o cartão. Vão também em `extras`, de onde a tela os lê. |
| Como o cartão nasce | Em SQL, no motor do CRM, como manda o caso 3 da seção 6 do `BE-SYNC.md`. O `pedirAprovacao` é do executor da API, que o CRM não usa. |
| Trilha | O pedido e a decisão levam a ferramenta, o setor e o cliente, sem o texto da mensagem. |
| Nome do arquivo | Aparece também no cartão de `email.enviar` e no do modelo a quem ainda não tem conversa. |
| Mensagem gravada pelo executor | `repos.mensagens` declara o setor e o cliente da conversa, e o evento cita a conversa, não o corpo. |
| Leitura | As 12 tabelas estão em `TABELAS_DO_SERVIDOR`. Pelo `/v1/sincronizar`, o Fiscal e a conta de outro cliente não recebem a conversa, a mensagem nem o cartão do DP; a conta do próprio cliente não recebe resumo, rascunho nem mensagem. |
| Cartão forjado (A5) | O Fiscal e a conta de cliente não gravam cartão com o hash de um do CRM, não mudam o que existe e não decidem nenhum. Nada sai. |
| Avisos | Os do CRM são só para a equipe, a pessoas nomeadas. Nenhum vai à conta do cliente. |
| Restauração | Mudou na leva 2: veja "Junção com a leva 2 da fundação". |
| Worker | O do CRM carrega também os conectores abertos, como o da B3. `pacotes/crm/testes/worker.test.ts` sobe o processo de verdade e confere as três extensões, a lista exata de filas (motor, B3 e CRM) e que as da B3 e do CRM são consumidas. Os conectores abertos e o agente local não têm fila: os primeiros são conferidos pela extensão; o agente roda dentro da API. |
| Partida fora do ambiente local | `servidor/test/partida.test.ts` sobe a API de verdade com `NODE_ENV=production`. Sem `HEILD_DEMONSTRACAO`, `HEILD_SEGREDO_TOKEN` ou `HEILD_SEGREDO_CARTAO`, ela não sobe e diz o que falta. Com as variáveis, sobe com o CRM; o WhatsApp não oficial responde 404, mesmo com `HEILD_DEMONSTRACAO=1`, e o oficial confere a assinatura. |
| Testes | Banco com nome sorteado, que só a própria rodada apaga. Rodada interrompida à força deixa o banco dela. |

### O que o merge `c3aa99e` mudou à mão

`git show c3aa99e --remerge-diff` mostra só isto. O resto é o `backend` como veio.

| Arquivo | O que não é resolução mecânica |
| --- | --- |
| `pacotes/crm/src/nucleo.ts` | O alvo no cartão e no hash, a trilha sem o texto, `naDecisaoDoCartao`, `motivoParaNaoDecidir` e o erro de "editar" sem correção. |
| `pacotes/crm/src/ferramentas/conversas.ts` | Como o pedido aparece na trilha; a conferência dos anexos aceita também a conversa que ainda vai nascer. |
| `pacotes/crm/src/ferramentas/mensagens.ts` | O nome do arquivo no cartão de `email.enviar` e no do modelo a quem não tem conversa. |
| `servidor/src/app.ts` | `decisaoDoMotor` vira uma função só, para o cartão do CRM e o do motor: aprovar com correção é "editar". O cartão do CRM entra na recusa 503 sem o motor. Em `/v1/operacoes`, ficam as duas conferências: primeiro a do CRM, depois a da fundação. |
| `app/src/nucleo/repositorios/index.ts` | O setor e o cliente da mensagem, pela conversa, e o texto do evento sem o corpo. |
| `app/src/nucleo/permissoes/regras-leitura.ts` | As 12 tabelas. |

Mecânicos, com os dois lados mantidos: `pacotes/processos/src/memoria.ts` (a recusa da chave com ferramenta própria e a marca da decisão), `servidor/src/b2.ts` (as três extensões), `package.json`, `servidor/package.json`, `servidor/tsconfig.json` e `servidor/vitest.config.ts`. Gerados: `package-lock.json` e `servidor/contratos/*`.

## Junção com o #58 (acesso de assistentes externos)

O `backend` em `b4ad4c5` traz também o Timesheet (#66) e a extensão (#81). Testes em `pacotes/crm/testes/assinatura-e-edicao.test.ts`, salvo onde a linha diz outro lugar. Retirei cada ponto, um por vez, e conferi que o teste dele cai.

| Ponto | Como ficou |
| --- | --- |
| Assinatura | O cartão do CRM nasce assinado por `assinarCartao`, a função do executor, que cobre o id, o prazo, o pedido, quem pediu e quem decide. A decisão confere. Cartão plantado no banco, copiado ou mudado não executa (`CARTAO_ALTERADO`) e fica no log (`CARTAO_SEM_ASSINATURA`). Recusar o tira da fila, e nada do que ele guarda é lido nem vai à trilha. |
| Como o CRM recebe a função | Por `extensaoCrm({ assinatura })`, obrigatória: o pacote não lê a configuração da API. Quem liga é `servidor/src/b2.ts` e o worker do CRM. |
| Cartões do CRM pendentes na subida | Deixam de valer, como os do executor: recusar e pedir de novo. |
| Segredo no worker | `pacotes/crm/testes/worker.test.ts`: o processo de verdade não sobe sem o segredo dos cartões (hoje `HEILD_SEGREDO_CARTAO_SISTEMA`) com `NODE_ENV=production` nem com o banco em outra máquina. |
| Edição nos cartões do CRM | Só `texto` e `variaveis`, pela `campoNaoEditavel` do domínio. Dentro das variáveis, id, CNPJ, CPF e chave também não mudam. |
| Edição nos cartões da fábrica (`escolha.ts`) | A fábrica declara só `texto`, e só no procedimento que tem texto ao cliente. A escolha (pergunta, tributo, competência, conta), o documento e os `extras` ficam fechados. |
| `GES-FAQ-RESPONDER` v4 | O texto da resposta saiu de `extras.resposta`, que a tela não mostra, para `texto`. Versão nova porque a conta dos argumentos mudou; a v3 continua carregada para as execuções em andamento, sem edição. Testes em `envio.test.ts`, `setima-revisao.test.ts` e `oitava-revisao.test.ts`. |
| `FIS-GUIA-CONFERIR` v3 | Trocar o tributo ou a competência no cartão, que valia, agora é recusado: eles dizem qual guia é. |
| Triagem v3 | Vale o setor aprovado no aviso, na saída e no aviso ao integrante. A mensagem sai pela porta do CRM e só se ninguém pegou a conversa. |
| Alçada na mensagem gravada pelo executor | A mensagem agora leva o setor da conversa. Quando uma regra pedir outra pessoa (hoje nenhuma pede), quem aprova é quem gere aquele setor, e não qualquer Gestor. Se não houver outra pessoa assim, a resposta é `SEM_APROVADOR`. `servidor/test/alcada.test.ts` usava uma conversa de setor sem Gestor; passou a usar uma do Contábil. |
| Aviso de `Motor.falhar` | Continua, sobre a decisão nova. Vai só a quem aprovou, que leu o cartão, mesmo quando outras pessoas também podiam decidir (`oitava-revisao.test.ts`). |

Três pontos saíram das rodadas e da suíte da tela, não do #58:

| Ponto | Como ficou |
| --- | --- |
| Espera cruzada no canal | O aviso de sessão e a conferência de saúde, juntos, travavam o mesmo canal em ordem trocada. O banco cancelava um, que era refeito depois. Agora a linha do canal vem sempre antes da trava do número (`oitava-revisao.test.ts`). |
| "Conectou" duas vezes na trilha | O aviso de sessão lê o canal com a trava, e não o que valia antes de esperar. |
| Mensagem em conversa de outro setor | Pela gravação da tela, o `backend` aceita que alguém escreva numa conversa de setor que não tem. Com o setor da conversa declarado em `repos.mensagens`, a resposta é `SEM_SETOR` (`servidor/test/crm.test.ts`). A tela foi ajustada na junção com a leva 2. |

### O que o merge `76ef67c` mudou à mão

`git show 76ef67c --remerge-diff` mostra só isto. A edição e a assinatura estão em commits próprios, depois dele (`c9e07fc` e `771d1d1`).

| Arquivo | O que não é resolução mecânica |
| --- | --- |
| `pacotes/integrantes/src/setores/triagem-conversa.ts` | O aviso do repasse junta os dois lados: a conferência de que ninguém pegou a conversa e o motivo quando não sai (meus), o setor aprovado e o aviso fixo quando ele foi trocado (do #58). |
| `pacotes/processos/src/motor/motor.ts` | `ainda_vale` roda depois da edição e antes de `decidir`, que passou a receber o que mudou. |

Mecânicos, com os dois lados mantidos: `servidor/src/app.ts` (só as importações), `app/src/nucleo/permissoes/regras-leitura.ts`, `.github/workflows/backend.yml`, `package.json`, `servidor/package.json`, `servidor/tsconfig.json` e `servidor/vitest.config.ts`. `servidor/test/preparar.ts` é o do `backend`. Gerados: `servidor/contratos/*`; o `package-lock.json` juntou sozinho e o `npm install` não o mudou.

## Junção com a leva 2 da fundação (#84)

O `backend` em `d7025fc4` está neste branch.

| Assunto | O que foi feito |
| --- | --- |
| Restauração | A `crm_restaurando()` saiu da migração. Os gatilhos usam `heild.em_restauracao()`, que exige a marca e o dono do banco. |
| Mensagem em conversa de outro setor | A leva 2 aceitava, em `servidor/src/executor/linhas.ts`, a mensagem de quem não tem o setor da conversa. Tirei a exceção: a coordenação decidiu que a recusa fica (`SEM_SETOR`). **Arquivo da BE-SYNC.** |
| Mensagem simulada na tela | Em `app/src/ambiente/loja.tsx`, `enviarAoCliente` não grava a mensagem simulada quando a pessoa da tela não tem o setor da conversa. É a simulação que se cala, não uma escrita de verdade. Autorizado pela coordenação; o tratamento de vez veio na leva 3, que substituiu este. |
| Campos que o cliente lê | As colunas novas da conversa e do aviso nascem ocultas em `CAMPOS_DO_CLIENTE`. O app do cliente só usa o que já está na lista. A mensagem não vai a ele pela sincronização. |
| Campos editáveis do cartão | O cartão do CRM diz à tela o que se corrige, em `extras.edicao.editaveis`, como os do motor. |

### O que o merge `a1fec04c` mudou à mão

`git show a1fec04c --remerge-diff` mostra só isto. A exceção de `linhas.ts`, a tela e `extras.edicao` estão em commits próprios, depois dele (`60bef798` e `02a4b965`).

| Arquivo | O que não é resolução mecânica |
| --- | --- |
| `20261222130000_e6_crm.sql` (hoje `20261223220000_e6_crm.sql`) | Sai a `crm_restaurando()`; os três usos passam a `heild.em_restauracao()`. |
| `app/src/nucleo/repositorios/index.ts` | Em `mensagens`, o alvo do `backend` e o texto do evento sem o corpo, que é meu. |
| `pacotes/crm/testes/banco-teste.ts` | Veio de `pacotes/processos/scripts/`, e usa o `banco.sh` do `backend`. |

Na versão do `backend`, sem nada meu: `testes/preparar.ts` e `vitest.config.ts` de `pacotes/integrantes` e `pacotes/processos`, `servidor/test/alcada.test.ts` e `servidor/test/cliente-e-sigilo.test.ts`. Gerados: `servidor/contratos/*`.

## Junção com a BE-E4A (#65)

O `backend` em `1e1bd11d` está neste branch. Retirei cada ponto com teste próprio, um por vez, e conferi que o teste cai.

| Assunto | O que foi feito |
| --- | --- |
| Selo da decisão | A decisão do cartão do CRM também leva o selo da API: aprovada, editada, recusada e a recusa do cartão que não confere. A função entra por `extensaoCrm({ assinatura: { assinar, confere, selar } })`. |
| Worker | O do CRM passa a ser o completo: carrega também os conectores e as notas, com o login `app_worker`. `pacotes/crm/scripts/composicao.ts` é a lista única da publicação e do worker. `worker.test.ts` publica, sobe o processo e confere as cinco extensões e as 19 filas. |
| Chaves no worker | Não sobe sem o segredo do cartão, sem a chave pública nem com a privada, salvo com o desenvolvimento declarado. |
| Rotas de webhook | As duas convivem: `/v1/webhooks/{conector}` é a dos canais, `/v1/webhooks/{conector}/{chave}`, a dos conectores. |
| **Token de verificação da Meta no log** | O desafio traz o token na consulta da URL, e a API escrevia o endereço inteiro no log. A máscara da BE-E4A passou a cobrir a consulta (`servidor/src/app.ts`). Nenhum token de verdade foi usado até aqui. |
| Cartão do motor | Na aprovação valem as duas conferências: primeiro `ainda_vale` (minha), depois os validadores (da BE-E4A). |

O encaixe dos canais no cofre e em `definirConector` não entrou: está em "O que falta".

### O que o merge `0962a6e1` mudou à mão

`git show 0962a6e1 --remerge-diff` mostra só isto. O selo, o worker e o log estão no commit seguinte (`3d0a4246`).

| Arquivo | O que não é resolução mecânica |
| --- | --- |
| `servidor/src/b2.ts` | Uma lista só de procedimentos e de extensões, na API e nas definições. |
| `pacotes/processos/src/motor/motor.ts` | A ordem das duas conferências na aprovação. |

Mecânicos, com os dois lados mantidos: `servidor/src/app.ts`, `.github/workflows/backend.yml`, `package.json`, `servidor/package.json`, `servidor/tsconfig.json` e `servidor/vitest.config.ts`. Gerados: `package-lock.json` e `servidor/contratos/*`.

## Junção com a leva 3 da fundação (#86) e o envio em dúvida (#85)

O `backend` em `db3729e8` está neste branch. Testes em `servidor/test/crm.test.ts`, salvo onde a linha diz outro lugar. Retirei cada ponto com teste próprio, um por vez, e conferi que o teste cai.

| Assunto | O que foi feito |
| --- | --- |
| Prazo do pedido | A escrita de uma pessoa pelas ferramentas do CRM e a decisão do cartão usam `comEscritorioNoPrazo`: passou do prazo, volta tudo, a resposta é 503 e a mesma chave repete. As seis escritas da base de perguntas e dos pilotos (B3) também. O registro do que já saiu para o fornecedor (ligar, desligar, transcrever) não é cortado. |
| `cliente.arquivar` e `cliente.fundir` por integrante | Viram cartão, pela fundação. Enquanto ele espera, nada muda no atendimento. Aprovado, os gatilhos do CRM cancelam a fila e, na fusão, levam a conversa para o cliente que fica. |
| Documento único no cadastro | `lead.fechar_contrato` olha também o cliente arquivado e o fundido, e diz o que fazer com cada um (`acesso.test.ts`). |
| Mensagem simulada na tela | Vale a do `backend`: a leva 3 cala a simulação por conta própria. |
| Ordem das migrações | A do CRM passa a ser `20261223220000_e6_crm.sql`, depois da última do `backend` e da reservada ao #64. Ela não redefine função de outra trilha. |

### O status da conversa é efeito da mensagem do cliente

Pedido da coordenação, a partir da BE-SYNC: o app do cliente chamava `conversa.atualizar`, que nunca foi dele. A ferramenta continua fechada a ele.

| Assunto | O que foi feito |
| --- | --- |
| Regra | Uma só para WhatsApp, e-mail e app, em `pacotes/crm/src/chegada.ts`, na transação da mensagem. A conversa que esperava o cliente volta a "em atendimento" ou, sem responsável, a "nova". A resolvida reabre. A que espera alguém do escritório continua esperando. E-mail sem prova do remetente não encerra a espera. |
| App | O executor aplica a regra quando grava a mensagem (`aoChegarDoCliente`, em `servidor/src/executor/executor.ts`), e a resposta já traz a conversa como ficou. |
| Tela | Saem as três chamadas de `statusConversa` em `app/src/cliente`. Para o modo `local`, `loja.tsx` aplica a mesma regra ao gravar a mensagem. |
| Testes | WhatsApp em `decima-primeira-revisao.test.ts`, e-mail em `terceira-revisao.test.ts`, app em `servidor/test/crm.test.ts`, e um caso no roteiro `s10-app-cliente`. |

**Falta para o login próprio do cliente (#68):** ao mandar a mensagem, a tela ainda grava junto a prévia e a hora na conversa, e isso é recusado a quem entra com a própria conta. Lá, a tela deve mandar só a mensagem. Fora da demonstração, a porta geral recusa também a mensagem: o app precisa de uma ferramenta própria, que chame a mesma regra.

### O que o merge `16cde554` mudou à mão

`git show 16cde554 --remerge-diff` mostra o conteúdo da tabela acima e a chave do sistema da BE-E7B, no mesmo commit. Mecânicos, com os dois lados mantidos: `pacotes/processos/src/memoria.ts` e as importações de `pacotes/integrantes/src/extensao.ts`. Gerados: `servidor/contratos/*`.

## Segundo PR: entrada única e o que a última leitura deixou

Parte do `backend` com o #67 integrado. Migração `20261224090000_e6_entrada_unica.sql`. Testes em `pacotes/crm/testes/entrada-unica.test.ts`, `decima-primeira-revisao.test.ts`, `decima-segunda-revisao.test.ts`, `pacotes/integrantes/testes/envio.test.ts`, `servidor/test/crm.test.ts` e `servidor/test/cliente-e-sigilo.test.ts`; os da tela, em `app/scripts/api-tela-ligada.cjs`.

### O que entrou

| Item | Como ficou |
| --- | --- |
| Entrada única | Toda mensagem do cliente passa pelo mesmo caminho, em `pacotes/crm/src/chegada.ts`: status, prévia, hora e aviso a quem atende (e, no app, o contador de não lidas). O número e a caixa chamam direto; o app, pelo executor da API, que o aplica a qualquer mensagem de entrada que grava, na transação dela. A operação ou a ferramenta que escreve pelo app só grava a mensagem (vale para `conversa.escrever_no_app`, da BE-E2). |
| Aviso na reabertura pelo app | "O cliente voltou a escrever numa conversa encerrada", a quem atende. Sem responsável, avisa quem gere o setor, porque no app não há triagem. Do cliente arquivado também avisa. A tela do cliente deixou de mandar o próprio aviso quando fala com a API: seriam dois. |
| Conversa transferida | O que o cliente ainda escreve por ela vai para a que continua dela, no setor de agora, e a antiga segue encerrada. Vale no app e na resposta no fio do e-mail, também quando a conversa mudou de caixa. Pelo app, a mensagem é gravada já na nova, e a resposta do servidor leva as duas conversas. No WhatsApp nunca reabriu a antiga; quem escreve ao número de setor de onde saiu abre conversa nova lá, como antes. |
| Conversa arquivada | Com mensagem nova do cliente pelo app, volta a aparecer, como a encerrada. Quem já não atende o setor não fica como responsável, e o aviso vai a quem o gere. |
| Quem fala | `conversa.pessoa_nome` acompanha o cadastro da pessoa. `mensagem.autor_nome` diz quem falou em cada mensagem, no dia em que falou, sem a marcação do WhatsApp, e não muda. O banco grava as duas; o que vier de fora é ignorado. Pelo app, quem fala é a pessoa do login: ela não escreve por outra nem como o escritório (a única linha de sistema que a tela dela grava é o separador do dia, "Hoje", junto com a conversa que nasce: um só, sem mais nenhum campo e com a data do servidor; ele não conta como última mensagem na lista). O que a tela desenha (`extras.item`) o servidor monta: nota, cartão, marco ou fala do escritório são recusados, e nome, hora e texto não são de quem chama. O que o cliente recebe disso está em "O nome do contato que o cliente lê". |
| De quem é a mensagem que chega | A entrada nova guarda `extras.cliente_id` e `extras.cliente_certo`, como a saída já fazia. **Nulo quer dizer que a conversa não tinha cliente quando ela chegou**, também na mensagem que trouxe o CNPJ. Nas de antes desta migração, a chave falta. A tela regrava a mensagem sem conhecer estas chaves: o banco as mantém, e recusa só quem as muda. |
| Conversa religada | `conversa.religada` é coluna própria, e não chave de `extras`. O gatilho a marca na mesma gravação que troca o cliente, venha de onde vier, e nada a desmarca. Fundir dois cadastros da mesma empresa não conta. |
| Interesse em serviço extra | Registro próprio (`interesse_servico`), que não é lead. O cliente pede com `servico_extra.registrar_interesse {servico_id}`, de lista fechada e sem texto livre, e lê com `servico_extra.meus_interesses` os abertos que ela mesma pediu (o sócio, os da empresa toda). O nome de quem pediu não vai ao cliente, só à equipe. Repetir, também o que um colega pediu, devolve o mesmo, com `ja_aberto: true`. Serviço ativo ou oculto na ficha é recusado. A equipe de Gestão e Atendimento vê com `servico_extra.interesses` e encerra com `servico_extra.encerrar_interesse {interesse_id, desfecho}` (`contratado` ou `sem_interesse`). Encerrar é de pessoa: o integrante só propõe, por cartão. |
| Base de perguntas | A aprovação guarda o hash da pergunta com a resposta (e, nas outras redações, da pergunta com a redação). Mudou o texto, por qualquer porta, volta a rascunho e a resposta não sai; voltou ao texto exato, vale a aprovação que ele tinha. |
| Anexo indistinguível | Havendo outro documento do cliente igual em nome, tipo, competência e tamanho, o cartão mostra também a data e a hora do registro, com segundos. |

**Aprovações de antes do hash não valem:** não dá para saber que texto a pessoa leu. Quem já tinha base aprovada precisa aprovar de novo, uma vez (aceito pela coordenação). A migração avisa quem gere o setor e o Administrador, uma vez, com quantas voltaram a rascunho e por quê. Enquanto isso, quem pergunta aquilo não recebe nada sozinho: vira o cartão "Não consegui", para uma pessoa responder. A ação desse aviso é `{"tela": "crm.perguntas"}`, nome novo para a tela ligar.

**Religadas de antes:** a migração as reconhece pelo evento `conversa.ligar_cliente` e pelas mensagens que guardam outro cliente, e marca a cadeia inteira de transferências ligada a elas. **Não reconhece** a troca feita por fora das ferramentas do CRM (a porta genérica da tela) numa conversa sem mensagem que guarde o cliente anterior.

### A última leitura do delta: achado → o que foi feito

| Achado | O que foi feito |
| --- | --- |
| 1. O endereço mostrado não era o recalculado | O cartão mostra, e o envio usa, o endereço refeito do cadastro, sempre com o país: "41 99277-4581" virava +41, da Suíça. Ao aprovar, só vale o mesmo endereço ou a variante do nono dígito, com o +55 e só em celular. Número gravado com "+" fica no país que ele diz. |
| 2. O teste das falas não via `atendimento.ts` | Vê as duas chamadas de lá, a do fluxo e a de fora do horário, que ganhou caminho próprio. O teste confere que são exatamente duas. |
| 3. Largura zero e marcas de direção | O corpo recusa U+200B, U+2060, U+FEFF, U+200E, U+200F e U+061C. A junção de emoji (U+200D) e a de escrita (U+200C) continuam. A trava de link ignora qualquer caractere que não se vê. |
| 4. Cartão de integrante com regra velha | Mudou o setor ou o responsável da conversa com o cartão esperando: quem o vê e o decide é quem a atende agora, e ele muda de grupo na central. Transferida, ele cai (seção "Leitura do #91"). Aprovar e recusar refazem a conta no servidor; as colunas `setor_agora` e `decide_agora` só dizem à tela, e escrevê-las por fora não abre o cartão a ninguém. Aviso que apareceu depois do pedido vem escrito na recusa, com quem escreveu o nome ou o endereço. |
| 5. O limite do aviso | Logo abaixo. |

### O limite do aviso "endereço novo"

O aviso é refeito do registro de eventos. Isso protege contra o cartão adulterado, **não contra quem escreve no próprio registro**: o papel do worker no banco consegue gravar um evento `identidade.confirmar` em nome de uma pessoa e trocar a identidade. Para ele, o endereço passa por confirmado. É a mesma condição da seção "Nona leitura do delta": antes de ligar um provedor de verdade, a mensagem só sai pelo cofre, com prova de origem assinada pela API e conferida por quem guarda a credencial.

### Leitura do #91 (`ad2ceb26`): achado → o que foi feito

| Achado | O que foi feito |
| --- | --- |
| 1. O nome do contato chegava ao cliente como o integrante o escreveu | Lista fechada, calculada no banco e recortada no servidor. Ver "O nome do contato que o cliente lê". |
| 2. O cartão mostrava outro número para contato estrangeiro | O 55 só entra no telefone que alguém digitou sem o país. O endereço em que o contato fala, e o telefone que o WhatsApp revela, já trazem o país e não mudam. A mesma falha estava na chave que reconhece o contato (`identidade_chave`): um celular do Peru casava com um de Porto Alegre e caía na conversa do outro cliente. Corrigida no banco e no código, que têm de dar o mesmo. |
| 3. Nome e prévia com `*` | A marcação sai na migração, no gatilho e na prévia. |
| 4. `autor_nome` vindo de `extras` | Nada de `extras` vira nome, salvo o que o próprio CRM assina ao gravar a saída. Sem saber quem falou, fica nulo. |
| 5. Origem da transferida sem a marca de religada | A migração percorre a cadeia nos dois sentidos, e a conversa que nasce de uma religada por transferência já nasce marcada. |
| 6. Cartão que ninguém decidia | **Transferida a conversa, o cartão cai:** o que ele mostra e assina é a conversa antiga. Quem pediu recebe "Um pedido caiu: a conversa passou ao setor …"; se não abre a nova, recebe quem a gere. Na nova, pede-se de novo. **Repassada no mesmo setor, ou com o responsável bloqueado,** decidem quem atende agora e quem gere o setor. Quem gere entra sempre na lista. |
| 7. Aviso a quem não alcança | Todo aviso da conversa vai a quem ainda a abre, pela regra da própria caixa (setor e carteira). Sem ninguém, vai a quem gere o setor. Vale na chegada, na reabertura, na espera vencida, na tarefa encerrada, no lembrete e na falha de envio. |
| 8. Integrante encerrava interesse sem cartão | Só propõe. O registro fica em nome de quem aprovou. |
| 9. `truncate` | Recusado em `mensagem` e `conversa`, também ao dono do banco. |
| 10. Testes que faltavam | As mesmas sete situações, com o mesmo resultado esperado, rodam no WhatsApp, no e-mail e no app: status, responsável e quem é avisado. |
| 11. `temBasePropria` | Só conta a aprovação cujo hash é o do texto que está lá. |
| Da releitura do #68: o histórico da transferida sumia quando a antiga reabria | A cadeia dependia de `motivo_resolucao`, que a reabertura zera. Agora o elo é a coluna `conversa.transferida_de`, na que nasceu da transferência: o banco a calcula, e ela não muda. O histórico, a mensagem que segue para a sucessora, o aviso do integrante e a sincronização usam o elo. A antiga continua encerrada como `transferida`. A migração refaz o elo das de antes, também o que já tinha se rompido, pelo evento da transferência. |

**Da releitura do `d74b9c48` (aprovado, com três acertos antes de integrar):**

| Achado | O que foi feito |
| --- | --- |
| `meus_interesses` mostrava ao colega o nome de quem pediu | Cada login lê só o que ele pediu, sem nome. O acesso que ainda não diz a pessoa se reconhece pelo nome com que pediu. |
| O separador "Hoje" se repetia e aceitava campos livres | Só entra no pedido em que a conversa nasce, um por conversa, igual ao da tela e sem mais nenhum campo. A data é a do servidor. A lista da equipe não o mostra como última mensagem. |
| O cliente conseguia gravar o que a equipe veria como nota de colega ou cartão aprovado | O servidor recusa qualquer `extras.item` que não seja mensagem do cliente e monta ele mesmo o que vai à tela. Do que veio, só valem o anexo e o áudio. Sem `item`, em que a tela desenharia uma nota, ele nasce aqui. Vale também na demonstração. |

### O nome do contato que o cliente lê

O login do cliente só recebe `pessoa_nome` quando tudo isto vale. Fora disso, o campo vai nulo:

- a pessoa é contato daquele cliente **porque alguém da equipe disse que é** (`contato_cliente.confirmado`);
- o nome é, letra por letra, o que alguém da equipe escreveu ou confirmou por último (`pessoa_nome_confirmado`). O que o integrante, o assistente externo ou o perfil do WhatsApp trouxe não vai. Se um deles muda o nome depois, ele some para o cliente até uma pessoa confirmar;
- a conversa não é religada, nem está com o cliente por confirmar;
- o valor não é telefone nem e-mail;
- quem lê é a própria pessoa da conversa ou o sócio.

A equipe continua vendo o nome do cadastro em `pessoa_nome`. **O sócio** é reconhecido por `papeis` no ator (`socio`), que a sessão da BE-E2 (#68) traz; até ela entrar, nenhum login é tratado como sócio. `mensagem.autor_nome` das mensagens de contato segue a mesma cautela: quando a tabela `mensagem` entrar na lista do cliente (BE-SYNC), ele vai nulo.

### Quem é avisado de conversa nova sem responsável

A diferença é de propósito, decidida pela coordenação:

- **WhatsApp e e-mail:** a conversa entra na fila do setor (lista, contador e bolinha) e não toca o sino a cada uma. A triagem cuida dela.
- **App:** não passa pela triagem, então o aviso vai a quem gere o setor.
- **Encerrada que volta sem o responsável,** porque ele saiu do escritório ou do setor: avisa quem gere, em qualquer canal.

### Limites declarados

- **`autor_nome` de antes desta migração** é o nome de hoje, não o da época, que não foi guardado.
- **O hash da pergunta frequente não tem chave:** o papel do worker no banco consegue trocar o texto e recalcular o hash. Fica na condição da prova de origem, com a BE-E4A.
- **`identidade.confirmar` e o nome confirmado** saem do registro de eventos. O papel do worker consegue gravar um evento em nome de quem gere, e o endereço ou o nome passa por confirmado. Mesma condição.
- **A migração regrava todas as conversas e mensagens numa transação só,** e tudo desce de novo na sincronização seguinte. Em banco grande, o preenchimento tem de ser feito por lotes antes de aplicar.
- **Transferência feita antes, pela porta genérica da tela, sem motivo nem evento,** não ganha o elo. A sincronização continua lendo o histórico dela pela regra de antes.
- **Contato já ligado ao cliente errado** pela chave antiga (o número do Peru no contato de Porto Alegre) não se desfaz com a migração: `contato_canal` guarda a ligação, e ela vale antes da chave. A migração não corrige sozinha nem se recusa a aplicar, porque separar conversas e documentos já ligados é decisão de uma pessoa (de acordo com a coordenação). A chave nova não junta ninguém que era separado. A consulta "Contatos ligados pelo número errado", no roteiro do ensaio, acha os casos.
- **"+41 99277-4581" digitado querendo dizer o DDD 41** passa a ser da Suíça, como o "+" diz. A tela que cadastra telefone precisa mostrar o país que entendeu antes de gravar (BE-SYNC).
- **Contato e nome confirmados antes** só são reconhecidos pelo registro de eventos. Sem registro, o cliente fica sem o nome até alguém da equipe confirmar.

### `CARTAO_SEM_SELO` no CI do #68

O trabalho `crm` caiu uma vez, em "cada campo do pedido ao provedor tem origem declarada": o modelo não chegou ao provedor simulado, e o registro trazia uma recusa `CARTAO_SEM_SELO`. Eram dois efeitos do ambiente de teste, sem ligação entre si, e nenhuma decisão válida deixou de conferir.

| O que se viu | Causa | Como foi reproduzido |
| --- | --- | --- |
| A recusa no registro | Os arquivos de teste dividem um banco, e cada um sorteia o seu par de chaves. Ao subir, o worker dava uma volta na fila e recusava, com razão, a mensagem aprovada que o arquivo anterior deixou | A mensagem recusada é uma das que estavam na fila no fim do arquivo anterior. Com sobra de outra chave, as 273 recusas de uma rodada tinham o mesmo motivo: cartão, situação e pessoa certos, assinatura de outro par |
| O modelo que não saiu | Essa volta do worker cruzou com a do teste. O worker pulou a mensagem, que o teste estava atualizando, e o teste não enviou, porque o worker estava com a trava do canal. A mensagem ficou na fila; a volta seguinte, naquele teste, era uma hora depois | 16 de 2.000 encontros forçados. Nas 16 vezes, a volta seguinte enviou |

**Em produção:**
- Não há janela entre a decisão e o selo: a mensagem, a decisão e o selo são gravados na mesma transação. Com três workers girando sem parar, 2.400 mensagens aprovadas ou corrigidas saíram, todas.
- A mensagem pulada numa volta sai na seguinte, meio segundo depois.
- A recusa por selo não morre calada: a mensagem fica como "não saiu", e quem aprovou recebe "Mensagem não entregue", com o motivo. Ela não tenta de novo, porque nenhuma causa é de ordem. A exceção é operacional: trocar a chave privada da API antes de pôr a pública nova no worker recusa o que for aprovado nesse intervalo.

**Troca da chave do selo.** A ordem está em `BE-E4A.md`: a pública nova no worker e no cofre primeiro, a privada nova na API depois. O que for recusado por ter saído dessa ordem, ou por tirar a pública anterior cedo demais:
- **não volta sozinho**, mesmo depois de o worker conhecer a chave. A mensagem fica em `falhou`, e hoje ninguém a reenvia por um botão: a pessoa escreve de novo na conversa, ou o integrante pede outro cartão;
- para achar o que ficou no intervalo, o registro traz `CARTAO_SEM_SELO` com `motivo: assinatura_nao_confere`, a mensagem e o cartão. Tirar a anterior cedo demais dá o mesmo motivo;
- **fica para o PR da prova de origem, com a BE-E4A** (proposta): oferecer o reenvio a quem aprovou, sem novo cartão, só se o selo daquela decisão passar a conferir e todas as outras conferências da saída valerem de novo. Não é tentar sozinho: a mesma recusa também é o sinal de cartão adulterado, e o que saísse horas depois poderia já não fazer sentido. No reenvio, o texto e o destinatário são comparados de novo com os da decisão, e ele só vale por 24 horas depois dela (o mesmo teto das esperas pelo limite do fornecedor); passado isso, cartão novo.

**O que mudou:** o registro da recusa diz o motivo (`sem_cartao`, `cartao_<situação>`, `outra_pessoa`, `sem_selo`, `assinatura_nao_confere`, `worker_sem_chave`). No ambiente de teste, com a saída parada, o worker não toca na fila, e cada arquivo leva embora a dele. A suíte confere, no fim, que a fila ficou vazia, e falha se sobrou alguma.

### Testes deste PR

| Suíte | Resultado |
| --- | --- |
| CRM | 628 de 628, em três rodadas completas seguidas |
| API | 668 de 668 (2 pulados, que exigem a nuvem), em três rodadas completas seguidas |
| Integrantes, motor, cofre, conectores, notas, conectores abertos, assistentes externos, agente local | 215, 60, 112, 90, 158, 80, 170 e 23 (1 pulado, que já era), todos verdes |
| Tela, modo `api` | 22 de 22 roteiros, 1160 checagens |
| Tela, modo `local` | 17 de 17 roteiros, 817 checagens |

Cada correção foi retirada, uma por vez (97 retiradas: 35 antes da leitura do #91 e 62 depois), e o teste dela caiu.

### O que ficou para depois

- **Abrir o anexo antes de aprovar** (condição antes do piloto, pela coordenação): o visualizador da tela desenha uma página de exemplo, não o arquivo. Mostrá-la a quem vai aprovar seria pior do que não mostrar. O arquivo de verdade vem de `documento.obter_link`, da BE-E2 (#68); o botão entra no encaixe com ela.
- **O botão do interesse** na tela de Serviços do cliente é da BE-SYNC.
- **Responder pelo app, marcar como lida e os pontos da releitura:** em "Terceira parte", a seguir.

## Terceira parte: responder pelo app

Sem isto, com a porta genérica fechada (fora da demonstração), a equipe recebia a mensagem que o cliente escreve pelo app e não conseguia responder por ele. Não há migração nesta parte, nem mudança em `app/`.

> **O login do cliente ainda não lê a resposta da equipe.** `entrega: 'no_app'` quer dizer que a resposta ficou gravada na conversa do app, e não que o cliente a recebeu. Hoje a sincronização leva a conversa a esse login sem nenhuma mensagem, as ferramentas de leitura o recusam, e ele não é avisado. A leitura pelo login do cliente é a entrega seguinte desta trilha, com a BE-SYNC na sincronização, e é **condição do piloto**: as mensagens das conversas dele, entrada e saída, nunca a nota interna, com o nome pela regra do #91 e só os anexos liberados.

### A regra do pacote: autorização, dono, estado

Em toda ferramenta do CRM, a ordem das conferências é esta: quem pede vê a coisa e pode fazer aquilo; de quem ela é; em que estado está. **O que a pessoa não vê responde igual ao que não existe**, sem nome, texto nem setor. Antes, várias ferramentas liam o registro e diziam o estado dele, ou só que ele existia, antes de autorizar.

| Onde | Como ficou |
| --- | --- |
| A porta comum (`ferramentaCrm`, em `nucleo.ts`) | O login do cliente é recusado antes de qualquer leitura, em tudo o que não é do app dele. O que não depende do registro (módulo, setor fixo, papel) o registro de ferramentas já conferia antes. O que não existe e o que não se vê deixam o mesmo evento na trilha, porque quem pediu lê os próprios eventos. |
| As leituras (`alcance.ts`) | Conversa, contato, lead, interesse, modelo, mensagem, anexo e tarefa passam por ali: primeiro se quem pede vê, pela regra da caixa de conversas, depois se pode usar a ferramenta naquele setor e cliente. Só então a leitura segue. |
| **Muda a resposta** | A conversa fora do alcance respondia `negado` e passa a responder `NAO_ENCONTRADO` ("Conversa não encontrada."). `negado` continua valendo para o que a pessoa vê e não pode fazer, e para o setor que ela mesma escreveu no pedido. |
| `mensagem.enviar_modelo` com `registro_id` | Dizia o nome de uma guia não liberada ("Há uma guia mais nova…") a quem é de outro setor e ao integrante. Agora autoriza antes de ler o modelo, o registro e o estado. |
| `REMETENTE_NAO_CONFIRMADO` | Só depois da autorização, em `conversa.responder` e em `mensagem.enviar_modelo`. |
| `lead.fechar_contrato` | A quem não tem o cliente na carteira, a recusa diz só que já existe cadastro com esse documento e que fale com quem gere a carteira. O mesmo quando o que ela não vê é o destino da fusão. Quem vê continua lendo o nome, para juntar o lead ao cliente certo. |
| Anexo e tarefa | O anexo de empresa fora da carteira, ou que chegou numa conversa que a pessoa não abre, é "não encontrado". `DOCUMENTO_DE_OUTRO_CLIENTE` só aparece a quem vê as duas empresas. A tarefa de setor que ela não vê, idem. |
| `modelo_mensagem` | O modelo de setor que a pessoa não vê não aparecia na lista, mas podia ser usado pelo id. Não pode mais. |
| Fluxo e canal | Quem não os configura ouve só isso, sem saber que tipo de canal é. `fluxo.simular` era aberta à equipe toda e percorria o rascunho: agora é de quem edita o fluxo, como as outras quatro. |

**O teste que guarda a regra** é um só, `pacotes/crm/testes/ordem.test.ts`. Ele percorre o catálogo: em cada ferramenta, troca cada id do pedido pelo de algo que existe e a conta não vê, em sete estados, e compara a resposta inteira com a do mesmo pedido com um id que não existe. Faz isso com sete contas: pessoa e gestora de outro setor, as duas sem o cliente na carteira, integrante de cada um dos dois tipos e o login do cliente. Ferramenta nova com id fora da lista do teste o derruba. Para a comparação não ser vazia, ele confere que o administrador recebe respostas diferentes nos mesmos campos.

**Fica de fora:** `aprovacao.decidir`, que é partilhada com o motor e o executor. A quem não pode decidir, ela diz que o cartão não é para ele, sem nome nem texto, e isso é diferente de "Cartão não encontrado.". Unificar pede mudar as três partes juntas.

### Responder e marcar como lida

| O que | Como ficou |
| --- | --- |
| `conversa.responder` na conversa do app | Grava a mensagem do escritório na própria conversa, com `canal = 'chat_app'`. Não há fila: a resposta traz `entrega: 'no_app'` no lugar de `na_fila`. A conversa é do app quando não tem número nem caixa, responde pelo app e tem empresa. Sem empresa, nenhum login a leria, e continua `CANAL_DESLIGADO`. |
| Do integrante | Vira cartão, com a mesma assinatura e o mesmo selo. Aprovado, a mensagem é gravada na transação da decisão. O cartão mexido por fora é recusado (`CARTAO_ALTERADO`). |
| Recusas | As mesmas: transferida ou resolvida (`CONVERSA_RESOLVIDA`); cliente arquivado, em que só sai o que uma pessoa escreve à mão; anexo de outro cliente; cliente, assunto ou anexo que mudou com o cartão esperando. Descadastro, ritmo, horário e janela são dos números, e não valem no app. |
| Anexo | Tem de estar liberado ao cliente (`DOCUMENTO_NAO_LIBERADO`): senão apareceria na conversa e não abriria. A recusa vale já ao pedir o cartão, e de novo ao aprovar. Vão todos numa mensagem só. A frase da recusa diz como liberar (“Mostrar ao cliente”, em Arquivos). A ordem é a dos outros canais: primeiro se quem pede vê a conversa, depois de quem é o arquivo (`DOCUMENTO_DE_OUTRO_CLIENTE`, ou `DOCUMENTO_INEXISTENTE` a quem não vê a outra empresa), e só então se está liberado. Nenhuma das recusas diz o nome do arquivo. O documento não é liberado sozinho, porque isso é decisão de quem anexa (de acordo com a coordenação). |
| `conversa.marcar_lida` (nova) | Leva `ate_mensagem_id`, a última mensagem que a tela mostrou: em `extras.tela.naoLidas` ficam só as que o cliente mandou depois dela, e a resposta diz quantas são. É de pessoa da equipe que vê a conversa, e vale também na resolvida. Só deixa evento quando o número muda. Responder à mão e assumir zeram a conversa inteira, como a tela já fazia. Aprovar o cartão de um integrante, não. |
| O que a tela desenha | Toda mensagem do app nasce com `extras.item`, montado em `pacotes/crm/src/item-da-tela.ts`, e com `ordem` no fim da conversa. Vale também para o que a triagem e os procedimentos escrevem no app, que a tela mostrava como nota interna e o banco guardava como `whatsapp`. |

### O que o login do cliente grava na conversa

Quatro pontos anotados pela coordenação ao integrar o #91. O servidor montava o `item` e gravava o resto como veio. Agora há lista fechada, em `servidor/src/executor/cliente.ts`: coluna ou chave preenchida fora dela é recusada (`NEGADO`, com o campo).

| Ponto | Como ficou |
| --- | --- |
| 1. A mensagem | Do cliente valem a conversa, o texto e, em `extras`, o `item` e os `anexos`. **A data e a ordem são sempre do servidor**, pelo relógio do banco, como canal, autor e nome. `transcricao` só entra com o áudio do item, e igual à dele. O anexo tem de ser um documento que esse login vê, e vai com o nome do cadastro. A mensagem sem texto, anexo nem áudio é recusada (`CAMPO_OBRIGATORIO`), e a que traz o texto só no `item` também: a equipe lê a coluna. |
| 2. O documento que cita uma mensagem | `documento.mensagem_id` confere a conversa da mensagem: de outra empresa, ou que não existe, é recusado. |
| 3. A conversa que nasce pelo app | Valem o setor e o pedido a que ela se liga (`tarefa_id`, da mesma empresa). O setor tem de existir, estar ligado e ser um dos que o app do cliente abre: `setor_id` inventado criava uma conversa que ninguém via. Responsável, resumo, etiquetas, lead e os demais são recusados. Situação, canal, pessoa, data e ficha (`extras.tela`) são do servidor. Com mensagem, nasce `nova`; sem nenhuma, `aguardando_cliente`. |
| O documento que o cliente manda | Quem enviou, a origem (`upload_cliente_app`), a data, o caminho, os `metadados` e a ficha são do servidor. Antes, o cliente gravava um documento como se a equipe o tivesse enviado. Dele valem o arquivo (nome, tipo, tamanho, competência), o pedido, a mensagem e a versão anterior, todos da empresa dele. Depois de gravado, o app dele não muda o documento (já era assim, e agora tem teste). A `documento.registrar` da BE-E2 (#68) monta tudo isso no servidor e não passa por aqui: quem juntar mantém essa separação. |
| 4. Uma regra só para quem escreve pelo app | `itemDoCliente` é a fonte única do que a tela desenha da mensagem do cliente. A `conversa.escrever_no_app` da BE-E2 (#68) passa pela mesma conferência no executor, sem chamar nada: o que ela grava hoje (`anexos` com `documento_id` e `nome`, `tarefa_id` do pedido) cabe na lista. A junção é feita por ela, no #68. |

**Apagar nas duas tabelas novas do #91.** O `api_executor` tem o privilégio de `delete` em `interesse_servico` e em `pessoa_nome_confirmado`, porque o esquema o dá por padrão a toda tabela. A migração escreve `grant select, insert, update` e não o retira. **A intenção é que nada se apague ali, e quem garante é a segurança de linha:** ela é forçada e não tem política de `delete`, então o comando não alcança linha nenhuma. Não falta `revoke`: ele repetiria a garantia, e as outras tabelas do esquema seguem a mesma forma. Um teste tenta o `delete` com o papel da API nas duas tabelas: ele lê as linhas e não apaga nenhuma.

### Os quatro pontos da releitura

| Ponto | Como ficou |
| --- | --- |
| Cadeia rompida antes da migração: a antiga seguia aberta e recebia o que escrevessem | A mensagem segue o elo, qualquer que seja o status da antiga. Pelo app, a antiga se encerra como transferida. No mesmo número, ela deixa de ser escolhida, também quando o cliente cita uma mensagem dela. Se a que continua já foi resolvida, é ela que volta. |
| WhatsApp com troca de número: escrever no antigo abria conversa nova no setor antigo, sem sino | Abrir na origem é o desenho (3.1, regra 4). O que faltava era alguém saber: quem atende a continuação recebe "O cliente escreveu no número antigo", com o setor em que o assunto está. Se não abre a conversa nova, recebe quem gere o setor dela; e, se esse não abre a continuação, o aviso não diz de que setor ela é. |
| A tela lista como aprovador o responsável bloqueado ou sem setor | É da BE-SYNC (`decisao.ts`). O servidor recusa a decisão dele. |
| "+41 …" digitado querendo dizer o DDD 41 | É da BE-SYNC: mostrar o país antes de gravar. |

**Limites desta parte:**
- a pessoa ainda pode escrever pela conversa antiga de uma cadeia rompida, até o cliente escrever nela;
- o login do cliente não lê a resposta da equipe (no começo desta parte);
- o arquivo da certidão ou do comprovante que o protótipo do app do cliente gera na tela dele fica gravado como enviado pelo cliente, porque é o login dele que o grava;
- a transcrição do áudio é a que o app do cliente mandou. O servidor não tem o arquivo para conferir.

**Para a BE-SYNC:** a tela da equipe passa a usar `conversa.responder` e `conversa.marcar_lida` na conversa do app, no lugar da porta de linhas. `marcar_lida` pede `ate_mensagem_id`. Conversa fora do alcance responde `NAO_ENCONTRADO`, e não mais `negado`.

### Testes desta parte

| Suíte | Resultado |
| --- | --- |
| CRM | 640 de 640, em três rodadas completas seguidas |
| API | 672 de 672 (2 pulados, que exigem a nuvem), em três rodadas completas seguidas |
| Integrantes, motor, cofre, conectores, notas, conectores abertos, assistentes externos, agente local | 215, 60, 112, 90, 158, 80, 170 e 23 (1 pulado, que já era), todos verdes |
| Tela, modo `api` | 22 de 22 roteiros, 1160 checagens, com o app do cliente gravando pela conta dele |
| Tela, modo `local` | 17 de 17 roteiros, 817 checagens |

São 16 testes novos: 12 em `pacotes/crm/testes/pelo-app.test.ts` e 4 em `servidor/test/pelo-app.test.ts`. Retirei 62 correções, uma por vez: 45 desta parte e 17 das anteriores que ficam nos mesmos arquivos. Nas 62, algum teste caiu.

## Decisões da coordenação já aplicadas

- **Confirmação do remetente** em ferramenta própria, `conversa.confirmar_remetente`: só pessoa, por mensagem, na trilha.
- **Aviso automático entre 8h e 20h:** vale desde já, como proposta ao dono.

- **Clientes-piloto** na B3, em `modosDeEnvio`.
- **Nome da triagem:** fica o da B3.
- **CNPJ de cliente escrito por desconhecido** só gera sugestão. Em conversa já ligada, o CNPJ de outra empresa não troca nem sugere nada (`cnpj.test.ts`).

## Propostas a confirmar

Segui com estas decisões para não parar:

1. **Contato com várias conversas abertas no mesmo número:** vale a citada, depois a do assunto. Sem pista, vai à última, marcada `conversa_em_duvida`, e `mensagem.mover` corrige.
2. **Fora do horário**, a automática não sai se uma pessoa falou na última hora.
3. **Responder conversa sem dono** faz de quem respondeu o responsável.
4. **Mensagem digitada no celular do escritório** entra como "Celular do escritório".
5. **WhatsApp:** um arquivo por mensagem, o primeiro com o texto. No e-mail vão todos juntos.
6. **E-mail de desconhecido** cria uma pessoa do tipo `terceiro`, sem lead. A tarefa sai com origem `conversa`, porque `email` não existe na lista de origens.
7. **Dado pedido no fluxo:** depois de duas tentativas erradas, o fluxo segue sem ele.
8. **"Acabou de escrever"** é quem escreveu na última hora (`conversando_min`): esse recebe resposta automática fora das 8h às 20h. Aviso, não.
9. **Resposta automática atrasada** vale por uma hora (`conversando_min`); depois disso é descartada, e a equipe é avisada.
10. **Limite do fornecedor:** até 24 esperas por mensagem (`esperas_do_limite`) e no máximo 24 horas desde a primeira.
11. **Nomes que o plano não tem:** `conversa.adicionar_contato`, `conversa.tirar_contato`, `base_perguntas.*`, `modelo_mensagem.*`, `conversa.contar`, `canal.pausar`, `atendimento.configurar_horario`, `identidade.registrar_consentimento`.
12. **Modelo do escritório:** documento sem cliente e sem mensagem só sai com `metadados.do_escritorio = true` em `documento`. Quem a grava é a ferramenta `documento.marcar_do_escritorio`, da BE-E2 (#68).
13. **"SAIR"** vale só para o canal por onde veio.
14. **Conversa religada a outro cliente:** decidida pela coordenação. Os documentos do cliente anterior ficam sem dono até uma pessoa confirmar.
15. **`conversa.confirmar_documento`** é nome novo. O cliente informado tem de ser o da conversa, o anterior ou outro por quem a pessoa fala.
16. **Arquivo em conversa nova:** a regra de quem fala por vários clientes vale também aqui e no e-mail novo.
17. **Registro escrito por integrante** não dispensa cartão.
18. **Corrigir a escolha no cartão** (tributo e competência da guia, conta, tipo do evento) fica fechado, como a coordenação pediu. Hoje quem discorda recusa e começa de novo. Reabrir é declarar o campo na fábrica, com versão nova.
19. **Emoji e pontuação contam como texto:** uma pessoa pode responder só com "👍". O que é recusado é o que não aparece no balão.
20. **Cliente reconhecido pelo contato, e não confirmado,** também conta: se ele está arquivado, a conversa fica sem resposta automática.

21. **Cliente fundido com mensagem na fila:** ela é cancelada, com aviso, em vez de seguir para o cliente que fica. O texto foi escrito com o cadastro antigo.
22. **Quem guarda redação sem gerir o setor** deixa em rascunho. Só quem gere, ou o Administrador, faz a frase valer na hora.
23. **Assunto que o cliente escreveu e não passa na regra** dá lugar ao padrão, para não travar a resposta.
24. **`identidade.confirmar`** é nome novo: confirma o endereço e, se a pessoa disser, o nome.
25. **Quem escreve de um endereço que um integrante cadastrou** recebe, sem cartão, só as falas fixas do escritório (fora do horário, menu, mudança de setor), sem dado nenhum de pessoa, cliente ou lead. O resto pede uma pessoa. Aceita pela coordenação com essa condição, que a leva ao dono como padrão adotado.
26. **O que uma pessoa escreve à mão** sai para endereço não confirmado, sem cartão: ela está vendo a conversa.
27. **Operações do CRM em `OPERACOES_DO_SISTEMA`:** o mecanismo é o da BE-E7B (#64). O cartão do CRM guarda `argumentos.crm`, e não `argumentos.comando`; por isso entrou `operacaoDe`, em `servidor/src/executor/assinatura.ts`, e os nomes levam `crm.` na frente. Quem entrar depois junta as duas listas.
28. **Conversa que espera alguém do escritório** (`aguardando_interno`) não muda de status quando o cliente escreve, em nenhum canal: quem a tira da espera é a tarefa ou o prazo. A equipe sabe que chegou: o aviso vai ao responsável e, sem ele, a quem gere o setor. Aceita pela coordenação.
29. **Nomes novos do interesse:** `servico_extra.registrar_interesse`, `servico_extra.meus_interesses`, `servico_extra.interesses` e `servico_extra.encerrar_interesse`. Quem encerra é qualquer pessoa do setor (o integrante propõe, por cartão), e o cliente pode pedir de novo depois.

## O que falta

- **Responder pelo app e marcar como lida** ("O que ficou para depois" do segundo PR): condição do piloto.
- **Prova de origem na saída pelo cofre**, com a BE-E4A: condição para ligar um provedor de verdade (seção "Nona leitura do delta").

**Depende de outra trilha**

- **Canais no cofre (BE-E4A), num PR próprio:** o cofre já está no `backend`, e os canais ainda leem o segredo do ambiente. Os adaptadores já usam os mesmos nomes do contrato dela (`http`, `autenticacao`, `verificar`, `extrair`, códigos de erro). Para encaixar: trocar `segredosDoAmbiente` pelo cofre (a porta `PortaSegredos` tem um método só) e declarar cada adaptador com `definirConector`. A exceção do HTTP interno vem num PR próprio da BE-E4A: host de uma lista, em rede privada, com a chave do WAHA pelo cofre. Quando entrar, o WAHA passa por ela e sai a trava de `adaptadoresPadrao`. **É condição para o piloto.**
- **Arquivos (BE-E2):** a mídia vai para uma pasta local pela porta `Armazem`. Com a API e o worker em máquinas separadas, essa pasta não serve.
- **Dono do documento (BE-E2), num PR pequeno depois dos dois:** todo envio passa a recusar o documento que em `documento_arquivo` tem `dono_confirmado = false` ou `conferencia` preenchida; religar a conversa e `conversa.confirmar_documento` passam a usar as funções dela (`soltarDocumentosDaConversa` e a que põe o dono de volta) no lugar do `update` direto.
- **Fechar contrato (encaixe):** `lead.fechar_contrato` cria o cliente e o perfil. Faltam o convite ao app (BE-E2) e a trilha de entrada (Painel), que devem reagir ao evento `lead.fechar_contrato`.

**Não entregue**

- **Nome do arquivo e do documento:** o anexo e `{documento}` saem com o nome que a equipe deu ("DAS ERRADO refazer.pdf"). O nome público do documento é encaixe com a BE-E2; até lá, confira o nome antes de liberar.
- **Cadeia de versões da guia:** `versao_de` é lido um nível abaixo. A guia solta mais nova já barra a antiga; a cadeia inteira é encaixe com a BE-E2.
- **Guia automática do Fiscal:** só fala a guia ligada a uma mensagem que não seja do cliente, e quase nenhuma está. Na prática, o aviso da guia ainda depende do cartão ou de um modelo com `registro_id`.
- **Nome público do serviço** no catálogo de obrigações e trilhas. Sem ele, `{servico}` só vai com cartão.
- **Texto aprovado na Meta:** o que está no modelo daqui é digitado por quem gere o setor. O sistema não o compara com o da Meta; no ensaio do número oficial, confira os dois.
- Prazo de resposta por setor, mensagem de espera e pesquisa de satisfação.
- Comunicados em massa e réguas. O ritmo, o teto diário e o opt-in que eles usarão já valem.
- Transcrição: a porta está pronta, sem fornecedor escolhido.
- Consentimento OAuth do Google e da Microsoft: os adaptadores recebem a autorização pronta.

## Arquivos compartilhados tocados

- `servidor/src/app.ts`: cartão do CRM, dados do pedido (IP, navegador, chave) e registro das rotas. `servidor/src/b2.ts`: extensão e procedimento. Novo: `servidor/src/crm.ts`.
- `app/src/nucleo/permissoes/regras-leitura.ts`: as 12 tabelas. `app/src/nucleo/repositorios/index.ts`: o texto do evento da mensagem. Os dois a pedido da coordenação.
- `app/src/ambiente/cartoes-servidor.ts`, `app/src/ambiente/aprovacoes.tsx`, `app/src/components/compostos/cartoes-chat.tsx` e `app/scripts/api-tela-ligada.cjs`: o cartão do CRM na tela, pedido da coordenação. São da BE-SYNC.
- `servidor/src/executor/linhas.ts`: descrito em "Junção com a leva 2 da fundação". É da BE-SYNC.
- `servidor/src/executor/executor.ts`, `app/src/ambiente/loja.tsx`, `app/src/cliente/conversa.tsx`, `app/src/cliente/pendencias.tsx` e `app/scripts/s10-app-cliente.cjs`: o status da conversa, pedido da coordenação.
- `pacotes/mcp-aberto/testes/ponta-a-ponta.test.ts`: igual ao do #64, com o segredo do sistema.
- `servidor/test/partida.test.ts`: os casos sem `HEILD_SEGREDO_CARTAO` e sem `HEILD_SEGREDO_CARTAO_SISTEMA`.
- `servidor/src/config.ts` e `servidor/test/config.test.ts`: iguais aos do #64 (BE-E7B). `servidor/src/executor/assinatura.ts`: o do #64, com `operacaoDe` e as duas operações do CRM. `servidor/src/app.ts`: o log sem consulta. `.github/workflows/backend-nuvem.yml`: o segredo novo, sorteado por execução.
- `servidor/package.json`, `servidor/tsconfig.json`, `servidor/vitest.config.ts`, `package.json`, `package-lock.json`: o pacote novo.
- `.github/workflows/backend.yml`: o trabalho `crm`, ao lado do `verificar`. Numa fila só, a soma passou dos 30 minutos e o CI cortou os últimos testes (no `84438835`). A preparação dos dois virou `.github/actions/preparar`. Nenhum teste saiu: `crm` roda `test:e6`, e `verificar`, todo o resto. O PR só está pronto com os dois verdes, além de `windows` e `linux`.
- `pacotes/integrantes` (B3), a pedido da coordenação:
  - `src/index.ts`: só exportações.
  - `src/envio.ts`: quatro categorias novas e a lista de clientes-piloto, cada uma em commit próprio. `src/metas.ts` e `src/extensao.ts`: as duas ferramentas dos pilotos e a retomada da triagem.
  - `src/saida-cliente.ts` (novo): a porta por onde os procedimentos falam com o cliente. `src/escolha.ts`, `src/setores/triagem.ts` e `src/setores/triagem-conversa.ts` passam por ela.
  - `src/horario.ts`, `src/identificacao.ts` e `src/setores/triagem-conversa.ts`: texto próprio de fora do horário e assinatura com o nome do número.
  - `src/setores/atendimento.ts`, `src/envio.ts`, `src/validadores.ts` e `src/avaliacao/`: a trava da pergunta frequente, a exigência da base do escritório e o gabarito.
  - `src/setores/triagem-conversa.ts`: a triagem se cala quando alguém assume.
  - `src/escolha.ts`: `aprovacao.cartao_se`, o que ainda pede cartão com a categoria em automático; `aprovacao.ainda_vale`, por que o cartão não vale mais, e `aprovacao.refazer`, o que fazer então; o documento cuja mensagem não chegou volta a poder ser conferido; a mensagem segue a escolha feita no cartão.
  - `src/envio.ts`: as variáveis que o sistema preenche em cada categoria e a recusa do automático com variável livre, ou com número e data no texto fixo.
  - `src/texto-com-dado.ts` (novo): o que conta como número, data, campo por preencher ou nada visível num texto.
  - `src/escolha.ts` e `src/setores/fiscal.ts`: a mensagem automática da guia leva o registro de onde saiu; sem código de receita ou sem liberação ao cliente, vai a cartão.
  - `src/base-perguntas.ts` (novo), `src/metas.ts`, `src/extensao.ts`: a base de perguntas e as seis ferramentas dela. `src/integrantes.ts`: uma frase.
  - `src/escolha.ts`, `src/setores/atendimento.ts` e `src/integrantes.ts`: o campo `texto`, `editaveis` e a v4 da pergunta frequente.
  - `src/base-perguntas.ts`, `src/setores/atendimento.ts`, `src/metas.ts` e `src/extensao.ts`: as outras redações da pergunta e as duas ferramentas delas; a trava por comparação no lugar da gramática.
  - `src/escolha.ts`: a mensagem leva o id da que a motivou. `src/horario.ts`: `semVariaveis`. `src/setores/triagem-conversa.ts`: o nome de contato escrito por integrante não é usado, e o texto de fora do horário ruim dá lugar ao fixo.
  - `src/contato.ts` (novo): quem escreveu o nome e o endereço, pelo registro de eventos. `src/saida-cliente.ts`: o destinatário. `src/escolha.ts`, `src/setores/atendimento.ts`, `src/setores/triagem.ts` e `src/setores/triagem-conversa.ts`: o cartão diz a quem vai, a pergunta é lida da mensagem e o nome não confirmado não sai.
  - `testes/envio.test.ts`, `testes/setores.test.ts` e `testes/triagem.test.ts`.
- `pacotes/processos` (B2): `src/motor/envio.ts` (novo) e `src/motor/motor.ts`, o modo da categoria com os pilotos e a base de perguntas do escritório; `src/motor/definicao.ts` e `motor.ts`: `cartao_se` e `ainda_vale` no passo de aprovação, opcionais, que só apertam; em `falhar`, o aviso a quem aprovou ou, se já saiu, a quem gere o setor, que vale para todo procedimento; `src/memoria.ts`: a proposta genérica recusa a chave que tem ferramenta própria.
- `servidor/src/executor/executor.ts`: a recusa de gatilho (23001) vira regra de negócio.
- `pacotes/processos/src/fila.ts` (BE-E4A): a mensagem de quem esqueceu de publicar cita também a publicação do CRM.
- `servidor/contratos/*`: gerados pelo script.
- Segundo PR: `servidor/src/executor/executor.ts` (a chamada da entrada única); `app/src/nucleo/permissoes/decisao.ts`, `leitura.ts` e `regras-leitura.ts`, `app/src/nucleo/modelo/entidades.ts`, `app/src/nucleo/mapeadores/index.ts`, `app/src/ambiente/aprovacoes.tsx` e `cartoes-aprovacao.ts` (o cartão que segue a conversa e o nome da pessoa); `app/src/cliente/conversa.tsx` (o aviso em dobro); `pacotes/dominio/src/index.ts` (o catálogo de serviços extras e `quemPodeAprovar`); em `pacotes/integrantes`, `src/base-perguntas.ts`, `src/setores/atendimento.ts` e `src/texto-com-dado.ts`.
- Leitura do #91: `app/src/nucleo/permissoes/leitura.ts` (`projetarParaOCliente` recebe também quem lê), `perfil.ts` (`papeis` em `pessoa_cliente`) e `regras-leitura.ts`; `app/src/nucleo/modelo/entidades.ts`; `servidor/src/executor/cliente.ts` (a mensagem do app é da pessoa do login) e `sincronizar.ts` (`papeis` no resumo do acesso e o elo da transferência). Da B2, `pacotes/processos/src/motor/envio.ts` e `src/index.ts` (`hashDaResposta` mora lá); da B3, `src/setores/atendimento.ts` a reexporta.
- Migração `20261224090000_e6_entrada_unica.sql`: colunas em `conversa`, `mensagem`, `contato_cliente` e `cartao_aprovacao`, as tabelas `interesse_servico` e `pessoa_nome_confirmado`, a função `identidade_chave` e gatilhos em `conversa`, `mensagem`, `pessoa`, `contato_cliente` e `evento`.
- Migração `20261223220000_e6_crm.sql`: tabelas novas, colunas em `identidade`, `conversa` e `mensagem`, e dois gatilhos em tabelas da fundação: um em `documento`, descrito abaixo, e `saiu` em `cliente`, que ao arquivar ou fundir cancela a fila e, ao fundir, leva contatos e conversas.
- **Troca de dono em lote (interessa à BE-E2):** ao religar a conversa, o CRM põe `cliente_id = null` em `documento`, por `update` direto, nos que vieram pelas mensagens dela e eram do cliente anterior. A marca fica na mensagem (`extras.conversa_em_duvida` e `cliente_anterior_id`), não no documento. `conversa.confirmar_documento` põe o dono de volta, um por vez.

### O gatilho `remetente_provado` em `documento` (interessa à BE-E2)

Vale para o documento cuja `mensagem_id` aponta para um e-mail com `extras.remetente_nao_confirmado` e sem `extras.remetente_confirmado`.

- **Recusa** (`restrict_violation`, 23001): inserir já com `cliente_id`; pôr ou trocar o `cliente_id`; trocar ou apagar a `mensagem_id`, mesmo ainda sem cliente.
- **Deixa passar:** inserir sem cliente; mudar qualquer outra coluna; tirar o cliente; tudo, depois de `conversa.confirmar_remetente`. A marca `heild.restaurando` não abre exceção: restaurar só apaga, e a semente insere com ela desligada. Documento sem `mensagem_id`, ou de mensagem sem a marca, nunca é barrado.
- **Papel:** `security definer`. Vale igual para `api_executor`, para o worker e para o dono do banco, e não depende de quem chama enxergar a mensagem.
- **Limite:** segue a `mensagem_id`. Quem baixa o arquivo e o envia de novo, ou cria uma versão sem copiar a `mensagem_id`, faz um documento novo, que o gatilho não reconhece. Uma versão nova de anexo precisa levar a `mensagem_id` junto.

## Roteiro do ensaio real

### 1. Subir o gateway

Só depois da exceção do HTTP interno no contrato dos conectores (ver "O que falta"). Antes disso, apenas o ensaio do passo 2, em máquina de desenvolvimento, com `NODE_ENV=development`.

1. Escolher uma máquina sem entrada pública. `docker network create heild-interna`, com a API e o worker nela.
2. Em `pacotes/crm/compose/wa-gateway`, copiar `exemplo.env` para `.env` e preencher como o arquivo explica. `docker compose --env-file .env up -d`.
3. Pôr a chave da API, o HMAC e `HEILD_HOSTS_INTERNOS=wa-gateway:3000` nas variáveis da API e do worker. Conferir que nenhuma porta ficou publicada: `docker compose ps`.

**Contatos ligados pelo número errado.** Rodar depois de aplicar a migração `20261224090000`, e de novo antes e depois de ligar cada provedor de WhatsApp de verdade. O esperado é nenhuma linha. Se vier alguma, uma pessoa decide de quem são as conversas e os documentos antes de seguir.

```sql
select k.escritorio_id, k.canal_id, k.chat_id, k.telefone, i.id as identidade_id, i.valor
from contato_canal k join identidade i on i.escritorio_id = k.escritorio_id and i.id = k.identidade_id
cross join lateral (select '+' || case when k.chat_id ~ '^[0-9]+(@c\.us)?$' then split_part(k.chat_id, '@', 1) else ltrim(k.telefone, '+') end as numero) n
where i.tipo in ('telefone', 'whatsapp_id') and i.valor !~ '@lid$' and i.valor !~ '^[A-Z]{2}\.'
  and identidade_chave('telefone', n.numero) <> identidade_chave(i.tipo, i.valor);
```

### 2. Um número de teste da Heild, antes de qualquer escritório (2 dias)

1. Usar um chip só para isto, com foto e nome preenchidos. Nunca um número que esteja na API oficial.
2. Aceitar o risco como Administrador, criar o canal e ler o QR. Conferir o aceite na auditoria.
3. Conferir que o primeiro aviso chegou assinado: `webhook_recebido` ganha linhas. Se a API responder 401, a chave do compose e a da API são diferentes. É o que os simuladores não provam.
4. Conferir, cada um com outro celular:
   - texto, foto, PDF e áudio, nos dois sentidos;
   - mensagem apagada e editada pelo contato;
   - mensagem digitada no próprio celular do número;
   - "SAIR": nenhum aviso novo sai; quando o contato escreve de novo, dá para responder;
   - transferência de setor, com o contato vendo o mesmo número;
   - triagem sem integrante, pelo menu.
5. Derrubar de propósito: reiniciar o gateway (deve voltar sozinho, sem QR) e tirar o aparelho pelo celular (deve pedir QR e avisar depois de 15 minutos).
6. Tentar o mesmo número em outro escritório: deve recusar.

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
4. Conferir texto, mídia, modelo aprovado (o texto daqui igual ao da Meta) e o aviso de janela fechada depois de 24 h.

### 5. IA de verdade

Só com a confirmação do dono, pelas variáveis já descritas na B3. Repetir a triagem com as conversas do ensaio e comparar o setor escolhido com o que uma pessoa escolheria.

### 6. Caixa de e-mail de verdade

1. Ligar uma caixa Gmail e uma Microsoft 365 de teste, sem cliente nenhum.
2. Mandar para cada uma um e-mail de Gmail, de Microsoft 365, de domínio próprio e de provedor brasileiro. Um deles por lista ou encaminhado.
3. No Gmail, abrir "Mostrar original" e guardar o `Authentication-Results`. Conferir que o resultado do DMARC aparece uma vez fora dos parênteses. O do ARC, dentro deles, não conta. No Microsoft 365, ver os cabeçalhos da mensagem.
4. No Microsoft 365, responder a um e-mail comum e a um que traga `Reply-To` para outro endereço. O primeiro sai só para quem escreveu. O segundo falha com aviso (`OUTRO_DESTINATARIO`), e o rascunho some da caixa. Conferir nos enviados quem recebeu. **Atenção:** `Reply-To` legítimo (sistema de chamados, secretária) falha sempre, e a resposta tem de sair por um e-mail novo. Contar quantos aparecem: se forem comuns, a pessoa precisará poder confirmar o outro endereço.
5. **Passa** se todo e-mail legítimo entrar sem `remetente_a_confirmar`. O encaminhado pode ficar por confirmar.
