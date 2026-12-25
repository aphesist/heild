import json
import os
import subprocess
import sys

import pytest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [AQUI, os.path.dirname(AQUI)]
import exemplos as ex  # noqa: E402
from heild_leitor.campos import achar_cnpjs, cnpj_valido, cpf_valido, digitos_do_cnpj, extrair, normalizar_cnpj, tipo_do_texto  # noqa: E402
from heild_leitor.extrato import _centavos, _centavos_ofx, ler_csv, ler_ofx, ler_texto  # noqa: E402


def ler(tmp_path, dados, tipo, extensao=""):
    """Pelo programa, como a ponte chama: outro processo, sem variável de ambiente."""
    entrada = tmp_path / "entrada"
    entrada.write_bytes(dados)
    r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(AQUI), "leitor.py"), "--entrada", str(entrada), "--saida", str(tmp_path), "--tipo", tipo, "--extensao", extensao],
                       capture_output=True, env={"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "OMP_THREAD_LIMIT": "1"}, timeout=120)
    return r.returncode, json.loads(r.stdout) if r.returncode == 0 else None, (tmp_path / "texto.txt").read_text() if (tmp_path / "texto.txt").exists() else ""


def test_guia_em_pdf(tmp_path):
    c, r, texto = ler(tmp_path, ex.pdf(ex.GUIA), "application/pdf")
    assert c == 0 and r["origem_texto"] == "pdf" and r["tipo"] == "guia" and r["confianca"] >= 0.8
    assert r["campos"] == {"cnpjs": ["12345678000195"], "cpfs": [], "competencia": "2026-10", "vencimento": "2026-11-20", "data_emissao": None, "valor_centavos": 123456, "valor_conferir": None, "codigo_barras": "858000000123345603282631320072026315123456789012", "numero": "07.20.26315.1234567-8"}
    assert "Padaria Exemplo" in texto
    assert (tmp_path / "miniatura.webp").read_bytes()[:4] == b"RIFF"


@pytest.mark.parametrize("dados,tipo", [(ex.foto(ex.HOLERITE), "image/png"), (ex.foto(ex.HOLERITE, "JPEG"), "image/jpeg"), (ex.pdf_digitalizado(ex.HOLERITE), "application/pdf")], ids=["png", "jpeg", "pdf"])
def test_ocr_em_portugues_devolve_campos(tmp_path, dados, tipo):
    c, r, texto = ler(tmp_path, dados, tipo)
    assert c == 0 and r["origem_texto"] == "ocr" and r["tipo"] == "holerite" and r["confianca"] >= 0.8
    assert r["campos"]["cnpjs"] == ["12345678000195"] and r["campos"]["cpfs"] == ["52998224725"]
    assert r["campos"]["competencia"] == "2026-10" and r["campos"]["valor_centavos"] == 228735
    assert "Salário" in texto and r["miniatura"]


def test_extrato_ofx(tmp_path):
    c, r, _ = ler(tmp_path, ex.OFX, "application/x-ofx", "ofx")
    e = r["extrato"]
    assert c == 0 and r["tipo"] == "extrato" and (e["banco"], e["agencia"], e["conta"], e["inicio"], e["fim"], e["saldo_final_centavos"]) == ("Banco Fictício", "1234", "567890", "2026-10-01", "2026-10-31", 146410)
    assert e["lancamentos"] == [{"data": "2026-10-02", "descricao": "PIX RECEBIDO · Cliente A & Filhos", "valor_centavos": 50000, "id": "A1", "conferir": None}, {"data": "2026-10-05", "descricao": "TARIFA", "valor_centavos": -3590, "id": "A2", "conferir": None}]
    assert e["descartadas"] == [] and r["avisos"] == []


def test_extrato_csv(tmp_path):
    _, r, _ = ler(tmp_path, ex.CSV, "text/csv", "csv")
    assert r["tipo"] == "extrato" and r["campos"]["competencia"] == "2026-10" and r["extrato"]["saldo_final_centavos"] == 146410
    assert [(x["data"], x["valor_centavos"], x["id"]) for x in r["extrato"]["lancamentos"]] == [("2026-10-02", 50000, "111"), ("2026-10-05", -3590, "112")]


def test_csv_com_credito_e_debito():
    e = ler_csv("Data,Descrição,Crédito,Débito\n2026-10-02,Venda,\"1,234.50\",\n2026-10-03,Compra,,99.90\n")
    assert [x["valor_centavos"] for x in e["lancamentos"]] == [123450, -9990]
    assert ler_csv("nome;idade\nAna;3\n") is None


def test_csv_com_valor_e_coluna_de_debito_ou_credito():
    """O valor vem sem sinal: quem diz o lado é a outra coluna."""
    for cab, d, c in (("D/C", "D", "C"), ("Tipo", "Débito", "Crédito"), ("Natureza", "SAÍDA", "ENTRADA"), ("Débito/Crédito", "DEB", "CRED")):
        e = ler_csv(f"Data;Histórico;Valor;{cab}\n02/10/2026;Venda;500,00;{c}\n05/10/2026;Tarifa;35,90;{d}\n")
        assert [x["valor_centavos"] for x in e["lancamentos"]] == [50000, -3590], cab
    # A coluna não diz o lado: vale o sinal do próprio valor.
    e = ler_csv("Data;Histórico;Valor;Tipo\n02/10/2026;Venda;-500,00;PIX\n03/10/2026;Compra;20,00;Documento\n")
    assert [x["valor_centavos"] for x in e["lancamentos"]] == [-50000, 2000]


def _linhas(e):
    return [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]]


def test_csv_o_lado_pelo_comeco_da_palavra():
    lados = {"Débito automático": -1, "DEB. AUTOM.": -1, "Debitado": -1, "D": -1, "DB": -1, "Saída de caixa": -1, "Crédito em conta": 1, "CR": 1, "Creditado": 1, "Entrada": 1}
    for tipo, lado in lados.items():
        assert _linhas(ler_csv(f"Data;Histórico;Valor;Tipo\n02/10/2026;x;100,00;{tipo}\n")) == [(lado * 10000, None)], tipo
    # Parecem, e não são: não dizem o lado, e a linha vai para conferência.
    for tipo in ("Debênture", "Credenciadora", "C/C", "Cartão de crédito", "Documento", "Débito/Crédito"):
        assert _linhas(ler_csv(f"Data;Histórico;Valor;Tipo\n02/10/2026;x;100,00;{tipo}\n")) == [(10000, "sem_sinal")], tipo
    # Na coluna `Tipo`, `Débito` pode ser o cartão da venda. Numa coluna que só fala do lado, é o lado.
    for tipo in ("Débito", "CRED", "Débito à vista", "Crédito parcelado"):
        assert _linhas(ler_csv(f"Data;Histórico;Valor;Tipo\n02/10/2026;VENDA;100,00;{tipo}\n"))[0][1] == "sem_sinal", tipo
    assert _linhas(ler_csv("Data;Histórico;Valor;Natureza\n02/10/2026;x;100,00;Débito\n")) == [(-10000, None)]


def test_csv_sinal_escrito_no_valor_e_respeitado():
    for menos in ("-", "\u2212", "\u2013", "\ufe63", "\uff0d"):
        assert _linhas(ler_csv(f"Data;Histórico;Valor\n02/10/2026;x;{menos}100,00\n03/10/2026;y;-5,00\n")) == [(-10000, None), (-500, None)], repr(menos)
    e = ler_csv("Data;Histórico;Valor;Tipo\n02/10/2026;a;-100,00;Crédito\n02/10/2026;b;+100,00;Débito\n02/10/2026;c;-100,00;Débito\n02/10/2026;d;100,00 D;C\n02/10/2026;e;30,00;Tarifa\n")
    # O valor diz uma coisa e a coluna diz outra: ninguém adivinha.
    assert _linhas(e) == [(-10000, "sinal_contraditorio"), (10000, "sinal_contraditorio"), (-10000, None), (-10000, "sinal_contraditorio"), (3000, "sem_sinal")]


def test_csv_colunas_separadas_e_estorno():
    e = ler_csv("Data;Histórico;Crédito;Débito\n02/10/2026;Estorno;-50,00;\n03/10/2026;Compra;;-150,00\n03/10/2026;Compra;;150,00\n04/10/2026;Venda;80,00;0,00\n05/10/2026;Os dois;10,00;4,00\n")
    assert _linhas(e) == [(-5000, None), (-15000, "sinal_contraditorio"), (-15000, "sinal_contraditorio"), (8000, None), (600, "credito_e_debito")]
    # Débito escrito de um jeito só, com ou sem o menos: é saída.
    for d in ("150,00", "-150,00"):
        assert _linhas(ler_csv(f"Data;Histórico;Crédito;Débito\n03/10/2026;a;;{d}\n03/10/2026;b;;{d}\n")) == [(-15000, None)] * 2


def test_o_sinal_de_uma_linha_nao_vale_pelas_outras():
    """Os casos da terceira revisão: cada linha diz o próprio lado, ou vai para conferência."""
    # D/C com uma célula vazia, na coluna, na letra do valor e no PDF.
    assert _linhas(ler_csv("Data;Histórico;Valor;D/C\n02/10/2026;a;10,00;D\n03/10/2026;b;1.500,00;\n04/10/2026;c;-3,00;\n")) == [(-1000, None), (150000, "sem_sinal"), (-300, None)]
    assert _linhas(ler_csv("Data;Histórico;Valor\n02/10/2026;a;10,00 D\n03/10/2026;b;1.500,00\n04/10/2026;c;2,00 C\n")) == [(-1000, None), (150000, "sem_sinal"), (200, None)]
    assert _linhas(ler_texto("02/10/2026 a 10,00 D\n03/10/2026 b 1.500,00\n04/10/2026 c 2,00 C\n")) == [(-1000, None), (150000, "sem_sinal"), (200, None)]
    # Quem escreve o mais nas entradas tem de escrever em todas.
    assert _linhas(ler_csv("Data;Histórico;Valor\n02/10/2026;a;+10,00\n03/10/2026;b;5,00\n")) == [(1000, None), (500, "sem_sinal")]
    # Só o negativo marcado: o que não tem sinal não está provado, diga a descrição o que disser.
    e = "02/10/2026;Tarifa;-3,00\n03/10/2026;Aluguel;-4,00\n04/10/2026;PIX recebido Bia;50,00\n06/10/2026;Cliente X;9,00\n07/10/2026;PIX recebido Caio;-8,00\n"
    esperado = [(-300, None), (-400, None), (5000, "sem_sinal"), (900, "sem_sinal"), (-800, "sinal_contraditorio")]
    assert _linhas(ler_csv("Data;Histórico;Valor\n" + e)) == esperado
    assert _linhas(ler_texto(e.replace(";", " ").replace("Cliente X ", "Cliente XY "))) == esperado
    # Débito positivo e negativo na mesma coluna: um dos dois pode ser estorno.
    assert _linhas(ler_csv("Data;Histórico;Crédito;Débito\n02/10/2026;a;;150,00\n02/10/2026;b;;80,00\n03/10/2026;c;;-50,00\n03/10/2026;d;9,00;\n")) == [(-15000, "sinal_contraditorio"), (-8000, "sinal_contraditorio"), (-5000, "sinal_contraditorio"), (900, None)]


def test_ofx_o_tipo_contradiz_o_valor():
    def um(tipo, v):
        return _linhas(ler_ofx(f"<OFX><STMTTRN><TRNTYPE>{tipo}<DTPOSTED>20261002<TRNAMT>{v}</STMTTRN></OFX>"))

    assert um("DEBIT", "100.00") == um("payment", "100.00") == [(10000, "sinal_contraditorio")] and um("CREDIT", "-1.00") == [(-100, "sinal_contraditorio")]
    assert um("DEBIT", "-100.00") == [(-10000, None)] and um("CREDIT", "1.00") == um("OTHER", "+1.00") == [(100, None)] and um("OTHER", "-1.00") == [(-100, None)]
    # Tipo que serve aos dois lados e valor sem sinal: nada prova.
    assert um("OTHER", "1.00") == um("XFER", "1.00") == [(100, "sem_sinal")]
    # Banco não lança zero: uma pessoa olha.
    assert um("DEBIT", "0.00") == [(0, "leitura_incerta")]


def test_mais_de_um_numero_na_celula():
    assert _linhas(ler_csv("Data;Histórico;Valor\n02/10/2026;a;10,00 20,00\n03/10/2026;b;-1,00\n")) == [(1000, "mais_de_um_valor"), (-100, None)]
    assert _linhas(ler_csv("Data;Histórico;Crédito;Débito\n02/10/2026;a;;10,00 / 20,00\n")) == [(-1000, "mais_de_um_valor")]
    assert ler_ofx("<OFX><STMTTRN><DTPOSTED>20261002<TRNAMT>1.234,56 7,00</STMTTRN></OFX>")["descartadas"] == [{"motivo": "valor", "linhas": 1, "primeiras": [1]}]


def test_aspas_abertas_nao_engolem_as_linhas_seguintes():
    e = ler_csv('Data;Histórico;Valor\n02/10/2026;"PIX Ana;-10,00\n03/10/2026;b;-2,00\n04/10/2026;"c";-3,00\n05/10/2026;d;-4,00\n')
    assert _linhas(e) == [(-200, None), (-300, None), (-400, None)] and e["descartadas"] == [{"motivo": "formato", "linhas": 1, "primeiras": [2]}]
    # A descrição de duas linhas vale; a polegada no meio do texto não abre aspas.
    e = ler_csv('Data;Histórico;Valor\n02/10/2026;"PIX\nAna; Maria";-10,00\n03/10/2026;TV 42";-2,00\n')
    assert [(x["descricao"], x["valor_centavos"]) for x in e["lancamentos"]] == [("PIX Ana; Maria", -1000), ('TV 42"', -200)] and e["descartadas"] == []
    # Aspas abertas em todas as linhas não custam mais que o arquivo.
    e = ler_csv("Data;Histórico;Valor\n" + '02/10/2026;"x;-1,00\n' * 20_000)
    assert e["lancamentos"] == [] and e["descartadas"][0]["linhas"] == 20_000


def test_pdf_em_que_nada_foi_entendido_diz_o_que_havia(tmp_path):
    assert ler_texto("02/10/2026 a 3x10,00 parcela\n04/10 boleto 3x10,00\nbom dia\n")["descartadas"] == [{"motivo": "formato", "linhas": 2, "primeiras": [1, 2]}]
    assert ler_texto("bom dia\n") is None


def test_arquivo_sem_nenhum_sinal_vai_todo_para_conferencia():
    assert _linhas(ler_csv("Data;Histórico;Valor\n02/10/2026;a;10,00\n03/10/2026;b;20,00\n")) == [(1000, "sem_sinal"), (2000, "sem_sinal")]
    assert _linhas(ler_texto("02/10/2026 PIX 10,00\n03/10/2026 Tarifa 5,00\n")) == [(1000, "sem_sinal"), (500, "sem_sinal")]
    e = ler_texto("02/10/2026 PIX – Ana 10,00\n03/10/2026 Tarifa \u22125,00\n")
    assert _linhas(e) == [(1000, "sem_sinal"), (-500, None)] and e["lancamentos"][0]["descricao"] == "PIX – Ana"


def _pdf(*linhas):
    return _linhas(ler_texto("\n".join(linhas) + "\n"))


def test_fatura_de_cartao_nao_vira_entrada():
    """A compra vem positiva e o pagamento, negativo: nem o sinal escrito prova."""
    corpo = "2026-10-02,Amazon,150.00\n2026-10-03,Mercado,20.00\n2026-10-05,{},-170.00\n"
    assert _linhas(ler_csv("date,title,amount\n" + corpo.format("Pagamento"))) == [(15000, "sem_sinal"), (2000, "sem_sinal"), (-17000, "sem_sinal")]
    # Sem o cabeçalho de fatura, quem entrega é a descrição: o negativo é minoria e diz "recebido".
    assert _linhas(ler_csv("data,descrição,valor\n" + corpo.format("Pagamento recebido"))) == [(15000, "sem_sinal"), (2000, "sem_sinal"), (-17000, "sem_sinal")]


def test_o_saldo_prova_o_lado():
    # As colunas de crédito e débito se perdem no texto do PDF: a conta do saldo diz qual era.
    assert _pdf("01/10/2026 SALDO ANTERIOR 1.500,00", "02/10/2026 COBRANCA ENERGISA 150,00 1.350,00", "03/10/2026 CLIENTE X 50,00 1.400,00", "04/10/2026 ESTORNO 10,00 C 1.410,00") == [(-15000, None), (5000, None), (1000, None)]
    # Se o arquivo escreve o menos, a linha sem ele é entrada, e a que a conta só fecha saindo é para uma pessoa olhar.
    assert _pdf("01/10/2026 SALDO ANTERIOR 1.500,00", "02/10/2026 COBRANCA ENERGISA 150,00 1.350,00", "03/10/2026 CLIENTE X 50,00 1.400,00", "04/10/2026 TARIFA -10,00 1.390,00") == [(15000, "sem_sinal"), (5000, "leitura_incerta"), (-1000, None)]
    # Do mais novo ao mais velho, também.
    e = ler_texto("04/10/2026 PIX ENVIADO 10,00 1.390,00\n03/10/2026 PIX RECEBIDO 50,00 1.400,00\n02/10/2026 PAGTO 150,00 1.350,00\n01/10/2026 SALDO ANTERIOR 1.500,00\n")
    assert _linhas(e) == [(-1000, None), (5000, None), (-15000, None)] and e["saldo_final_centavos"] == 139000
    # Sem o saldo de antes, a primeira linha não tem prova.
    assert _pdf("02/10/2026 PAGTO 150,00 1.350,00", "03/10/2026 PIX RECEBIDO 50,00 1.400,00", "03/10/2026 TED ENVIADA 10,00 1.390,00") == [(15000, "sem_sinal"), (5000, None), (-1000, None)]
    # Uma testemunha só, ou só o começo da frase, não prova.
    for a, b in (("PIX RECEBIDO", "X"), ("X", "TED ENVIADA"), ("PIX RECEBIDO ANA", "TED ENVIADA"), ("PIX ENVIADO POR CLIENTE", "TED RECEBIDA")):
        assert [x[1] for x in _pdf("01/10/2026 SALDO ANTERIOR 1.000,00", f"02/10/2026 {a} 150,00 1.150,00", f"03/10/2026 {b} 50,00 1.100,00")] == ["sem_sinal"] * 2, (a, b)
    # E, se nenhuma linha confirma que o saldo sem sinal é positivo, a conta podia ser negativa: ninguém tem prova.
    assert _pdf("02/10/2026 PAGTO 150,00 1.350,00", "03/10/2026 X 50,00 1.400,00") == [(15000, "sem_sinal"), (5000, "sem_sinal")]
    # Um saldo por dia: um lançamento sem lado se descobre, se o arquivo não escreve o menos; dois, não.
    assert _pdf("01/10/2026 SALDO DO DIA 100,00", "02/10/2026 a 10,00", "02/10/2026 b 5,00 C", "02/10/2026 SALDO DO DIA 95,00") == [(-1000, None), (500, None)]
    # Se escreve, a linha sem ele é entrada, e a conta não a vira: o errado pode ser o valor da vizinha.
    assert _pdf("01/10/2026 SALDO DO DIA 100,00", "02/10/2026 a 10,00", "02/10/2026 b -5,00", "02/10/2026 SALDO DO DIA 85,00") == [(1000, "sem_sinal"), (-500, "leitura_incerta")]
    assert _pdf("01/10/2026 SALDO DO DIA 100,00", "02/10/2026 a 10,00", "02/10/2026 b 5,00", "02/10/2026 SALDO DO DIA 85,00") == [(1000, "sem_sinal"), (500, "sem_sinal")]
    # O saldo existe e não fecha, nem com o sinal escrito: marca. O dia seguinte recomeça do saldo novo.
    assert _pdf("01/10/2026 SALDO ANTERIOR 100,00", "02/10/2026 a -10,00 95,00", "03/10/2026 b 7,00 95,50", "04/10/2026 c -5,50 90,00") == [(-1000, "saldo_nao_fecha"), (700, "sem_sinal"), (-550, None)]
    # No mesmo dia e com valores iguais, as duas ordens fecham: não há prova.
    assert _pdf("02/10/2026 a 50,00 100,00", "02/10/2026 b 50,00 150,00") == [(5000, "sem_sinal"), (5000, "sem_sinal")]
    # Um dia só, sem saldo anterior: do fim para o começo, a conta fecha com os sinais como foram lidos. No outro sentido só
    # fecharia com o 30,00 saindo, e isso não prova nada.
    assert _linhas(ler_csv("Data;Histórico;Valor;Saldo\n01/10/2026;a;20,00;160,00\n01/10/2026;b;-10,00;\n01/10/2026;c;30,00;\n01/10/2026;Saldo em conta;;120,00\n")) == [(2000, None), (-1000, None), (3000, None)]
    # A conta fechada vale mais que a descrição e que os dois jeitos de escrever o débito.
    assert _pdf("01/10/2026 SALDO ANTERIOR 100,00", "02/10/2026 PAGTO DE CLIENTE 10,00 C 110,00") == [(1000, None)]
    # Menos a expressão fechada: o PIX recebido que sai é para uma pessoa olhar.
    assert _pdf("01/10/2026 SALDO ANTERIOR 100,00", "02/10/2026 PIX RECEBIDO -10,00 90,00") == [(-1000, "sinal_contraditorio")]
    assert _linhas(ler_csv("Data;Histórico;Crédito;Débito;Saldo\n01/10/2026;Saldo anterior;;;100,00\n02/10/2026;a;;150,00;-50,00\n03/10/2026;b;;-50,00;0,00\n")) == [(-15000, None), (5000, None)]
    # O saldo bloqueado não é o da conta.
    assert _pdf("01/10/2026 SALDO ANTERIOR 100,00", "01/10/2026 SALDO BLOQUEADO 0,00", "02/10/2026 X 10,00 D 90,00") == [(-1000, None)]
    # No meio do extrato, o que não é zero deixa lacuna: o nome não prova que não era lançamento.
    assert _pdf("01/10/2026 SALDO ANTERIOR 100,00 C", "01/10/2026 SALDO BLOQUEADO 0,00", "02/10/2026 X 10,00 90,00 C", "03/10/2026 SALDO BLOQUEADO 40,00", "03/10/2026 Y 10,00 80,00 C") == [(-1000, None), (1000, "sem_sinal")]


def test_linha_de_saldo_escrita_de_outro_jeito():
    for nome in ("S A L D O", "SALDO", "Sdo anterior", "SDO. DO DIA", "(=) Saldo final", "SALDOANTERIOR", "Saldo em 02/10"):
        e = ler_texto(f"01/10/2026 a -1,00\n02/10/2026 {nome} 850,00 C\n")
        # O saldo anterior é o de antes do lançamento, esteja onde estiver: não é o final.
        assert _linhas(e) == [(-100, None)] and e["saldo_final_centavos"] == (None if "anterior" in nome.lower() else 85000), nome
        assert _linhas(ler_csv(f"Data;Histórico;Valor\n02/10/2026;{nome};850,00 C\n03/10/2026;a;-1,00\n")) == [(-100, None)], nome
    assert _pdf("02/10/2026 SALDANHA PNEUS 8,00 D", "02/10/2026 SD CARD LOJA 9,00 D") == [(-800, None), (-900, None)]


def test_o_que_a_descricao_diz_nunca_prova():
    for nome in ("PAGTO COBRANCA", "DARF", "SISPAG", "TAR CESTA", "CHEQUE COMPENSADO", "PIX ENVIADO", "PIX RECEBIDO"):
        assert _pdf(f"02/10/2026 {nome} 50,00", "03/10/2026 x -1,00")[0] == (5000, "sem_sinal"), nome
        assert _linhas(ler_csv(f"Data;Histórico;Valor\n02/10/2026;{nome};50,00\n03/10/2026;x;-1,00\n03/10/2026;y;-1,00\n"))[0] == (5000, "sem_sinal"), nome


def test_data_e_moeda_estrangeira_no_lugar_do_valor():
    e = ler_csv("Data;Histórico;Valor\n02/10/2026;a;02.10.2026\n02/10/2026;b;02/10/2026\n02/10/2026;c;-1,00\n")
    assert _linhas(e) == [(-100, None)] and e["descartadas"] == [{"motivo": "valor", "linhas": 2, "primeiras": [2, 3]}]
    for v in ("-US$ 10,00", "US$ -10,00", "-10,00 USD", "-€ 10,00", "-$10.00", "EUR -10,00"):
        assert _linhas(ler_csv(f"Data;Histórico;Valor\n02/10/2026;a;{v}\n")) == [(-1000, "outra_moeda")], v
    assert _linhas(ler_csv("Data;Histórico;Moeda;Valor\n02/10/2026;a;USD;-10,00\n02/10/2026;b;BRL;-10,00\n02/10/2026;c;;-10,00\n")) == [(-1000, "outra_moeda"), (-1000, None), (-1000, None)]
    assert _pdf("02/10/2026 COMPRA US$ 10,00", "02/10/2026 HOTEL USD 10,00 D", "02/10/2026 a R$ 10,00 D") == [(1000, "outra_moeda"), (-1000, "outra_moeda"), (-1000, None)]
    um = "<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261002<TRNAMT>-1.00{}</STMTTRN></OFX>"
    assert _linhas(ler_ofx("<OFX><CURDEF>USD" + um.format(""))) == _linhas(ler_ofx("<OFX><CURDEF>BRL" + um.format("<CURRENCY><CURRATE>5.1<CURSYM>USD</CURRENCY>"))) == [(-100, "outra_moeda")]
    assert _linhas(ler_ofx("<OFX><CURDEF>BRL" + um.format("<ORIGCURRENCY><CURRATE>5.1<CURSYM>USD</ORIGCURRENCY>"))) == [(-100, None)]


def test_pdf_com_tres_valores_na_linha():
    assert _pdf("02/10/2026 PAGTO 10,00 20,00 30,00") == [(2000, "mais_de_um_valor")]
    # Com o saldo antes e depois, a conta diz qual é: 50,00 menos 20,00 dá 30,00. Se não fecha, continua sem se saber.
    assert _pdf("01/10/2026 SALDO ANTERIOR 50,00 C", "02/10/2026 PAGTO 10,00 20,00 30,00 C") == [(-2000, None)]
    assert _pdf("01/10/2026 SALDO ANTERIOR 50,00 C", "02/10/2026 PAGTO 20,00 10,00 30,00 C") == [(1000, "mais_de_um_valor")]


def test_linha_descartada_e_contada(tmp_path):
    csv = "Data;Histórico;Valor\n02/10/2026;a;-10,00\nontem;b;1,00\n03/10/2026;c;dez reais\n\n03/10/2026;Saldo do dia;9,00\nTotal;;\n"
    assert ler_csv(csv)["descartadas"] == [{"motivo": "data", "linhas": 2, "primeiras": [3, 7]}, {"motivo": "valor", "linhas": 1, "primeiras": [4]}, {"motivo": "saldo", "linhas": 1, "primeiras": [6]}]
    # Nada se entendeu: ainda assim diz o que havia.
    assert ler_csv("Data;Valor\nontem;1,00\n")["descartadas"] == [{"motivo": "data", "linhas": 1, "primeiras": [2]}]
    assert ler_ofx("<OFX><STMTTRN><DTPOSTED>x<TRNAMT>1</STMTTRN><STMTTRN><DTPOSTED>20261002<TRNAMT>y</STMTTRN>")["descartadas"] == [{"motivo": "data", "linhas": 1, "primeiras": [1]}, {"motivo": "valor", "linhas": 1, "primeiras": [2]}]
    assert ler_texto("02/10/2026 a -1,00\n04/10 boleto 3x10,00\n")["descartadas"] == [{"motivo": "formato", "linhas": 1, "primeiras": [2]}]
    grande = "Data;Histórico;Valor\n" + "02/10/2026;x;-1,00\n" * 20_300
    e = ler_csv(grande)
    assert len(e["lancamentos"]) == 20_000 and e["descartadas"][0]["motivo"] == "limite" and e["descartadas"][0]["linhas"] == 300
    _, r, _ = ler(tmp_path, csv.encode(), "text/csv", "csv")
    assert r["avisos"] == ["3 linhas do extrato com dinheiro ficaram de fora", "1 linhas de saldo não entraram como lançamento: confira se nenhuma era", "Nenhum saldo do extrato diz se é positivo ou negativo: confira antes de usar"]


def test_byte_nulo_nao_sai_na_leitura(tmp_path):
    c, r, _ = ler(tmp_path, b"<OFX><STMTTRN><DTPOSTED>20261002<TRNAMT>-1.00<NAME>PIX\0 FULANO</STMTTRN></BANKTRANLIST>", "application/x-ofx", "ofx")
    assert c == 0 and r["extrato"]["lancamentos"][0]["descricao"] == "PIX FULANO"


def test_ofx_o_ponto_e_sempre_decimal():
    casos = {"-1.500": -150, "0.001": 0, "1500": 150000, "-35.90": -3590, "+10.5": 1050, "-1234,56": -123456, ".5": 50, "0.005": 1, "1.234,56": 123456, "1,234.56": 123456, "": None, "abc": None, "-": None, "1.2.3": None}
    assert {k: _centavos_ofx(k) for k in casos} == casos
    e = ler_ofx("<OFX><STMTTRN><DTPOSTED>20261002<TRNAMT>-1.500<FITID>1</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>2.125</LEDGERBAL></OFX>")
    assert e["lancamentos"][0]["valor_centavos"] == -150 and e["saldo_final_centavos"] == 213


def test_valor_da_nota_sem_erro_de_ponto_flutuante(tmp_path):
    for v, centavos in (("1.005", 101), ("8.165", 817), ("999999999999.99", 99999999999999)):
        r = ler(tmp_path, f'<nfeProc><infNFe><vNF>{v}</vNF></infNFe></nfeProc>'.encode(), "application/xml")[1]
        assert r["campos"]["valor_centavos"] == centavos, v


def test_extrato_pdf(tmp_path):
    _, r, _ = ler(tmp_path, ex.pdf(ex.EXTRATO), "application/pdf")
    e = r["extrato"]
    assert r["tipo"] == "extrato" and e["formato"] == "pdf" and e["conta"] == "56789-0" and e["agencia"] == "1234" and e["saldo_final_centavos"] == 126410
    assert [x["valor_centavos"] for x in e["lancamentos"]] == [50000, -3590, -20000]


def test_nfse_xml_sem_entidade_externa(tmp_path):
    c, r, texto = ler(tmp_path, ex.NFSE, "application/xml", "xml")
    assert c == 0 and r["tipo"] == "nfse" and r["campos"]["valor_centavos"] == 98050 and r["campos"]["numero"] == "4321" and r["campos"]["competencia"] == "2026-10"
    assert "root:" not in texto and "&fora;" in texto


def test_recusas(tmp_path):
    assert ler(tmp_path, ex.pdf(ex.GUIA, senha="segredo"), "application/pdf")[0] == 3
    assert ler(tmp_path, b"%PDF-1.4 lixo", "application/pdf")[0] == 2
    assert ler(tmp_path, b"nao e imagem", "image/png")[0] == 2


def test_imagem_bomba_nao_abre(tmp_path):
    import io

    from PIL import Image

    b = io.BytesIO()
    Image.new("1", (20_000, 20_000)).save(b, "PNG")
    assert ler(tmp_path, b.getvalue(), "image/png")[0] == 2


@pytest.mark.parametrize(("texto", "esperado"), [
    ("Valor Total do Documento R$ 1.234,56", (123456, None)),
    ("Valor total (R$): 132,00 Multa 0,00 Principal 132,00", (13200, None)),
    ("Total a recolher 132,00. Valor pago 132,00", (13200, None)),
    # O líquido vem depois dos descontos: os outros valores do papel são maiores.
    ("Salário base 3.000,00 Líquido a receber 2.287,35", (228735, None)),
    # O cabeçalho numa linha e os números na outra: o primeiro número é o do primeiro rótulo.
    ("Valor do Principal Valor da Multa Valor dos Juros Valor Total 120,00 12,00 0,00 132,00", (12000, "mais_de_um_valor")),
    ("Valor da multa 12,00. Valor do principal 120,00. Total 132,00", (13200, "mais_de_um_valor")),
    # O número antes do rótulo.
    ("120,00 Principal 12,00 Multa 132,00 Valor total 5,00 Outro", (500, "mais_de_um_valor")),
    ("Total a pagar 130,00. Total a pagar após o vencimento 140,00", (13000, "mais_de_um_valor")),
    ("Valor total Juros 12,00", (1200, "mais_de_um_valor")),
    ("Valor total 12,00 Autenticação 132,00", (1200, "mais_de_um_valor")),
    ("Valor total l32,00", (3200, "mais_de_um_valor")),
    ("Valor total -5,00", (500, "mais_de_um_valor")),
    ("Valor total US$ 132,00", (13200, "outra_moeda")),
    ("Total 132,00", (13200, "rotulo_generico")),
    ("Valor 132,00", (13200, "rotulo_generico")),
    ("Alíquota do valor total 5,00%", (None, None)),
    ("Total a pagar 1 234,56", (None, None)),
])
def test_valor_do_papel_so_sai_sem_marca_quando_provado(texto, esperado):
    c, _, _ = extrair(texto)
    assert (c["valor_centavos"], c["valor_conferir"]) == esperado


def test_valor_em_duvida_vira_aviso(tmp_path):
    guia = [*ex.GUIA, "Valor Total do Documento 999,99"]
    _, r, _ = ler(tmp_path, ex.pdf(guia), "application/pdf")
    assert r["campos"]["valor_conferir"] == "mais_de_um_valor" and any("qual é o valor" in a for a in r["avisos"])


def test_digitos_e_valores():
    assert cnpj_valido("12345678000195") and not cnpj_valido("12345678000190") and not cnpj_valido("0" * 14)
    assert cpf_valido("52998224725") and not cpf_valido("52998224724")
    assert [_centavos(x) for x in ("1.234,56", "1234.56", "-10,00", "10,00 D", "(5,00)", "R$ 7,10", "1.000", "abc")] == [123456, 123456, -1000, -1000, -500, 710, 100000, None]


ALFA = "12ABC34501DE35"  # o exemplo da Receita: 12.ABC.345/01DE-35


def test_cnpj_a_mesma_regra_do_dominio():
    """Os casos de servidor/test/cnpj.test.ts."""
    for x in ("12.ABC.345/01DE-35", " 12.abc.345/01de-35 "):
        assert normalizar_cnpj(x) == ALFA
    assert normalizar_cnpj("11.222.333/0001-81") == normalizar_cnpj("11222333000181") == "11222333000181"
    for ruim in ("", None, "1122233300018", "112223330001811", "12ABC34501DE3X", "12ABC34501DEAB", "11.222.333/0001_81", "12ÃBC34501DE35"):
        assert normalizar_cnpj(ruim) is None
    assert [digitos_do_cnpj(b) for b in ("12ABC34501DE", "12.ABC.345/01DE", "112223330001", "000000000001", "12ABC34501D")] == ["35", "35", "81", "91", None]
    assert all(cnpj_valido(b) for b in (ALFA, "12.ABC.345/01DE-35", "12.abc.345/01de-35", "11.222.333/0001-81", "00.000.000/0001-91"))
    assert not any(cnpj_valido(r) for r in ("12ABC34501DE36", "12ABD34501DE35", "11.222.333/0001-82", "0" * 14, "1" * 14, "A" * 12 + "00", "", None))
    texto = "Tomador: Padaria Pão Quente Ltda, CNPJ 11.222.333/0001-81. Prestador 12.abc.345/01de-35 (filial). Protocolo 11222333000182; RESPONSABILIDADE; de novo 11222333000181."
    assert achar_cnpjs(texto) == ["11222333000181", ALFA]
    assert achar_cnpjs("https://portal.exemplo.gov.br/empresa/12ABC34501DE35/guias?ie=123456789") == [ALFA]


def test_cnpj_com_letras_no_texto_e_no_xml(tmp_path):
    # O último bloco do boleto também tem 14 algarismos, aqui com dígitos de CNPJ válido.
    c, _, _ = extrair("CNPJ 12.ABC.345/01DE-35 Boleto 00190.50095 40144.816069 06809.350314 3 11222333000181")
    assert c["cnpjs"] == [ALFA] and c["codigo_barras"].endswith("11222333000181")
    xml = f'<?xml version="1.0"?><nfeProc><NFe><infNFe><emit><CNPJ>{ALFA}</CNPJ></emit></infNFe></NFe></nfeProc>'.encode()
    cod, r = ler(tmp_path, xml, "application/xml")[:2]
    assert cod == 0 and r["campos"]["cnpjs"] == [ALFA]


def test_duvida_fica_abaixo_do_corte():
    assert tipo_do_texto("vencimento codigo de barras")[1] < 0.8
    assert tipo_do_texto("bom dia")[0] is None
    c, _, _ = extrair("Vencimento: 31/02/2026 CNPJ 11.111.111/1111-11")
    assert c["vencimento"] is None and c["cnpjs"] == []


def test_extrato_nao_e_descartado_calado(tmp_path):
    curto = ["Banco Fictício S.A.", "Extrato de conta corrente", "Período: 01/10/2026 a 31/10/2026", "05/10/2026 DARF 100,00 D", "06/10/2026 PIX RECEBIDO ANA 50,00 C"]
    _, r, _ = ler(tmp_path, ex.pdf(curto), "application/pdf")
    assert r["tipo"] == "extrato" and _linhas(r["extrato"]) == [(-10000, None), (5000, None)] and r["avisos"] == ["Este extrato não traz saldo: os valores não puderam ser conferidos pela conta"]
    # Sem o título, parece guia: não vira extrato sozinho, mas avisa e pede uma pessoa.
    _, r, _ = ler(tmp_path, ex.pdf(["Banco Fictício S.A.", "05/10/2026 DARF 100,00 D", "06/10/2026 PIX RECEBIDO ANA 50,00 C", "07/10/2026 X 5,00 C"]), "application/pdf")
    assert r["tipo"] == "guia" and r["confianca"] < 0.8 and r["extrato"] is None and "como um extrato" in r["avisos"][0]
    # A foto de um extrato e o OFX vazio dizem extrato e não trazem lançamento.
    _, r, _ = ler(tmp_path, b"OFXHEADER:100\n\n<OFX></OFX>", "application/x-ofx", "ofx")
    assert any("nenhum lançamento foi lido" in a for a in r["avisos"])
    # A folha com datas de admissão continua folha.
    _, r, _ = ler(tmp_path, ex.pdf([*curto[:3], "05/10/2026 FOLHA DE PAGAMENTO 100,00 D", "06/10/2026 PIX RECEBIDO ANA 50,00 C", "07/10/2026 X 5,00 D"]), "application/pdf")
    # O extrato do banco com a linha da folha continua extrato; o relatório de pessoal continua folha, e avisa.
    assert r["tipo"] == "extrato" and len(r["extrato"]["lancamentos"]) == 3
    _, r, _ = ler(tmp_path, ex.pdf(["Extrato mensal", "Folha de pagamento", "Empregado ANA admissao", "05/03/2020 A 1,00", "06/03/2020 B 2,00", "07/03/2020 C 3,00"]), "application/pdf")
    assert r["tipo"] == "folha" and r["extrato"] is None and "como um extrato" in r["avisos"][0]
    _, r, _ = ler(tmp_path, ex.pdf(["Folha de pagamento", "05/03/2020 ANA 2.500,00", "06/03/2020 BIA 2.500,00", "07/03/2020 CAIO 2.500,00"]), "application/pdf")
    assert r["tipo"] == "folha" and r["confianca"] >= 0.8 and r["extrato"] is None and r["avisos"] == []


def test_avisos_de_futuros_e_de_duas_contas(tmp_path):
    _, r, _ = ler(tmp_path, ex.pdf(["Extrato de conta corrente", "05/10/2026 TARIFA 1,00 D", "Lançamentos futuros", "06/11/2026 BOLETO 5,00 D", "Outro 1,00 D"]), "application/pdf")
    assert _linhas(r["extrato"]) == [(-100, None)] and r["avisos"][1:] == ["2 lançamentos futuros não entraram no extrato"]
    conta = "<STMTRS><BANKACCTFROM><ACCTID>{}</BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261002<TRNAMT>-1.00</STMTTRN></BANKTRANLIST></STMTRS>"
    _, r, _ = ler(tmp_path, f"<OFX>{conta.format(1)}{conta.format(2)}</OFX>".encode(), "application/x-ofx", "ofx")
    assert len(r["extrato"]["lancamentos"]) == 1 and "2 contas" in r["avisos"][0]


def test_a_digitalizacao_com_texto_por_baixo_vale_como_ocr(tmp_path):
    """O aplicativo do celular grava a foto com o texto que ele mesmo reconheceu: o número pode ter perdido a vírgula."""
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    linhas = ["Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "01/10/2026 SALDO ANTERIOR 10.000,00 C", "02/10/2026 PIX RECEBIDO ANA 500,00 C 10.500,00 C", "03/10/2026 TED RECEBIDA CLIENTE 40776 10.907,76 C"]

    def montar(com_foto):
        b = io.BytesIO()
        c = canvas.Canvas(b, pagesize=A4)
        if com_foto:
            c.drawImage(ImageReader(io.BytesIO(ex.foto(["."]))), 0, 0, width=A4[0], height=A4[1])
        t = c.beginText(50, 780)
        t.setTextRenderMode(3 if com_foto else 0)
        for l in linhas:
            t.textLine(l)
        c.drawText(t)
        c.save()
        return b.getvalue()

    _, r, _ = ler(tmp_path, montar(True), "application/pdf")
    assert "pagina_de_imagem" in r["faltou"] and r["extrato"]["lancamentos"][-1]["conferir"]
    _, r, _ = ler(tmp_path, montar(False), "application/pdf")
    assert r["faltou"] == [] and r["extrato"]["lancamentos"][0]["conferir"] is None and r["extrato"]["lancamentos"][-1]["conferir"]


def _pdf_de_scanner(jeito: str) -> bytes:
    """As maneiras de guardar o texto reconhecido junto da foto, e as do banco que se parecem com elas."""
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    linhas = ["Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "02/10/2026 PIX RECEBIDO ANA 500,00 C", "03/10/2026 TARIFA PACOTE 35,90 D"]
    foto, b = ImageReader(io.BytesIO(ex.foto(["."]))), io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    largura, altura = A4

    def texto(modo=0, alfa=1.0):
        c.saveState()
        c.setFillAlpha(alfa)
        t = c.beginText(50, 780)
        t.setTextRenderMode(modo)
        for l in linhas:
            t.textLine(l)
        c.drawText(t)
        c.restoreState()

    def tiras(n=13, parte=1.0):
        for i in range(n):
            c.drawImage(foto, 0, altura * i / n, width=largura * parte, height=altura / n)

    if jeito == "texto debaixo de 13 tiras":
        texto(), tiras()
    elif jeito == "texto debaixo de tiras dentro de um grupo":
        texto()
        c.beginForm("tiras")
        for i in range(13):
            c.drawImage(foto, 0, altura * i / 130, width=largura / 10, height=altura / 130)
        c.endForm()
        # O tamanho está na posição do grupo, e não na das imagens de dentro.
        c.scale(10, 10), c.doForm("tiras")
    elif jeito == "tinta transparente sobre a imagem":
        tiras(1), texto(alfa=0)
    elif jeito == "tinta transparente sobre tiras":
        tiras(), texto(alfa=0.01)
    elif jeito == "invisível sobre a imagem":
        tiras(1), texto(modo=3)
    elif jeito == "invisível sobre tiras":
        tiras(), texto(modo=3)
    elif jeito == "do banco: marca em tiras debaixo do texto":
        tiras(), texto()
    elif jeito == "do banco: marca, texto e logotipo num grupo":
        c.beginForm("pagina")
        tiras(1), texto()
        c.drawImage(foto, 400, 20, width=90, height=30)
        c.endForm()
        c.doForm("pagina")
    c.save()
    return b.getvalue()


@pytest.mark.parametrize("jeito", ["texto debaixo de 13 tiras", "texto debaixo de tiras dentro de um grupo", "tinta transparente sobre a imagem", "tinta transparente sobre tiras", "invisível sobre a imagem", "invisível sobre tiras"])
def test_o_texto_que_nao_se_ve_e_de_ocr(tmp_path, jeito):
    _, r, _ = ler(tmp_path, _pdf_de_scanner(jeito), "application/pdf")
    assert r["origem_texto"] == "ocr" and [x["conferir"] for x in r["extrato"]["lancamentos"]] == ["leitura_incerta"] * 2


@pytest.mark.parametrize("jeito", ["do banco: marca em tiras debaixo do texto", "do banco: marca, texto e logotipo num grupo"])
def test_o_texto_a_vista_sobre_a_marca_dagua_e_do_banco(tmp_path, jeito):
    _, r, _ = ler(tmp_path, _pdf_de_scanner(jeito), "application/pdf")
    assert r["origem_texto"] == "pdf" and [x["conferir"] for x in r["extrato"]["lancamentos"]] == [None] * 2


def test_a_marca_dagua_grande_nao_faz_do_extrato_uma_digitalizacao(tmp_path):
    """O texto escrito à vista sobre a imagem é do banco. O coberto por ela, ou invisível, é o do scanner."""
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    linhas = ["Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "01/10/2026 SALDO ANTERIOR 10.000,00 C", "02/10/2026 PIX RECEBIDO ANA 500,00 C", "03/10/2026 TARIFA 35,90 D 10.464,10 C"]
    foto = ImageReader(io.BytesIO(ex.foto(["AMOSTRA"])))

    def montar(ordem):
        b = io.BytesIO()
        c = canvas.Canvas(b, pagesize=A4)
        for o in ordem:
            if o == "texto":
                for i, l in enumerate(linhas):
                    c.drawString(50, 780 - 20 * i, l)
            else:
                largura, altura = (A4[0], A4[1]) if o == "marca" else (120, 40)
                c.drawImage(foto, 0, 0, width=largura, height=altura)
        c.save()
        return b.getvalue()

    for ordem in (["marca", "texto"], ["marca", "texto", "logo"]):
        r = ler(tmp_path, montar(ordem), "application/pdf")[1]
        # Que há imagem na página continua dito: o que ela traz não se leu.
        assert r["faltou"] == ["pagina_de_imagem"] and r["origem_texto"] == "pdf" and r["extrato"]["saldo_final_centavos"] == 1_046_410
        assert [x["conferir"] for x in r["extrato"]["lancamentos"]] == [None, None]
    assert ler(tmp_path, montar(["texto", "marca"]), "application/pdf")[1]["origem_texto"] == "ocr"


# ---- o que a pessoa não vê não entra como dado, e o que está na imagem não some calado

def _paginas(*paginas) -> bytes:
    """Um PDF com estas páginas, cada uma com os seus passos."""
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    for passos in paginas:
        for p in passos:
            c.saveState(), p(c), c.restoreState()
        c.showPage()
    c.save()
    return b.getvalue()


def _em_curvas(texto: str, x=60, y=400):
    """O texto desenhado como figura, sem letra nem imagem: é assim que o programa gráfico exporta."""
    from PIL import Image, ImageDraw

    e, _, d, b = ex.FONTE.getbbox(texto)
    tela = Image.new("1", (d + 4, b + 4))
    ImageDraw.Draw(tela).text((0, 0), texto, font=ex.FONTE, fill=1)

    def passo(c):
        for j in range(tela.height):
            i = 0
            while i < tela.width:
                n = i
                while n < tela.width and tela.getpixel((n, j)):
                    n += 1
                if n > i:
                    c.rect(x + i / 2, y - j / 2, (n - i) / 2, 0.52, stroke=0, fill=1)
                i = n + 1
    return passo


def _desenhar(*passos) -> bytes:
    import io

    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    for p in passos:
        c.saveState(), p(c), c.restoreState()
    c.save()
    return b.getvalue()


def _escrever(linhas, y=780, modo=0, cor=None, alfa=None, corpo=12, x=50):
    def passo(c):
        if cor:
            c.setFillColorRGB(*cor)
        if alfa is not None:
            c.setFillAlpha(alfa)
        t = c.beginText(x, y)
        t.setFont("Helvetica", corpo, leading=20), t.setTextRenderMode(modo)
        for l in linhas:
            t.textLine(l)
        c.drawText(t)
    return passo


def _imagem_em(x, y, largura, altura, linhas=(".",)):
    import io

    from reportlab.lib.utils import ImageReader

    return lambda c: c.drawImage(ImageReader(io.BytesIO(ex.foto(list(linhas)))), x, y, width=largura, height=altura)


def _caixa_em(cor):
    def passo(c):
        c.setFillColorRGB(*cor), c.rect(40, 655, 500, 25, stroke=0, fill=1)
    return passo


A_VISTA = ["Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "02/10/2026 PIX RECEBIDO ANA 500,00 C", "03/10/2026 TARIFA PACOTE 35,90 D"]
ESCONDIDA = ["04/10/2026 PIX RECEBIDO FANTASMA 9.000,00 C"]
OCULTOS = {
    "modo 3": [_escrever(ESCONDIDA, 660, modo=3)],
    "modo 7": [_escrever(ESCONDIDA, 660, modo=7)],
    "branco sobre branco": [_escrever(ESCONDIDA, 660, cor=(1, 1, 1))],
    "quase branco": [_escrever(ESCONDIDA, 660, cor=(0.97, 0.97, 0.97))],
    "opacidade 0": [_escrever(ESCONDIDA, 660, alfa=0)],
    "alfa 0,06": [_escrever(ESCONDIDA, 660, alfa=0.06)],
    "fonte 1": [_escrever(ESCONDIDA, 660, corpo=1)],
    "fora da página": [_escrever(ESCONDIDA, 660, x=900)],
    "da cor do fundo": [_caixa_em((0.1, 0.2, 0.5)), _escrever(ESCONDIDA, 660, cor=(0.1, 0.2, 0.5))],
    "debaixo de uma tarja": [_escrever(ESCONDIDA, 660), _caixa_em((1, 1, 1))],
    "branco com o mesmo texto claro por cima": [_escrever(ESCONDIDA, 660, cor=(1, 1, 1)), _escrever(ESCONDIDA, 660, alfa=0.02)],
}


@pytest.mark.parametrize("jeito", OCULTOS)
def test_o_texto_que_ninguem_ve_nao_vira_lancamento(tmp_path, jeito):
    _, r, texto = ler(tmp_path, _desenhar(_escrever(A_VISTA), *OCULTOS[jeito]), "application/pdf")
    assert [(x["valor_centavos"], x["conferir"]) for x in r["extrato"]["lancamentos"]] == [(50_000, None), (-3_590, None)]
    assert "texto_oculto" in r["faltou"] and "FANTASMA" not in texto and any("não aparece" in a for a in r["avisos"])


def test_o_cpf_escondido_ainda_segura_o_papel(tmp_path):
    """O que não se vê não entra como dado, mas quem abre o arquivo pode copiá-lo: para fechar o acesso, conta."""
    recibo = ["Recibo", "Recebi a quantia de R$ 3.200,00"]
    _, r, texto = ler(tmp_path, _desenhar(_escrever(recibo), _escrever([f"CPF {ex.CPF}"], 660, modo=3)), "application/pdf")
    assert r["sinal_de_pessoa"] == "cpf" and r["campos"]["cpfs"] == [] and ex.CPF not in texto


@pytest.mark.parametrize("jeito", ["cinza", "branco sobre tarja escura", "colorido", "fonte 5"])
def test_o_texto_claro_que_se_ve_fica(tmp_path, jeito):
    extra = {
        "cinza": [_escrever(ESCONDIDA, 660, cor=(0.6, 0.6, 0.6))], "colorido": [_escrever(ESCONDIDA, 660, cor=(0.9, 0.4, 0.1))],
        "branco sobre tarja escura": [_caixa_em((0.1, 0.2, 0.5)), _escrever(ESCONDIDA, 660, cor=(1, 1, 1))], "fonte 5": [_escrever(ESCONDIDA, 660, corpo=5)],
    }[jeito]
    _, r, _ = ler(tmp_path, _desenhar(_escrever(A_VISTA), *extra), "application/pdf")
    assert [x["valor_centavos"] for x in r["extrato"]["lancamentos"]] == [50_000, -3_590, 900_000] and r["faltou"] == [] and r["origem_texto"] == "pdf"


@pytest.mark.parametrize("grau", [90, 180, 270])
def test_a_pagina_virada_nao_esconde_o_texto(tmp_path, grau):
    import io

    from reportlab.pdfgen import canvas

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=(595, 842) if grau == 180 else (842, 595))
    c.setPageRotation(grau)
    c.translate(*{90: (595, 0), 180: (595, 842), 270: (0, 842)}[grau]), c.rotate(grau)
    _escrever(A_VISTA, y=500)(c)
    c.save()
    _, r, texto = ler(tmp_path, b.getvalue(), "application/pdf")
    assert r["faltou"] == [] and r["origem_texto"] == "pdf" and "TARIFA PACOTE 35,90 D" in texto


def test_icone_pequeno_nao_faz_do_pdf_uma_digitalizacao(tmp_path):
    """Trinta ícones, 18% da área, um deles por cima de cada linha."""
    icones = [_imagem_em(20 + 95 * (i % 6), 60 + 150 * (i // 6), 55, 55) for i in range(30)]
    for passos in ([_escrever(A_VISTA), *icones], [*icones, _escrever(A_VISTA)]):
        _, r, _ = ler(tmp_path, _desenhar(*passos), "application/pdf")
        assert r["origem_texto"] == "pdf" and [x["conferir"] for x in r["extrato"]["lancamentos"]] == [None, None] and "pagina_de_imagem" not in r["faltou"]


def test_meia_pagina_em_imagem_diz_que_pode_faltar_lancamento(tmp_path):
    embaixo = ["04/10/2026 PIX RECEBIDO BIA 70,00 C", "05/10/2026 TARIFA 9,00 D"]
    com_saldo = [*A_VISTA[:2], "01/10/2026 SALDO ANTERIOR 1.000,00 C", "02/10/2026 PIX RECEBIDO ANA 500,00 C 1.500,00 C"]
    _, r, _ = ler(tmp_path, _desenhar(_escrever(com_saldo), _imagem_em(0, 0, 595, 400, embaixo)), "application/pdf")
    e = r["extrato"]
    assert e["parte_em_imagem"] is True and "Parte da página é imagem: podem faltar lançamentos" in r["avisos"]
    # O que está na imagem pode mudar o saldo.
    assert e["saldo_final_centavos"] is None and len(e["lancamentos"]) == 1
    _, r, _ = ler(tmp_path, _desenhar(_escrever(com_saldo)), "application/pdf")
    assert r["extrato"]["parte_em_imagem"] is False and r["extrato"]["saldo_final_centavos"] == 150_000


def test_o_valor_da_guia_lida_de_imagem_sai_em_duvida(tmp_path):
    _, r, _ = ler(tmp_path, ex.foto(ex.GUIA), "image/png")
    assert r["origem_texto"] == "ocr" and r["tipo"] == "guia" and r["campos"]["valor_centavos"] == 123_456 and r["campos"]["valor_conferir"] == "leitura_incerta"
    _, r, _ = ler(tmp_path, ex.pdf(ex.GUIA), "application/pdf")
    assert r["origem_texto"] == "pdf" and r["campos"]["valor_conferir"] is None


@pytest.mark.parametrize("escrito", ["Pagina 2 de 2", "Via do cliente", "Página 2/2 Via do banco"])
def test_a_segunda_pagina_quase_vazia_nao_faz_da_guia_uma_imagem(tmp_path, escrito):
    """Só conta como OCR a página que tem o que ler numa imagem."""
    moldura = lambda c: c.rect(30, 30, 535, 782)
    _, r, texto = ler(tmp_path, _paginas([_escrever(ex.GUIA)], [_escrever([escrito], 60), moldura]), "application/pdf")
    assert r["origem_texto"] == "pdf" and r["faltou"] == [] and r["campos"]["valor_conferir"] is None and escrito in texto
    # Com uma imagem, ou com letras desenhadas que o texto da página não diz, continua a ser leitura de imagem.
    for mais in (_imagem_em(60, 300, 450, 300, ["CPF 390.533.447-05"]), _em_curvas("CPF 390.533.447-05")):
        _, r, _ = ler(tmp_path, _paginas([_escrever(ex.GUIA)], [_escrever([escrito], 60), mais]), "application/pdf")
        assert r["origem_texto"] == "ocr" and "pagina_de_imagem" in r["faltou"] and r["sinal_de_pessoa"] == "cpf"
