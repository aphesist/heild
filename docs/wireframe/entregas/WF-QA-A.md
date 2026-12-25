# Entrega WF-QA-A · Interface certa em todos os estados (Início, Painel, Tarefas, Timesheet e comunicação interna)

Branch `wf-qa-a`, criado de `origin/wireframe`, com o `wireframe` de 23/12 já trazido por inteiro (`bfb64924`: PRs 63, 70, 71, 72, 74, 76, 79, 80 e 82) e o de 24/12 (`0c6eb31c`: PR 89). Sem migração e nada em nuvem.

## O que foi feito

### 1. Itens abertos do QA_INTERFACE

I-3 a I-6, P-1, P-4 a P-6, P-8 a P-10 e T-1 a T-4 fechados; o como de cada um está na tabela de [QA_INTERFACE.md](../QA_INTERFACE.md), seção 3, e o resumo na seção 10.

### 2. Volume

- Cenários de 0, 1, 3, 15, 50 e 200 itens para Timesheet, Tarefas e comunicação interna (`nucleo/semente/cenarios/`), com texto longo, texto sem espaço, valores extremos, datas vencidas e opcionais ausentes. Os do Financeiro e do BPO vieram da WF-QA-B.
- `ui-lab-qa.cjs` abre as telas de verdade com o cenário (`--variantes=cen:i50`) e entra em fichas, gavetas e subvisões.
- Listas com teto e "Ver todos (N)"; "Ver tudo" do widget só quando algo ficou de fora; o mês do Meu tempo arruma os cards conforme a quantidade.

### 3. Edição no lugar e "Editar painel"

- Sem gaveta de edição no grupo: ficha do cliente, captura de notas, resumo fiscal, digitação do Societário, lista mensal, documentos, prazo e responsável das tarefas, lançamento manual, configurações do Timesheet, tempos padrão, equivalências e integrante. O que segue em formulário, e por quê, está em [EDICAO_NO_LUGAR.md](../EDICAO_NO_LUGAR.md).
- Widgets por manipulação direta: mouse, toque longo, teclado, leitor de tela, menu e desfazer. No celular, pelo menu.

### 4. Kit

Seletor de hora, limpar na data e na competência, cor livre. Ficha no Lab e casos no `qa-edicao.cjs`.

Depois da primeira entrega, a coordenação autorizou os dez pedidos de componente compartilhado e passou os achados da WF-QA-B. Um commit por item:

| Peça | Como ficou |
| --- | --- |
| `Contador` | "99+" numa linha, preso ao canto do ícone, crescendo para fora, com folga para o vizinho |
| Gaveta × endereço (`SincronizarRota`) | endereço sem tarefa, ficha nem trilha fecha a gaveta; Voltar reabre a ficha anterior |
| `ListaColunas` | uma grade só, com `subgrid`: a coluna começa no mesmo x em todas as linhas. O que fica entre a lista e a linha (borda, linha que abre) usa `GrupoColunas` |
| Camadas | a ordem num lugar só, nos tokens `--camada-*` (`index.css`): aviso acima de gaveta e diálogo, seletor acima do aviso |
| Avisos | em repouso a pilha ocupa a altura de um aviso, com até dois recolhidos atrás (só a borda, sem clique); abre com o mouse ou o foco e fecha ao sair; o que sai larga o lugar na hora |
| Rolagem | o corte de uma lista recua até cair num texto, que some no esmaecido (`recuarCorte`, em `lib/esmaecer-rolagem.ts`); vale para toda `AreaRolagem`; quem mede altura (grade, "Ver tudo") mede com `semRecuo` |
| `ValorEditavel` | compara o valor pelo conteúdo: a lista montada na hora não repete mais o laço; depois de gravar, o campo e o aviso mostram o que ficou gravado, não o digitado |
| Acesso negado | a pessoa fica onde pode, o endereço volta a dizer onde ela está e o Voltar não cai de novo no negado (`nucleo/rotas.ts`, `telas/Plataforma.tsx`) |
| Número grande | fica numa linha só: se não cabe na coluna, a letra diminui o que falta (`hooks/useNumeroInteiro.ts`, no `Numero` do kit) |
| Linha de lista | `TextoLinha` (`compostos/texto-linha.tsx`): nome e empresa terminam em reticências, data, hora, prazo e valor nunca somem; a linha quebra e só o pedaço sem dado é cortado, com o separador junto dele. Vale para as listas das cinco pastas, `Celula`, título de coluna do quadro, calendário, título do widget e `painel-aba` |
| Lista completa na gaveta | `ListaVirtual`, acima de 150 itens, mede a linha e as colunas: em grade não deixa mais buraco ao rolar e chega ao último item |
| Medidores | rótulo comprido fica em cima e o valor desce inteiro (antes virava uma letra por linha) |
| Menus | sem espaço para cima nem para baixo, rolam por dentro em vez de sair da tela |
| Menu da conta | o Gestor aparece uma vez, com todos os setores |
| Grade de widgets | medir a altura não volta ao topo a lista que a pessoa rolou (conserto da BE-SYNC) |
| `AbasSegmentadas` | a aba ativa fica à vista ao abrir e ao trocar; sem animação com movimento reduzido |
| `Calendario` | segue o espaço que ele tem, não a janela: onde a semana não cabe, abre no dia; nenhuma palavra sai partida |
| Cartão de aprovação no chat | o prazo desce para baixo do resumo em vez de sair do cartão |
| `Interruptor` | desligado visível no claro e no escuro |
| `ProgressoTrabalho` | título em até duas linhas |
| Avisos × Chat | a pilha sobe acima do botão flutuante de Chat, do campo de escrever da gaveta e da janela flutuante (aberta ou minimizada), em todas as larguras |
| Escolha múltipla | até 7 opções a lista tem teto e rola por dentro, então "Pronto" fica sempre à vista; acima disso segue a lista com busca da WF-QA-C |
| Faixa de opções, ficha e barra de ações | canto que acompanha a altura: em duas linhas, a pílula deixava a opção ativa para fora da curva |
| Seletor de cliente | o nome encurta e a quantidade fica inteira ("Carteira · 146"; a 1024 saía "Carteira · 1…") |
| Código, e-mail e caminho | `ValorEditavel` e as telas não partem mais CNPJ, chave e e-mail no meio (`semQuebrarCodigo`, `wrap-anywhere`) |
| 44px no toque | regra escrita no [PADRAO_DE_INTERFACE.md](../PADRAO_DE_INTERFACE.md), "Linha com ação tem 44px no toque" |
| `SeletorData` | atalhos e mês saem do hoje da demonstração (18/11/2026) |
| `CampoEscolha`, `BarraUso`, "Responsável:" | reticências, valor inteiro e rótulo sem espremer |

Também saíram desta rodada: datas da semente comparadas com o hoje da demonstração (e não com o relógio da máquina), CNPJ com letras comparado inteiro na abertura de empresa, "Equipe" no lugar de "Usuários" e a equipe dos cenários crescendo pelo auxiliar comum da WF-EQUIPE.

### 5. Junção com as outras trilhas

Com os outros PRs dentro, a régua passou por todos os módulos, e o que ela acusou em tela de outra trilha foi corrigido aqui:

- **Dado escondido pelo corte:** listas do CRM, Financeiro, BPO, Equipe e carteira usam `TextoLinha`: nome encurta, data, prazo e valor ficam.
- **Configurações:** feriado, tema, armazenamento e conectores com texto longo não espremem mais o nome.
- **"0" solto na tela:** condição com número em Armazenamento, BPO (Aprovações e Fila) e Resultado. Regra nova no detector.
- **App do cliente em volume:** a régua só o abria na demonstração; agora entra nele em todos os cenários. No Início, cada bloco mostra 5 e "Ver todas (N)" (antes, 409 pendências em sequência); em Pedidos e Assinaturas o selo desce em vez de espremer o nome.

O que foi resolvido à mão:

| Arquivo | O que ficou |
| --- | --- |
| `ver-como.tsx` | as duas: camada pelo token e largura que não passa da tela |
| `abas-segmentadas.tsx` | a desta trilha (aba ativa à vista) |
| `seletores.tsx` | `SeletorMultipla` da WF-QA-C, com o teto e o canto daqui; `SeletorLista` com `TextoLinha`; hoje da demonstração |
| `edite-no-computador.tsx`, `lista-com-teto.tsx`, `varrer.cjs` | a do `wireframe`; na lista, também a virtualização em grade |
| `ArquivosTela.tsx`, `fila-atencao.tsx`, `TemaTela.tsx` | a do `wireframe` (quebra em vez de cortar) |
| `tema-s09.tsx` | as duas: corte livre e sigla inteira |
| `cenario.ts` | os cenários de todos os módulos, com a equipe por último |
| `DECISOES.md`, `EDICAO_NO_LUGAR.md`, `QA_INTERFACE.md` | união; aqui o resumo desta trilha virou a seção 10 |

### 6. Olho de designer

Prints de cada rota do grupo nas cinco larguras, claro e escuro, mais o Horizonte e o Membro. O que saiu daí e nenhum script acusava:

- botão Chat sobre o microfone e o "enviar" do Assistente (768 e 1024);
- carteira do Horizonte com "c4" no lugar do nome e linhas sem cliente;
- "0 vencidas" ao lado de uma obrigação "atrasada";
- "Lançar" fora da tela no celular;
- recusa do app do cliente aparecendo para a equipe quando o cliente respondia na simulação;
- 14 escolhas com o desenho do navegador, selo com ícone colado, faixa de captura em duas colunas, saúde da captura repetida, plural errado, filtros da Equipe com um sozinho na segunda linha;
- no Meu tempo, sessões simultâneas se cobriam e a régua do dia ia além da meia-noite; agora dividem a altura e a régua para às 24h;
- área de toque de um valor cobrindo o valor da linha de cima.

Regras novas no detector para isso não voltar: **controle coberto**, **dado cru** (com o "0" solto) e **colunas desalinhadas**.

### 7. Leitura independente do `c9f607e1`

Dezesseis pontos, todos fechados, cada um com a regra ou o teste que pega a classe.

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| 1 | Desfazer do início do lançamento gravava horário errado | Desfazer devolve a linha inteira de antes (`nucleo/repositorios/desfazer.ts`); os avisos que ainda voltavam por cópia saíram na segunda leitura (seção 8) | `qa-edicao.cjs`: editar, desfazer, linha idêntica |
| 2 | "Desfazer" sem efeito no responsável fora das opções | o mesmo | o mesmo, em t1, t3, t8 e t16 |
| 3 | Prazo some da lista de tarefas entre 1044 e 1095 px | sem a coluna de prazo, ele fica na linha de baixo em qualquer largura | largura 1080 e regra `dado-some` |
| 4 | Resumo do mês (Painel › Fiscal) não gravava | grava no estado do Fiscal e registra | `qa-edicao.cjs`: editar grava; sair, voltar, está lá |
| 5 | "Próximos vencimentos" do app do cliente sem teto | guias e honorários em ordem de vencimento, 5 à vista e "Ver todos (N)" | regra `lista-sem-teto`, com `cen:i200` |
| 6 | Botão "Editar" em Clientes › Contatos | "Abrir ficha" | regra `botao-editar` |
| 7 | Desfazer no contato errado | contato com id próprio | `qa-edicao.cjs`: muda um contato, tira outro e desfaz a mudança |
| 8 | Prazo legal mudava sem confirmar na ficha da tarefa | a mesma confirmação do calendário (`compostos/prazo-legal.tsx`) | `qa-edicao.cjs` exige a pergunta, com um prazo depois do legal |
| 9 | Membro sem saber por que o campo está travado | a ficha diz o motivo | `s02-painel-a.cjs`, como Membro e como Administrador |
| 10 | "1 tarefas", "3 conta(s)" | `plural()` em todo o sistema | regra `plural`, `regra-plural.cjs` no build, `cen:i1` |
| 11 | `data-corte-livre` fora de prévia | `TextoLinha` | regra `corte-livre` e `regra-corte-livre.cjs` no build |
| 12 | Cortes que escondiam dado | `TextoLinha` ou quebra de linha | `corte-esconde-dado` |
| 13 | "0" solto em `span`, `li`, `p` e linha flex | condição por comparação | `dado-cru` olha os quatro |
| 14 | App do cliente que não abre contava como certo | só conta com o menu do app à vista; senão a régua **falha com a lista** | provado desligando a entrada |
| 15 | Quando o esmaecido é cobrado | escrito, com o porquê, em [UI_LAB_QA.md](../UI_LAB_QA.md) | |
| 16 | Tempo interno podia ser faturável | interruptor travado com o motivo; o repositório grava `false`, também com cliente e atividade interna | `s06b-lancamento-manual.cjs` salva e lê do banco; `nucleo-desfazer.cjs` |

**Mais um, da coordenação (achado pela BE-E7A).** A margem de um mês já fechado mudava quando se definia um custo-hora novo. Mês fechado passa a usar o custo-hora fotografado no fechamento, e o detalhe mostra o que entrou na conta, também no BPO. `s06-timesheet.cjs` confere os dois meses, o fechado e o aberto.

**Prova de que as regras pegam o defeito.** Rodadas contra o build do `c9f607e1`:

- `qa-edicao.cjs` em Tarefas, Timesheet, CRM › Números e Tema: 36 de 52 casos falham (parte é o trabalho de fundo do time gravando junto, que só o código novo sabe parar). No código novo, 0.
- Régua, só na demonstração a 1080: 49 achados, mais 20 de `dado-some` em Fiscal, Notas, DP e Contábil.
- `regra-plural.cjs`: 282 linhas. `regra-corte-livre.cjs`: 11.

**O que as regras novas acharam além da lista:**

- Configurações › Tema perdia tudo ao sair da tela, e publicar não guardava as cores: agora há rascunho, com "Descartar".
- A cor do tema, a cor do orb e o procedimento do contratante gravavam sem oferecer "Desfazer". No último, a causa era do kit: a edição trocava a peça da lista e o aviso se perdia.
- Quatro avisos em que o "Desfazer" refazia a edição ao contrário: régua de cobrança, clientes-piloto, convite de usuário e base de perguntas.
- Na lista de tarefas estreita, o prazo **legal** sumia: agora a linha mostra o interno e o legal.
- No celular, a tabela do Resultado escondia Operação, Rateio e Horas, e a conta não fechava para quem lia: agora rola de lado, com tudo.
- No Time, sem conversa e com um trabalho em andamento, o cartão do trabalho ficava escondido abaixo da dobra.
- Nome que falta não vira mais o código do cliente ("c5" em Contratos); arquivo sem autor nem data não deixa separadores vazios ("· ·").
- "1 atras." na Gestão, "0" colado em "Bola BPO".
- A página do kit não mostrava os avisos.
- Listas sem teto com 200 itens: matriz de Permissões, planos de IA por pessoa, contratantes a configurar e rotinas do BPO (com mais de 12, as que faltam vêm antes das feitas). Todas com "Ver todos (N)".
- "(NaN%)" na margem do cliente com honorário zero (Timesheet › Rentabilidade): sem honorário, só o valor. A mesma divisão por zero saiu de Leads e Comunicados.
- Na ficha da tarefa a 1080, o corte caía no vazio entre o formulário e o checklist: sem linha de lista por perto, a área recua até o texto mais próximo.
- Quatro exemplos do Lab descumpriam a regra que ensinam ("célula(s)", linha de altura fixa com texto longo, coluna que levava o dado junto): 315 achados, consertados na ficha. O "célula(s)." mostrou um furo na `regra-plural.cjs`, que não olhava palavra antes do ponto final.
- **A conversa interna abria na mensagem mais antiga.** Agora abre na última, acompanha a nova e não puxa quem subiu para reler (`hooks/useConversaNoFim.ts`). Regra nova `conversa-no-topo` e teste no `s05-crm-interna.cjs`.
- O recuo do corte puxava para cima o que vinha embaixo da área: no Time, o campo subia 31px e o botão Chat cobria "Ver o primeiro"; o mesmo no chat interno e na legenda da matriz da Gestão. Conversa não recua mais, e nas outras áreas o rodapé fica onde estava. A regra `vao` passou a medir isso (13 casos no código anterior, 0 agora).
- Widget sem nenhuma linha à vista: com letra grande, o título, a ação e o "Ver tudo" tomavam o cartão inteiro ("Obrigações do setor", 1px de conteúdo). A grade garante ao menos uma linha; regra nova `corpo-sem-linha` (10 casos no código anterior, 0 agora).
- "CON-002" partido em dois no calendário da semana, com mais de cem tarefas no dia: a quantidade desce, o código fica inteiro.

### 8. Segunda leitura independente, do `7aac5380`

Quatro pontos impediam, duas provas não pegavam a classe e algumas exceções escondiam defeito.

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| A1 | "Desfazer" de um conector apagava a mudança feita depois em outro | `repos.tela.lembrar` **exige** o valor inicial: o que a tela mostrava antes da primeira gravação. O typecheck listou os 32 lugares sem ele, e todos passam o seu | o tipo, `nucleo-desfazer.cjs` e `s09-arquivos-config.cjs` (desliga dois, desfaz o primeiro) |
| A2 | "Desfazer" da primeira cor do Tema se recusava | o rascunho parte do tema publicado, não do vazio | `qa-edicao.cjs`: três cores, em pares |
| A3 | A conversa interna voltava ao topo ao fechar o fio ou os detalhes, no modo compacto | `useConversaNoFim` acompanha a área que some e volta: no fim, ou no ponto que a pessoa relia | `s05-crm-interna.cjs`, na gaveta e na janela flutuante |
| A4 | Verbo sem concordar com o número ("1 esperam") | `concorda()` ao lado do número | `regra-plural.cjs` e a regra `plural` olham o verbo; as exceções da `regra-plural` ficaram estreitas |

**Desfazer por cópia de antes.** Vinte e quatro linhas guardavam uma cópia e a regravavam por cima (obrigações, notas, societário, rotinas, volume do BPO, caixa, preços, sessões da conta, grade de widgets, Vitrine). Todas passam por `fazerComDesfazer`, `desfazer: true` ou `anotando`. A `regra-desfazer.cjs`, no build, barra a volta delas; ela achou mais uma, o volume faturado em Contratantes.

**O que mudou no núcleo do Desfazer:**

- tudo numa transação só: ou volta inteiro, ou não volta nada;
- linha excluída depois não ressuscita, e criação mexida depois não é apagada: o aviso diz que mudou;
- o item de uma lista volta ao lado do vizinho que tinha, mesmo que a ordem tenha mudado; a troca de ordem também se desfaz;
- configuração que só existia no padrão: quem grava diz o que a tela mostrava (`padrao`, em `atualizar`), e desfazer um campo não leva os outros;
- carimbo de data e contador de versão não contam como conflito;
- o evento do desfazer leva o cliente e o texto sai certo ("no cliente", "na tarefa").

**A prova agora faz dois passos.** Para cada valor editável, o `qa-edicao.cjs` edita dois campos seguidos e desfaz o primeiro (ele volta, o outro fica), desfaz o segundo (tudo como no começo), e também sai da tela antes de desfazer. Uma recusa só é aceita quando as duas edições mexeram no mesmo dado. A segunda passada não engole mais erro, e diferença no banco depois de sair e voltar é falha, não nota. O `nucleo-desfazer.cjs` (novo) confere as mesmas regras direto no núcleo, sem tela.

**O que a prova nova achou, e já está corrigido:**

- **Base de perguntas do CRM:** editar a pergunta, depois a resposta, e desfazer a pergunta devolvia a *aprovação* a uma resposta que ninguém aprovou. A aprovação passa a valer só para o texto aprovado.
- **Widget escondido** voltava uma posição antes da sua, quando outro tinha mudado de lugar.
- **"Corrigido por" da ficha:** desfazer uma correção apagava a marca da correção seguinte.
- **SLA do BPO, prazos da ficha BPO, horário de silêncio e configurações do Timesheet e dos integrantes:** desfazer a primeira mudança era recusado, porque a segunda tinha "mexido no mesmo lugar".

**Exceções estreitadas no detector:** `dado-some` olha qualquer linha ou cartão e também o que fica transparente ou sem largura; `lista-sem-teto` olha dentro de gaveta e conta a marca que mais se repete (um "Ver todos" no fim escondia a lista); o rótulo (`dt`) só escapa da regra `vao` com o valor ao lado; o "0" ao lado de elemento sem texto volta a ser acusado, menos o contador com ícone ou bolinha de cor; `conversa-no-topo` e `corpo-sem-linha` entram na contagem por regra. Elas acharam um caso: no celular, o cabeçalho do integrante no Time escondia fila, cartões pendentes e limite de IA. Agora aparecem.

**Pedidos que entraram junto:** avisos do escritório no app do cliente com "Ver todos (N)"; a rotina marcada como feita fica no lugar até a pessoa sair da lista.

**O widget que piscava.** "Time agora" vazio trocava de desenho 60 vezes por segundo: o "Ver tudo" entrava, o corpo encolhia, o conteúdo de altura cheia encolhia junto e passava a caber, o "Ver tudo" saía, e tudo recomeçava. A conta do transbordo agora é sempre feita sem o rodapé (`components/widgets/widget.tsx`), e a regra nova `pisca` acusa o caso no código anterior (4 casos) e nenhum no novo.

**Frente de widgets.** A medição com as regras novas achou nove widgets com defeito, todos corrigidos na raiz: no tamanho P, a palavra do título que não cabe ao lado do ícone desce inteira ("Comprovaçã/o"); a linha mínima do corpo cresceu; na tabela de documentos a coluna do nome tem largura mínima; "IE" e "IM" não se partem.

### 9. Leitura curta do `e071ea37`

Quatro impedimentos, todos de classe, e uma lista de pontos pequenos. O pedido central foi trocar a confiança na regra estática por uma prova: **todo "Desfazer" que existe tem o seu par "faz A, muda B na mesma linha, desfaz A: B fica"**.

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| 1 | Desfazer o teto dos conectores devolvia 1 de 9 | a ação que grava a mesma chave várias vezes junta o que a tela mostrava em cada entrada, até a última | `nucleo-desfazer.cjs` (nove conectores, com um mudado no meio) e a vigia |
| 2 | Cancelar uma conta e desfazer apagava o que mudou depois | os desfazeres próprios de `equipe.ts` acabaram: saem do diário, com a conferência de cada um (não ficam dois códigos valendo) | `regra-desfazer.cjs`, agora também em `nucleo/`, e `s09c` com a vigia |
| 3 | O fluxo de atendimento recusava o desfazer à toa | a entrada que nasce na primeira edição parte do que a tela mostrava, em qualquer profundidade; mapa de retoques por cima de um padrão declara `retoques()` | a vigia falha quando um grupo nasce com a ação e ninguém disse de onde ele parte |
| 4 | Verbo e particípio sem concordar, em 8 frases | `concorda()` nas 8 e em mais cerca de 50 lugares da mesma classe | `regra-plural.cjs` lê a frase inteira pela árvore do código (acusa 58 pontos no código anterior, com as 8 da leitura) e o detector ganhou os padrões |

**A prova de dois passos.** A vigia (`scripts/lib/vigia-desfazer.cjs`) entra no navegador junto de qualquer roteiro. A cada ação com "Desfazer", ela muda outra coisa em cada linha e em cada grupo que a ação mexeu, desfaz, confere que a ação voltou inteira e que a outra mudança ficou, e devolve o banco ao ponto de antes. O `scripts/qa-desfazer.cjs` leva a cada ponto do inventário e falha se algum ficar sem prova. O inventário é lido do código (68 pontos e 4 botões), e o build falha se um ponto novo não disser em `scripts/lib/pontos-desfazer.cjs` qual roteiro o prova.

**O que a prova achou, e já está corrigido:**

- horário de silêncio, configurações do Timesheet e dos integrantes: o grupo dentro de outro grupo ainda recusava;
- descartar um aviso e desfazer devolvia o aviso como não lido, ou recusava tudo se alguém o tivesse lido;
- guia paga, relatório contábil, pergunta da Consultoria, pedido e reenvio do app do cliente: a segunda mudança na mesma entrada travava o desfazer da primeira;
- arquivo mostrado ou ocultado no app: idem;
- papel do contato no app: mudar o do BPO travava o desfazer do Contábil;
- desfazer a conciliação do BPO deixava a data da conciliação na linha pendente.

**Os pontos pequenos:** o aviso não cobre mais o fim de nenhuma página (a altura da pilha entra no espaço de baixo, em `pe-pagina`); desfazer uma criação recusa se o item mudou depois; o excedente do BPO é uma transação só; o evento do desfazer leva o cliente também em coleções e notas; "volume volume 2026-11" virou uma palavra; linha excluída tem frase própria; `div` dentro de `ul` no app do cliente virou `li`, com a regra `lista-sem-item` no detector; as exceções da `regra-raios` e da `regra-plural` valem por linha.

**Leitura de aviso não é mudança.** Alguém ler um aviso não impede mais ninguém de desfazer a ação que o criou ou o marcou.

**Régua parada por um intervalo.** `pisca` acompanha o tamanho das peças por doze quadros, em todas as frentes. No código, nenhum outro componente decide o rodapé medindo a altura que o próprio rodapé muda.

**O que apareceu no caminho:** a ficha do cliente partia o valor no meio da palavra ("disponív/el") em App e serviços, no computador. A régua não via porque só abria a primeira aba da ficha: agora abre as seis, e também as 12 seções de CRM › Números. A tela "Minha fila" do Início, que nenhuma rota abria, saiu do código, e `desfazerCriacao`, que apagava sem conferir, saiu do núcleo.

### 10. Releitura do `0dcd8137`

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| 1 | "1 divergências", "1 recibos guardados", "2 rejeitado", "o 1 cartão" | a peça que mostra número com legenda (`Numero`, `Contagem`) não aceita mais legenda fixa: o tipo pede o par ou `semPlural(…)`; com um só, `comArtigo` tira o número ("Aprovar o cartão do Fiscal?") | o tipo, a `regra-plural.cjs` e o detector, que lê o número e a legenda em elementos vizinhos |
| 2 | Fluxo do chatbot guardava um rascunho igual ao publicado | o que nasceu com uma edição some quando o conteúdo volta ao original, em qualquer ordem de desfazer, também para mapas e marcas de "alterado" | a vigia e o `qa-edicao.cjs` comparam o estado inteiro, com a chave ausente, nas duas ordens |
| 3 | O resumo do `qa-edicao` veio de uma rodada cortada | o script só grava `resumo.json` se a rodada chegou ao fim e foi inteira, e escreve nele o commit medido | o próprio script; rodada parcial vai para outro arquivo, fora desta pasta |
| 4 | Cada desfazer decidia do seu jeito | uma regra só, no [DECISOES](../DECISOES.md); `devolverTodas` virou uma transação | `nucleo-desfazer.cjs` |
| 5 | Ponto novo podia se esconder atrás de um igual | cada ponto tem id próprio, exigido pelo tipo gerado do inventário (81 pontos); ação que não grava falha; o "B" é um campo de verdade em cada tela | `regra-desfazer.cjs` e `qa-desfazer.cjs` |
| 6 | Sete jeitos de passar uma cópia de antes | o aviso só aceita o objeto que o núcleo fabrica: função à mão não compila e, forçada, não executa | o tipo e a `regra-desfazer.cjs` |
| 7 | O aviso cobria o fim do app do cliente, do portal e das gavetas | `pe-pagina` e `pe-aviso` somam a altura do aviso e o que ele salta (Chat, janela flutuante, menu) | `kit-comum.cjs`, prova 11 |
| 8 | `retoques()` só valia no primeiro nível; `pisca` só via doze quadros | vale em profundidade; um segundo inteiro num caso por widget e largura | `nucleo-desfazer.cjs` e a frente de widgets |
| 9 | "NF-e" e "PGDAS-D" quebravam no hífen | lista fechada em `src/lib/siglas.json`; título, rótulo, selo, célula, descrição e campo do kit não quebram a sigla. Só na exibição: dado, busca e cópia ficam com o hífen comum | detector: palavra da lista partida em duas linhas |

**A prova do detector.** Rodado no build do `0dcd8137` (117 rotas, 1080, demo e 0, 1 e 2 itens), ele acusa 107 vezes, em 35 frases: "1 divergências", "1 recibos guardados", "1 lotes com o cliente", "1 sugestões para confirmar", "2 trava", "PGDAS-D" partido. Cinco dessas frases ("1,4 dia" e parecidas) eram engano do detector, já corrigido. Na frente de widgets apareceu mais um ("1 aceitos"). O que nenhuma rota mostra ("2 rejeitado", "o 1 cartão") está em `prova-plural.cjs` ou é recusado pela regra do build.

**O que a prova mais rígida achou, além do pedido:** contagens fora da lista ("1 vencidas" e "1 pagas" no Fiscal, "2 ativo" na carteira, "1 atrasadas" em Obrigações, "1 vencem hoje" na fila do BPO); chaves vazias que sobravam nos conectores e nas configurações do escritório e do BPO ao desfazer; a lista "Provedor e saúde" do CRM sem teto com 200 itens; "1 aceitos" no eSocial e mais oito números grandes desenhados à mão no Painel, que agora saem de `Contagem` (a regra do build recusa o desenho solto); o número de empregados partido em duas linhas ao lado de um nome comprido; os prazos do SLA que ficavam gravados ao desfazer a mudança na ficha do BPO.

**Junção do `0c6eb31c` (PR 89, WF-CRM).** No lote da central valem as duas mudanças: o `ResumoDoLote` dela e o título com um só cartão ("Aprovar o cartão do Fiscal?"). Em `CartaoEnvio.tsx`, a peça `OQueClienteRecebe` substitui a prévia antiga. Os cinco casos de `rolagem-sem-esmaecido` da ficha `crm-central` (e os da `central-aprovacoes`) não se repetem com o recuo do corte deste branch: 512 casos em volta deles, 0 achados. `#/interna/conversas` com 50 e 200 itens: 20 casos, 0.

### 11. Releitura do `1621abaf`

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| 1 | Editar o fluxo, publicar e "Desfazer" dizia "Já estava como antes." com a mudança no ar | depois de publicar, enviar, aprovar ou fechar, o Desfazer recusa, diz o ato e não mexe em nada. O núcleo descobre pelo estado da própria coisa, ou pela linha onde o ato mora (tema publicado, mês fechado) | `nucleo/banco/consumo.ts`; a vigia do `qa-desfazer.cjs` envia a coisa depois de toda ação em linha com `situacao`, `status` ou `etapa`; dez pares feitos em tela, exigidos pelo inventário (`depois`) |
| 2 | O teto do mês dizia um conector a mais | o aviso conta conectores; a linha do teto vai junto sem contar (`coisa` e `acompanha`) | `nucleo-desfazer.cjs` grava o teto de verdade, em cinco casos |
| 3 | "1200 itens" sem o ponto | `Numero`, `Contagem`, `Kpi`, unidade e `plural` escrevem o milhar | detector, regra `milhar` |
| 4 | Contagem com palavra fixa escondida atrás de uma variável | a regra pergunta ao TypeScript o tipo de cada expressão ao lado de um texto; `Kpi` só aceita o par ou `semPlural` | `regra-concordancia.mjs`, no build, com os seus próprios casos; a régua das telas roda com 0, 1 e 2 itens por padrão |

**A regra decidida pela coordenação:** dentro de uma linha é tudo ou nada; entre linhas, volta o que pode; a recusa diz o campo que mudou depois. O nome de cada campo está em `nucleo/repositorios/rotulos.ts`, e campo sem nome falha na prova.

**Os menores, no mesmo commit:**

- `painel/contabil` saiu da lista de telas "sem outro campo": o fluxo abre a competência, que mora na mesma linha das chegadas, e prova com ela.
- A volta que o núcleo fabrica tem marca que só ele põe. Objeto forçado com `any` lança erro quando o aviso é criado, e não quando a pessoa clica. `conferir` e `nomear` rodam sem poder gravar; a regra do build também olha as funções passadas pelo nome.
- A memória do que nasceu com uma edição é limpa quando os dados são recarregados, e o "Desfazer" de antes recusa dizendo isso. Transação que falha no fim não deixa a memória adiantada. O aviso que a ação criou sai mesmo quando tudo já tinha voltado à mão.
- Sigla em texto solto: 70 trechos passaram para `<SemQuebra>`, e a `regra-siglas.cjs` (nova, no build) recusa os próximos.
- A folha do app do cliente e a lateral do visualizador de documentos ganharam `pe-aviso`.

**O que a prova nova achou, além do pedido:** "faltam 1", "empresas ativas 1" e "revisões do responsável técnico 1" no BPO; "em 0 dias" no lugar de "hoje" nas obrigações; e, dentro da própria regra nova, uma pergunta reaprovada que se lia como "aprovada depois" quando alguém desfazia a segunda aprovação.

**Depois do `31c7fc60`,** antes da releitura terminar: o ato consumia também o que era de outra coisa na mesma linha de estado. Marcar a guia como paga, enviar o resumo do mês e desfazer a guia recusava com "já foi enviado". Agora a situação com nome (`resumo`, `pacote`, `cct`, `previa`) vale só para o que leva o mesmo nome, e o carimbo com nome (`termo_aceito_em`) também. Cinco casos novos no `nucleo-desfazer.cjs` e um fluxo em tela no `qa-desfazer.cjs`. A regra `pisca` passou a contar por peça: acusava lista ao vivo que trocava a linha antiga pela nova (caso trazido pela WF-CRM).

### 12. Releitura do `31c7fc60`

Sem achado no Desfazer. Três frases visíveis erradas, que as três regras deixavam passar:

| # | Ponto | Como ficou | O que pega a classe |
| --- | --- | --- | --- |
| 1 | "falta documentos do cliente final" | `faltam()` concorda com o número gramatical do item ("documentos do cliente" é um item só, no plural) e com o da lista. Vale também para "Chegou documentos…" nos botões da fila e dos contratantes, para "Falta os dados do banco" no Financeiro e para os textos do histórico do BPO | `prova-plural.cjs`; detector: "falta" e "chegou" antes de plural, "faltam" antes de um só |
| 2 | "falta aguardando 3 notas sem XML" | o botão do Fiscal tem `parado`, separado de `falta`: "parado: aguardando 3 notas sem XML". O conector fora do ar, que dizia "falta" seguido da situação dele, também | detector: "falta" seguida de situação |
| 3 | "2 em implantação ainda não conta" | `plural(…)` na frase inteira | `regra-concordancia.mjs` e detector: verbo no meio da frase |

**A regra pelo tipo** foi de 50 para 112 casos provados. Passou a ler: a legenda em propriedade com outro nome, condicional ou com maiúscula; `[…].join`; a função de outro arquivo que devolve o número escrito; a palavra dentro de um componente; a pontuação e o `<br />` entre o número e a palavra; o verbo antes, depois e adiante; a palavra solta ao lado de `plural()`; o par errado (formas trocadas, iguais ou de palavras diferentes); "comando" e "memorando"; o ramo de quem já perguntou pelo 1 e escreveu a outra forma. Deixou de acusar "3 só", "3 hoje", "3 cada" e o texto de outro elemento. Achou mais um no código: "e mais 1, marcados no fluxo", no construtor do chatbot.

**Tamanho de arquivo.** Com 15 itens apareceu "1308 KB" em Arquivos. Havia seis contas de tamanho, cada uma de um jeito (a do chat escrevia "1.5 MB", com ponto). Agora é uma só, `src/lib/tamanho.ts`: a partir de 1.000 KB vira MB, com vírgula.

**Horas, minutos e porcentagem.** Com 200 itens e com valores extremos apareciam "1408 de 20224 h", "1440 min" e "−32787%" no Timesheet, no BPO, no Início e no CRM. Horas e minutos passam por `comMilhar`; a porcentagem do Timesheet acima de mil diz "acima de 999%", como já fazia no Financeiro. O detector deixou de ler como número a chave de um texto sem espaço ("…_352611…").

**Uma conta só para cada tipo de número.** Havia 270 pontos escrevendo número à mão. Agora:

| Tipo | Conta | Exemplo |
| --- | --- | --- |
| inteiro | `comMilhar` (`lib/plural.ts`); com a palavra, `plural` | 1.408 |
| dinheiro | `dinheiro(v)`, `dinheiro(v, 0)` | R$ 1.234,50 |
| porcentagem | `porcento`; variação, `variacao` | 4,62%, +32% |
| duração | `duracao` (de minutos), `horas` (de horas) | 7h20, 31,5 h |
| decimal | `decimal` | 0,50 |
| tamanho de arquivo | `tamanhoLegivel` (`lib/tamanho.ts`) | 1,4 MB |
| planilha exportada; valor dentro de um campo | `paraPlanilha`; `paraCampo` | 1234,50; 1234,5 |

As novas moram em `src/lib/numeros.ts`. A `regra-numeros.mjs`, no build, recusa a conta feita à mão fora delas, com 65 casos provados: vê também a unidade em variável (`{n} {unidade}`), a vírgula posta à mão e, na volta, o campo lido à mão ou preenchido com `String(valor)`. Ela não acusa o inteiro solto, sem unidade ao lado: esse é da regra `milhar` do detector.

- **O que muda à vista:** o ponto do milhar que faltava; o sinal de menos da porcentagem ("−143%", antes com hífen); "49,5 h" na trilha do Societário (antes "49.5 h"); e o teto, "acima de 999%" ou "abaixo de −999%". Conferido comparando o texto das 117 rotas da régua, com a demonstração e com 200 itens, entre o `48dc32a4` e o código novo: nenhuma moeda mudou, e nenhum ano, código, CNPJ, CEP ou telefone ganhou ponto. As trocas de casas e de arredondamento estão na seção 13.
- **Ficam como estavam, de propósito:** o valor dentro do código Pix (ponto decimal, que o padrão pede) e o CSV.

**Sigla que vem do dado.** Com volume, "e-CAC" e "PGDAS-D" ainda partiam em títulos de tarefa e numa tabela da Equipe, porque a `regra-siglas` só lia o texto escrito no código. Agora ela pede `<SemQuebra>` também em volta de `{t.atividade_id}` e `{t.titulo}`, e lê a sigla dentro de um texto montado (`` `… NFS-e …` ``): 60 pontos acertados.

**Defeito desta trilha, achado por essa comparação.** Ao separar `parado` de `falta` (linha 2 da tabela), o lote do PGDAS-D na carteira do Fiscal continuou olhando só `falta`. Os dois clientes parados entraram no "Transmitir em lote": 3 em vez de 1. Esteve no branch do `0c8452ae` ao `08d8f3b0`, e a suíte passava. O lote voltou a deixá-los de fora, com o porquê na tabela, e o `s03-painel-b` agora confere isso (falha no código com o defeito).

**O campo que mostra e o campo que lê.** Conferindo a ida e volta apareceram dois erros que multiplicavam o valor, os dois anteriores a esta releitura:

- **Contrato com centavos.** "Criar nova versão" abria o item com `String(valor)`, "2300.55", e a leitura apagava o ponto: bastava mudar outra coisa do contrato e gravar para o item ir de R$ 2.300,55 a R$ 230.055,00 (a tela "Ver o que muda" mostrava, mas ninguém tinha mexido no valor). Todo contrato que já passou por reajuste tem centavos. O preço da tabela de avulsos, ao ser escolhido, tinha o mesmo erro.
- **Número com vírgula editado no lugar** (`ValorEditavel`, tipo número). Juros de 1,5% abriam como "1.5", e confirmar sem mexer gravava 15%.

Havia oito leituras de campo, cada uma escrita à mão. Agora é uma só, `lerNumero`: lê "1.234,56", "1234,56" e "R$ 49,90"; sem vírgula, o ponto só é milhar quando separa de três em três, então "49.90" é 49,90 (antes, 4990). `paraCampo` escreve o que ela lê. A `regra-numeros` acusava aqui só parte das leituras feitas à mão (3 de 22 formas); o que ela vê hoje está na seção 15. A `prova-numeros.cjs` confere ida e volta de campo, decimal, dinheiro e planilha, os extremos de cada conta e os dois casos na tela. Os campos `type="number"` do BPO e do Timesheet saíram na seção 15.

**Porcentagem com teto e ordem.** Nenhuma tabela ordena porcentagem pelo texto: as da Equipe e da Rentabilidade ordenam pelo número (`b.pct - a.pct`, `a.margem - b.margem`).

**Quem lê `falta`, `parado` e `faltando` para decidir alguma coisa.** Só a declaração do Fiscal teve os dois campos separados; nos outros lugares continua havendo um campo só.

| Dado | Quem lê | O que faz |
| --- | --- | --- |
| declaração do Fiscal (`falta`, `parado`, mais a conferência FIS-004 e o conector) | botão "Transmitir" do cliente e lote da carteira | os dois pela mesma conta, `impedimento()`; o botão apaga e diz o que falta, e o lote deixa o cliente de fora com o porquê |
| | bloco do Simples | só o texto da situação |
| guia do Fiscal (`parado`: conector) | "Gerar" e "Recalcular" | apaga com "parado: …" |
| lote do Contábil ao core (`falta`: conciliação ou etapa) | texto e botão "Enviar ao core" | aguarda e apaga |
| fechamento do Contábil (`parado`: bloqueio da etapa) | quadro de etapas | cor e texto; não decide |
| obrigação (`falta`) | situação "em risco", linha, menu "Cobrar", "Falta esta semana" e "Cobrar em lote" | o lote leva só a aberta com `falta` |
| ação do painel (`falta`) | botão da ação | apaga e diz o que falta |
| cartão que vai ao cliente (`aoCliente.falta`) | cartão no chat, na conversa e na central; "Aprovar os N" | sem botão de aprovar; fora do lote e do número dele |
| pedido do BPO (`faltando[]`) | começo do SLA, conclusão, "SLA estourado", "sem completude", risco, filtro "em dia", relatório e portal | o SLA só começa completo; concluir incompleto é recusado; o atraso não conta contra o BPO |
| variáveis da folha (`recebido`) | "Pedir variáveis em lote" | só os clientes e as variáveis que faltam |
| notas (`faltando[]`) | lista de compras sem XML | só a cobrança do item |
| formulários (`Falta`, `useFormularioApp`) | botão da gaveta, no Financeiro e no app do cliente | apaga e lista o que falta |

Conferidas também as trocas do diff desde o `48dc32a4` que não são só texto (85 trechos): fora o que está aqui, nenhuma decide nada.

**O que a lista achou.** Duas ações em massa pegavam mais do que deviam:

- **Lote do PGDAS-D.** Não olhava a conferência FIS-004 nem o conector fora do ar, que o botão do mesmo cliente exige (S03-A06): o Café Central aparecia "pronta" na carteira e "falta conferência" na aba dele, e o lote transmitia. Agora exige o mesmo, deixa de fora quem já tem cartão aguardando e, na hora de aprovar, confere de novo: conferência reaberta ou declaração já transmitida não sai (antes, um segundo cartão gravava outro recibo por cima). A coordenação manteve a exigência; a demonstração abre com um pronto (seção 13).
- **Variáveis da folha em lote.** Marcava "pedido em lote" também nas que já tinham chegado, e de novo a cada clique.

**Prova de tela de cada lote.** A `prova-lotes.cjs` (nova) tira do banco, por uma conta própria, quem devia entrar, faz a ação pela tela e confere que mudou exatamente isso: Fiscal, Aprovações, Obrigações, DP, Societário (régua de certificados e autorizações), contas a pagar, conciliação, faturamento, revisão de tarefas, Timesheet, conferência do BPO e lote do Contábil ao core. O lote de pagamento do BPO (fornecedor sem dados confirmados) já estava no `s08c-aprovacoes`. A tabela de todos os lotes está na seção 13.

### 13. Releitura do `f9c448fe` e resposta sobre o `4af6b050`

**Trocas de precisão.** A troca das 270 escritas à mão mudou casas decimais e arredondamento em alguns lugares, e isso não estava dito. A regra agora é: alíquota e taxa mostram as casas que o dado tem; medida calculada diz quantas casas quer; confiança e contraste cortam, sem arredondar para cima; zero não tem sinal; dado que falta é "—".

Lista de todas as que mudam casas ou arredondamento, com o antes (`48dc32a4`), o que o `4af6b050` fazia e o que vale agora. As outras trocas escrevem o mesmo valor, só com o ponto do milhar ou a vírgula.

| # | Onde | Exemplo | Antes | `4af6b050` | Agora |
| --- | --- | --- | --- | --- | --- |
| 1 | Porcentagem escrita como veio do dado (`${x}%`): ISS da nota no app do cliente (duas), uso do plano (quatro), SLA e meta do BPO e dos contratantes, margem do BPO e do contrato, participação do sócio, reserva, desconto de acordo, rateio, tetos das gavetas do Início e do Timesheet | 2,125 | 2.125% | 2,13% | 2,125% |
| 2 | Porcentagem com até três casas: juros e multa da política, reajuste (campanha, carta, linha do contrato, cartão), variação da receita recorrente, orçado × realizado | 7,625 | 7,625% | 7,63% | 7,625% |
| 3 | CBS e IBS por ano (sempre com uma casa), Consultoria › Reforma | 1,77 | 1,8% | 1,8% | 1,77% |
| 4 | Medida com uma casa fixa: variação do faturamento e impostos sobre o faturamento (app do cliente), churn e inadimplência (Financeiro) | 1,45 | 1,4% | 1,5% | 1,5% |
| 5 | Confiança de 0 a 1: selo do Painel e conciliação do Contábil | 0,995 | 0,99 | 1,00 | 0,99 |
| 6 | Confiança em %: leitura de documento nas Notas | 0,995 | 100% | 100% | 99% |
| 7 | Contraste, Configurações › Tema (dois) | 4,46 | 4,5:1 | 4,5:1 | 4,4:1 |
| 8 | `pctTxt` do Timesheet: o texto ao lado do gráfico | −32,5 | −32% | −33% | −32% |
| 9 | Barras de horas do Timesheet, número e dica | 1,25; 1.234,5 | 1,25 h (dica "1.25 h"); 1234,5 h | 1,3 h; 1.235 h | 1,25 h; 1.234,5 h |
| 10 | Pilhas de confiança do Timesheet, dica | 1.234,56 | 1234.6 h | 1.235 h | 1.234,6 h |
| 11 | Trilha do Societário, horas feitas e do agente | 5; 49,5 | 5.0 h; 49.5 h | 5 h; 49,5 h | 5 h; 49,5 h |
| 12 | Duração de minutos quebrados (`fmtH`, em todo o Timesheet) | 59,6 min; −90 min | 60 min; −2h-30 | 1h; −2h-30 | 1h; −1h30 |
| 13 | Tamanho de arquivo: anexo no Chat | 1,5 MB | 1.5 MB | 1,5 MB | 1,5 MB |
| 14 | Tamanho de arquivo: comunicação interna, documentos, Arquivos, dados do banco | 1.010 KB; 1.308 KB (só o do banco) | 1010 KB; 1308 KB | 1,0 MB; 1,3 MB | 1,0 MB; 1,3 MB |
| 15 | Tamanho nas bordas | 1.010 B; 999,96 MB; 1.500 MB | 1010 B; 1000,0 MB; 1500,0 MB | 1010 B; 1.000,0 MB; 1,5 GB | 1 KB; 1,0 GB; 1,5 GB |
| 16 | Teto da porcentagem, em toda a parte (antes, só no `pct` do Financeiro) | 32.787 | 32787% | acima de 999% | acima de 999% |
| 17 | Alerta de valor do BPO, mais de dez vezes a média | 40 × | 3900% acima da média | mais de dez vezes a média | mais de dez vezes a média |
| 18 | Zero que vem de número negativo pequeno | −0,04 | -0,0% | −0,0% | 0,0% |
| 19 | Dado que falta: multa sem política gravada, valor nulo, conta sem divisor | — | undefined%; NaN | erro ou NaN | — |
| 20 | Valor de número dentro do campo do `ValorEditavel` | 1,5 | 1.5 | 1,5 | 1,5 (até seis casas) |

Na linha 4 fica a diferença de 1,4 para 1,5: o arredondamento de antes era o do ponto flutuante, e o de agora é o que a pessoa faz na mão.

**Alíquota e taxa: onde alcançava dado real da demonstração.** Só na linha 3 (CBS e IBS: 1,77%, 3,54%, 5,31% e 7,08% apareciam com uma casa, e já era assim antes). ISS, juros, multa, reajuste e taxa do provedor da demonstração têm até duas casas, e por isso o `4af6b050` não mudou nenhum à vista; um escritório com 7,625% veria 7,63%. A alíquota nominal do Simples aparece com uma casa, que é o que a tabela da LC 123 tem. A alíquota efetiva é calculada e continua com duas casas, como antes: o DAS sai da conta inteira, não do número escrito.

**O reajuste também arredondava, no valor.** Para quem dá prejuízo, a campanha soma 3 pontos ao índice e arredondava a uma casa: com índice de 4,62%, a carta e o contrato iam a 7,6% em vez de 7,62%. Agora fica inteiro. E a aplicação lia o percentual de volta do texto da carta sem aceitar o sinal: índice negativo (o IGP-M já foi) virava 0%. Lê os dois. Na demonstração nada muda: os índices têm uma casa e são positivos.

**Regra dos 30% do BPO.** Compara em centavos inteiros: exatamente 30% acima não é exceção, um centavo a mais é. Com a média de R$ 101,60, a conta de R$ 132,08 é exatamente 30% acima e virava exceção pelo resto do ponto flutuante; R$ 132,09 é. (O exemplo que estava aqui, R$ 739,30 e R$ 961,09, não mostra o defeito: no `f9c448fe` ele já dava certo.)

**Frases.** "Chegaram: os documentos…" nos quatro lugares, pelo mesmo `faltam`; o detector passou a ver "Chegou:" e "Falta:" antes de plural, e o contrário. `faltam` aceita ordinal ("13º salário" é um só), número por extenso, "alvarás" e lista vazia.

**O campo que lê, em todos os campos de número.** Varridos todos, não só os oito. Mais quatro liam errado, todos anteriores a esta trilha:

| Campo | O que acontecia |
| --- | --- |
| Contas a pagar › Classificar, percentual do rateio | "33,3" virava 333, porque a vírgula sumia enquanto a pessoa escrevia |
| Fluxo de caixa, cenário livre | "1.234,5" virava 0 |
| Assinatura, advogados e processos | "1.000" virava 1 |
| App do cliente, valor da guia a recalcular | leitura à mão, agora `lerNumero` |

Os campos `type="number"` foram dados como certos aqui, e não estavam: saíram na seção 15.

**Defeito do kit, achado pela varredura.** Dentro de uma gaveta, o número editado no lugar abria com o foco em "Menos 1", e não no campo: Enter mudava o valor em vez de confirmar, e o que a pessoa digitava não entrava. A gaveta tomava de volta o foco, e o Radix escolhia o primeiro botão. O foco agora abre no que se edita (`foco.ts`), no painel e na folha do celular, para todos os tipos. A `prova-numeros` abre 88 números e dinheiros em 17 telas e gavetas e confere que o foco cai no campo e que Enter sem mexer não muda o texto nem o banco.

**Os lotes do app e o caso que cobre cada um.** A pergunta é sempre a mesma: quem fica de fora, e o que muda é exatamente quem devia entrar?

| Lote | Quem fica de fora | Caso |
| --- | --- | --- |
| Fiscal, "Transmitir em lote" do PGDAS-D | sem conferência, com falta, parado, conector fora do ar, cartão esperando, já transmitida | `fiscal`; e no momento de aprovar, pelos dois caminhos, `pgdas` (novo) |
| Fiscal, "Enviar N guias" | paga, vencida por recalcular, sem DAS | `guias` (novo) |
| Notas, "Marcar todos" e capturar | captura parada ou sem configuração | `captura` (novo) |
| Obrigações, "Cobrar em lote" | sem falta, já entregue | `obrigacoes` |
| Obrigações, prorrogação de prazo | outra competência, já entregue | `prorrogacao` (novo) |
| DP, "Pedir variáveis em lote" | quem já mandou | `dp` |
| Societário, régua de certificados e "Pedir acessos" | já na régua, já confirmado | `societario` |
| Contábil, lote ao core | com conciliação ou etapa pendente | `contabil` |
| Gestão, redistribuir e férias | tarefa concluída, de outra pessoa | `gestao` (novo) |
| Gestão, "Gerar agora" do processo | cliente inativo, quem já tem a tarefa, também concluída (só a cancelada deixa gerar de novo) | `processos` (novo) |
| Ações da aba na carteira | cliente só de BPO | `acoes` (novo) |
| Aprovações, "Aprovar os N" | cartão que espera confirmar o remetente | `aprovacoes` |
| Início, "Decidir em lote" | decisão que pede escolha | `avisos` (novo) |
| Tarefas, aprovar em revisão | quem não está em revisão | `tarefas` |
| Timesheet, confirmar os marcados | sem sugestão, de outra pessoa | `timesheet` |
| Financeiro, agendar contas a pagar | com alerta, acima da alçada, outra etapa | `pagar` |
| Financeiro, "Aceitar as seguras" | sem regra aprovada | `conciliacao` |
| Financeiro, faturamento do mês | sem contrato, só avulso, nota rejeitada | `faturamento` |
| Financeiro, cartas e aplicação do reajuste | passou da faixa (vai para conversa), suspenso, outra data-base | `reajuste` (novo) |
| Financeiro, convite de Pix Automático | já convidado | `pixautomatico` (novo) |
| BPO, conferir em lote | conta que a própria pessoa digitou | `bpo` |
| BPO, montar e enviar o lote de pagamento | conferida mas não posta no lote, de outra empresa; fornecedor sem dados confirmados | `lotebpo` (novo) e `s08c-aprovacoes` |
| BPO, "Aceitar as sugestões seguras (N)" | sugestão incerta, de outra empresa | `segurasbpo` (novo) |
| BPO, "Sincronizar a carteira (N)" | sem API, credencial vencida, desconectado | `sincronizarbpo` (novo) |
| BPO, "Revogar tudo" no encerramento | conta e ERP de outra empresa | `revogar` (novo) |
| BPO entre escritórios, "Importar N empresas" | repetida na lista, já na carteira, CNPJ inválido | `importarempresas` (novo) |
| Entrada do escritório, "Gravar N clientes importados" | desmarcado, já cadastrado no meio tempo | `importarclientes` (novo) |
| DP, "Importar no core" | outro cliente, folha já importada | `folha` (novo) |
| Minha conta, "Encerrar as outras sessões" | a sessão em uso | `sessoes` (novo) |
| BPO, aplicar a redistribuição sugerida | o que foi concluído ou mudou de mãos no meio | `redistribuirbpo` (novo) |
| BPO entre escritórios, "Cobrar a bola parada" | item fechado, com a bola conosco, de outro contratante | `cobrarbola` (novo) |
| Raio-X, "Aceitar sugestões" | o que já foi decidido | `raiox` (novo) |
| Entrada do escritório, campanha de acessos | acesso já confirmado, cliente só de BPO | `campanha` (novo) |
| CRM, comunicado, "Reenviar por e-mail aos N" | — | **sem caso:** o botão responde "feito", mas não grava nada. A tela é da WF-CRM; avisada |

Os nomes da última coluna são os casos da `prova-lotes.cjs`, que se roda inteira ou por nome. "Baixar tudo" e "Marcar como lidas", no app do cliente, não excluem ninguém.

**O que os casos novos acharam**, todos anteriores a esta releitura:

- **Guias.** "Enviar N guias" levava também a paga e a vencida, com o valor antigo. O cartão agora calcula valor e vencimento na hora.
- **Captura.** "Marcar todos" marcava quem a SEFAZ recusa, e o resumo não dizia quem ficou fora por falta de configuração.
- **Processos.** "Gerar agora" criava tarefa para cliente encerrado quando a lista era escolhida à mão, e repetia tudo a cada clique.
- **Campanha de acessos.** A lista era de exemplo (dois em cada três clientes, pela posição). Agora é a do Societário.
- **Ações da aba.** Diziam "11 clientes da carteira" e levavam 8. A linha conta os mesmos do lote.
- **Início.** "45+45 ou 90 dias?" entrava em "Decidir em lote", que só sabe dizer sim. Fica fora (aceito pela coordenação; ver `DECISOES.md`).
- **Pix Automático.** O convite fica gravado no contrato, um a um, depois de o provedor aceitar. A tela diz "Convidado em 18/11", o lote só leva quem não tem convite e "Reenviar" é por cliente. Se o provedor cair no meio, "tentar de novo" leva só os que faltaram.

**A demonstração abre com o lote do PGDAS-D pronto para um.** O Café Central nasce com a conferência de outubro aprovada por Fernanda Lima em 17/11, com o registro no histórico. A tela abre com "1 cliente pronto; 2 de fora". Os dois de fora estão parados, cada um pelo seu motivo (Padaria: receita R$ 3.120 abaixo das notas; Loja Bela Vista: aguardando 3 notas sem XML), e também sem conferência, que a linha diz junto. Um cliente só sem conferência, sem mais nada parado, não existe nos dados.

**Registrado para depois**, sem mexer agora:

- A `regra-numeros` deixa passar: `n + ' h'`, `+ '%'`, `.concat`, `[n, 'h'].join`; o JSX partido (`{n}{' '}h`, `{n}&nbsp;h`, `<strong>{n}</strong>%`, `{n} <span>min</span>`); a moeda à mão (`` `R$ ${x}` ``, `R$ {x}`); `unidade="h"`; `toPrecision`. São 20 de 43 formas erradas testadas.
- A `regra-concordancia` acerta 54 de 62: escapam a legenda com maiúscula em propriedade, `&nbsp;`, `plural()` seguido de "já foi paga", `${n} - itens` e `${n} × itens`.
- A regra `milhar` do detector deixa passar "Todas (2466)", "de 20224 h", "R$ 12345,00", "-32787%" com hífen, "em 12345 itens", "até 5000" e "1440h", e acusa telefone e CNPJ só com dígitos e sem rótulo.
- A `regra-siglas` vê 3 de 12 formas: não vê `?.`, `??`, texto montado só com `titulo`, nem `.join`. Dez lugares conhecidos: `painel/fiscal.tsx` (quatro), `painel/obrigacoes.tsx`, `cliente/{bpo,conversa,assinaturas,inicio}.tsx` e `timesheet/ConfirmacoesTela.tsx`.

### 14. Chaves de lista e console

**A gaveta com 200 travava.** Em Configurações › Armazenamento, "Pastas sem cliente", a chave da linha era o nome da pasta e o seletor de cada linha usava o nome do cliente como valor. Com 200 clientes há nomes repetidos, e o React reclamava de cada um em cada linha: 18.746 erros numa abertura. Agora são 0, e a rolagem responde em cerca de 0,3 s na primeira vez e 0,03 s depois. O `s09d` afirma as duas coisas.

**O seletor escolhia o cliente errado.** Com o nome como valor, escolher o segundo de dois homônimos escolhia o primeiro. O valor é o id, e o homônimo aparece com o CNPJ ao lado (`lib/opcoes-cliente.ts`): pasta sem cliente, primeira conexão do armazenamento, pedido do BPO entre escritórios e do portal do convidado. O pedido guarda também o id da empresa, e "N na fila" conta por ele. O que já estava guardado pelo nome continua sendo lido.

**Toda chave feita de nome saiu**: cerca de 180, em 82 arquivos. Vira o id; sem id, a posição com o nome. Onde a lista encolhe com a pessoa dentro dela (grupos da revisão, das pendências e da carteira) a chave é o que já é único, com o motivo escrito na linha: com a posição junto, um grupo que sai tiraria o foco dos outros. A `regra-chaves.mjs` barra no build, com 45 casos de prova.

**O console conta como falha** na régua e em todos os roteiros, por um navegador só (`scripts/lib/navegador.cjs`). Os avisos do React só existem no build de desenvolvimento: no de produção, em que a régua e a suíte sempre rodaram, a chave repetida não aparece. A régua agora reprova a rodada feita num build de produção, e os roteiros avisam.

Quantos apareceram na primeira passada com o console ligado (117 rotas a 1440, em demo, `cen:i0`, `cen:i1` e `cen:i200`, com as chaves já trocadas): **11 de 445 casos**, de cinco origens.

| Onde | O que era |
| --- | --- |
| Gestão, Relatórios consolidados e auditoria | **Defeito à vista, na demonstração também.** Com menos de 40 eventos, cada um saía duas vezes, e uma das duas com a hora de agora no lugar da hora do evento. A lista juntava o banco com uma cópia do próprio banco. Vale também para o CSV. Derrubava ainda o `s04`, o `kit-comum` e a `prova-de-data` |
| Configurações, Armazenamento | o seletor de cliente por nome (acima) |
| Time e chat do integrante; CRM, Conversas; app do cliente, Avisos (com 200) | só no cenário: a mensagem clonada levava o id da original por dentro |

**O Lab tinha 44 achados que a última rodada não viu**, porque as regras endureceram depois dela. De console, nenhum. Todos corrigidos:

- **Título em colunas.** Na confirmação, um título com "R$" ou sigla ("Emitir a NFS-e para…?", "Cancelar a NFS-e…?") quebrava em três colunas: o que segura a sigla devolvia o texto em pedaços, e num título flexível cada pedaço vira coluna. Agora é sempre um elemento só (`lib/siglas.tsx`), em todo o kit.
- **Dias sem o ponto do milhar** ("há 1234 d") nas tarefas, no cartão da tarefa e nos honorários da ficha do cliente. A `regra-numeros` passou a ver o "d".
- **"e-mail" e "CT-e" partidos** no código de acesso, no primeiro acesso, na linha do tempo e nos prazos da aba.
- **Linha do tempo:** o traço vertical estava solto dentro da lista; saiu de dentro.

**A demonstração abre "Decidir em lote" com duas.** A terceira decisão é a do Societário, que já existia no chat dele: a JUCESP devolveu a alteração contratual da Metalúrgica Andrade (SOC-031), falta a Helena Andrade assinar. "45+45 ou 90 dias?" continua fora do lote. Decidida no Início, fica decidida no chat, e o contrário também. O aviso da mesma exigência dizia "vence em 14 dias", com a tarefa em 21/11: diz a data.

### 15. Releitura do `f9c448fe` ao `546c07c1`: o campo e quem fica de fora

**A regra do campo de número.** O campo lê exatamente o número que a pessoa vê, ou recusa dizendo por quê. Nunca adivinha e nunca cai num padrão calado.

- **A leitura é estrita.** `lerNumero` só aceita número inteiro de ponta a ponta: com "R$" na frente, "%" no fim, ponto de milhar de três em três e uma vírgula. "45+45" era lido como 4545, "1e3" como 13 e "1,234.56" como 1,23, sem aviso; agora são recusados.
- **Texto livre tem extrator próprio.** `valorNoTexto` responde quando há um valor em reais, e um só ("aprox. R$ 360", "R$ 1.500."). Nenhum, dois ou uma conta ("2x R$ 180"): não responde.
- **A comanda não fatura sem valor.** Sem valor escrito nem preço na tabela, o faturamento usava R$ 300. Agora o botão fica parado, a linha diz o que está escrito e pede o valor, e o cartão mostra de onde ele veio.
- **Cada campo tem mínimo e máximo**, com a frase. "2.125" num campo de juros é 2125%: a frase mostra o que foi lido e sugere "2,125".
- **Um campo só.** `CampoNumero`, no kit de formulário, em 50 lugares de 25 arquivos: não reescreve o que a pessoa digitou, mostra a frase embaixo e segura o "Salvar" da gaveta e do modal enquanto houver erro. Saíram todos os `type="number"`, que apagavam o texto inválido sem dizer.
- **A prova digita em todos.** A `prova-numeros` escreve "2.300", "2,5", "1.234,5" e "1,234.56" em cada `CampoNumero` e compara com o código: campo sem caminho na prova é falha.

**O que a `regra-numeros` vê do campo, e o que não vê.** Ela acusa texto livre que vira número por `Number`, `parseFloat`, `parseInt` ou `+t` (com ou sem `replace`, `replaceAll` ou `split`/`join` antes), número com casas que vira texto por `String`, `toString` ou crases, e `type="number"`. Passam a lista fechada, o pedaço cortado por posição, a medida de CSS e o `type="range"`; o resto, só com `// numero: motivo` na linha. Na volta para o texto ela depende do nome (valor, preço, custo, honorário, juros, multa, margem, percentual): com outro nome, não vê. São 99 casos de prova.

**Quem fica de fora.**

- **"Gerar agora" recriava a tarefa concluída.** Só a cancelada deixa gerar de novo. Se ninguém entra, a mensagem diz qual é o caso: ninguém ativo, ou todos já têm. A regra do processo pede um dia do mês (antes, sem dia, valia o 10).
- **PGDAS-D no momento de aprovar.** Entre o pedido e o "sim" outro cartão pode ter transmitido, a conferência pode ter sido reaberta e o conector pode ter caído. O lote e o cartão do cliente conferem de novo pela mesma conta do botão (`s03/transmissao.ts`). Já transmitida não troca de recibo, e o aviso diz quem ficou de fora e por quê.
- **Cliente que já saiu.** A situação "encerrado" chegava à tela como "ativo". Agora chega como é, e Fiscal, Contábil, Consultoria, Notas, campanha de acessos e Ações da aba o deixam de fora. Há um na semente dos cenários, e um em todos os casos da `prova-lotes`.
- **Captura marcada à mão.** O botão levava quem estava marcado e já não podia capturar. Conta e ação agora levam só quem pode, e a tela diz quantos ficaram.
- **Importações.** Dois cartões da mesma folha importavam duas vezes, a implantação gravava de novo quem foi cadastrado enquanto o cartão esperava, e a linha colada duas vezes virava duas empresas.

**A semente nova chega a quem já tinha o banco.** Não chegava: quem abriu a demonstração antes ficava com os dados velhos. A semente ganhou versão (`semente/versao.ts`). Ao abrir, entram as linhas novas e as corrigidas que ninguém tocou; o que a pessoa mudou fica, e o que ela apagou não volta. Vale para os adaptadores locais; o Supabase não muda.

**Centavos no pagamento.** O lote do BPO e a aprovação no app do cliente mostravam valores arredondados: a conta de R$ 101,60 aparecia como R$ 102 na hora de aprovar. Nesses dois lugares, conta e total saem ao centavo. Virou regra para o sistema todo (seção 16).

**Também mudou.** A múltipla escolha curta abre com o foco no "Pronto". O detector acusa porcentagem com mais de três casas ("33,333333%"). O Lab tem a ficha "Campo de número".

**`app/src/nucleo` não mudou só texto.** Nas duas últimas entregas mudaram a leitura do tamanho em bytes, a semente (a conferência do Café Central), o texto do histórico do BPO e, nesta, a situação "encerrado", a versão da semente e o cliente encerrado dos cenários.

### 16. Centavos em todo valor, e a comanda que esquecia

**A regra dos centavos.** Conta, fatura, cobrança, pagamento, guia, alçada e linha de extrato mostram os centavos. Arredonda só o resumo: indicador, gráfico, análise e projeção, e o número ali não decide nem paga nada.

- **Na origem.** As funções de dinheiro do BPO, do Financeiro, do Timesheet, do Painel e do histórico do BPO arredondavam por padrão. Agora o padrão é com centavos, e o resumo pede o contrário.
- **O resumo se declara.** `data-resumo` marca o indicador do kit, as barras, as tabelas de rentabilidade e resultado, o orçamento e a projeção de caixa.
- **A régua cobra.** A regra `sem-centavos` acusa valor em reais sem centavos fora de `data-resumo`; "R$ 5 mil" e "R$ 78 milhões" passam. Na demonstração a 1440 ela acusava 332 valores.
- **Resumo não decide.** `resumo-com-acao`, na régua, acusa botão, campo, cartão ou linha de conta dentro de um bloco marcado, e o botão marcado que aprova, paga ou envia. `regra-resumo.mjs`, no build, acusa o mesmo no código e também o valor arredondado fora de um resumo, inclusive o que vai dentro de um `onClick` (na seção 17, 59 casos de prova). A regra de build não vê o componente que esconde um botão com outro nome, nem o valor arredondado por outra conta.
- **O que a conferência achou.** Os estudos da Consultoria levavam o valor arredondado ao cartão que se aprova; também ficaram ao centavo o honorário na ficha do contrato, o custo-hora e o saldo da conciliação.
- **App do cliente:** o lote no Início, a alçada das pessoas e a parte de BPO inteira: a proposta de alçada que o sócio aceita mostrava os limites arredondados. As faturas do app são da WF-CRM.
- **A semente subiu para a versão 3**, com 21 textos que traziam o valor arredondado.

**O valor da comanda sumia.** O valor dito para a comanda em Contratos ficava só na tela: ao sair, perdia-se. Agora vai para a tarefa e desfaz como os outros. Quem achou foi o roteiro de edição, que passou a alcançar também o WhatsApp do lead.

### 17. Releitura do `ff71ed67`: o que se grava é o que se mostrou

Três regressões das próprias trocas desta trilha e um lote. O documento dizia que nenhum lote levava cliente encerrado, e não era verdade: a frase valia para os seis lugares conferidos, e não para os outros.

**O campo de número grava ao confirmar.** O campo que gravava a cada tecla guardava o começo do número: quem digitava 9999 num campo de até 744 deixava 99 gravado, e a tela mostrava o erro. Agora o `CampoNumero` tem dois modos, e só um deles se usa por vez:

- `onMudar`, no formulário: diz o número ou "não vale" (`null`), e o botão que salva trava enquanto não valer.
- `onGravar`, no campo sem botão: grava ao sair ou no Enter, só se o texto inteiro vale. Senão, fica o que estava.

A `regra-numeros` recusa o `onMudar` que joga fora o "não vale" (`v !== null && …`, `v ?? 0`, `if (v)`), com 9 casos novos. A `prova-numeros` digita "99999999999999" tecla a tecla em todo `CampoNumero` do código e confere que nada foi gravado, que o erro aparece e que nenhum botão aceita.

**Dinheiro que se grava vai ao centavo.** A antecipação de lucros mostrava centavos e criava a conta arredondada. Agora a conta é a que está na tela, e a soma fecha (quem leva a diferença do rateio mudou na seção 18). A mesma conta (`centavos`, em `lib/numeros.ts`) entrou no custo-hora, no custo por cargo, no honorário e nas variáveis do Timesheet, no crédito de SLA e no rateio do BPO e no custo proposto do Financeiro. A `regra-resumo` passou a acusar `Math.round`, `floor`, `ceil`, `trunc`, `toFixed(0)`, `| 0` e `~~` sobre dinheiro.

**O cenário do Caixa não salva zero.** Campo vazio ou inválido trava "Salvar cenário", e a tela diz que a projeção à vista é a base. "R$ mil" aceita três casas: 1,234 é R$ 1.234,00.

**Cliente encerrado fica fora de todos os lotes.** Além dos dois apontados, outros cinco não olhavam a situação: régua de certificados, pré-requisitos das Obrigações, faturamento e Pix Automático, reajuste e BPO. Os cartões conferem de novo ao aprovar, porque o cliente pode sair entre o pedido e o "sim". A lista fixa de ids saiu do DP e do comunicado. O caso `encerrados`, da `prova-lotes`, roda cada lote, encerra um cliente da semente que estava nele e roda outra vez; onde há cartão, encerra também entre o pedido e a aprovação.

São 16 no roteiro (lista `LOTES`): os 14 desta releitura e os dois que entraram na seguinte (seção 18).

| Lote | Encerrado antes do pedido | Encerrado antes do "sim" |
| --- | --- | --- |
| 1. DP, pedir variáveis | sai | não há cartão |
| 2. Societário, régua de certificados | sai | sai |
| 3. Societário, autorizações paradas | sai | sai |
| 4. Obrigações, cobrar pré-requisitos | sai | sai |
| 5. Financeiro, lote de cobranças | sai | o cartão já está na tela: é o mesmo caso |
| 6. Financeiro, convites do Pix Automático | sai | não há cartão |
| 7. Financeiro, cartas de reajuste | sai | sai |
| 8. BPO, sincronizar a carteira | sai | não há cartão |
| 9. Notas, captura | sai | não há cartão |
| 10. Fiscal, PGDAS-D em lote | sai | sai |
| 11. Ações da aba, versionar perfil | sai da lista | não se aplica |
| 12. Campanha de acessos | sai da lista | não se aplica |
| 13. Comunicado, escolher clientes | sai da lista | não se aplica |
| 14. Processos, "Gerar agora" | sai | não há cartão |
| 15. Fiscal, "Enviar N guias" | a tela do cliente sai com ele | nada é enviado, e o aviso diz por quê |
| 16. Contábil, lote ao core | a tela do cliente sai com ele | nada é enviado, e o aviso diz por quê |

**Os pequenos.**

- **Valor no texto livre.** Se há espaço dentro do número, ou se depois dele vem "mi", "mil", "a", "ou", "/", "menos", "%", "x" ou outro número, o app pergunta. A sugestão do chat usa a mesma leitura.
- **Feriados.** Nem o calendário do atendimento nem o do escritório aceitam data repetida, e a frase diz qual já está lá. A chave da lista é o id.
- **Espera do atendimento** ("já vamos atender") fica gravada. Antes, perdia-se ao sair da tela.
- **"Conciliação até o dia" e "Relatório até o dia"** vão até 28.
- **"A cada 15 dias"** era lido como dia 15. Não é o que a pessoa disse: agora a tela explica que o processo se repete num dia do mês e pede o dia.

**A régua mede a tela parada.** Ela só esperava as transições de CSS e os avisos do canto. Um widget que entrava por animação, ou a grade que o acomodava depois de medir, saía como `sobreposicao`; e duas linhas de mesmo texto na linha do tempo, uma que chega e outra que sai, saíam como `pisca`. Agora ela espera as peças ficarem no lugar e, se algo mudou enquanto media, mede de novo. Nada é descartado por ter aparecido uma vez só. A `prova-regua` (nova) monta sete páginas mínimas: a régua antiga errava três delas.

**Um widget não passa por cima do outro.** Quando um widget crescia, o de baixo deslizava até o lugar novo com atraso, e por cerca de um quarto de segundo os dois se cobriam (a WF-CRM mediu quadro a quadro). O mesmo acontecia ao mover, redimensionar, desfazer e arrastar. Agora ninguém desliza: todos mudam no mesmo quadro, e quem a pessoa fez mudar de lugar aparece já na posição final, com um esmaecido curto (sem ele, no movimento reduzido). A `prova-movimento` (nova) amostra cada quadro dessas ações no Início e no Fiscal, em quatro larguras, com e sem movimento reduzido, e acusa qualquer sobreposição. Na grade antiga ela acusa quase todas as cenas.

**Tempo de rolagem sem depender da carga.** No `s09d`, a gaveta com 200 linhas é rolada do topo ao fim três vezes, o tempo é contado dentro da página e vale a melhor passada. Com a máquina ocupada deu cerca de 190 ms; com a página travada de propósito (`TRAVAR=1200`), reprova nas três.

**Roteiro não cai por carga.** Com a máquina ocupada, quatro roteiros caíram na primeira passada do `29fec98a`, todos por tempo fixo de espera ou por um aviso na frente do botão. Nenhum era defeito da tela.

| Roteiro | O que caía | Agora |
| --- | --- | --- |
| `prova-movimento` | o aviso de um integrante entrava na frente do "Desfazer" | abre a pilha e clica no aviso certo; se mover não muda a grade, tenta o widget seguinte |
| `qa-financeiro-bpo` | a borda da lista era lida 200 ms depois de rolar | espera o estado certo, até 8 s; sem rolar a lista, de propósito, reprova |
| `prova-de-data` | a altura da lista ainda se acomodava | vale a leitura que se repete três vezes seguidas |
| `kit-comum` | a tela de conectores ainda não tinha montado | espera o botão, até 10 s |

**Sigla no cartão "está fazendo".** A régua achou "SEFAZ-SP" quebrada no hífen em `#/inicio/time`, a 768. O título e as etapas do cartão passam por `SemQuebra`. A `regra-siglas` não vê texto que chega por propriedade, lacuna já registrada.

**O que as regras pegam, e o que passa.**

| Forma | Quem pega |
| --- | --- |
| `div role="button"` dentro de resumo | a régua |
| botão marcado `data-resumo` que aprova, paga ou envia | a régua pela palavra, a `regra-resumo` pelo `onClick` |
| indicador clicável que aprova | a `regra-resumo`, pelo `onClick`; a régua, só se a palavra estiver na tela |
| texto de cartão montado em repositório (`resumo_humano`) | a `regra-resumo`, que lê `src` inteiro menos o Lab; a régua, quando o cartão está à vista |

### 18. Releitura do `c92b75c4`: encerrado não é o mesmo que recém-chegado

**A regressão.** O conserto dos encerrados usou uma pergunta só ("é atendido?") para duas coisas diferentes. Quem acabou de entrar pelo CNPJ fica em "aceito", que a tela agrupa com as propostas, e por isso sumia de "Sem contrato", de "Novo contrato" e de "Acessos pendentes"; com contrato ativo, não era faturado. Agora `lib/carteira.ts` tem uma pergunta para cada coisa:

- `continua`: não encerrou. É a dos lotes, da cobrança e dos cartões ao aprovar.
- `jaECliente`: de "aceito" em diante. É a da campanha de acessos.
- `emAtendimento` e `doContabil`: a rotina do mês já corre. Ficam só onde o assunto é a rotina.

Cada uso, um por um:

| Onde | Quem fica de fora | Por quê |
| --- | --- | --- |
| Financeiro, contratos vigentes (receita, Pix, reajuste) | encerrado | contrato ativo se fatura, mesmo antes da implantação |
| Financeiro, "Sem contrato" e "Novo contrato" | encerrado e prospect | o contrato é parte da entrada; prospect ainda não fechou |
| Financeiro, lote do mês, cartas e aplicação do reajuste (ao aprovar) | encerrado | mesma conta da lista |
| Societário, régua de certificados (lista e aprovação) | encerrado | quem entra pode trazer certificado a vencer |
| Societário, "Acessos pendentes" (lista e aprovação) | encerrado | é ali que se cuida dos acessos de quem entra |
| Obrigações, pré-requisitos (lista e aprovação) | encerrado | só entra tarefa que existe; se existe, alguém a espera |
| DP, variáveis (ao aplicar) | encerrado | quem está na lista só sai dela se encerrar |
| DP, lista da folha | encerrado, prospect, proposta e aceito | a folha do mês começa com a implantação |
| CRM, escolher clientes do comunicado | encerrado | a pessoa escolhe um a um |
| Implantação, campanha de acessos | encerrado, prospect, proposta e só BPO | quem acabou de entrar é quem mais precisa da procuração |
| BPO, sincronizar a carteira | encerrado no cadastro ou no BPO | já era assim |
| Fiscal, transmitir o PGDAS-D | encerrado, prospect, proposta e aceito | não há mês a declarar; a frase agora diz qual dos dois casos é |
| Fiscal, Contábil, Consultoria, gatilhos e Ações da aba (carteira) | encerrado, prospect, proposta, aceito e só BPO | rotina do mês |
| Fiscal, "Enviar N guias", e Contábil, lote ao core (ao aprovar) | encerrado | novos nesta releitura |

O caso `aceito`, da `prova-lotes`, faz o caminho inteiro na tela: cadastra pelo CNPJ, confere que nasceu em "aceito", pede o acesso, acha o cliente em "Acessos pendentes" e em "Sem contrato", cria o contrato em "Novo contrato" e aprova o lote.

**O cartão do faturamento mostra o que a ação leva.** O 142 estava escrito na semente, e o aviso somava outro número. Agora uma conta só (`numerosDoLote`) alimenta o cartão, no chat, na central e na Cobrança, o bloco, a Visão, o aviso, o histórico e o que fica gravado no lote. Com um cliente a menos, o cartão muda na hora. A semente passou a fechar: 7 clientes com fatura aberta aqui e 135 da carteira só nos totais, 142 ao todo, R$ 203.120,00. Por isso ela subiu para a versão 4.

**Rateio entre sócios.** `repartir`, em `lib/numeros.ts`: cada parte vai ao centavo de baixo e a sobra fica com quem tem a maior. A soma fecha e nenhuma parte fica negativa, com qualquer número de sócios e com pesos que não somam 100. Com 7 sócios iguais e R$ 0,04, o primeiro leva os quatro centavos e os outros, zero; quem fica com zero não ganha conta a pagar. A `prova-numeros` confere 81 combinações.

**Aviso de sucesso só quando aconteceu.** Sem lucro no mês, "Antecipar lucros" fica desligado e a tela diz por quê; a gaveta recusa do mesmo jeito. Os irmãos que diziam "feito" depois de uma recusa: novo contrato com itens, conciliação pela regra, aprovação de contas que esperam o segundo sócio, cartas e reajuste sem ninguém, trazer o financeiro atual, conectar ERP ou banco no BPO e "ficou pausada" na ficha da tarefa.

**Dois defeitos de tela, achados na mesma medição, em Rentabilidade no celular.**

- Em "De onde vem o custo?", um valor de bilhão partia no meio: "R$ 1.234.567.890,1" e um "2" sozinho na linha de baixo. Achado da régua, no cenário de valores longos. Os rótulos e valores de lá e da gaveta "Propor reajuste" passaram a uma peça só (`CaixasDeValor`), em que o número não parte e a caixa que não o comporta ocupa a linha inteira.
- Na gaveta "Propor reajuste", a frase "Honorário sugerido: R$ 9.250,00" virava três colunas, com o valor partido em três linhas, já com os valores comuns. A régua não abre gavetas; achado da prova nova (`prova-numeros`, parte `largos`), que confere os valores em reais da tela e da gaveta em 360 e 390, com valores comuns e longos. No código de antes ela acusa 6 dos 8 casos.

Só o Timesheet muda. `comum.tsx` é usado por Meu tempo, Confirmações, Equipe, Rentabilidade e o lançamento; `acoes.tsx`, por Meu tempo, Confirmações, Equipe e Rentabilidade; `RentabilidadeTela.tsx`, só pela rota dela em `Plataforma.tsx`. Comparada a compilação de produção de antes e de depois, sem compactar, o código só difere nesses três módulos; no CSS entram as duas regras da peça nova e sai uma que ninguém mais usa.

**Cinco enganos dos roteiros, achados na medição deste código.** Nenhum era da tela.

- A régua acusou "0 NFS-e" em Cobranças, no cenário de 15 itens, como zero que sobra no código. É a contagem de uma cobrança ainda sem nota emitida. O detector agora separa o "0" sozinho, que é sobra, do "0 " escrito antes da palavra; a `prova-regua` ganhou os três casos.
- O `qa-edicao` parou em três pares do fluxo do chatbot. Ao tirar o contador `versao` do texto da linha, o roteiro deixava uma vírgula sobrando quando ele era o último campo, e a comparação não podia ser lida. Corrigido, os 59 casos do fluxo passam.
- A `prova-lotes`, no lote de convites do Pix Automático, lia o banco 4 segundos depois do primeiro convite. O lote vai um a um, e os outros quatro podem levar até 5,6 segundos: na conferência da coordenação faltou o último da fila. Medida instante a instante, a gravação não perde nenhum, nem com o processador seis vezes mais lento. A prova agora espera a tela dizer que terminou e, em todos os lotes, só lê quando o banco para de mudar.
- O `qa-edicao` não achou a aba Fluxo do chatbot com a máquina ocupada: esperava 1,2 segundo pela tela, fosse qual fosse a carga. Agora espera a tela montar. Com o processador 12 e 20 vezes mais lento, a versão antiga falha com a mesma mensagem e a nova acha a aba.
- O `qa-financeiro-bpo`, na conferência da coordenação, não achou o texto da lista vazia no Lab. É a primeira visita ao Lab, cujo código só é baixado ali: com o processador seis vezes mais lento, no servidor de desenvolvimento, leva 12,5 segundos, e a prova dava 8. Agora espera a ficha montar antes de conferir.

**Escape cancela.** No campo que grava ao sair, Escape devolve o valor guardado, e sair depois não grava nada. Está na `prova-numeros` (com número, vazio, letra e valor inválido) e no `qa-edicao`, pela ficha "Campo de número" do Lab.

**Ao soltar um arrasto**, o cartão levantado some onde está. A `prova-movimento` acompanha o cartão depois de soltar: com a animação antiga, acusa que ele desliza por 9 quadros. O foco do teclado já ficava no cartão movido, pelo menu e pela alça; a prova agora confere.

## Contagem

### Rodada final, depois da segunda leitura

No código `e071ea37` (depois dele, só documentos): 500 casos por variante, em 390, 768, 1024, **1080** e 1440, nas variantes demo, escuro, `cen:i0`, **`cen:i1`**, `cen:i200`, `cen:i15.tl.ve` e `cen:i50.ts:escuro`.

| Módulo | Rotas | Casos | Achados |
| --- | --- | --- | --- |
| Início | 3 | 105 | 0 |
| Painel | 16 | 560 | 0 |
| Tarefas e trilhas | 4 | 140 | 0 |
| Timesheet | 13 | 430 | 0 |
| Comunicação interna | 4 | 140 | 0 |
| CRM | 4 | 140 | 0 |
| Financeiro | 7 | 245 | 0 |
| BPO | 13 | 455 | 0 |
| BPO entre escritórios | 18 | 540 | 0 |
| Arquivos | 2 | 70 | 0 |
| Configurações | 8 | 280 | 0 |
| App do cliente | 8 | 280 | 0 |
| **Total** | **100** | **3.385** | **0** |

A régua acusou 21 vezes o prazo da trilha de entrada, que está à vista na coluna ao lado: era a regra `dado-some`, que olhava só o botão do título. Regra corrigida e a rota medida de novo nas mesmas larguras e variantes: 35 casos, 0.

Com 0 itens são 385 casos: sem contratante não existe a frente "Contratantes" (90) e, sem tempo lançado, 25 passos do Timesheet também não. Lab: 4.184 casos, 0 achados. **Casos sem medir: 0.** Nenhum erro de JavaScript.

### Rodada anterior, na junção

No código `3303e3fa` (o `wireframe` `bfb64924` já dentro; depois dele, só documentos): 400 casos por variante, em 390, 768, 1024 e 1440, nas variantes demo, escuro, `cen:i0`, `cen:i200`, `cen:i15.tl.ve` e `cen:i50.ts:escuro`.

| Módulo | Rotas | Casos | Achados |
| --- | --- | --- | --- |
| Início | 3 | 72 | 0 |
| Painel | 16 | 384 | 0 |
| Tarefas e trilhas | 4 | 96 | 0 |
| Timesheet | 13 | 292 | 0 |
| Comunicação interna | 4 | 96 | 0 |
| CRM | 4 | 96 | 0 |
| Financeiro | 7 | 168 | 0 |
| BPO | 13 | 312 | 0 |
| BPO entre escritórios | 18 | 360 | 0 |
| Arquivos | 2 | 48 | 0 |
| Configurações | 8 | 192 | 0 |
| App do cliente | 8 | 192 | 0 |
| **Total** | **100** | **2.308** | **0** |

Com 0 itens são 308 casos: sem contratante não existe a frente "Contratantes" (72) e, sem tempo lançado, 20 passos do Timesheet também não. Lab: 3.724 casos, 0 achados. Nenhum erro de JavaScript.

### Durante a trilha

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

## Testes

No modo local, sem `.env.local`, no build do `e071ea37`:

- `npm run build` com as regras de rolagem, raios, plural, corte livre e desfazer, e typecheck: certos.
- Suíte completa verde, 21 de 21: `fundacao-fumaca`, `s01` a `s10`, `s05b`, `s06b`, `s08a` a `s08d`, `s09b`, `s09c` (no servidor de desenvolvimento), `s09d` e `qa-financeiro-bpo`.
- `nucleo-desfazer.cjs`: tudo certo.
- `qa-edicao.cjs`: 1.049 casos, 0 com falha; 240 pares de edições seguidas e 111 vezes sair da tela e então desfazer.
- `qa-grade.cjs`, `kit-comum.cjs` e `prova-de-data.cjs` (relógio da máquina em 15/06/2027): tudo certo.

**Frente de widgets, em parte.** 4.978 de 16.064 casos (390, 1080 e 1440) no build do `8a8cc9af`, com 15 achados em 9 widgets. Corrigidos, os nove passaram em 736 casos no código novo, 0 achados. O resto da frente não foi medido com as regras novas.

## Arquivos compartilhados tocados

| Arquivo | Por quê |
| --- | --- |
| `components/kit/valor-editavel/*`, `lab/fichas-edicao.tsx` | item 4 (autorizado) |
| `components/ui/*`, `components/compostos/*`, `components/kit/linha-colunas.tsx`, `ambiente/*`, `telas/Moldura.tsx`, `lab/fichas.tsx` | os itens da tabela da seção 4 (autorizados) |
| `telas/arquivos/acoes-documento.tsx`, `telas/bpo/PortalConvidado.tsx`, `telas/config/{armazenamento-s09b,telas-cheias}.tsx` | só a classe da camada, pelo token |
| `nucleo/semente/cenarios/equipe-base.ts` | cópia idêntica do arquivo da WF-EQUIPE |
| `components/widgets/{grade,widget}.tsx`, `tipos.ts`, `index.css` | item 3, manipulação direta (autorizado); título inteiro e "Ver tudo" só quando precisa |
| `telas/Plataforma.tsx`, `telas/AssistenteTela.tsx`, `telas/TimeTela.tsx` | uma condição e o registro da altura do campo, para o Chat não cobrir o "enviar"; na `Plataforma`, também o endereço depois do acesso negado |
| `nucleo/rotas.ts`, `lib/esmaecer-rolagem.ts` | acesso negado e recuo do corte (seção 4) |
| `hooks/useNumeroInteiro.ts`, `components/compostos/texto-linha.tsx` (novos) | número numa linha e linha de lista (seção 4) |
| `components/kit/{menu-contexto,ordenavel,lista-com-teto}.tsx` | menu que rola por dentro; título de coluna com `TextoLinha`; lista longa em grade |
| `ambiente/contadores-s01.ts` | o número do Timesheet no menu é o das confirmações da pessoa, não o do exemplo |
| `telas/bpo/ConfigBpo.tsx` | alçada sem autor não mostra "null" (duas linhas) |
| `ambiente/loja.tsx` | uma linha: status da conversa muda pelo sistema na resposta simulada |
| `lib/desvio-campo.ts`, `telas/ModuloTela.tsx`, `JanelaFlutuante.tsx` | avisos acima do Chat, do campo e da janela |
| `telas/{crm,financeiro,bpo,config,arquivos}`, `cliente/{inicio,pedidos,assinaturas}.tsx` | correções da junção (seção 5) |
| `dados/s02/colecao.ts` | semente só com clientes do escritório |
| `dados/timesheet-tempo.ts` | memória das contas do Timesheet |
| `nucleo/semente/cenario.ts`, `nucleo/semente/cenarios/*` | cenários de volume |
| `scripts/lib/{detector,rotas-qa}.cjs`, `ui-lab-qa.cjs`, `qa-edicao.cjs`, `qa-grade.cjs` (novo) | QA |
| `nucleo/banco/{banco,diario}.ts`, `nucleo/repositorios/{desfazer,index,repositorio,s06-timesheet}.ts`, `ambiente/loja.tsx`, `components/kit/permissao.tsx` | Desfazer devolve a linha de antes (seção 7, itens 1, 2 e 7); tempo interno nunca faturável (item 16) |
| `lib/esmaecer-rolagem.ts`, `components/ui/area-rolagem.tsx`, `hooks/useConversaNoFim.ts` (novo), `telas/{ModuloTela,AssistenteTela}.tsx`, `telas/crm/ConversasTela.tsx` | conversa sem recuo e rodapé no lugar (seção 7) |
| `lib/plural.ts` (novo), `package.json`, `scripts/regra-{plural,corte-livre}.cjs` (novos) | plural e corte livre barrados no build (itens 10 e 11) |
| `components/compostos/prazo-legal.tsx` (novo) | uma confirmação só para passar do prazo legal (item 8) |
| `components/compostos/calendario.tsx`, `App.tsx`, `telas/TimeTela.tsx`, `telas/raio-x/RaioXTela.tsx` | o que as regras novas acharam (seção 7) |
| `scripts/lib/{desfazer-e-voltar,editaveis,roteiro-edicao}.cjs` (novos) | roteiro do `qa-edicao.cjs` por todos os valores editáveis |
| `ambiente/{loja,configuracoes,conta,efeitos,efeitos-s09,agente-s02}`, `dados/{conectores,s02/colecao,s02/ficha,s02/notas}.ts`, `telas/bpo/*`, `telas/financeiro/{CaixaTela,configuracao}.tsx`, `telas/config/ConectoresTela.tsx` | valor inicial no `lembrar`, `padrao` no `atualizar` e o fim do desfazer por cópia (seção 8) |
| `telas/crm/numero-unico/{perguntas,usePerguntas}.ts`, `nucleo/semente/cenarios/crm.ts` | a aprovação vale para o texto aprovado (seção 8) |
| `hooks/usePreferencia.ts`, `components/compostos/cabecalho-integrante.tsx` | desfazer depois de sair da tela; fila, cartões e limite à vista no celular |
| `scripts/{nucleo-desfazer,regra-desfazer}.cjs` (novos) | prova do núcleo e regra do build |
| `scripts/qa-desfazer.cjs`, `scripts/lib/{inventario-desfazer,pontos-desfazer,vigia-desfazer,frases}.cjs` (novos) | a prova de dois passos e a concordância por frase (seção 9) |
| `nucleo/banco/{banco,diario}.ts`, `nucleo/repositorios/{desfazer,equipe,index,regras-conta,repositorio,s08b-operacao}.ts` | desfazer em profundidade, `retoques()`, fim dos desfazeres próprios e de `desfazerCriacao` (seção 9) |
| `cliente/{estado,motor}.ts`, `telas/painel/s03/estado.ts`, `dados/conectores.ts`, `ambiente/loja.tsx` | `retoques()` nos mapas que nascem na primeira edição (seção 9) |
| `index.css` (`pe-pagina`), `ambiente/interface.tsx`, `lib/desvio-campo.ts` e o rodapé de 22 telas | o aviso não cobre o fim da página (seção 9) |
| `lib/{siglas.json,siglas.tsx,preferencias.ts}`, `nucleo/repositorios/pontos-desfazer.gerado.ts`, `scripts/lib/singulares.cjs`, `scripts/prova-plural.cjs` (novos) | siglas, ids dos pontos e concordância (seção 10) |
| `components/ui/{card,dialog,formulario,sheet}.tsx`, `components/kit/{estados,pecas,lista-com-teto}.tsx`, `components/widgets/{grade,widget}.tsx`, `components/compostos/{blocos,painel-aba,texto-linha}.tsx` | sigla inteira, `Contagem` e o pé das gavetas (seção 10) |
| `telas/{bpo,financeiro,crm,config,raio-x,implantacao,arquivos}`, `cliente/{ClienteApp,MolduraCliente,bpo}.tsx`, `ambiente/{aprovacoes,conta,efeitos-s09,interface,loja}` | frase com número, id do ponto e pé do aviso; nada na estrutura dos cartões (seção 10) |
| `nucleo/banco/{banco,diario,consumo}.ts`, `nucleo/repositorios/{desfazer,index,repositorio,rotulos}.ts`, `lib/{so-leitura,preferencias}.ts`, `ambiente/loja.tsx` | o ato que consome a edição, a marca da volta e a leitura sem gravação (seção 11) |
| `lib/{plural.ts,siglas.tsx}`, `components/compostos/{blocos,painel-aba,visualizador-documento}.tsx`, `components/kit/pecas.tsx`, `components/kit/valor-editavel/{tipos.ts,seletores.tsx}`, `telas/painel/Tabela.tsx` | milhar, par na legenda e `SemQuebra` (seção 11) |
| cerca de 90 telas de todos os módulos | só a frase ao lado de um número e o `<SemQuebra>` em volta do texto; nada de estrutura (seção 11) |
| `package.json`, `scripts/regra-{concordancia.mjs,siglas.cjs}`, `scripts/lib/{concordancia-tipos.mjs,casos-concordancia/}` (novos) | as duas regras novas no build (seção 11) |
| `lib/tamanho.ts` (novo), `components/compostos/campo-chat.tsx`, `ambiente/interna.tsx`, `servicos/documentos.ts`, `dados/{arquivos,interna,painel-s03}.ts`, `nucleo/{mapeadores/index,semente/cenarios/arquivos,repositorios/bpo}.ts` | uma conta só para o tamanho de arquivo; `parado` separado de `falta`; "faltam" no histórico (seção 12) |
| `dados/{timesheet,timesheet-tempo}.ts`, `nucleo/repositorios/{index,s06-timesheet}.ts`, `cliente/mais.tsx`, `telas/crm/{ConversasTela,LeadsTela}.tsx`, `telas/bpo/operacao/dados.ts`, `telas/painel/{societario,trilha/index}.tsx` | horas e minutos com o ponto do milhar; "NFS-e" sem partir (seção 12) |
| `lib/numeros.ts`, `scripts/regra-numeros.mjs`, `scripts/lib/casos-numeros/` (novos), `package.json` e cerca de 100 arquivos de todos os módulos | número pela conta única; nos arquivos dos módulos, só a chamada (seção 12) |
| `components/compostos/{barra-conversa,calendario,cartao-rascunho,cartao-tarefa,cartoes-chat,cartoes-legal,cartoes-s01,prazo-legal,widgets}.tsx`, `components/widgets/grade.tsx`, `ambiente/{busca-global,espera,interface}.tsx` e telas de vários módulos | `<SemQuebra>` em volta do título e do código da atividade (seção 12) |
| `telas/bpo/{Contratantes,GestaoBpo,PortalConvidado,VisaoBpo,operacao/fila}.tsx`, `telas/financeiro/{CobrancaTela,comum}.tsx`, `telas/crm/numero-unico/ConstrutorFluxo.tsx`, `telas/PainelTela.tsx` | só a frase (seção 12) |
| `telas/financeiro/{configuracao,ConciliacaoTela,ContratosTela,ContasPagarTela,CobrancaTela}.tsx`, `cliente/{servicos,pecas}.tsx`, `lib/suposicoes.ts`, `components/kit/valor-editavel/seletores.tsx` | o campo lido por `lerNumero` e preenchido por `paraCampo` (seção 12) |
| `telas/painel/{fiscal,dp}.tsx`, `telas/painel/s03/cartoes.tsx` | os dois lotes (seção 12) |
| `components/kit/valor-editavel/{foco.ts (novo),valor-editavel,lacuna,seletores,seletor-hora,seletor-cor}`, `components/compostos/painel-aba.tsx`, `lib/{numeros,plural,tamanho}.ts` | o foco abre no campo; a contagem das Ações é a do lote; precisão, zero e dado que falta (seção 13) |
| `nucleo/{mapeadores/index,repositorios/bpo,semente/s03}.ts`, `dados/{tipos,exemplo}.ts` | leitura do tamanho, "Chegaram", o Café Central conferido e a decisão com escolha (seção 13) |
| `telas/bpo/{Contratantes,ImplantacaoBpo,PortalConvidado,operacao/fila}.tsx`, `telas/bpo/regras-s08c.ts`, `telas/config/{TemaTela,assinatura-s09}.tsx`, `telas/financeiro/{CaixaTela,CobrancaTela,ContasPagarTela,ContratosTela}.tsx`, `telas/implantacao/ImplantacaoTela.tsx`, `cliente/servicos.tsx` | frase, regra dos 30%, leitura de campo, convite de Pix e campanha de acessos (seção 13) |
| `scripts/{prova-lotes,prova-numeros}.cjs` (novos); `nucleo-desfazer.cjs`; `qa-financeiro-bpo.cjs`; `s03-painel-b.cjs` | as provas novas; cache próprio do Vite, para não derrubar o servidor de desenvolvimento aberto; aceita "Faltam …"; aprova a conferência antes do lote (seção 12) |
| `scripts/arquivos.cjs`, `s09-arquivos-config.cjs` | texto esperado sem "(s)" |
| `scripts/s02-painel-a.cjs`, `s06-timesheet.cjs`, `s06b-lancamento-manual.cjs`, `s08b-operacao.cjs`, `s09-arquivos-config.cjs` | seguem a tela nova (o valor se edita no lugar; a pilha de avisos abre antes do "Desfazer"; "2 bolas paradas", que depende da hora do relógio); nenhuma verificação saiu |
| `lib/opcoes-cliente.ts`, `scripts/regra-chaves.mjs`, `scripts/lib/{navegador.cjs,casos-chaves/}` (novos), `package.json`, todos os roteiros que abrem navegador e cerca de 80 arquivos de todos os módulos | nos roteiros, só de onde vem o navegador; nas telas, só a chave da lista (seção 14) |
| `lib/siglas.tsx`, `components/compostos/{widgets,painel-aba,cartao-tarefa}.tsx`, `telas/config/equipe-codigo.tsx`, `telas/login/PrimeiroAcesso.tsx`, `telas/painel/{gestao,ficha-cliente}.tsx`, `lab/fichas.tsx`, `scripts/regra-numeros.mjs` | o que o Lab e o console acharam (seção 14) |
| `telas/config/ArmazenamentoTela.tsx`, `dados/armazenamento.ts`, `telas/bpo/{Contratantes,PortalConvidado}.tsx`, `telas/bpo/dados.ts`, `dados/{exemplo,avisos}.ts`, `nucleo/semente/cenario.ts` | cliente pelo id, a terceira decisão da demonstração e o clone de mensagem com id próprio (seção 14) |
| `lib/{numeros,suposicoes}.ts`, `components/ui/formulario.tsx`, `components/kit/{formulario-modal,valor-editavel/seletores}.tsx`, `lab/fichas.tsx` | leitura estrita, `CampoNumero` e a ficha dele (seção 15) |
| `lib/carteira.ts` (novo), `dados/tipos.ts`, `nucleo/mapeadores/index.ts`, `components/compostos/{painel-aba,seletor-cliente}.tsx`, `cliente/empresa.tsx` | cliente encerrado (seção 15) |
| `nucleo/semente/versao.ts` (novo), `nucleo/banco/{adaptador,banco,navegador}.ts`, `nucleo/semente/cenario.ts`, `scripts/nucleo-desfazer.cjs`, `scripts/lib/digital-semente.json` (novo) | versão da semente (seção 15) |
| `ambiente/efeitos-s09.ts`, `telas/bpo/*`, `telas/financeiro/*`, `telas/timesheet/*`, `telas/crm/{ComunicadosTela,config/Atendimento}.tsx`, `telas/config/assinatura-s09.tsx`, `cliente/{servicos,bpo}.tsx` | campo de número, importações e centavos no lote (seção 15) |
| `components/compostos/blocos.tsx`, `components/kit/pecas.tsx`, `components/compostos/painel-aba.tsx`, `telas/{bpo,financeiro,timesheet,painel}/*`, `telas/{ClientesTela,crm/LeadsTela,config/AssinaturaTela,config/IntegrantesTela}.tsx`, `cliente/{inicio,empresa,bpo}.tsx`, `nucleo/repositorios/{bpo,s08b-operacao,index}.ts`, `nucleo/semente/*`, `dados/*`, `scripts/lib/detector.cjs` | centavos (seção 16) |
| `lib/{numeros,suposicoes,carteira}.ts`, `components/ui/formulario.tsx`, `lab/fichas.tsx`, `nucleo/mapeadores/index.ts`, `dados/{painel,crm}.ts`, `servicos/s03.ts` | gravar ao confirmar, `centavos`, extrator e situação do cliente numa fonte só (seção 17) |
| `telas/crm/{ComunicadosTela,config/Atendimento}.tsx`, `telas/config/{assinatura-s09,escritorio-s09}.tsx`, `telas/bpo/{ConfigBpo,GestaoBpo,dados,operacao/dados}`, `telas/financeiro/{CaixaTela,CobrancaTela,ContratosTela,ResultadoTela,cartoes,dados}` | campo que trava, centavos, feriado repetido e lote sem encerrado (seção 17) |
| `components/widgets/grade.tsx`, `scripts/prova-movimento.cjs` (novo) | ninguém desliza na grade (seção 17) |
| `components/compostos/progresso-trabalho.tsx`; `scripts/{prova-de-data,kit-comum,s09d-volume-e-celular}.cjs` | sigla no cartão "está fazendo" e roteiros que não caem por carga (seção 17) |
| `lib/{carteira,numeros}.ts`, `components/ui/formulario.tsx`, `components/widgets/grade.tsx`, `components/compostos/cartoes-chat.tsx`, `ambiente/efeitos.tsx`, `nucleo/semente/{s07,versao}.ts`, `lab/fichas.tsx` | quem continua, rateio, Escape, soltar o arrasto e o número do cartão do lote (seção 18) |
| `telas/financeiro/{numeros-lote.tsx (novo),cartoes,dados,CobrancaTela,VisaoFinTela,ResultadoTela,ContratosTela,ConciliacaoTela,configuracao}`, `telas/crm/ComunicadosTela.tsx`, `telas/implantacao/ImplantacaoTela.tsx`, `telas/bpo/FichaEmpresa.tsx` | cliente recém-chegado, lote pela lista e aviso só do que aconteceu (seção 18) |
| `scripts/lib/medir-parado.cjs`, `scripts/prova-regua.cjs` (novos), `scripts/ui-lab-qa.cjs`, `scripts/lib/detector.cjs`, `scripts/regra-{numeros,resumo}.mjs` | medir com a tela parada e as formas novas das regras (seção 17) |
| comentário `// numero:` em cerca de 15 arquivos, entre eles `telas/crm/{s05/ConfigS05.tsx,numero-unico/fluxo.ts}` | exceção com o motivo, para a regra (seção 15) |

## O que falta

- **Faturas, parcelas, 2ª via e juros no app do cliente:** o centavo ali vem com a fonte única das faturas, no PR da WF-CRM.
- **Lote do PGDAS-D:** o aviso diz "recibos na pasta de cada um", mas o lote não cria os documentos; o cartão do cliente cria.

- **Frente de widgets inteira** com as regras novas (ver Testes).
- **Proposta:** levar a `ListaRolavel` da WF-QA-B (com o rodapé "8 de 200") para o kit. Hoje ela vive no Financeiro e no BPO; a régua não acusa falta dela em outro módulo.
- **CRM, "Combinado" de um cliente nas réguas** (`s05/comunicados.tsx`): o cliente é escolhido pelo nome, então dois homônimos se confundem, como na gaveta das pastas. É da WF-CRM; avisada.
- **CRM, "Reenviar por e-mail aos N"** (comunicados): responde "feito" sem gravar. É da WF-CRM, que já corrigiu no branch dela, com prova; entra no PR dela.
- **Registrado na releitura do `ff71ed67`, para depois** (contado pela coordenação):
  - a `regra-numeros` pega 14 de 22 formas de ler campo. Passam `valueAsNumber`, `Number(t.replace(/\D/g, ''))`, a troca em duas linhas, `String(v)`, crases e `toString`;
  - a `regra-chaves` pega 3 de 15. Passam `apelido`, `razao_social`, `email`, data, `String(c.nome)`, `c['nome']`, variável local e `join`;
  - a `regra-resumo` pegava 5 de 15. Passaram a ser pegos o indicador e o botão marcado que agem ao clicar; continuam passando o valor arredondado entregue a um cartão dentro de resumo e o `brl(v, centavos)` com `false` em variável;
  - "Todos os clientes", no comunicado, mostra números fixos da demonstração (142 clientes, 168 pessoas), e não os da carteira.
- **Registrado na releitura do `c92b75c4`, para depois:**
  - a `regra-numeros` segue pegando 14 das 22 formas de ler campo e 6 das 10 formas de jogar fora o "não vale": passam função externa, `x!`, `Number(x)` e `x as number`;
  - o extrator de valor ainda responde em "2 h de R$ 90", "metade de R$ 100" e "R$ 360 de desconto";
  - **achado nesta rodada:** a faixa do topo do Painel mostra dados de exemplo a um cliente recém-cadastrado ("vence em 23 dias", "Procuração e-CAC confirmada"), ao lado do widget que diz "Sem certificado digital cadastrado". Vem de `dados/perfil-cliente.ts` e `dados/painel.ts`, e já era assim. Em Obrigações, a lista de pré-requisitos também traz dois itens fixos como conferidos.
- **Registrado na releitura do `f9c448fe`, para depois:** as formas que as quatro regras ainda deixam passar (fim da seção 13).
- **Registrado na releitura do `31c7fc60`, para depois:**
  - a regra `milhar` do detector não vê contagem de 2000 a 2099 nem número depois de "de", "em", "(", "conta" ou "documento" ("de 2466", "Todas (2466)");
  - `botoes-decisao.tsx`, "Aprovar os N", ainda sem o ponto do milhar;
  - em `consumo.ts`, a situação `nao_conciliado` diz "já foi conciliado"; o ato gravado como texto solto (`irpf.transmitido`, `transmitidas[id]`) não é visto; e "conferido", "devolvido" e "recusado" estão fora da lista;
  - a vigia só "envia depois" em linha com `situacao`, `status` ou `etapa` em texto;
  - a `regra-siglas` não lê texto passado por propriedade, nem dado que não seja o código da atividade ou o título (nome do serviço, observação, fala). Uma sonda nas 117 rotas achou cerca de 70 lugares assim. A régua não acusa quebra neles nas larguras e nos cenários medidos, mas podem quebrar em outros. Proposta: resolver num lugar só, com um texto do kit que já segure a sigla, em vez de 70 trocas à mão.
- **BE-SYNC:** o "hoje" único e a ligação das telas aos dados vêm depois desta junção.

### Em pausa: de onde retomar

Parado em 25/12 a pedido do dono. O último código com a releitura aprovada é o `317d4b40`; depois dele há só um conserto, conferido em parte.

- **Feito depois do `317d4b40`:** em 360, "R$ 1.284.300,00" partia no Painel do sócio e na folha "Como está minha empresa?" (`cliente/servicos.tsx`). Passaram a usar o `NumeroInteiro`. Conferido no navegador em 360; falta o build com as regras e a régua. A régua (`ui-lab-qa`) aceita agora a largura 360.
- **Achado pela régua em 360, por consertar** (117 rotas, `demo`, `cen:i15`, `cen:i15.tl.ve`; 351 casos, 15 achados em 7 lugares): valor partido em `#/financeiro/visao`; valor e botão "Conferir" passando 12 px da borda em `#/bpo/aprovacoes`; "NFS-e" partido no cartão de `#/financeiro/cobranca` e "e-mail" em `#/config/integrantes`, já no `demo`; "e-mail" em `#/bpo/fila`; "FIS-009" no histórico da ficha da tarefa; "America/Sao_Paulo" em `#/config/escritorio`, só com o texto longo do cenário. Em cinco deles o caminho é passar o texto por `semQuebrarCodigo`.
- **Medido no `317d4b40`:** régua do Timesheet, 560 casos, 0 achados; `prova-numeros` inteira certa.
- **Falta medir no código final:** `cen:i50.ts:escuro`, widgets, Lab, `prova-lotes`, `qa-edicao`, `qa-desfazer`, a suíte e os roteiros `s05b`, `s09c`, `s09d` e `qa-financeiro-bpo`.

### Próxima frente, nesta ordem

Lista da coordenação, na aprovação da releitura do `ea87a3a8`. Nada disto entra no PR 73.

1. **Dado de exemplo no cliente recém-cadastrado:** a faixa do topo do Painel (certificado e procuração) e os dois pré-requisitos fixos de Obrigações.
2. **Proposta ainda não aceita não é cobrada.** Hoje quem está em "proposta" aparece em "Sem contrato" e em "Trazer o financeiro", pode ganhar contrato e ser faturado; e um prospect com contrato ativo entra no faturamento, no Pix e no reajuste (só por troca manual de estado; a semente não tem nenhum). Usar `jaECliente` em `semContrato`, em `vigentes` e no `segue` de `cartoes.ts`, com os cinco estados na prova.
3. **O 142 escrito no texto das mensagens do chat** (`dados/exemplo.ts`, `dados/simulacao.ts`): com um encerrado, a mensagem diz 142 e o cartão, 141.
4. **Três avisos de sucesso que ainda mentem em caminho raro:** cartas de reajuste num segundo cartão da mesma competência; "Cobrar em lote" das Obrigações, que conta tarefa concluída entre o pedido e o "sim"; e "Trazer o financeiro", que diz "Paridade conferida" com todos os contratos recusados.
5. **Arrasto pelo teclado:** o cartão levantado ainda anda com transição de 250 ms, mesmo com movimento reduzido.
6. **"Gerar agora" e a captura das Notas** na tabela da seção 18.
7. **As lacunas das três regras de build**, com os números já registrados acima.
8. **Convites do Pix Automático:** cada gravação parte dos `extras` lidos antes do laço. Se alguém mudar os `extras` do mesmo contrato enquanto o lote anda, essa mudança é sobrescrita. Gravar a partir da linha atual.
9. **Cenários de pacote contratado** ("Só BPO", "só contabilidade") como variantes da régua.
10. **UI Lab:** enquanto o código dele carrega, a tela fica branca (`Suspense` sem conteúdo em `App.tsx`). Mostrar que está carregando, para não confundir com defeito.

## Como testar

```bash
cd app
npm run build
# os avisos do React só existem no build de desenvolvimento: é nele que se mede
NODE_ENV=development npx vite build --mode development --outDir /tmp/heild-dev
npx vite preview --outDir /tmp/heild-dev --port 6300 --strictPort
export URL_APP=http://localhost:6300/ NODE_PATH=$(npm root -g)
# a rodada final inteira (cerca de uma hora)
node scripts/ui-lab-qa.cjs /tmp/qa-tudo --frente=telas --larguras=390,768,1024,1080,1440 --variantes=demo,escuro,cen:i0,cen:i1,cen:i2,cen:i200,cen:i15.tl.ve,cen:i50.ts:escuro
node scripts/ui-lab-qa.cjs /tmp/qa --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --variantes=demo,horizonte,membro,escuro
node scripts/ui-lab-qa.cjs /tmp/qa-vol --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --larguras=390,1024,1440 --variantes=cen:i0,cen:i1,cen:i3,cen:i15.tl.ve.dv.oa,cen:i15.ts:escuro,cen:i50,cen:i200.tl.ve.dv.oa
node scripts/nucleo-desfazer.cjs
node scripts/prova-numeros.cjs
node scripts/prova-lotes.cjs
node scripts/prova-regua.cjs
node scripts/prova-movimento.cjs
# todo "Desfazer" em dois passos; o s09c pede o servidor de desenvolvimento (npx vite --port 6310)
URL_DEV=http://localhost:6310/ node scripts/qa-desfazer.cjs
node scripts/qa-edicao.cjs
node scripts/qa-grade.cjs
node scripts/kit-comum.cjs
node scripts/prova-de-data.cjs
```
