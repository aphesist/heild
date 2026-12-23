"""
Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos.

Um lançamento só sai sem marca (`conferir`) quando o arquivo PROVA o lado dele: sinal escrito, D ou C,
coluna própria de crédito e de débito, ou a conta do saldo corrente fechando. A descrição nunca prova,
só levanta dúvida.
"""
import csv
import re
from decimal import ROUND_HALF_UP, Decimal

from .campos import data_iso, simples

TETO = 20_000
# O menos que não é o hífen: o de tipografia, os travessões e as variantes de largura.
MENOS = str.maketrans({c: "-" for c in "\u2010\u2011\u2012\u2013\u2014\u2212\ufe63\uff0d"})


class Descarte:
    """O que não virou lançamento, contado por motivo: linha que não se entende não some em silêncio."""

    def __init__(self):
        self.por = {}

    def linha(self, motivo: str, n: int):
        self.por.setdefault(motivo, []).append(n)

    def lista(self):
        return [{"motivo": m, "linhas": len(ns), "primeiras": ns[:20]} for m, ns in self.por.items()]


# Dinheiro como se escreve: milhar em grupos de três e até duas casas. `02.10.2026` não é dinheiro.
NUMERO = r"(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?|[.,]\d{1,2})"
LETRA = r"(?:CRED|DEB|CR|DB|C|D)\.?"
VALOR = re.compile(rf"(?P<antes>[-+(]?\s*(?:{LETRA}\s+)?)(?:(?:R\$|BRL)\s*)?(?P<meio>[-+(]?)\s*(?<![\d.,])(?P<n>{NUMERO})(?![\d.,])\s*(?P<depois>\)?\s*[-+]?\s*(?:{LETRA})?)", re.I)
DATA = re.compile(r"\d{2}[/.\-]\d{2}[/.\-]\d{2,4}|\d{4}[/.\-]\d{2}[/.\-]\d{2}")
OUTRA_MOEDA = re.compile(r"\b(?:US|U|A|AU|C|CA|NZ|HK)\$|(?<!R)\$|[€£¥]|\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|ARS|UYU|PYG|CLP|CNY|MXN|USDT|BTC|dolar(?:es)?|euros?|libras?|pesos?)\b", re.I)


class Dinheiro:
    """O que uma célula diz: centavos sem sinal, o lado escrito nela (-1, 1 ou None) e a dúvida, se houver."""

    def __init__(self, centavos: int, lado=None, duvida=None):
        self.centavos, self.lado, self.duvida = centavos, lado, duvida

    @property
    def com_sinal(self):
        return -self.centavos if self.lado == -1 else self.centavos


def _inteiro(n: str) -> int:
    if re.search(r"[.,]\d{1,2}$", n):
        c = n[max(n.rfind(","), n.rfind(".")) + 1 :]
        return int(re.sub(r"\D", "", n[: -len(c)]) or 0) * 100 + int(c.ljust(2, "0"))
    return int(re.sub(r"\D", "", n)) * 100


def dinheiro(s: str):
    """`1.234,56`, `1234.56`, `-10,00`, `10,00 D`, `(10,00)`, `R$ 5,00`. O que não é dinheiro volta None."""
    s = re.sub(r"\s+", " ", s.translate(MENOS)).strip()
    duvida = None
    if OUTRA_MOEDA.search(s):
        duvida, s = "outra_moeda", re.sub(r"\s+", " ", OUTRA_MOEDA.sub(" ", s)).strip()
    if DATA.fullmatch(s):
        return None
    m = VALOR.fullmatch(s)
    if not m:
        # Vários valores na mesma célula: não dá para saber qual vale. Fica o primeiro, marcado.
        m = VALOR.match(s)
        if not m or VALOR.sub("", s).strip(" /|;"):
            return None
        duvida = duvida or "mais_de_um_valor"
    n = _inteiro(m["n"])
    if n > 10**15:
        return None
    fora = f"{m['antes']}{m['meio']}{m['depois']}".upper()
    lados = {x for x, sim in ((-1, re.search(r"[-(D]", fora.replace("CRED", "C"))), (1, re.search(r"[+C]", fora))) if sim}
    if len(lados) == 2:
        return Dinheiro(n, -1, duvida or "sinal_contraditorio")
    return Dinheiro(n, lados.pop() if lados else None, duvida)


def _centavos(s: str):
    d = dinheiro(s)
    return d.com_sinal if d else None


def _data(s: str):
    s = s.strip()
    m = re.match(r"(\d{2})[/.\-](\d{2})[/.\-](\d{4}|\d{2})\b", s)
    if m:
        return data_iso(m[1], m[2], m[3] if len(m[3]) == 4 else f"20{m[3]}")
    m = re.match(r"(\d{4})-?(\d{2})-?(\d{2})", s)
    return data_iso(m[3], m[2], m[1]) if m else None


def _centavos_ofx(s: str):
    """No OFX o ponto é sempre decimal e não há separador de milhar: `-1.500` é um e meio, `0.001` é zero."""
    s = s.translate(MENOS)
    if "." in s and "," in s:
        d = dinheiro(s)
        return d.com_sinal if d and not d.duvida else None
    m = re.fullmatch(r"([+-]?)(\d{0,15})(?:[.,](\d*))?", s.strip())
    if not m or not (m[2] or m[3]):
        return None
    v = int((Decimal(f"{m[2] or 0}.{m[3] or 0}") * 100).to_integral_value(ROUND_HALF_UP))
    return -v if m[1] == "-" else v


# O que a descrição diz do lado. Só palavras que não deixam dúvida; "pagamento" sozinho serve aos dois.
SAIU = re.compile(r"\b(?:enviad[oa]s?|efetuad[oa]s?|saques?|tarifas?|compras?|deb(?:ito)?|pag(?:amen)?to (?:de|a|para)|pgto (?:de|a|para)|iof|juros pagos)\b")
ENTROU = re.compile(r"\b(?:recebid[oa]s?|depositos?|cred(?:ito)?|salario|rendimentos?|resgates?)\b")
DESFEZ = re.compile(r"\b(?:estornos?|estornad[oa]s?|devolu\w*|devolvid[oa]s?|cancelad[oa]s?|cancelamentos?|reembolsos?)\b")


def _lado_da_descricao(s: str):
    s = simples(s)
    saiu, entrou = bool(SAIU.search(s)), bool(ENTROU.search(s))
    if saiu == entrou or DESFEZ.search(s):
        return None
    return -1 if saiu else 1


# A linha que diz o saldo não é lançamento: `SALDO ANTERIOR`, `S A L D O`, `Sdo do dia`, `(=) Saldo`.
SALDO = re.compile(r"^[^a-z0-9]*(?:s\s*a\s*l\s*d\s*o\s*s?(?![a-z])|saldo(?=anterior|inicial|final|atual|do|em|dia|total|disp|bloq)|sdo\b\.?)\s*(.*)$")
# O saldo da conta naquele ponto. O bloqueado, o disponível com limite e o aplicado são outra coisa.
DA_CONTA = re.compile(r"^(?:|(?:s\s*)?(?:anterior|inicial|final|atual|do dia|dia|do periodo|no dia|em|na data|em conta|em c/c|da conta|conta)\b(?!.*(?:bloq|disp|limite|aplic|invest|poup)).*|[^a-z]*)$")


class Linha:
    """Uma linha do extrato, na ordem do arquivo: um lançamento, ou só um saldo (`x` None)."""

    def __init__(self, x, dito: bool, saldo=None, duvida=None):
        # `dito`: o arquivo escreve o lado desta linha. `duvida`: o que já se sabe que está errado nela.
        # `abre`: é o saldo de antes do primeiro lançamento.
        self.x, self.dito, self.saldo, self.duvida, self.fecha, self.abre = x, dito, saldo, duvida, None, False


def _fechar(grupo: list, diferenca: int):
    """O grupo entre dois saldos explica a diferença? Devolve (fecha, a linha sem lado, o lado que fecha)."""
    soltas = [y for y in grupo if not y.dito and y.x["valor_centavos"]]
    if len(soltas) > 1:
        return None, None, None
    certo = sum(y.x["valor_centavos"] for y in grupo if y not in soltas)
    if not soltas:
        return certo == diferenca, None, None
    v = abs(soltas[0].x["valor_centavos"])
    lado = next((k for k in (1, -1) if certo + k * v == diferenca), None)
    return lado is not None, soltas[0], lado


def _corrente(linhas: list):
    """Os grupos entre um saldo e o seguinte, com o resultado da conta de cada um."""
    grupos, anterior, grupo = [], None, []
    for y in linhas:
        if y.x:
            grupo.append(y)
        if y.saldo is None:
            continue
        if anterior is not None and grupo:
            grupos.append((grupo, *_fechar(grupo, y.saldo - anterior)))
        anterior, grupo = y.saldo, []
    return grupos


def _provar(linhas: list, invertido: bool = False):
    """
    Decide o lado de cada lançamento e marca o que ficou sem prova. Devolve o último saldo, na ordem do
    tempo. `invertido`: o arquivo tem cara de fatura de cartão, em que o negativo é o pagamento; ali o
    sinal escrito não prova nada.
    """
    xs = [y for y in linhas if y.x]
    for y in xs:
        y.dito = y.dito and not invertido
    # Do mais antigo ao mais novo, ou o contrário: a data diz; no mesmo dia, a linha do saldo anterior.
    datas = [y.x["data"] for y in xs]
    direto, reverso = _corrente(linhas), _corrente(linhas[::-1])
    abre = [i for i, y in enumerate(linhas) if y.abre]
    com = [i for i, y in enumerate(linhas) if y.x]
    empate = False
    if datas and datas[0] != datas[-1]:
        adiante = datas[0] < datas[-1]
    elif abre and com and (abre[-1] < com[0] or abre[0] > com[-1]):
        adiante = abre[-1] < com[0]
    else:
        # Nada diz a ordem: vale a que fecha, e só prova o lado de alguém se a outra comprovadamente não fecha.
        certos, errados = ([sum(1 for g in gs if g[1] is r) for gs in (direto, reverso)] for r in (True, False))
        adiante = certos[0] >= certos[1]
        empate = not errados[1 if adiante else 0]
    for grupo, fecha, solta, lado in direto if adiante else reverso:
        if solta and fecha:
            if empate:
                continue
            solta.x["valor_centavos"] = lado * abs(solta.x["valor_centavos"])
        for y in grupo:
            y.fecha = fecha
    for y in xs:
        v = y.x["valor_centavos"]
        do_valor = y.duvida in ("mais_de_um_valor", "outra_moeda", "credito_e_debito")
        if do_valor:
            y.x["conferir"] = y.duvida
        elif y.fecha or not v:
            # A conta fechou com este valor e este lado: é a prova mais forte que existe.
            y.x["conferir"] = None if y.fecha else y.duvida
        elif y.duvida:
            y.x["conferir"] = y.duvida
        elif not y.dito:
            y.x["conferir"] = "sem_sinal"
        elif y.fecha is False:
            y.x["conferir"] = "saldo_nao_fecha"
        elif (lado := _lado_da_descricao(y.x["descricao"])) is not None and lado != (1 if v > 0 else -1):
            y.x["conferir"] = "sinal_contraditorio"
    saldos = [y.saldo for y in (linhas if adiante else linhas[::-1]) if y.saldo is not None]
    return saldos[-1] if saldos else None


def _saldo_da_linha(descricao: str):
    """None: não é linha de saldo. Senão, "conta" (o saldo naquele ponto), "abre" (o anterior) ou "outro"."""
    m = SALDO.match(simples(descricao))
    if not m:
        return None
    resto = m[1].strip()
    return "outro" if not DA_CONTA.match(resto) else "abre" if re.match(r"(?:s\s*)?(?:anterior|inicial)\b", resto) else "conta"


def _so_saldo(tipo: str, centavos):
    y = Linha(None, True, centavos)
    y.abre = tipo == "abre"
    return y


def _montar(formato, lancamentos, descarte, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "lancamentos": lancamentos, "descartadas": descarte.lista()}
    base.update({k: v for k, v in resto.items() if v is not None})
    return base


# O que o banco diz que o lançamento é. Os outros tipos (XFER, OTHER, ATM) servem aos dois lados.
TIPOS_OFX = {**dict.fromkeys(("DEBIT", "DIRECTDEBIT", "PAYMENT", "CHECK", "FEE", "SRVCHG", "CASH"), -1), **dict.fromkeys(("CREDIT", "DEP", "DIRECTDEP"), 1)}


REAL = ("BRL", "R$", "REAL", "REAIS", "986")


def ler_ofx(texto: str):
    """Etiqueta por etiqueta, sem analisador de XML: não há entidade nem DTD para explorar."""
    if "<OFX>" not in texto.upper():
        return None

    def valor(bloco: str, nome: str):
        m = re.search(rf"<{nome}>\s*([^<\r\n]*)", bloco, re.I)
        v = m[1].strip() if m else ""
        for de, para in (("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&apos;", "'"), ("&amp;", "&")):
            v = v.replace(de, para)
        return v or None

    ls, fora = [], Descarte()
    partes = re.split(r"<STMTTRN>", texto, flags=re.I)
    estrangeira = (valor(partes[0], "CURDEF") or "BRL").upper() not in REAL
    for n, p in enumerate(partes[1:], 1):
        if len(ls) >= TETO:
            fora.linha("limite", n)
            continue
        bloco = re.split(r"</STMTTRN>|</BANKTRANLIST>", p, maxsplit=1, flags=re.I)[0]
        d = _data(valor(bloco, "DTPOSTED") or "")
        bruto = valor(bloco, "TRNAMT") or ""
        v = _centavos_ofx(bruto)
        if d is None or v is None:
            fora.linha("data" if d is None else "valor", n)
            continue
        lado = TIPOS_OFX.get((valor(bloco, "TRNTYPE") or "").upper())
        nomes = [x for x in (valor(bloco, "NAME"), valor(bloco, "MEMO")) if x]
        x = {"data": d, "descricao": " · ".join(dict.fromkeys(nomes))[:300], "valor_centavos": v, "id": (valor(bloco, "FITID") or "")[:100] or None, "conferir": None}
        # `ORIGCURRENCY` é só informação: o valor já está convertido. `CURRENCY` diz que não está.
        outra = re.search(r"<CURRENCY>.*?<CURSYM>\s*([A-Z]{3})", bloco, re.I | re.S)
        if estrangeira or (outra and outra[1].upper() not in REAL):
            x["conferir"] = "outra_moeda"
        elif v and lado:
            x["conferir"] = None if lado == (1 if v > 0 else -1) else "sinal_contraditorio"
        elif v and not re.match(r"[-+]", bruto.translate(MENOS).strip()):
            x["conferir"] = "sem_sinal"
        ls.append(x)
    cab = partes[0]
    fim = texto[texto.upper().rfind("</BANKTRANLIST>") :] if "</BANKTRANLIST>" in texto.upper() else texto
    saldo = re.search(r"<LEDGERBAL>(.*?)(?:</LEDGERBAL>|<AVAILBAL>|$)", fim, re.I | re.S)
    return _montar("ofx", ls, fora, banco=(valor(cab, "ORG") or valor(cab, "BANKID") or "")[:60] or None, agencia=(valor(cab, "BRANCHID") or "")[:30] or None, conta=(valor(cab, "ACCTID") or "")[:40] or None,
                   inicio=_data(valor(cab, "DTSTART") or ""), fim=_data(valor(cab, "DTEND") or ""), saldo_final_centavos=_centavos_ofx(valor(saldo[1], "BALAMT") or "") if saldo else None)


COLUNAS = {
    "data": ("data", "data lancamento", "data do lancamento", "data movimento", "dt", "date", "data mov"),
    "descricao": ("descricao", "historico", "lancamento", "descricao do lancamento", "title", "description", "memo", "detalhes", "estabelecimento"),
    "valor": ("valor", "valor r$", "valor (r$)", "amount", "quantia"),
    "credito": ("credito", "credito (r$)", "entrada", "entradas"),
    "debito": ("debito", "debito (r$)", "saida", "saidas"),
    "sinal": ("d/c", "c/d", "dc", "cd", "deb/cred", "debito/credito", "credito/debito", "tipo", "tipo lancamento", "tipo de lancamento", "natureza", "natureza do lancamento", "operacao"),
    "saldo": ("saldo", "saldo (r$)", "balance"),
    "moeda": ("moeda", "currency"),
    "id": ("identificador", "id", "documento", "num documento", "numero do documento", "docto."),
}


# Colunas que só a fatura de cartão tem. Nela a compra vem positiva e o pagamento, negativo.
FATURA = {"title", "estabelecimento", "parcela", "parcelas", "portador", "nome no cartao", "final do cartao", "cartao", "valor (em us$)", "cotacao (em r$)"}


def _lado(s: str):
    """O lado que a coluna diz, pelo começo: `D`, `Débito automático`, `Saída` · `C`, `Crédito em conta`."""
    s = simples(s).strip()
    # `Débito/Crédito` na célula não diz qual dos dois.
    if "/" in s:
        return None
    if re.match(r"(?:d|db|deb)\.?$|deb(?:\.|\s|ito|itad)|saida", s):
        return -1
    if re.match(r"(?:c|cr|cred)\.?$|cred(?:\.|\s|ito|itad)|entrada", s):
        return 1
    return None


def _valor_da_linha(c, debito_misto: bool):
    """`(centavos, se o arquivo escreve o lado, a dúvida)`. None: não há valor na linha."""
    d = dinheiro(c("valor"))
    if d:
        coluna = _lado(c("sinal"))
        lado = d.lado if d.lado is not None else coluna
        contra = "sinal_contraditorio" if None not in (d.lado, coluna) and d.lado != coluna else None
        duvida = d.duvida or contra
        return (lado or 1) * d.centavos, lado is not None and duvida != "sinal_contraditorio", duvida
    cr, db = dinheiro(c("credito")), dinheiro(c("debito"))
    if not cr and not db:
        return None
    duvida = next((x.duvida for x in (cr, db) if x and x.duvida), None)
    if cr and db and cr.centavos and db.centavos:
        return cr.com_sinal - db.centavos, True, duvida or "credito_e_debito"
    if cr and cr.centavos:
        # Crédito negativo é estorno.
        return cr.com_sinal, duvida != "sinal_contraditorio", duvida
    if db and db.centavos:
        # O banco escreve o débito com ou sem o menos, e é saída nos dois. Com os dois jeitos no mesmo
        # arquivo, um deles pode ser estorno, e não dá para saber qual.
        return -db.centavos, not debito_misto, duvida or ("sinal_contraditorio" if debito_misto else None)
    return 0, True, duvida


def _abre_aspas(linha: str, sep: str) -> bool:
    """A linha termina dentro de aspas que ela mesma abriu?"""
    if '"' not in linha:
        return False
    try:
        next(csv.reader([linha], delimiter=sep, strict=True), None)
    except csv.Error as e:
        return "unexpected end" in str(e)
    return False


def _registros(linhas: list, sep: str):
    """
    `(número da linha, células)`. As células são None quando a linha abre aspas e não fecha: ela é
    descartada sozinha e não engole as seguintes. Texto entre aspas que continua na linha de baixo vale,
    se fechar logo e se nenhuma das linhas engolidas for um lançamento.
    """
    i = 0
    while i < len(linhas):
        ultima = i
        if _abre_aspas(linhas[i], sep):
            juntas = linhas[i]
            for k in range(i + 1, min(i + 6, len(linhas))):
                if _data(linhas[k].split(sep)[0].strip(' "')):
                    break
                juntas += "\n" + linhas[k]
                if not _abre_aspas(juntas, sep):
                    ultima = k
                    break
            if ultima == i:
                yield i + 1, None
                i += 1
                continue
        yield i + 1, next(csv.reader([x + "\n" for x in linhas[i : ultima + 1]], delimiter=sep), [])
        i = ultima + 1


def _parece_fatura(linhas: list) -> bool:
    """O menos é minoria, ninguém escreve o mais nem D/C, e alguma descrição diz o contrário do valor."""
    xs = [y for y in linhas if y.x and y.x["valor_centavos"]]
    menos = [y for y in xs if y.dito]
    if not menos or any(y.x["valor_centavos"] > 0 for y in menos) or len(menos) * 2 >= len(xs):
        return False
    return any((lado := _lado_da_descricao(y.x["descricao"])) is not None and lado != (1 if y.x["valor_centavos"] > 0 else -1) for y in xs)


def ler_csv(texto: str):
    todas = texto.lstrip("\ufeff").splitlines()
    linhas_brutas = todas[: TETO + 200]
    for sep in (";", ",", "\t"):
        linhas = list(_registros(linhas_brutas, sep))
        for i, (_, l) in enumerate(linhas[:40]):
            if l is None:
                continue
            nomes = [re.sub(r"\s+", " ", simples(c)).strip(" *:") for c in l]
            onde = {k: next((nomes.index(n) for n in vs if n in nomes), None) for k, vs in COLUNAS.items()}
            if onde["data"] is None or (onde["valor"] is None and onde["credito"] is None and onde["debito"] is None):
                continue

            def celula(x, k):
                n = onde[k]
                return x[n] if n is not None and n < len(x) else ""

            corpo = linhas[i + 1 :]
            inteiras = [x for _, x in corpo if x is not None and _data(celula(x, "data"))]
            debitos = [y for y in (dinheiro(celula(x, "debito")) for x in inteiras) if y and y.centavos]
            debito_misto = len({y.lado == -1 for y in debitos}) > 1
            achadas, fora = [], Descarte()
            for n, x in corpo:
                if x is None:
                    fora.linha("formato", n)
                    continue
                if not any(c.strip() for c in x):
                    continue
                if len(achadas) >= TETO:
                    fora.linha("limite", n)
                    continue
                d = _data(celula(x, "data"))
                if d is None:
                    fora.linha("data", n)
                    continue
                descricao = re.sub(r"\s+", " ", celula(x, "descricao")).strip()
                saldo = _centavos(celula(x, "saldo"))
                e_saldo = _saldo_da_linha(descricao)
                if e_saldo is not None:
                    fora.linha("saldo", n)
                    if e_saldo != "outro":
                        achadas.append(_so_saldo(e_saldo, saldo if saldo is not None else _centavos(celula(x, "valor"))))
                    continue
                lida = _valor_da_linha(lambda k: celula(x, k), debito_misto)
                if lida is None:
                    fora.linha("valor", n)
                    continue
                v, dito, duvida = lida
                moeda = celula(x, "moeda").strip().upper()
                if moeda and moeda not in REAL:
                    duvida = "outra_moeda"
                achadas.append(Linha({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": celula(x, "id").strip()[:100] or None, "conferir": None}, dito, saldo, duvida))
            if any(y.x for y in achadas) or fora.por:
                for n in range(len(linhas_brutas) + 1, len(todas) + 1):
                    fora.linha("limite", n)
                saldo = _provar(achadas, bool(FATURA & set(nomes)) or _parece_fatura(achadas))
                return _montar("csv", [y.x for y in achadas if y.x], fora, saldo_final_centavos=saldo)
    return None


DINHEIRO = r"[-+]?\s?(?:R\$\s*)?[-+]?[\d.]*\d,\d{2}(?!\d)(?:\s*[-+]|\s*(?:CR|DB|C|D)\b)?"
LINHA = re.compile(rf"^\s*(\d{{2}}/\d{{2}}(?:/\d{{2,4}})?)\s+(.+?)\s+({DINHEIRO})(?:\s+({DINHEIRO}))?\s*$", re.I)
# Começa com data e tem dinheiro: parece lançamento, mesmo se o resto não foi entendido.
PARECE = re.compile(r"^\s*\d{2}[/.-]\d{2}\b.*\d[.,]\d{2}(?!\d)", re.I)


def ler_texto(texto: str):
    """
    Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo. As colunas
    de crédito e de débito se perdem no texto: sem sinal escrito, só o saldo diz o lado. Se nenhuma linha
    com cara de lançamento foi entendida, volta sem lançamentos e com a lista das descartadas.
    """
    t = simples(texto)
    ano = re.search(r"(?:periodo|extrato|de)\D{0,40}\d{2}/\d{2}/(20\d{2})", t) or re.search(r"\b(20\d{2})\b", t)
    achadas, fora = [], Descarte()
    for n, linha in enumerate(texto.splitlines(), 1):
        # Um caractere por um: as posições da descrição valem na linha original.
        reta = linha.translate(MENOS)
        m = LINHA.match(reta)
        if not m:
            if PARECE.match(reta):
                fora.linha("formato", n)
            continue
        if len(achadas) >= TETO:
            fora.linha("limite", n)
            continue
        bruta = m[1] if m[1].count("/") == 2 else (f"{m[1]}/{ano[1]}" if ano else "")
        d, v, saldo = _data(bruta), dinheiro(m[3]), _centavos(m[4] or "")
        descricao = re.sub(r"\s+", " ", linha[m.start(2) : m.end(2)]).strip()
        e_saldo = _saldo_da_linha(descricao)
        if d is None or v is None:
            fora.linha("data" if d is None else "valor", n)
            continue
        if e_saldo is not None:
            fora.linha("saldo", n)
            if e_saldo != "outro":
                achadas.append(_so_saldo(e_saldo, v.com_sinal))
            continue
        duvida = v.duvida
        if OUTRA_MOEDA.search(descricao):
            duvida = "outra_moeda"
        elif re.search(r"\d,\d{2}(?!\d)", descricao):
            # Três valores na linha: não se sabe qual é o do lançamento.
            duvida = "mais_de_um_valor"
        achadas.append(Linha({"data": d, "descricao": descricao[:300], "valor_centavos": v.com_sinal, "id": None, "conferir": None}, v.lado is not None and duvida != "sinal_contraditorio", saldo, duvida))
    ls = [y.x for y in achadas if y.x]
    if not ls and not fora.por:
        return None
    saldo = _provar(achadas, _parece_fatura(achadas))
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, fora, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo)
