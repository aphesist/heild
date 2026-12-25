# BE-E2 · Documentos, arquivos e app do cliente

Fase F2 da `ARQUITETURA.md` e o "índice sem cópia" do `ARMAZENAMENTO.md` (seção 1). Branch `be-e2-arquivos`, criado de `backend`. Nada foi aplicado em nuvem.

## 1. O que está pronto

| Parte | O que faz | Onde |
| --- | --- | --- |
| Armazenamento de objetos | Uma interface, dois destinos: S3 com KMS (assinatura SigV4 própria, sem SDK) e servidor local com o mesmo protocolo. A URL pré-assinada vale 5 minutos e confere tamanho, tipo, SHA-256 e uso único no envio | `pacotes/arquivos/src/objetos` |
| Documentos e entrega | Ferramentas `documento.*`, mais pastas visíveis e `guia.informar_pagamento`. O arquivo nunca passa pela API | `src/ferramentas/documentos.ts`, `src/extensao.ts` |
| Índice sem cópia | Varredura da pasta do escritório, raio-X, versões, arquivos movidos e sumidos; cópia de processamento de 72 h, cópia de entrega de 7 dias, busca do original sob demanda, gravação em `Heild/Recebidos` e `Heild/Entregáveis` | `src/trabalhador`, `src/armazenamento` |
| Leitor em Python | OCR em português, texto de PDF, extrato (OFX, CSV e PDF), XML de nota, miniatura. Tem teto de memória, CPU e tamanho; não executa nada do arquivo. Em produção é um serviço à parte, sem segredo (seção 8) | `trabalhadores/documentos` |
| E-mail de saída | Interface com adaptador SES v2 e caixa de saída local em pasta | `src/email` |
| App do cliente | Convite por link de uso único, login por pessoa, troca de empresa, pendências, pedidos, conversa, ciência, link compartilhado, zip do mês. A aprovação de pagamento do BPO só funciona na demonstração (seção 2.3) | `src/ferramentas/cliente.ts`, `src/ferramentas/bpo.ts`, `servidor/src/arquivos.ts` |
| Captura de downloads da extensão | `documento.preparar_envio` e `documento.registrar` aceitam o token de dispositivo, com o recorte da pessoa dona dele | `servidor/src/dispositivo.ts` |
| Recorte de acesso | O que a pessoa do cliente lê e grava, por empresa, área e visibilidade, em todas as portas | `CAMPOS_DO_CLIENTE` em `app/src/nucleo/permissoes/leitura.ts`; `servidor/src/executor/recorte.ts` (áreas do login e documento) e `cliente.ts` (o que ele grava) |

São 56 ferramentas novas (`servidor/contratos/ferramentas.json`) e três rotas sem sessão: `POST /v1/app-cliente/convite/ver`, `POST /v1/app-cliente/convite/aceitar` e `POST /v1/links/abrir`.

## 2. Falhas que já existiam e foram fechadas

O recorte do app do cliente tinha cinco furos no código anterior à E2:

1. Uma sessão de cliente gravava linha de **outro cliente** por `/v1/operacoes`.
2. O `sincronizar` e o fluxo de eventos entregavam ao cliente **documento não visível** e de área restrita.
3. `fechamento_timesheet` (custo-hora e honorário), `sessao_trabalho`, `item_confirmacao`, `lead` e `pulso_portal` iam para o cliente no `sincronizar`.
4. `documentos.atualizar`, pela porta genérica, deixava um Colaborador trocar visibilidade, hash e dono. Fechado para os documentos do índice (`backend_id` `arq:`); os da semente continuam como eram, porque a tela ainda usa essa porta.
5. O cliente recebia **texto interno do escritório**: a tarefa inteira (descrição, checklist, responsável, risco), a observação da ficha, o resumo da conversa e os avisos dirigidos à equipe que citassem a empresa. Agora ele só recebe a tarefa que é pedido dele ou espera algo dele, com os campos dessas telas; os outros três ficam de fora. Vale no `sincronizar`, no aviso do SSE, na leitura e na resposta das escritas (`projetar`, em `recorte.ts`). Se o navegador regravar a linha cortada, o que ele não vê fica como estava.

### Holerite e folha: quem lê

**Decisão da coordenação, a confirmar pelo dono.** Holerite, folha e os demais documentos de pessoal são lidos por quem tem vínculo com o DP, membro ou gestor, e pelo Administrador. O Gestor de outro setor não lê: até o dono decidir, fica o lado restrito (coordenação, 23/12). Antes, toda a equipe com o cliente na carteira lia.

A regra é uma tabela só, "tipo de documento → quem lê", em `app/src/nucleo/permissoes/documentos.ts` (`QUEM_LE_DOCUMENTO` e `podeLerDocumento`), e vale na lista, na busca, no link, no texto, na miniatura, nas entregas, no `sincronizar`, no aviso do SSE, no Assistente e nas escritas. Três detalhes:

- dado de pessoal gruda: folha, holerite ou sinal deles no arquivo fecham o documento, seja qual for o tipo dito e seja quem for que disse, até uma pessoa do DP ou um Administrador dizer que não é (seção 2.9);
- o evento de um documento de pessoal leva o setor DP; enquanto o tipo não é conhecido, o evento não diz o nome do arquivo, porque a trilha não se reescreve;
- no app do cliente, folha exige a área `folha`, e holerite nunca sai por link compartilhado. **O login do app é da empresa, não do empregado:** quem tem a área `folha` vê os holerites da empresa. Um acesso por empregado não existe; se vier a existir, precisa de regra própria.

## 2.1. Achado → o que foi feito

Primeira revisão independente do PR #68. Cada linha tem teste; a maior parte está em `servidor/test/e2-revisao.test.ts`. O que a segunda revisão achou em cima disto está na seção 2.2.

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | O leitor Python roda como o worker, na mesma rede | Em produção é um serviço à parte, sem segredo e sem rota ao banco: recebe uma URL pré-assinada de leitura e devolve JSON. Sem `HEILD_LEITOR_URL`, a produção sobe com os documentos desligados e diz o motivo. Em desenvolvimento, filho sem rede e com o próprio `/proc` (como root, também com outro usuário); o teste prova que ele não lê o ambiente do pai. Seção 8 |
| 2 | A leitura do conteúdo publicava documento interno | A pasta dita ao registrar fica. A leitura nunca torna visível: guarda a pasta como sugestão (`pasta_sugerida`) e uma pessoa confirma. Na varredura, nada aparece ao cliente antes de alguém confirmar de quem é a pasta (`raiox.obter` traz `a_confirmar`; `raiox.decidir` confirma) |
| 3 | Área do login não valia nas escritas; dupla aprovação do BPO se burlava | Cada ferramenta do cliente declara a área. Quatro ferramentas novas de BPO: `pagamento_lote.aprovar`, `.recusar`, `pagamento.liberar` e `alcada.aceitar`. O nome e o login saem da sessão, o mesmo login não conta duas vezes e só aprova quem o cartão chama. A alçada é só do sócio |
| 4 | A porta genérica aceitava tabela sem `cliente_id` | O login do cliente não grava nada por `/v1/operacoes`: só pelas ferramentas dele. A entrada de demonstração, sem login, grava só numa lista fechada de tabelas e não decide cartão |
| 5 | `documento.classificar` com o setor dito por quem chama | Exige o setor do tipo atual e o do novo. A visibilidade tem uma regra só (`posicao`, em `regras.ts`), que olha conferência, arquivamento e confirmação do dono |
| 6 | Cópias que não venciam | Sem armazenamento ativo, teto de 200 arquivos ou 1 GiB por escritório. A gravação que falhou é tentada de novo a cada 6 h, e o Administrador recebe um aviso por dia. O cache de entrega conta da busca e não se estica |
| 7 | O `sincronizar` mandava ao cliente o que é da equipe | Lista de tabelas e campos permitidos (`CAMPOS_DO_CLIENTE`, em `app/src/nucleo/permissoes/leitura.ts`); fora dela, nada vai |
| 8 | O mesmo envio virava dois documentos | O envio é lido pela transação: o segundo uso dá `ID_EM_USO` e nada é gravado |
| 9 | Dinheiro errado no extrato | Coluna D/C dá o sinal; no OFX o ponto é sempre decimal; NF-e com `Decimal` |
| 10 | Token de cliente sem `login_id` não entra em produção | Continua sem entrar, por segurança. Não há conta de cliente em produção hoje; se houver alguma quando ligar, o roteiro está na seção 8 ("Acesso de antes do app") |
| 11 | O aceite do convite não era atômico | O convite é gasto primeiro e volta a valer se o Supabase falhar. Login criado no meio é retomado: o id dele é sempre o mesmo para a mesma conta. Teste com quatro senhas ao mesmo tempo confere qual ficou |
| 12 | Link do e-mail para `localhost` | Em produção, sem `HEILD_URL_APP` com https os documentos e os e-mails não ligam |
| 13 | Envio aberto por outra pessoa | Só registra quem pediu a URL |
| 13 | Hash dito pelo conector valendo como prova | O hash do documento sai dos bytes; o do conector fica à parte (`sha256_origem`). Ciência e entrega são recusadas até haver hash conferido |
| 13 | Gestor de carteira limitada revogava o login inteiro | Com a carteira ligada, só o Administrador revoga sem dizer o cliente |
| 13 | Link não reconferia quem criou | A cada abertura confere empresa, área e regra de folha com o acesso atual de quem compartilhou |
| 13 | Mudança de conta remontava todas as conexões | Só a conexão do login afetado se refaz (`fluxo.ts`) |
| P | Cartão forjado pela porta `linhas` | **Procedia.** Cartão que guarda ação só nasce no executor e só muda por `aprovacao.decidir` |
| P | Texto de documento indo ao modelo sem marca | **Não procede.** Todo texto de documento já vai como `dado_externo`, com aviso, em todos os integrantes |
| P | Limite por IP atrás de balanceador | `HEILD_PROXIES_CONFIAVEIS`. Sem ela, o `X-Forwarded-For` é ignorado |
| P | "E-mail já tem login" revelava outro escritório | Mensagem genérica |

Na escrita dos testes apareceram mais dois casos, também fechados: a pasta sugerida se perdia quando o arquivo era gravado antes de a leitura terminar, e o evento anterior à leitura dizia o nome de um holerite.

## 2.2. Segunda revisão: achado → o que foi feito

Os testes estão em `servidor/test/e2-segunda-revisao.test.ts`, `servidor/test/e2-producao.test.ts` (M3), `pacotes/arquivos/testes/leitor.test.ts` (A1) e `trabalhadores/documentos/testes` (A2 e A7).

| # | Achado | O que foi feito |
| --- | --- | --- |
| A1 | O worker seguia o atalho deixado pelo leitor e devolvia o próprio ambiente como texto do documento | Uma função só lê o que o filho deixou (`lerDoFilho`): não segue atalho, não trava em FIFO, só aceita arquivo comum, com um nome só e até o teto. A pasta de fora é do worker, e o filho não a troca. O teste põe um programa hostil no lugar do leitor: atalho para `/proc/self/environ` e para um arquivo fechado, FIFO, pasta, dois nomes, arquivo de 1 TB |
| A2 | No serviço de produção, um arquivo malicioso alcançava o seguinte, de outro escritório | Cada leitura roda com um usuário descartável e uma pasta só dela. No fim, todo processo desse usuário é morto, e o número não volta logo. A leitura do que o filho deixou segue a regra do A1, e a saída dele tem teto. A rede fechada e o disco só de leitura estão em `trabalhadores/documentos/nuvem.yaml` (seção 8) |
| A3 | O cliente aprovava um lote diferente do que viu | `pagamento_lote.aprovar` exige o total em centavos e cada conta com a `versao_linha` que a tela mostrou; se algo difere, `VERSAO_DESATUALIZADA`. A segunda aprovação confere que as contas são as mesmas da primeira (id, valor, contraparte e vencimento). Conta que foi ao cliente não muda de valor, contraparte, vencimento, fornecedor, lote nem etapa, por porta nenhuma, nem para o Administrador (`servidor/src/executor/bpo.ts`) |
| A4 | Prazo do lote e corte da segunda pessoa ignorados | O prazo é conferido pelo relógio, não pela situação. Se a segunda pessoa tenta tirar uma conta, a chamada é recusada com o motivo: quem discorda recusa o lote, e o escritório refaz |
| A5 | Login sem a área `folha` via holerite | Folha, holerite e a suspeita dos dois exigem a área `folha`, no código e no SQL, diga a pasta o que disser. Um palpite de integrante não desfaz a suspeita; uma pessoa classificando, sim. Quem enviou continua vendo o que enviou |
| A6 | Item interno do BPO ia ao cliente | `bpo_item_fila` só vai ao cliente com `visibilidade: 'compartilhada'` |
| A7 | Sinal errado no CSV do extrato | Vale o começo da palavra ("Débito automático" é débito) e o sinal escrito (crédito negativo é estorno e sai negativo); o menos Unicode é lido. O que o arquivo não deixa claro não se adivinha: o lançamento sai com `conferir` (`sem_sinal`, `sinal_contraditorio` ou `credito_e_debito`). Linha que não virou lançamento aparece em `descartadas`, com o motivo, a quantidade e os números das primeiras |
| M1 | Convidar de novo devolvia acessos antigos | Revogar o login revoga cada empresa. Convidar um login revogado dá só a empresa do convite |
| M2 | Nome do holerite na trilha da equipe | A abertura pelo cliente e a porta genérica gravam o setor DP; sem tipo conhecido, o evento não diz o nome |
| M3 | Conta antiga sem `login_id` não conseguia ser convidada | Roteiro de ligação à mão na seção 8, com teste que segue os mesmos passos |
| M4 | Cópia órfã sem prazo | A limpeza apaga o objeto e só então esquece a chave. Se o armazenamento falhar, a volta seguinte tenta de novo, e uma cópia que não sai não segura as outras. **Desvio:** a regra de ciclo de vida fica em `tmp/entrega/` e `tmp/leitura/`, e não em `tmp/processamento/`, onde pode estar o único exemplar de um arquivo que ainda não chegou à pasta do escritório |
| M5 | Leitura pendente para sempre | Worker e serviço começam com uma leitura por vez. Leitor ocupado (503) devolve à fila sem gastar tentativa; fora do ar também (seção 2.3). O relógio retoma a leitura parada há meia hora, até 12 tentativas. Byte nulo e metade de par saem de toda a leitura |
| M6 | O Gestor do BPO aprovava sem o cliente | Situação, aprovações, contas, total, prazo e cartão do lote só mudam pelas operações dele; a alçada vigente só muda pelo aceite do sócio. `pagamento_lote.aprovar` confere a alçada de cada pessoa, não só a lista que a tela montou |
| Baixa | `registro_entrega` de holerite ia a toda a equipe | Só vai a quem lê folha e holerite |
| Baixa | Quem foi chamado era comparado por nome exato | Vale o id da pessoa ou o nome sem acento e sem caixa. Com dois acessos de mesmo nome na empresa, ninguém aprova até o escritório corrigir |
| Plausível | Integrante sem dono lia folha | **Procedia.** Sem dono, não lê. O trecho do holerite também saiu de `metadados`, onde os procedimentos leem, e o Contábil não é mais chamado a dizer a competência dele |
| Plausível | Saída pelo S3 a partir do leitor | O endpoint do S3 só deixa ler, e só do nosso bucket (`nuvem.yaml`) |
| Testes | Arquivos de teste dividiam o banco | Cada arquivo tem o próprio banco, copiado do modelo já semeado (`servidor/test/banco-por-arquivo.ts`) |
| Dinheiro | Reais com ponto flutuante | As ferramentas de BPO da E2 somam e comparam em centavos inteiros. O modelo do BPO continua em reais |

Dois defeitos que a revisão não apontou, achados ao escrever os testes:

- **Aprovar o cartão de um integrante pulava todas as travas da gravação.** `aprovacao.decidir` executava o comando guardado sem passar por `conferirRecorte`. Agora passa, com as mesmas regras de um pedido direto (`servidor/src/executor/aprovacao.ts`).
- **Um arquivo podia sumir do app do cliente** se a marca da pasta mudasse no mesmo instante em que ele era conferido. O recálculo agora trava a linha antes de ler.

**Limites que ficam:**

- sem alçada aceita pelo sócio, valem os limites da ficha do cliente, que o escritório edita;
- mudar os dados bancários de um fornecedor não mexe nas contas que já foram ao cliente nem as trava: esses dados não fazem parte da conta;
- `bpo.lotes.recusar` e `expirar`, do repositório da tela, alcançam contas que já saíram do lote e estão em outro. O servidor ignora essas gravações; o conserto na tela é de quem mexe em `app/`;
- não existe acesso ao app por empregado: quem tem a área `folha` vê os holerites de todos os empregados da empresa;
- o que decide ou move dinheiro no BPO está desligado fora da demonstração (seção 2.3);
- uma URL já emitida vale até 5 minutos depois de esconder o documento ou revogar o acesso. É do próprio S3: não há como cancelar;
- se o processo cair entre gastar o convite e criar o login, o convite fica gasto: reenvie (`conta_cliente.reenviar_convite`);
- na demonstração sem login, a tela do BPO continua usando a porta antiga, com o nome dito na chamada.

## 2.3. Terceira leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 a 5, 10 a 12 | A aprovação de pagamento do BPO não fecha sem o servidor do BPO | **Desligada fora da demonstração, por decisão da coordenação.** Ver abaixo |
| 6 | O modo de isolamento da produção não era testado no CI | O CI constrói a imagem de verdade e roda os testes do leitor dentro dela (`trabalhadores/documentos/testes/conteiner.sh`), como root, com o disco só de leitura e as capacidades lidas do `nuvem.yaml`. Depois sobe o serviço e confere que ele escolheu o modo `usuario`. O `cfn-lint` também entrou no CI |
| 7 | Leitor fora do ar marcava documentos como falhos para sempre | Conexão que falha ou cai no meio, demora e resposta 5xx não gastam tentativa: o documento espera de 40 segundos a 1 hora, cada vez mais. Depois de umas seis horas aparece como `falhou` com `indisponivel: true`, e o relógio o devolve a `pendente`. A falha do próprio arquivo continua definitiva |
| 8 | O extrato ainda adivinhava o sinal | A tabela de regras está abaixo |
| 9 | Um arquivo que tomasse o leitor derrubava o serviço | O matador começa como root e só então assume a identidade da leitura para enviar o sinal, guardando como identidade própria um número que não é de leitura nenhuma: a leitura não consegue matá-lo. **Difere do sugerido** (matar os números da lista, um a um): quem cria filhos sem parar escapa de uma lista, e o sinal único pega todos de uma vez. Cada leitura também começa limpando o usuário que vai usar |
| Testes | "Conta que foi ao cliente não muda" aceitava qualquer erro | Exige `422` e `REGRA_DE_NEGOCIO` em cada porta |
| Testes | Um teste mudava a marca da pasta e não desfazia | As marcas voltam ao que eram depois de cada caso |
| Testes | Nada acusava a falta do usuário descartável nem da conferência do dono | Três testes novos; cada um cai quando a proteção sai |
| Testes | `pacotes/arquivos` dividia um banco | Nenhum teste de lá usa banco: o preparo saiu |
| Ambiente | O preparo podia apagar um banco que não era dele | O banco da rodada tem nome sorteado, é criado sem apagar nada antes e some no fim. Se o nome já existe, a rodada para. A rodada interrompida à força deixa o banco dela para trás: apague à mão |
| Plausível | O DNS da VPC não passa pelo grupo de segurança | Anotado no `nuvem.yaml` e na seção 8: falta um DNS Firewall antes de ligar |

**Quando um lançamento do extrato vai para conferência** (`conferir`, e o valor nunca muda por causa disso). **Sinal, data e valor só saem sem marca quando provados:** sinal escrito, D ou C, coluna própria de crédito e de débito, a conta do saldo com sinal fechando, data dentro do período que o extrato declara. A palavra da descrição levanta dúvida e nunca prova sozinha: contra o lado provado, a expressão fechada marca a linha.

| Situação no arquivo | Marca |
| --- | --- |
| Nada diz o lado desta linha, e o saldo corrente não resolve | `sem_sinal` |
| O `TRNTYPE` do OFX é neutro e o valor vem sem sinal | `sem_sinal` |
| Há um traço solto entre a descrição e o valor (`JOAO DA SILVA - 150,00`), inclusive no PDF com colunas de crédito e débito: pode ser só separador | `sem_sinal` |
| O arquivo parece fatura de cartão, em que o negativo é o pagamento: o sinal não prova nada | `sem_sinal` ou `sinal_contraditorio` |
| Valor e coluna D/C discordam; o `TRNTYPE` do OFX discorda do valor; a descrição diz o contrário do valor | `sinal_contraditorio` |
| A coluna de débito tem valores com e sem o menos: um deles pode ser estorno | `sinal_contraditorio` em todos os débitos |
| Os lançamentos entre dois saldos não explicam a diferença | `saldo_nao_fecha` |
| O texto veio de imagem e a conta do saldo não prova o número; ou o milhar está partido por espaço (`1. 234,56`) | `leitura_incerta` |
| Um valor só na linha e, antes dele, um resto de número estragado (`1.050,0OC`, `407,7q`, `407-76`, `1.050,0 O`): o valor pode ter ficado na descrição, com o saldo no lugar dele. A dúvida sai quando a conta do dia fecha com o valor lido, e não fecha com nenhum dos jeitos de ele estar errado | `leitura_incerta` |
| O valor é zero | `leitura_incerta` |
| O valor está em outra moeda | `outra_moeda` |
| Crédito e débito na mesma linha | `credito_e_debito` |
| Mais de um número na célula (`10,00 20,00`), ou três valores na linha do PDF | `mais_de_um_valor`, com o primeiro |
| Um valor zero ao lado de outro na linha do PDF: é a coluna vazia, e não se sabe qual | `mais_de_um_valor` |
| A linha do CSV tem mais células que o cabeçalho, ou o decimal partido pela vírgula (`1234,56` virou `1234` e `56`) | `mais_de_um_valor` |
| A descrição fala de saldo, mas pode ser lançamento (`PAGTO SALDO DEVEDOR`) | `parece_saldo` |
| A linha do PDF não tem data e herdou a de cima; ou o CSV em inglês só tem dias até 12, e não se sabe o que é dia e o que é mês; ou a data vem sem ano e não cai em um ano só do período declarado | `data_incerta` |

**O saldo sem sinal.** Muito banco imprime o saldo negativo em vermelho, sem o menos, e a conta de uma conta negativa fecha ao contrário. Por isso o saldo sem sinal só prova quando:

- todos os grupos do arquivo fecham, e nenhuma linha provada por ele contradiz a própria descrição. Um contrário, mesmo incerto, derruba a prova no arquivo inteiro;
- o lado da conta está provado por **conta** ou por **duas testemunhas**:
  - conta: um lançamento com o lado escrito que fecha, ou o rodapé `TOTAL DE DÉBITOS` e `TOTAL DE CRÉDITOS` igual às somas. O rodapé prova também a conta negativa, e aí o saldo sai com o sinal;
  - duas testemunhas: uma expressão de **cada lado** (`PIX ENVIADO` e `PIX RECEBIDO`), que é a descrição **inteira**, sem nenhuma contrária. Uma só, ou só o começo da frase (`PIX ENVIADO NAO EFETIVADO`), não prova. `tar`, `juros`, `encargos` e `parcela` só levantam dúvida. Vale por trecho entre dois saldos zerados;
- a mesma leitura vale em toda ordem de linhas que explique o arquivo tão bem quanto a escolhida.

Se nenhum saldo do arquivo tem sinal, D ou C, o extrato traz `saldo_sem_sinal: true` e um aviso. `saldo_final_centavos` só vem quando está provado e é de depois do último lançamento; nunca é o "saldo anterior". Na dúvida, vem nulo.

**Data sem ano.** O leitor acha o período do extrato e escolhe o ano em que a data cai nele: de 20/12/2026 a 10/01/2027, `28/12` é de 2026 e `05/01`, de 2027. Sem período, sai com o melhor palpite e a marca `data_incerta`.

**Linha de fora deixa lacuna.** Toda linha com dinheiro que ficou de fora **no meio** do extrato, com ou sem saldo ao lado, abre lacuna: o trecho entre os dois saldos vizinhos não prova o lado de ninguém. Só não abre a que vem depois do último saldo e do último lançamento (o rodapé: limite, CET, IOF acumulado, saldo bloqueado) e a de valor `0,00`; essas também não tiram o saldo final. Com valor e saldo **diferentes** ao lado, a linha é lançamento, mesmo com o nome inteiro de total (`TOTAL DE DEBITOS`).

**O que não é lançamento** sai da lista e vai para `descartadas`: linha de total ou resumo, mesmo com data (`resumo`), lançamento com data depois do fim do período (`futuro`) e, no OFX com mais de uma conta, o que não é da primeira (`outra_conta`). Os três trazem aviso com a quantidade. Depois do primeiro lançamento, toda linha com algarismo é contada: cabeçalho e rodapé repetidos saem como `pagina`, sem aviso, e a linha que só tem número de documento, como `texto`, com aviso; nenhum dos dois abre lacuna. A mesma conta em dois blocos do OFX é lida inteira.

**O preço é a conferência.** Quanto de um PDF de 80 lançamentos, com Pix e TED dos dois lados, vai para uma pessoa:

| O que o banco imprime | Conta positiva | Conta negativa |
| --- | --- | --- |
| Valor com `D` ou `C` | nada | nada |
| Saldo em cada linha, com sinal ou `D`/`C` | nada | nada |
| Saldo em cada linha, sem sinal, valor sem sinal | nada | tudo |
| Saldo em cada linha, sem sinal, valor só com o menos | nada | metade (os créditos) |
| Saldo só no fim do dia, valor só com o menos | 4 em 10 | 4 a 6 em 10 |
| Saldo só no fim do dia, valor sem sinal | quase tudo | quase tudo |

No saldo sem sinal, a coluna "nada" depende das duas testemunhas. Se o banco escreve o nome junto (`PIX ENVIADO ANA`), nada prova, e o extrato inteiro vai para conferência, a não ser que tenha os totais do rodapé.

**Limites, sem como o arquivo dizer:**

- Linha com nome inteiro de total ou limite, um valor só e nada depois dela é tomada como rodapé. Se era lançamento, ele aparece em `descartadas`, e o saldo final fica o anterior.
- `SALDO` ou `SALDO ANTERIOR` com um valor só é saldo, mesmo que o banco tenha dado esse nome a um lançamento.
- O PDF com duas contas não é separado, e o que não fechar sai marcado.
- Uma só descrição contrária derruba a prova do saldo no arquivo inteiro, de propósito.

**O saldo não confere.** `extrato.saldo_confere` diz se o saldo anterior mais os lançamentos dá o saldo final: `true`, `false` ou nulo (o arquivo não traz os dois, ou faltou página). Com `false`, o primeiro aviso é "O saldo não confere", e as linhas descartadas como saldo ou total são ditas com a quantidade. Quando confere, a conta já provou que nenhuma delas era lançamento, e o aviso de saldo não aparece.

**Nada some calado.** Toda linha do PDF com dinheiro que não virou lançamento aparece em `descartadas`, com o motivo e o número das primeiras vinte, e o aviso diz quantas ficaram de fora. Linha com mais de 400 caracteres não é lida, mas é contada.

**Teste por gerador** (`testes/test_extrato_gerador.py`): 80 lançamentos sorteados com semente fixa, em conta positiva, negativa e que cruza o zero, escritos em cada formato que o leitor aceita e com vocabulários separados. As descrições não levam sufixo, e a lista foi escrita sem olhar o dicionário do leitor, somada à do revisor. Um segundo sorteio, de 4 mil extratos por rodada, usa valores redondos, até 30% de lançamentos com nome inteiro de total, e linhas de saldo e limite no meio. O da armadilha usa nomes que parecem total, limite ou rodapé (`LIMITE EXCEDIDO TARIFA`, `CREDITOS PIX LOJA`). O hostil só usa descrições que dizem o contrário do que parecem (`PAGTO DE CLIENTE`, `CIELO VENDAS DEBITO`, `CREDITO ROTATIVO`). Entram virada de ano, traço e `0,00` de coluna vazia, parênteses, futuros, resumo com data, duas contas no OFX e linhas iguais. Toda linha lida é igual à do razão ou está marcada, nenhuma some sem ser contada, nada é inventado, e o saldo final e a soma dos lançamentos conferem com o razão. O teste também falha se a regra ficar dura demais: o extrato de conta positiva com saldo em cada linha e vocabulário comum sai sem marca. Os casos achados nas leituras estão fixados um a um. Fora da suíte, 200 mil extratos do segundo sorteio, com outras sementes, não deram nenhum valor errado sem marca.

Aspas abertas descartam só a linha delas, que aparece em `descartadas`. PDF em que nada foi entendido volta sem lançamentos e com a lista do que foi descartado.

### BPO: o que está desligado em produção

Com `HEILD_DEMONSTRACAO=0`, o BPO aceita só o que está nesta lista. O resto responde `404 DEMONSTRACAO_DESLIGADA`, "O BPO financeiro no servidor ainda não está disponível.", também para operação, campo, etapa e tabela que ainda não existem. Desde a fundação, a porta genérica recusa parte disso ainda antes, com `400 USE_FERRAMENTA_TIPADA`; a lista vale para o que passar por ela e para as outras portas:

| Pode | Com o limite |
| --- | --- |
| `bpo.contas.capturar` | Sem conferência, em nome de quem está na sessão |
| `bpo.contas.conferir` | Pela regra de sempre: quem digitou não confere |
| `bpo.contas.cancelar` | Antes de ir ao cliente |
| `bpo.contas.atualizar` | Categoria e alerta. Valor, vencimento, contraparte e fornecedor, só antes da primeira conferência |
| `bpo.perfis.atualizar` | Responsável, analista, onboarding, SLA, volume, honorário e horas |
| `bpo.fila.*`, `filaOperacao.*`, `bpo.rotinas.*` | Só as colunas listadas em `servidor/src/executor/bpo.ts`. Cliente e valor do pedido não mudam depois de aberto; cliente da rotina, também não |
| `documentosBpo.receber`, `.registrarLeitura`, `.anexar`, `.descartar` | Não viram conta |

A recusa vem duas vezes (`servidor/src/executor/bpo.ts`): antes de rodar, pelo comando, sem gerar cartão, e antes de gravar, pelo que mudou na linha. Tabela `bpo_*` não se grava direto por `linhas`. A alçada de cada contato na ficha do cliente (`alcadaPagamento` e `reforcada`) também não muda, por porta nenhuma, nem entre dois contatos de mesmo nome. O teste está em `servidor/test/e2-producao.test.ts`.

Um integrante que mude a alçada pela ficha ainda pode gerar um cartão, porque a mudança só se conhece com a ficha carregada; aprovado, o cartão é recusado e nada muda.

### O que a entrega do BPO tem de fechar

O código da aprovação ficou. Antes de ligá-la em produção:

1. O que o cliente aprova tem de incluir o destino do dinheiro: fornecedor e dados bancários vão à tela e entram na conferência da aprovação. Trocar o banco depois de aprovar invalida a aprovação, e a contraparte tem de bater com o fornecedor da conta.
2. O aceite da alçada mostra o modo de pagamento e o teto, e exige o que foi visto. O M2 só liga por esse aceite, não pela ficha, e o lote não pode pedir um modo diferente do perfil.
3. Sem alçada aceita pelo sócio, a dupla aprovação não pode depender de um campo que um Colaborador edita.
4. As exceções de fornecedor alterado e de fracionamento passam a ser calculadas no servidor. Hoje só a tela as conhece.
5. No M2, liberar não pode levar de volta a "liberada" uma conta já paga (`app/src/nucleo/repositorios/bpo.ts`, `liberar`).
6. O lote precisa nascer por uma ferramenta do executor, com o cartão. Hoje quem cria o cartão é o repositório da tela.
7. O cartão e a alçada passam a guardar o `pessoa_id` de quem decide. Hoje a tela grava nomes, e fora da demonstração nome não decide: o lote montado por ela ficaria sem quem aprove.
8. Ligar um e-mail ao cadastro de um sócio que ainda não tem acesso é da equipe. Antes de ligar o pagamento, isso precisa de uma confirmação que não dependa de quem convida.
9. Os achados 10 a 12, de gravidade baixa, estão no registro da coordenação (plano 10).
10. `pagamento_lote.aprovar` fecha o cartão por gravação direta, sem o selo da decisão (`HEILD_CARTAO_CHAVE_PUBLICA`, BE-E4A). A decisão tem de sair selada antes de o pagamento valer.

## 2.4. Anexo de e-mail com remetente não confirmado (encaixe com a BE-E6)

A BE-E6 cria um gatilho em `documento`: o anexo de um e-mail cujo remetente ninguém confirmou não entra no cliente. Ele segue a `mensagem_id`, então os mesmos bytes enviados como arquivo solto passariam. Aqui se fecha esse caminho, comparando o SHA-256 (`pacotes/arquivos/src/remetente.ts`):

| Quem envia | O que acontece |
| --- | --- |
| Integrante, MCP, agente externo, job, extensão de navegador | Recusado. Com o hash declarado, já no `documento.preparar_envio`; sem ele, na conferência, sobre os bytes que chegaram. Também não põe no cliente, por `documento.mover`, um arquivo igual enviado por uma pessoa |
| Pessoa da equipe | Entra. `preparar_envio`, `registrar` e `documento.obter` devolvem `aviso` com `codigo: 'IGUAL_A_EMAIL_NAO_CONFIRMADO'` e a `conversa_id`, e a trilha registra "igual ao anexo do e-mail não confirmado da conversa …" |
| Cliente, pelo app | Entra. A equipe vê o aviso; o cliente, não |
| Arquivo que já está na pasta do escritório | Fica no índice, com o aviso e a trilha |

O aviso some quando alguém confirma o remetente. Conta como pessoa só quem usa a sessão da tela, e basta uma das duas chamadas do envio vir de automação para o arquivo ser tratado como dela.

- **Versão nova** de um anexo leva a `mensagem_id` do anterior.
- **Varredura:** se o banco recusa o cliente de um documento, só ele fica em conferência; o resto da página entra.
- **`heild.restaurando`** não é usada nesta entrega. Nada a trocar quando a `heild.em_restauracao()` existir.
- **Prova:** `servidor/test/e2-remetente.test.ts`, com o gatilho de verdade, da migração `20261223220000_e6_crm.sql`.

Limites:

- vale para bytes idênticos: um arquivo refeito, mesmo por um byte, tem outro hash;
- um agente externo que use o token de sessão da própria pessoa conta como essa pessoa;
- o arquivo enviado **antes** de o e-mail chegar não é marcado depois.

## 2.5. Quarta leitura: achado → o que foi feito

Os testes estão em `servidor/test/e2-quarta-revisao.test.ts`, salvo onde se diz outro.

| Achado | O que foi feito |
| --- | --- |
| O extrato ainda deixava passar sinal sem prova | A regra virou: sem prova, há marca. A tabela está na seção 2.3 (`testes/test_leitor.py`) |
| Um integrante mostrava documento ao cliente, ou o trocava de cliente, sem cartão | (Mudou na seção 2.8: hoje tudo isto é sugestão.) Fora de pessoa, a troca de cliente tira o documento da vista dos dois até alguém confirmar (`conferencia: 'cliente_mudou'`). A pasta que mostraria vira sugestão (`pasta_sugerida`). `documento.forcar_visibilidade` para mostrar é recusado e aponta `documento.enviar_cliente`, que pede cartão. Uma guarda central em `reposicionar` cobre o resto |
| A mesma falha por outra porta: `documento.registrar` | O que um integrante registra numa pasta visível fica escondido até uma pessoa mover, mostrar ou aprovar o envio. Não foi pedido; é a mesma regra |
| `documento.registrar` aceitava qualquer `mensagem_id` | A mensagem tem de existir e a conversa dela ser do mesmo cliente do envio |
| `documento.confirmar_origem` não comparava o hash | Compara, como `documento.mover`: integrante não põe no cliente o anexo de remetente não confirmado |
| Com o leitor fora do ar, `documento.criar` saía sem texto | O evento espera o texto e sai uma vez |
| O arquivo que derruba o leitor voltava para sempre | O ciclo de umas seis horas em que **outro** documento foi lido conta contra ele. No segundo, a leitura dele acaba: "O leitor cai toda vez que abre este arquivo." Se o leitor caiu para todos, nenhum ciclo conta |
| Resposta 400 ou 404 contava como culpa do arquivo | Só o 422 do serviço, com motivo conhecido, é do arquivo. O resto, e o que não é resposta do serviço, é leitor fora do ar (`pacotes/arquivos/testes/leitor.test.ts`) |
| O valor da guia podia ser outro número do papel | O valor vem com `valor_conferir` quando há dúvida (`mais_de_um_valor`, `rotulo_generico` ou `outra_moeda`). Em dúvida, ele não vai a `documento.metadados`, de onde a conferência da guia o tomaria por certo |
| A URL de escrita da cópia vinda da pasta servia mais de uma vez | `If-None-Match: *` também ali: o segundo `PUT` dá 412 |
| O matador do leitor podia não nascer | Sem memória ou sem processo para matar, o serviço sai e o ECS o sobe de novo; a leitura não fica solta (`testes/test_servico.py`) |
| `documento.obter` não dizia por que não havia texto | Traz `leitura_indisponivel` e `leitura_erro` |
| BPO: sobravam caminhos em produção | Lista do que pode, no lugar da lista do que não pode (seção 2.3) |
| O agente local não recebia as pastas | `armazenamento.configurar` repassa todas as pastas ativas da conexão, na mesma transação. Conexão pausada, ou dispositivo trocado, recebe a lista vazia. O teste é o da BE-E4B (`pacotes/agente-servidor/testes/gancho.test.ts`), que deixou de ser pulado |
| Testes que afirmavam menos do que diziam | A espera da leitura é conferida até o teto de uma hora; "nenhuma porta do BPO" inclui receber, conciliação, ficha, fornecedor e integrante; o modo `espacos` confere o usuário; o teste da imagem lê uma guia pelo serviço final |

### Encaixes novos com a BE-E6

- **Documento do escritório.** `documento.metadados.do_escritorio = true` diz que o documento é do próprio escritório e pode ser anexado à conversa de qualquer cliente. Só uma pessoa, na tela, põe a marca, em `documento.marcar_do_escritorio {documento_id, do_escritorio: true}` (Gestor ou Administrador). Tirar o cliente de um documento não marca: diz que ele não é daquele cliente, e não que serve a todos. Documento de pessoal não recebe a marca. O documento tem de estar em `_escritorio`, sem cliente e sem mensagem de origem. Estar na pasta não basta, porque lá também cai o que chegou sem dono. A marca sai quando ele ganha cliente ou muda de pasta, e versão nova não a herda.
- **Conversa que muda de cliente.** `soltarDocumentosDaConversa(b, tx, ctx, { conversa_id, cliente_id })`, exportada de `@heild/arquivos`, roda na transação de quem religa e devolve os ids. Os documentos daquela conversa que já estavam em outro cliente somem da vista dos dois e esperam `documento.confirmar_origem`. O cliente deles não muda ali. Se algum estava à vista do cliente anterior, ou já tinha sido aberto, o evento diz (`estava_visivel`, `ja_aberto`) e Administradores e Gestores recebem um aviso. **A função não confere permissão, nem se a conversa existe ou é daquele cliente: quem chama confere antes.** Fica de fora o que o próprio cliente enviou pelo app.
- **Envio.** Toda saída de documento da BE-E6 precisa recusar o que tem `dono_confirmado = false` ou `conferencia` pendente em `documento_arquivo`.

## 2.6. Quinta leitura: achado → o que foi feito

Os testes estão em `servidor/test/e2-quarta-revisao.test.ts`, `servidor/test/e2-producao.test.ts` e `trabalhadores/documentos/testes/test_extrato_gerador.py`.

| Achado | O que foi feito |
| --- | --- |
| Integrante publicava ao cliente se chegasse antes da conferência do arquivo | O que conta agora é o que o cliente veria **depois** da conferência. O que passaria a aparecer pela mão de integrante, MCP ou automação vira sugestão, é recusado ou fica preso (`visibilidade_por = 'sistema'`) até uma pessoa soltar. O recálculo das pastas também não solta |
| Saldo negativo impresso sem sinal invertia o mês inteiro | Regra do saldo sem sinal, na seção 2.3 |
| A porta genérica mostrava documento escondido | Em qualquer documento, `mensagem_id` e `extras.enviado_por_login` não mudam por ela. No índice, também não mudam `arquivado_em`, `extras.area`, `extras.tipo_sugerido` nem o tipo de pessoal para outro. Quem não é pessoa na tela não mostra ao cliente, não troca o cliente nem mexe na área, seja qual for o `backend_id`. A tela que regrava `extras` sem essas chaves não as apaga |
| Saldo abreviado, fatura `data,lançamento,valor`, traço separador, ordem trocada dentro do dia e data em inglês | Cada um com a sua regra e o seu teste (seção 2.3) |
| Lançamento do PDF sumia sem aviso | A linha sem data herda a de cima, com marca; o resto é contado |
| `do_escritorio` tinha dois sentidos | Ação própria: `documento.marcar_do_escritorio` |
| A troca em lote não dizia se o cliente errado já tinha visto | O evento diz, e a equipe recebe um aviso |
| `pasta.definir_visibilidade` dependia só da porta | Recusa por dentro mostrar uma pasta fora de pessoa na tela |
| Fila e rotina do BPO passavam inteiras; homônimos na ficha | Colunas listadas; cada contato da ficha é conferido com o seu par de antes |
| Três testes passavam sem provar | Dois mandavam um campo que a ferramenta não tem; o "pelo MCP" engolia "ferramenta não existe" e nunca rodou nada. Agora conferem o código e a mensagem, e a chamada passa pelo executor |

## 2.7. Sexta leitura: achado → o que foi feito

Os testes estão em `servidor/test/e2-quarta-revisao.test.ts` (bloco "sexta leitura"), `e2-captura.test.ts`, `e2-segunda-revisao.test.ts` e `trabalhadores/documentos/testes/`.

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | Conta negativa com saldo sem sinal saía invertida sem marca, porque "crédito", "débito" e "pagto de" confirmavam o lado | Só expressão fechada confirma, e um contrário incerto também derruba (seção 2.3). Sem prova, as linhas saem marcadas e o saldo final, nulo |
| 2 | Virada de ano com data curta | O ano vem do período declarado; sem ele, `data_incerta` |
| 3 | PDF com colunas de crédito e débito sem saldo | O traço separado não prova o lado; o zero ao lado de outro valor é coluna vazia e vai marcado |
| 4 | Um integrante reclassificava o holerite que o cliente via, e mais gente do cliente passava a ver | Fora de pessoa na tela, a mudança de tipo que muda a **área** de um documento visível vira sugestão (`tipo_sugerido`, `triar`). Vale também para a leitura do conteúdo. Tirar um documento do tipo de pessoal exige pessoa, esteja ele visível ou não. Passar **para** o tipo de pessoal vale na hora, porque só fecha |
| 5 | A versão nova de um documento escondido aparecia | Ela herda a pasta, o que foi forçado, a conferência pendente e a sugestão de tipo. Se foi uma pessoa que mostrou a anterior, isso não vale para a versão que um integrante registra |
| 6 | A porta genérica mudava `origem` e deixava o holerite virar guia, porque a área ainda dizia folha | `origem` não muda em nenhum documento. O tipo de pessoal não sai, diga o que disser a área. Integrante não cria documento como se o cliente tivesse enviado |
| 7 | CSV separado por vírgula com decimal em vírgula | A linha com mais células que o cabeçalho sai marcada |
| 8 | Lançamentos futuros, total com data e OFX de duas contas | Vão para `descartadas`, com motivo próprio e aviso |
| 9 | Extrato descartado em silêncio | O que foi enviado como extrato e não trouxe lançamento avisa; o que foi lido como outro tipo, mas tem linhas de lançamento, também. Holerite e folha não recebem esse aviso |
| 10, 11 | A regra marcava demais, e o gerador era gentil | Gerador refeito (seção 2.3). O que ainda vai todo para conferência está dito lá |
| 12 | O lote e o nome de quem aprova | Fora da demonstração, só o `pessoa_id` decide, no cartão, na lista e na alçada; mudar o nome da pessoa não tira nem dá poder. O que falta está nos requisitos 7 e 8 do BPO (seção 2.3). `bpo.lotes.recusar` e `.liberar`, do repositório da tela, ainda registram pelo nome: em produção estão desligadas |
| 13 | `bpo_fornecedor` tinha sumido do app do cliente | Voltou só com o nome e o rótulo, e o texto errado deste documento foi corrigido (seção 6) |
| 14 | A captura da extensão ia direto à vista do cliente | Regra do adendo de 23/12 no `EXTENSAO.md`: aparece sozinha **só a guia que o portal identificou**; o resto nasce escondido, com `conferencia: 'captura'` e o cliente dito pela extensão como sugestão, até uma pessoa confirmar na plataforma com `documento.confirmar_origem`. Detalhes abaixo. **É proposta da coordenação ao dono, ainda sem resposta** |

**A captura que aparece sozinha.** A extensão manda em `documento.registrar` o campo `identificacao`: `{como: 'portal', cnpj}` quando a própria aba do portal mostrava o CNPJ, ou `{como: 'pessoa'}`. Sem ele, vale `pessoa`. Não existe campo de "confirmado". O arquivo só se solta quando **tudo** isto vale:

- o CNPJ da página é o do cadastro do cliente, conferido no registro e de novo depois da leitura;
- a própria extensão o enviou e disse, no registro, que é guia, e o leitor também o reconheceu como guia. Uma versão nova não herda a identificação;
- o CNPJ do cadastro, **inteiro**, está também dentro do arquivo, e nenhum outro lá, CNPJ ou CPF, é de outro cliente do escritório, em qualquer página e em qualquer grafia (com espaços, partido em duas linhas, com letra no lugar do algarismo). Sem CNPJ dentro, espera. A mesma raiz não basta: matriz e filial podem ser clientes diferentes, e o cadastro ainda não diz quando são o mesmo. São duas testemunhas, por decisão da coordenação.
  Quando a guia não traz o CNPJ do cadastro, ou traz o de outro cliente, Administradores e Gestores recebem um aviso, seja qual for o modo como o cliente foi identificado: é o sinal do clique no cliente errado. Custo: a guia da filial paga pelo CNPJ da matriz espera uma pessoa;
- o arquivo foi lido **inteiro e com certeza**: espera uma pessoa se alguma página ficou sem texto ou foi lida de imagem, se há mais páginas do que o leitor lê (300), se o texto foi cortado ou se há formulário preenchível. Espera também com qualquer sinal de dado de pessoal. O porquê fica em `conferencia_detalhe.espera`;
- os mesmos bytes não vieram de um e-mail não confirmado, e ninguém o escondeu nem mudou nesse meio tempo.

Entre a conferência e a leitura ele continua escondido; se o leitor não o lê, espera uma pessoa. Folha e holerite esperam sempre, mesmo quando a extensão diz que é guia, e depois de confirmados só os vê quem tem a área de folha. Nos que esperam, mudar de pasta, mostrar ou enviar antes de confirmar não adianta, e o que uma pessoa escondeu continua escondido depois de confirmado. A resposta do registro traz `ao_cliente`: `apos_conferencia`, `espera_confirmacao` ou `nunca` (a pasta do tipo não é visível ao cliente). O teste é `servidor/test/e2-captura.test.ts`.

**O que a tela ganha a tratar:** a fila de conferência passa a ter `captura` (seção 7), e `documento.classificar` pode responder que o tipo ficou só sugerido.

## 2.8. Sétima leitura: achado → o que foi feito

Os testes estão em `servidor/test/e2-acesso.test.ts`, `servidor/test/e2-captura.test.ts` e `trabalhadores/documentos/testes`.

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | A guia capturada que esperava uma pessoa saía sozinha se um integrante registrasse uma versão nova ou a classificasse | Versão nova é de uma pessoa e não herda a identificação do portal. A captura só se solta com o envio da própria extensão e o tipo que ela disse |
| 2 | A porta genérica trocava o tipo de um documento visível, e o login só de guias abria o contrato | Tipo de documento do índice só muda por `documento.classificar`. No do CRM, a pessoa precisa dos setores dos dois tipos; integrante não troca |
| 3 | `documento.confirmar_origem` com `tipo` tirava o holerite do tipo de pessoal | De integrante, é sugestão. De pessoa, pede os setores do tipo que sai e do que entra. O mesmo na versão nova com outro tipo |
| 4, 5 | Sinal trocado sem marca no extrato | Regra por classe na seção 2.3: toda linha de fora no meio abre lacuna; saldo sem sinal só prova por conta ou por duas testemunhas; expressão contra o lado provado marca |
| 6 | `PAGAMENTO AGENDADO` como detalhe apagava o resto do extrato | Só é futuro o que tem data depois do fim do período |
| 7 | Linha que não virava lançamento sumia sem aviso | Toda linha com valor que não entrou é contada e avisada, inclusive `PIX ENVIADO 500 D`, sem centavos |
| 8 | Milhar partido por espaço | Vai marcado (`leitura_incerta`) |
| 9 | Extrato com a linha "FOLHA DE PAGAMENTO" virava folha, calado | Continua extrato. O relatório de pessoal com cara de extrato continua folha e avisa |
| 10 | Coluna `Tipo` da maquininha, blocos do OFX fora de ordem, rodapé que tirava o saldo final, imagem | `Tipo` = Débito é o cartão, e não prova; vale o bloco do OFX de data mais nova; o rodapé não mexe no saldo; de imagem, só sai sem marca o que a conta do saldo prova |
| — | O aceite da alçada gravava só o nome | Grava também `pessoa_id` e `login_id`, em `extras.decidida_por` |
| — | No fluxo ao vivo, quem não lê holerite recebia o id e a hora do registro de quem abriu um (leitura da BE-SYNC) | `fluxo.ts` olha o documento por trás do registro, como o `sincronizar` já fazia |

**Quem vê um documento, num ponto só** (`pacotes/arquivos/src/acesso.ts`). Dizem quem o vê: tipo, área, pasta, visibilidade, conferência, identificação da captura, origem, cliente, versão, mensagem e arquivamento. Integrante, MCP, agente e automação **não mudam nenhum deles, nem para abrir nem para esconder**:

- `documento.classificar`, `.mover` e `.confirmar_origem` guardam a mudança em `extras` (`tipo_sugerido`, `pasta_sugerida`, `cliente_sugerido`, `sugerido_por`, `sugerido_em`), e quem vê continua o mesmo, salvo nas exceções abaixo. Só a competência muda na hora;
- `.arquivar`, `.forcar_visibilidade`, `.marcar_do_escritorio`, `.resolver_conflito` com `arquivar_este`, `pasta.definir_visibilidade`, `raiox.decidir` e a versão nova são recusados;
- as exceções que fecham: sugerir folha ou holerite restringe a leitura na hora; sugerir **outro cliente** (ou nenhum) em `documento.mover` tira o documento da vista dos dois clientes. Tirar uma suspeita ou a outra é de uma pessoa;
- a exceção que abre: `documento.enviar_cliente`, com o cartão aprovado por uma pessoa.

O executor passa toda linha gravada pela mesma função, venha de ferramenta tipada, da porta genérica ou de `linhas`. Ferramenta nova que se esqueça da regra é recusada ali.

**Suspeita de cliente errado** (decisão da coordenação de 23/12). O documento vai para `conferencia: 'cliente_mudou'` e o `cliente_id` não muda: some do app, dos links e dos envios do cliente atual, e o sugerido também não o vê.

- O porquê fica em `sugestao_motivo`, do campo `motivo` de `documento.mover`. É opcional: sem ele o documento some do mesmo jeito.
- A equipe do setor dono do tipo recebe um aviso, uma vez por suspeita e sem o nome do arquivo. Setor sem ninguém: administradores e gestores.
- A pessoa desfaz com `documento.confirmar_origem`, ou `documento.mover`, no mesmo cliente. Volta o que valia: a pasta, o que alguém tinha mostrado ou escondido e o conflito de nome. O que ainda esperava alguém mostrar continua esperando.
- A barreira só aceita o par. Esconder sem sugerir, ou sugerir sem esconder, é recusado, também pela porta genérica.
- A captura que se soltaria sozinha espera uma pessoa se houver essa suspeita.
- O que o próprio cliente enviou pelo app não entra: não muda de cliente, e ele vê sempre.

`e2-acesso.test.ts` enumera as ferramentas de escrita, as operações de `documentos`, as colunas das duas tabelas e os arquivos com SQL direto em `documento`. O que é novo e não está nas listas derruba o teste.

## 2.9. Oitava leitura: achado → o que foi feito

Os testes estão em `servidor/test/e2-pessoal.test.ts` (novo), `e2-captura.test.ts`, `e2-acesso.test.ts` e `trabalhadores/documentos/testes` (`test_pessoal.py`, novo, e `test_extrato_gerador.py`).

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | O relatório da folha emitido pelo banco saía `extrato`, e o colega sem DP lia nome e salário | É dado de pessoal. Os lançamentos continuam sendo lidos, e só quem pode os vê; o trecho do texto não vai para `metadados` |
| 2 | Integrante registrava holerite dizendo `guia`, e nada era marcado | O que o leitor acha vale contra o tipo dito por qualquer um. O cartão passou a dizer o documento |
| 3 | Milhar redondo partido por espaço invertia a linha vizinha, sem marca | Grupo com linha de valor duvidoso não prova as outras, mesmo fechando a conta. O gerador passou a partir milhares |
| 4 | Troca de cliente sugerida não escondia | Esconde na hora dos dois clientes (seção 2.8) |
| 5 | Parte não lida do arquivo não impedia a guia capturada de aparecer sozinha | Regra ampliada na seção 2.7: página sem texto, páginas além do teto, texto cortado, CNPJ ou CPF de outro cliente em qualquer grafia, sinal de pessoal |
| 6 | Integrante sugeria folha ou holerite, o documento sumia, e ninguém era avisado | A equipe do DP recebe um aviso, uma vez e sem o nome do arquivo. O mesmo quando quem acha é o leitor. Sem ninguém no DP, os Administradores |
| 7 | Linha sem data com valor em forma não entendida sumia calada | Depois do primeiro lançamento, toda linha com algarismo é contada |
| 8 | `bpo_conta.alerta` ia ao cliente | Saiu da lista: é nota interna. Um alerta para o cliente seria um campo escrito para ele |
| 9 | Qualquer Gestor lia holerite | Só o DP e o Administrador, até o dono decidir |
| 10 | O teste que enumera deixava caminhos de fora | Lista abaixo |
| — | Achado no sorteio: extrato que nunca imprime o sinal do saldo dava o saldo final positivo numa conta negativa, com `saldo_sem_sinal` | O saldo final só sai se há um lançamento certo que diga de que lado ele está e nenhuma linha ficou de fora |
| — | Achado no sorteio, também anterior a esta rodada: total com data na última linha, num extrato com os dias de trás para a frente e as linhas do dia na ordem normal, deixava sair uma linha com o lado trocado | Nessa ordem a última linha do arquivo fica no meio da conta, e agora abre lacuna |

**Dado de pessoal gruda** (regra da coordenação, 23/12):

- O leitor devolve `pessoal` (`folha`, `holerite` ou nada) e `sinal_de_pessoal`, à parte do `tipo`. O que conta é a estrutura do papel, e não a palavra solta: está na seção 2.11.
- Se o tipo dito não é de pessoal, ele fica como está e o achado vai para `extras.tipo_sugerido`, que já fecha a leitura. Vale para integrante, pessoa, captura e leitor.
- Holerite dito outra coisa também não sai por link compartilhado: nem no link novo, nem no que já existia.
- Arquivo com nome de holerite registrado como outra coisa já nasce fechado, antes da leitura.
- Só quem tem o setor do DP, ou o Administrador, tira a suspeita: `documento.classificar` com o tipo certo, ou `documento.confirmar_origem` com `tipo`. Quem não é do DP nem encontra o documento. Fica anotado em `extras.nao_e_pessoal`, e uma releitura do mesmo arquivo não o fecha de novo; uma suspeita nova, sim.
- A versão nova herda a suspeita, a não ser que alguém do DP diga o tipo no registro.

**O cartão de aprovação** de qualquer ferramenta `documento.*` diz o nome do arquivo, o tipo com que foi registrado, o que o leitor achou (ou que ainda não leu) e o cliente. O cartão é lido por toda a carteira do cliente; por isso, no documento de pessoal, ele diz "um documento de pessoal" no lugar do nome. Se a leitura termina depois do pedido, o cartão antigo é cancelado ao aprovar e nasce outro, com o que se sabe agora.

**O que o teste enumera a mais** (`e2-acesso.test.ts`): registro novo de integrante com cada tipo dito; `folha` e `holerite` em `documento.classificar`; as origens MCP, chat, job, evento e extensão, direto no executor; o login do cliente em todas as ferramentas e na porta genérica; as contas do banco que gravam em `documento`; gatilhos; SQL nas migrações e com o nome da tabela numa variável.

**Quem escreve em `documento` por SQL, fora do executor, e por que não abre nada a ninguém:**

| Arquivo | O que grava | Por que não muda quem vê |
| --- | --- | --- |
| `pacotes/arquivos/src/trabalhador/documentos.ts` | Conferência, leitura e recálculo | A leitura não mostra o que o cliente não via, salvo a guia capturada que cumpre a regra da seção 2.7. O tipo só é preenchido quando ninguém o disse. Achado de pessoal só fecha |
| `pacotes/arquivos/src/trabalhador/indice.ts` | O que mudou no armazenamento do escritório | Quem mudou o arquivo de pasta foi uma pessoa. Pasta de outro cliente espera confirmação, escondida. A versão nova herda a visibilidade e a suspeita |
| `pacotes/arquivos/src/trabalhador/index.ts` | Objetos vencidos e reinício da leitura | Só colunas físicas |
| `pacotes/arquivos/src/conversa.ts` | Documentos de conversa que mudou de cliente | Só esconde, e espera uma pessoa |
| `pacotes/integrantes/src/escolha.ts` | A decisão do procedimento em `metadados` | Só acrescenta uma chave, que nunca é `do_escritorio` (o teste confere) |
| `pacotes/processos/src/procedimentos/contabil/competencia-documento.ts` | `competencia` e a origem dela | A competência não diz quem vê |
| `pacotes/integrantes/src/avaliacao/avaliar.ts`, `servidor/src/banco/semear.ts` | Sementes | Só na avaliação e na demonstração |

**Limites conhecidos:**

- Entre o registro e a leitura, a equipe vê o documento pelo tipo dito. Se o nome do arquivo não denuncia, o colega da carteira pode abrir um holerite registrado como guia nesse intervalo, e o evento do registro guarda o nome do arquivo. Cliente, link, envio e integrante esperam a leitura (seção 2.10).
- O arquivo que o leitor não lê fica, para a equipe, com o tipo dito, salvo se o nome tem sinal de pessoal.
- O documento de pessoal achado na **primeira** varredura do armazenamento fecha e vai para a triagem, sem aviso no sino: seriam milhares. Nas seguintes, o DP é avisado.
- O integrante que muda o CNPJ do cadastro por `cliente.atualizar` está com a BE-SYNC.

## 2.10. A janela entre registrar e ler

Pedido da coordenação em 23/12: enquanto o leitor não termina, o tipo é só o que alguém disse, e o documento fica fechado. A marca é `extras.leitura`, na própria linha, e a regra é uma só, `naoLido` (`app/src/nucleo/permissoes/documentos.ts`).

| `extras.leitura` | Quando | Quem alcança |
| --- | --- | --- |
| `pendente` | Do registro, ou da varredura, até o leitor terminar. Leitor fora do ar continua `pendente` | A equipe, pelo tipo dito, com `nao_lido: true` na resposta. Nenhuma pessoa do cliente, menos quem enviou |
| `lida` | O leitor terminou | A regra do tipo, com a de pessoal por cima (seção 2.9). Tipo que o leitor não reconheceu: só quem, no cliente, vê folha (abaixo) |
| `falhou` | O arquivo não pôde ser lido (senha, defeito) | O mesmo que `pendente`, e vai para a triagem, até uma pessoa da equipe dizer o tipo |
| `a_confirmar` | Não vai ao leitor (planilha, Word, ZIP, vazio, grande demais, ou pasta que o escritório mandou não processar) e nenhuma pessoa da equipe respondeu pelo tipo: registrado por integrante, automação, captura, varredura ou cliente, ou por pessoa que não disse o tipo | O mesmo que `falhou`. Também responde por ele a pessoa da equipe que o mostra ao cliente, o envia ou confirma de quem ele é; esconder não conta, nem aprovar o cartão de um integrante |
| `sem_leitor` | O mesmo formato, registrado por uma pessoa da equipe que disse o tipo | A regra do tipo: ela respondeu por ele |
| `conferida` | Uma pessoa da equipe disse o tipo do `falhou` ou do `a_confirmar`, ou respondeu pelo `a_confirmar` de outro jeito (linha acima) | A regra do tipo |
| ausente | Documento de antes, da semente ou de fora do índice | A regra do tipo |

No arquivo que não vai ao leitor, o nome é a única testemunha: holerite, folha, salário, pró-labore, férias, rescisão e afins, em qualquer lugar do nome, fecham o documento como de pessoal (seção 2.9), diga quem disser que é outra coisa.

Enquanto é `pendente`, `falhou` ou `a_confirmar`:

- não aparece no app do cliente: lista, documento, `sincronizar`, ciência e pacote do mês;
- não entra em link novo e some do link que já existia;
- `documento.enviar_cliente` e `documento.compartilhar` respondem `REGRA_DE_NEGOCIO`, também para quem enviou. O cartão aprovado antes da leitura não envia: quando ela termina, ele é cancelado e nasce outro com o que o leitor achou;
- `documento.forcar_visibilidade` guarda a escolha, que só vale depois de lido;
- integrante, automação e assistente externo não abrem o conteúdo (`documento.obter_link`). O texto lido ainda não existe;
- nenhuma escrita genérica tira a marca. Só a leitura e, no `falhou` e no `a_confirmar`, `documento.classificar` por uma pessoa.

**Tipo não confirmado.** O login do cliente sem a área de folha (só guias, só financeiro, qualquer acesso parcial) só vê o documento de tipo confirmado: o leitor reconheceu aquele tipo, ou uma pessoa da equipe o disse **depois** da leitura. O que o leitor não reconheceu, ou reconheceu de outro tipo, pode ser de pessoal: aparece ao sócio e a quem vê folha, e vai para a triagem da equipe.

- A regra é uma só, `tipoIncerto` (`app/src/nucleo/permissoes/documentos.ts`), e a marca é `extras.tipo_confirmado`: `leitor`, `pessoa` ou vazio. Nenhuma escrita genérica a muda.
- **Dois limiares.** O forte (seção 2.11) fecha o papel como de pessoal para a equipe sem DP. O fraco só vale para "confirmado pelo leitor": se o papel traz qualquer sinal de pessoa física ou de relação de trabalho (`leitura.sinal_de_pessoa`), o leitor não confirma sozinho. A equipe segue vendo o documento como antes, com o tipo que o leitor achou, e ele entra na triagem. O sinal é um CPF (`cpf`), duas ou mais pessoas com valor (`lista_de_pessoas`) ou uma palavra da lista (`vocabulario`: rescisão, acerto, verba, empregado, salário, férias, 13º, pró-labore, pensão, horas extras, ponto, afastamento, dispensa, admissão, contribuição sindical ou assistencial, e outras do mesmo grupo, em `pessoal.py`). A guia de tributo da empresa (DAS, DARF, GPS, FGTS) que cita empregados em bloco continua confirmada, se traz a empresa e nenhuma pessoa.
- O leitor não confirma sozinho o que leu de uma imagem, nem o arquivo com texto que não se vê (`texto_oculto`): espera uma pessoa.
- Confirma quem diz o tipo: `documento.classificar`, ou `documento.confirmar_origem` com `tipo`, por uma pessoa e depois da leitura. Mostrar ou enviar leva o documento só a quem vê folha.
- Vale para varredura, envio pelo app e registro por uma pessoa. O de integrante e o de captura continuam fechados a todo o cliente até uma pessoa.
- Quem enviou vê o próprio arquivo, e não o compartilha até o escritório dizer o que é.
- Documento de antes, sem `extras.leitura` e com tipo, segue como era. O anexo do CRM sem leitura e de tipo `outro` só aparece a quem vê folha.
- A versão nova de tipo não confirmado troca a anterior: quem vê folha recebe a nova, e o acesso parcial espera a triagem.

**Versão nova.** A anterior continua à vista do cliente até a nova ser lida e liberada, e só então as duas trocam (`versaoAssume`, em `pacotes/arquivos/src/nucleo.ts`, a mesma decisão no worker, na varredura e nas ferramentas):

- na anterior fica `extras.versao_nova`, com o id da que espera; a lista da equipe devolve `versao_nova` nela e `nao_lido` na outra, para a tela dizer "versão nova ainda não lida";
- com o leitor fora do ar, ou se a nova não pôde ser lida, o cliente segue vendo a anterior;
- se a nova traz sinal de pessoal, a anterior fica até o DP dizer o que ela é;
- se uma pessoa esconde a nova, a põe em pasta interna ou diz que é de pessoal, a anterior sai na hora: é decisão, não fila;
- arquivar a nova, ou ela ser recusada na conferência, devolve o lugar à anterior;
- a que muda de cliente sai da corrente de versões, e se volta ao cliente de origem o vínculo é refeito (`extras.versao_em` guarda onde estava). A anterior só volta à vista se não houver outra mais nova na corrente;
- a nova que ainda espera dono (`captura`, `cliente_mudou`), ou que é de outro cliente, não assume o lugar. Se a que já assumiu troca de cliente, a anterior volta, e a nova fica sozinha no cliente dela;
- enquanto a nova espera, mudar, arquivar ou trocar a anterior é recusado: muda-se a nova.

**Leitura parada.** A cada cinco minutos o relógio procura documento que espera há mais de dez. Achou, avisa Administradores e Gestores ("A leitura de documentos está parada"), com a quantidade e sem nome de arquivo, no máximo uma vez a cada três horas, e deixa o evento `documento.leitura_parada`. O que veio da pasta do escritório só conta se nada foi lido nesses dez minutos: a primeira varredura traz milhares, e a fila longa que anda não é defeito.

**Decidido pela coordenação em 23/12:** quem enviou pelo app continua vendo o próprio arquivo, sem compartilhar; o que o leitor não lê espera uma pessoa da equipe, salvo se foi ela quem registrou e disse o tipo; dez minutos e três horas; a versão anterior fica até a nova ser liberada.

**Limites:**

- Na pasta do escritório, a versão nova é gravada por cima da anterior. O cliente continua vendo a anterior na lista, mas só a baixa se a Heild ainda tem uma cópia dela (72 horas depois da leitura, 7 dias depois de alguém abrir). Sem cópia, o documento vem com `sendo_atualizado: true` na lista, em `documento.obter`, em `documento.obter_link` (sem URL e sem erro) e no link compartilhado, e o zip do mês o anota assim no manifesto. A nova nunca sai no lugar dela. O DP, se é de pessoal, ou Administradores e Gestores são avisados, uma vez por dia e por cliente. Aceito pela coordenação em 23/12.
- Planilha e Word que já estão numa pasta visível do escritório não aparecem ao cliente até alguém responder por cada um, em Documentos. O que uma pessoa já mostrou, enviou ou confirmou continua à vista. Não há confirmação em lote (seção 9).

## 2.11. Nona leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| A1 | Linha com data que o leitor não entendia sumia quando vinha antes do primeiro lançamento; `PAGTO` passava por `pag` de página | Toda linha com data e algarismo conta e abre lacuna, também antes do primeiro lançamento. `pag` só como palavra inteira. `200,00-D`, colado, é valor. A data mal lida também conta |
| A2 | Com o centavo partido (`1.234, 56`), o saldo ia gravado como valor | Descrição que termina em número com ponto ou vírgula fica `mais_de_um_valor`. O gerador parte o número em qualquer posição, do valor ou do saldo, às vezes sem o ponto ou a vírgula |
| — | Achado pelo gerador nesta rodada: a linha perdida sozinha entre dois saldos deixava a prova de um lado valer para o outro, com a conta cruzando o zero | A linha perdida separa os trechos |
| A3 | A janela antes da leitura não cobria o que uma pessoa registra | É o `naoLido` da seção 2.10, conferido caso a caso (tabela abaixo) |
| A4, B1 | Palavra solta fechava extrato comum, e papel de pessoal com outro título ficava aberto | Regra por estrutura, medida nos dois sentidos (abaixo) |
| B2 | Digitalização em tiras, imagem menor que a página e anotação passavam por página lida | As áreas das imagens se somam, e a partir de 10% da página ela conta como imagem. Anotação que não é link, janela nem campo entra em `faltou` como `anotacao`. Nos dois casos a captura espera uma pessoa. Ícone pequeno não entra na soma (seção 2.15) |
| B3 | O nome do arquivo só era olhado por uma lista | Vale também o tipo que o nome dá (`regraDoDocumento({ tipo: tipoPeloNome(nome) })`), e o DP é avisado no registro |
| B4 | Um integrante escondia quantos documentos quisesse, com um aviso para cada | No máximo 10 sugestões de outro cliente por cliente e por hora (`TETO_SUGESTOES_HORA`), num aviso só, que diz quantos são. A sugestão que uma pessoa recusou, por confirmar ou por mover, fica em `extras.sugestoes_recusadas` e não se repete. A de pessoal não tem teto, porque fecha para o lado seguro; no documento em que o DP já respondeu, ela é recusada |
| B5 | Número do papel na continuação (`NF 1234`, `AG 0001`, `DOC 55`) tirava a prova da linha | Só é contado |
| B6 | No extrato do mais novo ao mais velho lido por OCR, a primeira data ilegível dava o saldo da véspera como final | O saldo final não sai se a linha que o daria não foi lida com certeza |
| B7 | O aviso ao DP era calado em toda varredura | Só na primeira (`extras.primeira_varredura`) |
| B8 | O líquido do holerite ia para `metadados.valor_centavos`, que os integrantes leem | Documento de pessoal não leva o valor, e perde o que tinha |

A migração desta entrega se chama `20261225110000_e2_arquivos.sql`, para vir depois das que já entraram no `backend`. Além do nome, ela ganhou a função `leituras_esperando` e a permissão dela, que o relógio da leitura parada usa. Não foi aplicada em lugar nenhum. É a faixa que a coordenação reservou para esta entrega. Se outra entrar antes com número maior, ela muda de novo.

**A3, caso a caso** (`e2-janela.test.ts` e `e2-indice.test.ts`):

| Caso | Antes da leitura | Depois |
| --- | --- | --- |
| Pessoa da equipe registra um holerite como `guia`, sem pasta | Login só de guias, financeiro e sócio não listam, não abrem, não baixam e não criam link | Vira suspeita de pessoal: os logins sem a folha continuam sem ver, e o DP é avisado |
| Arquivo novo em pasta já confirmada | Não aparece, mesmo com o nome dizendo guia | Com certeza do leitor, entra já como de pessoal. Na dúvida, fecha e avisa o DP |
| Cartão de integrante aprovado antes da leitura | Não envia | O cartão cai, e nasce outro com o que o leitor achou. O login de guias não vê |
| `falhou`, por defeito do arquivo ou porque o leitor cai sempre nele | Não aparece | Continua fechado até uma pessoa da equipe dizer o tipo. Se o motivo foi o leitor fora do ar, continua `pendente`, e nem uma pessoa o abre ao cliente |

**O que torna um papel de pessoal** (`heild_leitor/pessoal.py`). O campo `sinal_de_pessoal` diz qual foi:

- `titulo`: o papel se anuncia como holerite, folha, informe de rendimentos do trabalho, rescisão, férias, 13º, contrato de trabalho e afins, no lugar de título;
- `relacao_da_folha`, `nome_com_salario`, `relacao_de_pessoas`, `matricula`: tabela ou lista com pessoas e o que elas ganham;
- `corpo_de_holerite`, `verbas_de_rescisao`, `esocial`, `remessa_de_salarios`: o corpo do papel, mesmo sem título;
- `duvida`: três ou quatro assuntos de departamento pessoal num papel que traz alguém e não se anuncia como outra coisa. Fecha e avisa o DP, com o texto próprio da dúvida.

Num extrato bancário, uma linha de salário não o torna de pessoal; só o relatório em que a maior parte é a relação de pessoas com valores.

**A medida.** Os quatro conjuntos estão em `trabalhadores/documentos/testes/conjunto_pessoal*.py`, e o teste exige zero erro nos dois sentidos. Os três últimos foram escritos por quem não viu a regra; a coluna da primeira medida é a que diz o que esperar de papel novo, porque depois dela a regra foi ajustada ao conjunto.

| Conjunto | De pessoal achados na primeira medida | Comuns abertos na primeira medida | Hoje |
| --- | --- | --- | --- |
| Próprio (parte dos casos da coordenação) | não se aplica | não se aplica | 48 de 48 e 47 de 47 |
| 2 | 35 de 50 | 57 de 60 | 50 de 50 e 60 de 60 |
| 3 | 34 de 60 | 68 de 70 | 60 de 60 e 70 de 70 |
| 4, depois da regra da dúvida | 48 de 60 | 67 de 70 | 60 de 60 e 70 de 70 |

Dos 218 de pessoal, 19 fecham por `duvida`. Nenhum comum fecha.

**Limites conhecidos:**

- **Papel novo ainda escapa.** Na última medida às cegas, 12 dos 60 de pessoal ficaram abertos. A maioria era incomum (escala de serviço, adesão a plano, proposta de emprego), mas havia corriqueiros: relação de 13º, reajuste por dissídio e lote de Pix de salários em CSV. O que protege nesses casos é o tipo dito por quem registra, o nome do arquivo e a correção por uma pessoa.
- Os quatro conjuntos são inventados. Falta medir com papel de verdade do escritório, sem tirar o papel de lá.
- Texto desenhado em curvas num PDF não é texto nem imagem, e o leitor não percebe que ele existe.
- Arquivo de remessa sem separador, em colunas fixas (SEFIP, por exemplo), só é reconhecido se trouxer o que a lista acima procura.

## 2.12. Décima leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | Papel de pessoal que o leitor não reconhecia aparecia ao cliente com acesso parcial | "Tipo não confirmado", seção 2.10. `e2-tipo.test.ts` passa cinco papéis (os três da revisão, o comprovante de um salário e um comunicado) pelas cinco origens, com login só de guias, só financeiro, com folha, de sócio e o que enviou |
| 2 | O valor que perdeu a vírgula (`407 76 C`, `40776 C`) deixava o saldo entrar como valor | A descrição que acaba em algarismos com D/C ou sinal, ou em número com letra no lugar de algarismo, vai para conferência. Sem o D/C (`CLIENTE 40776`), pode ser o número do documento: só há dúvida onde as outras linhas trazem o saldo ao lado. A página de imagem com texto por baixo passa a valer como OCR |
| 2 | O gerador só partia números, e sempre com milhar | Ele estraga de todas as formas: partido, sem vírgula, com espaço no lugar dela, sem ponto, com letra no lugar de algarismo, com e sem milhar, no valor e no saldo. No leitor de antes, o novo gerador acusa o erro |
| 3 | `documento.resolver_conflito` arquivava a versão nova e deixava a anterior presa | Passa pela mesma troca das outras portas |
| 4 | Versão nova de outro cliente, ou à espera de dono, assumia o lugar | "Versão nova", seção 2.10 |
| 5 | Planilha trocada na pasta antes da varredura saía com a resposta dada à de antes | O hash é tirado quando a pessoa responde, e a entrega confere a versão do armazenamento: se mudou, não entrega e pede a varredura |
| 6 | `TRCT_joao.pdf`, `FGTS joao rescisao.pdf`, `contra cheque joao.pdf` e `informe de rendimentos joao.pdf` não fechavam pelo nome | O nome é lido sem acento e com espaço no lugar do que gruda as palavras. O papel de uma pessoa ganha da guia. O informe de banco ou de aplicação segue aberto |
| 7 | `PAG 200`, `TARIFA 10, 00 D` antes do primeiro lançamento e linhas do extrato que só traz a data na primeira linha do dia sumiam sem contagem; a última linha partida deixava o saldo anterior como final | Tudo conta. `PAG` só é página por extenso, com ponto ou `2/3`. A linha que não se entendeu também começa o extrato. O valor duvidoso que não fecha não escolhe mais a ordem do arquivo |
| 8 | Proposta comercial com "folha de pagamento até 10 funcionários" fechava como folha | "Até, para ou com N funcionários" é serviço oferecido, não título |
| — | Achado nesta rodada: arquivo com nome de pessoal, enviado pelo app com outro tipo dito, era recusado com `NEGADO`, porque o aviso ao DP parecia registro de outra empresa | O aviso que a ferramenta dá à equipe passa. O envio entra fechado e o DP é avisado |

**O extrato, medido nesta leitura:** nenhuma linha errada sem marca em 1,2 milhão de linhas. A medida não olhava quanto do extrato bom ia para conferência, e ali havia uma regressão: a tabela que vale é a da seção 2.15.

**De pessoal, medido.** O conjunto da revisão (50 de pessoal, 50 comuns e os três do item 1) entrou como veio, em `conjunto_pessoal_5.json`:

| | No `36668fcc` | Hoje |
| --- | --- | --- |
| De pessoal fechados | 27 de 50 | 45 de 50 |
| Comuns abertos | 49 de 50 | 50 de 50 |
| Os três do item 1 | 0 de 3 | 3 de 3, por dúvida |

Os outros quatro conjuntos seguem sem erro (218 de 218 e 247 de 247). Entraram a tabela com coluna de nome e dinheiro, a relação de nomes com valor num papel de tipo desconhecido, o conferente por CPF, a conta vinculada do FGTS, o atestado médico, o seguro-desemprego e o recibo de bolsa.

**O que esperar de papel novo: escapa entre 1 em 5 e 1 em 2.** Os papéis da revisão foram escritos por quem tinha lido a regra, e a regra foi depois ajustada a eles: servem de regressão, e o placar de hoje não diz o que esperar. Cinco continuam abertos, e ficam listados no teste (`NAO_FECHA`): holerite em colunas soltas sem título, comprovante de Pix com "salário" só na descrição, e-mail sobre pró-labore, ofício de pensão alimentícia e lista de horas extras com primeiro nome.

**Para o outro lado:** em 20 papéis comuns com nomes e dinheiro escritos nesta rodada, a regra nova fechou 6 à primeira vista, e 2 depois do ajuste, os mesmos 2 que a anterior já fechava. Lista de nomes com valor, sem mais nada que diga o que é, vai para o DP olhar.

## 2.13. Décima primeira leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | Extrato com saldo só no fim do dia e documento na descrição saía quase todo marcado | A dúvida só fica na linha que a conta do dia não prova. A mesma regressão pegava a descrição com número curto (`LOJA 12`), mesmo com saldo em toda linha: também saiu |
| 2 | Papel de pessoal que o leitor toma por recibo, guia ou procuração chegava sozinho ao acesso parcial | O limiar fraco ("Tipo não confirmado", seção 2.10) |
| 3 | Desfazer a troca de cliente trazia a guia superada de volta ao lado da nova | O vínculo de versão é refeito, e a anterior só volta sem versão mais nova na corrente |
| 4 | Valor errado sem marca em texto nativo (`1.050,0OC`, `407,7q`), e valor `0,00` | As duas linhas novas da tabela de marcas. O gerador combina os danos e roda nos dois modos |
| 5 | Linha com nome de total que sumia sem aviso | Contada e dita; "o saldo não confere" vale para o extrato inteiro |
| 6 | `atestado de capacidade tecnica.pdf` fechava como folha | Atestado de capacidade, regularidade, conclusão, visita, conformidade ou idoneidade não é de pessoal |
| 6 | Extrato do banco com marca-d'água grande era tratado como digitalização, e saía todo marcado | Vale como OCR só o texto invisível ou coberto pela imagem. O escrito à vista por cima dela é do banco |
| — | Pedido da coordenação com o #88: `servico_avulso.autorizar` conferir o sócio | Autorizar e recusar são só do sócio, como na tela. O pedido ligado ao avulso começa no mesmo comando |
| — | Achado nesta rodada: duas varreduras da mesma pasta ao mesmo tempo (a do relógio e a pedida por alguém) batiam na chave única, e uma das duas falhava. Aparecia como teste intermitente | A segunda espera a página da primeira |

**Certas sem marca, por formato:** a tabela que vale é a da seção 2.15.

**Danos combinados, medido:** nenhum valor errado sem marca, nenhuma linha sumida sem aviso e nenhum saldo final errado em 3,2 milhões de linhas lidas, em texto nativo e em imagem, num sorteio que não foi usado para acertar a regra. Até três linhas por extrato levam de um a três danos cada: espaço no meio, letra no lugar de algarismo (parecida ou não), outro separador, sem o ponto, D/C colado, valor zerado. Os sorteios anteriores, usados para acertar, começaram em 121 erros por 62 mil linhas no `ef3be91b`. A linha enorme com dinheiro (mais de mil letras) sumia sem ser contada, e agora conta. O teste roda 4.800 extratos desses a cada vez.

**O custo do limiar fraco.** Dos 50 comuns da revisão, o leitor confirmava 28 sozinho e confirma **13**; os outros 15 esperam a equipe dizer o tipo antes de chegar a quem tem acesso parcial. Nos cinco conjuntos juntos (297 comuns), eram 145 e ficaram 54. Dos 268 de pessoal, nenhum é confirmado. O que mais passa a esperar: extrato de banco (cita salário, vale ou nome de gente), contrato com CPF dos sócios, recibo e nota para pessoa física, balancete e DRE com a linha de salários.

O que deixou de chegar sozinho, por tipo. "Confirmava" é o que o leitor confirmava antes do limiar fraco; o motivo é o primeiro sinal achado no papel:

| Tipo que o leitor achou | Confirmava | Espera a equipe | Por palavra | Por lista de pessoas com valor | Por CPF | Na revisão (50) |
| --- | --- | --- | --- | --- | --- | --- |
| Extrato de banco ou razão | 69 | 47 | 25 | 20 | 2 | 4 de 7 |
| Guia de tributo da empresa | 22 | 2 | 2 | 0 | 0 | 1 de 6 |
| Outra coisa que o leitor chama de guia | 7 | 7 | 3 | 0 | 4 | 2 de 2 |
| Nota fiscal | 12 | 10 | 5 | 0 | 5 | 2 de 3 |
| Contrato | 10 | 8 | 0 | 0 | 8 | 2 de 3 |
| Balancete e DRE | 10 | 9 | 9 | 0 | 0 | 2 de 2 |
| Certidão | 7 | 2 | 0 | 0 | 2 | 0 de 2 |
| Recibo | 5 | 4 | 0 | 0 | 4 | 1 de 2 |
| Procuração | 2 | 2 | 0 | 0 | 2 | 1 de 1 |
| Cartão do CNPJ | 1 | 0 | 0 | 0 | 0 | 0 de 0 |
| **Soma** | **145** | **91** | **44** | **20** | **27** | **15 de 28** |

O boleto não está na lista: o leitor não tem esse tipo, e ele já esperava a equipe antes.

**A guia da empresa chega.** Nenhuma guia de tributo com o CNPJ ou a razão social da empresa ficou presa: as 20 dos conjuntos chegam, com DAS, DARF, GPS e FGTS que falam de empregados e de salários. As 2 presas (uma GPS e um DARF previdenciário) não dizem de quem são. As outras 7 são a guia da contribuição sindical, o DARF de uma pessoa, o DAE do empregado doméstico, o recibo da DCTFWeb com o CPF de quem transmitiu, uma circular e duas listas de contas pagas.

A exceção vale para a guia de arrecadação, e não para a de autônomo ou de empregado doméstico. Não se exige o CNPJ do cliente no campo do contribuinte, porque o leitor não sabe quem é o cliente: a regra é haver empresa no papel, sem pessoa e sem CPF. Dois casos fora dos conjuntos ficavam presos e foram corrigidos depois do `f669a64d`: a GPS "sobre a **folha de pagamento**", que empatava com o tipo folha e saía com confiança 0,60, e a guia de empresa com **CNPJ alfanumérico**. Continua esperando a equipe a guia (DARF, GPS ou FGTS) do empresário individual cujo nome vem sozinho numa linha, porque ele é igual ao nome de um empregado, e qualquer guia com o CPF do responsável.

**O que ainda escapa.** O papel de pessoal sem CPF, sem duas pessoas com valor e sem nenhuma palavra da lista, que o leitor tome por outro tipo (um recibo que só diz "referente ao combinado"), chega ao acesso parcial. Está nas condições do piloto (seção 9).

## 2.14. Décima segunda leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | CPF escrito de outro jeito ainda deixava o papel de pessoal chegar ao login parcial | O CPF é achado por como se escreve: com ponto, traço, espaço, barra, quebra de linha, máscara, rótulo ao lado ou letra trocada pelo OCR. A leitura seguinte achou outras escritas: seção 2.15 |
| 2 | O anexo do pedido de acesso aparecia a quem não é sócio, e outro login anexava nele | O documento ligado a uma tarefa herda o recorte da tarefa. Abaixo |
| 3 | Texto de OCR passava por nativo quando a página era digitalizada em tiras, o texto tinha tinta transparente ou só recortava | Conta como OCR o texto que não se vê: transparente, invisível ou coberto, pela soma das imagens desenhadas depois dele |
| 4 | Extrato bom ia para conferência por letra solta, nome cortado ou código com hífen ou barra | Num arquivo sem erro, a linha entre dois saldos que a conta prova nunca é marcada, com duas exceções declaradas abaixo. Havendo erro, a marca fica no intervalo entre os dois saldos que não fecham: seção 2.15 |
| 5 | Um só caractere estragado em texto nativo passava sem marca | A linha só sai sem marca se a conta fecha com o valor e o sinal como foram lidos. Extrato sem saldo sai com aviso. Medido na seção 2.15 |
| 6 | Autorizar o avulso apagava os itens que o escritório ainda esperava | Com item pendente, os itens e o status ficam como estavam, e a resposta traz `pedido_iniciado: false` |
| 7 | `pedido.abrir` com qualquer anexo dava erro 500 | A tarefa é lida pela transação que acabou de criá-la. O mesmo valia para `pedido.confirmar_implicito` |
| 8 | O cliente trocava a conversa ligada ao pedido, quando a do pedido estava num setor que ele não alcança | O cliente só grava `conversa_id` em pedido que ainda não tem conversa. A nova fica ligada pelo lado dela (`conversa.tarefa_id`), e as mensagens seguintes caem nela, ou na que a continua |
| 9 | A guia que cita o tributo PIS perdia a isenção de guia da empresa | NIT ou PIS só diz que é de autônomo com o número da pessoa ao lado |
| 10 | Desfeita a troca de cliente de um documento que só aparecia por "enviar ao cliente", o cliente ficava sem nenhuma versão; levadas as duas a outro cliente, a vigente primeiro, apareciam as duas | O que uma pessoa mostrou ou escondeu fica guardado por cliente e volta com o documento; quem escolhe a pasta na volta escolhe o que aparece. E a corrente se refaz pelo outro lado quando a anterior chega depois |
| 11 | Um teste não caía sem a regra que dizia testar | Cai |
| 12 | Recusar a ciência de novo com outro motivo respondia OK e guardava o primeiro | A recusa é prova e não se reescreve. A resposta traz `ja_recusada`, o motivo que ficou e, se o novo é outro, um `aviso` |
| 13 | `SALDO DEVEDOR` com o valor estragado, depois do último saldo, sumia | É contada e dita |
| — | Achado nesta rodada: os avisos do leitor sobre o arquivo (saldo que não confere, linhas de fora) eram guardados e não saíam por ferramenta nenhuma | `documento.obter` traz `avisos`, para a equipe |

**O anexo segue a tarefa.** Quem, no cliente, não vê a tarefa não vê o documento ligado a ela, não recebe o id dela e não anexa nela. Vale na lista, no id, no link, nas entregas, no zip do mês, no `sincronizar`, no aviso ao vivo, no e-mail, no link compartilhado e na resposta das escritas. "Ver a tarefa", aqui, é alcançar o setor dela e, no pedido `acesso_novo` ou `acesso_retirar`, ser sócio. Três pontos:

- Quem enviou o arquivo continua a vê-lo. Se deixou de ver a tarefa, recebe-o sem `tarefa_id`.
- A versão nova de um anexo continua na tarefa. O documento que trocou de cliente não fica preso à tarefa do anterior.
- **Consequência a decidir:** a guia do FGTS ligada a uma tarefa do Departamento Pessoal deixa de aparecer a quem só tem a área de guias. Continuam a vê-la o sócio e quem tem as **duas** áreas, guias e folha. Quem só tem a de folha não a via antes e não a vê agora (`NAO_ENCONTRADO`): a área do documento é guias. A coordenação decidiu (24/12) uma exceção, que vem no PR seguinte: a guia que **a equipe** ligou à tarefa e cujo tipo **uma pessoa da equipe** confirmou aparece ao login de guias. Se o papel traz sinal de uma pessoa, a confirmação pede um ato próprio, gravado.

A tarefa interna, que o cliente não recebe na lista dele, não esconde o documento: vale o setor. Se escondesse, a entrega feita a partir de uma tarefa da equipe não chegaria a ninguém.

## 2.15. Décima terceira leitura: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| 1 | Linha do extrato com o sinal errado, antes marcada, saía sem marca | Só se cala a linha quando a conta fecha com o valor e o sinal como foram lidos. "Fecharia se o sinal fosse outro" não prova nada. `sinal_contraditorio` e a linha antes do primeiro saldo nunca são caladas pela conta. Medido abaixo |
| 2 | CPF colado a letras, com letra de OCR, com o zero comido ou só com o final chegava ao login só de guias | As 22 escritas novas são achadas. Só se apaga o CNPJ de dígito verificador válido, e sem rótulo o número com letra de OCR vale como CPF quando o dígito fecha |
| 3 | Texto que não se vê, sem imagem por cima, entrava como dado (modo invisível, branco sobre branco, opacidade 0, tinta muito clara, letra minúscula) | Cada página é desenhada com e sem o texto. O que não aparece sai do texto lido, vai para `faltou` como `texto_oculto` com um aviso, e só serve para fechar o acesso: um CPF escondido ainda segura o papel |
| 4 | Guia lida por OCR era confirmada sozinha, e o valor saía sem marca | O valor de OCR sai com `valor_conferir: leitura_incerta`, e o tipo espera uma pessoa |
| 5 | Página com metade em imagem perdia lançamentos sem dizer | `extrato.parte_em_imagem` e o aviso "Parte da página é imagem: podem faltar lançamentos". Se a imagem passa da última linha escrita, o saldo final sai nulo |
| 6 | PDF do banco com muitos ícones pequenos virava digitalização | Imagem pequena não cobre texto e não conta na soma |
| 7 | A mensagem para uma conversa já transferida ficava na antiga | `conversa.escrever_no_app` percorre a cadeia e grava na que continua. Se ela foi para um setor que a pessoa não alcança, a mensagem abre outra no setor de antes, e a transferida não muda. A equipe do setor de antes vê, no corpo da conversa nova, que o assunto foi transferido e para onde (nota interna, que não chega ao cliente) |
| 8 | A conversa do setor era reaproveitada sem conferir a pessoa | O predicado leva `pessoa_id` |
| 9 | Teste "a classe: em qualquer tarefa…" falhou uma vez | A espera contava um e-mail que não era da pergunta. Agora espera só os dela |
| 10 | Este documento dizia que quem tem folha continuava a ver a guia de FGTS ligada ao DP, e que a linha provada nunca é marcada | Corrigido na seção 2.14 |

**A medida do extrato.** O script está no repositório. Ele sorteia o extrato a partir de um razão conhecido, estraga, lê e compara:

```
cd trabalhadores/documentos
python3 testes/medir_extrato.py --extratos 2000 --semente 7000000 --mostrar 5
```

Os quadros são desse comando: 416 mil extratos e 7,1 milhões de linhas, com sementes que não serviram para acertar a regra. São 24 mil extratos em cada casa das três primeiras colunas (seis formatos de saldo e valor, com o lado do saldo em D/C ou só o menos) e 4 mil na última. O script imprime cada formato em separado.

**Valores errados sem marca** (linhas):

| Estrago, um por extrato | Com saldo anterior | Sem saldo anterior, entre dois saldos | Sem saldo anterior, antes do primeiro ou depois do último | Sem saldo nenhum |
| --- | --- | --- | --- | --- |
| Sem estrago | 0 | 0 | 0 | 0 |
| Sinal invertido | 0 | 0 | 1.570 | 1.413 |
| Um algarismo por outro no valor | 0 | 0 | 3.308 | 2.881 |
| Um algarismo por outro num saldo | 0 | 0 | 0 | 0 |
| Letra, símbolo ou espaço no valor | 0 | 0 | 203 | 197 |
| Linha comida | 0 | 0 | 0 | 0 |
| Linha dobrada | 0 | 0 | 2.292 | 3.024 |
| Dois desses no mesmo arquivo | 24 | 15 | 2.232 | 2.473 |

**Certas que foram marcadas** (por cento das certas do arquivo; do melhor ao pior formato):

| Estrago, um por extrato | No dia do estrago, com saldo anterior | No resto do extrato, com saldo anterior | No resto, sem saldo anterior, D/C | No resto, sem saldo anterior, só o menos |
| --- | --- | --- | --- | --- |
| Sem estrago | 0,0 | 0,0 a 0,2 | 0,0 | 2,9 a 8,4 |
| Sinal invertido | 0,0 a 18,5 | 0,0 a 0,9 | 0,0 a 1,0 | 2,3 a 7,1 |
| Um algarismo por outro no valor | 0,0 a 18,5 | 0,0 a 0,1 | 0,0 a 0,8 | 2,4 a 6,3 |
| Um algarismo por outro num saldo | 10,7 a 27,1 | 0,0 | 0,0 | 1,4 a 3,5 |
| Letra, símbolo ou espaço no valor | 3,0 a 18,9 | 0,0 a 4,2 | 0,1 a 3,4 | 3,9 a 9,9 |
| Linha comida | 3,7 a 18,3 | 0,0 a 5,3 | 0,9 a 4,1 | 4,2 a 10,8 |
| Linha dobrada | 0,0 a 18,9 | 0,0 a 0,1 | 0,0 a 0,8 | 2,3 a 6,3 |
| Dois desses no mesmo arquivo | 6,0 a 32,5 | 0,0 a 2,3 | 0,5 a 2,1 | 2,6 a 6,2 |

O que os quadros dizem:

- **Entre dois saldos, com um só erro no arquivo, nenhuma errada saiu sem marca.** No `b64a0f18`, a mesma medida com 3.600 extratos de sinal invertido dava 298, todas onde o saldo só traz o menos.
- **A marca fica no dia do estrago.** Onde o valor traz D/C, o resto do extrato segue sem marca, salvo quando a linha some ou o valor se parte: aí o leitor não sabe onde o intervalo acaba, e marca até 5% das outras.
- **Valor só com o menos e sem saldo anterior** é o formato em que sobra dúvida: de 3% a 8% das certas são marcadas sem erro nenhum no arquivo, e até 11% com erro.
- **Sem saldo nenhum**, não há conta. O extrato sai com "não traz saldo: os valores não puderam ser conferidos pela conta", e o valor errado que tem cara de valor passa.

**Limites da conta, declarados:**

- **Dois erros que se anulam ao centavo passam**, no mesmo dia ou no valor e no saldo juntos. São as 24 e as 15 do quadro. Em 4 desses extratos não havia aviso nenhum, e em 11 o saldo final lido estava errado.
- **Um saldo com um algarismo trocado pode fechar com a linha do outro lado.** É preciso que a diferença seja o dobro do valor da linha, que a linha venha sem sinal e que o arquivo não escreva menos em lugar nenhum. Não aconteceu nesta faixa. Em outra, do mesmo tamanho (semente 6.000.000), a mesma regra deixou 3 linhas: duas assim, e uma de sinal invertido em que a ordem contrária das linhas do dia também fecha. Duas saíram com aviso no extrato. A da ordem contrária está fechada (releitura do `436f308e`, abaixo). A do saldo continua: 1 linha em 624 mil extratos (semente 61.000.000).
- **Antes do primeiro saldo** e depois do último não há conta. O extrato diz quantos lançamentos ficaram de fora.

**Certas sem marca, por formato, em arquivo sem erro** (40 meses em cada casa, com nomes cortados e códigos; em por cento). A coluna diz o que vem no fim da descrição:

| Onde está o saldo | Valor | Nada | Número comum | `LOJA 12` | Nome cortado | Letra solta | Código com hífen ou barra |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Qualquer lugar, com saldo anterior | D/C ou só o menos | 100 | 100 | 100 | 100 | 100 | 100 |
| Em cada linha, sem saldo anterior | D/C | 100 | 100 | 97 | 100 | 99 | 100 |
| Em cada linha, sem saldo anterior | Só o menos | 98 | 98 | 97 | 98 | 98 | 98 |
| No fim do dia, na linha, sem saldo anterior | D/C | 100 | 94 a 97 | 91 | 100 | 97 | 94 a 97 |
| No fim do dia, na linha, sem saldo anterior | Só o menos | 96 | 93 a 94 | 91 | 96 | 94 | 93 a 94 |
| No fim do dia, em linha própria, sem saldo anterior | D/C | 100 | 100 | 91 | 100 | 97 | 100 |
| No fim do dia, em linha própria, sem saldo anterior | Só o menos | 96 | 96 | 91 | 96 | 94 | 96 |
| Nenhum | D/C | 100 | 100 | 0 | 95 | 68 | 100 |
| Nenhum | Só o menos | 52 | 52 | 0 | 52 | 37 | 52 |

"Número comum" é documento, código, conta ou data. As casas de 93 a 97 eram 96 a 100 na leitura anterior: é o preço de não calar a linha antes do primeiro saldo.

**As duas exceções da regra "o que a conta prova não se marca", em arquivo sem erro.** A linha com expressão fechada que diz o contrário do sinal (`sinal_contraditorio`) e a de data incerta (`data_incerta`): a conta prova o valor, e não a data nem a palavra.

**O que a marca garante, para o contador.** Num extrato que traz os saldos, valor sem marca é valor com que a conta do banco fecha. **Dois erros de leitura que se anulam ao centavo não são vistos pela conta.** Num extrato sem saldo, a falta de marca só diz que o leitor não viu nada de estranho: confira o total antes de importar.

**Limite antigo, agora escrito.** Página em paisagem (girada 90 ou 270 graus) tem o texto lido sem as quebras de linha: o extrato sai com zero lançamentos e com aviso.

### Releitura do `436f308e`: achado → o que foi feito

| # | Achado | O que foi feito |
| --- | --- | --- |
| A | Uma linha errada saía sem marca entre dois saldos quando duas ordens das linhas do dia empatavam: o leitor escolhia uma, e ela provava a linha | A linha só se cala se fecha em **toda** ordem que empata com a escolhida. O extrato da revisão é teste |
| B | `PIX39O53344705` num recibo chegava ao login só de guias: colado, com a letra O no lugar do zero, e formando um CNPJ alfanumérico de dígito válido por acaso | As trocas do OCR (O/0, l e I/1, S/5, B/8, Z/2, G/6) são desfeitas antes de procurar, em qualquer combinação. O CNPJ de dígito válido só é apagado se não tem um CPF dentro, ou se foi escrito com a barra. Rótulo de CPF com parte do número segura o papel, e 10 ou 11 algarismos ao lado de um nome também, sem valor na linha e sem dígito que feche |
| C | PDF nativo com a 2ª página quase vazia saía como `ocr`, e a guia esperava uma pessoa | A página curta só conta como leitura de imagem se tem imagem, texto escondido ou letras desenhadas que o texto dela não diz |
| D | Retirar a condição de um lado em `_conta` não derrubava teste nenhum | Teste próprio: onde o arquivo escreve o menos, a conta não vira a linha sem sinal |
| E | A licença para a nota interna na sessão do cliente valia para qualquer ferramenta da E2 | Vale só para `conversa.escrever_no_app`, pela identidade que o servidor dá à ferramenta, e só se a linha é igual à que o servidor monta das conversas gravadas, ligadas por `transferida_de`. Pela porta comum, nem a cópia exata entra |

**A tabela das escritas do CPF é gerada, não escolhida.** `escritas_com_distorcoes` (`testes/test_pessoal.py`) junta de zero a três trocas de OCR com cada prefixo colado, cada jeito de partir o número, o rótulo com parte dele, o zero da frente comido e o número ao lado de um nome. O teste passa por mais de 10 mil escritas; à parte, 156 mil com até quatro trocas, em três sementes: nenhuma ficou aberta.

**O custo da B, em papel de empresa** (3 mil linhas sorteadas de cada tipo, num boleto; em por cento das que passam a segurar o papel, antes → agora): inscrição estadual 3,4 → 4,6; pedido de compra 0 → 0,9; protocolo 0 → 0,8; unidade consumidora 0 → 0,7; nosso número, NIRE, Renavam e telefone junto, iguais (0,7 a 0,9). **Um caso segura sempre:** descrição só de letras com um código de 10 ou 11 algarismos ao lado (`Parafuso sextavado aco 1234567890`), que o leitor não distingue de um nome de pessoa (era 1%). O papel não some: fica fechado ao login só de guias até alguém da equipe abrir.

**O custo da A:** até 0,2 ponto a mais de certas marcadas, em 6 dos 26 formatos, só em arquivo com erro (624 mil extratos, semente 61.000.000). Sem erro no arquivo, nada mudou.

**Limites que a releitura mediu, e que ficam como estão:**

- **Texto claro tomado por escondido.** Dos 15 PDFs nativos da revisão, 3 fecharam por `texto_oculto` sem esconder nada: rodapé cinza 0,91, marca d'água com opacidade 0,10 e "CÓPIA" em cinza claro. O limiar é a página mudar menos de 28 em 255 (11%) quando o texto sai dela: o cinza 0,91 muda 23, e a opacidade 0,10 muda 25. Ele fica desse lado porque o que está logo abaixo dele não se lê no papel impresso, e um lançamento que ninguém vê não pode entrar no extrato. O preço é mais papel na triagem, nunca acesso a mais.
- **`RENDIMENTO APLICACAO 10,00` lido como −10,00**, com o saldo fechando e sem aviso nenhum. O extrato já veio alterado, e só a descrição denuncia. Marcar quando o lado que a conta deduz contradiz a descrição fica para depois.
- **`CPF n. 12 do item 34 do anexo`** segura o papel à toa: parece um CPF pela metade.
- **Guia e recibo fotografados esperam sempre uma pessoa**, porque o tipo e o valor saíram de uma imagem. A confirmação em lote é o que torna isso leve.
- **O app do cliente, fora da demonstração, ainda não mostra a resposta do escritório.** `conversa.escrever_no_app` grava, e a equipe vê. Neste PR a equipe só responde por WhatsApp ou e-mail (`conversa.responder`, da BE-E6); a resposta pelo app vem no #97. Mesmo com ela, o login do cliente recebe a conversa sem mensagem nenhuma, porque a sincronização não as manda e as ferramentas de leitura o recusam. A leitura é a entrega seguinte da BE-E6, com a BE-SYNC na sincronização.

## 3. Como rodar

```bash
npm run preparar -w @heild/servidor        # Postgres local, migrações (com a 20261225110000_e2_arquivos.sql) e semente
npm run objetos -w @heild/arquivos         # objetos locais (porta 8790)
npm run cors -w @heild/arquivos            # mostra a regra de CORS; com -- --aplicar, grava no bucket
HEILD_WORKER_LOCAL=1 npm run worker -w @heild/integrantes       # inclui o worker de arquivos
npm run dev                                # API
```

O leitor precisa do Tesseract com português (`apt install tesseract-ocr tesseract-ocr-por`) e de `pip install -r trabalhadores/documentos/requirements.txt`. Para usar uma pasta como armazenamento do escritório, defina `HEILD_PASTA_LOCAL_BASE`: cada escritório só enxerga `<base>/<id do escritório>/`. Os e-mails saem em `.heild/caixa-de-saida`.

O worker cria as filas. Suba o worker antes da API na primeira vez. Isso muda quando houver um ponto único de registro das filas: para ele, o pacote exporta `registrarFilasDeArquivos(boss)`, que registra as filas da E2 num pg-boss já aberto, sem criar processo.

## 4. Como testar

| Suíte | Comando | Cenários |
| --- | --- | --- |
| Ponta a ponta, índice, vazamento, produção e extensão | `npm test` (arquivos `servidor/test/e2-*.test.ts`) | 263 |
| Assinatura, objetos locais, CORS, CNPJ nas pastas, isolamento e serviço do leitor | `npm run test:e2` | 27 |
| Leitor e serviço de leitura em Python | `npm run test:leitor` (também dentro do `test:e2`) | 1.858 como root; sem root entram menos, porque só um modo de isolamento é possível |
| O mesmo, na imagem de produção (precisa de Docker) | `bash trabalhadores/documentos/testes/conteiner.sh` | Os mesmos, com um só modo de isolamento, mais a subida do serviço e a leitura de uma guia por ele |

No CI, os três últimos rodam nos trabalhos `leitor` e `leitor-imagem`, em todo PR para o `backend`, sem filtro de arquivo. Os trabalhos do `backend.yml` são `verificar`, `crm`, `conectores`, `leitor` e `leitor-imagem`, lado a lado: na mesma fila, a soma passou dos 30 minutos e o `verificar` foi cortado antes do fim. O mesmo aconteceu com o `leitor` quando ele rodava a suíte duas vezes, na máquina e dentro da imagem (23 minutos numa rodada, 30 na outra). **O PR só está pronto com todos verdes, e isso se confere à mão:** o `backend` não tem proteção de branch.

Fora do root, o isolamento do leitor usa o espaço de usuário do Linux. O Ubuntu 24 o barra por padrão: libere com `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` (o CI já faz) ou instale o `bwrap`. Sem nenhum dos dois, o leitor funciona e avisa que não está isolado.

Cada rodada do servidor cria um banco com nome sorteado (`heild_teste_<8 letras e números>`) e, a partir dele, um por arquivo (`<banco>__<arquivo>`). No fim apaga os que criou, e só eles. Várias rodadas podem correr ao mesmo tempo. `HEILD_TESTE_BANCO=heild_teste_<nome>` fixa o nome, que não pode existir.

O teste de vazamento chama 31 combinações de ferramenta e id alheio, com três sessões: administrador de outro escritório, cliente de outro escritório e outro cliente do mesmo escritório. Confere que nada muda no banco e que a recusa é por dono, não por entrada malfeita.

**Uma queda da tela que não é da E2.** No modo `api`, o `s06-timesheet` parou uma vez na bateria desta entrega, no botão "Classificar"; medido depois sozinho, passou 9 de 9. A BE-E6 já tinha descrito a causa, e ela foi confirmada aqui num banco de teste: para o servidor, o dia da demonstração (18/11) já passou, e a derivação do Timesheet (`pacotes/timesheet/src/derivar.ts`) transforma as lacunas em itens "sem registro". Se isso acontece durante o roteiro, o botão some. O pacote e o roteiro são da BE-E7A e não foram tocados.

O envio pelo navegador foi conferido também num Chromium: a origem da lista envia, a de fora é bloqueada.

**Desempenho**, com 60 mil documentos num escritório: lista 0,6 ms, lista do app do cliente 1,3 ms, busca no texto 1,9 ms. A busca levava 389 ms porque, sob a RLS, o Postgres não leva o operador de busca ao índice; ela passou para `heild_interno.documentos_com_texto`, que fixa o escritório por dentro e devolve só ids.

## 5. Desvios do desenho, com o motivo

| Desvio | Motivo |
| --- | --- |
| O leitor Python é um serviço HTTP chamado pelo worker em Node, e não um consumidor próprio da fila | Ele não precisa de acesso ao banco nem à fila, e um arquivo malicioso não alcança nenhum dos dois. Cada leitura roda num processo novo |
| `documento.registrar_leitura` não é ferramenta chamável | Só o worker grava leitura, na própria transação; o evento tem esse nome |
| A cópia de 72 h só some depois que o original foi gravado na pasta do escritório | Antes disso ela é o único exemplar |
| `documento.listar_no_app` separada de `documento.listar` | O cliente não recebe pasta, conferência nem filtros da equipe |
| Conteúdo novo na origem vira documento novo com `versao_de`; o anterior é arquivado | O registro de entrega e o hash do anterior continuam valendo como prova |
| O aceite do convite é rota sem sessão, e não a ferramenta `conta_cliente.aceitar_convite` | Quem aceita ainda não tem conta |
| O tipo deduzido do nome cede ao lido no conteúdo, menos holerite e folha | O acesso a esses dois é mais restrito; a leitura nunca o afrouxa |
| A migração fica em `app/supabase/migrations` e a regra de folha em `app/src/nucleo/permissoes` | A primeira é a pasta que `migrar.ts` lê. A segunda foi pedida pela coordenação, para a regra ser uma só. O resto do que mudou em `app/` está na seção 10 |
| E-mail entregue ao menos uma vez | Se o worker cair entre o envio e a anotação, o mesmo convite pode chegar duas vezes, com o mesmo link |

**Árvore de gravação (aceita pela coordenação como padrão):** `Heild/Recebidos/<CNPJ - Nome>/<AAAA-MM>/` e `Heild/Entregáveis/…`. Cada escritório pode trocar os dois nomes por raiz, em `armazenamento.configurar` (`pasta_recebidos`, `pasta_entregas`).

**Proposta a confirmar pela coordenação:** o teto de 60 envios abertos por pessoa.

**Limite conhecido:** um e-mail só pode ter login do app em um escritório, porque `conta_auth` guarda uma linha por login do Supabase.

## 6. Encaixe com as outras trilhas

- **BE-E7A (token da extensão).** Ligado: `registrarRotasDoTimesheet` chama `ligarDispositivos`, e o token de dispositivo vale em `documento.preparar_envio` e `documento.registrar`, e só nelas (`servidor/src/dispositivo.ts`). A captura exige o escritório ligado, o termo aceito, a extensão sem pausa e na versão mínima (cabeçalho `X-Heild-Extensao-Versao`), cliente, SHA-256 e portal ativo. Só o dispositivo que pediu a URL registra o envio. O teste usa o token de verdade (`servidor/test/e2-extensao.test.ts`). Em produção, precisa de `HEILD_SEGREDO_EXTENSAO` (BE-E7A.md).
- **EXT.** Formato: `documento.preparar_envio {cliente_id, nome_arquivo, tipo_conteudo, tamanho_bytes, sha256}` e `documento.registrar {envio_id, origem_portal, identificacao?, nome_arquivo?, competencia?, tipo?}`, que devolve `ao_cliente` (seção 2.7).
- **BE-E4B (agente local).** O conector recebe `credencial_ref`, que no `agente_local` guarda o id do dispositivo. Decidido com a coordenação: `raiz_armazenamento` é a fonte das pastas, com o mesmo id de raiz no agente, e `armazenamento.raizes_definir` deixa de existir. O repasse ao dispositivo está ligado (`servidor/src/agente.ts`): `armazenamento.configurar` entrega, na mesma transação, todas as raízes ativas da conexão, e o agente para de indexar a pasta pausada.
- **BE-SYNC (fundação).** Junção feita neste PR, sobre o `backend` `6898ab3` (e depois sobre o `11899cf`, com o Timesheet). Ficou um mecanismo de cada:
  - **O que o cliente recebe:** a lista fechada da E2 passou para `CAMPOS_DO_CLIENTE` (`leitura.ts`), para todas as tabelas, com login próprio ou na demonstração. `INTERNOS` saiu, e campo novo nasce oculto. Da tarefa vão o tipo do pedido e os itens que faltam; do documento, a área; do lote, quem aprovou, sem o id do login. `assinatura`, `bpo_rotina`, `bpo_transacao` e `bpo_documento` não vão mais: nenhuma aparece na tela do cliente. `bpo_fornecedor` vai só com `nome` e `risco`, e só o fornecedor recorrente, porque o lote mostra "fornecedor recorrente" (`app/src/cliente/bpo.tsx`); o banco, o CNPJ e a conferência dele ficam. (Uma versão anterior deste documento dizia que a tela não a usava: estava errado, e o rótulo tinha sumido.) Um teste exige que toda tabela que vai ao cliente tenha a lista.
  - **O que ele grava:** `conferirCliente` da fundação, com a lista de tabelas da E2, a visibilidade do documento ligado e a devolução do que a tela não recebeu, para regravar a linha cortada não apagar nada.
  - **Cartão:** `cartao.ts` da fundação. A trava da E2 saiu. `arquivos.pagamentoLoteAprovar` e `arquivos.pagamentoLoteRecusar` entraram em `DECIDEM`.
  - **Quem decide o lote:** só o cadastro da sessão (`pessoa_id`). O nome, sem acento e sem caixa, vale só na demonstração, e só porque a sessão dela traz `decide_por_nome` (`servidor/src/auth/sessao.ts`): sem a marca, a regra é fechada. Uma função só decide isso no cartão, na lista do lote, na alçada e na dupla aprovação (`ehEstaPessoa`, em `decisao.ts`).
  - **Um acesso vivo por pessoa:** `conta_cliente.convidar` recusa ligar um segundo e-mail ao cadastro de quem já tem acesso, ou ao de alguém da equipe, e um índice único no banco garante. Sem isso, quem convida poderia pôr o próprio e-mail no lugar do sócio.
  - **Ordem das travas:** a do BPO tira das escritas a conta que já está em outro lote, então roda antes de o executor montar a lista do que vai gravar.
  - As treze tabelas da E2 estão em `TABELAS_DO_SERVIDOR`.
- **BE-SYNC (leva 2, #84) e BE-MCP (#58).** Segunda junção, sobre o `backend` `d7025fc`:
  - **Marca das exclusões:** `removidas` e o SSE usam o `podeLer` da E2, que confere a área do login, e levam `{tabela, marca, versao}`. O id do que a pessoa não lê não sai.
  - **Quem perde o acesso com a página aberta:** a versão do acesso da pessoa do cliente é a da conta dela (`conta_cliente`). Tirou uma área ou revogou, o SSE manda `acesso` e a sincronização volta com `completa: true`. Quando um documento vira de pessoal, sai da tela de quem não o lê, e também saem os registros de quem o abriu.
  - **Campos do cliente:** ficou a lista da E2, com o que a tela dele usa e faltava: em `bpo_perfil`, `escalonamento` e `fluxo`; e quatro chaves de `extras` (`bpo_volume`, `bpo_alcada`). Do aviso saíram `destinatario_ids` e `lida_por`, com o id de outras pessoas. Lista que não vai chega vazia.
  - **Linhas do cliente:** entraram as da leva 2 (contrato, cobrança e nota em preparo não vão; aviso nominal só a quem está na lista). O `pessoa_id` vem do cadastro do login; o do token só vale na demonstração.
  - **Edição do cartão:** nenhum cartão da E2 declara `editaveis`. O de `documento.enviar_cliente` só tem o id, que nunca muda, e o aviso por e-mail, que a tela não edita. Quem discorda recusa e pede de novo. Id, CNPJ, valor e conta do lote também não se editam.
  - **Aprovação do cartão:** as mesmas travas de um pedido direto continuam valendo, agora dentro de `aplicar`, na proposta do MCP também. Um assistente de fora conta como automação: o que ele propõe sobre quem vê um documento continua sugestão, mesmo aprovado, menos o envio ao cliente.
  - **Segredo dos links:** `HEILD_SEGREDO_LINKS` recusa os segredos do repositório, como os do #58.
  - **Gatilhos:** a migração da E2 não usa a marca da restauração.
- **BE-E4A (cofre, conectores e notas, #65).** Terceira junção, sobre o `backend` `1e1bd11`:
  - **O que mudou à mão:** `servidor/src/b2.ts` (a API liga as extensões das duas, e a lista de definições passa pelo registro da E4A, que recusa dois pacotes com a mesma ferramenta), `package.json`, `servidor/package.json`, `servidor/tsconfig.json`, `.gitignore` e o passo de testes de cada uma no `backend.yml`. O `package-lock.json` e os contratos foram gerados de novo.
  - **Documentos:** a E4A não grava em `documento`. As notas têm tabelas próprias, que nenhum cliente nem a porta genérica lê.
  - **Testes:** `e2-acesso` passou a conhecer `pacotes/conectores/src/limites.ts`, que escolhe entre as duas tabelas de ritmo; e o teste da E4A que lista as tabelas `cone%` deixa de fora `conexao_armazenamento`, que é da E2.
  - **Selo da decisão:** o worker só sobe com `HEILD_CARTAO_CHAVE_PUBLICA`, ou com `HEILD_WORKER_LOCAL=1` na máquina de desenvolvimento (`BE-E4A.md`).
- **BE-SYNC (leva 3, #86) e BE-E4A (#85).** Quarta junção, sobre o `backend` `db3729e8`:
  - **Prazo do pedido:** as ferramentas de documento que não passam pelo executor (link, busca, zip do mês, Raio-X, pastas) usam `comEscritorioNoPrazo`. A espera pelo original, em `documento.obter_link` e `documento.baixar_mes`, desceu de 8 para 6 segundos, para caber no prazo de 9. Depois dela vem `202`, como antes.
  - **Convite do cliente:** o login nasce com o id de `idDoLogin`, no lugar da marca em `app_metadata`. Se o tempo do pedido acaba no meio, o convite volta a valer, numa transação que o prazo não corta, e a resposta diz para usar o mesmo link.
  - **Sincronização:** a leitura em fila e a mudança que confirma fora de ordem são da BE-SYNC; o corte das entregas de documento de pessoal vale nas duas.
  - **Cartão:** o resumo traz o que a E2 diz do documento e, sem documento, a frase da ação da BE-E4A.
- **BE-E4A (#87) e fundação (#88).** Quinta e sexta junções, sobre o `136d453d` e o `29cab568`:
  - **O que o cliente faz andar:** fica a regra da fundação (só a tarefa que espera por ele, nunca a arquivada), com uma exceção: o pedido do avulso que o sócio aceita no mesmo comando (`servidor/src/executor/cliente.ts`).
  - **Registro que nasce no mesmo pedido:** a conferência é uma só, a da fundação, e continua exigindo que o documento ligado seja da vista dele.
  - **Roteiro `app-conta-do-cliente`:** a lista do que falta ganhou `documentos.criar NEGADO`, a declaração que a demonstração gera no lugar do escritório. A porta genérica só aceita do cliente o documento que ele enviou.
- **BE-E6 (CRM, #67).** Sétima junção, sobre o `d31b11f3`:
  - **Migração:** a da E2 passou a `20261223230000_e2_arquivos.sql`, depois da do CRM.
  - **Conversa:** `conversa.escrever_no_app` usa a regra do CRM (seção 7).
  - **CI:** quatro trabalhos. `verificar` tem typecheck, lint, contratos, API, B2, B3 e MCP; `crm`, o `test:e6`; `conectores`, as fontes abertas e o `test:e4a`; `leitor`, o `test:e2`, a imagem e o `cfn-lint`. A preparação é a da E2, com o Python só onde se pede.
  - **O que mudou à mão:** `servidor/src/app.ts`, `b2.ts`, `package.json`, `tsconfig.json`, o `package.json` da raiz e `regras-leitura.ts`, com os dois lados mantidos. `package-lock.json` e contratos, gerados de novo.
  - **Testes:** `e2-acesso` passou a conhecer o gatilho do CRM em `documento`, que só recusa, e os cinco arquivos dele que escrevem na tabela. O catálogo passou de 300 ferramentas, e `traducao-modulos` chama todas no mesmo minuto: ali, e só ali, o limite por pessoa sobe.
- **BE-E6 (entrada única, #91).** Oitava junção, sobre o `012d8f90`:
  - **Migração:** a da E2 passou a `20261225110000_e2_arquivos.sql`.
  - **Elo da transferência:** `conversa.escrever_no_app` segue `transferida_de`, que o banco calcula, e pela mesma regra de `seguirTransferencia`. `conversa_anterior_id` também liga conversas que não foram transferidas, e deixou de ser usado aqui.
  - **O que a ferramenta grava:** a mensagem, e a conversa quando nasce. Status, prévia, hora, não lidas e aviso são de `chegouPeloApp`; a conta de não lidas que a E2 fazia saiu.
  - **O item que a tela desenha (`extras.item`):** a mensagem da ferramenta passa pela mesma conferência das outras (`conferirCliente`), e quem monta o item é `itemDoCliente`, com o nome do cadastro e a hora do servidor. Da ferramenta vão só os anexos. A única linha da E2 fora disso é a nota interna que avisa da transferência, e a porta a confere campo a campo (seção 2.15, item E).
  - **O que mudou à mão:** `leitura.ts`, `perfil.ts`, `pacotes/dominio/src/index.ts` e `servidor/src/executor/cliente.ts`, com os dois lados mantidos. Contratos, gerados de novo.
- **BE-E7A (Timesheet, #93).** Nona junção, sobre o `2d5b3864`: só os contratos conflitaram, e foram gerados de novo. A migração da E2 continua depois da dela (`20261224120000`).
- **Banco de teste.** O preparo com banco de nome sorteado é o padrão; a BE-SYNC adota em B2 e B3.
- **BE-E6 (anexo de e-mail e de WhatsApp).** A regra do hash está na seção 2.4. **Falta um encaixe:** a BE-E6 grava o anexo direto em `documento`, com o arquivo numa pasta dela, sem linha em `documento_arquivo`. Nesse estado o anexo não abre por `documento.obter_link`, não é lido nem vai ao armazenamento do escritório, e `documento.mover` e `.classificar` respondem que ele não está no índice. Também não há a leitura que reconhece um holerite com nome qualquer: a regra da folha só vale depois que alguém diz o tipo. Ele nasce fora do app do cliente. **E falta refazer a visibilidade na troca de dono:** `conversa.ligar_cliente`, `conversa.confirmar_documento` e `mensagem.mover` trocam o cliente por `update` direto. Se alguém da equipe já tinha mostrado o anexo ao cliente errado, ele chega ao certo já à vista, sem passar pela pasta nem pelo tipo. Só uma pessoa põe o cliente; integrante só tira. O CRM passa a usar `soltarDocumentosDaConversa` e a que põe o dono de volta. Os dois encaixes vão no PR pequeno depois do #67 e do #68. Proposta para o primeiro: uma função deste pacote que recebe os bytes e cria as duas linhas com a `mensagem_id`, no lugar do `Armazem` local.

## 7. O que a tela precisa chamar (para a trilha BE-SYNC)

Escritas com `Idempotency-Key`. O `sincronizar` continua trazendo `documento`, já recortado.

| Ação na tela | Chamada |
| --- | --- |
| Enviar arquivo | `documento.preparar_envio` → `PUT` na `url` com os `cabecalhos` devolvidos (o navegador põe o `content-length` sozinho) → `documento.registrar {envio_id}`. `412` no `PUT` significa que o arquivo já subiu: siga para o registro |
| Marcar o que ainda não foi lido | `extras.leitura` no `sincronizar`, ou `nao_lido` em `documento.obter` e `documento.listar`: `pendente` é "ainda não lido"; `falhou` e `a_confirmar`, "não foi lido, diga o tipo" (`documento.classificar`). `versao_nova` na anterior é "versão nova ainda não lida". Seção 2.10 |
| Pedir o tipo do que o leitor não reconheceu | `tipo_a_confirmar: true` em `documento.obter`, em `documento.listar` e na resposta de `documento.forcar_visibilidade` e das outras que mudam o lugar do documento (`extras.tipo_confirmado` no `sincronizar`: `leitor`, `pessoa` ou vazio). Diga "tipo não confirmado: só o sócio e quem cuida da folha veem" e ofereça `documento.classificar {tipo}`, que também serve para confirmar o tipo que já está lá |
| Arquivo igual ao de um e-mail não confirmado | `aviso` em `preparar_envio`, `registrar` e `documento.obter`: mostre a mensagem e o atalho para a conversa (`conversa_id`) |
| Acompanhar a conferência | `documento.obter`: `estado` (`aguardando_conferencia`, `disponivel`, `recusado` com `motivo_recusa`) e `leitura`. Sem texto, `leitura_erro` diz o motivo; com `leitura_indisponivel`, a leitura volta sozinha e não há o que a pessoa fazer |
| Abrir ou baixar | `documento.obter_link {baixar}`. `202` com `em_execucao`: chame de novo. `503 ORIGEM_INDISPONIVEL`: mostre a miniatura que vem em `acao_sugerida`. `sendo_atualizado: true` (também em `documento.obter` e nas listas): mostre "sendo atualizado pelo escritório", sem o botão de baixar |
| Lista e busca | Equipe: `documento.listar`. Cliente: `documento.listar_no_app`. Páginas por `cursor` |
| Organizar | `documento.atualizar`, `.classificar`, `.mover`, `.arquivar`, `.marcar_do_escritorio`, `.forcar_visibilidade`, `pasta.listar`, `pasta.definir_visibilidade` |
| Entregas | `documento.enviar_cliente`, `.registrar_entrega`, `.listar_entregas`, `.assinar_ciencia`. No app do cliente, abrir e baixar por `documento.obter_link` já anotam "visto" e "baixado"; o "Recebi" é `documento.registrar_entrega {acao: 'confirmado'}`; "novo", "visto" e "baixado" vêm de `minha_entrega`, em `documento.listar_no_app` e `documento.obter`; a linha do tempo do documento é `documento.listar_entregas`, só com o que a própria pessoa fez |
| Ciência | O escritório pede com `documento.enviar_cliente {pedir_ciencia: {prazo?}}`; num documento já enviado, pede de novo. No app, `documento.listar_no_app {ciencia: 'aguardando'}` traz os que esperam a pessoa, e `ciencia {situacao, pedida_em, prazo, respondida_em, motivo}` vem em cada documento e em `documento.obter` (`aguardando`, `declarada` ou `recusada`; nulo quando ninguém pediu). Ela responde com `documento.assinar_ciencia` ou `documento.recusar_ciencia {motivo}`. Cada pessoa responde por si. Quem recusou ainda pode declarar; quem declarou não recusa. Recusar de novo não troca o motivo: a resposta traz `ja_recusada`, o `motivo` que ficou e, se o novo é outro, um `aviso` para mostrar. A recusa avisa o setor, e o motivo fica em `documento.listar_entregas`. A versão nova do documento não herda o pedido |
| Configurações › Armazenamento | `armazenamento.configurar`, `armazenamento.obter`, `raiox.rodar`, `raiox.obter`, `raiox.ver_nomes`, `raiox.decidir`, `documento.confirmar_origem`, `documento.resolver_conflito` |
| Acesso do cliente | `conta_cliente.convidar`, `.listar`, `.reenviar_convite`, `.revogar` |
| Tela do convite (`/convite#<token>`) | `POST /v1/app-cliente/convite/ver` e `/aceitar`. Depois, entrar pelo Supabase com o e-mail e a senha; na demonstração, o `token` vem na resposta |
| Pendências | `pendencia.listar`, `.enviar`, `.nao_tenho`, `.ja_fiz`; a equipe confere com `pendencia.conferir` |
| Pedidos | `pedido.abrir`, `.listar`, `.cancelar`, `.confirmar_implicito` |
| Acesso de outra pessoa, pedido pelo cliente | `pedido.abrir` com `acesso_novo` (`nome`, `email`, `papel`) ou `acesso_retirar` (`nome`, `motivo`). Só o sócio pede, e só ele vê o pedido: o colega pode ser o assunto. O título não diz de quem é, o acesso só muda quando a equipe usa `conta_cliente.*`, e esse pedido não tem conversa. O anexo dele também só aparece ao sócio e a quem o enviou |
| Serviço avulso | `servico_avulso.autorizar {valor_centavos}` e `servico_avulso.recusar {motivo?}`: só o sócio, como na tela; o financeiro vê a proposta e não decide. Autorizado, o pedido ligado a ele (`tarefa_id`) começa no mesmo comando, se ninguém o começou e o escritório não espera nenhum item (`pedido_iniciado`): a tela não chama `tarefa.iniciar`. Recusado, encerra-se; o escritório propõe de novo |
| Conversa | `conversa.escrever_no_app {corpo, envios}` com **um** destino: `conversa_id` (continua essa; se a equipe a transferiu, a mensagem vai para a que a continua, e a resposta traz o `conversa_id` em que ela ficou: passe a mostrar essa), `pedido_id` (a do pedido) ou `setor` (a da própria pessoa no app com esse setor: abre na primeira vez e reusa depois, também a encerrada, que reabre). Sem destino, vale o Atendimento. **Na conversa de WhatsApp ou de e-mail (`canal_resposta_atual`), não mostre o campo de escrever:** diga por onde responder e ofereça "Escrever pelo app", que chama com o `setor` dela |
| Conversa do pedido | `pedido.abrir` não abre conversa. A primeira mensagem com `pedido_id` a abre no setor do pedido e grava `conversa_id` na tarefa, que chega no `sincronizar`; as seguintes vão para ela. Se a conversa do pedido está num setor que a pessoa não alcança, a mensagem vai para outra, ligada ao mesmo pedido, e o `conversa_id` do pedido não muda: use o da resposta |
| Guia paga | `guia.informar_pagamento` |
| Aprovar pagamento (BPO). **Só na demonstração**: em produção responde `DEMONSTRACAO_DESLIGADA`, e a tela deve esconder a ação | `pagamento_lote.aprovar {lote_id, total_centavos, contas: [{conta_id, versao_linha}], removidos}` (com `VERSAO_DESATUALIZADA`, sincronize e mostre o lote de novo; `contas` e `removidos` juntos são o lote inteiro), `.recusar {lote_id, motivo}`, `pagamento.liberar {lote_id}`, `alcada.aceitar {alcada_id, decisao}`. **A tela precisa trocar** `bpo.lotes.*` e `bpo.alcadas.*` por estas quando a pessoa entra com login |
| Confirmar o que o sistema supôs | `raiox.obter` (`a_confirmar`) com `raiox.decidir`; `documento.obter` (`pasta_sugerida`, `tipo_sugerido`) com `documento.classificar` ou `.mover`. De integrante vêm `tipo_sugerido`, `pasta_sugerida` e `cliente_sugerido`, com `sugerido_por`: aceitar é `documento.classificar` ou `.mover` por uma pessoa |
| Cliente posto em dúvida por integrante, conversa religada ou mudança de pasta no armazenamento | `documento.obter` com `conferencia: 'cliente_mudou'` (o sugerido está em `conferencia_detalhe`; de integrante, também em `cliente_sugerido` e `sugestao_motivo`): `documento.confirmar_origem {cliente_id}` |
| Capturado pela extensão e ainda sem dono confirmado | `documento.listar {conferencia: 'captura'}` traz os que esperam. `documento.confirmar_origem {cliente_id}` diz de quem é, e só então ele aparece ao cliente, se a pasta for visível. `espera`, em `documento.obter`, diz por que esperou: `paginas`, `pagina_sem_texto`, `pagina_de_imagem`, `formulario`, `anotacao`, `texto_cortado`, `texto_oculto`, `pessoal` ou `cnpj_de_outro` |
| Documento que pode ser de pessoal | Só o DP e o Administrador o recebem, com `tipo_sugerido` `folha` ou `holerite`. `documento.classificar` com o tipo certo confirma ou dispensa |
| Dizer que o documento é do escritório | `documento.marcar_do_escritorio {documento_id, do_escritorio: true}`, com uma confirmação que explique: ele poderá ser anexado à conversa de qualquer cliente |
| Valor lido do papel | `documento.obter`, em `campos.valor_conferir`: com motivo, mostre o valor como dúvida e peça que alguém confira. `leitura_incerta`: ele foi lido de uma imagem |
| Extrato | `documento.obter` traz em `extrato` quantos lançamentos pedem conferência (`a_conferir`), o motivo em cada um (`conferir`) e as linhas que não entraram (`descartadas`). Mostre os três: um lançamento a conferir não deve virar baixa sozinho. Motivos novos: `outra_moeda` e `saldo_nao_fecha`; em `descartadas`, `resumo`, `futuro`, `outra_conta`, `pagina` (cabeçalho e rodapé: não precisa mostrar) e `texto`. Com `saldo_final_centavos` nulo, diga que o saldo não foi lido. Com `parte_em_imagem`, diga que podem faltar lançamentos. `sem_conta` diz quantos lançamentos ficaram fora dos saldos, e `avisos`, no próprio documento, traz as frases para a equipe: mostre-as antes de alguém confirmar a importação |
| Zip do mês | `documento.baixar_mes` (`202` até ficar pronto) |
| Compartilhar com terceiro | `documento.compartilhar` (a `url` vem na resposta), `.listar_links`, `.revogar_link`. A página `/compartilhado#<token>` chama `POST /v1/links/abrir` |
| Trocar de empresa | `sessao.empresas` e `sessao.trocar_empresa`; com `renovar_sessao: true`, renove a sessão do Supabase |

O token vai depois do `#` para não chegar a log de servidor nem ao `Referer`. Com login próprio, o app do cliente **não grava nada** por `/v1/operacoes`: responde `USE_FERRAMENTA_TIPADA`.

**Condição do piloto: o app do cliente trocar as chamadas.** Rodei o `s10-app-cliente` no modo api e, em cada escrita, perguntei ao servidor (com `validar_apenas`) o que ele responderia ao cliente. Com login próprio ele recusa todas as escritas antigas, porque o app ainda grava pelas portas do escritório. A lista:

| O que o app grava hoje | Com o login do cliente, usar |
| --- | --- |
| `documentos.criar` | `documento.preparar_envio` e `documento.registrar` |
| `documentos.atualizar` (visto, baixado, recebi) | `documento.obter_link`, `documento.baixar_mes`, `documento.registrar_entrega` |
| `documentos.atualizar` ("já paguei") | `guia.informar_pagamento` |
| `documentos.atualizar` (mandar para si) | `documento.enviar_para_mim`, só por e-mail. Para o próprio WhatsApp não há ferramenta |
| `conversa.criar` e `conversa.responder`, com a conversa no mesmo pedido | `conversa.escrever_no_app`. O status da conversa anda como efeito da mensagem (BE-E6) |
| `tarefa.criar`, `tarefa.cancelar` | `pedido.abrir`, `pedido.cancelar` |
| `tarefa.atualizar`, `tarefa.concluir` | `pendencia.enviar`, `pendencia.nao_tenho`, `pendencia.ja_fiz` |
| `evento` (linha do tempo) | Nada: cada ferramenta escreve o evento dela, com quem agiu. O cliente não escreve evento, e isso não vai abrir |
| `notificacao.criar`, `mensagem_integrante`, `item_fila` | Nada: é o lado do escritório, que a demonstração simula |
| `tela.lembrar` com `s10:links`, `s10:pend`, `s10:pedidos`, `s10:recibos` | `documento.listar_links`, `pendencia.listar`, `pedido.listar` e a resposta de cada envio |

**Sem ferramenta para o cliente, e por isso fora do piloto ou escondido na tela:**

- os avisos do app, os lidos, as preferências e as sessões (`s10:avisos`, `s10:lidos`, `s10:pref`, `s10:sessoes`): enquanto não houver, ficam só no aparelho;
- senha, biometria e segundo fator (`s10:acesso`) são do Supabase Auth, e o aceite do termo é `conta_cliente.aceitar_termo`;
- convidar ou retirar alguém da própria empresa (`s10:convites`): o sócio pede (`acesso_novo`, `acesso_retirar`), e quem muda o acesso é o escritório, por `conta_cliente.*`;
- mudar o cadastro da empresa e autorizar o uso do certificado (`cliente.atualizar`, `s10:empresa`): a mudança de cadastro vira pedido, por `pedido.abrir`;
- contestar cobrança (`fin.faturas.*`): precisa de ferramenta do Financeiro (#64);
- assinatura avançada ou com certificado (`s10:assin`): depende de um conector de assinatura, e a tela a esconde com login próprio. A ciência simples já tem ferramenta;
- falar com o consultor (`s10:consultor`), o modo leitura de quem sai do escritório (`s10:saida`), emitir e cancelar nota (`nfse.emitir`, `nfse.cancelar`);
- do BPO, contestar volume, autorizar o ERP e responder à fila: o BPO está desligado em produção.

**A regra da conversa é uma só, a do CRM.** `conversa.responder` é a resposta do escritório (BE-E6); a do cliente é `conversa.escrever_no_app`. Ela não decide o status: grava a mensagem, e o executor chama `chegouPeloApp`, de `@heild/crm`, a entrada única do que chega pelo app: status, prévia, hora, não lidas e aviso a quem atende. A conversa que esperava o cliente volta a quem atende ou, sem responsável, a "nova"; a encerrada reabre; a que espera alguém do escritório continua esperando. A resposta já traz a conversa como ficou. **A conversa de WhatsApp ou de e-mail não recebe mensagem do app:** com o `conversa_id` dela, a resposta é `REGRA_DE_NEGOCIO`; se é a do pedido, abre outra, ligada ao mesmo pedido. A nova já nasce com cliente, pessoa e setor, e não passa pela triagem, que só olha conversa de canal.

**O que a equipe vê quando o cliente escreve pelo app**, também numa conversa encerrada:

| Onde | Com responsável que ainda atende o setor | Sem responsável |
| --- | --- | --- |
| Status | `em_atendimento`, com ele | `nova` |
| `conversa.listar` | A primeira da lista, com o texto que chegou | O mesmo |
| `conversa.contar` | Conta no setor e nas "minhas" | Conta no setor |
| Bolinha do CRM e linha da conversa, na tela | Contam: a ferramenta soma a mensagem por ler e troca a prévia (`extras.tela`) | O mesmo |
| Sino | Não toca, até a entrada única da BE-E6 | O mesmo |

Um ponto fica para o encaixe com a BE-E6. A conversa que a equipe **transferiu** e que o cliente continua pelo `conversa_id` antigo reabre no setor de antes: a mensagem não se perde, mas a entrada única precisa seguir para a nova, como já faz no WhatsApp.

**A tela da equipe mostra quem escreveu.** Até aqui, toda mensagem gravada pelo servidor (app do cliente, WhatsApp, integrante, automática) aparecia à equipe como nota interna, sem autor, com o aviso "nunca sai para o cliente". E responder na conversa gravava de novo as que já estavam lá: 6 viravam 12. Consertado em `mensagemParaItem`, `conversaParaTela` e `emOrdem` (`app/src/nucleo/mapeadores`) e em `crmSalvar` e `crmItemPatch` (`app/src/ambiente/loja.tsx`):

- o que o cliente escreveu leva o nome dele, e o da equipe, o da pessoa; a automática é do sistema; só a nota é nota interna;
- a mensagem do servidor entra pela data, a conversa diz de que empresa é, e responder grava só a resposta;
- nada se religa por nome ao salvar: pessoa, cliente, responsável, lead e pedido que a tela não mudou ficam com o id que a linha já tinha, e o prazo não perde o ano. Antes, salvar uma conversa ou tarefa refazia essas ligações pelo nome, e dois contatos podem ter o mesmo. No registro novo, ou quando a pessoa troca o nome na tela, o nome só liga se for de um só; se for de dois, fica sem ligação.

As cópias iam mesmo para o banco, e mensagem gravada não se apaga. Só na demonstração: fora dela, a porta genérica já recusa `mensagem` (`regras-escrita.ts`; o teste executa com a porta fechada). Agora o servidor também recusa lá, com `IMUTAVEL`, a linha nova que repete uma mensagem da mesma conversa, pelo id que a tela monta (`conversa:mensagem`) ou pelo item copiado (`conferirCopiaDeMensagem`, no executor). Texto igual não conta: duas pessoas podem dizer "ok".

O nome vem primeiro do que o banco guarda na linha (`autor_nome` e `pessoa_nome`, do PR #91 da BE-E6), quando as colunas existirem; até lá, do que a E2 grava em `extras`.

Quem confere é a seção 9 do roteiro `api-tela-ligada` (modo api) e um teste em `e2-tarefa`. Fica de fora, e é da tela: o prazo de resposta da conversa que nasce no servidor aparece como "pausado", porque a tela ainda não o calcula.

**A conversa é da empresa, não da pessoa.** O servidor manda a quem tem a área de conversa todas as da empresa nos setores que o login vê, e a tela só esconde as dos colegas. Se a conversa deve ser de cada um, com o sócio vendo tudo, o recorte precisa mudar no servidor. É decisão do dono.

**A tela também quebra ao ler.** O cliente recebe a conversa sem `extras`, onde a tela guarda o nome de quem fala. `useCentral` (`app/src/cliente/avisos.tsx`) lê `c.pessoa.nome`, e o app fica em branco. Reproduzi com o token do cliente nas escritas: a resposta da primeira mensagem já derruba a página. É ajuste da tela, e sem ele o login próprio não abre: a BE-SYNC o fez no #88.

## 8. Como ligar em produção

Sem estas variáveis, com `HEILD_DEMONSTRACAO=0`, a API e o worker sobem com os documentos desligados e dizem o motivo no log. Os valores são os mesmos nos dois processos.

| Variável | Valor |
| --- | --- |
| `HEILD_OBJETOS=s3`, `HEILD_OBJETOS_BUCKET`, `HEILD_OBJETOS_KMS_ALIAS`, `HEILD_AWS_REGIAO` | Bucket em `sa-east-1` e a chave do KMS |
| `HEILD_EMAIL=ses`, `HEILD_EMAIL_REMETENTE`, `HEILD_EMAIL_CONJUNTO` | Remetente verificado e conjunto de configuração |
| `HEILD_SEGREDO_LINKS` | Pelo menos 32 caracteres aleatórios, no cofre. Trocar invalida convites e links abertos |
| `HEILD_URL_APP` | Endereço do app, com https, usado nos links dos e-mails. Obrigatório |
| `HEILD_LEITOR_URL` | Endereço interno do leitor. Obrigatório |
| `HEILD_PROXIES_CONFIAVEIS` | Endereços ou faixas do balanceador, separados por vírgula. Sem ela, todos os acessos contam como um endereço só no limite de tentativas |
| `HEILD_ORIGENS`, `HEILD_ORIGENS_EXTENSAO` | Endereço do app (`https://…`) e, por loja, `chrome-extension://<id>`. Separadas por vírgula; curinga é recusado |
| `HEILD_LEITURAS_SIMULTANEAS` | Opcional; o padrão é 1. Use o mesmo valor no worker e no leitor |

Fora do ambiente local, a API e o worker também só sobem com `HEILD_DEMONSTRACAO` escrita (`0` em produção) e `HEILD_SEGREDO_TOKEN` próprio, de 32 caracteres ou mais (BE-SYNC.md, seção 6), e o worker pede a chave pública do selo da decisão, `HEILD_CARTAO_CHAVE_PUBLICA` (BE-E4A.md). O `nuvem.yaml` daqui é só do leitor, que não usa nenhuma das duas.

Credencial da AWS: papel da tarefa no ECS ou as variáveis padrão da AWS.

O bucket precisa de:

- acesso público bloqueado;
- CORS: `npm run cors -w @heild/arquivos -- --aplicar`, com as duas variáveis de origem definidas. O app lê e envia; a extensão só envia. A credencial precisa de `s3:PutBucketCORS` só nessa hora;
- ciclo de vida em `tmp/entrega/` (30 dias) e em `tmp/leitura/` (1 dia), como rede de segurança. **Nunca em `tmp/processamento/`:** a cópia ainda não gravada na pasta do escritório é o único exemplar, e a limpeza do worker já apaga as outras;
- política que recuse (`Deny`) `s3:PutObject` em `tmp/processamento/*` sem o cabeçalho `If-None-Match` (condição `"Null": {"s3:if-none-match": "true"}`), para a URL de escrita valer uma vez só mesmo se alguém a assinar sem ele. **Só nesse prefixo:** textos, miniaturas e pacotes são regravados pelo worker e parariam. Não foi testada na AWS: entra no ensaio.

### O leitor em produção

Contêiner próprio, do `trabalhadores/documentos/Dockerfile`. A imagem é construída e testada a cada PR, com as capacidades e o disco do `nuvem.yaml`. Ainda não há registro de imagens nem publicação.

A tarefa e a rede estão em `trabalhadores/documentos/nuvem.yaml` (CloudFormation, ECS Fargate). O modelo passa no `cfn-lint`, mas **não foi aplicado em conta nenhuma**.

- Sem papel da AWS (`TaskRoleArn`), sem variável de segredo e sem acesso ao banco.
- Entrada só do worker, na porta 8791. Saída só para o S3, para puxar a imagem e para gravar o log. O endpoint do S3 só deixa ler, e só de `tmp/` do nosso bucket.
- Disco só de leitura. A única pasta gravável é `HEILD_LEITOR_PASTA` (`/trabalho`), em que só o serviço escreve; cada leitura fica na subpasta dela.
- **Falta o DNS.** O grupo de segurança não filtra as consultas ao DNS da VPC: um leitor tomado poderia mandar para fora, em nomes consultados, o arquivo que está lendo. Antes de ligar, associe à VPC um DNS Firewall (Route 53 Resolver) que só resolva o S3, o ECR e os logs e bloqueie o resto. Ele vale para a VPC inteira, então o ideal é o leitor ter uma VPC só dele; por isso a regra não está no `nuvem.yaml`.
- O serviço começa como root, com poucas capacidades, só para dar a cada leitura um usuário descartável e matar o que sobrar dele. O programa que abre o arquivo nunca roda como root. O log de subida diz o isolamento em uso: em produção, tem de ser `usuario` ou `usuario_e_espacos`.
- `HEILD_LEITOR_HOSTS` é obrigatória: os endereços de onde ele aceita baixar, por exemplo `<bucket>.s3.sa-east-1.amazonaws.com`. Ele não segue redirecionamento e não registra a URL.
- Opcionais: `HEILD_LEITOR_PORTA`, `HEILD_LEITOR_TEMPO_S`, `HEILD_LEITURAS_SIMULTANEAS`. `GET /saude` responde se está no ar.

### Acesso de antes do app

Uma linha de `conta_auth` do tipo `cliente` sem `login_id` não entra: não se sabe de quem é o acesso. Para cada uma, depois da migração:

1. Convide a pessoa pelo sistema, com o mesmo e-mail (`conta_cliente.convidar`).
2. Ligue o login antigo ao novo, conferindo que muda uma linha só:

   ```sql
   update public.conta_auth a set login_id = l.id from public.login_cliente l
   where a.auth_id = '<id do login no Supabase>' and a.tipo = 'cliente' and a.login_id is null
     and l.escritorio_id = a.escritorio_id and l.email = '<e-mail em minúsculas>'
   returning a.auth_id, a.login_id;
   ```

3. A pessoa abre o link do convite e define a senha. Só então entra, com o login que já tinha.

Sem o passo 2, o aceite é recusado: o convite não passa por cima de um login que ele não criou.

### Roteiro do ensaio na AWS

Nada aqui rodou contra a AWS de verdade. Num bucket de ensaio, com arquivo fictício:

1. Com a política do `If-None-Match` aplicada: `PUT` em `tmp/processamento/` sem o cabeçalho é recusado, e em `tmp/entrega/` passa. `PUT` pré-assinado com os cabeçalhos devolvidos por `documento.preparar_envio`: o primeiro dá 200 e o segundo, com `if-none-match: *`, dá 412.
2. O mesmo `PUT` com um byte trocado e depois com outro tamanho: o S3 recusa pelo checksum e pela assinatura.
3. `HEAD` no objeto: `x-amz-server-side-encryption` é `aws:kms` e a chave é a do alias do escritório.
4. CORS a partir do app e de `chrome-extension://<id>`: conferir se o S3 aceita essa origem na regra e se devolve o cabeçalho.
5. `GET` pré-assinado de um XML: o S3 não manda `x-content-type-options: nosniff`. Conferir se o arquivo baixa em vez de abrir; se abrir, servir por CloudFront com esse cabeçalho.
6. Passados 5 minutos, a mesma URL dá 403.
7. O leitor sobe com `nuvem.yaml`, lê pela URL e não alcança o banco, a internet, outro bucket nem o endereço de metadados (`169.254.169.254`). O log de subida diz `usuario` ou `usuario_e_espacos`. Dentro dele, um nome qualquer da internet não resolve (DNS Firewall).
8. Convite de ponta a ponta com o Supabase do ensaio: conferir a busca do login por e-mail na API de administração, que só foi testada com uma imitação em memória.

No banco: aplicar a migração (cria a extensão `btree_gin`) e manter o gancho `heild_interno.gancho_token` ligado no Supabase Auth, que agora põe `login_id` no token.

## 9. O que falta

**Depende de fora:**

- O ensaio na AWS (seção 8), a publicação da imagem do leitor e o DNS Firewall da VPC dele.
- A palavra do dono sobre a restrição de holerite e folha.
- Ids da extensão publicada no Chrome e no Edge.
- SES: a **saída do sandbox ainda não foi pedida**. Sem ela, o convite só chega a endereço verificado, e o critério "convite chegando a endereço não verificado" da E2 não fecha.
- Migração no HEILD-BACKEND.

**Condição do piloto:**

- **Papel de pessoal não reconhecido, dentro do escritório.** O cliente com acesso parcial não o vê (seção 2.10), mas o colega da equipe sem o setor DP vê. Fica assim, declarado, até a classificação por modelo dos integrantes somar à do leitor.
- **Papel de pessoal tomado por outro tipo, no acesso parcial.** Com o limiar fraco, só chega sozinho o que não traz CPF, nem duas pessoas com valor, nem palavra de relação de trabalho. Quanto disso existe no arquivo de um escritório só se mede com papel de verdade.
- **Extrato sem saldo.** Se o arquivo não traz saldo nenhum, o valor que o banco ou a fonte trocou por outro com cara de valor passa sem marca, e o mesmo vale para as linhas de antes do primeiro saldo (seção 2.15). O extrato sai com aviso, e a tela precisa mostrá-lo antes da importação. Entre dois saldos, só passam os erros que fecham a conta, declarados na mesma seção.
- **Confirmação em lote.** A equipe confirma de uma vez os extratos e os documentos comuns do mês que ficaram esperando, vendo o que o leitor achou em cada um. É o que torna aceitável o custo do limiar fraco (seção 2.13): 91 de cada 145 papéis comuns que o leitor confirmava passam a esperar, e mais da metade é extrato. Vale também para planilhas e documentos Word: o escritório que liga a pasta dele pela primeira vez teria de responder por eles um a um. É a entrega seguinte ao #68, e o piloto não começa sem ela. Na semente de exemplo **nenhum documento** fica nessa situação: dos 101, 99 são PDF, nenhum veio de uma varredura e não há planilha nem Word à vista do cliente. O número de um escritório de verdade só aparece na primeira varredura dele.

**Fica para outra entrega:**

- O BPO no servidor, com os requisitos da seção 2.3.
- Conectores de Drive, OneDrive e Dropbox; o agente local é da BE-E4B. A interface está em `src/armazenamento/contrato.ts`; cada um se registra com `registrarConector`.
- Tratar devolução e reclamação do SES (avisos por SNS).
- Do grupo do app do cliente na `API_INTERNA` 6.6: agenda e reuniões, certificado e credenciais, serviços extras, financeiro com o escritório, `atendimento.avaliar`, `cliente.perfil_em`, `pessoa.listar_da_empresa`, `acesso.listar` e `preferencia.salvar`. São de outros domínios ou dependem deles.
- `documento.ocr` por fornecedor externo: o OCR é o Tesseract. Foto ruim e manuscrito leem mal.

## 10. Arquivos compartilhados tocados

| Arquivo | Acréscimo |
| --- | --- |
| `pacotes/dominio/src/erros.ts` | Código `ORIGEM_INDISPONIVEL` (503) |
| `pacotes/processos/src/contexto.ts`, `ligacao-api.ts` | Evento de pessoa do cliente sai como `pessoa`; status HTTP de quatro códigos |
| `pacotes/integrantes/scripts/worker.ts`, `package.json`, `tsconfig.json` | O worker soma a extensão de arquivos |
| `servidor/src/app.ts`, `b2.ts`, `contratos.ts`, `fluxo.ts` | Rotas, extensão, porta do dispositivo, retrato e conexões do cliente refeitas quando a conta muda |
| `servidor/src/auth/sessao.ts`, `contas.ts` | `login_id` no token e conta conferida a cada pedido; três funções exportadas (`evento`, `EntradaPrimeiroAcesso`, `idDoLogin`) |
| `app/src/nucleo/permissoes/documentos.ts` (novo), `leitura.ts`, `index.ts` e `pacotes/dominio/src/leitura.ts` | **Exceção à regra de não mexer em `app/`**, por ordem da coordenação: quem lê documento de pessoal e a lista fechada do cliente |
| `app/src/nucleo/mapeadores/index.ts`, `app/src/ambiente/loja.tsx`, `app/src/telas/crm/itens.tsx`, `app/scripts/api-tela-ligada.cjs` | A mensagem gravada pelo servidor com o autor certo na tela da equipe, por ordem da coordenação e com aviso à BE-SYNC |
| `app/src/nucleo/permissoes/regras-leitura.ts`, `decisao.ts`, `perfil.ts` | As treze tabelas; quatro tabelas que o cliente deixa de receber, e `bpo_fornecedor` só com o nome do recorrente; a pessoa do cliente nomeada pelo cadastro (pelo nome, só na demonstração) |
| `servidor/src/executor/cartao.ts`, `cliente.ts` | Duas operações em `DECIDEM`; a lista do que o cliente grava, a devolução do que ele não recebeu e o aviso da ferramenta à equipe |
| `servidor/test/regras-leitura.test.ts`, `sigilo-leitura.test.ts` | A lista fechada do cliente e o holerite; campo que ia nulo agora não vai |
| `pacotes/integrantes/src/assistente.ts` | O Assistente não abre documento que a pessoa não lê |
| `servidor/src/executor/executor.ts`, `banco-servidor.ts`, `sincronizar.ts`, `leitura.ts` | Chamada ao recorte; a conversa que continua uma transferida, lida por `transferida_de`; versão do acesso da pessoa do cliente e saída do documento que vira de pessoal; tabela interna fora da resposta; tabela sem a coluna `ordem` pode ser lida inteira; entrega de holerite só a quem o lê |
| `servidor/src/executor/resumo-documento.ts` (novo) | O que o cartão diz do documento |
| `servidor/src/executor/aprovacao.ts` | O comando do cartão aprovado passa pela mesma porta e pelas mesmas travas de um pedido direto |
| `servidor/test/preparar.ts`, `banco-por-arquivo.ts` (novo), `vitest.config.ts`, `tsconfig.json`, `package.json` | Um banco por rodada, com nome sorteado, e um por arquivo de teste; o pacote novo |
| `servidor/src/timesheet.ts` | Uma linha: liga o token da extensão à captura de downloads |
| `servidor/src/agente.ts` | Liga `armazenamento.configurar` ao repasse de pastas do agente |
| `servidor/contratos/*` | Gerados por `npm run contratos` |
| `package.json`, `package-lock.json`, `.gitignore`, `.github/workflows/backend.yml`, `.github/actions/preparar/action.yml` (nova) | Scripts, dependência entre pacotes, pasta `.heild/`, Tesseract e Python no CI; a imagem do leitor construída e testada, e o `cfn-lint`, no trabalho `leitor-imagem`. A preparação (Node, dependências e, se pedido, o leitor) é uma ação só, usada por todos os trabalhos |
