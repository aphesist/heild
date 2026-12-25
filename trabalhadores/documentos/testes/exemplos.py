"""Exemplos fictícios: empresas, pessoas, contas e valores inventados (CNPJ e CPF só com dígito válido)."""
import io
import os

import reportlab
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

# A fonte que vem com o reportlab: tem os acentos e é a mesma em qualquer máquina.
FONTE = ImageFont.truetype(os.path.join(os.path.dirname(reportlab.__file__), "fonts", "Vera.ttf"), 36)
CNPJ = "12.345.678/0001-95"
CPF = "529.982.247-25"

GUIA = ["Documento de Arrecadação do Simples Nacional", f"CNPJ {CNPJ}   Padaria Exemplo Ltda", "Período de Apuração: 10/2026", "Data de Vencimento: 20/11/2026", "Número do Documento: 07.20.26315.1234567-8", "Valor Total do Documento R$ 1.234,56",
        "85800000012 3 34560328263 1 32007202631 5 12345678901 2"]
HOLERITE = ["Recibo de Pagamento de Salário", f"Empregador: Padaria Exemplo Ltda  CNPJ {CNPJ}", "Folha Mensal - Outubro de 2026", f"Maria Fictícia da Silva  CPF {CPF}", "Salário Base 2.500,00", "Líquido a Receber 2.287,35"]
EXTRATO = ["Banco Fictício S.A.", "Extrato de conta corrente", "Agência: 1234  Conta: 56789-0", "Período: 01/10/2026 a 31/10/2026", "01/10 SALDO ANTERIOR 1.000,00", "02/10 PIX RECEBIDO CLIENTE A 500,00 1.500,00", "05/10 TARIFA MENSAL -35,90 1.464,10",
           "10/10 PAGAMENTO FORNECEDOR B 200,00 D 1.264,10", "31/10 SALDO FINAL 1.264,10"]

OFX = """OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Banco Fict\xedcio<FID>999</FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>999<BRANCHID>1234<ACCTID>567890</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261001<DTEND>20261031
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261002120000[-3:BRT]<TRNAMT>500.00<FITID>A1<NAME>PIX RECEBIDO<MEMO>Cliente A &amp; Filhos</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261005<TRNAMT>-35.90<FITID>A2<MEMO>TARIFA</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1464.10<DTASOF>20261031</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
""".encode("cp1252")
CSV = "Extrato fictício\nData;Histórico;Documento;Valor;Saldo\n02/10/2026;PIX recebido;111;500,00;1.500,00\n05/10/2026;Tarifa;112;-35,90;1.464,10\n31/10/2026;SALDO DO DIA;;1.464,10;1.464,10\n".encode("cp1252")
NFSE = f"""<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE x [<!ENTITY fora SYSTEM "file:///etc/passwd">]>
<CompNfse><Nfse><InfNfse><Numero>4321</Numero><DataEmissao>2026-10-15T10:00:00</DataEmissao><Competencia>2026-10-01</Competencia><ValorLiquidoNfse>980.50</ValorLiquidoNfse>
<Cnpj>12345678000195</Cnpj><Obs>&fora;</Obs></InfNfse></Nfse></CompNfse>""".encode()


def pdf(linhas, senha=None, paginas=1) -> bytes:
    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4, encrypt=senha)
    for _ in range(paginas):
        y = 780
        for l in linhas:
            c.drawString(50, y, l)
            y -= 24
        c.showPage()
    c.save()
    return b.getvalue()


def pdf_em_paginas(paginas) -> bytes:
    """Uma lista de linhas por página; `None` é uma página digitalizada, sem texto."""
    from reportlab.lib.utils import ImageReader

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    for linhas in paginas:
        if linhas is None:
            c.drawImage(ImageReader(io.BytesIO(foto(["."]))), 0, 300, width=595, height=396)
        for i, l in enumerate(linhas or []):
            c.drawString(50, 780 - 24 * i, l)
        c.showPage()
    c.save()
    return b.getvalue()


def foto(linhas, formato="PNG") -> bytes:
    """O mesmo documento como imagem, para o OCR."""
    img = Image.new("RGB", (1654, 1100), "white")
    d = ImageDraw.Draw(img)
    for i, l in enumerate(linhas):
        d.text((80, 80 + i * 90), l, fill="black", font=FONTE)
    b = io.BytesIO()
    img.save(b, formato)
    return b.getvalue()


def pdf_digitalizado(linhas) -> bytes:
    from reportlab.lib.utils import ImageReader

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    c.drawImage(ImageReader(io.BytesIO(foto(linhas))), 0, 300, width=595, height=396)
    c.showPage()
    c.save()
    return b.getvalue()


if __name__ == "__main__":
    # Grava os exemplos numa pasta (usados pelos testes em TypeScript).
    import pathlib
    import sys

    pasta = pathlib.Path(sys.argv[1])
    pasta.mkdir(parents=True, exist_ok=True)
    for nome, dados in {"das-10-2026.pdf": pdf(GUIA), "holerite-foto.png": foto(HOLERITE), "guia-digitalizada.pdf": pdf_digitalizado(GUIA), "extrato.pdf": pdf(EXTRATO), "extrato.ofx": OFX, "extrato.csv": CSV, "nota.xml": NFSE, "senha.pdf": pdf(GUIA, senha="segredo")}.items():
        (pasta / nome).write_bytes(dados)
