# BE-E4A · Cofre e captura de notas (fase F4) · branch `be-e4a-cofre-notas`

O cofre de credenciais, a estrutura de conectores e a captura automática de notas estão prontos e testados contra um simulador dos serviços do governo. **Nenhum serviço real foi chamado e nada foi aplicado na nuvem.** Falta o ensaio real, que precisa de certificados de clientes (roteiro abaixo).

Para o cliente, o caminho é enviar o A1, aceitar o termo e responder uma pergunta: outro sistema já busca as notas deste CNPJ? Com "não", a captura liga sozinha. Até o ensaio real confirmar os formatos, só a NF-e chama o órgão; CT-e, NFS-e e Consulta CNPJ paga nascem desligados.

A revisão de segurança independente do PR #65 está respondida na tabela "Revisão de segurança", achado por achado.

## O que foi feito

| Parte | O que faz | Onde |
| --- | --- | --- |
| Cofre | Recebe A1, e-CNPJ, token, chave ou OAuth. Confere senha, titular e validade, cifra com uma chave por escritório (KMS) e guarda. Depois só **usa**, e só no que a capacidade declara: conexão com o órgão, evento da NF-e montado e assinado por ele, HMAC. Nenhum método público devolve o segredo | `pacotes/cofre` |
| Processo do cofre | Dois processos: o que recebe (porta pública) e o que usa (porta interna, com um token por processo chamador). A faxina apaga o cifrado do que foi trocado, revogado ou nunca ganhou termo | `servidor/src/cofre` |
| Estrutura de conectores | Definição declarativa, cursor que retoma, lacunas buscadas por número, ritmo e espera do órgão, retentativa, fila morta, teto de custo com aviso em 80%, cache, idempotência de envio, dúvida depois de queda, webhook assinado | `pacotes/conectores` |
| Fonte pública | Conector `global`: sem conexão nem credencial, resposta e ritmo da plataforma, registro e teto por escritório | `pacotes/conectores` |
| NF-e | Distribuição por NSU com o A1 do cliente; autXML com o e-CNPJ do escritório (traz as saídas); ciência automática; manifestação conclusiva, sempre com cartão | `pacotes/notas/src/conectores/nfe.ts` |
| CT-e e NFS-e Nacional | Distribuição por NSU | `cte.ts`, `adn.ts` |
| Consulta CNPJ | SERPRO, com cache de 30 dias e CPF de sócio mascarado; aceita uma fonte aberta antes da paga | `serpro.ts` |
| Entidade nota | `nota` e `nota_evento`, sem repetir por chave; o resumo vira nota completa quando o XML chega; cancelamento avisa | `src/gravar.ts` |
| Ferramentas | 27 novas na API: `conector.*`, `credencial.*`, `nota.*`, `notas.*`, `captura.saude`, `perfil_captura.obter`, `cadastro.consultar_cnpj`, `consumo.por_cliente`, `rotina.reprocessar` | `servidor/contratos` |

Migração: `20261222110000_e4a_cofre_conectores_notas.sql` (16 tabelas, RLS forçada, só `api_executor` escreve).

## Como rodar

```bash
npm install
npm run preparar -w @heild/servidor
export HEILD_COFRE_TOKEN_WORKER=$(openssl rand -hex 24) HEILD_COFRE_TOKEN_API=$(openssl rand -hex 24)
export HEILD_COFRE_URL=http://127.0.0.1:8789

# Um terminal para cada um. No desenvolvimento, o cofre junta as duas portas: 8788 pública, 8789 interna.
HEILD_COFRE_LOCAL=1 npm run cofre -w @heild/servidor
HEILD_COFRE_TOKEN=$HEILD_COFRE_TOKEN_WORKER npm run worker -w @heild/notas
HEILD_COFRE_TOKEN=$HEILD_COFRE_TOKEN_API npm run dev -w @heild/servidor
```

Fora da máquina de desenvolvimento, o cofre são dois processos: `npm run cofre:deposito` e `npm run cofre:uso` (também em `@heild/servidor`).

O `worker` de `@heild/notas` substitui o de `@heild/integrantes`: carrega tudo o que aquele carrega. **Atenção:** com o cofre ligado e um A1 verdadeiro vinculado, o worker fala com o governo real. Sem `HEILD_COFRE_URL`, nada sai.

| Variável | Para quê |
| --- | --- |
| `HEILD_COFRE_TOKEN_WORKER`, `HEILD_COFRE_TOKEN_API` | No cofre de uso: o token de cada processo que chama, 32 caracteres ou mais e diferentes entre si. O da API não assina nem usa certificado |
| `HEILD_COFRE_TOKEN` | No worker e na API: o token daquele processo |
| `HEILD_COFRE_URL` | No worker e na API: a porta interna do cofre |
| `HEILD_COFRE_PAPEL` | `deposito` ou `uso`. Obrigatória fora do desenvolvimento; os dois comandos acima já a definem |
| `HEILD_COFRE_LOCAL` | `1` libera a chave e a pasta de desenvolvimento. Só vale com o banco na própria máquina, sem `NODE_ENV=production` e sem as variáveis de nuvem |
| `HEILD_AMBIENTE`, `HEILD_COFRE_BUCKET`, `HEILD_COFRE_REGIAO` | Nuvem: KMS e S3 |
| `HEILD_ICP_CADEIA` | Arquivo PEM com as autoridades da ICP-Brasil. Obrigatória no cofre de depósito fora do desenvolvimento; no worker, soma às raízes do Node |
| `HEILD_CONECTORES_CONFIRMADOS` | No worker e na API: conectores já ensaiados, separados por vírgula (`cte_distribuicao,adn_nfse,serpro_cnpj`). Vazia, eles ficam desligados |
| `HEILD_COFRE_PORTA`, `HEILD_COFRE_HOST`, `HEILD_COFRE_PORTA_INTERNA`, `HEILD_COFRE_HOST_INTERNO` | Endereços. A porta interna nunca é publicada |
| `HEILD_COFRE_PASTA` | Só no desenvolvimento |
| `HEILD_LIMITE_DEPOSITO`, `HEILD_LIMITE_WEBHOOK` | Por minuto (10 e 600) |

O app envia o certificado direto ao cofre, sem passar pela API: `POST /cofre/v1/credenciais` com o token da sessão e `{ tipo: 'a1_cliente', cliente_id, pfx_b64, senha }`. A resposta traz a credencial `a_vincular`. O aceite do termo é na API: `credencial.vincular` (equipe) ou `credencial.vincular_minha` (cliente), com `outro_sistema: 'nao' | 'sim' | 'nao_sei'`. Com "não", a captura começa no minuto seguinte. Nos outros casos, ou sem resposta, NF-e e CT-e ficam pausados com a explicação, e `notas.configurar_captura` recebe a decisão: `nao` ou `convive`.

## Como testar

`npm run test:e4a` roda cofre, conectores e notas; `npm test` inclui a ponta a ponta. O simulador é um servidor HTTPS com TLS mútuo e as regras do órgão, e o A1 é gerado dentro do teste.

| Suíte | Testes |
| --- | --- |
| Cofre | 42 |
| Conectores | 65 |
| Notas | 68 |
| API (com 9 novos, 8 deles de ponta a ponta) | 165, mais 2 que só rodam na nuvem |
| Motor (B2), com 1 novo | 39 |
| Integrantes (B3), sem mudança | 78 |

As quatro primeiras passaram em três rodadas seguidas, rodando juntas.

Os casos pedidos estão cobertos: cursor que retoma, 137 e 656, lote vazio, documento repetido, certificado vencido, teto de custo, fila morta e vazamento entre escritórios. O segredo é procurado no banco, nos eventos, nos erros (do KMS, da trilha e do cliente remoto) e em tudo o que as três portas HTTP respondem e escrevem no log, no nível mais falante.

**Consultas com volume** (300 mil notas, 300 clientes, 200 mil itens): lista, completude, saúde, perfil e filas usam índice; a consulta mais lenta levou 6 ms. A trilha de uso (200 mil linhas) e as lacunas (100 mil) também: até 0,7 ms.

## Revisão de segurança

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| 1 | O cofre fazia qualquer coisa para quem tivesse o token | O chamador diz só conector e capacidade; serviço do termo, host, método, caminho e parâmetros saem da cópia do cofre. `assinar_xml` acabou: `assinar_evento_nfe` monta o XML dentro do cofre. Conclusiva só com cartão aprovado, conferido no banco. Um token por processo: o da API não assina nem usa certificado | `cofre/testes/seguranca.test.ts` |
| 2 | Um PFX montado de propósito travava o cofre | O arquivo é examinado antes de abrir (iterações, número de derivações, profundidade) e aberto numa thread com prazo e fila limitada. Receber e usar são processos separados | Mesma suíte; papéis em `e4a-ponta-a-ponta` |
| 3 | A trilha vinha depois do uso | `credencial_uso` grava "iniciado" antes; se não gravar, nada sai. O desfecho guarda host, método e status. O que ficou aberto é fechado como "sem desfecho" | `cofre/testes/seguranca.test.ts` |
| 4 | Depois do 656, o trecho pulado sumia | O cursor não pula mais. Página nossa que caiu no caminho vira lacuna, buscada por `consNSU`, 18 por hora (o órgão aceita 20). Sem página nossa no ar é outro sistema: pausa e pergunta. A lacuna aparece em `captura.saude` e na completude, também a que o órgão já não guarda | `conectores/testes/seguranca.test.ts`, com perda de posse seguida de 656; `notas/testes/captura.test.ts` |
| 5 | A credencial de API servia a outro conector | O destino tem de ser o conector, e a forma de autenticar é fixa na definição | `cofre/testes/seguranca.test.ts` |
| 6 | A chave local subia por dedução | Só com `HEILD_COFRE_LOCAL=1`, nunca em produção | `e4a-ponta-a-ponta` |
| 7 | O depósito não conferia permissão | Autorizado como `credencial.vincular`, com o cliente como alvo. A carteira vale até para quem tem a tela liberada por exceção | `cofre/testes/seguranca.test.ts` |
| 8 | O cartão não era ligado ao que autoriza | Conferidos a ferramenta, o hash dos argumentos, a pessoa e o escritório, na estrutura e de novo no cofre | As duas suítes de segurança |
| 9 | Data em texto fazia a validade passar | Uma guarda só (`emDia`), que recusa quando não consegue comparar. Sobre a conexão própria, ver o desvio 7 | `cofre/testes/seguranca.test.ts` |
| 10 | Consulta paga contava como leitura | `cadastro.consultar_cnpj` é nível executar; só uma pessoa refaz a que ainda vale | `notas/testes/ferramentas.test.ts` |
| 11 | A equipe ampliava o termo do cliente; listas ignoravam a carteira | O aceite do cliente é o teto: a equipe só restringe, também na troca do certificado. Credencial, saúde, fila morta e consumo respeitam a carteira | As duas suítes de segurança |
| 12 | A troca podia destruir o A1 bom | A cadeia da ICP-Brasil é conferida no depósito. O anterior fica guardado até o novo funcionar uma vez, e dá para voltar | `cofre/testes/seguranca.test.ts` |
| 13 | Cofre mal configurado derrubava a API | A API sobe; só o que depende do cofre responde, dizendo o que corrigir | `e4a-ponta-a-ponta` |
| 14 | KMS, webhook e manifestação | A chave recebida do KMS é zerada, a troca anual é ligada e o cofre não tem método de apagar chave. A chave do webhook não aparece no log e a mensagem assinada vale 5 minutos, uma vez | `cofre`, `conectores` e `e4a-ponta-a-ponta` |
| 14 | A manifestação reenviava sozinha depois de queda | Antes de repetir, consulta o protocolo na SEFAZ da UF da nota. Achou o evento: não reenvia. Achou outra manifestação conclusiva: para e espera uma pessoa. Não achou: repete o mesmo evento, que o Ambiente Nacional recusa como duplicado (573) se já entrou. Também se resolve quando o evento volta pela distribuição | `notas/testes/ferramentas.test.ts`, `captura.test.ts` |
| P | CNPJ minúsculo no autXML; resolvedor dos testes saía para a rede | Comparação em maiúsculas; host sem endereço no simulador falha | `notas/testes/captura.test.ts`, `cofre/testes/seguranca.test.ts` |

Os testes novos acharam mais um vazamento, também corrigido: um pedido a endereço inexistente escrevia o endereço inteiro no log, com a chave do webhook ou uma senha posta ali por engano.

### Papéis na nuvem

| Processo | KMS | S3 |
| --- | --- | --- |
| Depósito | `CreateKey`, `CreateAlias`, `DescribeKey`, `EnableKeyRotation`, `TagResource`, `GenerateDataKey` | `PutObject` |
| Uso | `Decrypt` | `GetObject`, `DeleteObject` |
| Administração, por uma pessoa, na saída do escritório | `DescribeKey`, `ScheduleKeyDeletion` | nenhum |

## Contrato dos conectores: o que mudou a pedido das fontes abertas

| Extensão | Como usar |
| --- | --- |
| Escopo global | `escopo: 'global'` em `definirConector`. Só aceita `consulta`, sem credencial, webhook, teste ou configuração. O contexto chega com `conexao_id` e `cliente` nulos |
| Cache comum | Um escritório pergunta e os outros aproveitam, a custo zero. Na tabela comum não fica quem perguntou; cada escritório registra em `conexao_execucao` o que ele pediu. Pedidos iguais ao mesmo tempo, no mesmo processo, viram uma chamada |
| Ritmo da fonte | `ritmo: [{ escopo: 'fonte', ... }]` soma todos os escritórios |
| Teto | `teto_padrao_centavos` vale por escritório, e o teto geral do escritório também conta |
| `NAO_ENCONTRADO` e `DADO_NAO_PUBLICADO` | A fonte respondeu. Não repete, não vai à fila morta e não derruba a saúde. Numa captura, é uma rodada vazia: o cursor fica e a próxima vem em `tentar_de_novo_em` ou na frequência normal |
| Dado vencido | A consulta declara `dado_vencido: { ate_segundos }` e quem chama pede `aceita_vencido: true`. Sem os dois, a queda da fonte é erro. A resposta sai com `obtido_em` e `vencido: { desde, motivo }` |

Cálculo, captura e motor não pedem `aceita_vencido`: dado degradado não entra neles como se fosse atual. Quem mostra uma resposta com `vencido` tem de mostrar a data.

## CNPJ alfanumérico

A regra é a de `@heild/dominio` (#61), também na comparação do certificado com o cliente, no ritmo por raiz e no papel da nota. Testado com `12.ABC.345/01DE-35`: certificado, consulta, chave de acesso com letra, autXML, filial da mesma raiz e Consulta CNPJ.

O pedido e o documento com letra passam nos XSD oficiais vigentes, com duas exceções, que são esquemas ainda não publicados:

| Falta o esquema com letra | Situação |
| --- | --- |
| Distribuição do CT-e (`distDFeInt` 1.00) | O pacote oficial, o único publicado, só aceita algarismo no `CNPJ`. Até sair outro, a SEFAZ deve recusar a consulta de CT-e de um cliente com letra. O CT-e em si já aceita |
| NFS-e em produção | O leiaute 1.02, com letra, está publicado para a produção restrita. A cópia 1.01 só aceita algarismo |

## O que veio de fonte oficial

Lido em 23/12/2026 nos portais da NF-e, do CT-e e da NFS-e: só arquivos e páginas públicas, nenhum serviço. O simulador valida nesses esquemas o que sai e o que volta.

| Esquema | Pacote e versão | Publicação |
| --- | --- | --- |
| NF-e: documento e tipos dos eventos | PL_010i v1.03 (NT 2025.002 v1.60 e NT 2026.011) | 21/12/2026 |
| NF-e: distribuição | PL_NFeDistDFe_104 (NT 2014.002 v1.40) | 03/07/2026 |
| NF-e: envelope dos eventos e consulta de protocolo | PL_Evento e PL_010d, v1.01 (NT 2026.004 v1.01) | 08/06/2026 |
| NF-e: manifestação do destinatário | Evento_ManifestaDest v1.01 | 30/05/2014 |
| CT-e: documento e eventos | PL_CTe_400 (NT 2026.005 v1.00) | 11/11/2026 |
| CT-e: distribuição | PL_CTeDistDFe_100 (NT 2015.002) | sem data no portal |
| NFS-e | 1.02, da produção restrita; a 1.01 já estava aqui | 08/12/2026 |

Duas cópias não são o arquivo como publicado. `leiauteConfRecebto_v1.00.xsd` perdeu a lista de órgãos, que os tipos básicos novos já trazem. `procNFe_v4.00.xsd` é a anterior, porque o pacote novo não o inclui.

Os endereços da distribuição, dos eventos e da consulta de protocolo (12 autorizadores, produção e homologação) são os da "Relação de Serviços Web" de cada portal.

**A leitura das fontes corrigiu três coisas:**

- **CT-e:** o pedido exige a UF de quem consulta (`cUFAutor`), e o nosso não mandava; a SEFAZ recusaria todos. A UF vem do perfil fiscal vigente do cliente. Sem perfil, a captura de CT-e para e diz o que falta.
- **Prazo da manifestação conclusiva:** são 90 dias, e não 180, desde o Ajuste SINIEF 14/2026 (NT 2020.001 v1.60). A ciência continua em 10.
- **Limites:** 20 consultas por hora, espera de uma hora no 137 e bloqueio no 656 estão no texto da NT 2014.002 v1.40, como o conector já fazia.

## Sem fonte oficial, a confirmar no ensaio

Os três conectores abaixo ficam **desligados** até o id entrar em `HEILD_CONECTORES_CONFIRMADOS`. Antes disso, a ferramenta responde `AGUARDANDO_ENSAIO` com o motivo, e nada sai. Depois, o que esperava anda sozinho.

| Conector | O que falta confirmar | De onde veio |
| --- | --- | --- |
| `cte_distribuicao` | A primeira chamada real | Pedido e resposta já conferidos com o XSD e a NT 2015.002. Proposta: deixar desligado até o ensaio, porque o pedido estava errado até aqui; a coordenação decide |
| `adn_nfse` | API de distribuição para contribuintes | O manual da API respondeu 401; formato de bibliotecas públicas. O manual para municípios (v2.1, 23/11/2026) confirma lote de 50, ordem por NSU e espera de uma hora |
| `serpro_cnpj` | Formato da resposta e preços (65,91, 86,83 e 117,17 centavos) | De conhecimento; conferir no contrato |

Também a conferir: se a SEFAZ da UF devolve a manifestação na consulta de protocolo feita com o certificado do destinatário, e em quanto tempo ela chega do Ambiente Nacional. Se não devolver, o envio em dúvida repete o mesmo evento, sem efeito duplo.

## Emissão de NFS-e: o que já existe para a trilha própria

Este pacote só captura. A emissão da NFS-e do escritório (DPS no emissor nacional, assinada com o e-CNPJ) é outra trilha, e a BE-E7B depende dela.

- **Já serve:** capacidade `envio` com chave natural (não emite duas vezes), dúvida depois de queda, cartão conferido pelo cofre, trilha, teto e ritmo; o e-CNPJ do escritório no cofre; os XSD 1.01 e 1.02.
- **Falta:** o conector de emissão e uma operação própria no cofre, `assinar_dps`, que monte a DPS lá dentro como `assinar_evento_nfe` faz. Não há assinatura de XML livre, de propósito. Faltam também o cancelamento, a substituição e a numeração da DPS.

## Desvios do desenho, e por quê

1. **O cofre só usa, nunca entrega a chave.** O STACK 9 deixava entregá-la ao worker quando a biblioteca exigisse. Não precisou, e a superfície ficou menor.
2. **`credencial.usar` é a trilha, e não uma ação.** O uso acontece dentro do cofre; a ferramenta mostra quem usou, para quê e quando.
3. **Receber e valer são dois passos.** O depósito gera `credencial.receber`; `credencial.vincular` é o aceite do termo. Certificado sem termo não é usado.
4. **Só o ADN dispensa habilitar e perguntar**, conforme a decisão da coordenação, e ainda assim espera o ensaio. NF-e e CT-e dependem da resposta sobre outro sistema, porque a punição da SEFAZ é por CNPJ. O pago pede `conector.habilitar` e teto.
5. **Ciência automática só com o termo e dentro de 10 dias.** As conclusivas são irreversíveis: sempre com cartão de uma pessoa.
6. **Emitente não recebe a própria NF-e pela distribuição.** As saídas chegam pelo autXML, que depende de o emissor do cliente informar o CNPJ do escritório. `perfil_captura.obter` mostra a cobertura.
7. **A API tem uma conexão própria para os conectores** (até 4 por instância). A validade não depende mais dela: as guardas aceitam data em texto e recusam o que não entendem. Ela fica porque a captura e as listas ainda leem datas como `Date`; dá para tirar quando a API passar a devolver datas assim.
8. **O segundo escritório com o mesmo CNPJ é tratado como outro sistema.** A captura dele pausa e pergunta, em vez de disputar a fila.

## Arquivos compartilhados que mudaram

- `servidor/src/b2.ts`: procedimento e extensões novas; `ligarProcessos` também devolve `conectores`.
- `servidor/src/app.ts`: uma rota, `POST /v1/webhooks/{conector}/{chave}` (em `webhooks.ts`), e a chave dela fora do log. O 404 responde o mesmo corpo de antes.
- `servidor/src/banco/pg.ts` (`comTls`) e `servidor/src/limites.ts` (dois limites).
- `pacotes/processos/src/eventos.ts`: `visivel` e `despachar`, opcionais. O padrão não muda.
- `pacotes/processos/src/ferramentas.ts` e `index.ts`: o erro de ferramenta repetida diz quais são os dois pacotes. `servidor/src/b2.ts` faz a mesma conferência nas definições da API.
- `package.json`, `package-lock.json`, `servidor/package.json`, `servidor/tsconfig.json`, `servidor/vitest.config.ts`, `.gitignore`, `.github/workflows/backend.yml`.
- `servidor/contratos/*`: gerado. 27 ferramentas novas, nenhuma das 89 anteriores mudou.

## Encaixe com as outras frentes

- **E2 (documentos):** `conectoresDeNotas({ depositar })` entrega o XML original para guardar. Até lá, ele fica em `conexao_item` e `documento_id` fica nulo.
- **Conectores novos:** definir com `definirConector` e somar à lista de `extensaoConectores` no worker, em `b2.ts` e em `servidor/src/cofre/servico.ts` (a lista de hosts do cofre sai dali).
- **Dados abertos (#59):** `extensaoNotas({ fonte_aberta })` responde à consulta de CNPJ antes da fonte paga. `cadastro.consultar_cnpj` fica aqui, por decisão da coordenação, e o `consultarBase` do #59 entra em `fonte_aberta`. Se dois pacotes registrarem o mesmo nome, a API não sobe e o CI falha, dizendo quais são.
- **Eventos para reagir:** `captura.documento.receber` (um por lote) e `nota.cancelar`.

## Ensaio real (o critério de pronto da F4)

Precisa de: um cliente de cada escritório do piloto que aceite, o A1 de cada um, o cofre com KMS e S3, e acesso à produção restrita do ADN.

1. Aplicar a migração em homologação e subir cofre, worker e API com as variáveis acima. Usar o banco de homologação, nunca o cofre de desenvolvimento, para A1 verdadeiro.
2. Perguntar ao cliente se outro sistema (ERP, contador anterior) busca as notas pelo CNPJ dele, e responder isso no vínculo. A SEFAZ conta por CNPJ: dois sistemas juntos levam ao bloqueio de uma hora (656). Começar por quem responde "não".
3. Pôr em `HEILD_CONECTORES_CONFIRMADOS`, só em homologação, o conector que vai ser ensaiado. NFS-e primeiro na produção restrita: antes de vincular o certificado, chamar `conector.habilitar` com `{ conector: 'adn_nfse', ambiente: 'teste', aceita_termo: true }`. Para passar à produção depois, apagar a conexão no banco de homologação e vincular de novo (ainda não há ferramenta que troque o ambiente).
4. Enviar o A1 e aceitar o termo só com `captura`. Com o arquivo das autoridades da ICP-Brasil em `HEILD_ICP_CADEIA`, conferir que o A1 verdadeiro é aceito. Sem `manifestacao_ciencia`, nada é escrito na SEFAZ.
5. Esperar a fila esvaziar: `captura.saude` em `ok`. A SEFAZ guarda 90 dias; escolher um mês fechado dentro deles.
6. A pessoa baixa do portal os XML do mês, ou a lista de chaves em CSV, numa pasta.
7. Comparar:

   ```bash
   DATABASE_URL=... npm run ensaio -w @heild/notas -- --escritorio ID --cliente ID --competencia 2026-11 --portal PASTA
   ```

   O script só lê. Mostra o que falta aqui, o que sobra, valor ou situação diferente e notas só em resumo. Sai com 0 quando tudo confere.
8. Com a leitura conferida, autorizar a ciência num cliente e ver o resumo virar nota completa.
9. Comparar a resposta de cada serviço com o que o conector espera. Bateu: o id entra em `HEILD_CONECTORES_CONFIRMADOS` de produção. Não bateu: corrigir antes.
10. Revogar o certificado ao fim, se o cliente não for seguir.

## O que falta

- O ensaio real, e com ele a confirmação do CT-e, do ADN e do SERPRO.
- Retificar a manifestação. A NT 2020.001 aceita duas de cada tipo e vale a última; aqui, depois da primeira conclusiva, a ferramenta recusa a segunda.
- A lacuna que passar dos 90 dias que a SEFAZ guarda é encerrada como perdida. `captura.saude` diz a data e a completude acusa os meses atingidos; falta uma importação de XML para completá-los.
- Trocar os XSD da distribuição do CT-e e da NFS-e de produção quando saírem com letra no CNPJ.
- Baixar as autoridades da ICP-Brasil do repositório oficial para `HEILD_ICP_CADEIA`, e definir quem atualiza o arquivo. A revogação (LCR/OCSP) não é conferida no depósito; o órgão a confere no uso.
- Declarar as 16 tabelas em `regras-leitura.ts` quando o `be-sync` entrar no `backend`.
- Do catálogo de Notas, não entraram: emissão de NFS-e, registro de NFS-e municipal, pacote de guarda, conferência de entrada e envio ao sistema contábil.
- Infra (CDK) do cofre: os papéis da tabela acima, bucket e grupo de segurança. A porta interna precisa de TLS se sair da rede privada.
