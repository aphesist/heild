# BE-ABERTOS: fontes públicas e gratuitas do catálogo

Branch `be-conectores-abertos` (de `backend`). Pasta `pacotes/conectores-abertos`. Migração `20261222170000_abertos_fontes.sql`. Nada foi aplicado em nuvem.

## Feito

- Um conector por fonte, com esquema na resposta, cache com validade por dado, retentativa com recuo, intervalo mínimo entre chamadas, teto de tempo, teto de bytes, lista fechada de hosts, disjuntor e, com a fonte fora, o dado vencido servido com a data e o motivo.
- 13 ferramentas de leitura no registro (mesma rota `/v1/ferramentas/{nome}`, MCP e `autorizar`; o app do cliente não acessa).
- Carregador dos dados abertos do CNPJ, retomável, com troca atômica da base, e a consulta por CNPJ e por raiz, exposta como porta para a BE-E4A.

### Fontes

Teto de tempo: 6 s por tentativa e 12 s no total (menores onde indicado); 3 tentativas; o disjuntor abre com 3 falhas seguidas, por 30 s.

| Fonte | O que entrega | Validade do cache | Intervalo mínimo | Quando cai |
|---|---|---|---|---|
| BCB SGS | Selic (meta, diária, mensal), IPCA, INPC, IGP-M | ano fechado 30 d; diária do ano 3 h; mensal do ano 12 h (Selic mensal: nunca além do fim do mês) | 200 ms | cache vencido, marcado |
| BCB PTAX | câmbio de fechamento | cotação que cobre a data 30 d; faltando fechamento de dia útil 10 min (e a conversão é recusada) | 200 ms | cache vencido, marcado |
| IBGE | municípios e CNAE | 30 d | 500 ms | cache vencido, marcado |
| Portal Único Siscomex | tabela NCM | 1 d | 2 s (9 s por tentativa) | cache vencido, marcado |
| BrasilAPI CEP, depois ViaCEP | endereço do CEP | 30 d | 500 ms (2 tentativas; 7 s e 5 s) | tenta o ViaCEP; depois cache vencido |
| BrasilAPI feriados | feriados nacionais do ano | 7 d | 500 ms (2 tentativas; 6 s) | cache vencido; sem cache, calendário calculado e marcado (os cálculos não dependem dela) |
| Dados abertos do CNPJ (base própria) | cadastro, sócios, Simples e MEI | foto mensal | não se aplica | a base carregada não depende da Receita |
| BrasilAPI CNPJ | reserva da consulta de CNPJ | 30 d | 1 s | cache vencido; sem cache, `INDISPONIVEL` |
| Calculadora de Tributos RFB (piloto) | simulação de CBS, IBS e IS | versão 3 h; cálculo 1 d por versão da base | 300 ms | cache vencido, marcado |
| Senado, dados abertos | identificação e ementa de norma federal | 7 d | 500 ms | cache vencido, marcado |

### Ferramentas

`cadastro.consultar_cep`, `cadastro.buscar_municipio`, `cadastro.consultar_cnae`, `fiscal.consultar_ncm`, `calendario.feriados`, `bcb.serie`, `calculo.dias_uteis`, `calculo.cambio`, `calculo.correcao_selic`, `calculo.multa_juros`, `calculo.indice_acumulado`, `reforma.simular`, `legislacao.norma_federal`.

Os cálculos usam decimal exato (`BigInt`), valores em centavos, e devolvem a memória do cálculo, as fontes com a data e uma marca `k-…` que se repete para o mesmo cálculo. Índice que ainda não saiu vira `DADO_NAO_PUBLICADO`, nunca estimativa.

## CNPJ alfanumérico

A validação e a normalização são as do domínio (`normalizarCnpj`, `cnpjValido`, do PR #61, trazido por cherry-pick). Na base, básico, ordem e dígito são texto.

### Tempo medido e teto

Roteiro ao vivo de 22/12/2026, cada ferramenta com o cache vazio (uma medida; do cache a resposta não vai à fonte):

| Ferramenta | Tempo |
|---|---|
| porta do CNPJ pela reserva (medida como ferramenta antes de sair) | 90 ms (pela base local: mediana 0,8 ms) |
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

O teto da ferramenta é 13 s. Ao estourar, ou com a fonte fora e sem cache, o retorno é o erro `INDISPONIVEL` (ou `LIMITE_EXTERNO`) com "Tente de novo em instantes", nunca número parcial. Com cache vencido, as consultas (cadastro, tabelas, `bcb.serie`) respondem marcadas em `fontes[].degradado`, com a data do dado; os cálculos (`calculo.*` e `reforma.simular`) dão erro.

### Reserva de CNPJ pela BrasilAPI

Ligada por padrão, como o plano prevê; `HEILD_ABERTOS_BRASILAPI=0` desliga. É um serviço comunitário, sem contrato nem SLA. Só o CNPJ consultado sai: nenhum dado do escritório, do usuário ou do cliente.

## Primeira revisão do PR #59: achado → o que foi feito

| Achado | O que foi feito |
|---|---|
| 1. Multa sempre prorrogava o vencimento em dia não útil | a regra deixou de ser presumida (hoje vem do `tributo`, ver a segunda revisão) |
| 1. 31/12 no vencimento e na Selic | calendários separados: `bancario` sem o último dia útil do ano; `selic` com ele |
| 2. Selic mensal parcial virava mês fechado | o cache do mês corrente vence à 0h de Brasília do dia 1º; a competência só vale se lida depois de encerrada; `bcb.serie` marca o ponto `parcial` |
| 3. Buraco na Selic diária dava fator menor | todo dia útil do período tem de estar na série (`DADO_NAO_PUBLICADO` diz o dia que falta); 404 de ano passado é falha; nenhum dado vencido entra em cálculo |
| 4. Arquivo reprovado por leiaute era publicado depois | os descartes são guardados por arquivo e conferidos antes de concluir; `--recomecar` descarta o preparo |
| 5. CRC não conferido com descritor de dados | o CRC vem do diretório central; zip sem ele é recusado |
| 6. Retomada e download só olhavam contagem e tamanho | a carga guarda tamanho e CRC (arquivo trocado recomeça o mês); o download guarda o etag; uma pasta por mês |
| 7. Chave repetida só aparecia no fim | a publicação remove as poucas linhas idênticas, informa quantas e segue; muitas (mais de 5 e de 0,1%) param a carga sem perder o preparo |
| Arredondamento | **não confirmado** (abaixo) |

## Segunda revisão (delta até o a3cbe4f): achado → o que foi feito

As correções foram retiradas uma de cada vez para conferir que algum teste cai.

| Achado | O que foi feito |
|---|---|
| 1. Linha de arquivo corrompido era publicada depois do novo download | o CRC do arquivo inteiro é conferido antes do primeiro lote (uma descompressão a mais por arquivo; tempo não medido na base inteira) |
| 2. Amostra não publicada virava base completa; `--recomecar` não valia em mês publicado | o preparo guarda o modo (coluna `amostra`) e recomeça se mudar; `--recomecar` refaz mês publicado |
| 3. Último dia útil do ano fixo em 31/12 | calculado (30/12/2022, 29/12/2023, 29/12/2028), Resolução CMN 4.880/2020, art. 3º |
| 4. Quota de IRPJ e CSLL sem os juros | `quota` obrigatória (ver a terceira leitura) |
| 5. Pagamento em dia não útil | vai ao dia útil seguinte; a resposta traz `pagamento_considerado` |
| 6. Início da contagem da multa | primeiro dia útil após o vencimento; quando difere, vem também `contagem_literal_da_lei` |
| 7. PTAX da véspera para dia útil sem fechamento | `DADO_NAO_PUBLICADO`, guardado só por 10 min |
| 8. Chave repetida apagada sem olhar | só a linha idêntica sai; chave igual com dados diferentes para a carga e diz quais |
| 9. Ferramenta sem saber o tributo | `tributo` de lista fechada define a regra; `regra_vencimento` deixou de ser entrada; ISS, ICMS e FGTS são recusados |
| 10. Índice acumulado | declara o arredondamento e a memória não corta meses |
| Selic recém-fechada conferida só pelo relógio | até 40 dias depois do mês, o mensal tem de bater com a composição das diárias |

## Terceira leitura (577fc1e): achado → o que foi feito

| Achado | O que foi feito |
|---|---|
| 1. Ajuste anual de IRPJ e CSLL sem os juros | `quota` separa os pagamentos; ajuste anual e 2ª e 3ª quotas são recusados |
| 2. DAE (doméstico e MEI) calculado como tributo, com FGTS dentro | recusados, mandando emitir a guia no eSocial |
| 3. `contribuinte_individual` ambíguo | `contribuinte_individual_por_conta_propria` |
| 4. Recarregar mês publicado apagava o preparo de outro | só o preparo do próprio mês conta |
| 5. Amostra com os 37 arquivos substituía a base | amostra só publica com `--publicar-parcial` |
| 6. IRRF de remessa ao exterior antecipado | `irrf_mensal`, com o aviso na descrição |
| 7. Memória não dizia qual dia útil | diz o calendário usado e avisa quando nenhum feriado local foi informado |

### Calendário dos cálculos

Os cálculos usam os feriados nacionais calculados pela lei, sem fonte externa. Conferidos contra a série 11 do SGS de 1996 a 21/12/2026: coincidem, com cinco exceções que estão no código (quintas-feiras santas de 1996 a 1999 e 03/10/1996). A lista dos dias sem Selic está gravada nos testes. Desde 2016, o calendário também coincide com os 2.753 dias de fechamento da PTAX. Feriado nacional novo exige atualizar o código; enquanto isso a Selic diária falha em vez de errar. `calendario.feriados` continua vindo da BrasilAPI.

### Arredondamento e contagem da multa

Cada parcela (multa, juros, valor corrigido, conversão) vai ao centavo mais próximo, meio para cima. A multa conta do primeiro dia útil após o vencimento (decisão da coordenação, com base no glossário do Sicalc e nas páginas da Receita citados pela revisão, que eu não reli); a Lei 9.430/1996, art. 61, § 1º, diz "primeiro dia subsequente", e essa conta vem ao lado quando difere. Exemplo: IRPJ vencido em 28/12/2023 e pago em 10/01/2024 dá 9 dias pela regra do Sicalc e 13 pela letra da lei.

**Pendente:** nada disso foi conferido operando o Sicalc (`conferido_com_sicalc: false`). Pedir duas guias de conferência: 10.070 centavos com 0,99% (100 arredondando, 99 truncando) e vencimento em 18/12/2026 pago em 21/12/2026 (1 ou 3 dias). Outras duas: vencimento em 28/12/2023 pago em 10/01/2024 (13 ou 9 dias: o Sicalc conta a partir de 29/12, sem atendimento?) e pagamento em 31/12 (o código leva para o primeiro dia útil de janeiro e cobra o 1% de janeiro; não confirmado).

### Regra de vencimento por tributo (`tributo` de `calculo.multa_juros`)

O que acontece quando o vencimento cai em dia sem expediente bancário. Confirmar a redação vigente antes de cadastrar obrigações.

| `tributo` | Regra | Base | Conferência |
|---|---|---|---|
| `inss_dctfweb` | antecipa | Lei 8.212/1991, art. 30, § 2º; inclui o retido pela empresa de autônomo (Lei 10.666/2003, art. 4º) | texto lido no planalto (8.212) |
| `contribuinte_individual_por_conta_propria` | prorroga | Lei 8.212/1991, art. 30, II e § 2º, I | texto lido no planalto |
| `pis_cofins` | antecipa | MP 2.158-35/2001, art. 18; Lei 11.933/2009 | texto lido no planalto |
| `ipi` | antecipa | Lei 11.933/2009, art. 4º | texto lido no planalto |
| `irpj`, `csll` | antecipa (vence no último dia útil do mês) | Lei 9.430/1996, arts. 5º e 6º | texto lido no planalto |
| `irrf_mensal` | antecipa (último dia útil do 2º decêndio); **não** serve para remessa ao exterior, que vence no fato gerador | Lei 11.196/2005, art. 70 | texto lido no planalto |
| `retencoes_pis_cofins_csll` | antecipa | Lei 10.833/2003, art. 35 | lido na terceira leitura da revisão |
| `iof` | a data já é dia útil (outra é recusada) | Lei 11.196/2005, art. 70 | lido na terceira leitura da revisão |
| `das` | prorroga | Perguntas e Respostas do Simples Nacional, item 6.8 | lido na terceira leitura da revisão (o texto da CGSN 140 não abriu) |
| `empregador_domestico`, `dae_mei_empregado` | recusados: o DAE inclui FGTS; emitir a guia atualizada no eSocial | LC 150/2015, arts. 34 e 35; Lei 8.036/1990, art. 22 | — |
| `iss`, `icms`, `fgts` | recusados | municipal, estadual e Lei 8.036/1990 | — |

Em `irpj` e `csll`, `quota` é obrigatória: `trimestral_unica`, `estimativa` e `1` são calculadas; `2`, `3` e `ajuste_anual` são recusadas, porque têm Selic mesmo pagas em dia (Lei 9.430/1996, arts. 5º, § 3º, 6º, § 2º, e 28).

IRRF tem outros prazos além do decêndio: informar a data da obrigação, não um dia fixo.

## Tabelas e sincronização

Todas no esquema `fontes`, sem RLS (dado público, sem recorte de escritório). **Nenhuma vai à sincronização** (`/v1/sincronizar`): nenhuma é da classe 1 ou 2; o navegador nem enxerga o esquema, e só recebe esses dados como resposta de ferramenta.

| Tabela | O que é | Classe | Sincroniza | `api_executor` |
|---|---|---|---|---|
| `fontes.cache` | respostas das fontes, com validade | interna do servidor | não | lê e grava |
| `fontes.cnpj_versao` | mês publicado da base | interna do servidor | não | lê |
| `fontes.cnpj_carga` | andamento da carga | operação (só a carga) | não | sem acesso |
| `fontes.cnpj_empresa` | dados abertos: empresas | 3, só por consulta | não | lê |
| `fontes.cnpj_estabelecimento` | dados abertos: estabelecimentos | 3, só por consulta | não | lê |
| `fontes.cnpj_socio` | dados abertos: sócios | 3, só por consulta | não | lê |
| `fontes.cnpj_simples` | dados abertos: Simples e MEI | 3, só por consulta | não | lê |
| `fontes.cnpj_dicionario` | nomes dos códigos | 3, só por consulta | não | lê |

Durante a carga existe o esquema temporário `fontes_carga`, com cópias das cinco tabelas `cnpj_*` de dados; também não sincroniza e ninguém além do dono o acessa.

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

Em 22/12/2026 o roteiro ao vivo passou nas 15 conferências (as ferramentas, o CNPJ pela reserva e a listagem da Receita). O ViaCEP, que é a reserva do CEP, não respondeu a partir do contêiner (conexão reiniciada) e não foi conferido ao vivo.

Resultado em 23/12/2026, depois da terceira leitura e com o `backend` 50c5c71 junto (uma rodada): `npm test` com 160 aprovados e 2 pulados, `test:abertos` com 80, `test:b2` com 38, `test:b3` com 78 e `test:e4b` com 22 e 1 pulado; typecheck, lint e contratos sem diferença.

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
- A reserva pela BrasilAPI (porta do CNPJ) manda o CNPJ consultado a um serviço comunitário. O catálogo a prevê; a variável acima desliga.
- Arquivos compartilhados com acréscimo: `.github/workflows/backend.yml`, `package.json`, `package-lock.json`, `pacotes/integrantes` (`package.json`, `tsconfig.json`, `scripts/worker.ts`), `servidor` (`package.json`, `tsconfig.json`, `vitest.config.ts`, `src/b2.ts`), `servidor/contratos/*` (gerados pelo script, só com ferramentas novas) e `servidor/test/abertos-ferramentas.test.ts`.

## Encaixe na estrutura de conectores (BE-E4A)

A BE-E4A publicou o contrato (`pacotes/conectores/src/contrato.ts`) e, no PR #65, a opção `fonte_aberta` em `extensaoNotas`, por onde a consulta gratuita entra quando os dois estiverem no `backend`; o motor que o executa ainda não existe, então cada fonte fica atrás do adaptador `Fonte.obter`. Para encaixar:

- cada fonte vira uma `DefinicaoConector` com capacidades `consulta`, `credencial: null`, os `hosts` de hoje e `cache_segundos` com a validade da tabela;
- os códigos de erro já coincidem (`INDISPONIVEL`, `LIMITE_EXTERNO`, `ESQUEMA_EXTERNO`, `RECUSADO`, `ENTRADA_INVALIDA`); `NAO_ENCONTRADO` e `DADO_NAO_PUBLICADO` não existem lá e precisam virar resposta ou código novo;
- o contrato pede `escritorio_id` e `conexao_id`; fonte pública não tem conexão. Proposta: o motor aceitar conector sem credencial sem exigir conexão por escritório;
- o contrato não serve dado vencido quando a fonte cai. Proposta: manter esse comportamento no motor, porque foi pedido nesta entrega.

### Consulta de CNPJ: só a porta (decisão da coordenação)

`cadastro.consultar_cnpj` é ferramenta da BE-E4A (PR #65); nome repetido impede o servidor de subir, por isso este pacote não a registra (há teste). Ele expõe `portaCnpjAberto({ sql })`:

- `consultar(cnpj, nivel)`: base local e, atrás dela, a BrasilAPI, com `origem`, `referencia` e `cadastro`; `null` se nenhuma tem;
- `fonteAberta({ cnpj })`: o mesmo no formato `CadastroCnpj` da BE-E4A, com `fonte` dizendo quem respondeu e a data.

Para ligar, quando os dois estiverem no `backend`: `extensaoNotas({ fonte_aberta: portaCnpjAberto({ sql }).fonteAberta })` em `servidor/src/b2.ts` e `pacotes/notas/scripts/worker.ts`. A fonte gratuita não traz o código do município (`municipio_codigo: null`). Se o #59 entrar antes do #65, fica sem a ferramenta até lá.

A BE-E4A estendeu o contrato de conector no #65 (`escopo: 'global'`, `NAO_ENCONTRADO`, `DADO_NAO_PUBLICADO`, `dado_vencido`); o encaixe das outras fontes fica para depois que ele entrar.

## O que ficou de fora e por quê

- **Pedem certificado, cadastro, contrato ou pagamento:** eSocial, EFD-Reinf, DF-e, ADN, NFS-e, web services estaduais de NF-e e NFC-e, SERPRO, InfoSimples, INLABS.
- **LexML:** a busca passa por verificação antirrobô, que não se contorna.
- **Diários estaduais e municipais:** sem API comum.
- **Feriados estaduais e municipais:** não há fonte pública única; os cálculos aceitam `feriados_adicionais`.
- **Texto e motor legal das normas:** frente de IA (M1). Aqui só a identificação pelo Senado.
- **Calculadora offline em contêiner** (a preferida do catálogo): fica para a implantação; o endereço já é configurável.

## Pontos a confirmar (propostas)

- Arredondamento e contagem da multa: conferir com o Sicalc antes de usar em guia.
- 2ª e 3ª quotas e ajuste anual de IRPJ e CSLL: calcular os juros pede o período de origem; fica para quando houver o cadastro da obrigação.
- Limites e termos da Calculadora, do Senado e da BrasilAPI não são publicados.
