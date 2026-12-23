"""
O documento tem dado de pessoal? Folha, holerite ou os sinais deles: nome com salário, "folha de pagamento",
matrícula. O sinal vale seja qual for o tipo que disseram ser, e por isso é uma resposta à parte do tipo: quem
recebe a leitura fecha o acesso até uma pessoa do setor dizer que não é. Na dúvida, é.
"""
import re

from .campos import simples

VALOR = r"(?:r\$ ?)?\d{1,3}(?:\.?\d{3})*,\d{2}(?!\d)"
FORTES = re.compile(r"\bholerites?\b|\bcontra-?cheques?\b|recibo de (?:pagamento de )?salario|demonstrativo de pagamento de salario|resumo da folha|folha analitica|\b(?:termo de )?rescisao do contrato de trabalho|\btrct\b|(?:aviso|recibo) de ferias|relacao de (?:empregados|trabalhadores|salarios)")
FOLHA = re.compile(r"\bfolhas? (?:de )?(?:pagamentos?|pagtos?|pgtos?|salarios?|salarial|pessoal)\b|\bfopag\b|\bfolha\W{1,3}(?:0[1-9]|1[0-2])/20\d\d|\b(?:pagamentos?|pagtos?|pgtos?|despesas?) (?:de |com |do )pessoal\b|\bfolha (?:mensal|complementar|de adiantamento|de 13)\b")
# A matrícula do imóvel e a da obra não são de empregado.
MATRICULA = re.compile(r"\bmatr(?:icula)?s?\b(?!\s*(?:(?:do|de|no|n[.o]*)\s*)?(?:imove|cei\b|cno\b|obra|cartorio|registro|r\.?g\.?i|c\.?r\.?i))\.?", re.S)
DO_IMOVEL = re.compile(r"\b(?:imove(?:l|is)|registro de imoveis|cartorio|terreno|tabeliao)\b")
CREDITO = re.compile(r"\b(?:pagamentos?|pagtos?|pgtos?|creditos?|depositos?|remessa|lote|adiantamentos?|relatorio|extrato)\b(?: \w+){0,2}? (?:de |a |aos? |dos? |em )*(?:salarios?|funcionari[oa]s?|empregad[oa]s?|colaborador(?:es|as?)?|contas? salario|proventos|13o? salario|decimo terceiro)\b")
# Palavras que só o papel de pessoal junta. Uma sozinha não diz; duas diferentes, dizem.
PALAVRAS = {n: re.compile(p) for n, p in {
    "admissao": r"\b(?:data de )?admissao\b", "cbo": r"\bcbo\b", "proventos": r"\bproventos\b", "empregado": r"\b(?:empregad[oa]s?|funcionari[oa]s?|colaborador(?:es|as?)?|trabalhador(?:es|as?)?)\b",
    "salario": r"\bsalario[- ]?(?:base|contratual|bruto|liquido|mensal|nominal)\b|\bsal\. base\b", "liquido": r"\bliquido a receber\b", "fgts": r"\bfgts do mes\b|\bbase (?:calc\.? )?(?:fgts|inss|irrf)\b", "faixa": r"\bfaixa irrf\b", "ctps": r"\bctps\b|\bpis/pasep\b", "horas": r"\bhoras extras?\b|\bdsr\b"}.items()}
# O valor do salário de alguém. O salário mínimo e o de contribuição são tabela.
SALARIO = re.compile(rf"\bsalario(?! (?:minimo|familia|educacao|de contribuicao|de beneficio))(?: (?:base|mensal|bruto|liquido|contratual|fixo|nominal|do mes|de|e|r\$))*\W{{0,20}}{VALOR}")
DE_TRABALHO = re.compile(r"contrato (?:individual )?de (?:trabalho|experiencia)|registro de empregado|ficha de registro")
# As colunas: de quem é, e quanto ganha.
COLUNAS = re.compile(r"\b(?:nome|empregad[oa]s?|funcionari[oa]s?|colaborador(?:es)?|trabalhador(?:es)?|favorecid[oa]s?)\b[^\n]{0,80}\b(?:salarios?|proventos|remuneracao|vencimentos?)\b|\b(?:salarios?|proventos|remuneracao)\b[^\n]{0,80}\b(?:nome|empregad[oa]s?|funcionari[oa]s?|colaborador(?:es)?|trabalhador(?:es)?|favorecid[oa]s?)\b")
GANHA = re.compile(r"\b(?:salarios?|sal|ordenados?|proventos|holerites?|ferias|13o?|decimo terceiro|rescis(?:ao|oes)|adiantamentos? sal\w*|remuneracao|folha|fopag|pro[- ]?labore|vale (?:transporte|refeicao|alimentacao))\b\.?")
# O que vem ao lado do salário e não é nome de gente.
NAO_E_NOME = re.compile(r"\b(?:maternidade|paternidade|reemb\w*|coletiv[ao]s?|antecipac(?:ao|oes)|complementar|quinzenal|pag(?:amen)?tos?|pgtos?|creditos?|cred|debitos?|deb|aut|automatic[oa]|em|contas?|salarios?|sal|ordenados?|proventos|holerites?|ferias|decimo|terceiro|13o?|1a|2a|parcelas?|unica|rescis(?:ao|oes)|adiantamentos?|adto|adiant|remuneracao|folhas?|fopag|liquid[oa]s?|brut[oa]s?|base|mensal|mensais|ref|referente|competencia|mes|ano|dia|quinzena|total|valor|vlr|empresas?|funcionari[oa]s?|empregad[oa]s?|colaborador(?:es)?|trabalhador(?:es)?|lote|remessa|arquivo|sispag|pix|ted|doc|tef|transf(?:erencia)?|enviad[oa]s?|recebid[oa]s?|efetuad[oa]s?|estornos?|devolucao|provis(?:ao|oes)|inss|fgts|irrf|irpf|iss|cofins|pis|encargos?|sociais|pagar|recolher|sobre|contribuicao|patronal|familia|educacao|minimo|administrativ[oa]s?|comercia(?:l|is)|producao|vendas|diretoria|socios?|vale|transporte|refeicao|alimentacao|pro|labore|cta|cc|ag|banco|bradesco|itau|santander|caixa|sicoob|sicredi|inter|nubank|nominal|contratual|fixo|normal|horas|extras|d[aeo]s?|e|a|o|as|os|no|na|nos|nas|com|para|por|ao|aos|s|c|d|cr|db|r|n|"
                        r"janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez|saldos?|anterior|final|do dia|total|sub ?total|ativo|passivo|circulante|despesas?|custos?|obrigac(?:ao|oes)|trabalhistas?|previdenciari[oa]s?|gerais|resultado|exercicio)\b")
UM_LANCAMENTO = re.compile(rf"^\s*(?:\d{{2}}/\d{{2}}(?:/\d{{2,4}})?|\d{{4}}-\d{{2}}-\d{{2}}|\d{{8}})\b.*{VALOR}|{VALOR}\s*(?:[cd]|cr|db|[-+])(?:\s+-?{VALOR}\s*(?:[cd]|cr|db|[-+])?)?\s*$|{VALOR}\s+-?{VALOR}\s*$")
# Papel que fala de folha sem ser de ninguém: o contrato do serviço, a nota do serviço, a procuração.
PROSA = ("contrato", "procuracao", "certidao", "parecer", "cadastro", "nfse", "xml", "intimacao")
TITULO_DE_PROSA = re.compile(r"contrato (?:social|de (?:prestacao|locacao|compra|servicos?))|nota fiscal|\bnfs-?e\b|\bdanfse?\b|\bprocuracao\b|\bcertidao\b|\bparecer\b|alteracao contratual|\bproposta (?:comercial|de)")
LINHA_MAXIMA = 400


def _tem_nome(s: str) -> bool:
    """Sobra, fora as palavras do ofício, ao menos um nome e um sobrenome (ou inicial)?"""
    return len(re.findall(r"[a-z]{2,}", NAO_E_NOME.sub(" ", s))) >= 2


def _pedacos(texto: str):
    for linha in texto.splitlines():
        for i in range(0, max(1, len(linha)), LINHA_MAXIMA):
            yield re.sub(r"\s+", " ", linha[max(0, i - 40) : i + LINHA_MAXIMA]).strip()


def achar_pessoal(texto: str, tipo, confianca: float, lancamentos=(), de_banco: bool = False):
    """
    `(tipo de pessoal, sinal)` ou `(None, None)`. `lancamentos`: as descrições do extrato que se leu.
    `de_banco`: é um extrato. A linha dele que só diz "FOLHA DE PAGAMENTO 12.000,00" é o total que saiu da
    conta, e não é de ninguém; com um nome ao lado, é.
    """
    t = simples(texto)
    # O papel que se anuncia como contrato ou nota e cita a folha no meio.
    prosa = bool(TITULO_DE_PROSA.search(t[:300])) or (tipo in PROSA and confianca >= 0.8)
    if tipo in ("holerite", "folha") and confianca >= (0.8 if prosa else 0.5) and not de_banco:
        return tipo, "tipo"
    linhas = list(_pedacos(t))
    fora = [l for l in linhas if not (de_banco and UM_LANCAMENTO.search(l))]
    corrido = re.sub(r"\s+", " ", " \n ".join(fora))
    # De alguém, em qualquer papel: o nome com o que ganha.
    if DE_TRABALHO.search(corrido) and SALARIO.search(corrido):
        return "folha", "contrato_de_trabalho"
    descricoes = [re.sub(r"\s+", " ", simples(d)) for d in lancamentos]
    if any(GANHA.search(l) and _tem_nome(l) for l in descricoes) or any(GANHA.search(l) and re.search(VALOR, l) and _tem_nome(re.sub(VALOR, " ", l)) for l in linhas if UM_LANCAMENTO.search(l)):
        return "folha", "nome_com_salario"
    if any(COLUNAS.search(l) for l in fora) and re.search(VALOR, t):
        return "folha", "nome_com_salario"
    if SALARIO.search(corrido):
        return "folha", "nome_com_salario"
    quantas = [n for n, p in PALAVRAS.items() if p.search(corrido)]
    if len(quantas) >= (3 if prosa else 2) and re.search(VALOR, t):
        return "folha", "palavras_de_pessoal"
    if prosa:
        return None, None
    if FORTES.search(corrido):
        return ("holerite" if re.search(r"holerite|cheque|recibo de|demonstrativo de", corrido) else "folha"), "folha"
    if FOLHA.search(corrido) or CREDITO.search(corrido):
        return "folha", "folha"
    if MATRICULA.search(corrido) and not DO_IMOVEL.search(corrido):
        return "folha", "matricula"
    # No papel do banco, fora das linhas, qualquer palavra destas é do relatório da folha.
    if de_banco and quantas:
        return "folha", "palavras_de_pessoal"
    return None, None
