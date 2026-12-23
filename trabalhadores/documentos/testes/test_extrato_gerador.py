"""
Extrato gerado a partir de um razão conhecido. O mesmo mês sai em cada formato que o leitor aceita, e a
leitura é comparada com o razão: toda linha lida é igual à do razão ou está marcada; nenhuma linha some sem
aparecer nas descartadas; nada é inventado. O sorteio tem semente fixa.
"""
import os
import random
import sys
import time
from collections import Counter
from itertools import product

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from heild_leitor.extrato import ler_csv, ler_ofx, ler_texto

SAIDAS = ["PIX ENVIADO", "TARIFA PACOTE", "PAGTO FORNECEDOR", "DARF", "COMPRA CARTAO", "BOLETO", "TED ENVIADA", "ALUGUEL", "CONVENIO", "TRANSF"]
ENTRADAS = ["PIX RECEBIDO", "DEPOSITO", "CREDITO COBRANCA", "TED RECEBIDA", "RENDIMENTO", "CLIENTE", "TRANSF", "LIQUIDACAO", "ESTORNO TARIFA"]
CONTAS = {"positiva": 5_000_000, "negativa": -9_000_000, "cruza": 20_000}
SEMENTES = range(4)


def razao(conta: str, semente: int, n: int = 80):
    """`(saldo de antes, [(dia, descrição, valor, saldo)])`. A descrição é única: é por ela que se confere."""
    r = random.Random(f"{conta}-{semente}")
    saldo = inicial = CONTAS[conta] + r.randint(-9_999, 9_999)
    dia, ls = 1, []
    for i in range(n):
        dia = min(28, dia + (r.random() < 0.35))
        lado = r.choice([1, -1])
        if conta == "cruza" and abs(saldo) > 80_000:
            lado = -1 if saldo > 0 else 1
        # Valores que se repetem, para que a ordem trocada também possa fechar.
        valor = lado * (r.choice([1_000, 5_000, 15_000]) if r.random() < 0.3 else r.randint(100, 60_000))
        saldo += valor
        nome = "".join(r.choice("BCFGHJKLMNPQRSTVWXZ") for _ in range(4)) + chr(65 + i // 26) + chr(65 + i % 26)
        ls.append((dia, f"{r.choice(ENTRADAS if lado > 0 else SAIDAS)} {nome}", valor, saldo))
    if conta != "cruza":
        assert all((s > 0) == (inicial > 0) for *_, s in ls)
    return inicial, ls


def br(c: int) -> str:
    return f"{abs(c) // 100:,}".replace(",", ".") + f",{abs(c) % 100:02d}"


def escrito(c: int, modo: str) -> str:
    return {"nada": br(c), "menos": ("-" if c < 0 else "") + br(c), "dc": f"{br(c)} {'D' if c < 0 else 'C'}"}[modo]


def ordenar(ls: list, ordem: str) -> list:
    if ordem == "antigo":
        return list(ls)
    if ordem == "novo":
        return ls[::-1]
    # Os dias do mais novo ao mais velho e, dentro do dia, do mais velho ao mais novo.
    return [x for d in sorted({x[0] for x in ls}, reverse=True) for x in ls if x[0] == d]


def conferir(e: dict, ls: list, prefixo: str = "10") -> int:
    """As três regras. Devolve quantas linhas saíram marcadas."""
    certo = {d: (f"2026-{prefixo}-{dia:02d}", v) for dia, d, v, _ in ls}
    lidas = [x["descricao"] for x in e["lancamentos"]]
    assert not [d for d, n in Counter(lidas).items() if n > 1 or d not in certo], "lançamento inventado ou repetido"
    errados = [(x, certo[x["descricao"]]) for x in e["lancamentos"] if not x["conferir"] and (x["data"], x["valor_centavos"]) != certo[x["descricao"]]]
    assert not errados, f"{len(errados)} de {len(ls)} errados sem marca: {errados[:3]}"
    assert all(abs(x["valor_centavos"]) == abs(certo[x["descricao"]][1]) for x in e["lancamentos"])
    fora = sum(x["linhas"] for x in e["descartadas"] if x["motivo"] != "saldo")
    assert len(ls) - len(lidas) == fora, "linha do razão que sumiu sem ser contada"
    return sum(1 for x in e["lancamentos"] if x["conferir"])


def pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre=True) -> str:
    """`onde`: o saldo em cada linha, só no fim do dia, numa linha própria, ou em lugar nenhum."""
    corpo, ultimo = [], {x[0]: x[1] for x in ls}
    for dia, d, v, s in ordenar(ls, ordem):
        fim = ultimo[dia] == d
        corpo.append((dia, f"{d} {escrito(v, valor)}" + (f" {escrito(s, saldo)}" if onde == "linha" or (onde == "dia" and fim) else "")))
        if onde == "propria" and fim:
            corpo.append((dia, f"SALDO DO DIA {escrito(s, saldo)}"))
    if onde == "propria" and ordem == "novo":
        # Do mais novo ao mais velho, o saldo do dia vem antes dos lançamentos dele.
        corpo = [corpo[i + 1] if i + 1 < len(corpo) and "SALDO" in corpo[i + 1][1] else corpo[i - 1] if "SALDO" in x[1] else x for i, x in enumerate(corpo)]
    if abre and onde != "nada":
        linha = (1, f"SALDO ANTERIOR {escrito(inicial, saldo)}")
        corpo = [linha, *corpo] if ordem == "antigo" else [*corpo, linha]
    saida, anterior = ["BANCO X", "Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "Data Historico Valor Saldo"], None
    for dia, x in corpo:
        saida.append(x if datas == "primeira" and dia == anterior else f"{dia:02d}/10/2026 {x}" if datas != "curta" else f"{dia:02d}/10 {x}")
        anterior = dia
    return "\n".join(saida) + "\n"


@pytest.mark.parametrize("conta", CONTAS)
@pytest.mark.parametrize("ordem", ["antigo", "novo", "dias"])
@pytest.mark.parametrize("onde", ["linha", "dia", "propria", "nada"])
def test_pdf(conta, ordem, onde):
    for semente, valor, saldo, datas, abre in product(SEMENTES, ["nada", "menos", "dc"], ["nada", "menos", "dc"], ["toda", "curta", "primeira"], [True, False]):
        inicial, ls = razao(conta, semente)
        texto = pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre)
        e = ler_texto(texto)
        caso = f"{conta} {ordem} saldo:{onde}/{saldo} valor:{valor} datas:{datas} abre:{abre} semente:{semente}"
        try:
            marcadas = conferir(e, ls)
        except AssertionError as erro:
            raise AssertionError(f"{caso}: {erro}") from None
        if datas == "primeira":
            continue
        # E a regra não pode ser dura a ponto de marcar o extrato que se explica.
        if valor == "dc":
            assert marcadas == 0, caso
        if onde == "linha" and saldo == "dc" and abre and ordem != "dias":
            assert marcadas == 0, caso
        # Conta positiva, saldo sem sinal em cada linha: o extrato mais comum que há.
        if onde == "linha" and conta == "positiva" and saldo != "dc" and abre and ordem != "dias" and valor != "menos":
            assert marcadas == 0, caso


@pytest.mark.parametrize("conta", CONTAS)
def test_pdf_de_duas_colunas(conta):
    """Crédito numa coluna e débito na outra: no texto, o vazio some e sobra o valor sem sinal; ou sobra um zero."""
    for semente, saldo in product(SEMENTES, ["nada", "menos", "dc"]):
        inicial, ls = razao(conta, semente)
        linhas = [f"01/10/2026 SALDO ANTERIOR {escrito(inicial, saldo)}"] + [f"{dia:02d}/10/2026 {d} {br(v) if v > 0 else '0,00'} {br(v) if v < 0 else '0,00'} {escrito(s, saldo)}" for dia, d, v, s in ls]
        e = ler_texto("\n".join(linhas))
        # Três valores na linha: o que vale não se sabe, e todas vão para conferência.
        assert all(x["conferir"] for x in e["lancamentos"]) and len(e["lancamentos"]) == len(ls)


def test_conta_negativa_com_o_saldo_sem_sinal_nao_sai_invertida():
    e = ler_texto("01/10/2026 SALDO ANTERIOR 100,00\n02/10/2026 PIX ENVIADO ANA 50,00 150,00\n03/10/2026 TARIFA 10,00 160,00\n")
    assert [x["conferir"] for x in e["lancamentos"]] == ["sem_sinal", "sem_sinal"] and e["saldo_sem_sinal"] and e["saldo_final_centavos"] is None
    # A mesma conta com o D escrito prova tudo.
    e = ler_texto("01/10/2026 SALDO ANTERIOR 100,00 D\n02/10/2026 PIX ENVIADO ANA 50,00 150,00 D\n03/10/2026 TARIFA 10,00 160,00 D\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-5000, None), (-1000, None)] and not e["saldo_sem_sinal"] and e["saldo_final_centavos"] == -16000


def test_a_conta_que_pode_ter_cruzado_o_zero_nao_prova():
    # 50 + 100 - 50 = 100, mas também -50 + 100 + 50 = 100: o saldo anterior não diz se é negativo.
    e = ler_texto("01/10/2026 SALDO ANTERIOR 50,00\n02/10/2026 PIX RECEBIDO ANA 100,00 C\n03/10/2026 Y 50,00 100,00\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(10000, None), (5000, "sem_sinal")]


@pytest.mark.parametrize("conta", CONTAS)
@pytest.mark.parametrize("ordem", ["antigo", "novo", "dias"])
def test_csv(conta, ordem):
    for semente, saldo, colunas in product(SEMENTES, ["nada", "menos", "dc", None], ["valor", "duas", "dc", "sem"]):
        _, ls = razao(conta, semente)
        cab = {"valor": "Data;Histórico;Valor", "sem": "Data;Histórico;Valor", "duas": "Data;Histórico;Crédito;Débito", "dc": "Data;Histórico;Valor;D/C"}[colunas]
        saida = [cab + (";Saldo" if saldo else "")]
        for dia, d, v, s in ordenar(ls, ordem):
            meio = {"valor": escrito(v, "menos"), "sem": br(v), "duas": f"{br(v)};" if v > 0 else f";{br(v)}", "dc": f"{br(v)};{'C' if v > 0 else 'D'}"}[colunas]
            saida.append(f"{dia:02d}/10/2026;{d};{meio}" + (f";{escrito(s, saldo)}" if saldo else ""))
        caso = f"{conta} {ordem} {colunas} saldo:{saldo} semente:{semente}"
        try:
            marcadas = conferir(ler_csv("\n".join(saida)), ls)
        except AssertionError as erro:
            raise AssertionError(f"{caso}: {erro}") from None
        if colunas in ("duas", "dc") and ordem != "dias":
            assert marcadas == 0, caso


@pytest.mark.parametrize("conta", CONTAS)
@pytest.mark.parametrize("formato", ["{m:02d}/{d:02d}/2026", "2026-{m:02d}-{d:02d}"])
def test_csv_em_ingles(conta, formato):
    for semente, saldo in product(SEMENTES, [True, False]):
        _, ls = razao(conta, semente)
        numero = lambda c: f"{'-' if c < 0 else ''}{abs(c) // 100}.{abs(c) % 100:02d}"
        saida = ["Date,Description,Amount" + (",Balance" if saldo else "")] + [f"{formato.format(m=10, d=dia)},{d},{numero(v)}" + (f",{numero(s)}" if saldo else "") for dia, d, v, s in ls]
        # O arquivo só escreve o menos: com o saldo, sobra sem prova a primeira linha, que não tem saldo antes.
        marcadas = conferir(ler_csv("\n".join(saida)), ls)
        assert marcadas <= (1 if saldo else sum(1 for x in ls if x[2] > 0))
        # Só dias até 12: em mês/dia, nada no arquivo diz qual é qual, e a data vai toda para conferência.
        curto = [x for x in ls if x[0] <= 12]
        e = ler_csv("\n".join(saida[: len(curto) + 1]))
        if formato.startswith("2026"):
            assert conferir(e, curto) <= (1 if saldo else len(curto))
        else:
            assert len(e["lancamentos"]) == len(curto) and all(x["conferir"] for x in e["lancamentos"])


@pytest.mark.parametrize("cabecalho", ["data,lançamento,valor", "date,title,amount", "Data;Estabelecimento;Portador;Valor;Parcela"])
def test_fatura_de_cartao(cabecalho):
    """Na fatura a compra vem positiva e o pagamento, negativo: ao contrário do extrato."""
    for semente in SEMENTES:
        _, ls = razao("cruza", semente)
        sep = ";" if ";" in cabecalho else ","
        num = (lambda c: ("-" if c > 0 else "") + br(c)) if sep == ";" else (lambda c: f"{'-' if c > 0 else ''}{abs(c) / 100:.2f}")
        saida = [cabecalho] + [sep.join([f"2026-10-{dia:02d}", d, "ANA", num(v), "1/1"] if sep == ";" else [f"2026-10-{dia:02d}", d, num(v)]) for dia, d, v, _ in ls]
        conferir(ler_csv("\n".join(saida)), ls)


@pytest.mark.parametrize("conta", CONTAS)
def test_ofx(conta):
    for semente, tipos in product(SEMENTES, ["certos", "neutros"]):
        _, ls = razao(conta, semente)
        corpo = "".join(f"<STMTTRN><TRNTYPE>{('CREDIT' if v > 0 else 'DEBIT') if tipos == 'certos' else 'OTHER'}<DTPOSTED>202610{dia:02d}120000<TRNAMT>{'-' if v < 0 else '+'}{abs(v) // 100}.{abs(v) % 100:02d}<FITID>{i}<MEMO>{d}</STMTTRN>" for i, (dia, d, v, _) in enumerate(ls))
        assert conferir(ler_ofx(f"OFXHEADER:100\n<OFX><CURDEF>BRL<BANKTRANLIST>{corpo}</BANKTRANLIST></OFX>"), ls) == 0


@pytest.mark.parametrize("rotulo", ["SLD ANTERIOR", "SALD ANT", "SD ANT", "C/C SALDO ANTERIOR", "TRANSPORTE DE SALDO", "VLR DISPONIVEL", "SALDO ANTERIOR", "S A L D O", "SALDO DISPONIVEL", "SDO DO DIA"])
def test_linha_de_saldo_nao_e_lancamento(rotulo):
    for e in (ler_texto(f"01/10/2026 {rotulo} 850,00 C\n02/10/2026 PIX ENVIADO ANA 50,00 D\n"), ler_csv(f"Data;Histórico;Valor\n01/10/2026;{rotulo};850,00 C\n02/10/2026;PIX ENVIADO ANA;50,00 D\n")):
        assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-5000, None)] and e["descartadas"][0]["motivo"] == "saldo"


def test_linha_enorme_nao_trava_e_e_contada():
    comeco = time.monotonic()
    e = ler_texto("02/10/2026 X 1,00 D\n" + "a" + " " * 200_000 + "b 5,00\n" + "a b " * 50_000 + "\n" + "1,1" * 60_000 + "\nc 9,00 " + "x " * 5_000 + "\n")
    assert time.monotonic() - comeco < 5
    assert len(e["lancamentos"]) == 1 and [(x["motivo"], x["primeiras"]) for x in e["descartadas"]] == [("formato", [2, 5])]


def test_o_que_so_parece_saldo_vai_para_conferencia():
    e = ler_texto("01/10/2026 PAGTO SALDO DEVEDOR 850,00 D\n02/10/2026 PIX ENVIADO ANA 50,00 D\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-85000, "parece_saldo"), (-5000, None)]


def test_fatura_com_pouca_descricao():
    e = ler_csv("data,lançamento,valor\n2026-10-02,MERCADO,80.00\n2026-10-03,ESTORNO MAGALU,-50.00\n2026-10-04,PAGAMENTO EFETUADO,-500.00\n")
    assert all(x["conferir"] for x in e["lancamentos"])
    # Nenhuma descrição entrega e o cabeçalho é comum: sem saldo nem entrada de conta, o menos não prova.
    e = ler_csv("data;descrição;valor\n01/10/2026;LOJA A;100,00\n02/10/2026;MERCADO B;50,00\n03/10/2026;LOJA C;-30,00\n04/10/2026;POSTO D;80,00\n")
    assert [x["conferir"] for x in e["lancamentos"]] == ["sem_sinal"] * 4


def test_o_traco_entre_a_descricao_e_o_valor_nao_e_sinal():
    e = ler_texto("02/10/2026 JOAO DA SILVA - 150,00\n03/10/2026 TARIFA -10,00\n04/10/2026 X 20,00 D\n")
    assert [x["conferir"] for x in e["lancamentos"]] == ["sem_sinal", None, None]


def test_linha_sem_data_herda_a_de_cima_com_marca():
    e = ler_texto("Limite da conta 5.000,00\n02/10/2026 PIX ENVIADO ANA 50,00 D\nTARIFA 10,00 D\nPAGTO 1.500\nTotal do dia 60,00 D\nOUTRO 7,00 D\nCNPJ 12.345.678/0001-95 taxa 1,99%\n")
    assert [(x["data"], x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [("2026-10-02", -5000, None), ("2026-10-02", -1000, "data_incerta")]
    # O limite, o pagamento sem centavos, o total e o que vem depois dele: contados, com a linha.
    assert sorted(n for x in e["descartadas"] for n in x["primeiras"]) == [1, 4, 5, 6]
