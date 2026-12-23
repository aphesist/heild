# BE-E4A · Cofre e captura de notas (fase F4) · branch `be-e4a-cofre-notas`

O cofre de credenciais, a estrutura de conectores e a captura automática de notas estão prontos e testados contra um simulador dos serviços do governo. **Nenhum serviço real foi chamado e nada foi aplicado na nuvem.** Falta o ensaio real, que precisa de certificados de clientes (roteiro abaixo).

Para o cliente, o caminho é um só: enviar o A1 e aceitar o termo. A captura de NF-e, CT-e e NFS-e liga sozinha.

## O que foi feito

| Parte | O que faz | Onde |
| --- | --- | --- |
| Cofre | Recebe A1, e-CNPJ, token, chave ou OAuth. Confere senha, titular e validade, cifra com uma chave por escritório (KMS) e guarda. Depois só **usa**: abre TLS mútuo, assina XML, confere HMAC. Não existe método que devolva o segredo | `pacotes/cofre` |
| Processo do cofre | Porta pública que só recebe e porta interna que só usa, com token de serviço. A faxina apaga o cifrado do que foi trocado, revogado ou nunca ganhou termo | `servidor/src/cofre` |
| Estrutura de conectores | Definição declarativa, cursor que retoma, ritmo e espera do órgão, retentativa, fila morta, teto de custo com aviso em 80%, cache, idempotência de envio, dúvida depois de queda, webhook assinado | `pacotes/conectores` |
| Fonte pública | Conector `global`: sem conexão nem credencial, resposta e ritmo da plataforma, registro e teto por escritório | `pacotes/conectores` |
| NF-e | Distribuição por NSU com o A1 do cliente; autXML com o e-CNPJ do escritório (traz as saídas); ciência automática; manifestação conclusiva, sempre com cartão | `pacotes/notas/src/conectores/nfe.ts` |
| CT-e e NFS-e Nacional | Distribuição por NSU | `cte.ts`, `adn.ts` |
| Consulta CNPJ | SERPRO, com cache de 30 dias e CPF de sócio mascarado; aceita uma fonte aberta antes da paga | `serpro.ts` |
| Entidade nota | `nota` e `nota_evento`, sem repetir por chave; o resumo vira nota completa quando o XML chega; cancelamento avisa | `src/gravar.ts` |
| Ferramentas | 27 novas na API: `conector.*`, `credencial.*`, `nota.*`, `notas.*`, `captura.saude`, `perfil_captura.obter`, `cadastro.consultar_cnpj`, `consumo.por_cliente`, `rotina.reprocessar` | `servidor/contratos` |

Migração: `20261222110000_e4a_cofre_conectores_notas.sql` (14 tabelas, RLS forçada, só `api_executor` escreve).

## Como rodar

```bash
npm install
npm run preparar -w @heild/servidor
export HEILD_COFRE_TOKEN=$(openssl rand -hex 24)   # o mesmo nos três processos
export HEILD_COFRE_URL=http://127.0.0.1:8789
npm run cofre -w @heild/servidor    # 8788 pública, 8789 interna
npm run worker -w @heild/notas      # motor, integrantes, conectores e notas
npm run dev -w @heild/servidor
```

O `worker` de `@heild/notas` substitui o de `@heild/integrantes`: carrega tudo o que aquele carrega. **Atenção:** com o cofre ligado e um A1 verdadeiro vinculado, o worker fala com o governo real. Sem `HEILD_COFRE_URL`, nada sai.

| Variável | Para quê |
| --- | --- |
| `HEILD_COFRE_TOKEN` | Token de serviço, 32 caracteres ou mais (cofre, worker e API) |
| `HEILD_COFRE_URL` | Porta interna do cofre (worker e API) |
| `HEILD_AMBIENTE`, `HEILD_COFRE_BUCKET`, `HEILD_COFRE_REGIAO` | Nuvem: KMS e S3. Sem eles o cofre só sobe com o banco na própria máquina |
| `HEILD_ICP_CADEIA` | PEM com as raízes da ICP-Brasil; soma às do Node |
| `HEILD_COFRE_PORTA`, `HEILD_COFRE_HOST`, `HEILD_COFRE_PORTA_INTERNA`, `HEILD_COFRE_HOST_INTERNO` | Endereços. A porta interna nunca é publicada |
| `HEILD_COFRE_PASTA` | Só no desenvolvimento |
| `HEILD_LIMITE_DEPOSITO`, `HEILD_LIMITE_WEBHOOK` | Por minuto (10 e 600) |

O app envia o certificado direto ao cofre, sem passar pela API: `POST /cofre/v1/credenciais` com o token da sessão e `{ tipo: 'a1_cliente', cliente_id, pfx_b64, senha }`. A resposta traz a credencial `a_vincular`. O aceite do termo é na API: `credencial.vincular` (equipe) ou `credencial.vincular_minha` (cliente). A captura começa no minuto seguinte.

## Como testar

`npm run test:e4a` roda cofre, conectores e notas; `npm test` inclui a ponta a ponta. O simulador é um servidor HTTPS com TLS mútuo e as regras do órgão, e o A1 é gerado dentro do teste.

| Suíte | Testes |
| --- | --- |
| Cofre | 22 |
| Conectores | 52 |
| Notas | 51 |
| API (com 6 novos, de ponta a ponta) | 160, mais 2 que só rodam na nuvem |
| Motor (B2), sem mudança | 38 |
| Integrantes (B3), sem mudança | 78 |

As quatro primeiras passaram em três rodadas seguidas, rodando juntas.

Os casos pedidos estão cobertos: cursor que retoma, 137 e 656, lote vazio, documento repetido, certificado vencido, teto de custo, fila morta e vazamento entre escritórios (também do segredo, em log, erro, evento e banco).

**Consultas com volume** (300 mil notas, 300 clientes, 200 mil itens): lista, completude, saúde, perfil e filas usam índice; a consulta mais lenta levou 6 ms.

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

A NT 2026.004 adapta a NF-e ao formato novo e, segundo o resumo público dela, inclui a distribuição de DF-e. As cópias dos XSD que os testes usam são anteriores: a de notas e eventos aceita letra, a da distribuição, a do CT-e e a da NFS-e ainda não. Por isso o pedido com letra não é validado contra elas.

## O que veio de fonte oficial e o que não veio

| Serviço | Base | Confiança |
| --- | --- | --- |
| NF-e: distribuição, eventos, documentos | XSD oficiais; pedidos e respostas do simulador validados neles | Alta |
| CT-e: documentos e eventos | XSD oficiais | Alta |
| CT-e: envelope da distribuição | **Não achei o XSD oficial.** Segue o da NF-e, na versão 1.00 | Média |
| NFS-e: documento e eventos | XSD oficiais 1.01 | Alta |
| NFS-e: API de distribuição (ADN) | **O manual oficial respondeu 401.** Formato tirado de bibliotecas públicas | Média |
| SERPRO Consulta CNPJ v2: formato e preços | **De conhecimento, sem confirmação.** Preços em `serpro.ts` (65,91, 86,83 e 117,17 centavos) | Baixa: conferir no contrato |
| Prazos da manifestação (10 e 180 dias) | Ajuste SINIEF 07/05, de conhecimento | Conferir |

## Desvios do desenho, e por quê

1. **O cofre só usa, nunca entrega a chave.** O STACK 9 deixava entregá-la ao worker quando a biblioteca exigisse. Não precisou, e a superfície ficou menor.
2. **`credencial.usar` é a trilha, e não uma ação.** O uso acontece dentro do cofre; a ferramenta mostra quem usou, para quê e quando.
3. **Receber e valer são dois passos.** O depósito gera `credencial.receber`; `credencial.vincular` é o aceite do termo. Certificado sem termo não é usado.
4. **Conector gratuito do governo nasce ligado.** Só o pago pede `conector.habilitar` e teto.
5. **Ciência automática só com o termo e dentro de 10 dias.** As conclusivas são irreversíveis: sempre com cartão de uma pessoa.
6. **Emitente não recebe a própria NF-e pela distribuição.** As saídas chegam pelo autXML, que depende de o emissor do cliente informar o CNPJ do escritório. `perfil_captura.obter` mostra a cobertura.
7. **A API ganhou uma conexão própria para os conectores** (até 4 por instância). A conexão da API devolve datas como texto e os pacotes comparam datas; sem isso, a checagem de validade falharia em silêncio.

## Arquivos compartilhados que mudaram

- `servidor/src/b2.ts`: procedimento e extensões novas; `ligarProcessos` também devolve `conectores`.
- `servidor/src/app.ts`: uma rota, `POST /v1/webhooks/{conector}/{chave}` (em `webhooks.ts`).
- `servidor/src/banco/pg.ts` (`comTls`) e `servidor/src/limites.ts` (dois limites).
- `pacotes/processos/src/eventos.ts`: `visivel` e `despachar`, opcionais. O padrão não muda.
- `package.json`, `package-lock.json`, `servidor/package.json`, `servidor/tsconfig.json`, `servidor/vitest.config.ts`, `.gitignore`, `.github/workflows/backend.yml`.
- `servidor/contratos/*`: gerado. 27 ferramentas novas, nenhuma das 89 anteriores mudou.

## Encaixe com as outras frentes

- **E2 (documentos):** `conectoresDeNotas({ depositar })` entrega o XML original para guardar. Até lá, ele fica em `conexao_item` e `documento_id` fica nulo.
- **Conectores novos:** definir com `definirConector` e somar à lista de `extensaoConectores` no worker, em `b2.ts` e em `servidor/src/cofre/servico.ts` (a lista de hosts do cofre sai dali).
- **Dados abertos (#59):** `extensaoNotas({ fonte_aberta })` responde à consulta de CNPJ antes da fonte paga. **Os dois pacotes registram `cadastro.consultar_cnpj`.** Proposta: fica a daqui, que cai para a fonte paga com teto, e o `consultarBase` do #59 entra em `fonte_aberta`. Quem entrar por último no `backend` faz a troca.
- **Eventos para reagir:** `captura.documento.receber` (um por lote) e `nota.cancelar`.

## Ensaio real (o critério de pronto da F4)

Precisa de: um cliente de cada escritório do piloto que aceite, o A1 de cada um, o cofre com KMS e S3, e acesso à produção restrita do ADN.

1. Aplicar a migração em homologação e subir cofre, worker e API com as variáveis acima. Usar o banco de homologação, nunca o cofre de desenvolvimento, para A1 verdadeiro.
2. Conferir que nenhum outro sistema do cliente consulta a distribuição na mesma hora. A SEFAZ conta por CNPJ: dois sistemas juntos levam ao bloqueio de uma hora (656).
3. NFS-e primeiro na produção restrita: antes de vincular o certificado, chamar `conector.habilitar` com `{ conector: 'adn_nfse', ambiente: 'teste', aceita_termo: true }`. Para passar à produção depois, apagar a conexão no banco de homologação e vincular de novo (ainda não há ferramenta que troque o ambiente).
4. Enviar o A1 e aceitar o termo só com `captura`. Sem `manifestacao_ciencia`, nada é escrito na SEFAZ.
5. Esperar a fila esvaziar: `captura.saude` em `ok`. A SEFAZ guarda 90 dias; escolher um mês fechado dentro deles.
6. A pessoa baixa do portal os XML do mês, ou a lista de chaves em CSV, numa pasta.
7. Comparar:

   ```bash
   DATABASE_URL=... npm run ensaio -w @heild/notas -- --escritorio ID --cliente ID --competencia 2026-11 --portal PASTA
   ```

   O script só lê. Mostra o que falta aqui, o que sobra, valor ou situação diferente e notas só em resumo. Sai com 0 quando tudo confere.
8. Com a leitura conferida, autorizar a ciência num cliente e ver o resumo virar nota completa.
9. Revogar o certificado ao fim, se o cliente não for seguir.

## O que falta

- O ensaio real, e com ele a confirmação do envelope do CT-e, do ADN e do SERPRO.
- Preencher por `consNSU` ou `consChNFe` o trecho que outro sistema leu. Hoje a lacuna é registrada e aparece na completude.
- Baixar o pacote de XSD da NT 2026.004 e os equivalentes do CT-e e da NFS-e, e tirar a exceção do CNPJ com letra do teste de XSD em `captura.test.ts`.
- Conferir a cadeia da ICP-Brasil até a raiz no depósito. Hoje confere titular, validade e o CNPJ no formato da ICP; quem valida a cadeia é o órgão.
- Coordenar o ritmo do mesmo CNPJ entre dois escritórios. Hoje o segundo recebe o 656 e espera.
- Do catálogo de Notas, não entraram: emissão de NFS-e, registro de NFS-e municipal, pacote de guarda, conferência de entrada e envio ao sistema contábil.
- Infra (CDK) do cofre: papel com `kms:Decrypt`, bucket e grupo de segurança. A porta interna precisa de TLS se sair da rede privada.
