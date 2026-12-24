"""Do arquivo ao resultado: texto (do PDF ou por OCR), campos, extrato e miniatura."""
import os
import re
import shutil
import subprocess
from decimal import ROUND_HALF_UP, Decimal

from .campos import extrair, simples, tipo_do_texto, vazios
from .extrato import avisos_do_extrato, ler_csv, ler_ofx, ler_texto
from .pessoal import ESOCIAL, achar_pessoa, achar_pessoal

PAGINAS_TEXTO = 300
PAGINAS_OCR = 15
TETO_TEXTO = 2_000_000
PIXELS = 40_000_000
MINIATURA = (400, 566)


# O extrato que o banco emite. `Extrato mensal` é relatório de folha, e o do pagamento da folha é de pessoal (`pessoal.py`).
DO_BANCO = re.compile(r"\bextrato (?:de |da |do )?(?:conta|bancario|consolidado|c/c)|(?s:\A(?=.*\bextrato\b)(?=.*\bag(?:encia|\.))(?=.*\b(?:conta|c/c)\b))")


class NaoLeu(Exception):
    pass


class ComSenha(Exception):
    pass


def _ocr(imagem, pasta: str) -> str:
    """Tesseract em português. Sem ele instalado, segue sem texto (vira aviso)."""
    if not shutil.which("tesseract"):
        raise FileNotFoundError("tesseract")
    alvo = os.path.join(pasta, "ocr.png")
    cinza = imagem.convert("L")
    maior = max(cinza.size)
    # Foto pequena: o Tesseract lê melhor perto de 300 pontos por polegada (A4 ≈ 3500 px).
    if maior < 1800:
        f = min(3, 2400 / maior)
        cinza = cinza.resize((round(cinza.width * f), round(cinza.height * f)))
    elif maior > 4500:
        cinza.thumbnail((4500, 4500))
    cinza.save(alvo)
    try:
        r = subprocess.run(["tesseract", alvo, "stdout", "-l", "por", "--psm", "3", "--dpi", "300"], capture_output=True, timeout=60, check=False)
        return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else ""
    except subprocess.TimeoutExpired:
        return ""
    finally:
        os.unlink(alvo)


def _miniatura(imagem, pasta: str) -> bool:
    m = imagem.convert("RGB")
    m.thumbnail(MINIATURA)
    m.save(os.path.join(pasta, "miniatura.webp"), "WEBP", quality=70)
    return True


# Logotipo, código de barras e QR somam menos que isto da página. Mais que isto pode ter texto que o PDF não traz escrito.
AREA_DE_IMAGEM = 0.1


def _so_imagem(pagina) -> bool:
    """As imagens da página, somadas, cobrem o bastante para ter texto nelas? A digitalização em tiras é uma imagem só."""
    import pypdfium2.raw as crua

    l, a = pagina.get_size()
    soma = 0.0
    try:
        # Dentro de um grupo, a posição é a do grupo: conta a área dele inteiro.
        for o in pagina.get_objects(max_depth=1):
            if o.type == crua.FPDF_PAGEOBJ_IMAGE or (o.type == crua.FPDF_PAGEOBJ_FORM and _tem_imagem(o.raw)):
                e, b, d, c = o.get_bounds() if hasattr(o, "get_bounds") else o.get_pos()
                soma += max(0.0, min(d, l) - max(e, 0.0)) * max(0.0, min(c, a) - max(b, 0.0))
                if soma >= AREA_DE_IMAGEM * l * a:
                    return True
    except Exception:  # noqa: BLE001 — se não dá para saber, conta como imagem
        return True
    return False


def _tem_imagem(grupo, fundo: int = 0) -> bool:
    import pypdfium2.raw as crua

    if fundo > 5:
        return True
    for i in range(crua.FPDFFormObj_CountObjects(grupo)):
        o = crua.FPDFFormObj_GetObject(grupo, i)
        tipo = crua.FPDFPageObj_GetType(o)
        if tipo == crua.FPDF_PAGEOBJ_IMAGE or (tipo == crua.FPDF_PAGEOBJ_FORM and _tem_imagem(o, fundo + 1)):
            return True
    return False


def _invisivel(texto) -> bool:
    """O texto está na página e não se vê: no modo invisível (ou só de recorte), ou pintado com tinta transparente."""
    import ctypes

    import pypdfium2.raw as crua

    modo = crua.FPDFTextObj_GetTextRenderMode(texto)
    cores = {crua.FPDF_TEXTRENDERMODE_FILL: ["Fill"], crua.FPDF_TEXTRENDERMODE_STROKE: ["Stroke"], crua.FPDF_TEXTRENDERMODE_FILL_STROKE: ["Fill", "Stroke"]}.get(modo)
    if cores is None:
        return True
    for cor in cores:
        r, g, b, alfa = (ctypes.c_uint(255) for _ in range(4))
        if not getattr(crua, f"FPDFPageObj_Get{cor}Color")(texto, r, g, b, alfa) or alfa.value > TINTA_MINIMA:
            return False
    return True


# De 0 a 255: abaixo disto a tinta não se vê no papel.
TINTA_MINIMA = 12


def _vezes(a, b):
    """A matriz do grupo de dentro, depois a do de fora."""
    return (a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5])


def _na_ordem(pagina):
    """`(objeto, matriz)` do que a página desenha, na ordem, com o que está dentro dos grupos no lugar do grupo."""
    import pypdfium2.raw as crua

    def abrir(quantos, qual, m, fundo):
        for i in range(quantos):
            o = qual(i)
            if crua.FPDFPageObj_GetType(o) != crua.FPDF_PAGEOBJ_FORM:
                yield o, m
            elif fundo > 5:
                raise RecursionError
            else:
                g = crua.FS_MATRIX()
                if not crua.FPDFPageObj_GetMatrix(o, g):
                    raise ValueError
                yield from abrir(crua.FPDFFormObj_CountObjects(o), lambda i, o=o: crua.FPDFFormObj_GetObject(o, i), _vezes((g.a, g.b, g.c, g.d, g.e, g.f), m), fundo + 1)

    return abrir(crua.FPDFPage_CountObjects(pagina.raw), lambda i: crua.FPDFPage_GetObject(pagina.raw, i), (1, 0, 0, 1, 0, 0), 0)


def _texto_a_vista(pagina) -> bool:
    """
    O texto da página é o que se vê? O de uma digitalização, posto pelo programa do scanner, vem invisível ou debaixo da
    imagem, inteira ou em tiras, e é de OCR. O extrato do banco com uma marca-d'água grande tem o texto escrito por cima
    dela, e o logotipo posto depois do texto não esconde nada.
    """
    import ctypes

    import pypdfium2.raw as crua

    e0, b0, d0, c0 = pagina.get_mediabox()
    letras, soma = 0, 0.0
    try:
        for o, m in _na_ordem(pagina):
            tipo = crua.FPDFPageObj_GetType(o)
            if tipo == crua.FPDF_PAGEOBJ_TEXT:
                letras += 1
                if _invisivel(o):
                    return False
            elif tipo == crua.FPDF_PAGEOBJ_IMAGE and letras:
                e, b, d, c = (ctypes.c_float() for _ in range(4))
                if not crua.FPDFPageObj_GetBounds(o, e, b, d, c):
                    return False
                xs, ys = zip(*[(x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]) for x in (e.value, d.value) for y in (b.value, c.value)])
                soma += max(0.0, min(max(xs), d0) - max(min(xs), e0)) * max(0.0, min(max(ys), c0) - max(min(ys), b0))
                if soma >= AREA_DE_IMAGEM * (d0 - e0) * (c0 - b0):
                    return False
        return letras > 0
    except Exception:  # noqa: BLE001 — se não dá para saber, conta como imagem
        return False


def _anotada(pagina) -> bool:
    """Tem anotação com conteúdo (texto livre, carimbo, tinta)? Ele não vem no texto da página. Link e janela não têm."""
    import pypdfium2.raw as crua

    for i in range(crua.FPDFPage_GetAnnotCount(pagina.raw)):
        nota = crua.FPDFPage_GetAnnot(pagina.raw, i)
        try:
            # O campo de formulário é contado à parte.
            if not nota or crua.FPDFAnnot_GetSubtype(nota) not in (crua.FPDF_ANNOT_LINK, crua.FPDF_ANNOT_POPUP, crua.FPDF_ANNOT_WIDGET):
                return True
        finally:
            if nota:
                crua.FPDFPage_CloseAnnot(nota)
    return False


def _pdf(caminho: str, pasta: str, avisos: list, faltou: set):
    import pypdfium2 as pdfium

    try:
        doc = pdfium.PdfDocument(caminho)
    except pdfium.PdfiumError as e:
        if "password" in str(e).lower():
            raise ComSenha from e
        raise NaoLeu from e
    total = len(doc)
    if not total:
        raise NaoLeu
    partes, origem, com_ocr, tamanho = [], "nenhuma", 0, 0
    mini = False
    lidas = 0
    for i in range(min(total, PAGINAS_TEXTO)):
        pagina = doc[i]
        texto = pagina.get_textpage().get_text_bounded()
        imagem = None

        def desenhar(escala):
            l, a = pagina.get_size()
            # Página gigante de propósito não vira imagem gigante.
            escala = min(escala, (PIXELS / max(1.0, l * a)) ** 0.5)
            return pagina.render(scale=escala).to_pil()

        # Página sem texto de verdade é digitalização.
        if len(re.sub(r"\s", "", texto)) < 20 and com_ocr < PAGINAS_OCR:
            imagem = desenhar(300 / 72)
            com_ocr += 1
            try:
                lido = _ocr(imagem, pasta)
            except FileNotFoundError:
                avisos.append("OCR indisponível nesta máquina")
                com_ocr = PAGINAS_OCR
                lido = ""
            if lido.strip():
                texto, origem = lido, "ocr"
                faltou.add("pagina_de_imagem")
        elif texto.strip() and origem == "nenhuma":
            origem = "pdf"
        if len(re.sub(r"\s", "", texto)) < 20:
            faltou.add("pagina_sem_texto")
        elif imagem is None and _so_imagem(pagina):
            faltou.add("pagina_de_imagem")
            # A camada de texto do scanner também é OCR, de outro programa: os erros são os mesmos.
            origem = origem if _texto_a_vista(pagina) else "ocr"
        if _anotada(pagina):
            faltou.add("anotacao")
        if i == 0:
            mini = _miniatura(imagem or desenhar(1.2), pasta)
        partes.append(texto.replace("\r\n", "\n").replace("\r", "\n"))
        lidas += 1
        tamanho += len(texto)
        if tamanho > TETO_TEXTO:
            break
    if lidas < total:
        avisos.append(f"Leu {lidas} de {total} páginas")
        faltou.add("paginas")
    if doc.get_formtype():
        # O que foi preenchido no formulário não vem no texto da página.
        faltou.add("formulario")
    return "\n\f\n".join(partes), origem, total, lidas, mini


def _imagem(caminho: str, pasta: str, avisos: list):
    from PIL import Image, ImageOps, UnidentifiedImageError

    Image.MAX_IMAGE_PIXELS = PIXELS
    try:
        with Image.open(caminho, formats=("PNG", "JPEG", "WEBP", "TIFF")) as aberta:
            if aberta.width * aberta.height > PIXELS:
                raise NaoLeu
            quadros = min(getattr(aberta, "n_frames", 1), PAGINAS_OCR)
            total = getattr(aberta, "n_frames", 1)
            partes, mini = [], False
            for i in range(quadros):
                aberta.seek(i)
                img = ImageOps.exif_transpose(aberta.convert("RGB")) if i or total > 1 else ImageOps.exif_transpose(aberta).convert("RGB")
                if i == 0:
                    mini = _miniatura(img, pasta)
                try:
                    partes.append(_ocr(img, pasta))
                except FileNotFoundError:
                    avisos.append("OCR indisponível nesta máquina")
                    break
    except (UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning, SyntaxError) as e:
        raise NaoLeu from e
    texto = "\n\f\n".join(partes)
    return texto, "ocr" if texto.strip() else "nenhuma", total, quadros, mini


def _decodificar(b: bytes) -> str:
    if b[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return b.decode("utf-16", "replace")
    try:
        return b.decode("utf-8-sig")
    except UnicodeDecodeError:
        return b.decode("cp1252", "replace")


def _xml(t: str):
    """NF-e e NFS-e pelas etiquetas (com ou sem prefixo), sem montar a árvore nem resolver entidade."""
    def tag(*nomes):
        for n in nomes:
            m = re.search(rf"<(?:\w+:)?{n}\b[^>]*>\s*([^<]{{1,200}})<", t, re.I)
            if m:
                return m[1].strip()
        return None

    c = vazios()
    nfse = re.search(r"<(?:\w+:)?(?:CompNfse|InfNfse|infNFSe|NFSe)\b", t)
    nfe = re.search(r"<(?:\w+:)?(?:infNFe|NFe|nfeProc)\b", t)
    if not nfse and not nfe:
        return c, None, 0.0
    from .campos import cnpj_valido, normalizar_cnpj

    c["cnpjs"] = list(dict.fromkeys(normalizar_cnpj(n) for n in re.findall(r"<(?:\w+:)?CNPJ>\s*([0-9A-Z]{14})\s*<", t, re.I) if cnpj_valido(n)))[:20]
    d = tag("dhEmi", "dEmi", "DataEmissao", "dhProc")
    c["data_emissao"] = d[:10] if d and re.match(r"\d{4}-\d{2}-\d{2}", d) else None
    comp = tag("dCompet", "Competencia")
    comp = comp or c["data_emissao"]
    c["competencia"] = comp[:7] if comp and re.match(r"\d{4}-(0[1-9]|1[0-2])", comp) else None
    v = tag("vNF", "vLiq", "ValorLiquidoNfse", "ValorServicos", "vServ")
    c["valor_centavos"] = int((Decimal(v) * 100).to_integral_value(ROUND_HALF_UP)) if v and re.fullmatch(r"\d{1,12}(\.\d{1,4})?", v) else None
    c["numero"] = (tag("nNF", "nNFSe", "Numero") or "")[:60] or None
    return c, "nfse" if nfse else "xml", 0.97


def ler(entrada: str, pasta: str, tipo: str, extensao: str):
    avisos: list = []
    # O que do arquivo não foi lido com certeza: quem decide sozinho pela leitura espera uma pessoa.
    faltou: set = set()
    extrato, mini, parece_extrato = None, False, False
    if tipo == "application/pdf":
        texto, origem, paginas, lidas, mini = _pdf(entrada, pasta, avisos, faltou)
        campos, tipo_doc, confianca = extrair(texto)
        lido = ler_texto(texto, imagem=origem == "ocr")
        linhas = lido["com_data"] if lido else 0
        topo = simples(texto[:1500])
        pessoal, sinal = achar_pessoal(texto, tipo_doc, confianca, lido["lancamentos"] if lido else (), bool(DO_BANCO.search(topo)) and (linhas >= 1 or len(re.findall(r"(?m)^\s*\d\d[/.]\d\d\b.*,\d\d\b", texto)) >= 3))
        if tipo_doc in ("holerite", "folha") and not pessoal:
            # A nota, o contrato e o extrato que citam a folha: o tipo é o que sobra.
            tipo_doc, confianca = tipo_do_texto(re.sub(r"\s+", " ", simples(texto)), menos=("holerite", "folha"))
        # O título diz extrato: uma linha de DARF ou de recibo no meio não muda o que o papel é.
        titulo = re.search(r"\bextrato\b", topo)
        # O holerite e a folha têm linhas com data e valor, e não são extrato. Duas linhas soltas também não fazem um.
        # O extrato do pagamento da folha tem os lançamentos lidos, e é de pessoal: só quem pode os vê.
        if (tipo_doc not in ("holerite", "folha") or (tipo_doc == "folha" and linhas >= 3 and DO_BANCO.search(topo))) and (tipo_doc == "extrato" or (linhas and titulo) or (tipo_doc is None and linhas >= 3)):
            extrato = lido
        elif linhas >= 3 and (tipo_doc not in ("holerite", "folha") or titulo or re.search(r"\bsaldo (?:anterior|do dia)\b", simples(texto))):
            confianca = min(confianca, 0.5) if tipo_doc not in ("holerite", "folha") else confianca
            parece_extrato = True
            avisos.append(f"O arquivo tem {linhas} linhas com data e valor, como um extrato, mas parece ser outro documento: confira o tipo")
        if extrato and lidas < paginas:
            # O saldo final é o da última página, que não foi lida.
            extrato["saldo_final_centavos"] = extrato["saldo_confere"] = None
    elif tipo.startswith("image/"):
        texto, origem, paginas, lidas, mini = _imagem(entrada, pasta, avisos)
        campos, tipo_doc, confianca = extrair(texto)
        pessoal, sinal = achar_pessoal(texto, tipo_doc, confianca)
        faltou.add("pagina_de_imagem" if texto.strip() else "pagina_sem_texto")
    else:
        with open(entrada, "rb") as f:
            texto = _decodificar(f.read(20_000_000))
            if f.read(1):
                faltou.add("texto_cortado")
        origem, paginas, lidas = "arquivo", 1, 1
        if tipo == "application/xml":
            campos, tipo_doc, confianca = _xml(texto)
        else:
            extrato = ler_ofx(texto) or (ler_csv(texto) if extensao in ("csv", "txt") else None)
            campos, tipo_doc, confianca = (vazios(), None, 0.0) if extrato or extensao == "ofx" else extrair(texto)
        # Das etiquetas do XML e do OFX fica só o que elas guardam.
        so_texto = re.sub(r"<[^<>]{1,200}>", "\n", texto) if tipo != "text/csv" else texto
        pessoal, sinal = ("folha", "esocial") if ESOCIAL.search(texto) else achar_pessoal(so_texto, tipo_doc, confianca, extrato["lancamentos"] if extrato else (), bool(extrato))
    if tipo != "application/pdf" and tipo_doc in ("holerite", "folha") and not pessoal:
        # O arquivo que cita a folha sem ser uma: o tipo é o que sobra.
        tipo_doc, confianca = tipo_do_texto(re.sub(r"\s+", " ", simples(texto)), menos=("holerite", "folha"))
    if tipo_doc == "guia" and confianca < 0.8 and not (pessoal or extrato or parece_extrato):
        # A GPS "sobre a folha de pagamento" empatava com a folha, e a estrutura já disse que ela não é uma.
        # Se há pessoa no papel, o limiar fraco (`achar_pessoa`) continua a segurar.
        outro, certeza = tipo_do_texto(re.sub(r"\s+", " ", simples(texto)), menos=("holerite", "folha"))
        confianca = certeza if outro == "guia" else confianca
    if len(texto) > TETO_TEXTO:
        faltou.add("texto_cortado")
    if extrato:
        if tipo_doc != "folha":
            tipo_doc, confianca = "extrato", 0.95
        meses = {x["data"][:7] for x in extrato["lancamentos"]}
        campos["competencia"] = campos["competencia"] or (meses.pop() if len(meses) == 1 else None)
        campos["valor_centavos"] = campos["valor_conferir"] = None
        avisos += avisos_do_extrato(extrato)
        extrato = {k: v for k, v in extrato.items() if k != "com_data"}
    if (tipo_doc == "extrato" or extensao == "ofx") and not (extrato and extrato["lancamentos"]):
        avisos.append("O arquivo parece um extrato, mas nenhum lançamento foi lido: confira")
    if campos["valor_conferir"]:
        avisos.append("O arquivo não deixa claro qual é o valor: confira")
    with open(os.path.join(pasta, "texto.txt"), "w", encoding="utf-8", errors="replace") as f:
        f.write(texto[:TETO_TEXTO])
    return {"versao": 1, "origem_texto": origem, "paginas": paginas, "paginas_lidas": lidas, "tipo": tipo_doc, "confianca": confianca, "pessoal": pessoal, "sinal_de_pessoal": sinal, "sinal_de_pessoa": achar_pessoa(texto, tipo_doc), "faltou": sorted(faltou), "campos": campos, "extrato": extrato, "miniatura": mini, "avisos": avisos[:20]}
