# BE-E7B · Financeiro do escritório no servidor

O que o escritório cobra dos clientes dele, paga e fecha (subplano 09, fase F6), sem o BPO. Está pronto para ligar: nenhuma chamada a provedor real foi feita, e nada foi aplicado em nuvem. O critério do plano (cobrança emitida e baixada em produção) depende da conta Asaas ou do convênio do escritório; o ensaio está na seção 3.

## 1. O que existe

| Parte | Onde |
|---|---|
| Regras puras (dinheiro, baixa, encargos, alçada, régua, conciliação) | `pacotes/financeiro/src/{dinheiro,regras}.ts` |
| Escritas, como ferramentas tipadas no executor (57) | `src/ferramentas.ts`, `src/entradas.ts`, `src/operacoes/` |
| Leituras (25), na lista das ferramentas da B2 | `src/leituras.ts`, `src/extrato.ts` |
| Trabalhos da fila: emitir, avisos, notas, lote, régua, varredura | `src/trabalho.ts`, `src/extensao.ts` |
| Webhook `POST /v1/webhooks/cobranca/:endereco` | `src/webhook.ts`, `servidor/src/app.ts` |
| Provedores Asaas, Efí e Inter, com a mesma interface | `src/provedores/` |
| Portas para fora (conectores e notas) | `src/portas.ts` |
| Banco | `app/supabase/migrations/20261225100000_e7b_financeiro.sql` |

**Dinheiro.** Conta em centavos inteiros, moeda `BRL` explícita, meio centavo arredonda para longe do zero, rateio nunca perde centavo. As tabelas antigas seguem em `numeric(14,2)`; as novas, em centavos.

**Nunca duas cobranças.** Cada parcela e via tem uma chave fixa (hash do escritório, da parcela e da via), com índice único. Enquanto há uma chamada de emissão no ar, ou que ficou sem resposta, ninguém procura nem encerra a via antes de 90 s (`reivindicada_em`): "não achei" ainda não prova nada. A marca só sai antes quando se sabe que a cobrança não saiu. A consulta que antecede a emissão não gasta o prazo dela: a reivindicação é renovada. O boleto que chega depois de a via ter sido encerrada tem o número guardado e é cancelado; se outro trabalhador já tinha emitido, o segundo é cancelado na hora. Ao cancelar, a procura se repete até não achar mais nenhum. Se a resposta se perde e o provedor só cria a cobrança mais de 90 s depois, com a via já encerrada, o aviso de criação (`PAYMENT_CREATED`, no Asaas) a encontra, e ela é cancelada lá. **Limite:** sem esse evento (Efí, Inter), nada aqui fica sabendo até o pagamento chegar; ele entra como crédito do cliente, com aviso. Cancelamento que não anda em 3 horas avisa a gestão e continua sendo tentado. Se a resposta do provedor se perde, a emissão fica `em_duvida` e o passo seguinte procura pela chave antes de emitir. Onde o provedor não permite procurar (boleto da Efí e Inter), quem confere é uma pessoa, com `cobranca.resolver_emissao`. **Consulta que falha não prova nada:** com limite de chamadas, credencial recusada ou queda na consulta, a emissão segue pendente de conferência (`CONSULTA_FALHOU`), a fila consulta de novo e nem a pessoa consegue reemitir. Vale também para o cancelamento e para a NFS-e. Antes desta correção, esses erros podiam gerar cobrança repetida.

Quem já foi ao provedor uma vez não volta a `pendente`, e a dúvida é resolvida na conexão em que nasceu, mesmo que a ativa seja outra. Com boleto valendo ou em dúvida, a conexão não troca de credencial nem de ambiente, nem é desligada: pausa-se essa (ela continua ouvindo os avisos) e cria-se outra.

**O aviso é pista.** A baixa só acontece com segredo conferido (Asaas) ou depois de confirmada no provedor: `GET /v2/pix/{e2eid}` no Pix da Efí, a notificação lida pelo token no boleto da Efí e a consulta da cobrança no Inter. Valor, dia e situação são os da resposta, não os do aviso. Aviso que o provedor não confirma é consultado de novo por um dia e depois ignorado. Conexão de teste só funciona na demonstração: fora dela não ativa, não emite e não baixa.

**Acordo** é uma cobrança nova (`origem: acordo`), no mês aberto, com as parcelas dela. A antiga fica `em_acordo` com `sucessora_id`, sem mudar linhas, valor nem competência. Por isso serve para cobrança de mês fechado. O saldo não vira receita outra vez: na nova só contam multa, juros e desconto. A NFS-e segue a cobrança de origem. **Quebra (proposta ao dono):** cada parcela vencida avisa a gestão uma vez. `acordo.quebrar` é só de pessoa, e outra aprova: o desconto deixa de valer e o que falta da dívida (com a multa e os juros que o acordo somou, menos o pago) vira cobrança comum, que volta para a régua. Nada se quebra sozinho. **Para a tela:** quem tem `sucessora_id` não está em aberto; o app hoje conta `em_acordo` como aberto e precisa ignorar essas.

**Nunca duas baixas.** Aviso repetido cai no índice único da caixa de entrada; dois avisos do mesmo dinheiro disputam uma trava; o recebimento tem índice único pelo id do pagamento. Estorno que chega antes do pagamento fica guardado, e o pagamento que vier depois não baixa.

**Por onde o dinheiro entrou** (`recebimento.entrou_por`). A baixa manual diz `provedor` ou `fora`, e é isso que decide o que fazer quando o aviso do provedor chega:

| Baixa manual | Aviso do provedor na mesma via |
|---|---|
| `provedor` | é o mesmo dinheiro: a baixa passa a valer pelo bruto do aviso, com a tarifa, e guarda o id dele |
| `fora` | é outro pagamento, sempre: os dois contam no caixa, e o que sobra é crédito do cliente (`nao_localizado`, com `cliente_id`), com aviso alto |
| sem a informação (antiga, ou crédito que o extrato não diz de quem é); `provedor` em outra parcela, do mesmo valor, até 10 dias; ou `provedor` já conciliada por outro valor | não se junta sozinho: fica pendente (`talvez_igual_a`), fora do caixa e à parte em `a_confirmar_centavos`, e uma pessoa responde com `recebimento.resolver_duvida` (`mesmo` ou `outro`) |
| já devolvida pelo escritório, sem ser `fora` | pergunta "É o pagamento que já foi devolvido?". `mesmo`: a devolvida recebe o id, o bruto e a tarifa, e nada volta a contar como pago; `outro`: conta como novo |

**Confirmada em dinheiro no painel do Asaas** (`billingType: RECEIVED_IN_CASH`). Entra como `fora` e sem tarifa, porque o dinheiro não passou pelo provedor. Se já há baixa manual, sempre pergunta. **Desfeita** (`PAYMENT_RECEIVED_IN_CASH_UNDONE`), não é estorno: nenhum dinheiro saiu. O registro que só existia pela marca sai (em mês fechado, vira estorno no mês aberto), e a baixa feita por uma pessoa continua. Nos dois casos o id fica livre, o mesmo boleto volta a valer e o pagamento seguinte entra. Um `pago` que encontra o registro estornado avisa a gestão, sempre.

**Estornado pelo provedor enquanto espera resposta.** A pergunta continua e trava o mês. `mesmo`: o id e o estorno passam para a baixa, que cai, e o aviso se arquiva. `outro`: a baixa fica, e o aviso conta a entrada e a saída dele.

Enquanto há resposta pendente, a régua não cobra (o cartão que ela já tinha pedido cai), não sai aviso formal, 2ª via, acordo nem perda, a baixa não se estorna e o mês não fecha, nem aceitando pendências (decisão da coordenação: caixa de mês fechado não muda). **Prazo e dono:** a gestão do Financeiro é avisada na chegada; a partir do segundo dia útil seguinte sem resposta, o Administrador recebe um aviso por dia útil, com todos os que esperam. `fechamento.conferir` dá à tela a contagem e a lista antes de tentar fechar. O erro do `fechamento.fechar` traz a mesma lista, na mensagem e em `detalhes.a_confirmar`: id, cliente, valor e data de cada um, para responder dali. **Estornar um pagamento não reabre a cobrança se outro dela continua de pé:** o crédito ou o que sobrou do outro cobre a parcela, e só reabre o que faltar. Em acordo, a baixa manual exige a parcela. Se já há recebimento do cliente com o mesmo valor (bruto ou líquido) em até 10 dias, a baixa pede `confirmar_outro` com o motivo.

O extrato procura primeiro o dinheiro que já entrou (id do pagamento, `endToEndId`, ou valor bruto ou líquido e data próxima) e só depois sugere cobrança em aberto. **Recebimento do provedor só casa com o repasse dele** (o nome do provedor no extrato, ou a conta que é dele, na Efí e no Inter). Crédito em nome do cliente é outro pagamento. Quando o extrato não diz de quem é, ou mostra em nome do cliente o que a pessoa disse ter vindo do provedor, `conciliacao.confirmar` pede `mesmo_dinheiro`, e a resposta **corrige a origem** da baixa. Resposta errada se desfaz com `conciliacao.desfazer`, com motivo e outra pessoa.

**Crédito do cliente segura a cobrança** (decisão da coordenação). Quem tem crédito solto no escritório, de qualquer cobrança, não recebe lembrete, aviso formal nem pausa parcial antes de uma pessoa abater ou devolver. A régua espera, sem gravar o passo, e avisa a gestão uma vez por cobrança. Quando o crédito nasce, os cartões da régua que estavam abertos caem. Na 2ª via, a recusa mostra o crédito a quem pede; a pessoa segue com `apesar_do_credito` e o motivo, que ficam na trilha. Depois de resolvido, o passo sai na rodada seguinte.

**Repasse do provedor nunca é crédito do cliente.** Ele se liga ao pagamento avisado; se soma vários, a todos de uma vez (vínculo `repasse`, com `recebimento_ids`), e o líquido tem de fechar ao centavo. Sem o aviso, a conciliação recusa e diz para esperar.

**A baixa dita `provedor` espera o aviso.** Até ele chegar, nada se cobra do cliente: o que falta pode ser só a tarifa. Três dias úteis sem aviso, a gestão sabe.

**O que sobra é um crédito com id próprio.** `recebimento.separar_excedente` tira a sobra do pagamento (`parte_de`), e ela se abate (`recebimento.vincular`) ou se devolve (`recebimento.estornar`) sem mexer na cobrança paga. Não é dinheiro novo no caixa. Se o provedor estorna depois o pagamento inteiro, a devolução da parte e a do todo contam as duas: saíram as duas. `credito_cliente.listar` dá o saldo por cliente, e quem decide cobrar o vê no cartão.

**Mês fechado não muda.** A regra vale na ferramenta e em gatilho do banco. Reabrir pede motivo, só o último mês, e o retrato anterior fica guardado.

**Quem aprova.** Administradores e Gestores com vínculo de gestão no setor Financeiro. Contas a pagar: Gestor até a alçada (R$ 5.000 na semente), Administrador acima, dois Administradores acima do segundo limite (R$ 10.000). Contas do mesmo fornecedor (pela raiz do CNPJ, que junta matriz e filiais, pelo CPF ou pelo nome) que vencem em até 15 dias somam para a alçada: dividir a conta não a reduz. **Quem aprova não edita** o que é de outra pessoa por regra: para mudar registro, valor ou desconto, recusa e pede de novo. Quem lançou não aprova. O segundo aprovador diferente também é um `check` do banco. Os limites são da política do escritório (`financeiro.configurar`). `financeiro.conferir_alcada` diz se a equipe de agora consegue cumpri-los e o que falta: a tela mostra esse aviso ao configurar e quando a equipe muda.

**Quem lê.** Cada leitura pede a permissão da aba dela, com os mesmos cinco nomes da BE-SYNC (09, 10.6):

| Permissão | Leituras |
|---|---|
| `financeiro.ler_contratos` | `contrato_honorarios.listar`, `contrato.honorario_na_competencia`, `despesa.listar_pendentes`, `repasse_custo.listar` |
| `financeiro.ler_cobrancas` | `cobranca.listar`, `.obter`, `.simular_acordo`, `emissao_cobranca.listar_paradas`, `recebimento.listar`, `credito_cliente.listar`, `inadimplencia.apurar`, `lote_faturamento.obter` |
| `financeiro.ler_contas_pagar` | `conta_pagar.listar` |
| `financeiro.ler_conciliacao` | `lancamento.listar` |
| `financeiro.ler_resultado` | `resultado.apurar`, `rentabilidade.listar`, `orcamento.comparar`: Administrador e Gestor do Financeiro, nunca por exceção |
| `financeiro.ler` (gestão do setor) | `contrato.conferir_cobranca`, `caixa.projetar`, `financeiro.conferir_alcada`, `fechamento.conferir`: juntam abas |
| só Administrador | `custo_hora.apurar`, `conexao_cobranca.listar` |

No Resultado e no orçado, o Gestor do Financeiro não vê distribuição, vê o que é pago a pessoas somado em `Pessoal` e não vê o que entra no custo-hora. Na rentabilidade, não vê as horas (09, 10.6).

As cinco permissões são as do catálogo da BE-SYNC. As dez tabelas novas são só do servidor (`TABELAS_DO_SERVIDOR`): não vão na sincronização, não avisam o SSE, e a porta genérica não as conhece. Só as ferramentas acima as leem.

## 2. O que o adaptador `api` da tela precisa chamar

Escrita: `POST /v1/ferramentas/{nome}` com `Idempotency-Key`. Resposta 200 é feito; 202 é cartão (`cartao_id`), decidido por `aprovacao.decidir`. Valores vão e voltam em `*_centavos`. Os esquemas estão em `servidor/contratos/`.

**Fora da demonstração, as operações genéricas (`/v1/operacoes`) das tabelas do Financeiro ficam fechadas** pela porta da BE-SYNC (`regras-escrita.ts`): elas não têm alçada nem cartão no servidor. `HEILD_PORTA_GENERICA_FECHADA=1` fecha também na demonstração, para conferir a tela assim. A tela precisa trocar antes de sair da demonstração:

| Hoje, no repositório | Ferramenta |
|---|---|
| `contratosHonorarios.criar`, `itensContrato.*` | `contrato.criar`, `contrato.registrar_assinatura`, `contrato.encerrar` |
| `contratosHonorarios.aditar`, `aditivos.*` | `contrato.aditar`, `contrato.enviar_aditivo`, `contrato.registrar_aceite`, `reajuste.comunicar`, `reajuste.aplicar` |
| `servicosAvulsos.*`, `despesasAdiantadas.*` | `avulso.registrar`, `avulso.decidir`, `despesa.registrar`, `despesa.conferir`, `despesa.perdoar` |
| `lotesFaturamento.*` | `faturamento.preparar_lote`, `lote_faturamento.obter`, `faturamento.aprovar_lote` |
| `cobrancas.criar`, `.cancelar`, `.anotar`, `parcelas.*` | `cobranca.criar`, `.cancelar`, `.substituir`, `.segunda_via`, `.simular_acordo`, `.propor_acordo`, `acordo.quebrar`, `cobranca.pausar_regua`, `.enviar_lembrete`, `.baixar_perda`, `suspensao.aplicar` |
| `recebimentos.*` | `recebimento.informar`, `.baixar` (com `entrou_por`), `.resolver_duvida`, `.trocar_resposta`, `.separar_excedente`, `.vincular`, `.estornar`, `.decidir_retido` |
| `notasEscritorio.*` | `nfse.escritorio.emitir`, `nfse.escritorio.cancelar` |
| `contasPagar.*` | `conta_pagar.capturar`, `.classificar`, `.aprovar`, `.baixar`, `.cancelar`, `.contestar` |
| `lancamentos.*`, `regrasCategorizacao.*` | `extrato.importar`, `conciliacao.confirmar`, `conciliacao.desfazer`, `conciliacao.ajustar`, `regra_categorizacao.propor`, `regra_categorizacao.aprovar` |
| `fechamentos.fechar`, `.reabrir` | `fechamento.fechar`, `fechamento.reabrir` |
| `politicasFinanceiras.*`, `cenariosCaixa.*` | `financeiro.configurar`, `caixa.salvar_cenario` |

Sem par na tela de hoje: `cobranca.resolver_emissao` e `emissao_cobranca.listar_paradas` (cobranças que não saíram), `conexao_cobranca.configurar` e `.listar` (conexão e endereço do webhook), `repasse_custo.*`, `orcamento.salvar`, `.aprovar` e `.comparar`.

Leituras de tela: `cobranca.listar`, `cobranca.obter`, `recebimento.listar`, `credito_cliente.listar`, `conta_pagar.listar`, `lancamento.listar`, `contrato_honorarios.listar`, `contrato.honorario_na_competencia`, `contrato.conferir_cobranca`, `despesa.listar_pendentes`, `inadimplencia.apurar`, `caixa.projetar`, `resultado.apurar`, `custo_hora.apurar`, `rentabilidade.listar`, `financeiro.conferir_alcada`, `fechamento.conferir` (mostrar antes do botão de fechar). **A tela da demonstração "Pagamento fora do provedor"** (`CobrancaTela.tsx`) grava o recebimento sem `entrou_por`. Ao trocar para `recebimento.baixar`, ela tem de perguntar por onde o dinheiro entrou: o campo é obrigatório lá. As listas andam por cursor (`limite`, `cursor`, `proximo`). Quem lê cada uma está na seção 1.

Contas bancárias, centros de custo, categorias e tabela de avulsos ainda não têm ferramenta de escrita: seguem pelas operações genéricas na demonstração e ficam sem escrita fora dela.

## 3. Roteiro do ensaio real

Antes de qualquer provedor:

0. `HEILD_PROXIES_CONFIAVEIS` com os proxies da borda (vem com a BE-MCP). **Obrigatória antes da produção:** sem ela todos os provedores chegam com o IP do proxy, e quem sorteia endereços de webhook faria os avisos legítimos serem recusados. O Asaas pausa a fila depois de 15 falhas seguidas.
0. `HEILD_SEGREDO_CARTAO_SISTEMA`, de 32 caracteres ou mais (`openssl rand -hex 32`), com o mesmo valor na API e no worker, e diferente de `HEILD_SEGREDO_CARTAO`, que fica só na API. É a chave dos cartões que a régua pede.
0. `HEILD_DEMONSTRACAO=0` na API **e** no worker, e `HEILD_SEGREDO_TOKEN` próprio, de 32 caracteres ou mais, só na API. Sem a primeira, nenhum dos dois sobe com o banco em outra máquina. É ela que exige CNPJ com dígito válido e recusa conexão de teste. Para ensaiar no ambiente de testes do provedor, usar um ambiente em demonstração.
1. Aplicar a migração no projeto do backend (nunca no HEILD-PROD, onde o wireframe grava pelo navegador).
2. **Condição do piloto:** ligar a emissão ao cofre (seção 4), numa rodada própria depois deste merge. Até lá, toda cobrança fica `pendente`, à vista, e nenhum boleto nem Pix sai: o Financeiro não entra em piloto sem isso.
3. Guardar a credencial no cofre. Ela nunca passa por `conexao_cobranca.configurar`, que recebe só a referência (`conexao_ref`).
4. Deixar a régua sem aprovar (`financeiro.configurar` com `aprovar_regua`) até o ensaio terminar.

### Asaas

1. Criar a conta de homologação e a chave de API. Cofre: cabeçalho `access_token`.
2. Sortear um segredo para o webhook, guardar no cofre e calcular o SHA-256 dele em hexadecimal.
3. `conexao_cobranca.configurar`: provedor `asaas`, ambiente `teste`, situação `ativa`, `conexao_ref`, `webhook_segredo_hash`.
4. `conexao_cobranca.listar` devolve `webhook_caminho`. Cadastrar no painel do Asaas a URL pública da API com esse caminho e o segredo como token de autenticação. Eventos de cobrança: `PAYMENT_CREATED` (é ele que acha o boleto criado depois de a resposta se perder), `PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_REFUNDED`, `PAYMENT_PARTIALLY_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_CHARGEBACK_DISPUTE`, `PAYMENT_RECEIVED_IN_CASH_UNDONE` e `PAYMENT_DELETED`.
5. `cobranca.criar` de R$ 5,00 em boleto para um CNPJ de teste, aprovar o cartão e conferir em `cobranca.obter`: via `emitida`, linha digitável e Pix.
6. Simular o pagamento no painel. Esperado: cobrança `paga`, um recebimento com a tarifa.
7. Reenviar o mesmo evento pelo painel. Esperado: nada muda; `evento_provedor.vezes` sobe.
8. Estornar no painel. Esperado: cobrança em aberto de novo e aviso no sino.
9. Repetir 5 e 6 em produção, com um cliente do próprio escritório e valor pequeno. Isso cumpre o critério do plano.

### Efí

1. Cadastrar a aplicação com escopos de Cobranças e Pix e gerar o certificado. Cofre: `client_id` e `client_secret`. Para o Pix, também o certificado que a Efí emite para a conta, na mesma credencial (#87); o boleto não precisa dele.
2. Conexão como no Asaas, com `configuracao.chave_pix` (e `configuracao.url_notificacao`, a URL pública do webhook, para boletos), em `teste`.
3. A Efí não assina o aviso. A prova é o mTLS, que se termina na borda, e o endereço secreto. Sem o mTLS na borda, não ligar em produção.
4. **Conferir na homologação o que não está confirmado:** caminho e valores da consulta do aviso de boleto (`GET /v1/notification/:token`), valores de `charge_type`, tipo de conteúdo do aviso, formato de erro da API Cobranças e o CNPJ do devedor no Pix com vencimento.
5. Emitir um Pix e um boleto, pagar, reenviar e estornar, como no Asaas. Se tudo bater, trocar `a_confirmar` para `null` em `src/provedores/efi.ts`. Até lá o sistema recusa ativar em produção, e o cofre só usa a credencial se `HEILD_CONECTORES_CONFIRMADOS` listar `cobranca_efi` (no worker e no cofre), o que também vale para o ensaio.

### Banco do escritório (Inter)

A documentação do Inter não pôde ser lida (a página é montada no navegador). O adaptador foi escrito com o que se conhece da API, **sem nada confirmado**, e está travado para produção. Antes do ensaio: comparar hosts, caminhos, campos, situações e o limite de `seuNumero` com a documentação do convênio; depois, seguir os passos do Asaas no ambiente de testes e trocar `a_confirmar`. O Inter também exige o certificado que ele emite (mTLS), que o cofre ainda não guarda: sem isso nenhum pedido passa lá.

## 4. Como ligar as outras trilhas

**Conectores e cofre (BE-E4A, no `backend` desde o #65).** Os três adaptadores já seguem o contrato que entrou: cada capacidade declara os pedidos que levam a credencial (`pedidos`: método, endereço, parâmetros e autenticação), e o cofre recusa qualquer outro. Falta ligar, e fica como **proposta à coordenação**, porque mexe na lista de conectores que é da BE-E4A:

1. Pôr `Object.values(provedores).map((p) => p.conector)` ao lado de `conectoresDeNotas()` nos quatro lugares que têm de ter a mesma lista: `servidor/src/b2.ts`, `servidor/src/cofre/servico.ts`, `pacotes/notas/scripts/worker.ts` e `publicar.ts`.
2. Em `financeiroDoWorker` (`servidor/src/cartoes-do-sistema.ts`), trocar `conectores: null` por `portaDaEstrutura((p) => conectores.chamar(p))`. O `conexao_ref` daqui é o `conexao_id` de lá.

O certificado que o banco emite (Pix da Efí e Inter) já tem onde ficar, desde o #87: os adaptadores o pedem como `mtls` com `emissor: 'fornecedor'`, na mesma credencial do `client_id`. Só o worker o apresenta. **O Asaas ainda não passa pelo cofre:** ele recusa cabeçalho com `_` no nome, e o do Asaas é `access_token`. A BE-E4A corrige no PR seguinte dela.

**Até lá a emissão fica `pendente`, à vista, e isso é condição do piloto** (decisão da coordenação: a ligação é uma rodada própria, depois do merge). `EM_DUVIDA` chama uma pessoa, e `AGUARDANDO_ENSAIO` espera, sem perder a cobrança. Não testado: a emissão passando pelo cofre de verdade.

**NFS-e (BE-E4A).** `pacotes/notas` captura e manifesta notas dos clientes; **não emite**. O Financeiro pede por `PortaNotas` (`emitir`, `consultar`, `cancelar`), com uma chave fixa por nota. Falta quem implemente. Sem a porta, a nota fica `pendente`, à vista. A alíquota e o código de tributação municipal não estão no pedido: precisam vir da configuração da emissão.

**Timesheet (BE-E7A).** Só leitura: `fechamento_timesheet` (horas do mês) e `custo_hora` (valor em uso). Os dois branches trazem o mesmo campo `interna` em `operacoes.ts` e `contratos.ts`; ao juntar, `servidor/package.json`, `executor.ts` e os contratos dão conflito: aceitar os dois lados e regenerar com `npm run contratos`.

## 5. Acréscimos em arquivos compartilhados

- `servidor/src/app.ts`: rota do webhook (corpo cru, endereço fora do log), e recusa das operações internas.
- `servidor/src/b2.ts`: registro das ferramentas, das operações e da extensão.
- `servidor/src/executor/banco-servidor.ts` e `executor.ts`: leitura filtrada por coluna (`lerPor`, teto de 2.000 linhas) e o cartão em uso (`decisao`).
- **Alçada entre pessoas, regra comum** (commit próprio): `pacotes/dominio/src/alcada.ts` (`podeAprovar`, `ErroAlcada`), `pacotes/dominio/src/erros.ts` (`SEM_APROVADOR`), `servidor/src/auth/sessao.ts` (`carregarPerfis`), `servidor/src/executor/executor.ts` (`quemDecide`, em `pedirAprovacao`) e `aprovacao.ts`. Vale para qualquer módulo:
  - Quem pode aprovar: quem o `autorizar` deixa usar a ferramenta naquele registro **e** é Administrador ou gere o setor. A operação pode exigir mais (`papel_minimo: 'administrador'` acima de um valor) e tirar pessoas (`fora`).
  - Pedido de uma pessoa, sem alçada declarada: Gestor do setor ou Administrador (Fundações, `pode_aprovar`), nunca quem pediu. Aprovado, roda como quem pediu.
  - Com `ErroAlcada`, roda com o perfil de quem aprovou. É o caso do Financeiro.
  - Recusar não exige que quem pediu ainda esteja ativo; aprovar exige, porque roda em nome dele.
  - Ninguém pode aprovar: 422 `SEM_APROVADOR`, com o que fazer, e nenhum cartão.
  - Na decisão, papel, setor e exceções são lidos do banco e conferidos de novo.
  - Pedido de integrante com dono: vale a implementação da fundação (o dono decide, salvo se a regra pede outra pessoa). O `autorizar` continua sem pedir outra pessoa por conta própria quando quem age é uma pessoa: cada módulo declara com `ErroAlcada`.
- `app/src/nucleo/cnpj.ts` e `servidor/test/cnpj.test.ts`: vieram do PR 61, por cherry-pick (d2f621c).
- `servidor/src/executor/operacoes.ts` e `contratos.ts`: campo `interna`.
- `servidor/src/executor/banco-servidor.ts` e `executor.ts`: os ids das primeiras linhas de um filtro, sem travar (`achar`), e colunas vazias no filtro (`nulas`). É o que lista as outras baixas e cobranças do mesmo valor.
- `servidor/src/executor/banco-servidor.ts` e `executor.ts`: contagem no banco sem carregar nem travar linhas (`contar`) e o campo `congelado` no cartão (o dia em que a conta do acordo foi feita, para aprovar o total que a pessoa viu).
- `servidor/src/cartoes-do-sistema.ts` e `servidor/src/executor/cancelar-cartao.ts` (novos), `executor.ts` (prazo do cartão do sistema e `cancelamentos`), `banco-servidor.ts` (`cancelamentos`) e `b2.ts` (`encaixarFila`): a fila pede cartão pelo executor. `pacotes/integrantes/scripts/worker.ts` passa a carregar o servidor. **O worker precisa de `HEILD_SEGREDO_CARTAO_SISTEMA`, o mesmo da API**: a régua assina ali o cartão que a API confere. Fora do ambiente local, ele não sobe sem um segredo próprio, nem se receber `HEILD_SEGREDO_CARTAO` ou a chave privada do selo, que são só da API (`exigirSegredosDoWorker`, `seloDoWorker`).
- `servidor/src/app.ts` e `limites.ts` (`esgotou`): o limite do webhook é por endereço. O teto por IP (`HEILD_LIMITE_WEBHOOK_ERRADO`, 120 por minuto) conta só endereço desconhecido ou segredo errado. Atrás de proxy, o IP certo depende de `HEILD_PROXIES_CONFIAVEIS` (seção 3).
- `servidor/src/executor/relogio.ts` (novo), usado em `executor.ts`, `aprovacao.ts`, `cancelar-cartao.ts` e `cartoes-do-sistema.ts`: o prazo do cartão usa um relógio que o teste injeta. Em produção é o relógio de verdade.
- `servidor/src/executor/banco-servidor.ts` e `executor.ts`: `espiar`, as linhas de uma lista de ids, numa volta só, só para mostrar, sem travar.
- `pacotes/dominio/src/alcada.ts` (`quem_pede_decide` na alçada) e `executor.ts` (`quemDecide` não tira o dono do integrante quando a alçada o declara).
- `pacotes/dominio/src/ferramentas.ts` e `aprovacao.ts`: a ferramenta tipada também declara `editaveis`. `cobranca.enviar_lembrete` não está no catálogo com o próprio nome, e era lá que se procurava.
- `app/src/telas/financeiro/comum.tsx`: o cartão do servidor nas abas do Financeiro mostra as linhas de `argumentos`, que são assinadas, e não as de `extras` (pedido da coordenação).
- `app/scripts/s07-financeiro.cjs`: o roteiro espera a busca simulada do DDA terminar antes de seguir (aval da coordenação).
- `servidor/src/config.ts`: `foraDoLocal` exportada, para o worker.
- `pacotes/notas/scripts/worker.ts` e `publicar.ts`: o worker completo e o passo de publicação ganham o Financeiro. `servidor/src/cartoes-do-sistema.ts`: `financeiroDoWorker`, usado pelos dois workers. `pacotes/cofre/src/index.ts`: exporta `acharPedido`, a regra com que a execução local dos testes confere os pedidos.
- `servidor/test/e4a-ponta-a-ponta.test.ts`: a lista das tabelas do cofre sai pelo começo do nome (`cone…`), e `conexao_cobranca` é daqui: entra na exceção que já existia para `conector_core`.
- `servidor/src/config.ts` e `servidor/src/executor/assinatura.ts`: `HEILD_SEGREDO_CARTAO_SISTEMA`, a chave dos cartões que o sistema pede (seção 18). `segredoToken` passou a ser lido quando se usa: o worker carrega a configuração e não precisa dele. `cartao-assinatura.test.ts`, `config.test.ts` e o ponta a ponta do MCP acompanham; `backend-nuvem.yml` sorteia o segredo novo. Nos documentos, as linhas dos segredos de `BE-E4A.md` e `BE-MCP.md`.
- `servidor/src/limites.ts`: `HEILD_LIMITE_WEBHOOK`.
- Na junção com o CRM (#67), `servidor/src/executor/assinatura.ts` ficou com uma lista só de operações do sistema (as duas do CRM e as duas da régua) e uma regra só (seção 22). A categoria `cobranca_honorarios` entrou nas tabelas por categoria: `pacotes/crm/src/registro.ts`, `pacotes/crm/src/ferramentas/mensagens.ts` e `pacotes/integrantes/src/envio.ts`.
- `servidor/src/executor/aprovacao.ts`: no cartão pedido pelo sistema, os `argumentos` só aceitam os campos que o sistema põe ali: um `cliente_id` posto à mão é recusado (seção 23, E). E a operação pode dizer com que entrada nasce o cartão que substitui o caducado (o nome de quem recebe).
- `servidor/src/executor/aprovacao.ts`: a operação do sistema pode responder que não sai mais (`nao_sai`). O cartão cai, o que ela gravou fica, e quem aprovou lê o motivo, em 422 (seção 24, 5).
- `servidor/src/banco/semear.ts`: a semente da demonstração preenche `valor_pago` da cobrança e da parcela, pela conta da migração (seção 24, 6).
- `app/src/ambiente/cartoes-servidor.ts`: o cartão mostra o cliente do alvo assinado antes do que está em `argumentos` (seção 23, E). É mudança em `app/`, feita a pedido da leitura.
- `servidor/test/traducao-modulos.test.ts`: três usuários se revezam. Com as ferramentas novas, um só passava do teto de pedidos por minuto (429).
- `pacotes/crm/testes/sexta-revisao.test.ts`: `cobranca_honorarios` saiu da lista das categorias que levam dado, e tem teste próprio.
- `app/src/nucleo/permissoes/regras-leitura.ts`: as dez tabelas. `decisao.ts`: a exceção da alçada em "quem pediu não decide" (seção 15).
- `servidor/src/executor/cartao.ts`: o prazo usa o relógio de `relogio.ts`.
- `servidor/vitest.config.ts`, `test/preparar.ts` e `test/banco-por-arquivo.ts`: iguais aos do #68 (BE-E2), menos o pacote dela.
- `pacotes/processos/src/dominio.ts`: **correção**. Com nome repetido no catálogo, `metadadosDoCatalogo` pegava o primeiro, do BPO, e a tela usa o último. O Gestor do Financeiro era recusado em `conciliacao.confirmar`.
- `pacotes/integrantes`: extensão no worker e a categoria `cobranca_honorarios` no envio ao cliente.
- `package.json` da raiz, `package-lock.json`, configurações de TypeScript e Vitest, CI (`npm run test:e7b`) e contratos regenerados.

## 6. Decisões (revistas pela coordenação depois da revisão independente)

1. Quem pede decide o próprio cartão, se tiver alçada, só no que cobra ou registra, e a alçada do cartão diz isso (`quem_pede_decide`). O que reduz o que o cliente deve, mexe no caixa ou não tem volta é de outra pessoa (tabela abaixo). Se não há outra com alçada, quem pediu aprova, e o evento guarda `excecao_segregacao`.
2. Escritório com um aprovador só: ele aprova a conta que lançou, e a exceção fica no evento. Acima do segundo limite não há exceção: faltam dois Administradores. `financeiro.conferir_alcada` avisa o que a equipe não cumpre, e nunca nasce cartão sem alguém apto.
3. `custo_hora.propor` virou leitura (`custo_hora.apurar`); definir o valor é do Timesheet. `remuneracao.apurar` ficou de fora.
4. Recebimento de um mês já fechado conta no caixa do primeiro mês aberto. Dinheiro sem cobrança é caixa na data em que entrou ("não identificado"); ligar depois não muda o caixa.
5. Numeração `FAT-AAAAMM-A0001`, por escritório e mês.
6. Nenhum boleto de lote sai com menos de 5 dias: vale ao preparar, ao aprovar, ao gerar a cobrança e ao emitir. Cobrança avulsa cujo vencimento passou antes de sair também ganha 5 dias.
7. A régua roda às 9h07 em dia útil (feriado nacional não conta), só depois de aprovada uma vez, e não envia lembrete sem boleto ou Pix.
8. Aviso formal e pausa parcial são sempre cartão do Administrador; a pausa nunca atinge obrigação, prazo, guia ou documento devido.
9. Emissão que a pessoa diz que não saiu: a palavra dela não prova. No Pix da Efí, a mesma via volta com o mesmo `txid`. Nos outros casos, a via antiga vai para cancelamento no provedor e só depois a nova sai. No boleto da Efí e no Inter, que não têm consulta pela nossa chave, o cancelamento de uma via sem número do provedor ainda termina na conferência da pessoa no painel.
10. Pagamento de cobrança substituída ou renegociada baixa a sucessora. Só fica solto o que não tem sucessora.

**Quem pede não aprova.** O mínimo é Gestor do Financeiro, salvo indicação.

| Ferramenta | Regra | De onde saiu |
|---|---|---|
| `cobranca.cancelar`, `cobranca.substituir` | outra pessoa | cartão sempre: 09, 1.3 (R4) e 8.2; outra pessoa: decisão 1 |
| `cobranca.propor_acordo` | outra pessoa se há desconto ou se multa e juros são dispensados; Administrador acima da política. Encargo dispensado conta como desconto, e somam os acordos anteriores da mesma dívida e tudo o que o cliente teve em doze meses | 09, 4.2 (desconto acima do percentual) e 8.2; decisão 1 |
| `acordo.quebrar` | outra pessoa | segunda revisão, 2.4; proposta ao dono |
| `despesa.perdoar`; `avulso.decidir` ao cancelar | outra pessoa | segunda revisão, 2.6 |
| `contrato.enviar_aditivo` que reduz o valor do mês (desconto, saída ou troca de serviço) | outra pessoa; Administrador acima do percentual da política, somando doze meses do cliente | 09, 4.2; terceira leitura, K |
| `reajuste.*` fora da data-base ou antes de 12 meses | outro Administrador, com motivo | 09, 4.3; segunda revisão, 2.9 |
| `cobranca.baixar_perda` | outra pessoa, Administrador | 09, 8.2 (perdoar dívida); decisão 1 |
| `recebimento.estornar` | outra pessoa | 09, 3.3 (pagamento errado é estornado); decisão 1 |
| `conciliacao.ajustar`, `conciliacao.desfazer` | outra pessoa | 09, 3.3 (ajuste); decisão 1; quarta leitura, 13 |
| `contrato.encerrar` | outra pessoa | quarta leitura, 6 |
| `contrato.criar` por menos do que o cliente pagava em contrato encerrado há pouco | outra pessoa; Administrador acima do percentual, somando doze meses | quarta leitura, 6 |
| `fechamento.fechar` | outro Administrador | decisão da coordenação, sexta leitura |
| `nfse.escritorio.cancelar` | outra pessoa | a mesma |
| `suspensao.aplicar`, pausa parcial | outro Administrador | a mesma |
| `conta_pagar.aprovar` | nunca quem lançou; Administrador acima da alçada; dois Administradores diferentes acima do segundo limite | 09, 6.1 |

Pedem cartão, mas quem pediu pode aprovar se tiver alçada: `cobranca.criar`, `faturamento.aprovar_lote`, `nfse.escritorio.emitir`, lembrete da régua, aviso formal, acordo sem desconto, aditivo que não reduz o valor e reajuste no índice e no aniversário.

**Desconto acumulado.** O limite é `acordo_desconto_max`, e compara a soma dos percentuais de aditivos e acordos do cliente em doze meses. Acordo quebrado devolve o desconto; os encargos dispensados nele continuam contando. **A fazer na política:** um percentual próprio para aditivo, porque desconto de mensalidade e de dívida são coisas diferentes. Aditivo anterior a esta entrega, sem o desconto gravado, entra pelo que mudou (`diff`).

**13º de quem entrou no meio do ano** (proposta ao dono e ao contador): `decimo_na_entrada` no contrato, `integral` (padrão, e nenhum contrato existente muda) ou `proporcional`. Proporcional são os avos dos meses desde o primeiro contrato do cliente, para que a renovação não conte como entrada: contrato de novembro com R$ 1.000,00 paga 2/12, R$ 166,67. No diluído, os centavos que faltam vão na última parcela.

## 7. Limites conhecidos
- **Primeiro mês cheio.** O contrato começa por mês: não há valor proporcional aos dias.
- **2ª via paga depois da data dela** quita a parcela. A multa e os juros que faltaram ficam em `encargos_faltando_centavos`, e a gestão é avisada; cobrar é decisão de uma pessoa.
- **Baixa manual com a origem errada.** O servidor acredita em `entrou_por`. Quem marca `fora` um pagamento feito pelo boleto vê um crédito do cliente que não existe, com aviso alto; estornar a baixa manual resolve, e o boleto fica no lugar dela. Quem marca `provedor` uma TED no mesmo valor e na mesma semana do boleto junta os dois até a TED aparecer no extrato: sem ela, nada distingue um do outro. O contrário também: boleto dito `fora`, com uma TED igual no extrato, só se separa quando o aviso chega. A tela deve explicar as duas opções.
- **Linha do extrato sem nome e de valor igual ao de uma baixa `fora`** só se concilia com ela sem perguntar se o meio não é dinheiro nem cheque (reconhecidos pelo texto do meio) e se nenhuma outra baixa ou cobrança em aberto do escritório tem o mesmo valor. Fora disso, `conciliacao.confirmar` pede `mesmo_dinheiro` e lista as outras. Sem outra do mesmo valor, o erro só se vê quando a segunda linha ou o aviso do provedor chega.
- **Resposta errada à pergunta do aviso** (`mesmo` quando eram dois) só aparece quando a linha do outro pagamento chega no extrato. Conserta-se com `recebimento.trocar_resposta`. Ela só troca a resposta de uma pessoa: o que o servidor juntou sozinho não teve pergunta, e se conserta estornando a baixa.
- **A busca do DDA e do e-mail ainda não existe no servidor.** O que há é a ferramenta que ela vai chamar (`conta_pagar.capturar`, com `origem`). Na tela, a busca é simulada e grava por `/v1/operacoes`, sem passar pela ferramenta: ali a conta de mês fechado ainda é recusada pelo banco, e a pessoa lê que nada foi gravado.
- **O caixa mostra o que se devolveu a mais do que entrou.** O provedor avisou R$ 1.000,00 e o escritório devolveu R$ 1.200,00: o caixa fica em menos R$ 200,00, e a gestão recebe um aviso alto (seção 23, C). **Exceção: mês de entrada já fechado.** O valor da baixa fica como estava, porque o retrato do mês não muda, e a gestão é avisada.
- **13º `integral` com política `diluido`.** Cada mês cobra um doze avos, a partir do início: contrato de R$ 1.000,00 que começa em julho cobra R$ 499,98 de 13º no ano, e não R$ 1.000,01. A pergunta vai ao dono.
- **Repasse somado com devolução no meio.** Se o provedor desconta do repasse uma devolução ou uma taxa avulsa, o líquido não fecha ao centavo e a conciliação recusa. Resolve-se com `conciliacao.ajustar`.
- **Segredo errado no webhook ainda consulta o banco.** O teto por IP conta só quem erra, e por isso é conferido depois do segredo (`servidor/src/app.ts`, na rota do webhook): cada tentativa custa uma leitura por índice, limitada pelo teto do endereço.
- **Baixa manual confirmada em mês fechado.** O caixa do mês não muda: fica o valor registrado, sem a tarifa. Se ele não é o bruto nem o líquido do aviso, vai para uma pessoa.
- **Crédito do cliente.** Abater é `recebimento.vincular` em outra cobrança do mesmo cliente. Devolver é feito no banco ou no provedor, e aqui se estorna o recebimento.
- **Efí (boleto) e Inter em dúvida** nunca emitem de novo sozinhos: o aviso diz o que procurar no painel (cobrança, cliente, valor, vencimento e referência) e o que responder.
- **Condição do piloto: régua por WhatsApp e e-mail depende da ligação com a fila de saída do CRM** (seção 22).
- **Condição do piloto: o cliente contestar a cobrança pelo app.** O servidor tem a ferramenta (`cobranca.contestar`, seção 20). A gestão responde em `cobranca.responder_contestacao` e registra o desfecho em `cobranca.registrar_desfecho` e vê o que espera por ela em `cobranca.listar` com `a_responder`. Faltam as telas: a do cliente ainda grava `fin.faturas.*`, estado de tela, com o acesso do escritório. Quando o app entrar com a conta do cliente, tem de chamar a ferramenta, senão a escrita é recusada e a régua não para.
- **Qualquer contato do mesmo cliente contesta qualquer cobrança dele, até o #68.** A conta do app identifica o cliente, e não a pessoa: não dá para restringir a contestação a quem cuida do financeiro da empresa. Outro cliente continua sem ver nem contestar. O #68 (BE-E2) traz a permissão por contato, e a regra entra depois dele.
- `congelado` fica dentro de `argumentos` do cartão, que a assinatura cobre inteiro.
- **Declarados na nona leitura, para depois do piloto:**
  - Pausar com data tira também o cartão do aviso formal que esperava decisão, e não só o do lembrete. Quem ainda o quer pede de novo.
  - `recebimento.listar` e `cobranca.obter` não mostram o crédito retido (quem mostra é `credito_cliente.listar`), e ele não segura a régua.
  - Passados os 90 dias da dúvida da marca, ou o prazo do pagamento informado, a régua volta sem ninguém ter respondido. Falta avisar a gestão antes.
  - A chave dos cartões do sistema é uma para todos os escritórios. O cartão só é decidido por quem está em `pode_aprovar`.
  - O lembrete não confere o selo Ed25519 antes de sair: ele sai dentro da própria decisão.
  - "Nunca entrou" não se desfaz: se o dinheiro aparecer depois, é baixa nova.
  - Marcada em dinheiro e desmarcada, ou com o boleto pago num aviso e devolvido em outro, a cobrança que o cliente tinha dito que pagou ficou paga por um momento, e isso encerra a pausa do que ele informou. A contestação dele, não (seção 20). Se não dá para saber a ordem dos avisos, a dúvida da marca segura a régua do cliente inteiro e a gestão é avisada; se dá, a régua volta a andar.
  - O caso da cobrança substituída (e não de acordo nem perda) segue a mesma regra do item 1 da seção 19, mas nenhuma leitura de fora o executou.

- **Achado fora desta trilha, corrigido na BE-SYNC (#77):** a sincronização entregava valores do Financeiro a toda a equipe.
- **Nomes repetidos no catálogo.** Vale o último, tanto em `autorizar` quanto na lista da B2. A coordenação decide se renomeia:

| Nome | Primeira definição | Última definição (a que vale) | Efeito hoje |
|---|---|---|---|
| `conta_pagar.capturar` | BPO: qualquer pessoa do setor BPO | Financeiro: gestão do setor Financeiro | quem opera o BPO é recusado |
| `conta_pagar.cancelar` | BPO: qualquer pessoa do setor; integrante pede aprovação | Financeiro: gestão; integrante **não** pede aprovação | o mesmo, e o cartão do integrante se perde |
| `conciliacao.confirmar` | BPO: qualquer pessoa do setor BPO | Financeiro: gestão do setor Financeiro | quem opera o BPO é recusado |
| `integrante.configurar` | só Administrador | setor `configuracoes`, tela `config.integrantes` | deixa de exigir o papel de Administrador |

  **Decidido pela coordenação:** uma ferramenta por nome, e o `autorizar` escolhe a regra pelo titular (escritório: aba do Financeiro; empresa do BPO: `bpo_financeiro`, com o cliente como alvo). **Falta fazer:** a mudança é em `app/src/nucleo/permissoes`, que esta trilha não altera e fica com a BE-SYNC, na segunda leva dela. Aqui, as operações só aceitam conta do escritório.
- **Cartão da régua que vence sem resposta** sai como `expirado` na rotina diária, a gestão é avisada e o passo é pedido de novo, inclusive o último. No cartão, só o texto do lembrete se edita; valor, cliente e cobrança, nunca. Os outros cartões do Financeiro não aceitam edição: recusa-se e pede-se de novo.
- Cartão da régua recusado deixa o passo como `cartao` até o passo seguinte cancelá-lo. Nada é enviado.
- Devolução parcial, contestação e cobrança apagada no painel do Asaas avisam uma pessoa; nada muda sozinho.
- CNPJ alfanumérico usa a regra única do domínio no pagador, no tomador da NFS-e e na conciliação, e vai como texto. Se Asaas, Efí e Inter o aceitam é item do ensaio. **Na entrada, fora da demonstração, o dígito verificador é conferido** (`cnpjValido`): na captura de conta a pagar, antes de incluir no lote, de emitir a cobrança e de emitir a nota. Na demonstração ele não é exigido, porque a semente tem CNPJ fictício. Para casar com cadastro que já existe, a comparação é pelo número normalizado, sem conferir o dígito.
- **Cartão só pelo executor.** Nenhum arquivo do pacote escreve em `cartao_aprovacao` (`testes/cartao.test.ts` falha se alguém voltar a fazer). O cartão da régua, do aviso formal e da pausa nasce por `pedirAprovacao`, em nome do sistema: quem decide, o resumo e a alçada saem da regra da operação. Dura cinco dias, para atravessar o fim de semana; os outros duram 48 horas. Ao pagar, cancelar ou andar a régua, o executor cancela o cartão, e só se foi o sistema que pediu e ninguém decidiu, por `cancelarCartao`, com evento na trilha.
- Se a regra recusa o pedido da régua, o passo não é gravado, um aviso chega a quem cuida do Financeiro, as outras cobranças seguem e o passo tenta de novo na rodada seguinte.
- O desconto dado num acordo não reduz a NFS-e da cobrança de origem: a nota sai pelo valor dos serviços, porque o desconto é condicionado e vem depois deles (LC 116/2003, art. 7º; STJ, AgInt nos EDcl no REsp 1.893.596/SP, indicados pela revisão). A confirmar com o contador, pela lei do município.
- Feriados são os nacionais e os bancários (Carnaval, Sexta-feira Santa, Corpus Christi). Municipais e estaduais não entram.
- Na rentabilidade, o que se recebe de um acordo conta na competência do acordo, não na da cobrança de origem.
- Estorno de pagamento de uma cobrança que já virou acordo não reabre a antiga: avisa uma pessoa.
- O fracionamento não vê contas do mesmo fornecedor a mais de 15 dias uma da outra, nem nomes diferentes sem CPF ou CNPJ. A janela de 15 dias foi confirmada pela coordenação.
- As consultas de confirmação (Efí e Inter) seguem o formato que se conhece da API; conferir no ensaio, como o resto desses dois.
- O extrato entra por arquivo OFX. Open Finance fica para a trilha dos conectores.
- **Cartão de aviso formal ou de pausa pedido antes da contestação** segue aberto depois dela. Aprovar é recusado, com o motivo; ele não cai sozinho.
- Trocar e destrocar a resposta sobre um boleto já devolvido deixa o recebimento sem `cobranca_id`. O caixa e o crédito estão certos; falta a ligação na ficha.
- Conversa por e-mail: o caminho da régua só é exercitado pelo `canal_id`, como o do WhatsApp. Não há teste com um canal de e-mail de verdade.
- O `c4c1c5d6` (Efí e Inter) não foi testado contra o cofre.
- O orçado e realizado só responde com 6 meses fechados e um orçamento aprovado.

## 8. Testes

Contra Postgres 16 local, com RLS, e provedores simulados. O simulador valida cada pedido por esquema e responde no formato da documentação (o do Inter, sem confirmação).

| Suíte | Resultado |
|---|---|
| `npm run test:e7b`: regras, provedores, workers reais, RLS, índices e cartão só pelo executor | 80 passam, 3 rodadas seguidas |
| `npm test`: servidor, com 338 testes do Financeiro de ponta a ponta, o teste por modelo (seção 13) e o da marca em dinheiro (seção 17) | 1.068 passam e 2 pulados (contas na nuvem, já eram). 3 rodadas seguidas |
| `npm run test:b2` | 60 passam, 3 rodadas seguidas |
| `npm run test:b3` | 215 passam, 3 rodadas seguidas |
| `npm run test:e4a`: cofre, conectores e notas | 112, 90 e 158 passam, 3 rodadas seguidas |
| CRM (`npm run test:e6`) | 629 passam, 3 rodadas seguidas |
| `npm run test:mcp` | 170 passam, 3 rodadas seguidas |
| Tela, modo `local` | 17 de 17 roteiros, 817 checagens, uma rodada |
| Tela, modo `api` | 21 de 22 roteiros, uma rodada: 1.165 checagens passam e 1 cai, no `identidade-da-sessao` (intermitente, corrigido pela BE-SYNC fora daqui) |
| Agente no servidor e fontes abertas | 23 (1 pulado) e 80 passam, 3 rodadas seguidas |
| Teste por modelo, fora do CI, sobre esta junção | Marca: 12 sementes com 100 roteiros cada (61005, 71003, 41002, 90001, 95001, 97001 a 97005, 99105 e 99106). Dinheiro que entra: 6 sementes com 200 (64001, 61005, 90001, 99105, 99106 e 99107). Todas passam |

Cobertos: webhook duplicado, em paralelo e fora de ordem; pagamento parcial, a maior e estorno; queda antes e depois de o provedor criar a cobrança; worker morto no meio; alçada, segregação e dois Administradores; lote repetido; mês fechado; vazamento entre escritórios; encerrar a cobrança com a chamada de emissão no ar; edição pelo aprovador; troca de credencial; baixa manual antes do aviso. Com 60 mil cobranças, em 3 escritórios, as 24 consultas capturadas usam índice, e a leitura mais lenta levou cerca de 0,2 s nesta máquina.

Nenhum teste compara data fixa com o relógio de verdade: o Financeiro usa relógio injetado. Conferido com o relógio do Node 200 dias adiantado.

As três rodadas são sobre o `backend` 2d5b3864 (#91 e #93) trazido por merge. A suíte do Financeiro também passa inteira com a porta genérica fechada (`HEILD_PORTA_GENERICA_FECHADA=1`). Cada rodada cria um banco de nome sorteado e apaga só ele.

Não testado: provedores reais, a emissão pelo cofre e pela execução dos conectores (seção 4) e o mTLS na borda.

## 9. O que mudou com os pedidos da coordenação

| Pedido | O que mudou |
|---|---|
| CNPJ pela regra do domínio | Pagador, tomador da NFS-e e conciliação usam `@heild/dominio`. A conciliação só casa o documento inteiro, com ou sem pontuação |
| Alçada no caminho comum | `quemDecide` em `pedirAprovacao` (seção 5). O Financeiro deixou de ter mecanismo próprio. BE-MCP avisada |
| Nada de data fixa contra o relógio de verdade | Nenhum teste precisou mudar: o relógio já era injetado. Conferido com o relógio adiantado |
| Ressalva da decisão 9 | Consulta que falha não destrava a reemissão. A revisão achou e corrigiu o caso de cobrança repetida |
| Ressalva da decisão 2 | Leitura `financeiro.conferir_alcada` |
| Sigilo por aba | Uma permissão por leitura, com testes por papel e por exceção |

## 10. Revisão independente: achado → o que foi feito

Cada linha tem teste. Os do servidor estão no bloco "revisão independente" de `servidor/test/financeiro.test.ts`; os de regra pura, em `pacotes/financeiro/testes`.

| Achado | O que foi feito |
|---|---|
| 1. Conciliação nunca casava pelo id e sugeria o mês seguinte | `recebimento.id_fonte` e `e2e_id` guardam o id cru. Antes de baixar, procura o recebimento do cliente sem lançamento, bruto ou líquido, com data próxima. Escolher outra cobrança para o mesmo dinheiro é recusado |
| 2. Emissão em dúvida voltava a `pendente` | Nunca volta. Procura antes de emitir, na conexão de origem |
| 3. Lote aprovado tarde emitia boleto vencido | Mínimo de hoje mais 5 na aprovação, na geração e na emissão |
| 4. 13º diluído não era cobrado | 1/12 do honorário em cada mês: R$ 1.200 viram R$ 1.300 |
| 5. Gestor contava acima do limite dele | Acima do limite só Administradores, nas duas aprovações |
| 6. Mês fechado impedia acordo | Acordo é cobrança nova, no mês aberto. Cancelar e substituir seguem recusados, e a mensagem aponta o acordo |
| 7. Fechamento quebrava com mais de 2.000 lançamentos | Contagem no banco, só do escritório e do mês |
| 8. Dinheiro sem cobrança sumia do caixa | Conta no mês em que entrou, com `nao_identificado_centavos` |
| 9. Dois contratos derrubavam o lote | Vigência sobreposta é recusada. Se já existir, o cliente vira exceção com o motivo, e o lote segue |
| 10. OFX com milhar americano | O último separador é o decimal; valor ambíguo é recusado |
| 11. Vencimento em dia sem banco | Sem encargo até o dia útil seguinte, em todas as contas; a régua não fala em atraso nesse dia nem roda em feriado |
| 12. 2ª via cobrava encargos duas vezes | O provedor recebe multa e juros zero. Pagar antes da data não vira excedente |
| 13. Reenvio com vencimento passado e via antiga solta | Vencimento refeito; a via antiga é cancelada antes de a nova sair; o simulador recusa data passada de verdade |
| 14. Total do acordo mudava; cobrança repetida | O dia do cálculo fica no cartão. Cobrança igual (cliente, competência e linhas) pede `confirmar_duplicada` com motivo |
| 15. Passo da régua preso; data inválida no OFX | Sem quem decida, o passo não é gravado. Data inválida é erro de entrada |
| Webhook sem origem conferida | Seção 1, "O aviso é pista" |
| Datas do Inter em UTC | Convertidas para o dia de Brasília |
| Limite do webhook por IP | Por endereço (seção 11, 2.3) |
| Fracionamento de contas | Soma por fornecedor (seção 11, 2.10) |
| Regra de categorização conciliava crédito de cliente | Em entrada, só sugere |
| Nomes repetidos no catálogo | Seção 7; a coordenação trata |

## 11. Segunda revisão: achado → o que foi feito

Os testes estão no bloco "segunda revisão" de `servidor/test/financeiro.test.ts`; os de regra pura, em `pacotes/financeiro/testes/regras.test.ts`.

| Achado | O que foi feito |
|---|---|
| 1.1 Cancelar durante a emissão deixava boleto vivo | A via só se encerra 90 s depois da última chamada de emissão (quando a resposta se perdia, só passou a ser verdade na terceira leitura, C). Título que chega a uma via encerrada guarda o número e volta a `cancelar`. Testado com a chamada no ar, ao cancelar, substituir, fazer acordo e dar baixa manual |
| 1.2 Avulsa repetida contra a do lote | A comparação ignora o id do item e olha o honorário. O lote separa o cliente que já pagou o mesmo honorário à mão e avisa quando há outro no mês. Testado nas duas ordens |
| 1.3 Quem aprova trocava o alvo | Nas operações com outra pessoa, editar é recusado, e o cartão segue pendente |
| 1.4 Trocar a credencial liberava cobrança repetida | Recusado com via viva ou em dúvida, também para o ambiente |
| 1.5 Escrita direta em cartão | Seção 7, "Cartão só pelo executor" |
| 2.1 Baixa manual e webhook somavam | Ligados por valor e data. Trocado na terceira leitura (A, B e E) |
| 2.2 Avulso ou reembolso em duas cobranças | Gravação condicional; se faltar linha, a cobrança do cliente é desfeita inteira e vira exceção |
| 2.3 Teto por IP | Conta só endereço ou segredo errado |
| 2.4 Acordo não pago ficava mudo | Aviso por parcela vencida e `acordo.quebrar` |
| 2.5 Lembrete com boleto cancelado | Boleto e Pix entram na mensagem na aprovação; a 2ª via limpa os da parcela |
| 2.6 Reduzir dívida sem outra pessoa | Seção 6, tabela |
| 2.7 `SEM_CONEXAO` no cancelamento | Conta como falta de resposta: ninguém pode dizer que não saiu |
| 2.8 Acordo travava aditivo do mês | Ignorado na conferência |
| 2.9 Reajuste fora do aniversário | Motivo e outra pessoa |
| 2.10 Fracionamento por nome ou data | Documento (pela raiz, seção 12, M) ou nome, e janela de 15 dias |
| Acordos seguidos | O desconto acumulado conta para a alçada |
| 2ª via paga depois da data | Seção 7 |
| Aviso `falhou` há mais de 7 dias | Avisa a gestão uma vez |

## 12. Terceira leitura: item → o que foi feito

Os testes estão no bloco "terceira leitura" de `servidor/test/financeiro.test.ts`, um ou mais por item. Cada correção foi desfeita de propósito, e o teste dela caiu.

| Item | O que foi feito |
|---|---|
| A. TED e boleto viravam um pagamento | A baixa manual diz por onde o dinheiro entrou (seção 1). Estorno só reabre o que nenhum outro pagamento cobre |
| B. Baixa pelo líquido contava em dobro | Dita `provedor`, vale o bruto do aviso, com a tarifa, também com a parcela em aberto |
| C. Resposta perdida soltava a trava | A marca da chamada fica até os 90 s; repetição e cancelamento esperam |
| D. Honorário repetido passava | O avulso digitado à mão também é comparado, e os avisos vão no resumo do cartão do lote |
| E. Baixa em acordo sem parcela | A parcela é obrigatória; valor igual em até 10 dias pede confirmação |
| F. Pix em nome do cliente casava com o boleto | Recebimento do provedor só casa com o repasse dele |
| G. Cancelamento com erro 5xx ficava mudo | Aviso depois de 3 horas em `cancelar` |
| H. Cartão da régua morria calado | `expirado`, aviso e novo pedido. O relógio do prazo passou a ser injetado na quarta leitura |
| I. 13º proporcional mudava contrato existente | Padrão `integral`; `proporcional` conta desde o primeiro contrato |
| J. Dois boletos com resposta tardia | O segundo é cancelado na hora; cancelar procura até não achar |
| K. Descontos pequenos fugiam do Administrador | Acumulado de doze meses, encargo dispensado e qualquer redução do valor do mês |
| L. Política mudava o acordo aprovado | Juros, multa e total congelados no cartão |
| M. Matriz e filial não somavam | Raiz do CNPJ ou nome |
| N. Conexão desligada perdia pagamento | Recusado com boleto valendo |
| O. Simulação ignorava o acumulado | A mesma conta do pedido |
| Cartão do sistema | O alvo não se edita |
| Procurar e emitir no mesmo prazo | A reivindicação é renovada entre os dois |
| Teto por IP antes do segredo | O segredo é conferido primeiro; só quem erra gasta o teto |
| Duas aprovações iguais ao mesmo tempo | Já resolvido pela trava do cliente; agora há teste |

Os cinco testes que afirmavam menos do que o nome foram completados ou cobertos pelos novos: ordem inversa do honorário, edição de valor, bordas de data e líquido, acordo com parcela e teto por IP.

**Mudou no comum do servidor:** `aprovacao.ts` (alvo do cartão do sistema), `cancelar-cartao.ts` (vencer cartões do sistema), `executor.ts` (a recusa de uma regra pode levar `detalhes`), `app.ts` e `limites.ts` (ordem do teto por IP).

## 13. Quarta leitura: item → o que foi feito

Os testes estão no bloco "quarta leitura" de `servidor/test/financeiro.test.ts`.

| Item | O que foi feito |
|---|---|
| 1. Repasse conciliado antes do aviso contava o boleto duas vezes | Repasse do provedor não vira crédito do cliente. Crédito sem nome vira, mas o aviso que chega depois pergunta |
| 2 e 3. Baixa dita `provedor` por engano; `mesmo_dinheiro` não corrigia a origem | O extrato em nome do cliente pergunta, e a resposta corrige a origem. A de antes fica guardada, para desfazer |
| 4. Excedente sem saída | Crédito próprio, que se abate ou se devolve sem reabrir quem pagou. O aviso sai nos três caminhos (baixa, conciliação, provedor) |
| 5. Aviso formal, 2ª via, acordo e perda com pagamento em dúvida | Recusados até a resposta. Quando a dúvida nasce, os cartões da régua caem |
| 6. Encerrar e refazer o contrato fugia da alçada | Encerrar é de outra pessoa; refazer por menos é desconto e entra na soma de doze meses, como os aditivos antigos |
| 7. Dois boletos vivos | O segundo é anotado, cancelado no provedor com nova tentativa, e avisado; `PAYMENT_CREATED` acha o que nasceu tarde |
| 8. `provedor` declarado, e o aviso nunca chega | Aviso à gestão em três dias úteis; até lá nada se cobra |
| 9. Junção com datas distantes | Junta, e com mais de dez dias pede para conferir |
| 10. Repasse que soma vários boletos | Vínculo `repasse` |
| 11. Crédito de um cliente na cobrança de outro | Recusado |
| 12. Devolução depois de desligar a conexão | A conexão desligada continua ouvindo |
| 13. Desfazer conciliação | `conciliacao.desfazer`, com motivo e outra pessoa |
| 14. Crédito à vista de quem cobra | Em `credito_cliente.listar`. Depois da quinta leitura, o crédito segura a cobrança (seção 1) |
| 15 e 16 | Anotados nas seções 7 e 2 |
| H. Um aviso por cartão vencido; relógio | Um aviso por dia, com todos; o relógio é injetado |
| Testes que faltavam | Estorno pelo provedor com outro pagamento no lugar; cobrança criada depois dos 90 s |

27 correções foram desfeitas de propósito, uma por vez: 24 derrubam um cenário, e `regua aviso` só o teste por modelo. A ordem do repasse provado e a sobra já usada são regra pura, com teste próprio em `pacotes/financeiro/testes/regras.test.ts`.

### Teste por modelo

`servidor/test/financeiro-modelo.test.ts`. O modelo é a lista dos movimentos reais (boleto pago, crédito direto, boleto da segunda cobrança, devoluções) e o que o sistema já soube de cada um. Cada roteiro sorteia de 4 a 10 passos: baixa manual com origem certa ou errada, pelo bruto ou pelo líquido; aviso cedo, tarde, repetido ou nunca; extrato com ou sem nome; repasse simples e somado; respostas certas e erradas; conciliação desfeita; crédito abatido ou devolvido; devolução, inclusive antes do pagamento; régua. Depois de cada passo confere:

- **I1.** O caixa de cada mês é a soma dos movimentos reais conhecidos, menos as devoluções feitas nele.
- **I2.** Cobrança coberta não reabre nem recebe régua, e quem tem crédito não é cobrado.
- **I3.** O crédito é o que o razão dos movimentos diz que o cliente pagou a mais, e não o que o sistema gravou. Nunca negativo. No fim, todo ele sai: abatido ou devolvido.
- **I4.** Com dúvida aberta, aviso formal, 2ª via, acordo e perda são recusados.
- **I5.** O que está em dúvida fica fora do caixa, aparece em `fechamento.conferir` e trava o fechamento.

Quando a pessoa erra, o caixa pode divergir da verdade. Aí o teste exige aviso, pergunta ou pendência no passo em que divergiu. As exceções são os casos sem como saber da seção 7, e só até o dado que falta chegar.

São 100 roteiros por execução, com semente fixa, em quatro testes de 25, mais os quatro que já acharam defeito (20261217/185, 20261586/42, 20262200/49 e 20262776/141), que correm sempre com o sorteio de quando foram achados. Metade dos sorteados vira o mês no meio, e 40% dos créditos vêm sem nome no extrato (eram 15%). Entre os passos entrou a cobrança recebida em dinheiro no painel e desfeita. Cada teste tem teto próprio. A falha imprime a semente, o roteiro e os passos. Repetir: `HEILD_MODELO_SEMENTE=20261223 HEILD_MODELO_ROTEIRO=62 npx vitest run test/financeiro-modelo.test.ts`.

**O que ele achou** (corrigido, cada um com cenário de nome próprio no bloco "quarta leitura" ou nas regras puras):

| Achado | Correção |
|---|---|
| Devolução antes do pagamento, com baixa dita `provedor`: o dinheiro devolvido ficava no caixa | O pagamento entra primeiro, e a devolução acha a baixa |
| A mesma, com a baixa dita `fora`: ninguém sabia | Aviso à gestão |
| Repasse maior que o que faltava virava sobra do cliente | Recusado |
| Crédito usado em parte: o resto perdia a cobrança de origem | O resto já nasce como crédito próprio, ligado a ela |
| Sobra já usada voltava a pagar a cobrança quando o aviso vinha menor | Descontada antes de refazer a baixa |
| Parte devolvida e depois o pagamento inteiro estornado: o caixa contava uma saída só | Contam as duas (`valor_estornado`) |
| `mesmo_dinheiro: true` juntava com o pagamento que o extrato mostrava ser outro | Vale primeiro para o que estava em dúvida |
| Repasse sem nome, menor só pela tarifa: virava crédito calado | Pergunta (folga de 5% ou R$ 10,00) |
| Crédito que já abateu outra cobrança não era achado pelo aviso do boleto | Guarda de onde veio (`veio_de`) |
| O aviso preferia a baixa de valor cheio dita por uma pessoa ao repasse que o banco mostrou | O repasse no líquido certo vem primeiro |
| Baixa e aviso com datas diferentes: o repasse não achava o par | Guarda a data do provedor (`pago_no_provedor`) |

Na sexta leitura entraram os três avisos da marca em dinheiro em qualquer ordem, respostas sobre a marca antes de ela ser desfeita, a troca da resposta (e a troca de volta) e a devolução pelo escritório depois de um erro. Pelo menos 15% dos roteiros têm erro humano.

**O que ele não cobre:** contas a pagar, dois clientes ao mesmo tempo, execução em paralelo, Efí e Inter, NFS-e e devolução parcial. Acordo, mês fechado no meio e contestação entraram no modelo da marca (seções 17, 21 e 23).

## 14. Quinta leitura: item → o que foi feito

Cada linha tem regressão no bloco "quinta leitura" de `financeiro.test.ts`; todas falham com o código anterior (3769e68).

| Item | O que foi feito |
|---|---|
| 1. Pagamento devolvido pelo escritório antes do aviso contava duas vezes | O aviso procura também o que já foi devolvido e pergunta. Se é o mesmo, o devolvido recebe o id e a tarifa. O que não voltou, até o valor da tarifa, é tarifa; acima disso, é crédito do cliente. Se a pessoa responde "não é esta baixa" e há outro já devolvido, a pergunta passa para ele. Devolvido mais do que o provedor avisou: a gestão é avisada da diferença |
| 2. Recebido em dinheiro, desfeito e pago de novo | `PAYMENT_RECEIVED_IN_CASH_UNDONE` solta o id e o boleto volta a valer (seção 1). `pago` sobre registro estornado sempre avisa |
| 2, achado ao corrigir | A marca "recebido em dinheiro" no painel do Asaas, com a baixa manual `fora` já feita, contava duas vezes e virava crédito. Agora pergunta |
| Achado pelo modelo nesta rodada | Baixa dita `provedor` e um crédito sem nome no líquido exato do aviso: o aviso se juntava à baixa calado. São dois candidatos, e agora pergunta |
| Achado pelo modelo nesta rodada | Baixa ligada por engano ao extrato, estornada pelo provedor e depois desligada: a baixa continuava valendo sem ninguém saber. Desfazer a conciliação agora faz a pergunta do item 3 (em mês fechado, só o aviso) |
| Achado pelo modelo nesta rodada | Entre dois créditos do extrato, a pergunta começava pelo do valor bruto. Repasse chega pelo líquido: começa por ele |
| Achado pelo modelo nesta rodada | Dois créditos sem nome antes do aviso, e "não é esta" sobre o primeiro: o aviso contava como novo sem perguntar do segundo. A pergunta passa para ele |
| 3. Estorno de pagamento em dúvida | A pergunta continua e trava o mês; "mesmo" leva o id e o estorno para a baixa, com o crédito que tinha sobrado dela |
| 4. Baixa em dinheiro e crédito sem nome | Dinheiro e cheque sempre perguntam. Nos outros meios, pergunta quando há outra baixa ou cobrança em aberto do mesmo valor, e a mensagem lista as duas coisas |
| 5. Repasse somado comparava `pago_em` | Usa o dia do provedor |
| 6. Aviso "devolva" não citava a baixa `fora` | Cita, com a data, e diz para estornar a baixa se era este boleto |
| 7. Migração | `valor_estornado` maior que zero e até o valor; `parte_de` referencia o recebimento; `competencia_caixa` preenchida nas linhas que já existirem |
| 8. Contrato refeito sem o 13º | O desconto compara o mês com um doze avos do 13º de cada contrato |
| 9. Teste por modelo | Seção 13, "Teste por modelo" |
| 10. 13º `integral` diluído | Descrito na seção 7; a pergunta vai ao dono |

**Eventos equivalentes nos outros provedores.** Na Efí, `settled` é a confirmação manual, é final e não se desfaz, e não traz valor: o adaptador só baixa com `paid`, então não há o que tratar. No Inter, a documentação pública não foi encontrada: continua sem conferir e travado para produção.

## 15. Encaixe na fundação (`backend` 6898ab3, b4ad4c5, d7025fc, 1e1bd11 e ef095cf)

| Regra da fundação | Como ficou aqui |
|---|---|
| Leitura fechada por padrão | As dez tabelas em `TABELAS_DO_SERVIDOR`, sem o gatilho de aviso (`mudanca`). `ATE_ENTRAR_NO_CATALOGO` saiu |
| Porta genérica | Vale a da fundação. `HEILD_FINANCEIRO_ESTRITO` e `operacaoGenericaDoFinanceiro` saíram |
| Cartão só por `pedirAprovacao`, com setor e cliente | Já era. O alvo vai em `argumentos.alvo`, e os eventos de pedir, cancelar e expirar levam o setor, o cliente e a ferramenta do cartão. O texto do pedido não repete o resumo |
| Estado só pela marca | O cancelamento usa `cancelarCartao`; a expiração, `naDecisaoDoCartao`. Os dois passam a deixar evento na trilha |
| `DECIDEM` | Nada a acrescentar: o Financeiro só decide por `aprovacao.decidir` (`cartoes.decidir`) |
| Cartão com ação pedido por pessoa | É a implementação da fundação (#58): quem pediu e a alçada gravados e assinados, execução com o perfil de agora, recusar sem exigir quem execute. Do Financeiro ficam `fora`, `papel_minimo` e a execução com o perfil de quem aprovou |
| Quem pediu não decide | Continua sendo a regra. A exceção é explícita: a alçada gravada e assinada diz `quem_pede_decide: true`, e quem pediu ainda precisa estar na lista e não estar em `fora` |
| Edição fechada por padrão | Só `cobranca.enviar_lembrete` declara `editaveis`: o texto |
| Segredo dos cartões | O worker chama `exigirSegredoDoCartao()` na partida, depois de conferir a chave pública do selo |
| Pedido pelo integrante | Segue a mesma alçada: o dono conta como quem pediu e como quem lançou, e só decide onde a alçada diz `quem_pede_decide`. A conta a pagar lançada pelo integrante ficava sem autor, e o dono podia aprová-la sozinho; corrigido |
| Aviso | Todos os do Financeiro são para a equipe (`usuario`, com a lista de quem gere). Ao cliente vai mensagem na conversa, nunca aviso |
| Partida | O worker faz a mesma exigência da API: com o banco em outra máquina, `HEILD_DEMONSTRACAO` tem de estar escrita. Antes ele assumia demonstração calado, e a conexão de teste e o CNPJ fictício passariam |

**A exceção de `decisao.ts`, caso a caso.** Só muda quem pediu decidir o próprio cartão; o resto da regra é o da fundação.

| Caso | Quem pediu decide? | Teste |
|---|---|---|
| Escritório com um aprovador só | sim, e o evento guarda `excecao_segregacao` | `financeiro.test.ts`, "quem pede não aprova o que reduz a dívida" |
| Operação que só cobra ou registra (`quem_pede_decide: true` na alçada), com quem pediu na lista | sim | `alcada.test.ts`, "só decide o próprio pedido"; `financeiro.test.ts`, "a exceção não abre" |
| A mesma, sem o campo na alçada, ou com ele escrito de outro jeito | não | `alcada.test.ts` |
| Fechar o mês, cancelar NFS-e e pausa parcial, com outra pessoa com alçada | não, nem no cartão de quando era a única | `financeiro.test.ts`, "fechar o mês, cancelar NFS-e e pausar" |
| As mesmas três, com um aprovador só | sim, e o evento guarda `excecao_segregacao` | o mesmo |
| Dois aprovadores, e quem pediu em `fora` | não | "quem pede não aprova o que reduz a dívida" e "com a porta genérica fechada" |
| Quem pediu fora da lista, ou lista por papel | não | `alcada.test.ts` |
| Alçada mudada à mão no banco | não: o banco recusa a mudança, e a assinatura não confere | "fechar o mês, cancelar NFS-e e pausar" |
| Cartão sem ação (sem assinatura), mesmo com `alcada` escrita nos argumentos | não | `alcada.test.ts`; `financeiro.test.ts`, "a exceção não abre" |
| Pedido pelo integrante, com o dono em `fora` | não | `financeiro.test.ts`, "pelo integrante" |

**Com a segunda leva da BE-SYNC (d7025fc, #84), o que mudou à mão:**

- Os gatilhos do Financeiro que respeitam a restauração perguntam a `heild.em_restauracao()`. Teste: o login da API, com a marca ligada à mão, não mexe em mês fechado nem apaga ("o login da API, com a marca da restauração ligada à mão").
- `config.ts` ficou o da BE-SYNC (`NODE_ENV` que começa com `prod`), com `foraDoLocal` exportada para o worker.
- `aprovacao.ts` ficou o da BE-SYNC. `editaveisDoPedido` (`executor.ts`) passou a olhar também os `editaveis` da ferramenta tipada: sem isso, o texto do lembrete deixava de se editar.
- A recusa de mês fechado agora chega à pessoa. O texto do banco passou a dizer o que fazer: "A competência 2026-10 está fechada. Lance no mês aberto, ou reabra este com motivo."
- Os nomes repetidos do catálogo ficaram na versão do `backend`. Nenhuma tabela do Financeiro que é nova vai ao app do cliente.

**Com o cofre, os conectores e o selo da decisão (1e1bd11, #65), o que mudou à mão:**

- **O selo cobre a exceção.** Ele assina o pedido inteiro do cartão, e `quem_pede_decide` e `fora` estão dentro dele (`argumentos.alcada`). Mudar um dos dois depois da decisão desfaz o selo. `pode_aprovar` fica fora do selo, mas quem decide foi conferido pela API antes de assinar. Teste: "o selo da decisão cobre a exceção". Nenhum passo da fila do Financeiro age por causa de um cartão aprovado: o ato roda na API, na transação da decisão.
- **O worker completo não tinha o Financeiro.** `publicar` e o worker de `pacotes/notas` não criavam nem consumiam as filas daqui: com só eles no ar, emitir cobrança dava erro na API. Agora têm.
- **O worker entra com o login dele** (`app_worker`). Os testes de ponta a ponta e o teste por modelo rodam os passos da fila com esse login. Isso achou um defeito: na conexão do worker, a ronda das baixas ditas do provedor sem aviso parava com erro de data. Corrigido, e o mesmo cuidado foi para o cursor das listas.
- **Provedores.** `conferido` saiu: vale o `a_confirmar` do contrato. Os testes conferem cada pedido pela mesma regra do cofre.
- Todo worker local, o dos testes também, pede `HEILD_WORKER_LOCAL=1`.
- As duas portas de webhook convivem: a daqui é `/v1/webhooks/cobranca/:endereco`, e a dos conectores, `/v1/webhooks/:conector/:chave`.

**Com a leva 3 da fundação (fd85f09, #86):** as escritas de pessoa do Financeiro passam pelo executor e já param no prazo do pedido. As duas que gravam fora dele, `faturamento.preparar_lote` e `extrato.importar`, passaram a usar `comEscritorioNoPrazo`. A mesma chave com o primeiro pedido em andamento responde 409 (`PEDIDO_EM_ANDAMENTO`), e impasse do banco responde 503, para a tela repetir.

**Com o envio em dúvida da E4A (db3729e, #85):** `publicar.ts` e `worker.ts`, em `pacotes/notas/scripts`, ficaram com o Financeiro e com `procedimentosDoWorker` como função. A porta local daqui passa `anotarEnvio` vazio: quem guarda a marca do envio é a execução dos conectores, que o Financeiro ainda não usa.

**Com o Timesheet (ef095cf, #83):** as tabelas `custo_hora` e `fechamento_timesheet` são as dele; `custo_hora.apurar` lê a fotografia do mês fechado (seção 18). Os roteiros `s06` e `s06b`, que falhavam antes, passam. A migração desta entrega foi renomeada para depois das dele; se outra entrar antes do merge, muda de novo.

## 16. Sexta leitura: item → o que foi feito

Cada linha tem regressão no bloco "sexta leitura" de `financeiro.test.ts`; 22 dos 26 testes falham com o código anterior (c65c390), e os outros quatro são os casos que já davam certo.

| Item | O que foi feito |
|---|---|
| 1. "Desfeito" do Asaas apagava boleto pago, com os avisos fora de ordem | "Desfeito" só age na marca em dinheiro; sobre qualquer outra coisa, só avisa. Boleto pago (ou devolvido) sobre a marca a desfaz e entra. Se a marca estava numa baixa manual, pergunta. Todas as ordens dos três avisos têm teste |
| 2. Mês fechado mudava calado | O fechamento é recusado com dúvida de qualquer mês até o que se fecha, também pela data do estorno. A resposta que mudaria um mês fechado é recusada |
| 3. Linha sem nome ligada direto a uma cobrança | Se há baixa ou cobrança do mesmo valor em outro lugar, pergunta antes e lista as duas |
| 4. "Mesmo" errado não tinha conserto | `recebimento.trocar_resposta`: Gestor do Financeiro ou Administrador, com motivo, mês aberto e trilha. Refaz o efeito nos dois sentidos. Recusa o que já foi feito por cima (crédito usado, devolução, conciliação) e diz o que desfazer antes |
| 5. Marca em dinheiro com mais de uma baixa `fora` | A segunda pergunta também as aceita e começa pela parcela da via. Desfeita a marca, valor e origem da baixa voltam |
| 6. Devolvido mais do que o provedor avisou | Era limite declarado. Corrigido depois (seção 23, C): o caixa mostra a diferença |
| 7. Tarifa sumia na devolução cheia | Continua em `tarifas_centavos` |
| 8. Montar a pergunta travava linhas de outros clientes | Os candidatos são lidos sem travar |
| 9. Teste por modelo | Piso de 15% de roteiros com erro humano. Sorteia as ordens dos avisos do item 1, a troca da resposta (com ida e volta, e a conta tem de ser a mesma) e a devolução pelo escritório depois de um erro |
| Crédito e régua | Seção 1 |
| Conta a pagar de mês já fechado | Antes, `conta_pagar.capturar` só recusava: a conta que o DDA ou o e-mail trazia não ficava em lugar nenhum, e ninguém era avisado. Agora a que uma busca ou um integrante traz entra como pendência no primeiro mês aberto, com o mês de origem em `competencia_fechada`, e a gestão recebe "Chegou conta de mês fechado". O mês fechado não muda. A busca seguinte a reconhece: nem outra conta, nem outro aviso. Só uma pessoa diz em que mês ela fica (`conta_pagar.classificar` com `competencia`: o mês aberto, ou o dela, depois de reaberto). Antes disso ela não se aprova, e o mês aberto não fecha. Quem lança à mão lê a recusa, com o mês aberto indicado |
| Achado pelo modelo nesta rodada | Trocar a mesma resposta duas vezes falhava com 409: o aviso à gestão repetia o id. Cada ato gera um aviso novo |
| Achado pelo modelo, sementes 50, 53, 55 e 58 | Desfazer a marca em dinheiro não desfazia tudo o que a resposta sobre ela tinha mudado. Agora voltam: a origem das baixas de que se disse "outro" (sem isso, o boleto pago depois contava duas vezes); o valor da baixa já devolvida, com o crédito que a resposta criou; o valor da baixa que tinha virado crédito; e o da baixa cuja sobra já tinha pago outra cobrança. Quando não dá para voltar (o mês fechou, ou o crédito que nasceu da marca já foi usado), nada muda e o aviso à gestão diz isso |

## 17. Sétima leitura: item → o que foi feito

Cada linha tem regressão em `financeiro.test.ts` ("7ª leitura", ou no teste da conta de mês fechado).

| Item | O que foi feito |
|---|---|
| 1. Baixa de cobrança renegociada virava crédito solto | Desfeita a marca, a baixa só se solta se a cobrança dela ainda se refaz. Com o saldo em acordo, a cobrança substituída ou dada por perdida, ela fica onde está, e a gestão é avisada |
| 2. "Não deu para voltar" mudava a conta | Valor, sobra, alocação, encargos e a resposta guardada ficam como estão. Saem só a ligação com o provedor e a origem que a marca tinha dito: sem isso, o boleto pago depois entraria como outro dinheiro, sem pergunta. A resposta sobre uma marca que não existe mais não se troca: trocá-la a traria de volta |
| 3. Conciliação errada e desfeita deixava crédito falso | `conciliacao.desfazer` recusa se há crédito sem nome no líquido exato do boleto que fica solto, e diz o caminho: desfazer também a conciliação dele e conciliar de novo; ou, se é outro dinheiro, `mesmo_dinheiro: false` |
| 4. "Desfeito" antes da marca, e marca repetida | Os avisos da marca guardam o `dateCreated` do Asaas, e vale o mais novo. No mesmo segundo ou sem hora, a marca não conta, a gestão recebe aviso de prioridade alta e a régua das cobranças abertas daquele cliente para por 90 dias (o máximo do sistema). Ela volta com o boleto pago ou quando uma pessoa a retoma |
| 5. Conta do DDA descartada voltava a cada busca | Para uma busca ou um integrante, a cancelada já é conhecida: a recusa traz o motivo do descarte. À mão, uma pessoa pode lançar de novo |
| 6. Contestada não segurava o fechamento | Segura |
| 7. `fechamento.conferir` não mostrava essas contas | `contas_de_mes_fechado` (total) e `contas_a_decidir` (as primeiras 50) |
| Modelo | Roteiro só da marca em dinheiro (`roteiroDaMarca`): entre responder e desfazer, sorteia acordo, perda, fechamento e reabertura, e uso ou devolução do crédito. Confere que cada recebimento se explica, que "não deu para voltar" deixa tudo idêntico e que, devolvido tudo, nada fica pago. Com o defeito 1 ou o 2 de volta no código, ele falha |
| Achado aqui: erro 500 ao conciliar crédito sem nome | Com muitas cobranças ou baixas do mesmo valor, de clientes diferentes, montar a pergunta passava do teto de voltas do executor. O fechamento com 50 dúvidas também. As linhas agora são lidas em lote |
| Achado pelo modelo novo: estornar o que já voltou inteiro | Se o provedor avisou menos do que a baixa e a sobra dela já tinha sido devolvida, o estorno falhava com o erro do banco. Agora a recusa diz quanto já voltou |

**Para saber:**

- Quem pode lançar conta consegue criar a pendência de mês fechado dizendo origem `dda` ou `email`. O efeito é só travar o fechamento até uma pessoa classificar ou descartar a conta.
- A porta do Asaas aceita o conteúdo do aviso com o segredo certo, sem consultar o provedor de volta. Quem tiver o segredo consegue forjar pagamento; por isso ele é guardado só como hash, e se troca em `conexao_cobranca.configurar`.
- No item 2, a coordenação pediu nenhuma escrita. Ficou uma: saem a ligação com o provedor e a origem que a marca tinha dito, pelo motivo da tabela. Nada do que conta no dinheiro muda.
- No item 3, se o crédito falso já voltou ao cliente, desfazer a conciliação não pergunta: o dinheiro saiu, e o acerto é com o cliente. Desde a oitava leitura, a gestão é avisada, com o valor.

## 18. Oitava leitura: item → o que foi feito

Cada linha tem regressão em `financeiro.test.ts` ("8ª leitura"), e a do segredo em `cartao-assinatura.test.ts`. As correções dos itens 1, 2, 3, 6 e 7 foram desfeitas uma a uma: em todas, a regressão falha.

| Item | O que foi feito |
|---|---|
| 1. A resposta dada sobre a marca valia depois para o boleto | A resposta guardada pertence a um aviso. Quando um aviso se junta sozinho à baixa, a resposta antiga sai dela. `recebimento.trocar_resposta` recusa se a baixa não tem mais aviso ligado, ou se o ligado não é aquele de que se respondeu |
| 2. Marca, marca, desfeito, com valores diferentes | A marca mais nova, com outro valor ou outro dia, desfaz a anterior e entra no lugar dela, com aviso que diz os dois valores. Se a anterior estava numa baixa manual, a baixa volta ao que era e a nova é perguntada. Se a hora não diz qual é a última, fica a registrada, a gestão é avisada e a régua espera. Testado nas seis ordens de chegada, com a certa maior e com a certa menor |
| 2, achado aqui pelo modelo (semente 312). Cobrança já fora do contas a receber, e um aviso menor que a baixa | A cobrança não se refaz, e a baixa passava a valer menos sem ninguém saber; um aviso maior depois criava crédito que nunca entrou. Agora a gestão recebe aviso com o que faltou, e a sobra se conta sobre o que a baixa cobre |
| 3. A pausa por dúvida apagava pausas de outros, e não segurava o lembrete já pedido | Cada pausa é uma linha de `pausa_regua`, com dono (`marca`, `informado`, `pessoa`) e motivo. A régua só anda quando não resta nenhuma. `cobranca.regua_pausada_ate` e o motivo passaram a ser o resumo, a mais longa, para a tela. Detalhes abaixo |
| 4. O modelo da marca nunca fechava o mês | Fecha: pedia como Gestora, e fechar é da Administradora. Cada passo tem um mínimo de vezes que tem de dar certo, senão o teste falha. Entraram o caixa mês a mês, a régua, o pagamento informado, a pausa combinada, a dúvida sem hora, a correção da marca (três avisos, valores e ordem sorteados) e o crédito retido |
| 5. O worker exigia o segredo dos cartões da API | Chave própria para o cartão pedido pelo sistema, `HEILD_SEGREDO_CARTAO_SISTEMA`, a única que vai ao worker. A API confere com ela só cartão cujo ator é o sistema, sem pessoa, integrante nem conexão por trás, e de uma operação da lista fechada (lembrete, aviso formal e pausa parcial). O cartão chega à pessoa como pedido pelo sistema (`pedido_por_tipo`). O worker sobe em produção sem o segredo dos cartões de pessoa e sem o do token |
| 6. Crédito que só a marca criou continuava livre | Fica retido (`recebimento.credito_retido`): não abate, não se separa e não se devolve, e o saldo do cliente não o conta. O aviso diz o valor, e quanto dele já tinha sido usado. A gestão decide com `recebimento.decidir_retido`: entrou, e vira crédito; ou nunca entrou, e sai do caixa no dia da decisão. O boleto pago que confirma a baixa também o libera |
| 7. Conciliação desfeita com o crédito falso já devolvido | A gestão recebe aviso com o valor devolvido. A conciliação se desfaz como antes |
| "O crédito derruba os cartões" falhando sozinho | Era o filtro: o teste dependia da aprovação da régua, feita por outro. Agora ele mesmo a faz, e passa sozinho e na suíte |

**Quando cada pausa acaba:**

| Dono | Vale para | Sai quando |
|---|---|---|
| `marca` | todas as cobranças do cliente, inclusive as que nascerem depois | o provedor diz o que valeu (boleto pago, ou marca ou desfazer com hora mais nova); a cobrança da dúvida fica paga; uma pessoa a retira; ou 90 dias |
| `contestada` (seção 20) | a cobrança | só a resposta da gestão (ou o cancelamento da cobrança, que dá razão ao cliente). Nem pagamento, nem prazo, nem acordo |
| `informado` | a cobrança | ela fica paga inteira (pagamento em parte não solta); uma pessoa a retira; ou o prazo da política |
| `pessoa` | a cobrança | a data combinada, ou uma pessoa |

- Segurar derruba, no executor, os cartões que a régua já tinha pedido, o do aviso formal também (limite, seção 7). E `cobranca.enviar_lembrete` recusa em pausa, para o cartão que tenha escapado. O aviso formal e a pausa parcial recusam só nas duas primeiras: a pausa combinada para os lembretes, não a decisão do Administrador.
- Retomar (`cobranca.pausar_regua` com data nula) tira uma pausa por vez: a que se disser em `pausa_id` ou, sem ele, a que a tela mostra. `cobranca.obter` lista as que restam, em `pausas`.
- Na substituição da cobrança, as pausas seguem para a nova. No acordo, só a da marca: o que se combinou sobre a dívida antiga acaba com ele.
- A pausa que estava só na cobrança (de antes desta entrega, ou gravada pela tela da demonstração) conta como da pessoa.

**O modelo.** `roteiroDaMarca` confere, além do que já conferia: M7, a resposta guardada é sobre o aviso ligado à baixa; M8, a régua não cobra quem pagou, informou que pagou, tem crédito, dúvida ou pausa; M9, vale o valor da última marca. "Idêntico" compara também a resposta, a origem, a ligação com o provedor e o lançamento. As exceções são as do desvio aceito na sétima leitura: sai a ligação com o provedor, a origem volta à que a pessoa disse, e o crédito que só a marca criou fica retido. Os quatro roteiros fixos correm com o sorteio de quando foram achados, sem os passos novos. Quatro dessas correções, desfeitas uma a uma (resposta que ficava, segunda marca ignorada, pausas soltas juntas, cartão que ficava esperando), fazem o modelo falhar em 150 roteiros. Volume nesta rodada: no código final, 800 roteiros inteiros (sementes 312, 341, 343 e 344, 200 cada) e 1.600 da marca em dinheiro (as mesmas, 100 cada, e 321 a 324 e 331 a 334, 150 cada), sem falha. A 312 falhava antes da correção que está na tabela da seção 18.

**Para saber:**

- **Custo da hora.** Num mês que o Timesheet já fechou, `custo_hora.apurar` lê o valor da fotografia do fechamento, e as horas produtivas da definição que existia quando ela foi tirada: uma definição nova que valha desde antes não muda mês fechado (combinado com a BE-E7A; `financeiro-custo-hora.test.ts`). E a definição já usada num mês fechado não muda mais: o banco recusa (trava da BE-E7A, `20261223200000_e7a_custo_hora_usado.sql`).
- **Crédito retido que já foi usado.** O que só a marca criou e já pagou cobrança, ou já voltou ao cliente, não se desfaz: o aviso diz quanto foi, e uma pessoa decide.

## 19. Nona leitura: item → o que foi feito

Cada linha tem regressão em `financeiro.test.ts` ("9ª"), que falha sem a correção.

| Item | O que foi feito |
|---|---|
| 1. Marca corrigida em cobrança com acordo ou perda criava crédito falso | Entra só a diferença. A cobrança que já saiu do contas a receber não se refaz: quando a marca dela cai, o recebimento guarda o que ela continua tendo como pago (`extras.ficou_pago`). O próximo aviso do mesmo pagamento cobre isso primeiro, sem mexer nela, e só o resto vai para a cobrança que recebe ou vira crédito. Se o novo valor é menor, a gestão lê quanto falta. A regra é uma só para a marca corrigida, para a desfeita e refeita e para o **boleto pago depois da marca**, que tinha o mesmo defeito e a leitura não citava |
| 1, quando o resto pode ser uma baixa já feita | O resto ficava retido, e a gestão dizia se era outro dinheiro. **Trocado na décima leitura (seção 21):** o pagamento inteiro espera a pergunta |
| 2. "Nunca entrou" era lido depois como devolvido | Deixou de ser parte estornada. O valor sai do recebimento para `recebimento.nao_entrou`, e o que saiu do caixa no dia da resposta tem registro próprio (`nao_entrou_em`), arquivado, fora de toda conta de estornado e de devolvido. `resultado.apurar` ganhou `nao_entrou_centavos`, separado de `estornado_centavos`. O mês em que o dinheiro contou não muda |
| 3. A segunda resposta "mesmo" guardava o valor inflado como o de antes | O de antes é sempre o que a pessoa escreveu, também quando a marca anterior não deu para voltar. Muda só se o banco conciliou ou alguém devolveu depois. Se a gestão diz que o retido entrou, ele passa a fazer parte da baixa |
| 4. O rótulo do cartão escolhia outra operação | A edição só executa a operação que o cartão guarda: rótulo de outra é recusa |
| 4. O resumo do cartão do sistema não era conferido | Ele entrou no que a chave do sistema assina. E, antes de executar, a API refaz o resumo pela regra da operação, sem gravar, e recusa se for outro: o que se escreveu aqui, que nem quem tem a chave do sistema mostrava um texto e mandava outro, **não era verdade**: os valores em reais e a entrada que a tela mostra ficavam de fora. Fechado na décima leitura (seção 21) |

**Exemplos do item 1**, cobrança de R$ 1.000,00 com marca de R$ 600,00:

| Depois | Marca nova | Antiga paga | Acordo paga | Crédito | Aviso |
|---|---|---|---|---|---|
| acordo dos R$ 400,00 | R$ 1.000,00 | R$ 600,00 | R$ 400,00 | 0 | cobriu, e o resto foi para o acordo |
| perda dos R$ 400,00 | R$ 1.000,00 | R$ 600,00 | | R$ 400,00 | cobriu, e o resto é crédito |
| acordo ou perda | R$ 500,00 | R$ 600,00 | 0 | 0 | faltam R$ 100,00 |
| acordo ou perda | R$ 600,00, outro dia | R$ 600,00 | 0 | 0 | cobriu |

**Cartão do sistema aberto na hora da publicação:** a assinatura passou a cobrir mais, e o cartão pedido antes não confere. Recusado, vale o passo seguinte da régua; sem resposta, vence em cinco dias e é pedido de novo. Nada disso está no ar ainda.

**O modelo** passou a ter livro próprio do dinheiro: o que o provedor diz agora, o que cada pessoa escreveu, o que o roteiro devolveu e o que nunca entrou. O estado do sistema é conferido contra ele.

- M7 confere também qual é a marca (pelo valor) e se o valor de antes é o que a pessoa escreveu.
- M10: cada recebimento tem o valor que o roteiro fez entrar, e só está devolvido o que alguém devolveu. É contra isso que "quem pagou" se confere: a régua lê as cobranças, M2 e M11 as ligam aos recebimentos, e M10 os liga ao dinheiro.
- M11: a cobrança que não se refaz, que M2 pulava, tem pago o que os recebimentos dela explicam, mais o que ficou sem recebimento; e não há crédito antes de cobrir isso.
- `decidir_retido`, a marca depois do acordo ou da perda e a correção no meio do roteiro entram por rodízio, com mínimo de vezes.

**Prova.** Cada um dos três defeitos de dinheiro, posto de volta sozinho, faz o modelo falhar em 100 roteiros (semente 902): o 1 em M11, o 2 em M10 e o 3 em M7. As três travas do item 4 foram tiradas uma a uma, e em todas a regressão falha. Os números da bateria, já com o #85, estão na seção 8.

## 20. Contestação pelo app do cliente

`cobranca.contestar` (`cobranca_id`, `motivo`), a única ferramenta do Financeiro aberta à conta do cliente. A equipe também a usa, para registrar o que chegou por outro canal.

- **Só a cobrança dele.** A de outra empresa, e a que ainda está em preparo, respondem como a que não existe.
- **A régua para.** Pausa própria em `pausa_regua`, de dono `contestada` e motivo "contestada pelo cliente". O lembrete e o aviso formal que esperavam aprovação caem, e outros não saem enquanto isso. O valor não muda.
- **A gestão do Financeiro é avisada**, com o motivo. Contestar de novo antes da resposta responde `JA_DECIDIDO`.
- **Só a resposta da gestão a encerra**, por decisão da coordenação. O pior caso é o cliente contestar, pagar e o pagamento voltar, às vezes pedido por ele mesmo no banco: a régua não pode cobrar sozinha quem está em disputa.
  - Paga, a cobrança sai da régua porque não tem o que cobrar, e a contestação continua aberta. Se o pagamento voltar (no mesmo aviso, em outro, com a marca em dinheiro desfeita ou por estorno à mão), a cobrança reabre com a contestação e a pausa como estavam, e o aviso do estorno diz isso.
  - Os 90 dias de `ate` são só a data que a tela mostra: vencidos, a régua continua parada. É escolha minha: soltar por prazo seria encerrar sem resposta.
  - `cobranca.pausar_regua` com `ate: null` recusa a contestada e aponta a operação certa. As outras pausas saem como antes.
  - Na substituição e no acordo, segue para a cobrança que ficou no lugar. Dada por perdida, continua na lista até a resposta.
- **Responder:** `cobranca.responder_contestacao` (`cobranca_id`, `resposta`, `texto`), só do Administrador ou do Gestor do Financeiro.
  - `recusada`: a régua volta a andar.
  - `aceita`: na cobrança que ainda se cobra, é recusada com a orientação de cancelar ou substituir antes. Cancelar já grava a resposta "aceita", com um texto fixo (o motivo do cancelamento é da equipe). Substituir não responde sozinho, porque pode ter outro motivo: responde-se na nova. Já paga ou em acordo, a resposta é aceita e abre a pendência do valor.
- **O valor da aceita em cobrança paga ou em acordo** vira pendência do Financeiro. Só fecha com `cobranca.registrar_desfecho` (`cobranca_id`, `desfecho`, `texto`), da mesma gestão: `devolvido`, `abatido_na_proxima` ou `nada_a_devolver`, com o motivo. É registro: nenhum dinheiro se move. A devolução de verdade é do PR da emissão, com o cofre e prova de decisão.
- **Se o dinheiro da aceita volta,** a cobrança reabre e continua parada, com ou sem desfecho: a régua não cobra quem tinha razão. A gestão a cancela ou substitui, e isso encerra a contestação. Sem desfecho registrado, ela não fecha calada:
  - O provedor confirmou a devolução de tudo o que pagava a cobrança quando ela foi aceita: o desfecho `devolvido` sai sozinho (`automatico: true`), com o valor e a data, e o cliente o lê.
  - Voltou só uma parte pelo provedor, ou foi estorno à mão, ou marca em dinheiro desfeita: a pendência continua na lista, já com a cobrança cancelada, até uma pessoa registrar.
- **O que a gestão vê:** `cobranca.listar` com `a_responder: true` traz as que esperam por ela, pagas ou não. Cada item traz `contestacao` e `contestacao_espera: { de, desde, dias }`; `de` é `resposta`, `desfecho` ou `cancelamento` (aceita, e em aberto de novo).
- **Lembrete à gestão** aos 3, 7 e 15 dias, e depois a cada 15, uma vez em cada, para as três esperas. Conta em dias corridos e roda com a régua diária, em dia útil: o que cai no fim de semana sai no dia útil seguinte. Nada sai ao cliente.
- **O que volta ao cliente** é a cobrança dele, sem a régua nem o histórico, com `contestacao: { em, motivo, resposta?, valor? }`; `resposta` é `{ em, decisao, texto }` e `valor` é `{ em, desfecho, texto, automatico? }`. Sem resposta, "Contestação em análise". Recusada, ele lê a resposta e pode contestar de novo.

Em arquivos comuns: `contestacao` em `CAMPOS_DO_CLIENTE` (`leitura.ts`) e no tipo `Cobranca`; a ferramenta no catálogo (`app/src/nucleo/permissoes/ferramentas-financeiro.ts`); em `servidor/src/executor/cliente.ts`, a conta do cliente que muda uma tabela só do servidor respondia erro 500, e agora segue a regra das tabelas que o app dele não recebe; e um caso no `s10-app-cliente`, no modo `api`, pela API, porque a tela ainda não chama a ferramenta.

Testes: "o cliente contesta pelo app", com o token do cliente; "10ª. pagamento não encerra a contestação do cliente", nos três caminhos e no estorno à mão; "10ª. a contestação não fica esquecida", com os lembretes, o desfecho, o dinheiro que volta depois dele, e os clientes: o próprio não responde a contestação dele, e o outro não a responde nem a lê; e o caso do `s10-app-cliente`.

## 21. Décima leitura: item → o que foi feito

Os três defeitos de dinheiro eram a falta das mesmas três regras. O código passou a cumpri-las num lugar só cada uma, e o modelo as confere contra o dinheiro do roteiro. As regressões estão em `financeiro.test.ts` ("10ª"): as quinze da leitura falham no código anterior (`aa56a374`), e as três que o modelo trouxe depois caem sem a correção delas.

| Regra | Como se cumpre |
|---|---|
| **I.** O que o provedor confirmou (boleto, Pix) entra inteiro, e nunca é retido nem reduzido por decisão sobre marca | Nenhum pagamento retém mais nada ao entrar. Se ele cobre o que uma cobrança já fora do contas a receber tinha como pago, e o resto pode ser uma baixa já feita, o pagamento **inteiro** espera a pergunta que já existe (é o mesmo ou são dois?). Com qualquer resposta, cobre primeiro o que faltava (`cobrirNaResposta`). Só uma marca que caiu deixa crédito retido |
| **II.** O retido é calculado, e não acumulado | `repartirRetido`, em `regras.ts`: é sempre a conta inteira (o que a marca disse, menos o que a pessoa digitou), limitada ao que ainda está livre. Desfeita a marca com volta, o retido volta ao de antes. Com outra marca já ligada à baixa, `decidir_retido` recusa "nunca entrou": é o que o provedor diz agora, e a saída é desfazer a marca no painel dele |
| **III.** Restaurar um estado anterior não cria de novo o que já se usou | Trocar "mesmo" por "outro" sem mudança de valor deixa a sobra onde está (livre, separada, abatida ou devolvida), e o evento diz quanto já tinha sido usado. Com mudança de valor, passa por `partesLivres`, que recusa se alguma parte já foi usada |

| Item | O que foi feito |
|---|---|
| O próximo aviso nunca chega | O aviso de marca desfeita, e o de boleto pago e devolvido, dizem quanto a cobrança com acordo ou perda tem como pago sem dinheiro, e não só "decida como cobrar" |
| `decidir_retido` com o retido igual ao recebimento inteiro (`valor` 0) | Não se alcança: a baixa digitada vale mais que zero, e o retido é só o que passa dela. Há uma recusa explícita, para nunca chegar ao banco e virar erro 500 |
| 4. O cartão do sistema mostrava uma coisa e mandava outra | Antes de aprovar, com ou sem edição, a API refaz o cartão a partir do comando assinado, sem gravar nada (`conferirCartaoDoSistema`). O comando não pode ter nada além da operação e de um argumento; a `entrada`, que a tela mostra e a edição usa, tem de ser idêntica a esse argumento; o cliente e o setor têm de ser os da cobrança; o texto do pedido tem de estar inteiro no resumo; e `extras`, que não é assinado, só pode ter o que se edita. Diferente, recusa |
| O cartão não mostrava a mensagem que saía | O lembrete dizia "com o boleto ou o Pix que valer na hora do envio", e o aviso formal não mostrava o texto. Agora o resumo traz a **mensagem inteira**, com o boleto, o Pix, a conversa, a pessoa e o canal, e é ela que sai. O que se envia fica também em `argumentos.congelado`, que é assinado, e a operação confere de novo ao executar |
| O que o sistema calcula muda entre o pedido e a decisão (valor, prazo do aviso formal, boleto, destinatário) | Não é alarme: o cartão é cancelado e nasce outro, com o conteúdo de agora (`VERSAO_DESATUALIZADA`, com o id do novo em `detalhes.cartao_novo`), e o passo da régua passa a esperar o novo. O texto do lembrete já vinha pronto e congelado, com datas por extenso |
| Quem aprova o cartão do sistema | Quem pode fazer aquela operação naquele registro pela regra de agora (`exigirCartao`), e não a lista nem a alçada que vieram no cartão |
| A baixa que cobria também uma cobrança com acordo cai com o boleto devolvido | Achado pelo modelo (sementes 41002 e 41004). A falta sumia: ninguém lia que a cobrança tinha como pago um dinheiro que voltou. Ela volta a ficar anotada, e o aviso do estorno diz quanto |

**Exemplo da regra I.** Cobrança de R$ 1.000,00, baixa de R$ 500,00, marca de R$ 300,00 respondida "outro", perda do resto, e o boleto de R$ 1.000,00 pago:

| Resposta | Cobrança tem como pago | Crédito | Caixa |
|---|---|---|---|
| ainda sem resposta | R$ 800,00 | 0 | R$ 500,00, e o mês não fecha |
| "mesmo": a baixa era parte do boleto | R$ 800,00 | R$ 200,00 | R$ 1.000,00 |
| "outro": são dois pagamentos | R$ 800,00 | R$ 700,00 | R$ 1.500,00 |

**O que a chave do sistema ainda permite.** Quem a tiver pode pedir um cartão verdadeiro, com o texto que quiser, para uma cobrança que existe. A pessoa lê exatamente esse texto, o valor, o cliente e o boleto antes de aprovar. E o `app_worker`, que envia mensagens, continua podendo gravar uma mensagem sem cartão: isso é permissão do banco, não do cartão.

**O modelo escondia dois defeitos.** Dois ajustes meus da rodada anterior mudavam o valor esperado para o que o sistema tinha. No código anterior, com o modelo de antes deles, os seis roteiros apontados (58004/128, 58005/77, 58005/175, 58009/143, 912/56 e 916/144) falham em M10; com os ajustes, cinco dos seis passavam. Os ajustes saíram. No código de agora, os seis passam nas três versões do modelo (antes dos ajustes, no meio e com eles).

- O esperado de cada baixa é o que a pessoa escreveu ou o que o provedor disse no roteiro, e não o que o sistema guardou.
- M13: nenhuma baixa some, e o que o provedor diz da primeira cobrança está num recebimento só.
- M14: o retido de cada baixa é o que a marca somou ao que a pessoa escreveu, até o que está livre; e zero em tudo o mais.
- M12: a contestação que o cliente vê é a que ele fez, em qualquer situação da cobrança, e a pausa dela está de pé até a gestão responder. Não há exceção para pagamento. Dois em cada dez roteiros começam contestados, e em parte deles a gestão responde com a cobrança paga, logo antes de o dinheiro voltar: o sorteio quase nunca chegava lá.
- Passos novos: trocar a resposta (nos dois sentidos), baixa no acordo, contestar, substituir a cobrança, e o dia do pagamento sorteado, perto ou longe da baixa.

**O que o modelo rodou.** 200 roteiros da marca em dinheiro por semente:

- As da leitura: 912, 916 e 58001 a 58010. As que já tinham falhado: 41002, 41004, 58006, 61003, 61005, 71003, 71005 e 71008. Novas: 81001 a 81024.
- Todas passam. 912, 916 e as 58001 a 58010 (menos a 58006) rodaram antes dos três últimos ajustes na conta do modelo, que vieram de 71003, 71005 e 71008; o código do Financeiro não mudou depois.
- Os três caminhos (acordo, retido e correção da marca) se revezam por número de roteiro, em vez de sorteio: só no sorteio, o modelo quase não chegava aos defeitos repostos.
- **Prova inversa:** cada um dos quatro defeitos, posto de volta no código, faz o modelo falhar em 100 roteiros.

**O que ele achou nesta rodada, no sistema:**

- 61003: o boleto pago e devolvido no mesmo aviso encerrava a contestação do cliente, e a régua voltava a cobrá-lo. Agora nenhum pagamento a encerra, em caminho nenhum (seção 20; regressão "10ª. pagamento não encerra a contestação do cliente").
- 41002 e 41004: a baixa que cobria também uma cobrança já em acordo caía com o boleto devolvido sem anotar a falta. Agora anota e avisa.

**E na conta do próprio modelo,** onde o sistema estava certo:

- 58006: a marca nova pode cobrir direto o que faltava na cobrança que não se refaz.
- 61005 e 71003: **esta conclusão estava errada.** A diferença de R$ 100,00 era real, e foi corrigida (seção 23, C).
- 71005: o modelo não via o pagamento entre duas conferências. Deixou de importar: pagar não encerra mais a contestação.
- 71008: numa baixa que ainda não pagou nada, o valor inteiro está livre, e pode ficar retido.

**O que a bateria achou no cartão.** Com duas conversas do mesmo cliente a menos de um segundo uma da outra, a fila e a API escolhiam conversas diferentes: o cartão do lembrete caducava ao ser aprovado, sem nada ter mudado. As duas agora escolhem a mais recente, com desempate pelo `id`.

## 22. Junção com o CRM (#67)

- **Migração:** passou a se chamar `20261225100000_e7b_financeiro.sql`. Faixas reservadas pela coordenação: #93 `20261224120000` (já entrou), #95 `20261224150000`, #90 `20261225090000`, esta `20261225100000`, #68 `20261225110000`. Se a ordem de entrada mudar, quem entrar depois renomeia.
- **Cartão do sistema:** `OPERACOES_DO_SISTEMA` tem as quatro operações, `crm.conversa.responder`, `crm.mensagem.enviar_modelo`, `financeiro.cobranca.enviar_lembrete` e `financeiro.suspensao.aplicar`. A regra é a mesma para todas: pedido pelo sistema, sem dono, e o CRM ou o executor, nunca os dois no mesmo cartão. Regressão em `cartao-assinatura.test.ts`.
- **Clientes-piloto (D-31):** a régua lia só o modo da categoria. No automático, mandaria a cliente fora da lista `envio_pilotos`. Agora usa `modoDeEnvioPara`, a regra comum: fora da lista, vale o cartão.
- **Conversa por WhatsApp ou e-mail:** com canal ligado, o banco só aceita mensagem gravada pelas ferramentas do CRM. O lembrete daria erro no banco. **A régua ainda não envia por esses canais:** ela não pede cartão, marca o passo como `a_escrever` e avisa a gestão, para uma pessoa escrever pela conversa. Aprovar um lembrete pedido antes de o canal ser ligado é recusado com a mesma orientação. Na conversa do chat do app, tudo segue como antes.
- **Condição do piloto: "régua por WhatsApp e e-mail depende da ligação com a fila de saída do CRM".** É o uso principal do lembrete, e hoje a régua só envia na conversa do chat do app. A coordenação aprovou fazer a ligação em PR próprio, pela ferramenta do CRM, com cartão do sistema e selo, junto da prova de decisão (BE-E4A e BE-E6). Hoje a saída do CRM só aceita mensagem aprovada com cartão do CRM (`pacotes/crm/src/aprovado.ts`), e o cartão da régua é do executor.

### O lembrete que o cliente não recebeu

- **`a_escrever`:** a gestão foi avisada, o cliente não. Vale para a conversa num canal do CRM e para a cobrança ainda sem boleto nem Pix. `avisado` ficou só para o passo que tem a gestão como destino, e `enviado`, para o que saiu.
- **Um aviso à gestão por passo.** O passo guarda o texto que devia sair, para a ligação com o CRM o encontrar.
- **A cobrança mostra** `lembretes_a_escrever` em `cobranca.listar` e em `cobranca.obter` (nesta, com o texto pronto e o boleto de agora), até alguém escrever ou dispensar. Paga, pausada ou contestada, a lista vem vazia.
- **`cobranca.resolver_lembrete`** (`cobranca_id`, `passo_id`, `desfecho`: `escrito` ou `dispensado`, `motivo`), da gestão do Financeiro. Dispensar pede motivo. Escrito um lembrete, os anteriores da mesma cobrança ficam `dispensado`, e não contam como escritos. O sistema não percebe sozinho que alguém escreveu na conversa: é preciso registrar.
- **Aviso formal:** tinha a mesma falha. Aprovado sem mensagem (canal do CRM, ou cliente sem conversa), era dado como feito, e a pausa parcial podia vir em cima dele. Agora fica `a_escrever`, e `aviso_formal_em` só é gravado na entrega. Até lá, outro aviso formal e a pausa parcial são recusados, e a régua avisa que falta entregar. Dispensado, a régua o propõe de novo no passo seguinte do Administrador.

### O que as telas precisam (BE-SYNC)

**Condição do piloto:** o Financeiro tem as operações; faltam as telas de contestação e de lembrete a escrever. A coordenação as pôs na entrega das telas do app e do Financeiro (BE-SYNC).

| Tela | Operação | Campos | Quem pode |
|---|---|---|---|
| Contestar uma cobrança (app do cliente e equipe) | `cobranca.contestar` | `cobranca_id`, `motivo` | A conta do cliente, só na cobrança dele; a equipe do Financeiro |
| Cobrança paga sem dinheiro (na ficha) | `cobranca.obter` | `pago_sem_dinheiro_centavos`: quanto dela consta como pago por um pagamento que caiu. Zero, a tela não mostra nada | Quem lê as cobranças do Financeiro |
| O que o cliente lê | leitura da própria cobrança | `contestacao: { em, motivo, resposta?: { em, decisao, texto }, valor?: { em, desfecho, texto, automatico? } }`. Sem `resposta`, "Contestação em análise" | O cliente, só as dele |
| Lista "a responder", com os dias de espera | `cobranca.listar` com `a_responder: true` | `contestacao`, `contestacao_espera: { de, desde, dias }`; `de` é `resposta`, `desfecho` ou `cancelamento` | Quem lê as cobranças do Financeiro |
| Responder à contestação | `cobranca.responder_contestacao` | `cobranca_id`, `resposta` (`aceita` ou `recusada`), `texto` (o cliente lê). `aceita` em cobrança em aberto é recusada: cancele ou substitua | Administrador ou Gestor do Financeiro |
| Registrar o desfecho do valor | `cobranca.registrar_desfecho` | `cobranca_id`, `desfecho` (`devolvido`, `abatido_na_proxima` ou `nada_a_devolver`), `texto` (o cliente lê). Só quando `de` é `desfecho` | Administrador ou Gestor do Financeiro |
| Lembretes a escrever | `cobranca.listar` e `cobranca.obter` | `lembretes_a_escrever: [{ passo_id, tipo, dias_do_passo, desde, porque }]`; `tipo` é `lembrete` ou `aviso_formal`. Só o `obter` traz `texto`, pronto para copiar | Quem lê as cobranças do Financeiro |
| Resolver o lembrete | `cobranca.resolver_lembrete` | `cobranca_id`, `passo_id`, `desfecho` (`escrito` ou `dispensado`), `motivo` (obrigatório em `dispensado`). Não envia nada | Administrador ou Gestor do Financeiro |

**Os nomes dos estados,** para as telas e a demonstração:

| O que a tela diz | Como o servidor grava |
|---|---|
| Em análise | `contestacao` sem `resposta`; `contestacao_espera.de` = `resposta` |
| Respondida | `contestacao.resposta.decisao` = `aceita` ou `recusada` |
| Aceita, falta o desfecho do valor | `contestacao_espera.de` = `desfecho` |
| Aceita, e a cobrança em aberto: falta cancelar ou substituir | `contestacao_espera.de` = `cancelamento` |
| Desfecho | `contestacao.valor.desfecho` = `devolvido`, `abatido_na_proxima` ou `nada_a_devolver` |
| Lembrete a escrever | passo da régua em `a_escrever`; tratado, `escrito` ou `dispensado` |

A régua que para é a da cobrança inteira, e não só o passo da vez. Os lembretes à gestão saem aos 3, 7 e 15 dias, e depois a cada 15.

Tratar já feito por outra pessoa responde `JA_DECIDIDO`: a tela relê. Não há filtro para listar só as cobranças com lembrete a escrever.

Regressões: "com o CRM: sozinha, só para o cliente-piloto" e "cliente só com WhatsApp: três passos da régua", em `financeiro.test.ts`.

## 23. Leitura independente do `77c6df3c`: item → o que foi feito

As regressões têm o nome "11ª", em `servidor/test/financeiro.test.ts`. Tirando cada correção, a regressão dela cai. Isso inclui a guarda de `voltarAoQueEra` (a sobra da baixa é zerada antes de ela se desfazer), que antes se dizia aqui inalcançável: a releitura achou o caminho, e sem ela o crédito passa de R$ 500,00 a R$ 800,00 (regressão "13ª, 2").

| Item | O que foi feito |
|---|---|
| **A.** Trocar a resposta recriava crédito já devolvido | A troca é recusada se uma parte que a resposta criou já voltou ao cliente. Toda restauração passa por `partesLivres`, que recebe as partes e recusa ou devolve todas: não há ramo que filtre. O que voltou antes da resposta continua valendo |
| **B.** Contestação | Um teste por caminho: baixa manual estornada; boleto pago e devolvido em um aviso e em dois; marca desfeita; crédito abatido; conciliação; resposta à dúvida; troca da resposta; `pausar_regua` sem data e sem `pausa_id`; acordo e acordo quebrado; 90 dias. O modelo passa por eles |
| **B.** Cartão pedido antes da contestação, aprovado depois | Lembrete, aviso formal e pausa parcial: a aprovação é recusada, nenhum cartão nasce no lugar, e nada sai ao cliente. Vale com o cartão já aberto na tela de alguém |
| **C.** As cinco sementes | Abaixo |
| **D.** Lembrete na conversa errada | Vai à conversa mais recente **não arquivada** do cliente, e a saudação leva o nome do contato **daquela** conversa. Se a conversa mudou entre o pedido e a aprovação, o cartão novo já traz o nome certo. Vale na fila e na API |
| Junção com o #91: a conversa transferida é só leitura | O lembrete e o aviso formal podiam ir à antiga: o aviso da transferência é gravado nela e pode deixá-la com hora mais nova, e, com a que continua arquivada, ela voltava a ser a escolhida. Agora a fila e a API pulam a transferida. Se a transferência vem depois do cartão, ele não sai, e o novo mostra a conversa que continua. Regressões "12ª" |
| **E.** `argumentos.cliente_id` forjado | O cartão do sistema só aceita os campos que o sistema põe, e a tela mostra o cliente do alvo assinado |
| **E.** Pagamento parcial prendia o cartão | Pago em parte antes da decisão, o cartão velho caduca e nasce outro, com o valor de agora. Só sai o que se aprovou no novo |
| **E.** "Outro" sem resto avisava R$ 0,00 | Sem resto, não há aviso de crédito |
| **E.** A falta só aparecia no aviso | `cobranca.obter` traz `pago_sem_dinheiro_centavos`, e o histórico da cobrança diz quanto ficou pago sem recebimento |
| **E.** Quem contesta | Declarado na seção 7, até o #68 |
| **E.** Retido antigo com boleto por cima | Teste com boleto de R$ 1.300,00 e R$ 300,00 retidos, inteiro na baixa e já separado: nada fica retido |
| **E.** Dois testes "3f" que se sujam | Não estão neste repositório: são das sondas da leitura |

### O vencimento no cartão

O vencimento chega ao cliente, e o sistema o empurrava sem dizer. Agora o cartão mostra a data que sai e o que acontece se a emissão atrasar. São duas regras, e as duas já existiam (`vencimentoAoSair`, usada também na emissão):

| Cobrança | Data no cartão | Se a emissão atrasar |
|---|---|---|
| Do lote, e a que substitui uma do lote | A do contrato, ou hoje mais 5 dias, a maior | A menos de 5 dias do vencimento, vence 5 dias depois de sair |
| Avulsa, acordo e a que substitui uma avulsa | A que a pessoa escolheu | Só muda depois do próprio dia: vence 5 dias depois de sair |

O cartão do lote traz quantas cobranças vencem em cada data, e o cliente, o valor e o vencimento das 10 de maior valor. As outras estão na lista do lote (`lote_faturamento.obter`), que mostra, por cliente, o valor e a data que vão ao provedor, pela mesma conta e no mesmo instante. **Pendência da trilha da tela:** mostrar essa lista por cliente antes de aprovar. O selo dessa regra e a conferência pelo cofre ficam para o PR da prova de decisão (BE-E4A).

Regressões: "11ª. o vencimento do cartão…", que comparam o texto do cartão com o corpo do pedido ao provedor simulado, inclusive com a data empurrada, e "13ª, 4", para as 10 maiores e a lista.

### C. De onde vem a verdade

**Entrou** o que o provedor confirma agora. Sem confirmação dele, o que a pessoa escreveu à mão. **Saiu** o que voltou de fato. Se saiu mais do que entrou, o caixa mostra a diferença, negativa, e a gestão é avisada.

- 61003/190, 71005/136 e 71005/88: o esperado antigo estava certo.
- 71008/151: o novo é mais exato.
- 61005/107 e 71003/177: **a diferença de R$ 100,00 é real.** O sistema dizia que a baixa valia o que tinha voltado, e o caixa fechava em zero. Era defeito, e foi corrigido.

**61005/107**, cobrança de R$ 1.010,70:

| Passo | Entrou, e quem diz | Voltou | Caixa |
|---|---|---|---|
| 1. TED lançada à mão, R$ 1.210,70 | 1.210,70, a pessoa | 0,00 | 1.210,70 |
| 2. Marca em dinheiro de R$ 1.310,70, "é a mesma" | 1.310,70, o provedor | 0,00 | 1.310,70 |
| 3. A sobra de R$ 300,00 volta ao cliente | 1.310,70, o provedor | 300,00 | 1.010,70 |
| 4. Trocar para "é outro": **recusado**, a sobra já voltou | 1.310,70, o provedor | 300,00 | 1.010,70 |
| 5. A baixa é estornada, e voltam R$ 1.010,70 | 1.310,70, o provedor | 1.310,70 | 0,00 |
| 6. A marca vira R$ 606,42, "é a mesma" | 606,42, o provedor | 1.310,70 | −704,28 |
| 7. A marca é desfeita: ninguém mais confirma, e vale o que a pessoa escreveu | 1.210,70, a pessoa | 1.310,70 | **−100,00**, e a gestão é avisada |
| 8. Nova marca de R$ 1.210,70, "é outro" | 1.210,70 a pessoa, e 1.210,70 o provedor | 1.310,70 | 1.110,70 |
| 9. No fim, o segundo dinheiro também volta | 2.421,40 | 2.521,40 | **−100,00** |

**71003/177**, cobrança de R$ 1.017,70:

| Passo | Entrou, e quem diz | Voltou | Caixa |
|---|---|---|---|
| 1. TED lançada à mão, R$ 1.217,70 | 1.217,70, a pessoa | 0,00 | 1.217,70 |
| 2. Marca de R$ 1.317,70, "é a mesma" | 1.317,70, o provedor | 0,00 | 1.317,70 |
| 3. A sobra de R$ 300,00 volta | 1.317,70, o provedor | 300,00 | 1.017,70 |
| 4. A baixa é estornada, e voltam R$ 1.017,70 | 1.317,70, o provedor | 1.317,70 | 0,00 |
| 5. A marca vira R$ 610,62, "é outro" | 1.217,70 a pessoa, e 610,62 o provedor | 1.317,70 | 510,62 |
| 6. Trocada para "é a mesma" | 610,62, o provedor | 1.317,70 | −707,08 |
| 7. Outra baixa à mão, R$ 254,43 | 610,62 o provedor, e 254,43 a pessoa | 1.317,70 | −452,65 |
| 8. A marca é desfeita | 1.217,70 e 254,43, a pessoa | 1.317,70 | 154,43: **−100,00** do primeiro dinheiro, e a gestão é avisada |

**O modelo não lê mais do sistema o que devia conferir.** Ele guarda um livro só do roteiro: o que entrou, o que voltou, em que mês, e o que pagou outra cobrança. Do sistema, lê apenas em que registro está o pagamento do provedor. O crédito sai dessa conta: o que nasceu, menos o que se usou e o que voltou. Conferências novas: M15 (a cobrança em aberto tem pago o que o roteiro pôs nela) e M16 (só não dá para voltar ao de antes da marca quando o roteiro sabe por quê). Entraram os passos de retomar a régua, quebrar o acordo contestado, boleto por cima do retido, e o provedor devolvendo depois do escritório.

### O que o modelo novo achou no sistema

| Semente/roteiro | Defeito | Correção |
|---|---|---|
| 80/60 | "É a mesma" pela segunda vez, sobre baixa já devolvida: nascia de novo um crédito já usado | O crédito que já existe se desconta |
| 3/14 | O aviso de "devolvido a mais" não dizia quanto cobriu falta antiga | O texto diz |
| 2/74 | Devolvida pelo escritório e também pelo provedor: o crédito dela que tinha pago outra cobrança continuava valendo | Ele cai, a cobrança reabre e a gestão é avisada. Vale nas duas ordens |
| 81001/50 | O que o provedor devolveu além do escritório saía no mês da devolução antiga | Sai no mês em que saiu |
| 90001/9 e 90004/75 | A mesma, e depois "eram dois": a devolução do provedor se perdia | O aviso guarda que foi devolvido |
| 1/93 e 90032/1 | Origem devolvida, e o crédito dela pagava cobrança já em acordo: ela ficava paga, sem nada dizer que não há dinheiro | Fica anotado em `pago_sem_dinheiro_centavos` |
| 90021/16 e 90055/46 | A sobra tinha pago a própria cobrança, e a marca caía: a baixa ficava com o valor da marca | Volta ao que a pessoa escreveu |
| 90021/31 | Escreveu R$ 501,55, a marca disse R$ 300,93, isso voltou, e a marca caiu: os R$ 200,62 restantes não eram de ninguém | São crédito do cliente, com aviso |
| 90046/96 | Voltou ao cliente mais do que o provedor diz que entrou, e a cobrança continuava paga | Ela reabre |
| 90045/4 | A conta do que já se usou esquecia a parte que cobria falta antiga | Entra na conta, e a gestão é avisada |
| 90060/76 e 90066/0 | A sobra que pagava a própria cobrança contava como usada em outra | Volta para dentro da baixa antes de refazer a conta |

Do livro do próprio modelo, onde o sistema estava certo: 41002/77, 90016/94, 90018/75, 90072/90 e 90082/26.

## 24. Releitura do `6f2dd739`: item → o que foi feito

As regressões têm o nome "13ª". Desfazendo cada correção, uma de cada vez (11 mutações), a regressão dela cai.

| Item | O que foi feito |
|---|---|
| **1.** O texto aprovado mudava no envio | O nome de quem recebe só se escreve ao **preparar** o cartão, a partir do texto da política guardado no passo. O que a pessoa aprovou, editado ou não, sai letra por letra: não há mais função que troque palavra no texto (`paraQuemRecebe` saiu). Irmão achado: na **segunda** troca de contato a saudação ficava com o nome antigo. O aviso formal já saía do texto congelado no cartão, e o boleto anexado é o que o cartão mostrou, conferido na hora |
| **2.** A guarda alcançável | Regressão com o roteiro da releitura |
| **3.** O modelo | Abaixo |
| **4.** O cartão do lote | As 10 de maior valor, o total e as contagens por data; a lista do lote com a data de agora |
| **5.** Cartão preso | A conversa ganhou canal (ou deixou de existir) depois do pedido: o cartão cai com o motivo, o passo fica `a_escrever` (ou `sem_conversa`) com o texto, e a gestão é avisada, como em quem já tinha canal. Pedido por uma pessoa, o lembrete a quem tem canal continua recusado na hora |
| **6.** `valor_pago` do que já estava pago | A migração preenche: a cobrança e a parcela pagas, pelo valor delas; a que recebeu em parte ou virou acordo, pelos recebimentos confirmados. Vem antes dos gatilhos do mês, e vale também em mês fechado. Conferido com a migração aplicada a um banco com as cobranças antigas dentro. A semente da demonstração, que entra depois da migração, faz a mesma conta (`servidor/src/banco/semear.ts`) |
| Achado aqui, pelo livro novo do modelo | A marca em dinheiro sem baixa criava crédito, ele voltava ao cliente, e a marca caía. O caixa ficava certo, negativo, mas o aviso não dizia que saiu dinheiro que nunca entrou. O mesmo na devolução anotada aqui por mais do que o provedor devolveu, quando são a mesma. Agora os dois dizem quanto ("13ª, 3") |

### O modelo

Com o **defeito A reposto** (a troca que recriava crédito já devolvido), 6 sementes com 100 roteiros da marca cada (61005, 71003, 41002, 90001, 97001 e 99101) fazem **42 acusações**: 36 do M17 e 6 do M2. Todas caem, em 5 a 9 roteiros cada, e a contagem é por baixo: cada metade da semente para na quinta falha. Antes, o sorteio não chegava lá.

- **A baixa já devolvida.** Um roteiro em cada dez da marca devolve a baixa inteira, junta a ela um boleto maior, usa ou não o crédito que nasce, e troca a resposta. Metade deles vai certo ao crédito já devolvido. O teste exige um mínimo de vezes com o crédito já devolvido e a troca recusada.
- **64001/109.** A conta do prejuízo contava uma parte arquivada. Era do modelo; o sistema estava certo. Também do modelo, 99105/58: R$ 1,99 tomados por tarifa numa devolução parcial, com a do provedor ainda em dúvida.
- **Livro do usado.** O que pagou outra cobrança, o que voltou e o que ficou retido se contam no roteiro. Quando uma cobrança sai do contas a receber, o que ela tinha como pago, e por quem, passa ao livro: dali em diante ele não muda (M18), e o que o dinheiro de pé não cobre é falta, e não crédito. O crédito esperado não usa mais `extras.ficou_pago`, nem a soma das faltas, nem as notificações.
- **M17.** Se voltou ao cliente mais do que entrou, pelo livro, a gestão leu o valor. É o que acusa o crédito que nasce de novo depois de devolvido.

**O que ainda se lê do sistema, linha por linha:**

| Onde | O que se lê | O que o segura |
|---|---|---|
| M3, `nasAbertas` | O `valor_pago` das cobranças que ainda se refazem | M15 compara cada uma com o que o roteiro pôs nela; M2, com os recebimentos dela |
| `levouAoSair` | Quem pagava o quê, uma vez, no passo em que a cobrança sai do contas a receber | O total dela já foi conferido pelo M15 enquanto se refazia, e depois não muda (M18) |
| `onde` | Em que registro está o pagamento do provedor | M13: um só, com o valor que ele disse |
| M1 e M11 | `ficou_pago`, partes e avisos | São conferências do sistema com ele mesmo, e não entram mais na conta do crédito |
| Primeiro modelo, `doSistema` | O prejuízo e a tarifa, **só** nos roteiros em que a pessoa errou: o dinheiro pode estar ligado ao movimento errado, e o livro não diz em que registro está | Sem erro da pessoa, tudo sai do livro |
| Primeiro modelo, `regua` | O que abateu a segunda cobrança, do `valor_pago` dela | A régua também é conferida pelo segundo modelo (M8) |

**O lembrete em conversa arquivada ou transferida não está no modelo**, que é do dinheiro e tem uma conversa só por cliente. Fica nos testes fixos "11ª, D", "12ª" e "13ª", na fila e na API.
