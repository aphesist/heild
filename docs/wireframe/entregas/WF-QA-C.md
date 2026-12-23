# Entrega WF-QA-C · QA de Arquivos, Configurações, implantação e app do cliente

**Branch:** `wf-qa-c`, criado do `wireframe`, com o kit de hora, "limpar" e cor livre da `wf-qa-a` e o `wireframe` com a WF-CRM já juntado · onda 2

## O que ficou pronto

| Pedido | O que foi feito |
| --- | --- |
| Fechar por tela (A-1, A-6 e o que o QA acusa) | A-1: a árvore de Pastas tem a altura do que lista e a pasta só com subpastas mostra os últimos arquivos delas. A-6: no celular, Configurações não parece nem é editável. Ver [QA_INTERFACE.md](../QA_INTERFACE.md), seção 9 |
| Cenários de volume | `nucleo/semente/cenarios/{arquivos,config,app-cliente}.ts`, em `MODULOS`; abrem como os demais (`cen:<nome>`). Cobrem 0 a 200 itens, nomes e valores extremos, árvore funda, armazenamento (`arm-…`) e conectores (`con-…`) em cada estado, cliente com 0 a 50 pendências e documentos |
| Edição no lugar | Destinos, pastas do agente, tetos, clientes-piloto, horários e cores se editam no próprio valor. Ver [EDICAO_NO_LUGAR.md](../EDICAO_NO_LUGAR.md) |
| Scripts antigos | Tabela abaixo |
| Olhar com os próprios olhos | Prints das rotas do grupo nas cinco larguras, claro e escuro. O que saiu daí: aba ativa fora da faixa, e-mail quebrado no meio, farol de abertura com nomes espremidos, integrante do BPO sem setor, "Resposta de undefined" |

### Defeitos de funcionamento achados no caminho

- No celular, sair de Arquivos para Configurações pelo endereço voltava para Recentes (já acontecia no `wireframe`).
- Com o banco cheio, a tela ficava travada por dezenas de segundos: a hora de cada atividade criava um formatador novo a cada mudança.
- O `ValorEditavel` compara o valor por referência: com uma lista montada na hora, a tela renderizava sem parar. Acontecia no pagamento em lote do app (já no `wireframe`) e, no meu merge, nos clientes-piloto. Corrigidos nas duas chamadas.
- Decisões registradas em [DECISOES.md](../DECISOES.md), seção WF-QA-C, todas como proposta.

## Scripts antigos

Rodam com `URL_APP` (padrão `http://localhost:6300/`) e saem com código de erro quando falham.

| Script | Decisão | Evidência |
| --- | --- | --- |
| `arquivos` | consertado (reescrito) | 7 de 7; busca, visibilidade e pastas não têm outro teste |
| `assistente-orquestra` | consertado | 19 de 19; a citação esperada passou a ser a que o simulador dá |
| `escrita-simulada`, `espelho-orbs`, `suporte` | consertados | 5, 6 e 9 verificações passam |
| `espera` | consertado (reescrito) | 10 de 10; a tela de espera não tem outro teste |
| `trabalho-simulado-assistente-crm`, `trabalho-simulado-ctb016` | consertados | 5 e 8 passam |
| `temas-escritorios`, `temas-logo` | mantidos, agora com código de saída | contraste AA e logotipo passam |
| `varrer` | reescrito sobre as rotas do QA | acusa botão sem efeito; nas dez telas de Arquivos e Configurações, nenhum |
| `bpo-admin`, `bpo-aprovacao-reforcada`, `decisoes-8-11-b`, `demonstracao-dinamica`, `financeiro-sete-abas` | removidos | falhavam já no `wireframe` (telas que não existem mais); as áreas estão em `s07` e `s08*` |
| `estouro-horizontal`, `geometria-abas`, `orb-troca-de-aba`, `orbs-nivel-qualidade` | removidos | só imprimiam medidas, sem verificação; o estouro é coberto pelo `ui-lab-qa` |
| `padrao-visual`, `vaos` | removidos | só prints, ou dependiam do Storybook; o detector mede os vãos |
| `inspecionar_fontes.py` | mantido | utilitário de fonte, não é teste |

Testes novos: `s09d-volume-e-celular.cjs` (36 verificações), `lib/teste.cjs` e `lib/prova-de-data-arquivos-config-app.cjs`.

## Contagens do QA

| Medição | Antes (`wireframe` de partida) | Depois |
| --- | --- | --- |
| `ui-lab-qa`, telas do grupo (280 casos: 5 larguras; demo, horizonte, membro, escuro) | 0 achados | 0 achados, 0 erros de JavaScript |
| `ui-lab-qa`, Lab | 2.124 casos, 51 achados | 3.525 casos, 122 achados, nenhum só deste branch (o `wireframe` 00088c3 sozinho: 124) |
| `qa-interface`, 18 rotas (1440 / 1024 / 768 / 390) | 2 / 2 / 107 / 0 | 0 / 0 / 0 / 0 |
| `qa-edicao` | — | 258 casos, 0 com falha |
| Cenários `i0`, `i3`, `i15.tl.ve`, `i50.tl`, `i50.ts` (escuro) e `i200`, 300 casos | 30 achados nos de 3 e 50 itens | 0 |

Sobre os números:

- **Lab:** os 122 estão fora das telas do grupo: 58 em `widgets-reais` (rolagem sem esmaecido), 49 na central de aprovações (45 vãos e 4 rolagens) e 15 em caixa, linha, tarefas e rolagem. Os mesmos saem no `wireframe` sem este branch.
- **`qa-interface`:** os 107 de `toque` eram falso positivo (a área de toque é um pseudo-elemento), e o script (já no `wireframe`) mede a área. Os `buraco` que restavam eram o desnível entre colunas do `DuasPilhas`, que o script passou a aceitar, como o `ui-lab-qa` já fazia. Nas 68 rotas do app, o `wireframe` juntado tem 8 itens, todos em Início, Painel e Timesheet.
- **Suíte:** os 22 roteiros (`fundacao-fumaca`, `qa-financeiro-bpo`, `s01` a `s10` com os intermediários, `s09c` e `s09d`) passam no modo local. O `s09c` importa módulos do código-fonte e roda no servidor de desenvolvimento.

## Arquivos compartilhados que mudaram

| Arquivo | Mudança |
| --- | --- |
| `ambiente/loja.tsx`, `nucleo/semente/cenario.ts` | cenários: três linhas em `MODULOS`, o gancho do estado de tela e os eixos `arm-`/`con-` |
| `components/compostos/abas-segmentadas.tsx` | a faixa rola até a aba ativa |
| `components/compostos/edite-no-computador.tsx` | a trava do celular não remonta a tela; vale também no "Ver todos"; `data-leitura-livre` marca o que só se olha; os botões travados aparecem apagados (só Configurações usa a trava) |
| `components/kit/lista-com-teto.tsx` | "Ver todos" funciona na trava e a gaveta a respeita |
| `theme/variaveis.ts` | exporta a cor de atenção que o app usa |
| `nucleo/mapeadores/index.ts` | formatador único de hora |
| `telas/Moldura.tsx` | a trava do celular só vale para quem entra em Configurações (antes, o Membro ficava no Início com os botões mortos) |
| `ambiente/ver-como.tsx` | a faixa "Vendo como" usa a largura da tela; "Voltar" não quebra em três linhas |
| `scripts/ui-lab-qa.cjs`, `scripts/lib/entrar.cjs` | foto que falha não derruba a rodada; entrada tolera nomes longos |
| `telas/crm/numero-unico/pilotos.ts` (WF-CRM) | `definir(ids)` e `restaurar(ids, categorias)`, para os clientes-piloto se editarem no próprio valor, com "Desfazer" inteiro |
| `ambiente/loja.tsx` (envio do integrante), `telas/crm/s05/acoes.tsx` (WF-CRM) | a mensagem do integrante grava o `autor` |

## Segunda rodada (pedidos da coordenação)

- **Prova de data:** as telas do grupo seguem o relógio da demonstração; 27 telas iguais com a máquina em 15/06/2027, de manhã e à noite. A lista de rotas está em `app/scripts/lib/prova-de-data-arquivos-config-app.cjs` e a prova roda no `s09d`.
- **CNPJ alfanumérico:** regra do núcleo em todos os campos do grupo (`telas/config/cnpj-campo.ts`).
- **Agente local:** código de pareamento vale 1 hora.
- **Texto:** "Usuários" virou "Equipe" onde o texto mandava ir até lá.

## Terceira rodada (depois de #71, #79, #70, #76 e #80)

- **Cenário:** as telas do grupo usam o mecanismo comum (`MODULOS` e `cen:<nome>`); o `?cenario=` saiu.
- **Datas e valores cortados:** em Arquivos, nome e detalhe do arquivo quebram linha a 390 e 768, e sem largura para o nome o resto da linha desce. Ficam com reticências, de propósito, as prévias de conversa do app (o texto inteiro está a um toque), a prévia do modelo de texto em Tema e o aviso push simulado (a lista de avisos mostra o texto inteiro; antes a mensagem vinha cortada em 90 caracteres), marcadas com `data-corte-livre` (exceção declarada: prévia de mensagem, com o texto inteiro a um toque).
- **Card esticado:** "Limites" e "Modelos do escritório", em Integrantes, viraram duas pilhas.

## Quarta rodada (revisão independente do #74)

| Item | O que mudou |
| --- | --- |
| 1 | A mensagem sem autor assina pelo setor, e senão pelo escritório (`quemFala`); as duas origens gravam o autor |
| 2 e 12 | A lista de avisos mostra o texto inteiro (saiu o corte em 90 caracteres); nome de documento e destino do link quebram linha |
| 3 | Aviso dos clientes-piloto com a lista nova; "Desfazer" devolve também as categorias |
| 4 | Desmarcar todas as pastas do agente volta o valor e diz o motivo |
| 5 | O "Ver todos" de "Pastas sem cliente" é de uma coluna; a lista virtual do kit não muda (correção dela na WF-QA-A) |
| 6 | Teto abaixo do gasto confirma antes, tem "Desfazer" e não religa o desconectado |
| 7 e 8 | "Ver na pasta" fecha a gaveta; a busca conta o total e diz quantos mostra |
| 9 a 11 | Leitura livre no que é consulta, trava para teclado, plurais, vazio em "Faz sozinho" |
| 13 | Os cenários somam aos dados do exemplo; pilotos na chave real (0, 1 e a carteira); saíram as chaves sem leitor. Com 200, a escolha múltipla ganhou busca e "Pronto" à vista (kit) |
| 14 | `varrer` relata o botão que não recebe o clique e só pula aba e opção única; voltou o modo `cliente`; a árvore de Pastas perdeu o `data-pilha` e acompanha a rolagem |

O `s09d` cobre os itens 3 a 7, 9 e a escolha múltipla com 200. A bateria desta rodada: suíte 21 de 21, telas do grupo 280 e cenários 300 sem achados, `qa-edicao` 258 sem falha, `qa-interface` 0 nas rotas do grupo (7 itens em Início, Painel e Timesheet, iguais aos do `wireframe`) e `varrer` sem botão morto em Arquivos e Configurações.

## Quinta rodada (leitura do delta)

| Item | O que mudou |
| --- | --- |
| 1 | O caminho de um arquivo em Recentes abre a pasta dele na aba Pastas |
| 2 | "Faz sozinho" com a lista vazia não diz "nada ligado" quando há atividades ligadas |
| 3 e 5 | No celular, campo travado fica com a opacidade inteira; "Só com falta" continua ligando |
| 4 e 9 | Na escolha múltipla, a ficha quebra a linha (o valor não é cortado); acima de 7, "Pronto" vem antes das fichas e, no toque, o foco começa nele |
| 6 e 7 | Plurais que faltavam; a busca de Arquivos mostra o total e usa o "Ver todos" da lista |
| 8 | `varrer`: só o endereço mudar não é efeito; clique que só chega depois de recarregar é achado; o botão é achado pelo nome e o que sumiu é listado; ficha única só passa se apertar a irmã a soltar |
| 9 | A árvore de Pastas fica presa abaixo da faixa que esmaece |
| 10 | Data e assinatura sem dado; a trava devolve `disabled` e `aria-disabled` como a tela queria; o integrante da triagem assina sempre igual; `cen:i1.app-so` prova o singular |

A bateria rodou de novo, inteira, sobre o código final desta rodada: suíte 22 de 22, telas do grupo 280 e cenários 300 sem achados, `qa-edicao` 258 sem falha, Lab 122 achados (nenhum só deste branch) e `qa-interface` igual ao do `wireframe`. O `varrer` passou pelas dez rotas de Arquivos e Configurações sem botão morto. Alguns cliques só chegaram depois de recarregar, por causa do que o clique anterior deixou aberto (diálogo, gaveta de Chat ou aviso).

## O que falta

- **Kit (repassado à WF-QA-A):** o `ValorEditavel` devia comparar listas pelo conteúdo; hoje qualquer chamada com lista montada na hora repete o laço. Ele também ignora o valor que muda enquanto grava: quem normaliza o texto (CNPJ) precisa passar `formatar`.
- **Equipe no celular (repassado à WF-EQUIPE):** "Mostrar desativados" e "O que vê" são só consulta e estão travados, agora aparecendo apagados. Basta pôr `data-leitura-livre` nos dois.
- **Casca:** a pilha de avisos (`ambiente/interface.tsx`, igual à do `wireframe`) cobre o botão flutuante de Chat enquanto há aviso na tela. Recomendação: subir a pilha para acima do botão (proposta, não aplicada).
- **Casca:** quando o acesso é negado, a tela fica onde estava mas o endereço continua apontando para a tela negada.
- **Desempenho da casca:** com 200 itens, o app segue redesenhando avisos e integrantes a cada evento simulado. Não trava como antes, mas pesa.
- **Pergunta ao dono:** "Travar estas regras" (time padrão) nunca era gravado. Recomendação: só recriar junto com as instruções pessoais sobre o integrante.

## Como testar

```bash
cd app
npm run build && npx vite preview --port 6100
node scripts/s09d-volume-e-celular.cjs /tmp/s09d
# Volume: os mesmos escritórios de cenário do QA das telas
node scripts/ui-lab-qa.cjs /tmp/cen --frente=telas --filtro='^#/(arquivos|config|app)' --variantes=cen:i50.tl.ve,cen:i3.arm-dropbox.con-captcha
```
