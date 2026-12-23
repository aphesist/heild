"""
Extrato gerado a partir de um razão conhecido. O mesmo mês sai em cada formato que o leitor aceita, e a
leitura é comparada com o razão: toda linha lida é igual à do razão ou está marcada; nenhuma linha some sem
aparecer nas descartadas; nada é inventado; e o saldo final, quando sai, é o do razão. O sorteio tem semente
fixa. O vocabulário `hostil` não usa o do leitor: são descrições ambíguas ou que dizem uma coisa e fazem outra.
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
# Do outro lado do que parecem, ou sem dizer nada. Nenhuma é expressão fechada do leitor.
HOSTIS_S = ["PAGTO CARTAO DE CREDITO", "PAGAMENTO FATURA CREDITO", "DEB AUT ENERGIA", "CREDITO ROTATIVO", "APLICACAO CDB", "RESGATE CHEQUE", "DEVOLUCAO PIX RECEBIDO", "EST DEPOSITO", "DEPOSITO JUDICIAL",
            "PAGTO DE SALARIO", "FOLHA", "ESTORNO DE CREDITO", "CREDITO EM CONTA SALARIO", "IOF S/ CREDITO", "DEVOLUCAO TED RECEBIDA", "IR S/ RENDIMENTO", "SEGURO CREDITO", "PIX RECEBIDO DEVOLVIDO", "SISPAG", "CESTA", "PAGTO FORNECEDOR", "BOLETO", "ALUGUEL CIELO", "TED DEVOLVIDA"]
HOSTIS_E = ["CIELO VENDAS DEBITO", "REDE COMPRAS DEBITO", "PAGTO DE CLIENTE", "PAGAMENTO CLIENTE", "ESTORNO DE DEBITO", "CREDITO EM CONTA SALARIO", "DEVOLUCAO TED ENVIADA", "BOLETO LIQUIDADO", "DEVOLUCAO PIX ENVIADO", "PIX ENVIADO DEVOLVIDO", "TARIFA ESTORNADA", "TARIFA CREDITADA",
            "VENDA CARTAO DEBITO", "RESTITUICAO DARF", "REEMB COMPRA", "CANC SAQUE", "COMPRA CANCELADA", "DEB INDEVIDO", "GETNET VISA DEBITO", "LIQ COBRANCA", "ANTECIPACAO", "TED DEVOLVIDA", "ESTORNO IOF"]
# Lançamentos com nome de total, saldo, limite ou rodapé: os que o leitor tem mais chance de jogar fora.
ARMADILHAS_S = ["LIMITE EXCEDIDO TARIFA", "DEBITOS AUTORIZADOS LUZ", "JUROS CHEQUE ESPECIAL", "ENCARGOS LIMITE", "TOTAL SEGUROS SA", "SAIDAS CAIXA", "TAXAS ADM", "RESUMO CONTAB LTDA", "AGENDAMENTO PIX", "MOVIMENTO LOJA"]
ARMADILHAS_E = ["LIMITE LIBERADO CONTA", "CREDITOS PIX LOJA", "JUROS S/ APLICACAO", "SDO TRANSFERIDO POUP", "TAXA DEVOLVIDA", "TOTALPASS ESTORNO", "ENTRADA VENDA", "CET DEVOLUCAO", "PROXIMO MES CREDITO", "DISPONIVEL RESGATE"]
VOCABULARIOS = {"armadilha": (ARMADILHAS_S, ARMADILHAS_E), "claro": (SAIDAS, ENTRADAS), "hostil": (HOSTIS_S, HOSTIS_E), "misto": (SAIDAS + HOSTIS_S, ENTRADAS + HOSTIS_E)}
CONTAS = {"positiva": 5_000_000, "negativa": -9_000_000, "cruza": 20_000}
SEMENTES = range(4)


def razao(conta: str, semente: int, n: int = 80, vocabulario: str = "claro"):
    """`(saldo de antes, [(dia, descrição, valor, saldo)])`. A descrição é única: é por ela que se confere."""
    r = random.Random(f"{conta}-{semente}")
    saldo = inicial = CONTAS[conta] + r.randint(-9_999, 9_999)
    dia, ls, (saidas, entradas) = 1, [], VOCABULARIOS[vocabulario]
    for i in range(n):
        dia = min(28, dia + (r.random() < 0.35))
        lado = r.choice([1, -1])
        if conta == "cruza" and abs(saldo) > 80_000:
            lado = -1 if saldo > 0 else 1
        # Valores que se repetem, para que a ordem trocada também possa fechar.
        valor = lado * (r.choice([1_000, 5_000, 15_000]) if r.random() < 0.3 else r.randint(100, 60_000))
        saldo += valor
        nome = "".join(r.choice("BCFGHJKLMNPQRSTVWXZ") for _ in range(4)) + chr(65 + i // 26) + chr(65 + i % 26)
        ls.append((dia, f"{r.choice(entradas if lado > 0 else saidas)} {nome}", valor, saldo))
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


def conferir(e: dict, ls: list, prefixo: str = "10", armadilha: bool = False) -> int:
    """As três regras. Devolve quantas linhas saíram marcadas."""
    certo = {d: (f"2026-{prefixo}-{dia:02d}", v) for dia, d, v, _ in ls}
    lidas = [x["descricao"] for x in e["lancamentos"]]
    assert not [d for d, n in Counter(lidas).items() if n > 1 or d not in certo], "lançamento inventado ou repetido"
    errados = [(x, certo[x["descricao"]]) for x in e["lancamentos"] if not x["conferir"] and (x["data"], x["valor_centavos"]) != certo[x["descricao"]]]
    assert not errados, f"{len(errados)} de {len(ls)} errados sem marca: {errados[:3]}"
    assert all(abs(x["valor_centavos"]) == abs(certo[x["descricao"]][1]) for x in e["lancamentos"])
    fora = len(ls) - len(lidas)
    contadas = {m: sum(x["linhas"] for x in e["descartadas"] if (x["motivo"] == "saldo") == m) for m in (True, False)}
    # Só o vocabulário da armadilha tem lançamento que pode sair contado como saldo.
    assert fora == contadas[False] or (armadilha and contadas[False] <= fora <= sum(contadas.values())), "linha do razão que sumiu sem ser contada"
    assert e["saldo_final_centavos"] in (None, ls[-1][3]), f"saldo final {e['saldo_final_centavos']}, e o do razão é {ls[-1][3]}"
    if e["saldo_final_centavos"] is not None and not fora and not any(x["conferir"] for x in e["lancamentos"]):
        assert ls[0][3] - ls[0][2] + sum(x["valor_centavos"] for x in e["lancamentos"]) == e["saldo_final_centavos"], "a soma não dá o saldo final"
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
@pytest.mark.parametrize("vocabulario", VOCABULARIOS)
def test_pdf(conta, ordem, onde, vocabulario):
    for semente, valor, saldo, datas, abre in product(SEMENTES[:4 if vocabulario == "claro" else 2], ["nada", "menos", "dc"], ["nada", "menos", "dc"], ["toda", "curta", "primeira"], [True, False]):
        inicial, ls = razao(conta, semente, vocabulario=vocabulario)
        texto = pdf(inicial, ls, valor, saldo, onde, ordem, datas, abre)
        e = ler_texto(texto)
        caso = f"{conta} {ordem} saldo:{onde}/{saldo} valor:{valor} datas:{datas} abre:{abre} semente:{semente}"
        try:
            marcadas = conferir(e, ls, armadilha=vocabulario == "armadilha")
        except AssertionError as erro:
            raise AssertionError(f"{caso}: {erro}") from None
        if datas == "primeira" or vocabulario != "claro":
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
            marcadas = conferir(ler_csv("\n".join(saida)), ls, armadilha=vocabulario == "armadilha")
        except AssertionError as erro:
            raise AssertionError(f"{caso}: {erro}") from None
        if colunas in ("duas", "dc") and ordem != "dias" and vocabulario == "claro":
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
@pytest.mark.parametrize("vocabulario", VOCABULARIOS)
def test_fatura_de_cartao(cabecalho, vocabulario):
    """Na fatura a compra vem positiva e o pagamento, negativo: ao contrário do extrato."""
    for semente in SEMENTES:
        _, ls = razao("cruza", semente, vocabulario=vocabulario)
        sep = ";" if ";" in cabecalho else ","
        num = (lambda c: ("-" if c > 0 else "") + br(c)) if sep == ";" else (lambda c: f"{'-' if c > 0 else ''}{abs(c) / 100:.2f}")
        saida = [cabecalho] + [sep.join([f"2026-10-{dia:02d}", d, "ANA", num(v), "1/1"] if sep == ";" else [f"2026-10-{dia:02d}", d, num(v)]) for dia, d, v, _ in ls]
        conferir(ler_csv("\n".join(saida)), ls, armadilha=vocabulario == "armadilha")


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
    base = "01/10/2026 SALDO ANTERIOR 1.000,00\n02/10/2026 PIX RECEBIDO ANA 100,00 1.100,00\n03/10/2026 X 50,00 1.050,00\n"
    e = ler_texto(base)
    assert [x["conferir"] for x in e["lancamentos"]] == [None, None] and e["saldo_final_centavos"] == 105000
    e = ler_texto(base + "04/10/2026 BOLETO 10,00 1.060,00\n")
    assert all(x["conferir"] for x in e["lancamentos"]) and e["saldo_final_centavos"] is None
    # `crédito` e `débito` na descrição não votam: um pagamento de cartão não derruba o arquivo inteiro.
    e = ler_texto(base + "04/10/2026 PAGTO CARTAO DE CREDITO 10,00 1.040,00\n05/10/2026 CIELO VENDAS DEBITO 30,00 1.070,00\n")
    assert _ls(e) == [("2026-10-02", 10000, None), ("2026-10-03", -5000, None), ("2026-10-04", -1000, None), ("2026-10-05", 3000, None)]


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
    certo = {x: (f"2025-12-{d + 14}" if d <= 7 else f"2026-01-{d:02d}", v) for d, x, v, _ in ls}
    e = ler_texto("\n".join(["BANCO X", "Emitido em 20/01/2026", cabecalho] + [f"{quando(d)} {x} {escrito(v, 'dc')}" for d, x, v, _ in ordenar(ls, ordem)]))
    assert len(e["lancamentos"]) == len(ls)
    for x in e["lancamentos"]:
        assert (x["data"], x["valor_centavos"]) == certo[x["descricao"]] and x["conferir"] is None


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
    e = ler_ofx(f"<OFX>{conta('111', '10.00', '-1.00')}{conta('111', '8.00', '-2.00')}</OFX>")
    assert len(e["lancamentos"]) == 2 and (e["contas"], e["saldo_final_centavos"], e["descartadas"]) == (1, 800, [])


def test_linhas_iguais_nao_se_juntam():
    linha = "02/10/2026 TARIFA PIX 1,50 D\n"
    assert _ls(ler_texto(linha * 3)) == [("2026-10-02", -150, None)] * 3
    assert len(ler_csv("Data;Histórico;Valor\n" + "02/10/2026;TARIFA PIX;-1,50\n" * 3)["lancamentos"]) == 3


def test_relatorio_da_maquininha_nao_diz_o_lado():
    e = ler_csv("Data;Descrição;Bandeira;Tipo;Valor\n02/10/2026;VENDA;VISA;Débito;100,00\n")
    assert _ls(e) == [("2026-10-02", 10000, "sem_sinal")]


def test_a_linha_que_parece_rodape_entra_ou_deixa_lacuna():
    # Com o saldo ao lado, é lançamento, mesmo sem data; sem o saldo, fica de fora, e o que está em volta não prova.
    dia = "01/10/2026 SALDO ANTERIOR 50,00 D\nTRANSF ANA 50,00 D 100,00 D\n"
    e = ler_texto(dia + "IOF S/ CREDITO 20,00 D 120,00 D\n")
    assert [(x["valor_centavos"], x["conferir"]) for x in e["lancamentos"]] == [(-5000, "data_incerta"), (-2000, "data_incerta")] and e["saldo_final_centavos"] == -12000
    assert ler_texto(dia + "IOF S/ CREDITO 20,00 D\n")["saldo_final_centavos"] is None
    assert ler_texto(dia + "LIMITE DO CHEQUE ESPECIAL 5.000,00\nTOTAL DE DEBITOS 50,00\n")["saldo_final_centavos"] == -10000
    e = ler_texto("01/10/2026 SALDO ANTERIOR 50,00 C\n02/10/2026 IOF ADICIONAL 1,00 D 49,00 C\nIOF S/ CREDITO 20,00\n03/10/2026 ESTORNO DE IOF 10,00 39,00 C\n")
    assert (e["lancamentos"][-1]["descricao"], e["lancamentos"][-1]["conferir"]) == ("ESTORNO DE IOF", "sem_sinal")


@pytest.mark.parametrize("descricao", ["RESUMO CONTAB LTDA", "TOTAL SEGUROS SA", "LIMITE EXCEDIDO TARIFA", "CREDITOS PIX LOJA"])
def test_o_nome_de_total_com_saldo_ao_lado_e_lancamento(descricao):
    for e in (ler_texto(f"01/10/2026 SALDO ANTERIOR 100,00 C\n02/10/2026 {descricao} 20,00 D 80,00 C\n"), ler_csv(f"Data;Histórico;Valor;Saldo\n01/10/2026;SALDO ANTERIOR;;100,00 C\n02/10/2026;{descricao};-20,00;80,00 C\n")):
        assert [(x["descricao"], x["valor_centavos"]) for x in e["lancamentos"]] == [(descricao, -2000)] and e["saldo_final_centavos"] == 8000
