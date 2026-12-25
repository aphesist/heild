# QA de interface: o que fica para as sessões de tela

**15/11/2026 · versão 2 · direção de design de interface (branch `wf-design-stunning`).** Revisão do QA de UI/UX depois da direção visual (`DIRECAO_VISUAL.md`) e do padrão de interface versão 2 (`PADRAO_DE_INTERFACE.md`). A versão 1 (branch `wf-qa-padrao`) fechava os vãos da grade esticando widgets; esta tira o esticamento, faz o tamanho vir do conteúdo e da tarefa e lista o que sobra por grupo de telas, para virar uma sessão por grupo.

- **Prints:** gerados por `URL_APP=http://localhost:6300/ node scripts/qa-interface.cjs <pasta>` (não vão para o git). O nome é a rota e a largura: `painel_contabil_cliente_todos--1440.png` é `#/painel/contabil?cliente=todos` em 1440. O `qa-interface.json` da mesma pasta tem cada achado.
- **Prioridade:** **A** atrapalha o uso ou quebra a regra do padrão (vaza, corta, rola de lado, buraco grande); **B** organização ou proporção ruim, mas usável; **C** acabamento.
- **Item resolvido pela base** fica riscado na tabela do grupo, com o porquê, para a sessão não refazer.

## 1. O que a base resolve agora (versão 2)

| Antes (versão 1) | Agora | Onde |
| --- | --- | --- |
| A grade fechava vão esticando o vizinho (para o lado e para baixo); o card ganhava altura sem ganhar conteúdo (Implantações 60% vazio, Fila de assinatura vazia em G, Atrasos e riscos, Pré-requisitos, Regras e Ações esticados) | O tamanho dá a largura e o teto; a altura é a que o conteúdo pede, medida em módulos de 4px; nenhum widget estica para fechar vão | `arranjar` e `useAlturas` (`components/widgets/tipos.ts`, `grade.tsx`) |
| Buraco evitado só pela ordem fixa do arranjo padrão | Empacotamento na ordem com janela de três: vai primeiro, entre o próximo e os dois seguintes, o que deixa menos buraco; quem tem mais conteúdo que o teto desce para o espaço livre abaixo; acerto de fundo de até meia célula | `empacotar`, `tipos.ts` |
| Kanban e calendário na largura inteira por regra fixa (`larguraTotal`) | Largura pela `larguraMinima` do conteúdo (kanban de quatro etapas: 64rem; semana: 66rem): inteira até 1152px, e no ultrawide sobra lugar ao lado | `widgets-inicio.tsx`, `painel/contabil.tsx` |
| Etapa do kanban com um cartão virava coluna afundada da altura da maior | Coluna da altura do que carrega; etapa vazia diz "Nada nesta etapa · arraste para cá"; raios aninhados | `Quadro` (`components/kit/ordenavel.tsx`) |
| Título do P cortado ("Conversas sem respo…") e ícone empurrado para cima do título | Ícone e título numa linha; no P o título vai a duas linhas | `widget.tsx` |
| Códigos do mapa (`CTB-026; D-21`) em mono ao lado de todo título | Só ao passar o mouse ou com foco no card, e no `title` | `widget.tsx` |
| Ícones em duotone e raios soltos (`rounded-[24px]`, `14px`, `18px`) nos componentes base | Phosphor regular; `rounded-cartao` (20), `rounded-campo` (24), `rounded-xl` (diálogo), `rounded-lg`, `rounded-md`, `rounded-sm` | `components/` (tokens novos em `index.css`, proporcionais ao raio do tema) |
| Faixa que rola de lado sem avisar (abas do Painel no celular, kanban) | A borda esmaece 24px quando há mais conteúdo daquele lado (`esmaecer-lados`) | `index.css`, `lib/esmaecer-rolagem.ts`, `AbasSegmentadas`, `Quadro` |
| Tabela sem números tabulares e com cabeçalho em 500 | `tabular-nums` na tabela inteira, cabeçalho no estilo rótulo (12/400) com borda de base | `telas/painel/Tabela.tsx` |
| Estados com ícone duotone e esqueleto/girador animando com movimento reduzido | Ícone regular, título equilibrado, nada anima com movimento reduzido | `components/kit/estados.tsx` |
| Abas do kit (`TabsList`) com a pílula em `background` e `shadow-sm` | Trilho rebaixado com `inset-shadow-trilho`, pílula `raised` com `shadow-pilula` | `components/ui/tabs.tsx` |
| QA contava a sobra da última faixa como buraco | Buraco no meio é célula vazia com widget embaixo; vão sob card na grade de widgets conta acima de uma célula | `scripts/qa-interface.cjs` |

O que a versão 1 já resolvia (e continua): sem rolagem lateral no celular, alvo de toque de 44px, botão que quebra o rótulo, cabeçalho que desce a ação, margem de 16px, `md:pb-24` sob o botão Chat, estados vazios centralizados.

## 2. Contagem do script (antes → depois)

Na seção 4. Em resumo: os widgets com mais da metade vazia somem (21 a 24 por largura → 0), nada sobra de célula vazia no meio da grade de widgets, e o que fica em `buraco` é quase todo fora da grade de widgets (colunas e cards esticados das telas com `Caixa`), que é trabalho de cada grupo (seção 3).

## 3. Por grupo de telas

Cada linha: tela, problema, print, correção, prioridade. Os prints são do `qa-interface.cjs` na versão deste branch.

### Comum a todos os grupos (cada sessão no seu arquivo)

| # | Problema | Onde | Correção | Prior. |
| --- | --- | --- | --- | --- |
| X-1 | Raios soltos fora dos componentes base | `rounded-[NNpx]`: painel 90, cliente 89, crm 72, bpo 53, timesheet 36, config 35, interna 30, financeiro 27, inicio 12, arquivos 4 | Cartão/caixa → `rounded-cartao`; bloco dentro do cartão → `rounded-lg`; item, miniatura e campo pequeno → `rounded-md`/`rounded-sm`; diálogo e gaveta → `rounded-xl` (forma.md: o de dentro menor que o de fora) | C |
| X-2 | Ícones em duotone nas telas | bpo 9, config 7, painel 5, crm 2, timesheet 2, financeiro 2, interna 1 (`grep -rn 'weight="duotone"' src/telas`) | Tirar o `weight` (Phosphor regular) | C |
| X-3 | Card esticado e coluna com vão fora da grade de widgets | ver os grupos | Padrão, seção 5 "Fora da grade de widgets": pilha na coluna curta, `items-start` com vizinho embaixo, lateral `sticky`, ou masonry consciente | A/B |
| X-4 | Widget "Ações" com três formas de botão (pílula, cartão com contorno, cartão rebaixado) | todas as abas do Painel, `painel_*--1440.png` | Uma forma só: linha de ação (ícone, verbo + objeto, contagem à direita, "executar/preparar/com aprovação" como selo); aceitar M e L | B |

### Início (S01)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| ~~I-1~~ | ~~Implantações em G com 2 linhas: 64% vazio~~ | — | Resolvido pela base: a altura segue o conteúdo | — |
| ~~I-2~~ | ~~KPIs P com título truncado~~ | — | Resolvido pela base: título do P em duas linhas | — |
| ~~I-3~~ | ~~Time (chat): bolha com "Enviar ao cliente" e anexos estoura a largura no celular~~ | — | Conferido em 390: cartão de documento e ações cabem na bolha | — |
| ~~I-4~~ | ~~Toasts empilhados (até 2) cobrem ~25% da tela no celular e o campo de resposta no CRM em 1024~~ | — | Um aviso por vez no celular, acima do menu e do campo (`--desvio-campo`); na WF-QA-A o Assistente e o Time também registram o campo | — |
| ~~I-5~~ | ~~Visão geral em 1024 e 768: a Linha do tempo termina 216px acima do Time agora (fim desalinhado)~~ | — | Feito na UI-1 e conferido: fim das colunas alinhado em 1024 e 768 | — |
| ~~I-6~~ | ~~Prazos (M) desce para depois do calendário em 1024 (a grade evita o vão ao lado do calendário)~~ | — | Feito na UI-1 e conferido: Prazos no topo em 4 e 6 colunas | — |

### Painel A/B/C (S02, S03, S04)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| ~~P-1~~ | ~~Ações: altura já segue o conteúdo; falta a forma única e os tamanhos M e L~~ | — | Forma única: linha de ação com ícone, verbo e selo. Um tamanho só (G), porque a altura segue a lista e em M os selos quebrariam | — |
| ~~P-2~~ | ~~Widgets G com pouco conteúdo de exemplo (Clientes por estado, Campanha do IRPF, Fila de assinatura…)~~ | — | Resolvido pela base: o card tem a altura do conteúdo, estado vazio em uma célula | — |
| ~~P-3~~ | ~~Celular: XL de lista com 600px e 35–40% ocupado~~ | — | Resolvido pela base | — |
| ~~P-4~~ | ~~Gestão: "Moldes das trilhas" com coluna esticada e 125px vazios dentro de Processos~~ | — | Moldes das trilhas numa linha só no topo de Processos, com a lista à vista ao escolher | — |
| ~~P-5~~ | ~~DP com cliente: selo "4 dias · S-2200 até 22/11" vaza do card no celular; campo "Empregado do termo" com 40px de largura no tablet~~ | — | Selo que desce de linha e campo na largura do card abaixo de `md` | — |
| ~~P-6~~ | ~~Obrigações: matriz obrigação × cliente com 7+ colunas em G~~ | — | Semana da carteira em XL, com rolagem lateral esmaecida quando há mais de sete obrigações | — |
| ~~P-7~~ | ~~Abas do Painel rolam de lado no celular sem indicar~~ | — | Resolvido pela base: borda esmaecida (`esmaecer-lados`) | — |
| ~~P-8~~ | ~~Kanban no celular dentro do card (cartão sobre coluna sobre widget); colunas de ~250px~~ | — | Mantido o quadro com colunas de toque inteiras e a borda esmaecida; o cartão move com toque longo, mouse ou teclado | — |
| ~~P-9~~ | ~~Fim desalinhado (sobra de mais de uma célula na última faixa)~~ | — | Ordem de `padroes.ts` revista em Gestão, DP e Societário | — |
| ~~P-10~~ | ~~"Pedir ao <integrante>" em M corta as sugestões (passa do teto)~~ | — | "Pedir ao integrante" em G | — |

### CRM e comunicação interna (S05)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| C-1 | Conversas em 768: botão "Enviar" vaza 67px do campo de resposta | `crm_conversas--768.png` | Barra do campo com `flex-wrap` ou ícones recolhidos em "mais" abaixo de 900px | A |
| C-2 | Conversas em 1024: botão Chat flutuante cobre a última mensagem; o toast cobre o campo | `crm_conversas--1024.png` | `GavetaChat acima` também em 1024 e no toast | A |
| C-3 | Leads (quadro próprio, fora do `Quadro` do kit): muitas etapas pedem rolagem lateral em 1024, sem borda esmaecida | `crm_leads--1024.png` | Usar o `Quadro` do kit (colunas da altura do conteúdo, etapa vazia, `esmaecer-lados`); recolher "Perdido" e "Implantação" em colunas estreitas com contagem | B |
| C-4 | Comunicados: cabeçalho do envio aperta código, data e dois botões numa linha | `crm_comunicados--390.png` | Ações em linha própria no celular | C |
| C-5 | Conversas internas: aviso de primeiro uso cobre a tela (esperado na primeira visita) | `interna_conversas--1024.png` | Nada; só registrar que o aviso não volta depois de "Entendi" | C |

### Timesheet (S06)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| ~~T-1~~ | ~~Meu tempo: a coluna larga acaba em ~690px e a lateral vai até ~1360px: 671px de vão sob "Onde foi o meu dia" (1440 e 1024)~~ | — | Conferido: integrantes na coluna larga | — |
| ~~T-2~~ | ~~Confirmações: 420px vazios sob a lista do dia~~ | — | Conferido: lateral presa ao topo ao rolar | — |
| ~~T-3~~ | ~~Equipe e Rentabilidade em 1024: tudo em uma coluna, gráfico de 3 barras com 600px~~ | — | Conferido em 1024: gráfico ao lado do porquê; filtros em linhas equilibradas | — |
| ~~T-4~~ | ~~"Lançar tempo" três vezes na mesma tela (cabeçalho, card "Lançar tempo à mão" e o botão dele)~~ | — | Conferido: um "Lançar tempo" só, no cabeçalho; "Repetir os de ontem" no topo da gaveta | — |

### Financeiro (S07)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| F-1 | Cobranças: "Quem está devendo?" esticado com 163px vazios ao lado da régua; em 1024, "Pede sua aprovação" com 102px vazios | `financeiro_cobranca--1440.png`, `--1024.png` | Régua e devedores em pilha na coluna estreita, ou régua em faixa horizontal acima. **Feito (WF-QA-B):** Duas pilhas (Devedores e Régua; Recebimentos sem cobrança e Notas); no Lote, a aprovação fica acima do que mudou até 1280px. | B |
| F-2 | Resultado: "Orçado × realizado" (desligado) esticado com 212px vazios (268px em 1024, e "Cenários de caixa" 216px) | `financeiro_resultado--1440.png` | Card desligado em estado vazio compacto e "Cenários" ao lado; `items-start`. **Feito (WF-QA-B):** Duas pilhas; o desligado vira estado vazio compacto; tabela com horas e valores alinhados à direita. | B |
| F-3 | Conciliação em 768: KPI "R$ 154.730" vaza do card; página rola 7px de lado | `financeiro_conciliacao--768.png` | KPIs em `grid-cols-2` até `lg`; número em `text-xl` abaixo de `lg` | A |
| F-4 | Visão geral: "Precisa de você" e "Receita por setor" esticados até a altura do vizinho | `financeiro_visao--1440.png` | Segunda linha `items-start`, ou "Receita por setor" em pilha com "Vencidas por idade". **Feito (WF-QA-B):** Duas pilhas, sem card esticado até o vizinho. | C |

### BPO: visão, operação, aprovações e gestão (S08a a S08d)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| B-1 | Rotinas com empresa: calendário com 5 colunas de ~60px no celular, texto truncado em 4 letras | `bpo_rotinas_cliente_c2--390.png` | No celular, calendário em lista por dia. **Feito (WF-QA-B):** No celular, o dia mostra a contagem e a lista abre no toque. | A |
| B-2 | Rotinas: checklist em três colunas com alturas diferentes (156px vazios em 1440, 248px em 768) | `bpo_rotinas_cliente_c2--768.png` | Colunas em pilha abaixo de `lg`; acima, `items-start`. **Feito (WF-QA-B):** Três pilhas a partir de 1024px; uma coluna abaixo. | B |
| B-3 | Entregas e SLA em 1024: nome do relatório quebra em 4 linhas ao lado de dois botões | `bpo_entregas_cliente_todos--1024.png` | Uma coluna até `xl`; botões abaixo do nome. **Feito (WF-QA-B):** Uma coluna até 1280px; botões abaixo do nome. | B |
| B-4 | Configuração: card "Contas a Receber" esticado com 240–340px vazios | `bpo_configuracao_cliente_todos--1440.png` | Grade 2×2 com `items-start` e conteúdo equivalente, ou masonry consciente. **Feito (WF-QA-B):** Pilhas com a altura do conteúdo. | B |
| B-5 | Configuração: controles deslizantes sem rótulo associado | `bpo_configuracao_cliente_todos--390.png` | `label htmlFor` ou `aria-label`. **Feito (WF-QA-B):** Cada controle tem o nome do valor que muda. | B |
| B-6 | Visão geral em 1024: "Precisa de decisão" esticado com 324px vazios | `bpo_visao_cliente_todos--1024.png` | Lista de decisões com altura natural e "Por analista" abaixo, na mesma coluna. **Feito (WF-QA-B):** Decisões na altura do conteúdo, com "Por analista" na mesma pilha. | B |
| B-7 | Aprovações com empresa em 1024: card "Contas a Pagar" com 84px de vão embaixo | `bpo_aprovacoes_cliente_c2--1024.png` | `items-start` na faixa de resumo ou cards com a mesma estrutura. **Feito (WF-QA-B):** Faixa de resumo na altura do conteúdo; lotes em colunas empilhadas (`Colunas`). | C |

### Arquivos e Configurações (S09)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| A-1 | Arquivos › Pastas: conteúdo da pasta esticado à altura da árvore (313px vazios) | `arquivos_pastas--1440.png` | Árvore com rolagem própria (`max-h-[70vh]`), conteúdo com altura natural (`items-start`) | B |
| A-2 | Armazenamento: "Raio-X do Drive" esticado com 422px vazios (486px em 1024) | `config_armazenamento--1440.png` | Raio-X em largura inteira abaixo, ou os dois cards em pilha | B |
| A-3 | Permissões: "Nunca liberável" esticado com ~390px vazios ao lado da matriz | `config_permissoes--1440.png` | "Nunca liberável" em faixa acima da matriz | B |
| A-4 | Tema em 1024: e-mail do escritório vaza 25px do card; nomes dos integrantes truncados em chips de ~80px | `config_tema--1024.png` | `break-all` no e-mail; grade de 2 colunas até `xl` | B |
| A-5 | Integrantes: coluna "Clientes-piloto" com 108px vazios | `config_integrantes--1440.png` | Pilha única abaixo de `xl` | C |
| A-6 | Configurações no celular são só leitura (decidido); conferir que nenhum campo aparece editável | `config_usuarios--390.png` | Nada; teste por tela | C |

### App do cliente (S10)

| # | Problema | Print | Correção proposta | Prior. |
| --- | --- | --- | --- | --- |
| K-1 | Atalhos do Início ("Certidões", "Recalcular guia"…) cortados na borda direita sem indicar que rolam | `app_inicio--390.png` | Pôr `esmaecer-lados` na faixa (`cliente/inicio.tsx`, `cliente/pecas.tsx`, `cliente/servicos.tsx`: os `div` com `overflow-x-auto`) | C |
| K-2 | Documentos e Financeiro: rodapé do card colado ao menu inferior | `app_documentos--390.png` | `pb` extra igual à altura do menu inferior na área de rolagem | C |

## 4. Contagem do script

Números de `qa-interface.cjs` (67 rotas por largura). **Antes** é a versão de partida deste branch (`wireframe`, e5732a7, que já trazia a versão 1 do QA); **depois** é este branch. As duas colunas foram medidas com o script deste branch (buraco no meio = célula vazia com widget embaixo; vão sob card na grade de widgets acima de uma célula). Com o script antigo, o antes dá os mesmos números (a grade esticada não tinha sobra na última faixa). A categoria `toque` só é medida em 768 e 390.

| Largura | Rolagem | Texto | Toque | Vazio | Buraco | Total |
| --- | --- | --- | --- | --- | --- | --- |
| 1440 | 0 → 0 | 0 → 0 | — | 21 → 0 | 12 → 16 | 33 → 16 |
| 1024 | 0 → 0 | 1 → 1 | — | 24 → 0 | 13 → 15 | 38 → 16 |
| 768 | 1 → 1 | 2 → 2 | 1 → 1 | 20 → 0 | 5 → 7 | 29 → 11 |
| 390 | 0 → 0 | 0 → 0 | 0 → 0 | 20 → 0 | 0 → 0 | 20 → 0 |

- **`vazio` zera:** nenhum widget fica com mais da metade do corpo vazio, em nenhuma largura. Era o que o esticamento produzia.
- **`buraco` sobe um pouco, e o que sobe é visível de propósito.** Os 12 de 1440 do antes eram todos fora da grade de widgets; o vão da grade ficava escondido dentro dos cards esticados (era o `vazio`). Depois, os mesmos 12 continuam, nenhum achado é célula vazia no meio da grade de widgets, e entram quatro fins desalinhados de mais de uma célula na última faixa (P-9), que a ordem do arranjo padrão corrige. Por tipo: (a) fora da grade de widgets, colunas e cards esticados das telas com `Caixa` (T-1, T-2, F-1, F-2, F-4, B-2, B-4, B-6, B-7, A-1 a A-3, A-5), que a base não mexe porque cada tela tem sua composição; (b) na grade de widgets, os fins desalinhados (I-5, P-9); (c) P-4, um vão dentro de um widget.
- **`texto`, `rolagem` e `toque` restantes:** A-4 (1024), C-1 e F-3 (768) e o campo de P-5 (768), todos por tela.

## 5. Sessão UI-1 (Início, Painel, CRM e interna): pausada

**15/11/2026.** Pausada a pedido do coordenador (o dono decidiu fazer antes o UI Lab com a componentização). O que ficou neste branch (`wf-ui-1`), sem PR:

- **Contagem de partida nas 26 rotas do grupo** (`qa-interface.cjs`, filtro `^#/(inicio|painel|crm|interna)`): 1440 → 6, 1024 → 2, 768 → 7, 390 → 0 (15 no total). Os achados: I-5 (768 e 1024), P-9 (DP carteira, Societário com cliente, Gestão), P-4 (Moldes das trilhas, 96 a 125px), P-5 (campo "Empregado do termo" 40×44 em 768), C-1 ("Enviar" vaza 67px em 768) e o botão "Fechar notificação" do toast com 43×43 em 768.
- **Feito, conferido na grade:** I-5 e I-6 (`inicio/widgets-inicio.tsx`): Prazos antes dos indicadores, no topo em 4 e 6 colunas (em 4: Prazos, Atrasadas e Vence hoje em cima; Entregues e Conversas abaixo do calendário); Linha do tempo antes de Pendências, o que alinha o fim das colunas em 1024 e 768. Vale também para o papel Gestor.
- **Feito, sem conferir:** P-9 (`painel/padroes.ts`): Gestão com `relatorios:M` antes de `fase3`; DP carteira com `relatorios:M` antes de `acoes`. Falta medir em 1440 e 1024 (e Societário com cliente e P-10 não foram mexidos).
- **Descoberto:** em 1024 o campo de resposta do CRM › Conversas tem mais de 160px de altura, então o botão Chat com `acima` (`bottom-40`) o cobre (C-2). Em `Toasts` (`ambiente/interface.tsx`), o contêiner fica em `bottom-4` (celular `bottom-20`) sem saber do campo, e mostra todas as notificações da fila (I-4).
- **Proposta aprovada pelo coordenador, para o Lab** (mudança em componente compartilhado): (1) `Toasts` mostra só a mais nova no celular (< 640) e fica em `bottom: calc(var(--desvio-campo, 0px) + 1rem)` (no celular, somado aos 80px acima do menu inferior); (2) `--desvio-campo` é posta no `documentElement` pela tela com campo de escrever no canto (CRM › Conversas), medida por ResizeObserver, sem salto ao medir, removida ao desmontar e ao trocar de rota; (3) `GavetaChat acima` usa o mesmo `calc` no lugar de `bottom-36 sm:bottom-40`, e a lista de mensagens ganha `pb` da altura do botão. O botão Chat não some no CRM (decisão de coordenação). Respeitar movimento reduzido.

## 6. Sessão UI-2 (Timesheet, Financeiro, BPO): pausada

**15/11/2026 · branch `wf-ui-2`.** Pausada a pedido do coordenador: antes das correções por tela vem o UI Lab (componentes em todos os estados). Estado até a pausa:

**Feito (commits neste branch):**

- **X-1 e X-2** em `telas/timesheet`, `telas/financeiro` e `telas/bpo`: nenhum `rounded-[NNpx]` e nenhum `weight="duotone"`. Regra usada: 20px → `rounded-cartao`; diálogo 24px → `rounded-xl`; bloco 14 a 18px → `rounded-lg`; item 10 a 12px → `rounded-md`; 6px → `rounded-sm`; amostra e barra de gráfico 3 a 4px → `rounded-xs` (o token pequeno do Tailwind, que não está na escala do tema: decidir no UI Lab se fica ou se pede token ao design system).
- **F-3:** KPIs do Financeiro (Visão, Cobranças, Conciliação, Resultado) em `grid-cols-2 md:grid-cols-3 lg:grid-cols-5`: o "R$ 154.730" não vaza mais em 768. O `Numero` (compartilhado) não foi tocado.
- **T-1:** "O que os meus integrantes fizeram" saiu da lateral para a coluna larga, sob o dia (números em 4 colunas, lista em 2); a lateral fica com Cronômetro, Extensão e Contestações, `lg:sticky lg:top-0 lg:self-start`.
- **T-2:** lateral das Confirmações `lg:sticky lg:top-0 lg:self-start`.
- **T-3:** Equipe: "A captura está melhorando?" ao lado de "Por que a cobertura não é maior?" de `lg` a `xl`. Rentabilidade: "De onde vem o custo?" e "Em que setores" lado a lado de `lg` a `xl`.
- **T-4:** "Lançar tempo" uma vez só, no cabeçalho de Meu tempo (abre a gaveta). O card da lateral virou "Cronômetro" (só iniciar e parar); a "Semana manual" perdeu o botão "Lançar" do cabeçalho (os `+` por dia continuam).

**Não feito nesta sessão (fechado depois pela WF-QA-B, seção 8):**

- **F-1, F-2, F-4** (desenhado, não aplicado): Cobranças em duas pilhas `items-start` (Devedores + Régua | Recebimentos sem cobrança + Notas) e, no Lote, abaixo de `xl` o cartão de aprovação em cima (`order-first`) e o "O que mudou" embaixo; Resultado em duas pilhas (Fechamento, Orçado × realizado, Repasse | Custo-hora, Sócios, Cenários); Visão geral em duas pilhas (Precisa de você + Clientes que pedem atenção | Caixa 90 dias, Vencidas por idade, Receita por setor), sem o `flex-1` de "Vencidas por idade".
- **B-1 a B-7:** não começados. Contagem do `qa-interface.cjs` nas rotas do grupo antes de tudo: 1440 = 4 buracos; 1024 = 8 buracos; 768 = 1 rolagem, 1 texto, 3 buracos; 390 = 0. Achados do BPO: Rotinas c2 (colunas do checklist com 136 a 248px vazios), Configuração (Contas a Receber esticado, 240 a 340px), Visão 1024 (Precisa de decisão, 324px), Aprovações c2 1024 (Contas a Pagar, 84px).
- O script não pega T-1 (vão sob a coluna larga, ao lado de uma lateral mais alta): confira no print.
- Padrão que se repete e pede componente no UI Lab: "duas colunas de `Caixa` com alturas diferentes" (Timesheet, Financeiro, BPO). Um componente de página com duas pilhas e lateral opcional `sticky` resolveria F-1, F-2, F-4, B-2, B-4, B-6 de uma vez.
- Não rodados ainda: build, suíte completa e prints de depois.

## 7. Sessão UI-3 (S09, S09b e S10): pausada em 15/11/2026

Parada a pedido do coordenador (a abordagem mudou para um UI Lab de componentes antes das correções por tela). Branch `wf-ui-3`, sem PR. O que já está feito, em três commits:

| Item | Situação | O que mudou |
| --- | --- | --- |
| X-1 | feito nas telas do grupo | 139 raios soltos viraram tokens em `telas/config`, `telas/arquivos`, `ArquivosTela` e `cliente/`: bloco no cartão `rounded-lg`, item `rounded-md`, miniatura `rounded-sm`, cartão `rounded-cartao`, diálogo e folha `rounded-xl`. Ficaram dois, de propósito: a moldura do aparelho em `MolduraCliente.tsx` (`rounded-[48px]` e `[40px]`), que desenha o celular e não é forma da marca |
| X-2 | feito | 10 duotone tirados; o sino do app do cliente fica regular no inativo e preenchido no ativo (proposta 5) |
| A-1 | parcial (fechado na onda 2, seção 9) | Pastas: grade `lg:items-start`, a árvore rola por dentro e fica presa ao topo (`lg:sticky`), a pasta aberta tem altura natural (saiu o `min-h-[24rem]`). O QA ainda acusa 313px sob a pasta aberta, ao lado da árvore alta (18 linhas): falta decidir se a árvore fica mais curta ou se a pasta mostra os arquivos dela |
| A-2 | feito | Armazenamento: Raio-X virou faixa compacta (estado à esquerda, Dicionário e Rodar à direita) e a Manutenção vem embaixo com a altura da lista. Funciona com Drive, OneDrive, Dropbox, Box e servidor local (o texto e o selo vêm do conector) |
| A-3 | feito | Permissões: "Nunca liberável" em faixa de selos antes da matriz; a nota do "Simular" foi para dentro da matriz; Regras por papel em largura inteira (papel à esquerda, o que vê à direita) |
| A-4 | feito | Tema: nome e e-mail do remetente em linhas próprias, o e-mail com `break-all`; integrantes padrão em 2 colunas de `lg` até `largo` |
| A-5 | feito | Integrantes: Clientes-piloto e Modo simulação lado a lado (mesma altura); Liberação no atendimento embaixo, em largura inteira |
| A-6 | não conferido (conferido na onda 2, seção 9) | — |
| K-1 | feito | Atalhos e chips do app (`inicio.tsx`, `pecas.tsx`, `servicos.tsx`) com `esmaecer-lados`, sem barra e com encaixe (`snap-x`, `snap-start`) |
| K-2 | feito | A rolagem e o aviso numa camada acima do menu inferior (o aviso deixou de cobrir o menu) e 32px de respiro no fim da lista; ritmo de 16px entre cards (`gap-4`) e `p-4` / `gap-3` no `Bloco` do app |
| X-3 | junto com A-1 a A-5 | — |

**qa-interface, só nas rotas do grupo (18 por largura):** antes 4 / 4 / 0 / 0 (1440 / 1024 / 768 / 390), depois 1 / 1 / 0 / 0. O que sobra é o A-1 acima.

**Não rodado ainda:** `npm run build` e a suíte (s09, s09b, s10 e as outras). O typecheck (`tsc -b`) está limpo. Nada foi registrado no DECISOES.md.

**O que descobri e pode ir para o UI Lab:** o `Bloco` do app do cliente tinha padding e espaço diferentes da `Caixa` (p-3.5 e gap-2); o aviso do app ficava em cima do menu inferior; as faixas de chips do app não usavam o padrão de faixa que rola de lado; os diálogos das telas usavam 20, 24 e 28px para o mesmo papel. Esses quatro valem como componente (cartão do app, aviso, faixa de chips, diálogo) e não como correção por tela.

## 8. Sessão WF-QA-B (Financeiro e BPO): concluída

Pastas `telas/financeiro` e `telas/bpo`. O que mudou em cada item da seção 3 está na própria linha ("Feito (WF-QA-B)"); as decisões, no `DECISOES.md`.

**A régua mudou no meio do caminho.** O `ui-lab-qa.cjs` só via o que cabia na janela. Agora mede também com a página inteira aberta (achado com `dobra: true`), e o `texto-espremido` vale para qualquer arranjo. Por isso o "antes" foi medido de novo com a régua nova, no código de partida.

| `ui-lab-qa.cjs`, rotas do Financeiro e do BPO, cinco larguras | Casos | Antes | Depois |
| --- | --- | --- | --- |
| Escritório completo, claro | 195 | 15 | 0 |
| Escritório completo, escuro | 195 | 15 | 0 |
| Escritório pequeno (Horizonte) | 100 | 0 | 0 |
| Membro | 100 | 0 | 0 |
| Cenário 0 itens | 100 | não medido | 0 |
| Cenário 1 item | 190 | não medido | 0 |
| Cenário 3 itens | 190 | não medido | 0 |
| Cenário 15 itens, texto longo, opcionais vazios | 190 | não medido | 0 |
| Cenário 15 itens, texto sem espaço, valores extremos, escuro | 190 | não medido | 0 |
| Cenário 50 itens | 190 | não medido | 0 |
| Cenário 200 itens | 190 | não medido | 0 (os 9 da rodada anterior eram avisos medidos no meio da animação; a régua agora espera) |

| `qa-interface.cjs`, mesmas rotas | 1440 | 1024 | 768 | 390 |
| --- | --- | --- | --- | --- |
| Antes | 9 vãos | 16 vãos | 43 toques e 4 vãos | 37 toques |
| Depois | 0 | 0 | 0 | 0 |

Parte da queda é da régua: o `qa-interface.cjs` passou a ler a área de toque de 44px do valor editável (já existia e ele não via) e a aceitar o fim desigual das colunas empilhadas (`data-pilha`), como o `ui-lab-qa.cjs` já fazia.

`qa-edicao.cjs`: 258 casos, 0 falhas. Frente do Lab: 2.305 casos, 55 achados, os mesmos 55 do código de partida nas mesmas fichas, todos de componente compartilhado: Central de aprovações (45 vãos), `BarraUso` na ficha da Caixa (8 textos espremidos) e "Responsável:" na ficha das Tarefas (2). Não mexi neles.

**Defeito de volume achado pelo QA.** Nos cenários, o trabalho em andamento perdia o próprio id (no clone ou no eixo de texto) e "terminava" a cada 400 ms, para sempre: a tela parada gastava um núcleo inteiro. Corrigido em `semente/cenario.ts`, com teste (`qa-financeiro-bpo.cjs --so=parado`). Só acontecia nos escritórios de cenário.

**O que só o olho pegou.** No escritório sem contratos, o gráfico do Fluxo de caixa era um retângulo em branco com os meses. Nenhuma regra do detector acusa gráfico vazio.

## 9. WF-QA-C (onda 2): Arquivos, Configurações, implantação e app do cliente

Branch `wf-qa-c`. O que entrou da UI-3 no `wireframe` (X-1, X-2, A-2 a A-5, K-1, K-2) foi conferido nas telas. O que faltava:

| Item | Situação | O que mudou |
| --- | --- | --- |
| A-1 | feito | Pastas: a árvore tem a altura do que lista (rola por dentro quando passa da tela) e a pasta que só tem subpastas mostra os "Últimos nas pastas de dentro", com o caminho de cada arquivo. Abaixo de `lg`, a árvore dá lugar ao seletor "Pasta de" |
| A-6 | feito | No celular, Configurações é só leitura de verdade: valor sem sublinhado e sem toque, botão e interruptor apagados; o que é só consulta (filtros, "Ver todos", ver arquivos, baixar fatura, ver sessões, simular) e o modo claro/escuro das cores continuam. O teste é o `s09d` |
| Volume | feito | `cen:<nome>` abre o app real com 0 a 200 itens, nomes e valores extremos, conectores e armazenamento em cada estado. Toda lista longa do grupo tem teto e "Ver todos" |
| Edição no lugar | feito | Ver [EDICAO_NO_LUGAR.md](EDICAO_NO_LUGAR.md) |

Defeitos achados no caminho e corrigidos: no celular, sair de Arquivos para Configurações pelo endereço voltava para Recentes; a aba ativa ficava fora da faixa de abas; "Resposta de undefined" em aviso automático do app; cor de atenção do tema diferente da usada de fato; nomes de documento espremidos no farol de abertura; "1 dias"; integrante do BPO sem o nome do setor; faixa "Vendo como" quebrada no celular; Membro sem acesso a Configurações ficando no Início com os botões mortos pela trava; pagamento em lote do app renderizando sem parar; tela travada com o banco cheio.

### Contagens (antes → depois)

| Medição | Antes (`wireframe` de partida) | Depois |
| --- | --- | --- |
| `ui-lab-qa`, telas do grupo (280 casos: 5 larguras; demo, horizonte, membro, escuro) | 0 achados | 0 achados, 0 erros de JavaScript |
| `ui-lab-qa`, Lab | 2.124 casos, 51 achados | 3.525 casos, 122 achados, nenhum só deste branch (o `wireframe` 00088c3 sozinho: 124) |
| `qa-interface`, 18 rotas (1440 / 1024 / 768 / 390) | 2 / 2 / 107 / 0 | 0 / 0 / 0 / 0 |
| `qa-edicao` | — | 258 casos, 0 com falha |
| Cenários `i0`, `i3`, `i15.tl.ve`, `i50.tl`, `i50.ts` (escuro) e `i200`, 300 casos | 30 achados nos de 3 e 50 itens | 0 |

Sobre os números:

- **Lab:** os 123 estão fora das telas do grupo: 58 em `widgets-reais` (rolagem sem esmaecido), 50 na central de aprovações (45 vãos e 5 rolagens) e 15 em caixa, linha, tarefas e rolagem. Os mesmos saem no `wireframe` sem este branch.
- **`qa-interface`:** os 107 de `toque` eram falso positivo (a área de toque é um pseudo-elemento), e o script passou a medi-la. Os `buraco` que restavam eram o desnível entre colunas do `DuasPilhas`, que o script passou a aceitar, como o `ui-lab-qa` já fazia. Nas 68 rotas do app, o `wireframe` juntado tem 8 itens, todos em Início, Painel e Timesheet.
- **Suíte:** os 21 roteiros (`fundacao-fumaca`, `qa-financeiro-bpo`, `s01` a `s10` com os intermediários e `s09d`) passam no modo local. O `s09c` importa módulos do código-fonte e roda no servidor de desenvolvimento.

## 10. Sessão WF-QA-A (Início, Painel, Tarefas e trilhas, Timesheet, comunicação interna): fechada

**23/12/2026 · branch `wf-qa-a`.** Os itens I, P e T acima estão fechados. X-1 e X-2 não têm ocorrência no grupo (a regra de raios barra no build); X-3 e X-4, resolvidos no grupo.

| Verificação | Casos | Antes | Depois |
| --- | --- | --- | --- |
| `ui-lab-qa.cjs`, telas do grupo (demo, horizonte, membro, escuro × 5 larguras) | 690 | 390 | 0 |
| `ui-lab-qa.cjs`, telas do sistema inteiro, por causa do kit (95 rotas, 4 variantes × 5 larguras) | 1.630 | não medido | 0 no grupo; 5 em outras trilhas, a 768px (Comunicados e Cobranças), zerados na rodada final |
| `ui-lab-qa.cjs`, telas do grupo com 7 cenários de volume (390, 1024, 1440) | 720 | 8 (o cartão do chat) | 0 |
| `ui-lab-qa.cjs`, Timesheet em volume e variantes, sem cliente escolhido | 349 | não havia | 0 |
| `ui-lab-qa.cjs`, widgets do Início e do Painel (390 e 1440) | 16.586 | não medido | 5, corrigidos e reconferidos em 276 casos, 0 |
| `ui-lab-qa.cjs`, widgets do Início e do Painel (768, 1024 e 1920) | 24.269 | não medido | 3, um só problema (Governança da IA), corrigido e reconferido em 798 casos, 0 |
| `ui-lab-qa.cjs`, Lab (com as fichas novas do CRM e a dos cartões do chat) | 2.905 | 67 no meio da trilha (partida não medida com este detector) | 0 |
| `qa-interface.cjs`, 25 rotas do grupo | 100 | 12 | 10, todos fim de coluna ou de grade (exceção aceita) |

"Antes" das telas é o build de partida medido com o detector de hoje, para a conta ser a mesma dos dois lados. Com o detector que existia no começo, a partida dava 0 em 500 casos: os 390 são 332 de `dado-cru`, 31 de sobreposição (a maior parte, controle coberto), 24 de vão e 3 fora do card, em boa parte coisas que ninguém media. Nenhum erro de JavaScript nas rodadas.

Nas telas em volume, um clique ("Ver portais", 50 itens, 1024) estourou o tempo com a máquina ocupada; repetido em 6 casos, passou. Com 0 itens, 15 passos do Timesheet não existem: a tela é o estado vazio.

**Rodada final, com todas as trilhas juntas** (código `3303e3fa`): todas as 100 rotas, quatro larguras e seis variantes, 2.308 casos, 0 achados; Lab, 3.724 casos, 0. A contagem por módulo está em [entregas/WF-QA-A.md](entregas/WF-QA-A.md).

**Depois da leitura independente** (código `8a8cc9af`): as 100 rotas em cinco larguras, já com 1080, e sete variantes, já com um item, 3.385 casos, 0 achados; Lab, 4.184 casos, 0; `qa-edicao.cjs`, 612 casos, 0. As regras que nasceram dela estão em [UI_LAB_QA.md](UI_LAB_QA.md).

**Depois da segunda leitura** (código `e071ea37`): as mesmas 100 rotas, larguras e variantes com o detector mais rígido, 3.385 casos, 0 achados; Lab, 4.184 casos, 0; `qa-edicao.cjs`, já com edições seguidas e desfazer fora da tela, 1.049 casos, 0.

**Na releitura do `0dcd8137`** nasceram três regras: a contagem concorda com a legenda também quando as duas estão em elementos vizinhos (o "1" grande em cima de "divergências"); sigla com hífen não quebra; o aviso com "Desfazer" não cobre o fim da página nem da gaveta. As medições no código final, com o commit de cada uma, estão em [entregas/WF-QA-A.md](entregas/WF-QA-A.md), "Contagem".

**Na releitura do `1621abaf`** entraram o ponto do milhar e a contagem que só o tipo revela (`regra-concordancia.mjs`), a sigla em texto solto (`regra-siglas.cjs`) e, por padrão, as telas com 0, 1 e 2 itens. O que mudou e as medições, com o commit de cada uma, estão em [entregas/WF-QA-A.md](entregas/WF-QA-A.md), seção 11 e "Contagem".

**Na releitura do `ff71ed67`** o campo de número passou a gravar só ao confirmar, o dinheiro que se grava vai ao centavo, nenhum lote leva cliente encerrado e a régua passou a medir com a tela parada (`prova-regua.cjs`). Estão em [entregas/WF-QA-A.md](entregas/WF-QA-A.md), seção 17.

**Na releitura do `c92b75c4`** o cliente recém-cadastrado voltou a aparecer onde se cuida da entrada dele, o cartão do faturamento passou a mostrar o número que a ação leva, Escape passou a cancelar o campo que grava ao sair e o cartão solto no arrasto some onde está. Estão na seção 18 da mesma entrega.

**O que os prints mostraram e o detector não via** (virou regra quando dava):

- O botão Chat cobria o microfone e o "enviar" do Assistente em 768 e 1024: regra nova, controle coberto.
- Carteira do Horizonte com "c4" no lugar do nome, linhas sem cliente e "legal · · interno": regra nova, `dado-cru`; a semente só entra com os clientes que o escritório tem.
- "0 vencidas" ao lado de uma obrigação "atrasada": contador e selo passam a usar o mesmo prazo.
- "Lançar" fora da tela no celular, empurrado por "Repetir os de ontem".
- "Ver tudo" em widget que já mostrava tudo; escolhas com o desenho do navegador no meio das do sistema (14 trocadas); selo com o ícone colado na borda.
- Já na junção: "0" solto em Armazenamento, BPO e Resultado; "Carteira · 1…" no lugar da quantidade, a 1024; 409 pendências em sequência no Início do app do cliente. Os dois primeiros viraram regra.

**Componentes compartilhados:** os pedidos à coordenação foram autorizados e estão feitos; a lista está em [entregas/WF-QA-A.md](entregas/WF-QA-A.md), seção 4.
