# Entrega WF-QA-A · Interface certa em todos os estados (Início, Painel, Tarefas, Timesheet e comunicação interna)

Branch `wf-qa-a`, criado de `origin/wireframe`, com o `wireframe` de 23/12 já trazido por inteiro (`bfb64924`: PRs 63, 70, 71, 72, 74, 76, 79, 80 e 82). Sem migração e nada em nuvem.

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

## Contagem

### Rodada final, com tudo junto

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

No modo local, sem `.env.local`, no build do `3303e3fa`:

- `npm run build` com as regras de rolagem e de raios, e typecheck: certos.
- Suíte completa verde, 21 de 21: `fundacao-fumaca`, `s01` a `s10`, `s05b`, `s06b`, `s08a` a `s08d`, `s09b`, `s09c` (no servidor de desenvolvimento), `s09d` e `qa-financeiro-bpo`.
- `qa-edicao.cjs`: 276 casos, 0 com falha. `qa-grade.cjs` e `kit-comum.cjs`: tudo certo.
- `prova-de-data.cjs`: telas iguais com o relógio da máquina em 15/06/2027.

Não repetido na rodada final: a frente de widgets (cada widget em todos os tamanhos e estados), medida antes da junção.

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
| `scripts/s02-painel-a.cjs`, `s06-timesheet.cjs`, `s06b-lancamento-manual.cjs`, `s09-arquivos-config.cjs` | seguem a tela nova (o valor se edita no lugar; a pilha de avisos abre antes do "Desfazer"); nenhuma verificação saiu |

## O que falta

- **Proposta:** levar a `ListaRolavel` da WF-QA-B (com o rodapé "8 de 200") para o kit. Hoje ela vive no Financeiro e no BPO; a régua não acusa falta dela em outro módulo.
- **BE-SYNC:** o "hoje" único e a ligação das telas aos dados vêm depois desta junção.

## Como testar

```bash
cd app
npm run build && npx vite preview --port 6300 --strictPort
export URL_APP=http://localhost:6300/ NODE_PATH=$(npm root -g)
node scripts/ui-lab-qa.cjs /tmp/qa --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --variantes=demo,horizonte,membro,escuro
node scripts/ui-lab-qa.cjs /tmp/qa-vol --frente=telas --filtro='^#/(inicio|painel|timesheet|interna|tarefas)' --larguras=390,1024,1440 --variantes=cen:i0,cen:i1,cen:i3,cen:i15.tl.ve.dv.oa,cen:i15.ts:escuro,cen:i50,cen:i200.tl.ve.dv.oa
node scripts/qa-edicao.cjs
node scripts/qa-grade.cjs
node scripts/kit-comum.cjs
node scripts/prova-de-data.cjs
```
