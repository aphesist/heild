# Entrega WF-QA-B · Financeiro e BPO em todos os estados

Branch `wf-qa-b`, a partir do `wireframe`, com o `wf-qa-a` junto (seletor de hora, "limpar" na data e cor livre). Pastas: `app/src/telas/financeiro` e `app/src/telas/bpo`. Decisões na seção "WF-QA-B" do `DECISOES.md`; contagens na seção 8 do `QA_INTERFACE.md`.

## O que foi feito

### Pendências por tela

- **F-1, F-2, F-4 e B-1 a B-7 fechados** (o que mudou em cada um está na seção 3 do `QA_INTERFACE.md`).
- **Conciliação:** em 1024px a descrição do lançamento virava uma coluna de cinco letras. A linha agora olha a largura do card, não a da janela.
- **Volume:** em 768px o botão "Extra de R$" ficava com uma letra por linha. Agora ocupa a linha de baixo.
- **Cobranças:** a decisão do lote fica ao lado do que mudou e das exceções, ou acima deles abaixo de 1024px.
- **Aprovações:** lotes em colunas empilhadas, sem vão sob o mais curto. O filtro de "Para conferir" desce de linha abaixo de 1280px.
- **Novo contrato no celular:** a descrição do item ocupa a linha inteira (antes cabiam oito letras).
- **Formulários:** "Novo contrato" e "Pôr empresa no BPO" não acusam erro ao abrir.

### Volume e valores extremos

- Cenários `financeiro.ts` e `bpo.ts` (0, 1, 3, 15, 50 e 200 itens; texto longo e sem espaço; valores extremos).
- Listas com teto e "Mostrar mais"; número grande que diminui o corpo em vez de quebrar no meio; margem fora da escala dita como "acima de 999%".
- **Desempenho:** BPO › Aprovações com 200 empresas abria em 27 s e passou a menos de 1 s (a carteira é montada uma vez e indexada por cliente).

### Edição no lugar

- Alçadas, NFS-e do escritório e contrato entre escritórios saíram da gaveta. Nenhum botão "Editar" nas 16 abas.
- "Paralelo até" pode ser limpo ("Fora do paralelo").

## Arquivos compartilhados

| Arquivo | O que mudou |
| --- | --- |
| `app/src/ambiente/loja.tsx` | A situação da conversa muda como `sistema` quando o contato responde (antes aparecia um aviso de permissão no escritório) |
| `app/src/nucleo/semente/cenario.ts` | Liga os cenários do Financeiro e do BPO |
| `app/scripts/ui-lab-qa.cjs` | Mede também com a página inteira aberta (antes, só o que cabia na janela); tela que não fotografa vira registro, e não queda |
| `app/scripts/lib/detector.cjs` | `texto-espremido` vale para qualquer arranjo; `<details>` fechado e `display: contents` não geram falso positivo |
| `app/scripts/qa-interface.cjs` | Lê a área de toque do valor editável (44px) e respeita as colunas empilhadas, como o `ui-lab-qa.cjs` |
| `app/scripts/lib/rotas-qa.cjs`, `app/scripts/s07-financeiro.cjs`, `app/scripts/s08d-bpo-gestao.cjs` | Rotas dos contratantes; textos no plural certo; empresa achada pelo nome, não pela posição |

A mudança no `ui-lab-qa.cjs` aumenta o que ele enxerga em **todos** os grupos: uma rodada nova pode acusar, em outras telas, defeitos que já existiam abaixo da dobra.

## Para a coordenação (compartilhado, não mexi)

- O contador do cabeçalho quebra "99+" em duas linhas.
- `CampoEscolha` (lista nativa) corta o texto longo sem reticências.
- `BarraUso` deixa o valor quebrar no meio quando o rótulo é longo.

## Testes

@@TESTES@@
