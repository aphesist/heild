"""
Extrato gerado a partir de um razão conhecido. O mesmo mês sai em cada formato que o leitor aceita, e a
leitura é comparada com o razão: toda linha lida é igual à do razão ou está marcada; nenhuma linha some sem
aparecer nas descartadas; nada é inventado; e o saldo final, quando sai, é o do razão. O sorteio tem semente
fixa. O vocabulário `hostil` não usa o do leitor: são descrições ambíguas ou que dizem uma coisa e fazem outra.
"""
import os
import random
import re
import sys
import time
from collections import Counter
from itertools import product

import pytest

sys.path[:0] = [os.path.join(os.path.dirname(__file__), ".."), os.path.dirname(__file__)]

import medir_extrato
from descricoes import AMBIGUAS, MINHAS_E, MINHAS_S, RESUMOS, REVISOR_E, REVISOR_S, SALDOS
from heild_leitor.extrato import avisos_do_extrato, ler_csv, ler_ofx, ler_texto

SAIDAS = ["PIX ENVIADO", "TARIFA PACOTE", "PAGTO FORNECEDOR", "DARF", "COMPRA CARTAO", "BOLETO", "TED ENVIADA", "ALUGUEL", "CONVENIO", "TRANSF"]
ENTRADAS = ["PIX RECEBIDO", "DEPOSITO", "CREDITO COBRANCA", "TED RECEBIDA", "RENDIMENTO", "CLIENTE", "TRANSF", "LIQUIDACAO", "ESTORNO TARIFA"]
# Do outro lado do que parecem, ou sem dizer nada. Nenhuma é expressão fechada do leitor.
HOSTIS_S = ["PAGTO CARTAO DE CREDITO", "PAGAMENTO FATURA CREDITO", "DEB AUT ENERGIA", "CREDITO ROTATIVO", "APLICACAO CDB", "RESGATE CHEQUE", "DEVOLUCAO PIX RECEBIDO", "EST DEPOSITO", "DEPOSITO JUDICIAL",
            "PAGTO DE SALARIO", "FOLHA", "ESTORNO DE CREDITO", "CREDITO EM CONTA SALARIO", "IOF S/ CREDITO", "DEVOLUCAO TED RECEBIDA", "IR S/ RENDIMENTO", "SEGURO CREDITO", "PIX RECEBIDO DEVOLVIDO", "SISPAG", "CESTA", "PAGTO FORNECEDOR", "BOLETO", "ALUGUEL CIELO", "TED DEVOLVIDA"]
HOSTIS_E = ["CIELO VENDAS DEBITO", "REDE COMPRAS DEBITO", "PAGTO DE CLIENTE", "PAGAMENTO CLIENTE", "ESTORNO DE DEBITO", "CREDITO EM CONTA SALARIO", "DEVOLUCAO TED ENVIADA", "BOLETO LIQUIDADO", "DEVOLUCAO PIX ENVIADO", "PIX ENVIADO DEVOLVIDO", "TARIFA ESTORNADA", "TARIFA CREDITADA",
            "VENDA CARTAO DEBITO", "RESTITUICAO DARF", "REEMB COMPRA", "CANC SAQUE", "COMPRA CANCELADA", "DEB INDEVIDO", "GETNET VISA DEBITO", "LIQ COBRANCA", "ANTECIPACAO", "TED DEVOLVIDA", "ESTORNO IOF"]
# Lançamentos com nome de total, saldo, limite ou rodapé: os que o leitor tem mais chance de jogar fora.
ARMADILHAS_S = ["LIMITE EXCEDIDO TARIFA", "DEBITOS AUTORIZADOS LUZ", "JUROS CHEQUE ESPECIAL", "ENCARGOS LIMITE", "TOTAL SEGUROS SA", "SAIDAS CAIXA", "TAXAS ADM", "RESUMO CONTAB LTDA", "AGENDAMENTO PIX", "MOVIMENTO LOJA"]
ARMADILHAS_E = ["LIMITE LIBERADO CONTA", "CREDITOS PIX LOJA", "JUROS S/ APLICACAO", "SDO TRANSFERIDO POUP", "TAXA DEVOLVIDA", "TOTALPASS ESTORNO", "ENTRADA VENDA", "CET DEVOLUCAO", "PROXIMO MES CREDITO", "DISPONIVEL RESGATE"]
VOCABULARIOS = {"revisor": (REVISOR_S + AMBIGUAS, REVISOR_E + AMBIGUAS), "escrito": (MINHAS_S, MINHAS_E), "tudo": (REVISOR_S + AMBIGUAS + MINHAS_S + SAIDAS, REVISOR_E + AMBIGUAS + MINHAS_E + ENTRADAS), "armadilha": (ARMADILHAS_S, ARMADILHAS_E), "claro": (SAIDAS, ENTRADAS), "hostil": (HOSTIS_S, HOSTIS_E), "misto": (SAIDAS + HOSTIS_S, ENTRADAS + HOSTIS_E)}
CONTAS = {"positiva": 5_000_000, "negativa": -9_000_000, "cruza": 20_000}
SEMENTES = range(4)


def razao(conta: str, semente: int, n: int = 80, vocabulario: str = "claro", redondo: bool = False, resumos: float = 0.0):
    """
    `(saldo de antes, [(dia, descrição, valor, saldo)])`. As descrições se repetem, como no banco: nenhum sufixo as
    distingue. `redondo`: valores redondos, para a conta poder fechar por acaso. `resumos`: a parte dos
    lançamentos cuja descrição inteira é nome de total, saldo ou limite.
    """
    r = random.Random(f"{conta}-{semente}")
    saldo = inicial = CONTAS[conta] + (r.randint(-9, 9) * 1_000 if redondo else r.randint(-9_999, 9_999))
    dia, ls, (saidas, entradas) = 1, [], VOCABULARIOS[vocabulario]
    for i in range(n):
        dia = min(28, dia + (r.random() < 0.35))
        lado = r.choice([1, -1])
        if conta == "cruza" and abs(saldo) > 80_000:
            lado = -1 if saldo > 0 else 1
        # Valores que se repetem, para que a ordem trocada também possa fechar.
        valor = lado * (r.choice([1_000, 2_000, 5_000, 10_000, 20_000]) if redondo else r.choice([1_000, 5_000, 15_000]) if r.random() < 0.3 else r.randint(100, 60_000))
        saldo += valor
        # O último não: sem saldo ao lado, no fim do arquivo, ele não se distingue do rodapé (limite declarado).
        de_resumo = r.random() < resumos and i < n - 1
        ls.append((dia, r.choice(RESUMOS if de_resumo else entradas if lado > 0 else saidas), valor, saldo))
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


def conferir(e: dict, ls: list, prefixo: str = "10", ruido=()) -> int:
    """
    As quatro regras. Devolve quantas linhas saíram marcadas. As descrições se repetem: compara-se o conjunto do
    que saiu com o do razão. `ruido`: as linhas que estão no arquivo e não no razão, e que só podem sair marcadas.
    """
    razao_, nomes = Counter((f"2026-{prefixo}-{dia:02d}", d, v) for dia, d, v, _ in ls), Counter((d, abs(v)) for _, d, v, _ in ls)
    livres = Counter((x["data"], x["descricao"], x["valor_centavos"]) for x in e["lancamentos"] if not x["conferir"])
    assert not livres - razao_, f"{sum((livres - razao_).values())} de {len(ls)} errados sem marca: {list(livres - razao_)[:3]}"
    a_mais = Counter((x["descricao"], abs(x["valor_centavos"])) for x in e["lancamentos"]) - nomes
    assert not a_mais - Counter(ruido), f"lançamento inventado ou repetido: {list(a_mais - Counter(ruido))[:3]}"
    contadas = sum(x["linhas"] for x in e["descartadas"] if x["motivo"] != "saldo")
    assert len(e["lancamentos"]) + contadas == len(ls) + len(ruido), "linha que sumiu sem ser contada"
    assert e["saldo_final_centavos"] in (None, ls[-1][3]), f"saldo final {e['saldo_final_centavos']}, e o do razão é {ls[-1][3]}"
    if e["saldo_final_centavos"] is not None and not contadas and not any(x["conferir"] for x in e["lancamentos"]):
        assert ls[0][3] - ls[0][2] + sum(x["valor_centavos"] for x in e["lancamentos"]) == e["saldo_final_centavos"], "a soma não dá o saldo final"
    return sum(1 for x in e["lancamentos"] if x["conferir"])


def pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre=True, ruido=(), rodape=()) -> str:
    """
    `onde`: o saldo em cada linha, só no fim do dia, numa linha própria, ou em lugar nenhum. `ruido`: linhas
    `(posição, descrição, centavos)` com data e um valor só, no meio, que não são do razão.
    """
    corpo, ultimo, soltas = [], {x[0]: id(x) for x in ls}, {p: (d, c) for p, d, c in ruido}
    for i, x in enumerate(ordenar(ls, ordem)):
        dia, d, v, s = x
        if i in soltas and datas != "primeira":
            corpo.append((dia, f"{soltas[i][0]} {br(soltas[i][1])}"))
        fim = ultimo[dia] == id(x)
        corpo.append((dia, f"{d} {escrito(v, valor)}" + (f" {escrito(s, saldo)}" if onde == "linha" or (onde == "dia" and fim) else "")))
        if onde == "propria" and fim:
            corpo.append((dia, f"SALDO DO DIA {escrito(s, saldo)}"))
    if onde == "propria" and ordem == "novo":
        # Do mais novo ao mais velho, o saldo do dia vem antes dos lançamentos dele.
        corpo = [corpo[i + 1] if i + 1 < len(corpo) and corpo[i + 1][1].startswith("SALDO DO DIA ") else corpo[i - 1] if x[1].startswith("SALDO DO DIA ") else x for i, x in enumerate(corpo)]
    if abre and onde != "nada":
        linha = (1, f"SALDO ANTERIOR {escrito(inicial, saldo)}")
        corpo = [linha, *corpo] if ordem == "antigo" else [*corpo, linha]
    saida, anterior = ["BANCO X", "Extrato de conta corrente", "Periodo de 01/10/2026 a 31/10/2026", "Data Historico Valor Saldo"], None
    for dia, x in corpo:
        saida.append(x if datas == "primeira" and dia == anterior else f"{dia:02d}/10/2026 {x}" if datas != "curta" else f"{dia:02d}/10 {x}")
        anterior = dia
    return "\n".join([*saida, *rodape]) + "\n"


@pytest.mark.parametrize("conta", CONTAS)
@pytest.mark.parametrize("ordem", ["antigo", "novo", "dias"])
@pytest.mark.parametrize("onde", ["linha", "dia", "propria", "nada"])
@pytest.mark.parametrize("vocabulario", VOCABULARIOS)
def test_pdf(conta, ordem, onde, vocabulario):
    for semente, valor, saldo, datas, abre in product(SEMENTES[:4 if vocabulario == "claro" else 2], ["nada", "menos", "dc"], ["nada", "menos", "dc"], ["toda", "curta", "primeira"], [True, False]):
        inicial, ls = razao(conta, semente, vocabulario=vocabulario)
        texto = pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre)
        e = ler_texto(texto)
        caso = f"{conta} {ordem} saldo:{onde}/{saldo} valor:{valor} datas:{datas} abre:{abre} semente:{semente}"
        try:
            marcadas = conferir(e, ls)
        except AssertionError as erro:
            raise AssertionError(f"{caso}: {erro}") from None
        if datas == "primeira" or vocabulario != "claro":
            continue
        # E a regra não pode ser dura a ponto de marcar o extrato que se explica. O que fica é a linha que só fecha se a
        # conta tiver ido abaixo de zero naquele intervalo e só nele (o último dia), com o saldo sem o menos: é igual a um sinal errado.
        if valor == "dc":
            assert marcadas <= (max(Counter(x[0] for x in ls).values()) if (conta, saldo) == ("cruza", "nada") else 0), caso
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
        # Três valores na linha: qual é o lançamento, só a conta diz. A que ela não prova vai para conferência.
        assert len(e["lancamentos"]) == len(ls) and any(x["conferir"] for x in e["lancamentos"])
        assert all(x["conferir"] or x["valor_centavos"] == v for x, (_, _, v, _) in zip(e["lancamentos"], ls))
        assert saldo != "nada" or all(x["conferir"] for x in e["lancamentos"])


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
@pytest.mark.parametrize("vocabulario", VOCABULARIOS)
def test_csv(conta, ordem, vocabulario):
    for semente, saldo, colunas in product(SEMENTES, ["nada", "menos", "dc", None], ["valor", "duas", "dc", "sem"]):
        _, ls = razao(conta, semente, vocabulario=vocabulario)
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
        if colunas in ("duas", "dc") and ordem != "dias" and vocabulario == "claro":
            assert marcadas <= (1 if (conta, saldo) == ("cruza", "nada") else 0), caso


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
@pytest.mark.parametrize("vocabulario", VOCABULARIOS)
def test_fatura_de_cartao(cabecalho, vocabulario):
    """Na fatura a compra vem positiva e o pagamento, negativo: ao contrário do extrato."""
    for semente in SEMENTES:
        _, ls = razao("cruza", semente, vocabulario=vocabulario)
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
        assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-5000, None)]
        # O disponível não é o saldo da conta: conta entre as que não entraram, e a pessoa é avisada.
        assert e["descartadas"] == [{"motivo": "resumo" if "DISP" in rotulo else "saldo", "linhas": 1, "primeiras": [1 if e["formato"] == "pdf" else 2]}]


def test_linha_enorme_nao_trava_e_e_contada():
    comeco = time.monotonic()
    e = ler_texto("02/10/2026 X 1,00 D\n" + "a" + " " * 200_000 + "b 5,00\n" + "a b " * 50_000 + "\n" + "1,1" * 60_000 + "\nc 9,00 " + "x " * 5_000 + "\n")
    assert time.monotonic() - comeco < 5
    assert len(e["lancamentos"]) == 1 and [(x["motivo"], x["primeiras"]) for x in e["descartadas"]] == [("formato", [2, 4, 5])]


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
    # O limite, o pagamento sem centavos, o total e o que vem depois dele, até o rodapé: contados, com a linha.
    assert sorted(n for x in e["descartadas"] for n in x["primeiras"]) == [1, 4, 5, 6, 7]


# --- a quinta leitura: cada caso dela, e os que o gerador não escrevia


def _ls(e):
    return [(x["data"], x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]]


def test_conta_negativa_com_descricoes_ambiguas_nao_prova_nada():
    e = ler_texto("01/10/2026 SALDO ANTERIOR 90.000,00\n02/10/2026 PAGTO CARTAO DE CREDITO 1.000,00 91.000,00\n03/10/2026 CIELO VENDAS DEBITO 500,00 90.500,00\n04/10/2026 PAGTO FORNECEDOR 200,00 90.700,00\n05/10/2026 BOLETO 300,00 91.000,00\n06/10/2026 PAGTO DE CLIENTE 100,00 90.900,00\n07/10/2026 ALUGUEL 50,00 90.950,00\n")
    assert len(e["lancamentos"]) == 6 and all(x["conferir"] == "sem_sinal" for x in e["lancamentos"]) and e["saldo_final_centavos"] is None


@pytest.mark.parametrize("semente", range(50))
def test_meses_negativos_sem_palavra_clara(semente):
    """Nenhuma linha diz tarifa, PIX enviado, IOF ou DARF: nada confirma que o saldo sem sinal é positivo."""
    r = random.Random(semente)
    saldo, linhas = -9_000_000, ["01/10/2026 SALDO ANTERIOR 90.000,00"]
    for i in range(80):
        v = r.choice([1, -1]) * r.randint(100, 60_000)
        saldo += v
        linhas.append(f"{1 + i // 3:02d}/10/2026 {r.choice(HOSTIS_E if v > 0 else HOSTIS_S)} {i} {br(v)} {br(saldo)}")
    e = ler_texto("\n".join(linhas))
    assert len(e["lancamentos"]) == 80 and all(x["conferir"] for x in e["lancamentos"]) and e["saldo_final_centavos"] is None


def test_um_voto_contrario_derruba_a_prova():
    base = "01/10/2026 SALDO ANTERIOR 1.000,00\n02/10/2026 PIX RECEBIDO 100,00 1.100,00\n03/10/2026 TED ENVIADA 50,00 1.050,00\n"
    e = ler_texto(base)
    assert [x["conferir"] for x in e["lancamentos"]] == [None, None] and e["saldo_final_centavos"] == 105000
    for contra in ("BOLETO", "TAR MANUTENCAO", "ENCARGOS", "PARCELA EMPRESTIMO", "JUROS"):
        e = ler_texto(base + f"04/10/2026 {contra} 10,00 1.060,00\n")
        assert all(x["conferir"] for x in e["lancamentos"]) and e["saldo_final_centavos"] is None
    # `crédito` e `débito` na descrição não votam: um pagamento de cartão não derruba o arquivo inteiro.
    e = ler_texto(base + "04/10/2026 PAGTO CARTAO DE CREDITO 10,00 1.040,00\n05/10/2026 CIELO VENDAS DEBITO 30,00 1.070,00\n")
    assert _ls(e) == [("2026-10-02", 10000, None), ("2026-10-03", -5000, None), ("2026-10-04", -1000, None), ("2026-10-05", 3000, None)]


@pytest.mark.parametrize("sinal", [1, -1])
def test_os_totais_do_rodape_provam_o_lado_da_conta(sinal):
    """Nenhuma testemunha, saldo e valor sem sinal: as somas de débito e de crédito dizem se a conta é negativa."""
    inicial, ls = razao("positiva" if sinal > 0 else "negativa", 3, vocabulario="escrito")
    soma = {l: sum(abs(v) for _, _, v, _ in ls if (v > 0) == (l > 0)) for l in (1, -1)}
    totais = [f"TOTAL DE CREDITOS {br(soma[1])}", f"TOTAL DE DEBITOS {br(soma[-1])}"]
    for ordem in ("antigo", "novo"):
        e = ler_texto(pdf(inicial, ls, "nada", "nada", "linha", ordem, "toda", rodape=totais))
        assert conferir(e, ls, ruido=[("TOTAL DE CREDITOS", soma[1]), ("TOTAL DE DEBITOS", soma[-1])]) < 10 and not {"sem_sinal", "saldo_nao_fecha"} & {x["conferir"] for x in e["lancamentos"]}
        assert e["saldo_final_centavos"] == ls[-1][3] and not e["saldo_sem_sinal"]
    # Um total que não bate, ou um só, não prova.
    for rodape in ([totais[0]], [totais[0], f"TOTAL DE DEBITOS {br(soma[-1] + 1)}"]):
        assert all(x["conferir"] for x in ler_texto(pdf(inicial, ls, "nada", "nada", "linha", "antigo", "toda", rodape=rodape))["lancamentos"])


RUIDO = [d for d in RESUMOS]
RODAPE = ["Limite do cheque especial 5.000,00", "CET 12,50", "IOF ACUMULADO NO MES 3,20", "SALDO BLOQUEADO 0,00"]


def sortear(semente):
    """Um extrato qualquer, com todas as escolhas do sorteio. Devolve `(caso, texto ou csv, leitor, ls, ruido)`."""
    r = random.Random(f"tudo-{semente}")
    conta, voc = r.choice(list(CONTAS)), r.choice(list(VOCABULARIOS))
    n = r.choice([3, 5, 10, 20, 40])
    inicial, ls = razao(conta, semente, n, voc, redondo=r.random() < 0.6, resumos=r.choice([0, 0.05, 0.3]))
    ordem, saldo = r.choice(["antigo", "novo", "dias"]), r.choice(["nada", "menos", "dc"])
    ruido = [(r.randrange(1, n), r.choice(RUIDO), r.choice([1_000, 5_000, 20_000, r.randint(100, 90_000)])) for _ in range(r.choice([0, 0, 1, 1 + n // 20]))]
    ruido = list({p: (p, d, c) for p, d, c in ruido}.values())
    if r.random() < 0.6:
        valor, onde, datas, abre = r.choice(["nada", "menos", "dc"]), r.choice(["linha", "dia", "propria", "nada"]), r.choice(["toda", "curta", "primeira"]), r.random() < 0.7
        ruido = [] if datas == "primeira" else ruido
        rodape = r.choice([[], RODAPE])
        texto = pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre, ruido, rodape)
        fora = [(d, c) for _, d, c in ruido] + ([(None, 0)] * 3 if rodape else [])
        return f"pdf {conta} {voc} n={n} {ordem} saldo:{onde}/{saldo} valor:{valor} datas:{datas} abre:{abre}", texto, ler_texto, ls, fora
    colunas, tem = r.choice(["valor", "duas", "dc", "sem"]), r.random() < 0.7
    soltas = {p: (d, c) for p, d, c in ruido}
    cab = {"valor": "Data;Histórico;Valor", "sem": "Data;Histórico;Valor", "duas": "Data;Histórico;Crédito;Débito", "dc": "Data;Histórico;Valor;D/C"}[colunas]
    saida = [cab + (";Saldo" if tem else "")]
    for i, (dia, d, v, s) in enumerate(ordenar(ls, ordem)):
        if i in soltas and colunas in ("valor", "sem", "dc"):
            saida.append(f"{dia:02d}/10/2026;{soltas[i][0]};{br(soltas[i][1])}" + ";" * ((colunas == "dc") + tem))
        meio = {"valor": escrito(v, "menos"), "sem": br(v), "duas": f"{br(v)};" if v > 0 else f";{br(v)}", "dc": f"{br(v)};{'C' if v > 0 else 'D'}"}[colunas]
        saida.append(f"{dia:02d}/10/2026;{d};{meio}" + (f";{escrito(s, saldo)}" if tem else ""))
    return f"csv {conta} {voc} n={n} {ordem} {colunas} saldo:{saldo if tem else None}", "\n".join(saida), ler_csv, ls, [(d, c) for _, d, c in ruido] if colunas != "duas" else []


def test_sorteio_com_nomes_de_total_no_meio():
    """Valores redondos, descrições que são só nome de total, saldo ou limite, e linhas que não são do extrato."""
    for semente in range(4_000):
        caso, texto, leitor, ls, ruido = sortear(semente)
        try:
            conferir(leitor(texto), ls, ruido=ruido)
        except AssertionError as erro:
            raise AssertionError(f"semente {semente}: {caso}: {erro}\n{texto}") from None


def test_saldo_sem_confirmacao_nao_sai_como_final():
    assert ler_texto("02/10/2026 a -1,00\n03/10/2026 SALDO 850,00\n")["saldo_final_centavos"] is None
    assert ler_texto("02/10/2026 a -1,00\n03/10/2026 SALDO 850,00 D\n")["saldo_final_centavos"] == -85000
    # Depois do último saldo ainda há lançamento, ou linha que não se entendeu: aquele não é o final.
    assert ler_texto("02/10/2026 SALDO 850,00 D\n03/10/2026 a -1,00\n")["saldo_final_centavos"] is None
    assert ler_texto("02/10/2026 a -1,00\n02/10/2026 SALDO 850,00 D\n03/10/2026 b 3x10,00\n")["saldo_final_centavos"] is None


def test_o_sinal_escrito_confirma_o_saldo_e_uma_descricao_nao_derruba():
    e = ler_texto("01/10/2026 SALDO ANTERIOR 1.000,00\n02/10/2026 ALUGUEL -100,00 900,00\n03/10/2026 PAGTO DE CLIENTE 50,00 950,00\n04/10/2026 X -10,00 940,00\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-10000, None), (5000, None), (-1000, None)] and e["saldo_final_centavos"] == 94000


def test_a_linha_que_fecha_dos_dois_jeitos_nao_diz_nada_do_saldo():
    # -50 - 20 + 20 = -50: o PIX entra com o saldo positivo ou negativo.
    e = ler_texto("01/10/2026 SALDO ANTERIOR 50,00\n01/10/2026 SISPAG -20,00\n01/10/2026 PIX RECEBIDO ANA 20,00 50,00\n")
    assert e["saldo_final_centavos"] is None


@pytest.mark.parametrize("cabecalho", ["Periodo: 15/12/2025 a 14/01/2026", "Período de 15/12/25 até 14/01/26", "15/12/2025 - 14/01/2026", "Período: 15/12 a 14/01/2026", "Extrato de 15 de dezembro de 2025 a 14 de janeiro de 2026", "Data inicial: 15/12/2025 Data final: 14/01/2026"])
@pytest.mark.parametrize("ordem", ["antigo", "novo", "dias"])
def test_virada_de_ano_com_data_curta(cabecalho, ordem):
    _, ls = razao("positiva", 1)
    ls = [(d, x, v, s) for d, x, v, s in ls if d <= 14]
    # Dezembro nos primeiros dias do razão, janeiro nos outros: 15 a 21/12 e 08 a 14/01.
    quando = lambda d: f"{d + 14}/12" if d <= 7 else f"{d:02d}/01"
    certo = Counter((f"2025-12-{d + 14}" if d <= 7 else f"2026-01-{d:02d}", x, v) for d, x, v, _ in ls)
    e = ler_texto("\n".join(["BANCO X", "Emitido em 20/01/2026", cabecalho] + [f"{quando(d)} {x} {escrito(v, 'dc')}" for d, x, v, _ in ordenar(ls, ordem)]))
    assert Counter((x["data"], x["descricao"], x["valor_centavos"]) for x in e["lancamentos"]) == certo and not any(x["conferir"] for x in e["lancamentos"])


def test_data_curta_sem_periodo_ou_fora_dele_vai_para_conferencia():
    linha = "20/12 TARIFA 10,00 D\n"
    assert _ls(ler_texto("Extrato de dezembro/2025 emitido em 05/01/2026\n" + linha)) == [("2025-12-20", -1000, None)]
    assert _ls(ler_texto("Emitido em 05/01/2026\n" + linha)) == [("2026-12-20", -1000, "data_incerta")]
    # Fora do período, e num período de mais de um ano: há dúvida.
    assert _ls(ler_texto("Periodo: 01/01/2026 a 31/01/2026\n" + linha))[0][2] == "data_incerta"
    assert _ls(ler_texto("Periodo: 01/12/2024 a 31/12/2025\n" + linha))[0][2] == "data_incerta"
    # A vigência do limite não é o período.
    assert _ls(ler_texto("Limite com vigencia de 01/01/2024 a 31/12/2024\n" + linha))[0][2] == "data_incerta"
    assert _ls(ler_texto("20/12/2025 TARIFA 10,00 D\n")) == [("2025-12-20", -1000, None)]


@pytest.mark.parametrize("vazio", ["-", "0,00"])
@pytest.mark.parametrize("cabecalho", ["Data Historico Credito Debito", "Data Historico Valor"])
@pytest.mark.parametrize("conta", CONTAS)
def test_colunas_de_credito_e_debito_sem_saldo(conta, cabecalho, vazio):
    """A coluna vazia impressa como traço ou como zero: qual das duas, o texto não diz."""
    for semente in SEMENTES:
        inicial, ls = razao(conta, semente, vocabulario="misto")
        for abre in ([], [f"01/10/2026 SALDO ANTERIOR {br(inicial)} {'C' if inicial > 0 else 'D'}"], [f"01/10/2026 SALDO ANTERIOR {br(ls[0][2])}"]):
            e = ler_texto("\n".join([cabecalho, *abre] + [f"{dia:02d}/10/2026 {d} {br(v) if v > 0 else vazio} {br(v) if v < 0 else vazio}" for dia, d, v, _ in ls]))
            assert len(e["lancamentos"]) == len(ls) and all(x["conferir"] for x in e["lancamentos"])


def test_coluna_vazia_casos_da_leitura():
    assert _ls(ler_texto("02/10/2026 CLIENTE Y 100,25 -\n")) == [("2026-10-02", 10025, "sem_sinal")]
    assert _ls(ler_texto("02/10/2026 CLIENTE Y 100,25-\n")) == [("2026-10-02", -10025, None)]
    assert _ls(ler_texto("02/10/2026 PAGTO Z 0,00 50,00\n")) == [("2026-10-02", 0, "mais_de_um_valor")]
    # A conta que zerou de verdade continua provando.
    assert _ls(ler_texto("01/10/2026 SALDO ANTERIOR 50,00 C\n02/10/2026 PAGTO Z 50,00 0,00\n")) == [("2026-10-02", -5000, None)]


def test_parenteses_no_pdf_sao_o_menos():
    assert _ls(ler_texto("02/10/2026 ALUGUEL (1.150,00)\n03/10/2026 X 10,00 C\n")) == [("2026-10-02", -115000, None), ("2026-10-03", 1000, None)]
    assert _ls(ler_texto("01/10/2026 SALDO ANTERIOR 50,00 C\n02/10/2026 ALUGUEL (20,00) 30,00 C\n")) == [("2026-10-02", -2000, None)]
    # Sem saldo antes, o parêntese pode ser da descrição.
    assert _ls(ler_texto("02/10/2026 CONTRATO (20,00) 300,00\n"))[0][2] == "sem_sinal"


def test_csv_com_virgula_no_decimal_e_na_separacao():
    e = ler_csv("Data,Histórico,Valor\n02/10/2026,TARIFA,-50,75\n03/10/2026,X,-20\n")
    assert _ls(e) == [("2026-10-02", -5000, "mais_de_um_valor"), ("2026-10-03", -2000, None)]
    # Com o saldo em branco, a linha tem tantas células quantas o cabeçalho.
    assert _ls(ler_csv("Data,Histórico,Valor,Saldo\n02/10/2026,TARIFA,-50,75\n"))[0][2] == "mais_de_um_valor"
    assert _ls(ler_csv("Data,Histórico,Crédito,Débito\n02/10/2026,TARIFA,,50,75\n"))[0][2] == "mais_de_um_valor"
    # A vírgula sobrando no fim da linha não é uma célula.
    assert _ls(ler_csv('Data,Histórico,Valor\n02/10/2026,TARIFA,"-50,75",\n')) == [("2026-10-02", -5075, None)]


@pytest.mark.parametrize("titulo", ["Lançamentos futuros", "LANCAMENTOS FUTUROS", "Próximos lançamentos", "Débitos agendados", "Agendamentos"])
def test_lancamentos_futuros_nao_sao_do_extrato(titulo):
    _, ls = razao("positiva", 2)
    pdf_ = [f"{dia:02d}/10/2026 {d} {escrito(v, 'dc')}" for dia, d, v, _ in ls] + [titulo, "Data Historico Valor", "05/11/2026 BOLETO 70,00 D", "ALUGUEL 9,00 D", "SALDO PREVISTO 1,00 C"]
    e = ler_texto("\n".join(pdf_))
    assert len(e["lancamentos"]) == len(ls) and e["saldo_final_centavos"] is None
    assert {x["motivo"]: x["linhas"] for x in e["descartadas"]} == {"futuro": 3}
    e = ler_csv(f"Data;Histórico;Valor\n02/10/2026;a;-1,00\n{titulo};;\n05/11/2026;BOLETO;-70,00\n")
    assert _ls(e) == [("2026-10-02", -100, None)] and e["descartadas"] == [{"motivo": "futuro", "linhas": 1, "primeiras": [4]}]
    # O quadro no alto da página, com o total deles, não esconde o extrato que vem depois.
    assert len(ler_texto(f"{titulo} 500,00\n02/10/2026 a 1,00 D\n")["lancamentos"]) == 1
    # Nem o título solto, se o extrato começa depois com o saldo anterior.
    assert len(ler_texto(f"{titulo}\n500,00\n01/10/2026 SALDO ANTERIOR 9,00 C\n02/10/2026 a 1,00 D\n")["lancamentos"]) == 1


@pytest.mark.parametrize("rotulo", ["TOTAL DE DEBITOS", "TOTAL", "Subtotal", "TOTAL DO DIA", "TOTAL DE CREDITOS NO PERIODO", "DEBITOS DO PERIODO", "Total de saídas", "SOMA DOS DEBITOS", "RESUMO DO MES"])
def test_linha_que_soma_com_data_nao_e_lancamento(rotulo):
    for e in (ler_texto(f"02/10/2026 a 1,00 D\n31/10/2026 {rotulo} 500,00 D\n"), ler_csv(f"Data;Histórico;Valor\n02/10/2026;a;-1,00\n31/10/2026;{rotulo};-500,00\n")):
        assert _ls(e) == [("2026-10-02", -100, None)] and [x["motivo"] for x in e["descartadas"]] == ["resumo"]
    # Tarifa e juros com data são lançamentos; o que só cita o total vai para conferência.
    assert [x[2] for x in _ls(ler_texto("02/10/2026 JUROS 1,00 D\n03/10/2026 IOF 2,00 D\n04/10/2026 POSTO TOTAL SUL 3,00 D\n"))] == [None, None, "parece_saldo"]


def test_ofx_com_duas_contas_le_a_primeira_e_conta_o_resto():
    def conta(n, saldo, *vs):
        ts = "".join(f"<STMTTRN><TRNTYPE>OTHER<DTPOSTED>20261002<TRNAMT>{v}<MEMO>m{v}</STMTTRN>" for v in vs)
        return f"<STMTTRNRS><STMTRS><CURDEF>BRL<BANKACCTFROM><BANKID>1<ACCTID>{n}</BANKACCTFROM><BANKTRANLIST>{ts}</BANKTRANLIST><LEDGERBAL><BALAMT>{saldo}</LEDGERBAL></STMTRS></STMTTRNRS>"

    e = ler_ofx(f"<OFX>{conta('111', '10.00', '-1.00', '-2.00')}{conta('222', '99.00', '-7.00')}</OFX>")
    assert _ls(e) == [("2026-10-02", -100, None), ("2026-10-02", -200, None)] and (e["conta"], e["contas"], e["saldo_final_centavos"]) == ("111", 2, 1000)
    assert e["descartadas"] == [{"motivo": "outra_conta", "linhas": 1, "primeiras": [3]}]
    # A mesma conta em dois blocos, um por mês: é um extrato só, com o saldo do último.
    set_, out = conta('111', '10.00', '-1.00').replace("20261002", "20260902"), conta('111', '8.00', '-2.00')
    for blocos in (set_ + out, out + set_):
        e = ler_ofx(f"<OFX>{blocos}</OFX>")
        assert len(e["lancamentos"]) == 2 and (e["contas"], e["saldo_final_centavos"], e["descartadas"]) == (1, 800, [])
    # Sem data que diga qual é o mais novo, nenhum dos dois saldos sai.
    assert ler_ofx(f"<OFX>{out}{conta('111', '9.00', '-3.00')}</OFX>")["saldo_final_centavos"] is None


def test_linhas_iguais_nao_se_juntam():
    linha = "02/10/2026 TARIFA PIX 1,50 D\n"
    assert _ls(ler_texto(linha * 3)) == [("2026-10-02", -150, None)] * 3
    assert len(ler_csv("Data;Histórico;Valor\n" + "02/10/2026;TARIFA PIX;-1,50\n" * 3)["lancamentos"]) == 3


def test_saldo_que_nunca_traz_sinal_so_sai_com_um_lancamento_certo():
    # A conta está negativa e o banco não escreve: -40,00 aparece como 40,00.
    _, texto, leitor, ls, ruido = sortear(701375)
    e = leitor(texto)
    assert e["saldo_sem_sinal"] and e["saldo_final_centavos"] is None
    conferir(e, ls, ruido=ruido)


def test_o_total_no_fim_do_arquivo_pode_estar_no_meio_da_conta():
    # Os dias vêm do mais novo ao mais velho, e as linhas do dia, na ordem: a última do arquivo é do meio.
    e = ler_csv("""Data;Histórico;Valor;Saldo
03/10/2026;DEBITOS;100,00;50,00 C
03/10/2026;LIMITE LIBERADO CONTA;100,00;150,00 C
02/10/2026;PROXIMO MES CREDITO;50,00;150,00 C
01/10/2026;CREDITOS;50,00;200,00 C
01/10/2026;SALDO + LIMITE;100,00;100,00 C
""")
    assert ("2026-10-02", -5000, None) not in _ls(e) and [x["conferir"] for x in e["lancamentos"] if x["data"] == "2026-10-02"] != [None]
    # O rodapé de sempre não tira a prova de ninguém.
    e = ler_csv("Data;Histórico;Valor;Saldo\n01/10/2026;SALDO ANTERIOR;;100,00 C\n02/10/2026;TARIFA;10,00;90,00 C\n02/10/2026;PIX;40,00;130,00 C\n03/10/2026;PIX;20,00;150,00 C\n03/10/2026;PIX;50,00;100,00 C\n03/10/2026;TOTAL DE DEBITOS;60,00;\n")
    assert [x["conferir"] for x in e["lancamentos"]] == [None] * 4 and e["saldo_final_centavos"] == 10000


def test_relatorio_da_maquininha_nao_diz_o_lado():
    e = ler_csv("Data;Descrição;Bandeira;Tipo;Valor\n02/10/2026;VENDA;VISA;Débito;100,00\n")
    assert _ls(e) == [("2026-10-02", 10000, "sem_sinal")]


def test_a_linha_que_parece_rodape_entra_ou_deixa_lacuna():
    # Com o saldo ao lado, é lançamento, mesmo sem data; sem o saldo, fica de fora, e o que está em volta não prova.
    dia = "01/10/2026 SALDO ANTERIOR 50,00 D\nTRANSF ANA 50,00 D 100,00 D\n"
    e = ler_texto(dia + "IOF S/ CREDITO 20,00 D 120,00 D\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-5000, "data_incerta"), (-2000, "data_incerta")] and e["saldo_final_centavos"] == -12000
    # Depois do último saldo e do último lançamento, é rodapé: o saldo final fica, e a linha é contada.
    e = ler_texto(dia + "IOF S/ CREDITO 20,00 D\n")
    assert e["saldo_final_centavos"] == -10000 and e["descartadas"][-1] == {"motivo": "data", "linhas": 1, "primeiras": [3]}
    assert ler_texto(dia + "LIMITE DO CHEQUE ESPECIAL 5.000,00\nTOTAL DE DEBITOS 50,00\n")["saldo_final_centavos"] == -10000
    e = ler_texto("01/10/2026 SALDO ANTERIOR 50,00 C\n02/10/2026 IOF ADICIONAL 1,00 D 49,00 C\nIOF S/ CREDITO 20,00\n03/10/2026 ESTORNO DE IOF 10,00 39,00 C\n")
    assert (e["lancamentos"][-1]["descricao"], e["lancamentos"][-1]["conferir"]) == ("ESTORNO DE IOF", "sem_sinal")


@pytest.mark.parametrize("descricao", ["RESUMO CONTAB LTDA", "TOTAL SEGUROS SA", "LIMITE EXCEDIDO TARIFA", "CREDITOS PIX LOJA"])
def test_o_nome_de_total_com_saldo_ao_lado_e_lancamento(descricao):
    for e in (ler_texto(f"01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 {descricao} 20,00 D 80,00 C\n"), ler_csv(f"Data;Histórico;Valor;Saldo\n01/10/2026;SALDO ANTERIOR;;100,00 C\n02/10/2026;{descricao};-20,00;80,00 C\n")):
        assert [(x["descricao"], x["valor_centavos"]) for x in e["lancamentos"]] == [(descricao, -2000)] and e["saldo_final_centavos"] == 8000


# --- a sétima leitura


@pytest.mark.parametrize("descricao", [d for d in RESUMOS if "24H" not in d] + ["SALDO", "SALDO EM CONTA"])
def test_nome_inteiro_de_total_com_saldo_ao_lado_e_lancamento(descricao):
    """Descartada, a linha fazia a vizinha sair com o sinal trocado."""
    for e in (ler_texto(f"01/10/2026 SALDO ANTERIOR 1.000,00 C\n02/10/2026 {descricao} 200,00 800,00 C\n03/10/2026 Z 100,00 900,00 C\n"),
              ler_csv(f"Data;Histórico;Valor;Saldo\n01/10/2026;SALDO ANTERIOR;;1.000,00 C\n02/10/2026;{descricao};200,00;800,00 C\n03/10/2026;Z;100,00;900,00 C\n")):
        assert [(x["descricao"], x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(descricao, -20000, None), ("Z", 10000, None)] and e["saldo_final_centavos"] == 90000
    # Sem o saldo ao lado, no meio: fica de fora, contada, e a vizinha não prova.
    e = ler_texto(f"01/10/2026 SALDO ANTERIOR 1.000,00 C\n02/10/2026 {descricao} 200,00\n03/10/2026 Z 100,00 900,00 C\n")
    if descricao not in SALDOS:
        assert [x for x in _ls(e) if x[2] is None] == [] and sum(x["linhas"] for x in e["descartadas"] if x["motivo"] != "saldo") + len(e["lancamentos"]) == 2


@pytest.mark.parametrize("descricoes", [("FOLHA", "SISPAG", "TARIFA EXTORNADA", "ALUGUEL"), ("TARIFA ABONADA", "PIX ENVIADO NAO EFETIVADO", "TED ENVIADA RETORNADA", "PIX ENVIADO POR CLIENTE"), ("PIX RECEBIDO CONTESTADO", "PIX RECEBIDO INDEVIDO", "TED RECEBIDA RETORNO", "TARIFA")])
def test_conta_negativa_sem_sinal_nao_sai_invertida_por_expressao(descricoes):
    saldo, linhas = 9_000_000, ["01/10/2026 SALDO ANTERIOR 90.000,00"]
    for i, d in enumerate(descricoes):
        saldo += (1 if i % 2 else -1) * 10_000 * (i + 1)
        linhas.append(f"0{i + 2}/10/2026 {d} {br(10_000 * (i + 1))} {br(saldo)}")
    e = ler_texto("\n".join(linhas))
    assert len(e["lancamentos"]) == 4 and all(x["conferir"] for x in e["lancamentos"]) and e["saldo_final_centavos"] is None


def test_expressao_fechada_contra_o_lado_provado_marca():
    assert _ls(ler_texto("01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 PIX ENVIADO 200,00 300,00 C\n")) == [("2026-10-02", 20000, "sinal_contraditorio")]
    e = ler_ofx("<OFX><STMTTRN><DTPOSTED>20261002<TRNAMT>+5.00<MEMO>PIX ENVIADO</STMTTRN><STMTTRN><DTPOSTED>20261002<TRNAMT>+5.00<MEMO>PIX ENVIADO DEVOLVIDO</STMTTRN></OFX>")
    assert [x["conferir"] for x in e["lancamentos"]] == ["sinal_contraditorio", None]


def test_o_futuro_e_so_o_que_passa_do_periodo():
    # O detalhe do lançamento não abre a parte dos futuros: apagava o resto do extrato.
    dias = "".join(f"{d:02d}/10/2026 X 1,00 D\n" for d in range(3, 15))
    for detalhe in ("PAGAMENTO AGENDADO", "Pagamentos agendados"):
        e = ler_texto(f"Periodo: 01/10/2026 a 31/10/2026\n02/10/2026 BOLETO 9,00 D\n{detalhe}\n{dias}05/11/2026 Y 7,00 D\n")
        assert len(e["lancamentos"]) == (14 if detalhe.isupper() else 13)
        # Debaixo do título e com data do período: lida, e uma pessoa confere se já aconteceu.
        assert all(x["conferir"] == (None if detalhe.isupper() else "leitura_incerta") for x in e["lancamentos"][1:13])
    assert len(ler_texto(f"02/10/2026 BOLETO 9,00 D\nPAGAMENTO AGENDADO\n{dias}")["lancamentos"]) == 13


def test_toda_linha_que_nao_entra_e_contada():
    for d in ("DISPONIBILIZACAO DE EMPRESTIMO", "SALDO DE SALARIO JOAO", "LIMITE ENGENHARIA LTDA"):
        assert [x["valor_centavos"] for x in ler_texto(f"02/10/2026 {d} 50.000,00 C\n")["lancamentos"]] == [5_000_000], d
    base = "01/10/2026 SALDO ANTERIOR 100,00 C\n"
    for linha in ("02/10/2026 PIX ENVIADO 500 D", "02/10/2026 COMPRA CARTAO", "02/10/2026 X 1.2.3", "02/10/2026 " + "a" * 500 + " 5,00"):
        e = ler_texto(base + linha + "\n03/10/2026 Y 10,00 90,00 C\n")
        assert {x["motivo"]: x["primeiras"] for x in e["descartadas"]}.get("formato") == [2] and _ls(e)[-1][2] == "sem_sinal", linha
    # O período e a hora da emissão não são lançamento.
    assert ler_texto("01/10/2026 a 31/10/2026 Banco\n05/11/2026 14:30 emitido\n05/11/2026 as 14h30 Pagina 1\n02/10/2026 X 1,00 D\n")["descartadas"] == []


def partir(c: int, r) -> str:
    """O número com um espaço em qualquer posição, como o PDF e o OCR o deixam: `1. 000,00`, `1.000, 00`, `1.000,0 0`, `1 000,00`."""
    n = br(c)
    i = r.randrange(1, len(n))
    # Às vezes o ponto ou a vírgula se perde junto.
    return n[:i] + " " + n[i + (n[i] in ".," and r.random() < 0.3) :]


PARECIDAS = {"0": "Oo", "1": "Il|", "2": "Z", "5": "S", "6": "G", "8": "B"}


def estragar(c: int, r) -> str:
    """O número de todo jeito que ele chega: partido, sem a vírgula, com espaço no lugar dela, sem o ponto, com letra no lugar de algarismo."""
    n, jeito = br(c), r.choice(["partir", "partir", "colado", "espaco", "sem_ponto", "letra", "letra_e_colado"])
    if jeito == "partir":
        return partir(c, r)
    if jeito.startswith("letra"):
        onde = [i for i, a in enumerate(n) if a in PARECIDAS]
        if onde:
            i = r.choice(onde)
            n = n[:i] + r.choice(PARECIDAS[n[i]]) + n[i + 1 :]
    if jeito in ("colado", "letra_e_colado"):
        return n.replace(",", "") if r.random() < 0.5 else n.replace(",", "").replace(".", "")
    return n.replace(",", " ") if jeito == "espaco" else n.replace(".", "") if jeito == "sem_ponto" else n


@pytest.mark.parametrize("conta", CONTAS)
@pytest.mark.parametrize("ordem", ["antigo", "novo", "dias"])
def test_o_numero_partido_nao_estraga_a_linha_vizinha(conta, ordem):
    """O valor ou o saldo estragado, de todo jeito, com e sem milhar: a linha sai marcada ou contada. As outras saem certas ou marcadas."""
    partidas = provadas = 0
    for semente, valor, saldo, onde, redondo in product(range(12), ["nada", "menos", "dc"], ["nada", "menos", "dc"], ["linha", "dia", "propria"], [True, False]):
        r = random.Random(f"partido-{semente}")
        inicial, ls = razao(conta, semente, 14, "claro", redondo=redondo)
        # Os valores do razão são pequenos: parte dos estragados ganha o seu milhar, e o saldo de baixo acompanha.
        a_mais, novas, quais = 0, [], set(r.sample(range(len(ls)), 3))
        for i, (dia, d, v, s) in enumerate(ls):
            v2 = v + (1 if v > 0 else -1) * r.choice([0, 0, 100_000, 200_000, 1_000_000]) if i in quais else v
            a_mais += v2 - v
            novas.append((dia, f"{d} L{chr(65 + i)}", v2, s + a_mais))
        if conta != "cruza" and any((s > 0) != (inicial > 0) for *_, s in novas):
            continue
        texto = pdf(inicial, novas, valor, saldo, onde, ordem, "toda")
        for i in quais:
            _, d, v, _ = novas[i]
            assert texto.count(f"{d} {escrito(v, valor)}") == 1
            inteira = next(x for x in texto.splitlines() if f" {d} " in x)
            alvo, s = f"{d} {escrito(v, valor)}", novas[i][3]
            # Uma em três parte o saldo da linha, e não o valor.
            if inteira.endswith(f"{alvo} {escrito(s, saldo)}") and r.random() < 0.33:
                nova = inteira[: -len(escrito(s, saldo))] + escrito(s, saldo).replace(br(s), estragar(s, r))
            else:
                nova = inteira.replace(alvo, f"{d} {escrito(v, valor).replace(br(v), estragar(v, r))}")
            texto = texto.replace(inteira, nova)
        for imagem in (False, True):
            e = ler_texto(texto, imagem)
            certo = {d: v for _, d, v, _ in novas}
            for x in e["lancamentos"]:
                nome = next(d for d in certo if x["descricao"].startswith(d))
                assert x["conferir"] or x["valor_centavos"] == certo[nome], f"{conta} {ordem} {semente} {valor} {saldo} {onde}: {x}\n{texto}"
                partidas += x["valor_centavos"] != certo[nome]
                provadas += not x["conferir"]
            assert e["saldo_final_centavos"] in (None, novas[-1][3])
    assert partidas > 1_000 and provadas > 1_000


def test_a_linha_de_valor_duvidoso_nao_prova_a_vizinha():
    for a in ("1. 000,00", "1 000,00", "1 .000,00"):
        for imagem in (False, True):
            e = ler_texto(f"01/10/2026 SALDO ANTERIOR 10.000,00 C\n02/10/2026 PAGTO FORNECEDOR {a} 9.000,00 C\n03/10/2026 VENDA BALCAO 500,00 9.500,00 C\n", imagem)
            assert all(x["conferir"] for x in e["lancamentos"]), a


def test_linha_com_algarismo_depois_do_primeiro_lancamento_e_sempre_contada():
    base = "Agencia 1234 Conta 12345-6\n01/10/2026 SALDO ANTERIOR 10.000,00 C\n02/10/2026 PAGTO X 500,00 9.500,00 C\n"
    casos = {"PIX LOJA 2OO,00": "formato", "PIX LOJA 200,0": "formato", "PIX LOJA 200": "formato", "05/10/2026 200,0": "formato", "200.5": "formato", "DOC 123456 JOAO": "texto", "NF 1234": "texto", "DOC 1234": "texto", "NFe 12": "texto", "REF 1234": "formato", "DOC 200 D": "formato", "NF 200,0": "formato",
             "CPF ***.123.456-**": "pagina", "Pagina 2 de 3": "pagina", "Agencia 1234 Conta 12345-6": "pagina", "Periodo 01/10/2026 a 31/10/2026": "pagina", "CNPJ 12.345.678/0001-95 taxa 1,99%": "pagina"}
    for linha, motivo in casos.items():
        e = ler_texto(base + linha + "\n03/10/2026 VENDA BALCAO 500,00 10.000,00 C\n")
        assert {x["motivo"]: x["primeiras"] for x in e["descartadas"]} == {"saldo": [2], motivo: [4]}, linha
        # O que pode ter um valor deixa lacuna: a venda não se prova por ele. O que não tem não atrapalha.
        assert bool(_ls(e)[-1][2]) == (motivo == "formato"), linha


def test_linha_datada_antes_do_primeiro_lancamento_nao_some():
    """`PAGTO` era tomado por página, e a vizinha saía com o sinal trocado."""
    antes, depois = "01/10/2026 SALDO ANTERIOR 10.000,00 C\n", "\n03/10/2026 VENDA BALCAO 500,00 9.500,00 C\n"
    for d in ("PAGTO FORNECEDOR", "PAGAMENTO FORNECEDOR", "02/10/2026 BOLETO", "PAG FORNECEDOR"):
        for n in ("1.000,00-D", "1000,00-D", "1.000,00 -D"):
            e = ler_texto(f"{antes}02/10/2026 {d} {n}{depois}")
            assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-100_000, None), (50_000, None)], (d, n)
        for n in ("1000", "1.0OO,00", "1OOO,OO"):
            e = ler_texto(f"{antes}02/10/2026 {d} {n}{depois}")
            assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(50_000, "sem_sinal")], (d, n)
            assert {x["motivo"]: x["primeiras"] for x in e["descartadas"]} == {"saldo": [1], "formato": [2]}, (d, n)


def test_centavo_partido_nao_grava_o_saldo_como_valor():
    for n in ("1.332, 25 C", "1.332,2 5 C", "1.332 ,25 C", "1.33 2,25 C", "1.332, 25", "1.332, 25-", "332, 25 C"):
        e = ler_texto(f"01/10/2026 SALDO ANTERIOR 10.100,00 C\n02/10/2026 PIX RECEBIDO JOAO {n} 11.432,25 C\n")
        assert [x["conferir"] for x in e["lancamentos"]] == ["mais_de_um_valor"], n


def test_numero_do_papel_na_continuacao_nao_tira_a_prova():
    linhas = "01/10/2026 SALDO ANTERIOR 1.000,00 C\n02/10/2026 PAGTO X 100,00 900,00 C\n{0}\n03/10/2026 VENDA 500,00 1.400,00 C\n{0}\n04/10/2026 ALUGUEL 200,00 1.200,00 C\n"
    for d in ("NF 1234", "AG 1234", "DOC 1234", "NF-e 123", "NF n. 1234 AG 12"):
        assert [x["conferir"] for x in ler_texto(linhas.format(d))["lancamentos"]] == [None] * 3, d


def test_a_primeira_data_ilegivel_nao_da_o_saldo_da_vespera():
    # Do mais novo ao mais velho: a linha que não se leu é a última do tempo, e não um cabeçalho.
    for d in ("04/10/2O26", "O4/10/2026", "04/1O/2026", "04102026"):
        for linha in ("TARIFA 50,00 D 900,00 C", "TARIFA 50,00 D"):
            e = ler_texto(f"Periodo 01/10/2026 a 31/10/2026\n{d} {linha}\n03/10/2026 PIX RECEBIDO 150,00 C 950,00 C\n02/10/2026 TARIFA 200,00 D 800,00 C\n01/10/2026 SALDO ANTERIOR 1.000,00 C\n", imagem=True)
            assert e["saldo_final_centavos"] is None, (d, linha)


def test_o_milhar_partido_por_espaco_vai_para_conferencia():
    for linha in ("PAGTO FORNECEDOR 1. 234,56 D", "PAGTO FORNECEDOR 1 234,56 D", "PAGTO 12.345 678,90 D"):
        assert _ls(ler_texto(f"02/10/2026 {linha}\n"))[0][2] == ("leitura_incerta" if linha == "PAGTO FORNECEDOR 1 234,56 D" else "mais_de_um_valor"), linha
    # Com a conta fechando, o valor é aquele. A data da compra não é milhar.
    assert _ls(ler_texto("01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 PARCELA 3 10,00 D 90,00 C\n")) == [("2026-10-02", -1000, None)]
    assert _ls(ler_texto("02/10/2026 COMPRA CARTAO 05/10 10,00 D\n")) == [("2026-10-02", -1000, None)]


def test_o_rodape_nao_tira_o_saldo_final():
    base = "01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 X 10,00 D 90,00 C\n"
    for rodape in ("IOF acumulado no mês 3,20", "CET 12,50", "Saldo bloqueado 0,00", "Limite do cheque especial 5.000,00", "31/10/2026 SALDO DISPONIVEL 5.090,00", "TOTAL 10,00 0,00", "TOTAL 500,00 700,00", "Juros acumulados 1,00\nTarifas pagas no mês 2,00"):
        e = ler_texto(base + rodape + "\n")
        assert e["saldo_final_centavos"] == 9000 and len(e["lancamentos"]) == 1, rodape
    # A linha que não se entendeu não é rodapé.
    assert ler_texto(base + "03/10/2026 Y 3x10,00\n")["saldo_final_centavos"] is None


def test_o_que_veio_de_imagem_so_sai_provado_pela_conta():
    linhas = "02/10/2026 X 10,00 D\n03/10/2026 Y 5,00 C\n"
    assert [x[2] for x in _ls(ler_texto(linhas, imagem=True))] == ["leitura_incerta"] * 2
    e = ler_texto("01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 X 10,00 D 90,00 C\n03/10/2026 Y 5,00 C 95,00 C\n", imagem=True)
    assert [x[2] for x in _ls(e)] == [None, None] and e["saldo_final_centavos"] == 9500
    assert ler_texto(linhas + "03/10/2026 SALDO 850,00 C\n", imagem=True)["saldo_final_centavos"] is None


def test_csv_a_coluna_tipo_nao_diz_o_lado_da_venda():
    assert _ls(ler_csv("Data;Descrição;Tipo;Valor\n02/10/2026;VENDA;Débito;100,00\n"))[0][2] == "sem_sinal"
    assert _ls(ler_csv("Data;Descrição;D/C;Valor\n02/10/2026;ALUGUEL;Débito;100,00\n")) == [("2026-10-02", -10000, None)]


def _do_dia(semente: int):
    """Um extrato pequeno, com a data só na primeira linha do dia (ou em todas) e até três linhas estragadas, no valor ou no saldo."""
    r = random.Random(f"do-dia-{semente}")
    inicial, ls = razao(r.choice(list(CONTAS)), semente, r.choice([3, 6, 14]), "claro", redondo=r.random() < 0.5)
    ls = [(dia, f"{d} L{chr(65 + i)}", v, s) for i, (dia, d, v, s) in enumerate(ls)]
    valor, saldo, onde = r.choice(["nada", "menos", "dc"]), r.choice(["nada", "menos", "dc"]), r.choice(["linha", "dia", "propria", "nada"])
    linhas = pdf(inicial, ls, valor, saldo, onde, r.choice(["antigo", "novo", "dias"]), r.choice(["primeira", "primeira", "toda"]), r.random() < 0.7).splitlines()
    for _, d, v, s in r.sample(ls, min(3, len(ls))):
        k = next(j for j, x in enumerate(linhas) if f"{d} " in x)
        antes, resto = linhas[k].split(d + " ", 1)
        if resto == escrito(v, valor) or r.random() < 0.7:
            resto = resto.replace(br(v), estragar(v, r), 1)
        else:
            i = resto.rfind(br(s))
            resto = resto[:i] + estragar(s, r) + resto[i + len(br(s)) :]
        linhas[k] = f"{antes}{d} {resto}"
    return "\n".join(linhas) + "\n", ls


def test_com_a_data_so_na_primeira_linha_do_dia_nada_some():
    lidas = 0
    for semente in range(3_000):
        texto, ls = _do_dia(semente)
        certo = {d: (v, dia) for dia, d, v, _ in ls}
        for imagem in (False, True):
            e = ler_texto(texto, imagem)
            for x in e["lancamentos"]:
                v, dia = next(c for d, c in certo.items() if x["descricao"].startswith(d))
                assert x["conferir"] or (x["valor_centavos"], x["data"]) == (v, f"2026-10-{dia:02d}"), f"{semente}: {x}\n{texto}"
                lidas += not x["conferir"]
            fora = sum(x["linhas"] for x in e["descartadas"] if x["motivo"] != "saldo")
            assert len(e["lancamentos"]) + fora >= len(ls), f"{semente}: sumiu linha\n{texto}"
            assert e["saldo_final_centavos"] in (None, ls[-1][3]), f"{semente}: {e['saldo_final_centavos']}\n{texto}"
    assert lidas > 1_000


@pytest.mark.parametrize("linha", ["TED RECEBIDA CLIENTE 407 76 C", "TED RECEBIDA CLIENTE 40776 C", "TED RECEBIDA CLIENTE 40776", "TED RECEBIDA CLIENTE 4O7,76 C", "TED RECEBIDA CLIENTE -40776"])
@pytest.mark.parametrize("depois", ["", "\n04/10/2026 X 2OO,OO C 1.000,00 C"])
def test_o_saldo_nao_vira_o_valor_que_perdeu_a_virgula(linha, depois):
    for imagem in (False, True):
        e = ler_texto(f"01/10/2026 SALDO ANTERIOR 10.000,00 C\n02/10/2026 PIX RECEBIDO ANA 500,00 C 10.500,00 C\n03/10/2026 {linha} 10.907,76 C{depois}", imagem)
        assert e["lancamentos"][0]["conferir"] is None and all(x["conferir"] for x in e["lancamentos"][1:]) and len(e["lancamentos"]) >= 2 and e["saldo_final_centavos"] is None


def test_pag_e_valor_partido_antes_do_primeiro_lancamento_sao_contados():
    fim = "03/10/2026 VENDA BALCAO 500,00 C\n"
    for linha in ("02/10/2026 PAG 200", "PAG 200 D", "TARIFA 10, 00 D", "TARIFA 1O OO D", "TARIFA 10 ,00"):
        assert sum(x["linhas"] for x in ler_texto(f"BANCO X\nExtrato\n{linha}\n{fim}")["descartadas"]) == 1, linha
    for linha in ("05/11/2026 Pagina 1", "05/11/2026 Pag. 1", "05/11/2026 Pag 1/3", "Pag 1 de 3", "Agencia 1234 Conta 12345-6", "Rua das Flores, 120", "Emitido em 05/11/2026 as 14:30"):
        assert ler_texto(f"BANCO X\nExtrato\n{linha}\n{fim}")["descartadas"] == [], linha
    # A última linha partida e sem data: o saldo final não é o da linha de cima.
    e = ler_texto("01/10/2026 SALDO ANTERIOR 100,00 C\n03/10/2026 X 10,00 C 110,00 C\nTARIFA 10, 00 D 100, 00 C\n")
    assert e["saldo_final_centavos"] is None and e["descartadas"][-1]["motivo"] == "formato"


@pytest.mark.parametrize("onde", ["linha", "dia", "propria", "nada"])
def test_o_numero_do_documento_no_fim_da_descricao_nao_e_valor(onde):
    """O extrato comum, com o documento antes do valor e o D/C escrito: a dúvida do valor sem vírgula não chega nele."""
    for semente in range(40):
        r = random.Random(f"documento-{semente}")
        inicial, ls = razao("positiva", semente, 30)
        ls = [(dia, d + (f" {r.randint(1000, 999999)}" if r.random() < 0.6 else ""), v, s) for dia, d, v, s in ls]
        e = ler_texto(pdf(inicial, ls, "dc", "dc", onde, "antigo", "toda"))
        # Sem saldo nenhum, `16030 4,16` também pode ser 160.304,16 partido e sem os pontos, e nada diz qual: só essa forma sai marcada.
        partido = sum(1 for _, d, v, _ in ls if onde == "nada" and re.search(r" \d{4,5}$", d) and abs(v) < 1000)
        assert conferir(e, ls) == partido


# ---- a regressão da leitura de 24/12/2026: o documento no fim da descrição, e o saldo só no fim do dia

# O que vem no fim da descrição, no banco: nada, o documento em parte das linhas ou em todas, um código, a conta, a data, a loja.
NOMES = ["MARIA DAS DORES", "JOSE SILVEIRA", "ANA BEATRIZ LIMA", "CARLOS DUARTE", "PADARIA SOL NASCENTE", "MERCADO GOIAS", "OTICA ZILDA", "AUTO POSTO BRASIL", "LUIZ QUEIROZ", "IRMAOS UCHOA"]
FINAIS = {
    "sem número": lambda r: "", "documento em 60%": lambda r: f" {r.randint(1000, 999999)}" if r.random() < 0.6 else "", "documento em 100%": lambda r: f" {r.randint(1000, 999999)}",
    "código": lambda r: f" {r.choice(['QR', 'NSU', 'A'])}{r.randint(1000, 99999)}{r.choice('XBK')}", "conta": lambda r: f" CC {r.randint(1000, 99999)}-{r.randint(0, 9)}", "data": lambda r: f" {r.randint(1, 28):02d}/{r.randint(1, 12):02d}", "loja": lambda r: f" LOJA {r.randint(1, 250)}",
    # O nome que o banco corta em 22 caracteres (`corta`), o que acaba em letra solta em toda linha, e o código curto com hífen ou barra.
    "cortado": lambda r: f" {r.choice(NOMES)}", "letra": lambda r: f" MARIA {r.choice('ABCDEFGIJLMNOPQRSTUVZ')}",
    "hífen": lambda r: f" {r.choice(['FIL', 'NF', 'PDV'])}-{r.choice([str(r.randint(1, 9)), f'{r.randint(1, 99):02d}', str(r.randint(100, 999))])}", "barra": lambda r: f" {r.choice(['UN', 'LJ'])}/{r.randint(1, 99):02d}",
}
# O piso de lançamentos certos sem marca, em por cento: (os outros, com o número curto da loja, com a letra solta em toda linha).
# A medida está em `docs/backend/entregas/BE-E2.md`. Sem saldo nenhum, `LOJA 12 500,00` pode ser 12.500,00: sai marcado.
# Com o saldo anterior e saldo no corpo, é tudo: linha que a conta prova nunca é marcada.
# Sem saldo anterior, as linhas de antes do primeiro saldo não têm conta que as cale: ali vale a cara da linha.
PISOS = {
    **{(onde, valor, True): (100, 100, 100) for onde in ("linha", "dia", "propria") for valor in ("dc", "menos")},
    ("linha", "dc", False): (99, 95, 97), ("dia", "dc", False): (93, 86, 90), ("propria", "dc", False): (99, 86, 93),
    ("linha", "menos", False): (97, 94, 96), ("dia", "menos", False): (92, 86, 90), ("propria", "menos", False): (93, 86, 90),
    ("nada", "dc", True): (92, 0, 60), ("nada", "menos", True): (45, 0, 30),
}


def certas_sem_marca(onde: str, valor: str, abre: bool, final: str, meses: int = 20) -> float:
    certas = total = 0
    for semente in range(meses):
        r = random.Random(semente)
        inicial, ls = razao(r.choice(["positiva", "positiva", "cruza"]), semente, 30)
        ls = [(d, (x + FINAIS[final](r))[: 22 if final == "cortado" else 99].rstrip(), v, s) for d, x, v, s in ls]
        e = ler_texto(pdf(inicial, ls, valor, "dc", onde, r.choice(["antigo", "novo"]), "toda", abre))
        certas, total = certas + len(ls) - conferir(e, ls), total + len(ls)
    return 100 * certas / total


@pytest.mark.parametrize("final", FINAIS)
@pytest.mark.parametrize("onde,valor,abre", PISOS)
def test_certas_sem_marca_por_formato(onde, valor, abre, final):
    assert certas_sem_marca(onde, valor, abre, final) >= PISOS[onde, valor, abre][{"loja": 1, "letra": 2}.get(final, 0)]


# O que a cara da linha acusa, e a conta desmente: letra ou símbolo solto, número curto, código, valor que começa em zero.
SUSPEITOS = ["MARIA D", "JOSE I", "LOJA 12", "LOJA 1", "FIL-03", "NF-123", "PDV-7", "UN/03", "LJ/7", "2/", "1 ^", "`", "=", "-W", "1o", "S/A O", "12.", "A 1"]


@pytest.mark.parametrize("ordem", ["antigo", "novo"])
@pytest.mark.parametrize("valor", ["dc", "menos"])
@pytest.mark.parametrize("onde", ["linha", "dia", "propria"])
def test_linha_que_a_conta_prova_nunca_e_marcada(onde, valor, ordem):
    """A invariante: com saldo antes e depois, a soma fecha com os valores como foram lidos, e nenhuma cara de linha a contradiz."""
    for conta, semente, em_todas in product(CONTAS, range(8), [True, False]):
        r = random.Random(f"{conta}-{semente}")
        inicial, ls = razao(conta, semente, 40)
        ls = [(d, f"{x} {r.choice(SUSPEITOS)}" if em_todas or r.random() < 0.3 else x, v, s) for d, x, v, s in ls]
        e = ler_texto(pdf(inicial, ls, valor, "dc", onde, ordem, "toda"))
        marcadas = [(x["descricao"], x["valor_centavos"], x["conferir"]) for x in e["lancamentos"] if x["conferir"]]
        assert conferir(e, ls) == 0, (conta, semente, em_todas, marcadas[:5])


# O dano de um caractere só, no valor, em texto nativo: letra ou símbolo no lugar, antes ou depois, algarismo que some, espaço.
LIXO = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/^*'`~_:;|!#%&=\"-.,"


def _um_caractere(n: str, r: random.Random) -> str:
    i, c = r.randrange(len(n)), r.choice(LIXO)
    return n[:i] + r.choice([c, c, c + " ", c + " ", " " + c, "", " " + n[i], " "]) + n[i + 1 :]


def _com_um_caractere(onde: str, valor: str, abre: bool, semente: int):
    r = random.Random(f"{onde}{valor}{abre}{semente}")
    inicial, ls = razao(r.choice(["positiva", "positiva", "cruza", "negativa"]), semente, 20)
    ls = [(d, f"{x} K{i}K", v, s) for i, (d, x, v, s) in enumerate(ls)]
    texto = pdf(inicial, ls, valor, "dc", onde, r.choice(["antigo", "novo"]), "toda", abre)
    _, x, v, _ = r.choice(ls)
    certo = f"{x} {escrito(v, valor)}"
    return ls, texto.replace(certo, certo.replace(br(v), _um_caractere(br(v), r)), 1)


def _erradas(ls: list, e: dict) -> list:
    livres = Counter((x["data"], x["valor_centavos"]) for x in e["lancamentos"] if not x["conferir"])
    return list((livres - Counter((f"2026-10-{d:02d}", v) for d, _, v, _ in ls)).elements())


@pytest.mark.parametrize("onde,valor,abre", PISOS)
def test_um_caractere_estragado_em_texto_nativo(onde, valor, abre):
    """Onde há saldo antes e depois, valor errado nunca sai sem marca. Onde não há, o extrato diz que não há."""
    erradas = 0
    for semente in range(300):
        ls, texto = _com_um_caractere(onde, valor, abre, semente)
        e = ler_texto(texto)
        fora = _erradas(ls, e)
        if abre and onde != "nada":
            assert not fora, (semente, fora, texto)
        else:
            assert len(fora) <= e["sem_conta"] and (not e["sem_conta"] or any("conferidos pela conta" in a for a in avisos_do_extrato(e))), (semente, fora, texto)
        erradas += len(fora)
        assert e["saldo_final_centavos"] in (None, ls[-1][3]) and len(e["lancamentos"]) + sum(x["linhas"] for x in e["descartadas"]) >= len(ls), semente
    # Um erro em cada extrato de 20 linhas: sem saldo, o que passa é o algarismo que some sem deixar rastro (`467,20`, `67,20`).
    assert erradas <= 24, erradas


# ---- a linha só sai sem marca quando a conta fecha com o valor e o sinal como foram lidos

TROCADO = """Extrato de conta corrente
Periodo de 01/10/2026 a 31/10/2026
Data Historico Valor Saldo
01/10/2026 SALDO ANTERIOR 1.000,00
02/10/2026 TARIFA -10,00 990,00
03/10/2026 DEPOSITO EM DINHEIRO -250,00 1.240,00
04/10/2026 PAGAMENTO BOLETO -40,00 1.200,00
"""


@pytest.mark.parametrize("propria", [False, True])
def test_o_sinal_que_a_conta_desmente_sai_marcado_e_so_ele(propria):
    """`fecharia se` não prova nada. E a marca fica no intervalo que não fecha."""
    texto = re.sub(r"(?m)^(\d\d/10/2026)( [^S].*,\d\d) ([\d.]+,\d\d)$", r"\1\2\n\1 SALDO DO DIA \3", TROCADO) if propria else TROCADO
    e = ler_texto(texto)
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-1000, None), (-25000, "saldo_nao_fecha"), (-4000, None)]


def test_antes_do_primeiro_saldo_a_conta_nao_cala_ninguem():
    texto = """Extrato de conta corrente
Periodo de 01/10/2026 a 31/10/2026
Data Historico Valor Saldo
01/10/2026 PAGAMENTO BOLETO 50,00 C
02/10/2026 PIX RECEBIDO ANA 100,00 C 1.150,00 C
03/10/2026 TARIFA PACOTE 10,00 D 1.140,00 C
04/10/2026 PIX RECEBIDO BIA 20,00 C 1.160,00 C
"""
    assert [x["conferir"] for x in ler_texto(texto)["lancamentos"]] == ["sinal_contraditorio", None, None, None]


@pytest.mark.parametrize("dano", medir_extrato.DANOS)
@pytest.mark.parametrize("formato", medir_extrato.FORMATOS, ids=lambda f: "-".join(map(str, f)))
def test_o_estrago_nao_passa_calado(formato, dano):
    """A medida do documento, em ponto menor: sinal invertido, algarismo trocado, linha comida, linha dobrada e os outros."""
    if formato[0] == "nada" and dano not in ("nenhum", "sinal"):
        return
    soma = sum((medir_extrato.medir_um(formato, dano, semente)[0] for semente in range(60)), Counter())
    if dano != "dois":
        # Com dois estragos, o valor e o saldo podem errar juntos de um jeito que fecha: é o limite da conta.
        assert not soma["erradas_entre_saldos"] and not soma["saldo_final_errado"], soma
        assert not (formato[3] and soma["erradas_fora"]), soma
    assert soma["erradas_sem_aviso_nenhum"] == soma["compensadas"] and not soma["sumiu_calada"], soma
    if formato[3]:
        # A marca fica no intervalo do estrago. A linha que some junta dois intervalos num só.
        assert soma["certas_marcadas_longe"] <= soma["certas"] * (0.09 if dano in ("caractere", "comida", "dois") else 0.03), soma


QUASE_PASSOU = [
    ("na outra ordem que explica o arquivo tão bem quanto a escolhida, a linha não fecha", "LIQUIDACAO VANVA", """03/10/2026 ALUGUEL VATVA 295,05 D 112,87
03/10/2026 TRANSF VARVA 10,00 D
02/10/2026 LIQUIDACAO VANVA 50,00 D 417,92
01/10/2026 BOLETO VAMVA 10,00 D 367,92
01/10/2026 TRANSF VAEVA 50,00 D
01/10/2026 TRANSF VAAVA 150,00 C
"""),
    ("depois do último saldo, e na outra ordem ela não fecha", "ESTORNO TARIFA VARVA", """04/10/2026 TARIFA PACOTE VANVA 10,00 D
04/10/2026 ESTORNO TARIFA VARVA 10,00 D
04/10/2026 CLIENTE VATVA 10,00 C 50.617,52 C
03/10/2026 TED RECEBIDA VAMVA 267,84 C 50.607,52 C
02/10/2026 LIQUIDACAO VAEVA 10,00 C 50.339,68 C
01/10/2026 CLIENTE VAAVA 421,74 C 50.329,68 C
"""),
    ("no dia em que algo não fecha, a ordem contrária também não a prova", "LIQUIDACAO VAMVA", """05/10/2026 CONVENIO VATVA 214,77 D 50.203,11 C
04/10/2026 LIQUIDACAO VAMVA 10,00 D
04/10/2026 LIQUIDACAO VANVA 10,00 C
04/10/2026 DEPOSITO VARVA 29,19 C 50.417,88 C
03/10/2026 CLIENTE VAEVA 425,24 C 50.368,69 C
02/10/2026 CONVENIO VAAVA 50,00 D 49.943,45 C
"""),
    ("a última linha se partiu e levou o saldo do dia: as vizinhas ficaram sem prova", "CLIENTE VAMVA", """01/10/2026 SALDO ANTERIOR 166,43 C
02/10/2026 CREDITO COBRANCA VAAVA 10,00 C
02/10/2026 PAGTO FORNECEDOR VAEVA 375,97 D
02/10/2026 CLIENTE VAMVA 150,00 D
02/10/2026 LIQUIDACAO VANVA 50,00 C
02/10/2026 BOLETO VARVA 169,79 D
02/10/2026 ESTORNO TARIFA VATVA 15U,00 C 19,33 D
"""),
]


@pytest.mark.parametrize("porque,errada,linhas", QUASE_PASSOU, ids=[x[0] for x in QUASE_PASSOU])
def test_a_linha_errada_que_uma_ordem_das_linhas_calaria(porque, errada, linhas):
    """Saíram do sorteio de `medir_extrato.py`. Cada uma só é marcada por uma das regras de `_provar`."""
    e = ler_texto("Extrato de conta corrente\nPeriodo de 01/10/2026 a 31/10/2026\nData Historico Valor Saldo\n" + linhas)
    assert next(x for x in e["lancamentos"] if errada in x["descricao"])["conferir"], porque


def test_sem_saldo_o_caractere_sozinho_antes_de_um_valor_curto_marca():
    """Os cinco da releitura: 467,20, 17,62, 362,36, 279,76 e 115,82."""
    for linha in ("DARF A 67,20 D", "DARF i -7,62", "DEPOSITO t 62,36 C", "CLIENTE 2/ 9,76 C", "CLIENTE 1 ^ 15,82 C", "DARF ` 08,84 D", "TARIFA 08,84 D", "TED -W 74,46 D"):
        e = ler_texto(f"02/10/2026 {linha}\n03/10/2026 PIX RECEBIDO ANA 10,00 C\n03/10/2026 TARIFA PACOTE -5,00\n")
        assert [x["conferir"] for x in e["lancamentos"]] == ["leitura_incerta", None, None], linha
        # E com o saldo em volta quem decide é a conta: se fecha, é o valor; se não fecha, marca.
        v = e["lancamentos"][0]["valor_centavos"]
        for saldo, marca in ((100_000 + v, False), (100_000 + v + (10_000 if v > 0 else -10_000), True)):
            e = ler_texto(f"01/10/2026 SALDO ANTERIOR 1.000,00 C\n02/10/2026 {linha} {br(saldo)} C\n")
            assert [bool(x["conferir"]) for x in e["lancamentos"]] == [marca], (linha, saldo)
    # O nome cortado em letra, com valor de três algarismos ou mais, não: faltaria também o ponto do milhar.
    e = ler_texto("02/10/2026 PIX RECEBIDO MARIA D 500,00 C\n03/10/2026 BOLETO NF-123 20,00 D\n03/10/2026 X 10,00 D\n")
    assert [x["conferir"] for x in e["lancamentos"]] == [None] * 3


def test_a_ordem_que_nada_prova_nao_vence_a_que_prova():
    # 139,37 lido 19,37 no último dia: a ordem trocada "não erra" porque não fecha nada, e soltava a linha.
    e = ler_texto("""01/10/2026 PIX RECEBIDO 402,76
01/10/2026 SALDO DO DIA 50.000,00 C
02/10/2026 CLIENTE A 100,00
02/10/2026 DARF -10,00
02/10/2026 SALDO DO DIA 50.090,00 C
03/10/2026 CLIENTE B 50,00
03/10/2026 CLIENTE C 60,00
03/10/2026 DARF -10,00
03/10/2026 SALDO DO DIA 50.190,00 C
04/10/2026 TED ENVIADA -19,37
04/10/2026 SALDO DO DIA 50.050,63 C
""")
    assert e["lancamentos"][-1]["valor_centavos"] == -1937 and e["lancamentos"][-1]["conferir"]


def test_o_extrato_sem_saldo_avisa_e_nao_marca_linha_por_linha():
    corpo = "02/10/2026 PIX RECEBIDO ANA 500,00 C\n03/10/2026 TARIFA PACOTE 35,90 D\n"
    e = ler_texto(corpo)
    assert e["sem_conta"] == 2 and [x["conferir"] for x in e["lancamentos"]] == [None, None]
    assert avisos_do_extrato(e) == ["Este extrato não traz saldo: os valores não puderam ser conferidos pela conta"]
    # Só o saldo final: há saldo, e ele não basta.
    e = ler_texto(corpo + "03/10/2026 SALDO FINAL 1.464,10 C\n")
    assert e["sem_conta"] == 2 and avisos_do_extrato(e)[0] == "O saldo deste extrato não basta para conferir os valores pela conta: confira os lançamentos"
    # Os dois saldos: a conta prova tudo, e não há o que avisar.
    e = ler_texto("01/10/2026 SALDO ANTERIOR 1.000,00 C\n" + corpo + "03/10/2026 SALDO FINAL 1.464,10 C\n")
    assert e["sem_conta"] == 0 and avisos_do_extrato(e) == []
    # O que vem antes do primeiro saldo fica fora da conta, e o aviso diz quantos.
    e = ler_texto(corpo + "03/10/2026 SALDO DO DIA 1.464,10 C\n04/10/2026 BOLETO 64,10 D\n04/10/2026 SALDO DO DIA 1.400,00 C\n")
    assert e["sem_conta"] == 2 and avisos_do_extrato(e)[0].startswith("2 lançamentos ficam fora dos saldos do extrato")
    # No CSV e no OFX quem escreve o valor é o sistema do banco: não há leitura a conferir.
    assert ler_csv("Data;Histórico;Valor\n02/10/2026;a;-1,00\n03/10/2026;b;-2,00\n")["sem_conta"] == 0


@pytest.mark.parametrize("valor", ["BBB,SS", "BBB,SS D", "BBB,SSD", "B,Ze", "B,Ze C"])
@pytest.mark.parametrize("nome", ["SALDO DEVEDOR CARTAO", "TARIFA PACOTE"])
def test_a_linha_so_de_letras_na_forma_do_dinheiro_e_contada(nome, valor):
    """Sem data e sem um algarismo que seja, depois do último saldo: não some calada."""
    e = ler_texto(f"01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 PIX RECEBIDO 10,00 C 110,00 C\n{nome} {valor}\n")
    assert [(x["motivo"], x["linhas"]) for x in e["descartadas"] if x["motivo"] != "saldo"] == [("formato", 1)], e["descartadas"]
    assert "1 linhas do extrato com dinheiro ficaram de fora" in avisos_do_extrato(e)


def test_a_conta_do_dia_prova_a_linha_com_o_documento():
    """A entrada da revisão: o saldo só no fim do dia, e o documento em toda linha."""
    dias = ["PIX RECEBIDO ANA 104233 500,00 C", "TARIFA PACOTE 104234 35,90 D", "TED RECEBIDA 104235 1.200,00 C 11.664,10 C", "PIX RECEBIDO BIA 104236 500,00 C", "TARIFA PACOTE 104237 35,90 D", "TED RECEBIDA 104238 1.200,00 C 13.328,20 C"]
    ler = lambda ds: ler_texto("Extrato de conta corrente\nPeriodo de 01/10/2026 a 31/10/2026\nData Historico Valor Saldo\n01/10/2026 SALDO ANTERIOR 10.000,00 C\n" + "\n".join(f"{2 + i // 3:02d}/10/2026 {x}" for i, x in enumerate(ds)) + "\n")
    e = ler(dias)
    assert [x["conferir"] for x in e["lancamentos"]] == [None] * 6 and e["saldo_final_centavos"] == 1_332_820 and e["saldo_confere"] is True
    # No dia em que a conta não fecha, e só nele, a dúvida fica.
    e = ler([*dias[:3], "PIX RECEBIDO BIA 104236 480,00 C", "TARIFA PACOTE 104237 35,95 D", "TED RECEBIDA 104238 1.200,00 C 13.308,20 C"])
    assert [bool(x["conferir"]) for x in e["lancamentos"]] == [False] * 3 + [True] * 3 and e["saldo_confere"] is False
    # Com os mesmos valores nos dois dias, a ordem contrária fecha com o mesmo tanto de erro, e nela a linha do saldo do primeiro dia não fecha.
    e = ler([*dias[:4], "TARIFA PACOTE 104237 35,95 D", dias[5]])
    assert [bool(x["conferir"]) for x in e["lancamentos"]] == [False] * 2 + [True] * 4 and e["saldo_confere"] is False


# ---- os danos do OCR e da fonte quebrada, combinados, em texto nativo e em imagem

DE_TOTAL = ["MOVIMENTO DO DIA CIELO", "JUROS S/ CAPITAL", "JUROS", "TOTAL SEGUROS SA", "SALDO DE SALARIO JOAO", "LIMITE ENGENHARIA LTDA", "ENTRADAS CAIXA", "TAXA ADM", "IOF S/ CREDITO", "RESUMO CONTAB LTDA", "DISPONIBILIZACAO", "ENCARGOS LIMITE", "CREDITOS PIX LOJA", "TAR MENSAL", "SALDO DEVEDOR CARTAO"]


def _danificar(escrito_: str, r: random.Random) -> str:
    """`1.050,00 C` com um a três danos: espaço no meio, letra no lugar de algarismo, outro separador, sem o ponto, D/C colado."""
    s, n, l = re.match(r"(-?)([\d.]+,\d\d)(.*)", escrito_).groups()
    espaco = lambda n: (lambda i: n[:i] + " " + n[i:])(r.randrange(1, len(n)))
    for j in r.sample(["espaço", "parecida", "parecida", "qualquer", "separador", "sem ponto", "colado", "dois espaços"], r.choice([1, 1, 2, 2, 3])):
        algarismos = [i for i, c in enumerate(n) if c.isdigit()]
        parecidos = [i for i in algarismos if n[i] in PARECIDAS]
        if j == "espaço":
            n = espaco(n)
        elif j == "dois espaços":
            n = espaco(espaco(n))
        elif j == "parecida" and parecidos:
            i = r.choice(parecidos)
            n = n[:i] + r.choice(PARECIDAS[n[i]]) + n[i + 1 :]
        elif j == "qualquer":
            i = r.choice(algarismos)
            n = n[:i] + r.choice("qgbDU" if i == 0 else "qgbDUeA") + n[i + 1 :]
        elif j == "separador":
            n = n.replace(",", r.choice(["-", " ", "", "'", ";", ". ", ":", "/"]))
        elif j == "sem ponto":
            n = n.replace(".", "")
        elif j == "colado":
            l = l.strip()
    return s + n + l


def _danificado(semente: int):
    """Um extrato sorteado (formato, descrições, documento) com até três linhas danificadas: `(texto, razão, linhas de saldo)`."""
    r = random.Random(f"danos-{semente}")
    inicial, ls = razao(r.choice(list(CONTAS)), semente, r.choice([3, 6, 14]), redondo=r.random() < 0.4)
    totais, documento = r.choice([0, 0.3, 0.8]), r.choice([0, 0, 0.5, 1])
    ls = [(d, (r.choice(DE_TOTAL) if r.random() < totais else x) + (f" {r.choice([r.randint(1000, 999999), r.randint(1, 250)])}" if r.random() < documento else ""), v, s) for d, x, v, s in ls]
    valor, saldo, onde, ordem = r.choice(["nada", "menos", "dc", "dc"]), r.choice(["nada", "menos", "dc", "dc"]), r.choice(["linha", "linha", "dia", "propria", "nada"]), r.choice(["antigo", "novo", "dias"])
    linhas, fila, onde_esta = pdf(inicial, ls, valor, saldo, onde, ordem, r.choice(["primeira", "toda"]), r.random() < 0.8).splitlines(), ordenar(ls, ordem), []
    for i, x in enumerate(linhas):
        if len(onde_esta) < len(fila) and re.sub(r"^\d\d/10/2026 ", "", x).startswith(f"{fila[len(onde_esta)][1]} {escrito(fila[len(onde_esta)][2], valor)}"):
            onde_esta.append(i)
    assert len(onde_esta) == len(fila)
    for j in r.sample(range(len(ls)), r.choice([0, 1, 1, 2, min(3, len(ls))])):
        _, x, v, _ = fila[j]
        inteiro = f"{x} {escrito(v, valor)}"
        cabeca, cauda = linhas[onde_esta[j]].split(inteiro, 1)
        sorte = r.random()
        if cauda and sorte < 0.25:
            cauda = " " + _danificar(cauda.strip(), r)
        else:
            inteiro = f"{x} {escrito(0, valor) if sorte > 0.95 else _danificar(escrito(v, valor), r)}"
        linhas[onde_esta[j]] = cabeca + inteiro + cauda
    return "\n".join(linhas) + "\n", ls, sum("SALDO DO DIA" in x or "SALDO ANTERIOR" in x for x in linhas)


@pytest.mark.parametrize("lote", range(8))
def test_danos_combinados(lote):
    """Valor errado sem marca, linha que some calada e saldo final errado: nenhum, em qualquer modo."""
    livres = 0
    for semente in range(lote * 600, (lote + 1) * 600):
        texto, ls, de_saldo = _danificado(semente)
        for imagem in (False, True):
            e = ler_texto(texto, imagem)
            certos = Counter((d, x, v) for d, x, v, _ in ls)
            for x in e["lancamentos"]:
                if x["conferir"]:
                    continue
                # O dano pode deixar um resto na descrição: vale a mais comprida que começa igual.
                c = next((c for c in sorted(certos, key=lambda c: -len(c[1])) if certos[c] and c[2] == x["valor_centavos"] and c[0] == int(x["data"][-2:]) and x["descricao"].startswith(c[1])), None)
                assert c, (semente, imagem, x, texto)
                certos[c] -= 1
                livres += 1
            por = {x["motivo"]: x["linhas"] for x in e["descartadas"]}
            ditas = sum(n for m, n in por.items() if m not in ("saldo", "pagina")) + (max(0, por.get("saldo", 0) - de_saldo) if e["saldo_confere"] is not True else 0)
            assert len(e["lancamentos"]) + ditas >= len(ls), (semente, imagem, e["descartadas"], texto)
            assert e["saldo_final_centavos"] in (None, ls[-1][3]), (semente, imagem, e["saldo_final_centavos"], texto)
    assert livres > 1_000


@pytest.mark.parametrize("sobra", ["1.050,0OC", "407,7q", "407-76", "1.050,0 O", "4b776", "3. A", "q.Z", "5 .6Z", "1 A"])
@pytest.mark.parametrize("imagem", [False, True])
def test_um_valor_so_e_um_resto_estragado_antes_dele(sobra, imagem):
    """O que está na coluna do valor pode ser o saldo, ou metade do valor. Sem a conta para provar, vai marcado."""
    e = ler_texto(f"Periodo de 01/10/2026 a 31/10/2026\n02/10/2026 PIX RECEBIDO 150,00 C\n03/10/2026 TED RECEBIDA CLIENTE {sobra} 48.000,00 C\n", imagem)
    assert e["lancamentos"][-1]["conferir"], e


def test_o_valor_zero_vai_marcado_e_a_linha_de_total_sem_data_e_dita():
    cabeca = "Extrato de conta corrente\nPeriodo de 01/10/2026 a 31/10/2026\n01/10/2026 SALDO ANTERIOR 2.000,00 C\n"
    e = ler_texto(cabeca + "02/10/2026 PIX RECEBIDO 0,00 C\n03/10/2026 TARIFA 10,00 D 1.990,00 C\n")
    assert e["lancamentos"][0]["conferir"]
    e = ler_texto(cabeca + "02/10/2026 PIX RECEBIDO 90,00 C 2.090,00 C\nMOVIMENTO DO DIA CIELO 399,55 C\n03/10/2026 TARIFA 10,00 D 2.479,55 C\n")
    ditas = avisos_do_extrato(e)
    assert len(e["lancamentos"]) == 3 or any("não entraram" in a or "de fora" in a for a in ditas), (e, ditas)
    # O saldo de antes da linha que não se leu não sai como o final.
    e = ler_texto(cabeca + "02/10/2026 PIX RECEBIDO 90,00 C 2.090,00 C\nJUROS S/ CAPITAL 2.399 55 2.489,55 C\n")
    assert e["saldo_final_centavos"] != 209_000, e


def test_o_saldo_que_nao_confere_e_dito():
    cabeca = "Extrato de conta corrente\nPeriodo de 01/10/2026 a 31/10/2026\n01/10/2026 SALDO ANTERIOR 2.000,00 C\n02/10/2026 PIX RECEBIDO 90,00 C\n"
    certo, errado = (ler_texto(cabeca + f"03/10/2026 TARIFA 10,00 D\n03/10/2026 SALDO DO DIA {s} C\n") for s in ("2.080,00", "2.180,00"))
    assert certo["saldo_confere"] is True and not avisos_do_extrato(certo)
    assert errado["saldo_confere"] is False and avisos_do_extrato(errado)[0].startswith("O saldo não confere")
    assert ler_texto("Periodo de 01/10/2026 a 31/10/2026\n02/10/2026 PIX RECEBIDO 90,00 C\n03/10/2026 TARIFA 10,00 D\n")["saldo_confere"] is None


def test_a_linha_so_se_cala_se_fecha_em_toda_ordem_que_empata():
    """Com um valor errado, as linhas do dia fecham de um jeito e do outro com o mesmo tanto de erro. A escolhida provava a linha errada."""
    e = ler_texto("""06/10/2026 DEPOSITO LOJA 10,00 C 330,32 C
05/10/2026 TRANSF CLIENTE 176,14 C 320,32 C
04/10/2026 DARF UM 10,00 D
04/10/2026 DARF DOIS 118,65 D 154,18 C
03/10/2026 ALUGUEL SALA 575,57 D 282,83 C
02/10/2026 ESTORNO TARIFA 589,55 C 858,40 C
01/10/2026 SALDO ANTERIOR 268,85 C
""")
    marcas = {x["descricao"]: x["conferir"] for x in e["lancamentos"]}
    # O certo era 166,14. As de outros dias, que fecham nas duas ordens, seguem sem marca.
    assert marcas["TRANSF CLIENTE"] and marcas["DARF DOIS"] and not marcas["DEPOSITO LOJA"] and not marcas["ALUGUEL SALA"] and not marcas["ESTORNO TARIFA"]


def test_onde_o_arquivo_escreve_o_menos_a_conta_nao_vira_a_linha_sem_sinal():
    """`10,00` entrando e o saldo caindo 10,00: ou o menos se perdeu, ou outro valor está errado. A conta não escolhe por um dos dois."""
    linhas = "01/10/2026 SALDO DO DIA 100,00\n02/10/2026 ABC 10,00 90,00\n03/10/2026 DEF {}\n04/10/2026 GHI 20,00 {}\n"
    com_menos, sem_menos = ([(x["valor_centavos"], x["conferir"]) for x in ler_texto(linhas.format(*v))["lancamentos"]] for v in (("-5,00 85,00", "105,00"), ("5,00 C 95,00", "115,00")))
    assert com_menos[0] == (1_000, "sem_sinal") and com_menos[2] == (2_000, None)
    # Se o arquivo não escreve menos em lugar nenhum, a mesma conta diz o lado.
    assert sem_menos == [(-1_000, None), (500, None), (2_000, None)]
