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
# A imagem menor que isto nos dois lados é ícone, e trinta deles não fazem uma digitalização. Só contam se, juntos, cobrem
# boa parte da página: há scanner que grava a página em quadradinhos.
LADO_DE_ICONE, AREA_DE_ICONES = 0.2, 0.4
# De 0 a 255: abaixo disto a tinta não se vê no papel. E o quanto a página tem de mudar, sem o texto, para ele estar à vista.
TINTA_MINIMA, CONTRASTE = 38, 28
# Em pontos. A letra menor que isto não se lê.
LETRA_MINIMA = 3.0


def _vezes(a, b):
    """A matriz do grupo de dentro, depois a do de fora."""
    return (a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5])


def _matriz(o):
    import pypdfium2.raw as crua

    g = crua.FS_MATRIX()
    if not crua.FPDFPageObj_GetMatrix(o, g):
        raise ValueError
    return (g.a, g.b, g.c, g.d, g.e, g.f)


def _na_ordem(pagina):
    """`(objeto, matriz, grupo)` do que a página desenha, na ordem, com o que está dentro dos grupos no lugar do grupo."""
    import pypdfium2.raw as crua

    def abrir(quantos, qual, m, dono, fundo):
        for i in range(quantos):
            o = qual(i)
            if crua.FPDFPageObj_GetType(o) != crua.FPDF_PAGEOBJ_FORM:
                yield o, m, dono
            elif fundo > 5:
                raise RecursionError
            else:
                yield from abrir(crua.FPDFFormObj_CountObjects(o), lambda i, o=o: crua.FPDFFormObj_GetObject(o, i), _vezes(_matriz(o), m), o, fundo + 1)

    return abrir(crua.FPDFPage_CountObjects(pagina.raw), lambda i: crua.FPDFPage_GetObject(pagina.raw, i), (1, 0, 0, 1, 0, 0), None, 0)


def _caixa(o, m):
    """`(esquerda, baixo, direita, alto)` do objeto na página, ou None se ele não ocupa lugar."""
    import ctypes

    import pypdfium2.raw as crua

    e, b, d, c = (ctypes.c_float() for _ in range(4))
    if not crua.FPDFPageObj_GetBounds(o, e, b, d, c):
        return None
    xs, ys = zip(*[(x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]) for x in (e.value, d.value) for y in (b.value, c.value)])
    return min(xs), min(ys), max(xs), max(ys)


def _tinta(o):
    """`(o mais claro, o mais escuro, a opacidade)` com que o texto é pintado, de 0 a 255; None se ele não é pintado."""
    import ctypes

    import pypdfium2.raw as crua

    cores = {crua.FPDF_TEXTRENDERMODE_FILL: ["Fill"], crua.FPDF_TEXTRENDERMODE_STROKE: ["Stroke"], crua.FPDF_TEXTRENDERMODE_FILL_STROKE: ["Fill", "Stroke"]}.get(crua.FPDFTextObj_GetTextRenderMode(o))
    if cores is None:
        return None
    claros, forca = [], 0
    for cor in cores:
        r, g, b, alfa = (ctypes.c_uint(255) for _ in range(4))
        if not getattr(crua, f"FPDFPageObj_Get{cor}Color")(o, r, g, b, alfa):
            # Padrão ou outra cor que não se sabe: o desenho é que diz.
            return 255, 0, 255
        claros.append((r.value + g.value + b.value) / 3)
        forca = max(forca, alfa.value)
    return max(claros), min(claros), forca


class Pagina:
    """O que a página mostra: o texto escrito à vista, o que ficou de fora por não se ver, e quanto dela é imagem."""

    def __init__(self, texto: str):
        # `oculto`: havia texto que não se vê, e ele saiu. `de_scanner`: o texto que não se vê está na imagem, e veio de OCR.
        # `imagem`: a página tem imagem bastante para ter texto nela. `parte`: e essa imagem não é o fundo do texto.
        # `parte_embaixo`: ela vai além da última linha escrita.
        self.texto, self.oculto, self.de_scanner, self.imagem, self.parte, self.parte_embaixo = texto, False, False, False, False, False


def _olhar(doc, i: int, pagina, texto: str) -> Pagina:
    try:
        return _olhar_de_perto(doc, i, pagina, texto)
    except Exception:  # noqa: BLE001 — se não dá para saber o que se vê, nada ali vale como escrito
        r = Pagina(texto)
        r.de_scanner = r.imagem = r.parte = r.parte_embaixo = True
        return r


def _olhar_de_perto(doc, i: int, pagina, texto: str) -> Pagina:
    import ctypes

    import pypdfium2.raw as crua
    from PIL import ImageChops

    r = Pagina(texto)
    e0, b0, d0, c0 = pagina.get_mediabox()
    area = max(1.0, (d0 - e0) * (c0 - b0))
    dentro = lambda c: (max(c[0], e0), max(c[1], b0), min(c[2], d0), min(c[3], c0))
    tamanho = lambda c: max(0.0, c[2] - c[0]) * max(0.0, c[3] - c[1])
    letras, imagens, tampas, conta = [], [], [], 0
    for n, (o, m, _) in enumerate(_na_ordem(pagina)):
        tipo, caixa = crua.FPDFPageObj_GetType(o), _caixa(o, m)
        conta += 1
        if tipo == crua.FPDF_PAGEOBJ_TEXT:
            letras.append((n, o, m, caixa))
        elif caixa is not None:
            caixa = dentro(caixa)
            if tipo == crua.FPDF_PAGEOBJ_IMAGE:
                imagens.append(caixa)
            # O que se desenha depois do texto pode tapá-lo.
            if letras and tamanho(caixa) > 60:
                tampas.append((n, caixa))
        if conta > 200_000:
            raise ValueError
    grandes = [c for c in imagens if c[2] - c[0] >= LADO_DE_ICONE * (d0 - e0) or c[3] - c[1] >= LADO_DE_ICONE * (c0 - b0)]
    if sum(map(tamanho, imagens)) >= AREA_DE_ICONES * area:
        grandes = imagens
    r.imagem = sum(map(tamanho, grandes)) >= AREA_DE_IMAGEM * area
    if not texto.strip():
        return r

    escala = min(2.0, (PIXELS / 4 / area) ** 0.5)

    def sem(quais):
        """A página como está no arquivo, sem estes textos. O arquivo não muda."""
        outra = doc[i]
        for n, (o, _, dono) in enumerate(list(_na_ordem(outra))):
            if n in quais:
                (crua.FPDFFormObj_RemoveObject(dono, o) if dono else crua.FPDFPage_RemoveObject(outra.raw, o)) or _nao_deu()
        return outra

    desenho = lambda p: p.render(scale=escala, grayscale=True).to_pil().convert("L")
    inteira = desenho(pagina)

    def na_tela(caixa):
        x, y, pontos = ctypes.c_int(), ctypes.c_int(), []
        for a, b in ((caixa[0], caixa[1]), (caixa[2], caixa[3]), (caixa[0], caixa[3]), (caixa[2], caixa[1])):
            crua.FPDF_PageToDevice(pagina.raw, 0, 0, inteira.width, inteira.height, 0, a, b, x, y)
            pontos.append((x.value, y.value))
        xs, ys = zip(*pontos)
        return max(0, min(xs) - 1), max(0, min(ys) - 1), min(inteira.width, max(xs) + 2), min(inteira.height, max(ys) + 2)

    def sem_mudanca(quais):
        """Destes textos, os que a página não perde quando eles saem dela."""
        falta = ImageChops.difference(inteira, desenho(sem({n for n, *_ in quais})))
        parados = set()
        for n, _, _, caixa in quais:
            tela = na_tela(caixa) if caixa else (0, 0, 0, 0)
            if tela[2] <= tela[0] or tela[3] <= tela[1] or falta.crop(tela).getextrema()[1] < CONTRASTE:
                parados.add(n)
        return parados

    ocultos, suspeitos = set(), []
    tampas = sorted(tampas, key=lambda x: -tamanho(x[1]))[:300]
    for n, o, m, caixa in letras:
        tinta, corpo = _tinta(o), ctypes.c_float()
        dele = _vezes(_matriz(o), m)
        crua.FPDFTextObj_GetFontSize(o, corpo)
        if tinta is None or tinta[2] <= TINTA_MINIMA or caixa is None or abs(corpo.value) * (dele[2] ** 2 + dele[3] ** 2) ** 0.5 < LETRA_MINIMA:
            ocultos.add(n)
        elif tinta[0] > 200 or tinta[2] < 128 or any(k > n and c[0] <= (caixa[0] + caixa[2]) / 2 <= c[2] and c[1] <= (caixa[1] + caixa[3]) / 2 <= c[3] for k, c in tampas):
            # Texto claro, fraco ou debaixo de alguma coisa: o desenho diz, e sem a ajuda do texto que estiver por cima.
            suspeitos.append((n, o, m, caixa))
    if suspeitos:
        ocultos |= sem_mudanca(suspeitos)
    a_vista = [x for x in letras if x[0] not in ocultos]
    if a_vista:
        ocultos |= sem_mudanca(a_vista)
    pagina_de_texto = pagina.get_textpage()

    def escreve(o) -> bool:
        """Tem letra ou algarismo? O espaço também não se vê, e não é texto escondido."""
        n = crua.FPDFTextObj_GetText(o, pagina_de_texto.raw, None, 0)
        buf = ctypes.create_string_buffer(max(2, n))
        crua.FPDFTextObj_GetText(o, pagina_de_texto.raw, ctypes.cast(buf, ctypes.POINTER(crua.FPDF_WCHAR)), n)
        return any(c.isalnum() for c in buf.raw[:n].decode("utf-16-le", "replace"))

    escondidos = [x for x in letras if x[0] in ocultos and escreve(x[1])]
    na_imagem = lambda c: c is not None and any(g[0] <= (c[0] + c[2]) / 2 <= g[2] and g[1] <= (c[1] + c[3]) / 2 <= g[3] for g in grandes)
    # O texto que o programa do scanner pôs sobre a imagem fica, e vale como OCR. O que não está em imagem nenhuma sai.
    de_scanner = {x[0] for x in escondidos if r.imagem and na_imagem(x[3])}
    r.de_scanner = bool(de_scanner)
    if {x[0] for x in escondidos} - de_scanner:
        r.oculto = True
        # Sai tudo o que não se vê: de dois textos iguais no mesmo lugar, a biblioteca só mostra um, e o outro apareceria agora.
        fora = {x[0] for x in letras if x[0] in ocultos and not (r.imagem and na_imagem(x[3]))}
        r.texto = sem(fora).get_textpage().get_text_bounded()
    if r.imagem:
        # A imagem com linhas escritas de cima a baixo é o fundo delas: a marca-d'água. A outra traz o que não se leu.
        linhas = [x[3] for x in letras if x[0] not in ocultos and x[3]]
        soltas = []
        for g in grandes:
            alturas = {round((c[1] + c[3]) / 2 / 6) for c in linhas if g[0] <= (c[0] + c[2]) / 2 <= g[2] and g[1] <= (c[1] + c[3]) / 2 <= g[3]}
            if len(alturas) * 12 < 0.4 * (g[3] - g[1]):
                soltas.append((g, not alturas))
        r.parte = sum(tamanho(g) for g, _ in soltas) >= AREA_DE_IMAGEM * area
        # O logotipo do rodapé não muda o saldo: só a imagem de bom tamanho, sem linha escrita nela.
        r.parte_embaixo = r.parte and sum(tamanho(g) for g, vazia in soltas if vazia and (not linhas or g[1] < min(c[1] for c in linhas))) >= AREA_DE_IMAGEM * area
    return r


def _nao_deu():
    raise ValueError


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


def _nada_alem(lido: str, escrito: str) -> bool:
    """O OCR da página não achou nada que o texto dela não diga? A moldura e o traço ele lê como uma letra ou duas."""
    limpo = lambda s: re.sub(r"[\W_]", "", simples(s))
    return bool(limpo(escrito)) and len(limpo(lido)) <= len(limpo(escrito)) + 2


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
    # Antes de desenhar: a biblioteca cria um formulário vazio no documento para desenhar uma anotação de texto.
    if doc.get_formtype():
        # O que foi preenchido no formulário não vem no texto da página.
        faltou.add("formulario")
    partes, origem, com_ocr, tamanho = [], "nenhuma", 0, 0
    mini = False
    lidas = 0
    partes_de_imagem, escondido = [], []
    for i in range(min(total, PAGINAS_TEXTO)):
        pagina = doc[i]
        tudo = pagina.get_textpage().get_text_bounded()
        vista = _olhar(doc, i, pagina, tudo)
        texto = vista.texto
        if vista.oculto:
            faltou.add("texto_oculto")
            escondido.append(tudo)
        imagem, nativa = None, False

        def desenhar(escala):
            l, a = pagina.get_size()
            # Página gigante de propósito não vira imagem gigante.
            escala = min(escala, (PIXELS / max(1.0, l * a)) ** 0.5)
            return pagina.render(scale=escala).to_pil()

        # Página sem texto de verdade é digitalização, ou tem as letras em desenho. A de texto curto (`Página 2 de 2`, `Via do
        # cliente`) só é lida para saber se há mais alguma coisa nela: sem imagem, e sem nada além do que está escrito, é nativa.
        if len(re.sub(r"\s", "", texto)) < 20 and com_ocr < PAGINAS_OCR:
            imagem = desenhar(300 / 72)
            com_ocr += 1
            try:
                lido = _ocr(imagem, pasta)
            except FileNotFoundError:
                avisos.append("OCR indisponível nesta máquina")
                com_ocr = PAGINAS_OCR
                lido = ""
            nativa = bool(lido.strip()) and not vista.imagem and not vista.oculto and _nada_alem(lido, texto)
            if nativa:
                origem = "pdf" if origem == "nenhuma" else origem
            elif lido.strip():
                texto, origem = lido, "ocr"
                faltou.add("pagina_de_imagem")
        elif texto.strip() and origem == "nenhuma":
            origem = "pdf"
        if len(re.sub(r"\s", "", texto)) < 20 and not nativa:
            faltou.add("pagina_sem_texto")
        elif imagem is None and vista.imagem:
            faltou.add("pagina_de_imagem")
        if vista.de_scanner:
            # A camada de texto do scanner também é OCR, de outro programa: os erros são os mesmos.
            origem = "ocr"
        # A página lida inteira por OCR traz o que está na imagem. A outra, não.
        if vista.parte and imagem is None and not vista.de_scanner:
            partes_de_imagem.append(vista.parte_embaixo)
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
    if "texto_oculto" in faltou:
        avisos.append("O arquivo tem texto que não aparece na página, e ele ficou de fora da leitura: confira")
    return "\n\f\n".join(partes), origem, total, lidas, mini, partes_de_imagem, "\n".join(escondido)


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
    # O texto que não se vê na página não é dado, mas quem abre o arquivo pode copiá-lo: só serve para fechar o acesso.
    escondido = ""
    if tipo == "application/pdf":
        texto, origem, paginas, lidas, mini, em_imagem, escondido = _pdf(entrada, pasta, avisos, faltou)
        campos, tipo_doc, confianca = extrair(texto)
        lido = ler_texto(texto, imagem=origem == "ocr")
        linhas = lido["com_data"] if lido else 0
        topo = simples(texto[:1500])
        pessoal, sinal = achar_pessoal(texto, tipo_doc, confianca, lido["lancamentos"] if lido else (), bool(DO_BANCO.search(topo)) and (linhas >= 1 or len(re.findall(r"(?m)^\s*\d\d[/.]\d\d\b.*,\d\d\b", texto)) >= 3))
        if escondido and not pessoal:
            pessoal, sinal = achar_pessoal(escondido, None, 0.0)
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
        if extrato and em_imagem:
            extrato["parte_em_imagem"] = True
            # O que vem depois da última linha escrita pode mudar o saldo.
            if any(em_imagem):
                extrato["saldo_final_centavos"] = None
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
    elif origem == "ocr" and campos["valor_centavos"] is not None:
        # O OCR troca um algarismo por outro, e o número continua com cara de valor.
        campos["valor_conferir"] = "leitura_incerta"
        avisos.append("O valor foi lido de uma imagem: confira")
    with open(os.path.join(pasta, "texto.txt"), "w", encoding="utf-8", errors="replace") as f:
        f.write(texto[:TETO_TEXTO])
    return {"versao": 1, "origem_texto": origem, "paginas": paginas, "paginas_lidas": lidas, "tipo": tipo_doc, "confianca": confianca, "pessoal": pessoal, "sinal_de_pessoal": sinal, "sinal_de_pessoa": achar_pessoa(f"{texto}\n{escondido}" if escondido else texto, tipo_doc), "faltou": sorted(faltou), "campos": campos, "extrato": extrato, "miniatura": mini, "avisos": avisos[:20]}
