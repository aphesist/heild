# BE-E4A · Cofre e captura de notas (fase F4) · branch `be-e4a-cofre-notas`

O cofre de credenciais, a estrutura de conectores e a captura automática de notas estão prontos e testados contra um simulador dos serviços do governo. **Nenhum serviço real foi chamado e nada foi aplicado na nuvem.** Falta o ensaio real, que precisa de certificados de clientes (roteiro abaixo).

Para o cliente, o caminho é enviar o A1, aceitar o termo e responder uma pergunta: outro sistema já busca as notas deste CNPJ? Com "não", a captura liga sozinha. Até o ensaio real confirmar os formatos, só a NF-e chama o órgão; CT-e, NFS-e e Consulta CNPJ paga nascem desligados.

As oito revisões independentes do PR #65 e as duas do #85 estão respondidas achado por achado, de "Revisão de segurança" a "Releitura do #85". O que a junção com o #58 e com a leva 2 da BE-SYNC (#84) mudou à mão está em "Junção com o backend". O que continua possível para quem tomar um processo está em "O que cada processo pode, e o que resta".

## O que foi feito

| Parte | O que faz | Onde |
| --- | --- | --- |
| Cofre | Recebe A1, e-CNPJ, token, chave ou OAuth, este com o certificado que o fornecedor emite, quando houver. Confere senha, titular e validade, cifra com uma chave por escritório (KMS) e guarda. Depois só **usa**, e só no que a capacidade declara: conexão com o órgão, evento da NF-e montado e assinado por ele, HMAC. Nenhum método público devolve o segredo | `pacotes/cofre` |
| Processo do cofre | Dois processos: o que recebe (porta pública) e o que usa (porta interna, com um token por processo chamador). A faxina apaga o cifrado do que nunca ganhou termo e, depois de sete dias, o do que foi trocado, venceu ou foi revogado | `servidor/src/cofre` |
| Estrutura de conectores | Definição declarativa, cursor que retoma, lacunas buscadas por número, ritmo e espera do órgão, retentativa, fila morta, teto de custo com aviso em 80%, cache, idempotência de envio, dúvida depois de queda, webhook assinado | `pacotes/conectores` |
| Fonte pública | Conector `global`: sem conexão nem credencial, resposta e ritmo da plataforma, registro e teto por escritório | `pacotes/conectores` |
| NF-e | Distribuição por NSU com o A1 do cliente; autXML com o e-CNPJ do escritório (traz as saídas); ciência automática; manifestação conclusiva, sempre com cartão | `pacotes/notas/src/conectores/nfe.ts` |
| CT-e e NFS-e Nacional | Distribuição por NSU | `cte.ts`, `adn.ts` |
| Consulta CNPJ | SERPRO, com cache de 30 dias e CPF de sócio mascarado; aceita uma fonte aberta antes da paga | `serpro.ts` |
| Entidade nota | `nota` e `nota_evento`, sem repetir por chave; o resumo vira nota completa quando o XML chega; cancelamento avisa | `src/gravar.ts` |
| Prazo da manifestação | Data-limite e dias restantes em cada NF-e, lista por quem vence primeiro, pendência a 30 dias e urgência a 10 | `src/prazo.ts` |
| Ferramentas | 31 novas na API: `conector.*`, `credencial.*`, `nota.*`, `notas.*`, `captura.saude`, `perfil_captura.obter`, `cadastro.consultar_cnpj`, `consumo.por_cliente`, `rotina.reprocessar` | `servidor/contratos` |

Migração: `20261223120000_e4a_cofre_conectores_notas.sql` (16 tabelas, RLS forçada, um papel de escrita para cada processo: API, worker, cofre de uso e cofre de depósito). **Ela foi reescrita neste PR:** quem aplicou uma versão anterior num banco de teste precisa recriar o banco (`npm run preparar -w @heild/servidor`), porque a migração já marcada como aplicada não roda de novo. Depois do #65 veio `20261223205000_e4a_envio_em_duvida.sql`: duas colunas em `conexao_execucao` e a guarda da API sobre a fila.

## Como rodar

```bash
npm install
npm run preparar -w @heild/servidor   # também cria os logins app_api, app_worker, app_cofre e app_deposito
npm run publicar -w @heild/notas        # filas, versões dos procedimentos e catálogo; de novo a cada versão do código
export HEILD_COFRE_TOKEN_WORKER=$(openssl rand -hex 24) HEILD_COFRE_TOKEN_API=$(openssl rand -hex 24)
export HEILD_COFRE_URL=http://127.0.0.1:8789

# Um terminal para cada um. No desenvolvimento, o cofre junta as duas portas: 8788 pública, 8789 interna.
HEILD_COFRE_LOCAL=1 npm run cofre -w @heild/servidor
HEILD_WORKER_LOCAL=1 HEILD_COFRE_TOKEN=$HEILD_COFRE_TOKEN_WORKER npm run worker -w @heild/notas
HEILD_COFRE_TOKEN=$HEILD_COFRE_TOKEN_API npm run dev -w @heild/servidor
```

Fora da máquina de desenvolvimento, o cofre são dois processos: `npm run cofre:deposito` e `npm run cofre:uso` (também em `@heild/servidor`).

O `worker` de `@heild/notas` substitui o de `@heild/integrantes`: carrega tudo o que aquele carrega. **Atenção:** com o cofre ligado e um A1 verdadeiro vinculado, o worker fala com o governo real. Sem `HEILD_COFRE_URL`, nada sai.

O worker entra no banco com o login `app_worker`, que não é dono de nada. Por isso, criar filas e publicar versões é um passo à parte (`publicar`), com o dono do banco. Se o publicado não for o código que ele tem, o worker não sobe e diz o que falta. O direito sobre a fila também é dado ali: se o login do worker for criado depois, é preciso publicar de novo, e o erro diz isso.

| Variável | Para quê |
| --- | --- |
| `HEILD_COFRE_TOKEN_WORKER`, `HEILD_COFRE_TOKEN_API` | No cofre de uso: o token de cada processo que chama, 32 caracteres ou mais e diferentes entre si. O da API não assina nem usa certificado |
| `HEILD_COFRE_TOKEN` | No worker e na API: o token daquele processo |
| `HEILD_COFRE_URL` | No worker e na API: a porta interna do cofre |
| `HEILD_COFRE_PAPEL` | `deposito` ou `uso`. Obrigatória fora do desenvolvimento; os dois comandos acima já a definem |
| `HEILD_COFRE_LOCAL` | `1` libera a chave e a pasta de desenvolvimento. Só vale com o banco na própria máquina, sem `NODE_ENV=production` e sem as variáveis de nuvem |
| `HEILD_AMBIENTE`, `HEILD_COFRE_BUCKET`, `HEILD_COFRE_REGIAO` | Nuvem: KMS e S3 |
| `HEILD_ICP_CADEIA` | Arquivo PEM com as autoridades da ICP-Brasil. Obrigatória no cofre de depósito fora do desenvolvimento; no worker, soma às raízes do Node |
| `HEILD_CONECTORES_CONFIRMADOS` | No worker, na API e no cofre: conectores já ensaiados, separados por vírgula (`cte_distribuicao,adn_nfse,serpro_cnpj`). Vazia, eles ficam desligados |
| `HEILD_COFRE_PORTA`, `HEILD_COFRE_HOST`, `HEILD_COFRE_PORTA_INTERNA`, `HEILD_COFRE_HOST_INTERNO` | Endereços. A porta interna nunca é publicada |
| `HEILD_COFRE_PASTA` | Só no desenvolvimento |
| `HEILD_PG_URL_WORKER`, `HEILD_PG_URL_COFRE`, `HEILD_PG_URL_DEPOSITO` | A conexão de cada processo, com o login dele. A da API continua `HEILD_PG_URL_API`. Fora da máquina, todas usam TLS, também a da publicação |
| `HEILD_PG_SENHA_WORKER`, `HEILD_PG_SENHA_COFRE`, `HEILD_PG_SENHA_DEPOSITO` | Só ao aplicar as migrações num projeto novo: criam os logins do worker e das duas metades do cofre |
| `HEILD_DEMONSTRACAO` | `0` fora da demonstração. O depósito com o KMS de verdade não sobe com ela ligada |
| `HEILD_CARTAO_CHAVE_PRIVADA` | Só na API: assina a decisão de cada cartão. Obrigatória nos mesmos casos do `HEILD_SEGREDO_CARTAO` (fora da demonstração, e na demonstração fora da máquina local): sem ela a API não sobe |
| `HEILD_CARTAO_CHAVE_PUBLICA` | No worker (processos, integrantes e notas) e no cofre de uso: confere a assinatura. Durante a troca do par, a nova e a anterior, separadas por vírgula. Fora do desenvolvimento declarado, sem ela eles não sobem, e também não sobem com a privada no ambiente |
| `HEILD_WORKER_LOCAL` | `1` declara a máquina de desenvolvimento do worker: ele sobe sem a chave pública e não confere o selo. Só vale com o banco na própria máquina, sem `NODE_ENV` de produção e sem `HEILD_AMBIENTE` |
| `HEILD_LIMITE_DEPOSITO`, `HEILD_LIMITE_WEBHOOK` | Por minuto (10 e 600) |

O par do selo se sorteia uma vez por ambiente. A primeira linha é o segredo da API; a segunda vai ao worker e ao cofre:

```bash
PRIVADA=$(openssl genpkey -algorithm ed25519 -outform DER | base64 -w0)                                  # HEILD_CARTAO_CHAVE_PRIVADA
PUBLICA=$(echo "$PRIVADA" | base64 -d | openssl pkey -inform DER -pubout -outform DER | base64 -w0)      # HEILD_CARTAO_CHAVE_PUBLICA
```

**Trocar o par**, sem perder os cartões aprovados que ainda não saíram:

1. No worker e no cofre, `HEILD_CARTAO_CHAVE_PUBLICA=nova,anterior`, e reiniciar os dois.
2. Na API, a privada nova. O que for decidido daqui em diante leva o selo novo; o decidido antes segue valendo pela anterior.
3. Tirar a anterior quando nada assinado por ela ainda puder sair. As duas consultas têm de voltar vazias. Elas pedem um papel que leia todos os escritórios; `:troca` é a hora do passo 2, e `:troca_anterior`, a hora em que a API passou a assinar com a chave que agora sai (na primeira troca, `-infinity`):

```sql
-- Execuções com decisão assinada pela chave que sai: em andamento, ou paradas segurando um envio.
select e.id, e.escritorio_id, e.estado from execucao e
join cartao_aprovacao c on c.escritorio_id = e.escritorio_id and c.execucao_id = e.id
where c.status in ('aprovado', 'editado_e_aprovado') and c.decidido_em >= :troca_anterior and c.decidido_em < :troca
  and (e.estado not in ('concluida', 'cancelada', 'falhou', 'parcial') or e.estado in ('falhou', 'parcial') and exists (
    select 1 from efeito_externo f where f.escritorio_id = e.escritorio_id and f.execucao_id = e.id and f.estado = 'reservado'));
-- Mensagens do CRM aprovadas por cartão que ainda podem sair, também as agendadas e as em dúvida, que podem voltar à fila.
select e.mensagem_id, e.escritorio_id, e.conversa_id, e.estado, e.sair_em from entrega_mensagem e
join mensagem m on m.id = e.mensagem_id and m.criado_em = e.criado_em
join cartao_aprovacao c on c.escritorio_id = e.escritorio_id and c.id = m.extras #>> '{aprovada_por,cartao_id}'
where e.estado in ('na_fila', 'enviando', 'em_duvida') and c.decidido_em >= :troca_anterior and c.decidido_em < :troca;
```

   A que aparece parada segura um envio: `execucao.retomar` a conclui, ou ela é largada com `desistir_da_parada`. Ficam de fora, porque não prendem a troca:
   - a parada que não segura envio (recusada pelo órgão ou por falta de selo, por exemplo). Quem quiser aproveitar a decisão dela retoma antes deste passo; depois, pede de novo e aprova outro cartão;
   - a que foi assinada por uma chave que já saiu, inclusive a vazada. Ela não pode mais sair, e por isso a consulta começa em `:troca_anterior`.

**Se a ordem falhar** (a privada nova na API antes da pública nova no worker e no cofre, ou a anterior tirada cedo demais), o que for decidido ou estiver esperando nesse intervalo é recusado antes de sair, e **nada volta sozinho**, nem depois de a chave chegar: a mesma recusa é também o sinal de cartão adulterado.

1. Pôr a pública que falta no worker e no cofre, e reiniciar os dois.
2. Achar o que parou. No motor: `select id, cliente_id, erro from execucao where estado = 'falhou' and erro ->> 'codigo' in ('CARTAO_SEM_SELO', 'DA_CIENCIA')`. O primeiro código é do worker sem a chave; o segundo, do cofre ou dos conectores, e vale também para cartão que não serve por outro motivo. `JA_NO_ORGAO` não entra na busca, e não é defeito da troca: o envio tinha chegado, a Heild o achou depois, e retomar só termina o pedido. No CRM: `select mensagem_id, conversa_id from entrega_mensagem where estado = 'falhou' and erro_codigo = 'CARTAO_SEM_SELO'`. A mensagem não se retoma: alguém a escreve de novo. A que ainda está na fila sai sozinha com a chave de volta, porque só é conferida na hora de sair.
3. Em cada execução, `execucao.retomar`, por uma pessoa. A decisão já tomada passa por todas as conferências de novo e sai, sem outro cartão. Se ainda assim parar com `CARTAO_SEM_SELO`, a decisão não foi assinada por nenhuma das chaves da lista: não insistir, e investigar como adulteração.

O que pode ter saído não fica preso: a SEFAZ é perguntada sem o cartão, e a dúvida acaba quando ela mostra o evento ou quando alguém diz que ele não entrou.

**Se a privada anterior vazou**, a pública dela sai do worker e do cofre na hora, sem esperar as consultas acima, e não volta. O que ela assinou e ainda não saiu precisa de cartão novo, e `execucao.retomar` não dá um, nem envia nada com o antigo. Só pergunta ao órgão pela chave do envio: se ele tinha chegado, a execução o registra e conclui; se não, a recusa se repete. As mesmas consultas dizem o que é.

**O que já está no órgão precisa ser conferido.** Quem tinha a chave podia assinar uma aprovação que ninguém deu. O ato que se registra depois de a chave sair não aparece como um aprovado comum: o evento e a conclusão dizem que o selo da aprovação não confere com nenhuma chave em uso, e cada Administrador recebe um aviso de prioridade alta por ato. É assim por qualquer caminho: retomada, pedido novo, pergunta de todo dia ou captura. Se o órgão não diz de qual envio é o registro, o aviso sai para cada aprovação que pode ser a dele e não confere, e diz isso. O mesmo motivo fica no campo `aprovacao_a_conferir` do cartão, da nota e da entrega. Os que se registraram antes de a chave sair não têm aviso nem marca (`avisado` falso): confira os decididos desde que ela pode ter vazado. `:troca` e `:troca_anterior` são as mesmas de cima:

```sql
-- Atos que estão no órgão com a aprovação assinada pela chave que saiu, e os que a Heild avisou que precisam ser conferidos.
select c.escritorio_id, c.id as cartao_id, c.ferramenta, c.execucao_id, c.decidido_por, c.decidido_em, a.avisado from cartao_aprovacao c
cross join lateral (select exists (select 1 from notificacao n where n.escritorio_id = c.escritorio_id and n.id = 'aprovacao-a-conferir:' || c.id) as avisado) a
where (a.avisado or c.decidido_em >= :troca_anterior and c.decidido_em < :troca)
  and (exists (select 1 from efeito_externo f where f.escritorio_id = c.escritorio_id and f.estado = 'confirmado'
      and case when f.resultado ->> 'sem_autor' = 'true' then f.resultado ->> 'de_fora' = 'false' and f.resultado -> 'candidatos' @> jsonb_build_array(jsonb_build_object('cartao_id', c.id)) else f.cartao_id = c.id end)
    or exists (select 1 from conexao_execucao x where x.escritorio_id = c.escritorio_id and x.tipo = 'envio' and x.situacao = 'ok'
      and case when x.resposta ? 'envio' then x.resposta -> 'envio' ->> 'cartao_id' = c.id when jsonb_array_length(x.saidas) = 0 then x.cartao_id = c.id else x.saidas @> jsonb_build_array(jsonb_build_object('cartao_id', c.id)) end))
order by a.avisado desc, c.decidido_em;
```

   Em cada um, confirmar com `decidido_por` que a aprovação foi dessa pessoa. Se não foi, ver com o órgão como desfazer ou retificar.

**Manifestação (tem prazo legal: começar por ela, pela data-limite mais próxima).**

1. Pedir `notas.manifestar` de novo, com os mesmos dados. O que ele responde diz em que caso a nota está:
   - **Veio cartão novo:** a anterior não segurava envio. Aprovar, e pronto.
   - **`RETOMAR_ANTERIOR`:** a anterior ficou presa sem ter saído. Pedir com `desistir_da_parada: true` e aprovar o cartão novo.
   - **`MANIFESTACAO_EM_DUVIDA`:** a anterior pode ter saído. Este pedido já fez a Heild perguntar à SEFAZ, sem usar o cartão: seguir no passo 2.
2. Esperar a resposta, que aparece na nota em instantes. Se ela ficou manifestada, o envio tinha chegado: falta só conferir a aprovação, como acima.
3. Se não ficou, conferir a nota no portal da NF-e. Se a manifestação está lá, informar o protocolo: `rotina.reprocessar` com o `id` que `conector.ver` lista em `parados` e `saiu: { protocolo }`.
4. Se não está no portal: `rotina.reprocessar` com o mesmo `id`, `confirmo_que_nao_saiu: true` e o motivo. A SEFAZ é perguntada mais uma vez e, sem o evento lá, a dúvida acaba. Ela não aceita a mesma pergunta em seguida: a Heild espera cerca de dez minutos entre uma e outra. Se `conector.ver` mostrar uma recusa do órgão, ela vai junto em `recusa_vista`.
5. Pedir `notas.manifestar` com `desistir_da_parada: true` e aprovar o cartão novo. A parada antiga fica cancelada.

**Outra ferramenta com cartão:** pedir de novo por ela, e aprovar o cartão novo.

**Mensagem do CRM:** escrever de novo na conversa ou pedir outra ao integrante. A que está na fila é recusada quando chegar a vez dela.

O app envia o certificado direto ao cofre, sem passar pela API: `POST /cofre/v1/credenciais` com o token da sessão e `{ tipo: 'a1_cliente', cliente_id, pfx_b64, senha }`. A resposta traz a credencial `a_vincular`. O aceite do termo é na API: `credencial.vincular` (equipe) ou `credencial.vincular_minha` (cliente), com `outro_sistema: 'nao' | 'sim' | 'nao_sei'`. Com "não", a captura começa no minuto seguinte. Nos outros casos, ou sem resposta, NF-e e CT-e ficam pausados com a explicação, e `notas.configurar_captura` recebe a decisão: `nao` ou `convive`.

## Como testar

`npm run test:e4a` roda cofre, conectores e notas; `npm test` inclui a ponta a ponta. O simulador é um servidor HTTPS com TLS mútuo e as regras do órgão, e o A1 é gerado dentro do teste.

| Suíte | Testes |
| --- | --- |
| Cofre | 112 |
| Conectores | 90 |
| Notas | 158 |
| API, com a ponta a ponta da E4A (13) | 659, mais 2 que só rodam na nuvem |
| Motor (B2), com os do selo, da desistência e do órgão fora do ar | 60 |
| Integrantes (B3), sem mudança | 214 |

As cinco primeiras passaram em três rodadas seguidas, com as quatro primeiras rodando ao mesmo tempo; Integrantes rodou uma vez, depois da junção com o #67. Também passam as fontes abertas (80), o agente do servidor (22) e o MCP (170; um teste dele sobe a API fora da demonstração e ganhou a chave do selo).

A suíte da tela, depois da junção com o #83: 19 de 19 roteiros inteiros no modo `api`. O modo `local` passou inteiro (17 de 17) na junção com `d7025fc` e não foi rodado de novo: nada em `app/src` mudou aqui.

A ponta a ponta sobe API, worker e cofre com o login de cada um. `notas/testes/queda.test.ts` mata de verdade (SIGKILL) o processo do worker depois que a SEFAZ registrou uma conclusiva e antes da resposta: outro worker retoma e consulta o protocolo antes de qualquer coisa. São três casos: a UF já tem o evento (não envia de novo), a UF está atrasada (repete o mesmo evento, que volta como duplicado) e a consulta está fora do ar (espera, sem dar o ato como feito nem perdido).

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

### Segunda revisão

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| A1 | O cartão aprovado podia ser reescrito antes de sair | O motor refaz, na hora de executar, o hash dos argumentos gravados, o esquema e os validadores do cartão, e confere se quem decidiu podia. O cofre faz as próprias conferências (B2). A trava na gravação vem da BE-SYNC e do #58. Selo da decisão: abaixo | `processos/testes/ecd.test.ts` (cinco fraudes), `cofre/testes/seguranca.test.ts` |
| A2 | API, worker e cofre eram o mesmo papel no banco | Três papéis e três logins. A API não cria envio, não anota uso, não cria credencial nem muda nota. O worker não é dono do esquema. O cofre não herda de ninguém | `cofre/testes/seguranca.test.ts`, `e4a-ponta-a-ponta` |
| M1 | Mês perdido aparecia como completo | Conta da primeira consulta, e não da criação do cursor. Cada intervalo maior que os 90 dias do órgão fica guardado e acusa os meses atingidos, também com a captura ainda parada. Avisa antes, a 30 e a 10 dias de perder | `notas/testes/captura.test.ts` |
| M2 | O 656 sem avanço repetia para sempre | No segundo seguido, sem consulta boa no meio, para e pergunta. Quem já disse que divide a fila é só avisado | `conectores` e `notas` |
| M3 | A lacuna consultava durante o bloqueio | Lê o fim do bloqueio e espera, também a que nasce nele e a chamada direta | `conectores/testes/seguranca.test.ts` |
| M4 | O A1 bom podia ser apagado | Só confirma a credencial depois que o conector aceitou a resposta. HTTP 200 com o certificado recusado não conta. Revogar o novo que nunca funcionou não libera o anterior | `notas/testes/captura.test.ts`, `cofre/testes/seguranca.test.ts` |
| M5 | O teto do cliente sumia ao revogar ou vencer | Vale o último aceite do cliente em qualquer situação. Se foi ele que revogou, só ele aceita de novo | `cofre/testes/seguranca.test.ts` |
| M6 | Manifestação em dúvida | Só é dúvida se o pedido começou a sair. O protocolo do portal pode ser informado (o que ele vale mudou na quarta revisão, M4). Enquanto houver dúvida, não se pede outra conclusiva da mesma nota | `notas/testes/ferramentas.test.ts` |
| B1 | `cliente_id` dentro da entrada trocava o cliente | Recusado na entrada; vale o do pedido | `cofre/testes/seguranca.test.ts` |
| B2 | O cofre não conferia uso único, validade, execução nem quem decidiu | Confere os quatro | Mesma suíte |
| B3 | `usar` tinha chamador padrão | O chamador é obrigatório | Tipos; `e4a-ponta-a-ponta` |
| B4 | Papéis da nuvem incoerentes | Tabela corrigida abaixo. O envio que cai no meio deixa uma referência, que a faxina do cofre de uso apaga | `cofre/testes/seguranca.test.ts` |
| B5 | A vencida nunca era apagada | A faxina apaga o cifrado dela | Mesma suíte |
| B6 | "Sim" na renovação era ignorado | Uma resposta nova em certificado novo para a captura e pergunta de novo | `conectores/testes/seguranca.test.ts` |
| B7 | O cofre não prendia ambiente nem ensaio | O endereço tem de ser do ambiente da conexão, e conector sem ensaio não usa credencial nem que o worker peça | `cofre/testes/seguranca.test.ts` |
| — | Exclusão, linhas falsas na trilha e cache do CNPJ | Ninguém apaga linha das tabelas novas; só o cofre escreve na trilha, e o que fechou não muda; o cadastro consultado serve a todos os clientes do escritório | `cofre`, `notas/testes/ferramentas.test.ts` |

### Terceira revisão

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| N1 | A API ainda punha um envio na rua, disfarçado de consulta na fila | O banco só deixa a API gravar consulta feita na hora; nada dela entra na fila. O worker confere tipo, entrada e chave do pedido antes de abrir o certificado | `cofre/testes/seguranca.test.ts`, `conectores/testes/chamada.test.ts` |
| N2 | "Confirmada" virava "desconhecida" num cartão pendente | O validador compara o evento e a justificativa com o que a execução preparou. Para declarar outra coisa, recusa-se o cartão e pede-se de novo. Aprovar passou a rodar os validadores, que antes só rodavam na edição e na saída | `notas/testes/ferramentas.test.ts` |
| N3 | A dúvida se perdia, e dois cartões opostos saíam | O que pode ter saído fica em dúvida em qualquer situação, até o órgão ou uma pessoa responder. O envio contrário é recusado na estrutura. Um pedido aberto por nota. A nota é conferida no banco ao decidir e ao sair | `notas/testes/ferramentas.test.ts`, `conectores/testes/chamada.test.ts` |
| N4 | O depósito tinha o login de quem abre | Login e papel próprios (`app_deposito`), que só incluem credencial nova. No S3, gravar nunca substitui um arquivo que existe | `cofre/testes/seguranca.test.ts`, `e4a-ponta-a-ponta` |
| N5 | `restaurar_demonstracao()` apaga um escritório inteiro | Vai na BE-SYNC. **Até lá, contradiz "ninguém apaga linha das tabelas novas":** a API e o worker podem chamá-la | — |
| N6 | Revogar destruía o certificado | Revogar bloqueia na hora; o arquivo só é apagado sete dias depois. O banco marca a data, e nem a API nem o worker a adiantam. `credencial.desfazer_revogacao` traz de volta, com registro. Três em um dia avisam os Administradores | `cofre/testes/seguranca.test.ts` |
| N7 | `service_role` alcançava as tabelas | Sem direito nas 16. O cofre não sobe se algum papel da Data API tiver direito nelas; a API não sobe se a Data API estiver ligada | `e4a-ponta-a-ponta` |
| N8 | O prazo acabava na hora da autorização | Acaba no fim do 90º dia, em Brasília, e todas as datas mostradas são desse fuso | `notas/testes/ferramentas.test.ts` |
| N9 | A nota não reconhecida sumia ao vencer ou em dúvida | Fica à vista até o desconhecimento ser registrado. Vencida, aparece como "prazo perdido: procure a SEFAZ", com aviso semanal | Mesma suíte |
| N10 | O mês saía completo sem a captura das saídas | A completude inclui a captura do escritório (autXML) e acusa quando ela não está ligada | Mesma suíte |
| B-a | "Não saiu" dito pela pessoa pulava a pergunta | A SEFAZ é perguntada antes de repetir. Só a mesma recusa que a pessoa já viu cede à decisão dela | `conectores` e `notas` |
| B-b | Worker e publicação sem TLS fora da máquina | A mesma regra da API | Tipos |
| B-c | Migração editada | Aviso em "O que foi feito" | — |
| B-d | Login do worker criado depois da publicação | O erro diz para publicar de novo | Conferido à mão |
| B-e | Depósito real com a demonstração ligada | Não sobe | `e4a-ponta-a-ponta` |
| B-f | O 656 da captura não parava a lacuna em andamento | A lacuna relê o bloqueio antes de cada consulta | `conectores/testes/seguranca.test.ts` |
| B-g | A recusa gravava na trilha nomes inventados por quem chama | O que não existe no cadastro entra como `desconhecido` | `cofre/testes/seguranca.test.ts` |

O teste do A1 achou um defeito antigo no motor, também corrigido: editar o cartão da competência de um documento falhava sempre, porque o validador não encontrava a competência.

### Quarta revisão

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| A1 | O depósito podia incluir uma credencial apontando para o arquivo de outra, com data antiga, e a faxina apagava o certificado bom | O banco só aceita a referência da própria linha, e ela não se repete. A data de criação é a do banco. O depósito não preenche revogação, uso, aviso, termo nem troca. A faxina calcula o arquivo pelo escritório e pelo id, sem ler a referência | `cofre/testes/seguranca.test.ts` |
| A2 | O cliente revogava, e a equipe desfazia | A revogação do cliente vale também sobre o que a equipe já tinha revogado, inclusive o certificado anterior. Desfazer usa a mesma conferência de vincular. O cliente é avisado no app quando a equipe traz o certificado de volta e quando tenta e é recusada; a tentativa fica na trilha | Mesma suíte |
| M1 | Mês completo com nota de saída faltando | Sem a receita declarada, nenhum mês sai como completo: a última nota pode faltar sem deixar buraco. Com a captura do escritório ligada e nenhuma NF-e chegando por ela, há alerta: o cliente não emitiu, ou o emissor não informa o CNPJ do escritório | `notas/testes/ferramentas.test.ts` |
| M2 | O primeiro envio passava por cima do que outro programa registrou | A SEFAZ é perguntada antes de **toda** conclusiva. Há outra: recusado, nada sai. Já é a mesma: conclui com o protocolo de lá. Se a mesma foi superada por outra depois, não conta como feita. `definirConector` recusa envio com contrário e sem consulta | Mesma suíte |
| M3 | A decisão de repetir valia para uma recusa que a pessoa não viu | A recusa diz quais manifestações estão registradas e em que data, e o código leva todas. Para repetir por cima dela, a pessoa manda o código em `recusa_vista`; se não bate, `RECUSA_NAO_VISTA` com o texto atual. O evento guarda o que ela viu e o que afirmou. A API não muda mais o código nem o texto da recusa | Mesma suíte |
| M4 | O protocolo digitado concluía sem conferência | A palavra da pessoa não conclui: a SEFAZ é perguntada, e só ela conclui, com o protocolo dela. Enquanto não mostra, a nota aparece com o protocolo informado e por quem, e não sai de novo, nem com "tentar de novo". O protocolo de autorização da nota é recusado | Mesma suíte |
| M5 | O cliente não tinha como autorizar a conclusiva pelo app | `credencial.vincular_minha` aceita o serviço com um aceite só dele, por versão do texto (`credencial.listar_minhas` devolve os dois). A mensagem de falta de termo diz quem pode resolver, e o prazo. **O texto do aceite é proposta e espera o dono** | `conectores/testes/extensao.test.ts`, `notas/testes/ferramentas.test.ts` |
| M6 | Conector sem fonte e conexão em produção por omissão | `a_confirmar` é obrigatório: `null` diz que o formato foi conferido em fonte oficial. `conector.habilitar` sem `ambiente` liga no de teste; quem não tem um exige `producao` escrito. Dá para trocar de ambiente, voltando a captura ao início, enquanto a conexão não trouxe nem enviou nada: a numeração do órgão recomeça no outro ambiente, e um documento passaria por repetido | `conectores/testes/seguranca.test.ts` |
| M7 | A API incluía qualquer coisa na caixa de entrada | O catálogo no banco diz qual capacidade tem webhook, e a API só inclui nela. Nenhum conector de notas tem. Do que parou, ela só devolve à fila | Mesma suíte |
| B1 | A mensagem de envio em andamento não dizia como destravar | Diz que só `execucao.retomar` na outra execução destrava, e manda conferir o prazo | — |
| B2 | Qualquer 503 passava por Data API desligada | Só o 503 com `PGRST002`, em duas perguntas seguidas. Os outros viram aviso, e a API sobe | `e4a-ponta-a-ponta` |
| B3 | Uma ou duas revogações por dia não avisavam ninguém | A ronda avisa os Administradores de cada credencial na carência, pelo que está no banco, com a data em que o arquivo é apagado | `conectores/testes/seguranca.test.ts` |
| B4 | Evento velho que chegava depois mudava a manifestação | Entre duas conclusivas, vale a registrada por último no órgão | `notas/testes/ferramentas.test.ts` |
| B5 | Integrante mudava a captura; reprocessar só pedia a tela | `notas.configurar_captura` só com uma pessoa. `rotina.reprocessar` pede também o setor do conector | `notas` e `conectores` |
| — | Marcar "não reconhece" depois do prazo | Continua permitido, e agora está testado: a nota fica à vista como prazo perdido | `notas/testes/ferramentas.test.ts` |

**O que a pergunta do M2 não pega.** A SEFAZ da UF recebe o evento do Ambiente Nacional com atraso. Uma manifestação feita por outro programa instantes antes pode não aparecer ainda, e a nossa sai. Depois, a distribuição traz as duas e a nota mostra a que foi registrada por último.

### Quinta revisão

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| G1 | Desfazer a revogação trazia de volta uma credencial com mais serviços do que o cliente aceitou por último | A conferência com o último aceite do cliente é uma só, e vale para vincular e para desfazer. Fora dele, `TERMO_DO_CLIENTE`, com registro e aviso ao cliente. Nem o próprio cliente desfaz acima dele: envia de novo e aceita | `cofre/testes/seguranca.test.ts` |
| G2 | O contrário que já estava no banco não impedia o envio | A capacidade ganhou `impedimento`, perguntado na posse e de novo logo antes de sair. Com outra conclusiva em `nota` ou `nota_evento`, `RECUSADO` com o mesmo código da SEFAZ | `conectores/testes/seguranca.test.ts`, `notas/testes/ferramentas.test.ts` |
| G3 | O 573 gravava a hora da resposta como se fosse a do registro | Fica sem data. Quando o evento vem pela distribuição, a data e o protocolo entram uma vez (o banco não deixa mudar depois), e a manifestação da nota é refeita a partir de `nota_evento`. Evento sem data não vence um datado | `notas/testes/ferramentas.test.ts` |
| G4 | Conclusiva assinada por outra filial, ou evento que não se lia, passava por "não há nada" | Toda conclusiva da nota conta: só o destinatário manifesta. Evento sem tipo ou sem autor é `ESQUEMA_EXTERNO`, e nada sai | Mesma suíte |
| G5 | Uma recusa qualquer da consulta contava como contrário já visto | Só passa por cima a recusa formada por conclusivas (`2102xx`). O código visto fica em `resolucao.recusa_vista`, e é o worker que compara. Outra recusa repetida (a nota não consta, foi cancelada) encerra a dúvida sem enviar | As duas suítes |
| G6 | A nota com envio em dúvida saía do alarme do prazo | Aviso diário das dúvidas a 10 dias do prazo, e semanal depois dele. A data aparece na frase da nota e em `manifestacoes_em_duvida` | `notas/testes/ferramentas.test.ts` |
| G7 | O cliente que revogava por um id antigo deixava em uso a credencial atual | Sai tudo daquele tipo, inclusive a ativa e a que espera o termo. A resposta traz `tambem_revogadas` | `cofre/testes/seguranca.test.ts` |
| G8 | O aviso mandava o Administrador desfazer o que só o cliente desfaz | Texto próprio na revogação, na carência e na série. O aviso interno que o cliente também vê é da fundação, e está com a BE-SYNC | Mesma suíte |
| G9 | Trocar de ambiente com captura em andamento, e com sobras do ambiente anterior | `CAPTURA_EM_ANDAMENTO` enquanto houver captura ou busca de lacuna. A troca zera cursor, posse, datas e trechos sem consulta, e fecha as lacunas. Só fica a espera que o órgão pediu, para a troca não servir de atalho | `conectores/testes/seguranca.test.ts` |
| G10 | Habilitar NF-e sem dizer o ambiente punha a captura no de teste, sem alarde | No conector que já nasce ligado, `ambiente` é obrigatório. No de teste, `captura.saude`, `perfil_captura.obter` e `notas.verificar_completude` dizem isso | `conectores` e `notas` |
| G11 | A API podia trocar o conector ou o ambiente direto no banco | Gatilho: o conector nunca muda; o ambiente, só enquanto não houver documento nem envio | `conectores/testes/seguranca.test.ts` |
| G12 | O aceite do cliente igual ao da equipe não ficava registrado | Fica: passa a ser dele, com evento, e vale como teto | `cofre/testes/seguranca.test.ts` |
| G13 | A faxina podia apagar o que voltou a valer depois da lista | Prende a linha e confere de novo antes de apagar | Mesma suíte |
| G14 | Um depósito tomado pode desistir de uma credencial recém-enviada | **Declarado, sem correção.** Só alcança a que ainda não tem termo, na primeira hora, e quem perde é o envio: a pessoa manda o arquivo de novo | — |
| G15 | Nota cancelada na SEFAZ ainda recebia a conclusiva | A consulta devolve a situação. Cancelada ou denegada: recusado, com o código dela | `notas/testes/ferramentas.test.ts` |
| — | "Não reconhece" podia ser tomado pelo desconhecimento registrado | A frase do prazo perdido e a resposta de `nota.marcar_nao_reconhecida` dizem que a marcação não é enviada à SEFAZ | Mesma suíte |

**Proposta para a fila do motor (`pacotes/processos/src/fila.ts`, não mexi).** Com a SEFAZ do estado fora do ar por alguns minutos, as quatro repetições do passo acabam em pouco mais de um minuto, a execução falha e o efeito fica `reservado`. Nada saiu e nada se perde, mas ela só anda quando alguém a retoma (`execucao.retomar`), e o prazo corre. Pedir outro cartão do mesmo ato não resolve: o envio está reservado para a primeira, e agora o pedido é recusado antes do cartão, dizendo qual execução retomar. A coordenação concordou com a primeira saída e passou à BE-SYNC:

1. **Recomendada:** quando o erro é `INDISPONIVEL` e nada saiu, o passo volta com espera maior (5, 15 e 60 minutos, depois de hora em hora) até o prazo do ato, que o procedimento informa.
2. Mais simples: a execução falha como hoje, e o aviso da falha leva a data-limite da nota.

### Sexta revisão

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| 1 | O cliente revogava pelo id antigo, com a credencial aceita depois já vencida ou sem arquivo: recebia sucesso, e nada era gravado | Revogar vale sempre daqui para a frente. Se há aceite dele posterior, a revogação é gravada de novo, com evento, e aquele aceite deixa de autorizar a próxima. Repetir sem aceite novo não grava nada | `cofre/testes/seguranca.test.ts` |
| 2 | Nota cancelada que tinha uma contrária ainda recebia a conclusiva | A situação da nota vem antes das contrárias, e essa recusa não se vence. A nota já cancelada ou denegada aqui também impede o envio | `notas/testes/ferramentas.test.ts` |
| 3 | O banco e a SEFAZ do estado davam recusas diferentes, e a dúvida não fechava | Com um envio em dúvida, a SEFAZ é sempre perguntada antes, porque só ela encerra a dúvida; o banco segura logo antes de sair. A decisão vale quando tudo o que há na recusa está no que a pessoa viu. A recusa que não se vence, depois de vista, encerra o envio e sai da lista do que parou | As suítes de `conectores` e `notas` |
| 4 | Pedir outro cartão, com a SEFAZ fora do ar em todas as tentativas, era aprovado para falhar | `RETOMAR_ANTERIOR` antes do cartão, com o id da execução a retomar. Retomada, ela conclui com a aprovação que já tem | `notas/testes/ferramentas.test.ts`, pelo motor |
| 5 | A API tomada trocava o apelido da conexão e punha outra, de teste, no lugar da principal | O apelido nunca muda. O catálogo diz qual conector nasce ligado (`nasce_ligado`), e o banco só aceita a principal dele | `conectores/testes/seguranca.test.ts` |
| 6 | A resposta guardada no ambiente de teste era servida em produção | O ambiente entra na chave do que fica guardado. O que já estava guardado é perguntado de novo | Mesma suíte |
| 7 | 573 depois de passar por cima da contrária | Aviso urgente: a ordem não registrou nada, e vale a que foi registrada por último | `notas/testes/ferramentas.test.ts` |
| 7 | O aviso da carência mandava desfazer o que o Administrador não pode desfazer | O texto diz quem traz de volta: o escritório, só o cliente, ou ninguém, quando passa do aceite dele | `cofre/testes/seguranca.test.ts` |
| 7 | O cliente que nunca aceitou termo revogava, desfazia e passava a "autorizar" a conclusiva | Desfazer renova o aceite que ele já deu, e nunca vale como o primeiro. A credencial volta como a equipe a tinha | Mesma suíte |
| 7 | "Diferente do último que você aceitou", para quem só aceitou um | A mensagem diz o que passa: mais serviços, ou outro termo, do que vale hoje pelo aceite dele | Mesma suíte |

O cartão novo depois do 217 está testado com o envio chamado direto: a nota volta ao prazo e ao alarme, e a manifestação sai. Quando a dúvida nasce no motor e as tentativas acabam, o cartão novo do mesmo ato é recusado com `RETOMAR_ANTERIOR`, e quem conclui é `execucao.retomar`.

### Sétima revisão

O código foi aprovado, com cinco ajustes.

| # | Achado | O que foi feito | Teste |
| --- | --- | --- | --- |
| A | O 217 encerra uma dúvida sem provar que o envio não entrou, e isso não ficava à vista | O envio guarda quem encerrou, quando e com que recusa (`duvida_encerrada`). O cartão de outro ato da mesma nota começa por esse aviso, e `nota.obter` traz a lista em `envios_sem_prova`. O cartão aberto antes do encerramento é recusado (`CARTAO_DESATUALIZADO`). Se o evento chega depois pela captura, o envio passa a feito e o aviso some | `notas/testes/ferramentas.test.ts` |
| B | O banco com uma contrária e a SEFAZ da UF com outra: as duas recusas se revezavam sem fim | As contrárias já vistas naquele envio somam (`recusas_vistas`), até ele acabar | Mesma suíte |
| C | Não dava para corrigir a justificativa da que parou sem sair | `RETOMAR_ANTERIOR` diz qual texto a antiga envia. Com `desistir_da_parada`, uma pessoa larga a antiga e pede outra: a antiga é cancelada e não se retoma, e o cartão novo diz que está no lugar dela. Só vale se nada saiu: o conector marca o envio no banco antes de mandar, e com a marca o pedido é recusado (`MANIFESTACAO_EM_DUVIDA`). A SEFAZ ainda é perguntada antes de sair a nova | Mesma suíte |
| D, E | Dois textos deste documento diziam menos do que acontece | Corrigidos: o resíduo de quem revogou mais de uma, abaixo, e o cartão novo depois do 217, acima | — |


### Oitava revisão

Leitura do `c1bddf4`.

| # | Achado | O que mudou | Teste |
| --- | --- | --- | --- |
| 1 | Sem a chave pública o motor aceitava um cartão fabricado, e dois workers subiam assim fora da máquina local | A chave é exigida dentro de `criarProcessos`, no modo `worker`, antes de abrir conexão. O desenvolvimento é declarado (`HEILD_WORKER_LOCAL=1`), e não deduzido do endereço do banco. No motor, nos conectores e no cofre, sem chave nada passa: não conferir exige um `'dispensado'` escrito. Os conectores usam as chaves do motor | `notas/testes/subida.test.ts` roda os três workers; `cofre/testes/seguranca.test.ts` |
| 2 | O `typecheck` da raiz perdeu `@heild/conectores` na junção | Voltou. A lista tem os pacotes do `backend` e os três daqui | |
| 3 | `marcar_timesheet_pendente` roda como o dono, e qualquer papel podia pendurá-la numa tabela temporária | `revoke execute` de `public`, `anon`, `authenticated` e `service_role` | `cofre/testes/seguranca.test.ts` tenta o ataque |
| 4 | Desistir valia para qualquer pessoa do setor, e quem aprovou não ficava sabendo | A regra de retomar: solicitante, responsável ou gestão. Quem aprovou recebe um aviso, com o motivo e o que estava aprovado | `processos/testes/desistir.test.ts` |
| 5 | A desistência não cobria `rotina.reprocessar`: o ato podia sair depois dela | Desistir prende a linha do envio, depois o efeito, na ordem do conector, e encerra o envio parado, que assim não volta à fila | As duas ordens em `conectores/testes/chamada.test.ts` |
| 6 | O conector respondia `null` ("não chegou") ao motor sem ter perguntado | `consultar` virou opcional na porta do motor. A estrutura não a implementava; no PR seguinte passou a implementar, perguntando de verdade ("A dúvida pergunta à SEFAZ") | `conectores/testes/chamada.test.ts` |
| 7 | Trocar o par prendia os cartões em andamento | Lista de públicas no motor, nos conectores e no cofre; o roteiro da troca está em "Como rodar" | `processos/testes/selo.test.ts`, `cofre/testes/seguranca.test.ts` |
| 8 | `administrador` e `gestor:<setor>` em `pode_aprovar` não têm quem os produza | Saíram, e com eles a leitura do papel, do vínculo e do setor. Do usuário, o cofre só lê que a conta existe | `cofre/testes/seguranca.test.ts` |

Dois pontos saíram diferentes do pedido. No 4, o aviso vai com `destinatario_tipo: 'usuario'`: `'pessoa'` é a pessoa do cliente, e quem aprova é da equipe. No 6, o conector não lança erro na consulta: com ela obrigatória e lançando, a execução retomada nunca chegaria ao `executar`, que é onde a pergunta ao órgão é feita. Sem a porta, o motor vai direto a ele, e o `null` falso deixa de existir.

### Nona revisão

Leitura do `4e8444b` (#85). Nenhum caminho inseguro; os achados são de aviso e de registro.

| # | Achado | O que mudou | Teste |
| --- | --- | --- | --- |
| 1 | Uma dúvida podia acabar sem envio e sem aviso, e a pergunta automática podia usar uma resposta antiga da pessoa | Todo encerramento sem envio avisa quem pediu, quem aprovou e a gestão do setor. O "não saiu" vale só para a ordem que o trouxe. Ordem que estava na fila volta para lá depois da pergunta automática, mesmo se o processo cair | `notas/testes/duvida.test.ts` |
| 2 | A recusa por ato contrário ficava escondida atrás de "ainda não confirmou" | Aviso urgente com o que consta na SEFAZ e a data, uma vez por resposta. Os avisos de 24 horas e de prazo dizem o mesmo. Uma pergunta que falha não apaga a recusa conhecida | `notas/testes/duvida.test.ts` |
| 3 | O nosso chegou e depois veio um contrário: a nota ficava com o nosso | Conclui, grava todos em `nota_evento`, recalcula a nota e avisa. Também quando o contrário só chega pela captura | `notas/testes/duvida.test.ts` |
| 4 | A mesma retomada perguntava duas ou três vezes | A resposta fica guardada e vale por dez minutos (para enviar, um minuto: ver a releitura). Pergunta sem resposta não conta | `notas/testes/duvida.test.ts`, `ferramentas.test.ts` |
| 5 | Dois eventos do mesmo tipo: valia o mais novo, que podia ser de fora | Vale o que tem a assinatura de um envio nosso | `notas/testes/duvida.test.ts` |
| 6 | O envio anterior à migração era dado como de fora | Sem a marca, o resultado sai sem `envio` | `notas/testes/duvida.test.ts` |
| 7 | Com o resumo do evento chegando antes do inteiro, o recibo não era corrigido | É corrigido quando o inteiro chega | `notas/testes/duvida.test.ts` |
| 8, 9 | O registro não dizia de quem é o evento, e `envio` se perdia no esquema | `envio` fica em `conexao_execucao.resposta` e no resultado do efeito, que o motor lê | `duvida.test.ts`, `ferramentas.test.ts` |
| 10 | Qualquer consulta declarada `so_pergunta` dispensava o cartão | O cofre exige um envio em dúvida daquela conexão, cliente e nota. Cartão citado tem de ser o daquele envio | `cofre/testes/seguranca.test.ts` |
| 11 | Um escritório com muitas dúvidas despejava as perguntas de uma vez | 60 por minuto na capacidade, por escritório, e dois segundos entre as da ronda. Acima do limite, espera na fila | `notas/testes/duvida.test.ts` |
| 12 | `MANIFESTACAO_EM_DUVIDA` prometia uma pergunta que podia não sair | Diz se está perguntando agora, ou quando perguntou e a partir de quando pergunta de novo | `notas/testes/duvida.test.ts` |
| 13 | De 30 a 11 dias do prazo a dúvida não avisava | Semanal até o 11º dia, diário a partir do 10º | `notas/testes/duvida.test.ts` |

A resposta guardada nunca é de antes do último envio: ela sai da linha enquanto se tenta e só volta se nada saiu, de modo que um processo que caia no meio não deixa um "não chegou" falso (`conectores/testes/chamada.test.ts`).

A exceção à regra dos dez minutos: a pessoa que manda passar por cima de uma recusa sempre faz perguntar, porque outro registro pode ter entrado depois da lista que ela viu.

### Releitura do #85

Leitura do `c89d6b5`, por execução. O primeiro impedia a integração.

| # | Achado | O que mudou |
| --- | --- | --- |
| 1 | Um "não aparece" de até dez minutos autorizava o reenvio, por cima de um contrário registrado por fora nesse intervalo | Para enviar, ele só vale por um minuto, que é a mesma retomada. Mais velho, a SEFAZ é perguntada antes. Para só perguntar, os dez minutos ficam |
| 2 | A segunda dúvida do mesmo ato não avisava: a chave do aviso era a linha | A chave leva a hora do último envio, no aviso de 24 horas e no do contrário |
| 3 | A dúvida encerrada por um evento de fora avisava só o Administrador | Avisa também quem aprovou e a gestão. O mesmo no aviso da ordem que não teve efeito |
| 4 | A manifestação concluída antes desta migração virava "de fora" quando o evento chegava | Sem registro do que saiu, o resultado fica sem `envio` |
| 5 | `MANIFESTACAO_EM_DUVIDA` dizia "ainda não confirmou" com o contrário já conhecido | Diz o que o órgão respondeu |
| 6 | O pedido com entrada inválida parava calado | Avisa, com dúvida ou sem |
| 7 | O texto de encerramento escondia o contrário, e o do reenvio recusado dizia que nada saiu | Diz o que consta lá, com a hora certa, e que o órgão recusou |

Os testes estão em `notas/testes/duvida.test.ts`, "releitura do c89d6b5"; cada um falha sem a correção dele.

**Fica para depois:** aprovar mais de umas 120 manifestações quase juntas pode esgotar as tentativas do motor, por causa do limite de 60 por minuto. As que sobram param em `FALHA_TECNICA` e podem ser retomadas. A solução é o motor respeitar `tentar_de_novo_em`, com a BE-MCP.

**Resíduos aceitos:** um worker tomado pode gravar ele mesmo uma dúvida e, com isso, fazer uma pergunta sem cartão; assinar e enviar continuam pedindo o cartão. E um contrário registrado por fora no minuto entre a pergunta e o envio só aparece depois, na captura.

### O que cada processo pode, e o que resta

| Processo | Token do cofre | Papel no banco | O que um atacante com o ambiente dele consegue |
| --- | --- | --- | --- |
| API | Pode: chamada HTTPS com credencial de API e conferir webhook, só no que a capacidade declara. Não pode: usar certificado, assinar, confirmar credencial | `api_executor` | Ler o que a API lê, de qualquer escritório. Mudar o termo de uma credencial. Devolver à fila um envio que já parou, ou dizer que ele saiu com um protocolo falso, que só aparece como informado e não conclui. Revogar credenciais, ou desfazer uma revogação dentro dos sete dias. Pôr documento falso na caixa de entrada de um webhook, só do conector que tem um (hoje, nenhum). Mudar os cursores da captura. Criar e apagar trabalhos da fila (`pgboss`). Escrever nas tabelas comuns de cache e ritmo. Gravar eventos na trilha geral. Apagar um escritório inteiro, enquanto `restaurar_demonstracao()` não mudar (N5). Iniciar um procedimento em nome de qualquer pessoa. **Aprovar um cartão no lugar de uma pessoa**, porque é a API que assina a decisão. Não lê segredo, não cria envio e não escreve em `credencial_uso`, a trilha do uso das credenciais |
| Worker | Pode: tudo o que as capacidades declaram, dentro do termo; conclusiva, só com cartão. Não pode: pedir endereço, cabeçalho ou XML livre | `worker_executor` (herda o da API) | O mesmo que na API, menos aprovar cartão (só tem a chave pública), mais usar os certificados dentro do termo e do que cada capacidade faz: consultar notas e registrar ciência. Gravar nota falsa. Não lê segredo |
| Cofre de uso | Não se aplica | `cofre_executor` | **Abrir qualquer credencial.** É o processo a proteger: sem porta pública, sem outro serviço junto. Não inclui credencial nem aceita termo |
| Cofre de depósito | Não se aplica | `deposito_executor` | Ver os certificados enviados enquanto durar o ataque, e enviar outros, que ficam sem termo e só podem apontar para o próprio arquivo. Ler nome, documento e perfil de quem acessa. Não abre, não lê, não muda e não substitui os que já estão guardados |
| Publicação | Não se aplica | O dono do banco | Tudo o que o banco permite. Roda uma vez por versão e termina: a senha do dono não fica em processo que atende alguém |

**Resíduos declarados:**

- O selo não protege de quem toma a própria API, porque é ela que assina. Protege de quem só alcança o banco ou o worker.
- O papel da API precisa mudar o termo, porque é nela que se aceita. O teto do cliente é regra de código, e não do banco.
- As duas metades do cofre também gravam na cadeia de eventos do escritório, cada uma só o evento dela (`credencial.usar` e `credencial.receber`).
- A API recebe os webhooks, e por isso inclui em `conexao_item`, só na capacidade que o catálogo diz ter um. Quando houver um conector assim, uma API tomada inclui nele o que quiser. Nota da SEFAZ, não.
- Na carência, o arquivo revogado ainda existe. É o preço de poder desfazer.
- Quem toma a API lê o código da recusa e pode gravá-lo em `resolucao.recusa_vista`, como se uma pessoa tivesse visto. O envio ainda depende do cartão, da justificativa e do evento que a pessoa aprovou.
- Quem toma a API ainda pode criar a conexão principal no ambiente de teste num escritório que não usou o conector, ou trocá-la antes do primeiro documento. As telas dizem em que ambiente ela está. Depois do primeiro documento ou envio, o banco não deixa.
- Quem revogou pelo app mais de uma credencial, sem nunca ter aceitado um termo, e desfaz só uma, segue como quem revogou. Enquanto a outra continua revogada, o próximo certificado pede o aceite dele, e a equipe também não consegue restringir os serviços da que ele trouxe de volta (`TERMO_DO_CLIENTE`): só ele muda.
- O encerramento com 217 não é prova. Se a confirmação entrou no Ambiente Nacional e a UF não a mostra, alguém pode aprovar o desconhecimento, e a SEFAZ fica com os dois; vale o último. O cartão avisa na primeira linha e pede para conferir no portal nacional, mas não impede.
- Quem toma o depósito pode desistir de uma credencial que chegou há menos de uma hora e ainda não tem termo (G14).

**Selo da decisão, combinado com a BE-MCP.** Um HMAC obrigaria o cofre a guardar o segredo de quem aprova. A assinatura é Ed25519 (`pacotes/processos/src/selo.ts`): a API assina a decisão com a chave privada na coluna `selo_decisao`, e o worker e o cofre conferem só com a pública.

1. Quem assina: o executor, ao responder a decisão, e o motor, em `decidir`. É a última escrita da decisão. O banco só aceita o selo pela marca de decisão, e uma vez.
2. O que cobre: escritório, cartão, execução, tipo, ferramenta, `argumentos_hash`, o pedido original, o que de fato será executado (a edição, num `editado_e_aprovado`), a decisão, quem decidiu, quando e até quando vale.
3. O horário da decisão é o do servidor, em milissegundos.
4. O `argumentos_hash` do cartão do executor é um HMAC: entra no selo como está. Só o do motor se compara com os argumentos.
5. Quem confere: o motor, antes de o efeito sair (`CARTAO_SEM_SELO`); os conectores, na posse do envio; e o cofre, antes de assinar com o certificado.
6. Sem selo ficam as decisões que não levam a envio: o cartão comum decidido pela tela (`cartoes.decidir`), a recusa de quem revogou a conexão e o cartão de "não consegui" encerrado pelo worker dos integrantes.

### Papéis na nuvem

| Processo | KMS | S3 |
| --- | --- | --- |
| Depósito | `CreateKey`, `CreateAlias`, `DescribeKey`, `EnableKeyRotation`, `TagResource`, `GenerateDataKey` | `PutObject`, só com `If-None-Match: *` |
| Uso | `DescribeKey`, `Decrypt` e `GenerateDataKey` (a renovação de OAuth regrava o segredo) | `GetObject`, `PutObject`, `DeleteObject` (a faxina) |
| Administração, por uma pessoa, na saída do escritório | `DescribeKey`, `ScheduleKeyDeletion` | nenhum |

**A política do bucket precisa exigir `If-None-Match` de quem usa o papel do depósito**, ou o bucket precisa guardar versões. O código já manda o cabeçalho, mas quem tomar o depósito pode não mandar, e aí substituiria o arquivo de um certificado bom. A gravação única está testada na memória e na pasta; no S3, só o ensaio prova.

## Junção com o backend

**Quarta junção: leva 3 da BE-SYNC (#86).** Um conflito, só de importação, em `conectores/src/fila-morta.ts`. As escritas de pessoa em `cofre`, `conectores` e `notas` respeitam o prazo do pedido (`comEscritorioNoPrazo`); o #85 não criou nenhuma. A migração desta entrega virou `20261223205000`, para vir depois da última de lá. O que registra um envio continua sem corte.

**Terceira junção: `ef095cf` (Timesheet, #83).** Sem conflito. O teste de quem escreve no mês fechado (`cofre/testes/seguranca.test.ts`) veio de lá com mais casos e continua provando a mesma coisa para o worker.

**Segunda junção: `d7025fc` (leva 2 da BE-SYNC, #84), no merge `2119903`.** Resolvido à mão:

| Item | O que ficou |
| --- | --- |
| `aplicar-projeto.ts` e `migrar.ts` | As duas partes: os logins por processo daqui (`sqlDoLogin`) e a troca de marca com o sinal de demonstração de lá |
| `executor/aprovacao.ts` | Só as importações |
| Migração | Renomeada de `20261222180000` para `20261223120000`, depois da `sync_restauracao`. Nenhum gatilho dela lê `heild.restaurando` |
| Contratos e `package-lock.json` | Gerados de novo |

**Primeira junção.** O `backend` em `b4ad4c5` (com o #58) entrou num commit de merge só dele, `1c03de4`. O que foi resolvido ou escrito à mão:

| Item | O que ficou |
| --- | --- |
| `motor.ts` | A conferência do pedido e a edição fechada do #58. Por cima, na decisão e antes de sair: o esquema, os validadores do cartão (`revalidar`), quem podia decidir e o selo. Na manifestação nada é editável, e mudar qualquer campo é `CAMPO_NAO_EDITAVEL` |
| Selo da decisão | Ligado: coluna, assinatura na API, conferência no motor, nos conectores e no cofre (acima) |
| `cartaoAutoriza`, no cofre | `pode_aprovar` são contas, e quem decidiu tem de estar entre elas. Compara com o que será executado, também no cartão editado |
| Segredos | A API não sobe sem `HEILD_CARTAO_CHAVE_PRIVADA` (`exigirSegredos`). O worker e o cofre de uso exigem a pública e recusam a privada. **O worker não recebe `HEILD_SEGREDO_CARTAO`:** nada nele assina nem confere cartão do executor, e um segredo a mais ali daria a quem o tomasse o poder de forjar um pedido. `publicar.ts` não decide nem envia, e não pede nenhum dos dois |
| `desistirDaExecucaoParada` | Operação do motor, em `pacotes/processos/src/desistir.ts` (abaixo) |
| Extensões | `extensaoConectoresAbertos` no worker e na publicação. `fonte_aberta` ligada no worker e na API: a consulta de CNPJ passa pela base aberta do #59 antes da fonte paga |
| `regras-leitura.ts` | As 16 tabelas em `TABELAS_DO_SERVIDOR`: só saem por ferramenta |
| Migração | `20261223120000`, depois das que já entraram. Dois ajustes no Timesheet (E7A), abaixo |
| Testes | Cartão aprovado só pela marca de decisão. Cofre, conectores e notas num banco de nome sorteado, criado e apagado pela rodada (`pacotes/processos/scripts/banco-de-teste.ts`) |

**Avisos e cartões.** O aviso ao cliente já saía com `destinatario_tipo: 'pessoa'` e o `cliente_id`. Estes pacotes não criam cartão: todo cartão deles nasce no motor, com setor e cliente.

**Timesheet.** O gatilho da E7A em `evento` marca o dia de quem agiu em `derivacao_pendente`. O cofre grava os próprios eventos e não tem direito nessa tabela: sem ajuste, nenhum depósito nem uso em nome de uma pessoa passaria. A função `marcar_timesheet_pendente` agora roda como o dono, e ninguém tem direito de chamá-la fora do gatilho. O cofre continua sem ler a fila nem o cadastro do escritório. As outras duas travas (mês fechado não muda; o dia mexido volta à derivação) só valiam para `api_executor`, e o worker agora entra com `worker_executor`: a migração as estende a ele, e para se o texto delas tiver mudado.

**Desistir da execução parada.** `desistirDaExecucaoParada(tx, eventos, ctx, { execucao_id, motivo })` cancela a execução, solta o envio reservado, cancela o cartão que ainda esperava e deixa o evento `execucao.desistir` com setor, cliente e ferramenta. Vale a regra de `execucao.retomar`: quem pediu ou responde por ela, ou a gestão do setor, e sempre uma pessoa. Quem aprovou o ato é avisado. Só o que parou e só quando a marca do conector diz que nada saiu. Se pode ter saído, ou se a ferramenta não passa pela estrutura de conectores e por isso não deixa marca, recusa (`PODE_TER_SAIDO`), e o caminho é retomar.

A corrida entre quem desiste e um worker ainda vivo está fechada nos dois lados. Os dois prendem as mesmas linhas, na mesma ordem: a do envio (`conexao_execucao`) e depois a da reserva (`efeito_externo`). O conector grava a marca com elas presas; quem desiste lê a marca com elas presas, e encerra o envio que estava na fila morta. Um dos dois chega primeiro, e o outro vê: ou nada mais sai, nem por `rotina.reprocessar`, ou a desistência é recusada.

**Retomar quando a regra mudou no meio.** Na manifestação, o que pode ter saído não esbarra no prazo: retomar pergunta à SEFAZ e conclui; se ela não tiver o evento, o mesmo é repetido, e o prazo quem julga é ela. O que não saiu para em `PRAZO_VENCIDO`, e dele se desiste. **No motor em geral**, com o envio reservado e a resposta perdida, se um validador de `revalidar` ou o selo deixar de valer, a execução consulta o órgão pela chave antes de parar, e conclui se o envio tinha chegado (BE-MCP, #95). Se não aparece, para sem enviar.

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

## O certificado que o fornecedor emite (Efí Pix, Inter)

Alguns bancos só atendem quem se apresenta com um certificado que **eles** emitem para a conta. Ele não é da ICP-Brasil e não identifica um cliente. Fica guardado junto do `client_id` e do `client_secret`, na mesma credencial `oauth`: troca, termo, revogação, carência e aviso de vencimento são os que já existiam. Sem migração e sem ferramenta nova.

**Como o conector declara:** `{ forma: 'mtls', emissor: 'fornecedor' }` ao lado do OAuth, em cada pedido que o exige. O certificado vai também no pedido do token. `pedido_do_token` diz como esse pedido é feito:

| Valor | `client_id` e `client_secret` | Corpo | Quem |
| --- | --- | --- | --- |
| `basic` (padrão) | No cabeçalho, codificados como a norma manda | Formulário | Como era |
| `basic_json` | No cabeçalho, como são | JSON | Efí, nas duas APIs |
| `formulario` | No corpo | Formulário | Inter, a confirmar |

**Como chega:** `POST /cofre/v1/credenciais`, com `tipo: "oauth"`, `destino`, `ambiente`, `campos` e `certificado`:

- `{ "pfx_b64": "...", "senha": "" }`, o arquivo único. O da Efí vem sem senha: mandar vazia.
- `{ "certificado_b64": "...", "chave_b64": "..." }`, os dois arquivos de texto, `.crt` e `.key`.

**`ambiente`** (`producao` ou `teste`) é obrigatório para todo conector que tem endereço de teste, também sem certificado. Ele fica cifrado junto da chave, porque quem grava a conexão no banco é a API ou o worker.

**Regras**

- Se todos os pedidos do conector exigem o certificado (Inter), a credencial sem ele é recusada no envio. Se só parte exige (na Efí, o Pix), ela entra, o boleto funciona, e o Pix é recusado antes de abrir o segredo, com a frase do que falta.
- A credencial vence com o certificado, inteira: na Efí, o boleto também para. O aviso sai em 30, 15 e 5 dias.
- Para acrescentar ou renovar o certificado, envia-se a credencial toda de novo, porque o cofre não devolve o que guardou.
- Só o worker o apresenta. Quem tomasse a API não emitiria Pix, mas emitiria e cancelaria o boleto da Efí, que não usa certificado: ver a prova de decisão, abaixo.
- Há uma credencial ativa por conector. Vincular a da conta de teste troca a de produção, que volta em até 7 dias com outro `credencial.vincular` dela. Desfazer a revogação não serve: ela foi trocada, e não revogada.
- Trocar uma credencial com certificado por uma sem ele é aceito e avisa os Administradores na hora.
- Quem confere o certificado é o próprio fornecedor, na conexão. O cofre exige que a chave seja a dele, RSA de 2048 a 4096 bits, e que esteja na validade. Um que ainda não começou a valer é recusado, com uma hora de folga para relógio adiantado.
- São recusados o certificado marcado como de autoridade, mesmo sem poder assinar outros, e o que só serve para servidor. **A confirmar com cada banco** que o dele não vem assim. As mesmas recusas valem para o A1.
- Se o arquivo traz mais de um certificado da mesma chave (renovado sem trocar a chave), fica o que serve: para se apresentar, na validade, emitido por outro e, entre esses, o que dura mais. No A1, também da ICP-Brasil e do titular certo.
- **A fazer no primeiro A1 de verdade:** conferir que ele entra e que a cadeia sobe com a lista de autoridades de produção. Até aqui só foram usados certificados gerados nos testes, com as extensões típicas de um e-CNPJ; nenhum certificado nem cadeia real da ICP-Brasil passou pelo cofre.
- Assinatura com MD5 ou SHA-1 é recusada no A1, no do titular e em qualquer intermediária, porque ali o cofre sobe a cadeia até a ICP-Brasil. No do banco o cofre não confere a assinatura, e por isso a aceita: quem a confere é o próprio banco.
- Certificado da ICP-Brasil é recusado aqui: ele entra como A1, com titular e termo, e o cliente consegue revogá-lo.

**O que está garantido, com teste**

| Garantia | Como |
| --- | --- |
| Não sai do cofre | O certificado, a chave, a senha, o segredo da conta e o token são procurados no banco, no arquivo cifrado, na resposta, no erro e no log da porta HTTP no nível mais falante |
| Cifrado em repouso | O `.p12` sem senha vira um registro cifrado com a chave do escritório, como todo o resto. O arquivo original não é guardado |
| Só sai para o banco | O endereço do pedido e o do token estão na lista de hosts do conector, e são do mesmo ambiente. Redirecionamento não é seguido, e nenhuma variável de ambiente desliga a conferência do servidor |
| A chave de produção não vai ao endereço de teste, nem o contrário | O ambiente dito no envio é comparado com o da conexão antes de abrir a rede |
| Cartão | Na capacidade que declara `cartao`, ele é conferido antes de abrir o segredo: sem um que valha para este cliente e estes dados, nem o token é pedido |
| Troca e revogação | A credencial é conferida antes de olhar o token guardado, e o token é de uma credencial só. Trocada ou revogada, ele não serve mais, nem se a revogação for desfeita. Vale uma hora no máximo, diga o banco o que disser, e cai quando o banco responde 401, ou 403 duas vezes seguidas (por 403, no máximo uma vez a cada dez minutos, para a permissão que falta sempre não virar pedido de token sem parar). A credencial, o serviço no termo e a conexão são conferidos de novo depois de o segredo ser aberto e depois de o token chegar: revogar, trocar, tirar o serviço ou pausar nesse meio impede o envio. Depois que ele saiu para o banco, não há como parar |
| O certificado chega ao banco como ele o emitiu | Os bytes originais são mantidos, também com assinatura RSA-PSS ou ECDSA |

**Ligar a cobrança ao cofre com prova de decisão (depois do #64).** O cofre só exige cartão de quem o declara, e `cobranca.emitir` e `cobranca.cancelar` do Financeiro não o declaram. Um cartão do cofre vale para um envio, e a aprovação de um lote ou contrato vale para muitas cobranças. Sem mais nada, quem tomasse o worker emitiria cobrança sem aprovação, em qualquer provedor; e quem tomasse a API, onde não há certificado (Asaas e boleto da Efí). Por decisão da coordenação, **nenhuma conta do Asaas, da Efí ou do Inter é conectada antes disto**, em PR próprio desta trilha com a do Financeiro:

Desenho aceito pela coordenação em 24/12/2026. Nada disto está no código ainda.

1. **Só a API assina**, com a mesma chave Ed25519 do cartão. Worker e cofre têm só a pública, e a chave de cartão do sistema não serve.
2. **A decisão que prova a cobrança:**
   - Lote: o cartão. O `congelado` leva o resumo da lista de itens em ordem (id, cliente, total em centavos e o vencimento que o cartão mostrou), e o cofre relê os itens e o recalcula. Contrato só emite por lote.
   - Avulsa: o cartão de `cobranca.criar`.
   - 2ª via e baixa manual: o pedido da pessoa, selado pela API (escritório, emissão, cobrança, cliente, valor, vencimento, quem e quando).
3. **A chamada leva só o cliente e o id da emissão.** O cofre acha a decisão no banco, confere o selo e recalcula a referência externa a partir do escritório, da parcela e da via. Vale igual para o worker e para a API, e vem antes de pedir o token ao banco.
4. **O cofre confere o corpo que vai sair.** Cada pedido do conector declara onde ficam valor, vencimento, pagador e referência, e os quatro têm de ser iguais aos da decisão. Pedido sem essa declaração não sai.
5. **O vencimento não tem tolerância.** Se a emissão pode atrasar e o banco exige data futura, a regra da data nova está no cartão que a pessoa leu e vai escrita no selo, com os dias (`dias: 5`), sem ser deduzida da origem. O cofre recalcula por ela, no dia da emissão, e exige igualdade:
   - `prazo_minimo` (lote e a que substitui uma do lote): a maior entre a data e o dia da emissão mais 5.
   - `so_se_passou` (avulsa, acordo e a que substitui uma avulsa): a data escolhida, até o próprio dia; se já passou, o dia da emissão mais 5.
   - Sem regra (2ª via): a data selada. Se passou, a emissão é recusada e a pessoa pede outra.
6. **O cartão é gasto no começo do uso.** Hoje só é gasto na confirmação, e até lá serve de novo.
7. **Cancelar exige decisão selada.** Sozinho, o sistema só cancela em quatro casos, e o cofre lê a cobrança no provedor para conferir cada um:
   - outra via da mesma parcela foi paga;
   - há duas vias vivas com a mesma referência, e cai a que não é a registrada;
   - a cobrança foi cancelada por uma pessoa enquanto saía;
   - uma 2ª via selada tomou o lugar da anterior.

   Se a cobrança fosse ficar em aberto sem via pagável, o cofre recusa. Há teto por conexão por hora, e o Financeiro lista o que o sistema cancelou.
8. **Os testes** ficam na posição de quem tomou o worker e na de quem tomou a API: cobrança inexistente, outro cliente, outro valor, outro vencimento, lote não aprovado, contrato encerrado e cancelamento sem decisão são recusados sem pedir token ao banco.

**Divisão.** Desta trilha: assinar e conferir, a declaração de cada pedido e a conferência no cofre. Do Financeiro (BE-E7B): colunas e migração, a regra da data no cartão, o selo da baixa manual e a lista dos cancelados pelo sistema.

**Condições do piloto com banco**

- Ensaiar cada banco no ambiente de teste dele antes de ligar a conta de verdade. Até lá o conector fica com `a_confirmar`.
- **Inter, a confirmar no ensaio com o banco:** o par `.crt` e `.key`, o token em formulário, os nomes dos escopos e a validade do certificado.
- Efí: a validade do certificado, e o token em JSON na API Cobranças.
- **Cancelamento automático desligado no Inter e no boleto da Efí:** não está confirmado que eles deixam consultar pela referência externa, e sem isso o cofre não tem como conferir. Quem decide é uma pessoa. Confirmar essa consulta é um passo do ensaio com cada banco, e é o que liga o automático.
- Criar no banco uma aplicação só para a Heild, sem permissão de enviar Pix nem de pagar. O cofre não pede escopo à Efí: **conferir no painel os escopos da aplicação** faz parte do ensaio e, se a API do banco deixar, pedir só os de cobrança.

**Fontes.** Efí: [credenciais da API Pix](https://dev.efipay.com.br/docs/api-pix/credenciais) e [da API Cobranças](https://dev.efipay.com.br/docs/api-cobrancas/credenciais/), lidas em 24/12/2026. O certificado é um `.p12` sem senha, da conta e de um ambiente só, exigido em toda a API Pix, inclusive no token; o token se pede em JSON nas duas. A validade não está escrita lá. Inter: a documentação oficial não abre sem navegador, e o par de arquivos e o formulário vêm de bibliotecas de terceiros. **Nenhum banco foi chamado:** os testes usam um servidor local que só aceita quem mostra certificado, e o `.p12` sem senha foi conferido também com arquivos feitos pelo OpenSSL, nos formatos antigo e novo.

**Para a tela (não feito):** enviar o certificado ao vincular a conta do banco, e dizer se a conta é de produção ou de teste.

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
- **Prazo da manifestação conclusiva:** são 90 dias, e não 180. Ver "O prazo de 90 dias".
- **Limites:** 20 consultas por hora, espera de uma hora no 137 e bloqueio no 656 estão no texto da NT 2014.002 v1.40, como o conector já fazia.

## O prazo de 90 dias da manifestação

**A regra.** O destinatário tem 90 dias, contados da **autorização** da NF-e, para confirmar, desconhecer ou dizer que a operação não se realizou. Sem registro nesse prazo, a operação conta como ocorrida, com o efeito da Confirmação da Operação. Ou seja, o silêncio confirma até a nota que o cliente não reconhece.

| O quê | Onde está |
| --- | --- |
| Prazo de 90 dias | Cláusula décima quinta-C, *caput*, do Ajuste SINIEF 7/05, na redação do Ajuste SINIEF 14/26, de 06/04/2026 (DOU de 09/04/2026) |
| O silêncio vale como confirmação | § 6º da mesma cláusula |
| Desde quando | Primeiro dia do segundo mês depois da publicação: 01/06/2026. A data de 03/08/2026, que aparece no mesmo ajuste, vale para os outros dispositivos |
| Ciência em 10 dias | NT 2020.001 v1.60, item 4 |

**O que foi lido.** A NT 2020.001 v1.60, oficial, confirma os prazos e cita a cláusula. O texto do ajuste foi lido em 23/12/2026 na [reprodução do LegisWeb](https://www.legisweb.com.br/legislacao/?id=493948), que não é fonte oficial: o [site do CONFAZ](https://www.confaz.fazenda.gov.br/legislacao/ajustes/2026/AJ014_26) estava fora do ar. **Conferir no CONFAZ antes de ligar em produção.**

**Ressalva.** Um estado ou um setor pode ter prazo menor, e o sistema não sabe disso: conta sempre 90 dias. O escritório confere a regra do estado de cada cliente. O prazo acaba no fim do 90º dia, no horário de Brasília. Se ele se estende quando cai em feriado ou fim de semana é ponto **a conferir no CONFAZ**: o sistema não estende. Se a SEFAZ entender que já passou, ela recusa com o 596.

**O que o sistema faz:**

- Cada NF-e em que o cliente é o destinatário mostra a data-limite e os dias que faltam. `nota.listar_sem_conclusao` traz primeiro a que vence antes.
- A 30 dias vira pendência em `captura.saude`, com aviso semanal. A 10 dias é urgente, com aviso diário.
- `nota.marcar_nao_reconhecida` anota que o cliente não reconhece a operação. A nota fica à vista até alguém registrar o desconhecimento, que continua pedindo cartão: urgente enquanto há prazo, e depois como "prazo perdido: procure a SEFAZ". A marcação fica só na Heild, e a tela diz isso.
- Vencido o prazo, não se oferece cartão: a resposta manda procurar a SEFAZ do estado. Se a recusa vier dela (596), é resposta de negócio, sem fila morta.

### Manifestação enviada e sem resposta

Se a resposta se perde, a nota aparece em `captura.saude` como "enviada, aguardando confirmação pela distribuição", com a data do prazo, que continua correndo: o aviso é semanal a partir de 30 dias dele e diário nos últimos 10. Ela se resolve quando o evento volta pela distribuição ou na consulta de protocolo, que é refeita todo dia. Depois de 24 horas, uma pessoa é chamada. Para conferir à mão:

1. No portal nacional da NF-e, abrir a consulta completa da nota pela chave de acesso, com o certificado do cliente.
2. Ver, nos eventos da nota, se a manifestação está lá.
3. Está: `rotina.reprocessar` com `saiu: { protocolo }`, os 15 algarismos do protocolo **do evento**, e não os da autorização da nota. O envio não sai de novo. Ele conclui quando a SEFAZ mostrar o evento, na consulta ou pela distribuição; até lá, `captura.saude` mostra o protocolo e quem informou.
4. Não está: `rotina.reprocessar` com `confirmo_que_nao_saiu: true`. O envio volta à fila e consulta a SEFAZ antes de repetir. Se ela responder que há outra manifestação, o envio para de novo. `conector.ver` mostra qual é, a data e um `codigo_externo`: para passar por cima, repetir a ordem com esse código em `recusa_vista`. Se a recusa for outra (a nota não consta, foi cancelada), repetir com o código encerra a dúvida e nada sai.

### A dúvida pergunta à SEFAZ

PR seguinte ao #65. Antes, se a aprovação deixasse de valer (prazo do cartão, selo, execução cancelada), nenhum caminho perguntava à SEFAZ, e a dúvida não acabava.

**Perguntar não pede cartão.** A pergunta usa o certificado, o termo e o serviço autorizado, como qualquer consulta. No conector, o pedido que só pergunta leva `so_pergunta`; o cofre dispensa o cartão nele, e só nele, e só se houver um envio em dúvida daquela nota. Assinar e enviar continuam exigindo o cartão válido. O cartão do envio vai citado: se a SEFAZ mostra o evento, ele fica gasto.

| A SEFAZ responde | O que acontece |
| --- | --- |
| Está lá | Conclui. Nada sai de novo |
| Não está, a aprovação vale e o prazo não passou | `rotina.reprocessar` e a retomada enviam com a aprovação que já existe |
| Não está, e a aprovação não vale ou o prazo passou | Para e diz por quê. A dúvida continua até alguém afirmar que não entrou (`confirmo_que_nao_saiu`); aí acaba, um aviso diz que nada foi enviado, e a nota aceita outro pedido, se ainda houver prazo |
| Lá está outra conclusiva, e a nossa não | Para. O aviso urgente diz qual é e a data. Só sai se uma pessoa mandar, com `recusa_vista` |
| A nossa está lá, e outra depois dela | Conclui. As duas entram na nota, que fica com a última, e um aviso urgente diz isso |
| Não respondeu | Volta à lista de parados, em dúvida. Pergunta de novo no dia seguinte |

"Não está" nunca encerra a dúvida sozinho: a SEFAZ do estado pode demorar a mostrar o evento.

**Quem pergunta:**

- `rotina.reprocessar` e a retomada da execução.
- O pedido novo da mesma nota, que continua recusado com `MANIFESTACAO_EM_DUVIDA`. Ele só pergunta: quem pede o ato contrário não quer que o primeiro saia outra vez.
- A ronda, todo dia.
- O motor, por `consultar(metodo, chave, { escritorio_id })`: o resultado, `null` ("perguntei, e lá não aparece" ou "nada saiu"), ou erro quando não conseguiu perguntar.

A resposta da SEFAZ vale por dez minutos para quem só pergunta: consulta repetida é consumo indevido. Para enviar de novo, o "não aparece" só vale por um minuto. Quem pede nesse intervalo recebe a mesma resposta, com a hora dela. A pergunta que ficou sem resposta não conta. Enquanto a pergunta automática está na fila, o envio continua na lista de parados e aceita a resposta da pessoa. No instante em que ela está sendo feita, `rotina.reprocessar` responde `PERGUNTANDO`.

**De quem é o recibo.** Cada envio grava, antes de sair, o digest da assinatura do evento, o cartão e a justificativa (`conexao_execucao.saidas`). A SEFAZ devolve o evento com a mesma assinatura, na consulta e na distribuição, e é por ela que se sabe qual envio chegou. O resultado de `executar` e de `consultar` traz:

- `envio: { cartao_id }`: chegou o envio daquele cartão, que pode ser um pedido anterior;
- `envio: { cartao_id: null }`: o evento é de fora da Heild;
- sem `envio`: não se sabe. A SEFAZ não disse qual é (o 573, "já registrado"), ou o envio é de antes desta migração. Quando o evento chega pela captura, o recibo é corrigido.

`outras` traz as conclusivas de outro tipo que também estão lá.

Se o que está registrado não é o do último pedido, um aviso diz de onde veio e, se for outra, a justificativa que vale.

## Sem fonte oficial, a confirmar no ensaio

Os três conectores abaixo ficam **desligados** até o id entrar em `HEILD_CONECTORES_CONFIRMADOS`. Antes disso, a ferramenta responde `AGUARDANDO_ENSAIO` com o motivo, e nada sai. Depois, o que esperava anda sozinho.

| Conector | O que falta confirmar | De onde veio |
| --- | --- | --- |
| `cte_distribuicao` | A primeira chamada real | Pedido e resposta já conferidos com o XSD e a NT 2015.002. Proposta: deixar desligado até o ensaio, porque o pedido estava errado até aqui; a coordenação decide |
| `adn_nfse` | API de distribuição para contribuintes | O manual da API respondeu 401; formato de bibliotecas públicas. O manual para municípios (v2.1, 23/11/2026) confirma lote de 50, ordem por NSU e espera de uma hora |
| `serpro_cnpj` | Formato da resposta e preços (65,91, 86,83 e 117,17 centavos) | De conhecimento; conferir no contrato |

Também a conferir: se a consulta de protocolo devolve o evento com a assinatura que foi enviada (o leiaute diz que sim, e disso depende saber de quem é o recibo; sem ela, o resultado sai sem `envio`); se o destinatário recebe pela distribuição o evento que ele mesmo enviou (o simulador supõe que sim, e disso depende a dúvida se resolver sozinha); e se a SEFAZ da UF devolve a manifestação na consulta de protocolo feita com o certificado do destinatário, e em quanto tempo ela chega do Ambiente Nacional. Se não devolver, o envio em dúvida repete o mesmo evento, sem efeito duplo; a pergunta antes do primeiro envio não protege; e o protocolo informado por uma pessoa fica à vista até a distribuição trazer o evento.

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
7. **A API tem uma conexão própria para os conectores** (até 4 por instância). A validade não depende mais dela: as guardas aceitam data em texto e recusam o que não entendem. Ela fica porque a captura e as listas ainda leem datas como `Date`. **Dívida:** o certo é a conexão comum devolver datas de um jeito só, e esta sair.
8. **O segundo escritório com o mesmo CNPJ é tratado como outro sistema.** A captura dele pausa e pergunta, em vez de disputar a fila.

## Arquivos compartilhados que mudaram

- `servidor/src/b2.ts`: procedimento e extensões novas; `ligarProcessos` também devolve `conectores`.
- `servidor/src/app.ts`: uma rota, `POST /v1/webhooks/{conector}/{chave}` (em `webhooks.ts`), e a chave dela fora do log. O 404 responde o mesmo corpo de antes.
- `servidor/src/servidor.ts` e `servidor/src/banco/data-api.ts` (novo): na partida, a API confere que a Data API está desligada. Só com projeto e chave de serviço configurados e fora da demonstração; se ela não responder, ou o banco do projeto estiver fora, avisa e segue.
- `servidor/src/banco/pg.ts` (o papel de escrita de cada conexão) e `servidor/src/limites.ts` (dois limites).
- `servidor/src/config.ts` (`exigirSegredos`) e `servidor/src/executor/aprovacao.ts`: a chave privada do selo e a assinatura da decisão.
- `app/src/nucleo/permissoes/regras-leitura.ts`: as 16 tabelas.
- `servidor/src/config.ts`, `servidor/src/banco/migrar.ts` e `aplicar-projeto.ts`: os logins do worker, do cofre e do depósito (`logins.ts`, novo). O da API não muda.
- `pacotes/processos/src/banco.ts`, `fila.ts` e `index.ts`: papel de escrita por conexão, `comTls` e worker com o login dele (`publicado`). Sem a opção, o worker sobe como antes.
- `pacotes/processos/src/motor/motor.ts`: a conferência do cartão na hora de executar (A1), os dados que os validadores do cartão recebem, a conferência deles também ao aprovar (N2), a conferência das versões publicadas, o texto de envio em andamento e o selo. O conector recebe também a `execucao_id`, e o erro definitivo só solta o envio que ainda é da própria execução, e prende a execução antes do envio, na mesma ordem de quem desiste. `motor/definicao.ts`: o passo determinístico recebe `eventos`.
- `pacotes/processos/src/selo.ts` e `desistir.ts`, novos.
- Funções do Timesheet redefinidas na migração: `marcar_timesheet_pendente`, `marcar_dia_da_sessao` e `recusar_competencia_fechada` (em "Junção com o backend").
- Função `public.escritorio_atual()`, redefinida na migração: mesma regra e mesmo resultado, sem passar pelo esquema `auth`. Sem isso o cofre teria de herdar de `authenticated`, que lê todas as tabelas.
- `pacotes/processos/src/eventos.ts`: `visivel` e `despachar`, opcionais. O padrão não muda.
- `pacotes/processos/src/ferramentas.ts` e `index.ts`: o erro de ferramenta repetida diz quais são os dois pacotes. `servidor/src/b2.ts` faz a mesma conferência nas definições da API.
- `pacotes/processos/scripts/worker.ts`, `pacotes/integrantes/scripts/worker.ts` e os `vitest.config.ts` de `processos`, `integrantes` e `servidor`: `HEILD_WORKER_LOCAL`. O comando do worker em `docs/backend/IMPLEMENTACAO.md` também precisa dela.
- `app/scripts/api-tela-apoio.ts`: uma opção, `selo: { publicas: 'dispensado' }`, porque o worker de apoio da suíte da tela não sobe mais sem dizer isso.
- `package.json`, `package-lock.json`, `servidor/package.json`, `servidor/tsconfig.json`, `servidor/vitest.config.ts`, `.gitignore`, `.github/workflows/backend.yml`. `backend-nuvem.yml`: sorteia a chave privada do selo a cada rodada.
- Testes: `servidor/test/cartao-assinatura.test.ts` e `config.test.ts` (a chave privada na partida); no motor, `selo.test.ts` e `desistir.test.ts`, novos; no MCP, `ponta-a-ponta.test.ts` (a chave do selo).
- No PR seguinte ao #65: nenhum além da migração nova, em `app/supabase/migrations`.
- `servidor/contratos/*`: gerado. 31 ferramentas novas, nenhuma das 89 anteriores mudou.

## Encaixe com as outras frentes

- **E2 (documentos):** `conectoresDeNotas({ depositar })` entrega o XML original para guardar. Até lá, ele fica em `conexao_item` e `documento_id` fica nulo.
- **Tela de conectores:** `rotina.reprocessar` pode responder `PERGUNTANDO`: pedir para tentar em um minuto. Ao repetir um envio recusado, mostrar o texto da recusa e mandar o `codigo_externo` dela em `recusa_vista`.
- **App do cliente:** ao revogar, dizer o que mais saiu (`tambem_revogadas`). E mostrar o aceite da manifestação conclusiva em separado, com o texto de `credencial.listar_minhas`.
- **Conectores novos:** definir com `definirConector`, sempre com `a_confirmar`, e somar à lista de `extensaoConectores` no worker, em `b2.ts` e em `servidor/src/cofre/servico.ts` (a lista de hosts do cofre sai dali).
- **Dados abertos (#59):** `extensaoNotas({ fonte_aberta })` responde à consulta de CNPJ antes da fonte paga, com `portaCnpjAberto` ligada na API e no worker. `cadastro.consultar_cnpj` fica aqui, por decisão da coordenação. Se dois pacotes registrarem o mesmo nome, a API não sobe e o CI falha, dizendo quais são.
- **Eventos para reagir:** `captura.documento.receber` (um por lote) e `nota.cancelar`.

## Ensaio real (o critério de pronto da F4)

**Antes de usar um A1 verdadeiro:**

- O par do selo sorteado: a chave privada só na API, a pública no worker e no cofre. `HEILD_WORKER_LOCAL` e `HEILD_COFRE_LOCAL` ausentes.
- A condição do piloto para a manifestação conclusiva (a saída da que ficou em dúvida) está cumprida: "A dúvida pergunta à SEFAZ".
- TLS nas conexões do worker e da publicação, com o banco fora da máquina.
- `HEILD_DEMONSTRACAO=0`, Data API desligada e a política do bucket exigindo `If-None-Match`.
- O ensaio nesta ordem: só a captura; depois a ciência; a conclusiva por último, numa nota que o cliente de fato queira manifestar.

Precisa de: um cliente de cada escritório do piloto que aceite, o A1 de cada um, o cofre com KMS e S3, e acesso à produção restrita do ADN.

1. Aplicar a migração em homologação com as senhas dos quatro logins, rodar `npm run publicar -w @heild/notas` com o dono do banco e subir cofre, worker e API com as variáveis acima. Usar o banco de homologação, nunca o cofre de desenvolvimento, para A1 verdadeiro.
2. Perguntar ao cliente se outro sistema (ERP, contador anterior) busca as notas pelo CNPJ dele, e responder isso no vínculo. A SEFAZ conta por CNPJ: dois sistemas juntos levam ao bloqueio de uma hora (656). Começar por quem responde "não".
3. Pôr em `HEILD_CONECTORES_CONFIRMADOS`, só em homologação, o conector que vai ser ensaiado. NFS-e primeiro na produção restrita: antes de vincular o certificado, chamar `conector.habilitar` com `{ conector: 'adn_nfse', ambiente: 'teste', aceita_termo: true }`. O ensaio fica no banco de homologação. Em produção, a conexão é outra: depois de trazer documentos, a de teste não troca de ambiente.
4. Enviar o A1 e aceitar o termo só com `captura`. Com o arquivo das autoridades da ICP-Brasil em `HEILD_ICP_CADEIA`, conferir que o A1 verdadeiro é aceito. Sem `manifestacao_ciencia`, nada é escrito na SEFAZ.
5. Esperar a fila esvaziar: `captura.saude` em `ok`. A SEFAZ guarda 90 dias; escolher um mês fechado dentro deles.
6. A pessoa baixa do portal os XML do mês, ou a lista de chaves em CSV, numa pasta.
7. Comparar:

   ```bash
   DATABASE_URL=... npm run ensaio -w @heild/notas -- --escritorio ID --cliente ID --competencia 2026-11 --portal PASTA
   ```

   O script só lê. Mostra o que falta aqui, o que sobra, valor ou situação diferente e notas só em resumo. Sai com 0 quando tudo confere.
8. Com a leitura conferida, autorizar a ciência num cliente e ver o resumo virar nota completa. Ver também se o evento enviado volta pela distribuição.
9. Comparar a resposta de cada serviço com o que o conector espera. Bateu: o id entra em `HEILD_CONECTORES_CONFIRMADOS` de produção. Não bateu: corrigir antes.
10. Por último, uma manifestação conclusiva, com o cartão, numa nota que o cliente queira manifestar. Ver o protocolo na consulta da SEFAZ da UF e o evento voltando pela distribuição.
11. Revogar o certificado ao fim, se o cliente não for seguir. O arquivo é apagado sete dias depois.

## O que falta

- No motor (BE-MCP): a execução cuja aprovação deixou de valer só pergunta, pela porta `consultar` daqui, e conclui se o envio chegou. Enquanto isso não entra, a nota se resolve, mas a execução parada continua `falhou`. Junto vai o caso de dois atos no mesmo cartão que param no meio.
- Declarar `esperar_ate` no passo da manifestação (fim do 90º dia, em Brasília), para insistir enquanto a SEFAZ do estado está fora do ar. O motor já aceita, desde o #86. Fica para depois da BE-MCP, por dois motivos. O motor trata `INDISPONIVEL` como "nada saiu", e aqui ele também é a resposta que se perdeu: a primeira pergunta passaria de segundos para cinco minutos. E, com o prazo vencido, ele diria "Nada foi enviado" de um envio em dúvida.
- O ensaio real, e com ele a confirmação do CT-e, do ADN e do SERPRO.
- Aprovar o texto do aceite da manifestação conclusiva que o cliente dá no app (`ACEITE_CONCLUSIVA`, em `conectores/src/ferramentas.ts`). É proposta nossa.
- Retificar a manifestação. A NT 2020.001 aceita duas de cada tipo e vale a última; aqui, depois da primeira conclusiva, a ferramenta recusa a segunda.
- A lacuna que passar dos 90 dias que a SEFAZ guarda é encerrada como perdida. `captura.saude` diz a data e a completude acusa os meses atingidos; falta uma importação de XML para completá-los.
- Trocar os XSD da distribuição do CT-e e da NFS-e de produção quando saírem com letra no CNPJ.
- Baixar as autoridades da ICP-Brasil do repositório oficial para `HEILD_ICP_CADEIA`, e definir quem atualiza o arquivo. A revogação (LCR/OCSP) não é conferida no depósito; o órgão a confere no uso.
- Do catálogo de Notas, não entraram: emissão de NFS-e, registro de NFS-e municipal, pacote de guarda, conferência de entrada e envio ao sistema contábil.
- Conferir no site do CONFAZ o texto do Ajuste SINIEF 14/26, se o prazo se estende em feriado, e levantar os estados com prazo menor de manifestação.
- Infra (CDK) do cofre: os papéis da tabela acima, bucket e grupo de segurança. A porta interna precisa de TLS se sair da rede privada.
