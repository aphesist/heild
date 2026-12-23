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

- O convite de exemplo `cv-carla` vence em 23/11/2026. Depois dessa data o `s09-arquivos-config.cjs` falha, com ou sem este branch; com o relógio do navegador em 18/11 ele passa. Sugiro a validade relativa ao dia da demonstração.
- **Conflito com o `wf-qa-a`:** os dois mexeram no `ui-lab-qa.cjs`. Fica a gravação de lá (`semFoto`, com a segunda tentativa) no lugar da minha (`semPrint`), e as duas coisas no laço das telas: o `fotografar` com a medição da página aberta e o nome da rota com `#passo`.

## Testes

| Verificação | Resultado |
| --- | --- |
| `npm run build` (com as regras de rolagem e raio) e typecheck | passam |
| `ui-lab-qa.cjs`, telas do grupo | 14 (claro) e 15 (escuro) antes, 0 depois; cenários na seção 8 do `QA_INTERFACE.md` |
| `ui-lab-qa.cjs`, Lab | 55 antes e 55 depois, todos de componente compartilhado |
| `qa-interface.cjs` | 109 antes (soma das quatro larguras), 0 depois; parte da queda é da régua (seção 8) |
| `qa-edicao.cjs` | 258 casos, 0 falhas |
| `qa-financeiro-bpo.cjs` (novo) | passa |
| `fundacao-fumaca`, `s01` a `s08`, `s06b`, `s08a` a `s08d`, `s09b`, `s10` | passam |
| `s09-arquivos-config` | passa com o relógio do navegador em 18/11/2026; no dia real falha, também no código de partida (convite de exemplo vencido) |

O `qa-financeiro-bpo.cjs` cobre: vazio explicado em todas as abas, escritório sem contratos, 200 itens com teto de página, trabalhos simulados que terminam uma vez só, edição no lugar gravada e recusada com motivo, celular, formulários que não acusam ao abrir e resposta do contato no WhatsApp.

A suíte rodou ao longo dos últimos acertos. Depois do último (`AprovacoesBpo.tsx`), repeti build, telas do grupo (claro, escuro, membro e 1 item), `qa-financeiro-bpo`, `s08` e `s08c`.
