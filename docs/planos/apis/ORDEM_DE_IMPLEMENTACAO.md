# Ordem de implementação das APIs do Contábil

**Versão 0.2 · 15/11/2026 · desenho.** Em que ordem construir a API interna ([`API_INTERNA.md`](API_INTERNA.md)) e ligar as APIs externas ([`CATALOGO_CONTABIL.md`](CATALOGO_CONTABIL.md)), em sincronia com as fases do backend ([`../backend/ARQUITETURA.md`](../backend/ARQUITETURA.md), seção 7).

O stack é o que o dono aceitou em 15/11/2026 (`docs/backend/PERGUNTAS.md`, P1 a P10): TypeScript no Node 24 com Fastify, AWS sa-east-1 com Fargate, Supabase em São Paulo, só a API grava, KMS por escritório, A3 por certificado em nuvem.

**O que mudou na versão 0.2 (respostas do dono, [`PERGUNTAS.md`](PERGUNTAS.md)):**

- **Pluggy fora do piloto** (decisão posterior do mesmo dia): o Open Finance volta depois do piloto, como módulo à parte (2.4).

- **Q6:** o piloto (2 escritórios, 5 clientes cada) liga **tudo o que der para ligar, pago**, para os escritórios testarem o sistema inteiro.
- **Q5:** o WhatsApp do dia a dia vai pela integração não oficial ([`WHATSAPP.md`](WHATSAPP.md)).
- **Q9:** a parceria com a Thomson Reuters fica para depois do piloto.
- **Q10:** o MCP abre para assistentes de IA e para o Microsoft 365 e o Google Workspace.
- **Extensão de navegador** ([`EXTENSAO.md`](EXTENSAO.md)): entra no piloto.
- **Armazenamento** ([`ARMAZENAMENTO.md`](ARMAZENAMENTO.md)): os arquivos ficam no armazenamento de cada escritório (Google Workspace num, servidor local no outro); a Heild guarda índice, texto, miniaturas e cópias de vida curta. Entram os conectores padrão do mercado e o **agente local** para servidor próprio. Google no piloto pelo administrador do Workspace, sem CASA.
- **Últimas decisões do mesmo dia:** piloto **em bloco**, com todos os setores dos dois escritórios testando tudo de uma vez; o Enzo desenvolve sozinho com agentes de IA, então a medida de calendário é uma **sequência de entregas com critério de pronto** (seção 2.1) e o que manda no prazo é o **caminho crítico externo** (2.2); SERPRO pelo **preço normal da loja** no piloto; WhatsApp não oficial aprovado como desenhado, com **cláusula de aceite** ([`WHATSAPP.md`](WHATSAPP.md), 4).

## Resumo

1. **O piloto completo tem ~88 semanas-pessoa (sp) de tamanho**, contra ~37 sp do piloto mínimo do backend. As sp medem tamanho, não calendário: o Enzo desenvolve com agentes de IA, e o prazo é dado pela sequência de entregas (2.1) e pelo caminho crítico externo (2.2), que não acelera com IA. A diferença de tamanho: F5 (CRM e WhatsApp), Timesheet e Financeiro (F6, sem o BPO), os conectores que estavam depois do piloto, a extensão e o MCP aberto. A Pluggy saiu do piloto (decisão do dono de 15/11/2026; seção 2.4).
2. **Piloto em bloco:** os dois escritórios, com todos os setores, começam juntos quando a última entrega (E9) estiver pronta. A alternativa em ondas foi descartada pelo dono em 15/11/2026.
3. **Custo mensal do piloto, provável** (SERPRO pelo preço normal da loja, faixa 1):

   | Faixa | Valor por mês |
   | --- | ---: |
   | Só APIs | **~R$ 650** |
   | APIs + infraestrutura AWS e Supabase | **~R$ 2,5 mil** |
   | APIs + infraestrutura + modelos de IA | **~R$ 3,4 mil** (até R$ 4,1 mil no cenário alto) |

4. **Total de 3 meses de piloto em uso:** ~R$ 11,0 mil (até ~R$ 13,0 mil), com ~R$ 750 de custos únicos. A infraestrutura de homologação durante a construção não está nessa conta.
5. **Pedir no dia 1** (seção 2.3): e-CNPJ da Heild e, logo depois, o contrato SERPRO; procurações dos 10 clientes (30 dias para o aceite); InfoSimples com DPA; projeto no Google Cloud com o client ID para o administrador do Workspace do escritório liberar o app; certificado de assinatura de código para o agente local; contas nas lojas de extensão e no Microsoft Partner Center; saída do sandbox do SES; produção restrita do ADN, do eSocial e do Reinf; DPAs do fornecedor de modelos e do Supabase; certificados em nuvem e assinatura para os 2 escritórios; número de teste da Meta.

---

## 1. O que pedir já (contratos, credenciais e prazos)

Do prazo mais longo, ou que trava outro passo, para o mais rápido.

| # | O que pedir | Quem pede | Prazo de aprovação (fonte) | Teste grátis antes | Precisa estar pronto em |
| --- | --- | --- | --- | --- | --- |
| 1 | **e-CNPJ A1 da Heild** | Dono | Emissão em AC, em geral no mesmo dia [a confirmar com a AC] | — | Antes do item 2 |
| 2 | **Contrato SERPRO: Integra Contador e Consulta CNPJ** | Dono, com o e-CNPJ | Online; **chaves em até 10 minutos** (API Center do SERPRO, conferido 15/11/2026). **No piloto, preço normal da loja.** O Enzo fala com o comercial do SERPRO sobre o modelo A (a Heild contrata, cada escritório assina o termo) só para a escala | Demonstração com dados simulados | F4 (desenvolve com a demonstração desde a F3) |
| 3 | **Procurações dos 10 clientes** (Autorização de Acesso no e-CAC) | Cada cliente outorga; o escritório aceita | O escritório tem **30 dias para aceitar**; sem aceite, cancela (08, V1 I-13) | — | Início do piloto |
| 4 | **Google no piloto: liberação pelo administrador do Workspace do escritório** (app confiável em Controles de API), sem CASA nem modo de teste ([`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 2.1). A verificação de escopo restrito com CASA fica para antes da venda em escala. Linha original, para a escala: **verificação do app Google** para os escopos restritos do Drive (`drive.readonly`, `drive.metadata.readonly`) | Time | **[prazo e custo da avaliação de segurança a confirmar]**; costuma levar semanas | Usuários de teste sem verificação [limite a confirmar] | Onda de nuvens |
| 5 | **Conta InfoSimples e DPA** | Dono | Cadastro online imediato; DPA [prazo a confirmar] | **R$ 100 de crédito por 30 dias** | Onda de certidões e DTE; sem DPA, o DTE fica desligado |
| 7 | **Produção restrita do ADN** e PoC da procuração com e-CNPJ do escritório | Time + um escritório | [a confirmar] | Produção restrita | F4 |
| 8 | **Conta de desenvolvedor da Chrome Web Store e do Edge** | Dono | Taxa única de US$ 5 no Chrome [valor a confirmar]; revisão a cada versão [prazo a confirmar] | Pacote não listado para os 2 escritórios | Onda da extensão |
| 9 | **Publisher verification da Microsoft** (Graph e conector do Copilot) e registro no Entra ID | Time | [a confirmar] | Tenant de desenvolvedor | Ondas de nuvens e do MCP |
| 10 | **Número de teste da Meta** (Cloud API) | Time | Imediato no painel da Meta; produção pede verificação de até 14 dias úteis (Meta, conferido 15/11/2026) | O próprio número de teste | Onda do WhatsApp |
| 11 | **Assinatura eletrônica** (ZapSign Equipe ou Clicksign Start) para os 2 escritórios | Heild paga no piloto | Imediato | [teste a confirmar por provedor] | Onda de assinatura |
| 12 | **Certificado em nuvem** (Bird ID) de um signatário por escritório | Escritório; a Heild paga no piloto | Emissão em AC | — | Onda de assinatura (ECD e ECF) |
| 13 | **Cobrança**: Inter (sandbox, API Pix gratuita) ou Asaas do escritório | Escritório | Imediato (Asaas); convênio com o banco [prazo do banco] | Sandbox | Onda do Financeiro |
| 14 | **Saída do sandbox do SES** | Time | Pedido no console da AWS [prazo a confirmar] | Sandbox | F2 |
| 15 | **Conta no fornecedor de modelos** com DPA, sem treino com os dados e retenção mínima (decisão Q7: dado completo, sem máscara) | Dono + frente de IA | Imediato | [a confirmar] | F3 |
| 16 | **Web services de RS e SC** para contabilistas | Escritório, se tiver cliente nessas UFs | [a confirmar] | — | Só se houver cliente |
| 18 | **Certificado de assinatura de código OV** da Heild, para o agente local (Authenticode) | Dono | Emissão pela AC [prazo a confirmar]; US$ 150 a 300 por ano (tabela da Microsoft) | — | E4 |
| 17 | **Alterdata** (eContador Master) | Escritório que usa Alterdata | Contrato do escritório | — | Onda de cores |
| — | ~~Parceria Thomson Reuters (Domínio)~~ | — | **Depois do piloto (Q9)**; no piloto, arquivo de troca | — | — |

O que **não precisa de contrato**: DF-e, eSocial, EFD-Reinf, NFS-e Nacional (ADN e Sefin), dados abertos do CNPJ, BrasilAPI, BCB, Calculadora da RFB e a integração não oficial do WhatsApp (WAHA, Apache-2.0).

---

## 2. A ordem, fase por fase

As fases e as semanas-pessoa (sp) do backend vêm da ARQUITETURA, 7 (2 pessoas, ±30%). O que é novo nesta versão está marcado com ★.

| Fase | Entrega de API | sp |
| --- | --- | ---: |
| **F0 · Fundação** | Executor e envelope (`POST /v1/ferramentas/{nome}`), erro acionável com os 45 códigos comuns, idempotência, sessão, contratos gerados (OpenAPI e esquemas MCP), limites por ator | 5 |
| **F1 · Núcleo** | Ferramentas de entidade do núcleo, cursor e visão compacta, `validar_apenas`, sincronização e SSE, leituras do app do cliente; carga dos dados abertos do CNPJ | 8 |
| **F2 · Arquivos** | URL pré-assinada, `documento.registrar`, worker Python (OCR, PDF, extrato), escritas do app; SES | 5 |
| ★ Índice sem cópia | Cópia de processamento (72 h), cache de entrega (7 dias), busca do original sob demanda, gravação em pasta designada do escritório ([`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 1) | 1 |
| **F3 · Procedimentos** | Contexto e resolução, motor, runner de operários (fornecedor de modelos), MCP por setor, dois procedimentos de referência, `calculo.*` e BCB | 9 |
| **F4 · Cofre e captura** | Cofre, framework de conector com teto de custo e cache, DF-e, ADN, Consulta CNPJ | 7 |
| ★ Agente local | Serviço para Windows e Linux, conexão de saída, credencial por dispositivo, atualização assinada ([`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 3) | 5,5 |
| ★ Integra Contador, base | Termo e token, eventos gratuitos, caixa postal (listar; abrir com cartão), SITFIS, PGDAS-D e DAS, procurações | 3 |
| ★ Integra Contador, completo | DCTFWeb e MIT, Sicalc (DARF e recálculo), PAGTOWEB, parcelamentos, DEFIS, PGMEI | 2 |
| ★ InfoSimples | Certidões federais, estaduais e municipais; DTE (listar; abrir com cartão); Sintegra; JUCESP | 1,5 |
| ★ eSocial e EFD-Reinf | Envio, consulta e download (10/dia, nada do dia 1 ao 7) | 3 |
| **F5 · CRM e comunicação** | Webhooks, conversas, mensagens, e-mail de entrada e saída, `email.triar` pelo integrante | 6 |
| ★ WhatsApp não oficial | Serviço `wa-gateway` (WAHA), adaptador, QR e saúde, ritmo e opt-out ([`WHATSAPP.md`](WHATSAPP.md)) | 2 |
| ★ WhatsApp oficial de teste | Adaptador `whatsapp_cloud` com o número de teste | 0,5 |
| **F6 · Timesheet e Financeiro, sem o BPO** | Sessões de trabalho a partir de eventos, cobrança (banco do escritório, Asaas, Efí), NFS-e do escritório | 7 [estimativa: os 10 sp da F6 menos o BPO] |
| ★ Extensão (v1 e captura de downloads) | [`EXTENSAO.md`](EXTENSAO.md) | 4,5 |
| ★ Cores | Alterdata ePlugin (se um escritório usar) e arquivo de troca do Domínio, Questor e Contmatic | 2 |
| ★ Conectores de armazenamento | Google Drive (Meu Drive e drives compartilhados), OneDrive e SharePoint, Dropbox, Box, S3 compatível, WebDAV, SFTP | 5 |
| ★ Assinatura e certificado em nuvem | Um provedor pela interface comum; Bird ID por DOC-ICP-17.01 | 2,5 |
| ★ Calculadora RFB | Versão offline em contêiner | 1 |
| ★ MCP aberto (Q10) | OAuth 2.1 e MCP remoto para Claude, ChatGPT e Copilot Studio, só leitura e propostas | 3,5 |
| **F7 · Endurecimento** | Teste sintético diário de todos os conectores, painel de saúde, teste de segredo, carga, restauração, runbook | 4 (era 3; mais conectores para monitorar) |
| **Total do piloto completo** | | **~88 sp** |
| Depois do piloto | Open Finance (Pluggy), como módulo à parte | +1,5 |
| Condicional | Web services RS e SC, se houver cliente | +1,5 |
| Durante o piloto, se um escritório usar | Agente do Microsoft 365 Copilot e complemento do Google Workspace (Q10) | +3,5 |
| Experimento no fim do piloto | Copiloto da extensão em 2 portais | +3 |

A alternativa de começar em ondas foi **descartada** pelo dono em 15/11/2026: o piloto é em bloco.

### 2.1 Sequência de entregas e critério de pronto

Cada entrega só começa a contar como pronta quando passa no critério. As dependências externas de cada uma estão na coluna da direita e na seção 2.2.

| # | Entrega | O que inclui (fases da tabela acima) | sp | Critério de pronto | Depende de fora |
| --- | --- | --- | ---: | --- | --- |
| E1 | Fundação e núcleo | F0, F1 | 13 | Teste de fumaça do wireframe no modo `api` e teste de vazamento entre escritórios verdes contra o Supabase de São Paulo; OpenAPI e esquemas MCP gerados; snapshot de contratos no CI | Projetos Supabase em São Paulo (P4 do backend) |
| E2 | Arquivos e app do cliente | F2, índice sem cópia | 6 | Upload e download pelo app com URL pré-assinada; OCR devolvendo campos; convite por e-mail chegando a endereço não verificado | **Saída do sandbox do SES** |
| E3 | Procedimentos e integrantes | F3 | 9 | Os dois procedimentos de referência passam nos casos de gabarito; MCP por setor; respostas compactas abaixo do teto | **DPA do fornecedor de modelos** (sem treino, retenção mínima) |
| E4 | Cofre, captura de notas e agente local | F4, agente local | 12,5 | DF-e e ADN capturando um mês real de um cliente de cada escritório, conferido contra o portal; **agente instalado no servidor do escritório, com o índice completo e busca sob demanda abaixo de 10 s** | **A1 dos clientes** onde for o caminho; **produção restrita do ADN** e PoC da procuração; **certificado de assinatura de código** |
| E5 | Governo completo | Integra base e completo, InfoSimples, eSocial e Reinf, Calculadora RFB | 10,5 | Chamadas reais para os 10 clientes, nenhuma paga sem procuração vigente em 7 dias de log; caixa postal nunca aberta sem cartão | **e-CNPJ → contrato SERPRO**; **procurações aceitas**; **DPA da InfoSimples**; produção restrita do eSocial e do Reinf |
| E6 | CRM, WhatsApp e e-mail | F5, WhatsApp não oficial, número de teste oficial | 8,5 | Dois números estáveis por 14 dias; ritmo e opt-out testados; **aceite do risco registrado pelos dois escritórios**; e-mail que chega vira tarefa pelo integrante | **Número de teste da Meta**; OAuth do Gmail ou do Graph dos escritórios |
| E7 | Timesheet, Financeiro e extensão | F6 sem o BPO, extensão v1 e captura de downloads | 11,5 | Extensão publicada (não listada) nas duas lojas e vinculada às 20 contas; cobrança emitida e baixada em produção | **Revisão das lojas de extensão**; convênio de cobrança ou conta Asaas |
| E8 | Conectores de armazenamento, cores, assinatura e MCP aberto | Conectores de armazenamento, cores (arquivo de troca e Alterdata), assinatura e certificado em nuvem, MCP aberto | 13 | Drive do escritório (Workspace) indexado, com os outros conectores testados em contas de desenvolvedor; envelope assinado e devolvido; Claude ou ChatGPT lendo e propondo, sem nada executado | **Liberação do app pelo administrador do Workspace**; publisher verification da Microsoft (para os testes); certificados em nuvem emitidos |
| E9 | Endurecimento e início do piloto | F7 | 4 | Todos os critérios da seção 5 verdes; restauração de backup ensaiada; runbook; procurações vigentes; os dois escritórios treinados | — |
| | **Total** | | **~88** | | |

E1 a E3 não dependem de quase nada de fora e podem andar enquanto os pedidos da seção 2.3 correm. A partir da E4, cada entrega tem uma dependência externa que pode atrasá-la mais do que o desenvolvimento.

### 2.2 Caminho crítico externo

O que não acelera com IA. Prazos de aprovação conhecidos; os não publicados ficam marcados.

| Item | Prazo | Trava | Observação |
| --- | --- | --- | --- |
| ~~Verificação do app Google com CASA~~ | **Saiu do caminho crítico do piloto**: no piloto, o administrador do Workspace marca o app como confiável (minutos). Para a escala: verificação de escopo restrito de ~6 semanas, sem garantia, e CASA anual com laboratório autorizado (preço não publicado) | — | Fica para antes da venda em escala |
| **Certificado de assinatura de código OV** | Emissão pela AC [prazo a confirmar] | E4 | Sem ele, o Windows mostra o aviso do SmartScreen no agente local; o Azure Artifact Signing não atende empresa brasileira |
| **Liberação pelo administrador do Workspace** do escritório | Minutos, depois que a Heild tiver o projeto no Google Cloud e o client ID | E8 | Passo a passo em [`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 2.1 |
| **Procurações dos 10 clientes** (Autorização de Acesso no e-CAC) | O cliente outorga; o escritório tem **até 30 dias para aceitar** | E5 | Depende de 10 pessoas de fora. Pedir junto com o convite ao app e cobrar pela régua |
| **DPA da InfoSimples** | [a confirmar] | E5 (DTE) | Sem DPA, as capacidades que enviam o A1 do cliente ficam desligadas. Certidões funcionam sem ele |
| **Revisão das lojas de extensão** (Chrome Web Store e Edge Add-ons) | [prazo a confirmar], a cada versão | E7 | A primeira revisão costuma ser a mais lenta; publicar cedo uma versão mínima não listada |
| **Publisher verification da Microsoft** | Gratuita e em minutos com os pré-requisitos (conta no Partner Center e domínio verificado) | E8 | No piloto, só para testar o conector com tenant de desenvolvedor |
| **Produção restrita do ADN, do eSocial e do Reinf** | [a confirmar] | E4, E5 | Testes com certificado antes de produção |
| **e-CNPJ da Heild → contrato SERPRO** | Emissão em AC, em geral no mesmo dia [a confirmar]; chaves do SERPRO em até 10 minutos (SERPRO, conferido 15/11/2026) | E5 | Curto, mas tudo do SERPRO depende do e-CNPJ |
| **Saída do sandbox do SES** | [prazo a confirmar; costuma ser de horas a um dia] | E2 | Pedido no console da AWS |
| **Certificados em nuvem** (Bird ID) dos 2 signatários | Emissão em AC [a confirmar] | E8 | Pede validação de identidade da pessoa |
| **DPA do Supabase** e **do fornecedor de modelos** | [a confirmar] | E1 (dado real), E3 | O jurídico revisa antes de entrar dado real (P3 do backend; decisão Q7) |
| **Número de teste da Meta** | Imediato | E6 | Número oficial de produção, se um dia for preciso, pede verificação de até 14 dias úteis |

### 2.3 O que pedir no dia 1

Para nada da lista acima travar o piloto, tudo isto sai no primeiro dia, antes de qualquer código:

1. **e-CNPJ A1 da Heild** e, assim que sair, o **contrato SERPRO** (Integra Contador e Consulta CNPJ) pela loja.
2. **Procurações dos 10 clientes**: o escritório pede a cada cliente, com o passo a passo, e aceita no Portal de Serviços.
3. **Conta InfoSimples e pedido do DPA.**
4. **Projeto no Google Cloud da Heild**, com a Drive API, a tela de consentimento (domínio verificado, política de privacidade e termos publicados), o **client ID** e os escopos `drive.readonly`, `drive.file`, `openid` e `email`; e o envio do passo a passo ao administrador do Workspace do escritório ([`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 2.1).
5. **Certificado de assinatura de código OV** para o agente local.
6. **Contas de desenvolvedor** na Chrome Web Store, no Edge Add-ons e no Microsoft Partner Center (publisher verification).
7. **Pedido de saída do sandbox do SES** em sa-east-1.
8. **Produção restrita** do ADN, do eSocial e do Reinf, com o certificado de teste.
9. **DPAs do fornecedor de modelos e do Supabase**, para o jurídico revisar.
10. **Certificados em nuvem e planos de assinatura** para um signatário de cada escritório.
11. **Número de teste da Meta.**
12. **Projetos Supabase em São Paulo** (`heild-homologacao` e `heild-producao`; P4 do backend).

### 2.4 Open Finance fora do piloto e o escritório que concilia no Domínio

**Decisão do dono (15/11/2026):** a Pluggy sai do piloto e volta depois dele como módulo à parte. Dois motivos: o valor (R$ 2.500 por mês para cerca de 20 contas) e o fato de que um dos dois escritórios já faz a conciliação por Open Finance direto no Domínio. **Nos dois escritórios do piloto, o extrato entra por OFX, CSV ou PDF**, pelo app do cliente ou pela pasta (`extrato.importar`, leitor de extratos).

**No escritório que concilia no Domínio, a Heild não deve conciliar de novo o que o Domínio já faz.** Há dois jeitos de evitar o retrabalho:

| Opção | Como funciona | Prós | Contras |
| --- | --- | --- | --- |
| **A. Ler a conciliação do Domínio pelo arquivo de troca** | O escritório exporta do Domínio o relatório ou o arquivo de lançamentos conciliados; a Heild importa (`core.importar_relatorio`) e mostra a competência como "conciliada no Domínio" | A Heild sabe o que foi conciliado e pode usar isso para conferir diferenças (CTB-018) e fechar a tarefa por evidência | Depende de uma exportação manual a cada competência (a Domínio não tem API de saída, e a parceria fica para depois do piloto); o formato do relatório precisa de um leitor próprio e pode mudar |
| **B. Ligar a classificação da Heild só onde o Domínio não cobre** | Uma chave por cliente e conta, `conciliacao_no_core`. Onde está ligada, a Heild não importa extrato para classificar nem roda o CTB-004; mantém só a pendência "extrato chegou?" e a tarefa da competência, que a pessoa conclui. Onde o Domínio não cobre (conta sem Open Finance no Domínio, cartão, cliente que manda PDF), a Heild classifica como nos outros | Simples, sem arquivo novo e sem leitor de relatório; nada é feito duas vezes; a configuração é visível na ficha do cliente | A Heild não vê o resultado da conciliação do Domínio, só que a tarefa foi concluída |

**Recomendação: B.** Resolve o retrabalho já no piloto, com uma configuração e sem depender de exportação manual. A leitura da opção A pode entrar depois, se o escritório quiser a conferência de diferenças na Heild, ou quando houver a parceria com a Thomson Reuters. Esforço de B: ~0,5 sp, dentro do que já está na conta (configuração por cliente e condição no gatilho do procedimento).

---

## 3. Custo do piloto (2 escritórios, 5 clientes cada, 20 usuários)

### 3.1 Premissas

| Premissa | Valor | Fonte |
| --- | --- | --- |
| Usuários | 20 contas (10 por escritório) | HOSPEDAGEM, 3 |
| Uso de API por cliente | Integra: 6 consultas, 1 emissão, 1 declaração por mês, **em dobro** no piloto (testes); CNPJ 0,1; InfoSimples 6,2 consultas | 08, 10.2; estudo de precificação 3.11 |
| Preços | Conferidos na fonte em 15/11/2026 ([`CATALOGO_CONTABIL.md`](CATALOGO_CONTABIL.md)) | — |
| Câmbio | R$ 7,97 por US$ (com IOF e tributos de importação; com só o IOF, R$ 5,69) | Estudo, 1.2 |
| IA | **R$ 26 por usuário por mês** no desenho recomendado e **R$ 60** no plano atual, como cenário alto | Avaliação dos integrantes (`docs/integrantes/AVALIACAO.md`, branch `wf-integrantes-pesquisa`), 4.2 |
| Consultor | 80 perguntas por usuário por mês a R$ 0,217 | Estudo, 3.3 (pode ter sobreposição com o mix da avaliação; fica separado por cautela) |
| Duração | 3 meses de uso | Premissa |

### 3.2 Linha por linha (R$ por mês)

| Linha | Quem paga no piloto | R$/mês | Observação |
| --- | --- | ---: | --- |
| Integra Contador | Heild | 45 | **Preço normal da loja, faixa 1** (R$ 0,24 por consulta, R$ 0,32 por emissão, R$ 0,40 por declaração), uso em dobro, +5% de 403. Com 10 clientes, o modelo A ou o B dão o mesmo valor: o volume não sai da faixa 1 |
| SERPRO Consulta CNPJ | Heild | 2 | Preço normal da loja (R$ 0,6591 a Básica); +R$ 7 uma vez no cadastro |
| InfoSimples | Heild | 100 | Franquia mínima (uso real ~R$ 15); o 1º mês sai do crédito de teste |
| WhatsApp não oficial (WAHA) | Heild | 0 | Só infraestrutura (abaixo) |
| WhatsApp oficial, número de teste | Heild | 0 | |
| Transcrição de áudio | Heild | 5 | 10 clientes × 5 min, com folga |
| SES | Heild | 1 | |
| Assinatura eletrônica (ZapSign Equipe, mensal) | Heild | 140 | 2 × R$ 69,90 |
| Certificado em nuvem (Bird ID) | Heild | 70 | 2 × R$ 34,90 |
| Cobrança (Asaas, tarifa promocional) | Heild | 16 | ~20 cobranças de teste × R$ 0,79; com o Inter, R$ 0 |
| Integrador de NFS-e (Focus Solo) | Heild | 95 | Só se houver município fora do padrão; 30 dias grátis |
| e-CNPJ da Heild, rateado | Heild | 25 | [preço a confirmar com a AC] |
| Certificado de assinatura de código (agente local) | Heild | 150 | US$ 150 a 300 por ano, rateado (tabela da Microsoft) |
| DF-e, ADN, eSocial, Reinf, BCB, Calculadora, dados abertos, conectores de armazenamento | — | 0 | Drive dentro da cota gratuita; o agente local roda no servidor do escritório |
| Open Finance (Pluggy) | — | 0 | **Fora do piloto** (decisão de 15/11/2026); extrato por OFX, CSV ou PDF |
| **Só APIs** | | **~650** | |
| Infraestrutura AWS e Supabase do piloto | Heild | 1.570 | US$ 197 (HOSPEDAGEM, 4) |
| `wa-gateway` (WAHA) e Calculadora offline | Heild | 296 | +US$ 24,80 (0,5 vCPU) + US$ 12,40 (0,25 vCPU) no Fargate ARM |
| S3 de documentos: só índice, texto, miniaturas e cópias temporárias | Heild | 8 | ~3 GB, < US$ 1. Os originais ficam no escritório; antes eram ~80 GB (< US$ 2), que nunca tinham entrado na conta (HOSPEDAGEM, 4, deixa os documentos de fora) |
| **APIs + infraestrutura** | | **~2.520** | Com o câmbio de R$ 5,69: ~R$ 1,9 mil |
| Integrantes (20 × R$ 26) | Heild | 520 | Cenário alto: 20 × R$ 60 = 1.200 |
| Consultor (20 × 80 × R$ 0,217) | Heild | 347 | |
| Consultor da empresa no app (10 clientes × 10 perguntas × R$ 0,12) | Heild | 12 | Estudo, 3.10 |
| Ajuda do sistema (20 × R$ 0,16) | Heild | 3 | Estudo, 3.3 |
| **APIs + infraestrutura + IA** | | **~3.400** | Cenário alto: **~4.080** |

### 3.3 Custos únicos e total

| Item | R$ |
| --- | ---: |
| Consulta CNPJ do cadastro inicial | 7 |
| Conta da Chrome Web Store (US$ 5) | 40 |
| Município novo no Focus, se precisar | 199 |
| Tokens do piloto pré-registrado da avaliação dos integrantes ("centenas de reais", AVALIAÇÃO 11.6) | ~500 [estimativa] |
| **Únicos** | **~750** |
| **Total de 3 meses de uso** | **~R$ 11,0 mil** (alto ~R$ 13,0 mil) |

A avaliação de segurança CASA do Google (preço negociado com o laboratório, não publicado) saiu do piloto e entra no custo de antes da venda em escala.

### 3.4 Leitura

1. **Sem a Pluggy, que custaria R$ 2.500 por mês para ~10 conexões, a infraestrutura passa a pesar mais que as APIs:** R$ 1,9 mil contra R$ 0,5 mil.
2. **As maiores linhas de API do piloto são a assinatura eletrônica (R$ 140), a franquia da InfoSimples (R$ 100) e o integrador de NFS-e (R$ 95, só se houver município fora do padrão).** O SERPRO custa ~R$ 47.
3. **A IA é barata no piloto** (R$ 0,9 mil a R$ 1,6 mil por mês) porque há só 20 usuários; ela cresce por usuário, não por escritório.
4. **O que não está na conta:** o tempo das pessoas, o ambiente de homologação durante os meses de construção (~US$ 60 a 100 por mês [estimativa]) e o parecer jurídico sobre o WhatsApp não oficial.

---

## 4. Custo das APIs com 10, 100 e 1.000 escritórios

Sem mudança de método desde a versão 0.1. O escritório médio tem 100 clientes, o uso é o provável, o SERPRO está no modelo A com 5% de 403 e a InfoSimples, em cascata. **O WhatsApp sai da conta:** pela decisão Q5, o uso do dia a dia é não oficial (custo zero por mensagem; só infraestrutura) e a API oficial é contratada e paga pelo escritório.

| Linha (R$/mês) | 10 escritórios (1.000 clientes) | 100 (10.000) | 1.000 (100.000) |
| --- | ---: | ---: | ---: |
| Integra Contador | 1.648 | 8.190 | 58.800 |
| SERPRO Consulta CNPJ | 66 | 565 | 3.557 |
| InfoSimples | 1.164 | 8.850 | 54.610 |
| SES | 16 | 159 | 1.594 |
| Transcrição | 100 | 1.000 | 10.000 |
| **Total pago pela plataforma** | **~3,0 mil** | **~18,8 mil** | **~129 mil** |
| Por cliente | R$ 3,00 | R$ 1,88 | R$ 1,29 |
| `wa-gateway` (infraestrutura) | ~US$ 25 a 50 | ~US$ 50 a 200 | ~US$ 500 a 2.000 [estimativa, medir no piloto] |
| Open Finance (módulo à parte) | Piso de R$ 2.500 da plataforma, rateado | idem até 500 conexões; acima, por requisição [preço não publicado] | idem |

Nessas escalas, a Pluggy, a assinatura, a cobrança e o certificado em nuvem voltam a ser **conta do escritório**, como no estudo de precificação. No piloto, a Heild paga tudo para os escritórios testarem.

O modelo A do SERPRO continua sendo a maior alavanca: com 1.000 escritórios, a diferença para cada escritório contratar sozinho é de ~R$ 150 mil por mês. A confirmação com o comercial do SERPRO é **pendência do Enzo** (Q2).

---

## 5. Critérios para passar de uma etapa à seguinte

| Etapa | Pronto quando |
| --- | --- |
| Qualquer conector | Teste sintético diário verde por 7 dias; erros externos mapeados para os códigos da API interna; teto de custo configurado; nenhum segredo em log, evento ou resposta |
| DF-e e ADN | Completude conferida em um mês real de um cliente de cada escritório contra o portal |
| Integra | Nenhuma chamada paga sem procuração vigente em 7 dias de log; caixa postal nunca aberta sem cartão (teste automatizado) |
| WhatsApp não oficial | Sessão estável por 14 dias nos 2 números do piloto; ritmo e opt-out aplicados (teste); cláusula de aceite registrada como evento pelos 2 escritórios ([`WHATSAPP.md`](WHATSAPP.md), 4.1) |
| Extensão | Critérios do [`EXTENSAO.md`](EXTENSAO.md), 4 |
| MCP aberto | Nenhuma ferramenta `executar` alcançável por token externo (teste); revogação imediata testada |
| Agente local | Critérios do [`ARMAZENAMENTO.md`](ARMAZENAMENTO.md), 3.4: índice em < 24 h, mudança em até 15 min, busca sob demanda < 10 s, nenhuma escrita fora da pasta da Heild, revogação em < 1 min |
| Operação de processo | Casos de gabarito passando; resposta compacta abaixo do teto |
| App do cliente | Teste de vazamento: uma pessoa do cliente A nunca lê dado do cliente B nem do escritório |

---

## Adendo: entregas desenvolvidas em paralelo (22/12/2026)

Decisão do dono de 22/12/2026 (retomar o desenvolvimento com várias sessões ao mesmo tempo), registrada pela coordenação.

- **O que muda:** a sequência E1 a E9 de 2.1 continua valendo como ordem de **pronto** (cada entrega só conta quando passa no critério, e o piloto começa em bloco depois da E9). O **desenvolvimento** das entregas que não dependem uma da outra passa a correr em paralelo: E2 (arquivos e app do cliente), E4 (cofre, estrutura de conectores, captura de notas e agente local), E6 (CRM, WhatsApp e e-mail), E7 (Timesheet, Financeiro e extensão) e o MCP aberto da E8, mais os conectores de fontes públicas gratuitas do catálogo.
- **O que não muda:** a E1 e a E3 já estão cumpridas e são a base de todas. Nada é ligado a serviço externo de verdade sem a credencial e o contrato de 2.3: cada conector entra testado contra simulador, com a resposta validada por esquema, e pronto para ligar por configuração. Os critérios de pronto que pedem dado real (um mês de notas conferido no portal, dois números estáveis por 14 dias, cobrança baixada em produção, extensão publicada) continuam abertos até os itens de fora chegarem.
- **Fica para a onda seguinte,** por depender de fora: Integra Contador, InfoSimples, eSocial e Reinf (E5), conectores de armazenamento em nuvem com conta de desenvolvedor, cores, assinatura eletrônica (E8), BPO com ERPs, e o endurecimento (E9).
- **Como está dividido:** [`../../coordenacao/ONDA_2.md`](../../coordenacao/ONDA_2.md) (trilhas, posse de pastas e regras de entrega).

