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
| 44px no toque | regra escrita no [PADRAO_DE_INTERFACE.md](../PADRAO_DE_INTERFACE.md), "Linha com ação tem 44px no toque" |
| `SeletorData` | atalhos e mês saem do hoje da demonstração (18/11/2026) |
| `CampoEscolha`, `BarraUso`, "Responsável:" | reticências, valor inteiro e rótulo sem espremer |

Também saíram desta rodada: datas da semente comparadas com o hoje da demonstração (e não com o relógio da máquina), CNPJ com letras comparado inteiro na abertura de empresa, "Equipe" no lugar de "Usuários" e a equipe dos cenários crescendo pelo auxiliar comum da WF-EQUIPE.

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

Três regras novas no detector para isso não voltar: **controle coberto**, **dado cru** e **colunas desalinhadas**.

## Contagem

| Verificação | Casos | Antes | Depois |
| --- | --- | --- | --- |
| `ui-lab-qa.cjs`, telas do grupo (demo, horizonte, membro, escuro × 5 larguras) | 690 | 390 | 0 |
| `ui-lab-qa.cjs`, telas do sistema inteiro, por causa do kit (95 rotas, 4 variantes × 5 larguras) | 1.630 | não medido | 0 no grupo; 5 em outras trilhas, a 768px (Comunicados e Cobranças) |
| `ui-lab-qa.cjs`, telas do grupo com 7 cenários de volume (390, 1024, 1440) | 720 | 8 (o cartão do chat) | 0 |
| `ui-lab-qa.cjs`, Timesheet em volume e variantes, sem cliente escolhido | 349 | não havia | 0 |
| `ui-lab-qa.cjs`, widgets do Início e do Painel (390 e 1440) | 16.586 | não medido | 5, corrigidos e reconferidos em 276 casos, 0 |
| `ui-lab-qa.cjs`, widgets do Início e do Painel (768, 1024 e 1920) | 24.269 | não medido | 3, um só problema (Governança da IA), corrigido e reconferido em 798 casos, 0 |
| `ui-lab-qa.cjs`, Lab (com as fichas novas do CRM e a dos cartões do chat) | 2.905 | 67 no meio da trilha (partida não medida com este detector) | 0 |
| `qa-interface.cjs`, 25 rotas do grupo | 100 | 12 | 10, todos fim de coluna ou de grade (exceção aceita) |

"Antes" das telas é o build de partida medido com o detector de hoje, para a conta ser a mesma dos dois lados. Com o detector que existia no começo, a partida dava 0 em 500 casos: os 390 são 332 de `dado-cru`, 31 de sobreposição (a maior parte, controle coberto), 24 de vão e 3 fora do card, em boa parte coisas que ninguém media. Nenhum erro de JavaScript nas rodadas.

Nas telas em volume, um clique ("Ver portais", 50 itens, 1024) estourou o tempo com a máquina ocupada; repetido em 6 casos, passou. Com 0 itens, 15 passos do Timesheet não existem: a tela é o estado vazio.

## Testes

No modo local, sem `.env.local`, no build com o `wireframe` já integrado (CRM de número único incluído):

- `npm run build` com as regras de rolagem e de raios, e typecheck: certos.
- Suíte completa verde: `fundacao-fumaca`, `s01` a `s10`, `s06b`, `s08a` a `s08d`, `s09b` (17 de 17), mais o `s05b` do CRM.
- `qa-edicao.cjs`: 258 casos, 0 com falha. `qa-grade.cjs` e `kit-comum.cjs`: tudo certo.
- `prova-de-data.cjs`: 28 de 28 telas iguais com o relógio da máquina em 15/06/2027.

A suíte rodou no `316c35b`. Depois dela só mudou o cenário de volume do Timesheet (`7a200eb`), que os roteiros não usam; as telas em volume e o `qa-edicao` rodaram já com ele.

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
| `dados/s02/colecao.ts` | semente só com clientes do escritório |
| `dados/timesheet-tempo.ts` | memória das contas do Timesheet |
| `nucleo/semente/cenario.ts`, `nucleo/semente/cenarios/*` | cenários de volume |
| `scripts/lib/{detector,rotas-qa}.cjs`, `ui-lab-qa.cjs`, `qa-edicao.cjs`, `qa-grade.cjs` (novo) | QA |
| `scripts/s02-painel-a.cjs`, `s06-timesheet.cjs`, `s06b-lancamento-manual.cjs`, `s09-arquivos-config.cjs` | seguem a tela nova (o valor se edita no lugar; a pilha de avisos abre antes do "Desfazer"); nenhuma verificação saiu |

## O que falta

- Trazer o `wireframe` uma vez, quando a coordenação avisar que os outros quatro PRs entraram, e repetir a conferência.
- Dois achados do QA em telas de outras trilhas, a 768px, para reconferir nessa junção: em Comunicados (CRM), a área de toque de um valor cobre o botão "Documentos da competência"; em Cobranças (Financeiro), um vão de 122px no fim de uma coluna.
- Rolagem: levar a `ListaRolavel` da WF-QA-B (com o rodapé "8 de 200") para o kit e fechar os casos que a régua mais exigente dela acusa; depende do #71.
- Peso com 200 itens: medido, não é a casca. É o trabalho simulado que "termina" a cada 400 ms no cenário de volume. A correção já está no `cenario.ts` da WF-QA-B (#71): nas Conversas do CRM, 15 s de tela parada caíram de 24 s de tarefas longas para 0,7 s. Medir de novo na junção.
- Gavetas de Alçadas e de NFS-e do escritório: são do Financeiro, avisadas à WF-QA-B.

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
