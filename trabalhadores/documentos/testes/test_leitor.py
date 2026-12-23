import json
import os
import subprocess
import sys

import pytest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [AQUI, os.path.dirname(AQUI)]
import exemplos as ex  # noqa: E402
from heild_leitor.campos import achar_cnpjs, cnpj_valido, cpf_valido, digitos_do_cnpj, extrair, normalizar_cnpj, tipo_do_texto  # noqa: E402
from heild_leitor.extrato import _centavos, ler_csv  # noqa: E402


def ler(tmp_path, dados, tipo, extensao=""):
    """Pelo programa, como a ponte chama: outro processo, sem variável de ambiente."""
    entrada = tmp_path / "entrada"
    entrada.write_bytes(dados)
    r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(AQUI), "leitor.py"), "--entrada", str(entrada), "--saida", str(tmp_path), "--tipo", tipo, "--extensao", extensao],
                       capture_output=True, env={"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "OMP_THREAD_LIMIT": "1"}, timeout=120)
    return r.returncode, json.loads(r.stdout) if r.returncode == 0 else None, (tmp_path / "texto.txt").read_text() if (tmp_path / "texto.txt").exists() else ""


def test_guia_em_pdf(tmp_path):
    c, r, texto = ler(tmp_path, ex.pdf(ex.GUIA), "application/pdf")
    assert c == 0 and r["origem_texto"] == "pdf" and r["tipo"] == "guia" and r["confianca"] >= 0.8
    assert r["campos"] == {"cnpjs": ["12345678000195"], "cpfs": [], "competencia": "2026-10", "vencimento": "2026-11-20", "data_emissao": None, "valor_centavos": 123456, "codigo_barras": "858000000123345603282631320072026315123456789012", "numero": "07.20.26315.1234567-8"}
    assert "Padaria Exemplo" in texto
    assert (tmp_path / "miniatura.webp").read_bytes()[:4] == b"RIFF"


@pytest.mark.parametrize("dados,tipo", [(ex.foto(ex.HOLERITE), "image/png"), (ex.foto(ex.HOLERITE, "JPEG"), "image/jpeg"), (ex.pdf_digitalizado(ex.HOLERITE), "application/pdf")], ids=["png", "jpeg", "pdf"])
def test_ocr_em_portugues_devolve_campos(tmp_path, dados, tipo):
    c, r, texto = ler(tmp_path, dados, tipo)
    assert c == 0 and r["origem_texto"] == "ocr" and r["tipo"] == "holerite" and r["confianca"] >= 0.8
    assert r["campos"]["cnpjs"] == ["12345678000195"] and r["campos"]["cpfs"] == ["52998224725"]
    assert r["campos"]["competencia"] == "2026-10" and r["campos"]["valor_centavos"] == 228735
    assert "Salário" in texto and r["miniatura"]


def test_extrato_ofx(tmp_path):
    c, r, _ = ler(tmp_path, ex.OFX, "application/x-ofx", "ofx")
    e = r["extrato"]
    assert c == 0 and r["tipo"] == "extrato" and (e["banco"], e["agencia"], e["conta"], e["inicio"], e["fim"], e["saldo_final_centavos"]) == ("Banco Fictício", "1234", "567890", "2026-10-01", "2026-10-31", 146410)
    assert e["lancamentos"] == [{"data": "2026-10-02", "descricao": "PIX RECEBIDO · Cliente A & Filhos", "valor_centavos": 50000, "id": "A1"}, {"data": "2026-10-05", "descricao": "TARIFA", "valor_centavos": -3590, "id": "A2"}]


def test_extrato_csv(tmp_path):
    _, r, _ = ler(tmp_path, ex.CSV, "text/csv", "csv")
    assert r["tipo"] == "extrato" and r["campos"]["competencia"] == "2026-10" and r["extrato"]["saldo_final_centavos"] == 146410
    assert [(x["data"], x["valor_centavos"], x["id"]) for x in r["extrato"]["lancamentos"]] == [("2026-10-02", 50000, "111"), ("2026-10-05", -3590, "112")]


def test_csv_com_credito_e_debito():
    e = ler_csv("Data,Descrição,Crédito,Débito\n2026-10-02,Venda,\"1,234.50\",\n2026-10-03,Compra,,99.90\n")
    assert [x["valor_centavos"] for x in e["lancamentos"]] == [123450, -9990]
    assert ler_csv("nome;idade\nAna;3\n") is None


def test_extrato_pdf(tmp_path):
    _, r, _ = ler(tmp_path, ex.pdf(ex.EXTRATO), "application/pdf")
    e = r["extrato"]
    assert r["tipo"] == "extrato" and e["formato"] == "pdf" and e["conta"] == "56789-0" and e["agencia"] == "1234" and e["saldo_final_centavos"] == 126410
    assert [x["valor_centavos"] for x in e["lancamentos"]] == [50000, -3590, -20000]


def test_nfse_xml_sem_entidade_externa(tmp_path):
    c, r, texto = ler(tmp_path, ex.NFSE, "application/xml", "xml")
    assert c == 0 and r["tipo"] == "nfse" and r["campos"]["valor_centavos"] == 98050 and r["campos"]["numero"] == "4321" and r["campos"]["competencia"] == "2026-10"
    assert "root:" not in texto and "&fora;" in texto


def test_recusas(tmp_path):
    assert ler(tmp_path, ex.pdf(ex.GUIA, senha="segredo"), "application/pdf")[0] == 3
    assert ler(tmp_path, b"%PDF-1.4 lixo", "application/pdf")[0] == 2
    assert ler(tmp_path, b"nao e imagem", "image/png")[0] == 2


def test_imagem_bomba_nao_abre(tmp_path):
    import io

    from PIL import Image

    b = io.BytesIO()
    Image.new("1", (20_000, 20_000)).save(b, "PNG")
    assert ler(tmp_path, b.getvalue(), "image/png")[0] == 2


def test_digitos_e_valores():
    assert cnpj_valido("12345678000195") and not cnpj_valido("12345678000190") and not cnpj_valido("0" * 14)
    assert cpf_valido("52998224725") and not cpf_valido("52998224724")
    assert [_centavos(x) for x in ("1.234,56", "1234.56", "-10,00", "10,00 D", "(5,00)", "R$ 7,10", "1.000", "abc")] == [123456, 123456, -1000, -1000, -500, 710, 100000, None]


ALFA = "12ABC34501DE35"  # o exemplo da Receita: 12.ABC.345/01DE-35


def test_cnpj_a_mesma_regra_do_dominio():
    """Os casos de servidor/test/cnpj.test.ts."""
    for x in ("12.ABC.345/01DE-35", " 12.abc.345/01de-35 "):
        assert normalizar_cnpj(x) == ALFA
    assert normalizar_cnpj("11.222.333/0001-81") == normalizar_cnpj("11222333000181") == "11222333000181"
    for ruim in ("", None, "1122233300018", "112223330001811", "12ABC34501DE3X", "12ABC34501DEAB", "11.222.333/0001_81", "12ÃBC34501DE35"):
        assert normalizar_cnpj(ruim) is None
    assert [digitos_do_cnpj(b) for b in ("12ABC34501DE", "12.ABC.345/01DE", "112223330001", "000000000001", "12ABC34501D")] == ["35", "35", "81", "91", None]
    assert all(cnpj_valido(b) for b in (ALFA, "12.ABC.345/01DE-35", "12.abc.345/01de-35", "11.222.333/0001-81", "00.000.000/0001-91"))
    assert not any(cnpj_valido(r) for r in ("12ABC34501DE36", "12ABD34501DE35", "11.222.333/0001-82", "0" * 14, "1" * 14, "A" * 12 + "00", "", None))
    texto = "Tomador: Padaria Pão Quente Ltda, CNPJ 11.222.333/0001-81. Prestador 12.abc.345/01de-35 (filial). Protocolo 11222333000182; RESPONSABILIDADE; de novo 11222333000181."
    assert achar_cnpjs(texto) == ["11222333000181", ALFA]
    assert achar_cnpjs("https://portal.exemplo.gov.br/empresa/12ABC34501DE35/guias?ie=123456789") == [ALFA]


def test_cnpj_com_letras_no_texto_e_no_xml(tmp_path):
    # O último bloco do boleto também tem 14 algarismos, aqui com dígitos de CNPJ válido.
    c, _, _ = extrair("CNPJ 12.ABC.345/01DE-35 Boleto 00190.50095 40144.816069 06809.350314 3 11222333000181")
    assert c["cnpjs"] == [ALFA] and c["codigo_barras"].endswith("11222333000181")
    xml = f'<?xml version="1.0"?><nfeProc><NFe><infNFe><emit><CNPJ>{ALFA}</CNPJ></emit></infNFe></NFe></nfeProc>'.encode()
    cod, r = ler(tmp_path, xml, "application/xml")[:2]
    assert cod == 0 and r["campos"]["cnpjs"] == [ALFA]


def test_duvida_fica_abaixo_do_corte():
    assert tipo_do_texto("vencimento codigo de barras")[1] < 0.8
    assert tipo_do_texto("bom dia")[0] is None
    c, _, _ = extrair("Vencimento: 31/02/2026 CNPJ 11.111.111/1111-11")
    assert c["vencimento"] is None and c["cnpjs"] == []
