"""Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos."""
import csv
import io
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


def _centavos(s: str):
    """`1.234,56`, `1234.56`, `-10,00`, `10,00 D`, `(10,00)`, `R$ 5,00` → centavos com sinal."""
    negativo = _sinal(s) == -1
    n = re.sub(r"[^\d.,]", "", s)
    if not re.search(r"\d", n):
        return None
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
        return _centavos(s)
    m = re.fullmatch(r"([+-]?)(\d{0,15})(?:[.,](\d*))?", s.strip())
    if not m or not (m[2] or m[3]):
        return None
    v = int((Decimal(f"{m[2] or 0}.{m[3] or 0}") * 100).to_integral_value(ROUND_HALF_UP))
    return -v if m[1] == "-" else v


def _marcar_sem_sinal(lancamentos, com_sinal: bool):
    """Se nada no arquivo diz o que é entrada e o que é saída, ninguém adivinha: tudo vai para conferência."""
    if not com_sinal:
        for x in lancamentos:
            x["conferir"] = x["conferir"] or "sem_sinal"


def _montar(formato, lancamentos, descarte, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "lancamentos": lancamentos, "descartadas": descarte.lista()}
    base.update({k: v for k, v in resto.items() if v is not None})
    return base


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
        nomes = [x for x in (valor(bloco, "NAME"), valor(bloco, "MEMO")) if x]
        ls.append({"data": d, "descricao": " · ".join(dict.fromkeys(nomes))[:300], "valor_centavos": v, "id": (valor(bloco, "FITID") or "")[:100] or None, "conferir": None})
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


def _valor_da_linha(c, valores_com_sinal: bool):
    """Os centavos da linha e o que uma pessoa precisa conferir, se o arquivo não for claro."""
    bruto = c("valor")
    v = _centavos(bruto)
    if v is not None:
        explicito, tipo = _sinal(bruto), c("sinal").strip()
        lado = _lado(tipo)
        if explicito is not None:
            return v, "sinal_contraditorio" if lado is not None and lado != explicito and v else None
        if lado is not None:
            return lado * abs(v), None
        # A coluna existe e não diz o lado desta linha: só vale o valor como está se o arquivo usa sinal.
        return v, "sem_sinal" if tipo and v and not valores_com_sinal else None
    cr, db = _centavos(c("credito")), _centavos(c("debito"))
    if cr and db:
        return cr - abs(db), "credito_e_debito"
    # Crédito negativo é estorno. No débito, o banco escreve com ou sem o menos, e é saída nos dois.
    return (cr, None) if cr else (-abs(db), None) if db else (0 if cr == 0 or db == 0 else None, None)


def ler_csv(texto: str):
    todas = texto.lstrip("\ufeff").splitlines()
    linhas_brutas = todas[: TETO + 200]
    for sep in (";", ",", "\t"):
        leitor = csv.reader(io.StringIO("\n".join(linhas_brutas)), delimiter=sep)
        linhas = [(leitor.line_num, l) for l in leitor]
        for i, (_, l) in enumerate(linhas[:40]):
            nomes = [re.sub(r"\s+", " ", simples(c)).strip(" *:") for c in l]
            onde = {k: next((nomes.index(n) for n in vs if n in nomes), None) for k, vs in COLUNAS.items()}
            if onde["data"] is None or (onde["valor"] is None and onde["credito"] is None and onde["debito"] is None):
                continue

            def celula(x, k):
                n = onde[k]
                return x[n] if n is not None and n < len(x) else ""

            corpo = linhas[i + 1 :]
            valores_com_sinal = any(_sinal(celula(x, "valor")) is not None and _centavos(celula(x, "valor")) for _, x in corpo)
            com_sinal = valores_com_sinal or any(_centavos(celula(x, k)) for _, x in corpo for k in ("credito", "debito"))
            ls, saldo, fora = [], None, Descarte()
            for n, x in corpo:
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
                v, conferir = _valor_da_linha(lambda k: celula(x, k), valores_com_sinal)
                descricao = re.sub(r"\s+", " ", celula(x, "descricao")).strip()
                if simples(descricao).startswith("saldo"):
                    fora.linha("saldo", n)
                    continue
                if v is None:
                    fora.linha("valor", n)
                    continue
                com_sinal = com_sinal or _lado(celula(x, "sinal")) is not None
                ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": celula(x, "id").strip()[:100] or None, "conferir": conferir})
            if ls or fora.por:
                for n in range(len(linhas_brutas) + 1, len(todas) + 1):
                    fora.linha("limite", n)
                _marcar_sem_sinal(ls, com_sinal)
                return _montar("csv", ls, fora, saldo_final_centavos=saldo)
    return None


LINHA = re.compile(r"^\s*(\d{2}/\d{2}(?:/\d{2,4})?)\s+(.+?)\s+(-?\s?(?:R\$\s*)?-?[\d.]*\d,\d{2}\s*[-CD]?)(?:\s+(-?[\d.]*\d,\d{2}\s*[-CD]?))?\s*$", re.I)
# Começa com data e termina com dinheiro: parece lançamento, mesmo se o resto não foi entendido.
PARECE = re.compile(r"^\s*\d{2}/\d{2}.*\d,\d{2}\s*[-CD]?\s*$", re.I)


def ler_texto(texto: str):
    """Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo."""
    t = simples(texto)
    ano = re.search(r"(?:periodo|extrato|de)\D{0,40}\d{2}/\d{2}/(20\d{2})", t) or re.search(r"\b(20\d{2})\b", t)
    ls, saldo, fora, com_sinal = [], None, Descarte(), False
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
        com_sinal = com_sinal or _sinal(m[3].replace(" ", "")) is not None
        ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": None, "conferir": None})
    if not ls:
        return None
    _marcar_sem_sinal(ls, com_sinal)
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, fora, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo)
