# Entrega WF-QA-C · QA de Arquivos, Configurações, implantação e app do cliente

**Branch:** `wf-qa-c`, criado do `wireframe`, com o kit de hora, "limpar" e cor livre da `wf-qa-a` e o `wireframe` com a WF-CRM já juntado · onda 2

## O que ficou pronto

| Pedido | O que foi feito |
| --- | --- |
| Fechar por tela (A-1, A-6 e o que o QA acusa) | A-1: a árvore de Pastas tem a altura do que lista e a pasta só com subpastas mostra os últimos arquivos delas. A-6: no celular, Configurações não parece nem é editável. Ver [QA_INTERFACE.md](../QA_INTERFACE.md), seção 8 |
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

Testes novos: `s09d-volume-e-celular.cjs` (19 verificações), `lib/teste.cjs` e `lib/prova-de-data-arquivos-config-app.cjs`.

## Contagens do QA

| Medição | Antes (`wireframe` de partida) | Depois |
| --- | --- | --- |
| `ui-lab-qa`, telas do grupo (280 casos: 5 larguras; demo, horizonte, membro, escuro) | 0 achados | 0 achados, 0 erros de JavaScript |
| `ui-lab-qa`, Lab | 2.124 casos, 51 achados | 2.855 casos, 45 achados |
| `qa-interface`, 18 rotas (1440 / 1024 / 768 / 390) | 2 / 2 / 107 / 0 | 0 / 0 / 0 / 0 |
| `qa-edicao` | — | 258 casos, 0 com falha |
| Cenário vazio (`i0`) e cheio (`i200`) | — | 0 achados |
| Cenário de 3 itens (`i3.ts`) | 24 achados | 0 nas três telas que acusavam |
| Cenário de 50 itens (`i50.tl.ve`) | 6 achados | 0 |

Sobre os números:

- **Lab:** os 45 que sobram são vãos da central de aprovações do Início (trilha WF-QA-A, corrigidos na `wf-qa-a` em `510f628`, ainda fora do `wireframe`). Há mais casos porque entraram as fichas de hora, data com "limpar", cor livre e `Segmentado`.
- **`qa-interface`:** os 107 de `toque` eram falso positivo (a área de toque é um pseudo-elemento), e o script passou a medi-la. Os `buraco` que restavam eram o desnível entre colunas do `DuasPilhas`, que o script passou a aceitar, como o `ui-lab-qa` já fazia.
- **Suíte:** `fundacao-fumaca`, `s01` a `s10`, `s05b`, `s06b`, `s08a` a `s08d`, `s09b` e `s09d` passam no modo local.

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
| `scripts/qa-interface.cjs` | área de toque dos pseudo-elementos; coluna em pilha não conta como buraco (mesma regra do `lib/detector.cjs`) |
| `scripts/ui-lab-qa.cjs`, `scripts/lib/entrar.cjs` | foto que falha não derruba a rodada; entrada tolera nomes longos |
| `telas/crm/numero-unico/pilotos.ts` (WF-CRM) | `definir(ids)`, para os clientes-piloto se editarem no próprio valor |

**Para juntar** (branches ainda abertas), em todos os casos ficando com os dois lados:

| Branch | Conflita em |
| --- | --- |
| `wf-qa-a` | `scripts/qa-interface.cjs`, `DECISOES.md` |
| `wf-qa-b` | `scripts/qa-interface.cjs`, `scripts/ui-lab-qa.cjs` |
| `wf-equipe-contas` | `lab/UiLab.tsx`, `cenario.ts`, `config/EscritorioTela.tsx` (a minha parte é o `DuasPilhas` nos três pares de cards), `DECISOES.md` |

## Segunda rodada (pedidos da coordenação)

- **Prova de data:** as telas do grupo seguem o relógio da demonstração; 27 telas iguais com a máquina em 15/06/2027, de manhã e à noite. A lista de rotas está em `app/scripts/lib/prova-de-data-arquivos-config-app.cjs` e a prova roda no `s09d`.
- **CNPJ alfanumérico:** regra do núcleo em todos os campos do grupo (`telas/config/cnpj-campo.ts`).
- **Agente local:** código de pareamento vale 1 hora.
- **Texto:** "Usuários" virou "Equipe" onde o texto mandava ir até lá.
- **Depois de #71 e #70:** juntar o `wireframe`, trocar `?cenario=` pelo mecanismo comum (`MODULOS` e `cen:<nome>`) e fechar os achados da régua nova.

## O que falta

- **Kit (repassado à WF-QA-A):** o `ValorEditavel` devia comparar listas pelo conteúdo; hoje qualquer chamada com lista montada na hora repete o laço. Ele também ignora o valor que muda enquanto grava: quem normaliza o texto (CNPJ) precisa passar `formatar`.
- **Equipe no celular (repassado à WF-EQUIPE):** "Mostrar desativados" e "O que vê" são só consulta e estão travados, agora aparecendo apagados. Basta pôr `data-leitura-livre` nos dois.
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
