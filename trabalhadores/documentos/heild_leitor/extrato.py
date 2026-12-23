"""Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos."""
import csv
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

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


def _sinal(s: str):
    """O sinal que o próprio valor diz: -1, 1 ou None (não diz)."""
    s = s.translate(MENOS).strip()
    if re.search(r"^\(.*\)$|^-|-$|(?<![A-Za-z])D$|^R\$\s*-", s, re.I):
        return -1
    return 1 if re.search(r"^\+|\+$|(?<![A-Za-z])C$|^R\$\s*\+", s, re.I) else None


NUMERO = re.compile(r"\d[\d.,]*|[.,]\d+")


def _varios(s: str) -> bool:
    """`10,00 20,00` na mesma célula: não dá para saber qual é o valor."""
    return len(NUMERO.findall(s)) > 1


def _centavos(s: str):
    """`1.234,56`, `1234.56`, `-10,00`, `10,00 D`, `(10,00)`, `R$ 5,00` → centavos com sinal. Com mais de um número, vale o primeiro (e quem chama marca)."""
    negativo = _sinal(s) == -1
    achado = NUMERO.search(s)
    if not achado:
        return None
    n = achado[0].rstrip(".,")
    if "," in n and "." in n:
        n = n.replace(".", "").replace(",", ".") if n.rfind(",") > n.rfind(".") else n.replace(",", "")
    elif "," in n:
        n = n.replace(",", ".") if n.count(",") == 1 and len(n) - n.rfind(",") <= 3 else n.replace(",", "")
    elif n.count(".") > 1 or (n.count(".") == 1 and len(n) - n.rfind(".") == 4):
        n = n.replace(".", "")
    try:
        v = int((Decimal(n) * 100).to_integral_value())
    except InvalidOperation:
        return None
    if abs(v) > 10**15:
        return None
    return -v if negativo else v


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
        return None if _varios(s) else _centavos(s)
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


def _conferir_lado(x: dict, disse: bool, todo_lado_dito: bool, algum_sinal: bool, tipo: str = ""):
    """
    Marca o lançamento cujo lado o arquivo não garante. Sem marca nenhuma no arquivo, ninguém adivinha.
    Se ele usa D/C ou o sinal de mais, a linha que não diz o lado é dúvida. Se só marca o negativo, o
    valor sem sinal é entrada, a não ser que a descrição diga o contrário.
    """
    v = x["valor_centavos"]
    if x["conferir"] or not v:
        return
    if not disse and (todo_lado_dito or not algum_sinal):
        x["conferir"] = "sem_sinal"
    elif (lado := _lado_da_descricao(f"{x['descricao']} {tipo}")) is not None and lado != (1 if v > 0 else -1):
        x["conferir"] = "sinal_contraditorio"


def _montar(formato, lancamentos, descarte, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "lancamentos": lancamentos, "descartadas": descarte.lista()}
    base.update({k: v for k, v in resto.items() if v is not None})
    return base


# O que o banco diz que o lançamento é. Os outros tipos (XFER, OTHER, ATM) servem aos dois lados.
TIPOS_OFX = {**dict.fromkeys(("DEBIT", "DIRECTDEBIT", "PAYMENT", "CHECK", "FEE", "SRVCHG", "CASH"), -1), **dict.fromkeys(("CREDIT", "DEP", "DIRECTDEP"), 1)}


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
    for n, p in enumerate(partes[1:], 1):
        if len(ls) >= TETO:
            fora.linha("limite", n)
            continue
        bloco = re.split(r"</STMTTRN>|</BANKTRANLIST>", p, maxsplit=1, flags=re.I)[0]
        d = _data(valor(bloco, "DTPOSTED") or "")
        v = _centavos_ofx(valor(bloco, "TRNAMT") or "")
        if d is None or v is None:
            fora.linha("data" if d is None else "valor", n)
            continue
        lado = TIPOS_OFX.get((valor(bloco, "TRNTYPE") or "").upper())
        nomes = [x for x in (valor(bloco, "NAME"), valor(bloco, "MEMO")) if x]
        ls.append({"data": d, "descricao": " · ".join(dict.fromkeys(nomes))[:300], "valor_centavos": v, "id": (valor(bloco, "FITID") or "")[:100] or None, "conferir": "sinal_contraditorio" if lado and v and lado != (1 if v > 0 else -1) else None})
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
    "id": ("identificador", "id", "documento", "num documento", "numero do documento", "docto."),
}


# `10,00 D`: o valor traz a letra do lado.
LETRA = re.compile(r"\d\s*[CD]\s*$", re.I)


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
    """Os centavos da linha, o que uma pessoa precisa conferir e se a própria linha diz o lado."""
    bruto = c("valor")
    v = _centavos(bruto)
    if v is not None:
        explicito, lado = _sinal(bruto), _lado(c("sinal"))
        if explicito is None and lado is not None:
            v = lado * abs(v)
        conferir = "mais_de_um_valor" if _varios(bruto) else "sinal_contraditorio" if v and None not in (explicito, lado) and lado != explicito else None
        return v, conferir, explicito is not None or lado is not None
    cr, db = _centavos(c("credito")), _centavos(c("debito"))
    varios = "mais_de_um_valor" if _varios(c("credito")) or _varios(c("debito")) else None
    if cr and db:
        return cr - abs(db), varios or "credito_e_debito", True
    if cr:
        # Crédito negativo é estorno.
        return cr, varios, True
    if db:
        # O banco escreve o débito com ou sem o menos, e é saída nos dois. Com os dois jeitos no mesmo
        # arquivo, um deles pode ser estorno, e não dá para saber qual.
        return -abs(db), varios or ("sinal_contraditorio" if debito_misto else None), True
    return (0 if cr == 0 or db == 0 else None), None, True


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
            sinais = {_sinal(celula(x, "valor")) for x in inteiras if _centavos(celula(x, "valor"))}
            usa_lado = any(_lado(celula(x, "sinal")) is not None or LETRA.search(celula(x, "valor")) for x in inteiras)
            todo_lado_dito, algum_sinal = usa_lado or 1 in sinais, usa_lado or bool(sinais - {None})
            debito_misto = len({_sinal(celula(x, "debito")) == -1 for x in inteiras if _centavos(celula(x, "debito"))}) > 1
            ls, saldo, fora = [], None, Descarte()
            for n, x in corpo:
                if x is None:
                    fora.linha("formato", n)
                    continue
                if not any(c.strip() for c in x):
                    continue
                if len(ls) >= TETO:
                    fora.linha("limite", n)
                    continue
                d = _data(celula(x, "data"))
                if d is None:
                    fora.linha("data", n)
                    continue
                s = _centavos(celula(x, "saldo"))
                saldo = s if s is not None else saldo
                v, conferir, disse = _valor_da_linha(lambda k: celula(x, k), debito_misto)
                descricao = re.sub(r"\s+", " ", celula(x, "descricao")).strip()
                if simples(descricao).startswith("saldo"):
                    fora.linha("saldo", n)
                    continue
                if v is None:
                    fora.linha("valor", n)
                    continue
                ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": celula(x, "id").strip()[:100] or None, "conferir": conferir})
                _conferir_lado(ls[-1], disse, todo_lado_dito, algum_sinal, celula(x, "sinal"))
            if ls or fora.por:
                for n in range(len(linhas_brutas) + 1, len(todas) + 1):
                    fora.linha("limite", n)
                return _montar("csv", ls, fora, saldo_final_centavos=saldo)
    return None


LINHA = re.compile(r"^\s*(\d{2}/\d{2}(?:/\d{2,4})?)\s+(.+?)\s+(-?\s?(?:R\$\s*)?-?[\d.]*\d,\d{2}\s*[-CD]?)(?:\s+(-?[\d.]*\d,\d{2}\s*[-CD]?))?\s*$", re.I)
# Começa com data e tem dinheiro: parece lançamento, mesmo se o resto não foi entendido.
PARECE = re.compile(r"^\s*\d{2}[/.-]\d{2}\b.*\d[.,]\d{2}(?!\d)", re.I)


def ler_texto(texto: str):
    """
    Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo. Se nenhuma
    linha com cara de lançamento foi entendida, volta sem lançamentos e com a lista das descartadas.
    """
    t = simples(texto)
    ano = re.search(r"(?:periodo|extrato|de)\D{0,40}\d{2}/\d{2}/(20\d{2})", t) or re.search(r"\b(20\d{2})\b", t)
    ls, saldo, fora, sinais, letras = [], None, Descarte(), [], False
    for n, linha in enumerate(texto.splitlines(), 1):
        # Um caractere por um: as posições da descrição valem na linha original.
        reta = linha.translate(MENOS)
        m = LINHA.match(reta)
        if not m:
            if PARECE.match(reta):
                fora.linha("formato", n)
            continue
        if len(ls) >= TETO:
            fora.linha("limite", n)
            continue
        bruta = m[1] if m[1].count("/") == 2 else (f"{m[1]}/{ano[1]}" if ano else "")
        d, v = _data(bruta), _centavos(m[3].replace(" ", ""))
        descricao = re.sub(r"\s+", " ", linha[m.start(2) : m.end(2)]).strip()
        if d is None or v is None:
            fora.linha("data" if d is None else "valor", n)
            continue
        if simples(descricao).startswith("saldo"):
            saldo = v
            fora.linha("saldo", n)
            continue
        s = _centavos((m[4] or "").replace(" ", ""))
        saldo = s if s is not None else saldo
        sinais.append(_sinal(m[3].replace(" ", "")))
        letras = letras or bool(LETRA.search(m[3]))
        ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": None, "conferir": None})
    if not ls and not fora.por:
        return None
    for x, s in zip(ls, sinais, strict=True):
        _conferir_lado(x, s is not None, letras or 1 in sinais, any(y is not None for y in sinais))
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, fora, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo)
