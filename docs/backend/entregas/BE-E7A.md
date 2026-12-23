# BE-E7A · Timesheet no servidor

**23/12/2026 · branch `be-e7a-timesheet` → `backend`.** Parte da E7 (fase F6): sessões de trabalho derivadas dos eventos, as entidades do módulo como ferramentas tipadas, a entrada da extensão de navegador e os relatórios. Base: subplano 05, `docs/planos/apis/EXTENSAO.md` (com o adendo de 22/12) e a seção 5.4 da arquitetura.

## Feito

- **Derivação** (`pacotes/timesheet/src/derivacao.ts` e `derivar.ts`): eventos de pessoa, sinais de presença e execuções de integrante viram sessões. É incremental (o gatilho do banco marca pessoa e dia; um relógio deriva), repetível (mesma entrada, mesmo resultado), divide na meia-noite do escritório e nunca mexe no que a pessoa já decidiu nem em competência fechada.
- **Ferramentas tipadas:** confirmar, confirmar em lote, marcar, descartar, contestar, decidir contestação, atribuir artefato, revisar anomalia, lançar (ou iniciar o cronômetro), editar, duplicar, parar o cronômetro, ausência, custo-hora, fechar o mês, reconstruir, calibrar durações, configurar, equivalência e conexão do sistema contábil, portais, pausa, dispositivos e ciência da captura. Leituras: `timesheet.listar_sessoes` e `timesheet.listar_itens`.
- **Período fechado:** gatilho no banco (vale para qualquer caminho de escrita da API) e erro `COMPETENCIA_FECHADA`.
- **Custo-hora:** só o Administrador define; o valor não vai ao texto nem aos argumentos do evento; a rentabilidade é do Administrador ou do Gestor de Gestão ou Financeiro, e o valor por hora só sai para o Administrador. Na sincronização vale a regra atual (Gestor e Administrador); `timesheet.configurar` com `custo_hora_so_administrador: true` restringe ao Administrador (desligado por padrão; o Gestor deixa de receber `custo_hora` e a coluna `custo_hora` do fechamento; o que o navegador já tinha só sai numa sincronização completa).
- **Estimada não é hora real:** a sessão de um dia sem sinal nenhum fica marcada como `estimada` (`derivacao = 'eventos'` e `confianca = 'estimada'`) e fora de custo, rentabilidade e fechamento até a pessoa confirmar. Quem mais ler sessão para custo ou cobrança aplica o mesmo filtro (`contaComoReal`).
- **Extensão:** vínculo por código de 60 s depois da ciência; token de dispositivo de 15 min; token de renovação que gira a cada uso (guardado só como hash), com revogação no reuso; desvincular; pulso fechado (sem campo para URL, título ou conteúdo), com descarte do que o plano manda descartar, um por minuto por dispositivo (restrição única no banco) e resultado por item no lote; CNPJ pela regra única do domínio e inscrição estadual pelo cadastro; versão mínima; configuração com a captura de downloads desligada por padrão.
- **Relatórios:** cobertura, rentabilidade (por cliente ou setor), integrantes e exportação, paginados, com teto e sem N+1.

Banco: `app/supabase/migrations/20261222140000_e7a_timesheet_servidor.sql`. Nada foi aplicado na nuvem.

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

## Como testar

```bash
npm test                              # servidor (189 passam, 2 pulados)
npm run test:b2                       # motor de procedimentos (38 passam)
npm run test:b3                       # integrantes (78 passam)
npm run typecheck && npm run lint
cd servidor && npx tsx --tsconfig tsconfig.json ../pacotes/timesheet/scripts/volume.ts 1    # e 10
```

Testes do Timesheet: `servidor/test/timesheet-derivacao.test.ts` (repetição, evento fora de ordem, virada de dia no fuso, competência fechada, reconstrução), `timesheet-api.test.ts` (papéis, contestação, vazamento entre escritórios e do custo-hora, fechamento, relatórios) e `timesheet-extensao.test.ts` (vínculo, pulso, lote, giro do token, desvincular, captura).

A extensão rodou os testes de ponta a ponta dela contra o commit `8adfdaf` (giro, desvincular, inscrição estadual, captura na configuração e CNPJ alfanumérico).

### Volume (`EXPLAIN ANALYZE`, Postgres local, papel `api_executor`, com RLS)

| Consulta | Piloto: 20 pessoas, 68 mil sessões | 10×: 200 pessoas, 677 mil sessões |
| --- | --- | --- |
| Cobertura, 31 dias | 89 ms | 67 ms |
| Rentabilidade por cliente, mês | 15 ms | 63 ms |
| Fechamento do mês (cálculo) | 8 ms | 70 ms |
| Listar sessões de 1 semana (Administrador) | 35 ms | 187 ms |
| Exportar 500 linhas | 8 ms | 7 ms |
| Derivar 1 pessoa, 1 dia | 28 ms | 19 ms |

As consultas de sessão, evento e sinal usam índice nos dois volumes. A medição é anterior às mudanças da extensão e ao filtro das estimadas, que não mudam o índice usado.

## O que o adaptador `api` da tela precisa chamar

Em `app/`, além da migração, há a entrada `timesheet.lancar` no catálogo de permissões e a condição do custo-hora em `leitura.ts`. Todas as chamadas são `POST /v1/ferramentas/{nome}`; os esquemas estão em `GET /v1/ferramentas` e `servidor/contratos/`.

| Na tela (repositório ou serviço) | Chamar |
| --- | --- |
| `sessoes.confirmar`, `sessoes.corrigir`, `itensConfirmacao.confirmar` | `timesheet.confirmar` (`sessao_id` ou `item_id`; `partes` corrige ou divide) |
| `itensConfirmacao.confirmarLote`, `.marcar`, `.atribuir` | `timesheet.confirmar_lote`, `.marcar`, `.atribuir_artefato` |
| `sessoes.descartar`, `itensConfirmacao.descartar` | `timesheet.descartar` |
| `sessoes.contestar`, `.decidirContestacao`, `.revisarAnomalia` | `timesheet.contestar`, `.decidir_contestacao`, `.revisar_anomalia` |
| `sessoes.criar`/`.atualizar` do lançamento manual (s06b) | `timesheet.lancar`, `.lancamento.editar`, `.lancamento.duplicar`, `.cronometro.parar` |
| `sessoes.reconstruir` | `timesheet.reconstruir` (do escritório inteiro, só agenda) |
| `sessoes.abrirAoVivo`, `.estender`, `.fecharAoVivo` (`captura.tsx`) | **Desligar no modo `api`** e mandar `atividade.pulso` (`tela`, `cliente_id?`, `tarefa_id?`), no máximo 1 por minuto, com ação nos últimos 60 s |
| `itensConfirmacao.criar` | Nada: os itens saem da derivação |
| `ausencias.criar` | `ausencia.registrar` |
| `custosHora.criar` | `custo_hora.definir` |
| `duracoesPadrao.atualizar`, ajustes do módulo | `timesheet.configurar` (e `timesheet.calibrar`) |
| `equivalencias.atualizar`, `conectoresCore.*` | `core.equivalencia`, `core.conectar` |
| `portaisExtensao.*` | `extensao.portal.pedir`, `extensao.portal.configurar` |
| `vinculosExtensao.*` (vincular, pausar) | página `extensao/vincular`: `extensao.vincular` `{termo_versao, navegador}` → `{codigo}`, mandado à extensão; `extensao.pausar`; `extensao.dispositivos`; `extensao.revogar` |
| **"Sair" da plataforma** | `extensao.revogar` sem `dispositivo_id` (o Supabase encerra a sessão no navegador, e o servidor não fica sabendo) |
| Ciência da captura de downloads | `extensao.captura.consentir` `{termo_versao: "1", aceita}` |
| Fechar o mês | `timesheet.fechar_mes` |
| Abas Equipe e Rentabilidade | `timesheet.relatorio.cobertura`, `.rentabilidade`, `.integrantes`; `timesheet.exportar_proprio` e `.exportar` |

## Arquivos de fora da minha pasta (acréscimos)

| Arquivo | Acréscimo |
| --- | --- |
| `app/src/nucleo/permissoes/ferramentas.ts` | `timesheet.lancar` no catálogo |
| `app/src/nucleo/permissoes/leitura.ts` e `servidor/src/executor/sincronizar.ts` | restrição do custo-hora atrás de configuração |
| `pacotes/dominio/src/index.ts` e `ferramentas.ts` | exporta `configTimesheet`; `registrarFerramentaTipada` aceita leitura |
| `servidor/src/executor/operacoes.ts` e `executor.ts` | operação `interna` e `preparar`; travas do Timesheet na escrita genérica; `HE001` → `COMPETENCIA_FECHADA`; evento do custo-hora sem o valor |
| `servidor/src/app.ts` e `contratos.ts` | rotas, relógio e ferramentas diretas; operações internas fora da lista e dos contratos |
| `servidor/tsconfig.json`, `vitest.config.ts`, `package.json`, `package-lock.json` | o pacote novo |
| `servidor/contratos/*.json` | regenerados |

## Desvios do desenho e propostas

| # | O que ficou | Por quê |
| --- | --- | --- |
| 1 | O sinal de presença mora em `atividade_pulso`, fora da cadeia de eventos | Retenção de 90 dias: a cadeia não apaga |
| 2 | A derivação roda num relógio do processo da API, não num trabalhador do pg-boss | Menos peça; é repetível e trava por linha. Trocar quando houver mais de uma instância pesada |
| 3 | Dia **com** sinal: o tempo para pela inatividade configurada. Dia **sem** sinal nenhum: iniciar até concluir vira sessão `estimada` (teto de 6 h), fora de custo até a confirmação | Aceito pela coordenação: enquanto a tela não manda pulso, o módulo ainda serve. A tela calcula o mês aberto no navegador e ainda soma as estimadas: no modo `api`, usar `timesheet.relatorio.rentabilidade` |
| 4 | Pausar a extensão não grava evento nem guarda histórico: fica só a pausa atual | Aceito pela coordenação: pausa é direito, não dado de desempenho |
| 5 | A escrita genérica (`/v1/operacoes`) nas tabelas do Timesheet continua aberta, com trava por dono, setor e papel; `sessoes.substituir` fechada | As telas atuais usam. `substituir` aceitava o ator e a linha por argumento (dava para forjar). **Fecha de vez na entrega do adaptador `api` da tela**, quando ela passar a chamar só as ferramentas tipadas. A trava de período fechado é do banco e vale por este caminho também |
| 6 | O Gestor do setor ainda consegue, pela escrita genérica, alterar sessão de alguém do setor que gere | A tela atual decide contestação e revisa anomalia por esse caminho. Quando a tela usar só as ferramentas tipadas, fechar |
| 7 | **A confirmar com o dono** (a coordenação leva): o Gestor lê `custo_hora` pela sincronização; o plano propõe só o Administrador (adendo de 15/11 do subplano 05) | A restrição está pronta atrás da configuração. Recomendo ligar |
| 8 | `vinculo_extensao`, `pulso_portal` e `ausencia` seguem legíveis pela equipe neste branch | A BE-SYNC já os restringe à pessoa, ao Gestor e ao Administrador; vale o recorte dela quando entrar |
| 9 | A renovação sucessiva estende o prazo de 30 dias | É o que dá sentido ao giro: aparelho em uso não pede vínculo novo |
| 10 | Reconstruir o escritório inteiro agenda; fechar o mês recusa com mais de 200 dias na fila | Não cabem no tempo de um pedido |

## O que falta

- **Tela:** adaptador `api` (tabela acima) e a página `extensao/vincular`.
- **Ligar a captura de downloads à BE-E2** (`be-e2-arquivos`, commit `621db90`): quem entrar por último no `backend` acrescenta, no começo de `registrarRotasDoTimesheet`, `ligarDispositivos({ sessao: sessaoDaExtensao, captura: async (tx, d) => (await configuracaoDaExtensao(tx, d.usuario_id)).captura_downloads })`. O lado dela exige captura ligada e ciência aceita; o daqui já aceita o token nesses dois nomes e confere a versão mínima. Sem essa linha, a captura não sobe arquivo.
- **Seletores e rótulos de identificação nos portais:** a lista vai sem eles; a extensão identifica o cliente por URL e título (e pelos rótulos que ela embute). Preenchem-se no piloto, olhando os portais de verdade, e então a lista passa a mandá-los.
- **Inscrição estadual:** o pulso resolve por `cliente.extras.inscricoes_estaduais`, uma lista `[{ uf, numero }]` (o perfil do cliente não tem onde guardar registro fiscal), comparando só letras e algarismos. Nenhuma tela ou ferramenta grava o campo ainda: o cadastro do cliente precisa passar a gravá-lo.
- **Quando a BE-SYNC entrar no `backend`** (`regras-leitura.ts`), quem entrar por último declara em `TABELAS_DO_SERVIDOR` as tabelas lidas só pelo servidor, senão `regras-leitura.test.ts` falha: `atividade_pulso` (derivação e relatórios), `derivacao_pendente` (relógio), `extensao_codigo` e `extensao_token_morto` (vínculo e renovação), `extensao_dispositivo` (`extensao.dispositivos`), `extensao_ciencia` (`extensao.configuracao`). Nenhuma tem o gatilho de `mudanca`. `timesheet.lancar` já está no catálogo dela: fica uma só.
- **Sistema contábil:** `core.conectar` só registra a configuração; a leitura de tarefas é do conector (BE-E4A).
- **Nuvem:** aplicar a migração e definir `HEILD_SEGREDO_EXTENSAO` no HEILD-BACKEND.
