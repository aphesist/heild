# BE-E4B: agente local

A parte da E4 que serve o escritório com servidor próprio: os arquivos ficam onde estão e a
Heild guarda índice, texto e miniaturas. Desenho: `docs/planos/apis/ARMAZENAMENTO.md`, seção 3.

## Ainda não instalar em escritório nenhum

A segunda revisão de segurança liberou integrar no `backend`, mas **não instalar**. Os itens
dela [anteriores à primeira instalação](#antes-da-primeira-instalação-segunda-revisão) e os da
[terceira revisão](#terceira-revisão) e das [sobras dela](#sobras-da-terceira-revisão) foram
tratados; a última rodada ainda não foi revista.
Falta, antes de instalar:

- **Gerar a chave de publicação** (`heild-assinar chave`) e compilar com ela o programa que vai
  ser instalado. Ela vai dentro do programa: o que for instalado sem chave não se atualiza.
- Este ensaio num Windows de verdade.

O CI roda os testes de unidade e instala, reinstala e remove o serviço num Windows Server 2025,
**sem vínculo**. Antes do piloto, num Windows do tipo do escritório:

1. **Permissão efetiva da conta** `NT SERVICE\HeildAgente`. Ela também é `Users` e
   `Authenticated Users`: lê o que esses grupos leem. O que prende o agente às pastas é o
   próprio agente, não o sistema operacional. Conferir também que ela só **lê** o `config.json`.
2. **Pasta criada antes** em `C:\ProgramData\Heild`, por um usuário comum (a pasta `Heild`,
   `Agente`, `versoes`, um arquivo seu, uma junção, um handle aberto): a instalação tem de
   recusar.
3. **Parar e reinstalar** o serviço com um envio grande em andamento.
4. **Proxy** do escritório (o do sistema, o com autenticação, o que corta WebSocket).
5. **Caminhos de rede** (`\\servidor\pasta`, o UNC para a própria máquina, unidade mapeada).
6. **Privilégios efetivos** do serviço (o registro dele diz quais são ao subir).
7. **NAS desligado** com o serviço rodando, e no arranque com várias pastas.
8. **Uma atualização completa**, do `heild-assinar` à versão nova conectada.
9. **Plantados pela conta do serviço:** link físico em `versoes`; junção criada entre a
   conferência e o `icacls`, com o serviço vivo.
10. `ProgramData` e `SystemRoot` vêm do ambiente: conferir o que acontece com eles trocados.
11. **PowerShell 5.1** com `-PastaPermitida "D:\Meus Arquivos\"` (a barra no fim pode embaralhar
    os argumentos).

Nada foi aplicado em nuvem. Em Windows, o programa só rodou no CI (`.github/workflows/agente.yml`,
Windows Server 2025): testes de unidade, inclusive junção, DPAPI e permissões da pasta de dados,
e instalação e remoção do serviço. **O ponta a ponta (vincular, indexar, buscar) só rodou em
Linux.**

## O que foi feito

### Agente (`agente/`, Go)

| Parte | Como ficou |
| --- | --- |
| Serviço | Windows (início automático, reinício em falha, conta `NT SERVICE\HeildAgente`) e Linux (systemd, usuário `heild-agente`, unidade endurecida, teto de CPU e memória) |
| Rede | Só saída: HTTPS e WebSocket, com espera longa onde o proxy não deixa. Proxy da configuração, do ambiente ou do sistema. Nenhuma porta aberta |
| Credencial | Par Ed25519 gerado na máquina (0600; no Windows, DPAPI), código de uso único. **Cada pedido é assinado** (método, caminho, hash do corpo, hora e número de uso único); não há token reutilizável. No vínculo o servidor entrega um selo sobre a chave pública: pedido sem selo, fora da hora (±5 min) ou mal assinado é recusado sem consultar o banco |
| Índice | Varredura a cada 15 min (fonte da verdade), observação de pastas como dica, SHA-256, movido ou renomeado mantém o id, fila persistente que sobrevive a queda |
| Busca e gravação | Sob demanda, por URL pré-assinada, só para o servidor e os hosts fixados no vínculo; gravação só em pasta de gravação (a da tela **e** o teto local), só tipos de documento, sem sobrescrever (sufixo ` (2)`) |
| Limites | Disco 40 MiB/s, envio 10 MiB/s (configuráveis), prioridade baixa, 100 MB por transferência; hash até 4 GiB, 10 min por arquivo e 20 min por varredura de cada pasta |
| Nada fora das pastas | `os.Root`, recusa de link e junção em qualquer trecho, pastas do sistema e a do próprio agente recusadas, lista de pastas **obrigatória, declarada na própria máquina** (`--pasta-permitida`), presa à identidade da pasta (volume e id) e guardada em arquivo que a conta do serviço não escreve: o servidor nunca a amplia |
| Atualização | Manifesto assinado (Ed25519) com a chave pública gravada no build; canais estável e piloto, etapas por percentual, sem voltar versão; um supervisor troca, espera conectar em 5 min e volta atrás |

### Lado do servidor (`pacotes/agente-servidor`)

Rotas `/v1/agentes/{vinculo,canal,comandos,indice,saude,atualizacao}`, ferramentas
`agente.gerar_codigo`, `agente.revogar` e `agente.saude`, a função `repassarPastas`,
migração `20261222120000_e4b_agente.sql` (RLS forçado) e o conector `agente_local`, que
implementa o contrato de armazenamento da BE-E2 (`@heild/arquivos/contrato`).

## Compilar

Go 1.27.5 ou mais novo.

```bash
cd agente
VERSAO=1.0.0 HEILD_CHAVE_ATUALIZACAO=<chave pública> ./empacotamento/construir.sh
```

Saem em `agente/dist`: binários estáticos de Windows e Linux (amd64 e arm64), `.zip`,
`.tar.gz`, `.deb` e `SHA256SUMS`. Sem `HEILD_CHAVE_ATUALIZACAO`, o build não se atualiza.

### Assinatura de código (falta o certificado)

`HEILD_ASSINATURA_CMD` é um programa que recebe cada arquivo e o assina no lugar;
`empacotamento/assinar-exemplo.sh` é o modelo (Authenticode com o certificado em token ou HSM;
`dpkg-sig` para o `.deb`), ainda não testado com certificado. Para publicar, use
`HEILD_EXIGIR_ASSINATURA=1`, que falha sem assinatura.

### Publicar uma atualização

```bash
go run ./cmd/heild-assinar chave --saida /fora/do/repositorio/chave   # uma vez, pelo dono
go run ./cmd/heild-assinar manifesto --chave /fora/.../chave --confia <pública do 1º build> \
  --versao 1.0.1 --canal piloto --pasta $HEILD_AGENTE_ATUALIZACOES/piloto \
  linux-amd64=... windows-amd64=...
```

`--confia` é obrigatória: se não houver caminho dela até a chave que assina, nada é publicado.

Compile com o `construir.sh` e o mesmo número: o `heild-assinar` lê a versão gravada no
programa e recusa publicar um binário que se diga de outra (o agente o aplicaria sem sair da
versão antiga). O agente também não aplica de novo a versão que já aplicou.

Etapas: `etapas.json` na pasta do canal (`{"percentual": 10}`).

## Instalar no escritório

1. Administrador gera o código (`agente.gerar_codigo`; vale 1 h, um uso).
2. No servidor dos arquivos:
   - **Windows** (PowerShell como Administrador): `.\instalar.ps1 -Servidor https://api... -Codigo XXXX-XXXX -PastaPermitida D:\Contabilidade`
   - **Linux**: `sudo ./instalar.sh https://api... XXXX-XXXX --pasta-permitida /srv/contabilidade`
3. Dar **leitura** à conta do serviço nas pastas, e gravação só em `Heild/Recebidos`
   (o `instalar` mostra o comando de `icacls` ou `setfacl`).
4. Na tela de Armazenamento, configurar as pastas. Chegam ao agente por `repassarPastas`
   (depende do gancho da BE-E2; ver "O que falta").

`--pasta-permitida` é obrigatório (pode repetir). Ficam gravados no `config.json` o caminho
real e a identidade de cada pasta; só o que estiver dentro é lido ou gravado, mesmo que o
servidor peça outra coisa, e sem a lista o agente não sobe. Outro disco ou outra pasta no
mesmo lugar não vale: é preciso declarar de novo.

Para ver ou mudar (administrador; o serviço percebe sozinho):

```bash
agente-heild pastas                                   # mostra os limites deste computador
agente-heild pastas --pasta-permitida /srv/contab     # troca a lista de pastas
agente-heild pastas --pasta-de-gravacao Heild         # onde pode gravar (padrão: Heild)
agente-heild pastas --host-arquivo balde.s3.sa-east-1.amazonaws.com
```

O `config.json` é do root (Linux) ou de Administradores (Windows) e o serviço só o lê; se o
dono for outro, ou se mais alguém puder gravar nele, o serviço não sobe. Quem editar na mão
precisa manter o dono e a permissão. `instalar`, `pastas` e `vincular` também não leem um
`config.json` que não seja do administrador: pare o serviço, apague-o e vincule de novo.

No Linux, instalado, `/var/lib/heild-agente` é `root:heild-agente` com o bit *sticky* (1770): o
serviço cria e troca o que é dele e não apaga nem substitui um `config.json` do root **que já
exista**. Onde não existe, ele pode criar um, que ninguém aceita: apague-o e vincule de novo,
**parando o serviço antes** (`sudo systemctl stop heild-agente`). O `instalar` para o serviço
enquanto refaz a pasta, e `pastas` recusa uma pasta que o `instalar` ainda não fechou. No
Windows, `vincular` para o serviço enquanto refaz a pasta de dados e o religa no fim; se não
conseguir, avisa.

Só se gravam documentos, dados fiscais e imagens (PDF, XML, TXT, CSV, JSON, RTF, DOC/X, ODT,
XLS/X, ODS, imagens, OFX, OFC, QIF, REC, DEC, DBK, P7S, ZIP). Outro tipo é recusado; a lista
está em `agente/interno/raizes/nomes.go`.

**Agente vinculado por uma versão anterior a esta:** a lista antiga (só o texto do caminho) não
vale mais. Na atualização ele para de falar com o servidor até alguém rodar `pastas
--pasta-permitida`, e como o protocolo de credencial mudou, precisa ser vinculado de novo.
Nenhum agente foi instalado em escritório até aqui.

**Pergunta para o dono: qual é o sistema do servidor do escritório?** (Windows Server, Linux ou
um NAS, e qual.) Se for NAS, a imagem de contêiner precisa vir antes do piloto.

Se os arquivos estiverem **noutra máquina** (`\\servidor\pasta`), a conta virtual do Windows
só alcança a rede como a conta do computador (e não alcança nada em grupo de trabalho): instale
no servidor que guarda os arquivos. **Não troque a conta do serviço:** a pasta de dados só
libera `NT SERVICE\HeildAgente`, e com outra conta o programa não confere o `config.json`.
Unidade mapeada (`Z:`) não existe para serviço.

## Variáveis da API

| Variável | Para quê |
| --- | --- |
| `HEILD_SEGREDO_AGENTE` | Deriva os códigos de instalação e o selo dos dispositivos; 32 caracteres ou mais; obrigatória fora da demonstração. **Trocar desliga todos os agentes** (vincular de novo). Na demonstração, sem ela o valor é sorteado a cada subida e os vínculos caducam |
| `HEILD_AGENTE_HOSTS_DE_ARQUIVO` | Para onde o agente pode mandar e de onde pode baixar arquivo além da API (`host` ou `host:porta`, separados por vírgula): o balde do armazenamento. Entra no agente no vínculo |
| `HEILD_AGENTE_ATUALIZACOES` | Pasta com as versões assinadas (`<canal>/manifesto.json`, `.sig`, programas); sem ela, não há atualização |
| `HEILD_LIMITE_AGENTE_VINCULO`, `HEILD_LIMITE_AGENTE`, `HEILD_LIMITE_AGENTE_ENDERECO` | Chamadas por minuto (10 vínculos por IP, 1200 por dispositivo, 6000 **recusas** por IP) |

No agente, `HEILD_AGENTE_DADOS` muda a pasta de dados.

## Testar

```bash
cd agente && go test -race ./...           # unidade
npm run test:e4b                           # programa de verdade contra a API e o Postgres local
HEILD_E4B_ARQUIVOS=50000 npm run test:e4b  # mesma coisa, em escala
```

A integração cobre: vínculo e reuso de código, índice com queda no meio, nomes com acento e em
Latin-1, caminho longo, arquivo grande, envio cortado, rede que cai, proxy sem WebSocket,
arquivo que muda durante a leitura, novo, alterado, movido e removido, tentativas de sair da
pasta (pela tela e por comando forjado), gravação, atualização assinada, recusada e revertida,
revogação e isolamento entre escritórios. O armazenamento de objetos é um servidor HTTP de
teste no lugar do S3.

## Medidas

Contêiner de 4 vCPU, 50.000 arquivos fictícios, tudo na mesma máquina (sem rede de verdade):

| O quê | Tempo |
| --- | ---: |
| Índice completo, com o processo morto e a rede cortada no começo | 10 s |
| Busca sob demanda de 300 KiB | 0,07 s |
| Busca sob demanda de 45 MiB | 4,4 s (4,8 s com o envio cortado no meio) |
| Busca logo depois de a rede cair | 1,3 s |
| Busca por espera longa (sem WebSocket) | 0,08 s |
| Novo, alterado, movido e removido refletidos (varredura encurtada no teste) | 3,6 s |
| Revogação percebida pelo agente | 0,1 s |

O critério de **busca abaixo de 10 s** depende da rede do escritório: um arquivo de 50 MB
precisa de uns 40 Mbps de envio. Medir no piloto, junto com a primeira varredura (arquivos
grandes de verdade e disco do escritório são mais lentos que os do teste).

O teste registra esses tempos e não reprova por eles: máquina carregada não é defeito. O que ele
espera é o acontecimento (o evento na trilha, a varredura seguinte, o agente dizer que parou), e
o aviso de revogação empurrado pelo canal é provado em `rotas.test.ts`.

## Desvios do desenho e decisões (propostas)

- **Contrato da BE-E2:** este branch traz o `contrato.ts` de `be-e2-arquivos` (commit `615c162`,
  atualizado com o `credencial_ref` de `d0cbfee`). Integrar a
  BE-E2 antes, ou junto.
- O canal só leva mensagens do servidor ao agente; resultados, índice e saúde vão por HTTPS.
- O agente não envia arquivo por conta própria: a API pede quando vai processar. O filtro de
  tipos processáveis (3.2) fica no servidor.
- Código de instalação vale **1 h**, um uso (confirmado pela coordenação); o wireframe mostra
  15 min e a trilha dele vai ajustar.
- `registrarFerramentaTipada` passou a aceitar também ferramenta de leitura.
- O agente recusa pastas do sistema e exige a lista local de pastas (decisão da coordenação).
- Arquivo alterado há menos de 2 min entra no índice sem hash e ganha o hash depois
  (`assentar_segundos`). Cobre disco com data grosseira (FAT, SMB), em que o hash lido logo
  poderia ser de uma mistura.
- O destino dos arquivos fica preso ao host, não ao balde: quem controlar o servidor ainda pode
  apontar para outro balde se o host fixado for o endereço global do S3. Fixe o host do balde
  (`<balde>.s3.<região>.amazonaws.com`).
- A conferência de IP interno não vale quando o proxy do escritório resolve um nome que a
  máquina não resolve; a lista de hosts continua valendo.
- O canal de atualização (estável ou piloto) se escolhe ao gerar o código.
- Se a maior parte dos arquivos sumir junto com o disco em que estava, ou a pasta ficar vazia,
  nada é dado como removido (disco ou compartilhamento desmontado). Uma pasta esvaziada de
  propósito continua no índice até voltar a ter arquivo.
- Versão nova que não conecta em 5 min volta e é tentada de novo mais tarde (6 h, 12 h); na
  terceira vez é recusada. A que cai ou trava 4 vezes em uma hora é recusada.

### Trocar a chave de publicação

A chave pública vai dentro do programa instalado. Para trocar, a chave **antiga** declara a
nova, e a declaração passa a ir dentro de todo manifesto:

```bash
go run ./cmd/heild-assinar chave --saida /fora/do/repositorio/chave-nova
go run ./cmd/heild-assinar rotacao --chave /fora/.../chave-antiga --nova <pública nova> --saida elo.json
go run ./cmd/heild-assinar manifesto --chave /fora/.../chave-nova \
  --confia <pública do 1º build> --cadeia elo.json ...
```

Compile as versões seguintes com a chave nova em `HEILD_CHAVE_ATUALIZACAO`. Quem ficou
desligado chega lá pela cadeia (guarde os `elo.json`: numa segunda troca vão os dois, na
ordem, até 8). `--confia` continua sendo a primeira chave, e o `heild-assinar` recusa cadeia a
que falte um elo, fora de ordem ou assinada por outra chave.

**A troca não revoga a antiga.** O programa instalado, que é quem confere antes de executar,
aceita o que ela assinar para sempre; só o agente já atualizado, ao baixar, passa a recusar.
Chave vazada ou perdida sem sucessora declarada se resolve **reinstalando**. Guardar fora de
máquina ligada à internet, com cópia.

### Tabelas: todas só do servidor

Nenhuma das cinco vai ao navegador (`sincronizar`, SSE, leitura genérica) nem aceita escrita
genérica. Na BE-SYNC, entram em `TABELAS_DO_SERVIDOR` (`regras-leitura.ts`):

| Tabela | Motivo |
| --- | --- |
| `dispositivo_agente` | agente: servidor vinculado e pastas autorizadas; lida por `agente.saude` |
| `codigo_agente` | agente: código de instalação (só o HMAC) |
| `agente_arquivo` | agente: índice dos arquivos, lido pelo conector de armazenamento |
| `agente_comando` | agente: fila de pedidos, **com o endereço temporário do arquivo** |
| `agente_nonce` | agente: número de uso único dos pedidos |

### Arquivos compartilhados que receberam acréscimo

`package.json` (typecheck, lint, `test:e4b`), `package-lock.json`, `servidor/package.json`,
`servidor/tsconfig.json`, `servidor/vitest.config.ts`, `servidor/src/app.ts` (liga o plugin e
mostra o código gerado), `servidor/src/contratos.ts`, `servidor/contratos/*.json` (gerados),
`pacotes/dominio/src/ferramentas.ts` (tipo do parâmetro) e o novo `servidor/src/agente.ts`.

## Revisão de segurança da coordenação

"Commit" sem indicação é o `f298189`, o das correções desta revisão.

| Achado | O que foi feito | Teste |
| --- | --- | --- |
| 1 (alta) lista local | Obrigatória (commit `e98cc39`) | `pastas_obrigatorias_test.go` |
| 2 (alta) PUT/GET para qualquer URL | Host preso à lista fixada no vínculo; endereço interno recusado depois do DNS; só `Content-Type`, `If-None-Match` e `x-amz-*`; sem redirecionamento | `cliente/destino_test.go`, `TestBuscar` |
| 3 versão que não conecta em laço | Recuo de 6 h e 12 h; recusada na terceira | `TestNaoConectarNoPrazoNaoRepeteParaSempre` |
| 4 `gravar` aceita qualquer extensão | Lista de tipos permitidos, sem dupla extensão executável, sem controle ou direção no nome | `TestNomesQueSeGravam`, `TestGravar` |
| 5 arquivo instável lido a cada varredura | Recente não é lido; instável ou lento entra sem hash com recuo; prazo por arquivo e por varredura | `TestAdiaArquivoFrescoEEspacaOInstavel`, `TestPrazosDeLeitura` |
| 6 limite por IP antes de autenticar | Selo, hora e assinatura antes do banco; balde por IP só conta recusa; por dispositivo depois. Proxy confiável: `HEILD_PROXIES_CONFIAVEIS` (PR #58), nada próprio | `anonimo.test.ts` |
| 7 token reutilizável | Assinatura por pedido e número de uso único no banco (`agente_nonce`), vale em qualquer réplica | `rotas.test.ts`, `identidade_test.go` |
| 8 reinstalação deixa sem serviço | Copia antes; espera parar com prazo; troca atômica; o serviço é atualizado, não apagado | passo do CI no Windows (reinstala por cima) |
| 9 canal vem do servidor | Fixado no vínculo ou por `--canal` | `TestLimitesDeclarados`, `TestProcurarRecusaOQueNaoDeve` |
| 10 `rc10` < `rc9` | Números comparados como números | `TestNaoVoltaVersao` |
| 11 `construir.sh` aceita chave ruim | Valida o formato; publicar exige a chave; troca de chave em M2 | `TestConstruirRecusaChaveRuim` |
| 12 permissões largas no Linux | `UMask=0027`; pasta e arquivo novos seguem a pasta de cima, sem escrita para todos | `TestPublicarNuncaSobrescreve`, `TestGravar` |
| 13 corrida entre conferir e criar | A pasta de destino é aberta como raiz própria e comparada com a conferida | `TestCorridaComLink` |
| 14 nomes sem normalizar na API | NFC no que se mostra, controle e direção recusados; a `chave` fica como o disco a tem; gravação tem de voltar na pasta pedida | `rotas.test.ts`, `anonimo.test.ts` |
| 15 cai a cada 6 min ou trava | Janela de 1 h para as quedas; batimento, e sem ele o agente é encerrado | `TestQuedaEspacadaTambemReverte`, `TestAgenteTravadoEEncerradoERevertido` |
| 16 nomes de arquivo no registro; ações por etiqueta | Erros sem caminho; ações do `agente.yml` fixadas por SHA | `TestErroSemNomeDeArquivo` |
| P1 pasta de dados criada antes | Recusa atalho ou junção em qualquer nível e, no Windows, o que outro usuário criou, inclusive a própria pasta e a mãe `Heild` (A1). **Não feito:** executar a versão nova de uma cópia em pasta só de administradores, porque quem troca de versão é o próprio serviço, sem esse direito; exigiria um segundo serviço privilegiado | `TestConteudoComAtalho`, `TestProtegerDadosRecusaJuncaoDentro` (CI Windows) |
| P2 conta tem mais acesso que o dito | Comentário e documento corrigidos; privilégios reduzidos a um (M1). A conta continua em `Users`: **não se nega nada no instalador** | ensaios 1 e 6 |
| P3 UNC para a própria máquina | Recusado, assim como compartilhamento `$` | `TestCaminhoDeRedeParaAPropriaMaquina` |
| P4 ponto ou espaço no fim | Não se abre nem se grava (pasta: o ponto sai) | `TestNomesQueSeGravam`, `raizes_windows_test.go` |
| P5 data grosseira e hash misturado | Assentamento de 2 min antes do hash | `TestAdiaArquivoFrescoEEspacaOInstavel` |
| P6 colisão de md5 | Índice único por SHA-256 (a migração ainda não foi aplicada em lugar nenhum) | `rotas.test.ts` |
| a) lista não revalidada | Cada entrada é conferida ao usar; `--substituir` sem pasta só reaproveita o que continua válido | `TestLimitesDeclarados`, `pastas_obrigatorias_test.go` |
| b) permissão pelo texto do caminho | Volume e id da pasta gravados e conferidos | `TestPermissaoEDaPastaENaoDoTexto` |
| c) `config.json` gravável pelo serviço | Dono root ou Administradores e serviço só lê; o serviço recusa outro dono ou outra escrita (M6) | `TestConfigTemDonoCerto`, `TestProtegerConfig` (CI Windows) |
| d) junção no lugar da pasta declarada | Coberto pela conferência da lista | `TestJuncaoNoLugarDaPastaDeclarada` (CI Windows) |
| teto local de gravação | `pastas_de_gravacao` na máquina (padrão `Heild`); vale a interseção com a tela | `TestGravar` |
| testes que faltavam | `Procurar`, laço de reversão, destino, corrida com link, junção, extensão, `cliente` e `buscar` | os acima |

## Segunda revisão

Veredito sobre `93ce80d`: pode integrar no `backend`, sem instalar em escritório. Corrigido
para integrar:

| Achado | O que foi feito | Teste |
| --- | --- | --- |
| M3 a mesma versão volta sem fim | `Procurar` compara também com a versão aplicada; o supervisor ignora pendente que não é posterior a ela; o `heild-assinar` lê a versão no binário e recusa a errada | `TestProcurarRecusaOQueNaoDeve`, `TestPendenteIgualAAplicadaEIgnorada`, `TestManifestoConfereAVersaoDoPrograma` |
| T1 teste do redirecionamento não provava nada | O destino responde e as chamadas são contadas | `TestRedirecionamentoNaoESeguido` |
| Documento dizia mais do que o código faz | Instalação sobre pasta existente, rotação de chave e `config.json` descritos como são | |

### Antes da primeira instalação (segunda revisão)

| Item | O que foi feito | Teste |
| --- | --- | --- |
| A1 (alta) pasta criada antes | `Heild` e `Agente` nascem já fechadas; se existem, são abertas sem seguir junção, o dono **e a lista de acesso** são conferidos antes de qualquer mudança e a nova é aplicada pelo identificador aberto | `dados_windows_test.go` (CI Windows) |
| M1 privilégios do serviço | Só `SeChangeNotifyPrivilege` | passos do CI no Windows (`sc qprivs` e o token do serviço rodando) |
| M2 rotação de chave | Cadeia de declarações assinadas, conferida a partir da chave do programa | `TestRotacaoDeChave`, `TestCadeiaQuebradaNaoEPublicada`, `TestAtualizaPelaChaveAntigaEPelaDeclarada` |
| M3, T1 | Já no PR anterior | |
| M4 NAS fora do ar | Pastas abertas fora da trava do batimento, todas juntas, com um prazo de 30 s; o batimento começa antes; uma chamada presa por pasta | `TestPastaQueNaoRespondeNaoTrava`, `TestPastasDesligadasEsperamJuntas`, `TestBatimentoAntesDasPastas` |
| M5 erro de leitura | O mesmo recuo do arquivo instável | `TestErroDeLeituraEspacaAsTentativas` |
| M6 escrita no `config.json` | Ver a [terceira revisão](#terceira-revisão), itens 1 e 2 | |
| B1 documento com macro | Marca da Web no que o agente grava (o Office abre protegido); onde o disco não a guarda, `.doc`, `.xls` e `.rtf` não são gravados | `TestGravarMarcaAOrigem`, `TestMarcarDaInternet` (CI Windows) |
| B2 leitura sem trilha | Evento `agente.arquivo.lido`, sem o endereço temporário | `integracao.test.ts` |
| B3 hosts do administrador | Ficam num vínculo novo com o mesmo servidor, como o canal | `TestVinculoNovoNaoTrocaOsHostsDoAdministrador` |
| B4 `-Substituir` | No `instalar.ps1`; o vínculo antigo é avisado, e se revoga na tela | |
| B5 parada demorada | O religamento é registrado antes da parada e espera o serviço parar | |
| B6 volume em XFS | UUID do sistema de arquivos | `TestGeometriaXFS` e `TestVolumeDoXFSEOUUID`: **não rodou num XFS de verdade** |
| B7 assinatura inválida | `instalar.ps1` recusa; sem assinatura, avisa | |
| B8 índice grande | O batimento não percorre o índice. **Continua** o mapa em memória na varredura (267 MiB com 1 milhão de arquivos) | |
| T2 | | `TestConfigSoltoNaoEUsado` |
| T3 | | `TestQuedaEspacadaTambemReverte`, no supervisor |
| T4 | | `TestDonoAceito` (CI Windows) |
| CI no Windows | Os testes do supervisor passam a rodar lá. **Continuam só no Linux** `raizes_test.go` e o ponta a ponta | |

## Terceira revisão

Sobre `1fac762`. M4 e M6 tinham fechado **em parte**.

| Achado | O que foi feito | Teste |
| --- | --- | --- |
| 1. M6 no Linux: o root dava o aval ao `config.json` escrito pelo serviço | A pasta de dados é do root, com *sticky*; como root, só se lê `config.json` do root, conferido no arquivo aberto | `TestLerSoDoAdministrador`, `TestPastaFechadaProtegeOConfig`, `TestComandosNaoPartemDoConfigDeOutro`, `TestHerdarDonoDeixaOConfig`, passo do CI no Linux |
| 2. M6 no Windows: janela ao gravar e no reset | O temporário nasce com a lista final, sem compartilhar; o `config.json` fica fora do `/setowner` e do `/reset`; o que outro pode gravar é recusado; `vincular` para o serviço | `TestTemporarioDoConfigNasceFechado`, `TestProtegerDadosRecusaConfigAberto` (CI Windows), `TestParaReabrir` |
| 3. M4 no arranque | Batimento antes de abrir as pastas, abertas em paralelo | ver M4 |
| 4. A1: pasta de dono confiável e lista frouxa | Recusada, sem mudar nada | `TestProtegerDadosRecusaPastaAberta` (CI Windows) |
| 5. M2: cadeia quebrada publicada sem aviso | `--confia` obrigatória, cada elo conferido; o documento diz que a troca não revoga | ver M2 |
| 7. B1 falhava aberto e em silêncio | Ver B1; o aviso vai na saúde do agente | ver B1 |
| 9. `garantirPasta` | Abre com `FILE_LIST_DIRECTORY` e confere o dono também na pasta recém-criada | `dados_windows_test.go` (CI Windows) |
| link físico na pasta de dados | No Windows, a instalação recusa arquivo com mais de um nome; no Linux isso depende de `fs.protected_hardlinks=1`, o padrão das distribuições | `TestProtegerDadosRecusaLinkFisico` (CI Windows) |

### Sobras da terceira revisão

A leitura do que entrou no #75 liberou e deixou estes itens, todos anteriores a qualquer
instalação em Linux.

| Achado | O que foi feito | Teste |
| --- | --- | --- |
| Sem `config.json`, o `instalar` fechava pelo caminho o que o serviço plantasse | Só se fecha arquivo que já é do root, pelo mesmo descritor em que foi conferido; o serviço para durante o `instalar`; `pastas` exige a pasta fechada | `TestProtegerSoOQueEDoAdministrador`, `TestPastaNaoFechadaERecusada`, passo do CI no Linux |
| `instalar` e `pastas` falhavam se um temporário sumisse | O que some é ignorado, temporário não muda de dono e o `config.json` é fechado antes | `TestHerdarDonoComOServicoTrabalhando` |
| Testes de root pulados no CI | Passo com `sudo`, que falha se algum for pulado; testes para o erro da marca na cópia e para `--cadeia` na linha de comando | `…ComoRoot`, `TestCopiaSemMarcaNaoFica`, `TestCadeiaQuebradaNaoEPublicada` |
| `vincular` podia deixar o serviço parado sem aviso | Ctrl+C cancela o pedido e o serviço é religado; falha ao religar é avisada | `TestInterromperOVinculoReligaOServico` |
| `--confia` com a própria chave nova publica sem cadeia | Avisa quando publica sem `--cadeia` | `TestCadeiaQuebradaNaoEPublicada` |

**Não feitos, baixos:**

- 6 (B7): `instalar.ps1` ainda só avisa quando o programa não tem assinatura e não confere quem
  assinou. Muda quando houver certificado: recusar `NotSigned` e comparar o signatário.
- 8: conta do serviço diferente da virtual não é suportada (ver "Instalar no escritório").

O que continua aberto, além do ensaio:

- B8: o mapa em memória na varredura.
- `raizes_test.go` e o ponta a ponta só rodam no Linux.
- A versão nova roda de uma pasta que a conta do serviço grava (P1).
- `sudo agente-heild rodar` numa instalação deixa arquivos do root na pasta de dados, que o
  serviço não substitui; `sudo agente-heild instalar` os devolve.

## O que falta

- **Do dono:** certificado de assinatura de código (OV) e a chave de publicação das
  atualizações (gerar com `heild-assinar chave`; guardar fora do repositório).
- **Windows de verdade:** vincular, indexar, buscar, gravar, atualizar, proxy e compartilhamento
  de rede num Windows Server do tipo do escritório (no CI o serviço sobe sem vínculo). Arquivos
  "sob demanda" de nuvem (OneDrive) podem ser ignorados pela varredura.
- MSI assinado, pacote `.rpm` e imagem de contêiner para NAS (há `.deb` e roteiros).
- **Encaixe com a BE-E2** (acertado com a coordenação e com ela: `raiz_armazenamento` é a fonte
  das pastas, com o mesmo id de raiz no agente; `armazenamento.raizes_definir` saiu). Feito
  aqui: o conector acha o agente por `credencial_ref` (o id do dispositivo) e grava só nos
  `gravaveis` recebidos. Falta, depois dos dois PRs:
  1. a BE-E2 criar o gancho em `armazenamento.configurar` que chame, na mesma transação,
     `repassarPastas(tx, { dispositivo_id, raizes: [{ id, localizacao, gravaveis }] })` com
     **todas** as raízes ativas da conexão (pasta pausada ou removida sai do índice). Sem o
     gancho, o agente não recebe pasta nenhuma: `agente.saude` mostra `estado: "vinculado, sem
     pastas repassadas"` e o agente avisa no log. `testes/gancho.test.ts` fica pulado enquanto
     ninguém fora do pacote chama `repassarPastas`, e passa a cobrar o repasse quando chamar (num
     ensaio com os dois branches juntos ele passou com um gancho certo e falhou com um que
     repassava só as pastas do pedido). Atenção, visto no ensaio: listar `raiz_armazenamento`
     dentro da ferramenta (`tx.ler`) dá erro 500, porque o executor ordena por `ordem` e a
     tabela não tem essa coluna; a BE-E2 precisa criá-la ou ler de outro jeito;
  2. chamar `ligarConectorDoAgente` na API e no processo de trabalho;
  3. ligar as URLs pré-assinadas do S3.
  Hoje é uma conexão por tipo por escritório: dois servidores no mesmo escritório pediriam
  mudança. Quem integrar por segundo resolve `package-lock.json`,
  `servidor/{package.json,src/app.ts,src/contratos.ts}` e refaz os contratos com
  `npm run contratos -w @heild/servidor`.
- O wireframe deixa escolher pastas que o agente encontrou; não há rota de sugestão de pastas.
- **Implantação atrás de balanceador:** os limites por IP usam `req.ip`. A API confia nos
  proxies de `HEILD_PROXIES_CONFIAVEIS` (entra com a BE-MCP, PR #58); sem ela, atrás de um
  balanceador todos os escritórios dividem o mesmo limite. Nada a mudar aqui.
- Várias instâncias da API: o aviso de comando novo é em memória; entre instâncias o canal pega
  o comando no próximo ciclo (250 ms) e a espera longa, em 500 ms.
- Atalho físico (hard link) dentro da pasta para um arquivo de fora, no mesmo disco, é lido como
  arquivo da pasta.
