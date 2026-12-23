# Onda 2 de desenvolvimento (22/12/2026)

Como o trabalho em paralelo está dividido, quem é dono de quê e como cada trilha entrega. Vale para toda sessão desta onda. A coordenação é a sessão `session_0186DtGwhriFjA9R6P9ysEwa`: fale com ela por `send_message`.

## 1. De onde partimos

- **Planos** (fonte da verdade): `docs/planos/` no `main`. Mudança de plano só entra ali, com adendo datado e linha em `ATUALIZACOES.md`.
- **Wireframe interativo** (branch `wireframe`, no ar na Vercel): todas as telas do Contábil e do BPO, o UI Lab (`#/lab/ui`) com QA automatizado, edição no lugar (sem botão "Editar"), suposições e lacunas, central de aprovações. Suíte de 17 scripts verde.
- **Backend** (branch `backend`): entrega **E1 cumprida** (API Fastify, `autorizar` compartilhado, porta única de escrita, cadeia de hash, sincronização filtrada, 75 ferramentas tipadas, SSE, JWT do Supabase, contas da equipe) e **E3 praticamente cumprida** (motor de procedimentos, fila, cinco integrantes, Assistente, triagem conversando, suposições e lacunas, aprovação que executa). O banco do backend é o projeto Supabase **HEILD-BACKEND** (São Paulo); o **HEILD-PROD** é só do wireframe.
- **Design system** (branch `design-system`): seis propostas aplicadas em 15/11 (raios proporcionais, `numero-medio`, cartão clicável, célula de widget, ícones da navegação, texto suave em areia 700).

## 2. Regras comuns

1. Leia `CLAUDE.md`, `README.md` e `docs/branches.md`. Tudo em português do Brasil.
2. Commits em nome do dono, sem coautoria e sem citar agente ou modelo: `git -c user.name=aphesist -c user.email=126630868+aphesist@users.noreply.github.com commit ...`.
3. **Siga o desenho.** Nada de escopo novo. Dúvida de arquitetura ou conflito entre documentos: escreva a dúvida com a sua recomendação, mande à coordenação e siga a recomendação marcada como proposta; não pare.
4. **Posse de arquivos.** Cada trilha tem as suas pastas (seção 3). Arquivo compartilhado só recebe acréscimo mínimo, listado no documento de entrega. Precisa mexer no que é de outra trilha? Combine antes com ela ou com a coordenação.
5. **Nada em nuvem.** Não aplique migração nem mude configuração no HEILD-BACKEND nem no HEILD-PROD; deixe o caminho pronto e documentado. Não leia endpoints da API de gestão do Supabase que devolvem segredos. Segredo nunca vai a log, arquivo versionado, commit ou mensagem.
6. **Modelo de IA de verdade** só por variável de ambiente e só se o dono confirmar na própria sessão. O padrão dos testes é o simulado. Não trave por isso: entregue com o simulado e deixe o roteiro real pronto.
7. **Entrega:** push no branch da trilha, PR para o branch de integração (`backend` ou `wireframe`) aberto com `gh api` (REST), sem merge, e mensagem à coordenação com: o que foi feito, testes, desvios do desenho com o motivo, o que falta e o número do PR.
8. A coordenação integra na ordem de chegada e avisa quando for preciso trazer o branch de integração.

### Backend

- Leia `docs/backend/ARQUITETURA.md`, `PADROES.md` (checklist por endpoint e serviço), `AGENTICO.md` e `IMPLEMENTACAO.md` (como rodar e testar, encaixes), e no `main` `docs/planos/apis/` (`API_INTERNA.md`, `CATALOGO_CONTABIL.md`, `ORDEM_DE_IMPLEMENTACAO.md` seção 2.1, e o documento da sua entrega).
- **Pacote próprio** em `pacotes/<nome>` (ou a pasta indicada). Ferramentas entram pelo registro de extensões (`registrarFerramentaTipada` e os observadores do despachante), não editando o catálogo dos outros.
- **Migração própria**, com o prefixo reservado da trilha (seção 3). Nunca edite migração existente.
- **Documento de entrega próprio:** `docs/backend/entregas/<ID>.md` (feito, como rodar, como testar, desvios, o que falta). **Não edite o `IMPLEMENTACAO.md`.**
- **Contratos gerados** (`servidor/contratos/*`): só pelo script (`npm run contratos`), nunca à mão. Em conflito, regenere.
- **Não mexa em `app/`** (só a trilha BE-SYNC mexe), salvo acréscimo em arquivo de catálogo quando não houver outro jeito.
- **Estrutura de conectores:** é da trilha BE-E4A (`pacotes/conectores`). Quem precisa de conector antes de ela entrar (armazenamento, WAHA, cobrança, fontes abertas) usa a interface que a B2 já tem e isola a lógica atrás de um adaptador fino; a adaptação à estrutura nova vem depois, pedida pela coordenação.
- Testes contra Postgres real local, várias rodadas seguidas verdes, nenhum teste intermitente. Typecheck e lint sem aviso. Serviço externo sem credencial: conector com a resposta validada por esquema, testado contra simulador ou respostas gravadas, e pronto para ligar por configuração.
- Desempenho e segurança são requisito: paginação por cursor, tetos de tempo, sem N+1, índices conferidos, RLS forçada, só a API grava, OWASP API Top 10.

### Wireframe

- Leia `docs/wireframe/PADRAO_DE_INTERFACE.md`, `DIRECAO_VISUAL.md`, `EDICAO_NO_LUGAR.md`, `UI_LAB_QA.md`, `INVENTARIO_UI.md`, `DECISOES.md` e `ARQUITETURA.md`, e o design system (`git show origin/design-system:design-system/README.md` e as seções).
- Use os componentes do kit. Toda rolagem pela `AreaRolagem`; todo valor editável pelo `ValorEditavel` (nenhum botão "Editar"); raios e cores só por token. O build barra rolagem e raio soltos.
- Peça ou widget novo entra com **ficha no UI Lab, cenários (0, 1, 3, 15, 50, 200 itens; textos e valores extremos; todos os estados) e contrato de transbordo**.
- Não mude componente compartilhado (`components/`, `index.css`, grade de widgets) sem combinar com a coordenação.
- Dados pelo núcleo (adaptadores local e Supabase). **Sem migração no HEILD-PROD:** guarde no que já existe (`registro_tela` e entidades atuais); se uma tabela for mesmo necessária, escreva a migração e não aplique.
- Fechamento: `npm run build` (com as regras), typecheck, `ui-lab-qa.cjs` nas suas rotas e fichas sem achado novo, `qa-edicao.cjs`, e a suíte completa verde (`fundacao-fumaca`, `s01` a `s10`, `s06b`, `s08a` a `s08d`, `s09b`). Teste novo para o que você fez. Registre decisões em `DECISOES.md` e a entrega em `docs/wireframe/entregas/<ID>.md`.

## 3. Trilhas

### Backend (integração no branch `backend`)

| ID | Trilha | Entrega do plano | Branch | Pastas da trilha | Prefixo de migração |
| --- | --- | --- | --- | --- | --- |
| BE-SYNC | Trazer o `wireframe` atual para o `backend` e ligar a tela à API (central de aprovações, suposições, lacunas, chats) | E1 e E3 (encaixe da tela) | `be-sync` | `app/` (adaptador `api` e o que o merge pedir) | `20261222090000_sync_` |
| BE-E2 | Documentos, arquivos e app do cliente | E2 (F2 e índice sem cópia) | `be-e2-arquivos` | `pacotes/arquivos`, `trabalhadores/documentos` (Python) | `20261222100000_e2_` |
| BE-E4A | Cofre, estrutura de conectores e captura de notas | E4 (F4, sem o agente) | `be-e4a-cofre-notas` | `pacotes/cofre`, `pacotes/conectores`, `pacotes/notas` | `20261222110000_e4a_` |
| BE-E4B | Agente local do servidor do escritório (Go) | E4 (agente local) | `be-e4b-agente-local` | `agente/` (Go), `pacotes/agente-servidor` | `20261222120000_e4b_` |
| BE-E6 | CRM, WhatsApp e e-mail | E6 (F5) | `be-e6-crm` | `pacotes/crm` | `20261222130000_e6_` |
| BE-E7A | Timesheet | E7 (F6, Timesheet) | `be-e7a-timesheet` | `pacotes/timesheet` | `20261222140000_e7a_` |
| BE-E7B | Financeiro do escritório | E7 (F6, Financeiro) | `be-e7b-financeiro` | `pacotes/financeiro` | `20261222150000_e7b_` |
| BE-MCP | MCP aberto a assistentes de IA, com OAuth 2.1 | E8 (MCP aberto) | `be-mcp-aberto` | `pacotes/mcp-aberto` | `20261222160000_mcp_` |
| BE-ABERTOS | Conectores de fontes públicas gratuitas | E4 e E5 (classe gratuita do catálogo) | `be-conectores-abertos` | `pacotes/conectores-abertos` | `20261222170000_abertos_` |
| EXT | Extensão de navegador v1 | E7 (extensão) | `ext-navegador` | `extensao/` | — |

O que fica para a onda seguinte por depender de fora: Integra Contador, InfoSimples, eSocial e Reinf (E5), conectores de nuvem com conta de desenvolvedor (Drive, OneDrive, Dropbox, Box), cores contábeis, assinatura eletrônica, BPO com ERPs, e o endurecimento (E9).

### Wireframe (integração no branch `wireframe`)

| ID | Trilha | Branch | Telas e pastas da trilha |
| --- | --- | --- | --- |
| WF-CRM | CRM com número único: modos por número, construtor do chatbot sem IA, triagem, horário de atendimento, aceite de risco, quem fala, envio ao cliente por categoria | `wf-crm-numero-unico` | `telas/crm`, a parte de CRM e de envio ao cliente em Configurações |
| WF-EQUIPE | Contas da equipe: convite, criação manual com código de primeiro acesso, verificação em duas etapas, diretório da equipe | `wf-equipe-contas` | Configurações › Equipe e a entrada (login, primeiro acesso) |
| WF-QA-A | Fechar o QA de tela, os cenários de volume e a edição no lugar em Início, Painéis, Tarefas, Timesheet e comunicação interna | `wf-qa-a` | `telas/inicio`, `telas/painel`, `telas/tarefas`, `telas/timesheet`, `telas/interna` |
| WF-QA-B | O mesmo em Financeiro e BPO | `wf-qa-b` | `telas/financeiro`, `telas/bpo` |
| WF-QA-C | O mesmo em Arquivos, Configurações (menos Equipe, CRM e envio ao cliente) e app do cliente | `wf-qa-c` | `telas/arquivos`, `telas/config`, `cliente/` |

**Cenários de volume fora do Início e do Painel.** O banco de cenário do Lab (`nucleo/semente/cenario.ts`) hoje alimenta os 238 widgets do Início e do Painel. As outras telas só foram testadas com os dados de demonstração. Cada trilha de tela estende os cenários para os seus módulos num arquivo próprio (`nucleo/semente/cenarios/<modulo>.ts`, registrado com uma linha no `cenario.ts`) e roda o `ui-lab-qa.cjs` com eles.

A passada de beleza (hierarquia, tipografia, ritmo e destaques no sistema inteiro) vem depois que estas cinco entrarem, sobre a base estável.

## 4. Decisões do dono que valem para todas

Estão nos planos; as mais recentes: piloto em bloco com tudo ligado, menos a Pluggy; arquivos no armazenamento do escritório (a Heild guarda índice, texto e miniaturas); WhatsApp não oficial (WAHA) com cláusula de aceite; triagem do número compartilhado conversando, sem menu, com resposta fixa fora do horário (horário desligado por padrão); chatbot de menu só como reserva para quem não tem integrantes; envio ao cliente configurável por categoria (cartão, automático ou desligado); edição no lugar em todo o sistema; suposições antes de enviar e lacunas nos rascunhos; aprovar um cartão executa a ação guardada; contas por convite ou por código de uso único de 48 horas; diretório da equipe visível a todos, sem custo-hora nem salário; verificação em duas etapas para Administrador e Gestor; app do cliente como webapp.

## 5. Encaixes a fazer na integração

O que as trilhas descobriram e que não é de nenhuma delas. A coordenação faz ao integrar, ou passa a uma trilha quando ela terminar.

| Data | De onde veio | O que fazer | Onde | Situação |
| --- | --- | --- | --- | --- |
| 22/12 | WF-EQUIPE | Eventos do código de primeiro acesso com os nomes do plano: `conta.codigo_acesso.gerar`, `.usar` e `.revogar` (o backend grava `conta.codigo.gerar` e `.revogar`) | `servidor/src/auth/contas.ts` | PR #69 |
| 22/12 | WF-EQUIPE | Distinguir `CODIGO_VENCIDO` e `CODIGO_JA_USADO` só quando o código confere; código errado continua `CODIGO_INVALIDO`. Catálogo de erros e contratos regenerados | `servidor/src/auth/contas.ts`, `pacotes/dominio/src/erros.ts` | PR #69 |
| 22/12 | EXT | Página `extensao/vincular` na aplicação (lista de domínios, ciência, código de 60 s enviado à extensão) | `app/` (tela) | aberto, depois da EXT e da BE-E7A |
| 22/12 | BE-E4A e BE-ABERTOS | `cadastro.consultar_cnpj` tenta a fonte gratuita antes da paga (SERPRO) quando as duas estiverem registradas | `pacotes/notas`, `pacotes/conectores-abertos` | aberto, na integração das duas |
| 22/12 | Coordenação (linha de base da suíte: 16 de 17) | O convite de exemplo aparece vencido desde 23/11: a semente tem validade fixa e a tela compara com o relógio da máquina, contra a decisão do "hoje" da demonstração em 18/11/2026. Conserto pela WF-EQUIPE num commit próprio, levado ao `wireframe` antes das outras trilhas fecharem | `telas/login/AceitarConvite.tsx`, `telas/config/UsuariosTela.tsx`, `nucleo/semente/andrade.ts` | com a WF-EQUIPE |
| 22/12 | Coordenação | Prova de data: cada trilha de wireframe troca comparação de data da semente com o relógio da máquina pelo relógio da demonstração e roda as suas rotas com o relógio adiantado (`app/scripts/prova-de-data.cjs`) | telas de cada trilha | pedido às cinco trilhas |
| 22/12 | Coordenação | Um relógio só para a demonstração: hoje há quatro constantes de "hoje" e dois `agoraDemo` (`dados/painel-s03.ts`, `dados/obrigacoes-setor.ts`, `dados/timesheet-tempo.ts`, `nucleo/semente/s08.ts`, `nucleo/repositorios/s08b-operacao.ts`). Juntar num módulo do núcleo | `app/src/nucleo`, `app/src/dados` | aberto, depois da onda |
| 22/12 | Coordenação (PR #60) | Teste do horário de atendimento (B3) falhava por data desde 23/11 e deixava vermelho o CI de qualquer PR para `backend`. Corrigido: o teste usa o próximo fim de semana | `pacotes/integrantes/testes/triagem.test.ts` | PR aberto |
| 22/12 | EXT e coordenação (PR #61) | **CNPJ alfanumérico, regra única.** Não havia regra compartilhada e uma trilha tirava as letras. Regra em `app/src/nucleo/cnpj.ts`, reexportada por `@heild/dominio`; todas as trilhas de backend passam a usá-la | `pacotes/*`, `trabalhadores/documentos`, `extensao/` | PR aberto; pedido às trilhas |
| 22/12 | Coordenação | CNPJ alfanumérico no wireframe: levar `nucleo/cnpj.ts` ao `wireframe`, apontar `servicos/cadastros.ts` e `lib/suposicoes.ts` para ele, e trocar os `replace(/\D/g, '')` em CNPJ nas telas (`config/AssinaturaTela`, `config/EscritorioTela`, `implantacao/ImplantacaoTela`, `arquivos/acoes-documento`, `bpo/Contratantes`) | `app/src` | aberto: a coordenação leva o arquivo; as trilhas de tela trocam os usos |
| 22/12 | Revisão de segurança do PR #58 (MCP aberto) | 14 achados repassados à BE-MCP, a corrigir antes da integração. O maior: o retorno compartilhado da Microsoft (e do ChatGPT) permite phishing de consentimento; o Administrador passa a cadastrar, por escritório, cada conector aceito | `pacotes/mcp-aberto` | com a BE-MCP |
| 22/12 | Coordenação | Uma regra só de renovação rotativa de token: a extensão (BE-E7A) e o MCP aberto (BE-MCP) implementam cada um a sua; juntar num módulo do servidor depois que os dois entrarem | `pacotes/timesheet`, `pacotes/mcp-aberto` | aberto, depois da onda |
| 22/12 | BE-SYNC | Fusão de clientes no modo `api`: o servidor recusa passar as tarefas para o cadastro que fica e elas continuam no duplicado (já era assim na B5) | `pacotes/dominio` | aberto |
| 23/12 | Revisão independente do PR #59 (fontes públicas) | Três erros de número de gravidade alta, a corrigir antes da integração: a multa sempre adiava o vencimento em dia não útil (INSS, DCTFWeb e PIS/Cofins antecipam); a Selic mensal parcial do mês corrente ficava em cache como mês fechado; buraco na Selic diária dava fator errado sem erro. Mais um médio na carga do CNPJ e o arredondamento a conferir contra o Sicalc | `pacotes/conectores-abertos` | com a BE-ABERTOS |
| 23/12 | Coordenação | Regra do vencimento em dia não útil por obrigação: o modelo só tem `antecipa_se_nao_util` (verdadeiro ou falso) e a semente marca todas como antecipa; falta o "prorroga" (o DAS do Simples vai para o dia útil seguinte) e o feriado. Passar a três estados com a base legal, no modelo, na semente e no calendário | `app/src/nucleo/modelo/entidades.ts`, `nucleo/semente`, `dados/obrigacoes-setor.ts` | aberto |
| 23/12 | BE-E7B (PR #64) | **Sigilo:** `podeLerLinha` autoriza honorários e cobrança por `cliente.listar`; um Colaborador com carteira receberia valores de honorários na sincronização, contra o subplano 09. Confirmar com teste de vazamento e corrigir na raiz | `app/src/nucleo/permissoes/leitura.ts` | com a BE-SYNC |
| 23/12 | BE-E7B | Emissão da NFS-e do escritório (DPS pelo emissor nacional, assinada com o A1 pelo cofre): trilha própria depois que o cofre e os conectores (BE-E4A) entrarem | `pacotes/notas` | aberto, onda seguinte |
| 23/12 | BE-E7B | Nome de ferramenta repetido no catálogo entre Financeiro e BPO, com permissões diferentes: listar, decidir se renomeia e pôr uma conferência no build contra nome repetido | `app/src/nucleo/permissoes/ferramentas.ts` | aberto |
| 23/12 | BE-MCP e BE-E7B | Alçada entre pessoas no caminho comum (`pedirAprovacao`): quem pode aprovar sai das regras do `autorizar`, `pode_aprovar` nunca vazio, segregação entre quem pede e quem aprova | `servidor/src/executor` | com a BE-E7B |
| 23/12 | Revisão independente do PR #64 (Financeiro) | Quinze achados, quatro de dinheiro de gravidade alta (baixa na cobrança errada pela conciliação, boleto em dobro depois de emissão em dúvida, lote aprovado tarde emitindo boletos vencidos, 13º diluído não cobrado). Quatro das dez decisões propostas revistas | `pacotes/financeiro` | com a BE-E7B |
| 23/12 | Revisão independente do PR #65 (cofre e notas) | Quatorze achados; o maior: o cofre atendia qualquer pedido de quem tinha o token de serviço, que ficava também na API. Passa a operações tipadas, cartão conferido pelo cofre e um token por processo. A captura de NF-e e CT-e deixa de ligar sozinha quando outro sistema consulta o mesmo CNPJ | `pacotes/cofre`, `pacotes/conectores`, `pacotes/notas` | com a BE-E4A; levar a decisão da captura ao subplano 08 depois da integração |
| 23/12 | BE-E6 (PR #67) | Um worker só: cada pacote registra as suas filas num ponto único, em vez de um worker por pacote em que só um processa | `servidor`, `pacotes/*/scripts/worker.ts` | aberto, na integração |
| 23/12 | BE-E6 | `aprovacao.decidir` com id inexistente responde 200 e cria um cartão já decidido | caminho genérico do cartão (B1) | com a BE-SYNC |
| 23/12 | BE-E6 | Horário de atendimento por setor e feriados no servidor (a tela já tem); `lead.fechar_contrato` abrir a trilha de entrada e mandar o convite | `pacotes/crm`, `pacotes/integrantes` | aberto, onda seguinte |
| 23/12 | BE-E4B | Código de instalação do agente vale 1 hora (desenho); a tela dizia 15 minutos | `app/src/telas/config` (Armazenamento) | pedido à WF-QA-C |


| 23/12 | Coordenação | O `wireframe` recebeu o conserto do convite pelo relógio da demonstração e a regra única do CNPJ (f5e8b45), com a suíte em 17 de 17 | `app/src` | feito |
| 23/12 | Coordenação | **Os dois projetos do Supabase estão pausados** (endereços sem DNS): a demonstração publicada não abre e o `backend-nuvem` falha. Só o dono restaura, no painel. O token de gestão guardado no ambiente também deixou de valer | Supabase (HEILD-PROD e HEILD-BACKEND) | com o dono (`docs/planos/PENDENCIAS_DO_DONO.md`, seção 0) |
| 23/12 | Revisões independentes (#66, #67, #68, #62) | Defeito de raiz comum a quatro PRs: tabela nova nascia aberta na sincronização e na porta genérica de escrita. Padrão fechado, com declaração obrigatória por tabela e teste; entra primeiro no `backend`, pelo PR da BE-SYNC | `app/src/nucleo/permissoes/leitura.ts`, `app/src/nucleo/banco/traducao.ts`, `servidor/src/executor` | com a BE-SYNC |
| 23/12 | Coordenação | **Limite diário de publicações da Vercel estourado** (100 em 6 horas): cada push em qualquer branch criava uma publicação de prévia. O `vercel.json` na raiz passa a publicar só o `wireframe` (`main`, `backend`, `be-*`, `wf-*` e `ext-*` não publicam). Enquanto o limite não zera (24 horas), a demonstração não recebe versão nova. O "Vercel=failure" que aparece nos commits não é o CI | `vercel.json` em `main`, `backend` e `wireframe` | feito no `main`; nos outros dois na próxima integração |
| 23/12 | BE-MCP e BE-SYNC | **Escalada de privilégio na fundação, reproduzida pela API:** qualquer conta da equipe criava um cartão de aprovação pelo comando `linhas`, aprovava o próprio cartão e a ação rodava com o poder de outra pessoa. Trava no ponto de gravação e gatilho no banco pelo PR da BE-SYNC (primeiro a entrar); HMAC nos argumentos e conferência na decisão pelo #58; nenhum pacote insere cartão direto (ajuste no #64) | `servidor/src/executor`, `app/supabase/migrations` | com a BE-SYNC e a BE-MCP |
| 23/12 | Segunda revisão do #59 (fontes públicas) | Ainda não integra: a base do CNPJ podia ser publicada com linhas de arquivo corrompido ou a partir de uma amostra; último dia útil do ano errado; quota de IRPJ e CSLL sem os juros devidos; pagamento em dia não útil; e a contagem da multa diverge entre a lei e o Sicalc (pedida uma guia de conferência ao dono) | `pacotes/conectores-abertos` | com a BE-ABERTOS |
| 23/12 | Coordenação | Ordem de entrada no `backend`: PR da BE-SYNC (padrão fechado por tabela e trava do cartão), #58, #64, #66 com o #57, #59, #65, #62, #68, #67; cada um traz o `backend` e declara as suas tabelas antes | `backend` | em andamento |
| 23/12 | Segunda revisão do #65 (cofre e notas) | Ainda não integra. Resolvidos 8 dos 14 achados (o XML nasce no cofre, exame do PFX, trilha antes do uso, segredo fora do log). Impede: o cartão aprovado, única trava do envio irreversível, ainda pode ser reescrito pela porta genérica (fecha com a BE-SYNC e o #58, que entram antes); a credencial de um cliente servindo com o cartão de outro (uma linha); A1 bom apagável quando a SEFAZ recusa o novo com HTTP 200. Decisão: papéis de banco separados para a API, o cofre e o worker (o worker deixa de ser dono do esquema), e o que sobrar fica como resíduo declarado no documento de entrega. Antes de ligar com A1 de verdade: completude além dos 90 dias, 656 sem avanço, lacuna consultando durante o bloqueio, teto do termo do cliente depois de revogar | `pacotes/cofre`, `pacotes/notas`, `servidor/src/cofre`, migração da E4A | com a BE-E4A |
| 23/12 | BE-SYNC | `HEILD_DEMONSTRACAO` valia `1` quando não definida (portas genéricas abertas). Decisão: com `HEILD_SUPABASE_URL` ou `NODE_ENV=production` o valor tem de estar escrito, senão o servidor não sobe; a partida registra o modo | `servidor/src` | com a BE-SYNC |
| 23/12 | BE-E4A e BE-E6 | Exceção de HTTP em rede interna no cofre, para o `whatsapp_web` (WAHA): PR próprio depois que o #65 entrar; só host de lista de configuração em rede privada, chave pelo cofre | `pacotes/cofre` | depois do #65 |
| 23/12 | Revisão do #70 (contas da equipe) | Ainda não entra: o link de convite ativava conta por código sem pedir o código; cancelar e reativar deixava a conta ativa sem primeiro acesso; recarregar a página zerava o bloqueio de 15 minutos; a regra do Administrador único errava o alvo e sumia com o "Desbloquear"; o núcleo não protegia o último Administrador nem exigia o segundo fator; números fixos na ficha de desativar. Exceção aceita: contador curto (minutos) usa o relógio real; data mostrada ou guardada segue o relógio da demonstração | `app/src/telas/config`, `telas/login`, `nucleo/repositorios/equipe.ts` | com a WF-EQUIPE |
| 23/12 | WF-QA-B (#71) | Quatro propostas aceitas (fora do paralelo volta a "em implantação"; listas com teto e "Mostrar mais", com a borda esmaecida; formulário recém-aberto não acusa erro; situação da conversa muda como `sistema`). Falta a suíte inteira depois de trazer o `wireframe` com o #63 | `app/src/telas/financeiro`, `telas/bpo` | com a WF-QA-B |
| 23/12 | WF-CRM e BE-E6 | Três mudanças do servidor que pedem tela, num PR seguinte ao #63: categoria `resposta_factual` (lista única com o servidor, nasce em aprovação no cartão), aviso de e-mail sem remetente confirmado, mensagem editada no aparelho com o original guardado | `app/src/telas/crm` | com a WF-CRM |
| 23/12 | Coordenação | Ordem de entrada no `wireframe`: #63, #71, #70, WF-QA-C e WF-QA-A por último (resolve o `ui-lab-qa.cjs` com todos e fecha os componentes compartilhados) | `wireframe` | em andamento |
| 23/12 | Coordenação | **#63 (CRM com número único) integrado no `wireframe` em d3f5ff4**, por merge. Conferido na junção: build, 18 de 18 roteiros (17 + `s05b`) e as telas do CRM em 1440, 390 e escuro. A publicação na Vercel saiu (o limite diário voltou), mas a demonstração no ar segue fora enquanto o Supabase estiver pausado | `wireframe` | feito |
| 23/12 | BE-MCP, BE-E4A, BE-SYNC | **Variáveis e processos novos para a hospedagem** (juntar no documento de implantação quando os PRs entrarem): `HEILD_SEGREDO_CARTAO` (assinatura do cartão; sem ela a API não sobe fora da demonstração); `HEILD_DEMONSTRACAO` escrita de forma explícita; `HEILD_PROXIES_CONFIAVEIS`; o cofre em dois processos (`cofre:deposito` e `cofre:uso`) com um token por chamador, `HEILD_ICP_CADEIA` fora do desenvolvimento e `HEILD_COFRE_LOCAL=1` só local; `HEILD_CONECTORES_CONFIRMADOS` para ligar conector depois do ensaio | implantação | na integração |
| 23/12 | BE-E2 e BE-SYNC | **Cartão do lote do BPO nasce pela gravação do repositório** (`app/src/nucleo/repositorios/bpo.ts`), não por `pedirAprovacao`. Com a trava do cartão, fora da demonstração a criação é recusada (certo). Falta, na entrega do BPO no servidor, a ferramenta tipada que envia o lote para aprovação pelo executor, e a que junta o substituto à lista de quem decide | `pacotes` do BPO (entrega futura), `servidor/src/executor/cartao.ts` | para a entrega do BPO |
| 23/12 | BE-E2 e BE-SYNC | Recorte por coluna para a pessoa do cliente: um mecanismo só, o `projetarLinha` da BE-SYNC (`leitura.ts`), com a lista fechada de campos da BE-E2 dentro; `campos-do-cliente.ts` sai no #68. `pagamento_lote.aprovar` e `.recusar` entram na lista de quem decide cartão | `servidor/src/executor` | no #68 |
| 23/12 | BE-E6 e WF-CRM | Pergunta frequente nunca responde data, valor ou situação de um cliente: trava em código na B3, com teste. Mensagem de remetente não confirmado não dispara envio automático nem resposta com dado do cliente. Ids das categorias iguais na tela e no servidor (`resposta_factual` = "Pergunta frequente"; `resposta_guia` = "Guia ou documento já emitido"); lista final a registrar no plano 04 | `pacotes/crm`, `pacotes/integrantes`, `app/src/telas/crm` | com a BE-E6 e a WF-CRM |
| 23/12 | Revisão do `be-sync` (9d22fe6) | A trava fecha o cartão forjado no executor, mas o PR ainda não entra. **Leva 1 (para entrar):** modo demonstração ligado por padrão abre tudo (token de qualquer conta com o segredo padrão, entrada do Administrador sem senha, restaurar apagando o escritório); pessoa de cliente escrevendo em registro de outro cliente; cartões de aprovação indo a toda a equipe com a ação e a resposta; gatilho do banco aceitando argumentos e hash trocados juntos; três métodos na lista de produção sem a regra inteira (conta do BPO podendo ser paga duas vezes; horas duplicadas na correção; lançamento manual com jornada de quem chama); conversa com o Assistente aberta à equipe; "editado e aprovado" executando o original; cartão aprovado sem motor. **Leva 2 (PR seguinte; antes de qualquer sessão de cliente ou dado real):** entrada em conversa interna privada; o delta entregando ids do que não se pode ler; corte de colunas do cliente por lista do que vai; quem perde setor fica com os dados no navegador; `restaurar_demonstracao()` por RPC | `servidor/src/executor`, `servidor/src/config.ts`, `permissoes/autorizar.ts`, migração do cartão | com a BE-SYNC |
| 23/12 | Coordenação | Conferência própria do `be-sync` 9d22fe6 com o banco local: typecheck, lint e contratos limpos; API 213 passaram e 2 pulados | `backend` | feito (repetir no head do PR) |

## 6. Anotações para a passada de beleza

O que a coordenação viu nos prints ao conferir os PRs de tela e que não trava a integração.

| Data | Onde | O que |
| --- | --- | --- |
| 23/12 | Cabeçalho de módulo, modo escuro (visto em CRM › Números) | O título da página fica mais apagado que o subtítulo logo abaixo; a hierarquia se inverte. No claro está certo |
| 23/12 | Cabeçalho de módulo, 390 (CRM › Números) | O botão de ação ("Conectar número") fica ao lado do subtítulo e o espreme em três linhas; no celular o botão cabe melhor abaixo, na largura do conteúdo |
| 23/12 | CRM › Números, 1440 | Com um cartão à esquerda e dois à direita sobra um vão sob o cartão da esquerda; avaliar a ordem (o número compartilhado em largura inteira, os de setor abaixo) |
| 23/12 | CRM › Números | Treze abas de configuração em duas linhas; avaliar agrupar (atendimento, mensagens, canal) |
- **Componentes compartilhados com defeito (achados pela WF-QA-B, com a WF-QA-A; o que sobrar fica para esta passada):** o "99+" do cabeçalho quebra em duas linhas; o `CampoEscolha` corta texto longo sem reticências; a `BarraUso` quebra o valor no meio; a Central de aprovações tem 45 vãos no Lab; "Responsável:" fica espremido na ficha das Tarefas.
