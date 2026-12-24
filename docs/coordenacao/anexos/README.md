# Anexos da coordenação

Arquivos de apoio das leituras independentes, guardados aqui para as trilhas buscarem. Não são código do sistema.

- `conjunto-revisao-e2.json`: o conjunto de medição da releitura independente do PR #68 (documentos), em 23/12/2026. São 50 papéis de pessoal, 50 comuns e os três arquivos do achado principal, com textos inventados para o teste (nomes, CPF e CNPJ fictícios). Cada item traz o texto como o leitor o viu, o esperado, o obtido no `36668fcc` e, quando escapou, a regra que não pegou. Em 23 PDFs o texto extraído difere das linhas escritas: esses trazem `linhas_de_origem`, que é o que se usa para gerar o PDF de novo. Foi escrito depois de ler a regra do leitor: serve de regressão, não de medida às cegas.
- `sondas-leitura-e7b-afac1c3.test.ts.txt`: as 29 sondas da leitura independente do PR #64 (Financeiro) no `afac1c3`, em 24/12/2026: os cenários dos quatro itens e as variações que acharam dinheiro errado. É um arquivo de teste (guardado como texto para não entrar em nenhuma suíte); para rodar, copie para `servidor/test/` no branch do Financeiro com a extensão `.test.ts`. Dados inventados.
