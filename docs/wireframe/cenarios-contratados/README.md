# Telas que ainda citam o que o escritório não contratou

Ponto de partida para a trilha que vai cuidar disso (WF-QA-A, depois do #73). O Financeiro e o app do cliente já
mostram só o contratado (`docs/wireframe/DECISOES.md`, "O Financeiro mostra só o que o escritório contratou");
esta lista é do resto.

- **Como foi feita:** a Fernanda entra, abre a Demonstração (`Ctrl+Shift+D`), troca o cenário e passa por todas as
  telas em 1440 px. O texto de cada tela é lido e comparado com os nomes do pacote que falta.
- **Cliente usado:** a Metalúrgica Andrade no Painel e no Timesheet; no BPO, a Padaria Pão Quente.
- **Medido no `38fe803b`.** Os números de tela mudam com o #73: vale refazer a passada antes de começar.
- **O que cada cenário tem:** `app/src/nucleo/semente/contratado.ts` (`contratadoAtual`, `noContratado`).

"Certo" quer dizer que a menção fica: a tela mostra um catálogo, um modelo ou o que se pode contratar.

## Só contabilidade (sem o BPO)

Clientes que só têm BPO: Mercado Bom Preço, Studio Forma e AutoPeças Rota 9.

| Tela | O que aparece | Avaliação |
|---|---|---|
| Início › Assistente | sugestão "Concilie outubro do Studio Forma" | corrigir |
| Início › Time | integrante BPO Financeiro, "Conciliar o extrato do Mercado Bom Preço" | corrigir |
| Início › Visão geral | setor BPO Financeiro nos números; tarefas `BPO-009`; cartões "BPO · Padaria", "BPO · Loja Bela Vista", "BPO · Mercado Bom Preço"; AutoPeças | corrigir |
| Início › Visão geral e Painel › Gestão | registro "Desligou o módulo BPO na assinatura" | certo: é o que aconteceu |
| Painel › Gestão (Metalúrgica) | papéis "Gestor · BPO Financeiro (gestão)" e "Membro · BPO Financeiro" | corrigir |
| CRM › Números | "Sem número: BPO Financeiro. Inclua no…"; Mercado Bom Preço, Studio Forma e AutoPeças em "quem fala por qual número" | corrigir (WF-CRM) |
| Interna › Conversas | canal BPO Financeiro | corrigir |
| Interna › Diretório | setor BPO Financeiro em 3 pessoas | corrigir |
| Timesheet › Meu | os três clientes; `BPO-009` e `BPO-013` | corrigir |
| Timesheet › Equipe | setor BPO Financeiro; Mercado Bom Preço | corrigir |
| Timesheet › Rentabilidade | coluna BPO; os três clientes | corrigir |
| Arquivos › Pastas e Recentes | pastas 701, 702 e 703; "Entregáveis / BPO financeiro" | corrigir |
| Config › Escritório | setor "BPO Financeiro ativo" e "Modo BPO" | corrigir: deve aparecer desligado |
| Config › Usuários | setor BPO Financeiro nas pessoas | corrigir |
| Config › Armazenamento | os três clientes; "BPO financeiro (relatórios, comprovantes)" | corrigir |
| Config › Integrantes | "BPO ligado" | corrigir: deve aparecer desligado |
| Config › Conectores | "cobrança do BPO"; três conectores que só servem ao BPO | decidir: somem ou dizem que pedem o pacote |
| Config › Assinatura | BPO Financeiro | certo: é onde se contrata |
| Config › Tema | BPO nos exemplos de marca | certo: é modelo |
| Config › Permissões | margem do BPO, papel "Gestor · BPO Financeiro", portal do convidado | certo: é a matriz inteira |

Sem menção: as outras abas do Painel, CRM › Conversas, Leads e Comunicados, Interna › Arquivos, Timesheet ›
Confirmações e todo o Financeiro. O menu não mostra o BPO, e o endereço direto leva ao Financeiro.

## Só BPO (sem Fiscal, DP, Contábil e Societário)

Clientes que só têm contabilidade, entre outros: Metalúrgica Andrade, Transportes Rota Sul, Café Central e Carlos
Menezes. O endereço direto do Painel leva ao Início.

| Tela | O que aparece | Avaliação |
|---|---|---|
| Início › Assistente | três sugestões (Metalúrgica duas vezes, "multa e juros de um DAS atrasado"); conversas do Fiscal, do DP e do Societário | corrigir |
| Início › Time | PGDAS-D do Café Central: tabela, cartão e mensagem ao cliente; "Encaminhei para Fiscal" | corrigir |
| Início › Visão geral | setores Societário, Fiscal, DP e Contábil; cartões da Metalúrgica e da Rota Sul; tarefas `FIS`, `DP` e `CTB` | corrigir: é a tela com mais menções |
| CRM › Conversas | Metalúrgica (Fiscal, DP, Contábil), Rota Sul e Café Central; "Aqui é o atendimento do Contábil" | corrigir (WF-CRM) |
| CRM › Comunicados | "setor Fiscal"; pedidos `CTB-003`, `NFE-038`, `DP-009`, `FIS-010`; Metalúrgica | corrigir (WF-CRM) |
| CRM › Números | números de um setor só, do Fiscal e do DP; exemplos com a guia de DAS; Metalúrgica, Rota Sul e Carlos Menezes | corrigir (WF-CRM) |
| Interna › Conversas | canais Fiscal, Contábil e "Clientes e Societário"; mensagens sobre PGDAS-D, DCTFWeb e Metalúrgica | corrigir |
| Interna › Diretório | setores Contábil, DP, Fiscal e Societário | corrigir |
| Timesheet › Meu, Confirmações, Equipe | tarefas `FIS`, `DP`, `CTB` e `GES` da Metalúrgica e da Rota Sul; trabalho dos integrantes Fiscal e Contábil | corrigir |
| Timesheet › Rentabilidade | Metalúrgica, Rota Sul, Carlos Menezes; coluna Contábil | corrigir |
| Arquivos › Pastas e Recentes | pastas 388, 420, 602 e 615; guias, holerites e folha | corrigir |
| Config › Escritório | setores Fiscal, Contábil, DP e "Clientes e Societário" ativos | corrigir: devem aparecer desligados |
| Config › Usuários | esses setores nas pessoas | corrigir |
| Config › Armazenamento | os quatro clientes; "Fiscal (guias, recibos)", "Contábil (balancete, DRE)" | corrigir |
| Config › Integrantes | Fiscal, DP, Contábil e Societário ligados; regra e pedido de autonomia sobre o DAS | corrigir: devem aparecer desligados |
| Config › Conectores | Integra Contador (PGDAS-D, DAS, DCTFWeb) e eSocial | decidir: somem ou dizem que pedem o pacote |
| BPO › Rotinas da Padaria Pão Quente | "Enviar DAS", "Conferir eSocial" | certo: o BPO paga a guia que a contabilidade de fora gera |
| BPO › Entregas | "Contábil ou contador da empresa", "Fechamento ao setor Contábil" | ajustar a frase: aqui só existe o contador da empresa |
| BPO › Rentabilidade | DP, Fiscal e Contábil no trabalho entre escritórios; "Contábil Beta" | certo: é o serviço prestado ao contratante, e um nome |
| Financeiro › Contas a pagar e Conciliação | DAS do próprio escritório | certo |
| Financeiro › Visão geral, Conciliação e Caixa; Config › Escritório | "Contábil" no nome do escritório | certo |
| Config › Assinatura | Contábil | certo: é onde se contrata |
| Config › Tema | setores e números nos exemplos de marca | certo: é modelo |
| Config › Permissões | colunas dos setores e "Gestor · Contábil" | certo: é a matriz inteira |

Sem menção: CRM › Leads, Interna › Arquivos e as outras telas do BPO.

## Três causas, e não vinte telas

1. **Os setores e os integrantes não seguem o contratado.** Início, Interna, Config e Timesheet leem a lista inteira.
2. **As listas de exemplo citam clientes direto no arquivo** (tarefas, conversas, cartões, horas, pastas), sem passar
   por quem tem contrato no cenário. O Financeiro resolveu na semente: `noContratado` filtra ao trocar.
3. **Frases prontas** (sugestões do Assistente, exemplos de mensagem) têm o pacote no texto.

## A régua com os cenários

`regua-cenarios.patch` ensina a `app/scripts/ui-lab-qa.cjs` quatro variantes: `so_bpo`, `so_bpo::escuro`,
`so_contabil` e `so_contabil::escuro`. Ela troca o cenário pela Demonstração, como a pessoa faz, e para se a troca não
pegar. Também mede o app do cliente nessas variantes.

```
git apply docs/wireframe/cenarios-contratados/regua-cenarios.patch
cd app && URL_APP=http://localhost:6100/ node scripts/ui-lab-qa.cjs <pasta> --frente=telas \
  '--filtro=#/(financeiro|app)' --larguras=390,768,1024,1080,1440 \
  --variantes=so_bpo,so_bpo::escuro,so_contabil,so_contabil::escuro
```

No `38fe803b`, o Financeiro e o app deram 300 casos e 0 achados. A régua mede a interface, e não o texto: quem acusa
menção errada é a prova `fatura-unica`, que hoje cobre o Financeiro e o app.
