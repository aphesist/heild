# BE-E7B · Financeiro do escritório no servidor

O que o escritório cobra dos clientes dele, paga e fecha (subplano 09, fase F6), sem o BPO. Está pronto para ligar: nenhuma chamada a provedor real foi feita, e nada foi aplicado em nuvem. O critério do plano (cobrança emitida e baixada em produção) depende da conta Asaas ou do convênio do escritório; o ensaio está na seção 3.

## 1. O que existe

| Parte | Onde |
|---|---|
| Regras puras (dinheiro, baixa, encargos, alçada, régua, conciliação) | `pacotes/financeiro/src/{dinheiro,regras}.ts` |
| Escritas, como ferramentas tipadas no executor (49) | `src/ferramentas.ts`, `src/entradas.ts`, `src/operacoes/` |
| Leituras (23), na lista das ferramentas da B2 | `src/leituras.ts`, `src/extrato.ts` |
| Trabalhos da fila: emitir, avisos, notas, lote, régua, varredura | `src/trabalho.ts`, `src/extensao.ts` |
| Webhook `POST /v1/webhooks/cobranca/:endereco` | `src/webhook.ts`, `servidor/src/app.ts` |
| Provedores Asaas, Efí e Inter, com a mesma interface | `src/provedores/` |
| Portas para fora (conectores e notas) | `src/portas.ts` |
| Banco | `app/supabase/migrations/20261222150000_e7b_financeiro.sql` |

**Dinheiro.** Conta em centavos inteiros, moeda `BRL` explícita, meio centavo arredonda para longe do zero, rateio nunca perde centavo. As tabelas antigas seguem em `numeric(14,2)`; as novas, em centavos.

**Nunca duas cobranças.** Cada parcela e via tem uma chave fixa (hash do escritório, da parcela e da via), com índice único. Se a resposta do provedor se perde, a emissão fica `em_duvida` e o passo seguinte procura pela chave antes de emitir. Onde o provedor não permite procurar (boleto da Efí e Inter), quem confere é uma pessoa, com `cobranca.resolver_emissao`. **Consulta que falha não prova nada:** com limite de chamadas, credencial recusada ou queda na consulta, a emissão segue pendente de conferência (`CONSULTA_FALHOU`), a fila consulta de novo e nem a pessoa consegue reemitir. Vale também para o cancelamento e para a NFS-e. Antes desta correção, esses erros podiam gerar cobrança repetida.

**Nunca duas baixas.** Aviso repetido cai no índice único da caixa de entrada; dois avisos do mesmo dinheiro disputam uma trava; o recebimento tem índice único pelo id do pagamento. Estorno que chega antes do pagamento fica guardado, e o pagamento que vier depois não baixa.

**Mês fechado não muda.** A regra vale na ferramenta e em gatilho do banco. Reabrir pede motivo, só o último mês, e o retrato anterior fica guardado.

**Quem aprova.** Administradores e Gestores com vínculo de gestão no setor Financeiro. Contas a pagar: Gestor até a alçada (R$ 5.000 na semente), Administrador acima, duas pessoas acima do segundo limite (R$ 10.000). Quem lançou não aprova. O segundo aprovador diferente também é um `check` do banco. Os limites são da política do escritório (`financeiro.configurar`). `financeiro.conferir_alcada` diz se a equipe de agora consegue cumpri-los e o que falta: a tela mostra esse aviso ao configurar e quando a equipe muda.

**Quem lê.** Cada leitura pede a permissão da aba dela, com os mesmos cinco nomes da BE-SYNC (09, 10.6):

| Permissão | Leituras |
|---|---|
| `financeiro.ler_contratos` | `contrato_honorarios.listar`, `contrato.honorario_na_competencia`, `despesa.listar_pendentes`, `repasse_custo.listar` |
| `financeiro.ler_cobrancas` | `cobranca.listar`, `.obter`, `.simular_acordo`, `emissao_cobranca.listar_paradas`, `recebimento.listar`, `inadimplencia.apurar`, `lote_faturamento.obter` |
| `financeiro.ler_contas_pagar` | `conta_pagar.listar` |
| `financeiro.ler_conciliacao` | `lancamento.listar` |
| `financeiro.ler_resultado` | `resultado.apurar`, `rentabilidade.listar`, `orcamento.comparar`: Administrador e Gestor do Financeiro, nunca por exceção |
| `financeiro.ler` (gestão do setor) | `contrato.conferir_cobranca`, `caixa.projetar`, `financeiro.conferir_alcada`: juntam abas |
| só Administrador | `custo_hora.apurar`, `conexao_cobranca.listar` |

As cinco permissões entram no catálogo com a BE-SYNC. Até lá, `leituras.ts` traz a mesma definição (`ATE_ENTRAR_NO_CATALOGO`), que o catálogo substitui sozinho; depois, é só apagar. O nome antigo `aba.financeiro.honorarios` só passa a valer com o branch dela.

## 2. O que o adaptador `api` da tela precisa chamar

Escrita: `POST /v1/ferramentas/{nome}` com `Idempotency-Key`. Resposta 200 é feito; 202 é cartão (`cartao_id`), decidido por `aprovacao.decidir`. Valores vão e voltam em `*_centavos`. Os esquemas estão em `servidor/contratos/`.

**As operações genéricas (`/v1/operacoes`) das tabelas do Financeiro ficam fechadas fora da demonstração** (`HEILD_FINANCEIRO_ESTRITO`, ligado por padrão quando `HEILD_DEMONSTRACAO` não é `1`): elas não têm alçada nem cartão no servidor. A tela precisa trocar antes de sair da demonstração:

| Hoje, no repositório | Ferramenta |
|---|---|
| `contratosHonorarios.criar`, `itensContrato.*` | `contrato.criar`, `contrato.registrar_assinatura`, `contrato.encerrar` |
| `contratosHonorarios.aditar`, `aditivos.*` | `contrato.aditar`, `contrato.enviar_aditivo`, `contrato.registrar_aceite`, `reajuste.comunicar`, `reajuste.aplicar` |
| `servicosAvulsos.*`, `despesasAdiantadas.*` | `avulso.registrar`, `avulso.decidir`, `despesa.registrar`, `despesa.conferir`, `despesa.perdoar` |
| `lotesFaturamento.*` | `faturamento.preparar_lote`, `lote_faturamento.obter`, `faturamento.aprovar_lote` |
| `cobrancas.criar`, `.cancelar`, `.anotar`, `parcelas.*` | `cobranca.criar`, `.cancelar`, `.substituir`, `.segunda_via`, `.simular_acordo`, `.propor_acordo`, `.pausar_regua`, `.enviar_lembrete`, `.baixar_perda`, `suspensao.aplicar` |
| `recebimentos.*` | `recebimento.informar`, `.baixar`, `.vincular`, `.estornar` |
| `notasEscritorio.*` | `nfse.escritorio.emitir`, `nfse.escritorio.cancelar` |
| `contasPagar.*` | `conta_pagar.capturar`, `.classificar`, `.aprovar`, `.baixar`, `.cancelar`, `.contestar` |
| `lancamentos.*`, `regrasCategorizacao.*` | `extrato.importar`, `conciliacao.confirmar`, `conciliacao.ajustar`, `regra_categorizacao.propor`, `regra_categorizacao.aprovar` |
| `fechamentos.fechar`, `.reabrir` | `fechamento.fechar`, `fechamento.reabrir` |
| `politicasFinanceiras.*`, `cenariosCaixa.*` | `financeiro.configurar`, `caixa.salvar_cenario` |

Sem par na tela de hoje: `cobranca.resolver_emissao` e `emissao_cobranca.listar_paradas` (cobranças que não saíram), `conexao_cobranca.configurar` e `.listar` (conexão e endereço do webhook), `repasse_custo.*`, `orcamento.salvar`, `.aprovar` e `.comparar`.

Leituras de tela: `cobranca.listar`, `cobranca.obter`, `recebimento.listar`, `conta_pagar.listar`, `lancamento.listar`, `contrato_honorarios.listar`, `contrato.honorario_na_competencia`, `contrato.conferir_cobranca`, `despesa.listar_pendentes`, `inadimplencia.apurar`, `caixa.projetar`, `resultado.apurar`, `custo_hora.apurar`, `rentabilidade.listar`, `financeiro.conferir_alcada`. As listas andam por cursor (`limite`, `cursor`, `proximo`). Quem lê cada uma está na seção 1.

Contas bancárias, centros de custo, categorias e tabela de avulsos ainda não têm ferramenta de escrita: seguem pelas operações genéricas na demonstração e ficam sem escrita no modo estrito.

## 3. Roteiro do ensaio real

Antes de qualquer provedor:

1. Aplicar a migração no projeto do backend (nunca no HEILD-PROD, onde o wireframe grava pelo navegador).
2. Ligar a execução dos conectores (seção 4). Sem ela, as cobranças ficam `pendente`, à vista.
3. Guardar a credencial no cofre. Ela nunca passa por `conexao_cobranca.configurar`, que recebe só a referência (`conexao_ref`).
4. Deixar a régua sem aprovar (`financeiro.configurar` com `aprovar_regua`) até o ensaio terminar.

### Asaas

1. Criar a conta de homologação e a chave de API. Cofre: cabeçalho `access_token`.
2. Sortear um segredo para o webhook, guardar no cofre e calcular o SHA-256 dele em hexadecimal.
3. `conexao_cobranca.configurar`: provedor `asaas`, ambiente `teste`, situação `ativa`, `conexao_ref`, `webhook_segredo_hash`.
4. `conexao_cobranca.listar` devolve `webhook_caminho`. Cadastrar no painel do Asaas a URL pública da API com esse caminho e o segredo como token de autenticação. Eventos de cobrança: `PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_REFUNDED`, `PAYMENT_PARTIALLY_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_CHARGEBACK_DISPUTE`, `PAYMENT_RECEIVED_IN_CASH_UNDONE` e `PAYMENT_DELETED`.
5. `cobranca.criar` de R$ 5,00 em boleto para um CNPJ de teste, aprovar o cartão e conferir em `cobranca.obter`: via `emitida`, linha digitável e Pix.
6. Simular o pagamento no painel. Esperado: cobrança `paga`, um recebimento com a tarifa.
7. Reenviar o mesmo evento pelo painel. Esperado: nada muda; `evento_provedor.vezes` sobe.
8. Estornar no painel. Esperado: cobrança em aberto de novo e aviso no sino.
9. Repetir 5 e 6 em produção, com um cliente do próprio escritório e valor pequeno. Isso cumpre o critério do plano.

### Efí

1. Cadastrar a aplicação com escopos de Cobranças e Pix e gerar o certificado. Cofre: `client_id`, `client_secret` e certificado.
2. Conexão como no Asaas, com `configuracao.chave_pix` (e `configuracao.url_notificacao`, a URL pública do webhook, para boletos), em `teste`.
3. A Efí não assina o aviso. A prova é o mTLS, que se termina na borda, e o endereço secreto. Sem o mTLS na borda, não ligar em produção.
4. **Conferir na homologação o que não está confirmado:** caminho e valores da consulta do aviso de boleto (`GET /v1/notification/:token`), valores de `charge_type`, tipo de conteúdo do aviso, formato de erro da API Cobranças e o CNPJ do devedor no Pix com vencimento.
5. Emitir um Pix e um boleto, pagar, reenviar e estornar, como no Asaas. Se tudo bater, trocar `conferido` para `true` em `src/provedores/efi.ts`; até lá o sistema recusa ativar em produção.

### Banco do escritório (Inter)

A documentação do Inter não pôde ser lida (a página é montada no navegador). O adaptador foi escrito com o que se conhece da API, **sem nada confirmado**, e está travado para produção. Antes do ensaio: comparar hosts, caminhos, campos, situações e o limite de `seuNumero` com a documentação do convênio; depois, seguir os passos do Asaas no ambiente de testes e trocar `conferido`.

## 4. Como ligar as outras trilhas

**Conectores e cofre (BE-E4A).** O contrato já está em uso (`definirConector`). A execução existe no branch `be-e4a-cofre-notas`, mas ainda não em `backend`. Ao entrar: passar `extensaoFinanceiro({ conectores: portaDaEstrutura((p) => conectores.chamar(p)), notas })` em `pacotes/integrantes/scripts/worker.ts` e registrar `provedores.*.conector` na lista de conectores dela. O código `EM_DUVIDA` de lá já é tratado como "uma pessoa confere". O `conexao_ref` daqui é o `conexao_id` de lá. Falta testar as duas juntas.

**NFS-e (BE-E4A).** `pacotes/notas` (no branch `be-e4a-cofre-notas`, lido em 22/12/2026) captura e manifesta notas dos clientes; **não emite**. O Financeiro pede por `PortaNotas` (`emitir`, `consultar`, `cancelar`), com uma chave fixa por nota. Falta quem implemente. Sem a porta, a nota fica `pendente`, à vista. A alíquota e o código de tributação municipal não estão no pedido: precisam vir da configuração da emissão.

**Timesheet (BE-E7A).** Só leitura: `fechamento_timesheet` (horas do mês) e `custo_hora` (valor em uso). Os dois branches trazem o mesmo campo `interna` em `operacoes.ts` e `contratos.ts`; ao juntar, `servidor/package.json`, `executor.ts` e os contratos dão conflito: aceitar os dois lados e regenerar com `npm run contratos`. Com a BE-E4A a junção não dá conflito.

## 5. Acréscimos em arquivos compartilhados

- `servidor/src/app.ts`: rota do webhook (corpo cru, endereço fora do log), e recusa das operações internas e das genéricas do Financeiro.
- `servidor/src/b2.ts`: registro das ferramentas, das operações e da extensão.
- `servidor/src/executor/banco-servidor.ts` e `executor.ts`: leitura filtrada por coluna (`lerPor`, teto de 2.000 linhas) e o cartão em uso (`decisao`).
- **Alçada entre pessoas, regra comum** (commit próprio): `pacotes/dominio/src/alcada.ts` (`podeAprovar`, `ErroAlcada`), `pacotes/dominio/src/erros.ts` (`SEM_APROVADOR`), `servidor/src/auth/sessao.ts` (`carregarPerfis`), `servidor/src/executor/executor.ts` (`quemDecide`, em `pedirAprovacao`) e `aprovacao.ts`. Vale para qualquer módulo:
  - Quem pode aprovar: quem o `autorizar` deixa usar a ferramenta naquele registro **e** é Administrador ou gere o setor. A operação pode exigir mais (`papel_minimo: 'administrador'` acima de um valor) e tirar pessoas (`fora`).
  - Pedido de uma pessoa, sem alçada declarada: Gestor do setor ou Administrador (Fundações, `pode_aprovar`), nunca quem pediu. Aprovado, roda como quem pediu.
  - Com `ErroAlcada`, roda com o perfil de quem aprovou. É o caso do Financeiro.
  - Ninguém pode aprovar: 422 `SEM_APROVADOR`, com o que fazer, e nenhum cartão.
  - Na decisão, papel, setor e exceções são lidos do banco e conferidos de novo, também quando a pessoa edita o pedido antes de aprovar.
  - Pedido de integrante com dono não muda: o dono decide. O `autorizar` continua sem pedir outra pessoa por conta própria quando quem age é uma pessoa: cada módulo declara com `ErroAlcada`.
- `app/src/nucleo/cnpj.ts` e `servidor/test/cnpj.test.ts`: vieram do PR 61, por cherry-pick (d2f621c).
- `servidor/src/executor/operacoes.ts` e `contratos.ts`: campo `interna`.
- `servidor/src/config.ts` e `limites.ts`: `HEILD_FINANCEIRO_ESTRITO`, `HEILD_LIMITE_WEBHOOK`.
- `pacotes/processos/src/dominio.ts`: **correção**. Com nome repetido no catálogo, `metadadosDoCatalogo` pegava o primeiro, do BPO, e a tela usa o último. O Gestor do Financeiro era recusado em `conciliacao.confirmar`.
- `pacotes/integrantes`: extensão no worker e a categoria `cobranca_honorarios` no envio ao cliente.
- `package.json` da raiz, `package-lock.json`, configurações de TypeScript e Vitest, CI (`npm run test:e7b`) e contratos regenerados.

## 6. Decisões (aceitas pela coordenação, com ressalva na 2 e na 9)

1. No Financeiro, quem pede pode decidir o próprio cartão se tiver alçada (`fora` vazio), salvo em contas a pagar, onde o plano pede segregação. Para exigir outra pessoa em tudo, basta pôr quem pediu em `fora`.
2. Escritório com um aprovador só: ele aprova o que lançou, e a exceção fica no evento. Acima do segundo limite não há exceção: faltam duas pessoas. *Ressalva atendida:* `financeiro.conferir_alcada` avisa o que a equipe não cumpre, e nunca nasce cartão sem alguém apto.
3. `custo_hora.propor` virou leitura (`custo_hora.apurar`); definir o valor é do Timesheet. `remuneracao.apurar` ficou de fora.
4. Recebimento de um mês já fechado conta no caixa do primeiro mês aberto.
5. Numeração `FAT-AAAAMM-A0001`, por escritório e mês.
6. No lote, vencimento a menos de 5 dias vai para hoje mais 5.
7. A régua roda às 9h07 em dia útil, só depois de aprovada uma vez, e não envia lembrete sem boleto ou Pix.
8. Aviso formal e pausa parcial são sempre cartão do Administrador; a pausa nunca atinge obrigação, prazo, guia ou documento devido.
9. Emissão conferida como "não saiu" vai de novo com outra chave, como via seguinte. *Ressalva atendida:* só vale com resposta do provedor (recusou, ou a consulta disse que não existe). A exceção é o provedor sem consulta (boleto da Efí e Inter): ali quem confere é a pessoa, no painel dele.
10. Dinheiro para cobrança já paga ou cancelada vira recebimento sem cobrança, para uma pessoa ligar ou devolver.

## 7. Limites conhecidos

- **Achado fora desta trilha, já corrigido na BE-SYNC:** a sincronização entregava valores do Financeiro a toda a equipe.
- **Nomes repetidos no catálogo.** Vale o último, tanto em `autorizar` quanto na lista da B2. A coordenação decide se renomeia:

| Nome | Primeira definição | Última definição (a que vale) | Efeito hoje |
|---|---|---|---|
| `conta_pagar.capturar` | BPO: qualquer pessoa do setor BPO | Financeiro: gestão do setor Financeiro | quem opera o BPO é recusado |
| `conta_pagar.cancelar` | BPO: qualquer pessoa do setor; integrante pede aprovação | Financeiro: gestão; integrante **não** pede aprovação | o mesmo, e o cartão do integrante se perde |
| `conciliacao.confirmar` | BPO: qualquer pessoa do setor BPO | Financeiro: gestão do setor Financeiro | quem opera o BPO é recusado |
| `integrante.configurar` | só Administrador | setor `configuracoes`, tela `config.integrantes` | deixa de exigir o papel de Administrador |

  Recomendo renomear as três do BPO (`bpo.conta.capturar`, `bpo.conta.cancelar`, `bpo.conciliacao.confirmar`) e manter uma só `integrante.configurar`.
- Cartão da régua recusado deixa o passo como `cartao` até o passo seguinte cancelá-lo. Nada é enviado.
- Devolução parcial, contestação e cobrança apagada no painel do Asaas avisam uma pessoa; nada muda sozinho.
- CNPJ alfanumérico usa a regra única do domínio no pagador, no tomador da NFS-e e na conciliação, e vai como texto. Se Asaas, Efí e Inter o aceitam é item do ensaio. Os dígitos verificadores não são exigidos: a semente tem CNPJ fictício, e quem recusa é o provedor.
- O cartão da régua nasce no worker, em SQL, com a mesma alçada gravada; a conferência na decisão é a comum.
- O extrato entra por arquivo OFX. Open Finance fica para a trilha dos conectores.
- O orçado e realizado só responde com 6 meses fechados e um orçamento aprovado.

## 8. Testes

Contra Postgres 16 local, com RLS, e provedores simulados. O simulador valida cada pedido por esquema e responde no formato da documentação (o do Inter, sem confirmação).

| Suíte | Resultado |
|---|---|
| `npm run test:e7b`: regras, provedores, workers reais, RLS e índices | 37 passam, 3 rodadas seguidas |
| `npm test`: servidor, com 45 testes do Financeiro de ponta a ponta e 9 da alçada comum | 208 passam e 2 pulados (contas na nuvem, já eram), 3 rodadas seguidas |
| `npm run test:b2` | 38 passam |
| `npm run test:b3` | 78 passam |

Cobertos: webhook duplicado, em paralelo e fora de ordem; pagamento parcial, a maior e estorno; queda antes e depois de o provedor criar a cobrança; worker morto no meio; alçada, segregação e dois aprovadores; lote repetido; mês fechado; vazamento entre escritórios. Com 60 mil cobranças, em 3 escritórios, as 24 consultas capturadas usam índice, e a leitura mais lenta levou cerca de 0,2 s nesta máquina.

Nenhum teste compara data fixa com o relógio de verdade: o Financeiro usa relógio injetado. Conferido com o relógio do Node 200 dias adiantado.

Não testado: provedores reais, a junção em execução com a BE-E4A e a BE-E7A, e o mTLS na borda.

## 9. O que mudou com os pedidos da coordenação

| Pedido | O que mudou |
|---|---|
| CNPJ pela regra do domínio | Pagador, tomador da NFS-e e conciliação usam `@heild/dominio`. A conciliação só casa o documento inteiro, com ou sem pontuação |
| Alçada no caminho comum | `quemDecide` em `pedirAprovacao` (seção 5). O Financeiro deixou de ter mecanismo próprio. BE-MCP avisada |
| Nada de data fixa contra o relógio de verdade | Nenhum teste precisou mudar: o relógio já era injetado. Conferido com o relógio adiantado |
| Ressalva da decisão 9 | Consulta que falha não destrava a reemissão. A revisão achou e corrigiu o caso de cobrança repetida |
| Ressalva da decisão 2 | Leitura `financeiro.conferir_alcada` |
| Sigilo por aba | Uma permissão por leitura, com testes por papel e por exceção |
