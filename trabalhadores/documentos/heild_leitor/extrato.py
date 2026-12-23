"""
Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos.

Um lançamento só sai sem marca (`conferir`) quando o arquivo PROVA o lado dele: sinal escrito, D ou C,
coluna própria de crédito e de débito, ou a conta do saldo corrente fechando. A descrição nunca prova o
lado de um lançamento, só levanta dúvida; ela serve para saber de que lado está um saldo sem sinal (`_provar`).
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
SAIU = re.compile(r"\b(?:enviad[oa]s?|efetuad[oa]s?|saques?|tarifas?|compras?|deb(?:ito)?|pag(?:amen)?to (?:de|a|para)|pgto (?:de|a|para)|iof|juros pagos|darf|gps|gare|iptu|ipva)\b")
ENTROU = re.compile(r"\b(?:recebid[oa]s?|depositos?|cred(?:ito)?|salario|rendimentos?|resgates?)\b")
DESFEZ = re.compile(r"\b(?:estornos?|estornad[oa]s?|devolu\w*|devolvid[oa]s?|cancelad[oa]s?|cancelamentos?|reembolsos?)\b")
# Entrada que só existe em conta corrente. `crédito` fica de fora: a fatura cobra "crédito rotativo".
DE_CONTA = re.compile(r"\b(?:recebid[oa]s?|depositos?|salario|rendimentos?|resgates?)\b")
PAGOU = re.compile(r"\b(?:pag(?:amen)?tos?|pgtos?|boletos?)\b")


def _lado_da_descricao(s: str):
    s = simples(s)
    saiu, entrou = bool(SAIU.search(s)), bool(ENTROU.search(s))
    if saiu == entrou or DESFEZ.search(s):
        return None
    return -1 if saiu else 1


def _pagou(s: str) -> bool:
    s = simples(s)
    return bool(PAGOU.search(s)) and not ENTROU.search(s) and not DESFEZ.search(s)


# A linha que diz o saldo não é lançamento: `SALDO ANTERIOR`, `S A L D O`, `SLD ANT`, `C/C SALDO`, `(=) Saldo`.
SALDO = re.compile(
    r"^[^a-z0-9]*(?:(?:c/c|cc|conta(?: corrente)?|transp(?:orte|\.)?(?: d[eo])?|valor(?: d[eo])?|vlr\.?(?: d[eo])?)\s+)?"
    r"(?:s\s*a\s*l\s*d\s*o\s*s?(?![a-z])|saldo(?=anterior|inicial|final|atual|do|em|dia|total|disp|bloq)|(?:sdo|sld|sald)\b\.?|sd\b\.?(?=\s*(?:ant|inic|fin|atual|dia|do dia|em|disp|bloq)))\s*(.*)$"
)
# Diz quanto há para usar, e não quanto há na conta.
DISPONIVEL = re.compile(r"^[^a-z0-9]*(?:(?:valor|vlr\.?|total)\s+)?dispon\w*\b|^[^a-z0-9]*limite\b")
# Tem cara de saldo em outro lugar da frase (`PAGTO SALDO DEVEDOR`): pode ser lançamento, e vai para conferência.
CITA_SALDO = re.compile(r"\b(?:saldos?|sdo|sld|sald|disponivel)\b")
# O saldo da conta naquele ponto. O bloqueado, o disponível com limite e o aplicado são outra coisa.
DA_CONTA = re.compile(r"^(?:|(?:s\s*)?(?:ant(?:erior)?|inic(?:ial)?|fin(?:al)?|atual|do dia|dia|do periodo|no dia|em|na data|em conta|em c/c|da conta|conta|transportado|a transportar)\b(?!.*(?:bloq|disp|limite|aplic|invest|poup)).*|[^a-z]*)$")
ABRE = re.compile(r"(?:s\s*)?(?:ant(?:erior)?|inic(?:ial)?)\b")


class Linha:
    """Uma linha do extrato, na ordem do arquivo: um lançamento, ou só um saldo (`x` None)."""

    def __init__(self, x, dito: bool, saldo=None, duvida=None, data_incerta=False, dia=None):
        # `dito`: o arquivo escreve o lado desta linha. `duvida`: o que já se sabe que está errado nela.
        # `saldo`: o `Dinheiro` do saldo depois dela, com o sinal que o arquivo escreveu, ou None.
        # `abre`: é o saldo de antes do primeiro lançamento.
        self.x, self.dito, self.duvida, self.fecha, self.abre = x, dito, duvida, None, False
        self.saldo = saldo if saldo and not saldo.duvida else None
        self.data_incerta, self.dia = data_incerta, dia if x is None else x["data"]


class Grupo:
    """Os lançamentos entre dois saldos. `fecha`: eles explicam a diferença? `valor`: o que isso diz de cada um."""

    def __init__(self, de, ys, ate):
        self.de, self.ys, self.ate = de, ys, ate
        self.sem_sinal = [s for s in (de, ate) if s.centavos and s.lado is None]
        self.solta, self.lado, self.fecha = None, None, None
        soltas = [y for y in ys if not y.dito and y.x["valor_centavos"]]
        if len(soltas) > 1:
            return
        self.solta = soltas[0] if soltas else None
        self.certo = sum(y.x["valor_centavos"] for y in ys if y is not self.solta)
        self.fecha, self.lado = self._conta(de.com_sinal, ate.com_sinal)
        # Trocar o sinal de um só dos saldos também explica: a conta passou pelo zero aqui dentro, ou não. Não prova.
        self.outra = any(self._conta(a * de.com_sinal, b * ate.com_sinal)[0] for a, b in self._trocas() if a != b)
        if self.fecha and self.outra and de.centavos and ate.centavos:
            self.fecha = None

    def _trocas(self):
        de, ate = ((1, -1) if s in self.sem_sinal else (1,) for s in (self.de, self.ate))
        return [(a, b) for a in de for b in ate if (a, b) != (1, 1)]

    def _conta(self, de: int, ate: int):
        falta = ate - de - self.certo
        if not self.solta:
            return falta == 0, None
        return abs(falta) == abs(self.solta.x["valor_centavos"]), (1 if falta > 0 else -1)

    def explicado_sem_o_sinal(self) -> bool:
        """Com o sinal escrito em todas as linhas, a conta só não fecha porque o saldo veio sem o dele?"""
        return self.solta is None and any(self._conta(a * self.de.com_sinal, b * self.ate.com_sinal)[0] for a, b in self._trocas())

    def confirma(self):
        """
        O que este grupo diz sobre os saldos sem sinal estarem do lado certo: True, False ou None (nada), e se
        é com certeza. A conta de uma conta negativa, com os saldos sem o menos, fecha do mesmo jeito, ao contrário.
        """
        if self.solta is None or any(s.centavos and s.lado is not None for s in (self.de, self.ate)):
            return (True if self.de.com_sinal != self.ate.com_sinal else None), True
        d = _lado_da_descricao(self.solta.x["descricao"])
        if d is not None:
            return d == self.lado, True
        if self.certo:
            return True, True
        return (self.lado == -1 if _pagou(self.solta.x["descricao"]) else None), False


def _corrente(linhas: list):
    """
    Os grupos entre um saldo e o seguinte, com o que cada um prova. O saldo sem sinal vale como positivo, mas
    só prova o lado de alguém se todos os grupos fecham e nenhuma descrição diz o contrário; e, em cada trecho
    entre dois saldos zerados, se alguma linha confirma. Sem isso, a conta poderia ser negativa.
    """
    grupos, anterior, ys = [], None, []
    for y in linhas:
        if y.x:
            ys.append(y)
        if y.saldo is None:
            continue
        if anterior is not None and ys:
            grupos.append(Grupo(anterior, ys, y.saldo))
        anterior, ys = y.saldo, []
    # O arquivo escreve o menos num saldo, e a conta dele com um saldo sem sinal fecha: sem sinal é positivo.
    escreve = any(g.fecha and g.sem_sinal and any(s.centavos and s.lado == -1 for s in (g.de, g.ate)) for g in grupos)
    if escreve:
        return grupos, True
    trechos, atual = [], []
    for g in grupos:
        if g.fecha is None or not g.de.centavos:
            trechos.append(atual)
            atual = []
        if g.fecha is not None:
            atual.append(g)
    trechos.append(atual)
    votos = [[g.confirma() for g in t if g.fecha and g.sem_sinal] for t in trechos]
    contra = any(g.fecha is False and g.sem_sinal for g in grupos) or any(v is False and (certeza or not any(c and w for w, c in vs)) for vs in votos for v, certeza in vs)
    for t, vs in zip(trechos, votos):
        if contra or not any(v for v, _ in vs):
            for g in t:
                if g.sem_sinal:
                    g.fecha = None if g.fecha or g.explicado_sem_o_sinal() else g.fecha
    return grupos, not contra


def _ordens(linhas: list):
    """
    As ordens possíveis no tempo, a mais provável primeiro. A data diz se o arquivo vai do mais antigo ao mais
    novo ou o contrário; dentro do dia, as linhas podem ir no outro sentido.
    """
    xs = [y for y in linhas if y.x]
    dias, ultimo = [], None
    for y in linhas:
        dia = y.dia or ultimo
        if not dias or dia != ultimo:
            dias.append([])
        dias[-1].append(y)
        ultimo = dia
    abre_antes = lambda d: [y for y in d if y.abre] + [y for y in d if not y.abre]
    direto, reverso = linhas, linhas[::-1]
    if xs and xs[0].dia != xs[-1].dia:
        if xs[0].dia < xs[-1].dia:
            return [direto, [y for d in dias for y in abre_antes(d[::-1])]]
        return [reverso, [y for d in dias[::-1] for y in abre_antes(d)]]
    abre = [i for i, y in enumerate(linhas) if y.abre]
    com = [i for i, y in enumerate(linhas) if y.x]
    if abre and com and (abre[-1] < com[0] or abre[0] > com[-1]):
        return [direto, abre_antes(reverso)] if abre[-1] < com[0] else [reverso, abre_antes(direto)]
    return [direto, reverso]


def _provar(linhas: list, invertido: bool = False):
    """
    Decide o lado de cada lançamento e marca o que ficou sem prova. Devolve o último saldo, na ordem do
    tempo, e se nenhum saldo do arquivo tem sinal. `invertido`: o arquivo tem cara de fatura de cartão, em
    que o negativo é o pagamento; ali o sinal escrito não prova nada.
    """
    xs = [y for y in linhas if y.x]
    for y in xs:
        y.dito = y.dito and not invertido
    lidas = []
    for ordem in _ordens(linhas):
        grupos, vale = _corrente(ordem)
        lado = {id(y): (g.fecha, g.lado if y is g.solta else None) for g in grupos for y in g.ys}
        erros = sum(1 for g in grupos if g.fecha is False) + (0 if vale else len(grupos))
        lidas.append((erros, -sum(1 for g in grupos if g.fecha), ordem, lado, vale))
    melhor = min(lidas, key=lambda o: o[:2])
    rivais = [o for o in lidas if o is not melhor and o[0] <= melhor[0]]
    for y in xs:
        y.fecha, lado = melhor[3].get(id(y), (None, None))
        # Outra ordem explica o arquivo tão bem quanto esta e diz outra coisa desta linha: nenhuma das duas prova.
        if y.fecha and any(o[3].get(id(y)) != (True, lado) for o in rivais):
            y.fecha = None
        if y.fecha and lado:
            y.x["valor_centavos"] = lado * abs(y.x["valor_centavos"])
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
        if y.data_incerta and not y.x["conferir"]:
            y.x["conferir"] = "data_incerta"
    saldos = [y.saldo for y in melhor[2] if y.saldo is not None]
    sem_sinal = any(s.centavos for s in saldos) and all(s.lado is None for s in saldos)
    if not saldos or (saldos[-1].centavos and saldos[-1].lado is None and not melhor[4]):
        return None, sem_sinal
    return saldos[-1].com_sinal, sem_sinal


def _saldo_da_linha(descricao: str):
    """
    None: não é linha de saldo. Senão, "conta" (o saldo naquele ponto), "abre" (o anterior), "outro", ou
    "talvez": fala de saldo, mas pode ser lançamento.
    """
    s = simples(descricao)
    m = SALDO.match(s)
    if not m:
        return "outro" if DISPONIVEL.match(s) else "talvez" if CITA_SALDO.search(s) else None
    resto = m[1].strip()
    # `SALDO DEVEDOR CARTAO`, `SALDO FGTS`: diz de que saldo fala, e não é o da conta.
    return "outro" if not DA_CONTA.match(resto) else "abre" if ABRE.match(resto) else "conta"


def _so_saldo(tipo: str, saldo, dia=None):
    y = Linha(None, True, saldo, dia=dia)
    y.abre = tipo == "abre"
    return y


def _montar(formato, lancamentos, descarte, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "saldo_sem_sinal": False, "lancamentos": lancamentos, "descartadas": descarte.lista()}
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
    """
    O menos é minoria, e ninguém escreve o mais nem D/C. Se alguma descrição diz o contrário do valor, é
    fatura. Se nenhuma diz, só não é quando há saldo ou entrada de conta (`PIX RECEBIDO`), que fatura não tem.
    """
    xs = [y for y in linhas if y.x and y.x["valor_centavos"]]
    menos = [y for y in xs if y.dito]
    if not menos or any(y.x["valor_centavos"] > 0 for y in menos) or len(menos) * 2 >= len(xs):
        return False
    contra = any((lado := _lado_da_descricao(y.x["descricao"])) is not None and lado != (1 if y.x["valor_centavos"] > 0 else -1) for y in xs)
    return contra or not (any(y.saldo for y in linhas) or any(y.x["valor_centavos"] > 0 and DE_CONTA.search(simples(y.x["descricao"])) for y in xs))


def _formato_da_data(datas: list, ingles: bool):
    """
    `(mês antes do dia, se não dá para saber)`. O dia acima de 12 diz a ordem para o arquivo todo. Sem
    nenhum, vale dia e mês; e, com o cabeçalho em inglês, a data fica em dúvida.
    """
    pares = [(int(m[1]), int(m[2])) for m in (re.match(r"\s*(\d{2})[/.\-](\d{2})[/.\-]\d{2}", x) for x in datas) if m]
    dia_antes, mes_antes = any(a > 12 for a, _ in pares), any(b > 12 for _, b in pares)
    if dia_antes and mes_antes:
        return False, True
    return mes_antes, bool(pares) and ingles and not dia_antes and not mes_antes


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
            mes_antes, data_incerta = _formato_da_data([celula(x, "data") for _, x in corpo if x], nomes[onde["data"]] == "date")

            def data_de(x):
                t = celula(x, "data")
                return _data(re.sub(r"^\s*(\d{2})([/.\-])(\d{2})(?=[/.\-]\d{2})", r"\3\2\1", t) if mes_antes else t)

            inteiras = [x for _, x in corpo if x is not None and data_de(x)]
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
                d = data_de(x)
                if d is None:
                    fora.linha("data", n)
                    continue
                descricao = re.sub(r"\s+", " ", celula(x, "descricao")).strip()
                saldo = dinheiro(celula(x, "saldo"))
                e_saldo = _saldo_da_linha(descricao)
                if e_saldo not in (None, "talvez"):
                    fora.linha("saldo", n)
                    if e_saldo != "outro":
                        achadas.append(_so_saldo(e_saldo, saldo or dinheiro(celula(x, "valor")), d))
                    continue
                lida = _valor_da_linha(lambda k: celula(x, k), debito_misto)
                if lida is None:
                    fora.linha("valor", n)
                    continue
                v, dito, duvida = lida
                moeda = celula(x, "moeda").strip().upper()
                if moeda and moeda not in REAL:
                    duvida = "outra_moeda"
                if e_saldo:
                    duvida = duvida or "parece_saldo"
                achadas.append(Linha({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": celula(x, "id").strip()[:100] or None, "conferir": None}, dito, saldo, duvida, data_incerta))
            if any(y.x for y in achadas) or fora.por:
                for n in range(len(linhas_brutas) + 1, len(todas) + 1):
                    fora.linha("limite", n)
                # `data, lançamento, valor`, e mais nada, é a fatura que o banco exporta.
                fatura = bool(FATURA & set(nomes)) or set(nomes) == {"data", "lancamento", "valor"} or (_parece_fatura(achadas) and not any(_lado(celula(x, "sinal")) for x in inteiras))
                saldo, sem_sinal = _provar(achadas, fatura)
                return _montar("csv", [y.x for y in achadas if y.x], fora, saldo_final_centavos=saldo, saldo_sem_sinal=sem_sinal)
    return None


DINHEIRO = r"[-+]?\s?(?:R\$\s*)?[-+]?[\d.]*\d,\d{2}(?!\d)(?:\s*[-+]|\s*(?:CR|DB|C|D)\b)?"
# Mais que isto não é uma linha de extrato, e procurar nela custa caro: o texto é de quem mandou o arquivo.
LINHA_MAXIMA = 400
COM_DATA = re.compile(r"^\s*(\d{2}/\d{2}(?:/\d{2,4})?)\s+(?=\S)")
LINHA = re.compile(rf"^\s*(.*?[^\W\d_].*?)\s+({DINHEIRO})(?:\s+({DINHEIRO}))?\s*$", re.I)
# Tem dinheiro, mesmo se o resto não foi entendido. CNPJ, CPF, data e porcentagem não são dinheiro.
PARECE = re.compile(r"(?<![\d.,/\-])(?:\d[\d.,]*[.,]\d{2}|\d{1,3}(?:\.\d{3})+)(?![\d/\-]|[.,]\d|\s*%)")
# O menos solto entre a descrição e o valor: `JOAO DA SILVA - 150,00`. Pode ser sinal ou só um traço.
SOLTO = re.compile(r"^-\s")
# Linhas que somam ou resumem: depois delas, a data de cima não vale mais.
RESUMO = re.compile(r"^[^a-z0-9]*(?:sub)?tota(?:l|is)\b|^[^a-z0-9]*(?:resumo|limite|encargos|taxas?|juros|cet|iof|lancamentos futuros|(?:creditos|debitos|entradas|saidas)\b)")


def ler_texto(texto: str):
    """
    Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo. As colunas
    de crédito e de débito se perdem no texto: sem sinal escrito, só o saldo diz o lado. O banco que só
    escreve a data na primeira linha do dia deixa as outras com a data de cima, em conferência. Toda linha
    com dinheiro que não vira lançamento é contada nas descartadas.
    """
    t = simples(texto)
    ano = re.search(r"(?:periodo|extrato|de)\D{0,40}\d{2}/\d{2}/(20\d{2})", t) or re.search(r"\b(20\d{2})\b", t)
    achadas, fora, acima = [], Descarte(), None
    for n, linha in enumerate(texto.splitlines(), 1):
        # Um caractere por um: as posições da descrição valem na linha original.
        reta = linha.rstrip().translate(MENOS)
        if len(reta) > LINHA_MAXIMA:
            if PARECE.search(reta):
                fora.linha("formato", n)
            continue
        com = COM_DATA.match(reta)
        inicio = com.end() if com else 0
        m = LINHA.match(reta[inicio:])
        if not m:
            if PARECE.search(reta[inicio:]):
                fora.linha("formato", n)
            continue
        if len(achadas) >= TETO:
            fora.linha("limite", n)
            continue
        descricao = re.sub(r"\s+", " ", linha[inicio + m.start(1) : inicio + m.end(1)]).strip()
        e_saldo = _saldo_da_linha(descricao)
        d = _data(com[1] if com[1].count("/") == 2 else (f"{com[1]}/{ano[1]}" if ano else "")) if com else None
        v, saldo = dinheiro(m[2]), dinheiro(m[3] or "")
        if com and d is None or v is None:
            fora.linha("data" if v else "valor", n)
            continue
        if e_saldo not in (None, "talvez"):
            fora.linha("saldo", n)
            # O resumo do alto da página traz o saldo final antes dos lançamentos.
            if e_saldo == "abre" or (e_saldo == "conta" and (com or acima)):
                achadas.append(_so_saldo(e_saldo, saldo or v, d))
            continue
        if not com:
            if RESUMO.match(simples(descricao)):
                acima = None
            if acima is None:
                fora.linha("data", n)
                continue
        acima = d or acima
        duvida, lado = v.duvida, v.lado
        # `150,00 - 1.000,00`: o traço do meio pode ser de um, do outro, ou de nenhum.
        meio = saldo is not None and re.search(r"\s[-+]$", m[2])
        if SOLTO.match(m[2]) or meio:
            lado = None
        if meio:
            saldo = None
        if OUTRA_MOEDA.search(descricao):
            duvida = "outra_moeda"
        elif re.search(r"\d,\d{2}(?!\d)", descricao):
            # Três valores na linha: não se sabe qual é o do lançamento.
            duvida = "mais_de_um_valor"
        elif e_saldo:
            duvida = duvida or "parece_saldo"
        x = {"data": acima, "descricao": descricao[:300], "valor_centavos": -v.centavos if lado == -1 else v.centavos, "id": None, "conferir": None}
        achadas.append(Linha(x, lado is not None and duvida != "sinal_contraditorio", saldo, duvida, com is None))
    ls = [y.x for y in achadas if y.x]
    if not ls and not fora.por:
        return None
    saldo, sem_sinal = _provar(achadas, _parece_fatura(achadas))
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, fora, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo, saldo_sem_sinal=sem_sinal)
