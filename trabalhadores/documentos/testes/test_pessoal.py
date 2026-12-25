"""O dado de pessoal é achado pela estrutura, seja qual for o papel, e o que só cita a folha não vira folha."""
import io
import os
import sys
from itertools import product

import pytest
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

sys.path[:0] = [os.path.join(os.path.dirname(__file__), ".."), os.path.dirname(__file__)]

import conjunto_pessoal_2
import conjunto_pessoal_3
import conjunto_pessoal_4
import conjunto_pessoal_5
import exemplos as ex
from conjunto_pessoal import BANCO, COMUM, CONTA, DE_PESSOAL, GUIA
from heild_leitor.pessoal import achar_pessoa
from test_leitor import ler

# Os três foram escritos por quem não viu a regra. Na primeira medida de cada um, antes de qualquer ajuste, ela achou 35 de 50,
# 34 de 60 e 48 de 60 de pessoal, e deixou abertos 57 de 60, 68 de 70 e 67 de 70 comuns: é o que esperar de papel novo.
# O quinto é o da revisão, escrito por quem leu a regra: no `36668fcc` fechavam 27 de 50, e 49 de 50 comuns ficavam abertos.
# O que continua sem fechar é o limite declarado, e não se conserta por palavra: não traz o nome do lado do valor.
CEGOS = {2: conjunto_pessoal_2, 3: conjunto_pessoal_3, 4: conjunto_pessoal_4, 5: conjunto_pessoal_5}
NAO_FECHA = {"02 holerite sem titulo colunas soltas", "16 comprovante pix salario individual", "21 pro labore email", "33 pensao alimenticia oficio", "36 horas extras lista"}
TIPO = {"pdf": "application/pdf", "csv": "text/csv", "txt": "text/plain"}


def _le(tmp_path, caso):
    formato, linhas = caso
    return ler(tmp_path, ex.pdf(linhas) if formato == "pdf" else "\n".join(linhas).encode("latin-1"), TIPO[formato], formato)[1]


@pytest.mark.parametrize("caso", DE_PESSOAL)
def test_de_pessoal(tmp_path, caso):
    r = _le(tmp_path, DE_PESSOAL[caso])
    assert r["pessoal"] in ("folha", "holerite") and r["sinal_de_pessoal"], r


@pytest.mark.parametrize("caso", COMUM)
def test_comum(tmp_path, caso):
    r = _le(tmp_path, COMUM[caso])
    assert r["pessoal"] is None and r["sinal_de_pessoal"] is None and r["tipo"] not in ("folha", "holerite"), r


@pytest.mark.parametrize("n,caso", [(n, c) for n, m in CEGOS.items() for c in (*m.DE_PESSOAL, *m.COMUM)])
def test_os_conjuntos_cegos(tmp_path, n, caso):
    dele = caso in CEGOS[n].DE_PESSOAL
    r = _le(tmp_path, (CEGOS[n].DE_PESSOAL if dele else CEGOS[n].COMUM)[caso])
    if caso in NAO_FECHA:
        return check_nao_fecha(r)
    assert bool(r["pessoal"]) == dele and (dele or r["tipo"] not in ("folha", "holerite")), r


def check_nao_fecha(r):
    # Aberto para a equipe, mas sem tipo: ao acesso parcial do cliente ele não aparece (`tipoIncerto`).
    assert r["pessoal"] is None and not (r["tipo"] and r["confianca"] >= 0.8), r


def test_o_placar_da_revisao():
    m = conjunto_pessoal_5
    assert (len(m.DE_PESSOAL), len(m.COMUM), len(NAO_FECHA)) == (50, 50, 5)
    assert sum(m.ANTES[c] != "aberto" for c in m.DE_PESSOAL) == 27 and sum(m.ANTES[c] == "aberto" for c in m.COMUM) == 49
    assert all(m.ANTES[c] == "aberto" for c in (*NAO_FECHA, *m.ITEM1))


def _confirma(r) -> bool:
    """O leitor confirma o tipo sozinho? (`pacotes/arquivos/src/trabalhador/documentos.ts`)"""
    return bool(r["tipo"]) and r["confianca"] >= 0.8 and not r["pessoal"] and r["tipo"] not in ("folha", "holerite") and not r["sinal_de_pessoa"]


def test_o_custo_do_limiar_fraco(tmp_path):
    """Dos 50 comuns da revisão, quantos o leitor confirma sozinho: 28 sem o limiar fraco, 13 com ele. Dos de pessoal, nenhum."""
    lidos = [_le(tmp_path, x) for x in conjunto_pessoal_5.COMUM.values()]
    assert (sum(_confirma({**r, "sinal_de_pessoa": None}) for r in lidos), sum(map(_confirma, lidos))) == (28, 13)
    for m in CEGOS.values():
        assert not [c for c, x in m.DE_PESSOAL.items() if _confirma(_le(tmp_path, x))]


EMPRESA = "CNPJ 11.222.333/0001-81 PADARIA SOL LTDA"
FRACO = {
    "recibo de acerto": (["RECIBO DE ACERTO FINAL", "Recebi da empresa a quantia de R$ 3.200,00", "referente ao encerramento das minhas atividades.", "PENELOPE ARANTES CPF 390.533.447-05"], "recibo", "cpf"),
    "recibo de acerto sem cpf": (["RECIBO", "Recebi da empresa a quantia de R$ 3.200,00 referente ao acerto final", "PENELOPE ARANTES"], "recibo", "vocabulario"),
    "guia assistencial": (["GUIA DE RECOLHIMENTO - Contribuição assistencial", EMPRESA, "JOAO DA SILVA 45,00", "MARIA SOUZA 45,00", "PEDRO ALVES 45,00"], "guia", "lista_de_pessoas"),
    "guia assistencial sem nomes": (["GUIA DE RECOLHIMENTO - Contribuição assistencial", EMPRESA, "Total 135,00"], "guia", "vocabulario"),
    "procuracao para a verba": (["PROCURAÇÃO", "Outorgo poderes para sacar a verba rescisória junto ao banco"], "procuracao", "vocabulario"),
    "gps do autonomo": (["Guia da Previdência Social - GPS", "NIT 123.45678.90-1", "contribuinte individual, salário de contribuição 2.000,00"], "guia", "vocabulario"),
    "fgts com os nomes": (["GFD - Guia do FGTS Digital " + EMPRESA, "Trabalhador JOAO DA SILVA 160,00", "Trabalhador MARIA SOUZA 180,00"], "guia", "lista_de_pessoas"),
    "das": (["Documento de Arrecadação do Simples Nacional", EMPRESA, "Total 1.250,00"], "guia", None),
    "darf": (["Documento de Arrecadação de Receitas Federais DARF", EMPRESA, "0561 IRRF - RENDIMENTO DO TRABALHO ASSALARIADO 520,00"], "guia", None),
    "gps da empresa": (["Guia da Previdência Social - GPS", EMPRESA, "Valor do INSS sobre a remuneração dos empregados 1.200,00"], "guia", None),
    "fgts sem nomes": (["GRF - GUIA DE RECOLHIMENTO DO FGTS", EMPRESA, "Qtde trabalhadores 3 Remuneração 5.432,65 Total a recolher 434,61"], "guia", None),
    "certidao": (["CERTIDÃO NEGATIVA DE DÉBITOS", EMPRESA], "certidao", None),
    "gps que diz folha de pagamento": (["Guia da Previdência Social - GPS", EMPRESA, "Valor do INSS sobre a folha de pagamento 1.200,00"], "guia", None),
    "gps sobre a folha com os nomes": (["Guia da Previdência Social - GPS", EMPRESA, "Valor do INSS sobre a folha de pagamento 1.200,00", "JOAO DA SILVA 160,00", "MARIA SOUZA 180,00"], "guia", "lista_de_pessoas"),
    "gps sobre a folha com um nome": (["Guia da Previdência Social - GPS", EMPRESA, "Valor do INSS sobre a folha de pagamento 1.200,00", "JOAO DA SILVA 160,00"], "guia", "vocabulario"),
    "fgts de cnpj alfanumerico": (["GFD - Guia do FGTS Digital", "CNPJ 12.ABC.345/01DE-35 PADARIA SOL", "Quantidade de trabalhadores 7 Total a recolher 994,61"], "guia", None),
    "darf da raiz alfanumerica": (["Documento de Arrecadação de Receitas Federais", "CNPJ 12.ABC.345 PADARIA SOL", "1138 CP PATRONAL - EMPREGADOS/AVULSOS 2.340,00"], "guia", None),
    "darf sem dizer de quem": (["Documento de Arrecadação de Receitas Federais", "1138 CP PATRONAL - EMPREGADOS/AVULSOS 2.340,00"], "guia", "vocabulario"),
}


@pytest.mark.parametrize("caso", FRACO)
def test_o_sinal_fraco_so_impede_a_confirmacao(tmp_path, caso):
    linhas, tipo, sinal = FRACO[caso]
    r = _le(tmp_path, ("pdf", linhas))
    # Para a equipe nada muda: o tipo é o que se achou, e o papel não fecha.
    assert (r["tipo"], r["sinal_de_pessoa"]) == (tipo, sinal) and r["confianca"] >= 0.8, r
    assert r["pessoal"] is None


@pytest.mark.parametrize("caso", conjunto_pessoal_5.ITEM1)
def test_os_tres_da_pasta_confirmada(tmp_path, caso):
    assert _le(tmp_path, conjunto_pessoal_5.ITEM1[caso])["sinal_de_pessoal"] == "duvida"


def test_o_extrato_da_folha_tem_os_lancamentos_lidos(tmp_path):
    for caso in ("extrato do pagamento da folha", "extrato de conta com a folha no titulo"):
        r = _le(tmp_path, DE_PESSOAL[caso])
        assert r["pessoal"] == "folha" and len(r["extrato"]["lancamentos"]) == 3, caso


def test_o_sinal_em_qualquer_pagina_e_em_qualquer_formato(tmp_path):
    # Muito depois das primeiras páginas, que é onde o tipo é decidido.
    _, r, _ = ler(tmp_path, ex.pdf_em_paginas([GUIA, *[["Texto da guia sem nada de mais na linha"] * 30] * 30, ["Matricula 00123 JOAO DA SILVA", "Salario base 2.500,00"]]), "application/pdf")
    assert r["tipo"] == "guia" and r["pessoal"] == "folha"
    # Uma linha de salário com nome não faz do extrato um papel de pessoal. A relação inteira faz.
    _, r, _ = ler(tmp_path, "Data;Histórico;Valor\n05/10/2026;SALARIO JOAO DA SILVA;-2.500,00\n06/10/2026;TARIFA;-5,00\n".encode(), "text/csv", "csv")
    assert r["tipo"] == "extrato" and r["pessoal"] is None and len(r["extrato"]["lancamentos"]) == 2
    _, r, _ = ler(tmp_path, "Data;Histórico;Valor\n05/10/2026;PAGTO SALARIOS;-2.500,00\n06/10/2026;PIX JOAO DA SILVA;-5,00\n".encode(), "text/csv", "csv")
    assert r["pessoal"] is None
    ofx = lambda *ds: ("<OFX><BANKTRANLIST>" + "".join(f"<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261002<TRNAMT>-2500.00<MEMO>{d}</STMTTRN>" for d in ds) + "</BANKTRANLIST></OFX>").encode()
    assert ler(tmp_path, ofx("SALARIO JOAO DA SILVA", "SALARIO MARIA SOUZA"), "application/x-ofx", "ofx")[1]["pessoal"] == "folha"
    for ds in (("SALARIO JOAO DA SILVA",), ("PAGTO FORNECEDOR",), ("SALARIO JOAO DA SILVA", "TARIFA", "ALUGUEL")):
        assert ler(tmp_path, ofx(*ds), "application/x-ofx", "ofx")[1]["pessoal"] is None
    # O evento do eSocial tem o CPF e o salário nas etiquetas.
    assert ler(tmp_path, b"<eSocial><evtRemun><cpfTrab>12345678909</cpfTrab><vrRubr>2500.00</vrRubr></evtRemun></eSocial>", "application/xml", "xml")[1]["pessoal"] == "folha"


def test_o_tamanho_do_extrato_nao_muda_o_que_uma_linha_diz(tmp_path):
    """A linha de salário no meio de muitas, e a relação da folha com muita gente."""
    linhas = [f"{d:02d}/10/2026 PAGTO FORNECEDOR {d} {d}0,00 D" for d in range(1, 28)]
    citam = ["10/10/2026 SALARIO JOAO DA SILVA 2.500,00 D", "10/10/2026 SALARIO MARIA SOUZA 3.100,00 D", "11/10/2026 FOLHA DE PAGAMENTO 9.000,00 D", "12/10/2026 VALE TRANSPORTE 700,00 D"]
    for c in range(1, 5):
        assert _le(tmp_path, ("pdf", [*CONTA, *linhas[:9], *citam[:c], *linhas[9:27]]))["pessoal"] is None, c
    gente = [f"05/10/2026 {n} DE OLIVEIRA {i + 1}.500,00" for i, n in enumerate(("JOAO", "MARIA", "PEDRO", "ANA", "JOSE", "CARLOS", "PAULA"))]
    for n in (1, 2, 7):
        assert _le(tmp_path, ("pdf", [*BANCO, "Extrato de Pagamentos - Folha de Pagamento 10/2026", *gente[:n]]))["pessoal"] == "folha", n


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


def _guia_com(desenhar) -> bytes:
    """A guia na primeira página e, na segunda, um cabeçalho de texto com o que `desenhar` puser."""
    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    for i, l in enumerate(GUIA):
        c.drawString(50, 780 - 24 * i, l)
    c.showPage()
    c.drawString(50, 800, "Anexo da guia, pagina 2 de 2, com o cabecalho escrito")
    desenhar(c)
    c.showPage()
    c.save()
    return b.getvalue()


def test_a_digitalizacao_em_tiras_e_a_anotacao_sao_parte_nao_lida(tmp_path):
    imagem = lambda n=0: ImageReader(io.BytesIO(ex.foto([f"CNPJ 98.765.432/0001-98 {n}"])))

    def tiras(quantas, largura, altura):
        return lambda c: [c.drawImage(imagem(i), 0, 700 - (i + 1) * altura, width=largura, height=altura) for i in range(quantas)]

    def grupo(c):
        c.beginForm("g")
        c.drawImage(imagem(), 0, 300, width=595, height=300)
        c.endForm()
        c.doForm("g")

    for nome, d in {"uma": tiras(1, 595, 400), "oito tiras": tiras(8, 595, 80), "menor": tiras(1, 300, 200), "muitas pequenas": tiras(12, 150, 55), "num grupo": grupo}.items():
        assert ler(tmp_path, _guia_com(d), "application/pdf")[1]["faltou"] == ["pagina_de_imagem"], nome
    # O logotipo e o QR não escondem texto.
    assert ler(tmp_path, _guia_com(tiras(2, 100, 80)), "application/pdf")[1]["faltou"] == []
    assert ler(tmp_path, _guia_com(lambda c: c.freeTextAnnotation("CNPJ 98.765.432/0001-98", DA="/Helv 12 Tf 0 g", Rect=(50, 500, 300, 550))), "application/pdf")[1]["faltou"] == ["anotacao"]
    assert ler(tmp_path, _guia_com(lambda c: c.linkURL("https://exemplo.com.br", (50, 500, 300, 550))), "application/pdf")[1]["faltou"] == []


# ---- as escritas do CPF, e os números que têm onze algarismos seguidos e não são um

ESCRITAS_DE_CPF = [
    "CPF/MF 52998224725", "CPF sob o n. 52998224725", "CPF 529 982 247 25", "CPF nº 52998224725",
    "CPF n° 529.982.24725", "C.P.F. 52998224725", "C.P.F.: 529.982.247/25", "CPF do titular: 52998224725",
    "529982247-25", "529.982.247.25", "123 456 789 09", "LUZIA CAMPOS 52998224725",
    "C P F 52998224725", "cpf52998224725", "CPF: 5 2 9 9 8 2 2 4 7 2 5", "5|2|9|9|8|2|2|4|7|2|5",
    "CPF - 529-982-247-25", "CPF 529.982.247 - 25", "CPF 529 . 982 . 247 - 25", "CPF 529–982–247–25",
    "529\u00a0982\u00a0247\u00a025", "CPFs: 52998224725 e 12345678909", "CPF/CNPJ: 52998224725", "CNPJ/CPF 529 982 247-25",
    "CPF (somente números) 52998224725", "CPF do(a) empregado(a) nº 11122233344", "CPF 1º titular: 52998224725", "CPF ***.982.247-**",
    "CPF ***982247**", "***982247**", "CPF xxx.982.247-xx", "CPF 529.98Z.247-2S",
    "CPF S2998224725", "CPF: 12.345.678-90", "CPF 5299822472 5", "inscrita no C.P.F./M.F. sob o número 529.982.247-25",
    "portadora do CPF de número 52998224725", "CPF\n52998224725", "NOME;CPF;VALOR\nLUZIA CAMPOS;52998224725;2.500,00", "CPF 529_982_247_25",
    "529,982,247-25", "CPF 52998224725 2.500,00", "52998224725 01/10/2026 2.500,00", "CPF: 01234567890",
    "CPF 1234567890",
    # A leitura de 24/12: colado a letras, com a forma de um CNPJ alfanumérico, e com letra de OCR sem rótulo.
    "PIX39053344705", "CPF39O53344705", "390.533.447-O5", "39O.533.447-O5", "39O53344705", "Ref39053344705", "REF390533447-05", "REF 390533447-05",
    "DOC39053344705", "TED39053344705", "CIC39053344705", "CHAVE39053344705", "PIX 390 533 447 05", "39053344705PIX", "39O 533 447 O5", "E390533447O5",
    # A planilha comeu o zero da frente, ou os dois.
    "Joao Pereira 1234567890 2.150,00", "Joao Pereira;1234567890;2.150,00", "Marcos Lima 12.345.678-90 1.800,00",
    # O rótulo com o número pela metade.
    "CPF final 447-05", "CPF terminado em 447-05", "CPF ***.***.447-05", "CPF: ...447-05", "CPF n. 447-05", "CPF xxx.xxx.xxx-05", "CPF 5299", "CPF parcial 390.533",
    # A releitura de 24/12: duas distorções juntas, o rótulo com menos ainda do número, e o número ao lado de um nome sem valor na linha.
    "PIX39O53344705", "PIX39O533447O5", "CHAVE202S41169-30", "CPF de final 447", "CPFfinal 44Z", "final 447-O5 do CPF", "CPF: 3 últimos dígitos 705",
    "Ana Beatriz Fontes 1234567890", "Ana Beatriz Fontes 39O5334470", "3905334470 Penelope Arantes", "CPFL2345678909",
]
NAO_SAO_CPF = [
    "34191.79001 01043.510047 91020.150008 1 96610000015000", "34191790010104351004791020150008196610000015000", "85800000012-3 34560328263-1 32007202631-5 12345678901-2", "85800000012 3 34560328263 1 32007202631 5 12345678901 2",
    "858000000123345603282631320072026315123456789012", "34191966100000150001790010104351009102015000", "12.345.678/0001-95", "12345678000195",
    "CNPJ 12 345 678/0001-95", "3526 1012 3456 7800 0195 5500 1000 0001 2310 0000 1234", "35261012345678000195550010000001231000001234", "CPF/CNPJ: 12.345.678/0001-95",
    "CPF/CNPJ 12345678000195 emissao 10/10/2026", "Numero do documento 07.20.26315.1234567-8", "(62) 99812-3456", "Fone 62 99812 3456",
    "CNPJ 11.222.333/0001-81 IE 10.123.456-7", "CPF: nao informado. Vencimento 20/11/2026 Valor 1.234,56", "NSU 000123456789 AUT 123456", "Protocolo 2026.0001.2345.678",
    "CPF nao informado 20/11/2026 100,00", "agencia 1234 conta 12345-6 valor 100,00", "12ABC34501DE35", "1.234,56 2.345,67 890,12",
    "CPF na nota: nao", "CPF nao informado 1.234,56", "CPF 20/11/2026", "CPF 100,00", "CPF: isento art. 12", "Pedido 1234567890 2.150,00", "Fone (62) 3234-5678 R$ 100,00", "CPF/CNPJ do sacado: 12.ABC.345/01DE-35",
    "CPFL Paulista instalacao 12345678", "Nosso Numero 12345678901", "Conta Contrato 1234567890", "Protocolo de entrega 1234567891", "Padaria Sol Ltda 1234567891", "Rua Joao da Silva 1234567890", "|I010|G|9.00|", "Final 447 do contrato",
]


@pytest.mark.parametrize("escrita", ESCRITAS_DE_CPF)
def test_o_cpf_vale_seja_como_for_que_o_escreveram(escrita):
    # O caso da releitura: o recibo sem uma palavra de trabalho, e a pessoa logo abaixo.
    assert achar_pessoa("RECIBO\nRecebi a quantia de R$ 3.200,00\nreferente ao combinado na saida\nLUZIA CAMPOS\n" + escrita, "recibo") == "cpf"


# O que o OCR põe no lugar de cada algarismo (a regra da coordenação, 24/12/2026).
TROCAS = {"0": "O", "1": "lI", "5": "S", "8": "B", "2": "Z", "6": "G"}
PARTIR = {
    "junto": lambda n: n, "pontos": lambda n: f"{n[:3]}.{n[3:6]}.{n[6:9]}-{n[9:]}", "hífen": lambda n: f"{n[:9]}-{n[9:]}", "espaços": lambda n: f"{n[:3]} {n[3:6]} {n[6:9]} {n[9:]}",
    "um a um": " ".join, "sublinhado": lambda n: f"{n[:3]}_{n[3:6]}_{n[6:9]}_{n[9:]}", "travessão": lambda n: f"{n[:3]}–{n[3:6]}–{n[6:9]}–{n[9:]}", "no meio": lambda n: f"{n[:9]} {n[9:]}",
}


def _cpf(r) -> str:
    n = ("0" if r.random() < 0.25 else r.choice("123456789")) + "".join(r.choice("0123456789") for _ in range(8))
    for _ in range(2):
        n += str(sum(int(c) * p for c, p in zip(n, range(len(n) + 1, 1, -1))) * 10 % 11 % 10)
    return n


def _com_trocas(n: str, quantas: int, r) -> str | None:
    onde = [i for i, c in enumerate(n) if c in TROCAS]
    if len(onde) < quantas:
        return None
    trocar = set(r.sample(onde, quantas))
    return "".join(r.choice(TROCAS[c]) if i in trocar else c for i, c in enumerate(n))


def escritas_com_distorcoes(semente: int, cpfs: int):
    """Um a três algarismos trocados por letra, com cada outra distorção: colado, partido, pela metade, sem o zero da frente, sem rótulo ao lado de um nome."""
    import random

    r = random.Random(semente)
    for _ in range(cpfs):
        n = _cpf(r)
        for quantas in range(4):
            for antes, partir in product(["", "PIX", "REF", "DOC", "TED", "E", "CHAVE", "Ref.", "CPF", "CPF ", "CPF/MF n. ", "C.P.F. "], PARTIR.values()):
                if t := _com_trocas(n, quantas, r):
                    yield antes + partir(t)
            if t := _com_trocas(n, quantas, r):
                yield t + "PIX"
                for rotulo, pedaco in product(["CPF final ", "CPF de final ", "CPF terminado em ", "CPFfinal", "CPF com os últimos dígitos ", "CPF ***.***."], [f"{t[6:9]}-{t[9:]}", t[6:9], t[8:]]):
                    if any(c.isdigit() for c in pedaco):
                        yield rotulo + pedaco
            for nome, numero in product(["Ana Beatriz Fontes", "Penelope Arantes", "JOAO DA SILVA", "Zuleide Quaresma"], [n.lstrip("0"), n[1:], n[:-1]]):
                if len(numero) >= 10 and (t := _com_trocas(numero, quantas, r)):
                    yield from (f"{nome} {t}", f"{t} {nome}", f"{nome} {t} 2.150,00", f"{nome};{t};2.150,00")


def test_as_distorcoes_do_cpf_juntas_seguram_o_papel():
    """Geradas, e não escolhidas à mão: `PIX39O53344705` escapava porque junta duas, e forma um CNPJ alfanumérico válido por acaso."""
    recibo = "RECIBO\nRecebi a quantia de R$ 3.200,00\nreferente ao combinado na saida\n"
    escritas = list(escritas_com_distorcoes(0, 25))
    assert len(escritas) > 10_000
    assert [e for e in escritas if achar_pessoa(recibo + e, "recibo") != "cpf"] == []


@pytest.mark.parametrize("numero", NAO_SAO_CPF)
def test_o_numero_que_nao_e_cpf_nao_segura_o_papel(numero):
    assert achar_pessoa("BOLETO DE COBRANCA\nPagavel em qualquer banco\n" + numero, "boleto") is None


def test_o_imposto_pis_nao_e_sinal_de_trabalho():
    """`PIS` é tributo e nome de campo. A pessoa aparece quando o número dela está ao lado."""
    empresa = "CNPJ 12.345.678/0001-95 PADARIA EXEMPLO LTDA"
    for papel in ("DARF\n{}\nCodigo 8109 PIS - Faturamento\nTotal 640,00", "Guia da Previdencia Social - GPS\n{}\n5 - Identificador CNPJ/CEI/NIT/PIS/PASEP 12.345.678/0001-95\nTotal 640,00", "Documento de Arrecadacao do Simples Nacional - DAS\n{}\nIRPJ 10,00 CSLL 10,00 PIS 5,00 INSS 20,00\nTotal 45,00"):
        assert achar_pessoa(papel.format(empresa) + "\nContribuicao sobre a folha de pagamento", "guia") is None, papel
    for numero in ("PIS 123.45678.90-1", "NIT/PIS/PASEP: 12345678901", "PIS do trabalhador: 123.45678.90-1"):
        assert achar_pessoa(f"Guia da Previdencia Social - GPS\n{empresa}\n{numero}\nsalario de contribuicao 2.000,00", "guia") == "vocabulario", numero
