# BE-SYNC: o wireframe no backend e a tela ligada à API

Branch `be-sync`, criado de `origin/backend` (78497a4) e atualizado até 6a77dce (#57, #59, #60, #61, #62, #69 e #75). Trouxe o `wireframe` em 4597eaf. Nada em nuvem: tudo foi feito e testado contra o Postgres local.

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
- **`components/widgets/grade.tsx`:** ao remedir os widgets, a grade zerava a rolagem de dentro deles: a lista que a pessoa rolou voltava ao topo, e um menu aberto saía da tela. No modo `api`, onde dado novo chega o tempo todo, o s02 caía em cerca de uma rodada a cada três sob carga. A rolagem agora é guardada e devolvida, com checagem no s02. **O mesmo defeito está no `wireframe`** (commit "Widget: a rolagem de dentro fica onde estava").
- **Resposta do integrante antes do cartão (achado desta rodada):** no modo `api`, a bolha podia mostrar "Aprovar" antes de a linha do cartão chegar. O clique ia para o caminho da demonstração e o servidor recusava. Agora a bolha espera o cartão (`resposta-heild.tsx`).
- **Convite da semente (`cv-carla`) com data fixa, já vencida:** a s09 falhava nos dois modos. A validade passou a ser relativa a hoje. **O mesmo defeito está no `wireframe`** e precisa ser corrigido lá.

### Migração que veio junto

`20261115180000_s06b_lancamento_manual.sql` é anterior às que já estão no HEILD-BACKEND (B1 a B5). No banco local entra na ordem. **Na nuvem não foi aplicada**; quem aplicar precisa conferir que a ferramenta aceita uma migração com data anterior à última. A migração própria é uma, `20261222090000_sync_cartao.sql` (seção 6), que também **não foi aplicada na nuvem**.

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
| `cartao_aprovacao` | `aprovacao.listar` (toda a equipe) | quem decide, pediu, decidiu ou é dono; ou o setor do cartão, a carteira quando só há cliente, a aba nas ferramentas do Financeiro, `bpo.ler` no BPO; sem setor e sem cliente, só o Administrador. A `resposta` guardada nunca sai | revisão independente: levava a ação e o resultado a toda a equipe |
| `evento` das ferramentas do Financeiro | setor da linha, carteira, ou nada | a aba da ferramenta | idem |
| `mensagem_integrante` com o Assistente | nada | só quem escreveu (nem o Administrador); o dono vem da sessão e não muda | revisão independente |
| `mensagem_integrante` do time | nada | o setor do integrante; Geral e Consultor, toda a equipe; o Financeiro, qualquer uma das leituras dele | 09, 10.6 |
| `registro_tela` da conversa com o Assistente | nada | só a pessoa | é a cópia que a tela guarda |
| `conversa` | setor da linha; sem setor, toda a equipe | setor da linha; sem setor, só Gestão e Atendimento; transferida (`conversa_anterior_id`), o destino lê também as anteriores e a origem não lê a nova | 04, 3.2 e 10.1 |
| `mensagem` | nada (não tem setor) | ler a conversa dela, inclusive no delta quando ela muda de setor | 04, 10.1 |
| `lead` | nada (não tem setor) | `lead.listar`, de Gestão e Atendimento | 04, 10.1 |
| `pulso_portal` | carteira ou nada | a própria pessoa, Gestor, Administrador | 05, 8.1 |
| `vinculo_extensao`, `ausencia` | nada | a própria pessoa, Gestor, Administrador | 05, 8.1 |
| `tarefa`, `nota_emitida` sem setor e sem cliente | nada | só o Administrador | padrão fechado |

Para a **pessoa do cliente**: `sessao_trabalho`, `pulso_portal` e `fechamento_timesheet` (que leva o custo-hora) saíam com o cliente dela; agora nunca saem. `lead` e `item_confirmacao` também ficaram fechados.

E do que é dele, só o que é para ele (`projetarParaOCliente`):

- `tarefa`: só o pedido dele e o que se espera dele, com título, situação, prazos e o que falta. A descrição interna, o responsável, o risco e o checklist não saem.
- `conversa`: sem resumo, etiquetas nem responsável. `bpo_item_fila`: só a compartilhada. `notificacao`: só a dirigida à pessoa.
- `extras` não sai, salvo cinco chaves (é onde a tela guarda anotação e ficha), nem a régua e o histórico da cobrança, nem as horas do BPO.
- Também não vão: o cadastro do integrante, a configuração do escritório, o motivo interno da nota e onde o arquivo mora (`caminho`, `backend_id`). A tarefa parada num órgão não aparece como pendência dele.
- `documento.visivel_ao_cliente` é da BE-E2.
- **O ponto único do recorte por campo é `projetarLinha`, em `app/src/nucleo/permissoes/leitura.ts`** (lista em `CAMPOS_DO_CLIENTE`), usado pelo `sincronizar`, pelo SSE, pela leitura tipada e pela resposta da escrita. A lista é do que vai, em toda tabela que o cliente lê: campo novo nasce oculto (seção 7).

**Campos** que somem da linha (vêm nulos): `bpo_perfil.honorario`, `bpo_volume.extra_valor`, `subinquilino.honorario_mes` e o crédito do SLA fechado, para quem não gere o BPO; `subinquilino.margem`, para quem não é Administrador (09, R8; 10, 5.4). Vale no `sincronizar` e na resposta da escrita.

**Exceção na conta:** a de `aba.financeiro.contratos` (ou `.honorarios`, o nome antigo) abre só Contratos; `.cobrancas`, `.contas_pagar` e `.conciliacao`, só a sua. `financeiro.ler` passou a pedir gestão do setor: o Membro do Financeiro não lê sem exceção.

### O que conferi e mantive

| Tabelas | Quem lê | Observação |
| --- | --- | --- |
| `escritorio`, `assinatura`, `setor`, `usuario`, `integrante` | toda a equipe; o cliente recebe para montar a tela (da conta, só nome e papel) | decisão de 15/11/2026 |
| `vinculo_setor`, `excecao_tela`, `carteira_cliente`, `convite` | toda a equipe | idem |
| `pessoa`, `identidade`, `registro_tela` (demais) | toda a equipe | |
| `item_fila` | setor e cliente da execução ou do cartão; sem os dois, toda a equipe | sem o `resumo` (seção 7) |
| `cliente`, `versao_perfil` | carteira | |
| `obrigacao` | setor da linha; sem setor, toda a equipe | |
| `documento`, `registro_entrega` | `documento.listar`: só a carteira | documento de folha chega ao Membro do Fiscal com o cliente: a decidir com a BE-E2 |
| `tarefa`, `nota_emitida` com setor ou cliente | setor da linha ou carteira | |
| `evento` (demais), `notificacao` | setor ou carteira, e o aviso de uma pessoa só para ela | o aviso ao setor leva o texto que tiver |
| `conversa_interna`, `participacao`, `mensagem_interna` | canais abertos; grupo e privada, quem participa | |
| `sessao_trabalho`, `item_confirmacao` | a própria pessoa, o Gestor do setor, o Administrador | já era assim para a equipe |
| `custo_hora`, `fechamento_timesheet` | Gestor e Administrador | decisão de 15/11/2026; o 05 (8.1) fala em Gestor com Gestão ou Financeiro: a confirmar com o dono |
| `portal_extensao`, `conector_core`, `equivalencia_core`, `duracao_padrao` | toda a equipe | configuração, sem valor nem pessoa |
| `subinquilino` e as 15 `bpo_*` | setor do BPO | fora os campos acima |

### Tabela nova

- **A tela recebe** (está em `Tabelas`): uma linha em `REGRAS_DE_LEITURA`, `tabela: r(quem, cliente)`. Sem ela o typecheck falha.
- **Só o servidor lê** (criada em SQL): uma linha em `TABELAS_DO_SERVIDOR`, com o motivo, num bloco da trilha. Ela não pode avisar mudança pelo SSE.
- **Em outro esquema** (as oito de `fontes`, da BE-E8): o executor só enxerga o `public`, então elas não sincronizam nem aceitam escrita por construção. Mesmo assim são declaradas em `TABELAS_DO_SERVIDOR`, com o esquema na frente (`'fontes.cache'`), e o teste cobra as novas. Só a fila (`pgboss`) fica fora: quem cria as tabelas dela é a biblioteca.
- `servidor/test/regras-leitura.test.ts` percorre todas as tabelas do banco e falha com o nome da que não foi declarada (provado com uma migração temporária). As trilhas BE-E2, BE-E4A, BE-E6, BE-E7A e BE-E7B foram avisadas: as tabelas delas ainda não estão declaradas, então o teste falha no merge até declararem.

### Testes

- `servidor/test/sigilo-leitura.test.ts`, 22 casos: o que cada conta recebe, com e sem carteira, por exceção, no delta, na transferência de conversa, na resposta da escrita e no app do cliente. Falhava antes da correção.
- `servidor/test/regras-leitura.test.ts`, 8 casos.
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
- Testes: 4 casos em `servidor/test/aprovacao-executor.test.ts`, que falhavam antes.

### Quem decide o cartão

Toda decisão confere quem pode (`app/src/nucleo/permissoes/decisao.ts`), guarde o cartão uma ação ou não:

- **Com `pode_aprovar`, vale a lista:** a conta, `administrador` ou `gestor:<setor>`. O nome só vale para a pessoa do cliente, num cartão do cliente dela (o lote do BPO). Nem o Administrador decide por fora da lista.
- **Sem lista,** vale a autorização no alvo do cartão: papel, setor e carteira. Sem setor e sem cliente, só o Administrador.
- **Quem pediu não decide o próprio pedido,** com lista ou sem. Exceções: a ferramenta que declarar `quem_pede_decide` e a proposta de um assistente de fora (`extras.mcp_aberto`, da BE-MCP), que a pessoa só confirma. Vale para o pedido feito **por pessoa, em nome próprio**.
- **No motor, quem iniciou o procedimento pode decidir** (decisão da coordenação). Não é autoaprovação: o integrante prepara e pede, a pessoa responsável aprova. Exigir outra pessoa é exceção do procedimento, num campo do passo de aprovação (por exemplo `exige_outra_pessoa`). Nenhum procedimento usa hoje e o campo ainda não existe.
- **Memória do setor:** o integrante propõe e o Gestor decide. A que o próprio Gestor escreve ele também aprova, porque é a alçada dele: `memoria.decidir` declara `quem_pede_decide`.
- Corrigir ou comentar o cartão segue a mesma regra, mais quem o pediu e quem o decidiu, seja a sessão de pessoa, de integrante ou de cliente.
- Exceção, só na demonstração: o cartão simulado que nasce na decisão e não diz o setor continua aceito, porque a tela não manda o setor.
- `imutabilidade.test.ts` usava o Administrador recusando um lote que é do cliente. Isso agora é negado, e o teste passou a usar um cartão dele.
- Testes: 7 casos em `aprovacao-executor.test.ts`.

## 6. Escrita: a porta genérica fechada fora da demonstração

`POST /v1/operacoes` só exigia ferramenta tipada nas tabelas da F1. Em qualquer outra, quem tivesse o setor criava e mudava a linha inteira, pela operação de repositório ou pelo comando `linhas`: mensagem com autoria forjada, hora marcada como capturada, contestação reescrita (achados das revisões do #66 e do #67).

**Agora o padrão é fechado.** Fora da demonstração (`HEILD_DEMONSTRACAO=0`), a porta só aceita o que está em `app/src/nucleo/permissoes/regras-escrita.ts`, campo a campo. O resto responde `USE_FERRAMENTA_TIPADA` e nada grava, nem na trilha. O evento escrito pela tela e a tabela da F1 por `linhas` também são recusados. A demonstração continua como está; `HEILD_PORTA_GENERICA_FECHADA=1` fecha nela também, para conferir a tela assim.

**O que fica aceito, e por quê.** Só cadastro sem dinheiro, acesso nem autoria (`bpo_rotina`, os pesos em `bpo_configuracao`, a aparência em `subinquilino`) e método de argumentos fixos, com a regra inteira no repositório. `extras`, situação e `*_por` nunca entram, e um teste segura isso.

**Achados na leitura dos métodos**, todos fechados pela lista. Quem fizer a F6 e a BE-E7A não deve levá-los para a ferramenta tipada:

- `bpo.alcadas.propor` aceita `situacao` de quem chama: a alçada nascia vigente, sem o aceite do sócio.
- `bpo.contas.capturar` aceita `etapa` e `conferencias`: a conta nascia conferida ou paga.
- `bpo.lotes.aprovar` usa o nome que vem na chamada: uma pessoa do cliente fazia sozinha a aprovação de duas.
- `bpo.contas.tirarDoLote`, `bpo.lotes.refazer`, `bpo.lotes.expirar` e `bpo.alcadas.retirar` não conferem o estado.
- `bpo.contas.clienteConfere` não confere o estado da conta.
- **Timesheet, todos os métodos.** `estender` e `fecharAoVivo` não conferem o dono; `editarManual` aceita qualquer campo; `descartar` não confere que a sessão é da pessoa; `corrigir` e `lancarManual` não conferem versão substituída, setor nem jornada. Nenhum passa mais: fora da demonstração o caminho são as ferramentas `timesheet.*` da BE-E7A.

### O que a tela ainda escreve pela porta genérica, por módulo

Sai de `npm run conferir:escrita -- --inventario`, em `app/`. Enquanto a tela não troca, o módulo não grava isso fora da demonstração.

| Módulo | Quem traz a ferramenta | O que para de gravar fora da demonstração | O que continua aceito |
| --- | --- | --- | --- |
| ambiente | BE-E6 (conversa), BE-E2 (documento), BE-E4A (nota) | `conversas.atualizar`, `documentos.atualizar`, `documentos.criar`, `notas.atualizar`, `notas.criar` | — |
| bpo | F6: nenhuma trilha da onda 2 | `bpo.alcadas.propor`, `bpo.alcadas.retirar`, `bpo.bancos.arquivar`, `bpo.bancos.atualizar`, `bpo.bancos.criar`, `bpo.conexoes.atualizar`, `bpo.conexoes.criar`, `bpo.contas.atualizar`, `bpo.contas.capturar`, `bpo.contas.clienteConfere`, `bpo.contas.tirarDoLote`, `bpo.convidados.atualizar`, `bpo.convidados.criar`, `bpo.entregas.atualizar`, `bpo.entregas.criar`, `bpo.fila.atualizar`, `bpo.fila.criarPedido`, `bpo.fornecedores.atualizar`, `bpo.fornecedores.criar`, `bpo.lotes.atualizar`, `bpo.lotes.expirar`, `bpo.lotes.montarEEnviar`, `bpo.lotes.refazer`, `bpo.perfis.atualizar`, `bpo.perfis.criar`, `bpo.subinquilinos.arquivar`, `bpo.subinquilinos.criar`, `bpo.transacoes.atualizar`, `bpo.volumes.atualizar`, `bpo.volumes.reverter`, `servicosAvulsos.atualizar`, `servicosAvulsos.criar` | `bpo.configuracao.atualizar`, `bpo.contas.cancelar`, `bpo.contas.conferir`, `bpo.contas.marcarPaga`, `bpo.fila.completar`, `bpo.fila.passarBola`, `bpo.fila.reatribuir`, `bpo.fila.resolver`, `bpo.rotinas.atualizar`, `bpo.rotinas.criar`, `bpo.rotinas.excluir`, `bpo.rotinas.reordenar`, `bpo.subinquilinos.atualizar` |
| cliente | F6, com a conta do cliente da BE-E2 | `bpo.alcadas.aceitar`, `bpo.alcadas.recusar`, `bpo.conexoes.atualizar`, `bpo.fila.atualizar`, `bpo.lotes.aprovar`, `bpo.lotes.liberar`, `bpo.lotes.recusar`, `bpo.volumes.atualizar` | — |
| crm | BE-E2 | `documentos.criar` | — |
| financeiro | BE-E7B | `aditivos.atualizar`, `aditivos.criar`, `categoriasGerenciais.atualizar`, `categoriasGerenciais.criar`, `cenariosCaixa.criar`, `cenariosCaixa.excluir`, `cenariosCaixa.reverter`, `centrosCusto.atualizar`, `centrosCusto.criar`, `cobrancas.anotar`, `cobrancas.atualizar`, `cobrancas.cancelar`, `cobrancas.criar`, `contasBancarias.atualizar`, `contasBancarias.criar`, `contasPagar.atualizar`, `contasPagar.cancelar`, `contasPagar.criar`, `contratosHonorarios.aditar`, `contratosHonorarios.atualizar`, `contratosHonorarios.criar`, `despesasAdiantadas.atualizar`, `despesasAdiantadas.criar`, `fechamentos.atualizar`, `fechamentos.fechar`, `fechamentos.reabrir`, `itensContrato.criar`, `lancamentos.ajustar`, `lancamentos.atualizar`, `lancamentos.criar`, `lotesFaturamento.atualizar`, `lotesFaturamento.criar`, `notasEscritorio.atualizar`, `notasEscritorio.criar`, `parcelas.atualizar`, `parcelas.criar`, `politicasFinanceiras.atualizar`, `recebimentos.atualizar`, `recebimentos.criar`, `regrasCategorizacao.atualizar`, `regrasCategorizacao.criar`, `regrasCategorizacao.excluir`, `servicosAvulsos.atualizar`, `servicosAvulsos.criar`, `tabelaAvulsos.atualizar`, `tabelaAvulsos.criar`, `tabelaAvulsos.excluir`, `tabelaAvulsos.reverter` | — |
| painel | BE-E6 | `conversas.atualizar` | — |
| tarefas | BE-E2 | `documentos.atualizar`, `documentos.criar` | — |
| timesheet | BE-E7A | `ausencias.arquivar`, `ausencias.criar`, `ausencias.desarquivar`, `conectoresCore.atualizar`, `conectoresCore.criar`, `custosHora.criar`, `duracoesPadrao.atualizar`, `equivalencias.atualizar`, `itensConfirmacao.atribuir`, `itensConfirmacao.confirmar`, `itensConfirmacao.confirmarLote`, `itensConfirmacao.criar`, `itensConfirmacao.descartar`, `itensConfirmacao.marcar`, `portaisExtensao.atualizar`, `portaisExtensao.criar`, `pulsos.atualizar`, `pulsos.criar`, `sessoes.abrirAoVivo`, `sessoes.atualizar`, `sessoes.confirmar`, `sessoes.contestar`, `sessoes.corrigir`, `sessoes.criar`, `sessoes.decidirContestacao`, `sessoes.descartar`, `sessoes.duplicarManual`, `sessoes.editarManual`, `sessoes.estender`, `sessoes.fecharAoVivo`, `sessoes.lancarManual`, `sessoes.pararCronometro`, `sessoes.reconstruir`, `sessoes.revisarAnomalia`, `vinculosExtensao.atualizar`, `vinculosExtensao.criar` | — |

Os objetos de operação do BPO (S08b) seguem a mesma regra: `filaOperacao` inteiro; `conciliacaoOperacao` menos `importarExtrato`; `fechamentoOperacao` menos `gravarRascunho`; `documentosBpo` menos `receber` (e o `criar` e o `atualizar` genéricos).

As **16 transações diretas** (comando `linhas`) também param fora da demonstração: 8 em `ambiente/loja.tsx`, 6 no BPO, 1 no Financeiro e 1 no Timesheet. Quase todas são o motor da demonstração. A exceção é `loja.registrar`, a "atividade registrada" da tela, que precisa de ferramenta ou some: o evento já vem da ferramenta que fez a mudança.

**Encaixe com a BE-E2:** no app do cliente com login próprio, `bpo.lotes.*` e `bpo.alcadas.*` viram `pagamento_lote.aprovar`, `pagamento_lote.recusar`, `pagamento.liberar` e `alcada.aceitar`, com o nome da sessão. A troca na tela é depois que o #68 entrar.

### Cartão e aviso: a mesma regra em toda porta

As revisões do #58 e a BE-MCP mostraram, pela API, que o comando `linhas` reescrevia qualquer cartão: quem decide, o hash, o estado e o nome de quem decidiu. Dava até para criar um cartão já com comando e hash e mandar executar. Isso está fechado também na demonstração, em `servidor/src/executor/cartao.ts`, que roda no ponto de gravação:

- Quem pediu, a ferramenta, o dono, o hash, a execução, o tipo e a lista de quem decide não mudam depois de criado. Exceção, só na demonstração: a lista do lote do BPO, à qual a **equipe do BPO** junta o substituto do cliente (S08c), que aprova no app dele. A lista só cresce, com o lote pendente, e nem o cliente nem um integrante mexe nela. Fora da demonstração, o substituto entra por ferramenta tipada do BPO (encaixe para a onda do BPO).
- O estado e o nome de quem decidiu só mudam pela decisão, e o nome é o da sessão. Cartão expirado, cancelado ou vencido não se decide, guarde ação ou não. (O prazo vencido só é conferido fora da demonstração: a semente tem datas fixas.)
- A operação do lote decide **só o cartão daquele lote**, na empresa da sessão, com o nome dela e se o cartão a nomeia.
- **Editar e aprovar é uma chamada só** de `aprovacao.decidir`, com `argumentos_editados`. Sem dizer o que mudou, ou recusando com correção, a resposta é 400. No cartão do executor o servidor valida os argumentos novos e executa o editado; no simples guarda a edição à parte. O pedido original fica como estava. A tela de tarefas mandava a edição numa escrita antes da decisão, e isso não funcionaria fora da demonstração: agora manda junto, no cartão da tarefa e no do trabalho preparado (que descartava a correção).
- **Sem o motor ligado,** o cartão de execução ou de memória responde `SERVICO_INDISPONIVEL` (503, código novo) e continua pendente. Antes era aprovado sem executar nada.
- Todo cartão nasce pendente. O que guarda uma ação só nasce no servidor, e nada do que a pessoa lê nele muda, nem `extras`. Nenhum cartão se apaga.
- Fora da demonstração, todo cartão nasce no servidor e, sem decisão, só o comentário muda.
- **O banco repete a regra** (migração `20261222090000_sync_cartao.sql`), com o padrão fechado: quem decide, expira ou cancela marca a escrita, e sem a marca nada disso passa. Congela também resumo, opções, prazo e lista no cartão que guarda ação. A exclusão só passa na restauração da demonstração, feita pelo dono da tabela.
- **Quem escreve decisão de cartão em SQL próprio usa `naDecisaoDoCartao(tx, ...)`**, de `@heild/processos`. O motor, a memória e o executor já usam.
- **O que aconteceu com o cartão se lê como o cartão.** O evento de criar, decidir, comentar e cancelar leva a ferramenta, o setor e o cliente dele. Antes saía sem alvo, e toda a equipe lia no histórico o resumo e a diferença de um cartão que não recebia. Sem setor nem cliente, o evento é do Administrador e de quem agiu.
- **Cancelar um cartão** cujo motivo deixou de existir: `cancelarCartao(tx, eventos, ctx, { cartao_id, motivo })`, do mesmo lugar (pedido da BE-E7B). Só o sistema ou quem pediu, com motivo; o cartão fica como `cancelado` e entra na trilha. O de execução não se cancela por ali.

**Aplicar na nuvem:** é da coordenação, e só no HEILD-BACKEND. No HEILD-PROD a demonstração grava cartão já decidido direto no banco, e o gatilho recusaria.

O aviso só é lido pela pessoa da sessão, e só se for dela. Ninguém apaga o de outra pessoa, o de várias, nem o de categoria `sistema` (segurança).

Quem somar decisão de cartão por outra operação acrescenta o nome dela em `DECIDEM`, em `cartao.ts` (as `arquivos.pagamentoLote*` da BE-E2). A assinatura do hash com segredo do servidor e a conferência na decisão ficam no #58, da BE-MCP.

Testes: `servidor/test/cartao-e-aviso.test.ts`, 17 casos, que conferem o código da recusa e não só o status, com Colaborador, pessoa do cliente e integrante; e `cartao-forjado.test.ts`, a reprodução da BE-MCP, que falha no `backend` 229ca67 e passa aqui.

### Como nasce um cartão de dentro de uma ferramenta

**Todo cartão diz o setor, e o cliente quando houver.** É isso que decide quem o lê: com cliente e sem setor, ele cai na carteira e chega a colaborador de outro setor.

1. **Ferramenta tipada do executor.** Não crie o cartão: declare a regra no catálogo (`irreversivel` ou `exige_aprovacao`) e o `alvo` no repositório (`{ setor_id, cliente_id }`). Quando um integrante a chama, `autorizar` pede aprovação e o executor chama `pedirAprovacao`, que grava o cartão com o comando, o hash, as versões lidas e o alvo, e responde 202. A pessoa decide por `aprovacao.decidir`, que executa o comando guardado.

   ```ts
   // catálogo
   f('conversa.responder', 'crm', 'executar', 'alvo', { irreversivel: true, exige_aprovacao: 'se_integrante' })
   // repositório
   regras({ tabela: 'conversa', alvo: (r) => ({ setor_id: r.setor_id, cliente_id: r.cliente_id }), ... })
   ```

2. **De um worker, com ferramenta do executor.** O mesmo caminho: chame `executar` com o contexto do integrante, montado por `contextoDoIntegrante(tx, integrante_id, dono)`. O 202 traz o `cartao_id`. Não chame `pedirAprovacao` solto, porque ele depende do que a operação leu.

   ```ts
   const r = await executar(sql, { sessao: { claims, perfil: dono, ctx }, comando, chave, validarApenas: false, rotulo: 'conversa.responder', confiavel: true, entradaOriginal: entrada })
   if (r.status === 202) (r.corpo as { cartao_id: string }).cartao_id
   ```

3. **De um pacote com decisão própria** (motor, memória, CRM, Financeiro), em SQL: `pendente`, sem `decidido_*`, com `argumentos_hash` e `extras: { setor, cliente_id }`. A decisão vai dentro de `naDecisaoDoCartao`. O evento leva o setor, o cliente e a ferramenta do cartão.

Uma operação que grava cartão por dentro do repositório (`bpo.lotes.montarEEnviar`) responde `USE_FERRAMENTA_TIPADA` fora da demonstração. É o esperado: ela precisa virar um dos três casos.

**Cartão com ação pedido por uma pessoa ainda não executa.** `aprovacao.decidir` só executa em nome de um integrante, e agora responde isso (antes dizia que o integrante não estava mais ativo). Para a alçada entre pessoas da BE-E7B encaixar, faltam três coisas:

- `pedirAprovacao` gravar `pedido_por_tipo: 'usuario'`, quem pediu e a lista de quem aprova. Hoje ele grava sempre como integrante e só põe o dono na lista;
- `decidir`, em `aprovacao.ts`, montar o contexto de quem pediu com o perfil de agora, no lugar do contexto do integrante;
- recusar sem exigir quem execute.

Quem pediu não decide: isso já vale para esse cartão.

### Migrações: quais vão para onde

| Migração | HEILD-BACKEND | HEILD-PROD | Por quê |
| --- | --- | --- | --- |
| `20261115180000_s06b_lancamento_manual` | aplicada | é do `wireframe`: conferir com ele | veio com o merge |
| `20261222090000_sync_cartao` | aplicada | **nunca** | no PROD a demonstração grava cartão já decidido direto no banco |
| `20261222090001_sync_em_restauracao` | aplicada | não | só acrescenta a função que as migrações das trilhas usam |
| `20261223090000_sync_restauracao` | aplicada | **nunca** | no PROD a tela restaura a demonstração como `authenticated`, e ela tira isso |
| `20261223140000_sync_restaurar_sem_impasse` | falta aplicar | **nunca** | refaz a restauração da `20261223090000` |
| `20261223140001_sync_cartao_e_fila` | falta aplicar | **nunca** | refaz o gatilho da `20261222090000` e o alvo da fila da `20261223090000` |
| `20261223140002_sync_delta_e_documento` | falta aplicar | não | a coluna `transacao` só serve ao delta do servidor; o índice do CNPJ mudaria o que o PROD aceita |
| `20261225090000_sync_encerrar_pedido` | falta aplicar | não | só o servidor encerra pedidos; deixa a API apagar encerramentos com mais de 7 dias, e mais nada de `idempotencia` |
| `20261222120000_e4b_agente`, `20261222170000_abertos_fontes` | aplicadas | não | são do agente local e das fontes públicas, que só o servidor usa |

As aplicadas entraram pela coordenação, com a autorização do dono, a partir do `backend` em d7025fc4.

Nada se aplica na nuvem sem a autorização do dono. A `20261222090000` foi editada no lugar durante este PR: ela nunca entrou no `backend`, e só bancos locais descartáveis, recriados a cada rodada, tiveram a versão antiga. Depois do merge, mudança nela é migração nova.

### A pessoa do cliente só mexe no que é dela

Ela mudava a tarefa de outro cliente e recebia a linha de volta. Agora a autorização recusa o alvo de outra empresa e, no ponto de gravação (`servidor/src/executor/cliente.ts`), o servidor confere cada linha como estava e como fica, e o registro a que ela se liga (a conversa da mensagem, o lote da conta, a tarefa principal). A linha nova de tabela que diz o cliente leva o dela: a ligação só responde pela que não diz, como a mensagem. A resposta só leva as linhas que ela pode ler.

- O trabalho interno sobre a empresa dela, que ela não lê, ela também não muda. Ela conclui só a tarefa que está aguardando o cliente, e só faz andar a que espera por ela, nunca a arquivada. `tarefa.iniciar` tinha saído do app do cliente no #86, por engano meu ("a tela nunca usou"): voltou com esse limite no servidor.
- Registro novo tem de dizer que é da empresa dela.
- `validar_apenas` passa pela mesma conferência, a do cliente e a do cartão: antes respondia "validado" para o que seria recusado.

A mensagem com um integrante não muda de conversa, e a do Assistente só o dono altera: trocar a chave abria a conversa particular de outra pessoa. Fora da demonstração, nenhuma porta escreve nessa tabela.

O nome da pessoa vai no token: na demonstração a tela passou a mandá-lo, porque é ele que está na lista do lote.

Testes: `servidor/test/cliente-e-sigilo.test.ts`, 14 casos.

### Segredo do token

Com projeto Supabase, `NODE_ENV=production`, banco em outra máquina ou a API aberta à rede (`HEILD_API_HOST` diferente de `127.0.0.1`, `localhost` e `::1`), o servidor não sobe sem `HEILD_SEGREDO_TOKEN` próprio, de 32 caracteres ou mais: o padrão está no repositório e qualquer um assinaria um token com ele. `backend-nuvem.yml` passou a sortear um por execução. **Quem publica a API precisa definir a variável.**

A mesma conta vale para `HEILD_DEMONSTRACAO`: nesses casos o servidor não sobe sem ela escrita, nem no servidor único, com o Postgres na mesma máquina. Na URL do banco sem host vale o `PGHOST`. Antes, esquecê-la abria o login sem senha. O modo ligado aparece no registro mesmo com `HEILD_LOGS=warn`.

As duas travas são do servidor. `aplicar-projeto`, que aplica migração na nuvem, continua pedindo só a conexão do projeto (`servidor/src/banco/conexao.ts`).

### Classe na sincronização

Toda tabela declara a classe em `CLASSE_DESENHO` (sem ela o typecheck falha). Fora da demonstração vale a do desenho: `mensagem`, `pulso_portal`, `documento`, `lancamento` e as outras da classe 3 não vão na sincronização, e `conversa`, `item_confirmacao`, `notificacao` e `mensagem_integrante` vão com o que está aberto e os últimos 60 dias; `sessao_trabalho`, 62. Na demonstração, as que a tela ainda não consulta por página seguem inteiras: quando a tela trocar, a tabela entra em `TABELAS_F1`.

### Como ligar a tela de um módulo

A tela não muda: ela segue chamando `repos.sessoes.confirmar(...)`, e o tradutor manda a ferramenta. Um PR por módulo, depois de as ferramentas dele entrarem no `backend`.

1. **Declare num arquivo do módulo,** `app/src/nucleo/banco/traducao/<modulo>.ts`, e ponha uma linha em `MODULOS` (`traducao/modulos.ts`). Ninguém edita `traducao.ts`, que é das entidades da F1.

   ```ts
   // `sessao.confirmar` é nome de exemplo: use o do catálogo.
   export const timesheet: TraducaoDoModulo = {
     'sessoes.confirmar': {
       traduzir: ([id]) => [{ ferramenta: 'sessao.confirmar', entrada: { sessao_id: String(id) } }],
       exemplo: ['s1'],
     },
   }
   ```

2. **Comece pela lista do módulo** em `npm run conferir:escrita -- --inventario` (em `app/`). O módulo está ligado quando a coluna "Só na demonstração" dele fica vazia ou só com o que o passo 6 explica.
3. **Um ato da tela, uma ferramenta.** Várias chamadas vão em ordem, mas cada uma é uma transação: se a segunda for recusada, a primeira fica. Se o ato precisa ser inteiro, a ferramenta é que tem de fazer tudo.
4. **Não mande quem fez, quando, nem o estado.** Autor, hora, situação e versão são do servidor. Se o repositório recebe um deles como argumento, a tradução deixa de fora.
5. **Os ids que a tela gerou vão no envelope** (`heild_tela.ids`), não na entrada. O servidor tira o envelope num lugar só, para toda rota `/v1/ferramentas/...`, e o deixa em `req.tela`; rota de módulo não precisa saber dele. A ferramenta que passa pelo executor já os usa e devolve `linhas` e `removidas`. A que grava por fora do executor tem de fazer os dois, senão a linha provisória fica ao lado da verdadeira até recarregar.
6. **A tradução vale também na demonstração.** O que só o motor simulado grava (uma captura, uma leitura de documento) a ferramenta recusaria, com razão: devolva `null` nesse caso, e ele segue pela porta genérica, que só a demonstração aceita.
7. **Campo que só o servidor calcula** não aparece na hora: a tela aplica o que o repositório fez e troca pela linha da resposta.
8. **Ou a chamada envia, ou a tela não diz que gravou.** A tradução só sai vazia (`[]`) com `semEnvio` dizendo o motivo, e a frase de sucesso da tela muda junto. A recusa de um sinal automático pode não virar aviso, mas vai ao console: nunca some.
9. **A recusa relê o escritório.** Tudo o que está no banco do navegador passa a ser o do servidor, e o que só existia na tela some. O que o servidor não guarda (um rascunho, a sessão ao vivo) fica no estado do componente, não numa tabela.
10. **Escreva a recusa para a pessoa.** Regra de negócio aparece na tela com o texto do servidor. Erro de sistema (tabela, campo, ferramenta) vira uma frase comum, e o texto técnico fica no console (`app/src/nucleo/banco/recusa.ts`).
11. **Ponha um caso por operação na bancada:** um arquivo em `servidor/test/telas/` e uma linha em `CASOS`. O caso diz quem está na tela, os argumentos e como a linha tem de ficar. A bancada traduz, manda o corpo que o adaptador manda, com login de produção e a demonstração desligada, e lê a linha no banco. O esquema sozinho aceita campo trocado. `MODULOS` e `CASOS` ainda estão vazios: a primeira trilha a preencher é a BE-E7A, no #83.

**Pronto quando:** `servidor/test/traducao-modulos.test.ts` passa, com um caso para cada operação ligada; a suíte da tela passa nos dois modos; e o script do módulo passa inteiro no modo `api` com `HEILD_PORTA_GENERICA_FECHADA=1`.

### Tabela nova: três linhas

1. Leitura em `regras-leitura.ts`. 2. Escrita em `regras-escrita.ts`, quase sempre `so('a ferramenta dela')`. 3. Classe em `CLASSE_DESENHO`. A que só o servidor usa vai em `TABELAS_DO_SERVIDOR` e mais nada: não sincroniza e a porta genérica não a conhece.

Testes: `servidor/test/porta-generica.test.ts`, 10 casos. Um percorre todas as tabelas do banco e do modelo, outro traz a lista exata das operações aceitas, outro repete os ataques das revisões.

### O que fica

- Na demonstração, `cartao.criar` ainda aceita `pode_aprovar` e `pedido_por_*` de quem chama: são os cartões simulados da tela, que não guardam ação. Fora dela é recusado.
- Na demonstração, `notificacao.criar` publica aviso para qualquer pessoa (é assim que a tela avisa). A ferramenta é tipada, mas não confere quem publica.
- `motor.ts` não confere `ex.cartao_id = c.id` ao decidir `orcamento` e `escolha_responsavel`. Com `execucao_id` imutável não há como desviar, mas a conferência cabe à trilha do motor.
- `HEILD_DEMONSTRACAO` tem de estar escrita (`0` ou `1`) quando a API atende a rede ou há banco em outra máquina, projeto Supabase ou `NODE_ENV` de produção: sem ela o servidor não sobe. Só a própria máquina assume demonstração. A linha de partida diz o modo. Teste em `servidor/test/config.test.ts`.

## 7. A segunda leva da revisão independente

Fechada antes de qualquer sessão de cliente ou dado real, menos o que está em "O que ainda falta".

### O que cada conta deixou de alcançar

| Assunto | Agora |
| --- | --- |
| `item_fila` | O banco grava `setor_id` e `cliente_id` em cada item, pela execução, pelo cartão ou pelo setor do integrante, e a leitura segue os dois. O `resumo` continua sem sair: o cartão que ele repete pode ser mais restrito que o setor |
| `notificacao` do cliente | Só a de tipo `pessoa` com a empresa dela. Com `destinatario_ids`, só para quem está na lista: a sessão traz `pessoa_id`. No login de verdade quem preenche é a BE-E2 (`login_cliente.pessoa_id`); sem ele, o aviso nominal não chega. `todos` é a equipe |
| Colunas do cliente | `CAMPOS_DO_CLIENTE` virou a lista do que vai, em toda tabela que ele lê; `INTERNOS` acabou. Coluna nova nasce oculta e tabela sem lista falha no teste. Lista que não vai chega vazia, porque a tela a percorre |
| Linhas do cliente | Não recebe documento que não está visível (salvo o que ele mandou), nem contrato, cobrança e nota em preparo |
| `extras` do cliente | Só o tipo do pedido e quatro chaves do BPO que o app dele mostra |
| Escrita do cliente | Na tarefa que lê, muda só o andamento, não prazo, título nem responsável. Não cria aviso `sistema`. De `registro_tela`, só o que começa com `s10:` |
| `versao_perfil.honorario` | Só quem lê contratos |
| `execucao.obter` | Custo, total e por passo, só para o Administrador e o Gestor do setor |
| Tabela interna | Pela ferramenta própria, só a visão compacta, também com `visao: 'tela'` |
| Conversa interna | Entra quem a conversa chama: quem criou ou participa. A pessoal é só dos dois. Quem criou vem da sessão e não muda. Canal continua aberto |
| Mensagem com o time | Só altera quem lê a conversa daquele setor. Na demonstração, a fala do integrante passa: o motor simulado a termina na sessão de quem estiver na tela |
| Lote do BPO | Aprovar, recusar, liberar e expirar só alcançam a conta que ainda está no lote |

### O id do que a pessoa não lê

- **`removidas`, na sincronização, e a exclusão no SSE levam uma marca:** o SHA-256 da tabela e do id. O navegador compara com as linhas que já tem. A resposta de uma escrita continua com o id, porque ali é o que a própria pessoa apagou.
- **A saída leva a versão,** na leitura, no SSE e na resposta da escrita. A que chega atrasada não apaga a linha que voltou depois, e a leitura de antes da exclusão não traz de volta a que saiu. Antes, apagar e desfazer em seguida podia deixar a tela errada.
- `eventos` e `evento_id` só voltam a quem pode ler o evento. O app do cliente recebe a lista vazia.
- **A pessoa do cliente só recebe a marca do que é da empresa dela.** Antes ela recebia a de todas as linhas que mudavam: dava para contar e confirmar cliente, cobrança e tarefa de outra empresa. A exclusão guarda o `cliente_id` em `remocao`; sem ele, não vai a ela. Vale na sincronização e no SSE. Vale o mesmo `cliente_id` que `podeLerLinha` confere para ela. As três tabelas que dizem o cliente por `titular_cliente_id` (`conta_pagar`, `conta_bancaria` e `lancamento`) nunca vão ao cliente, também no #64: quem abrir uma delas muda as duas funções.
- **Limite, na equipe:** a marca não é segredo. Quem adivinhar um id confirma que a linha saiu, e a quantidade de marcas aparece.

### Quem perde o acesso com a página aberta

Setor, carteira, exceção (retirada ou arquivada; a que só venceu ainda não), papel ou conversa de que saiu: nenhuma linha dela muda, então o delta não tinha o que tirar. Agora o SSE manda `acesso`, a tela sincroniza, e o servidor devolve tudo com `completa: true` quando o acesso da pessoa mudou depois da versão dela. A fila de escritas vai antes, e nem o histórico que estava no cache fica. Exclusão de vínculo não diz de quem era: nesse caso o escritório inteiro relê, uma vez.

### Restauração e a marca

- **`heild.em_restauracao()`** está pronta. **As trilhas usam a função nos gatilhos delas, nunca `heild.restaurando`.** Ela exige a marca e o dono do banco: o login da API pode ligar a marca que nada muda. O teste falha se um gatilho citar a marca. A migração já troca a do Timesheet (`recusar_competencia_fechada`, do #66), que abria a competência fechada para quem ligasse a marca. A troca é uma função, `heild_interno.trocar_marca_da_restauracao()`: `npm run migrar` e `aplicar-projeto` a chamam no fim, então a migração de módulo que entrar depois também é trocada. Forma que ela não conhece para a migração com erro.
- **`restaurar_demonstracao()`** recusa sem a linha em `heild_interno.ambiente`, que só o dono grava. `npm run migrar` grava conforme `HEILD_DEMONSTRACAO`; na nuvem, `aplicar-projeto --aplicar --demonstracao`. Só o login da API a chama.
- Em projeto de demonstração já migrado, falta gravar a marca antes de semear. O `backend-nuvem.yml` só a grava quando roda com `HEILD_TESTE_REMOTO_MIGRAR=1`.

### Catálogo

Os três nomes repetidos ficaram com o Financeiro do escritório; o BPO usa `bpo.conta.capturar`, `bpo.conta.cancelar` e `bpo.conciliacao.confirmar`, que já existiam. Antes valia a última declaração, e a operação do BPO era autorizada e lida pelo Financeiro. Nome repetido agora impede o app e o servidor de subir. Isso achou um quarto, `integrante.configurar`: ficou a declaração que já valia. **Trilha que declara ferramenta com nome já usado vai ver esse erro no merge.** `pessoa.criar` saiu do app do cliente, onde era sempre recusada.

### Cartão já decidido

A resposta e a edição guardadas não mudam mais, nem com a marca da decisão. `extras` do cartão que guarda uma ação só muda por quem decide, e enquanto ele está pendente não muda por ninguém, também no banco: é a prévia que a pessoa lê, e fica fora da assinatura. A única exceção é o aviso do MCP aberto quando a conexão é revogada: ele entra na primeira linha com o texto exato e a data da revogação, e o banco confere que o resto ficou igual.

### Quem age na tela ligada à API (achado da EXT, #81)

Confirmado, e só no `npm run app` (React de desenvolvimento). Depois de recarregar com a conta guardada, o StrictMode desmonta e monta os efeitos sem renderizar: a limpeza da sessão punha o contexto em "sistema", ninguém o devolvia, e na demonstração o sistema sem pessoa entra como Administrador. O Membro lia e escrevia como a Administradora. No app construído não acontecia. A sessão agora se declara de novo ao montar, e a limpeza só tira o que é dela. O teste `app/scripts/identidade-da-sessao.cjs` entra como Membro nos dois apps, recarrega, escreve e confere no banco o autor, o histórico e a credencial; falhava nas quatro checagens do app de desenvolvimento.

### Outros

- O cartão e o evento de `conversa.responder` levam o setor e o cliente da conversa. O registro que a tela faz ao decidir um cartão leva os do cartão.
- "Buscando o cartão…" para em 20 segundos e diz onde procurar.
- `NODE_ENV` que começa com `prod` conta como produção.
- O preparo da B2 e da B3 cria um banco de nome sorteado e apaga só ele. Duas rodadas ao mesmo tempo não se encontram.

### A recusa chega à pessoa

A tela mostra o feito antes da resposta. Quando o servidor recusava, a mudança saía e só o console dizia por quê: a pessoa lia "confirmado" e o registro voltava ao que era. Agora a loja mostra a recusa, no sistema e no app do cliente. Sem resposta do servidor, ela diz que a gravação ficou guardada no navegador.

### Conta e vínculo arquivados

A sessão comum lia conta, vínculo, exceção e carteira sem olhar `arquivado_em`: arquivar não tirava o acesso. Agora tira, na API e na tela, como a B2 já fazia. Fora da demonstração, o vínculo e a exceção também só valem entre `vigente_de` e `vigente_ate`; antes, os vencidos continuavam valendo. É a mesma leitura (`carregarPerfis`) que diz quem pode aprovar um cartão. As consultas de `pacotes/timesheet` que listam a equipe de um setor ainda não olham `arquivado_em` do vínculo: fica para a BE-E7A.

### A tela só oferece o que se edita no cartão

A edição do cartão é fechada por padrão (#58). Quem cria o cartão grava em `extras.edicao` os campos declarados em `editaveis` e, no que é escolha, as opções do esquema: `{ editaveis: ['setor', 'resumo'], opcoes: { setor: [...] } }`. A tela mostra seletor só nesses. O resto se lê, inclusive número, data e valor. É só para mostrar: quem decide confere de novo.

No "não consegui", a pessoa responde no lugar do integrante, e quem confere é o contrato do passo. Cartão pendente criado antes disto fica sem edição.

### Linha sem campo obrigatório

Em `/v1/operacoes` com `linhas`, faltar um texto obrigatório respondia 500: a `validar` do repositório contava com o campo. Acontecia em 22 tabelas. Agora responde 422 `CAMPO_OBRIGATORIO`, com o nome do campo; quem não tem permissão continua ouvindo isso primeiro. O teste passa por toda tabela que tem repositório.

### O que ainda falta

1. **"Hoje" fixo em 18/11/2026** em todas as telas, também fora da demonstração. Proposta: uma função só, com o momento fixo na demonstração e o relógio no fuso do escritório fora dela. Destrava a correção da sessão ao vivo do Timesheet, que hoje a tela carimba num dia e o servidor mede em outro. Vai num PR só dela, depois do #83 e da junção final do `wireframe`.
2. **`s06-timesheet` e `s06b-lancamento-manual` no modo `api`:** resolvido pelo #83.
3. **`quem_pede_decide`** precisa ir gravado e assinado na alçada quando a exceção da BE-E7B (#64) chegar.
4. **`DECIDEM`** ganha `arquivos.pagamentoLoteAprovar` e `arquivos.pagamentoLoteRecusar` quando o #68 entrar.
5. **Chat do integrante só com anexo,** sem texto, ainda responde com o exemplo da tela fora da demonstração. Não grava nada.
6. **`pacotes/timesheet`** ainda lista a equipe com `vigente_ate is null` (`base.ts`, `operacoes.ts` e `relatorios.ts`): quem tem o vínculo com fim marcado some de lá antes da hora. É da BE-E7A.
7. **Item da fila de integrante sem setor** (o Assistente) continua à vista da equipe, sem o `resumo`: tipo, estado e datas.
8. **Cartão simulado do chat** grava os argumentos antes de decidir. Só na demonstração.
9. **Aviso publicado na demonstração** continua aceito para qualquer pessoa: é assim que a tela avisa.
10. **Evento de conversa privada** (achado da leitura do #90, no servidor). `evento.listar` mostra a quem não participa que alguém escreveu numa conversa privada, sem o texto. Vai no PR do recorte da conversa: o evento dela só para quem participa.

## 7b. A terceira leva

### Quem perde o acesso sem que nada dele mude

A leitura devolve `acesso`, um resumo do que a conta alcança: papel, vínculos, exceções, carteira, módulos, equipe gerida, setor dos integrantes e conversas de que participa. O navegador manda o que tem, e se difere o servidor responde `completa`. Isso cobre o vínculo ou a exceção que só venceu, o integrante que troca de setor, quem sai da equipe gerida e a mudança confirmada fora de ordem. O perfil em cache não atravessa a meia-noite (UTC, como o `current_date` do banco), e na virada o SSE avisa cada conexão.

As conversas de cliente ficaram fora do resumo: mudariam a cada conversa nova. A perda delas já chega pelo delta.

### Quem está na tela

- **Troca de conta:** ver "Entre uma pessoa e outra", que substituiu o que esta leva tinha feito.
- **Conta desativada com a tela aberta:** ao ouvir `CONTA_INATIVA`, a tela esvazia o cache, a pessoa sai e a entrada diz o motivo.
- **Primeira leitura depois de recarregar,** na demonstração: sai com a sessão guardada, não mais como Administradora. A sessão guarda também o escritório: depois de trocar, a leitura do outro não tenta com a pessoa do anterior.
- **Último Administrador ativo** não se desativa nem muda de papel. A regra é do repositório, e o servidor confere de novo com trava: de dois que saem ao mesmo tempo, um fica.
- **Vínculo com fim marcado** vale até o dia, na tela, na API e na lista de pessoas do motor.

### Escrita e leitura que caem

- **A fila é de cada aba.** A aba só envia o que é dela, e adota o que ficou de uma que fechou. O aviso de recusa aparece onde a pessoa agiu.
- **Token vencido:** no 401 a tela troca o token e repete uma vez, com a mesma chave, na escrita, na leitura e no SSE.
- **Delta que falha** é pedido de novo, com espera crescente.
- **Impasse no banco (`40P01`):** o servidor repete sozinho a escrita desfeita, no executor, na decisão, na proposta, no Timesheet e na semente.
- **Outra gravação ao mesmo tempo (`40P01` que não passou, `55P03`)** responde 503 `SERVICO_INDISPONIVEL`, e não mais 409. A fila da tela repete o 503 e descartava o 409.
- **`restaurar_demonstracao()`** pede a trava de todas as tabelas de uma vez, sem esperar segurando nada: se uma está em uso, solta tudo e tenta de novo, por até 2 segundos. Sem as travas ela desiste (`55P03`) sem ter mudado nada. A rota tenta três vezes e então responde 503. Quem está gravando nunca é desfeito por ela. **Com gente gravando sem pausa, restaurar pode não conseguir:** é preciso tentar de novo quando a escrita parar. Até a segunda leitura, passados os 2 segundos ela seguia sem as travas, e o impasse voltava.
- **Só a equipe do escritório restaura.** O app do cliente recebe 403.

### O trabalho simulado

A tela só simula quando o servidor diz `simulacao: true`, o que ele não faz com a porta genérica fechada. Sem isso, nada é gravado sem ação da pessoa, e o pedido que só a simulação atende diz para usar o Assistente. O teste é `app/scripts/api-simulacao.cjs`. Cada aba conclui só o trabalho que ela começou, e só com a conta que o começou (ver "O trabalho simulado é de quem o começou", na seção "Entre uma pessoa e outra").

### Cartões

- **Argumentos e hash não mudam mais,** nem na decisão. Migração `20261223140001`.
- **Quem perdeu a alçada** não aprova nem recusa enquanto outra pessoa da lista puder. Se ninguém dela pode mais, quem está nela recusa, e o cartão não fica parado.
- **A recusa que fala de quem pediu** agora diz isso ("Quem pediu não tem mais acesso a isto").
- **O item da fila** leva o setor e o cliente da execução ou do cartão. O que quem escreve diz só vale quando o trabalho não diz.
- `mensagem_integrante` com `sessao_chave` que não é texto responde 400.

### CNPJ do cadastro (achado da leitura do #68)

O CNPJ ou CPF do cliente decide se a guia capturada aparece sozinha ao cliente. Mudado por integrante, agora vira cartão para o dono dele, em `cliente.atualizar` e em `/v1/operacoes`. Pela porta de linhas é recusado. Trocar só a pontuação não conta, a pessoa muda como antes, e o resto do cadastro o integrante continua mudando direto. A regra é do repositório (`pedePessoa`).

A leitura achou a volta por fora: arquivar o cliente e criar outro com o mesmo CNPJ. Fechada assim:

- **O documento é um só no escritório,** com qualquer pontuação e contando os arquivados. É um índice do banco. O código é `DOCUMENTO_REPETIDO`, e a pessoa lê o motivo. "CNPJ a confirmar" e outros textos que não são documento podem se repetir.
- **Arquivar, desarquivar e desfazer a criação** por integrante também viram cartão.
- **O cartão mostra a troca:** "de A para B".
- **Fundir diz que funde:** "fundir o cliente X (documento) em Y (documento) e arquivar X". O cartão dizia só "arquivar o cliente X".
- Cadastro novo, com documento que ainda não existe, o integrante cria direto.

Teste: `servidor/test/cadastro-do-integrante.test.ts`.

### Órgão fora do ar (pedido da BE-E4A)

O passo `externo` ganhou `esperar_ate`, opcional: até quando insistir. Com ele, o erro de código `INDISPONIVEL` (nada saiu) devolve o passo em 5, 15 e 60 minutos, depois de hora em hora, e a última volta é 5 minutos antes do prazo. A execução espera em `aguardando_externo`, sem ocupar vaga, e guarda em `erro` quando volta (`volta_em`). Passado o prazo, repete pela fila como hoje e falha, com aviso. Procedimento que não informa o prazo não muda. **A BE-E4A precisa informar o prazo do ato em `esperar_ate`.**

O prazo é conferido de novo imediatamente antes do ato: passado, o ato não sai, nem na primeira tentativa, e o passo falha com `PRAZO_ENCERRADO`. Se uma tentativa anterior ficou sem resposta e o conector não sabe consultar, a mensagem diz isso e o efeito continua reservado.

### Restauração com o banco longe (achado da fumaça na nuvem)

A restauração fazia uma ida ao banco por tabela e passava do tempo do pedido. Agora a semente vai numa ida só, e a leitura inteira manda as tabelas em fila. Medido com 150 ms de ida e volta:

| Operação | Antes | Depois |
| --- | --- | --- |
| Restaurar, primeira vez na conexão | 61,5 s, 399 idas | 5,6 s, 34 idas |
| Restaurar, conexão já usada | 36,1 s | 2,5 s |
| Leitura inteira | 13,2 s | 1,7 s |

**Leituras durante a restauração.** O registro de leituras (`evento_leitura`) pode perder linhas enquanto a demonstração se restaura, porque o escritório some por um instante. O log mostra `evento_leitura_escritorio_id_fkey`. Só acontece na demonstração, onde o registro é apagado de qualquer jeito. Fora dela ninguém restaura.

### Pedido cortado com a gravação andando

O servidor corta a conexão em `HEILD_TEMPO_PEDIDO_MS` (15 s), mas a transação seguia: a pessoa lia um erro e o dado mudava depois. Agora a transação desiste antes do corte e responde 503. A mesma chave de idempotência serve para repetir.

- **Limite:** o tempo do pedido, menos o teto de uma consulta (5 s) e 1 s de folga. Com os padrões, 9 s, contados depois que o corpo chegou inteiro.
- **O commit é recusado sempre que a transação desistiu,** mesmo que alguém tenha engolido o erro no caminho.
- **O gatilho adiado conta.** Ele roda antes da última conferência (`set constraints all immediate`), e não no commit.
- **"Nada foi gravado" só quando é verdade.** O pedido que faz mais de uma transação sabe se alguma já entrou. Nesse caso a resposta diz o que ficou.
- **O convite da equipe,** cortado no meio, diz que a conta foi criada e o que falta. Repetir com a mesma chave completa, sem criar outra conta.
- **Vale também para as escritas de pessoa que passam pelos pacotes:** motor (iniciar, decidir, retomar), memória, pedido ao Assistente, conectores, cofre e notas. Elas usam `comEscritorioNoPrazo`, no lugar de `comEscritorio`. No worker e no relógio não há pedido, e nada muda.
- **O registro do que já saiu para fora não é cortado:** perder esse registro seria pior que demorar.
- **`conector.testar` é desse tipo.** O fornecedor tem até 30 segundos, e o pedido é cortado em 15. Quando ele demora, quem chamou perde a conexão, o teste continua, e o resultado e o evento ficam gravados. A situação certa vem em `conector.ver`. A tela de Conectores ainda simula o teste. Quem a ligar precisa ler a situação depois de um teste sem resposta, e não tratar como falha.

O módulo é `pacotes/processos/src/prazo.ts`. O teste, `servidor/test/prazo-no-meio.test.ts`, percorre as rotas e ferramentas com mais de uma transação e acaba o tempo depois de cada gravação.

As duas operações longas do Timesheet, medidas com 60 dias cheios de uma pessoa:

- **Reconstruir uma pessoa em 62 dias:** 1,7 s. A do escritório inteiro só marca os dias, e o relógio deriva.
- **Fechar o mês:** cerca de 0,1 s por dia pendente. O pedido aceitava até 200 dias, perto de 19 s. A BE-E7A baixou para 60 no #83.

### O que chega durante uma leitura inteira (achado no `s05`)

A leitura inteira trocava a tela pela foto de quando foi pedida. Um grupo criado nesse meio sumia por um instante, e a conversa aberta fechava. Agora fica na tela o que ainda está na fila e o que o servidor confirmou depois da foto. Avisos que chegam durante a releitura também não pedem outra.

No mesmo teste apareceu outro defeito. Quando a leitura cruzava com a desativação da conta, a pessoa saía sem ler o motivo, e as leituras seguintes eram recusadas até recarregar a página. Corrigido em `api.ts`. Os dois casos estão em `identidade-da-sessao.cjs`.

### A fila de escritas da tela

**A mesma chave nunca recebe recusa enquanto a primeira tentativa não terminou.** A pessoa recarregava, ou a rede caía, com a gravação ainda andando no servidor. A fila repetia com a mesma chave, esperava 3 segundos por ela e recebia 409: a pessoa lia "Não foi gravado", repetia à mão e ficavam duas. Agora a resposta é 409 `PEDIDO_EM_ANDAMENTO`. A fila guarda a escrita e repete, sem contar como falha, até receber a resposta da primeira.

**A recusa fica guardada junto da fila até ser mostrada.** Ela só existia na memória da página, e recarregar a calava.

- Só sai do navegador depois de mostrada: 2 segundos à vista, ou fechada pela pessoa. A que espera atrás de outra continua guardada. Se a página fecha antes, a próxima a mostra.
- Aparece mesmo com a escrita seguinte presa, e diz as duas coisas: o que não foi gravado e que o resto está guardado.
- Se o escritório não abre, ela espera a tela abrir.
- É de quem escreveu: outra pessoa no mesmo navegador não a lê.
- Sessão que o servidor não reconhece: o aviso diz qual escrita se perdeu.

**Recusa sem código não é da Heild.** Um 404 do endereço fora do ar virava "Não foi gravado", com o HTML na tela. Agora a escrita espera, como no 5xx. A exceção é 413, 414 e 431: um pedido grande demais nunca passaria.

Uma escrita que o servidor nunca conseguia gravar ficava na frente das outras para sempre.

- **A fila tenta de novo sozinha,** em 2, 5, 15, 30 e 60 segundos, sem esperar a pessoa gravar outra coisa.
- **Depois de cinco respostas 503 à mesma escrita,** se o servidor está respondendo ao resto, ela sai da fila. A pessoa lê o que não foi gravado, e as de trás andam. Com o servidor inteiro fora, nada é descartado.
- **Navegador cheio:** a escrita que não coube fica na memória da aba, vale no lugar da cópia velha, e a pessoa é avisada.
- **A recusa aparece mesmo sem ninguém esperando:** a que ficou de uma aba fechada, a da releitura e a da nova tentativa.
- **O que foi recusado sai da conversa aberta.** A mensagem recusada continuava lá, como se tivesse ido. A leitura não tinha apontado; o roteiro novo achou.
- **Quem perdeu o acesso** e recebe a recusa antes do aviso também perde o histórico da tela.
- **Token vencido de conta desativada:** a recusa vem do login, e a pessoa sai do mesmo jeito.
- **A leitura que cruza com a desativação** deixava na entrada o que era da pessoa: ver "Entre uma pessoa e outra".
- **O efeito do trabalho simulado do BPO** é aplicado só pela aba que pediu.

O teste é `app/scripts/fila-da-tela.cjs`. Cada caso foi rodado também contra a tela de antes, e falha nela.

**Os avisos da fila (PR seguinte ao #86, das leituras do `2540f2cd` e do `26fe8eae`).**

O que o aviso diz:

- **Qual escrita não entrou.** A primeira ficava presa, a pessoa fazia outra, que gravava, e lia só o motivo da recusa: podia repetir a errada. Agora lê "Era a tarefa X". Com vários motivos, cada um traz as suas escritas. As de nome igual são contadas ("a mensagem ok (2 vezes)"), e acima de três nomes vai o número das demais.
- **No lote, o item que ficou de fora,** e não a primeira linha, que entrou. Um bloco recusado inteiro diz quantos itens levava ("um lote de 50 itens").
- **O lote com muitos itens pulados também avisa** (impedimento da leitura do `37274018`). O servidor anulava o retorno acima de 2000 caracteres, e era por ele que a tela sabia o que tinha sido pulado: a partir de 12 itens a pessoa lia "50 confirmados", e eles voltavam a pendente, calados. Agora o que foi pulado sai sempre, à parte do corte: cada item com um código, e o texto de cada motivo uma vez (`recusados`, `motivos`). Acima de 100, a resposta diz quantos ficaram fora da lista, e a tela também. O retorno cortado vem marcado (`cortado: true`), nunca vazio.
- **"Enviando 50 itens para confirmar",** no lugar de "50 confirmados", quando há servidor: quem sabe quantos entraram é ele. No modo local continua "confirmados".
- **O item sem sugestão, ou que não está mais lá,** saía do lote sem uma palavra. Agora conta entre os pulados, com o motivo (`confirmar_lote`, combinado com a BE-E7A).
- **A resposta do Timesheet que esperou a rede** leva o período que a pessoa leu (#93). Se a sessão cresceu nesse meio-tempo, o servidor recusa, e ela lê "O período mudou: veja a pergunta de novo. Era o item …". O aviso terminava em "Era a sessão.", sem dizer qual.
- **"Pode ter sido gravado ou não".** A escrita já tinha ido, a resposta se perdeu, e a sessão ou a conta caiu antes da repetição: o aviso dizia que não gravou. Agora pede para conferir antes de refazer.

Quem lê, e quando:

- **O aviso de erro aparece inteiro.** Era cortado em duas linhas. O do que não foi gravado fica até a pessoa fechar, mesmo com outros chegando. A permissão negada e o "está guardado" continuam saindo sozinhos: não há nada a refazer.
- **O texto comprido rola dentro do aviso,** com o esmaecido, e o botão de fechar fica sempre à vista, também no app do cliente. Aparecem três avisos, ou um no celular. Havendo mais dos que ficam, "Mais N avisos" abre a lista.
- **Só há aviso com alguém na tela.** Quem ouve os avisos é o componente que os mostra, e ele só existe com uma pessoa dentro. A tela de entrada os gastava sem mostrar.
- **O aviso não passa para quem entra depois no mesmo navegador,** nem o que chegou durante a troca, nem o que ficou aberto na tela.

O que ainda não foi gravado:

- **Recarregar, ou fechar a aba e entrar de novo, com a escrita ainda no servidor não a tira da tela.** A fila guarda como ficaram as linhas (até 20 mil caracteres por escrita), a tela aberta as mostra de novo, e a pessoa lê que a gravação ainda está terminando ou que o servidor não respondeu. Vale por qualquer caminho que traga a fila da página anterior, por mais que a trava dela demore a soltar: a tela tenta em 0,5, 1, 2 e 4 segundos, e depois a cada 3, enquanto houver fila guardada. Onde o servidor já tem versão mais nova, vale a dele.
- **Restauração que não deu certo não apaga o que estava por mandar.** As filas só são esquecidas depois do 200.

O app do cliente:

- **Quem usa o app lê o que não entrou,** num aviso próprio, dentro da moldura e acima do menu. Fica até fechar. Os avisos da loja são do escritório e continuam fora dele. O erro das aprovações do BPO sai pelo mesmo lugar; antes, também se perdia.
- **O aviso é da pessoa, pelo nome da ficha.** Todas as escritas do app eram tidas como da mesma conta.
- **O que o cliente manda volta a fazer a tarefa andar.** Desde o #86 ele mandava o documento, preenchia o formulário ou dava ciência, o app dizia "recebido", e a tarefa seguia "aguardando o cliente". A recusa era calada, e nenhum teste via. O servidor aceita só a tarefa que espera por ele, e não a arquivada.
- **Quem começa um pedido é o escritório.** O servidor deixava qualquer contato da empresa começar o pedido de outro, e isso não é o desejado: a tela só começa o avulso autorizado, e só oferece o botão ao sócio. O banco ainda não diz quem é sócio nem quem abriu o pedido (o contato chega com o #67). Até lá a conta do cliente não começa nenhum. Autorizar o avulso passa a ser a ferramenta do #68, que confere o sócio.
- **Proposta, para a junção do #67:** quando o cliente escreve, o app tenta mudar o status da conversa (`conversa.atualizar`), que nunca foi dele. Hoje, com o acesso do escritório, a mensagem entra. **Com a conta do cliente, a mensagem em conversa que já existe é recusada inteira,** porque vai no mesmo pedido que a mudança da conversa: é a primeira das recusas esperadas do roteiro, e é o que ele mais precisa fazer. A ferramenta que resolve é `conversa.escrever_no_app` (#68). A recomendação é o servidor mudar o status como efeito da mensagem que chega, sem abrir a ferramenta. Aceito pela coordenação; fica com a BE-E6.

**O que o #86 fechou ao app do cliente, conferido um a um.** No modo api o app grava com o acesso do escritório: ainda não há login do cliente, e o roteiro não via o que o servidor recusaria a ele. O roteiro `app-conta-do-cliente.cjs` (novo, só no modo api) repete o `s10-app-cliente` e confere cada escrita do app com o token da empresa dele, por `validar_apenas`. Recusa fora da lista do que falta falha, e item da lista que passou a entrar também.

| O que foi fechado | O app chama? | O que a pessoa via, e o escritório | Agora |
|---|---|---|---|
| `tarefa.iniciar`, ao responder a pendência | Sim | "Recebido", e a tarefa parada em "aguardando o cliente" | Aberta de novo, só para o que espera por ela |
| `tarefa.iniciar`, ao autorizar o avulso | Sim, só o sócio | Só com login próprio: autorizado, e o pedido sem começar | Fechada até a ferramenta do serviço avulso (#68) |
| Escrever em conversa que já existe (a mensagem e a conversa no mesmo pedido) | Sim, é o principal | Só com login próprio: a mensagem é recusada inteira | Fechada até `conversa.escrever_no_app` (#68) |
| `tarefa.concluir`, só o que espera por ela | Sim ("já fiz" e a resposta ao simulado) | Nenhuma recusa na resposta ao simulado; o "já fiz" parte da tarefa que espera por ela, e não está no roteiro | Igual |
| Campos da tarefa que são do escritório | Sim, na agenda: remarcar muda o título e o prazo, e cancelar conclui a tarefa. O roteiro não passa por ali | Só com login próprio: os dois dão 403, e a tela diz que remarcou ou cancelou | Fica fechado. A agenda não tem ferramenta: com login próprio, a tela a esconde |
| Tarefa que ela não lê | Sim: a resposta ia em duas chamadas, e na segunda a tarefa já tinha andado | Só com login próprio: "não é da sua empresa" depois de responder | Corrigido: os campos vão antes da mudança de status |
| Mensagem ligada a conversa que não é dela | Sim: a conversa nova ia no mesmo pedido da primeira mensagem, e o servidor não a achava | Só com login próprio: a conversa nova não abria | Corrigido: vale a que nasce no mesmo pedido |
| Estado de tela que não é `s10:` | Sim: contestar a cobrança grava `fin.faturas.*`, do Financeiro | Só com login próprio: a régua não pausaria | Fica fechado; precisa de ferramenta do Financeiro (#64) |
| `pessoa.criar` | Não | Nada | Igual |

**Condição do piloto: o app do cliente no modo api ainda entra com o acesso do escritório.** Falta, para ele entrar com a própria conta:

- **O login do cliente** (#68), e o app passar a dizer a empresa em cada escrita.
- **As escritas que nunca foram abertas a ele,** nem antes do #86: a mensagem que atualiza a conversa (`conversa.atualizar`, #67), o registro de que viu ou baixou o documento e a linha do tempo (#68), a contestação da cobrança (#64).
- **O que a demonstração faz pelo escritório de dentro do app** (`mensagem_integrante`, `item_fila`): sai do app ou passa ao servidor.
- **A pessoa da conversa:** o cliente recebe a conversa sem a ficha do escritório, e o app abria em branco (achado da BE-E2). Corrigido na montagem da conversa. Falta a projeção dizer de quem é cada conversa: sem o nome, quem não é sócio não vê a própria.
- **O cabeçalho das conversas dos colegas.** Hoje, com login próprio, ele chega (setor, pessoa, status, canal, hora), e o texto não. As mensagens da própria pessoa também não chegam: a Conversa abriria vazia. O recorte por pessoa entra depois do #67 e do #68.
- **A leitura:** a conta do cliente não recebe o estado de tela dele (`s10:`: recibos, links, preferências), e a resposta da escrita não traz a linha que ele não lê. A tela volta por um instante ao valor anterior, até a leitura seguinte: a tarefa respondida e o link revogado reaparecem.
- **Todas as portas antigas:** com login próprio, o #68 recusa tudo o que vai por `/v1/operacoes`, mesmo o que hoje passa na conferência acima. A troca de cada escrita pela ferramenta do módulo dono é a entrega seguinte, "app do cliente com a conta do cliente".
- **O limite de 60 chamadas por minuto** da conta do cliente: o roteiro, mais rápido do que uma pessoa, passa dele. Conferir com o uso real.

Testes: `servidor/test/fila-avisos.test.ts` (novo, o lote), `cliente-e-sigilo.test.ts` (o que ele faz andar), `s10-app-cliente.cjs` (a tarefa que anda, nos dois modos; só no modo api, a recusa lida e a prova pelo escritório depois do documento, do formulário e da ciência), `app-conta-do-cliente.cjs` e `fila-da-tela.cjs`. Neste, `mostra` só aceita aviso que aparece inteiro, os casos 9 a 12 ficaram mais exigentes (o 9 também com a trava presa por 100 ms, 500 ms e 1,8 s) e entraram os casos 14 a 19. Depois da leitura do `37274018` entraram o 20 (trava presa por 5 e 9 segundos), o 21 (dois avisos no celular), o 22 (avisos compridos e muitos, em três tamanhos de tela) e o 23 (o lote contra o servidor de verdade). O lote também está em `timesheet-tela-envio.test.ts`, com 12, 25 e 50 pulados. Todos falham no código do `37274018`. Contra a tela do `26fe8eae`, falham o 9, o 14, o 15, o 17 e o 19; o 18 falha contra a do `2ec74f81`.

**Bancada:** `suite-tela.cjs` recria o banco da faixa (`heild_tela_N`, só esses) quando as migrações aplicadas nele não são o começo das que estão na pasta: era de outro branch.

**Fora de `nucleo/banco`:** `ambiente/loja.tsx` e `ambiente/interface.tsx` (o aviso que fica e quem o ouve), `cliente/ClienteApp.tsx`, `contexto.ts` e `bpo.tsx` (o aviso do app), `nucleo/permissoes/ferramentas.ts` e `servidor/src/executor/cliente.ts` (o que o cliente grava).

**Fica para depois:**

- Editar uma tarefa manda os campos e depois o status (`loja.tsx`, caso `tarefa`): se o status for recusado, os campos já ficaram. Visto na leitura do código, não provocado.
- `valeNoDia` (`telas/timesheet/dados.ts`) ignora o vínculo com setor que só começa no futuro: a tela o trata como valendo hoje.
- Com o banco só para leitura, a fila descarta as escritas uma a uma, com aviso, em vez de esperar.
- Resposta 4xx sem código que nunca passa segura a fila para sempre.
- Armazenamento quase cheio: a marca de "já mandada" pode não ser guardada, e uma escrita que gravou vira "não foi gravado".
- Restaurar com a rede caindo depois de o servidor já ter restaurado: a tela não sabe, e a fila antiga vai para o escritório novo.
- O item ainda não gravado não tem marca visual, e pode ser editado. Se o servidor já tem versão mais nova da linha, a mudança só reaparece depois de gravada.
- O nome de uma mensagem no aviso são os 40 primeiros caracteres dela. A recusa de um estado de tela (o que foi lido, por exemplo) sai sem nome.
- Recusa que nasce na própria tela do app do cliente continua calada. Todas as que o roteiro encontrou são passos derivados, não o que a pessoa fez (ver abaixo).
- A aba de outra pessoa adota a recusa alheia: não a mostra, e quem escreveu a lê ao entrar naquela aba.
- Decisão de cartão sem resposta diz que o cartão continua esperando, quando pode estar sendo decidido (`cartoes-servidor.ts`).

**Para a publicação:** o processo da API cai se o Postgres derruba a conexão com uma transação aberta (`postgres.js`). Quem publica precisa de um supervisor que suba o servidor de novo.

### Entre uma pessoa e outra

Prioridade zero, num PR só dela. Começou por uma falha rara do `identidade-da-sessao`, vista pela BE-E4A e pela coordenação. Eram três defeitos, todos já no `backend`:

1. **O que era da conta desativada voltava para a tela de entrada, e ficava.** O servidor ainda respondia a uma leitura inteira com os dados dela, a recusa vinha na consulta seguinte, e a leitura terminava mesmo assim. Como quem lia continuava "sistema", nada pedia outra.
2. **A memória da pessoa anterior só era trocada quando a leitura da seguinte chegava.** Até lá, e enquanto a rede não voltasse, as linhas das duas conviviam. Na entrada ficava tudo o que a última pessoa lia.
3. **Autoria trocada.** Uma ação que espera a fila (decidir um cartão, pedir ao Assistente) só escolhia a credencial na hora de sair. Se a pessoa trocava nesse meio, a ação de uma era gravada em nome da outra.

**A regra agora:** cada sessão da tela tem um número. Sair, entrar, perder a conta e abrir outro escritório avançam o número e esvaziam a memória na mesma hora. O que se lê, e a resposta do que se grava, leva o número com que foi pedido. Se ele mudou, não entra na memória e não conta como leitura feita. E toda ação sai com a credencial de quem a pediu.

| Por onde dado entra | O que acontece se a sessão mudou |
| --- | --- |
| Leitura inteira, com o histórico | Descartada; a sessão nova faz a dela |
| Delta | Descartado, e só se pede depois da primeira leitura inteira da sessão |
| Fluxo de eventos | Fechado na troca; o novo abre com a credencial nova |
| Resposta de escrita | A escrita vale no servidor, em nome de quem fez. As linhas só entram se a sessão da tela é da conta que a fez |
| Consulta e ferramenta | Quem chamou não recebe resposta nem erro: nenhum aviso ou escrita dela acontece na tela de outra pessoa |
| Fila guardada no navegador | Só volta para a tela o que é da própria pessoa |
| O que a tela guarda fora do banco (Assistente, correções de cartão, quem está digitando, empresa aberta no app, endereço, avisos) | Esquecido na troca |
| Confirmação aberta | Fecha com a página, e a ação dela não roda |

- **A tela espera.** Entre uma pessoa e outra aparece "Abrindo o escritório" até a leitura de quem entrou. Se o servidor não responde, ela diz isso, continua tentando e mostra "Sair". Cada leitura tem prazo de 30 segundos. Antes, a entrada sem rede mostrava a lista lida pela pessoa anterior.
- **Conta que o servidor não aceita** (sessão inválida, falta o segundo fator, sem vínculo): a pessoa volta à entrada e lê o motivo. Também ao recarregar, e com a tela já aberta.
- **Conta desativada com uma escrita presa:** a releitura espera a fila por até 5 segundos, e não até a resposta vir. Sem isso, a pessoa seguia na tela enquanto a escrita não voltasse.
- **Conta desativada só se conclui da leitura da própria pessoa.** A tela de entrada pode ter lido a conta antes de ela aceitar o convite. A primeira versão tomava essa leitura por conta desativada e punha para fora quem acabava de aceitar; o `s09` pegou.
- **O link com que a pessoa abriu o app** vale depois de entrar. A primeira versão desta correção o perdia, e o `s02-painel-a` pegou.
- **Na tela de entrada** a memória só tem as contas da demonstração e a marca do escritório.
- **De quem entra** fica só o que diz quem ela é: a conta, os vínculos, as exceções e a carteira dela.
- **Recarregar a página** faz uma leitura inteira, e não duas: a primeira já é a da pessoa guardada.
- **O app do cliente** lê com o acesso do escritório até ter login próprio. Por isso, abrir o app a partir do sistema não muda a sessão.

**O que a tela deixou para depois também morre com a sessão.** Um integrante que responde 900 ms depois, um diálogo que espera a pessoa, a resposta da área de transferência: tudo isso ainda tem na mão o perfil de quem saiu. Na demonstração, a Fernanda escrevia "preciso do balancete até sexta", trocava para a Ana, e a resposta do integrante ainda era gravada, com a credencial da Fernanda. A correção é pela classe:

- **Um embrulho só,** `app/src/nucleo/continuar.ts`: `adiar`, `repetir`, `esperar` e `daSessao` no lugar de `setTimeout`, `setInterval` e `new Promise`. Tudo que passa por ele é cancelado quando a memória esvazia. 66 arquivos trocados.
- **Uma regra no build,** `app/scripts/regra-continuacao.mjs`: relógio, promessa feita à mão, resposta do navegador, `fetch` e `import()` fora do embrulho param o build em `ambiente/`, `telas/`, `cliente/` e nos componentes. A exceção é escrita na linha, com o motivo ("não é da sessão: …"). Trilha que cria tela nova usa o embrulho.
- **A saída é uma só.** A regra acima não vê toda espera (`await` do texto de um arquivo, apelido de `setTimeout`, observador). Por isso o que garante não é ela, e sim a porta por onde tudo sai. Ver "A saída única", logo abaixo.

**A saída única** (releitura do `4d080acc`). Um pedido nasce numa sessão, espera alguma coisa e só depois escolhe a credencial. Se a pessoa saísse nessa espera, ele ainda ia como ela: "Vincular a extensão", preso atrás de outra escrita, saía depois do "Sair" e ligava a extensão a quem já tinha ido embora.

- **Todo pedido do app passa por `irAoServidor`,** em `app/src/nucleo/banco/api.ts`. Ela recebe a sessão em que a chamada nasceu, anotada antes de qualquer espera, e a confere antes de pegar a credencial e de novo antes de mandar. Se mudou, nada sai (`SessaoAcabou`), com ou sem a pessoa dita, pela fila ou não.
- **Antes de o escritório abrir,** ela confere também se a pessoa saiu por outra aba.
- **O build para se aparecer outra saída.** Em `app/src`, fora de `nucleo/banco/api.ts`, os nomes `fetch`, `XMLHttpRequest`, `sendBeacon`, `EventSource`, `WebSocket`, `Worker` e `SharedWorker` não aparecem, nem como identificador ou propriedade, nem como texto entre aspas (`saidasParaARede`, em `regra-continuacao.mjs`). Vale para `.ts`, `.tsx` e `.js`, e também para o núcleo. Em `api.ts`, só há uma chamada de `fetch`, a de `irAoServidor`.
- **O que essa regra não vê.** Das 20 formas de falar com a rede que a releitura experimentou, 11 passam: endereço em `new Image().src`; `src` de img, iframe e script; `action` de formulário; `location` e `window.open`; service worker; WebTransport e WebRTC; nome montado aos pedaços; `eval` e `new Function`. Nenhuma leva a credencial sozinha: o token fica numa variável de `api.ts`, e o servidor não usa cookie. Quem as barra é a revisão, não o build.

| Quem pede ao servidor | Função em `api.ts` | O que pode esperar antes de sair |
| --- | --- | --- |
| Entrar, entrada da demonstração, segundo fator, renovar a credencial | `token` | nada |
| Aceitar o convite na demonstração | `primeiroAcessoDemonstracao` | nada; a resposta que chega depois da troca é descartada |
| Leitura inteira e delta | `sincronizar`, `reler` | a fila e a credencial |
| Histórico, página a página | `aquecer`, `pagina` | a página anterior |
| Fluxo de eventos | `garantirFluxo` | a credencial |
| Consulta | `consultar` | a credencial |
| Ferramenta que lê ou escreve, vínculo da extensão | `chamarFerramenta` | a fila e a credencial |
| Escrita da fila | `esvaziarFila` | a da frente e a credencial |
| Pergunta se o servidor está de pé, depois de cinco 503 | `servidorResponde` | as cinco respostas |
| Restaurar a demonstração | `substituir` | o histórico |

O adaptador do Supabase (`supabase.ts`), que não é usado no modo `api`, fala com a rede pelo pacote dele e fica fora desta conta.

- **Só o "Sair" que desliga a extensão** pede algo em nome de quem está saindo. Ele nasce e sai antes de a sessão acabar, e é cortado junto com ela.
- **O vínculo não entrega o código** se a sessão mudou: quem pediu não recebe a resposta, e por isso a tela não o passa à extensão.

**A escrita na loja, do mesmo jeito.** Duas defesas, além do autor que cada escrita leva:

- **A loja pertence à sessão de quem a recebeu.** Depois da troca, chamar uma função dela não faz nada.
- **A espera da tela morre com a sessão** (decidido na releitura do `7c25155a`: fica). Na compilação, o Vite embrulha cada `await`, `then`, `catch` e `finally` das telas (263 em 93 arquivos, na última contagem), também depois de `?.`. Sem troca de sessão, a ordem e o `catch` não mudam. Se ela mudou enquanto esperava, o código depois da espera não roda, nem o `finally`: os 38 que existem são estado de componente, que remonta. Não muda como se escreve tela, e quem precisa seguir depois do "Sair" diz por quê na linha ("não é da sessão: …").
- **Cada uma tem teste que cai sem ela:** `loja-da-sessao.test.ts` desenha o provedor da loja, e `regra-continuacao.test.ts` usa a proteção registrada no `vite.config.ts`.

**O que a regra e o embrulho pegam, e o que não pegam.** A releitura experimentou 45 formas de adiar uma escrita.

| Forma de adiar | Quantas | Regra do build | Embrulho na compilação |
| --- | --- | --- | --- |
| `setTimeout`, `setInterval`, `new Promise`, `import()` soltos | 9 | Para o build | Sim, na espera |
| `await`, `then`, `catch` e `finally` de qualquer promessa da tela (arquivo, `crypto`, função própria, `document.fonts?.ready`) | 10 | Não vê | Morre com a sessão |
| Retorno do navegador: `requestAnimationFrame`, `addEventListener`, `onmessage`, observadores; apelido de `setTimeout` | 26 | Não vê | Não pega |

**O limite, declarado.** Nas 26 últimas, nada sai com a credencial de quem saiu (saída única), e a loja não escreve. **A escrita feita direto no repositório, sim, pode sair em nome da pessoa errada:** uma função da sessão da Fernanda que acorda sem `await`, depois da troca, e chama `repos.tarefas.atualizar` grava o texto dela como a Ana, com a credencial da Ana. A autora é lida na hora da escrita, e não na hora em que a função nasceu. Não há caminho para isso na tela hoje: a releitura examinou os 54 retornos do navegador que existem nas telas, e só um chama o servidor, para ler. Trilha que cria tela nova e grava num retorno do navegador passa pela loja, ou guarda `sessaoDaTela()` ao nascer e a confere antes de gravar.

**O plano que fecha as 26 formas e a escrita direta** é recarregar a página ao encerrar a sessão, quando houver rede. Vem no PR seguinte. Com o armazenamento cheio, a fila só existe na memória e se perderia: nesse caso, grava antes ou não recarrega. Sem rede, continua como está: a tela de entrada precisa aparecer.

**A aba que ainda não tem tela.** Quem saía por outra aba deixava logada a que estava em erro ou ainda abrindo: ela não ouvia o aviso. João saía numa aba, a Ana tocava em "Tentar de novo" na outra, e o escritório abria como João. Agora a aba confere ao montar, ao começar cada leitura e antes de cada pedido enquanto o escritório não abriu. Vale também para "Tentar de novo".

**O pedido ao Assistente que ficou sem resposta.** Quem voltava lia "a página foi recarregada, pode perguntar de novo?", com o pedido já feito no servidor. Agora a conversa diz "Este pedido pode ter sido feito. Veja a resposta antes de pedir de novo.", procura o pedido no servidor e mostra a resposta. Se em 30 segundos ele não aparece, diz que não chegou e que pode pedir de novo. A busca é pela linha do tempo da própria pessoa: o evento `assistente.pedir` tem o id do pedido e o resumo (hash) do texto. O registro não diz de qual conversa o pedido veio. Se a mesma pessoa pediu o mesmo texto em outra conversa, há menos de 5 minutos, a tela confere as duas: se os dois chegaram, cada um é o da sua vez; se falta um, ela diz que não sabe qual, e não mostra a resposta da outra. O pedido passou a levar a chave também na entrada, que é de onde `assistente.pedir` a lê: o mesmo pedido repetido pela rede abria dois.

**Sair envia o que falta e depois encerra.** Vale para "Sair", trocar de conta e trocar de escritório, no modo `api`. A página fecha, a tela mostra "Enviando o que falta (N)" e espera até 5 segundos, ou até a pessoa tocar em "Sair agora". Enviado ou não, a sessão acaba: o token é esquecido, os pedidos sem resposta são cortados, e nada mais sai com a credencial dela. O que não foi espera ela voltar. Com a conta desativada não há espera, porque a credencial já não vale.

- **A saída vale desde o toque.** Ela é gravada antes de a fila escoar. Recarregar durante "Enviando o que falta" abria o sistema de novo, logado; agora a saída se completa ao abrir, antes de qualquer pedido.
- **Vale para todas as abas** dessa conta neste navegador. Cada uma manda o que falta dela e encerra. A que estava fechada ou suspensa encerra ao voltar. Trocar de conta e perder a conta, igual. A aba de outra pessoa continua.
- **Sem rede, a entrada aparece.** Sair é local. As contas da demonstração esperam o servidor, a tela diz isso, e elas aparecem quando ele volta, sem recarregar.
- **A tela de erro ao recarregar** ("Não foi possível abrir os dados do escritório") ganhou "Sair".
- **Voltar com uma escrita que não responde** não prende mais a abertura por um minuto: o prazo é o mesmo, 5 segundos.
- **"O servidor não respondeu"** só aparece quando ele não respondeu. Se respondeu sem o escritório, a tela diz isso.

**A escrita que ainda não saiu.** Cada uma leva, desde que foi feita, a conta, o escritório, a sessão e a hora. Só sai com a credencial dessa conta, e não sai com outra conta na tela. "Sistema", integrante sem dono e o app do cliente sem empresa dita vão com a conta que estava na tela quando agiram; antes, com a que estivesse quando a escrita saía. No app do cliente, uma escrita da Fernanda podia ser gravada como da Ana.

| Caso | O que acontece |
| --- | --- |
| Saiu, e ninguém entrou | Espera por ela. A tela de entrada diz quantas coisas ficaram por enviar |
| A mesma pessoa volta, nesta ou em outra aba | Vai com a conta dela, e ela lê o que não entrou. A que ficou sem resposta vai com a mesma chave, e não grava duas vezes |
| Outra conta entra | Não sai, não aparece, e a outra não a lê pela tela |
| Conta desativada | Fica guardada, com o prazo abaixo, e vai se a conta for reativada. Se o servidor chegou a recusá-la, vira aviso para a dona. O app pode saber da desativação pela resposta da escrita ou pela da leitura; o `troca-de-sessao` confere as duas ordens |
| Outro escritório aberto | Espera, e só vai para o escritório em que foi feita |

- **Prazo do efeito de uma decisão: 24 horas** depois dela. Passado isso ele não vai, e quem decidiu lê o que faltou, pelo nome (ver "O efeito guardado", abaixo).
- **Prazo do resto:** 7 dias depois de feita, o que está numa fila sem aba aberta é apagado. Fica um aviso sem o conteúdo, só para a dona. O prazo é conferido quando o app abre: num navegador que ninguém abre, nada se apaga.
- **"Apagar agora"**, na tela de entrada, apaga o que ficou guardado, com confirmação. A tela diz quantas coisas são e de quantas pessoas, e que não tem volta; não diz de quem nem o quê. Cada dona lê, quando voltar, que algo foi apagado nesta máquina, em que dia e hora. Se era efeito de um cartão aprovado, ela lê qual.
- **Por enviar ou já enviado.** A entrada separa o que nunca saiu do que foi mandado e ficou sem resposta: "pode já ter sido gravada; ao entrar, a Heild confere".
- **Recusa do que foi feito no app do cliente:** quem estava com ele aberto a lê no sistema. Antes ninguém lia.
- **Escrita trazida de outra aba** aparece na tela antes de ir. Um envio comum podia recolhê-la e mandá-la sem mostrar. O caso 24 do `fila-da-tela` monta essa ordem.
- **Decisão de cartão não vai depois, por nenhum caminho.** Vale para o cartão do servidor, para o que só a tela tem e para o lote de pagamento. Dias depois, o cartão pode ser outro. Se a sessão acaba, a rede cai, a página fecha ou a decisão espera em outra aba, ela sai da fila e vira aviso: "a sua decisão sobre o cartão … não foi enviada. Veja o cartão e decida de novo." Se já tinha sido mandada e a resposta não veio, o aviso diz isso, e a dúvida se resolve sozinha (ver "A decisão sem resposta", abaixo). A decisão feita no app do cliente aberto pelo sistema segue a mesma regra. Antes, a decisão feita na tela ficava guardada e ia dias depois. Sem rede, o cartão continua aparecendo como decidido até a conexão voltar; aí ele pede a decisão de novo, sem recarregar.
- **O efeito segue a sua decisão.** O que a tela faz por causa dela só vale se ela valer: a escrita do mesmo toque, a que ela adiou ("Cliente aceitou no app", a assinatura do aditivo), a que espera um serviço (a parcela da cobrança, a transmissão, o envio ao core) e a do trabalho simulado que ela pôs para andar. Em "Aprovar os N", cada efeito segue o seu cartão; antes, todos seguiam o primeiro. O efeito de uma decisão já confirmada pode ir depois, sob a mesma conta, por até 24 horas, e só se a linha ainda está como a decisão a viu. `efeitoDaDecisao` confere a sessão por conta própria: não depende de quem chamou ter usado a espera da sessão.
- **A correção de um cartão também não vai depois.** Sem rede, a pessoa lê "a sua correção não foi enviada", e o cartão volta na hora ao que valia: decidir em seguida não aprova um valor que o servidor não tem. Se a correção é recusada, a decisão do mesmo cartão que vinha atrás também não vai. Quem escreve efeito novo que espera um serviço usa `efeitoDaDecisao`, em `nucleo/continuar.ts`.
- **Pedido e resposta ao Assistente** que esperavam a fila quando a sessão acabou também não vão depois. A pessoa lê quais não foram (o começo do pedido) e refaz. Se já tinham ido, ela lê que podem ter sido gravados.
- **Navegador sem `navigator.locks`:** uma aba pode adotar a fila de outra que ainda está aberta. As duas mandam a mesma chave, e o servidor grava uma vez só.
- **Extensão do navegador e agente local** não passam por esta fila. Cada um tem fila e credencial próprias, do dispositivo, que não mudam com a conta aberta no app: a extensão fica com quem a vinculou, e o agente assina cada pedido como o dispositivo do escritório.
- **Desligar a extensão ao sair** agora cabe nos mesmos 5 segundos. Se não deu, o app só tenta de novo quando a pessoa entrar outra vez, porque sem ela não há credencial. Antes, tentava a cada 30 segundos mesmo com outra conta aberta. **Consequência:** quem sai sem rede deixa a extensão ligada até voltar. A tela de entrada avisa.
- **Portas provadas, esperando juntas:** fila tipada, operação, "sistema", integrante sem dono, decisão, pedido e lacuna. O app não envia arquivo à parte (manda o nome, na linha ou no pedido) e não usa `validar_apenas`.
- **Banco de demonstração da nuvem:** pode ter autor trocado em decisão de cartão, pedido ao Assistente, lacuna escrita do "sistema" e escrita do app do cliente, se alguém trocou de conta com a fila andando. Não foi consultado. A linha gravada não diz quem estava antes, e por isso não dá para separar as erradas. Lá só há dados de exemplo.

**A decisão sem resposta, e o efeito que ainda não foi**

Um cartão decidido passa por até três estados que a tela não pode chamar de "Aprovado". Cada um tem frase própria no cartão e some sozinho:

| Estado | O cartão diz | Acaba quando |
| --- | --- | --- |
| A resposta da decisão se perdeu | "O servidor ainda não respondeu à sua decisão. Assim que ele responder, este cartão mostra o que valeu." | O servidor diz se ela gravou |
| A decisão ainda está indo | "Enviando a sua decisão…" | Ela é respondida |
| A decisão valeu, e um efeito dela está na fila ou espera um serviço | "A sua decisão está confirmada. Falta enviar o resto do que ela faz, e isso continua sozinho." | O último efeito dela chega |

Quando a resposta se perde, a decisão não vai de novo, e os efeitos dela ficam guardados, com a conta que decidiu. Na leitura seguinte com rede, a tela pergunta ao servidor pela **chave de idempotência do pedido** (`POST /v1/pedidos/encerrar`), nunca pelo conteúdo do cartão:

- **Aquele pedido gravou:** os efeitos vão, uma vez.
- **A chave é de quem a criou.** Só a mesma conta, no mesmo escritório, pergunta por ela e a encerra. Para outra conta a resposta é a de uma chave desconhecida, "não gravou", sem dizer que ela existe, e o pedido da dona segue valendo.
- **Não gravou:** os efeitos são descartados, e a pessoa lê por quê. Se outra pessoa decidiu antes: "João Pereira já tinha aprovado o cartão … A sua decisão não valeu, e nada do que ela faria foi feito." Se o cartão segue pendente, ele volta a pedir a decisão.
- **Ainda está gravando:** a tela espera, e pergunta de novo.

A pergunta também encerra a chave. Se o pedido ainda estava no caminho e chega depois dela, o servidor o recusa (`CHAVE_REUSADA`): a resposta "não gravou" não muda depois de dada. Quem aprova o mesmo cartão em outra aba usa outra chave, e o efeito da primeira não vai por causa da segunda. O aviso "pode ter sido gravado ou não" sai da tela quando chega o que diz o que valeu.

**A rota `POST /v1/pedidos/encerrar`**

| Situação | Resposta |
| --- | --- |
| O pedido gravou | `gravado: true` |
| Não gravou, ou a chave é desconhecida | `gravado: false`, e a chave fica encerrada para esta conta por 7 dias |
| A chave é de outra conta ou de outro escritório | A mesma de uma chave desconhecida |
| O pedido original ainda está gravando depois da espera | 409 `PEDIDO_EM_ANDAMENTO`: "ainda não sei". Nada é encerrado, e a tela pergunta de novo |

- **Só um dos dois ganha.** O pedido e o encerramento pegam a mesma trava do banco (escritório, conta e chave), dentro da transação de cada um. Se o pedido chega antes, a resposta é "gravou". Se o encerramento chega antes, o pedido é recusado. O teste corre os dois lados em 24 casos: nunca as duas coisas, nunca nenhuma.
- **Vale igual para a conta do cliente e para o integrante,** com a autenticação e o limite de chamadas das outras rotas.
- **Trilha:** cada encerramento grava o evento `pedidos.encerrar`, com quem e qual chave.

**Por que há uma migração** (`20261225090000_sync_encerrar_pedido.sql`). A tabela `idempotencia` basta para guardar o encerramento: a migração não cria tabela nem coluna. O que faltava era a validade. As políticas da tabela só deixam a API ler, inserir e atualizar; sem licença para apagar, cada chave que o servidor nunca viu deixaria uma linha para sempre. A migração cria uma política só, `idempotencia_encerrados_excluir`: a API apaga linha do próprio escritório, de `ferramenta = 'pedidos.encerrar'`, com mais de 7 dias. A linha de um pedido que gravou continua sem quem a apague. Sem a migração aplicada, a rota responde certo e as linhas vencidas só se acumulam.

**O efeito guardado não passa por cima do que mudou.** Uma conta a pagar já paga por outra pessoa voltava para "agendada" quando o efeito de uma decisão anterior chegava. Agora:

- **O efeito leva a versão de cada linha que a decisão viu** (`vistas`, no pedido). Se a linha mudou, o servidor recusa com 409 `VERSAO_DESATUALIZADA`, dentro da mesma transação, e nada daquele efeito é gravado. A pessoa lê quem mudou e o quê: "João Pereira já tinha mudado a conta a pagar Energia (“João Pereira pagou Energia”), e o que a sua decisão … faria ali não foi feito. A decisão valeu: confira …". O nome só aparece se a conta dela pode ler aquele evento.
- **Quem grava e quem lê `vistas`.** Só a fila da tela grava (`nucleo/banco/api.ts`), e só no efeito de uma decisão. Só o servidor lê (`executor/vistas.ts`). O campo é opcional nos dois lugares em que cabe: no corpo de `/v1/operacoes` e em `heild_tela`, o envelope das ferramentas. As ferramentas não o recebem na entrada. **Ausente, nada é conferido:** é como todas as outras trilhas, a extensão, o agente e o MCP chamam hoje, e os testes deles passam sem mudança.
- **Dois efeitos da mesma decisão na mesma linha** passam: o segundo parte de onde o primeiro a deixou.
- **Depois de 24 horas ele não vai.** O aviso diz de que cartão era e o que faltou.
- **Efeito que cria linha** (cobrança, excedente, ajuste de conciliação, tarefa) não tem versão a conferir. A chave de idempotência impede o mesmo efeito duas vezes. **Não impede a duplicata por outro caminho:** se outra pessoa criar à mão a mesma cobrança antes de o efeito chegar, ficam as duas.
- **Ferramentas que gravam fora do executor** (as dos módulos, por `porta`): a conferência é feita logo antes, e não na mesma transação. Entre as duas cabe outra gravação.
- **Edição comum, sem cartão,** continua sem conferência: vale a última. **Para depois:** duas abas da mesma conta na mesma linha. A tentativa nova de uma aba pode sobrescrever o que a outra gravou.

**Cada efeito é de um cartão.** O cartão que a própria tela recusa (outra pessoa já o decidiu, ou ele espera o servidor) não tem efeito nenhum, e os vizinhos do lote ficam com os seus. O clique que decide dois cartões (`dk0` e `dk1`) são duas decisões, cada uma com os seus.

**A correção sem resposta segura o cartão.** A tela mostrava 100 e o servidor podia já ter 80: decidir ali aprovava 80 vendo 100. Agora ela pergunta pela chave, como a decisão. Até a resposta, e até reler o cartão, ele diz "O servidor ainda não respondeu à sua correção" e não aceita decisão nem outra correção, em nenhum lugar da tela (chat, central, sino e lote).

**O trabalho simulado é de quem o começou.** A lista fica na aba, e quem entrasse depois nela terminava o trabalho da anterior, com a própria credencial. Agora:

- Outra conta na mesma aba o vê andando, como um colega, e não o termina nem grava nada dele.
- Quando a dona volta, ele segue de onde estava. Se dependia de uma decisão ou já estava entregando o resultado, aparece "Interrompido", e ela lê "Parou no meio: …", uma vez.
- Se a decisão que o pôs para andar não valeu, ele não termina.
- O "pensando" que ele deixou na conversa sai sozinho em até 75 segundos.

Os efeitos são de dois tipos:

1. **O que a tela já escreveu.** Está na fila, com a chave dele. Sobrevive a fechar a página e vai quando a pessoa volta.
2. **O que só nasce quando um serviço responde.** São cinco, todos de serviço simulado: a parcela da cobrança, a assinatura do aditivo, "Cliente aceitou no app", `fiscal.transmitir` e `contabil.core.enviar`. Entre a decisão e a resposta não há escrita para guardar. Fica guardada a marca do que falta, com a conta que decidiu.

Para o segundo tipo:

- **Fechou a página antes:** na volta, a pessoa lê o que faltou, com nome ("A parcela da cobrança FAT-… não foi criada"), e o aviso abre o lugar de refazer. Vários do mesmo lugar, como um lote de cobranças, vêm num aviso só.
- **Tocou em "Sair" antes:** a tela diz "Falta concluir … Se sair agora, isso não será feito, e você terá de refazer". Ela espera por até um minuto, e a saída termina sozinha quando o efeito vai. "Sair agora" sai na hora, e vale o parágrafo anterior.

**Por que o aviso basta por enquanto (exceção).** O efeito do segundo tipo depende da página aberta. Isso só é aceitável porque os cinco são da demonstração. Na produção, decisão e efeito são gravados pelo servidor, na mesma transação: o motor do #95 e a cobrança pelo cofre.

**Condições do piloto**

- **Nenhum efeito de decisão pode depender da página aberta quando o serviço for de verdade.** Antes de ligar um serviço de verdade no lugar de um dos cinco acima, o efeito dele passa para o servidor. Os cinco se acham no código por `faltaDaDecisao(`.
- **Limpeza de `idempotencia`.** Só se apagam os encerramentos com mais de 7 dias (`20261225090000`). As linhas dos pedidos que gravaram, nada apaga. Se um dia apagar, tem de guardar pelo menos 7 dias, o prazo da fila: sem a linha, a tela concluiria que uma decisão gravada não gravou.
- **O aviso guardado leva o título do cartão, em claro.** A decisão que não foi confirmada fica no `localStorage` como "o cartão …", com o título inteiro, que pode ter valor, cliente, competência e contato. Sai quando a pessoa lê, em 7 dias ou por "Apagar agora". Vale a recomendação da escrita pendente, logo abaixo.
- **Escrita antiga do app do cliente.** A que ficou guardada antes desta versão, sem dizer com que conta foi feita, nunca sai nem é mostrada, e some em 7 dias. Não há usuário com fila antiga: a versão anterior só rodou na demonstração.
- **Sair sem rede não desliga a extensão;** não usar em computador compartilhado. A extensão pode seguir registrando em nome de quem saiu. Fecha em dois passos, num PR logo depois deste, os dois da BE-SYNC (a trilha da EXT está encerrada):
  1. **Parada local, sem rede.** Ao sair, trocar de conta ou perder a conta, o app avisa a extensão no próprio navegador, pelo canal que o vínculo já usa. Ela para de registrar na hora e guarda o que tinha até a dona voltar e confirmar.
  2. **Desligar no servidor.** O vínculo entrega um código que só serve para desligar aquele dispositivo. Ele pode ficar guardado depois do "Sair", porque não lê nem grava nada.
- **Encerrar a sessão no servidor.** O "Sair" esquece o token no navegador. Na demonstração não há rota que o anule no servidor, e ele vale até 12 horas para quem o tiver copiado antes. Com o login de verdade, o "Sair" tem de encerrar a sessão no Supabase Auth.
- **A escrita guardada não tem proteção contra adulteração.** Quem abre as ferramentas de desenvolvedor do navegador consegue mudar a dona de uma escrita guardada, e ela sairia com a credencial de quem entrar depois. O servidor só vê a credencial. Um selo por conta fecha isso, e é barato: o servidor entrega no login uma chave da conta, que fica só na memória da página; cada escrita guardada leva a assinatura feita com ela (HMAC, pela Web Crypto), e a fila não manda o que não confere. O selo cobre o item inteiro: dona, escritório, hora e comando. Fica para depois, e só com o login de verdade: na demonstração qualquer um obtém o token de qualquer conta, e a chave iria junto. Não protege de quem já controla a página com a pessoa dentro. Pendência do dono, junto de encerrar a sessão no servidor ao sair.
- **Armazenamento do navegador cheio.** Só nesse caso, a escrita pendente fica na memória da página até ela fechar, mesmo com outra conta na tela. Não aparece nem sai. A pessoa já leu que o armazenamento encheu.
- **Escrita pendente em claro.** A escrita pendente fica no armazenamento do navegador, legível por quem tem acesso à máquina. Recomendação: em computador compartilhado, sair antes de deixar a máquina e, se a tela de entrada disser que há algo por enviar, voltar a entrar ou apagar.

**O que sobra no navegador depois de sair**

| Chave | Por quê |
| --- | --- |
| `heild:sessao-escritorio` (da aba) | De que escritório era a última sessão |
| `heild:saiu` | Por conta, o id e a hora da última saída neste navegador, para as outras abas encerrarem. Sem nome |
| `heild:sessao-desde`, `heild:saindo` (da aba) | Quando a pessoa entrou, e a saída que ainda não terminou. As duas somem ao sair |
| `heild:fila-api:*` | Só se há escrita por enviar ou aviso não lido |
| `heild:revogar-extensao` | Id de quem saiu sem conseguir desligar a extensão, até a pessoa voltar |
| `heild:escritorio-ativo`, `ui-lab:tema:*`, `ui-lab:lateral-aberta`, `ui-lab:widgets:*`, `ui-lab:demonstracao-escondida` | Escritório de exemplo escolhido, tema e arrumação da tela |
| `heild:s01:modo:<conta>`, `heild:s01:recentes:<conta>` | Preferência de cada conta. A segunda tem os ids dos últimos clientes abertos, sem nome |
| `ui-lab:s10:sessao`, `ui-lab:s10:empresa:<nome>` | Quem abriu o app do cliente e em que empresa, até ele ter login próprio. O nome da pessoa do cliente fica na chave |
| `heild:trabalhos-daqui`, `s09:contexto` (da aba) | Ids dos pedidos feitos nesta aba, e o lugar de trabalho escolhido |

IndexedDB e cache do navegador ficam vazios, e não há service worker.

**A conta seguinte viu algo da anterior?** Resposta: não vi acontecer na tela, mas os dados estavam na memória dela (a do navegador). Percorri sete telas no código anterior, na troca direta: início, painel, clientes, CRM, tempo, financeiro e arquivos. Procurei 87 textos que só a Administradora lê, e nenhum apareceu para um Membro. Não percorri BPO, configurações nem o app do cliente. Agora a memória é esvaziada, e a resposta não depende mais da tela.

O teste de tela é `app/scripts/troca-de-sessao.cjs`. Ele prende as respostas e as solta com a outra pessoa já na tela, em todas as partes; nenhuma volta por tempo fixo. Cobre também o que a tela deixou para depois, a volta ao Assistente, recarregar saindo, "Sair agora", as abas (inclusive a que está em erro e a que está abrindo), sair sem rede, a tela de erro, o vínculo da extensão preso na fila, a decisão de cartão sem rede, a correção sem rede, o lote de três com um recusado em cada posição, a decisão cuja resposta se perde, o "Sair" com um efeito por concluir, o efeito que chega depois de outra pessoa mudar a linha, o cartão do chat que corrige e decide sem rede e sem resposta, e o trabalho simulado com outra conta na mesma aba. E confere:

- cada mudança da memória do app: nenhuma linha que a pessoa da vez não leia, inclusive as que chegam depois da troca;
- a memória inteira da página, depois da coleta de lixo: nem o texto privado que a anterior leu, nem o que escreveu, nem o token dela;
- os pedidos: nenhum com a credencial de quem não está na tela, e o fluxo de eventos dela fechado;
- o endereço, o armazenamento, o IndexedDB, o cache e a confirmação aberta.

No código anterior a esta correção (`29cab568`), falham sete checagens dos caminhos de troca, as duas da rede que volta e as duas do app do cliente. Na primeira versão da correção (`ca990627`), a escrita pendente da Fernanda saía com a Ana na tela, e a mensagem privada entrava na memória dela. O roteiro pega esse caso também. O `identidade-da-sessao` monta as duas ordens em que a leitura cruza com a desativação.

No navegador, o pedido cancelado não entrega resposta: o roteiro prova o cancelamento, e não as guardas de número de sessão. Quem as prova é `servidor/test/sessao-tela.test.ts`, com um `fetch` que ignora o cancelamento e entrega a resposta de quem saiu em cada porta: leitura inteira, delta, consulta, ferramenta que lê, que escreve e que é recusada, fila aceita e recusada, credencial que chega tarde, conta e sessão recusadas, e fluxo de eventos. Prova ainda, para cada saída da tabela acima, que nada vai quando a sessão muda na espera; a saída por outra aba, com esta em erro, abrindo ou fechada; e a decisão de cartão com os repositórios de verdade. Tirei as guardas de cada porta, e o caso dela falha. O teste achou uma porta sem guarda própria: o fluxo de eventos ligaria com a credencial de quem saiu se ela chegasse tarde. Fechada.

**A tela de entrada só lê o escritório na demonstração,** com a conta de administrador dele, para mostrar as contas de exemplo. Esse acesso só existe com `HEILD_DEMONSTRACAO=1`. Sem ela, o servidor recusa essa entrada (`DEMONSTRACAO_DESLIGADA`) e qualquer leitura sem credencial, e nada do escritório chega antes do login. O app ainda não tem o login de verdade; quando tiver, a entrada não pode pedir leitura antes dele.

### A mudança que confirma fora de ordem

As versões saem de uma sequência, mas as transações confirmam em qualquer ordem: a de versão menor podia aparecer depois que a tela já tinha passado dela, e se perdia. Agora a leitura devolve `foto`, o que ela enxergava, e o pedido seguinte a manda de volta. O servidor traz também o que aquela leitura ainda não via. Fora isso, o aviso do SSE cobre transações de até 20 segundos.

### A demonstração restaurada não muda mais sozinha

Cada evento da semente marcava o dia da pessoa para o relógio do Timesheet derivar de novo. Um minuto depois de restaurar nasciam 184 confirmações por cima das 44 da semente. A semente agora termina sem marcas. Teste: `servidor/test/semear.test.ts`.

### Marca de demonstração na nuvem

`aplicar-projeto --aplicar` sem `--demonstracao` agora desfaz a marca. **O HEILD-BACKEND precisa da opção em toda aplicação,** senão deixa de restaurar e de semear.

### Migrações desta leva

`20261223140000`, `20261223140001` e `20261223140002`, depois das do Timesheet (#83). Nenhuma foi aplicada na nuvem, e nenhuma vai ao HEILD-PROD (tabela da seção 6).

**A `20261223140002` recusa o banco que já tem o mesmo CNPJ ou CPF em dois clientes do mesmo escritório,** contando os arquivados. A conferência é a primeira coisa do arquivo: ela para antes de mudar qualquer coisa e diz os ids. Para conferir antes, só leitura:

```sql
select escritorio_id, string_agg(id, ', ' order by id) as clientes
from public.cliente
where upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) ~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$'
group by escritorio_id, upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g'))
having count(*) > 1;
```

A coordenação conferiu o HEILD-BACKEND em 23/12: nenhum repetido.

## 8. Desvios e propostas (para a coordenação)

1. **`usar_modelo: false` na prévia.** A prévia das suposições roda a cada pausa de digitação e a API sobe com o fornecedor de demonstração, que não tem resposta para ela: a tela pede só as regras. O pedido em si não manda o campo. Proposta: a API decide pelo ambiente e a tela deixa de mandar.
2. **Cartão corrigível.** `cartao.atualizar` passou a aceitar `argumentos`, `comentario` e `extras` (a fase 6 do `wireframe` corrige no próprio cartão). A regra do repositório segura o resto: cartão do executor, do motor, de memória ou já decidido não muda por ali.
3. **Fusão de clientes (já era assim na B5).** `cliente.fundir` marca o duplicado, mas o servidor recusa religar as tarefas, porque `cliente_id` não muda por ferramenta. No modo `api` elas ficam no cadastro fundido. Proposta: a ferramenta religar tarefas, conversas e documentos na mesma transação (mora em `pacotes/dominio`; não mexi).
4. **Cartão do Financeiro preparado de novo.** No servidor, cartão decidido não volta a pendente: no modo `api`, preparar de novo cria outro cartão e a decisão antiga fica.
5. **Frase do cartão do executor.** `resumo_humano` chega técnico ("Atendimento (integrante) quer usar conversa.responder: mensagens.criar"). A tela mostra como veio. Proposta: o executor escrever a frase pela ferramenta.
6. **Tipo do documento anexado.** O servidor só roteia documento de tipo conhecido. No modo `api` a tela classifica pelo nome do arquivo, até a leitura de verdade (BE-E2).

7. **Restauração (leva 3).** O pedido era pegar as travas na ordem de quem escreve. Ficou sem espera segurando trava: a ordem deixa de importar, e tabela nova não precisa entrar numa lista.
8. **Simulação na demonstração com a porta aberta** continua gravando. Sem ela, 14 checagens dos roteiros do BPO e do app do cliente se perdem. Nada sai sem ação da pessoa.
9. **Recusar sem alçada** só quando ninguém da lista a tem. A regra larga deixaria um Gestor rebaixado derrubar o cartão que o Administrador ainda pode aprovar.
10. **Espera longa só com prazo informado.** Um padrão de horas escolhido por mim mudaria procedimentos que já existem.
11. **Prazo do pedido.** A operação que passa do limite é desfeita, em vez de seguir em segundo plano. Quem precisar de mais tempo marca o trabalho e deixa ao relógio, como a reconstrução do escritório inteiro.

### Resultado dos testes

Contra o Postgres local, numa rodada só, sem falha, no `94f14d72`, que já traz o `backend` em `2d5b3864` (#93). O que veio depois só muda este documento.

| Conjunto | Resultado |
| --- | --- |
| Tela, modo `api` | 23 de 23 scripts, 1367 checagens |
| Tela, modo local | 17 de 17 scripts, 817 checagens |
| `qa-edicao.cjs` | 198 casos, 0 falhas |
| Servidor | 879 passaram, 2 pulados (precisam da nuvem) |
| B2 / B3 | 60 / 215 |
| CRM (`test:e6`) | 628 |
| MCP aberto (`test:mcp`) | 170 |
| Cofre, conectores e notas (`test:e4a`) | 112, 90 e 158 |
| Agente local (`test:e4b`) | 23 passaram, 1 pulado |
| Fontes públicas (`test:abertos`) | 80 |

Por script, modo `api`: fumaça 26, s01 38, s02 30, s03 53, s04 43, s05 42, s06 80, s06b 24, s07 72, s08 51, s08a 76, s08b 63, s08c 37, s08d 69, s09 48, s09b 24, s10 52, `api-tela-ligada` 94, `fila-da-tela` 160, `troca-de-sessao` 200, `app-conta-do-cliente` 58, `identidade-da-sessao` 22 e `api-simulacao` 5. Typecheck, lint, `contratos:conferir`, `conferir:escrita` e as três regras de tela limpos.

**Repetições no modo `api`:** fumaça 10 em 10. As de `troca-de-sessao`, `fila-da-tela` e `identidade-da-sessao`, 20 vezes cada, estão no PR.

### Fora de `app/`

- **Na decisão sem resposta** (combinado com a coordenação; nesta parte, nada em `pacotes/` nem migração):
  - `servidor/src/executor/chaves.ts` (novo): ocupar a chave de um pedido, e dizer se ele gravou, encerrando a que não gravou. A chave de outra pessoa responde `NAO_ENCONTRADO`.
  - `servidor/src/app.ts` e `contratos.ts`: a rota `POST /v1/pedidos/encerrar`. `contratos/openapi.json` regenerado pelo script.
  - `servidor/src/executor/executor.ts`: usa `ocuparChave`, sem mudar o que faz.
  - `servidor/src/executor/aprovacao.ts`: a decisão do cartão do executor passa a gravar a chave na mesma transação. Antes, ela não ficava registrada. Os cartões do motor, da memória e do CRM ainda não a gravam: a tela não os decide pela fila, e por isso não pergunta por eles.
  - Testes: `idempotencia.test.ts` (5) e `aprovacao-executor.test.ts` (2).
- **Nas condições da rota e na conferência da linha** (pedido da coordenação):
  - `app/supabase/migrations/20261225090000_sync_encerrar_pedido.sql` (nova).
  - `servidor/src/executor/chaves.ts`: a trava por conta, a validade e o evento. Substitui a regra anterior, que respondia `NAO_ENCONTRADO` à chave de outra pessoa.
  - `servidor/src/executor/vistas.ts` (novo), com uma chamada em `executor.ts` e outra em `app.ts`.
  - **`pacotes/dominio`:** `src/contrato.ts` (`VersoesVistas`, `PedidoOperacao.vistas`) e `src/ferramentas-entidade.ts` (`EnvelopeTela.vistas`). Campo opcional: quem não o manda não muda em nada.
  - Testes: `idempotencia.test.ts` (21) e `lote-de-cartoes.test.ts` (novo, 15).
- `servidor/contratos/*`: regenerados pelo script.
- `servidor/src/banco/semear.ts` e `servidor/test/semear.test.ts` (novo): a semente repete a transação no impasse.
- `servidor/test/aprovacao-executor.test.ts`: um teste a mais, da regra do desvio 2.
- `servidor/src/executor/sincronizar.ts` e `executor.ts`: a linha sai sem o campo que a conta não pode ver; o escopo da sessão traz as conversas que ela lê.
- `servidor/src/app.ts`: o cartão que guarda uma ação só se decide pela ferramenta; a porta genérica confere a declaração.
- `servidor/src/executor/porta-generica.ts` (novo), `linhas.ts` e `config.ts`: a porta fechada.
- `servidor/src/executor/cartao.ts` e `cliente.ts` (novos): a regra única do cartão e a do cliente, chamadas por `aplicar`.
- `servidor/src/banco/conexao.ts` (novo): a opção de conexão de `migrar.ts`, para `aplicar-projeto` não depender da configuração da API.
- `servidor/src/executor/aprovacao.ts`: a edição obrigatória, a marca da decisão e a resposta projetada.
- `pacotes/processos` (da B2): `src/cartao.ts` (novo); `motor.ts` e `memoria.ts` marcam a decisão, recusam edição sem argumentos e gravam o setor e o cliente no cartão.
- `pacotes/dominio`: `aprovacao.decidir` leva a edição; código `SERVICO_INDISPONIVEL`.
- `pacotes/processos/testes/ecd.test.ts` e `pacotes/integrantes/testes/decisoes.test.ts`: escreviam decisão por SQL sem a marca. O que conferem é o mesmo.
- `.github/workflows/backend-nuvem.yml`: o segredo sorteado por execução.
- `servidor/src/executor/executor.ts`: só liga a conversa anterior quem a lê.
- `servidor/src/fluxo.ts`: conversa nova ou transferida refaz o escopo de quem está conectado.
- `pacotes/dominio/src/leitura.ts`: reexporta a declaração.
- `servidor/test/sigilo-leitura.test.ts`, `regras-leitura.test.ts`, `porta-generica.test.ts`, `cartao-e-aviso.test.ts`, `cartao-forjado.test.ts`, `cliente-e-sigilo.test.ts` e `config.test.ts`: os testes das seções 5 e 6.
- `package.json` da raiz: os arquivos novos no `lint`.
- **Nesta leva:**
  - `servidor/src/executor/sincronizar.ts`, `fluxo.ts`, `leitura.ts`, `aprovacao.ts`, `cliente.ts`, `linhas.ts`: a marca no lugar do id, o aviso `acesso`, os eventos só a quem lê e o que o cliente muda.
  - `servidor/src/executor/colunas.ts`: o 422 do campo obrigatório. `app.ts` e `timesheet.ts`: o envelope da tela sai do corpo num lugar só.
  - `servidor/src/executor/executor.ts` e `pacotes/processos/src/motor/motor.ts`: `extras.edicao` na criação do cartão.
  - `servidor/src/auth/sessao.ts`: `carregarPerfil` usa `carregarPerfis` do #58, uma regra só de arquivado e vencido. Com `app.ts`: `pessoa_id` só no token da demonstração. `config.ts`: `NODE_ENV` que começa com `prod`.
  - `servidor/src/banco/migrar.ts`, `aplicar-projeto.ts` e `conexao.ts`: a marca de demonstração e a troca da marca da restauração no fim.
  - `servidor/test/aplicar-projeto.test.ts` e `fluxo.test.ts`: um caso a mais em cada.
  - `pacotes/processos/src/ferramentas.ts`: o custo da execução só a quem gere. `scripts/banco.sh`, `vitest.config.ts` e `testes/preparar.ts` da B2 e da B3: o banco de nome sorteado.
  - `pacotes/dominio/src/traducao.ts`: reexporta `MODULOS`.
  - `servidor/test/timesheet-horas.test.ts` (da BE-E7A): um caso mudava um mês fechado com o papel da API e a marca da restauração, a brecha que a migração fecha. Agora o dono do banco desliga o gatilho no teste.
  - `servidor/test/alcada.test.ts` (do #58): a mensagem é do setor da conversa, então o Gestor do Contábil não aprova a do Fiscal. O caso passou a usar uma conversa do Contábil.
  - Testes novos: `servidor/test/fronteiras.test.ts`, `traducao-modulos.test.ts` e a bancada em `servidor/test/telas/`.
- As cinco tabelas do agente local (BE-E4B, #62) entraram em `TABELAS_DO_SERVIDOR`: não sincronizam, e só a ferramenta própria as lê, com a autorização dela (`servidor/src/executor/leitura.ts`). Sem esse ajuste `agente.saude` vinha vazia.
- **Na terceira leva:**
  - `servidor/src/banco/pg.ts`: `gravarNoEscritorio` repete no impasse. Usam: `executor.ts`, `aprovacao.ts`, `proposta.ts`, `timesheet.ts` e `semear.ts`.
  - `servidor/src/executor/sincronizar.ts`, `app.ts`, `fluxo.ts` e `auth/cache-perfil.ts`: `acesso`, `simulacao` e a virada do dia.
  - `servidor/src/executor/executor.ts` e `aprovacao.ts`: o último Administrador, a conversa que não é texto e quem recusa.
  - `servidor/src/banco/aplicar-projeto.ts`: a marca de demonstração.
  - `servidor/src/banco/semear.ts` e `executor/sincronizar.ts`: a semente numa ida só e as tabelas em fila.
  - `servidor/src/banco/pg.ts`, `app.ts`, `executor/executor.ts` e `servidor/test/prazo-do-pedido.test.ts` (novo): a transação que desiste antes do corte do pedido.
  - `servidor/src/executor/linhas.ts` e `servidor/test/cadastro-do-integrante.test.ts` (novo): o CNPJ mudado por integrante.
  - `pacotes/processos` (da B2): `motor/motor.ts` (prazo do vínculo e a espera do órgão), `motor/definicao.ts` (`esperar_ate`), e casos em `testes/ecd.test.ts`, `competencia.test.ts` e `ambiente.ts`.
  - `pacotes/dominio/src/index.ts`: exporta a frase do último Administrador.
  - Testes: `servidor/test/impasse.test.ts` (novo), `semear`, `fronteiras`, `fluxo`, `alcada`, `cartao-e-aviso` e `aplicar-projeto`; `app/scripts/api-simulacao.cjs` (novo), `api-tela-ligada.cjs` e `identidade-da-sessao.cjs`.
- **Na junção com o #83 e na segunda leitura:**
  - `pacotes/processos/src/prazo.ts` (novo) e `banco.ts`; `memoria.ts`, `motor/motor.ts`, `motor/definicao.ts` e `ligacao-api.ts`.
  - **Uma troca de chamada por função, em pacotes de outras trilhas:** `pacotes/integrantes/src/assistente.ts`, `pacotes/conectores/src/{base,conexoes,fila-morta}.ts`, `pacotes/cofre/src/credenciais.ts` e `pacotes/notas/src/ferramentas.ts`.
  - `servidor/src/auth/contas.ts` (o convite que se completa), `mcp-aberto.ts`, `fluxo.ts`, `banco/semear.ts` e `executor/sincronizar.ts`.
- **Na terceira leitura:**
  - `pacotes/dominio/src/erros.ts` e `ferramentas.ts`: os códigos `PEDIDO_EM_ANDAMENTO` e `DOCUMENTO_REPETIDO`.
  - `servidor/src/executor/executor.ts`, `app.ts`, `banco/pg.ts` e `banco/semear.ts`: a chave em andamento, o 503 e a restauração que desiste.
  - `servidor/src/timesheet.ts`: a troca do código de vínculo da extensão respondia "código inválido" quando o servidor só não tinha conseguido. Agora repassa o 503 ou o `PEDIDO_EM_ANDAMENTO`.
  - `pacotes/integrantes/src/extensao.ts` e `pacotes/notas/src/ferramentas.ts`: `envio_cliente.configurar`, `notas.capturar_agora` e `notas.forcar_captura` dentro do prazo do pedido.
  - `servidor/test/timesheet-horas.test.ts` e `timesheet-travas-relogio.test.ts` (da BE-E7A): esperavam o 409 e agora esperam o 503. O caso "a restauração começa primeiro" dependia de ela seguir sem as travas, e passou a pausá-la depois de tê-las.
  - `docs/backend/IMPLEMENTACAO.md`: o comando do worker com `HEILD_WORKER_LOCAL=1`, autorizado no #86.
  - Testes: `prazo-no-meio.test.ts` (novo), `cadastro-do-integrante`, `sincronizar`, `semear` e `testes/ecd.test.ts`; `app/scripts/fila-da-tela.cjs` (novo) e `suite-tela.cjs`.
- **Na troca de pessoa (só testes; o código do servidor que mudou está no item "Na decisão sem resposta"):**
  - `servidor/test/sessao-tela.test.ts` (novo): a resposta que chega depois da troca, por porta de entrada, com um `fetch` que ignora o cancelamento; e a correção num cartão do CRM.
  - `servidor/test/regra-continuacao.test.ts` (novo): a regra do build que barra espera fora da sessão, a proteção registrada no `vite.config.ts` e a saída única.
  - `servidor/test/loja-da-sessao.test.ts` (novo): a loja que não escreve depois da troca.
  - `servidor/test/extensao-tela.test.ts`: declara quem está na tela.
