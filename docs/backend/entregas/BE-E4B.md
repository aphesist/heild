# BE-E4B: agente local

A parte da E4 que serve o escritório com servidor próprio: os arquivos ficam onde estão e a
Heild guarda índice, texto e miniaturas. Desenho: `docs/planos/apis/ARMAZENAMENTO.md`, seção 3.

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
| Credencial | Par Ed25519 gerado na máquina (0600; no Windows, DPAPI), código de uso único, JWT de 15 min |
| Índice | Varredura a cada 15 min (fonte da verdade), observação de pastas como dica, SHA-256, movido ou renomeado mantém o id, fila persistente que sobrevive a queda |
| Busca e gravação | Sob demanda, por URL pré-assinada; gravação só em pasta de gravação, sem sobrescrever (sufixo ` (2)`) |
| Limites | Disco 40 MiB/s, envio 10 MiB/s (configuráveis), prioridade baixa, 100 MB por transferência |
| Nada fora das pastas | `os.Root`, recusa de link e junção em qualquer trecho, pastas do sistema e a do próprio agente recusadas, lista de pastas **obrigatória, declarada na própria máquina** (`--pasta-permitida`): o servidor nunca a amplia |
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
go run ./cmd/heild-assinar manifesto --chave /fora/.../chave --versao 1.0.1 --canal piloto \
  --pasta $HEILD_AGENTE_ATUALIZACOES/piloto linux-amd64=... windows-amd64=...
```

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

`--pasta-permitida` é obrigatório (pode repetir). Fica gravado o caminho real no
`config.json`; só o que estiver dentro é lido ou gravado, mesmo que o servidor peça outra
coisa, e sem a lista o agente não sobe. Para mudar: editar `pastas_permitidas` e reiniciar o
serviço, ou `vincular --substituir` com código novo.

**Pergunta para o dono: qual é o sistema do servidor do escritório?** (Windows Server, Linux ou
um NAS, e qual.) Se for NAS, a imagem de contêiner precisa vir antes do piloto.

Se os arquivos estiverem **noutra máquina** (`\\servidor\pasta`), a conta virtual do Windows
só alcança a rede como a conta do computador (e não alcança nada em grupo de trabalho): instale
no servidor que guarda os arquivos ou troque a conta do serviço por uma com leitura no
compartilhamento. Unidade mapeada (`Z:`) não existe para serviço.

## Variáveis da API

| Variável | Para quê |
| --- | --- |
| `HEILD_SEGREDO_AGENTE` | Deriva os códigos de instalação; 32 caracteres ou mais; obrigatória fora da demonstração |
| `HEILD_AGENTE_ATUALIZACOES` | Pasta com as versões assinadas (`<canal>/manifesto.json`, `.sig`, programas); sem ela, não há atualização |
| `HEILD_LIMITE_AGENTE_VINCULO`, `HEILD_LIMITE_AGENTE`, `HEILD_LIMITE_AGENTE_ENDERECO` | Chamadas por minuto (10 por IP, 1200 por dispositivo, 6000 por IP) |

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
| Índice completo, com o processo morto e a rede cortada no começo | 13 s |
| Busca sob demanda de 300 KiB | 0,06 s |
| Busca sob demanda de 45 MiB | 4,3 s (4,8 s com o envio cortado no meio) |
| Busca logo depois de a rede cair | 1,1 s |
| Busca por espera longa (sem WebSocket) | 0,2 s |
| Novo, alterado, movido e removido refletidos (varredura encurtada no teste) | 3,5 s |
| Revogação percebida pelo agente | 0,1 s |

O critério de **busca abaixo de 10 s** depende da rede do escritório: um arquivo de 50 MB
precisa de uns 40 Mbps de envio. Medir no piloto, junto com a primeira varredura (arquivos
grandes de verdade e disco do escritório são mais lentos que os do teste).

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
- O canal de atualização (estável ou piloto) se escolhe ao gerar o código.
- Se a maior parte dos arquivos sumir junto com o disco em que estava, ou a pasta ficar vazia,
  nada é dado como removido (disco ou compartilhamento desmontado). Uma pasta esvaziada de
  propósito continua no índice até voltar a ter arquivo.
- Versão nova que não conecta em 5 min volta sem ser banida (pode ser a rede); a que cai é
  banida.

### Arquivos compartilhados que receberam acréscimo

`package.json` (typecheck, lint, `test:e4b`), `package-lock.json`, `servidor/package.json`,
`servidor/tsconfig.json`, `servidor/vitest.config.ts`, `servidor/src/app.ts` (liga o plugin e
mostra o código gerado), `servidor/src/contratos.ts`, `servidor/contratos/*.json` (gerados),
`pacotes/dominio/src/ferramentas.ts` (tipo do parâmetro) e o novo `servidor/src/agente.ts`.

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
