# QA do UI Lab

**15/11/2026 · sessão UI Lab (branch `wf-ui-lab`), fases 4 e 5.** O QA automatizado que percorre o UI Lab (`#/lab/ui`) e as telas reais, o que ele acusa e o que foi corrigido. O inventário de partida está em `INVENTARIO_UI.md`.

## Como rodar

```
cd app && NODE_ENV=development npx vite build --mode development --outDir /tmp/heild-dev
npx vite preview --outDir /tmp/heild-dev --port 6300 --strictPort
URL_APP=http://localhost:6300/ node scripts/ui-lab-qa.cjs /caminho/fora/do/git [--frente=lab|telas|widgets|ambas|tudo] [--filtro=<regex>] [--larguras=390,768,1024,1080,1440,1920] [--variantes=demo,horizonte,membro,escuro] [--doc] [--resumo]
```

**O build tem de ser de desenvolvimento.** Os avisos do React (chave repetida, propriedade inválida, atualização durante a renderização) não existem no build de produção: lá o console fica limpo com ou sem o defeito. A régua reprova a rodada se o React não estiver em modo de desenvolvimento.

**Erro de console é falha**, na régua e em todos os roteiros. Os roteiros abrem o navegador por `scripts/lib/navegador.cjs`, que ouve toda página; na régua, o erro sai com rota, variante e largura. Um erro provocado de propósito se declara com `permitir(/texto/)`.

A mesma pasta **retoma de onde parou**: Lab e Telas ficam no `ui-lab-qa.json` ao fim de cada frente, e cada caso de widget vai para `widgets.jsonl` assim que termina (uma página que cai é reaberta e o caso, refeito). `--resumo` refaz o resumo sem abrir o navegador. Para a rodada longa, use uma cópia do build (`npm run build` e `npx vite preview --outDir <cópia>`): o servidor de desenvolvimento recarrega a cada edição e mudaria o que está sendo medido. O Lab avisa que desenhou cada endereço (`window.__labDesenhado`) e o QA espera por esse sinal, nunca por um tempo fixo.

- **Lab:** cada ficha declara os eixos que valem para ela (`window.__fichasLab`, lido do próprio Lab). O script monta os casos por **amostragem combinatória por pares**: todo par de valores de dois eixos aparece em pelo menos um caso, então todo estado de cada componente aparece em todas as larguras, todo tema com toda quantidade de itens e assim por diante. Eixos: estado, itens (0, 1, poucos, muitos, o dobro do teto), texto (curto, longo, muito longo, palavra sem espaço, números grandes), tamanho (P a XL e livre), variante (a aba, nos widgets reais), tema (os cinco, claro e escuro), densidade (16px e 18px) e largura (390, 768, 1024, 1080, 1440, 1920). Ponteiro em cima e foco são feitos de verdade (passar o mouse, Tab).
- **Telas:** as 67 rotas do `qa-interface.cjs` (`scripts/lib/rotas-qa.cjs`), nas cinco larguras e em oito variantes: `demo` (escritório completo, Administradora), `horizonte` (escritório pequeno, com as listas quase vazias), `membro` ("ver como" Membro do Fiscal), `escuro` (modo escuro) e `cen:i0`, `cen:i1`, `cen:i2` e `cen:i15` (nenhum, um, dois e quinze itens: é onde a concordância aparece).
- **Widgets reais com cenários** (`--frente=widgets`): os 238 widgets do Início e do Painel (cada aba nas versões cliente e carteira), alimentados pelo banco de cenário do Lab (`nucleo/semente/cenario.ts`). Base obrigatória: cada quantidade (0, 1, 3, 15, 50, 200) em cada tamanho do widget, a 390, 1024 e 1440. Por cima, por pares: texto (curto, longo, sem espaço), valores extremos, datas (vencidas, hoje, futuras), opcionais ausentes, estado (padrão, carregando, erro, sem acesso), os dez temas e a densidade; 768 e 1920 entram por pares com quantidade, tamanho e estado. Com 50 e 200 itens, o conteúdo fica no padrão (volume mede quantidade; as variações de conteúdo passam por 0 a 15). Prints em `<pasta>/widgets/<aba.widget>/<versao>/<cenario[.estado]>__<tamanho>__<tema>__<largura>.png`.
- **Prints** (fora do git, na pasta passada): `<pasta>/<componente>/<estado>__<itens>__<texto>__<tamanho>__<tema>__<largura>.png` (`na` quando o eixo não vale para a ficha; `-grande` no tema quando a densidade é 18px) e `<pasta>/telas/<rota>/<variante>__<largura>.png`. Relatório em `<pasta>/ui-lab-qa.json` (cada achado com o caso, o print e a caixa na tela) e `<pasta>/resumo.md`.

**Página inteira.** Nas telas, cada caso é medido na altura da janela e de novo com a página aberta (até 9000px); o que só aparece abaixo da dobra vem com `dobra: true`.

## O que o detector acusa (`scripts/lib/detector.cjs`)

| Regra | O que é |
| --- | --- |
| `texto-cortado` | texto cortado pela própria caixa ou por uma de fora sem reticências; ou com reticências e sem `title` |
| `casas-demais` | porcentagem com mais de três casas ("33,333333%"): resultado de conta que ninguém arredondou |
| `sem-centavos` | valor em reais sem os centavos fora de resumo. Indicador, gráfico, análise e projeção se declaram com `data-resumo`; "R$ 5 mil" passa |
| `resumo-com-acao` | botão, campo, cartão de aprovação ou linha de conta dentro de `data-resumo`, ou botão marcado como resumo que aprova, paga ou envia, inclusive `role="button"` e o resumo dentro de um botão que decide |
| `sobreposicao` | dois irmãos que se cobrem; a caixa de cada um soma o que vaza dele (como a tag "aguard. cliente" sobre "manual · 2 d"), sem os absolutos de propósito |
| `rolagem-sem-esmaecido` | área que rola sem a máscara de esmaecer, ou com conteúdo abaixo (ou à direita) e o esmaecido parado em zero |
| `rolagem-lateral` | a página rola de lado; ou o conteúdo é mais largo que a área que só rola para baixo, e o que passa some |
| `toque` | alvo menor que 44px com toque (390 e 768), contando a área invisível e o rótulo |
| `contraste` | texto abaixo de 4,5:1 (3:1 no texto grande), com o fundo real atrás (camadas, transparência, gradiente na altura do elemento e opacidade); controles desabilitados não contam (WCAG) |
| `vao` | widget com mais da metade do corpo vazia, card vazio, célula vazia no meio da grade de widgets |
| `dado-cru` | id no lugar do nome ("c4"), `undefined`, `NaN`, data inválida ou separador dobrado ("· ·") à vista; também o "0" solto entre blocos, sobra de `{total && <div>…}` com número |
| `colunas-desalinhadas` | numa `ListaColunas`, a mesma coluna começa (ou, alinhada ao fim, termina) a mais de 1px do lugar que tem na primeira linha |
| `sobreposicao` (controle coberto) | botão, link ou campo coberto por outro que flutua (o botão Chat sobre o "enviar"), só onde rolar não resolve |
| `sobreposicao` (pilha de avisos) | em repouso, a pilha passa da altura de um aviso e das bordas, tem mais de três vivos ou um recolhido recebe clique |
| `texto-espremido` (partido no meio) | um número, uma palavra de até 18 letras ou um código cai em duas linhas ("119980" e "0 min"; "co", "ncl", "uir"; "FIS-" e "019"). Sequência de 25 caracteres ou mais sem espaço (chave de nota, linha digitável) quebra de propósito |
| `corte-esconde-dado` | reticências (`truncate`, `line-clamp`) escondem data, competência, hora, valor ou percentual, ou a quantidade do fim ("Carteira · 146"), ou caem logo depois de "até", "às" ou "desde". Nome, empresa e e-mail podem cortar. Ficam de fora CNPJ e sequência com mais de 24 caracteres sem espaço. Exceção se marca com `data-corte-livre`, só onde o corte não perde dado: prévia de mensagem que abre inteira ao clicar e rótulo fixo (nome de etapa, "limpar", setor e cliente no calendário) |
| `fora-do-card` | texto, botão, selo ou campo que passa da borda do card (ou da tela) |

### O que mudou no script com a onda 2 (WF-QA-A e WF-QA-B)

- **Telas reais com volume:** `--variantes=cen:<nome>` abre o escritório de demonstração com o cenário aplicado, só em memória. O nome é a quantidade (`i0`, `i1`, `i3`, `i15`, `i50`, `i200`) e o que mais variar: `tl` texto longo, `ts` texto sem espaço, `ve` valores extremos, `dv` datas vencidas, `oa` opcionais ausentes; `:escuro` no fim troca o modo. Cada módulo registra as suas entidades em `nucleo/semente/cenarios/`.
- **Rotas de detalhe** (`lib/rotas-qa.cjs`): fichas, gavetas e subvisões entram com um passo depois do endereço (`#/timesheet/meu#lancar`). Passo que não existe na variante (a ficha de um item com zero itens) sai em `semPasso`; passo que quebra sai inteiro no relatório.
- **`QA_NAVEGADORES=<n>`** muda quantos navegadores rodam juntos. Foto que não sai no tempo é tentada de novo e fica em `semFoto`, sem derrubar a rodada.
- **`role="slider"`** (o canto do widget) não conta como alvo de toque pequeno: a área invisível tem 44px e a alternativa está no menu.
- **`kit-comum.cjs`:** gaveta × endereço, pilha de camadas, aba ativa à vista, contador, pilha de avisos (1, 3 e 5), endereço depois do acesso negado, menu perto do pé da tela, menu da conta, a lista completa na gaveta (400 itens, em uma coluna e em grade, sem buraco ao rolar) e avisos que não cobrem o botão Chat, o campo de escrever nem a janela flutuante (390, 768, 1024 e 1440).
- **App do cliente nos cenários:** a régua entra no app em cada cenário (`#/app/…`); se não conseguir entrar, `semPasso` diz, para a tela de entrada não contar como aba certa.
- **Esmaecido:** só é cobrado com 16px ou mais escondidos; menos que isso é a sobra da última linha.
- **Ficha `multipla-longa`:** a escolha múltipla com 0, 7, 8 e 200 opções.
- **Tela que quebra:** se o Lab não desenha o caso pedido, o `ui-lab-qa.cjs` registra um achado `erro` e recarrega a página; antes, os casos seguintes saíam em branco e contavam como certos.
- **`prova-de-data.cjs`:** as telas com o relógio do navegador em junho de 2027; nada pode mudar.
- **`qa-grade.cjs`:** a manipulação direta dos widgets, gesto por gesto.
- **`prova-lotes.cjs`:** cada ação em lote muda exatamente quem devia, e quem fica de fora fica de fora. Roda inteira ou por nome (`node scripts/prova-lotes.cjs guias captura`). Lote novo entra com um caso; a tabela de lotes e casos está em [entregas/WF-QA-A.md](entregas/WF-QA-A.md), seções 13, 17 e 18.
- **`prova-numeros.cjs`:** a conta de cada tipo de número e, com `URL_APP`, todo campo de número editado no lugar: o foco abre no campo, e Enter sem mexer não muda o texto nem o banco. Também digita quatro escritas em cada `CampoNumero` (lista `DIGITADOS`) e falha se o código tiver um campo que a lista não conhece; confere a comanda sem valor, o rateio entre sócios e que Escape cancela o campo que grava ao sair. `PARTE=digitados SO=<texto>` roda só um pedaço.

### Regras que nasceram da leitura independente do `c9f607e1`

Cada defeito que a leitura achou e a régua não via virou regra, no detector ou no build.

| Regra | Onde | O que acusa |
| --- | --- | --- |
| Largura 1080 | padrão do `ui-lab-qa.cjs`, também na frente de widgets | O que muda entre 1024 e 1440 e nenhuma largura via |
| `dado-some` | detector | Data ou valor que a linha ou o cartão tem no HTML, o CSS esconde nesta largura (`display: none`, transparente ou sem largura) e nada na linha repete. É a regra do prazo que saía da lista de tarefas entre 1044 e 1095 px: medir a 1080 não bastava, porque nada fica torto quando um dado falta |
| `lista-sem-teto` | detector | Mais de 60 linhas de uma vez esticando a página ou a gaveta, ou mais de 12 num card do Início do app do cliente, sem "Ver todos (N)" nem rolagem própria (eram 102 em "Próximos vencimentos", com 200 itens) |
| `plural` | detector | "(s)" à vista e "1" seguido de plural ("1 tarefas", "1 atras.") ou de verbo no plural ("1 esperam"). Também "2 rejeitado", "São 1", "o 1 cartão", e o número e a legenda em elementos vizinhos (o "1" grande com "divergências" embaixo). Lê ainda "falta documentos", "faltam o recibo", "falta aguardando…" e o verbo no meio da frase ("2 em implantação ainda não conta"). Rode com `cen:i0`, `cen:i1`, `cen:i2` e `cen:i15`. A prova do próprio detector é `prova-plural.cjs` |
| `regra-plural.cjs` | `npm run build` | O mesmo no código, para o aviso, o cartão e o evento que só aparecem depois de um clique. A regra lê a frase inteira: verbo e particípio também concordam. O certo é `plural(n, 'dia', 'dias')` e, no verbo, `concorda(n, 'espera', 'esperam')` (`src/lib/plural.ts`). `Numero` e `Contagem` nem compilam com legenda fixa: pedem o par ou `semPlural('em risco')` |
| `regra-concordancia.mjs` | `npm run build` | O que a `regra-plural` não vê porque só o tipo diz que é número: `${n} empresas`, `{total} abertas`, a legenda que chega por propriedade, o rótulo ao lado da contagem, o verbo adiante na frase e o par errado dentro do próprio `plural()`. Pergunta ao verificador do TypeScript o tipo de cada expressão ao lado de um texto. Os casos que ela tem de acusar e os que tem de deixar passar estão em `scripts/lib/casos-concordancia/` |
| `regra-numeros.mjs` | `npm run build` | Número escrito à mão: `toLocaleString`, `toFixed` ou `Intl.NumberFormat` fora de `src/lib/{numeros,plural,tamanho}.ts`, e número cru antes de `%`, `h`, `min`, `KB`, `MB` ou `GB`. Também o texto livre que vira número fora de `lerNumero` (`Number`, `parseFloat`, `parseInt`, `+t`), o valor com casas preenchido com `String(valor)` e o `type="number"`. O certo é `porcento`, `dinheiro`, `horas`, `duracao`, `decimal`, `tamanhoLegivel` ou `comMilhar`; no campo, `CampoNumero`. Exceção na linha: `// numero: motivo`. Os casos estão em `scripts/lib/casos-numeros/` |
| `regra-chaves.mjs` | `npm run build` | `key` ou `chave` feita de nome, rótulo ou texto livre, que podem repetir, também dentro de `??`, `\|\|`, `?:` e texto montado. Passa id, código, posição, união fechada, chaves de objeto, `Set`, `Map` e lista escrita ali sem repetição. O tipo decide, não o nome da variável. Exceção: `// chave: <motivo>` na linha ou na de cima. Prova: `scripts/lib/casos-chaves/` (`--prova`) |
| `prova-numeros.cjs` | à mão; com `URL_APP`, também na tela | O número que o campo mostra e lê de volta diferente, a planilha com ponto de milhar e os extremos de cada conta |
| `prova-lotes.cjs` | à mão, com o app servido | Lote ou ação em massa que leva quem não está pronto, ou que muda algo além do que devia. Lote novo que exclui alguém entra como mais um caso |
| `milhar` | detector | Contagem de quatro algarismos ou mais sem o ponto ("1200 itens"). Ano, código, NSU e número de documento não contam |
| `regra-siglas.cjs` | `npm run build` | Texto escrito direto na tela com sigla de hífen ou código de atividade fora de `<SemQuebra>` (`src/lib/siglas.tsx`), e também `{t.atividade_id}` e `{t.titulo}`, que vêm do dado. `--corrigir` põe |
| `regra-desfazer.cjs` | `npm run build` | "Desfazer" escrito à mão ou forçado (`as any`, `Object.assign`, `devolverTodas` com função solta), `conferir` ou `nomear` que grava, em `src/` inteiro; id de ponto repetido, sem roteiro ou sem uso. O certo é `loja.fazerComDesfazer(id, …)` ou `executar(acao, { desfazer: id })` |
| `qa-desfazer.cjs` | à mão, com o app servido | "Desfazer" que recusa à toa, não volta inteiro, deixa sobra ou leva junto o que mudou depois, em cada ponto do inventário e nas duas ordens; que não recusa depois de publicar, enviar ou aprovar; e campo sem nome para a recusa dizer. Roda também o `qa-edicao.cjs` e o `qa-grade.cjs` com a vigia |
| `sigla partida` (em `texto-espremido`) | detector | Termo de `src/lib/siglas.json` ("NF-e", "e-CAC", "PGDAS-D") quebrado no hífen entre duas linhas. Os componentes do kit já seguram; texto solto usa `<SemQuebra>` (`src/lib/siglas.tsx`), e a `regra-siglas` cobra |
| `lista-sem-item` | detector | Filho de `ul` ou `ol` que não é `li` |
| `botao-editar` | detector | Botão ou item de menu "Editar": o valor se muda no lugar |
| `corte-livre` e `regra-corte-livre.cjs` | detector e `npm run build` | `data-corte-livre` fora de prévia de mensagem. A lista de prévias é fechada, no script; o resto usa `TextoLinha` |
| `dado-cru`, o "0" solto | detector | Agora também em `span`, `li`, `p` e linha flex, e não só entre blocos. Número de propósito ao lado de texto vai no seu próprio elemento |
| `conversa-no-topo` | detector | Conversa (`data-conversa`) que abre na mensagem mais antiga, com mais embaixo |
| `vao`, embaixo da área que rola | detector | O rodapé, o campo de escrever ou a legenda que sobe quando a área acima recua o corte e deixa um vão no fim da coluna |
| `corpo-sem-linha` | detector | Widget que rola sem mostrar nem uma linha: título, ação e "Ver tudo" tomaram o lugar do conteúdo |
| `pisca` | `ui-lab-qa.cjs`, todas as frentes | A mesma peça que entra e sai, ou muda de tamanho, sozinha com a tela parada (lista ao vivo que troca a linha antiga pela nova não conta, mesmo com o mesmo texto), medida em doze quadros e, em um caso de cada widget e largura, por um segundo inteiro. Uma foto só pega isso quando cai na metade ruim |
| `prova-movimento.cjs` | roteiro próprio | Um widget por cima do outro em algum quadro enquanto a grade muda: item que entra e sai, mover, redimensionar, esconder, desfazer e arrastar, com e sem movimento reduzido. Também o cartão que desliza depois de solto, e o foco do teclado que não acompanha o cartão movido |
| App do cliente | `ui-lab-qa.cjs` | Cada aba só conta com o menu do app à vista. Sem ele (não entrou, ou a sessão caiu), o caso **não conta como certo**: sai na lista "FALHA", no "Casos sem medir" do resumo, e o script termina com erro |

**Esmaecido: o que a regra cobra, e por quê.** `rolagem-sem-esmaecido` vale em repouso (antes de a pessoa rolar) e com 16px ou mais escondidos.

- **Em repouso**, porque é quando a pessoa ainda não sabe que há mais: a lista recua até o corte cair num texto, e o texto que some avisa. Depois que ela rola, o corte cai onde ela parou, às vezes no vão entre duas linhas; mexer na posição ali brigaria com o dedo, e quem está rolando já sabe que há mais.
- **Com 16px ou mais**, porque menos que isso é o respiro depois da última linha: não há conteúdo escondido, e esmaecer diria que há.

## O que as rodadas acharam e o que mudou na raiz

Cada rodada parte do build do momento; o que ela acha vira correção num componente (resolver um resolve os outros) e a rodada seguinte confere.

1. **Primeira rodada de widgets (parcial, 7 mil casos):** texto corrido acusado como sobreposição (falso: o detector passou a comparar as caixas de cada linha); Processos com nome truncado em duas colunas estreitas; Ações e Relatórios com margem negativa vazando 8px; o estado "carregando" ignorado no widget; **78 dos 238 widgets mostravam o mesmo conteúdo com 0, 3 e 50 itens** (as coleções da S02, o estado da Gestão e o do DP não passavam pelo cenário). O QA às vezes fotografava o caso anterior: veio daí o sinal de desenho.
2. **Rodada completa de widgets (23.744 casos, 20 achados em 5 widgets):** selo e rótulo de situação que não truncavam (Rotulo, Selo), Contagem ("-5 dias", "NaN dias", sem truncar), duas colunas no XL com lista longa (vão sob a coluna curta), Numero espremido pelo texto ao lado, a grade de fluxos da captura por cima de "Rodadas", Simples quebrando sem a PGDAS-D, "Abrir chat" com 3,64:1 no Condesp escuro. Antes dela já tinham saído os vazios em branco (rede de segurança na caixa do widget) e o "Ver tudo (3)" com 200 itens.
3. **Lab (1.860 casos, 243 achados) e telas reais (1.260 casos, 407 achados):** cards esticados em grades de duas colunas, opacidade no texto de registro inativo (28 lugares), `text-warning-foreground` fora do fundo amarelo (18), contador de não lidas com 3,2:1 no escuro, calendário sem rolagem lateral, célula de lista em colunas vazando, buracos na grade de widgets (empacotamento denso), texto suave sem garantia sobre a barra lateral e o fim do gradiente.

4. **Rodada final (build do PR):** Lab 1.860 casos e 25 achados, telas reais 1.260 e 21, widgets 23.744 e 1 (um print que não saiu no tempo, infraestrutura). Os 46 de contraste que sobram são todos o texto suave da Heild sobre o rebaixado ou o fim do gradiente da página no claro (3,8 a 4,45:1): a proposta 6, que espera o dono. Nenhum vão, sobreposição, texto cortado, conteúdo fora do card ou rolagem sem esmaecido.

## Exceções aceitas

- **Controles desabilitados** (e o rótulo que os envolve): fora do contraste, como no WCAG 1.4.3.
- **Bloco de gráfico com `data-espelho`** (linha do dia do Meu tempo): pode ser menor que 44 px no toque porque a mesma sessão abre pela linha da lista, com alvo inteiro. Só vale quando a linha equivalente está na mesma tela.
- **Colunas em pilha** (`DuasPilhas`, `data-pilha`) e **coluna lateral sticky**: o fim da pilha mais curta é o desenho do padrão, não vão.
- **Barra sticky** que flutua sobre o conteúdo ao rolar (Confirmações): não é sobreposição.
- **Moldura do aparelho** no app do cliente: raio fixo (desenha o hardware).
- **Texto suave sobre o rebaixado e o fim do gradiente no claro da Heild** (4,0 a 4,4:1): é o token do design system; está na proposta 6 de `PROPOSTAS_DESIGN_SYSTEM.md`, esperando o dono. Onde o par é estável (item selecionado, "Editar painel"), o app já usa o texto.
- **Widgets que não mudam com a quantidade:** os que são número ou resumo (horas, quadro, margem), atalhos, o ciclo de vida, "Pedir" e "Perguntar", a CCT única, a matriz de permissões (vem da estrutura do escritório) e as listas que só existem depois de uma ação (fila de assinatura, declaração de faturamento, ocorrências críticas, perguntas fora do escopo): estas aparecem vazias no QA e cheias nos testes da suíte que as criam.

## Contagem

<!-- contagem:inicio -->
Gerado em 2026-11-15T14:30:37.805Z contra http://localhost:6320/ (cópia do build do PR). Larguras: 390, 768, 1024, 1440, 1920.

### Lab: 1860 casos, 25 achados

| Componente | texto-cortado | texto-espremido | sobreposicao | rolagem-sem-esmaecido | rolagem-lateral | toque | contraste | vao | fora-do-card | erro | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| campos | 0 | 0 | 0 | 0 | 0 | 0 | 18 | 0 | 0 | 0 | 18 |
| avatares | 0 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 4 |
| abas | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 2 |
| botoes | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 1 |
| **Total** | **0** | **0** | **0** | **0** | **0** | **0** | **25** | **0** | **0** | **0** | **25** |

### Telas reais: 1260 casos, 21 achados

| Grupo de telas | texto-cortado | texto-espremido | sobreposicao | rolagem-sem-esmaecido | rolagem-lateral | toque | contraste | vao | fora-do-card | erro | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Início | 0 | 0 | 0 | 0 | 0 | 0 | 10 | 0 | 0 | 0 | 10 |
| CRM e interna | 0 | 0 | 0 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 8 |
| BPO | 0 | 0 | 0 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 3 |
| **Total** | **0** | **0** | **0** | **0** | **0** | **0** | **21** | **0** | **0** | **0** | **21** |

### Widgets reais com cenários: 23744 casos, 1 achados

| Widget · versão | texto-cortado | texto-espremido | sobreposicao | rolagem-sem-esmaecido | rolagem-lateral | toque | contraste | vao | fora-do-card | erro | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fiscal.caixas · carteira | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 |
| **Total** | **0** | **0** | **0** | **0** | **0** | **0** | **0** | **0** | **0** | **1** | **1** |

**Os 10 piores casos** (pontos: sobreposição e fora do card 4, rolagem 3, texto espremido 3, texto cortado e vão 2, contraste e toque 1):

1. fiscal|carteira|caixas · 5 pontos (erro) · `widgets/fiscal.caixas/carteira/i200__XL__condesp-claro__768.png`
2. consultoria|carteira|acoes · 0 pontos () · `widgets/consultoria.acoes/carteira/i0.carregando__G__requinte-escuro__768.png`
3. consultoria|cliente|entrada-saida · 0 pontos () · `widgets/consultoria.entrada-saida/cliente/i0.sem-permissao__M__verde-campo-escuro__390.png`
4. consultoria|carteira|carteira-consultoria · 0 pontos () · `widgets/consultoria.carteira-consultoria/carteira/i0.erro__XL__condesp-escuro__1024.png`
5. consultoria|carteira|documentos · 0 pontos () · `widgets/consultoria.documentos/carteira/i0.sem-permissao__G__condesp-claro-grande__1440.png`
6. consultoria|carteira|acoes · 0 pontos () · `widgets/consultoria.acoes/carteira/i0.erro__G__fabrica-escuro__1920.png`
7. consultoria|carteira|acoes · 0 pontos () · `widgets/consultoria.acoes/carteira/i0.erro__G__fabrica-escuro__768.png`
8. contabil|carteira|fila-assinatura · 0 pontos () · `widgets/contabil.fila-assinatura/carteira/i0.sem-permissao__M__verde-campo-escuro__390.png`
9. consultoria|carteira|pendencias · 0 pontos () · `widgets/consultoria.pendencias/carteira/i0.sem-permissao__G__condesp-claro-grande__1440.png`
10. consultoria|carteira|pedir · 0 pontos () · `widgets/consultoria.pedir/carteira/i0.erro__G__horizonte-escuro-grande__1024.png`

Erros de página (JavaScript): 0.
<!-- contagem:fim -->
