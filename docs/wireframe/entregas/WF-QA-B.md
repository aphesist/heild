# Entrega WF-QA-B · Financeiro e BPO em todos os estados

Branch `wf-qa-b`, a partir do `wireframe`, com o `wf-qa-a` junto (seletor de hora, "limpar" na data e cor livre). Pastas: `app/src/telas/financeiro` e `app/src/telas/bpo`. Decisões na seção "WF-QA-B" do `DECISOES.md`; contagens na seção 8 do `QA_INTERFACE.md`.

## O que foi feito

### Pendências por tela

- **F-1, F-2, F-4 e B-1 a B-7 fechados** (o que mudou em cada um está na seção 3 do `QA_INTERFACE.md`).
- **Conciliação:** em 1024px a descrição do lançamento virava uma coluna de cinco letras. A linha agora olha a largura do card, não a da janela.
- **Volume:** em 768px o botão "Extra de R$" ficava com uma letra por linha. Agora ocupa a linha de baixo.
- **Cobranças:** a decisão do lote fica ao lado do que mudou e das exceções, ou acima deles abaixo de 1024px.
- **Aprovações:** lote com até duas contas fica em uma coluna só (em duas, sobrava vão); lotes em colunas empilhadas, sem vão sob o mais curto. O filtro de "Para conferir" desce de linha abaixo de 1280px.
- **Novo contrato no celular:** a descrição do item ocupa a linha inteira (antes cabiam oito letras).
- **Formulários:** "Novo contrato" e "Pôr empresa no BPO" não acusam erro ao abrir.
- **Fluxo de caixa sem contratos:** o gráfico era um retângulo em branco, só com os meses. Agora explica de onde vem a projeção.

### Volume e valores extremos

- Cenários `financeiro.ts` e `bpo.ts` (0, 1, 3, 15, 50 e 200 itens; texto longo e sem espaço; valores extremos).
- Listas com teto e "Mostrar mais"; número grande que diminui o corpo em vez de quebrar no meio; margem fora da escala dita como "acima de 999%".
- **Desempenho:** BPO › Aprovações com 200 empresas abria em 27 s e passou a menos de 1 s (a carteira é montada uma vez e indexada por cliente). A Fila deixou de criar um formatador de data e varrer todos os eventos por item.

### Edição no lugar

- Alçadas, NFS-e do escritório e contrato entre escritórios saíram da gaveta. Nenhum botão "Editar" nas 16 abas.
- "Paralelo até" pode ser limpo ("Fora do paralelo").

### Data e CNPJ

- **Prova de data:** com o relógio do navegador em 15/06/2027, as 33 telas do grupo mostram o mesmo que em 18/11/2026 (texto, campos e barras). Registro novo guarda a hora real e aparece "hoje" (`noDiaDoRegistro`, em `financeiro/dominio.ts`). Rotas e teste em `app/scripts/lib/prova-de-data-bpo-fin.cjs`, para o `prova-de-data.cjs` da onda.
- **CNPJ alfanumérico:** "Novo contratante", "Importar empresas", "Pôr empresa no BPO" e fornecedor usam `nucleo/cnpj.ts`. Os dígitos verificadores passam a ser conferidos na entrada; o cadastro antigo casa por `mesmoCnpj`. Fornecedor com CNPJ de três letras deixou de ser tomado por pessoa física.

### Pedidos da coordenação depois da entrega

- **Borda esmaecida da `ListaRolavel`:** vem da `AreaRolagem` (`lib/esmaecer-rolagem.ts` e `index.css`), que esmaece só o lado que tem mais conteúdo. A ficha "Lista com teto" do Lab mostra 0, 1, 8 (teto exato), 9 e 200 itens; o `qa-financeiro-bpo` confere todos em claro, em escuro e no toque. No fim da lista, o dedo passa a rolar a página.
- **Última linha cortada e rodapé:** havendo mais do que cabe, o teto recua até o último texto que cabe, que aparece esmaecendo, e o rodapé diz "8 de 200". A regra `rolagem-sem-esmaecido` do `lib/detector.cjs` passou a exigir conteúdo sob o esmaecido, e acusa a versão anterior da lista.
- **Cenário de 0 itens:** as autorizações de Pix Automático saem dos contratos do cenário (antes, 41 fixas); com 0, a tela diz "nenhum cliente autorizou ainda".
- **Resultado sem contratos (PR à parte):** sem nenhum contrato, receita, clientes, tabela por setor, custos variáveis, comissões e PLR ficam em zero, e cada card diz por quê. A prévia do orçado × realizado e "Antecipar lucros" esperam haver resultado. Contas, saldos, sócios, fechamentos e custo-hora ficam: são a estrutura do escritório.
- **Textos de Cobranças:** saíram o "de exemplo" e os parênteses dentro de parênteses; a lixeira da régua de honorários e a da tabela de avulsos ficaram neutras, como nas outras listas.
- **Botão apagado diz o que falta:** `Falta` (`financeiro/comum.tsx`) lista o que falta acima do botão; nos formulários longos o aviso fica junto do campo obrigatório. Campos que nasciam em vermelho (motivo, comprovante, dados do banco) agora mostram ajuda.
- **Avisos flutuantes:** o `ui-lab-qa.cjs` espera os avisos pararem e, se dois aparecem sobrepostos, mede de novo. O cenário de 200 itens passou de 9 para 0.

## Arquivos compartilhados

| Arquivo | O que mudou |
| --- | --- |
| `app/src/ambiente/loja.tsx` | A situação da conversa muda como `sistema` quando o contato responde (antes aparecia um aviso de permissão no escritório) |
| `app/src/nucleo/semente/cenario.ts` | Liga os cenários do Financeiro e do BPO; o trabalho em andamento guarda sempre o próprio id (antes "terminava" a cada 400 ms, para sempre) |
| `app/scripts/ui-lab-qa.cjs` | Mede também com a página inteira aberta (antes, só o que cabia na janela); tela que não fotografa vira registro, e não queda |
| `app/scripts/lib/detector.cjs` | `texto-espremido` vale para qualquer arranjo; `<details>` fechado e `display: contents` não geram falso positivo |
| `app/scripts/qa-interface.cjs` | Lê a área de toque do valor editável (44px) e respeita as colunas empilhadas, como o `ui-lab-qa.cjs` |
| `app/scripts/lib/rotas-qa.cjs`, `app/scripts/s07-financeiro.cjs`, `app/scripts/s08d-bpo-gestao.cjs` | Rotas dos contratantes; textos no plural certo; empresa achada pelo nome, não pela posição |

A mudança no `ui-lab-qa.cjs` aumenta o que ele enxerga em **todos** os grupos: uma rodada nova pode acusar, em outras telas, defeitos que já existiam abaixo da dobra.

## Para a coordenação (compartilhado, não mexi)

- O contador do cabeçalho quebra "99+" em duas linhas.
- `CampoEscolha` (lista nativa) corta o texto longo sem reticências.
- Central de aprovações no Lab: 45 vãos (de 300 a 690px) sob "Decisões nesta demonstração" e no fim da coluna; já existiam.
- `BarraUso` deixa o valor quebrar no meio quando o rótulo é longo.
- **Conflito com o `wf-qa-a`:** os dois mexeram no `ui-lab-qa.cjs`. Fica a gravação de lá (`semFoto`, com a segunda tentativa) no lugar da minha (`semPrint`), e as duas coisas no laço das telas: o `fotografar` com a medição da página aberta e o nome da rota com `#passo`.

- **Colunas desalinhadas (`ListaColunas`):** Contratos, Cobranças e as listas do BPO não usam esse componente; o conserto da WF-QA-A não muda estas telas.

## Testes

| Verificação | Resultado |
| --- | --- |
| `npm run build` (com as regras de rolagem e raio) e typecheck | passam |
| `ui-lab-qa.cjs`, telas do grupo | 15 (claro) e 15 (escuro) antes, 0 depois; cenários na seção 8 do `QA_INTERFACE.md` |
| `ui-lab-qa.cjs`, Lab | 55 antes e 55 depois, todos de componente compartilhado |
| `qa-interface.cjs` | 109 antes (soma das quatro larguras), 0 depois; parte da queda é da régua (seção 8) |
| `qa-edicao.cjs` | 258 casos, 0 falhas |
| `qa-financeiro-bpo.cjs` (novo) | passa |
| `lib/prova-de-data-bpo-fin.cjs` (novo) | 33 telas, 0 diferenças |
| `fundacao-fumaca`, `s01` a `s08`, `s06b`, `s08a` a `s08d`, `s09b`, `s10` | passam |
| `s09-arquivos-config` | passa no dia real, com a validade de convite pelo relógio da demonstração que veio do `wireframe` |

O `qa-financeiro-bpo.cjs` cobre: vazio explicado em todas as abas, escritório sem contratos, 200 itens com teto de página, trabalhos simulados que terminam uma vez só, edição no lugar gravada e recusada com motivo, celular, formulários que não acusam ao abrir e resposta do contato no WhatsApp.

No código final, com o `wireframe` em `cd9eff6` juntado, repeti: build, typecheck, os 18 roteiros (com o `s05b`), `qa-financeiro-bpo`, a prova de data, a ficha "Lista com teto" e as telas do grupo em claro, escuro e nos cenários de 0, 3, 15, 50 e 200 itens e de texto sem espaço, tudo com 0 achados. Horizonte, Membro, o cenário de texto longo, as outras fichas do Lab, o `qa-edicao` e o `qa-interface` são da rodada anterior à mudança da lista com teto.

No PR do Resultado sem contratos, com o `wireframe` em `e2cac5c`: build, typecheck, os 18 roteiros, `qa-financeiro-bpo`, a prova de data e as telas do grupo com 0 itens e na demonstração, tudo sem falha.
