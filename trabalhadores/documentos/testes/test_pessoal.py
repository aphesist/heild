"""O dado de pessoal é achado seja qual for o papel, e o extrato e o contrato comuns não viram folha."""
import os
import sys

import pytest

sys.path[:0] = [os.path.join(os.path.dirname(__file__), ".."), os.path.dirname(__file__)]

import exemplos as ex
from test_leitor import ler

BANCO = ["Banco X S.A.", "Agencia 1234 Conta 12345-6"]
CONTA = ["Banco X S.A.", "Extrato de conta corrente", "Agencia 1234 Conta 12345-6", "Periodo: 01/10/2026 a 31/10/2026"]
COMUNS = ["05/10/2026 DARF 100,00 D", "06/10/2026 PIX RECEBIDO ANA SOUZA 50,00 C", "07/10/2026 TARIFA 5,00 D"]
NOMES = ["05/10/2026 JOAO DA SILVA 2.500,00", "05/10/2026 MARIA SOUZA 3.100,00", "05/10/2026 PEDRO LIMA 1.900,00"]
GUIA = ["Documento de Arrecadacao de Receitas Federais - DARF", "CNPJ 12.345.678/0001-95", "Data de vencimento 20/11/2026", "Valor total do documento 1.234,56"]

DE_PESSOAL = {
    "extrato do pagamento da folha": [*BANCO, "Extrato de Pagamentos - Folha de Pagamento 10/2026", *NOMES],
    "extrato de conta com a folha no titulo": [*CONTA, "Folha de Pagamento 10/2026", *NOMES],
    "folha com outro nome": [*CONTA, "FOPAG 10/2026", *NOMES],
    "pagamento de pessoal": [*CONTA, "Pagamento de pessoal", *NOMES],
    "folha pagto": [*CONTA, "Folha Pagto Outubro", *NOMES],
    "pagamentos a funcionarios": [*BANCO, "Extrato de pagamentos a funcionarios", *NOMES],
    "credito de salarios": [*CONTA, "Credito de salarios", *NOMES],
    "salario com nome numa linha do extrato": [*CONTA, *COMUNS, "08/10/2026 PAGTO SALARIO JOAO DA SILVA 2.500,00 D"],
    "ferias com nome numa linha do extrato": [*CONTA, *COMUNS, "08/10/2026 PIX ENVIADO FERIAS MARIA SOUZA 2.500,00 D"],
    "matricula": ["Relacao de creditos", "Matricula 00123 JOAO DA SILVA 2.500,00"],
    "nome e salario": ["Declaracao", "Nome: JOAO DA SILVA", "Salario: R$ 2.500,00"],
    "colunas": ["Relatorio gerencial", "Nome Cargo Salario", "JOAO DA SILVA Auxiliar 2.500,00"],
    "holerite": ["Recibo de Pagamento de Salario", "JOAO DA SILVA", "Liquido a receber 2.100,00"],
    "guia com a folha junto": [*GUIA, "Matricula 00123 JOAO DA SILVA", "Salario base 2.500,00"],
    "contrato de trabalho": ["Contrato individual de trabalho", "Clausula primeira: o salario mensal de R$ 2.500,00", "JOAO DA SILVA"],
    "guia que fala da folha": [*GUIA, "Folha de pagamento 10/2026"],
}
COMUM = {
    "extrato": [*CONTA, *COMUNS],
    "extrato com o total da folha": [*CONTA, *COMUNS, "08/10/2026 FOLHA DE PAGAMENTO 12.000,00 D", "08/10/2026 PAGTO SALARIOS 8.000,00 D", "09/10/2026 CREDITO EM CONTA SALARIO 10,00 D"],
    "guia": GUIA,
    "contrato do servico": ["Contrato de prestacao de servicos contabeis", "Clausula primeira: elaboracao da folha de pagamento, admissoes e ferias dos empregados", "Honorarios de R$ 1.500,00"],
    "nota do servico": ["Nota Fiscal de Servicos Eletronica NFS-e", "Discriminacao: honorarios, folha de pagamento", "Valor total da nota 1.500,00"],
    "escritura": ["Contrato de locacao", "Imovel da matricula 12.345 do registro de imoveis", "Aluguel de R$ 2.000,00"],
    "balancete": ["Balancete de verificacao", "Salarios e ordenados a pagar 12.000,00", "Provisao de ferias 3.000,00", "FGTS a recolher 900,00", "Fornecedores 5.000,00"],
}


@pytest.mark.parametrize("caso", DE_PESSOAL)
def test_de_pessoal(tmp_path, caso):
    _, r, _ = ler(tmp_path, ex.pdf(DE_PESSOAL[caso]), "application/pdf")
    assert r["pessoal"] in ("folha", "holerite") and r["sinal_de_pessoal"], r


@pytest.mark.parametrize("caso", COMUM)
def test_comum(tmp_path, caso):
    _, r, _ = ler(tmp_path, ex.pdf(COMUM[caso]), "application/pdf")
    assert r["pessoal"] is None and r["sinal_de_pessoal"] is None and r["tipo"] not in ("folha", "holerite"), r


def test_o_extrato_da_folha_tem_os_lancamentos_lidos(tmp_path):
    for caso in ("extrato do pagamento da folha", "extrato de conta com a folha no titulo"):
        _, r, _ = ler(tmp_path, ex.pdf(DE_PESSOAL[caso]), "application/pdf")
        assert r["pessoal"] == "folha" and len(r["extrato"]["lancamentos"]) == 3, caso


def test_o_sinal_em_qualquer_pagina_e_em_qualquer_formato(tmp_path):
    # Muito depois das primeiras páginas, que é onde o tipo é decidido.
    _, r, _ = ler(tmp_path, ex.pdf_em_paginas([GUIA, *[["Texto da guia sem nada de mais na linha"] * 30] * 30, ["Matricula 00123 JOAO DA SILVA", "Salario base 2.500,00"]]), "application/pdf")
    assert r["tipo"] == "guia" and r["pessoal"] == "folha"
    _, r, _ = ler(tmp_path, "Data;Histórico;Valor\n05/10/2026;SALARIO JOAO DA SILVA;-2.500,00\n06/10/2026;TARIFA;-5,00\n".encode(), "text/csv", "csv")
    assert r["tipo"] == "extrato" and r["pessoal"] == "folha" and len(r["extrato"]["lancamentos"]) == 2
    _, r, _ = ler(tmp_path, "Data;Histórico;Valor\n05/10/2026;PAGTO SALARIOS;-2.500,00\n06/10/2026;PIX JOAO DA SILVA;-5,00\n".encode(), "text/csv", "csv")
    assert r["pessoal"] is None
    ofx = "<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261002<TRNAMT>-2500.00<MEMO>{}</STMTTRN></BANKTRANLIST></OFX>"
    assert ler(tmp_path, ofx.format("SALARIO JOAO DA SILVA").encode(), "application/x-ofx", "ofx")[1]["pessoal"] == "folha"
    assert ler(tmp_path, ofx.format("PAGTO FORNECEDOR").encode(), "application/x-ofx", "ofx")[1]["pessoal"] is None


def test_o_que_nao_foi_lido_e_dito(tmp_path):
    assert ler(tmp_path, ex.pdf(GUIA), "application/pdf")[1]["faltou"] == []
    assert ler(tmp_path, ex.pdf_digitalizado(GUIA), "application/pdf")[1]["faltou"] in (["pagina_de_imagem"], ["pagina_sem_texto"])
    assert ler(tmp_path, ex.foto(GUIA), "image/png")[1]["faltou"] in (["pagina_de_imagem"], ["pagina_sem_texto"])


def test_a_pagina_que_faltou_e_dita_no_meio_e_depois_do_teto(tmp_path):
    pagina = ["Linha comum da guia, sem nada de mais"] * 3
    r = ler(tmp_path, ex.pdf_em_paginas([GUIA, None, pagina]), "application/pdf")[1]
    assert r["tipo"] == "guia" and "pagina_sem_texto" in r["faltou"]
    r = ler(tmp_path, ex.pdf_em_paginas([GUIA, *[pagina] * 299]), "application/pdf")[1]
    assert r["paginas_lidas"] == 300 and r["faltou"] == []
    r = ler(tmp_path, ex.pdf_em_paginas([GUIA, *[pagina] * 300]), "application/pdf")[1]
    assert (r["paginas"], r["paginas_lidas"], r["faltou"]) == (301, 300, ["paginas"])
    assert ler(tmp_path, ("\n".join(GUIA) + "\n" + "texto comum\n" * 180_000).encode(), "text/plain", "txt")[1]["faltou"] == ["texto_cortado"]
