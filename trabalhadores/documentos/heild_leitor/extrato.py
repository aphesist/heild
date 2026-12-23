"""Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos."""
import csv
import io
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from .campos import data_iso, simples

TETO = 20_000


def _centavos(s: str):
    """`1.234,56`, `1234.56`, `-10,00`, `10,00 D`, `(10,00)`, `R$ 5,00` → centavos com sinal."""
    s = s.strip()
    negativo = bool(re.search(r"^\(.*\)$|^-|-$|(?<![A-Za-z])D$|^R\$\s*-", s, re.I))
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
    if "." in s and "," in s:
        return _centavos(s)
    m = re.fullmatch(r"([+-]?)(\d{0,15})(?:[.,](\d*))?", s.strip())
    if not m or not (m[2] or m[3]):
        return None
    v = int((Decimal(f"{m[2] or 0}.{m[3] or 0}") * 100).to_integral_value(ROUND_HALF_UP))
    return -v if m[1] == "-" else v


def _montar(formato, lancamentos, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "lancamentos": lancamentos[:TETO]}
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

    ls = []
    partes = re.split(r"<STMTTRN>", texto, flags=re.I)
    for p in partes[1 : TETO + 1]:
        bloco = re.split(r"</STMTTRN>|</BANKTRANLIST>", p, maxsplit=1, flags=re.I)[0]
        d = _data(valor(bloco, "DTPOSTED") or "")
        v = _centavos_ofx(valor(bloco, "TRNAMT") or "")
        if d is None or v is None:
            continue
        nomes = [x for x in (valor(bloco, "NAME"), valor(bloco, "MEMO")) if x]
        ls.append({"data": d, "descricao": " · ".join(dict.fromkeys(nomes))[:300], "valor_centavos": v, "id": (valor(bloco, "FITID") or "")[:100] or None})
    cab = partes[0]
    fim = texto[texto.upper().rfind("</BANKTRANLIST>") :] if "</BANKTRANLIST>" in texto.upper() else texto
    saldo = re.search(r"<LEDGERBAL>(.*?)(?:</LEDGERBAL>|<AVAILBAL>|$)", fim, re.I | re.S)
    return _montar("ofx", ls, banco=(valor(cab, "ORG") or valor(cab, "BANKID") or "")[:60] or None, agencia=(valor(cab, "BRANCHID") or "")[:30] or None, conta=(valor(cab, "ACCTID") or "")[:40] or None,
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


# `D`, `Débito`, `Saída` · `C`, `Crédito`, `Entrada`. Outra palavra na coluna não muda o sinal.
SINAL = re.compile(r"(?:(d|deb\.?|debito|saida)|c|cred\.?|credito|entrada)$")


def ler_csv(texto: str):
    linhas_brutas = texto.lstrip("\ufeff").splitlines()[: TETO + 200]
    for sep in (";", ",", "\t"):
        linhas = list(csv.reader(io.StringIO("\n".join(linhas_brutas)), delimiter=sep))
        for i, l in enumerate(linhas[:40]):
            nomes = [re.sub(r"\s+", " ", simples(c)).strip(" *:") for c in l]
            onde = {k: next((nomes.index(n) for n in vs if n in nomes), None) for k, vs in COLUNAS.items()}
            if onde["data"] is None or (onde["valor"] is None and onde["credito"] is None and onde["debito"] is None):
                continue
            ls, saldo = [], None
            for x in linhas[i + 1 :]:
                def c(k):
                    n = onde[k]
                    return x[n] if n is not None and n < len(x) else ""

                d = _data(c("data"))
                if d is None:
                    continue
                s = _centavos(c("saldo"))
                saldo = s if s is not None else saldo
                v = _centavos(c("valor"))
                # Banco que manda o valor sem sinal diz o lado em outra coluna.
                if v is not None and (lado := SINAL.match(simples(c("sinal")).strip())):
                    v = -abs(v) if lado[1] else abs(v)
                if v is None:
                    cr, db = _centavos(c("credito")), _centavos(c("debito"))
                    v = abs(cr) if cr else -abs(db) if db else None
                descricao = re.sub(r"\s+", " ", c("descricao")).strip()
                if v is None or simples(descricao).startswith("saldo"):
                    continue
                ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": c("id").strip()[:100] or None})
            if ls:
                return _montar("csv", ls, saldo_final_centavos=saldo)
    return None


LINHA = re.compile(r"^\s*(\d{2}/\d{2}(?:/\d{2,4})?)\s+(.+?)\s+(-?\s?(?:R\$\s*)?-?[\d.]*\d,\d{2}\s*[-CD]?)(?:\s+(-?[\d.]*\d,\d{2}\s*[-CD]?))?\s*$", re.I)


def ler_texto(texto: str):
    """Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo."""
    t = simples(texto)
    ano = re.search(r"(?:periodo|extrato|de)\D{0,40}\d{2}/\d{2}/(20\d{2})", t) or re.search(r"\b(20\d{2})\b", t)
    ls, saldo = [], None
    for linha in texto.splitlines():
        m = LINHA.match(linha)
        if not m:
            continue
        bruta = m[1] if m[1].count("/") == 2 else (f"{m[1]}/{ano[1]}" if ano else "")
        d, v = _data(bruta), _centavos(m[3].replace(" ", ""))
        descricao = re.sub(r"\s+", " ", m[2]).strip()
        if d is None or v is None:
            continue
        if simples(descricao).startswith("saldo"):
            saldo = v
            continue
        s = _centavos((m[4] or "").replace(" ", ""))
        saldo = s if s is not None else saldo
        ls.append({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": None})
        if len(ls) >= TETO:
            break
    if not ls:
        return None
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo)
