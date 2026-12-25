# Edição no lugar (fase 6)

O sistema deixou o "Editar" com gaveta. O valor que se pode mudar aparece sublinhado em pontilhado. Clicar nele (ou dar Tab e Enter) abre um seletor do tipo certo: popover no computador, folha de baixo no celular. A gravação é otimista, o aviso traz "Desfazer" e o histórico continua no evento de sempre. A gaveta ficou só para criar coisa nova.

O desenho que entra no design system está na proposta 7 de [PROPOSTAS_DESIGN_SYSTEM.md](PROPOSTAS_DESIGN_SYSTEM.md). Ela ainda espera a aprovação do dono.

## Primitivas (`app/src/components/kit/valor-editavel/`)

| Primitiva | O que faz |
| --- | --- |
| `ValorEditavel` | Valor sublinhado que abre o seletor. Tipos: escolha, múltipla (chips), intervalo, número, dinheiro, data, competência, entidade (cliente, pessoa ou setor, com busca), cor, texto curto ou de várias linhas, e plano de dois eixos. Mostra "+ Outra coisa" quando a lista não basta. Tem estados de carregando, vazio e erro (com "Tentar de novo"). Se a gravação falha, o valor volta e o erro aparece ao lado. O leitor de tela lê "Cliente: Padaria, alterar". No toque, a área de clique tem 44 px. |
| Hora | `{ tipo: 'hora', min?, max?, passo?, limpar? }`, valor `'08:30'`. O campo aceita "8", "830", "8h30" e "08:30"; botões e setas somam o passo (15 minutos se não disser; Shift, uma hora); hora e minutos à vista para um toque, com o que fica fora de `min` e `max` apagado. |
| Limpar na data | `{ tipo: 'data', limpar: 'Fora do paralelo' }` (e na competência). O botão leva o nome do que fica no lugar, só aparece quando há o que tirar, grava `''` e o aviso traz "Desfazer". |
| Cor livre | `{ tipo: 'cor', opcoes, livre: true, limpar? }`, valor `'#rrggbb'`. A paleta e, em "Outra cor", área de saturação e brilho, matiz e código; sem opções, abre direto na cor livre. O valor no lugar mostra a amostra antes do nome. |
| `Suposicoes` | `FaixaSuposicoes` fica acima do campo de pedido ("Vou supor: Para **Padaria** · Competência **10/2026** · Setor **Fiscal**"), com cada valor editável. `CampoComSuposicoes` sublinha as palavras do pedido que geraram cada suposição, e clicar nelas abre o seletor. `ResumoSuposicoes` repete o resumo no topo da resposta. |
| `Lacuna` | `RascunhoComLacunas` mostra o rascunho com o que o integrante não sabe em branco. Cada lacuna abre o seletor do tipo e, preenchida, vira valor editável. O rodapé conta: "Preencha as três lacunas e eu continuo", "Faltam duas". A lacuna marcada `opcional` não entra na conta e, em branco, sai do texto. |

`EdicaoEmLinha` virou um invólucro do tipo texto, então os usos antigos ganharam o padrão sem mudar de API. Os números que eram editados como texto passaram para o seletor numérico.

### Desfazer devolve a linha, não refaz ao contrário

"Desfazer" põe de volta **o registro inteiro** como estava. Antes, chamava o mesmo `onMudar` com o valor antigo, e a regra da ação rodava de novo: mudar o início do lançamento empurrava o fim, e desfazer gravava um horário que nunca existiu; responsável fora das opções não voltava.

- `anotando(ponto, oQue, fazer)` (`nucleo/repositorios/desfazer.ts`) roda a ação, anota toda linha que ela gravou e devolve o que as repõe. **A regra é uma só:** volta tudo o que ainda está como a ação deixou; o que mudou depois para outra coisa fica como está, e o aviso diz o quê; se nada pode voltar, ele diz que nada voltou e o porquê: o campo que mudou, ou o ato que veio depois ("já foi publicado"). Dentro de uma linha é tudo ou nada; entre linhas, volta o que pode. Várias linhas voltam numa transação só. A regra inteira está no [DECISOES](DECISOES.md), "A regra única do Desfazer".
- O aviso só aceita o `desfazer` que sai daqui. Uma função escrita à mão não compila; objeto forçado com `as any` lança erro na hora em que o aviso é criado. Quem precisa executar a volta fora do aviso usa `desfazerAgora(volta)`.
- **O aviso conta o que a pessoa vê:** `coisa: ['conector', 'conectores']` diz o que contar, e `acompanha: { 'id-da-linha': 'o teto do mês' }` diz a linha que vai junto sem contar.
- `conferir` e `nomear` só leem. Se tentarem gravar, o núcleo barra.
- O `ValorEditavel` já usa. Ação de tela: `loja.fazerComDesfazer('tarefa/prazo', 'Prazo mudado', () => …)` ou `executar(ação, { sucesso, desfazer: 'tarefa/prazo' })`. **Não escreva a edição inversa à mão.**
- **Diga o que a tela mostrava antes da primeira gravação.** Estado de tela: `repos.tela.lembrar(chave, valor, inicial)`, com `inicial` obrigatório. Grupo de configuração que ainda só existe no padrão: `atualizar(id, patch, { padrao: { configuracao: … } })`. Sem isso, a primeira gravação leva o grupo inteiro, e desfazer um campo levaria os outros.
- **Nada de cópia de antes** (`.reverter(antes)`, `() => setX(antes)`): regravar a cópia apaga o que mudou no meio. A `regra-desfazer.cjs` barra no build.
- `antesDeMudar` no `ValorEditavel`: pergunta antes de gravar (prazo legal, teto). Recusou, o valor volta e nada foi gravado. `useConfirmarPrazo()` (`compostos/prazo-legal.tsx`) é a mesma confirmação no calendário e na ficha da tarefa.
- O aviso sai mesmo quando a edição troca a peça (lista cuja chave é o próprio texto).
- `desfazer={false}` só para o que é da tela (filtro, rascunho por confirmar), para o que já tem aviso próprio e para o que já saiu daqui (nome mandado à Meta).

## Onde entrou

- **Cartões de aprovação.** Os argumentos ligados a um campo da ação viram valores editáveis no próprio cartão. Corrigir muda a ação guardada no banco, então aprovar no sino ou na Visão geral executa o corrigido. A correção também troca a assinatura dos argumentos (FNV-1a, sete dígitos hexadecimais), registra quem mudou o quê ("de A para B") e faz o botão virar "Aprovar com a correção" (decisão `editar_e_aprovar`). Ligados até agora:
  - o canal do envio de documento;
  - os clientes de uma ação em lote da aba;
  - a vigência e o motivo da versão do perfil;
  - a regra proposta (cartão de regra);
  - as contas do lote no app do cliente.
- **Central de aprovações.** Painel lateral global aberto pelo botão "Aprovações" ao lado do sino (folha inteira no celular): tudo o que espera a decisão da pessoa, por setor e cliente, com o mesmo cartão (corrigir no lugar, Aprovar, Recusar) e um comentário opcional que vira lição do integrante. O "Editar e aprovar" que sobrava no sino e no aviso da Home virou "Corrigir", que abre a central no cartão. Link: `?aprovacoes=todas`, `setor:fiscal`, `cliente:c1` ou o id do cartão. A decisão está em [DECISOES.md](DECISOES.md) (UI Lab › Fase 6).
- **Telas.**
  - Configurações: escritório, setores, notificações, tema, domínios, remetente, integrantes padrão, modelos de texto e de documento, nome no WhatsApp, assinatura e limites.
  - CRM: horário de atendimento, SLA e réguas de comunicados.
  - BPO: SLA, janela e escalonamento, ficha da empresa, limiares, alçada e teto do WhatsApp, capacidade, convidados e procedimentos, contrato entre escritórios e "Paralelo até" (com "Fora do paralelo").
  - Financeiro: régua, política de inadimplência, tabela de avulsos, alçadas de aprovação e NFS-e do escritório.
  - Memória do integrante.
  - Painel (WF-QA-A): ficha do cliente (contatos, rotina de entrega e demais valores), configuração de captura das Notas, resumo fiscal, digitação do Societário, lista mensal do Contábil, mover e reclassificar documento.
  - Tarefas e trilhas: prazo e responsável, na lista, na ficha e na trilha.
  - Timesheet: o lançamento manual (na ficha dele, com as versões), configurações do módulo, tempos padrão e equivalências com o core.
  - Início: configurar integrante.
- **Decisão com argumentos na ficha da tarefa.** É o mesmo cartão do chat (`CartaoNaTarefa`): os argumentos ligados à ação se corrigem ali e o botão vira "Aprovar com a correção".
- **Ficam em formulário de propósito** (não são edição de um valor): o que cria versão com vigência (custo-hora, perfil, declarações estaduais), a decisão que ensina o integrante (corrigir a classificação e o de-para, calibrar), a contestação, a proposta e toda criação.
  - Arquivos e Configurações (WF-QA-C): destino de cada tipo de arquivo, pastas compartilhadas do agente local, teto de custo (Integrantes e Conectores), clientes-piloto, horário do resumo e do silêncio, cores do tema e do orb de cada integrante (seletor livre do kit).
- **Feedforward**, com a regra primeiro e o serviço simulado de IA depois. Está no chat do Assistente, no chat com cada integrante e em "Pedir ao integrante":
  - a regra acha cliente (por CNPJ, nome ou palavra marcante), competência, setor (pelas palavras do mapa), valor e prazo, sem esperar rede;
  - o serviço simulado completa só o que faltou: nome parecido na carteira, cliente da tela, setor do integrante;
  - a primeira resposta começa com o mesmo resumo.
- **Lacunas nos rascunhos dos integrantes.**
  - Mensagem ao cliente: prazo do extrato, assunto do retorno e em que pé está.
  - Ata da reunião: data, presentes, decisões e próxima reunião.
  - Relatório do mês: competência, cliente e o que destacar.
  - Preenchido, o rascunho de mensagem vira a prévia que segue para aprovação.
  - "Integrante sugere" no CRM: a sugestão aparece no compositor, no lugar do campo, com o que vem da conversa (nome de quem escreve, imposto citado, anexo recebido, assunto do e-mail) e lacunas para o resto: guia (competência e prazo; vencimento e valor quando já saiu; qual imposto quando a mensagem não diz), documento recebido (qual documento, entre os do cliente; competência e prazo), notas (competência e prazo), admissão, intimação, pedido de opinião, lead e o resto (prazo; assunto quando não há). Toda sugestão termina com "algo a acrescentar", opcional. O Enviar só libera sem lacuna obrigatória e diz o motivo ("Faltam duas lacunas"). "Editar como texto" leva o rascunho preenchido para o campo; "Descartar" volta ao campo de antes. O que sai é texto puro, pelo mesmo envio de sempre.
- **WhatsApp com o cliente:** não mudou (as bolhas e o canal são os de sempre).

## Editar painel por manipulação direta (`components/widgets/`)

As alças aparecem ao passar o mouse, no foco ou depois do toque longo: não é preciso entrar num modo. "Organizar" continua como o lugar de ver tudo de uma vez, adicionar e restaurar o padrão. Tudo grava na hora e tem "Desfazer", inclusive restaurar.

| Gesto | Mouse | Toque (tablet) | Celular | Teclado e leitor de tela |
| --- | --- | --- | --- | --- |
| Mover | puxar pela alça de cima | toque longo e arrastar | menu do widget ("Mover para antes", "Mover para depois") | pegar na alça, setas, soltar; Esc devolve. Anuncia que pegou e a posição ("posição 3 de 12") |
| Mudar o tamanho | puxar o canto: encaixa nos tamanhos que o widget aceita | igual | menu do widget | setas no canto (`role="slider"`, com o valor lido) |
| Esconder | menu do widget | igual | igual | igual; o foco vai para o widget vizinho |
| Adicionar, restaurar | Organizar | igual | igual | igual; Esc conclui |

No celular o arrasto não existe de propósito: o toque longo brigaria com a rolagem da página.

`scripts/qa-grade.cjs` faz cada gesto com mouse, toque e teclado na Visão geral de verdade, desfaz e confere a ordem.

## QA

`app/scripts/qa-edicao.cjs` abre o seletor de cada tipo no Lab em 390 (toque), 768 (toque) e 1440. Cada tipo roda com texto curto, muito longo e sem espaço, com poucas opções e com o dobro, e com o gatilho no meio do texto e no canto da tela. Em cada caso, confere:

- se o seletor cabe na tela;
- se algum elemento vaza do seletor;
- se a página ganha rolagem horizontal;
- se a área de toque tem 44 px;
- se Esc fecha e devolve o foco;
- se há erro no console.

Rodada final (onda 2, com hora, limpar na data e cor livre): 258 casos, nenhuma falha. A rodada anterior achou que a folha de baixo não devolvia o foco ao valor, o que foi corrigido no kit. Depois, uma varredura de todos os campos de número achou que, dentro de uma gaveta, o foco abria em "Menos 1" e não no campo; o foco agora abre no que se edita (`foco.ts`), em qualquer lugar, e a `prova-numeros.cjs` confere. Na escolha de vários itens sem busca, o foco abre no "Pronto". O número editado no lugar segue a mesma leitura do `CampoNumero`: o que não dá para ler, ou passa da faixa, não grava e diz por quê.

### Editar, desfazer, sair e voltar (telas reais)

A segunda parte do `qa-edicao.cjs` (`--so=telas`; `scripts/lib/desfazer-e-voltar.cjs`) prova a propriedade em **todo** valor editável do sistema:

1. editar grava;
2. "Desfazer" devolve as linhas **idênticas** às de antes, o registro inteiro, e o texto da tela;
3. editar dois campos seguidos e desfazer nas duas ordens: a primeira e depois a segunda, a segunda e depois a primeira. Desfeita uma, o banco é o de quem só fez a outra; desfeitas as duas, é **o de antes, inteiro**, sem chave sobrando. Recusar só vale quando as duas mexeram no mesmo dado;
4. editar, sair da tela e então desfazer: volta do mesmo jeito;
5. editar, sair, recarregar e voltar: o valor novo está lá, e o banco não mudou só por passar.

O campo que pergunta antes de gravar entra no roteiro com `pergunta: { campo: /regex/ }`: sem o diálogo, falha. Um caso à parte muda um contato, tira outro e desfaz a mudança. As mesmas regras, sem tela, estão em `scripts/nucleo-desfazer.cjs` (segundos).

O script lê do código todo `<ValorEditavel>` e `<EdicaoEmLinha>` e **falha se o roteiro não passar por algum**. Valor novo em tela nova: acrescente a tela em `scripts/lib/roteiro-edicao.cjs`. `--filtro=<regex>` roda só umas telas; `--notas` mostra o que ficou sem outra opção para escolher. O histórico, o carimbo `atualizado_em` e a hora de leitura da conversa ficam fora da comparação.

### Todo "Desfazer" tem prova

`node scripts/qa-desfazer.cjs` leva a cada ponto que oferece "Desfazer", os valores editáveis inclusive, e confere os pares: faz A, muda B na mesma linha, desfaz A (B fica) e depois B; e na ordem contrária. No fim, a linha inteira tem de ser a de antes. O B é um campo de verdade da linha em pelo menos um ponto por tela; ação que não grava nada falha. Ao criar um ponto novo:

1. dê a ele um **id próprio** (`tarefa/prazo`) em `scripts/lib/pontos-desfazer.cjs`, com o roteiro que o prova, e rode `node scripts/regra-desfazer.cjs --gerar`. O tipo `PontoDesfazer` sai dali: id que não existe não compila, id repetido em dois lugares ou sem roteiro para o build;
2. use `loja.fazerComDesfazer(id, texto, () => ação)` ou `executar(ação, { sucesso, desfazer: id })`; a volta nunca se escreve à mão;
3. se a ação grava uma entrada que ainda não existia, diga do que ela parte: o valor inicial no `lembrar`, `padrao` no `atualizar`, ou `retoques()` quando o mapa guarda só o que mudou por cima de um padrão. Sem isso a prova falha com "nasceu com a ação".

4. se a ação muda um campo novo, dê o nome dele em `nucleo/repositorios/rotulos.ts`: é o que a recusa diz;
5. se na mesma tela há um ato que consome a edição (publicar, enviar, aprovar, concluir), escreva-o em `depois`, no inventário, e o fluxo em `PARES`, no `qa-desfazer.cjs`. Um sem o outro falha.

Além dos pares em tela, a vigia muda a situação da coisa para "enviado" depois de toda ação que mexe em linha com `situacao`, `status` ou `etapa` em texto, e confere que o "Desfazer" recusa sem mexer.

Para conferir um roteiro qualquer com a mesma vigia: `QA_DESFAZER=/tmp/provas.jsonl node --require ./scripts/lib/vigia-desfazer.cjs scripts/<roteiro>.cjs`.

Também foram corrigidos no kit, durante a conversão:

- o "Aplicar" de um seletor dentro de gaveta não fecha mais a gaveta: o submit subia pela árvore do React a partir do portal;
- o "Desfazer" usa o `onMudar` mais recente, para não desfazer outros campos com estado velho.

## Campo de número sem botão de salvar

O campo que vale na hora usa `onGravar`, do `CampoNumero`: grava ao sair ou no Enter, só se o texto inteiro vale. No meio da digitação nada se grava, e com erro fica o valor de antes. Escape cancela: volta o valor guardado e sair do campo depois não grava; sem nada digitado, o Escape segue para a gaveta em volta. Em gaveta e modal o campo usa `onMudar`, que devolve `null` enquanto não vale, e o botão fica travado.

## Em aberto

- **Ainda em gaveta de edição.** Alçadas de aprovação e NFS-e do escritório (Financeiro), da trilha WF-QA-B.
- **Resolvido no kit.** O seletor aberto fica acima do aviso com "Desfazer", e o aviso acima de gaveta e diálogo: a ordem está nos tokens `--camada-*` (`index.css`). Os atalhos de data saem do hoje da demonstração.
- **Em gaveta de propósito (WF-QA-C).** "O que faz sozinho" dos integrantes (lista com busca e explicação por atividade; muda a autonomia em lote, por isso "Salvar" e "Cancelar") e "Mover ou renomear" um arquivo (ação com conferência). Nenhuma tela de Arquivos, Configurações, implantação ou app do cliente tem botão "Editar", fora Usuários (trilha WF-EQUIPE).
- **Pergunta ao dono.** O interruptor "Travar estas regras" (time padrão) nunca era gravado e saiu junto com a gaveta. Se for para existir, precisa de um campo no modelo de dados; a recomendação está em [DECISOES.md](DECISOES.md) (WF-QA-C): criar junto com as instruções pessoais sobre o integrante.
