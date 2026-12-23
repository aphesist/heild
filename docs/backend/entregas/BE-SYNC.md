# BE-SYNC: o wireframe no backend e a tela ligada à API

Branch `be-sync`, criado de `origin/backend` (78497a4) e atualizado até d33be03 (#60 e #61). Trouxe o `wireframe` em 4597eaf. Nada em nuvem: tudo foi feito e testado contra o Postgres local.

## 1. O merge

### Conflitos (3)

| Arquivo | O que conflitou | Como ficou |
| --- | --- | --- |
| `app/scripts/s10-app-cliente.cjs` | a espera do Pix copia e cola | a versão do `wireframe`, que espera o código aparecer |
| `app/src/cliente/avisos.tsx` | só comentário | o do `wireframe` |
| `app/src/telas/VitrineKit.tsx` | a lista de eventos da vitrine | a leitura paginada do `backend` (`useConsulta('evento')`) com a busca nova do `wireframe` |

### O que o git juntou sem reclamar e estava quebrado

- **`nucleo/repositorios/s06-timesheet.ts`:** `lancarManual` (S06b) usava o `banco` do navegador. No servidor o banco é o da requisição: passou a `bancoAtual()`.
- **`nucleo/semente/cenario.ts`:** o UI Lab lê `entidades.ts` como texto com `?raw`, que só o Vite entende. O worker importa a semente em Node e não subia. Agora é `import.meta.glob`, vazio fora do Vite.
- **`kit/valor-editavel`:** tipos que o servidor passou a alcançar moravam em arquivo de tela. Foram para `tipos.ts`.
- **Convite da semente (`cv-carla`) com data fixa, já vencida:** a s09 falhava nos dois modos. A validade passou a ser relativa a hoje. **O mesmo defeito está no `wireframe`** e precisa ser corrigido lá.

### Migração que veio junto

`20261115180000_s06b_lancamento_manual.sql` é anterior às que já estão no HEILD-BACKEND (B1 a B5). No banco local entra na ordem. **Na nuvem não foi aplicada**; quem aplicar precisa conferir que a ferramenta aceita uma migração com data anterior à última. Não há migração própria da BE-SYNC.

## 2. A tela ligada à API (modo `api`)

No modo local nada muda: continua simulado.

- **Central de aprovações e cartões nas conversas** (`ambiente/cartoes-servidor.ts`, `usar-cartao-servidor.ts`). Cartão do executor e do motor se decide por `aprovacao.decidir`, com chave de idempotência, `argumentos_editados` e comentário. No 409 `VERSAO_DESATUALIZADA` a central abre o cartão novo e avisa o que mudou. Os cartões que a própria tela cria seguem como na B5.
- **Suposições antes de enviar** (`hooks/useSuposicoes.ts`). `assistente.prever_suposicoes` 350 ms depois da última tecla; tecla nova cancela a chamada anterior.
- **Lacunas** (`compostos/resposta-heild.tsx`). `assistente.preencher_lacuna` com o valor no formato do contrato; a bolha acompanha o rascunho até o fim.
- **Chats com o Assistente e os integrantes.** A mensagem guarda só o id do pedido; o texto, as suposições e as lacunas vêm de `heild.resposta@2` e aparecem como o integrante escreveu.
- **Fila do adaptador** (`nucleo/banco/api.ts`). A resposta do servidor a um comando apagava da tela a edição seguinte que ainda estava na fila (aparecia na s06 e na s08d). As linhas tocadas por comando pendente agora esperam a fila. E uma leitura pedida antes, que chega depois da resposta da edição seguinte, já não traz a linha velha de volta (`versao_linha` nunca recua); era a causa de uma falha intermitente na s06.
- **Limite de taxa.** O 429 contava como recusa e a escrita da pessoa se perdia. Agora ela fica na fila, espera a hora que o servidor informa e vai de novo com a mesma chave.
- **O que vem de fora na demonstração** (recibo de entrega e resposta simulada do cliente no CRM) ia com o token de quem estivesse na tela naquele instante; se a pessoa trocava no meio, o servidor recusava. Agora não depende de quem está na tela.

## 3. O que a tela ainda simula no modo `api`

O detalhe por módulo (serviços, roteiros, operações sem ferramenta tipada) sai de `npm run conferir:escrita -- --inventario`, em `app/`.

| Módulo | Ainda simulado | Trilha que liga |
| --- | --- | --- |
| Assistente (Início) | os pedidos prontos ao time, os roteiros (ajuda, regra, ata, pauta, cálculo, relatório) e as respostas prontas; o ditado; o arquivo anexado vira só o registro do documento, sem o conteúdo | BE-E2 (arquivo); os roteiros ainda sem trilha |
| Time e tarefas | "Pedir ao integrante" na tarefa, no Painel e na ficha: as etapas e o aviso final são encenados | motor (B2/B3), sem trilha |
| Painel | trabalhos dos integrantes por setor; assinatura, consulta de CNPJ, procurações, NFS-e, OCR, REINF | BE-E4A (notas, cofre), BE-ABERTOS (consulta pública); REINF e assinatura na onda seguinte |
| Arquivos | OCR e as ações de integrante sobre o documento; envio e leitura do arquivo | BE-E2 |
| CRM | envio por WhatsApp e e-mail, comunicados, transcrição | BE-E6 |
| Timesheet | extensão, captura, leitura dos sistemas contábeis | BE-E7A, EXT; sistemas contábeis na onda seguinte |
| Financeiro | régua de cobrança, Pix, boleto, NFS-e, conciliação por Open Finance, trabalhos do integrante | BE-E7B |
| BPO | ERP, bancos, trabalhos dos integrantes nas filas, entregas e gestão | onda seguinte |
| Raio-X | leitura da árvore de pastas | BE-E4B |
| Configurações | conectores, cofre, nuvens e agente local | BE-E4A, BE-E4B; nuvens na onda seguinte |
| App do cliente | envio de código, notificação, pagamento e assinatura | BE-E2, BE-E7B; assinatura na onda seguinte |

**16 transações diretas** no banco continuam, as mesmas que já havia no `backend` (o motivo de cada uma está em `DIRETAS`, no script): o servidor passa cada linha pela regra da tabela. As duas que a S08d trouxe viraram chamada de repositório.

## 4. Trazer o `wireframe` de novo (fim de cada onda)

1. `git fetch origin backend wireframe`; na branch da trilha, criada de `origin/backend`: `git merge origin/wireframe`.
2. Conflito: a tela é a do `wireframe`; o que fala com `bancoAtual()`, `useConsulta` e o adaptador `api` é do `backend`. Os dois lados ficam.
3. `npm run typecheck && npm run lint` na raiz e `npx tsc -b` em `app/`. Procure no que veio em `nucleo/`, `dados/` e `semente/`: `banco.` no lugar de `bancoAtual()`, `?raw` e outros recursos do Vite, e import de componente (o servidor carrega essas pastas em Node).
4. `npm run conferir:escrita` em `app/`. Transação direta nova vira chamada de repositório; campo recusado vira a ferramenta da transição, ou entra em `ferramentas-entidade.ts` se for mesmo editável.
5. Se `ferramentas-entidade.ts` mudou: `npm run contratos -w @heild/servidor` e versione os dois arquivos.
6. Migração nova do `wireframe`: confira a data contra as que já estão na nuvem e registre.
7. `npm run pg -- iniciar`, depois em `app/`: `npm run suite -- --modo=local` e `npm run suite -- --modo=api` (cada faixa tem banco, API e worker próprios). Um script só: `--so=s07 --repetir=3`. No modo `api` a suíte sobe o limite de taxa da equipe para 1200 por minuto (o padrão é 300), porque o robô é muito mais rápido que uma pessoa.
8. `node scripts/qa-edicao.cjs`, `npm test`, `npm run test:b2`, `npm run test:b3`, `npm run contratos:conferir`.
9. Atualize a seção 3 com o que passou a ser real.

`conferir:escrita` lê o código sem rodar: patch montado em variável não aparece para ele, e quem pega é a suíte no modo `api`.

## 5. Sigilo na leitura

Achado da BE-E7B, confirmado e maior que o relatado. `podeLerLinha` (`app/src/nucleo/permissoes/leitura.ts`) entregava contrato e cobrança por `cliente.listar`, item de contrato por `tarefa.listar`, e contas a pagar, extrato, parcelas, recebimentos, contas bancárias e fechamento sem regra nenhuma: toda a equipe recebia. O teste de vazamento (`servidor/test/sigilo-leitura.test.ts`, 11 casos) falhava antes da correção.

| O que | Quem recebe agora | Plano |
| --- | --- | --- |
| Contratos, itens, aditivos, avulsos, despesas | Administrador, Gestor com o Financeiro, exceção `aba.financeiro.contratos` (ou `.honorarios`, o nome antigo) | 09, R8 e 10.6 |
| Lote, cobrança, parcela, recebimento, nota do escritório | idem, exceção `.cobrancas` | 09, 10.6 |
| Contas a pagar | idem, exceção `.contas_pagar` | 09, 10.6 |
| Contas bancárias, extrato, regras | idem, exceção `.conciliacao` | 09, 10.6 |
| Fechamento financeiro | Administrador e Gestor com o Financeiro; nunca por exceção | 09, P5 |
| Categorias, centros de custo, política | quem lê qualquer aba | apoio das telas |
| Conta e extrato com titular empresa | setor do BPO | 10, F1 |
| Cartão, evento e conversa do time do integrante do Financeiro | quem lê a aba da ferramenta (e quem foi nomeado para decidir o cartão) | levavam o valor no texto |
| Honorário do BPO, extra do volume, crédito de SLA | quem gere o BPO; para o Membro o campo vem nulo | 09, R8 |
| Margem do contratante | só o Administrador | 10, 5.4 |
| Portal, extensão e ausência | a própria pessoa, Gestor e Administrador | 05, 8.1 |
| Tempo e fechamento do Timesheet | nunca a pessoa do cliente (o fechamento leva o custo-hora) | 05, 8.4 |

A leitura do Financeiro passou a ter uma ferramenta por aba (`financeiro.ler_contratos`, `_cobrancas`, `_contas_pagar`, `_conciliacao`, `_resultado`), e `financeiro.ler` passou a pedir gestão do setor.

O que fica:

- **Modo local.** A regra não é chamada no navegador: a demonstração inteira mora nele, para qualquer conta, e a tela esconde pelo perfil. Não mudei.
- **Antes do login no modo `api`.** Só na demonstração, a tela lê como Administrador para montar a lista de contas; até um segundo depois de a conta entrar, a leitura dela substitui tudo. Com login de verdade isso não pode existir.
- **Avisos.** O texto de um aviso ao setor segue a regra do setor do aviso.
- **Custo-hora e fechamento do Timesheet** seguem com qualquer Gestor (decisão de 15/11/2026). O 05 (8.1) fala em Gestor com Gestão ou Financeiro: a confirmar com o dono.
- **BPO, Rentabilidade pelo recebido.** O Gestor do BPO com Gestão e sem Financeiro não recebe cobrança, então essa visão mostra zero para ele no modo `api`. Proposta: a leitura vir pronta do servidor.

## 6. Desvios e propostas (para a coordenação)

1. **`usar_modelo: false` na prévia.** A prévia das suposições roda a cada pausa de digitação e a API sobe com o fornecedor de demonstração, que não tem resposta para ela: a tela pede só as regras. O pedido em si não manda o campo. Proposta: a API decide pelo ambiente e a tela deixa de mandar.
2. **Cartão corrigível.** `cartao.atualizar` passou a aceitar `argumentos`, `comentario` e `extras` (a fase 6 do `wireframe` corrige no próprio cartão). A regra do repositório segura o resto: cartão do executor, do motor, de memória ou já decidido não muda por ali.
3. **Fusão de clientes (já era assim na B5).** `cliente.fundir` marca o duplicado, mas o servidor recusa religar as tarefas, porque `cliente_id` não muda por ferramenta. No modo `api` elas ficam no cadastro fundido. Proposta: a ferramenta religar tarefas, conversas e documentos na mesma transação (mora em `pacotes/dominio`; não mexi).
4. **Cartão do Financeiro preparado de novo.** No servidor, cartão decidido não volta a pendente: no modo `api`, preparar de novo cria outro cartão e a decisão antiga fica.
5. **Frase do cartão do executor.** `resumo_humano` chega técnico ("Atendimento (integrante) quer usar conversa.responder: mensagens.criar"). A tela mostra como veio. Proposta: o executor escrever a frase pela ferramenta.
6. **Tipo do documento anexado.** O servidor só roteia documento de tipo conhecido. No modo `api` a tela classifica pelo nome do arquivo, até a leitura de verdade (BE-E2).

### Fora de `app/`

- `servidor/contratos/*`: regenerados pelo script.
- `servidor/test/aprovacao-executor.test.ts`: um teste a mais, da regra do desvio 2.
- `servidor/src/executor/sincronizar.ts` e `executor.ts`: a linha sai sem o campo que a conta não pode ver.
- `servidor/test/sigilo-leitura.test.ts`: o teste de vazamento.
- `package.json` da raiz: os arquivos novos no `lint`.

