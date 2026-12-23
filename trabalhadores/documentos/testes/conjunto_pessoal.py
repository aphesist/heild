"""
O conjunto fixo do dado de pessoal, medido nos dois sentidos por `test_pessoal.py`: nenhum de pessoal aberto e
nenhum comum fechado. Caso novo que escapar em produção entra aqui, sem nome de verdade.
"""
BANCO = ["Banco X S.A.", "Agencia 1234 Conta 12345-6"]
CONTA = ["Banco X S.A.", "Extrato de conta corrente", "Agencia 1234 Conta 12345-6", "Periodo: 01/10/2026 a 31/10/2026"]
COMUNS = ["05/10/2026 DARF 100,00 D", "06/10/2026 PIX RECEBIDO ANA SOUZA 50,00 C", "07/10/2026 TARIFA 5,00 D"]
NOMES = ["05/10/2026 JOAO DA SILVA 2.500,00", "05/10/2026 MARIA SOUZA 3.100,00", "05/10/2026 PEDRO LIMA 1.900,00"]
GUIA = ["Documento de Arrecadacao de Receitas Federais - DARF", "CNPJ 12.345.678/0001-95", "Data de vencimento 20/11/2026", "Valor total do documento 1.234,56"]
FGTS = ["Guia do FGTS Digital - GFD", "Empregador EMPRESA MODELO LTDA CNPJ 12.345.678/0001-95", "Competencia 10/2026", "Quantidade de trabalhadores 12", "Remuneracao total 30.000,00", "FGTS do mes 2.400,00", "Valor a recolher 2.400,00", "Data de vencimento 20/11/2026"]


def _extrato(*linhas):
    return ("pdf", [*CONTA, *COMUNS, *linhas])


DE_PESSOAL = {
    # O extrato do pagamento da folha, com o nome que cada banco dá.
    "extrato do pagamento da folha": ("pdf", [*BANCO, "Extrato de Pagamentos - Folha de Pagamento 10/2026", *NOMES]),
    "extrato de conta com a folha no titulo": ("pdf", [*CONTA, "Folha de Pagamento 10/2026", *NOMES]),
    "fopag": ("pdf", [*CONTA, "FOPAG 10/2026", *NOMES]),
    "pagamento de pessoal": ("pdf", [*CONTA, "Pagamento de pessoal", *NOMES]),
    "folha pagto": ("pdf", [*CONTA, "Folha Pagto Outubro", *NOMES]),
    "pagamentos a funcionarios": ("pdf", [*BANCO, "Extrato de pagamentos a funcionarios", *NOMES]),
    "credito de salarios": ("pdf", [*CONTA, "Credito de salarios", *NOMES]),
    "sispag em lote": ("pdf", [*BANCO, "Extrato de pagamentos em lote SISPAG", *NOMES]),
    "sispag em tabela": ("pdf", ["Itau Empresas", "SISPAG - Comprovante de pagamentos em lote", "Favorecido Agencia Conta Valor", "JOAO DA SILVA 0123 45678-9 2.500,00", "MARIA SOUZA 0123 98765-4 3.100,00", "PEDRO LIMA 0456 11111-1 1.900,00", "Total 7.500,00"]),
    "lista so de nomes no extrato": ("csv", ["Data;Nome;Valor", "05/10/2026;JOAO DA SILVA;-2.500,00", "05/10/2026;MARIA SOUZA;-3.100,00", "05/10/2026;PEDRO LIMA;-1.900,00"]),
    "extrato em que quase tudo e salario de alguem": ("pdf", [*CONTA, "05/10/2026 SALARIO JOAO DA SILVA 2.500,00 D", "05/10/2026 SALARIO MARIA SOUZA 3.100,00 D", "05/10/2026 SALARIO PEDRO LIMA 1.900,00 D", "06/10/2026 TARIFA 5,00 D"]),
    "a folha numa pagina de dentro": ("pdf", [*CONTA, *COMUNS, "Creditos de salarios do dia 05/10/2026", *NOMES]),
    # Holerite e envelope.
    "holerite": ("pdf", ["Recibo de Pagamento de Salario", "JOAO DA SILVA", "Liquido a receber 2.100,00"]),
    "holerite sem titulo": ("pdf", ["EMPRESA MODELO LTDA", "Codigo 0012 JOAO DA SILVA CBO 411005 Admissao 01/02/2020", "Descricao Referencia Vencimentos Descontos", "Horas normais 220,00 2.500,00", "INSS 9,00 200,00", "Salario base 2.500,00 Base FGTS 2.500,00", "Valor liquido 2.300,00"]),
    "demonstrativo de pagamento": ("pdf", ["EMPRESA MODELO LTDA", "Demonstrativo de Pagamento Mensal", "Funcionario: MARIA SOUZA", "Vencimentos 3.100,00 Descontos 300,00", "Liquido 2.800,00"]),
    "contracheque": ("pdf", ["PREFEITURA MUNICIPAL", "Contra-cheque outubro/2026", "Servidor PEDRO LIMA matricula 9921", "Total de proventos 1.900,00"]),
    "envelope de pagamento": ("pdf", ["EMPRESA MODELO LTDA", "Envelope de pagamento", "JOAO DA SILVA outubro/2026", "Valor 2.100,00"]),
    "recibo de adiantamento": ("pdf", ["Recibo de adiantamento salarial", "Eu, MARIA SOUZA, recebi a quantia de R$ 1.240,00"]),
    # Rendimentos, rescisao, ferias, 13.
    "informe de rendimentos": ("pdf", ["Ministerio da Fazenda", "Comprovante de Rendimentos Pagos e de Imposto sobre a Renda Retido na Fonte", "Pessoa fisica beneficiaria dos rendimentos", "CPF 123.456.789-09 JOAO DA SILVA", "Total dos rendimentos (inclusive ferias) 32.500,00"]),
    "informe de rendimentos curto": ("pdf", ["Informe de rendimentos 2026", "MARIA SOUZA", "Rendimentos tributaveis 40.000,00"]),
    "rescisao": ("pdf", ["TRCT - Termo de Rescisao do Contrato de Trabalho", "Trabalhador PEDRO LIMA", "Saldo de salario 900,00"]),
    "verbas rescisorias": ("pdf", ["Demonstrativo de verbas rescisorias", "JOAO DA SILVA", "Aviso previo indenizado 2.500,00", "Ferias proporcionais 1.200,00", "Multa 40% 800,00"]),
    "verbas sem titulo": ("pdf", ["EMPRESA MODELO LTDA", "JOAO DA SILVA", "Saldo de salario 10 dias 833,33", "Aviso previo 2.500,00", "Ferias proporcionais 1.200,00"]),
    "recibo de ferias": ("pdf", ["Recibo de Ferias", "MARIA SOUZA", "Periodo aquisitivo 2025/2026", "Liquido 3.900,00"]),
    "aviso de ferias": ("pdf", ["Aviso de ferias", "Sr. PEDRO LIMA", "Gozo de 01/11/2026 a 30/11/2026"]),
    "decimo terceiro": ("pdf", ["EMPRESA MODELO LTDA", "Recibo de 13o salario - 1a parcela", "JOAO DA SILVA 1.250,00"]),
    "decimo terceiro em lista": ("pdf", ["EMPRESA MODELO LTDA", "13o salario 2026 - primeira parcela", "JOAO DA SILVA 1.250,00", "MARIA SOUZA 1.550,00"]),
    # Folha e relacao.
    "folha analitica": ("pdf", ["EMPRESA MODELO LTDA", "Folha de Pagamento Analitica 10/2026", "0012 JOAO DA SILVA 2.500,00 200,00 2.300,00"]),
    "resumo da folha": ("pdf", ["Resumo da Folha 10/2026", "Total de proventos 30.000,00", "Total de descontos 4.000,00"]),
    "relacao de empregados": ("pdf", ["Relacao de empregados", "JOAO DA SILVA Auxiliar 01/02/2020", "MARIA SOUZA Gerente 01/03/2021"]),
    "matricula com nome e valor": ("pdf", ["Relacao de creditos", "Matricula 00123 JOAO DA SILVA 2.500,00"]),
    "nome e salario": ("pdf", ["Declaracao", "Nome: JOAO DA SILVA", "Salario: R$ 2.500,00"]),
    "nome e salario sem centavos": ("pdf", ["Declaracao", "Nome: JOAO DA SILVA", "Salario: R$ 2500"]),
    "colunas": ("pdf", ["Relatorio gerencial", "Nome Cargo Salario", "JOAO DA SILVA Auxiliar 2.500,00"]),
    "colunas quebradas": ("pdf", ["Relatorio gerencial", "Nome", "Cargo", "Salario", "KAUANY ALBUQUERQUE", "Auxiliar", "2.500,00"]),
    "csv com salario sem centavos": ("csv", ["Nome;Cargo;Salario", "Joao da Silva;Auxiliar;2500", "Maria Souza;Gerente;3100"]),
    "csv com ponto decimal": ("csv", ["nome,cargo,salario", "Joao da Silva,Auxiliar,2500.00", "Maria Souza,Gerente,3100.50"]),
    "csv com remuneracao primeiro": ("csv", ["Remuneracao;Colaborador;CPF", "2500;Kauany Albuquerque;123.456.789-09"]),
    "txt com tabulacao": ("txt", ["Funcionario\tSalario base", "Kauany Albuquerque\t2500"]),
    # Outro papel com as pessoas dentro.
    "guia com a folha junto": ("pdf", [*GUIA, "Matricula 00123 JOAO DA SILVA", "Salario base 2.500,00"]),
    "fgts com detalhamento por cpf": ("pdf", [*FGTS, "Detalhamento por CPF:", "123.456.789-09 JOAO DA SILVA 2.500,00 200,00", "987.654.321-00 MARIA SOUZA 3.100,00 248,00"]),
    "fgts com um trabalhador so": ("pdf", [*FGTS, "Detalhamento por CPF: JOAO DA SILVA 2.500,00 200,00"]),
    "fgts com cpf escondido": ("pdf", [*FGTS, "Relacao de trabalhadores", "***.456.789-** KAUANY ALBUQUERQUE 2.500,00 200,00"]),
    "contrato de trabalho": ("pdf", ["Contrato individual de trabalho", "Clausula primeira: o salario mensal de R$ 2.500,00", "JOAO DA SILVA"]),
    "ficha de registro": ("pdf", ["Ficha de registro de empregado", "Nome JOAO DA SILVA CTPS 12345 serie 001", "Admissao 01/02/2020 Salario 2.500,00"]),
    "pro-labore com nome": ("pdf", ["Recibo de pro-labore", "JOAO DA SILVA", "Valor bruto 5.000,00 INSS 550,00"]),
    "vale transporte por empregado": ("pdf", ["Vale-transporte por funcionario 10/2026", "JOAO DA SILVA 220,00", "MARIA SOUZA 180,00"]),
    "pensao alimenticia": ("pdf", ["Relacao de pensao alimenticia descontada em folha", "Funcionario PEDRO LIMA Beneficiaria ANA LIMA 600,00"]),
}

COMUM = {
    "extrato": ("pdf", [*CONTA, *COMUNS]),
    "extrato com o total da folha": _extrato("08/10/2026 FOLHA DE PAGAMENTO 12.000,00 D", "08/10/2026 PAGTO SALARIOS 8.000,00 D", "09/10/2026 CREDITO EM CONTA SALARIO 10,00 D"),
    # Uma linha so, por mais que cite o oficio: o Contabil precisa do extrato.
    "extrato: salario com nome": _extrato("08/10/2026 PAGTO SALARIO JOAO DA SILVA 2.500,00 D"),
    "extrato: ferias com nome": _extrato("08/10/2026 PIX ENVIADO FERIAS MARIA SOUZA 2.500,00 D"),
    "extrato: nota 13": _extrato("08/10/2026 PAGTO NF 13 MADEIREIRA SANTOS 1.300,00 D"),
    "extrato: sal grosso": _extrato("08/10/2026 COMPRA SAL GROSSO MERCADO 30,00 D"),
    "extrato: vale refeicao": _extrato("08/10/2026 VALE REFEICAO TICKET SERVICOS 900,00 D"),
    "extrato: vale transporte": _extrato("08/10/2026 VALE TRANSPORTE RIOCARD 700,00 D"),
    "extrato: inss da folha": _extrato("08/10/2026 DARF INSS FOLHA RECEITA FEDERAL 3.000,00 D"),
    "extrato: jornal": _extrato("08/10/2026 FOLHA DE SAO PAULO 59,90 D"),
    "extrato: sispag": _extrato("08/10/2026 SISPAG SALARIOS 12.000,00 D", "08/10/2026 SISPAG FORNECEDORES 9.000,00 D"),
    "extrato: folha na linha de baixo": _extrato("08/10/2026 DEBITO AUTORIZADO 12.000,00 D", "FOLHA DE PAGAMENTO", "09/10/2026 PIX ENVIADO JOAO DA SILVA 50,00 D", "09/10/2026 PIX ENVIADO MARIA SOUZA 70,00 D"),
    "extrato: pix para pessoas": ("pdf", [*CONTA, "05/10/2026 PIX ENVIADO JOAO DA SILVA 50,00 D", "06/10/2026 PIX RECEBIDO MARIA SOUZA 90,00 C", "07/10/2026 PIX ENVIADO PEDRO LIMA 10,00 D"]),
    "extrato csv com um salario": ("csv", ["Data;Historico;Valor", "05/10/2026;SALARIO JOAO DA SILVA;-2.500,00", "06/10/2026;TARIFA;-5,00", "07/10/2026;PIX MARIA SOUZA;90,00"]),
    "extrato csv com o total": ("csv", ["Data;Historico;Valor", "05/10/2026;PAGTO SALARIOS;-2.500,00", "06/10/2026;PIX JOAO DA SILVA;-5,00"]),
    "sispag de fornecedores": ("pdf", [*BANCO, "Extrato de pagamentos em lote SISPAG - fornecedores", "05/10/2026 MADEIREIRA SANTOS LTDA 2.500,00", "05/10/2026 JOSE CARLOS PINTURAS ME 3.100,00", "05/10/2026 PAPELARIA CENTRAL 1.900,00"]),
    # Guias.
    "guia": ("pdf", GUIA),
    "guia que fala da folha": ("pdf", [*GUIA, "Folha de pagamento 10/2026"]),
    "guia do inss sobre a folha": ("pdf", [*GUIA, "1082 CP segurados - empregados 900,00", "1138 CP patronal sobre folha de salarios 334,56"]),
    "fgts do mes": ("pdf", FGTS),
    "gps": ("pdf", ["Guia da Previdencia Social - GPS", "Competencia 10/2026", "Valor do INSS sobre a remuneracao dos empregados 1.200,00", "Total 1.200,00"]),
    "darf de uma pessoa": ("pdf", ["Documento de Arrecadacao de Receitas Federais - DARF", "JOAO DA SILVA CPF 123.456.789-09 Carne-leao 1.234,56", "Valor total do documento 1.234,56"]),
    # Contas de consumo e imovel.
    "conta de luz": ("pdf", ["Companhia de Energia", "Nota Fiscal Conta de Energia Eletrica", "Matricula 123456 JOAO DA SILVA", "Consumo 210 kWh", "Total a pagar 230,00"]),
    "conta de agua": ("pdf", ["Companhia de Saneamento", "Matricula: 00123456-7 Cliente: JOAO DA SILVA Valor 89,90", "Hidrometro A12 consumo 12 m3"]),
    "matricula de imovel": ("pdf", ["Contrato de locacao", "Imovel da matricula 12.345 do registro de imoveis", "Aluguel de R$ 2.000,00"]),
    "iptu": ("pdf", ["Prefeitura Municipal - IPTU 2026", "Matricula do imovel 12.345 Contribuinte MARIA SOUZA", "Cota unica 1.900,00"]),
    # O oficio em prosa e em contas.
    "convencao coletiva": ("pdf", ["Convencao Coletiva de Trabalho 2026/2027", "Clausula terceira - Piso salarial: nenhum empregado recebera salario inferior a R$ 1.800,00", "Clausula quarta - Aviso previo, ferias proporcionais e 13o salario conforme a lei", "Clausula quinta - Horas extras com adicional de 60%", "JOAO DA SILVA Presidente do sindicato"]),
    "dre": ("pdf", ["Demonstracao do Resultado do Exercicio", "Receita bruta 100.000,00", "Despesas com pessoal 30.000,00", "Salarios e ordenados 20.000,00", "Pro-labore 5.000,00", "Ferias e 13o salario 3.000,00", "Lucro liquido 10.000,00"]),
    "balancete": ("pdf", ["Balancete de verificacao", "Salarios e ordenados a pagar 12.000,00", "Provisao de ferias 3.000,00", "FGTS a recolher 900,00", "Fornecedores 5.000,00", "JOAO DA SILVA conta corrente socio 1.000,00"]),
    "razao": ("pdf", ["Razao analitico", "Conta 4.1.1 Salarios e ordenados", "31/10/2026 Vr. ref. folha de pagamento 10/2026 12.000,00", "31/10/2026 Vr. ref. INSS sobre folha 3.000,00"]),
    # O servico do escritorio.
    "boleto de honorarios": ("pdf", ["Recibo do pagador", "Beneficiario ESCRITORIO MODELO", "Pagador JOAO DA SILVA CPF 123.456.789-09 Valor 900,00", "Honorarios contabeis e folha de pagamento de 12 funcionarios", "Valor do documento 900,00"]),
    "honorarios por item": ("pdf", ["Demonstrativo de honorarios", "Escrita fiscal 500,00", "Folha de pagamento 300,00", "Admissoes e rescisoes 100,00"]),
    "contrato do servico": ("pdf", ["Contrato de prestacao de servicos contabeis", "Clausula primeira: elaboracao da folha de pagamento, admissoes e ferias dos empregados", "Honorarios de R$ 1.500,00"]),
    "nota do servico": ("pdf", ["Nota Fiscal de Servicos Eletronica NFS-e", "Discriminacao: honorarios, folha de pagamento", "Valor total da nota 1.500,00"]),
    "nota para pessoa fisica": ("pdf", ["Nota Fiscal de Servicos Eletronica NFS-e", "Tomador do servico MARIA SOUZA CPF 123.456.789-09", "Consulta 400,00", "Valor total da nota 400,00"]),
    "proposta comercial": ("pdf", ["Proposta comercial", "Folha de pagamento ate 10 funcionarios: R$ 400,00 por mes", "Recibo de ferias e rescisao sob demanda"]),
    "recibo de aluguel": ("pdf", ["Recibo de aluguel", "Recebi de JOAO DA SILVA CPF 123.456.789-09 a quantia de R$ 2.000,00", "Referente ao mes de outubro"]),
    "contrato social": ("pdf", ["Contrato social da EMPRESA MODELO LTDA", "JOAO DA SILVA CPF 123.456.789-09 50.000 quotas R$ 50.000,00", "MARIA SOUZA CPF 987.654.321-00 50.000 quotas R$ 50.000,00", "Os socios terao retirada de pro-labore fixada de comum acordo"]),
    "procuracao": ("pdf", ["Procuracao", "Outorgante EMPRESA MODELO LTDA, por JOAO DA SILVA CPF 123.456.789-09", "Outorgado MARIA SOUZA, com poderes para assinar rescisoes e folha de pagamento"]),
    "certidao": ("pdf", ["Certificado de Regularidade do FGTS - CRF", "EMPRESA MODELO LTDA", "Validade 01/10/2026 a 30/10/2026"]),
    # Listas de gente que nao e empregado.
    "contas a pagar": ("pdf", ["Relatorio de contas a pagar - fornecedores", "MADEIREIRA SANTOS LTDA 05/10/2026 2.500,00", "JOAO DA SILVA PINTURAS ME 06/10/2026 900,00", "MARIA SOUZA (faxina) 07/10/2026 200,00"]),
    "vendas por cliente": ("pdf", ["Relatorio de vendas por cliente", "JOAO DA SILVA CPF 123.456.789-09 350,00", "MARIA SOUZA CPF 987.654.321-00 120,00"]),
    "csv de clientes": ("csv", ["Cliente;CPF;Total", "Joao da Silva;123.456.789-09;350,00", "Maria Souza;987.654.321-00;120,00"]),
    "csv de produtos": ("csv", ["Codigo;Produto;Preco", "13;Sal grosso 1 kg;4,50", "14;Folha A4 500;29,90"]),
    "aplicacao financeira": ("pdf", ["Banco X S.A.", "Informe de rendimentos financeiros 2026", "Pessoa juridica EMPRESA MODELO LTDA", "CDB rendimento 1.200,00"]),
    "ordem de servico": ("pdf", ["Ordem de servico 13", "Tecnico JOAO DA SILVA", "Troca de folha da porta 250,00"]),
    "nota de insumos": ("pdf", ["Nota Fiscal Eletronica DANFE", "SAL REFINADO 25KG 13 UN 50,00", "FOLHA DE LOURO 10,00", "VALE PRESENTE 100,00"]),
}
