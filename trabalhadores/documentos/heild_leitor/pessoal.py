"""
O documento tem dado de pessoal? Quem diz é a estrutura do papel, e não a palavra solta: o título de um papel do
DP, o cabeçalho de holerite, a tabela com gente e quanto cada um ganha. "Folha" e "salário" aparecem no extrato, na
guia, na convenção coletiva e no boleto de honorários, e nenhum deles é de pessoal por isso.
O sinal vale seja qual for o tipo que disseram ser, e por isso é uma resposta à parte do tipo: quem recebe a leitura
fecha o acesso até uma pessoa do setor dizer que não é. `DUVIDA` é o que fecha sem prova, para o lado seguro.
"""
import csv
import re

from .campos import _CNPJ_NO_TEXTO, _LINHA_DIGITAVEL, cnpj_valido, cpf_valido, simples

DUVIDA = "duvida"
LINHA_MAXIMA = 400
# O valor em dinheiro, e o número de qualquer jeito que ainda pode ser um salário (`2500`, `2500.00`).
VALOR = r"(?<![\d.,/])(?<!\d-)(?:r\$ ?)?\d{1,3}(?:\.?\d{3})*[.,]\d{2}(?![\d/-])"
NUMERO = r"(?<![\d.,/])(?<!\d-)(?:r\$ ?)?(?:\d{1,3}(?:[.,]\d{3})+|\d{3,6})(?:[.,]\d{1,2})?(?![\d/.-])"
CPF = r"(?<!\d)(?:\d{3}|\*{3}|x{3})\.?(?:\d{3}|\*{3}|x{3})\.?(?:\d{3}|\*{3}|x{3})-?(?:\d{2}|\*{2}|x{2})(?!\d)"
CPF_ESCRITO = re.compile(r"(?<![\d.])(?:\d{3}\.\d{3}\.\d{3}-\d{2}|(?:[\d*x]{3}\.){2}[\d*x]{3}-[\d*x]{2})(?!\d)|\bcpf\W{0,3}\d{11}\b")

# ---- gente

PRENOMES = frozenset("""
abel abner acacio adalberto adao adelaide adelia ademar ademir adilson adriana adriano adriele afonso agatha agnaldo ailton alan alana alberto alceu aldair
alessandra alessandro alex alexandra alexandre alexsandra alexsandro alfredo alice aline alisson almir aluisio alvaro amanda amelia ana anderson andre andrea andreia andressa
andreza angela angelica angelo anita antonia antonio aparecida aparecido ariane ariel arlete arlindo armando arnaldo arthur artur augusto aurea barbara beatriz benedita benedito
benjamin bernardo bianca breno brenda bruna bruno caio camila camille carina carla carlos carmem carmen carolina caroline cassia cassio catarina cecilia celia celio celso
cesar charles cicera cicero cintia clara clarice claudemir claudete claudia claudinei claudio clayton cleber cleide cleiton cleonice cleusa cristiane cristiano cristina cristovao daiana daiane
dalva damiao daniel daniela daniele danielle danilo dario davi david debora deise denis denise denilson diana diego diogo dirce dirceu djalma domingos douglas edgar edilson edimar edinaldo
edison edivaldo edmar edmilson edna ednaldo edson eduarda eduardo elaine elder eliana eliane elias eliel eliete elisa elisabete elisangela elizabeth elizangela eloisa elton elza emanuel emanuela
emerson emilia emilio enzo erica eric erick erika ernesto estela ester eugenio eunice eva evandro evelyn everton fabiana fabiano fabio fabiola fabricio fatima felipe fernanda fernando
filipe flavia flavio francieli francielle francisca francisco franciele frederico gabriel gabriela gabriele genilson genivaldo george geovana geovane geraldo gerson gilberto gilmar gilson gilvan giovana giovani
giovanna gisele giselle gislaine givanildo glaucia gleice graziela graziele guilherme gustavo heitor helena helio heloisa henrique hugo iago iara igor ilda inacio ines iolanda iraci irene isaac isabel
isabela isabella isabelle isadora israel italo ivan ivana ivanilda ivete ivone izabel jacira jackson jacqueline jaime jair jairo jamile janaina jander jane janete janice jaqueline jean jeferson
jefferson jennifer jessica joana joao joaquim joel jonas jonatas jonathan jorge jose josefa joselito josenildo josiane josue joyce juarez julia juliana juliano julio junior jussara karen
karina karine karla katia kaua kauan keila kelly kelvin kevin laercio lais lara larissa laura lauro lavinia leandra leandro leila leonardo leonice leonor leticia lidia lidiane ligia lilian liliane
lindomar livia lorena lorenzo lourdes lourival luan luana lucas lucia luciana luciane luciano lucilene lucimar lucio luis luisa luiz luiza luzia magali magda maicon manoel manuel manuela mara
marcela marcelo marcia marcio marco marcos marcus margarete margarida maria mariana marilda marilene marilia marina marinalva mario marisa maristela marlene marli marlon marta mateus matheus mauricio
mauro maximiliano mayara mayra melissa michel michele michelle miguel milena milton mirela miriam moacir moises monica monique murilo nadia nair natalia natan natanael nathalia neide nelson nely neusa
neuza nicolas nicole nilson nilton nilza nivaldo noemi norma odair odete olga olivia orlando osmar osvaldo oswaldo otavio pablo paloma pamela patricia patrick paula paulo pedro poliana priscila queila
rafael rafaela raimunda raimundo ramon raquel raul rayane rebeca regiane regina reginaldo reinaldo renan renata renato ricardo rita roberta roberto robson rodolfo rodrigo rogerio romario romulo ronaldo
roney rosa rosana rosane rosangela rosario rose roseli rosemary rosilda rosilene rosimeire rubens ruth sabrina salete samanta samara samuel sandra sandro sara sarah sebastiana sebastiao selma sergio severina severino
sheila shirley sidnei sidney silas silvana silvia silvio simone sirlei solange sonia sophia stefany stephanie sueli suelen suzana taina tainara tais talita tamires tania tatiana tatiane telma terezinha teresa
thais thaisa thales thalita theo thiago tiago tomas ulisses vagner valdeci valdecir valdemar valdir valdirene valentina valeria valmir valter vanda vanderlei vanderson vanessa vania vera veronica vicente victor victoria vinicius
virginia vitor vitoria viviane wagner waldir walter wanderley wanessa washington wellington wendel wesley william willian wilma wilson yago yara yasmin yuri zelia zilda
""".split())
SOBRENOMES = frozenset("""
silva santos oliveira souza sousa rodrigues ferreira alves pereira lima gomes costa ribeiro martins carvalho almeida lopes soares fernandes vieira barbosa rocha dias nascimento andrade moreira nunes marques machado mendes freitas
cardoso ramos goncalves santana teixeira araujo moura cavalcante cavalcanti correia correa barros pinto campos duarte monteiro batista azevedo melo mello castro siqueira brito cunha borges medeiros miranda nogueira
macedo farias peixoto pires tavares fonseca coelho queiroz bezerra guimaraes xavier rezende resende dantas amaral bittencourt albuquerque pacheco figueiredo sampaio assis aguiar menezes prado braga
""".split())
LIGA = r"d[aeo]s?|e"
# Nome de empresa, de rua ou de coisa: `MADEIREIRA SANTOS`, `RUA JOAO DA SILVA`, `POSTO SANTA RITA`.
EMPRESA = re.compile(r"\b(?:ltda|eireli|epp|mei?|s[./ ]?a|cia|companhia|comerci\w*|industri\w*|servicos?|madeireir\w*|materia(?:l|is)|construc\w*|construtora|transport(?:es|adora)|mercad\w*|supermercad\w*|loja|padaria|panificadora|restaurante|lanchonete|farmacia|drogaria|posto|clinica|laboratorio|hospital|escola|colegio|igreja|associacao|sindicato|cooperativa|distribuidora|oficina|auto|pecas|hotel|pousada|bar|papelaria|grafica|imobiliaria|condominio|seguros?|seguradora|advogados|advocacia|contabil\w*|consultoria|engenharia|tecnologia|informatica|energia|telecom|pinturas?|reformas?|eletrica|hidraulica|locac\w*|alugue(?:l|is)|agropecuari\w*|fazenda|sitio|rua|r\.|avenida|av|travessa|praca|rodovia|estrada|bairro|jardim|vila|edificio|prefeitura|secretaria|estado|municipio|receita federal|fornecedor(?:es)?|cnpj|energetica|saneamento|instituto|fundacao|banco|jornal|editora|sao|santa|santo)\b")
# As palavras do ofício e do banco, que ficam ao lado do nome e não são dele.
OFICIO = re.compile(r"\b(?:nome|cpf|matr(?:icula)?s?|cod(?:igo)?|registro|empregad[oa]s?|funcionari[oa]s?|colaborador(?:es|as?)?|trabalhador(?:es|as?)?|servidor(?:es|a)?|favorecid[oa]s?|beneficiari[oa]s?|cargo|funcao|setor|departamento|admissao|cbo|ctps|pis|pasep|nit|agencia|ag|conta|cc|cta|c/c|banco|bradesco|itau|santander|caixa|sicoob|sicredi|inter|nubank|valor|vlr|total|bruto|liquid[oa]|base|salarios?|sal|ordenados?|remuneracao|proventos|vencimentos|descontos|fgts|inss|irrf|ferias|folha|fopag|pag(?:amen)?tos?|pgtos?|creditos?|cred|debitos?|deb|pix|ted|doc|tef|transf(?:erencia)?|enviad[oa]|recebid[oa]|efetuad[oa]|lote|sispag|ref|referente|competencia|mes|ano|dia|sr|sra|r\$|n[ro]|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez|c|d|cr|db)\b\.?")


def _palavras(s: str) -> list:
    return re.findall(r"[a-z]{2,}", re.sub(rf"\b(?:{LIGA})\b", " ", s))


def _de_gente(s: str) -> bool:
    """Tem um nome que se reconhece: prenome conhecido seguido de outro nome, ou qualquer nome antes de um sobrenome conhecido."""
    if EMPRESA.search(s):
        return False
    ps = _palavras(OFICIO.sub(" | ", s).replace("|", " zz "))
    return any((a in PRENOMES and b != "zz" and len(b) > 2) or (b in SOBRENOMES and a != "zz" and len(a) > 2) for a, b in zip(ps, ps[1:]))


def _pode_ser_gente(s: str) -> bool:
    """Debaixo de um título ou de uma coluna que já diz que é de gente, basta parecer um nome: duas palavras que não são do ofício."""
    return not EMPRESA.search(s) and len(_palavras(OFICIO.sub(" ", s))) >= 2


# ---- os papéis

_INICIO = r"^(?:\W|\d{1,3}[.)] )*(?:(?:trct|comprovante|demonstrativo|relatorio|extrato|via do \w+|2a via|modelo|anexo)\W+(?:d[aeo]s? )?)?"
# O título de um papel do DP. Vale no começo da linha, e a linha não é um item com o preço do lado.
HOLERITE = re.compile(_INICIO + r"(?:holerites?\b|contra-? ?cheques?\b|recibo mensal\b|recibo de pagamento \W ?trabalho|demonstrativos? de (?:pagamento\b(?! (?:a|de|dos?) (?:forn|titul|bolet|fatur|duplic))|bolsa)|recibos? (?:mensal )?de (?:pagamento (?:de |a )?)?(?:salarios?|ordenados?)|recibo de pagamento (?:mensal|a (?:empregado|funcionario|autonomo))|(?:de )?pagamento (?:de salarios?|mensal|ao? (?:empregado|funcionario|colaborador|servidor))|envelopes? de pagamentos?|recibos? de (?:adiantamento (?:de sal|sal|quinzenal)|vale|pro-? ?labore|participacao nos)|(?:recibo|demonstrativo) de pro-? ?labore|(?:recibo|aviso|solicitacao|comunicado|comunicacao|concessao)s?(?: previo)?(?: de concessao)?(?: e recibo)? de ferias|recibos? (?:do |de )?(?:pagamento (?:do |de )?)?(?:13\W?o?\b|decimo terceiro|gratificacao natalina)|(?:13\W?o? sal\w*|decimo terceiro(?: salario)?|gratificacao natalina)\b.{0,50}\b(?:parcela|integral|quitacao|relacao|pagamento)\b|(?:1a|2a|primeira|segunda) parcela d[oe] (?:13|decimo))")
FOLHA = re.compile(_INICIO + r"(?:atestado medico\b|(?:requerimento (?:de|do) )?seguro-? ?desemprego\b|recibo de bolsa\b|folhas? (?:mensal |complementar )?(?:de |d[ao] )?(?:pro-? ?labore|diaristas|pagamentos?|pagtos?|pgtos?|salarios?|adiantamentos?|ferias|13\w*|pessoal)\b|fopag\b|folha (?:analitica|sintetica|mensal|complementar)|resumo (?:geral )?(?:da |de )?folha|(?:relacao|listagem|lista|cadastro|ficha|resumo|mapa|quadro) (?:geral )?(?:de |dos |das |por |do )(?:registro (?:de |do )?)?(?:empregad|funcionari|trabalhador|colaborador|salari|proventos|liquidos?\b|pensao alimenticia|pensoes alimenticias|pensionistas|vale-? ?transporte|horas extras|comissoes|plr\b|afastad|demitid|admitid|adiantamentos?(?! a fornec))|registro de empregado|(?:termo de )?rescisao (?:d[eo] )?contrato de trabalho|trct\b|(?:termo de )?(?:quitacao|homologacao) d[ea] rescisao|(?:calculo|demonstrativo)?\W*(?:d[ae]s? )?(?:verbas rescisorias|rescisao contratual)|(?:pagamentos?|pagtos?|creditos?|remessa|adiantamentos?|depositos?|liquidos?)(?: \w+)? (?:de |a |aos? |dos? |em |por )*(?:salarios?|salarial|pessoal|funcionari\w+|empregad\w+|colaborador\w*|contas? salario|proventos|13\W?o? salario)|(?:programacao|escala|controle|provisao|previsao|mapa) de (?:ferias|13\w*)(?: e \w+(?: \w+)?)?(?: por (?:empregado|funcionario|colaborador))?|(?:espelho|cartao|folha|controle) de (?:ponto|frequencia)|(?:comprovante|informe)s? (?:anual )?de rendimentos|rendimentos pagos e de|atestado de saude ocupacional|termo de (?:compromisso|realizacao) de estagio|comunicacao de acidente d[eo] trabalho|perfil profissiografico|declaracao de vinculo|avaliacao de desempenho|escala de (?:servico|revezamento|trabalho|folgas?|plantao)|(?:termo de responsabilidade\W+)?salario-? ?familia|declaracao de (?:nao )?(?:optante|opcao|dependentes).{0,20}(?:vale|imposto|irrf|renda)|(?:simulacao|carta|ficha).{0,20}(?:proposta )?de emprego|aplicacao de dissidio|extrato (?:analitico )?(?:de |da |do )?(?:conta vinculada|fgts)|relacao de beneficiarios \W ?rendimentos do trabalho|aviso previo\b|(?:carta de |termo de |comunicado de )?(?:advertencia (?:disciplinar|escrita|trabalhista)|suspensao disciplinar|dispensa (?:sem|por|do empregado))|(?:pedido|carta) de demissao|solicitacao de (?:vale|adiantamento)|(?:acordo|termo) (?:individual )?de (?:compensacao|prorrogacao|banco) de horas|rateio (?:individual )?d[aeo] (?:plr|participacao|lucros)|programa de participacao nos (?:lucros|resultados)|rateio (?:d[aeo] )?(?:gorjetas?|taxa de servico)|apuracao de (?:comissoes|horas)|contrato (?:individual )?de (?:trabalho|experiencia|aprendizagem)|(?:termo )?aditivo (?:ao |de )?contrato (?:individual )?de trabalho|(?:vale-? ?(?:transporte|refeicao|alimentacao)|beneficios?|plr|participacao nos lucros|pensao alimenticia|emprestimos? consignados?|horas extras|comissoes|salarios?|13\W?o? salario)\b.{0,40}\b(?:por |de |dos |das |d[oa] |- )(?:empregad|funcionari|colaborador|trabalhador|vendedor))")
# O título de um papel que não é do DP. Debaixo dele, o que fala de folha é assunto, e não o papel.
OUTRO_TITULO = re.compile(r"(?:documento|comprovante) de arrecadacao|\bdarf\b|guia (?:de|do|da)\b|nota fiscal|\bnfs?-?e\b|\bdanfs?e\b|balancete|balanco patrimonial|demonstra(?:cao|tivo) d[oe] resultado|\bdre\b|\brazao\b|livro (?:diario|caixa)|\bdiario geral|plano de contas|contrato (?:social|de (?:prestacao|locacao|compra|servicos?|honorarios))|alteracao contratual|\bprocuracao\b|certidao|certificado|parecer|proposta(?! de emprego)|orcamento|convencao coletiva|acordo coletivo|dissidio|\bboleto|recibo do (?:pagador|sacado)|honorarios|\bfatura\b|conta de (?:luz|energia|agua|gas|telefone)|energia eletrica|saneamento|\biptu\b|\bata\b|\bapolice\b|circular|comunicado|\bedital\b|\bmanual\b|politica|contas a (?:pagar|receber)|\bvendas\b|horas faturave|fornecedores|ordem de servico|extrato (?:de |da |do )?(?:conta|bancario|consolidado)")
# O papel em prosa, que fala do ofício e dos valores dele sem ser de ninguém.
COLETIVO = re.compile(r"convencao coletiva|acordo coletivo|dissidio|tabela (?:de )?(?:inss|irrf|salarial|contribuicao)|piso salarial|salario minimo|\bpergunta\b|\bconsulente\b|\bbase legal\b|\bsumula\b|\bedital\b|circular|cartilha|\bmanual\b|politica de")
DO_TRABALHO = re.compile(r"trabalho assalariado|inclusive ferias|pessoa fisica beneficiaria|decimo terceiro|contribuicao previdenciaria")
FINANCEIRO = re.compile(r"rendimentos? financeiros?|aplicac\w+|\bcdb\b|poupanca|alugue(?:l|is)|locador|investiment\w*|\bfundos?\b|renda fixa")
CONSUMO = re.compile(r"\bkwh\b|\bm3\b|hidrometro|consumo|leitura (?:atual|anterior)|imove(?:l|is)|registro de imoveis|\biptu\b|contribuinte|condominio|instalacao")
# Lista de gente que não é empregada: quem compra, quem vende, quem é sócio.
DE_FORA = re.compile(r"\bclientes\b|\bdizim\w+|\bofertas?\b|\bprodutor(?:es)?\b|\bconsigna(?:cao|nte)\b|\brepasses?\b|\bhoras faturave|\bprocessos?\b|\bhonorarios\b|\bcliente\b(?! ?:)|\bmorador(?:es)?\b|\bassembleia\b|\bunidades\b|\bvendas?\b|\bpacientes?\b|\balunos?\b|\bfornecedor(?:es)?\b|contas a (?:pagar|receber)|\btomador(?:es)?\b|\bpagador(?:es)?\b|\bsacados?\b|\bquotas?\b|capital social|\bsocios?\b|\binquilinos?\b|\blocatari[oa]s?\b|\bcondominos?\b|\bassociad[oa]s\b|\bdoador(?:es)?\b|\bpedidos? (?:n|de (?:compra|venda))|\bmensalidades? (?:escolar|de alunos)|\bboletos?\b|\bcarne\b|\bemitente\b|\bdestinatari[oa]\b|\bnotas? (?:fisca(?:l|is)|emitidas?)\b")
DE_DENTRO = re.compile(r"\b(?:trabalhador(?:es|as?)?|empregad[oa]s?|funcionari[oa]s?|colaborador(?:es|as?)?|remuneracao|salarios?|fgts|holerites?|folha|proventos|matricula|detalhamento por cpf|admissao|pro-? ?labore)\b")

# As colunas de quem ganha e do quanto.
DE_CASA = r"(?:funcionari[oa]s?|colaborador(?:es|a)?|empregad[oa]s?|trabalhador(?:es|a)?|servidor(?:es|a)?|employees?(?:[ _]?(?:id|name))?|vendedor(?:es|a)?)(?:\(a\))?"
QUEM = r"(?:nomes?(?: do (?:empregado|funcionario|colaborador|trabalhador))?|empregad[oa]s?|funcionari[oa]s?|colaborador(?:es|a)?|trabalhador(?:es|a)?|servidor(?:es)?|favorecid[oa]s?|vendedor(?:es|a)?(?:\(a\))?|participantes?|segurad[oa]s?|socios?|full[ _]?name|employees?(?:[ _]?(?:id|name))?)"
QUANTO = r"(?:salarios?(?:[ _-](?:base|bruto|liquido|contratual|mensal|atual|novo|nominal))?|sal\w{0,2}\.?[ _-](?:base|bruto|liquido|contr\w*)|vl[r_]?[ _-]?sal\w*|proventos|remuneracao|vencimentos|venc|liq|(?:base|net|gross)[ _]?(?:pay|salary)|salary|wages?|ordenados?|pro-? ?labore|liquido(?: a receber)?|comissao|comissoes|plr|13\W?o?(?: salario)?|ferias|adiantamento|vale-? ?transporte|pensao)"
TEM_QUEM, TEM_QUANTO = re.compile(rf"(?:^|[\s;,|\t\"'_]){QUEM}(?=$|[\s;,|\t\"'_:])"), re.compile(rf"(?:^|[\s;,|\t\"'_]){QUANTO}(?=$|[\s;,|\t\"'_:/(])")
DINHEIRO = re.compile(r"(?:^|[\s;_])(?:valor|vlr?|vl|total|creditos?|descontos?|desc|bruto|liquido|liq|r\$|mensalidade|a creditar)(?=$|[\s;_:/.(])")
TEM_DE_CASA = re.compile(rf"(?:^|[\s;\"'_]){DE_CASA}(?=$|[\s;\"'_:])")
# `Qtd. trabalhadores` conta gente, e não diz quem.
QUANTOS = re.compile(r"\b(?:qtde?|quantidade|quant|numero|n[ro]|total)\b\.?:? (?:de )?(?:trabalhadores|empregados|funcionarios|colaboradores|segurados|vidas)\b")
SO_QUEM, SO_QUANTO = re.compile(rf"{QUEM}\W*"), re.compile(rf"{QUANTO}(?: \(?r\$\)?)?\W*")
# O salário de alguém, com o rótulo colado no número. Mínimo, família, de contribuição são tabela.
SALARIO = re.compile(rf"\b(?:salario|remuneracao|ordenado|pro-? ?labore)(?! (?:minimo|familia|educacao|de contribuicao|de beneficio|maternidade|normativo))(?: (?:base|mensal|bruto|liquido|contratual|fixo|nominal|atual|do mes|d[eo]|e|inicial|r\$|sera|passa|para|a|valor|no|por))*\W{{0,20}}(?:{VALOR}|{NUMERO})")
# O corpo do holerite e o da rescisão: uma parte sozinha qualquer papel tem, duas ou três juntas só eles.
CORPO = [re.compile(p) for p in (
    r"\b(?:proventos|vencimentos)\b.{0,60}\bdescontos\b", r"\bliquido a receber\b|\b(?:valor|total) liquido\b|\bliquido:? \d", r"\bsal(?:ario|\.)? ?base\b|\bsalario contratual\b",
    r"\bbase (?:de )?(?:calc\w*\.? )?(?:do |p/ ?|para )?(?:fgts|inss|irrf|ir)\b", r"\bfaixa (?:do )?ir\w*", r"\bcbo\b", r"\b(?:data (?:de )?)?admissao\b", r"\bctps\b", r"\bhoras (?:normais|extras)\b|\bdsr\b|\bdias trabalhados\b",
)]
VERBAS = [re.compile(p) for p in (r"\baviso previo\b", r"\bsaldo de sal\w*", r"\bferias (?:proporcionais|vencidas|indenizadas)\b", r"\b13\W?o?\b.{0,20}\b(?:proporcional|indenizado)\b", r"\bmulta (?:de )?(?:40|rescisoria|do fgts)", r"\bverbas rescisorias\b", r"\bcausa do afastamento\b|\bdata d[eo] (?:afastamento|desligamento|demissao)\b")]
CONTABIL = re.compile(r"balancete|balanco|demonstra(?:cao|tivo) d[oe] resultado|\brazao\b|\bdre\b|livro diario|plano de contas|despesas|\ba (?:pagar|recolher)")
# A relação de nomes e valores que é de outra gente: quem mora, estuda, herda, investe, transporta ou é atendido.
DE_OUTRA_GENTE = re.compile(r"condominio|condomin|\bblocos?\b|\bapto\b|dividendos|acionistas|formandos?|formatura|\bapolice\b|\bsegurador|herdeir|partilha|inventario|telefon|\bfretes?\b|\bcaminh|\bmensalidades?\b|\balun[oa]s?\b|\bpedidos?\b|\batendimentos?\b|\bpacientes?\b|\brifa|\binquilin|\bsacad[oa]s?\b|\bdoador|\bdoac(?:ao|oes)\b")
LIVRO = re.compile(r"balancete|balanco|demonstra(?:cao|tivo) d[oe] resultado|\brazao\b|\bdre\b|livro diario|plano de contas|despesas")
# Lote de pagamento sem dizer de quê: se quase todos são gente, e nada diz que é fornecedor, fecha na dúvida.
LOTE = re.compile(r"\bsispag\b|\bpagamentos? em lote\b|\blote de pagamentos?\b|\bremessa\b|\bpagamentos? (?:efetuados|agendados|autorizados|multiplos)\b|\brelacao de (?:creditos|pagamentos|depositos|transferencias)\b|\b(?:lista|relacao) de favorecidos\b|\bcomprovantes? de (?:pagamentos|creditos)\b|\bcreditos? em conta\b")
# A operação do banco no começo: `PIX ENVIADO JOAO`. A relação da folha traz só o nome.
OPERACAO = re.compile(r"^\W*(?:pix|ted|doc|tef|transf\w*|pag\w*|pgto\w*|compra|debito|credito|deposito|saque|estorno|boleto|cheque|tarifa|saldo|resgate|aplicacao|recebimento|cobranca|liquidacao|juros|iof|darf|gps|conta)\b")
GANHA = re.compile(r"\b(?:salarios?|ordenados?|proventos|holerites?|ferias|rescisao|remuneracao|folha|fopag|pro-? ?labore|adiant\w* sal\w*|13\W?o? sal\w*)\b")
DATADA = re.compile(rf"^\s*(?:\d{{2}}[/.-]\d{{2}}(?:[/.-]\d{{2,4}})?|\d{{4}}-\d{{2}}-\d{{2}}|\d{{8}})\b.*{VALOR}|{VALOR}\s*(?:[cd]|cr|db|[-+])\s*$")
ESOCIAL = re.compile(r"<(?:\w+:)?(?:evtRemun|evtPgtos|evtAdmissao|evtAdmPrelim|evtDeslig|evtAltContratual|cpfTrab|nmTrab|vrSalFx|remunPerApur)\b")


def _celulas(texto: str) -> list:
    """As linhas do arquivo. Na tabela com separador, as células ficam separadas por ` ; `, seja qual for o dele."""
    linhas = [l for l in texto.splitlines() if l.strip()]
    for sep in (";", "\t", "|", ","):
        colunas = [l.count(sep) for l in linhas[:20]]
        # A vírgula também é o decimal e a pausa da frase: ela só separa se o cabeçalho vem sem espaço depois dela.
        if colunas and min(colunas[:3]) >= 1 and colunas.count(max(colunas)) >= len(colunas) / 2 and (sep != "," or not re.search(r",\s|,\d\d\b", linhas[0])):
            try:
                return [" ; ".join(c) for c in csv.reader(linhas, delimiter=sep)]
            except csv.Error:
                return linhas
    return linhas


def _linhas(texto: str) -> list:
    ls = []
    for linha in _celulas(texto):
        for i in range(0, max(1, len(linha)), LINHA_MAXIMA):
            # O espaço largo separa células, e o título pode estar na segunda.
            s = re.sub(r"[ \xa0\r\f\v]+", " ", re.sub(r"(?<=\S) {3,}(?=\S)", " | ", linha[max(0, i - 40) : i + LINHA_MAXIMA])).strip()
            if s:
                ls.append(s)
    return ls


# O serviço que se oferece, e não a folha de alguém: `folha de pagamento ate 10 funcionarios`.
ATE_TANTOS = re.compile(r"\b(?:ate|para|com) \d+ (?:funcionari|empregad|colaborador|vidas)")


def _titulos(ls: list, padrao) -> list:
    """Onde a linha é o título: começa por ele (ou por ele depois de um traço), é curta e não é um item com o preço do lado."""
    anuncia = lambda l: padrao.search(l) or any(padrao.search(x) for x in re.split(r"\s[-|/\u2013\u2014]\s", l)[1:])
    # No alto do papel, o nome do programa ou da empresa vem antes, na mesma linha.
    solto = re.compile(padrao.pattern.removeprefix(_INICIO))
    topo = lambda i, l: i < 3 and " ; " not in l and solto.search(l) and not OUTRO_TITULO.search(l)
    return [i for i, l in enumerate(ls) if len(l) <= 110 and not DATADA.search(l) and (anuncia(l) or topo(i, l)) and not ATE_TANTOS.search(l) and not re.search(rf"(?:{VALOR})\W*$", l)]


# O vocabulário do DP, por assunto. Uma palavra não diz nada; três assuntos num papel que traz alguém e não se anuncia
# como outra coisa fecham na dúvida. Vale também para o que o OCR trocou (`SALARI0`, `REClBO`), pela forma de `_borrado`.
ASSUNTOS = (
    ("salari", "ordenado"), ("remunera",), ("provento", "vencimentos"), ("em folha", "na folha", "desc. folha", "folha de pag", "folha mensal"), ("liquido a receber",), ("ferias",), ("13o sal", "13 sal", "decimo terceiro"), ("i.n.s.s", "inss", "irrf"),
    ("horas extra", "hora extra", "h extra", "he 50", "horas normais", "noturno", "periculosidade", "insalubridade", "banco de horas", "bco horas", "repouso semanal", " dsr"), ("falta", "atraso", "atestado"),
    ("ctps", "carteira profissional", "pis/pasep", " nit ", " cbo ", "admissao", "matricula", "cracha"), ("funcionari", "empregado", "empregada", "colaborador", "trabalhador", "estagiari", "diarista"),
    ("empregador", "recursos humanos", "gestao de pessoas", "departamento pessoal", "setor de pessoal", " rh ", " clt"), ("cargo", "funcao", "ocupacao"), ("aviso previo", "demissao", "rescis", "afasta", "maternidade", "dispensa"),
    ("quinzena", "dia util"), ("comissao", "premio", "premiacao", "gorjeta", "gratificacao", "diaria", "bolsa", " vale ", "adiantament"),
)


def _borrado(s: str) -> str:
    """As letras que o OCR troca ficam iguais: `0` e `o`; `1`, `l`, `|` e `i`; `5` e `s`; `4` e `a`."""
    return s.translate(str.maketrans("01l|54", "oiiisa"))


_ASSUNTOS = [[_borrado(x) for x in g] for g in ASSUNTOS]
# Alguém com o papel dito ao lado: `Colaboradora: PENELOPE`, `Sra. ERMELINDA`, `Eu, PHILOMENA`.
ROTULADO = re.compile(r"\b(?:funcionari[oa]|empregad[oa]|colaborador[a]?|trabalhador[a]?|estagiari[oa]|contratad[oa]|segurad[oa](?:\(a\))?|acidentad[oa]|favorecid[oa]|beneficiari[oa]|servidor[a]?|nome|sr|sra|ilm[oa]|eu)(?![a-z])[.:, |]{1,5}(?:nome |sra?\.? )?[a-z']{3,} (?:(?:d[aeo]s?|von|van|del?|el|al) )?[a-z'-]{3,}")

ROTULO_DE_CASA = re.compile(r"\b(?:funcionari[oa]|empregad[oa]|colaborador[a]?|trabalhador[a]?|estagiari[oa])(?:\(a\))? ?: ?[a-z']{3,} (?:(?:d[aeo]s?|von|van|del?|el|al) )?[a-z'-]{3,}")


def _assuntos(corrido: str) -> int:
    b = _borrado(f" {corrido} ")
    return sum(1 for g in _ASSUNTOS if any(x in b for x in g))


def _com_valor(l: str) -> bool:
    return bool(re.search(VALOR, l))


def _colunas(ls: list, frouxo: bool = True) -> bool:
    """A tabela de quem e quanto: as duas colunas no cabeçalho, e embaixo ao menos uma linha com nome e número."""
    def corpo(depois: list, frouxo: bool) -> bool:
        return any(len(_palavras(l)) <= 14 and re.search(rf"{VALOR}|{NUMERO}", re.sub(CPF, " ", l)) and (_pode_ser_gente if frouxo else _de_gente)(l) for l in depois)

    for i, l in enumerate(ls):
        l = QUANTOS.sub(" ", l)
        if len(l) <= 250 and not ATE_TANTOS.search(l) and not re.search(r"\d{3}|\d[.,]\d\d", l) and (len(_palavras(l)) <= 14 or " ; " in l):
            if TEM_QUEM.search(l) and TEM_QUANTO.search(l) and corpo(ls[i + 1 : i + 6], frouxo):
                return True
            # Com a coluna do empregado e a do que ele ganha, embaixo basta o primeiro nome: `Rosimeire 45.000,00 3 1.350,00`.
            if TEM_DE_CASA.search(l) and TEM_QUANTO.search(l) and sum(1 for x in ls[i + 1 : i + 6] if re.match(rf"\W*[a-z]{{3,}}(?: [a-z]+)*\W+[\d.]", x) and _com_valor(x) and _palavras(x) and _palavras(x)[0] in PRENOMES) >= 2:
                return True
            # A tabela é dos empregados, ou diz o cargo de cada um, e tem dinheiro por pessoa: vale-transporte, recarga, coparticipação.
            if (TEM_DE_CASA.search(l) or re.search(r"\bcargo\b", l)) and DINHEIRO.search(l) and corpo(ls[i + 1 : i + 6], False):
                return True
        # O PDF que solta uma célula por linha: o cabeçalho e a primeira pessoa vêm empilhados.
        if frouxo and (SO_QUEM.fullmatch(l) or SO_QUANTO.fullmatch(l)):
            perto = ls[i : i + 10]
            if any(SO_QUEM.fullmatch(x) for x in perto) and any(SO_QUANTO.fullmatch(x) for x in perto):
                resto = ls[i + 1 : i + 24]
                if any(re.fullmatch(rf"\W*(?:{VALOR}|{NUMERO})\W*", x) for x in resto) and any(_pode_ser_gente(x) and not re.search(r"\d", x) for x in resto):
                    return True
    return False


def _relacao_de_gente(ls: list) -> bool:
    """
    Duas linhas ou mais só de nome e valor, que são quase todas as que têm valor, e ao menos um dos nomes se reconhece:
    os outros estão na mesma lista. O lançamento de banco (`PIX ENVIADO JOAO`) não conta.
    """
    valores = [re.sub(CPF, " ", l) for l in ls if _com_valor(re.sub(CPF, " ", l)) and not re.search(r"\b(?:sub)?total\b", l)]
    gente = [l for l in valores if len(_palavras(l)) <= 6 and _pode_ser_gente(l) and not DATADA.search(l) and not OPERACAO.search(l)]
    return len(gente) >= 2 and len(gente) > len(valores) / 2 and any(_de_gente(l) for l in gente)


def _tabela_de_gente(ls: list) -> bool:
    """
    A tabela que tem a coluna de quem e, embaixo, ao menos duas linhas com nome e número: `Favorecido;Chave;Valor`,
    `Nome;Avos;Primeira parcela`, `Colaborador;Horas trabalhadas`. Não diz que é do DP, e por isso só levanta dúvida.
    """
    for i, l in enumerate(ls):
        if len(l) > 250 or not TEM_QUEM.search(l) or re.search(r"\d{3}|\d[.,]\d\d", l):
            continue
        resto = [re.sub(CPF, " ", x) for x in ls[i + 1 : i + 8]]
        por_pessoa = [x for x in resto if len(_palavras(x)) <= 10 and (_pode_ser_gente if " ; " in l else _de_gente)(x)]
        dinheiro = sum(1 for x in por_pessoa if re.search(rf"{VALOR}|\d+[.]\d\d\b", x))
        if dinheiro >= 2 or (TEM_DE_CASA.search(l) and sum(1 for x in por_pessoa if re.search(r"\d", x)) >= 2):
            return True
    return False


def _do_banco(topo: list, ls: list, lancamentos: list):
    """
    O extrato. Uma linha com "salário" ou "folha" é o que o Contábil precisa ver; de pessoal é só o relatório cujo
    corpo é a relação das pessoas e do que cada uma recebeu.
    """
    ds = [re.sub(r"\s+", " ", simples(x["descricao"])).strip() for x in lancamentos]
    if ds and not any(ds):
        # A coluna do nome não é a de histórico, e o extrato saiu sem descrição: vale a linha do arquivo.
        ds = [re.sub(r"[-\d.,/]*\d(?= ;|$)|;", " ", l).strip() for l in ls if DATADA.search(l)]
    gente = [d for d in ds if _de_gente(d)]
    puros = [d for d in gente if not OPERACAO.search(d)]
    maioria = lambda n: n >= 1 and n > len(ds) / 2
    titulo = [i for i in (*_titulos(ls, FOLHA), *_titulos(ls, HOLERITE)) if not FINANCEIRO.search(ls[i])]
    if any(i < len(topo) for i in titulo) and maioria(sum(1 for d in ds if not OPERACAO.search(d) and _pode_ser_gente(d))):
        return "folha", "relacao_da_folha"
    # O título no meio do extrato: vale se o que vem logo embaixo são só nomes.
    for i in titulo:
        seguintes = [l for l in ls[i + 1 : i + 9] if _com_valor(l)]
        so_nomes = [l for l in seguintes if _de_gente(l) and not OPERACAO.search(re.sub(r"^[\d/.\- ]+", "", l))]
        if len(so_nomes) >= 2 and len(so_nomes) > len(seguintes) / 2:
            return "folha", "relacao_da_folha"
    # No CSV, o nome e o motivo podem estar em colunas diferentes: vale a linha.
    ganham = max(sum(1 for d in gente if GANHA.search(d)), sum(1 for l in ls if (DATADA.search(l) or " ; " in l and _com_valor(l)) and GANHA.search(l) and (_pode_ser_gente if " ; " in l else _de_gente)(l)))
    if maioria(ganham) and ganham >= 2:
        return "folha", "nome_com_salario"
    topo_inteiro = " ".join(topo)
    # Só nomes, saindo da conta, e nada diz do que é.
    saiu = sum(1 for x in lancamentos if x["valor_centavos"] < 0 or x["conferir"])
    if maioria(len(puros)) and not DE_FORA.search(topo_inteiro) and ((len(puros) >= 2 and LOTE.search(topo_inteiro)) or (len(puros) >= 3 and saiu > len(ds) / 2)):
        return "folha", DUVIDA
    return None, None


def achar_pessoal(texto: str, tipo, confianca: float, lancamentos=(), de_banco: bool = False):
    """
    `(tipo de pessoal, sinal)` ou `(None, None)`. `lancamentos`: os do extrato que se leu. `de_banco`: é um extrato.
    """
    ls = _linhas(simples(texto))
    lancamentos = list(lancamentos)
    # A conta do FGTS é do trabalhador, e o extrato dela não é o do banco da empresa.
    if any("fgts" in l and "vinculada" in l for l in ls[:6]) and any(re.search(r"\b(?:trabalhador|empregad[oa])\b|\bpis\b", l) for l in ls[:12]):
        return "folha", "titulo"
    if de_banco or len(lancamentos) >= 3:
        # Antes do primeiro lançamento é o topo do papel.
        primeiro = next((i for i, l in enumerate(ls) if DATADA.search(l)), min(len(ls), 15))
        achado = _do_banco(ls[:primeiro], ls, lancamentos)
        if achado[0] or de_banco:
            return achado
        # A tabela com data de admissão e salário também parece um extrato.
    corrido = " \n ".join(ls)
    topo = " \n ".join(ls[:6])
    outro = next((i for i, l in enumerate(ls[:12]) if OUTRO_TITULO.search(l) and not FOLHA.search(l) and not HOLERITE.search(l)), None)
    coletivo = bool(COLETIVO.search(topo)) or bool(re.search(r"\bresposta\b.*\b(?:sumula|base legal|art\.)", corrido, re.S))
    # Conta com código (`3.1.01 Salarios e ordenados`): é o plano, o balancete ou o razão.
    contabil = bool(CONTABIL.search(topo)) or sum(1 for l in ls if re.match(r"\d(?:\.\d{1,4}){1,5}\b(?!,)", l)) >= 3
    com_valor = [l for l in ls if re.search(rf"{VALOR}|{NUMERO}", re.sub(CPF, " ", l))]
    gente_com_valor = [l for l in ls if _com_valor(re.sub(CPF, " ", l)) and _de_gente(re.sub(CPF, " ", l))]

    # O papel que se anuncia como do DP, antes de qualquer outro título.
    for padrao, qual in ((HOLERITE, "holerite"), (FOLHA, "folha")):
        for i in _titulos(ls, padrao):
            if "rendimento" in ls[i] and FINANCEIRO.search(" ".join(ls[max(0, i - 3) : i + 8])) and not DO_TRABALHO.search(corrido):
                continue
            if i < 12 and (outro is None or i < outro):
                return qual, "titulo"
            # Dentro de outro papel, o título vale com gente e valor logo embaixo.
            if not coletivo and any(_pode_ser_gente(l) and (_com_valor(l) or CPF_ESCRITO.search(l)) for l in ls[i + 1 : i + 6]):
                return qual, "titulo"
    if _colunas(ls, not coletivo):
        return "folha", "nome_com_salario"
    # Uma relação de gente com valor, num papel de que não se sabe o tipo, e nada que diga que é gente de fora: não se
    # sabe do que é, e fica com o DP até alguém dizer. Vale também debaixo de um título que fala do ofício.
    duas_pessoas = tipo is None and not de_banco and not DE_FORA.search(corrido) and not DE_OUTRA_GENTE.search(corrido) and not LIVRO.search(topo) and (_relacao_de_gente(ls) or _tabela_de_gente(ls))
    if coletivo:
        return ("folha", DUVIDA) if duas_pessoas else (None, None)
    # A relação por pessoa: CPF, nome e valores na linha. A de clientes e a de sócios têm a mesma cara, e se dizem.
    com_cpf = [l for l in ls if CPF_ESCRITO.search(l) and re.search(VALOR, CPF_ESCRITO.sub(" ", l)) and _pode_ser_gente(re.sub(CPF, " ", l))]
    fora = bool(DE_FORA.search(corrido))
    dentro = bool(DE_DENTRO.search(corrido))
    if com_cpf and dentro and (not fora or any(DE_DENTRO.search(l) and re.search(r"relacao|detalhamento|por trabalhador|por empregado|lista", l) for l in ls)):
        return "folha", "relacao_de_pessoas"
    # O conferente por CPF não traz o nome: duas pessoas, com o valor de cada uma, num papel que fala da folha.
    if dentro and not fora and sum(1 for l in ls if CPF_ESCRITO.search(l) and re.search(VALOR, CPF_ESCRITO.sub(" ", l))) >= 2:
        return "folha", "relacao_de_pessoas"
    if any(re.search(r"detalhamento|relacao|discriminacao|individualiza", l) and re.search(r"\bcpf\b|trabalhador|empregad|funcionari|colaborador", l) and any(_de_gente(x) and _com_valor(x) for x in ls[i : i + 6]) for i, l in enumerate(ls)):
        return "folha", "relacao_de_pessoas"
    # O papel que identifica o trabalhador e traz os valores dele: o totalizador do eSocial, o extrato do FGTS.
    if com_valor and any(re.search(r"\b(?:cpf|nome|matricula|pis|nit) d[oa] (?:trabalhador|empregad[oa]|funcionari[oa]|colaborador)\b\W*\w", l) for l in ls):
        return "folha", "relacao_de_pessoas"
    if com_valor and not contabil and any(ROTULO_DE_CASA.search(l) for l in ls):
        return "folha", "relacao_de_pessoas"
    # O que se manda pagar aos empregados, com os nomes embaixo.
    if any(re.search(r"\b(?:pagar|pagamentos?|creditar|creditos?|depositar) (?:a|aos?|as|para (?:os?|as?)) (?:funcionari|empregad|colaborador|equipe)", l) and sum(1 for x in ls[i + 1 : i + 6] if _com_valor(x) and _pode_ser_gente(x)) >= 2 for i, l in enumerate(ls)):
        return "folha", "relacao_de_pessoas"
    # O que se desconta ou se lança na folha de cada um.
    if len(gente_com_valor) >= 2 and re.search(r"\bdesc\w*\.? (?:em |na |d[ao] )?folha\b|\blancar (?:em|na) folha\b|\bdescontar dos (?:empregad|funcionari)", corrido):
        return "folha", "relacao_de_pessoas"
    # O salário escrito ao lado de quem o ganha.
    for i, l in enumerate(ls):
        if SALARIO.search(l) and not (contabil or (outro is not None and re.search(r"total|sobre", l))):
            perto = ls[max(0, i - 6) : i + 5]
            if any(_de_gente(x) or re.search(r"\b(?:nome|empregad[oa]|funcionari[oa]|colaborador|trabalhador)\b ?: ?\w", x) for x in perto):
                return "folha", "nome_com_salario"
    # A matrícula é de empregado se vem com o nome e o que se paga. A do consumo e a do imóvel não são.
    if not CONSUMO.search(corrido) and any(re.search(r"\bmatr(?:icula)?s?\b", l) and _de_gente(l) and _com_valor(l) for l in ls):
        return "folha", "matricula"
    # A remessa ao banco diz o tipo do serviço: 30 é pagamento de salários.
    if re.search(r"\btipo (?:de |do )?servico\W{0,5}30\b|^\d{7}1c30", corrido, re.M):
        return "folha", "remessa_de_salarios"
    if not contabil:
        partes = [p for p in CORPO if p.search(corrido)]
        verbas = [p for p in VERBAS if p.search(corrido)]
        if com_valor and (len(partes) >= 3 or (len(partes) >= 2 and outro is None)):
            return "holerite", "corpo_de_holerite"
        if com_valor and outro is None and len(verbas) >= 2:
            return "folha", "verbas_de_rescisao"
    if outro is None and not DE_FORA.search(topo):
        # O que se paga a gente, com o nome do ofício no topo: `13o salario 2026`, `Comissoes outubro`.
        if len(gente_com_valor) >= 1 and re.search(r"\b(?:salarios?|13\W?o? sal|decimo terceiro|pro-? ?labore|ferias|comissoes|plr|participacao nos (?:lucros|resultados)|holerite|vale-? ?(?:transporte|refeicao|alimentacao))", topo):
            return "folha", "relacao_de_pessoas"
        # O lote com nomes de gente, sem dizer do que é.
        if len(gente_com_valor) >= 2 and len(gente_com_valor) > len([l for l in ls if _com_valor(l) and not re.search(r"\btotal\b", l)]) / 2 and LOTE.search(topo):
            return "folha", DUVIDA
        # O papel que cita o holerite ou a folha de alguém, com nome e valor, e não se anuncia como outra coisa.
        lista = [l for l in ls if _com_valor(l) and _pode_ser_gente(re.sub(CPF, " ", l)) and len(_palavras(l)) <= 10]
        if LOTE.search(topo) and len(lista) >= 2 and re.search(r"\bsalarios?\b|\bequipe\b|\b1/3\b|\bferias\b|dia util", corrido):
            return "folha", DUVIDA
        n = _assuntos(" ".join(ls))
        if not contabil and (n >= 4 or (n >= 3 and (len(lista) >= 2 or CPF_ESCRITO.search(corrido) or any(_de_gente(l) or ROTULADO.search(l) for l in ls)))):
            return "folha", DUVIDA
        if re.search(r"\bholerites?\b|\bcontra-?cheques?\b|\bfolha de (?:pagamento|salarios?)\b|\brescisao\b|\bcredito de salarios?\b", corrido) and any(_de_gente(l) for l in ls) and com_valor:
            return "folha", DUVIDA
    return ("folha", DUVIDA) if duas_pessoas else (None, None)


# ---- o limiar fraco: vale só para o leitor não confirmar o tipo sozinho

# O papel pode ser de alguém sem a estrutura de um papel do DP: o recibo do acerto, a guia da contribuição assistencial,
# a procuração para sacar a verba. Aqui basta a palavra. `$` no fim: a palavra inteira, e não o começo dela.
VOCABULARIO = (
    "rescis", "acerto$", "verba$", "verbas$", "empregad", "funcionari", "colaborador", "trabalhador", "salari", "ordenado$", "ferias$", "13o$", "13 sal", "decimo terceiro", "pro-labore", "pro labore", "prolabore", "pensao", "pensionista",
    "hora extra", "horas extra", "ponto$", "afastament", "afastad", "dispensa$", "dispensad", "demiss", "demitid", "desligament", "aviso previo", "admissao", "admitid", "ctps", "holerite", "contracheque", "contra-cheque", "folha de pag",
    "contribuicao sindical", "contribuicao assistencial", "contribuicao confederativa", "contribuicao negocial", "vale transporte", "vale-transporte", "estagiari", "diarista", "gratificac",
)
CITA = re.compile(r"\b(?:" + "|".join(re.escape(_borrado(x.rstrip("$"))) + (r"\b" if x.endswith("$") else "") for x in VOCABULARIO) + ")")
# O ponto que é lugar e a dispensa que é de papel.
NAO_CITA = re.compile(_borrado("ponto") + r" (?:de (?:" + "|".join(_borrado(x) for x in ("venda", "encontro", "partida", "referencia", "atendimento", "vista", "equilibrio")) + ")|" + _borrado("comercial") + "|" + _borrado("facultativo") + ")|" + _borrado("dispensa") + r" (?:de|da) (?:" + "|".join(_borrado(x) for x in ("licitac", "emiss", "retenc", "apresent", "alvara", "autentic", "reconhec")) + ")")
# A guia de tributo da empresa: fala de empregados e de salários em bloco, sem dizer de quem.
ARRECADACAO = re.compile(r"documento de arrecadacao|\bdarf\b|\bdas\b|\bdae\b|\bgare\b|guia da previdencia social|\bgps\b|guia do fgts|\bfgts digital\b|\bgfd\b|\bgrf\b")
# Quem paga é empresa: o CNPJ (numérico ou alfanumérico), inteiro ou só a raiz, ou a razão social. E não é o autônomo, que se identifica pelo NIT.
DE_EMPRESA = re.compile(r"\d{2}\.?\d{3}\.?\d{3}/\d{4}-?\d{2}|\b[0-9a-z]{2}\.[0-9a-z]{3}\.[0-9a-z]{3}/[0-9a-z]{4}-\d{2}\b|\bcnpj\b\D{0,30}\d{2}\.\d{3}\.\d{3}|\bcnpj\b\W{0,10}[0-9a-z]{2}\.[0-9a-z]{3}\.[0-9a-z]{3}\b|\b(?:ltda|eireli|epp|s[./]a)\b")
# `PIS` é também o tributo, e o campo da GPS se chama `NIT/PIS/PASEP`: só vale com o número da pessoa ao lado.
DE_AUTONOMO = re.compile(r"\b(?:autonomo|domestic\w*)\b|\b(?:nit|pis|pasep|nis)\b\D{0,25}\d{3}\W?\d{5}\W?\d{2}\W?\d(?![\d/]|[.,-]\d)")


# As escritas de um CPF que não são a do costume (`CPF_ESCRITO`). Só para `achar_pessoa`: ali o erro custa uma olhada, e na
# dúvida o papel espera uma pessoa. As distorções vêm juntas (colado a uma palavra, com letra no lugar de algarismo, partido,
# sem o zero da frente), e por isso toda procura aceita a letra que o OCR põe no lugar de um algarismo.
LETRAS_DE_OCR = {"o": "0", "d": "0", "u": "0", "q": "09", "i": "1", "l": "1", "|": "1", "!": "1", "z": "2", "s": "5", "g": "69", "b": "68"}
_D = r"[\doduqil|!zsgb]"
_ENTRE = r"(?:[^\w|!]|_){0,3}"
# `cpf` não começa nem termina palavra nenhuma: colado, ainda é o rótulo. Menos na companhia de luz.
ROTULO_CPF = re.compile(r"(?<![a-z])c\W{0,2}p\W{0,2}f(?=[^a-z]|s\b|mf\b)|cpf(?!l\b|l[a-z])")
# Onze algarismos, juntos ou separados, que não são o pedaço de um número maior.
ONZE = re.compile(rf"(?=(?<!\d)(?<!\d[.,/-])(\d(?:[\W_]{{0,3}}\d){{10}})(?!\d)(?![.,/-]\d))")
ONZE_TROCADO = re.compile(rf"(?=(?<!\d)(?<!\d[.,/-])({_D}(?:{_ENTRE}{_D}){{10}})(?!\d)(?![.,/-]\d))")
MASCARADO = re.compile(rf"(?<![\w*])(?=[^\d]{{0,30}}\d)(?:[\doilsbzgq*#•x]{_ENTRE}){{10}}[\doilsbzgq*#•x](?![\w*])")
SO_ESTRELA = re.compile(rf"[*#•]{{3}}[\W_]?{_D}{{3}}[\W_]?{_D}{{3}}[\W_]?[*#•]{{2}}(?!\d)")
CURTO_DE_CPF = re.compile(rf"(?<![\d.,/-])({_D}{{1,2}}\.?{_D}{{3}}\.?{_D}{{3}}-?{_D}{{2}})(?!\w|[.,/-]\d)")
MAIOR_QUE_CPF = re.compile(r"\d{12,}|(?<!\d)(?:\d{4} ){10}\d{4}(?!\d)|(?<!\d)\d{2} ?\. ?\d{3} ?\. ?\d{3} ?/ ?\d{4} ?- ?\d{2}(?!\d)")
# O rótulo com o número pela metade ou escondido: `CPF final 447-05`, `CPF de final 447`, `CPF ***.***.447-05`, `CPF n. 447-05`.
_LIGA_AO_NUMERO = r"(?:\d{1,2}[\W_]+(?=(?:primeir|ultim|digit|algaris))|(?:final|finais|fim|termin\w*|finaliz\w*|inici\w*|comec\w*|primeiros|ultimos|digitos?|algarismos?|parcial|parte|em|com|n|no|nr|nro|num|numeros?|sob|de|d[oa]s?|os?|titular|e)(?![a-z]))"
_PEDACO = r"[*#•x.\-\s]*[\doilsbzgq]?[\doilsbzgq*#•x.\-]*"
PELA_METADE = re.compile(rf"[\W_]*(?:{_LIGA_AO_NUMERO}[\W_]*){{0,7}}(?<![a-z])({_PEDACO})(?![a-z\d/%º°ª]|,\d|\s*%)")
METADE_ANTES = re.compile(rf"\b(?:final|finais|terminad[oa]|terminacao|digitos)\b[\W_]*(?:em\b[\W_]*)?([\doilsbzgq.\-]{{2,}})[\W_]+(?:(?:do|de|no|deste|desse|meu|seu)[\W_]+){{0,2}}cpf(?![a-z])")
# O número ao lado de um nome. A planilha come o zero da frente: `Joao Pereira 1234567890 2.150,00`.
AO_LADO = re.compile(rf"(?<![\w.,/|!-])({_D}{{9,11}}|{_D}{{1,3}}\.{_D}{{3}}\.{_D}{{3}}[-/.]?{_D}{{2}})(?![\w/|!]|[.,-]\d)")
# O que se numera e não é gente: `Nosso Numero 12345678901`, `Conta Contrato 1234567890`.
SE_NUMERA = re.compile(r"\b(?:n|no|nr|nro|num|numeros?|codigos?|cod|contas?|contratos?|clientes?|pedidos?|protocolos?|inscric\w*|ie|im|nosso|documentos?|doc|referencias?|ref|fones?|tel\w*|celular|whatsapp|notas?|serie|chave|instalac\w*|processos?|autentic\w*|barras|boletos?|control\w*|registros?|fiscal|estadual|municipal|federal|unidades?|consumidor\w*|medidor|guias?|totais|parcelas?|lotes?|nsu|aut|id|identific\w*|receita|apurac\w*|competencia|periodo|vencimento|emissao|data|hora|terminal|operac\w*|transac\w*|pagamento|pagavel|qualquer|convenio|carteira|beneficiario|cedente|sacado|agencia|banco|item|itens|produtos?|ordem|os|nire|cnae|cep|ncm|placa|renavam|chassi|apolice|proposta|orcamento|bilhete|ticket|senha|versao|via|pagina|folhas?|livro|rua|avenida|av|bairro|cidade|site|www|email)\b")


def _numero(s: str) -> str:
    return re.sub(r"[^\w|!]|_", "", s)


def _leituras(s: str) -> list:
    """O número com cada letra lida como o algarismo a que se parece. `g`, `b` e `q` se parecem com dois."""
    opcoes = [""]
    for c in _numero(s):
        opcoes = [x + d for x in opcoes for d in LETRAS_DE_OCR.get(c, c)]
    return opcoes


def _algarismos(s: str) -> int:
    return sum(c.isdigit() for c in s)


def _trocado(s: str) -> bool:
    """
    Com cada letra lida como o algarismo a que se parece, é um CPF? Sem rótulo, só vale se o dígito verificador fecha:
    `390.533.447-O5`. Partido por espaços, com menos algarismos, são palavras (`sob`, `do`), e não um número.
    """
    # O traço em pé também separa colunas (`|i010|g|9.00|`): com ele, quase tudo tem de ser algarismo.
    basta = 8 if re.search(r"[|!]", s) else 7 if re.search(r"\s", s) else 4
    return _algarismos(s) >= basta and _como_cpf(s) and any(cpf_valido(x) for x in _leituras(s))


def _sem_cnpj(m) -> str:
    """Só sai o CNPJ de dígito verificador certo: `PIX39053344705` e `PIX39O53344705` têm a forma de um alfanumérico, e são o CPF de alguém."""
    if not cnpj_valido(m[0]):
        return m[0]
    # Com a barra, foi escrito como CNPJ. Sem ela, vale também o que vem colado depois: `CHAVE202S41169-30`.
    com_o_resto = m.string[m.start() : m.end() + 4].lower()
    return m[0] if "/" not in m[0] and any(_trocado(x[1]) for x in ONZE_TROCADO.finditer(com_o_resto)) else " # "


def _como_cpf(s: str) -> bool:
    """Os onze vêm juntos, partidos onde o CPF se parte (3, 6 e 9), ou um a um, como nos quadrinhos do formulário?"""
    grupos = [len(g) for g in re.split(r"(?:[^\w|!*#•]|_)+", s) if g]
    ate, quebras = 0, set()
    for g in grupos[:-1]:
        ate += g
        quebras.add(ate)
    return quebras <= {3, 6, 9} or len(grupos) == 11


def _sem_os_outros(corrido: str) -> str:
    """Sem a linha digitável, a chave de nota, o CNPJ e o número comprido, que têm onze algarismos seguidos e não são um CPF."""
    s = re.sub(r"[\u2010-\u2015\u2212]", "-", corrido)
    return MAIOR_QUE_CPF.sub(" # ", _CNPJ_NO_TEXTO.sub(_sem_cnpj, _LINHA_DIGITAVEL.sub(" # ", s).upper()).lower())


def achar_cpf(corrido: str) -> bool:
    """
    Há um CPF aqui, seja como for que o escreveram? Com o rótulo por perto, basta a forma, o dígito verificador ou um
    pedaço do número; sem ele, a forma e o dígito verificador.
    """
    if CPF_ESCRITO.search(corrido):
        return True
    s = _sem_os_outros(corrido)
    if any(_algarismos(m[0]) >= 3 for m in SO_ESTRELA.finditer(s)) or any(_como_cpf(m[1]) and cpf_valido(re.sub(r"\D", "", m[1])) for m in ONZE.finditer(s)):
        return True
    if any(_trocado(m[1]) for m in ONZE_TROCADO.finditer(s)):
        return True
    if any(_algarismos(m[1]) >= 1 for m in METADE_ANTES.finditer(s)):
        return True
    for r in ROTULO_CPF.finditer(s):
        perto = s[r.end() : r.end() + 70]
        for m in (*ONZE.finditer(perto), *ONZE_TROCADO.finditer(perto)):
            if m.start() <= 30 and _algarismos(m[1]) >= 5 and (_como_cpf(m[1]) or any(map(cpf_valido, _leituras(m[1])))):
                return True
        if (m := MASCARADO.search(perto)) and m.start() <= 30 and _como_cpf(m[0]):
            return True
        # A planilha come o zero da frente.
        if any(m.start() <= 30 and _algarismos(m[1]) >= 4 and any(cpf_valido(x.zfill(11)) for x in _leituras(m[1])) for m in CURTO_DE_CPF.finditer(perto)):
            return True
        if (m := PELA_METADE.match(re.sub(r"\b(final|finais|fim|em)(?=[\doilsbzgq]{0,2}\d|[oilsbzgq]{2,}\b)", r"\1 ", perto))) and _algarismos(m[1]) >= 1 and sum(c in LETRAS_DE_OCR or c.isdigit() for c in m[1]) >= 2:
            return True
    return False


def _numero_ao_lado(l: str) -> bool:
    """
    Na linha de um nome, um número do tamanho de um CPF: dez ou onze algarismos seguram o papel, mesmo sem o dígito
    verificador, que uma troca do OCR basta para desfazer; nove, só com ele.
    """
    l = _sem_os_outros(l)
    for m in AO_LADO.finditer(l):
        if _algarismos(m[1]) < 4:
            continue
        resto = re.sub(rf"{VALOR}|\bcpf\b", " ", l[: m.start()] + " " + l[m.end() :])
        confere = any(cpf_valido(x.zfill(11)) for x in _leituras(m[1]))
        if confere and _pode_ser_gente(resto):
            return True
        if len(_numero(m[1])) >= 10 and (_de_gente(resto) or (_pode_ser_gente(resto) and not SE_NUMERA.search(resto) and len(_palavras(resto)) <= 6)):
            return True
    return False


def achar_pessoa(texto: str, tipo) -> str | None:
    """
    O papel traz qualquer sinal de uma pessoa física ou de relação de trabalho? "cpf", "lista_de_pessoas",
    "vocabulario" ou None. Não fecha nada para a equipe: só impede que o tipo que o leitor achou valha sozinho.
    """
    ls = _linhas(simples(texto))
    corrido = " ".join(ls)
    if achar_cpf(corrido) or re.search(r"<cpf>\s*\d", texto, re.I):
        return "cpf"
    gente = [l for l in ls if _de_gente(l)]
    if any(map(_numero_ao_lado, ls)):
        return "cpf"
    soltos = sum(1 for l in ls if re.fullmatch(rf"\W*{VALOR}\W*", l))
    if sum(1 for l in gente if _com_valor(l)) >= 2 or (soltos >= 2 and sum(1 for l in gente if not re.search(r"\d", l)) >= 2):
        return "lista_de_pessoas"
    if tipo == "guia" and not gente and ARRECADACAO.search(" ".join(ls[:4])) and DE_EMPRESA.search(corrido) and not DE_AUTONOMO.search(corrido):
        return None
    return "vocabulario" if CITA.search(NAO_CITA.sub(" ", _borrado(corrido))) else None
