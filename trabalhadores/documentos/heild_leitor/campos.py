"""Campos do texto: CNPJ e CPF conferidos pelo dígito, competência, datas, valor, código de barras e tipo."""
import re
import unicodedata

MESES = {m: i + 1 for i, m in enumerate("janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro".split())}
MESES.update({m[:3]: n for m, n in list(MESES.items())})

DATA = r"(\d{2})[/.\-](\d{2})[/.\-](\d{4})"
VALOR = r"(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)"


def simples(s: str) -> str:
    """Sem acento e em minúsculas, com o mesmo comprimento por palavra (só para procurar)."""
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c)).lower()


def centavos(s: str) -> int:
    return int(re.sub(r"\D", "", s))


def _digito(numeros: str, pesos) -> int:
    r = sum(int(n) * p for n, p in zip(numeros, pesos)) % 11
    return 0 if r < 2 else 11 - r


def cnpj_valido(n: str) -> bool:
    if len(n) != 14 or len(set(n)) == 1:
        return False
    p = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    return _digito(n[:12], p[1:]) == int(n[12]) and _digito(n[:13], p) == int(n[13])


def cpf_valido(n: str) -> bool:
    if len(n) != 11 or len(set(n)) == 1:
        return False
    return _digito(n[:9], range(10, 1, -1)) == int(n[9]) and _digito(n[:10], range(11, 1, -1)) == int(n[10])


def data_iso(d: str, m: str, a: str):
    import datetime

    try:
        return datetime.date(int(a), int(m), int(d)).isoformat() if 1990 <= int(a) <= 2100 else None
    except ValueError:
        return None


def _unicos(xs, teto=20):
    return list(dict.fromkeys(xs))[:teto]


def _data_perto(t: str, rotulos: str):
    """A primeira data até 60 caracteres depois do rótulo."""
    for m in re.finditer(rf"\b(?:{rotulos})\b[^\d]{{0,60}}{DATA}", t):
        d = data_iso(*m.groups()[-3:])
        if d:
            return d
    return None


def _competencia(t: str):
    rot = r"(?:competencia|periodo de apuracao|periodo apuracao|\bpa\b|mes de referencia|mes/ano|referencia|referente a|ref\.?|folha mensal)"
    m = re.search(rf"{rot}[^\w]{{0,20}}(?:\d{{2}}[/.\-])?(0[1-9]|1[0-2])[/.\-](20\d{{2}})\b", t)
    if m:
        return f"{m[2]}-{m[1]}"
    m = re.search(rf"{rot}[^\w]{{0,20}}([a-z]{{3,9}})\s*(?:/|-|de|\s)\s*(20\d{{2}})\b", t)
    if m and m[1] in MESES:
        return f"{m[2]}-{MESES[m[1]]:02d}"
    return None


def _valor(t: str):
    rotulos = (r"valor total do documento", r"valor total da nota", r"valor l.quido(?: a receber)?", r"l.quido a receber", r"total a (?:pagar|recolher)", r"valor (?:do documento|a pagar|a recolher|total)", r"valor do servico", r"valor")
    for r in rotulos:
        m = re.search(rf"\b{r}\b[^\d]{{0,60}}{VALOR}", t)
        if m:
            return centavos(m[1])
    return None


# (tipo, peso, padrão). Vence quem soma mais; a confiança sobe com a soma.
PISTAS = [
    ("guia", 3, r"documento de arrecadacao"), ("guia", 3, r"\bdarf\b"), ("guia", 3, r"\bdas\b.{0,40}simples nacional|simples nacional.{0,60}arrecadacao"), ("guia", 3, r"guia (?:de recolhimento|do fgts|da previdencia)"), ("guia", 1, r"codigo de barras|pagar ate|data de vencimento"),
    ("holerite", 3, r"recibo de pagamento de sal.rio|demonstrativo de pagamento|\bholerite\b|contracheque"), ("holerite", 1, r"l.quido a receber|sal.rio base|base (?:calc\.? )?(?:inss|fgts)"),
    ("folha", 3, r"folha de pagamento|resumo da folha|folha analitica"),
    ("balancete", 3, r"\bbalancete\b|balanco patrimonial|demonstracao do resultado"), ("balancete", 1, r"saldo anterior.{0,80}debito.{0,40}credito"),
    ("nfse", 3, r"nota fiscal (?:de servicos? )?eletronica|\bnfs-?e\b|\bdanfse\b"), ("nfse", 1, r"tomador do servico|prestador do servico|codigo de verificacao"),
    ("contrato", 3, r"contrato social|alteracao contratual|consolidacao contratual"), ("contrato", 3, r"contrato de (?:prestacao|locacao|trabalho|experiencia)"), ("contrato", 1, r"clausula (?:primeira|1)"),
    ("procuracao", 4, r"\bprocuracao\b.{0,400}(?:outorgante|outorgado|poderes)"),
    ("certidao", 3, r"certidao (?:negativa|positiva)|certificado de regularidade do fgts|certidao de debitos"),
    ("cadastro", 3, r"comprovante de inscricao e de situacao cadastral|cadastro nacional da pessoa juridica"),
    ("extrato", 3, r"extrato (?:de conta|bancario|mensal|consolidado|para simples)"), ("extrato", 1, r"saldo (?:anterior|do dia|final)|lancamentos"),
    ("intimacao", 4, r"termo de intimacao|\bintimacao\b.{0,200}prazo|auto de infracao"),
    ("parecer", 3, r"\bparecer (?:tecnico|contabil|juridico)\b"), ("recibo", 3, r"\brecibo\b.{0,200}(?:recebi|recebemos)"),
]


def tipo_do_texto(t: str):
    t = t[:20_000]
    soma: dict[str, int] = {}
    for tipo, peso, padrao in PISTAS:
        if re.search(padrao, t, re.S):
            soma[tipo] = soma.get(tipo, 0) + peso
    if not soma:
        return None, 0.0
    ordem = sorted(soma.items(), key=lambda x: -x[1])
    melhor, pontos = ordem[0]
    margem = pontos - (ordem[1][1] if len(ordem) > 1 else 0)
    # Uma pista forte sem concorrente já dá 0,85; empate fica abaixo do corte de 0,8.
    c = min(0.97, 0.7 + 0.05 * pontos + 0.03 * margem) if margem >= 2 and pontos >= 3 else min(0.75, 0.3 + 0.1 * pontos)
    return melhor, round(c, 2)


def vazios():
    return {"cnpjs": [], "cpfs": [], "competencia": None, "vencimento": None, "data_emissao": None, "valor_centavos": None, "codigo_barras": None, "numero": None}


def extrair(texto: str):
    t = simples(texto[:200_000])
    corrido = re.sub(r"\s+", " ", t)
    c = vazios()
    c["cnpjs"] = _unicos(n for n in (re.sub(r"\D", "", m) for m in re.findall(r"\b\d{2}\.?\d{3}\.?\d{3}/\d{4}-?\d{2}\b", corrido)) if cnpj_valido(n))
    c["cpfs"] = _unicos(n for n in (re.sub(r"\D", "", m) for m in re.findall(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b", corrido)) if cpf_valido(n))
    c["competencia"] = _competencia(corrido)
    c["vencimento"] = _data_perto(corrido, r"pagar (?:este documento )?ate|data de vencimento|vencimento")
    c["data_emissao"] = _data_perto(corrido, r"data (?:e hora )?(?:da|de) emissao|emitid[oa] em|emissao")
    c["valor_centavos"] = _valor(corrido)
    # Linha digitável: arrecadação (4 blocos de 11 + dígito) ou boleto (47 dígitos).
    m = re.search(r"(?<!\d)8\d{10}[ .\-]*\d(?:[ .\-]*\d{11}[ .\-]*\d){3}(?!\d)", corrido) or re.search(r"(?<!\d)\d{5}\.?\d{5} *\d{5}\.?\d{6} *\d{5}\.?\d{6} *\d *\d{14}(?!\d)", corrido)
    c["codigo_barras"] = re.sub(r"\D", "", m[0]) if m else None
    m = re.search(r"\b(?:numero (?:do documento|da nota)|nota (?:fiscal )?n[o.]*|documento n[o.]*)\s*:?\s*([\d][\d.\-/]{2,40})", corrido)
    c["numero"] = m[1].strip(".-/") if m else None
    tipo, confianca = tipo_do_texto(corrido)
    return c, tipo, confianca
