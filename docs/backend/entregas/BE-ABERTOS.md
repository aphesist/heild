# BE-ABERTOS: fontes públicas e gratuitas do catálogo

Branch `be-conectores-abertos` (de `backend`). Pasta `pacotes/conectores-abertos`. Migração `20261222170000_abertos_fontes.sql`. Nada foi aplicado em nuvem.

## Feito

- Um conector por fonte, com esquema na resposta, cache com validade por dado, retentativa com recuo, intervalo mínimo entre chamadas, teto de tempo, teto de bytes, lista fechada de hosts, disjuntor e, com a fonte fora, o dado vencido servido com a data e o motivo.
- 14 ferramentas de leitura no registro (mesma rota `/v1/ferramentas/{nome}`, MCP e `autorizar`; o app do cliente não acessa).
- Carregador dos dados abertos do CNPJ, retomável, com troca atômica da base, e a consulta por CNPJ e por raiz.

### Fontes

Teto de tempo: 6 s por tentativa e 12 s no total (menores onde indicado); 3 tentativas; o disjuntor abre com 3 falhas seguidas, por 30 s.

| Fonte | O que entrega | Validade do cache | Intervalo mínimo | Quando cai |
|---|---|---|---|---|
| BCB SGS | Selic (meta, diária, mensal), IPCA, INPC, IGP-M | ano fechado 30 d; diária do ano 3 h; mensal do ano 12 h | 200 ms | cache vencido, marcado |
| BCB PTAX | câmbio de fechamento | dia passado 30 d; hoje sem fechamento 10 min | 200 ms | cache vencido, marcado |
| IBGE | municípios e CNAE | 30 d | 500 ms | cache vencido, marcado |
| Portal Único Siscomex | tabela NCM | 1 d | 2 s (9 s por tentativa) | cache vencido, marcado |
| BrasilAPI CEP, depois ViaCEP | endereço do CEP | 30 d | 500 ms (2 tentativas; 7 s e 5 s) | tenta o ViaCEP; depois cache vencido |
| BrasilAPI feriados | feriados nacionais do ano | 7 d | 500 ms (2 tentativas; 6 s) | cache vencido; sem cache, calendário calculado e marcado |
| Dados abertos do CNPJ (base própria) | cadastro, sócios, Simples e MEI | foto mensal | não se aplica | a base carregada não depende da Receita |
| BrasilAPI CNPJ | reserva da consulta de CNPJ | 30 d | 1 s | cache vencido; sem cache, `INDISPONIVEL` |
| Calculadora de Tributos RFB (piloto) | simulação de CBS, IBS e IS | versão 3 h; cálculo 1 d por versão da base | 300 ms | cache vencido, marcado |
| Senado, dados abertos | identificação e ementa de norma federal | 7 d | 500 ms | cache vencido, marcado |

### Ferramentas

`cadastro.consultar_cnpj`, `cadastro.consultar_cep`, `cadastro.buscar_municipio`, `cadastro.consultar_cnae`, `fiscal.consultar_ncm`, `calendario.feriados`, `bcb.serie`, `calculo.dias_uteis`, `calculo.cambio`, `calculo.correcao_selic`, `calculo.multa_juros`, `calculo.indice_acumulado`, `reforma.simular`, `legislacao.norma_federal`.

Os cálculos usam decimal exato (`BigInt`), valores em centavos, e devolvem a memória do cálculo, as fontes com a data e uma marca `k-…` que se repete para o mesmo cálculo. Índice que ainda não saiu vira `DADO_NAO_PUBLICADO`, nunca estimativa.

## CNPJ alfanumérico

A validação e a normalização são as do domínio (`normalizarCnpj`, `cnpjValido`, do PR #61, trazido por cherry-pick). Na base, básico, ordem e dígito são texto.

### Tempo medido e teto

Roteiro ao vivo de 22/12/2026, cada ferramenta com o cache vazio (uma medida; do cache a resposta não vai à fonte):

| Ferramenta | Tempo |
|---|---|
| `cadastro.consultar_cnpj` (reserva) | 90 ms (pela base local: mediana 0,8 ms) |
| `calculo.dias_uteis` | 66 ms |
| `calculo.indice_acumulado` | 214 ms |
| `calculo.multa_juros` | 272 ms |
| `calendario.feriados` | 371 ms |
| `cadastro.consultar_cep` | 472 ms |
| `cadastro.buscar_municipio` | 831 ms |
| `calculo.cambio` | 938 ms |
| `bcb.serie` | 967 ms |
| `calculo.correcao_selic` | 1,0 s |
| `reforma.simular` | 1,7 s |
| `cadastro.consultar_cnae` | 1,7 s |
| `legislacao.norma_federal` | 1,8 s |
| `fiscal.consultar_ncm` | 2,7 s |

Nenhuma passou de 3 s. O pior caso do CEP é maior: se a BrasilAPI demorar, ela tem até 7 s e o ViaCEP mais 5 s.

O teto da ferramenta é 13 s. Ao estourar, ou com a fonte fora e sem cache, o retorno é o erro `INDISPONIVEL` (ou `LIMITE_EXTERNO`) com "Tente de novo em instantes", nunca número parcial. Com cache vencido, o resultado é completo e vem marcado em `fontes[].degradado`, com a data do dado.

### Reserva de CNPJ pela BrasilAPI

Ligada por padrão, como o plano prevê; `HEILD_ABERTOS_BRASILAPI=0` desliga. É um serviço comunitário, sem contrato nem SLA. Só o CNPJ consultado sai: nenhum dado do escritório, do usuário ou do cliente.

## Como rodar

- `HEILD_ABERTOS_BRASILAPI=0` desliga a reserva de CNPJ pela BrasilAPI.
- `HEILD_CALCULADORA_RFB_URL` troca o endereço da Calculadora (por exemplo, a versão offline em contêiner).
- `HEILD_CNPJ_BASE` troca o endereço dos arquivos da Receita.
- Atrás de proxy HTTPS, `NODE_USE_ENV_PROXY=1`.
- Em produção, a saída de rede precisa dos hosts de `src/fontes/todas.ts`.

## Como testar

```
npm run test:abertos                                  # respostas gravadas, sem rede (está no CI)
npm test -w @heild/servidor -- abertos                # pela API, com login app_api
npm run ao-vivo -w @heild/conectores-abertos          # cada fonte de verdade, uma vez (fora do CI)
```

Em 22/12/2026 o roteiro ao vivo passou nas 15 conferências (as 14 ferramentas e a listagem da Receita). O ViaCEP, que é a reserva do CEP, não respondeu a partir do contêiner (conexão reiniciada) e não foi conferido ao vivo.

Resultado em 22/12/2026: `npm test` com 159 aprovados e 2 pulados e `test:abertos` com 48 aprovados (3 rodadas); `test:b2` com 38. Em `test:b3`, 77 passam e falha `triagem.test.ts` › "horário ligado", que também falha no `backend` sem estas mudanças: o teste usa a data fixa 23/11/2026, já passada, e a fila executa o job na hora. Não é desta trilha e não foi alterado.

## Carga completa do CNPJ (passo de operação, não executado)

1. Aplicar as migrações no banco de destino.
2. `npm run cnpj -w @heild/conectores-abertos -- listar AAAA-MM`
3. `npm run cnpj -w @heild/conectores-abertos -- baixar AAAA-MM /dados/cnpj` (retoma de onde parou)
4. `HEILD_PG_ADMIN=… npm run cnpj -w @heild/conectores-abertos -- carregar AAAA-MM /dados/cnpj` (retoma do último lote; só publica com os 37 arquivos)

### Medida com amostra real (arquivos de 2026-12)

Os primeiros 25 MB de `Simples`, `Empresas1`, `Estabelecimentos1` e `Socios1`, mais os dicionários; Postgres 16 local, 4 vCPU, `shared_buffers` de 128 MB.

| Tabela | Linhas | Tempo de cópia | Espaço com índices | Bytes por linha |
|---|---|---|---|---|
| Simples | 3.655.490 | 42 s | 308 MB | 84 |
| Empresas | 1.474.310 | 12 s | 175 MB | 119 |
| Estabelecimentos | 391.089 | 9 s | 79 MB | 202 |
| Sócios | 1.015.790 | 13 s | 144 MB | 141 |

Índices e troca: 4 s. Zero linhas descartadas. Consulta completa por CNPJ (nível `empresa`), 500 amostras: mediana 0,8 ms, p95 1,9 ms.

**Projeção para o mês inteiro** (estimativa a partir da amostra, não medida): download de cerca de 7,9 GB; algo como 200 a 240 milhões de linhas; 30 a 35 GB no banco; o dobro durante a troca (base velha e nova), mais o WAL, então reservar pelo menos 80 GB livres; 1 a 2 horas de carga numa máquina como a da medida.

## Desvios e mudanças fora da pasta

- A migração está em `app/supabase/migrations`, a única pasta que o `migrar` aplica. É o único arquivo novo em `app/`; nada existente mudou lá.
- Há chamada externa síncrona dentro do pedido (PADROES pede para evitar): com cache, é exceção; sem cache, o teto é 13 s e não há transação aberta.
- Esquema novo `fontes`, sem RLS: é dado público, sem recorte de escritório. Só `api_executor` acessa (lê a base do CNPJ; lê e grava o cache).
- Ferramentas além do catálogo (município, CNAE, NCM, CEP, feriados), pedidas pelo dono.
- A reserva pela BrasilAPI manda o CNPJ consultado a um serviço comunitário. O catálogo a prevê; a variável acima desliga.
- Arquivos compartilhados com acréscimo: `.github/workflows/backend.yml`, `package.json`, `package-lock.json`, `pacotes/integrantes` (`package.json`, `tsconfig.json`, `scripts/worker.ts`), `servidor` (`package.json`, `tsconfig.json`, `vitest.config.ts`, `src/b2.ts`), `servidor/contratos/*` (gerados pelo script, só com ferramentas novas) e `servidor/test/abertos-ferramentas.test.ts`.

## Encaixe na estrutura de conectores (BE-E4A)

A BE-E4A publicou o contrato (`pacotes/conectores/src/contrato.ts`); o motor que o executa ainda não existe, então cada fonte fica atrás do adaptador `Fonte.obter`. Para encaixar:

- cada fonte vira uma `DefinicaoConector` com capacidades `consulta`, `credencial: null`, os `hosts` de hoje e `cache_segundos` com a validade da tabela;
- os códigos de erro já coincidem (`INDISPONIVEL`, `LIMITE_EXTERNO`, `ESQUEMA_EXTERNO`, `RECUSADO`, `ENTRADA_INVALIDA`); `NAO_ENCONTRADO` e `DADO_NAO_PUBLICADO` não existem lá e precisam virar resposta ou código novo;
- o contrato pede `escritorio_id` e `conexao_id`; fonte pública não tem conexão. Proposta: o motor aceitar conector sem credencial sem exigir conexão por escritório;
- o contrato não serve dado vencido quando a fonte cai. Proposta: manter esse comportamento no motor, porque foi pedido nesta entrega.

### Consulta de CNPJ (divisão proposta pela BE-E4A, a confirmar pela coordenação)

A gratuita (base local e BrasilAPI) é desta trilha; o SERPRO pago é da BE-E4A, que passaria a ser dona de `cadastro.consultar_cnpj`, tentando a gratuita antes (conector `cnpj_aberto`, capacidade `cnpj.consultar`). Até lá a ferramenta continua aqui; as duas não podem registrar o mesmo nome. O contrato de conector não dá banco à capacidade, então a base local deve ser chamada direto por `consultarBase`, e só a reserva pela BrasilAPI vira conector.

## O que ficou de fora e por quê

- **Pedem certificado, cadastro, contrato ou pagamento:** eSocial, EFD-Reinf, DF-e, ADN, NFS-e, web services estaduais de NF-e e NFC-e, SERPRO, InfoSimples, INLABS.
- **LexML:** a busca passa por verificação antirrobô, que não se contorna.
- **Diários estaduais e municipais:** sem API comum.
- **Feriados estaduais e municipais:** não há fonte pública única; os cálculos aceitam `feriados_adicionais`.
- **Texto e motor legal das normas:** frente de IA (M1). Aqui só a identificação pelo Senado.
- **Calculadora offline em contêiner** (a preferida do catálogo): fica para a implantação; o endereço já é configurável.

## Pontos a confirmar (propostas)

- Arredondamento de multa e juros: conferir com o Sicalc antes de usar em guia.
- 31/12 é tratado como dia útil no calendário bancário; para pagamento de tributo federal costuma não haver expediente bancário.
- Limites e termos da Calculadora, do Senado e da BrasilAPI não são publicados.
