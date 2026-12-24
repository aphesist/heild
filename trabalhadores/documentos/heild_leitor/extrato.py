"""
Leitor de extrato bancário: OFX (SGML 1.x e XML 2.x), CSV e texto de PDF. Valores sempre em centavos.

Um lançamento só sai sem marca (`conferir`) quando o arquivo PROVA o lado dele: sinal escrito, D ou C,
coluna própria de crédito e de débito, ou a conta do saldo corrente fechando. Quatro regras valem sempre:

1. A descrição nunca prova o lado de um lançamento, só levanta dúvida.
2. O saldo sem sinal só está provado como positivo ou negativo por conta (um sinal escrito, ou os totais de
   débito e de crédito do rodapé batendo com as somas) ou por duas testemunhas que são a descrição inteira, uma
   de cada lado (`PIX ENVIADO` e `TED RECEBIDA`), sem nenhuma descrição que diga o contrário.
3. Linha com dinheiro que não virou lançamento é contada e, no meio do extrato, deixa lacuna: o trecho entre os
   dois saldos vizinhos não prova nada. Só o cabeçalho e o rodapé, e o valor zero, não deixam.
4. A data curta (`05/01`) só está provada quando cai num ano só do período que o extrato declara.
"""
import csv
import datetime
import re
from decimal import ROUND_HALF_UP, Decimal

from .campos import MESES, data_iso, simples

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


# O que a descrição sugere do lado. Só levanta dúvida. `crédito` e `débito` ficam de fora: `PAGTO CARTAO DE
# CREDITO` sai e `CIELO VENDAS DEBITO` entra. `pagamento` e `boleto` só contam no começo: `LIQUIDACAO BOLETO` entra.
SAIU = re.compile(r"\b(?:enviad[oa]s?|efetuad[oa]s?|saques?|tarifas?|iof|darf|gps|gare|iptu|ipva)\b|^\W*(?:compras?|pag(?:amen)?tos?|pgtos?|boletos?)\b")
ENTROU = re.compile(r"\b(?:recebid[oa]s?|recebimentos?|depositos?|rendimentos?|resgates?)\b")
DESFEZ = re.compile(r"\b(?:est|estorn\w*|estor|dev|devol\w*|canc|cancel\w*|reemb\w*|ressarc\w*|restitu\w*|revers\w*|bonific\w*|isen\w*|ajustes?|regulariz\w*|recusad\w*|rejeitad\w*)\b")
# As expressões fechadas: no começo da descrição, dizem o lado. Contra o lado que o arquivo provou, marcam a linha.
MANDOU = re.compile(r"^\W*(?:(?:pix|ted|doc|tef|transf(?:erencia)?\.?)(?: pix| ted| doc)? enviad[oa]|tarifa|iof|darf)\b")
RECEBEU = re.compile(r"^\W*(?:pix|ted|doc|tef|transf(?:erencia)?\.?)(?: pix| ted| doc)? recebid[oa]\b")
# As testemunhas do saldo sem sinal: a descrição INTEIRA é a expressão, fora o número do documento.
TESTEMUNHA = re.compile(r"^\W*(?:pix|ted|doc|tef|transf(?:erencia)?\.?)(?: pix| ted| doc)? (?:(enviad[oa])|recebid[oa])[\W\d]*$")
# Só levantam dúvida, e só sobre o saldo sem sinal: o juro da aplicação entra.
COBRA = re.compile(r"\b(?:tar|juros|encargos?|parcelas?)\b(?!.*(?:aplic|invest|poup|capital|rend))")
# Entrada que só existe em conta corrente. `crédito` fica de fora: a fatura cobra "crédito rotativo".
DE_CONTA = re.compile(r"\b(?:recebid[oa]s?|depositos?|salario|rendimentos?|resgates?)\b")


def _lado_da_descricao(s: str):
    """O lado que a descrição sugere, para levantar dúvida: -1, 1 ou None."""
    s = simples(s)
    saiu, entrou = bool(SAIU.search(s)), bool(ENTROU.search(s))
    if saiu == entrou or DESFEZ.search(s):
        return None
    return -1 if saiu else 1


def _lado_fechado(s: str):
    """O lado que uma expressão fechada diz no começo da descrição, se o resto não a contradiz: -1, 1 ou None."""
    s = simples(s)
    if _lado_da_descricao(s) is None:
        return None
    # `TARIFA CREDITADA`, `PIX RECEBIDO DEBITADO`: o resto diz o contrário do começo.
    if MANDOU.match(s) and not re.search(r"\bcred|\bentrada", s):
        return -1
    return 1 if RECEBEU.match(s) and not re.search(r"\bdeb|\bsaida", s) else None


def _voto(s: str):
    """`(lado, se é testemunha)` da descrição sobre o saldo sem sinal. Sem lado, ela não diz nada."""
    s = simples(s)
    m = TESTEMUNHA.match(s)
    if m:
        return (-1 if m[1] else 1), True
    lado = _lado_da_descricao(s)
    return (-1 if lado is None and COBRA.search(s) and not DESFEZ.search(s) else lado), False


# A linha que diz o saldo não é lançamento: `SALDO ANTERIOR`, `S A L D O`, `SLD ANT`, `C/C SALDO`, `(=) Saldo`.
SALDO = re.compile(
    r"^[^a-z0-9]*(?:(?:c/c|cc|conta(?: corrente)?|transp(?:orte|\.)?(?: d[eo])?|valor(?: d[eo])?|vlr\.?(?: d[eo])?)\s+)?"
    r"(?:s\s*a\s*l\s*d\s*o\s*s?(?![a-z])|saldo(?=anterior|inicial|final|atual|do|em|dia|total|disp|bloq)|(?:sdo|sld|sald)\b\.?|sd\b\.?(?=\s*(?:ant|inic|fin|atual|dia|do dia|em|disp|bloq)))\s*(.*)$"
)
# A linha que soma: `TOTAL DE DEBITOS`, `SUBTOTAL`, `CREDITOS DO PERIODO`. Com data ou sem, não é lançamento.
SOMA = re.compile(
    r"^[^a-z0-9]*(?:(?:valor |vlr\.? )?(?:sub\W?)?(?:tota(?:l|is)|tot)\b\.?\s*(?:$|[^a-z0-9\s]|(?:d[eoa]s?|n[oa]|em|geral|ger|parcial|bruto|liquido|deb\w*|cred\w*|entradas?|saidas?|lanc\w*|mov\w*|periodo|dia|mes|\d)\b)"
    r"|(?:somas?|somatorio|resumo|acumulado|totaliza\w*)\b"
    r"|(?:total |qtde?\.? |quantidade )?(?:d[eo]s? )?(?:creditos|debitos|entradas|saidas|lancamentos|movimentacao|movimento)(?:\s*[:=]?$|\s+(?:totais|total|acumulad\w*|(?:d?[eno][oa]?s? )?(?:dia|periodo|mes)\b)))"
)
# As palavras de um total, de um saldo ou de um limite. A linha que só tem destas não é lançamento; a que tem
# outra (`RESUMO CONTAB LTDA`, `LIMITE EXCEDIDO TARIFA`) pode ser, e não some como se fosse certo que não.
DE_RESUMO = re.compile(
    r"\b(?:sub(?:tota(?:l|is))?|tota(?:l|is)|tot|somas?|somatorio|resumo|acumulad\w*|totaliza\w*|geral|ger|parcial|bruto|liquido|quantidade|qtde?|valor|vlr|deb(?:itos?|s)?|cred(?:itos?|s)?|entradas?|saidas?|lanc(?:amentos?|tos?)?"
    r"|moviment(?:o|os|acao)|mov|periodo|data|dia|mes|ano|conta|corrente|extrato|c/c|cc|saldos?|sdo|sld|sald|sd|disp(?:on(?:ivel|iveis)?)?|limite|bloq\w*|judicial|automatic\w*|transp\w*|cheque|especial|aplic\w*|invest\w*|poup\w*|contratad\w*|utilizad\w*|usad\w*|vinculad\w*"
    r"|devedor|credor|medio|anterior|ant|atual|inicial|inic?|final|fin|para|saque|com|sem|mais|em|n[oa]s?|d[eoa]s?|ate|aos?|e|a|o|c|d|r|" + "|".join(MESES) + r")\b"
)
CITA_SOMA = re.compile(r"\b(?:sub\W?)?tota(?:l|is)\b")
# A soma do mês escrita como se fosse lançamento: `IOF ACUMULADO NO MES`, `TARIFAS PAGAS NO MES`.
ACUMULA = re.compile(r"\bacumulad[oa]s?\b|\b(?:n[oa]|do) (?:mes|periodo|ano)\b|\bmensal\b|^[^a-z0-9]*(?:provisao|cet|rendimento bruto)\b")
# O título de uma parte do extrato que ainda não aconteceu, e o que devolve a leitura ao que aconteceu.
FUTUROS = re.compile(r"^[^a-z0-9]*(?:(?:proxim[oa]s|futur[oa]s|previs(?:ao|oes)(?: d[eo]s?)?)\s+)?(?:(?:lancamentos|debitos|creditos|transacoes|movimentac(?:ao|oes)|movimentos|pagamentos|compromissos|agendamentos)\W+(?:e \w+ )?(?:futur|previst|agendad|program|provision|pendent|a vencer|a debitar|a creditar|a realizar|a efetivar|n[ao]o (?:efetiv|realiz))\w*|agendamentos\W*$)")
PROXIMOS = re.compile(r"^[^a-z0-9]*(?:proxim[oa]s|futur[oa]s|previsao d[eo]s?)\s+(?:lancamentos|debitos|creditos|moviment\w+|pagamentos)\b")
REALIZADOS = re.compile(r"^[^a-z0-9]*(?:lancamentos?|transac(?:ao|oes)|moviment\w+)\s+(?:(?:ja )?(?:realizad|efetivad|efetuad|confirmad)\w*|(?:d|n)o (?:periodo|mes)\b)")
# Diz quanto há para usar, e não quanto há na conta.
DISPONIVEL = re.compile(r"^[^a-z0-9]*(?:(?:valor|vlr\.?|total)\s+)?disp(?:on(?:ivel|iveis)?)?\b|^[^a-z0-9]*limite\b")
# Tem cara de saldo em outro lugar da frase (`PAGTO SALDO DEVEDOR`): pode ser lançamento, e vai para conferência.
CITA_SALDO = re.compile(r"\b(?:saldos?|sdo|sld|sald|disponivel)\b")
# O saldo da conta naquele ponto. O bloqueado, o disponível com limite e o aplicado são outra coisa.
DA_CONTA = re.compile(r"^(?:|(?:s\s*)?(?:ant(?:erior)?|inic(?:ial)?|fin(?:al)?|atual|do dia|dia|do periodo|no dia|em|na data|em conta|em c/c|da conta|conta|transportado|a transportar)\b(?!.*(?:bloq|disp|limite|aplic|invest|poup)).*|[^a-z]*)$")
ABRE = re.compile(r"(?:s\s*)?(?:ant(?:erior)?|inic(?:ial)?)\b")


# O valor da linha não é certo: ela não prova nada sobre os saldos em volta.
DO_VALOR = ("mais_de_um_valor", "outra_moeda", "credito_e_debito")
# Ela pode ter perdido o milhar (`1. 234,56`). Sozinha entre dois saldos, a conta ainda diz se o valor é aquele.
DE_VALOR = (*DO_VALOR, "leitura_incerta")


class Linha:
    """Uma linha do extrato, na ordem do arquivo: um lançamento, ou só um saldo (`x` None)."""

    def __init__(self, x, dito: bool, saldo=None, duvida=None, data_incerta=False, dia=None):
        # `dito`: o arquivo escreve o lado desta linha. `duvida`: o que já se sabe que está errado nela.
        # `saldo`: o `Dinheiro` do saldo depois dela, com o sinal que o arquivo escreveu, ou None.
        # `abre`: é o saldo de antes do primeiro lançamento.
        self.x, self.dito, self.duvida, self.fecha, self.abre = x, dito, duvida, None, False
        self.saldo = saldo if saldo and not saldo.duvida else None
        # `perdida`: linha com dinheiro que não virou lançamento. O que vem antes dela não é o fim do extrato.
        # `rodape`: tem nome de total, saldo ou limite. Fora do corpo do extrato, é cabeçalho ou rodapé, e sai.
        # `nome`: o mesmo nome, mas com valor e saldo ao lado: é lançamento se a conta fecha (`_assentar`).
        # `sem_data`: a data dela é a de uma linha de cima.
        # `turva`: o saldo dela não vale, e o trecho em que está não prova nada.
        self.perdida, self.rodape, self.nome, self.turva, self.n, self.sem_data = x is None and saldo is None, False, None, False, 0, False
        # Rodapé com a data do último lançamento: com as linhas do dia no outro sentido, ele fica no meio da conta.
        self.fim = False
        # `resto`: a linha tem um valor só, e antes dele sobrou um número (`40776`, `1.050,0OC`), que pode ser o valor
        # estragado, com o saldo no lugar dele. `inteira`: o valor em centavos, se o fim da descrição for o milhar dele
        # (`1. 234,56`). `de_lado`: o valor traz o D/C ou o mais (só o menos não basta: ali o crédito vem sem nada).
        # `incerta`: vale um desses dois, e a conta precisa testar, seja qual for a dúvida que a linha já tinha.
        self.resto, self.estragado, self.inteira, self.incerta = None, False, None, False
        self.de_lado = False
        # `talvez`: o número em que acaba a linha sem valor (`TARIFA 20000`): o documento, ou o valor sem a vírgula.
        self.talvez = None
        self.data_incerta, self.dia = data_incerta, dia if x is None else x["data"]


class Grupo:
    """
    Os lançamentos entre dois saldos. `fecha`: eles explicam a diferença? True: a conta prova cada um deles, com o valor
    como foi lido; None: não prova nada. `lado`: o das linhas sem sinal escrito.
    """

    def __init__(self, de, ys, ate, talvez=(), menos: int = 0):
        # `menos`: em quantas linhas o arquivo escreve o menos. Nele a linha sem sinal é entrada, e a conta só o confirma.
        self.de, self.ys, self.ate = de, ys, ate
        self.sem_sinal = [s for s in (de, ate) if s.centavos and s.lado is None]
        # Antes deste grupo faltou uma linha: o que vem de lá não prova nada aqui.
        self.rompe = False
        # Com várias linhas sem sinal, a conta só prova que são todas do mesmo lado: ali a soma é a maior que existe (ou
        # a menor), e trocar o lado de qualquer uma a muda. Umas de um lado e outras do outro, não há como saber quais.
        self.soltas = [y for y in ys if not y.dito and y.x["valor_centavos"]]
        self.solta = self.soltas[0] if len(self.soltas) == 1 else None
        self.ids = {id(y) for y in self.soltas}
        self.certo = sum(y.x["valor_centavos"] for y in ys if y.dito)
        self.juntas = sum(abs(y.x["valor_centavos"]) for y in self.soltas)
        # O arquivo escreve o menos: a linha sem ele é entrada. Se a conta só fecha com ela saindo, ou o menos se perdeu, ou
        # outro valor é que está errado, e não dá para saber qual.
        self.so_o_menos = bool(self.soltas) and menos > 0
        self.fecha, self.lado = self._conta(de.com_sinal, ate.com_sinal)
        # Trocar o sinal de um só dos saldos também explica: a conta passou pelo zero aqui dentro, ou não. Não prova.
        self.outra = any(self._conta(a * de.com_sinal, b * ate.com_sinal)[0] for a, b in self._trocas() if a != b)
        # O valor zero é o que não se leu.
        zero = any(not y.x["valor_centavos"] for y in ys)
        self.turva = zero or any(y.turva or y.duvida in DO_VALOR for y in ys)
        duvidosas = [y for y in ys if y.duvida in DE_VALOR or y.incerta]
        sem_modelo = zero or any(y.duvida in DO_VALOR or (y.resto is None and y.inteira is None) for y in duvidosas)
        outra_leitura = contagia = False
        # Com o lado de todas escrito, a conta que fecha como foi lida prova todas, também a que tinha dúvida: para o erro
        # de uma não aparecer, outra teria de errar o mesmo tanto.
        if not self.fecha or (self.soltas and not self.so_o_menos):
            # Já a linha sem sinal pode trocar de lado para esconder o erro da vizinha. Quando se sabe de que jeito a
            # vizinha pode estar errada, a conta testa: só fica em dúvida se assim ela também fecha.
            outra_leitura = not sem_modelo and bool(duvidosas) and (self._com_o_milhar() or self._com_o_saldo_no_lugar())
            # O lado que a conta dá a elas seria o outro, se um desses números for um lançamento sem a vírgula.
            pelo_outro = bool(self.soltas) and any(re.fullmatch("".join(c if c.isdigit() else r"\d" for c in t), str(2 * self.juntas)) for t in talvez)
            contagia = bool(self.soltas) and ((len(ys) > 1 and (sem_modelo or outra_leitura)) or pelo_outro or any(y.turva for y in ys))
        # Fecha com os valores e os sinais como foram lidos, ainda que não diga o lado de quem veio sem sinal.
        self.como_lido = bool(self.fecha) and not zero and not contagia
        # Várias linhas sem sinal, umas de cada lado: a conta não fecha, e isso não é erro. Se de lado nenhum ela fecha, é.
        mistas = not self.fecha and len(self.soltas) > 1 and not self.so_o_menos and self._de_algum_lado()
        # E não fechar também não é erro desta ordem, se o valor é que pode estar mal lido: ela está desculpada.
        self.desculpada = not self.fecha and not mistas and not zero and (self.turva or sem_modelo or outra_leitura)
        if (self.fecha and self.outra and de.centavos and ate.centavos) or (not self.fecha and (self.turva or sem_modelo or outra_leitura)) or contagia or zero or mistas:
            self.fecha = None

    def _de_algum_lado(self) -> bool:
        """Com alguma escolha de lado para cada linha sem sinal, a conta fecha?"""
        somas = {self.certo}
        for y in self.soltas:
            v = y.x["valor_centavos"]
            somas = {a + b for a in somas for b in (v, -v)}
            if len(somas) > 5_000:
                return True
        return any(b * self.ate.com_sinal - a * self.de.com_sinal in somas for a, b in [(1, 1), *self._trocas()])

    def _com_o_milhar(self) -> bool:
        """A conta também fecha se uma ou mais linhas tiverem o milhar que ficou na descrição?"""
        somas = {(0, False)}
        for y in self.ys:
            v = y.x["valor_centavos"]
            sinais = (1, -1) if id(y) in self.ids or not v else (1 if v > 0 else -1,)
            opcoes = [(s * abs(v), False) for s in sinais] + [(s * i, True) for s in sinais for i in y.inteira or ()]
            somas = {(a + v, m or n) for a, m in somas for v, n in opcoes}
            if len(somas) > 5_000:
                return True
        return any((s.com_sinal * b - r.com_sinal * a, True) in somas for r, s in ((self.de, self.ate),) for a, b in [(1, 1), *self._trocas()])

    def _com_o_saldo_no_lugar(self) -> bool:
        """
        Alguma linha tem no lugar do valor o saldo depois dela? Ou o que sobrou na descrição é a diferença até ele,
        ou dali em diante a conta fecha com ele. Basta achar a primeira: até ela, as outras estão certas.
        """
        for i, y in enumerate(self.ys):
            if y.resto is None or not y.incerta:
                continue
            v, antes, depois = y.x["valor_centavos"], self.ys[:i], self.ys[i + 1 :]
            for saldo in {v} if y.dito else {v, -v}:
                if not self.fecha and any(saldo + x == self.ate.com_sinal * b for x in self._somas(depois) for b in ((1, -1) if self.ate in self.sem_sinal else (1,))):
                    return True
                for a in (1, -1) if self.de in self.sem_sinal else (1,):
                    if any(self.de.com_sinal * a + x and y.resto.fullmatch(str(abs(saldo - self.de.com_sinal * a - x)).zfill(3)) for x in self._somas(antes)):
                        return True
        return False

    def _somas(self, ys: list) -> set:
        certo, juntas = (sum(abs(y.x["valor_centavos"]) if solta else y.x["valor_centavos"] for y in ys if (id(y) in self.ids) == solta) for solta in (False, True))
        return {certo + juntas, certo - juntas}

    def _trocas(self):
        de, ate = ((1, -1) if s in self.sem_sinal else (1,) for s in (self.de, self.ate))
        return [(a, b) for a in de for b in ate if (a, b) != (1, 1)]

    def _conta(self, de: int, ate: int):
        falta = ate - de - self.certo
        return falta == self.juntas if self.so_o_menos else abs(falta) == self.juntas, None if not self.soltas else 1 if falta > 0 else -1

    def explicado_sem_o_sinal(self) -> bool:
        """A conta só não fecha porque o saldo veio sem o sinal dele?"""
        return any(self._conta(a * self.de.com_sinal, b * self.ate.com_sinal)[0] for a, b in self._trocas())

    def confirma(self):
        """
        O que este grupo diz sobre os saldos sem sinal serem positivos: "conta", "contra", "mandou", "recebeu" ou
        None (nada). A conta de uma conta negativa, com os saldos sem o menos, fecha do mesmo jeito, ao contrário.
        "conta" é a prova da aritmética: há um sinal escrito, e ao contrário ela não fecha. "mandou" e "recebeu"
        são as testemunhas de cada lado; uma só não prova.
        """
        if self.turva:
            return None
        if any(s.centavos and s.lado is not None for s in (self.de, self.ate)):
            return "conta" if self.de.com_sinal != self.ate.com_sinal else None
        fecha, lado = self._conta(-self.de.com_sinal, -self.ate.com_sinal)
        if not fecha:
            return "conta"
        voto, inteira = _voto(self.solta.x["descricao"]) if self.solta else (None, False)
        # Se ao contrário a linha fica do mesmo lado, ela não diz nada do saldo.
        if voto is None or lado == self.lado:
            return None
        return "contra" if voto != self.lado else ("mandou" if voto < 0 else "recebeu") if inteira else None


def _sinais(grupos: list) -> tuple:
    """
    De que lado estão os saldos sem sinal? Cada um vale por positivo ou por negativo, e o mesmo saldo não pode ser um
    para a linha de cima e outro para a de baixo. Vale a leitura em que menos grupos deixam de fechar. Devolve quantos
    são esses e, para cada grupo: se ele fecha em toda leitura que empata em primeiro; se todas elas dizem que os dois
    saldos dele são positivos; e quantos grupos a mais deixariam de fechar se um deles não fosse.
    """
    nada = float("inf")
    pares = [(a, b) for a in (1, -1) for b in (1, -1)]

    def preco(g, a, b):
        if any(x < 0 and s not in g.sem_sinal and s.centavos for x, s in ((a, g.de), (b, g.ate))):
            return nada
        # O grupo que não diz nada não escolhe a leitura.
        return 0 if g.fecha is None or g.turva else int(not g._conta(a * g.de.com_sinal, b * g.ate.com_sinal)[0])

    # O saldo de onde um grupo sai é o mesmo em que o de antes chegou, salvo se faltou uma linha ali.
    junto = [not g.rompe and f.ate.centavos == g.de.centavos for f, g in zip(grupos, grupos[1:])]
    precos = [{(a, b): preco(g, a, b) for a, b in pares} for g in grupos]
    passa = lambda x, liga: x if liga else dict.fromkeys(x, min(x.values()))
    ida, volta = [{1: 0, -1: 0}], [{1: 0, -1: 0}]
    for i, c in enumerate(precos[:-1]):
        ida.append(passa({b: min(ida[-1][a] + c[a, b] for a in (1, -1)) for b in (1, -1)}, junto[i]))
    for i in range(len(grupos) - 1, 0, -1):
        volta.insert(0, passa({a: min(precos[i][a, b] + volta[0][b] for b in (1, -1)) for a in (1, -1)}, junto[i - 1]))
    menor, saida = 0, []
    for g, c, x, y in zip(grupos, precos, ida, volta):
        soma = {(a, b): x[a] + c[a, b] + y[b] for a, b in pares}
        menor = min(soma.values())
        melhores = [p for p, v in soma.items() if v == menor]
        fecha = all(g._conta(a * g.de.com_sinal, b * g.ate.com_sinal)[0] for a, b in melhores)
        # O zero não tem lado: o outro sinal dele é a mesma leitura.
        outras = [v for (a, b), v in soma.items() if a * g.de.centavos < 0 or b * g.ate.centavos < 0]
        positivos = not any(a * g.de.centavos < 0 or b * g.ate.centavos < 0 for a, b in melhores)
        saida.append((fecha, positivos, min(outras, default=nada) - menor if positivos else soma[1, 1] - menor))
    return menor, saida


def _corrente(linhas: list):
    """
    Os grupos entre um saldo e o seguinte, com o que cada um prova. O saldo sem sinal vale como positivo, mas só prova
    alguém se a aritmética do extrato confirma, ou se há uma testemunha de cada lado, todos os grupos fecham e nenhuma
    descrição do arquivo diz o contrário. Sem isso, a conta poderia ser negativa.
    O grupo que não fecha com os valores e os sinais como foram lidos não prova ninguém, e não tira a prova dos outros.
    Devolve também os saldos provados, quantos grupos não fecham, se alguma descrição contradiz a leitura, as linhas que a
    conta fecha como foram lidas, as que ela só fecha se os saldos do extrato forem negativos, e quantos grupos ela explica.
    """
    grupos, anterior, ys, saltos, perdeu, rompe = [], None, [], 0, False, False
    talvez = []
    # O menos de uma linha em dúvida pode ser sujeira: um ou dois não dizem que o arquivo o escreve.
    com_menos = [not y.duvida and not y.turva for y in linhas if y.x and y.dito and y.x["valor_centavos"] < 0]
    menos = len(com_menos) if any(com_menos) or len(com_menos) > 2 else 0
    for y in linhas:
        if y.talvez:
            talvez.append(y.talvez)
        if y.x:
            ys.append(y)
        perdeu = perdeu or y.perdida
        if y.saldo is None:
            continue
        if anterior is not None and ys:
            g = Grupo(anterior, ys, y.saldo, talvez, menos)
            # Falta uma linha aqui no meio: fechar pode ser coincidência, e não fechar não é erro. Não prova nada.
            if perdeu:
                g.fecha, g.como_lido = None, False
            g.rompe, rompe = rompe, False
            grupos.append(g)
        elif anterior is not None and perdeu:
            # Só a linha perdida entre estes dois saldos: a conta pode ter passado pelo zero nela.
            rompe = True
        elif anterior is not None and anterior.centavos != y.saldo.centavos:
            # O saldo mudou sem nenhum lançamento: esta ordem não é a do tempo.
            saltos += 1
        anterior, ys, perdeu, talvez = y.saldo, [], False, []
    # O arquivo escreve o menos num saldo, e a conta dele com um saldo sem sinal fecha: sem sinal é positivo.
    if any(g.fecha and g.sem_sinal and any(s.centavos and s.lado == -1 for s in (g.de, g.ate)) for g in grupos):
        erros = saltos + sum(1 for g in grupos if g.fecha is False)
        return grupos, {id(y.saldo) for y in linhas if y.saldo}, erros, False, {id(y) for g in grupos if g.como_lido for y in g.ys}, set(), sum(1 for g in grupos if g.fecha)
    faltam, sinais = _sinais(grupos) if grupos else (0, [])
    explica = sum(1 for g, (fecha, _, _) in zip(grupos, sinais) if g.fecha is not None and fecha)
    provados = {id(y.saldo) for y in linhas if y.saldo and (not y.saldo.centavos or y.saldo.lado is not None)}
    trechos, atual = [], []
    for g in grupos:
        if g.fecha is None or g.turva or g.rompe or not g.de.centavos:
            trechos.append(atual)
            atual = []
        if g.fecha is not None:
            atual.append(g)
    trechos.append(atual)
    votos = [[g.confirma() for g in t if g.fecha and g.sem_sinal] for t in trechos]
    nao_fecha = any(g.fecha is False and g.sem_sinal for g in grupos)
    contra = nao_fecha or any("contra" in vs and "conta" not in vs for vs in votos)
    por_testemunha = {id(g) for t, vs in zip(trechos, votos) for g in t if {"mandou", "recebeu"} <= set(vs) and not contra}
    limpas, negativas = set(), set()
    for g, (fecha, positivos, folga) in zip(grupos, sinais):
        if g.fecha is None:
            limpas |= {id(y) for y in g.ys if g.como_lido}
            continue
        # Com algum grupo que não fecha, um lugar só não basta para dizer o lado de quem veio sem sinal: pode ser ele o
        # errado. Quem tem o sinal escrito, ou está num arquivo que escreve o menos, não muda de lado com o saldo.
        provado = not g.sem_sinal or (positivos and folga >= (2 if faltam and g.soltas and not g.so_o_menos else 1)) or id(g) in por_testemunha
        # Já a linha com o sinal escrito fecha como foi lida, e basta que nenhuma outra leitura do extrato seja tão boa.
        if g.fecha and (provado or positivos):
            limpas |= {id(y) for y in g.ys}
        if provado:
            provados |= {id(g.de), id(g.ate)}
        elif not g.fecha and not g.soltas and fecha and folga >= 2:
            # Só fecha com os saldos negativos, e o extrato todo é assim. Não prova a linha, mas também não a desmente.
            negativas |= {id(y) for y in g.ys}
            g.fecha = None
        elif g.fecha or g.soltas:
            g.fecha = None
    # Dois saldos seguidos e iguais, sem lançamento no meio (o da linha e o do dia), são o mesmo saldo.
    for ys in (linhas, linhas[::-1]):
        visto = None
        for y in ys:
            if y.x:
                visto = None
            if y.saldo is not None:
                if visto and visto.centavos == y.saldo.centavos and id(visto) in provados and y.saldo.lado is None:
                    provados.add(id(y.saldo))
                visto = y.saldo
    return grupos, provados, saltos + faltam, contra, limpas, negativas, explica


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
    cruzada = lambda ds: [_lacuna(y.dia, True) if y.fim else y for d in ds for y in abre_antes(d)]
    # Num dia só de lançamentos, a data das linhas de saldo ainda diz o sentido.
    datadas = xs if xs and xs[0].dia != xs[-1].dia else [y for y in linhas if y.dia]
    if datadas and datadas[0].dia != datadas[-1].dia:
        if datadas[0].dia < datadas[-1].dia:
            return [direto, cruzada(d[::-1] for d in dias)]
        return [reverso, cruzada(dias[::-1])]
    abre = [i for i, y in enumerate(linhas) if y.abre]
    com = [i for i, y in enumerate(linhas) if y.x]
    if abre and com and (abre[-1] < com[0] or abre[0] > com[-1]):
        return [direto, abre_antes(reverso)] if abre[-1] < com[0] else [reverso, abre_antes(direto)]
    return [direto, reverso]


def _pelos_totais(linhas: list, totais: list):
    """
    Os totais de débito e de crédito do rodapé dizem de que lado está o saldo sem sinal: com ele positivo, ou
    com ele negativo, as somas dos lançamentos batem com os dois. Só vale se batem de um jeito e do outro não, e
    se todo lançamento está entre dois saldos que fecham. Aí o sinal fica escrito nos saldos.
    """
    sem = [y.saldo for y in linhas if y.saldo and y.saldo.centavos and y.saldo.lado is None]
    por_lado = [{v for l, v in totais if l == lado} for lado in (-1, 1)]
    if not sem or any(len(vs) != 1 for vs in por_lado):
        return
    alvo, xs, bate = (min(por_lado[0]), min(por_lado[1])), [y for y in linhas if y.x], []
    for sinal in (1, -1):
        for x in sem:
            x.lado = sinal
        for ordem in _ordens(linhas):
            grupos = _corrente(ordem)[0]
            lados = {id(y): (g.lado if id(y) in g.ids else 1 if y.x["valor_centavos"] >= 0 else -1) for g in grupos if g.fecha for y in g.ys}
            if len(lados) == len(xs) and tuple(sum(abs(y.x["valor_centavos"]) for y in xs if lados[id(y)] == l) for l in (-1, 1)) == alvo:
                bate.append(sinal)
                break
    for x in sem:
        x.lado = bate[0] if len(bate) == 1 else None


def _provar(linhas: list, invertido: bool = False, totais=(), imagem: bool = False):
    """
    Decide o lado de cada lançamento e marca o que ficou sem prova. Devolve o último saldo, na ordem do
    tempo, se nenhum saldo do arquivo tem sinal, se o extrato inteiro confere e quantos lançamentos não têm conta. `invertido`: o arquivo tem cara de fatura de cartão, em
    que o negativo é o pagamento; ali o sinal escrito não prova nada. `imagem`: o texto veio de OCR, que troca
    algarismo e perde sinal; só a conta prova.
    """
    xs = [y for y in linhas if y.x]
    for y in xs:
        y.dito = y.dito and not invertido
    _pelos_totais(linhas, list(totais))
    lidas = []
    for ordem in _ordens(linhas):
        grupos, provados, erros, contra, limpas, negativas, explica = _corrente(ordem)
        lado = {id(y): (g.fecha, g.lado if id(y) in g.ids else None) for g in grupos for y in g.ys}
        fecham = {id(s) for g in grupos if g.fecha for s in (g.de, g.ate)}
        # O saldo final é o de depois do último lançamento. O último saldo escrito, com lançamento depois, não é.
        ultima = next((y for y in reversed(ordem) if y.x or y.perdida or y.saldo is not None), None)
        nao_fecham = {id(g.ate) for g in grupos if g.fecha is False}
        # O último saldo mudou sem lançamento nenhum: a linha que o explicaria não foi lida.
        finais = [y for y in ordem if y.x or y.saldo is not None][-2:]
        if len(finais) == 2 and not finais[1].x and finais[0].saldo is not None and finais[0].saldo.com_sinal != finais[1].saldo.com_sinal:
            nao_fecham.add(id(finais[1].saldo))
        vale = ultima and ultima.saldo and id(ultima.saldo) not in nao_fecham and not ultima.abre and not ultima.turva and id(ultima.saldo) in provados and (not imagem or id(ultima.saldo) in fecham)
        lidas.append((erros, contra, -explica, lado, ultima.saldo.com_sinal if vale else None, limpas, ordem, [y for g in grupos for y in g.ys], sum(1 for g in grupos if g.desculpada), negativas))
    melhor = min(lidas, key=lambda o: o[:3])
    # Rival é a ordem em que a conta fecha tão bem quanto nesta, mesmo que a descrição a contradiga. A que só não
    # erra porque uma linha em dúvida a desculpa não é, se esta fecha ali: com o lado escrito, basta um lugar; sem ele, dois.
    # E é rival a que fecha em mais lugares, ainda que erre em algum: não errar por não provar nada não é vantagem.
    basta = 1 if melhor[5] else 2
    rivais = [o for o in lidas if o is not melhor and ((o[0] <= melhor[0] and (o[8] - melhor[8] < basta or o[2] <= melhor[2])) or o[2] < melhor[2])]
    for y in xs:
        y.fecha, lado = melhor[3].get(id(y), (None, None))
        # Outra ordem explica o arquivo tão bem quanto esta e diz outra coisa desta linha: nenhuma das duas prova.
        if y.fecha and any(o[3].get(id(y)) != (True, lado) for o in rivais):
            y.fecha = None
        if y.fecha and lado:
            y.x["valor_centavos"] = lado * abs(y.x["valor_centavos"])
    # Entre dois saldos, quem diz se o valor está certo é a conta, e só ela. Fora deles, a cara da linha.
    sem_prova = {id(y) for o in (melhor, *rivais) for y in o[7]} - melhor[5] - melhor[9]
    # Depois do último saldo, a linha estragada pode ter levado com ela o saldo que diria se as vizinhas estão certas.
    com = [i for i, y in enumerate(melhor[6]) if y.saldo is not None]
    cauda = melhor[6][com[-1] + 1 :] if com else []
    if any(y.x and y.duvida in DE_VALOR for y in cauda):
        sem_prova |= {id(y) for y in cauda}
    # Se a escolhida não é a ordem mais provável, e esta explica o arquivo tão bem quanto ela, a linha tem de fechar nas duas.
    if melhor is not lidas[0] and any(o is lidas[0] for o in rivais):
        sem_prova |= {id(y) for y in lidas[0][7]} - lidas[0][5] - lidas[0][9]
    # No dia em que algo não fecha, nem a ordem das linhas é certa: a linha tem de fechar em todas as possíveis.
    dias = {y.x["data"] for y in melhor[6] if y.x and id(y) in {id(z) for z in melhor[7]} - melhor[5] - melhor[9]}
    for o in rivais:
        sem_prova |= {id(y) for y in o[7] if y.x and y.x["data"] in dias} - o[5] - o[9]
    # A que a escolhida deixa depois do último saldo tem de fechar em toda ordem que a põe entre dois.
    for o in lidas:
        sem_prova |= ({id(y) for y in cauda} & {id(y) for y in o[7]}) - o[5] - o[9]
    for y in xs:
        v = y.x["valor_centavos"]
        sinal = 1 if v > 0 else -1
        # O valor como foi lido faz a conta fechar, em toda ordem possível, e o lado está escrito na linha.
        certo = v and y.dito and all(id(y) in o[5] for o in (melhor, *rivais))
        if (y.fecha and v) or certo:
            y.x["conferir"] = None
        elif y.duvida:
            y.x["conferir"] = y.duvida
        elif not v:
            y.x["conferir"] = None
        elif not y.dito:
            y.x["conferir"] = "sem_sinal"
        elif y.fecha is False:
            y.x["conferir"] = "saldo_nao_fecha"
        elif (lado := _lado_da_descricao(y.x["descricao"])) is not None and lado != sinal:
            y.x["conferir"] = "sinal_contraditorio"
        elif imagem or id(y) in sem_prova:
            y.x["conferir"] = "leitura_incerta"
        # Nem a conta cala uma expressão fechada: `PIX ENVIADO` que entra é para uma pessoa olhar.
        if v and not y.x["conferir"] and _lado_fechado(y.x["descricao"]) not in (None, sinal):
            y.x["conferir"] = "sinal_contraditorio"
        if y.data_incerta and not y.x["conferir"]:
            y.x["conferir"] = "data_incerta"
    saldos = [y.saldo for y in linhas if y.saldo is not None]
    sem_sinal = any(s.centavos for s in saldos) and all(s.lado is None for s in saldos)
    # O saldo final também só sai provado: com o sinal escrito ou confirmado, e igual em toda ordem possível.
    # Com alguma linha estragada ou perdida, a ordem que não fecha pode ser a certa: também precisa dizer o mesmo.
    estragou = any(y.perdida or (y.x and y.duvida in DE_VALOR) for y in linhas) and any(fecha is not True for fecha, _ in melhor[3].values())
    outras = lidas if estragou else rivais
    # A última linha, sem sinal escrito, só fecha com o último saldo se o nome dela mentir: o errado pode ser o saldo.
    ultimas = melhor[6][com[-2] + 1 : com[-1] + 1] if len(com) > 1 else []
    mente = any(y.x and not y.dito and y.x["conferir"] == "sinal_contraditorio" for y in ultimas)
    # Lançamentos que não estão entre dois saldos: o valor deles não tem conta que o confira.
    sem_conta = sum(1 for y in xs if id(y) not in {id(z) for z in melhor[7]})
    return (melhor[4] if not mente and all(o[4] == melhor[4] for o in outras) else None), sem_sinal, _confere(melhor[6]), sem_conta


def _confere(linhas: list):
    """
    O primeiro saldo do extrato mais os lançamentos dá o último? None: não dá para conferir, porque não há dois saldos
    com lançamento no meio, ou porque depois do último ainda há linha que ele não conta.
    """
    com = [i for i, y in enumerate(linhas) if y.saldo is not None]
    if len(com) < 2 or not any(y.x for y in linhas[com[0] + 1 : com[-1] + 1]):
        return None
    de, ate = linhas[com[0]].saldo, linhas[com[-1]].saldo
    anda = sum(y.x["valor_centavos"] for y in linhas[com[0] + 1 : com[-1] + 1] if y.x)
    trocas = [(a, b) for a in ((1, -1) if de.lado is None else (1,)) for b in ((1, -1) if ate.lado is None else (1,))]
    if not any(de.com_sinal * a + anda == ate.com_sinal * b for a, b in trocas):
        return False
    return None if any(y.x or y.perdida for y in linhas[com[-1] + 1 :]) else True


def _so_resume(s: str) -> bool:
    """A descrição só tem palavras de total, saldo ou limite?"""
    return not re.search(r"[a-z]", DE_RESUMO.sub(" ", re.sub(r"\bs\s*a\s*l\s*d\s*o", "saldo ", s)))


def _duas_colunas(v, saldo) -> bool:
    """Um valor e, ao lado, um saldo diferente: é a cara de um lançamento, e não de uma linha de saldo."""
    return bool(v and saldo and v.centavos and v.centavos != saldo.centavos)


def _lacuna(dia=None, rodape: bool = False):
    """Uma linha com dinheiro que ficou de fora. `rodape`: tem nome de total, saldo ou limite."""
    y = Linha(None, True, dia=dia)
    y.rodape = rodape
    return y


def _nome(descricao: str):
    """
    O que o nome da linha diz: "conta" ou "abre" (o saldo naquele ponto), "resumo" (a descrição inteira é de
    total, saldo ou limite), "nome" (cita um deles, com outra palavra: pode ser lançamento) ou None.
    """
    s, tipo = simples(descricao), _saldo_da_linha(descricao)
    if tipo == "outro" or SOMA.match(s):
        return "resumo" if _so_resume(s) else "nome"
    if tipo in ("conta", "abre"):
        return tipo if _so_resume(s) else "nome"
    return "nome" if tipo or ACUMULA.search(s) else None


def _total(descricao: str, *valores):
    """`(lado, centavos)` do total de débitos ou de créditos, para `_pelos_totais`."""
    s = simples(descricao)
    d, c = bool(re.search(r"\b(?:deb\w*|saidas?)\b", s)), bool(re.search(r"\b(?:cred\w*|entradas?)\b", s))
    vs = [v.centavos for v in valores if v and v.centavos]
    return [(-1 if d else 1, vs[0])] if d != c and len(vs) == 1 and SOMA.match(s) and _so_resume(s) else []


def _assentar(linhas: list, fora) -> list:
    """
    Resolve o que depende do que vem em volta. A linha com nome de total e saldo ao lado é lançamento; o saldo
    dela só vale se a conta fecha com o vizinho, de cima ou de baixo. Fora do corpo do extrato, sem fechar, é
    rodapé (`TOTAL 500,00 700,00`). E o cabeçalho e o rodapé não deixam lacuna.
    """
    def fecha(i: int, passo: int) -> bool:
        ys, k = [linhas[i]], i + passo
        while 0 <= k < len(linhas):
            y = linhas[k]
            if y.perdida or y.turva:
                return False
            if y.saldo is not None:
                g = Grupo(y.saldo, ys, linhas[i].saldo)
                return bool(g.fecha or g.explicado_sem_o_sinal())
            ys.append(y)
            k += passo
        return False

    for i, y in enumerate(linhas):
        if y.nome and y.saldo is not None and not (fecha(i, -1) or fecha(i, 1)):
            if y.nome == "conta":
                # `SALDO DO DIA 500,00 700,00`, o da conta e o disponível: é linha de saldo.
                y.x, y.nome = None, None
                fora.linha("saldo", y.n)
            else:
                y.saldo = None
        # Sem o saldo ao lado, a linha que só parece lançamento pode não ser: com ela ou sem ela, a conta não prova.
        if y.x and y.saldo is None and y.duvida == "parece_saldo":
            y.turva = True
    solto = lambda y: (y.x and y.nome and y.turva and y.sem_data) or (y.perdida and y.rodape)
    corpo = [i for i, y in enumerate(linhas) if not solto(y)]
    # O cabeçalho não tem data. A linha com data no alto pode ser de um dia que não é o primeiro do tempo.
    ate = corpo[-1] if corpo else -1
    de = next((i for i, y in enumerate(linhas) if not (y.perdida and y.rodape and y.dia is None)), 0)
    for y in linhas[ate + 1 :]:
        if y.x:
            fora.linha("resumo", y.n)
        # Fica só a data, que ajuda a saber em que sentido o arquivo vai.
        y.fim = bool(y.perdida and y.dia and corpo and y.dia == linhas[ate].dia)
        y.x, y.perdida = None, False
    return linhas[de:]


def _saldo_da_linha(descricao: str):
    """
    None: não é linha de saldo. Senão, "conta" (o saldo naquele ponto), "abre" (o anterior), "outro", ou
    "talvez": fala de saldo, mas pode ser lançamento.
    """
    s = simples(descricao)
    m = SALDO.match(s)
    if not m:
        return "outro" if DISPONIVEL.match(s) else "talvez" if CITA_SALDO.search(s) or CITA_SOMA.search(s) else None
    resto = m[1].strip()
    # `SALDO DEVEDOR CARTAO`, `SALDO FGTS`: diz de que saldo fala, e não é o da conta.
    return "outro" if not DA_CONTA.match(resto) else "abre" if ABRE.match(resto) else "conta"


class Parte:
    """
    A parte dos lançamentos futuros. O título sozinho não basta: só é futuro o que tem data depois do fim do
    período do extrato ou, sem período declarado, depois de tudo o que veio antes do título e sem saldo ao lado.
    """

    def __init__(self, periodos):
        self.fim = max((ate for _, ate in periodos), default=None)
        # `duvidosa`: está debaixo do título, mas a data não é futura.
        self.dentro, self.fora_dela, self.maior, self.duvidosa = False, False, None, False

    def titulo(self, texto: str) -> bool:
        """A linha sem data nem dinheiro abre ou fecha a parte?"""
        s = simples(texto).strip()
        abre, fecha = bool(FUTUROS.match(s) or PROXIMOS.match(s)), bool(REALIZADOS.match(s))
        if abre or fecha:
            self.dentro, self.fora_dela, self.duvidosa = abre, False, False
        return abre or fecha

    def futura(self, dia, abre: bool, tem_saldo: bool) -> bool:
        # O saldo anterior abre o que já aconteceu.
        if abre:
            self.dentro = False
        self.duvidosa = False
        if not self.dentro:
            self.maior = max(filter(None, (self.maior, dia)), default=None)
            return False
        if dia:
            self.fora_dela = dia <= self.fim if self.fim else bool(self.maior) and (dia <= self.maior or tem_saldo)
        self.duvidosa = self.fora_dela
        return not self.fora_dela


def _so_saldo(tipo: str, saldo, dia=None):
    y = Linha(None, True, saldo, dia=dia)
    y.abre = tipo == "abre"
    return y


def _montar(formato, lancamentos, descarte, **resto):
    datas = sorted(x["data"] for x in lancamentos)
    base = {"formato": formato, "parte_em_imagem": False, "banco": None, "agencia": None, "conta": None, "inicio": datas[0] if datas else None, "fim": datas[-1] if datas else None, "saldo_final_centavos": None, "saldo_sem_sinal": False, "saldo_confere": None, "sem_conta": 0, "lancamentos": lancamentos, "com_data": len(lancamentos), "contas": 1, "descartadas": descarte.lista()}
    base.update({k: v for k, v in resto.items() if v is not None})
    for x in lancamentos:
        # Banco não lança zero: ou é a coluna vazia, ou o valor não foi lido.
        if not x["valor_centavos"] and not x["conferir"]:
            x["conferir"] = "leitura_incerta"
    # O extrato nunca escreve o sinal do saldo: quem diz de que lado ele está é um lançamento certo, sem linha de fora no meio.
    if base["saldo_sem_sinal"] and (all(x["conferir"] for x in lancamentos) or any(x["motivo"] not in ("saldo", "pagina", "texto") for x in base["descartadas"])):
        base["saldo_final_centavos"] = None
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
    # Um arquivo pode trazer mais de uma conta, e cada uma tem o seu saldo. O extrato é da primeira.
    abre = list(re.finditer(r"<(?:CC)?STMTRS>", texto, re.I))
    blocos = [texto[m.start() : (abre[i + 1].start() if i + 1 < len(abre) else len(texto))] for i, m in enumerate(abre)] or [texto]
    blocos[0] = texto[: abre[0].start()] + blocos[0] if abre else texto
    de_quem = [tuple((valor(re.split(r"<STMTTRN>", b, maxsplit=1, flags=re.I)[0], k) or "").strip() for k in ("BANKID", "BRANCHID", "ACCTID")) for b in blocos]
    partes = []
    for quem, b in zip(de_quem, blocos):
        cab_do_bloco, *ts = re.split(r"<STMTTRN>", b, flags=re.I)
        moeda = (valor(cab_do_bloco, "CURDEF") or "BRL").upper() not in REAL
        for t in ts:
            partes.append((quem, moeda, t))
    # A mesma conta em dois blocos (um por mês): o saldo é o do mais novo, em qualquer ordem. Sem saber qual, nenhum.
    da_conta = [b for quem, b in zip(de_quem, blocos) if quem == de_quem[0]]

    def ate(b):
        datas = [_data(m[1]) for m in re.finditer(r"<(?:DTASOF|DTEND)>\s*([^<\r\n]*)", b, re.I)] or [_data(m[1]) for m in re.finditer(r"<DTPOSTED>\s*([^<\r\n]*)", b, re.I)]
        return max(filter(None, datas), default="")

    novos = sorted(da_conta, key=ate)
    ultimo, empate = novos[-1], len(novos) > 1 and ate(novos[-1]) == ate(novos[-2])
    cab = re.split(r"<STMTTRN>", blocos[0], maxsplit=1, flags=re.I)[0]
    for n, (quem, estrangeira, p) in enumerate(partes, 1):
        if quem != de_quem[0]:
            fora.linha("outra_conta", n)
            continue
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
        # `PIX ENVIADO` com valor de entrada: o banco escreveu os dois, e um deles está errado.
        if v and not x["conferir"] and _lado_fechado(x["descricao"]) not in (None, 1 if v > 0 else -1):
            x["conferir"] = "sinal_contraditorio"
        ls.append(x)
    fim = ultimo[ultimo.upper().rfind("</BANKTRANLIST>") :] if "</BANKTRANLIST>" in ultimo.upper() else ultimo
    saldo = re.search(r"<LEDGERBAL>(.*?)(?:</LEDGERBAL>|<AVAILBAL>|$)", fim, re.I | re.S)
    return _montar("ofx", ls, fora, contas=len(set(de_quem)), banco=(valor(cab, "ORG") or valor(cab, "BANKID") or "")[:60] or None, agencia=(valor(cab, "BRANCHID") or "")[:30] or None, conta=(valor(cab, "ACCTID") or "")[:40] or None,
                   inicio=min(filter(None, (_data(valor(b, "DTSTART") or "") for b in da_conta)), default=None), fim=max(filter(None, (_data(valor(b, "DTEND") or "") for b in da_conta)), default=None),
                   saldo_final_centavos=_centavos_ofx(valor(saldo[1], "BALAMT") or "") if saldo and not empate else None)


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


# Colunas de relatório de vendas na maquininha: ali `débito` e `crédito` são o tipo do cartão, não o lado.
VENDAS = {"bandeira", "nsu", "tid", "autorizacao", "codigo de autorizacao", "modalidade", "forma de pagamento", "valor bruto", "valor liquido", "taxa", "parcelas"}


# Cabeçalho que não diz de que tipo fala: ali `Débito` pode ser o cartão da venda. Só vale `D`, `C`, `Entrada` e `Saída`.
TIPO_VAGO = {"tipo", "operacao"}
# `Débito`, `CRED.`, `Débito à vista`. `Débito automático` e `Crédito em conta` só existem em conta.
CARTAO = re.compile(r"^(?:deb|cred)(?:ito)?\b(?!\.?\s*(?:autom|em conta|em c/c))")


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


def _valor_da_linha(c, debito_misto: bool, tipo_vago: bool = False):
    """`(centavos, se o arquivo escreve o lado, a dúvida)`. None: não há valor na linha."""
    d = dinheiro(c("valor"))
    if d:
        coluna = _lado(c("sinal"))
        lado = d.lado if d.lado is not None else coluna
        contra = "sinal_contraditorio" if None not in (d.lado, coluna) and d.lado != coluna else None
        duvida = d.duvida or contra
        prova = d.lado is not None or not (tipo_vago and CARTAO.match(simples(c("sinal")).strip()))
        return (lado or 1) * d.centavos, lado is not None and prova and duvida != "sinal_contraditorio", duvida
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
    # A fatura não tem saldo de conta, e o saldo com o lado escrito é de uma.
    if any(y.saldo is not None and y.saldo.lado is not None for y in linhas):
        return False
    # Nem o saldo correndo ao longo das linhas: na fatura ele aparece, no máximo, no começo e no fim.
    saldos = [i for i, y in enumerate(linhas) if y.saldo is not None]
    if sum(1 for a, b in zip(saldos, saldos[1:]) if any(y.x for y in linhas[a + 1 : b + 1])) >= 3:
        return False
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

            if VENDAS & set(nomes):
                onde["sinal"] = None
            corpo = linhas[i + 1 :]
            largura = len(l) - next((k for k, c in enumerate(reversed(l)) if c.strip()), 0)

            def partida(x):
                """A vírgula do decimal também separa as células: `-50,75` virou `-50` e `75`."""
                cheias = len(x) - next((k for k, c in enumerate(reversed(x)) if c.strip()), len(x))
                if cheias > largura:
                    return True
                pares = [(x[n], x[n + 1]) for k in ("valor", "credito", "debito", "saldo") if (n := onde[k]) is not None and n + 1 < len(x)]
                return sep == "," and any(re.fullmatch(r"\s*[-+(]?\s*(?:R\$\s*)?[\d.]*\d\s*", a.translate(MENOS)) and re.fullmatch(r"\d{2}\)?\s*[-+CD]?\s*", b) for a, b in pares)

            mes_antes, data_incerta = _formato_da_data([celula(x, "data") for _, x in corpo if x], nomes[onde["data"]] == "date")

            def data_de(x):
                t = celula(x, "data")
                return _data(re.sub(r"^\s*(\d{2})([/.\-])(\d{2})(?=[/.\-]\d{2})", r"\3\2\1", t) if mes_antes else t)

            inteiras = [x for _, x in corpo if x is not None and data_de(x)]
            debitos = [y for y in (dinheiro(celula(x, "debito")) for x in inteiras) if y and y.centavos]
            debito_misto = len({y.lado == -1 for y in debitos}) > 1
            tipo_vago = onde["sinal"] is not None and nomes[onde["sinal"]] in TIPO_VAGO
            achadas, fora, parte, totais = [], Descarte(), Parte(_periodos(simples("\n".join(todas[:i])))), []
            for n, x in corpo:
                if x is None:
                    fora.linha("formato", n)
                    achadas.append(Linha(None, True))
                    continue
                if not any(c.strip() for c in x):
                    continue
                if len(achadas) >= TETO:
                    fora.linha("limite", n)
                    continue
                d = data_de(x)
                titulo = " ".join(c for c in x if c.strip())
                if d is None and not re.search(r"\d", titulo) and parte.titulo(titulo):
                    continue
                descricao = re.sub(r"\s+", " ", celula(x, "descricao")).strip()
                saldo, nome = dinheiro(celula(x, "saldo")), _nome(descricao)
                lida = _valor_da_linha(lambda k: celula(x, k), debito_misto, tipo_vago)
                valor = Dinheiro(abs(lida[0])) if lida else None
                totais += _total(descricao, dinheiro(celula(x, "valor")), dinheiro(celula(x, "credito")), dinheiro(celula(x, "debito")), saldo if lida is None else None)
                if parte.futura(d, nome == "abre", saldo is not None):
                    fora.linha("futuro", n)
                    achadas.append(_lacuna(d, True))
                    continue
                if d is None:
                    fora.linha("resumo" if nome == "resumo" and (valor or saldo) else "data", n)
                    # O total e o saldo sem data são do rodapé, ou de uma parte do meio que não se entende.
                    if any(m and m.centavos for m in (valor, saldo)) or (not (valor or saldo) and PARECE.search(titulo)):
                        achadas.append(_lacuna(rodape=nome is not None))
                    continue
                duas = _duas_colunas(valor, saldo)
                if nome in ("conta", "abre", "resumo") and not (duas and nome != "abre"):
                    zero = not any(m and m.centavos for m in (valor, saldo))
                    fora.linha("saldo" if zero or nome != "resumo" else "resumo", n)
                    if nome != "resumo":
                        achadas.append(_so_saldo(nome, saldo or dinheiro(celula(x, "valor")), d))
                    elif not zero:
                        achadas.append(_lacuna(d, True))
                    continue
                if lida is None:
                    fora.linha("valor", n)
                    achadas.append(_lacuna(d))
                    continue
                v, dito, duvida = lida
                moeda = celula(x, "moeda").strip().upper()
                if moeda and moeda not in REAL:
                    duvida = "outra_moeda"
                if nome or parte.duvidosa:
                    duvida = duvida or ("parece_saldo" if nome else "leitura_incerta")
                if partida(x):
                    duvida, saldo = "mais_de_um_valor", None
                achadas.append(Linha({"data": d, "descricao": descricao[:300], "valor_centavos": v, "id": celula(x, "id").strip()[:100] or None, "conferir": None}, dito, saldo, duvida, data_incerta))
                achadas[-1].nome, achadas[-1].n = nome if nome in ("conta", "resumo") else None, n
            if any(y.x for y in achadas) or fora.por:
                for n in range(len(linhas_brutas) + 1, len(todas) + 1):
                    fora.linha("limite", n)
                # `data, lançamento, valor`, e mais nada, é a fatura que o banco exporta.
                fatura = bool(FATURA & set(nomes)) or set(nomes) == {"data", "lancamento", "valor"} or (_parece_fatura(achadas) and not any(_lado(celula(x, "sinal")) for x in inteiras))
                achadas = _assentar(achadas, fora)
                saldo, sem_sinal, confere, _ = _provar(achadas, fatura, totais)
                # O arquivo passou do teto: o que se leu não vai até o fim dele.
                saldo = None if "limite" in fora.por else saldo
                return _montar("csv", [y.x for y in achadas if y.x], fora, saldo_final_centavos=saldo, saldo_sem_sinal=sem_sinal, saldo_confere=confere)
    return None


DINHEIRO = r"(?:\(\s?(?:R\$\s*)?[\d.]*\d,\d{2}\s?\)|[-+]?\s?(?:R\$\s*)?[-+]?[\d.]*\d,\d{2}(?!\d)(?:\s*[-+]?\s*(?:CR|DB|C|D)\b|\s*[-+])?)"
# Mais que isto não é uma linha de extrato, e procurar nela custa caro: o texto é de quem mandou o arquivo.
LINHA_MAXIMA = 400
COM_DATA = re.compile(r"^\s*(\d{2}/\d{2}(?:/\d{2,4})?)\s+(?=\S)")
LINHA = re.compile(rf"^\s*(.*?[^\W\d_].*?)\s+({DINHEIRO})(?:\s+({DINHEIRO}))?\s*$", re.I)
# Tem dinheiro, mesmo se o resto não foi entendido. CNPJ, CPF, data e porcentagem não são dinheiro.
PARECE = re.compile(r"(?<![\d.,/\-])(?:\d[\d.,]*[.,]\d{2}|\d{1,3}(?:\.\d{3})+)(?![\d/\-]|[.,]\d|\s*%)")
# O que não é dinheiro numa linha: data, hora, CNPJ, CPF, porcentagem e o número comprido de um documento.
NAO_E_VALOR = re.compile(r"(?<![\d.,])(?:\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}(?![\d,.])|\d{4}[/.\-]\d{2}[/.\-]\d{2}(?![\d,.])|\d{1,2}[/\-]\d{1,2}(?![\d,.])|\d{1,2}/\d{4}(?![\d,.])|\d{1,2}[:h]\d{2}(?::\d{2})?|[\d*x]{2,3}\.?[\d*x]{3}\.?[\d*x]{3}(?:/\d{4})?-?[\d*x]{2}(?![\d,.])|\d+(?:,\d+)?\s*%|\d{5,}(?:-[\dx])?(?![\d,.])|0\d*(?![\d,.]))", re.I)
# O cabeçalho e o rodapé que se repetem em toda página.
DA_PAGINA = re.compile(r"^\W*(?:(?:pagina\b|pag[.:]|folha\b|fl\b)\.?\W*\d+(?:\W*(?:de|/)\W*\d+)?\W*$|pag\W*\d+\W*(?:de|/)\W*\d+\W*$|\d+\W*(?:de|/)\W*\d+\W*$|\d{1,3}\W*$|(?:periodo|emitid[oa]|emissao|data d[ae] emissao|agencia|ag|conta(?: corrente)?|c/c|cnpj|cpf|sac|ouvidoria|central de atendimento|telefones?)\b(?!.*(?:pix|ted|doc|pagto|tarifa|compra|boleto)))")
# O menos solto entre a descrição e o valor: `JOAO DA SILVA - 150,00`. Pode ser sinal ou só um traço.
SOLTO = re.compile(r"^-\s")
# O traço depois do valor, com espaço: `100,25 -` pode ser o menos ou a coluna de débito vazia.
TRACO = re.compile(r"\s[-+]$")
# Linhas que somam ou resumem: depois delas, a data de cima não vale mais.
RESUMO = re.compile(r"^[^a-z0-9]*(?:sub)?tota(?:l|is)\b|^[^a-z0-9]*(?:resumo|limite|encargos|taxas?|juros|cet|iof|(?:creditos|debitos|entradas|saidas)\b)|" + ACUMULA.pattern)


_NUM = r"(\d{2})[/.\-](\d{2})[/.\-](\d{4}|\d{2})(?!\d)"
_PAR = rf"{_NUM}\s*(?:a|ate|e|-)?\s*(?:data )?(?:fi(?:m|nal)\W*)?{_NUM}"
_ROTULO = r"\b(?:periodo|extrato|moviment\w+|lancamentos|data inicial|inicio)\b"
_MES = r"(?:" + "|".join(sorted(MESES, key=len, reverse=True)) + r")"


def _periodos(t: str):
    """
    Os períodos que o extrato declara, em pares de datas: `periodo: 15/12/2025 a 14/01/2026`, `extrato de
    dezembro/2025`. A data de emissão e a vigência de um limite não são o período.
    """
    t = t.translate(MENOS)
    # `15 de dezembro de 2025` e `15/dez/2025` viram `15/12/2025`.
    t = re.sub(rf"\b(\d{{1,2}})[oº]?(?:\s+de\s+|[/\- ])({_MES})(?:\s+de\s+|[/\- ])(\d{{4}}|\d{{2}})\b", lambda m: f"{int(m[1]):02d}/{MESES[m[2]]:02d}/{m[3]}", t)
    # `15/12 a 14/01/2026`: o ano do começo é o do fim, ou o anterior.
    t = re.sub(rf"(?<![\d/.\-])(\d{{2}})/(\d{{2}})(\s*(?:a|ate|-)\s*){_NUM}", lambda m: f"{m[1]}/{m[2]}/{int(m[6]) - ((m[2], m[1]) > (m[5], m[4])):0{len(m[6])}d}{m[3]}{m[4]}/{m[5]}/{m[6]}", t)
    pares = set()
    for r in (rf"{_ROTULO}\D{{0,40}}{_PAR}", rf"(?m)^\W*(?:de )?{_PAR}\W*$"):
        for m in re.finditer(r, t):
            if re.search(r"vigencia|validade|contrat|limite|emiss|emitid", m[0]):
                continue
            de, ate = (data_iso(d, me, a if len(a) == 4 else f"20{a}") for d, me, a in (m.groups()[:3], m.groups()[3:6]))
            if de and ate and de <= ate:
                pares.add((de, ate))
    for m in re.finditer(rf"\b(?:periodo|extrato|mes|referencia|competencia|moviment\w+)\b[^\d\n]{{0,30}}?(?<![\d/])\b({_MES}|0[1-9]|1[0-2])\s*(?:/|-|de|\s)\s*(20\d{{2}})\b", t):
        mes, a = MESES.get(m[1]) or int(m[1]), int(m[2])
        fim = datetime.date(a + mes // 12, mes % 12 + 1, 1) - datetime.timedelta(1)
        pares.add((f"{a}-{mes:02d}-01", fim.isoformat()))
    return pares


def _data_curta(dia_mes: str, periodos, palpite):
    """`(data, se há dúvida)`: a data `dd/mm` no único ano em que ela cai no período. Senão, com o ano provável."""
    d, m = dia_mes.split("/")
    anos = {a for de, ate in periodos for a in range(int(de[:4]), int(ate[:4]) + 1) if de <= (data_iso(d, m, str(a)) or "") <= ate}
    if len(anos) == 1:
        return data_iso(d, m, str(anos.pop())), False
    return data_iso(d, m, palpite) if palpite else None, True


# A linha com data que não traz lançamento: o período, a hora da emissão, a página.
# `PAG 200` pode ser um pagamento: é página quando se escreve por inteiro, com ponto ou `2/3`.
SO_DATA = re.compile(r"^(?:\W|\b(?:a|as|ate|e)\b)*(?:$|pagina\b|pag(?:[.:]|\W*\d+\W*(?:de|/)\W*\d)|\d{1,2}[:h]\d{2}|(?<=\w )\d{2}[/.]\d{2})")
PAGINA = re.compile(r"\b(?:pagina\b|pag[.:]|pag\b(?=\W*\d+\W*(?:de|/)\W*\d))\W*\d+(?:\W*(?:de|/)\W*\d+)?", re.I)
# O número que se apresenta: `NF 1234`, `AG 1234`, `DOC 1234`. Com vírgula, ponto ou D/C depois, pode ser dinheiro.
DO_PAPEL = re.compile(r"\b(?:nfs?(?:-?e)?|ag(?:encia)?|doc(?:to|umento)?)\b\.?\s*(?:n[ro.º°]*\s*)?:?\s*\d+(?![\d.,])(?!\s*(?:CR|DB|C|D|[-+])(?:\s|$))", re.I)
# A linha que começa por uma data mal lida (`04/10/2O26`) é do extrato, não do cabeçalho.
QUASE_DATA = re.compile(r"^\s*(?=\S*\d)[\dOoQIl|SBZ]{1,2}\W?[\dOoQIl|SBZ]{2}\W?(?:[\dOoQIl|SBZ]{2,4})?(?=\s|[^\W\d_])")
# O valor sem centavos no fim da linha: `PIX ENVIADO 500 D`.
SEM_CENTAVOS = re.compile(r"[^\W\d_].*\s\d+\s*(?:CR|DB|C|D)$", re.I)
# A descrição que acaba em algarismos soltos pode ter ficado com o milhar: `PAGTO 1. 234,56`. `COMPRA 05/10` não.
MILHAR = re.compile(r"(?<!\d)(?<!\w[/\-])\d{1,3}[.,]?$|(?<!\S)[\dOoIl|ZSGBq]{1,3}[.,]$|(?<!\S)(?:(?=\S{2,3}$)[^\W_|!]*\d[^\s\-/.,:]*)$|(?<!\S)[.,]\S{1,3}$")
# Um caractere sozinho antes do valor pode ser o algarismo que se estragou: `A 67,20` por `467,20`, `2/ 9,76` por `279,76`.
# Só antes de um ou dois algarismos: em `MARIA D 500,00`, faltaria também o ponto do milhar.
SOZINHO = re.compile(r"(?<=\S\s)(?:\d{0,3}[^\w\s.,]{1,2}|\W?[^\W\d_]\W?)$")
CURTO = re.compile(r"^\D*\d{1,2}(?!\d)")
# E a que acaba em número com ponto ou vírgula (`1.332, 25 C`, `123.272 ,39`, `1.3`) ficou com o valor, ou com parte
# dele: o que sobrou para a coluna do valor pode ser o saldo.
QUEBRADO = re.compile(r"(?<![\d/\-])(?=[\d\s]*[.,])[\d.,][\d.,\s]*[-+)]?\s*(?:CR|DB|C|D)?$", re.I)

# O valor que perdeu a vírgula ou trocou algarismo por letra ainda traz o lado: `407 76 C`, `4O776 D`, `-40776`, `407,G6`.
COM_LADO = re.compile(r"(?:^|\s)(?:[-+(]\s?\S*\d\S*|\S*\d\S*\s*(?:[-+)]|(?<=\s)(?:CR|DB|C|D)|(?<=\d)(?:CR|DB|C|D)))$|(?:^|\s)[\dOoQIl|SBZG]*\d[\dOoQIl|SBZG]*[.,][\dOoQIl|SBZG]{1,3}$|(?:^|\s)[OoQIl|SBZG]+[.,][\dOoQIl|SBZG]*\d$", re.I)
# Sem o lado, `CLIENTE 40776` pode ser o número do documento: só levanta dúvida onde as outras linhas têm o saldo ao lado.
# O valor partido numa linha sem data, antes de qualquer lançamento: `TARIFA 10, 00 D`. Não é linha de cabeçalho.
PARTIDO = re.compile(r"[^\W\d_].*\s[\d.]*\d(?:\s+,\s*|,\s+|,\d\s+)\d{1,2}\s*(?:CR|DB|C|D|[-+)])?$|[^\W\d_].*\s\d[\dOoQIl|SBZG.,\s]*\s(?:CR|DB|C|D)$", re.I)
# As letras que se parecem com um algarismo.
_COMO = "\\dOoQDUIl|!iZzSsGbBgq"
# O valor sem o ponto do milhar e partido (`618903 1348 4,10`, `1441 5,00`), ou com o começo todo em letras (`IB 4,93`).
SEM_PONTO = re.compile(r"\s\d{5,}\s\d{4,5}\s\d{1,2},\d{2}|\s\d{4,5}\s\d,\d{2}|\s[OQDUIlZzSsGBbgq]{2}\s\d{1,2},\d{2}")
SO_LETRA = re.compile(rf"(?<!\S)[-+(]?[{_COMO}]+(?:[.,][{_COMO}]+)*[.,][{_COMO}]{{1,2}}\)?(?:CR|DB|C|D)?$|(?<!\S)[-+(]?(?=\S*\d)[{_COMO}][^\W_]*[.,][^\W_]{{1,2}}\)?(?:CR|DB|C|D)?$")
# O que tem algarismo e outra coisa no meio e não é dinheiro estragado: data, hora, parcela, CPF e CNPJ, porcentagem.
TEM_NOME = re.compile(r"\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{4}[/.\-]\d{2}[/.\-]\d{2}|\d{1,2}/\d{1,4}|\d{1,2}[:h]\d{2}(?::\d{2})?h?|[\d*xX]{2,3}\.?[\d*xX]{3}\.?[\d*xX]{3}(?:/\d{4})?-?[\d*xX]{2}|\d+(?:,\d+)?%|\d{3,}-[\dxX]|\(?\d{2}\)?\d{4,5}-\d{4}|\d{5}-\d{3}")
# Dinheiro estragado: a vírgula ou o ponto entre dois algarismos ou letras, outro sinal no lugar deles, ou letra no
# meio do número (`1.050,0OC`, `407,7q`, `407-76`, `4b776`).
ESTRAGADO = re.compile(r"\d[.,]\s?(?:[^\W_]|[|!])|[^\W_][.,]\s?\d|\d[^\w\s]+[^\W_]{2}(?:CR|DB|C|D)?$|^\W?(?=(?:[^\d]*\d){3})\d\w*$", re.I)


# `B,Ze`: nem um algarismo sobrou, mas a linha acaba na forma do dinheiro.
FORMA = re.compile(r"\s[^\W_]{1,3},[^\W_]{2}(?:\s*(?:CR|DB|C|D|[-+]))?$", re.I)


def _resto(descricao: str):
    """
    O número que sobrou no fim da descrição, antes do único valor da linha: `(o que ele diria em centavos, como padrão;
    se tem cara de dinheiro estragado)`. None: não sobrou nenhum com dois algarismos.
    """
    pega, partes = [], descricao.split()[-5:]
    for i in range(len(partes) - 1, -1, -1):
        p = partes[i]
        # A letra solta ao lado do número pode ser um algarismo ou o D/C dele: `1.050,0 O`, `300, 0 OD`. E os dois centavos (`50 qo`), ou o começo (`-G 0 0,00`).
        em_letras = (i and re.fullmatch(rf"[{_COMO}]{{2}}", p) and re.search(r"\d$", partes[i - 1])) or (pega and re.fullmatch(rf"[-+(]?[{_COMO}]{{1,2}}", p))
        if not re.search(r"\d", p) and len(p) > 1 and p.upper() not in ("CR", "DB") and not em_letras and not (len(p) <= 3 and re.search(r"[.,]", "".join(partes[max(0, i - 2) : i + 1]))):
            break
        pega.insert(0, p)
    while pega and not re.search(r"\d", pega[0]) and not (len(pega) > 1 and re.fullmatch(rf"[-+(]?[{_COMO}]{{1,2}}", pega[0])):
        pega.pop(0)
    s = "".join(pega)
    # `I,9Z`, `q.Z`: quase tudo virou letra, mas a forma ainda é a do dinheiro.
    todo = SO_LETRA.search(descricao)
    if todo:
        s = todo[0].strip()
    elif len(re.findall(r"\d", s)) < 2 and not (re.search(r"[.,]", s) and len(re.findall(rf"[{_COMO}]", s)) >= 2):
        return None
    # O valor pode começar em qualquer das partes: em `156 2000`, o 156 é o documento.
    inteiros = {re.sub(r"(?<=\w)(?:CR|DB|C|D)\.?$", "", "".join(pega[i:]), flags=re.I) for i in range(len(pega))} | {s}
    padrao = "|".join(sorted("".join(c if c.isdigit() else r"\d" for c in x if c.isalnum() or c in "|!") for x in inteiros))
    return re.compile(padrao), bool(todo) or not s.isdigit() and not TEM_NOME.fullmatch(s) and bool(ESTRAGADO.search(s))


def _inteiras(descricao: str, centavos: str) -> set:
    """
    Os valores que a linha pode ter se o fim da descrição for o começo dele: em `161 1 5 0,00`, 50,00, 150,00 e
    161.150,00. A letra vale por qualquer algarismo.
    """
    todos, comeco = set(), ""
    for p in reversed(descricao.split()[-3:]):
        p = p.strip(".,")
        if not re.fullmatch(r"\d{1,3}|\S{1,3}", p) or not re.search(r"\d", p + comeco) and len(p) > 1:
            break
        comeco = "".join(c if c.isdigit() else "?" for c in p) + comeco
        if comeco.count("?") > 2 or len(comeco) > 7:
            break
        opcoes = [comeco]
        while any("?" in x for x in opcoes):
            opcoes = [x.replace("?", str(d), 1) for x in opcoes for d in range(10)]
        todos |= {int(x + centavos) for x in opcoes}
    return todos


def _saldo_no_lugar(linhas: list, coluna: bool) -> bool:
    """
    Em `CLIENTE 40776 10.907,76`, o 40776 pode ser o valor sem a vírgula, e o que está na coluna dele, o saldo? Onde
    alguma linha traz o saldo ao lado, pode, e é a conta do dia que diz que não. Onde nenhuma traz, só se o cabeçalho
    diz que devia trazer, o lado não vem escrito no valor e a descrição não costuma acabar no número do documento.
    """
    xs = [y for y in linhas if y.x]
    if any(y.saldo is not None for y in xs):
        return True
    if not coluna or any(y.x is None and y.saldo is not None and not y.abre for y in linhas):
        return False
    numeradas = sum(1 for y in xs if y.resto is not None and not y.estragado)
    limpas = [y for y in xs if y.resto is None and not y.duvida]
    return not (limpas and all(y.de_lado for y in limpas)) and not (numeradas >= 4 and numeradas * 4 >= len(xs))


def ler_texto(texto: str, imagem: bool = False):
    """
    Extrato em PDF: uma linha por lançamento, com data, histórico, valor e (às vezes) o saldo. As colunas
    de crédito e de débito se perdem no texto: sem sinal escrito, só o saldo diz o lado. O banco que só
    escreve a data na primeira linha do dia deixa as outras com a data de cima, em conferência. Toda linha
    com dinheiro que não vira lançamento é contada nas descartadas. `imagem`: o texto veio de OCR.
    """
    t = simples(texto)
    periodos = _periodos(t)
    # Do período ou, sem ele, do primeiro ano escrito no papel: aí é só palpite, e a data sai marcada.
    palpite = min(periodos)[0][:4] if periodos else (re.search(r"\b(20\d{2})\b", t) or [None])[0]
    achadas, fora, acima, parte, com_data, totais = [], Descarte(), None, Parte(periodos), 0, []
    # As colunas de crédito e de débito, sem a do saldo: o segundo valor da linha não é saldo.
    duas = any("credito" in l and "debito" in l and "saldo" not in l and not re.search(r"\d", l) for l in t.splitlines()[:2_000])
    # O cabeçalho da tabela diz que o saldo vem ao lado, mesmo que nenhuma linha o traga inteiro.
    coluna = any("saldo" in l and re.search(r"\bvalor|historico|descricao|lancamento", l) and not re.search(r"\d", l) for l in t.splitlines()[:2_000])
    comecou = False
    for n, linha in enumerate(texto.splitlines(), 1):
        # Um caractere por um: as posições da descrição valem na linha original.
        reta = linha.rstrip().translate(MENOS)
        if len(reta) > LINHA_MAXIMA:
            if PARECE.search(reta) or (comecou and re.search(r"\d", reta)):
                fora.linha("formato", n)
                achadas.append(_lacuna())
            continue
        # A linha do extrato que não se entendeu também o começa: a de baixo, sem data, não some por ela.
        comecou = comecou or any(y.x or (not y.rodape and (y.perdida or y.saldo is not None)) for y in achadas[-1:])
        com = COM_DATA.match(reta)
        inicio = com.end() if com else 0
        d, incerta = (None, True) if not com else (_data(com[1]), False) if com[1].count("/") == 2 else _data_curta(com[1], periodos, palpite)
        m = LINHA.match(reta[inicio:])
        comecou = comecou or bool(com and m)
        if not m:
            resto = reta[inicio:]
            # Com data e texto, é uma linha do extrato, mesmo que o valor não esteja nela ou não se entenda.
            # Isso vale também antes do primeiro lançamento.
            datada = com and (bool(re.search(r"[^\W\d_]", resto)) and not SO_DATA.match(" " + simples(resto)) or bool(re.search(r"\d", NAO_E_VALOR.sub(" ", PAGINA.sub(" ", resto)))))
            if PARECE.search(resto) or datada or (acima and SEM_CENTAVOS.search(resto)):
                futura = parte.futura(d, False, False)
                fora.linha("futuro" if futura else "formato", n)
                achadas.append(_lacuna(d, futura or not (com or acima)))
                acima = d or acima
                continue
            if not com and len(reta) < 120:
                parte.titulo(reta)
                acima = None if parte.dentro else acima
            # Depois do primeiro lançamento, linha com algarismo não some calada. A que pode ter um valor numa forma
            # que não se entende (`200,00-D`, `2OO,00`, `200`) deixa lacuna; o número do documento só é contado.
            de_letra = FORMA.search(resto) or (SO_LETRA.search(resto) and "," in resto)
            if (comecou or PARTIDO.search(resto)) and (de_letra or re.search(r"\d", reta)):
                sobra, sem_acento = NAO_E_VALOR.sub(" ", DO_PAPEL.sub(" ", resto)), simples(reta)
                da_pagina = DA_PAGINA.match(sem_acento) and not re.search(r"\d[.,]", sobra)
                if (de_letra or re.search(r"\d", sobra) or COM_LADO.search(DO_PAPEL.sub(" ", resto))) and not da_pagina:
                    fora.linha("formato", n)
                    achadas.append(_lacuna(d, parte.dentro or not acima))
                else:
                    fora.linha("pagina" if da_pagina or SO_DATA.match(sem_acento) else "texto", n)
                    numero = None if da_pagina else re.search(rf"[^\W\d_].*\s(?=\S*\d)([{_COMO}]{{3,}})$", DO_PAPEL.sub(" ", resto))
                    if numero:
                        achadas.append(_lacuna(d, parte.dentro or not acima))
                        achadas[-1].talvez = numero[1]
            continue
        if len(achadas) >= TETO:
            fora.linha("limite", n)
            continue
        descricao = re.sub(r"\s+", " ", linha[inicio + m.start(1) : inicio + m.end(1)]).strip()
        v, saldo, nome, s = dinheiro(m[2]), dinheiro(m[3] or ""), _nome(descricao), simples(descricao)
        totais += _total(descricao, v, saldo)
        if parte.futura(d, nome == "abre", saldo is not None):
            fora.linha("futuro", n)
            achadas.append(_lacuna(d, True))
            continue
        if com and d is None or v is None:
            fora.linha("data" if v else "valor", n)
            achadas.append(_lacuna(d))
            acima = d or acima
            continue
        duas_colunas = _duas_colunas(v, saldo) and nome != "abre"
        # Sem data, o título com valor, o rodapé e a linha que só cita um saldo ou um limite não são lançamento, a
        # não ser com o saldo ao lado. O `IOF` sem saldo pode ser um ou outro: fica de fora, contado.
        solta = not com and (acima is None or ((RESUMO.match(s) or FUTUROS.match(s) or PROXIMOS.match(s) or (nome == "nome" and _saldo_da_linha(descricao) != "talvez")) and not duas_colunas))
        if solta or (nome in ("conta", "abre", "resumo") and not duas_colunas):
            zero = not v.centavos and not (saldo and saldo.centavos)
            # O resumo do alto da página traz o saldo final antes dos lançamentos.
            vale = nome == "abre" or (nome == "conta" and bool(com or acima or any(y.x or y.perdida for y in achadas)))
            fora.linha("saldo" if nome in ("conta", "abre") or (zero and nome == "resumo") else "resumo" if nome == "resumo" else "data", n)
            if vale:
                achadas.append(_so_saldo(nome, saldo or v, d))
                # A data de um saldo também vale para as linhas de baixo, que só a escrevem uma vez.
                acima = d or acima
            else:
                # O número antes do valor também não é de rodapé: a linha tinha dois, e um deles não se leu.
                partida = (nome != "resumo" or (_resto(descricao) or (0, 0))[1]) and (bool(re.search(r"\d\S*(?:\s\S{1,2}){0,2}$", descricao)) or saldo is not None and nome != "resumo")
                if not zero or partida:
                    # Com saldo ao lado e sem nome de total, não é do rodapé: é lançamento que ficou sem data.
                    achadas.append(_lacuna(d, not partida and ((not duas_colunas and not (QUASE_DATA.match(reta) and nome is None)) or nome == "resumo" or bool(ACUMULA.search(s)) or (nome is not None and not any(y.x or y.saldo for y in achadas)))))
                # Depois de um total ou de um resumo sem data, a data de cima não vale mais.
                acima = d
            continue
        acima = d or acima
        duvida, lado = v.duvida, v.lado
        if saldo is not None and TRACO.search(m[3]):
            saldo = Dinheiro(saldo.centavos, None, saldo.duvida)
        # `150,00 - 1.000,00`: o traço do meio pode ser de um, do outro, ou de nenhum.
        meio = saldo is not None and TRACO.search(m[2])
        if SOLTO.match(m[2]) or TRACO.search(m[2]):
            lado = None
        # O zero ao lado de outro valor é a coluna vazia: qual das duas, o texto não diz.
        vazia = saldo is not None and (duas or not v.centavos)
        if vazia:
            duvida = duvida or "mais_de_um_valor"
        if meio or vazia:
            saldo = None
        resto, estragado = _resto(descricao) or (None, False)
        # O fim da descrição pode ser o começo do valor. O banco também não escreve `00,55`: ali falta um algarismo.
        milhar = bool(MILHAR.search(descricao) or (SOZINHO.search(descricao) and CURTO.match(m[2])))
        if OUTRA_MOEDA.search(descricao):
            duvida = "outra_moeda"
        elif re.search(r"\d,\d{2}(?!\d)", descricao) or QUEBRADO.search(descricao) or COM_LADO.search(descricao):
            # Três valores na linha, ou um deles partido: não se sabe qual é o do lançamento.
            duvida = "mais_de_um_valor"
        elif nome:
            duvida = duvida or "parece_saldo"
        elif milhar or re.match(r"\D*0\d", m[2]) or SEM_PONTO.search(descricao + " " + m[2]) or parte.duvidosa or (estragado and saldo is None and not vazia):
            duvida = duvida or "leitura_incerta"
        x = {"data": acima, "descricao": descricao[:300], "valor_centavos": -v.centavos if lado == -1 else v.centavos, "id": None, "conferir": None}
        # Entre parênteses e com outro valor depois, pode ser parte da descrição: só o saldo prova.
        dito = lado is not None and duvida != "sinal_contraditorio" and not (m[2].startswith("(") and m[3])
        achadas.append(Linha(x, dito, saldo, duvida, com is None or incerta))
        achadas[-1].nome, achadas[-1].n = nome if nome in ("conta", "resumo") else None, n
        achadas[-1].sem_data = com is None
        achadas[-1].resto, achadas[-1].estragado = (resto, estragado) if saldo is None and not vazia else (None, False)
        if milhar and not parte.duvidosa:
            achadas[-1].inteira = _inteiras(descricao, re.sub(r"\D", "", re.search(r"[\d.]*\d,\d{2}", m[2])[0])) or None
        achadas[-1].incerta = (milhar and not parte.duvidosa) or achadas[-1].estragado
        achadas[-1].de_lado = bool(re.search(r"[cd+]", m[2], re.I))
        com_data += com is not None
    if _saldo_no_lugar(achadas, coluna):
        for y in achadas:
            if y.resto is not None:
                y.duvida, y.incerta = y.duvida or "leitura_incerta", True
    # `TARIFA 20000` só pode ser lançamento sem vírgula onde há lançamento sem data. Senão, é a continuação da linha de cima.
    sem_data = any(y.x and y.sem_data for y in achadas)
    for y in achadas:
        if y.talvez and not (sem_data and re.fullmatch(r"\d{5,}", y.talvez)):
            y.perdida, y.dia = False, None
    # Uma coluna vazia impressa como `0,00` parece saldo zerado. Se o zero não explica nem uma linha em que
    # aparece duas vezes seguidas, ou se em outra linha ele está na coluna do valor, não é saldo em nenhuma.
    ys = [y for y in achadas if y.x]
    zero = [y.saldo is not None and not y.saldo.centavos and bool(y.x["valor_centavos"]) for y in ys]
    if any(a and b for a, b in zip(zero, zero[1:])) or (any(zero) and any(y.x["valor_centavos"] == 0 and y.duvida == "mais_de_um_valor" for y in ys)):
        for y, z in zip(ys, zero):
            if z:
                y.saldo, y.duvida = None, y.duvida or "mais_de_um_valor"
    achadas = _assentar(achadas, fora)
    ls = [y.x for y in achadas if y.x]
    if not ls and not fora.por:
        return None
    saldo, sem_sinal, confere, sem_conta = _provar(achadas, _parece_fatura(achadas), totais, imagem)
    saldo = None if "limite" in fora.por else saldo
    ag = re.search(r"\bag(?:encia|\.)?\s*:?\s*(\d[\d\-]{1,8})", t)
    ct = re.search(r"\b(?:conta(?: corrente)?|c/c|cc)\s*:?\s*(\d[\d.\-]{2,18})", t)
    return _montar("pdf", ls, fora, com_data=com_data, agencia=ag[1] if ag else None, conta=ct[1] if ct else None, saldo_final_centavos=saldo, saldo_sem_sinal=sem_sinal, saldo_confere=confere, sem_conta=sem_conta)


def avisos_do_extrato(e: dict) -> list:
    """O que a pessoa precisa saber antes de usar o extrato. Nenhuma linha fica de fora calada."""
    avisos, por = [], {x["motivo"]: x["linhas"] for x in e["descartadas"]}
    conferir = sum(1 for x in e["lancamentos"] if x["conferir"])
    if e["parte_em_imagem"]:
        avisos.append("Parte da página é imagem: podem faltar lançamentos")
    if e["saldo_confere"] is False:
        avisos.append("O saldo não confere: o saldo anterior mais os lançamentos lidos não dá o saldo final. Confira o extrato inteiro")
    # Só no texto de um PDF ou de uma foto: no OFX e no CSV quem escreve o valor é o sistema do banco.
    if e["sem_conta"] and e["sem_conta"] == len(e["lancamentos"]):
        avisos.append("Este extrato não traz saldo: os valores não puderam ser conferidos pela conta" if not por.get("saldo") and e["saldo_final_centavos"] is None else "O saldo deste extrato não basta para conferir os valores pela conta: confira os lançamentos")
    elif e["sem_conta"]:
        avisos.append(f"{e['sem_conta']} lançamentos ficam fora dos saldos do extrato, e os valores deles não puderam ser conferidos pela conta")
    if conferir:
        avisos.append(f"O arquivo não deixa claro o sinal ou o valor de {conferir} lançamentos: confira")
    fora = sum(n for m, n in por.items() if m not in ("saldo", "resumo", "futuro", "outra_conta", "pagina", "texto"))
    if fora:
        avisos.append(f"{fora} linhas do extrato com dinheiro ficaram de fora")
    if por.get("resumo"):
        avisos.append(f"{por['resumo']} linhas com nome de total, saldo ou limite não entraram como lançamento: confira se nenhuma era")
    # Quando o saldo anterior mais os lançamentos dá o final, a conta já disse que nenhuma linha de saldo era lançamento.
    if por.get("saldo") and e["saldo_confere"] is not True:
        avisos.append(f"{por['saldo']} linhas de saldo não entraram como lançamento: confira se nenhuma era")
    if por.get("texto"):
        avisos.append(f"{por['texto']} linhas com número e sem valor não entraram: confira se nenhuma era lançamento")
    if por.get("futuro"):
        avisos.append(f"{por['futuro']} lançamentos futuros não entraram no extrato")
    if e["contas"] > 1:
        avisos.append(f"O arquivo tem {e['contas']} contas, e só a primeira foi lida: envie um arquivo por conta")
    if e["saldo_sem_sinal"]:
        avisos.append("Nenhum saldo do extrato diz se é positivo ou negativo: confira antes de usar")
    return avisos
