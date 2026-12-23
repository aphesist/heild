# Entrega WF-QA-A · Interface certa em todos os estados (Início, Painel, Tarefas, Timesheet e comunicação interna)

Branch `wf-qa-a`, criado de `origin/wireframe`, com o `wireframe` de 23/12 já trazido (validade de convite, regra do CNPJ e CRM de número único, PR 63). Sem migração e nada em nuvem.

## O que foi feito

### 1. Itens abertos do QA_INTERFACE

I-3 a I-6, P-1, P-4 a P-6, P-8 a P-10 e T-1 a T-4 fechados; o como de cada um está na tabela de [QA_INTERFACE.md](../QA_INTERFACE.md), seção 3, e o resumo na seção 8.

### 2. Volume

- Cenários de 0, 1, 3, 15, 50 e 200 itens para Timesheet, Tarefas e comunicação interna (`nucleo/semente/cenarios/`), com texto longo, texto sem espaço, valores extremos, datas vencidas e opcionais ausentes. Os do Financeiro e do BPO vieram da WF-QA-B.
- `ui-lab-qa.cjs` abre as telas de verdade com o cenário (`--variantes=cen:i50`) e entra em fichas, gavetas e subvisões.
- Listas com teto e "Ver todos (N)"; "Ver tudo" do widget só quando algo ficou de fora; o mês do Meu tempo arruma os cards conforme a quantidade.

### 3. Edição no lugar e "Editar painel"

- Sem gaveta de edição no grupo: ficha do cliente, captura de notas, resumo fiscal, digitação do Societário, lista mensal, documentos, prazo e responsável das tarefas, lançamento manual, configurações do Timesheet, tempos padrão, equivalências e integrante. O que segue em formulário, e por quê, está em [EDICAO_NO_LUGAR.md](../EDICAO_NO_LUGAR.md).
- Widgets por manipulação direta: mouse, toque longo, teclado, leitor de tela, menu e desfazer. No celular, pelo menu.

### 4. Kit

Seletor de hora, limpar na data e na competência, cor livre. Ficha no Lab e casos no `qa-edicao.cjs`.

### 5. Olho de designer

Prints de cada rota do grupo nas cinco larguras, claro e escuro, mais o Horizonte e o Membro. O que saiu daí e nenhum script acusava:

- botão Chat sobre o microfone e o "enviar" do Assistente (768 e 1024);
- carteira do Horizonte com "c4" no lugar do nome e linhas sem cliente;
- "0 vencidas" ao lado de uma obrigação "atrasada";
- "Lançar" fora da tela no celular;
- recusa do app do cliente aparecendo para a equipe quando o cliente respondia na simulação;
- 14 escolhas com o desenho do navegador, selo com ícone colado, faixa de captura em duas colunas, saúde da captura repetida, plural errado, filtros da Equipe com um sozinho na segunda linha;
- no Meu tempo, sessões simultâneas se cobriam e a régua do dia ia além da meia-noite; agora dividem a altura e a régua para às 24h;
- área de toque de um valor cobrindo o valor da linha de cima.

Duas regras novas no detector para isso não voltar: **controle coberto** e **dado cru**.

## Contagem

| Verificação | Casos | Antes | Depois |
| --- | --- | --- | --- |
| `ui-lab-qa.cjs`, telas do grupo (demo, horizonte, membro, escuro × 5 larguras) | 690 | 390 | 0 |
| `ui-lab-qa.cjs`, telas do grupo com 7 cenários de volume (390, 1024, 1440) | 720 | não havia | 8, um só problema, em componente compartilhado (pedido 7) |
| `ui-lab-qa.cjs`, Timesheet em volume e variantes, sem cliente escolhido | 349 | não havia | 0 |
| `ui-lab-qa.cjs`, widgets do Início e do Painel (390 e 1440) | 16.586 | não medido | 5, corrigidos e reconferidos em 276 casos, 0 |
| `ui-lab-qa.cjs`, Lab (com as fichas novas do CRM) | 2.855 | 67 no meio da trilha (partida não medida com este detector) | 0 |
| `qa-interface.cjs`, 25 rotas do grupo | 100 | 12 | 10, todos fim de coluna ou de grade (exceção aceita) |

"Antes" das telas é o build de partida medido com o detector de hoje, para a conta ser a mesma dos dois lados. Com o detector que existia no começo, a partida dava 0 em 500 casos: os 390 são 332 de `dado-cru`, 31 de sobreposição (a maior parte, controle coberto), 24 de vão e 3 fora do card, em boa parte coisas que ninguém media. Nenhum erro de JavaScript nas rodadas.

## Testes

No modo local, sem `.env.local`, no build com o `wireframe` já integrado (CRM de número único incluído):

- `npm run build` com as regras de rolagem e de raios, e typecheck: certos.
- Suíte completa verde: `fundacao-fumaca`, `s01` a `s10`, `s06b`, `s08a` a `s08d`, `s09b` (17 de 17), mais o `s05b` do CRM.
- `qa-edicao.cjs`: 258 casos, 0 com falha. `qa-grade.cjs`: tudo certo.

Depois da suíte só mudou a linha de certidões do Fiscal (uma classe); o `s03` foi repetido.

## Arquivos compartilhados tocados

| Arquivo | Por quê |
| --- | --- |
| `components/kit/valor-editavel/*`, `lab/fichas-edicao.tsx` | item 4 (autorizado) |
| `components/widgets/{grade,widget}.tsx`, `tipos.ts`, `index.css` | item 3, manipulação direta (autorizado); título inteiro e "Ver tudo" só quando precisa |
| `telas/Plataforma.tsx`, `telas/AssistenteTela.tsx`, `telas/TimeTela.tsx` | uma condição e o registro da altura do campo, para o Chat não cobrir o "enviar" |
| `ambiente/loja.tsx` | uma linha: status da conversa muda pelo sistema na resposta simulada |
| `dados/s02/colecao.ts` | semente só com clientes do escritório |
| `dados/timesheet-tempo.ts` | memória das contas do Timesheet |
| `nucleo/semente/cenario.ts`, `nucleo/semente/cenarios/*` | cenários de volume |
| `scripts/lib/{detector,rotas-qa}.cjs`, `ui-lab-qa.cjs`, `qa-edicao.cjs`, `qa-grade.cjs` (novo) | QA |
| `scripts/s06-timesheet.cjs`, `s06b-lancamento-manual.cjs` | seguem a tela nova (o valor se edita no lugar); nenhuma verificação saiu |

## O que falta (componente compartilhado, espera a coordenação)

Pedidos feitos durante a trilha, sem resposta até a entrega. Nenhum foi mexido.

| # | Onde | Problema | Recomendação |
| --- | --- | --- | --- |
| 1 | `components/ui/badge.tsx` (`Contador`) | "99+" quebra em duas linhas no sino e nos cartões | `whitespace-nowrap` e largura pelo conteúdo |
| 2 | `ambiente/fluxos.tsx` (`SincronizarRota`) | a gaveta fica aberta quando o endereço muda por fora | fechar quando o parâmetro some |
| 3 | `components/kit/linha-colunas.tsx` | colunas calculadas por linha desalinham com texto longo | `subgrid` |
| 4 | `components/ui/popover.tsx` | aviso (z-60) cobre o "Aplicar" do seletor (z-50) | seletor acima do aviso |
| 5 | `compostos/abas-segmentadas.tsx` | a aba ativa pode ficar fora da vista no celular e no tablet | rolar até a ativa ao abrir |
| 6 | `compostos/calendario.tsx` | semana em largura média parte palavras | vista de dia abaixo da largura mínima |
| 7 | `compostos/cartoes-chat.tsx` | "expira em…" longo empurra o cartão para fora (é o único achado que resta no volume) | deixar quebrar |
| 8 | `components/ui/formulario.tsx` (`Interruptor`) | desligado quase invisível no escuro | bolinha com contraste |
| 9 | `compostos/progresso-trabalho.tsx` | "Fiscal está fazendo: Co…" esconde o nome da tarefa no celular | duas linhas |
| 10 | `index.css` (alvo de 44 px no toque) | em botões de texto muito próximos, a área invisível de um cobre o vizinho; no grupo resolvi com respiro nas linhas | regra no PADRAO_DE_INTERFACE: linhas com ação têm 44 px no toque |

Recomendação: autorizar 1, 4, 5, 7, 8 e 9 (uma linha cada), escrever a regra do 10 e deixar 2, 3 e 6 para depois.

Também ficam para outra trilha: gavetas de Alçadas e NFS-e do escritório (Financeiro).

## Como testar

```bash
cd app
npm run build && npx vite preview --port 6300 --strictPort
export URL_APP=http://localhost:6300/ NODE_PATH=$(npm root -g)
node scripts/ui-lab-qa.cjs /tmp/qa --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --variantes=demo,horizonte,membro,escuro
node scripts/ui-lab-qa.cjs /tmp/qa-vol --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --larguras=390,1024,1440 --variantes=cen:i0,cen:i1,cen:i3,cen:i15.tl.ve.dv.oa,cen:i15.ts:escuro,cen:i50,cen:i200.tl.ve.dv.oa
node scripts/qa-edicao.cjs
node scripts/qa-grade.cjs
```
