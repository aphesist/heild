# BE-E7A · Timesheet no servidor

**23/12/2026 · branch `be-e7a-timesheet` → `backend`.** Parte da E7 (fase F6): sessões de trabalho derivadas dos eventos, as entidades do módulo como ferramentas tipadas, a entrada da extensão de navegador e os relatórios. Base: subplano 05, `docs/planos/apis/EXTENSAO.md` (com o adendo de 22/12) e a seção 5.4 da arquitetura.

## Feito

- **Derivação** (`pacotes/timesheet/src/derivacao.ts` e `derivar.ts`): eventos de pessoa, sinais de presença e execuções de integrante viram sessões. É incremental (o gatilho do banco marca pessoa e dia; um relógio deriva), repetível (mesma entrada, mesmo resultado), divide na meia-noite do escritório e nunca mexe no que a pessoa já decidiu nem em competência fechada.
- **Ferramentas tipadas:** confirmar, confirmar em lote, marcar, descartar, contestar, decidir contestação, atribuir artefato, revisar anomalia, lançar (ou iniciar o cronômetro), editar, duplicar, parar o cronômetro, ausência, custo-hora, fechar o mês, reconstruir, calibrar durações, configurar, equivalência e conexão do sistema contábil, portais, pausa, dispositivos e ciência da captura. Leituras: `timesheet.listar_sessoes` e `timesheet.listar_itens`.
- **Período fechado:** gatilho no banco (vale para qualquer caminho de escrita da API) e erro `COMPETENCIA_FECHADA`.
- **Custo-hora:** só o Administrador define; o valor não vai ao texto nem aos argumentos do evento. Uma função só (`veCustoHora`) decide quem vê, na sincronização e nos relatórios: Gestor e Administrador; com `custo_hora_so_administrador: true` em `timesheet.configurar` (desligado por padrão), só o Administrador, e o Gestor que vê a rentabilidade recebe apenas a faixa da margem (nada de custo nem margem em reais, que divididos pelas horas entregariam o valor).
- **Estimada não é hora real:** a sessão que só os eventos sustentam fica `estimada` (`derivacao = 'eventos'` e `confianca = 'estimada'`) e fora de custo, rentabilidade e fechamento até a pessoa confirmar. Quem mais ler sessão para custo ou cobrança aplica o mesmo filtro (`contaComoReal`). `timesheet.fechar_mes` diz quantas estão pendentes e só fecha com `sem_estimadas: true`.
- **Quem lê:** o app do cliente não recebe nada do Timesheet; o estado da extensão é só da pessoa; ausência, sessão, item e portal são da pessoa, do Administrador e do Gestor do setor dela (do colega, só `ausente`, com as datas). Fora da demonstração, a sincronização leva só a janela recente (sessões: 62 dias; itens: abertos e 60 dias; ausências: 90 dias; os sinais de portal não sobem); o histórico sai pelos relatórios e por `timesheet.listar_sessoes`.
- **Extensão:** vínculo por código de 60 s depois da ciência; token de dispositivo de 15 min; token de renovação que gira a cada uso (guardado só como hash), com revogação no reuso; desvincular; pulso fechado (sem campo para URL, título ou conteúdo), com descarte do que o plano manda descartar, um por minuto por dispositivo (restrição única no banco) e resultado por item no lote; CNPJ pela regra única do domínio e inscrição estadual pelo cadastro; versão mínima; configuração com a captura de downloads desligada por padrão e os domínios de cada portal em lista (`portais[].dominios`).
- **Relatórios:** cobertura, rentabilidade (por cliente ou setor), integrantes e exportação, paginados, com teto e sem N+1.

Banco: `app/supabase/migrations/20261222140000_e7a_timesheet_servidor.sql` `20261223130000_e7a_vigencia_custo_hora.sql` e `20261223130001_e7a_travas_marca_no_fim.sql`. As três foram aplicadas na nuvem depois, com a liberação do dono (informado pela coordenação em 23/12); a `20261223200000_e7a_custo_hora_usado.sql`, ainda não.

## Como rodar

```bash
npm ci
npm run preparar && npm start        # Postgres local, migrações, semente e API
npm run contratos -w @heild/servidor # contratos a partir do código
```

| Variável | Para quê | Padrão |
| --- | --- | --- |
| `HEILD_SEGREDO_EXTENSAO` | Segredo dos tokens de dispositivo (32 caracteres ou mais). **Obrigatório fora da demonstração** | na demonstração, o segredo dos tokens |
| `HEILD_EXTENSAO_MINIMA` | Versão mínima aceita da extensão | `0.1.0` |
| `HEILD_TIMESHEET_MS` | Intervalo do relógio da derivação; `0` desliga | `60000` |
| `HEILD_LIMITE_PULSO` | Chamadas de pulso por minuto por dispositivo | `2` |
| `HEILD_LIMITE_CLIENTES_EXTENSAO` | Buscas de cliente pela extensão por minuto, por pessoa | `10` |
| `HEILD_LIMITE_CLIENTES_EXTENSAO_DIA` | Buscas de cliente pela extensão por dia, por pessoa | `100` |
| `HEILD_LIMITE_RENOVACAO_IP` | Teto de renovações por minuto por endereço (o limite justo é por token) | `600` |

## Como testar

```bash
npm test                              # servidor (397 passam, 2 pulados; três rodadas seguidas, com o backend 6898ab3)
npm run test:b2                       # motor de procedimentos (38 passam)
npm run test:b3                       # integrantes (78 passam)
npm run test:abertos                  # fontes abertas (80 passam)
npm run test:e4b                      # agente (22 passam, 1 pulado)
npm run typecheck && npm run lint
cd servidor && npx tsx --tsconfig tsconfig.json ../pacotes/timesheet/scripts/volume.ts 1    # e 10
```

Testes do Timesheet: `servidor/test/timesheet-derivacao.test.ts` (repetição, evento fora de ordem, virada de dia no fuso, competência fechada, reconstrução), `timesheet-api.test.ts` (papéis, contestação, vazamento entre escritórios e do custo-hora, fechamento, relatórios), `timesheet-extensao.test.ts` (vínculo, pulso, lote, giro do token, desvincular, captura) `timesheet-revisao.test.ts` (hora em dobro, anomalia, o que o colega lê, ausência), `timesheet-horas.test.ts` (sobreposição, retenção, derivação sobre lançamento, o que cada um recebe) e `timesheet-modelo.test.ts` (200 sequências sorteadas contra um modelo de quartos de hora, na virada de um mês; a falha imprime a semente, que se repete com `SEMENTE_MODELO=<n> RODADAS_MODELO=1`).

A extensão rodou os testes de ponta a ponta dela contra o commit `8adfdaf` (giro, desvincular, inscrição estadual, captura na configuração e CNPJ alfanumérico).

### Volume (`EXPLAIN ANALYZE`, Postgres local, papel `api_executor`, com RLS)

| Consulta | Piloto: 20 pessoas, 68 mil sessões | 10×: 200 pessoas, 677 mil sessões |
| --- | --- | --- |
| Cobertura, 31 dias | 134 ms | 123 ms |
| Rentabilidade por cliente, mês | 20 ms | 107 ms |
| Fechamento do mês (cálculo) | 17 ms | 88 ms |
| Listar sessões de 1 semana (Administrador) | 50 ms | 280 ms |
| Exportar 500 linhas | 16 ms | 17 ms |
| Derivar 1 pessoa, 1 dia | 40 ms | 44 ms |
| Sincronização completa, Colaborador | 66 ms | 164 ms |
| Sincronização completa, Administrador | 335 ms | 2,8 s |

Medido em 23/12 depois da junção com o `backend` 6898ab3. A sincronização é medida como em produção (fora da demonstração: janela, e os sinais de portal não sobem); antes da junção, a do Administrador a 10× levava de 6 a 8 s. Os tempos variam de uma rodada a outra nesta máquina: a tabela compara ordens de grandeza, não garante tempo.

As consultas de sessão, evento e sinal usam índice; a varredura que sobra é de tabela pequena (`cliente`, `conversa`, `fechamento_timesheet`).

**Limite conhecido:** a sincronização do Gestor e do Administrador ainda cresce com a equipe (62 dias de sessões). Num escritório grande, o caminho é a tela ler o tempo da equipe pelos relatórios e por `timesheet.listar_sessoes`.

## Revisão do PR #66: achado → o que foi feito

Os testes estão em `servidor/test/timesheet-{api,derivacao,extensao}.test.ts`.

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| 1 | App do cliente recebia custo, margem e o tempo da equipe | As seis tabelas do módulo e `custo_hora` entram em `SO_EQUIPE` | sessão de cliente sincroniza e não recebe nenhuma |
| 2 | A escrita genérica aceitava qualquer campo da própria linha | Fora da demonstração, `sessoes.*`, `itensConfirmacao.*` e `linhas` nas duas tabelas respondem `USE_FERRAMENTA_TIPADA` | campos forjados (ator, origem, confiança, custo, derivação, contestação) recusados |
| 2 | (achado no caminho) `timesheet.descartar` deixava o Gestor descartar sessão alheia | Só a própria pessoa | 403 |
| 3 | `sessao_trabalho`, itens e portais subiam inteiros | Janela na própria consulta da sincronização; o Colaborador busca só o próprio. **Fica em aberto:** `sessoes.criar` genérico (só na demonstração) ainda carrega a tabela | sessão antiga não sobe |
| 4 | Pausa e ausência visíveis à equipe | `vinculo_extensao` só a pessoa; ausência: pessoa, Administrador e Gestor do setor dela; só a pausa atual é guardada | recorte por papel |
| 5 | CNPJ, sinal e contexto revelavam cliente fora da carteira | Pulso só resolve no recorte da pessoa; `atividade.pulso` confere cliente, tarefa e conversa (mesma resposta para inexistente); `contexto_atual` e o lançamento filtram | carteira ligada |
| 6 | Custo-hora deduzido pela rentabilidade | `veCustoHora` em todos; sem ela, só a faixa da margem | Gestor com a restrição |
| 7 | Um sinal mudava o dia inteiro e apagava horas | A decisão é por trecho: os eventos dão o piso estimado (fora do almoço), o sinal marca o medido; nenhum pulso apaga hora. Estimada fora do custo; o fechamento conta as pendentes | pulso isolado, pulso atrasado e fechamento |
| 8 | Duas renovações em paralelo se atropelavam | Até 5 s depois do giro, o anterior recebe 409 `RENOVACAO_EM_ANDAMENTO` (combinado com a EXT) | corrida: 200 e 409, o sucessor continua vivo |
| 9 | Um item inválido derrubava o lote | Item recusado sozinho (`codigo: 'invalido'`) | lote misto |
| 10 | Cronômetro em mês fechado ficava aberto para sempre | O fechamento recusa com cronômetro aberto; o de conta desativada é encerrado sem contar | fechamento |
| 11 | Corrida entre fechamento e escrita | Trava consultiva por escritório e competência: compartilhada no gatilho, exclusiva no fechamento | o fechamento espera quem grava |
| 12 | Lançamento em dobro e no futuro | Sobre lançamento manual só `substituir`, na criação e na edição; futuro recusado | lançamento |
| 13 | Relógio com `agora` congelado | Lido por pessoa | passo demorado |
| 14 | `reconstruir` além da retenção | Recusado antes de 90 dias | reconstrução antiga |
| 15 | Gatilho de item só olhava `new.dia`; vencer liberava o resto | Olha `old` e `new`; passa só a mudança de situação para vencido | mês fechado |
| 16 | Limites por IP e dispositivos sem teto | 5 dispositivos por pessoa (sai o usado há mais tempo). O IP usa `req.ip`: passa a respeitar `HEILD_PROXIES_CONFIAVEIS` quando a BE-MCP entrar (ela liga o `trustProxy`); não criei variável própria | teto |
| 17 | Conta desativada mantinha o dispositivo; termo livre; origem `tela` | Gatilho revoga na desativação; o termo do vínculo precisa ser o vigente (`2026-11-07`); `evento.origem` ganhou `extensao` (BE-E2 avisada) | desativar e reativar; termo errado; origem |
| 18 | `tarefaAberta` sem índice | Índice em `evento (escritorio_id, resultado_ref, criado_em)` | índice existe |
| Captura | `documento.*` não conferia escritório, ciência e pausa | `sessaoDaExtensao` recusa o token sem as três | os três casos |

As datas dos testes de derivação passaram a ser relativas.

### Segunda passada: os defeitos achados na BE-SYNC, conferidos nas ferramentas daqui

| Achado | Aqui havia? | O que foi feito |
| --- | --- | --- |
| `sessoes.corrigir` sem olhar `substituida_por` (hora confirmada em dobro) | Sim: `timesheet.confirmar` com `partes` | Sessão substituída não se confirma, corrige, descarta, revisa nem tem contestação aceita; lançamento substituído não se edita nem se repete. Contestada espera o Gestor |
| (mesmo efeito) item de sessão já resolvida; itens que se repetem no lote | Sim | O item é recusado; no lote, fica de fora e vem em `recusados` |
| (mesmo efeito) partes sobre tempo já confirmado, entre si ou no futuro | Sim | Recusadas. Quem decide contestação não recebe o que há no horário da pessoa |
| `sessoes.lancarManual` recebe jornada e setor de quem chama | A jornada não (vem do banco); o setor, sim | O setor é o da tarefa, senão o da atividade do catálogo, senão um da pessoa; o que vem no pedido só vale se for um desses ou um vínculo dela. Cliente e tarefa das partes só no recorte da pessoa; `fora_da_jornada` recalculado |

A jornada e o almoço são os do escritório (`configuracao.timesheet`): o modelo ainda não tem jornada por pessoa.

## Segunda revisão do PR #66: achado → o que foi feito

| # | O que foi feito | Teste |
| --- | --- | --- |
| A1 | Ids opacos em `pulso_portal`, no fechamento e no vínculo (nenhum leva pessoa, cliente, data ou portal). A sessão de cliente não busca tabela `SO_EQUIPE` nem recebe os ids delas em `removidas` | carga com `desde`; formato dos ids |
| A2 | Antes de gravar, `confirmar`, `confirmar_lote` e `decidir_contestacao` recusam sessão substituída, contestada ou de integrante; as partes seguem as regras de `lancar` (futuro, 24 h, cruzamento entre si e com o que conta); o item usa os minutos sugeridos; jornada e pacote recalculados | cada caso |
| A3 | Item e sessão derivados levam o setor do vínculo da pessoa | portal sem tarefa |
| A4 | Parar o cronômetro confere o que aconteceu enquanto ele corria; toda escrita da pessoa marca o dia para derivar de novo | cronômetro sobre hora confirmada |
| M1 | `ausencia`, `vinculo_extensao` e `pulso_portal` só por ferramenta tipada; criada `ausencia.cancelar` | escrita genérica; Gestor de outro setor |
| M2 | Texto do evento sem hora, motivo nem rótulo e sem argumentos; evento de tempo e de ausência é dado da pessoa (`podeLerLinha`) | colega não lê |
| M3 | Quem não vê custo recebe faixa e horas: sem honorário nem variáveis | resposta sem os campos |
| M4 | O pulso guarda a marca "identificador presente e não resolvido" (sem o número) e a derivação o trata como outro cliente | a sessão para no pulso; o CNPJ não é guardado |
| M5 | Partes conferem cliente e tarefa no recorte da pessoa; exportar e rentabilidade aplicam a carteira | carteira ligada |
| M6 | Cliente não varre as tabelas da equipe; `listar_sessoes` e `listar_itens` de Colaborador (e do integrante dele) já filtram o dono no SQL | itens só do próprio |
| M7 | `por_setor` só com o que conta; `horas_estimadas` inclui as derivadas pendentes | rentabilidade antes e depois de confirmar |
| M8 | Renovação limitada pelo hash do token; o IP é só teto alto (`HEILD_LIMITE_RENOVACAO_IP`, 600) | dois tokens, um endereço |
| M9 | Pulso recebido com mais de 5 minutos de atraso gera trecho estimado; teto diário de medido (14 h, `teto_medido_horas`), e o que passa vira estimado com anomalia | atraso e teto |
| B1 | Ninguém revisa a própria anomalia; descartar a de outra pessoa exige `motivo`, avisa e ela pode contestar; aceitar restaura | ciclo completo |
| B2 | Trava consultiva por pessoa (a mesma da derivação) | dois `lancar` ao mesmo tempo (falha sem a trava) |
| B3 | O fechamento conta as contestadas pendentes e só fecha com `sem_estimadas` | fechamento |
| B4 | O que a sessão medida do cliente já conta não vira item de portal | cliente aberto sem tarefa |
| B5 | Com `sessoes_automaticas: false`, o medido fica estimado | sessões automáticas desligadas |
| B6 | O gatilho de competência fechada cobre `DELETE` | apagar em mês fechado |
| B7 | Pulso atrasado do período pausado é descartado depois de retomar | pausa e retomada |
| Extensão | Portais com `dominios`; inscrição que é CPF válido é recusada (`invalido`); o lote já diz quantos foram descartados e por quê (`descartados` e `itens`) | domínios e CPF |
| Busca de clientes | `extensao.clientes` (ver abaixo) | travas da captura, carteira, teto e limite |
| Decisão do dono (proposta) | A pessoa corrige a própria sessão enquanto o mês está aberto; depois de contestação recusada, só o Gestor | recusa |

A corrida do fechamento passou a usar a trava que o gatilho toma; o teste do índice usa `EXPLAIN`.

### `extensao.clientes` (proposta de formato)

Para a pessoa escolher o destino de um arquivo quando a tarefa aberta não basta. `POST /v1/ferramentas/extensao.clientes`, **só com o token do dispositivo**, corpo `{versao_extensao, busca}` (3 a 80 caracteres): trecho do nome, sem diferença de acento, ou a raiz do CNPJ (8 posições) em diante. Responde `{linhas: [{id, nome, documento}], tem_mais}`, no máximo 10, sem cursor (refina-se a busca); `documento` só vem quando é CNPJ. Passa pelas travas de `documento.*` (captura ligada, ciência vigente, sem pausa; senão 403 `NEGADO`), recorta pela carteira da pessoa, limita a 10 consultas por minuto e 100 por dia por pessoa (contadas no banco; além disso, 429 `LIMITE_TAXA`) e anota a leitura. A extensão ainda não a chama.

## Terceira revisão do PR #66: achado → o que foi feito

**Regra nova** (plano 05, adendo de 23/12): as horas que contam de uma pessoa nunca se sobrepõem. Quem garante é o banco, com a restrição de exclusão `e7a_horas_sem_sobreposicao` (`btree_gist`), conferida no fim da transação. Vale para confirmada, contestada pendente, manual e medida pela derivação; não vale para estimada, substituída nem descartada. A violação volta como `REGRA_DE_NEGOCIO` ("este horário já tem hora confirmada: substitua ou ajuste").

| # | O que foi feito | Teste |
| --- | --- | --- |
| 1 e 2 | "Manter as duas" passa a ser "a outra fica como registro que não conta": a capturada é substituída e marcada `cortada_por_sessao_id`, e o que sobra dela fora do trecho segue contando. Sobre confirmada, só `substituir`; sobre contestada (pendente ou recusada), nada | as duas sequências do relatório, o corte parcial, duas confirmações ao mesmo tempo e duas transações direto no banco |
| 3 | Não se deriva dia além dos 90 dias de retenção (nem no gatilho, nem em `derivarPessoa`); a pessoa é derivada dia a dia | sinais apagados e relógio 100 dias à frente; sessão antiga não agenda o dia |
| 4 | Lançar, parar o cronômetro, confirmar e editar não substituem sessão em disputa; `fechar_mes` conta só pendente viva. O Gestor muda a recusada por `timesheet.decidir_contestacao` com `aceita: true` e `ajuste` | por baixo com as três escritas, edição do lançamento e correção pelo Gestor |
| 5 | Uma função só para a trava por pessoa (operações e derivação) | dois `lancar` ao mesmo tempo |
| 6 | Depois de um identificador alheio, o pulso sem identificador do mesmo portal continua alheio até surgir cliente resolvido, sinal da plataforma ou pausa; o item de portal alheio desconta o medido | páginas alternadas |
| 7 | A anomalia não revista vai para a sessão nova; passar do teto diário ao confirmar ou lançar marca `dia_longo` | anomalia levada e teto |
| 8 | Quem não vê custo não recebe `honorario`, `variaveis` nem `custo_hora` do fechamento; a faixa de margem só sai em mês fechado | sincronização do Gestor e rentabilidade em mês aberto |
| 9 | Os eventos `extensao.vincular`, `.revogar` e `.captura.consentir` são dado da pessoa | colega não lê |
| 10 | Item já resolvido fica de fora do lote | lote misto |
| 11 | Domínio de portal validado no servidor (`pacotes/dominio/src/portais.ts`, mesma regra da extensão): sufixo público, sem banco, e-mail, mensageiro nem nuvem, curinga só nos portais do plano. O servidor não alarga o que o Administrador escreveu | `pedir` e `configurar` |
| Baixas | Sessão que cruza a meia-noite (deriva com a véspera); descarte aceito confere cruzamento e quem descartou não decide; `contexto_atual` não devolve CPF; aba Gestão não dá setor; o integrante lê pelo recorte do dono; o colega recebe a ausência só como `ausente`; busca de clientes com teto diário no banco | um teste por caso, menos o do integrante |

## Quarta revisão do PR #66: achado → o que foi feito

Todos os testes novos estão em `servidor/test/timesheet-horas.test.ts` e caem sem a correção.

| # | O que foi feito | Teste |
| --- | --- | --- |
| A1 e A2 | Com `ajuste`, o Gestor parte da sessão como está: o pedido recusado e o motivo dele não voltam, e a sessão nunca é descartada. Sem `ajuste`, vale o pedido original. `ajuste` vazio é recusado | pedido de 0h–5h recusado e ajuste só do cliente; "não era trabalho" |
| A3 | Colunas com prefixo em `timesheet.relatorio.integrantes` | Gestor, Colaborador e Administrador |
| M1 e M2 | O que o "manter" cortou volta quando quem cortou é descartado, encurtado, movido ou trocado, sem depender da derivação; o gatilho marca o dia antigo e o novo | mover, descartar, trocar e descartar |
| M3 | O que nasce de uma decisão depois da recusa leva a marca "só o Gestor muda" (`contestacao.so_gestor`) | confirmar, lançar por cima e contestar |
| M5 | A derivação (no relógio e no fechamento) trava a pessoa antes de tirar as marcas; falha numa pessoa não segura as outras; impasse e trava que não veio respondem 503 `SERVICO_INDISPONIVEL` ("tente de novo"; mudou de 409 na BE-SYNC leva 3, para a fila da tela repetir) | a escrita e a derivação ao mesmo tempo |
| M6 | Parar o cronômetro desconta o trecho em disputa e não mexe nele | contestada e recusada no meio |
| B1 | O item de sessão recusada não a troca | item |
| B2 e B3 | Anomalia revista volta quando o horário estica; o teto é do dia inteiro (lançado mais medido) | os dois casos |
| B4 | O descarte contestado e recusado pode ser revisto por `decidir_contestacao` | recusar e depois aceitar |
| B5 | Todo evento `extensao.*` (menos o de portal) é dado da pessoa | pausa recusada, ciência e revogação |
| B6 | Portal recusa `*.b.br`, `caixa.gov.br`, `itaubba.com.br`, `zoho.com`, `box.com`, `wetransfer.com` e nomes `xn--` (a lista foi ampliada na quinta revisão) | cada um |
| B7 | Com o custo restrito, `custo.centavos` das sessões de integrante não sai na sincronização, nas leituras, na resposta da escrita nem no relatório | Gestor e Administrador |
| Testes fracos | A fila antiga é testada pelo papel da API; o teste de domínio inclui bancos; o `ajuste` é testado com pedido anterior; o colega não vê revogação nem captura | — |

**Mês fechado fica fechado** nesta entrega (decisão da coordenação): não há reabertura. Ver "O que falta".

**Fora da restrição de sobreposição:** a sessão `automatica` sem `derivacao` (hoje só a semente e a demonstração gravam assim) conta no custo e pode se sobrepor. **Qualquer importação futura de horas tem de entrar na restrição.**

## Quinta revisão do PR #66: achado → o que foi feito

Testes em `servidor/test/timesheet-horas.test.ts`. Os de impasse (`40P01`/`55P03`) e o de "um erro não para os outros" são de cobertura: passam também sem a correção, e não contam entre os que caem.

| # | O que foi feito | Teste |
| --- | --- | --- |
| 1 | Cada corte guarda **quem cobriu e qual trecho** (`extras.cortes`). Só o trecho cortado volta, uma vez; quem passa a cobri-lo (nova ou já existente) herda a marca e o devolve quando sai | descartar, esticar, mover, herdeiro já existente, cronômetro por cima |
| 2 | A trilha não se apaga: `contestacao.anteriores[]` guarda a anterior inteira; o ajuste vai em `contestacao.ajuste` (o pedido, o motivo, a recusa e quem recusou ficam); o evento diz quais campos mudaram, sem os valores (hora e cliente ficam na linha) | trilha e evento; aceitar sem `ajuste` o que já foi ajustado é recusado |
| 3 | Com o custo restrito, `evento.custo` também não sai (leitura e sincronização) | Gestor e Administrador |
| 4 | A revisão guarda o total do dia visto (`anomalia.total_revisto_seg`); passando dele, volta a pedir revisão | medido que cresce depois de revisto |
| 5 | O trecho em disputa que sai ou encolhe volta ao cronômetro | "não era trabalho" e pedido que encolhe |
| 6 | `reconstruir` trava a pessoa antes dos itens dela e só mexe nos dela; `fechar_mes` só tira as marcas de quem travou | os dois, com a escrita no meio |
| 7 | Descarte feito depois de uma recusa também se revê | descartar pela anomalia e aceitar |
| 8 | A marca de uma sessão de mês fechado não é reescrita | lançamento de novembro sobre sessão de outubro |
| 9 | O ajuste (e a confirmação) levam `faturavel` e `descricao`; `ajuste` não tira cliente nem atividade | lançamento faturável; nulos |
| B5 | A pausa da extensão, mesmo recusada, só a própria pessoa lê | Administrador, Gestor e colega |
| B6 | Mais bancos, meios de pagamento, e-mail e arquivos; cooperativa de crédito pelo nome (o resto de `.coop.br` entra); da Caixa, só os quatro endereços exatos do FGTS (**a confirmar com o contador do piloto**) | cada um |

**Pendências que ficam com outras trilhas:**

- `execucao.obter` devolve `custo.centavos` e `custo_centavos` por passo mesmo com o custo restrito (`motor.ts`, arquivo de outras trilhas). A coordenação passa à BE-SYNC na leva 2.
- A extensão (`ext-navegador`) não tem a lista de bloqueio nova nem a regra `xn--`: fica para a trilha da extensão.

## Sexta revisão do PR #66: achado → o que foi feito

Testes em `servidor/test/timesheet-horas.test.ts` e no novo `timesheet-modelo.test.ts`. O de um pedaço só descartado é de cobertura (passa também no código anterior); os outros novos caem sem a correção. Um teste antigo de `timesheet-api.test.ts` contestava uma estimativa: passou a contestar hora medida.

| # | O que foi feito | Teste |
| --- | --- | --- |
| 1 | O trecho em disputa anotado no cronômetro (`extras.marca_cronometro`) só volta enquanto houver pedaço vivo dele no período em que correu; quando o último é descartado, movido ou trocado, a marca perde o efeito (revisto na sétima leitura). O que estava todo em disputa continua voltando | descartar os dois, mover os dois, descartar um só; e o modelo (no código anterior, falha com este caso) |
| 2 | O trecho volta com cliente, atividade, setor, tarefa, rótulo, `faturavel` e descrição do pedaço vivo mais próximo, não com a cópia antiga | corrigir o cliente antes da decisão |
| 3 | `contestar` recusa sessão estimada | recusa |
| 4 | Quando a original é de mês fechado, a marca passa a uma linha de registro no mês aberto (`extras.registro_de`), e o trecho que volta começa no primeiro instante aberto | substituir e descartar; encolher, descartar, esticar e sair |
| 4 | Lançar por cima de sessão que começou em mês fechado segue recusado (`COMPETENCIA_FECHADA`), agora dizendo por quê e a partir de que hora dá (ver desvio 15) | mensagem e o lançamento seguinte |
| 5 | Descarte revisto depois de um pedido recusado: a trilha segue `recusada`; a volta vai em `contestacao.volta` | `status` e `volta` |
| 6 | A anomalia revista (com o total visto) vai para a sessão confirmada | confirmar sem mudar um dia longo |
| 7 | Cooperativas de crédito por lista de nomes, no rótulo inteiro (Sicoob, Sicredi e Unicred também como começo): `viacredi`, `cecred`, `credicoamo`, `primacredi`, `uniprime`, `credisis`, `sisprime`, `portal-sicoob`; `cresolucoes.com.br` deixa de ser barrado | cada endereço |
| Teste | `fechar_mes`: a marca de **outra** pessoa que chega durante o fechamento fica para o relógio | falha sem a correção da quinta revisão |
| Teste | Sequências sorteadas, semente fixa, de lançar, editar, mover, descartar, confirmar, contestar, decidir (com `ajuste`), parar cronômetro e derivar; a cada passo, o total do dia, a falta de sobreposição e nada de 409 ou 500. Fora da CI, mais 2.500 sequências de 9 passos e 1.500 de 18 sem divergência | `timesheet-modelo.test.ts` |

## Sétima leitura do PR #66: achado → o que foi feito

Commit à parte, depois da junção com a fundação. Testes em `timesheet-horas.test.ts`: os de cada cenário caem sem a correção; os dois do cronômetro parado todo em disputa são de cobertura.

| # | O que foi feito | Teste |
| --- | --- | --- |
| 1 e 2 | A marca do trecho em disputa não se apaga mais (a correção da sexta escrevia numa linha que pode ser de mês fechado, e a marca apagada não voltava). Na hora de devolver, confere se há pedaço daquele cronômetro contando no período. O que parou todo em disputa fica anotado (`marca_cronometro.sem_pedaco`), e os pedaços dele são buscados pelo `cronometro_id`, estejam no dia que for | com o mês anterior fechado, descartar, mover, substituir e contestar o pedaço do mês aberto; levar e trazer; descartar na revisão e devolver; parado todo em disputa |
| 3 | A anomalia já revista só vai para a parte que fica no dia da original | confirmar em outro dia |
| 4 | Anomalia com `revisao: 'descartada'` não passa para a confirmada | contestar o descarte, confirmar e descartar |
| 5 | Mensagem de mês fechado: a hora só aparece quando a sessão passa para um mês aberto; contestada e estimada têm texto próprio. O cronômetro ignora a estimativa de mês fechado (antes não parava por cima dela) | as duas mensagens e o cronômetro |
| 6 | A estimativa já decidida não é disputa: não trava o horário nem tira hora do cronômetro | cronômetro de 3 h por cima |
| 7 | O id do evento é a hora mais quatro caracteres, e o relógio falso repetia instantes: o teste por modelo apaga os eventos a cada rodada | o próprio |
| Teste | Modelo: janela das 21h às 4h na virada do mês; fecha o mês, leva um pedaço para outro dia e traz de volta; recusa sem motivo é falha; metade das rodadas começa por um roteiro (disputa na virada, cronômetro por cima). Contra o código anterior cai no caso 1; contra um conserto só do mês fechado, no caso 2 | `timesheet-modelo.test.ts` |

## Junção com a fundação (`backend` 6898ab3, BE-SYNC #77 e #78)

- **Leitura:** vale a estrutura da fundação (`regras-leitura.ts`). Por cima dela ficaram quatro regras do Timesheet, em `leitura.ts`: o evento do tempo e da ausência de alguém é dado da pessoa (e `extensao.pausar`, só dela); o custo-hora restrito (`veCustoHora`); o estado da extensão só da pessoa (mais estrito que o `pessoa` declarado: nem o Administrador lê o dos outros); e o Gestor lê a linha sem setor (pulso, ausência) só de quem é de setor que ele gere. A ausência do colega segue como `ausente`.
- **Recorte por campo:** o do custo restrito passou para `projetarLinha`, um lugar só para sincronização, leituras e resposta da escrita.
- **Janela:** passou a ser a `JANELA_FORA_DA_DEMO` da fundação (acrescentei `ausencia`: 90 dias); na demonstração vai tudo. O Colaborador continua buscando só o próprio. `pulso_portal` é classe 3 (ARQUITETURA 6.1) e não vai na sincronização: os tempos nos portais de "Meu tempo" precisam de uma leitura por página, que ainda não existe.
- **App do cliente:** tabela que ele nunca lê não é buscada, e o delta não cita os ids dela (vale para todas as `nunca`, como já valia neste PR).
- **Tabelas só do servidor:** as sete do módulo estão em `TABELAS_DO_SERVIDOR`.
- **Cartão e aviso:** o módulo não abre cartão. O único aviso (descarte na revisão) é `destinatario_tipo: 'usuario'`.
- **Testes:** banco com nome sorteado e um por arquivo (`preparar.ts`, `banco-por-arquivo.ts` e `vitest.config.ts` copiados do #68). Um teste da fundação (`sigilo-leitura.test.ts`) passou a aceitar a linha `ausente` do colega, e confere que ela não leva motivo. Dois meus mudaram: a janela se confere fora da demonstração, e a ausência por linha agora é recusada antes, pela porta genérica.
- **Migração:** `20261222140000_e7a_timesheet_servidor.sql` aplica depois de `sync_cartao` e `e4b_agente`, antes de `abertos_fontes`.

## O que o adaptador `api` da tela precisa chamar

**Ligado no PR da tela, no padrão da BE-SYNC** ("Como ligar a tela de um módulo"): o mapa está em `app/src/nucleo/banco/traducao/timesheet.ts`, com a linha em `MODULOS`. Nas telas só mudou um texto: a sessão "recusada por…" diz também quando o Gestor a ajustou depois (`contestacao.ajuste`) ou desfez o descarte (`contestacao.volta`); conferido pelos tipos, não no navegador.

Testes da tela:

| Arquivo | O que confere |
| --- | --- |
| `servidor/test/telas/timesheet.ts` (na bancada) | um caso por operação: a chamada da tela, traduzida e enviada com a demonstração desligada, e a linha gravada |
| `timesheet-tela.test.ts` | a lista de chamadas de escrita sai do código das telas: chamada nova sem tradução derruba o teste; e o que o servidor passou a fazer por elas |
| `timesheet-tela-envio.test.ts` | o que a bancada não passa: a captura e a fila do próprio adaptador (envelope, validade do sinal, recusas, o que a tela não pode dar por feito) |

O tradutor precisou de três coisas que o servidor não fazia, agora feitas no módulo: `timesheet.nao_era_esta` ("Não era esta", do assistente); o item que pede à pessoa para conferir a sessão anômala quando quem revisa escolhe "pedir correção"; e `core.equivalencia` com `nao_medido`. Também: o lançamento aceita o id que a tela gerou, o esquema de atividade aceita as internas (`INT-…`), e o item cuja sessão já foi resolvida se encerra no lote em vez de ficar marcado.

No adaptador (`api.ts`, da BE-SYNC), marcas opcionais da tradução: `provisorias` (o que a tela criou e o servidor não devolveu sai do cache), `silenciosa` (a recusa do sinal de presença vai só ao console), `reler` e `vale_ms`. O que o lote pula (`recusados`) vira aviso. Tradução que sai vazia diz o motivo (`semEnvio`); `semLinha` tira do cache o item de espera, que o servidor cria ao derivar.

Escolhas do tradutor: onde a tela não pergunta, a sobreposição vai `manter` (aceito pela coordenação; nada se apaga, e sobre hora confirmada o servidor recusa), inclusive no lote e no lançamento sem captura à vista. O "o meu substitui a capturada" vai como `substituir_capturada` com os ids do que a tela mostrou (`capturas_vistas`), e recusa em vez de apagar um lançamento digitado, que a tela não lista, ou uma hora confirmada que ela ainda não tinha. A confirmar (a tela não pergunta): o motivo de quem descarta na revisão é o texto da própria anomalia; portal pedido sem motivo vai como "sem motivo informado".

**O que não vai ao servidor não passa por feito.** A ação da pessoa sem ferramenta é recusada na própria tradução, antes de a tela mudar, com o porquê: "Ler agora" (a leitura é do conector) e o vínculo simulado da extensão. Com o servidor, a gaveta "Vincular a extensão" só explica que o vínculo se faz pela extensão. A ciência do Timesheet vai por `extensao.termo.aceitar` (ferramenta nova, não oferecida a modelo). Sem chamada e sem aviso ficam só `fecharAoVivo` e o item de espera, que a captura faz sozinha e o servidor deriva dos sinais. **A sessão ao vivo, que só existe na tela, não se ajusta** (corrigir, "não era esta", confirmar, contestar, descartar): a tela a carimba com o "hoje" fixo dela, e o ajuste gravaria a mesma hora outra vez, em outro dia. Vale até a tela usar o relógio de verdade.

### Leitura do #83: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | `heild_tela` recusado nas ferramentas diretas: nenhum sinal gravado, sem aviso | `direta` tira o campo, como as rotas de pausar e revogar; o teste manda o corpo do adaptador |
| 2 | O minuto do sinal se gastava sem envio; recusa parava a presença; sinal velho chegava com a hora da chegada | O minuto só se gasta quando há o que enviar, um por pessoa; a captura abre outra sessão ao vivo quando a releitura leva a dela; o sinal vale 2 min na fila (`vale_ms`) |
| 3 | Sem vínculo com a Gestão não se registrava hora interna nem só com o cliente | O tradutor não manda o setor nesses casos, e o servidor usa o da pessoa |
| 4 | O lote encerrava como confirmado item com tempo sem decisão | Só encerra o descartado, o confirmado e o corrigido; o cortado, o recalculado e o substituído por lançamento ficam abertos, com o motivo |
| 5 | "O meu substitui a capturada" apagava hora digitada | `substituir_capturada` recusa e diz quais |
| 6 | A sobreposição `manter` não ia no lançamento nem no lote | Vai; `confirmar_lote` ganhou o campo |
| 7 | Um item de mês fechado derrubava o lote | É pulado, com o motivo |
| 8 | Ciência e vínculo davam sucesso sem gravar | Ver o parágrafo acima |
| 9 | "Não era esta" sobre sessão já decidida criava item sem saída | Exige sessão decidível |
| 10 | A correção da sessão ao vivo se perdia | Recusada, como as outras ações sobre ela (ver a leitura do delta) |
| — | Recusa da porta genérica em texto técnico | "Esta ação ainda não vai ao servidor por aqui. Nada foi gravado." |
| — | Custo-hora de mês fechado | A gaveta avisa que o valor vale só para os meses abertos, e o histórico marca a definição que não entrou no fechamento |
| BE-SYNC | `rotulo`/`faturavel` nulos; um só "último sinal" por navegador; `sessoes.criar` de outra origem | Saem quando vazios; um por pessoa; comentado no tradutor |

### Leitura do delta (`3071c0d..83d51412`): achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | Corrigir a ao vivo gravava a hora em dobro, no dia do relógio da tela | Toda ação sobre ela é recusada: "ainda está sendo medida". Sai junto a correção em partes, que não era atômica |
| 2 | Depois de corrigida ou substituída a ao vivo, a presença parava | A captura solta a linha que deixou de estar ao vivo (`captura-linha.ts`) e abre outra |
| 3 | "O meu substitui" trocava a captura inteira sem dizer quanto, e o lote dava o item por confirmado | `lancar` e `lancamento.duplicar` respondem `minutos_que_saem` e `minutos_que_entram`; o item substituído por lançamento fica aberto. A tela ainda não mostra os minutos |
| 4 | Oito traduções trocadas passavam no teste | Um caso com hora confirmada no caminho para cada `manter`; `tarefa_id`, `descricao` e a pausa "até religar" conferidos na linha |
| 5 | Substituía captura confirmada que a tela ainda não tinha | `capturas_vistas` |
| 6 | Repetir a ciência trocava a data do aceite | Fica a primeira da versão; o evento registra a repetição |
| 7 | O aviso do lote trazia só o primeiro motivo | Todos, sem repetir |

O "não era esta" que vem da ficha da tarefa (S04) é recusado do mesmo jeito, e a pessoa lê o aviso. A ficha, porém, já terá dito "Sessão corrigida: confirme no Timesheet": o texto é da S04.

**Fora do meu alcance:** a recusa que só o servidor conhece chega ao adaptador, que relê o escritório, mas nenhuma tela assina `aoErro` do banco: a pessoa vê o dado voltar e a mensagem fica no console. É da casca do app (todos os módulos).

Leitura nova: `timesheet.listar_pulsos` (os tempos nos portais de "Meu tempo"), com o recorte das outras leituras do tempo: a pessoa, o Gestor da equipe que gere e o Administrador. Entra no aquecimento do adaptador (`LISTA_DA_TABELA`), que pede só os de quem está na tela; o app do cliente não a pede. Usa o índice que já existia (18 ms com 25 mil pulsos de uma pessoa). O `s06` retira `pulso_portal` da resposta da sincronização (como fora da demonstração) e confere que "Meu tempo" mostra os portais; sem a leitura, a checagem falha.

### Ordem das travas na escrita genérica e conferência do vínculo

| Achado | O que foi feito |
| --- | --- |
| `sessoes.decidirContestacao` pela operação genérica grava sem a trava da pessoa (409 de vez em quando) | Confirmado. Valia para todo `sessoes.*` e `itensConfirmacao.*` e para a gravação por linhas nas duas tabelas (só a demonstração aceita essas portas; as ferramentas `timesheet.*` já travavam). Agora a própria pessoa e os donos do que o comando cita são travados, em ordem, antes de carregar qualquer linha; `sessoes.reconstruir` trava todos, porque reescreve o período de todo mundo |
| `vincular_dispositivo` ignora `validarApenas` e grava | A conferência só lê o código: não o gasta, não revoga navegador e não cria dispositivo |

Testes em `servidor/test/timesheet-travas.test.ts`: cada um faz o que a derivação faz (pessoa, marca do dia, linhas) com o pedido disparado no meio e exige que ele espere **pela pessoa**. Sem o conserto, os cinco casos falham (409 nas ordens de trava; a conferência grava).

### Uma ordem de travas só (`sessao_trabalho`, `item_confirmacao`, `derivacao_pendente`)

A ordem: **trava de fechar** (só o fechamento e a reconstrução) → **pessoa** (mais de uma, na ordem do banco) → **linhas** dela → **mês** (o gatilho pega compartilhada; só o fechamento pega exclusiva) → **cadeia** do escritório → **marca do dia**, no commit. A derivação pega a marca antes das linhas; isso só é seguro porque quem trava linha de uma pessoa o faz com a trava dela e só pede a marca no commit.

| Caminho | Ordem que segue |
| --- | --- |
| Derivação do relógio, por pessoa (`derivarPendentes`) | pessoa → marcas dela → sessões e itens dela |
| Derivação de integrante | `integrante:<id>` → marcas dele → sessões dele |
| Limpeza do relógio (`limparTimesheet`) | donos dos itens a vencer → itens |
| `timesheet.confirmar_lote`, `marcar`, e `confirmar`/`descartar` de item | donos dos itens → itens → sessões dos dias → cadeia → marca |
| `timesheet.confirmar`/`descartar` de sessão, `contestar`, `decidir_contestacao`, `revisar_anomalia`, `cronometro.parar` | dono da sessão → sessões do dia → cadeia → marca |
| `timesheet.atribuir_artefato` | quem recebe e dono atual → item |
| `timesheet.nao_era_esta` | quem pede e dono da sessão → sessões → itens |
| `timesheet.lancar`, `lancamento.editar`, `lancamento.duplicar` | a própria pessoa → sessões → cadeia → marca |
| `timesheet.fechar_mes` | trava de fechar → pessoas com marca no mês e donas de cronômetro esquecido → marcas → linhas (derivação) → mês (exclusiva) → encerra os esquecidos → cadeia |
| `timesheet.reconstruir` de uma pessoa | trava de fechar → pessoa → itens a vencer → derivação → cadeia → marca |
| `timesheet.reconstruir` do escritório | trava de fechar → todas as pessoas que vai marcar e as donas dos itens a vencer → itens → cadeia → marcas, por pessoa e dia |
| Sinal de presença e pulsos da extensão | pessoa → marcas, em ordem de dia |
| Genéricas `sessoes.*`, `itensConfirmacao.*` e gravação por linhas (só demonstração) | a própria pessoa e os donos citados → linhas → cadeia → marca |
| Gatilhos de `evento` e `execucao` (qualquer ação) | cadeia → marca, no commit |
| Restaurar a demonstração (`semearEscritorio`) | todas as pessoas e integrantes, os que há e os da semente → exclusão em cascata → inserções → cadeia → marca |

| Impasse achado | O que foi feito |
| --- | --- |
| Lote do `s06` contra o relógio (rodada da BE-SYNC): no `backend` a tela manda `itensConfirmacao.confirmarLote` pela operação genérica, que travava o item sem a pessoa | A trava da genérica (seção acima). O caso "o relógio começa primeiro" dessa operação falha sem ela |
| Gravar no próprio tempo contra qualquer outra ação da mesma pessoa: um lado marcava o dia e pedia a cadeia, o outro o contrário | Migração `20261223130001_e7a_travas_marca_no_fim.sql`: os três gatilhos `timesheet_pendente` viram gatilhos de restrição adiados |
| Reconstrução do escritório, mesmo ciclo (grava a marca direto) | Trava a cadeia antes das marcas |
| Fechamento contra reconstrução: um apagava a marca e pedia a cadeia no fim, a outra trancava a cadeia e esperava a marca | A reconstrução pega a trava do fechamento antes de tudo |
| Relógio que refaz a véspera (marca no commit) contra reconstrução do escritório | A reconstrução trava as pessoas que vai marcar, antes da cadeia, e só marca quem travou |
| Limpeza vencia itens sem a pessoa; fechamento encerrava cronômetro de conta desativada sem a pessoa | As duas travam antes; o fechamento também deixa de encerrar quando vai responder que ainda calcula |
| Sinal de presença e pulsos marcavam sem a pessoa | Travam. Custo: o sinal espera enquanto o relógio deriva aquela pessoa |

Custo: enquanto a reconstrução do escritório roda (um pedido), quem grava tempo ou manda sinal das pessoas do período espera por ela; uma reconstrução de uma pessoa espera o fechamento ou a reconstrução em andamento.

**Limites conhecidos, sem mudança agora:**

- O `statement_timeout` não corta gatilho adiado: um commit com 27 mil marcas da mesma pessoa e dia levou 12 s (medida da leitura independente). Nenhum caminho de hoje chega perto; uma importação futura grava em lotes.
- Dois impasses que já existiam continuam (o banco recusa um dos lados, "tente de novo"): ação comum que trava a linha de `escritorio` contra o relógio da mesma pessoa; e o de três no dia 1º (fechamento, relógio e ação da pessoa).

**Teste de outra trilha tocado:** `pacotes/cofre/testes/seguranca.test.ts` (BE-E4A), o caso "com o Timesheet". Ele provava que o mês fechado vale para `api_executor` e `worker_executor` inserindo `custo_hora` no mês fechado, que hoje passa por decisão. Passa a provar com `update` e `delete` de `custo_hora` e com inserção, mudança e exclusão em `sessao_trabalho`, e registra que a definição nova entra.

**Restaurar a demonstração:** `semearEscritorio` (`servidor/src/banco/semear.ts`, arquivo da fundação, a pedido da coordenação) trava as pessoas e os integrantes, os que há e os da semente, antes de tudo, e o relógio passa a travar também o integrante. Há teste nas duas ordens. A repetição da rota no impasse vem com a leva 3 (#86).

**Fechamento:** deriva no próprio pedido até 60 dias pendentes (eram 200, cerca de 19 s), por proposta da BE-SYNC: acima disso responde que ainda está calculando e o relógio termina.

**Proposta, não feita: a semente não deveria marcar dia.** Depois de restaurar há 55 marcas; o relógio não cria nem muda sessão, mas cria 184 itens de confirmação sobre os 44 da semente. Isso já acontecia antes (a marca era imediata). Proposta: no fim de `semearEscritorio`, `set constraints all immediate` e apagar as marcas do escritório.

**As genéricas e onde cada uma trava.** Nenhuma operação `sessoes.*` ou `itensConfirmacao.*` tinha preparação própria no `backend`; todas recebem a mesma (`travarDonos`, em `servidor/src/timesheet.ts`), chamada pelo executor dentro da transação e **antes de carregar qualquer linha**. Ela trava a própria pessoa e os donos das sessões e dos itens citados nos argumentos; `sessoes.reconstruir` trava todas. São elas:

- `sessoes.`: `abrirAoVivo`, `arquivar`, `atualizar`, `confirmar`, `contestar`, `corrigir`, `criar`, `decidirContestacao`, `desarquivar`, `descartar`, `desfazerCriacao`, `duplicarManual`, `editarManual`, `estender`, `excluir`, `fecharAoVivo`, `lancarManual`, `mover`, `pararCronometro`, `reconstruir`, `reordenar`, `reverter`, `revisarAnomalia`, `sobrepostas`, `substituir`;
- `itensConfirmacao.`: `arquivar`, `atribuir`, `atualizar`, `confirmar`, `confirmarLote`, `criar`, `desarquivar`, `descartar`, `desfazerCriacao`, `excluir`, `marcar`, `mover`, `reordenar`, `reverter`.

A gravação por linhas trava do mesmo jeito (`prepararLinhasDoTimesheet`). `timesheet-travas.test.ts` confere que nenhuma genérica das duas famílias fica sem preparação.

Testes em `servidor/test/timesheet-travas-relogio.test.ts`: a derivação do relógio de verdade contra o lote (ferramenta e genérica) e contra o lançamento manual, **nas duas ordens**; um evento qualquer no meio do lançamento e da reconstrução; limpeza, fechamento e sinal. Tirando cada conserto, o caso dele falha.

### Junção com a leva 2 (`backend` d7025fc4)

- **Tela do módulo:** o mapa virou `traducao/timesheet.ts`, com a linha em `MODULOS`, e `CASOS` ganhou o primeiro arquivo de casos. A remoção do envelope `heild_tela` na rota direta saiu: a fundação tira num lugar só.
- **Sincronização:** a linha provisória que o servidor não devolveu sai com `versao: 0`; o `porId` respeita `limpo` e continua guardando o que a fotografia traz (`pulso_portal`).
- **Recusa:** o texto para a pessoa é o da fundação (`recusa.ts`); o que o lote pula diz quantos itens e o porquê, sem afirmar que nada foi gravado dos demais.
- **Restauração:** a migração da fundação troca, sozinha, a marca antiga no gatilho de mês fechado deste módulo (conferido num banco recém-migrado). As migrações daqui não mudaram por isso.
- **No que é da BE-SYNC (acréscimos):** `modulos.ts` ganhou `semLinha` e `cache` (o que a tradução do exemplo lê); a bancada passou a achar por `onde` a linha que nasce no servidor e a comparar só as chaves citadas de um campo JSON; `traducao-modulos.test.ts` usa o `cache`, põe a operação de mentira **na frente** e prova "sem tradução" com `pulsos.criar`, porque agora há um módulo de verdade em `MODULOS`.

### Junção com o #65 (`backend` 1e1bd11d)

- À mão só os contratos (`ferramentas.json`, `openapi.json`), gerados de novo pelo script.
- A migração `20261223120000_e4a` reescreve `marcar_dia_da_sessao` e `recusar_competencia_fechada` a partir da definição que está no banco: a troca da marca de restauração da leva 2 se mantém, e as travas passam a valer também para `worker_executor`.
- Nenhuma genérica `sessoes.*` ou `itensConfirmacao.*` tinha `preparar` próprio (conferido de novo aqui): as 39 recebem a que trava.
- As duas migrações novas passaram a `20261223130000` e `20261223130001`, depois das que o `backend` já aplicou: a ordem é a mesma em banco novo e em banco já migrado. Regra para as próximas: carimbo posterior à última do `backend`.
- **Marca que falha no commit** (os gatilhos são adiados): a escrita inteira se desfaz e a resposta é 503 `SERVICO_INDISPONIVEL`, "Outra gravação acontecia ao mesmo tempo: tente de novo". Há teste.
- **Quem lê `derivacao_pendente` na transação em que escreve:** o fechamento do mês lê e apaga as marcas antes de qualquer escrita sua que marque dia, e não relê; a reconstrução insere as marcas direto; o relógio apaga e não relê. Nenhum caminho depende de ver a marca do gatilho antes do commit.

### Rótulo da pausa da extensão

`extensao.pausar` gravava "30 minutos" e "até religar"; a tela escreve "pausada por 30 min" e "até eu religar". Depois da releitura, "Meu tempo" mostrava "pausada 30 minutos". O servidor passou a gravar os rótulos da tela. Apareceu com a porta genérica fechada, em que a releitura chega antes (S06-A45).

### Testes que dependiam da hora ou da data

Varridos com o relógio do Node e do Postgres deslocado (14 momentos: almoço, virada do dia, do mês e do ano). Três testes mudaram, todos vindos do #66, sem tocar em código de produção:

| Teste | O que dependia do relógio | Como ficou |
| --- | --- | --- |
| `timesheet-derivacao`, "o relógio de um passo demorado…" | trabalho em "agora + 2 a 8 min": falhava das 12h às 13h | começo do passo injetado, às 9h da véspera |
| `timesheet-horas`, "cada corte volta só no trecho que cortou" | `dia(36)` e `dia(44)` contam para trás de hoje e, a partir de 24/12, caíam no dia fixo da semente | sai o tempo da semente dos usuários do arquivo |
| `timesheet-api`, "o mês fechado vira fotografia…" | novembro de 2026 fixo saía dos 90 dias da reconstrução (01/02/2027) | o mês passado |

### Vínculo de setor arquivado

As consultas do módulo que listam a equipe de um setor passaram a ignorar o vínculo arquivado (`arquivado_em`), além do encerrado (`vigente_ate`), com teste. Dependiam disso:

- os relatórios de cobertura e de integrantes (quem aparece na equipe);
- o que o Gestor lê das linhas sem setor, ausência e pulsos, na sincronização e nas leituras;
- registrar e cancelar ausência pelo Gestor;
- o setor que a derivação e o lançamento atribuem à pessoa, que decide qual Gestor lê o tempo novo.

**Fora do módulo:** o perfil da conta (`contaParaTela`, em `app/src/nucleo/mapeadores`) também não olhava `arquivado_em`; a leva 2 da BE-SYNC passa a ignorar o arquivado. `pacotes/processos/src/contexto.ts` já filtrava.

### Custo-hora com vigência em mês fechado

Decisão da coordenação: `custo_hora.definir` aceita. A fotografia do mês (`fechamento_timesheet`) guarda o custo-hora que usou, e relatório de mês fechado lê só a fotografia; muda o que está aberto. O evento diz quem definiu e desde que mês vale ("…definiu o custo-hora do escritório, com vigência desde 2026-09"), sem o valor. A migração `20261222140000_e7a_vigencia_custo_hora.sql` tira a inclusão do gatilho `competencia_fechada` de `custo_hora`; alterar ou apagar a definição de um mês fechado segue recusado. Prova em `timesheet-tela.test.ts`: rentabilidade e fotografia iguais antes e depois de duas definições novas.

### Roteiros `s06` e `s06b` no modo `api`

Passam inteiros nos dois modos (números na descrição do PR). Com `HEILD_PORTA_GENERICA_FECHADA=1` (o app só tem o login da demonstração), todas as checagens do Timesheet passam e os dois roteiros **param no último passo**, "Resetar o ambiente": o motor simulado do app (`app/src/ambiente/loja.tsx`) grava `item_fila` e `mensagem_integrante` ao abrir, a porta fechada recusa, e o aviso "Não foi gravado" (leva 2) cobre o botão. Não é do Timesheet; está em "O que falta" da BE-SYNC.

Dois ajustes de roteiro vieram com o mapa da tela ligado:

| Roteiro | O que era | Ajuste |
| --- | --- | --- |
| `s06`, "não era esta" (S06-A22) | o clique caía na sessão que a captura acabou de abrir, que só existe na tela: com o servidor ela é recusada, como a leitura do delta pediu | no modo `api`, o roteiro confere a recusa (nenhum item) e repete sobre a sessão que o servidor conhece |
| `api-tela-ligada` (BE-SYNC), pausar e religar | esperava a chamada pela operação genérica (`vinculosExtensao`) | reconhece também `POST /v1/ferramentas/extensao.pausar`, que é o que a tela manda agora |

As três que falhavam antes:

| Checagem | O que era | Ajuste |
| --- | --- | --- |
| `s06` custo-hora | vigência em mês fechado | servidor (acima) |
| `s06b` "lançar de novo o de ontem" | o roteiro copiava um lançamento para ontem e repetia por cima do original; o servidor não conta a hora duas vezes | **roteiro** (proposta): a cópia vai para um horário livre antes de repetir |
| `s06b` "cronômetro conta" | a tela media do dia fixo da demonstração um início com a data real, e o intervalo de um segundo recomeçava a cada render | **tela** (proposta): só o cálculo e a dependência do efeito, em `lancamento.tsx` |

A sessão "ao vivo" que a tela abre é só dela: ao servidor vai o sinal de presença, e a sessão de verdade sai da derivação. Até recarregar, as duas podem aparecer juntas.

O que só o laboratório da extensão grava (`sessoes.atualizar`, os pulsos e os itens de portal e de conflito) não tem ferramenta: é simulação e segue por `/v1/operacoes`, aberta só na demonstração.

Mudanças que a tela precisa tratar: `timesheet.confirmar_lote` devolve `recusados` (com `encerrado: true` o item só se encerrou, porque o tempo já estava resolvido, e o adaptador não avisa erro); `timesheet.fechar_mes` pode pedir `sem_estimadas`; `timesheet.lancamento.editar` aceita `sobreposicao`; a rentabilidade pode vir com `custo` e `margem` nulos e `faixa_margem`; a sincronização traz só a janela recente; a ausência de colega chega inteira só a quem gere o setor; aos demais, como `ausente`.

Da sexta revisão, **para o encaixe das telas do Timesheet**: a sessão ajustada pelo Gestor aparecia como "recusada por…", sem falar do ajuste; a tela agora mostra `contestacao.ajuste` (e `contestacao.volta`, quando um descarte foi desfeito depois da recusa). Sessão estimada não se contesta. `timesheet.lancar` por cima de sessão que começou em mês fechado responde `COMPETENCIA_FECHADA` com a hora a partir da qual dá para lançar.

Da quinta revisão: `contestacao` pode vir com `anteriores[]`, `ajuste` e `so_gestor`; uma sessão ajustada continua com `status: 'recusada'` (o pedido foi recusado) e a tela deve mostrar também o `ajuste`. `decidir_contestacao` numa sessão já ajustada exige `ajuste`.

Da quarta revisão: `timesheet.cronometro.parar` pode devolver o cronômetro dividido em mais de uma linha (o trecho em disputa sai); descartar ou mover um lançamento pode fazer reaparecer a captura que ele cobria; `decidir_contestacao` também revê descarte recusado.

Da terceira revisão:

- `sobreposicao: 'manter'` não soma as duas: a capturada deixa de contar no trecho coberto. O texto da escolha na tela precisa dizer isso.
- Sessão com contestação recusada: o Gestor corrige com `timesheet.decidir_contestacao` `{sessao_id, aceita: true, ajuste: {cliente_id?, atividade_id?, inicio?, fim?}}`. A tela de hoje não tem esse botão.
- A sincronização traz a ausência de colega como `{usuario_id, inicio, fim, tipo: 'ausente'}`, sem o resto. O recorte de leitura no navegador não pode descartar essas linhas.
- `extensao.portal.pedir` e `.configurar` recusam domínio fora da regra (400).

Da segunda revisão, **a tela de hoje não manda** e precisa passar a mandar: a escolha `sobreposicao` em `timesheet.confirmar` e em `timesheet.cronometro.parar` (a ferramenta recusa e diz qual escolha cabe); `motivo` em `timesheet.revisar_anomalia` quando descarta a sessão de outra pessoa; `ausencia.cancelar` para arquivar. Na rentabilidade de quem não vê custo, `honorario` e `variaveis` não vêm. A pessoa contesta o descarte do Gestor por `timesheet.contestar`.

Em `app/`, além da migração, há a entrada `timesheet.lancar` no catálogo de permissões, as regras de leitura em `leitura.ts` e o valor `extensao` no tipo de origem. Todas as chamadas são `POST /v1/ferramentas/{nome}`; os esquemas estão em `GET /v1/ferramentas` e `servidor/contratos/`.

| Na tela (repositório ou serviço) | Chamar |
| --- | --- |
| `sessoes.confirmar`, `sessoes.corrigir`, `itensConfirmacao.confirmar` | `timesheet.confirmar` (`sessao_id` ou `item_id` com o `periodo` lido; o da sessão inclui `cliente_id` e `atividade_id`; `partes` corrige ou divide) |
| `itensConfirmacao.confirmarLote`, `.marcar`, `.atribuir` | `timesheet.confirmar_lote` (com `periodos`), `.marcar`, `.atribuir_artefato` |
| `sessoes.descartar`, `itensConfirmacao.descartar` | `timesheet.descartar` (no item, com o `periodo` lido) |
| `sessoes.contestar`, `.decidirContestacao`, `.revisarAnomalia` | `timesheet.contestar`, `.decidir_contestacao`, `.revisar_anomalia` |
| `sessoes.lancarManual`, `.editarManual`, `.duplicarManual`, `.pararCronometro`, `sessoes.criar` (classificar intervalo) | `timesheet.lancar`, `.lancamento.editar`, `.lancamento.duplicar`, `.cronometro.parar` |
| `sessoes.reconstruir` | `timesheet.reconstruir` (do escritório inteiro, só agenda) |
| Leitura dos pulsos | `timesheet.listar_pulsos` |
| `sessoes.abrirAoVivo`, `.estender`, `.fecharAoVivo` (`captura.tsx`) | **Desligar no modo `api`** e mandar `atividade.pulso` (`tela`, `cliente_id?`, `tarefa_id?`), no máximo 1 por minuto, com ação nos últimos 60 s |
| `itensConfirmacao.criar` | `timesheet.nao_era_esta` para o "Não era esta"; os outros tipos saem da derivação |
| `ausencias.criar`, `ausencias.atualizar`/arquivar | `ausencia.registrar`, `ausencia.cancelar` |
| `custosHora.criar` | `custo_hora.definir` |
| `duracoesPadrao.atualizar`, ajustes do módulo | `timesheet.configurar` (e `timesheet.calibrar`) |
| `equivalencias.atualizar`, `conectoresCore.*` | `core.equivalencia`, `core.conectar` |
| `portaisExtensao.*` | `extensao.portal.pedir`, `extensao.portal.configurar` |
| `vinculosExtensao.*` (vincular, pausar) | página `extensao/vincular`: `extensao.vincular` `{termo_versao, navegador}` → `{codigo}`, mandado à extensão; `extensao.pausar`; `extensao.dispositivos`; `extensao.revogar` |
| **"Sair" da plataforma** | `extensao.revogar` sem `dispositivo_id` (o Supabase encerra a sessão no navegador, e o servidor não fica sabendo) |
| Ciência da captura de downloads | `extensao.captura.consentir` `{termo_versao: "1", aceita}` |
| Fechar o mês | `timesheet.fechar_mes` |
| Abas Equipe e Rentabilidade | `timesheet.relatorio.cobertura`, `.rentabilidade`, `.integrantes`; `timesheet.exportar_proprio` e `.exportar` |

## Rentabilidade de mês fechado (depois do #83)

A tela multiplicava as horas do mês fechado pelo custo-hora vigente, e definir um custo novo mudava a margem de um mês já fechado. Com a autorização da coordenação para mexer em `app/src/telas/timesheet`:

- Mês fechado usa o `custo_hora` da fotografia; mês aberto, o vigente (`rentabilidadeDe`). O detalhe e a gaveta de reajuste mostram o custo-hora que entrou na conta, e não mostram um quando há um por pacote e a linha junta os dois (mês fechado ou aberto).
- Testes: `servidor/test/timesheet-tela-rentabilidade.test.ts` e o caso S06-A40 do `app/scripts/s06-timesheet.cjs`, nos modos local e api.
- O wireframe publicado tem a mesma conta (`rentabilidadeDe` com `custoAtual`); não mexi nele.

O que a BE-E7B (`custo_hora.apurar`, Financeiro) conta do Timesheet: a fotografia (`fechamento_timesheet`) não muda por porta da API (só o restaurar da demonstração apaga tudo) e o mês não se reabre.

**Custo-hora usado não muda** (migração `20261223200000_e7a_custo_hora_usado.sql`, decisão da coordenação): `update` e `delete` de `custo_hora` são recusados (`COMPETENCIA_FECHADA`) quando há mês fechado igual ou posterior ao da definição, para a API e o worker. A recusa diz a partir de quando definir a nova; `custo_hora.definir` só cria e não muda. A alteração espera o fechamento em andamento. A tela não oferece editar nem apagar custo-hora. O `criado_em` mandado pelo cliente numa definição nova é ignorado.

- Testes: `servidor/test/timesheet-custo-usado.test.ts` e os dois papéis em `pacotes/cofre/testes/seguranca.test.ts`.
- `custo_hora.apurar` (BE-E7B, #64) ainda não está no `backend`: a regressão dele sobre mês fechado fica no PR dela. Aqui está coberta a de `timesheet.relatorio.rentabilidade`.
- **Na nuvem:** não aplicada; é do dono. Antes, para saber o que já gravado passa a ficar travado (gatilho não valida dado existente, a migração não falha por isso):

  ```sql
  select c.escritorio_id, c.id, c.competencia, c.criado_em from custo_hora c
  where exists (select 1 from fechamento_timesheet f where f.escritorio_id = c.escritorio_id and f.competencia >= c.competencia)
  order by 1, 3, 4;
  ```

## "Sem registro" em dobro e o relógio do dia passado (depois do #88)

A BE-E6 viu o `s06-timesheet` parar no "Classificar". Duas causas, na derivação:

| Causa | O que foi feito |
|---|---|
| O relógio: "dia passado" era comparado com o relógio do processo, e o dia da demonstração (18/11/2026) já passou. Bastava o relógio da derivação rodar no meio do roteiro | `hojeDoTimesheet` (`base.ts`): na demonstração o dia de referência é o `HOJE_TS` da tela; fora dela, o relógio. Vale na derivação (relógio, fechar, reconstruir) e na cobertura |
| O item em dobro: os itens só se comparavam por `chave_derivacao`; o item da semente (sem chave) ou de outro tipo não era visto | O "sem registro" desconta o que outro item aberto já pergunta e o que já foi respondido (ver "O invariante das perguntas") |
| Garantia no banco | `20261224120000_e7a_sem_registro_uma_vez.sql`: restrição de exclusão (pessoa e intervalo) entre `buraco` e `sem_pista` abertos, adiada até o fim da transação. Antes, vence as repetidas abertas já gravadas (fica a marcada pela pessoa; depois, a que não veio da derivação) e a aberta que outra já respondida cobre; vencem como `recalculado` e soltam a chave. Confirmado e descartado não mudam |

**O contador de pendências que faltava** (também medido pela BE-E6) é o mesmo relógio em outro ponto. Os itens da semente vencem de 20 a 26/11, e a limpeza (no primeiro passo do relógio do servidor e a cada hora) e o "reconstruir" comparavam o prazo com o relógio real: venciam todos os pendentes. Na tela, com o passo caindo entre o "resetar" e a leitura das abas: aba sem número, "0 pendentes", 6 itens `expirado` no banco, e continuava assim 8 s depois (30 s numa medida anterior). `agoraDoTimesheet` (`base.ts`) passa o prazo para o relógio da demonstração, na limpeza, no reconstruir e na criação do item; com ele, a mesma medida traz o número `6`. Não é só do roteiro: qualquer demonstração com o servidor rodando perdia os itens da semente no primeiro passo. Os que já tiverem vencido só voltam regravando a semente.

**Horas não dobravam:** a segunda confirmação do mesmo intervalo é recusada (o confirmado não se sobrepõe, regra e restrição). O dano era a pergunta repetida, o item que ficava aberto depois de respondido e, com `substituir`, a segunda resposta apagar a primeira.

O banco só garante o par "sem registro" com "sem registro". O desconto contra os outros tipos (portal, artefato, sessão longa) é da derivação, sob a trava da pessoa: uma restrição ali recusaria o item que a própria pessoa cria por cima.

Acréscimo fora da pasta: uma linha em `pacotes/dominio/src/index.ts` (exporta `HOJE_TS`). Teste: `servidor/test/timesheet-lacunas.test.ts`. Dois testes antigos montavam duas perguntas "sem registro" no mesmo horário (`timesheet-api` e `timesheet-travas-relogio`): a montagem mudou, as afirmações não. Nuvem: aplicar a migração nova no HEILD-BACKEND (não apliquei).

## Item que vence com a tela aberta

Decisão da coordenação: não some calado. Medido no navegador, modo `api`, mudando o item direto no banco (o caminho até a tela é o mesmo do relógio: a mudança chega pela sincronização).

| Situação | O que a pessoa vê |
|---|---|
| Parada em Confirmações e um item vence | O item sai da lista e a tela avisa uma vez: "1 item venceu e saiu da lista: passaram os 7 dias" (ou "2 itens venceram e saíram da lista: ..."). O que já chegou vencido não avisa |
| Confirma um item que já venceu (correção aberta) | "Este item venceu: passaram os 7 dias." |
| O item saiu porque o período foi recalculado | Sem aviso de 7 dias; a resposta atrasada recebe "O período foi recalculado: veja a pergunta nova." quando há pergunta aberta sobre aquele horário, e "... esta pergunta saiu da lista." quando não há. O item não conta como "expirado em 7 dias" |
| O item cresceu ou encolheu no lugar e a resposta veio do que a tela mostrava antes | "O período mudou: veja a pergunta de novo." Nada é gravado |
| "Não era trabalho" antes de a mudança chegar | Quem decide é o servidor. Aparece o aviso otimista ("Fora da contagem") e, em seguida, "Não foi gravado: Este item venceu: ..." ou "... já foi confirmado: o tempo segue contando." A linha volta a mostrar o que valeu |

## A resposta vale para o que foi lido

A mesma regra dos cartões, no item **e na própria sessão**.

- **Item:** `timesheet.confirmar` e `timesheet.descartar` com `item_id` levam `periodo` (`inicio` e `fim` como a tela os mostrou); `timesheet.confirmar_lote` leva `periodos` por item. Por `/v1/operacoes`, `itensConfirmacao.confirmar`, `.descartar` e `.confirmarLote` levam o mesmo nas opções. A pergunta marcada para o lote que **cresce** volta a "pendente".
- **Sessão:** `timesheet.confirmar` (inteira ou em partes), `timesheet.descartar` e `timesheet.contestar` com `sessao_id` levam no `periodo` o que foi lido na sessão: `inicio`, `fim`, `cliente_id` e `atividade_id` (os dois últimos podem ser nulos); `sessoes.confirmar`, `.corrigir`, `.descartar` e `.contestar`, o mesmo nas opções. Recusas: "O horário da sessão mudou: veja a sessão de novo." e "O cliente ou a atividade da sessão mudou: veja a sessão de novo." Cliente e atividade não têm folga.
- Sem isso, a resposta é recusada. As telas mandam o que estavam mostrando, inclusive a gaveta aberta antes da mudança.

**Folga de 5 minutos, só no fim** (decisão da coordenação). A sessão capturada, ou a que segue contando, anda a cada pulso: exigir o instante exato recusaria quase toda resposta. O **fim** pode mudar até 5 minutos, menos que os 10 a partir dos quais se pergunta; o início não tem folga (só muda com sinal atrasado, e a pessoa precisa ver), e o lançamento encerrado, que só muda quando ela o edita, também não. Pior caso: 5 minutos que a pessoa não viu entram (confirmar) ou saem (descartar), porque a resposta grava a sessão como está no servidor. Não acumula: a resposta encerra a sessão, e cada uma se compara com o que ela mesma leva. A mesma medida vale para o item ligado a sessão (`nao_era_esta`, `sessao_longa`, `conflito`): se a sessão mudou mais que isso, **para mais ou para menos**, o item recusa ("... A sessão dela mudou de horário: responda na própria sessão.") e a resposta pela sessão fecha o item.

**Lançamento trocado.** A edição que troca o cliente, a atividade ou a tarefa de um lançamento aposenta a pergunta aberta sobre ele (`resultado = 'recalculado'`): respondida depois, ela desfaria a troca sem aviso. A resposta atrasada recebe "O período foi recalculado: esta pergunta saiu da lista." Se a mesma edição muda o horário, vale a regra do horário (abaixo): a resposta é recusada e o que sobrou do horário antigo volta a ser perguntado. Editar só a descrição não mexe na pergunta.

**Cronômetro rodando.** "Não era esta" e o pedido de correção sobre ele são recusados ("O cronômetro ainda conta: só se pergunta sobre ele depois que parar."): o horário só existe quando ele para, e o item sairia sem aviso.

**Lote.** No aplicativo, o item recusado fica de fora e os outros vão; o aviso diz quantos ficaram. Todos recusados, aparece a recusa.

A pergunta sobre um **lançamento** cujo horário a pessoa mudou sai da lista como recalculada; o que sobrou do horário antigo volta como "sem registro". Pedir correção (`revisar_anomalia`, "corrigida") sobre sessão com contestação recusada é recusado: o item não se confirmaria nem se descartaria; a correção sai por `decidir_contestacao`, aceitando de novo com o ajuste.

**Para publicar:** `periodo` obrigatório é mudança de contrato. O app e o servidor vão juntos na mesma publicação: app antigo contra servidor novo tem recusada toda resposta de item e de sessão. Quem chama as ferramentas por fora (assistente, integração) precisa mandar o campo.

### Limites conhecidos

- Dentro da folga, "não era trabalho" e confirmar levam até 5 minutos que a tela ainda não mostrava.
- Salvar o formulário de um lançamento aberto antes de outra edição grava por cima dela: a edição não leva o que foi lido (é edição, não resposta a pergunta).
- As decisões do Gestor (`decidir_contestacao`, `revisar_anomalia`) e a contestação de um descarte não levam `periodo`: a primeira e a segunda valem pela sessão como está no servidor, e o descarte contestado já não muda.
- No modo `api`, o aviso do lote conta o que a tela já sabia recusar; o que o servidor recusar além disso chega pelo aviso de recusados.

## Descartar só a pergunta aberta

`timesheet.descartar` aceitava item já confirmado (ou vencido): o item passava a "não era trabalho" com a sessão confirmada ainda contando. Agora só `pendente` e `marcado` se descartam, e a recusa diz o estado (`exigirItemAberto`, ao lado do repositório, que a confirmação também usa). Recusa também quando o tempo já foi confirmado direto na sessão do item. Quando a sessão do item foi trocada por lançamento ou recálculo, o descarte continua valendo: é o que o aplicativo manda fazer com esse item.

**Estado misto já gravado.** A semente não cria nenhum (só o uso cria). A migração devolve a `confirmado` o item `descartado` cuja sessão (ou quem a substituiu) segue viva e confirmada; nenhuma hora muda. No HEILD-BACKEND não consultei; para contar antes de aplicar:

```sql
select i.escritorio_id, i.id from item_confirmacao i
join sessao_trabalho s on s.escritorio_id = i.escritorio_id and s.id = i.sessao_id
where i.situacao = 'descartado' and s.confianca = 'confirmada' and s.substituida_por is distinct from 'descartada';
-- A migração ainda segue a cadeia de substituição e pula mês fechado: pode acertar menos do que isto.
```

O item descartado depois de a **sessão** ser confirmada (sem passar pelo item) não guarda `sessao_id`, não entra nessa conta e a migração não o muda.

**Hora confirmada não sai pelo item.** Item aberto ligado a sessão confirmada ou contestada (o "não era esta" sobre ela) recusa o descarte: "Este tempo já está confirmado: para mudar, corrija o item ou conteste a sessão."

**A sessão resolvida fecha a pergunta** (decisão da coordenação). Nenhuma hora muda por causa do fechamento.

| O que aconteceu com a sessão | O item aberto ligado a ela |
| --- | --- |
| Confirmada, corrigida ou contestação aceita | `confirmado`, "confirmado pela sessão", com o `sessao_id` novo |
| Descartada ("não era trabalho", anomalia descartada) | `descartado`, "descartado na sessão" |
| Contestação recusada | `confirmado`, "mantido pela gestão: <motivo>" |

## O invariante das perguntas

**Cada minuto de um dia que já passou, dentro dos 7 dias, está em uma destas situações: coberto por uma sessão; respondido por uma pessoa (confirmado ou "não era trabalho"); ou debaixo de exatamente uma pergunta aberta.** Vencido por recálculo não é resposta. Minuto respondido não volta a ser perguntado; minuto sem resposta não fica órfão.

Como a derivação cumpre:

- A pergunta "sem registro" **encolhe ou cresce no lugar** (mesmo item, mesmo prazo). Não há vencer um item e torcer para o substituto entrar.
- Resposta é: "não era trabalho" em item de qualquer tipo ou na sessão; "sem registro" confirmado; e item vencido no prazo. Confirmar um item **com pista de atividade** (portal e os demais) vale pelas partes confirmadas, que viram sessão: o resto volta a ser perguntado. No portal, volta como portal; nos outros não há o que derivar de novo, e o que sobrar na jornada aparece como "sem registro".
- Item que sai por recálculo leva `resultado = 'recalculado'` e solta a chave; o mesmo começo pode ser perguntado de novo.
- O resto de uma pergunta que já existia (inclusive de item com pista confirmado em parte, portal ou não) entra mesmo com o dia no teto (`itens_dia`) e herda o prazo dela.

O que fica de fora, por regra:

| Caso | Por quê |
| --- | --- |
| Menos de 10 minutos seguidos sem nada não se pergunta (no portal, menos de 5) | Regra do 05, já existia |
| O teto do dia vale para pergunta **nova**. Lançamento que cobria só parte de uma pergunta e é apagado: se o que ele soltou não foi perguntado antes, fica sujeito ao teto. Lançamento que cobria a pergunta inteira e é apagado: ela volta mesmo com o teto cheio (com teto 1 podem ficar 2 abertas). Nenhum minuto já perguntado some | O teto é do 05 ("no máximo 8 por dia"); a segunda metade é o que o código faz: a pergunta retirada ainda no prazo é reconhecida como a mesma |
| Lançamento manual apagado não é resposta: o tempo volta a ser perguntado. Sessão medida descartada é resposta | Apagar um lançamento é desfazer um registro; "não era trabalho" no medido é a pessoa falando do tempo |
| O portal de um cliente durante a sessão **medida ou estimada** de outro continua sendo perguntado | É a ambiguidade que o 05 manda perguntar; sobre hora lançada ou confirmada ele não aparece |
| Dia sem sessão nenhuma e sem pergunta anterior não se pergunta | Folga e ausência, como antes |
| Confirmar só uma parte do "sem registro" responde o intervalo inteiro | Decisão da coordenação: a gaveta diz antes do botão "os outros 25 min ficam como não trabalhados", e isso fica no `resultado` do item. Vale só para `buraco` e `sem_pista`, onde não há sinal de atividade |

**Prova por modelo** (`servidor/test/timesheet-invariante.test.ts`): sorteia sessões, pulsos atrasados de presença e de portal, lançamentos e edições de lançamento (de horário, de cliente, de atividade e de descrição, seguidas da resposta de quem não viu), confirmações inteiras, parciais, pela sugestão e em lote, marcar, correções, descartes de item e de sessão, respostas de tela velha (de item, de sessão que andou 4, 5, 6 ou mais minutos no fim ou que ganhou minutos no começo, e de lançamento editado), "não era esta" (também sobre sessão que segue contando), contestações, revisão de anomalia, prazo que passa, e derivações dos dois dias ou de um só. Onde o sorteio não acha alvo (sugestão, lote, edição), o passo o cria antes. Cada passo de resposta **calcula antes** se ela entra ou é recusada, por regras escritas de novo no teste (inclusive a folga de 5 minutos no fim), exige esse status e só então anota o que a pessoa respondeu; no lote, só entram itens de desfecho conhecido e o servidor tem de confirmar exatamente esses. A exceção é a decisão do Gestor que aceita ajuste de tempo, cujo status não é exigido. Pergunta fechada fora disso é falha. Do banco vêm as horas gravadas e as perguntas que a tela mostraria. Depois de cada derivação, inclusive a que prepara o alvo de um passo, confere o invariante minuto a minuto, que item recalculado não segura chave e que nem ela nem o descarte de item mudam hora confirmada.

Semente `20261224`, 60 rodadas (`SEMENTE_INVARIANTE`, `RODADAS_INVARIANTE`), cerca de 35 s nesta máquina; o teto do dia é 1, 3 ou 8. Com o defeito reposto, o padrão acusa (rodadas das 60):

| Defeito | Acusa |
| --- | --- |
| Fechar pergunta sem conferir a sessão | 56 |
| Resposta pela sessão sem conferir o que foi lido | 45 |
| Confirmado em parte fechando o intervalo inteiro | 40 |
| Resposta ao item sem conferir o período | 38 |
| Sem folga nenhuma (recusa o que devia entrar) | 25 |
| Edição do lançamento que não aposenta a pergunta (na regra, ou só na ferramenta do servidor) | 19 |
| Recalculado que segura a chave | 17 |
| Resposta que alcança a sessão ainda contando | 15 |
| Folga também em lançamento encerrado | 15 |
| Folga também no início | 12 |
| Aposentar a pergunta mesmo quando o horário muda junto (some a pergunta do que sobrou) | 12 |
| Resposta pela sessão sem conferir o cliente e a atividade | 9 |
| Resto de item que não é portal barrado pelo teto | 8 |

O teste também exige um mínimo de aceites de cada ação (partes, sugestão, lote de 2 ou mais, lançamento editado, resposta pela sessão, aceite com folga) e de cada recusa (tela velha, sessão que andou, início que andou, 6 minutos no fim, cliente ou atividade trocados, pergunta aposentada pela edição): passo que só colhe recusa, ou só aceite, não testa nada. Os roteiros das releituras são casos com nome em `timesheet-perguntas.test.ts`.

## Mês fechado e a migração

Os quatro acertos de estado (devolver a `confirmado`, fechar a pergunta de sessão confirmada, fechar a de contestação recusada, e dizer "recalculado" do que a derivação antiga venceu com o prazo ainda no futuro) **não tocam mês fechado**. As duas limpezas de repetidas "sem registro" tocam, porque sem elas a restrição não nasce: só item aberto vira `expirado`, e nenhuma hora muda.

Relatórios: nenhum relatório do servidor lê `item_confirmacao` (`pacotes/timesheet/src/relatorios.ts`), então rentabilidade, custo e fechamento de mês fechado não mudam. O que muda é a tela de Confirmações, que conta perguntas **abertas** por pessoa sem olhar o mês: uma repetida de mês fechado sai do contador. No HEILD-BACKEND não consultei; para saber antes de aplicar:

```sql
select i.escritorio_id, i.usuario_id, count(*) from item_confirmacao i
where i.tipo in ('buraco','sem_pista') and i.situacao in ('pendente','marcado')
  and exists (select 1 from fechamento_timesheet f where f.escritorio_id = i.escritorio_id and f.competencia = to_char(i.dia, 'YYYY-MM'))
group by 1, 2;
```

## Arquivos de fora da minha pasta (acréscimos)

| Arquivo | Acréscimo |
| --- | --- |
| `app/src/nucleo/permissoes/ferramentas.ts` | `timesheet.lancar` no catálogo |
| `app/src/nucleo/repositorios/s06-timesheet.ts` | `exigirItemAberto`: confirmar e descartar só a pergunta aberta; a sessão resolvida fecha a pergunta; o descarte não apaga hora confirmada; o resto da confirmação parcial; `exigirPeriodoLido`/`periodoDe`, `exigirSessaoLida`/`periodoDaSessao`, `aposentarPerguntasDaEdicao`, `exigirCronometroParado` e `exigirCorrigivel`; o lote segue depois de um item recusado |
| `app/src/telas/timesheet/MeuTempoTela.tsx`, `ConfirmacoesTela.tsx` e `acoes.tsx` | a resposta a um item ou a uma sessão leva o que estava mostrado; o pedido de correção revisa antes de criar o item |
| `app/src/dados/timesheet-tempo.ts` | `minutosDeFora` e `textoDoResto` |
| `app/src/telas/timesheet/acoes.tsx` e `ConfirmacoesTela.tsx` | o aviso do resto na gaveta; recalculado fora do aviso e da conta de "expirou" |
| `servidor/src/executor/executor.ts` | a violação de `e7a_sem_registro_uma_vez` → `REGRA_DE_NEGOCIO` |
| `pacotes/dominio/src/index.ts` | exporta `exigirItemAberto`, `exigirPeriodoLido`, `exigirSessaoLida`, `exigirCronometroParado`, `aposentarPerguntasDaEdicao`, `FOLGA_DA_SESSAO_MS` e `exigirCorrigivel` |
| `app/src/telas/timesheet/ConfirmacoesTela.tsx` | o aviso de item que venceu com a aba aberta (decisão da coordenação) |
| `app/src/nucleo/permissoes/leitura.ts` e `servidor/src/executor/sincronizar.ts` | `veCustoHora`; evento de tempo, de ausência e de vínculo da extensão como dado da pessoa; recorte do custo em `projetarLinha`; `ausencia` na janela; o Colaborador busca só o próprio; o delta do cliente sem ids; a ausência de colega como `ausente` |
| `app/src/nucleo/permissoes/regras-leitura.ts` | bloco do Timesheet em `TABELAS_DO_SERVIDOR` |
| `servidor/test/preparar.ts`, `banco-por-arquivo.ts`, `vitest.config.ts` | banco de teste sorteado, iguais aos do #68 |
| `servidor/test/sigilo-leitura.test.ts` | a linha `ausente` do colega |
| `package.json` (raiz) | o lint cobre `pacotes/timesheet` |
| `pacotes/dominio/src/ferramentas.ts` e `servidor/src/executor/leitura.ts` | `filtros` da leitura recebe o contexto de quem chama |
| `app/src/nucleo/permissoes/perfil.ts` e `modelo/entidades.ts` | origem `extensao` |
| `pacotes/dominio/src/erros.ts` | código `RENOVACAO_EM_ANDAMENTO` (409) |
| `pacotes/dominio/src/index.ts` | exporta `atividadeTs` (o setor de cada atividade) |
| `pacotes/dominio/src/portais.ts` (novo), `index.ts`, `package.json` e `package-lock.json` | a regra de domínio de portal e a dependência `tldts` (lista de sufixos públicos) |
| `pacotes/dominio/src/index.ts` e `ferramentas.ts` | exporta `configTimesheet`; `registrarFerramentaTipada` aceita leitura |
| `servidor/src/executor/operacoes.ts` e `executor.ts` | operação `interna`, `soNaDemonstracao` e `preparar`; travas do Timesheet na escrita genérica; `prepararLinhasDoTimesheet` antes da gravação por linhas; `HE001` → `COMPETENCIA_FECHADA`; a violação de `e7a_horas_sem_sobreposicao` → `REGRA_DE_NEGOCIO`; evento do custo-hora sem o valor |
| `servidor/src/app.ts` e `contratos.ts` | rotas, relógio e ferramentas diretas; operações internas fora da lista e dos contratos |
| `servidor/tsconfig.json`, `package.json`, `package-lock.json` | o pacote novo |
| `servidor/contratos/*.json` | regenerados |
| `app/src/nucleo/banco/traducao.ts` (BE-SYNC) | marcas opcionais em `Traducao` e o tipo `Obter` exportado |
| `app/src/nucleo/banco/traducao/modulos.ts` (BE-SYNC) | a linha do Timesheet em `MODULOS`; `semLinha` e `cache` na operação |
| `servidor/test/telas/{bancada.ts, casos.ts}` e `traducao-modulos.test.ts` (BE-SYNC) | `onde` e recorte de JSON na bancada; a linha do Timesheet em `CASOS`; o teste comum pronto para um módulo de verdade |
| `app/src/nucleo/banco/api.ts` (BE-SYNC) | as três marcas na fila; a linha que o servidor não devolveu sai do cache; `recusados` do lote vira aviso; `pulso_portal` em `LISTA_DA_TABELA`, sem perder o que a fotografia da demonstração já trouxe |
| `pacotes/dominio/src/index.ts` | exporta `novoId` |
| `app/src/telas/timesheet/{dados.ts, acoes.tsx, MeuTempoTela.tsx}` e `modelo/entidades.ts` | o texto do ajuste depois da recusa (`contestacao.ajuste` e `.volta`) |
| `app/scripts/s06-timesheet.cjs` | retira `pulso_portal` da sincronização no modo `api` e confere os portais em "Meu tempo"; tira essa interceptação antes de fechar (um pedido em voo derrubava o roteiro depois das 80 checagens) |
| `app/scripts/s06b-lancamento-manual.cjs` | a cópia de ontem vai para um horário livre antes de repetir |
| `app/src/telas/timesheet/lancamento.tsx` | o relógio do cronômetro; o descarte leva o lançamento como estava quando a gaveta abriu |
| `app/src/nucleo/banco/api.ts` e `traducao.ts` (BE-SYNC), na leitura do #83 | validade na fila (`vale_ms` → `vence`); a recusa da tradução (`ErroRegra`) chega à tela; mensagem da porta genérica |
| `app/src/telas/timesheet/{captura.tsx, captura-linha.ts, configuracao.tsx, lancamento.tsx}` | reabrir a ao vivo que deixou de contar; o aviso do "não era esta" recusado; a gaveta de vínculo com o servidor; o aviso do custo-hora de mês fechado; os ids das capturas mostradas |
| `app/src/nucleo/banco/api.ts` (BE-SYNC), na leitura do delta | o aviso do lote leva todos os motivos |
| `app/scripts/s06-timesheet.cjs`, na leitura do #83 | no modo `api`, confere a explicação do vínculo em vez dos passos simulados |
| `app/scripts/s06-timesheet.cjs` e `api-tela-ligada.cjs` (BE-SYNC), na junção | ver "Roteiros `s06` e `s06b`": o "não era esta" da sessão que só existe na tela e a chamada de pausar |

## Desvios do desenho e propostas

| # | O que ficou | Por quê |
| --- | --- | --- |
| 1 | O sinal de presença mora em `atividade_pulso`, fora da cadeia de eventos | Retenção de 90 dias: a cadeia não apaga |
| 2 | A derivação roda num relógio do processo da API, não num trabalhador do pg-boss | Menos peça; é repetível e trava por linha. Trocar quando houver mais de uma instância pesada |
| 3 | Onde há sinal, o tempo é medido e para pela inatividade configurada. Onde só há eventos, iniciar até concluir vira sessão `estimada` (teto de 6 h, fora do almoço; sobra menor que 10 min ao lado do medido é pausa), fora de custo até a confirmação | Aceito pela coordenação e revisto no achado 7. **Proposta:** não estimar no almoço. A tela calcula o mês aberto no navegador e ainda soma as estimadas: no modo `api`, usar `timesheet.relatorio.rentabilidade` |
| 4 | Pausar a extensão não grava evento nem guarda histórico: fica só a pausa atual | Aceito pela coordenação: pausa é direito, não dado de desempenho |
| 5 | A escrita genérica de sessão e item continua valendo **só na demonstração** | A fundação fecha a porta genérica fora dela; as telas chamam as ferramentas, e só o laboratório da extensão segue por ela |
| 6 | Na demonstração, as outras tabelas do módulo seguem na escrita genérica, com trava por setor e papel | A trava de período fechado é do banco e vale por este caminho também |
| 7 | **A confirmar com o dono** (a coordenação leva): o Gestor lê `custo_hora` pela sincronização; o plano propõe só o Administrador (adendo de 15/11 do subplano 05) | A restrição está pronta atrás da configuração. Recomendo ligar |
| 8 | Ausência inteira: a pessoa, o Administrador e o Gestor do setor dela. O colega recebe só as datas, como `ausente` | Decisão da coordenação na terceira revisão |
| 9 | A renovação sucessiva estende o prazo de 30 dias | É o que dá sentido ao giro: aparelho em uso não pede vínculo novo |
| 10 | Reconstruir o escritório inteiro agenda; fechar o mês recusa com mais de 60 dias na fila | Não cabem no tempo de um pedido |
| 11 | **Proposta, aceita pela coordenação, a conferir no piloto:** `portais[].dominios` das SEFAZ leva `portal.fazenda.sp.gov.br`, `*.fazenda.sp.gov.br`, `*.fazenda.mg.gov.br`, `*.fazenda.pr.gov.br`, `*.sef.sc.gov.br` e `*.sefaz.rs.gov.br`; a NFS-e, `www.nfse.gov.br` e `*.nfse.gov.br` | Os demais portais da semente: `cav.receita.fazenda.gov.br`, `www8.receita.fazenda.gov.br`, `login.esocial.gov.br` e `fgtsdigital.sistema.gov.br`. SEFAZ e NFS-e são a mesma lista que a extensão embute |
| 12 | Com `sessoes_automaticas: false`, tudo vira estimado (não some) | A configuração existia sem efeito |
| 13 | `sem_estimadas: true` vale também para as contestadas pendentes | Um só sim para "fecho sem o que está em aberto" |
| 14 | Contestar um descarte usa `timesheet.contestar` e a decisão usa `timesheet.decidir_contestacao` | Sem ferramenta nova |
| 15 | Aceito pela coordenação: a sessão que começou num mês fechado e passa da meia-noite não se corta nem se substitui; lança-se a partir do fim dela. Não é só dado antigo ou importado (a derivação parte na virada, mas um lançamento à mão ou um cronômetro cruza a meia-noite). Se ela ficou fora da fotografia (contestada ou estimada), o trecho dela no mês aberto não se lança por cima | Ela entrou inteira na fotografia do mês: cortar mudaria o mês fechado, e lançar por cima cobraria a hora duas vezes |

## O que falta

- **Reabrir mês fechado:** não existe ferramenta nem evento. Pede desenho: o que acontece com a fotografia e com o que já foi cobrado. **Resíduo ligado a isso (pendência do dono):** a sessão contestada que cruza a virada e fica fora do fechamento deixa o trecho dela no mês aberto sem como lançar (desvio 15).

- **O "hoje" fixo das telas:** elas usam 18/11/2026 também fora da demonstração (em todos os módulos). No Timesheet, o cronômetro parado cai na data real e não aparece em "hoje". Pede uma decisão da fundação.
- **Aviso de recusa na tela:** ninguém assina `aoErro` do banco (casca do app).
- **Ligar a captura de downloads à BE-E2** (`be-e2-arquivos`, commit `621db90`): quem entrar por último no `backend` acrescenta, no começo de `registrarRotasDoTimesheet`, `ligarDispositivos({ sessao: sessaoDaExtensao, captura: async (tx, d) => (await configuracaoDaExtensao(tx, d.usuario_id)).captura_downloads })`. O daqui já aceita o token nesses dois nomes e confere versão mínima, captura ligada, ciência vigente e pausa. Sem essa linha, a captura não sobe arquivo.
- **Seletores e rótulos de identificação nos portais:** a lista vai sem eles; a extensão identifica o cliente por URL e título (e pelos rótulos que ela embute). Preenchem-se no piloto, olhando os portais de verdade, e então a lista passa a mandá-los.
- **Inscrição estadual:** o pulso resolve por `cliente.extras.inscricoes_estaduais`, uma lista `[{ uf, numero }]` (o perfil do cliente não tem onde guardar registro fiscal), comparando só letras e algarismos. Nenhuma tela ou ferramenta grava o campo ainda: o cadastro do cliente precisa passar a gravá-lo.
- **Sistema contábil:** `core.conectar` só registra a configuração; a leitura de tarefas é do conector (BE-E4A).
- **Nuvem:** aplicar a `20261223200000` (consulta acima) e definir `HEILD_SEGREDO_EXTENSAO` no HEILD-BACKEND. Em outro banco (HEILD-PROD), a restrição de não sobreposição **faz a migração do Timesheet falhar** se ele já tiver hora em dobro: antes, conferir que esta consulta volta vazia e, se não, acertar as linhas com o dono.

  A versão de **antes** da migração (a coluna `derivacao` nasce nela):

  ```sql
  select a.escritorio_id, a.usuario_dono_id, a.id, b.id from sessao_trabalho a
  join sessao_trabalho b on b.escritorio_id = a.escritorio_id and b.usuario_dono_id = a.usuario_dono_id and b.id > a.id
    and tstzrange(a.inicio, a.fim) && tstzrange(b.inicio, b.fim)
  where a.ator_tipo = 'pessoa' and b.ator_tipo = 'pessoa' and a.substituida_por is null and b.substituida_por is null
    and (a.confianca in ('confirmada','contestada') or (a.confianca = 'automatica' and a.contestacao is not null))
    and (b.confianca in ('confirmada','contestada') or (b.confianca = 'automatica' and b.contestacao is not null));
  ```
