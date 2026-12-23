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

Achado da BE-E7B, confirmado e maior que o relatado: além de contrato e cobrança, contas a pagar, extrato, parcelas, recebimentos, contas bancárias e fechamento chegavam a toda a equipe no `sincronizar`, sem regra nenhuma. O defeito era de classe: a tabela sem regra própria caía num padrão aberto.

Agora cada tabela **declara** quem lê, em `app/src/nucleo/permissoes/regras-leitura.ts`, e sem declaração a linha não sai para ninguém. `podeLerLinha` (`sincronizar`, SSE e leitura tipada) aplica a declaração.

### O que mudou, tabela por tabela

"Setor da linha" é `tarefa.listar` no setor dela; "carteira" é `cliente.listar`. Administrador e Gestor com o Financeiro leem todas as do Financeiro.

| Tabela | Exigia antes | Exige agora | Plano |
| --- | --- | --- | --- |
| `contrato_honorarios`, `servico_avulso`, `despesa_adiantada` | carteira | `financeiro.ler_contratos` | 09, R8 e 10.6 |
| `item_contrato` | setor da linha (o Gestor do Financeiro não recebia) | `financeiro.ler_contratos` | 09, 10.6 |
| `aditivo`, `item_tabela_avulsos` | nada | `financeiro.ler_contratos` | 09, 10.6 |
| `cobranca`, `nota_servico_escritorio` | carteira | `financeiro.ler_cobrancas` | 09, 10.6 |
| `lote_faturamento`, `parcela`, `recebimento` | nada | `financeiro.ler_cobrancas` | 09, 10.6 |
| `conta_pagar` | nada | `financeiro.ler_contas_pagar`; com titular empresa, `bpo.ler` | 09, 10.6; 10, F1 |
| `conta_bancaria`, `lancamento` | nada | `financeiro.ler_conciliacao`; com titular empresa, `bpo.ler` | 09, 10.6; 10, F1 |
| `regra_categorizacao` | nada | `financeiro.ler_conciliacao` | 09, 10.6 |
| `cenario_caixa` | nada | `financeiro.ler` | 09, 10.6 |
| `fechamento_financeiro` | nada | `financeiro.ler_resultado` (nunca por exceção) | 09, P5 |
| `centro_custo`, `categoria_gerencial`, `politica_financeira` | nada | qualquer uma das leituras do Financeiro | apoio das telas |
| `cartao_aprovacao` das ferramentas do Financeiro | `aprovacao.listar` (toda a equipe) | a aba da ferramenta, ou ser quem decide o cartão | levava o valor no texto |
| `evento` das ferramentas do Financeiro | setor da linha, carteira, ou nada | a aba da ferramenta | idem |
| `mensagem_integrante` do time com o Financeiro | nada | qualquer uma das leituras do Financeiro | 09, 10.6 |
| `mensagem` | nada (não tem setor) | ler a conversa dela; na transferência, as antigas chegam ao setor novo e saem do antigo | 04, 10.1 |
| `lead` | nada (não tem setor) | `lead.listar`, de Gestão e Atendimento | 04, 10.1 |
| `pulso_portal` | carteira ou nada | a própria pessoa, Gestor, Administrador | 05, 8.1 |
| `vinculo_extensao`, `ausencia` | nada | a própria pessoa, Gestor, Administrador | 05, 8.1 |
| `tarefa`, `nota_emitida` sem setor e sem cliente | nada | só o Administrador | padrão fechado |

Para a **pessoa do cliente**: `sessao_trabalho`, `pulso_portal` e `fechamento_timesheet` (que leva o custo-hora) saíam com o cliente dela; agora nunca saem. `lead` e `item_confirmacao` também ficaram fechados.

**Campos** que somem da linha (vêm nulos): `bpo_perfil.honorario`, `bpo_volume.extra_valor`, `subinquilino.honorario_mes` e o crédito do SLA fechado, para quem não gere o BPO; `subinquilino.margem`, para quem não é Administrador (09, R8; 10, 5.4). Vale no `sincronizar` e na resposta da escrita.

**Exceção na conta:** a de `aba.financeiro.contratos` (ou `.honorarios`, o nome antigo) abre só Contratos; `.cobrancas`, `.contas_pagar` e `.conciliacao`, só a sua. `financeiro.ler` passou a pedir gestão do setor: o Membro do Financeiro não lê sem exceção.

### O que conferi e mantive

| Tabelas | Quem lê | Observação |
| --- | --- | --- |
| `escritorio`, `assinatura`, `setor`, `usuario`, `integrante` | toda a equipe; o cliente recebe para montar a tela (da conta, só nome e papel) | decisão de 15/11/2026 |
| `vinculo_setor`, `excecao_tela`, `carteira_cliente`, `convite` | toda a equipe | idem |
| `pessoa`, `identidade`, `registro_tela`, `item_fila`, `mensagem_integrante` (demais) | toda a equipe | |
| `cliente`, `versao_perfil` | carteira | |
| `obrigacao`, `conversa` | setor da linha; sem setor, toda a equipe | para a conversa ainda sem setor, o 04 (linha 898) pede só Gestor e atendentes do setor de entrada: fica com a BE-E6 |
| `documento`, `registro_entrega` | `documento.listar`: só a carteira | documento de folha chega ao Membro do Fiscal com o cliente: a decidir com a BE-E2 |
| `tarefa`, `nota_emitida` com setor ou cliente | setor da linha ou carteira | |
| `evento`, `cartao_aprovacao` (demais), `notificacao` | setor ou carteira, `aprovacao.listar`, e o aviso de uma pessoa só para ela | o aviso ao setor leva o texto que tiver |
| `conversa_interna`, `participacao`, `mensagem_interna` | canais abertos; grupo e privada, quem participa | |
| `sessao_trabalho`, `item_confirmacao` | a própria pessoa, o Gestor do setor, o Administrador | já era assim para a equipe |
| `custo_hora`, `fechamento_timesheet` | Gestor e Administrador | decisão de 15/11/2026; o 05 (8.1) fala em Gestor com Gestão ou Financeiro: a confirmar com o dono |
| `portal_extensao`, `conector_core`, `equivalencia_core`, `duracao_padrao` | toda a equipe | configuração, sem valor nem pessoa |
| `subinquilino` e as 15 `bpo_*` | setor do BPO | fora os campos acima |

### Tabela nova

- **A tela recebe** (está em `Tabelas`): uma linha em `REGRAS_DE_LEITURA`, `tabela: r(quem, cliente)`. Sem ela o typecheck falha.
- **Só o servidor lê** (criada em SQL): uma linha em `TABELAS_DO_SERVIDOR`, com o motivo, num bloco da trilha. Ela não pode avisar mudança pelo SSE.
- `servidor/test/regras-leitura.test.ts` percorre todas as tabelas do banco e falha com o nome da que não foi declarada (provado com uma migração temporária). As trilhas BE-E2, BE-E4A, BE-E6, BE-E7A e BE-E7B foram avisadas: as tabelas delas ainda não estão declaradas, então o teste falha no merge até declararem.

### Testes

- `servidor/test/sigilo-leitura.test.ts`, 15 casos: o que cada conta recebe, com e sem carteira, por exceção, no delta, na transferência de conversa e na resposta da escrita. Falhava antes da correção.
- `servidor/test/regras-leitura.test.ts`, 7 casos.
- `app/scripts/api-tela-ligada.cjs`: o navegador do Colaborador do Fiscal não recebe nada do Financeiro, o de quem tem a exceção dos honorários recebe só os contratos, e as telas abrem.
- A regra nova foi comparada com a anterior ao refatoramento em 78 mil decisões (conta × linha): nenhuma abriu.

### O que fica

- **Demonstração.** A regra só vale onde há servidor. No modo local, o escritório fictício inteiro mora no navegador e a tela apenas esconde pelo perfil. O modo Supabase do `wireframe` (HEILD-PROD) também é só demonstração. **Nenhum dos dois pode receber dado real.**
- **Antes do login no modo `api`.** Só com `HEILD_DEMONSTRACAO`, a tela lê como Administrador para montar a lista de contas; até um segundo depois de a conta entrar, a leitura dela substitui tudo. Com login de verdade isso não pode existir.
- **BPO, Rentabilidade pelo recebido.** O Gestor do BPO com Gestão e sem Financeiro não recebe cobrança, então essa visão mostra zero para ele no modo `api`. Proposta: a leitura vir pronta do servidor.

### Cartão que não existe (achado da BE-E6)

- `aprovacao.decidir` com id inexistente, ou de outro escritório, respondia 200 e criava um cartão já decidido: a chamada caía em `cartoes.decidir`, que cria os cartões simulados da tela. Agora responde `NAO_ENCONTRADO` e nada nasce; só a tela, dizendo que cartão é (`criarSeFaltar`), cria o simulado.
- Achado no caminho: `cartoes.decidir` por `/v1/operacoes` marcava como aprovado um cartão que **guarda uma ação** (do executor, de execução ou de memória), sem executar e sem conferir `pode_aprovar`. Agora responde `USE_FERRAMENTA_TIPADA`.
- O status é 422, o de `NAO_ENCONTRADO` em toda a API (`statusDoCodigo`), e não 404. A tentativa recusada fica na trilha com resultado `erro`, como em qualquer ferramenta.
- Fica: no cartão que **não** guarda ação (os da demonstração), `aprovacao.decidir` não confere `pode_aprovar`.
- Testes: 4 casos em `servidor/test/aprovacao-executor.test.ts`, que falhavam antes.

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
- `servidor/src/executor/sincronizar.ts` e `executor.ts`: a linha sai sem o campo que a conta não pode ver; o escopo da sessão traz as conversas que ela lê.
- `servidor/src/app.ts`: o cartão que guarda uma ação só se decide pela ferramenta.
- `servidor/src/fluxo.ts`: conversa nova ou transferida refaz o escopo de quem está conectado.
- `pacotes/dominio/src/leitura.ts`: reexporta a declaração.
- `servidor/test/sigilo-leitura.test.ts` e `regras-leitura.test.ts`: os testes da seção 5.
- `package.json` da raiz: os arquivos novos no `lint`.

