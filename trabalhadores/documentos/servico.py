#!/usr/bin/env python3
"""O leitor de documentos como serviço: `POST /v1/ler` com a URL pré-assinada do arquivo, volta o JSON.

É o que roda em produção (docs/backend/entregas/BE-E2.md, "O leitor em produção"). O contêiner não
tem segredo no ambiente, papel da nuvem nem rota para o banco: só alcança o armazenamento de
objetos, pela URL que veio no pedido e só nos hosts de `HEILD_LEITOR_HOSTS`. Cada documento é lido
num processo filho (`leitor.py`), com os tetos dele, um de cada vez.

Pedido:   {"url": "...", "tipo": "application/pdf", "extensao": "pdf"}
Resposta: 200 {"leitura": {...}, "texto": "...", "miniatura": "<base64>" | null}
          422 {"motivo": "com_senha" | "nao_leu" | "tempo" | "grande"}  o arquivo não serve
          4xx/5xx: o pedido está errado ou o arquivo não chegou (quem chamou tenta de novo)
"""
import base64
import http.client
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

PASTA = os.path.dirname(os.path.abspath(__file__))
TETO_ENTRADA = 50 * 1024 * 1024
TETO_PEDIDO = 16 * 1024
TETO_TEXTO = 5_000_000
TETO_MINIATURA = 2_000_000
TEMPO = int(os.environ.get("HEILD_LEITOR_TEMPO_S", "120"))
HOSTS = {h.strip().lower() for h in os.environ.get("HEILD_LEITOR_HOSTS", "").split(",") if h.strip()}
# Só fora de produção: o armazenamento local de teste não tem TLS.
HTTP_PERMITIDO = os.environ.get("HEILD_LEITOR_PERMITE_HTTP") == "1"
VEZ = threading.BoundedSemaphore(int(os.environ.get("HEILD_LEITURAS_SIMULTANEAS", "1")))


class Recusa(Exception):
    def __init__(self, status, motivo):
        self.status, self.motivo = status, motivo


class SemRedirecionar(HTTPRedirectHandler):
    def redirect_request(self, *a):
        return None


ABRIR = build_opener(ProxyHandler({}), SemRedirecionar())


def baixar(url: str, destino: str):
    u = urlsplit(url)
    if u.scheme != "https" and not (HTTP_PERMITIDO and u.scheme == "http"):
        raise Recusa(400, "url")
    if u.username or u.password or u.netloc.lower() not in HOSTS:
        raise Recusa(400, "host")
    try:
        with ABRIR.open(url, timeout=60) as r, open(destino, "wb") as f:
            n = 0
            while True:
                parte = r.read(1 << 20)
                if not parte:
                    break
                n += len(parte)
                if n > TETO_ENTRADA:
                    raise Recusa(422, "grande")
                f.write(parte)
    except (URLError, http.client.HTTPException, OSError) as e:
        raise Recusa(502, "arquivo") from e


def ler(pedido: dict) -> dict:
    url, tipo, extensao = pedido.get("url"), pedido.get("tipo"), pedido.get("extensao", "")
    if not (isinstance(url, str) and isinstance(tipo, str) and re.fullmatch(r"[a-z]+/[a-z0-9.+-]{1,80}", tipo) and isinstance(extensao, str) and re.fullmatch(r"[A-Za-z0-9]{0,8}", extensao)):
        raise Recusa(400, "pedido")
    with tempfile.TemporaryDirectory(prefix="leitor-") as pasta:
        entrada = os.path.join(pasta, "entrada")
        baixar(url, entrada)
        ambiente = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", "HOME": pasta, "TMPDIR": pasta, "OMP_THREAD_LIMIT": "1"}
        if os.environ.get("TESSDATA_PREFIX"):
            ambiente["TESSDATA_PREFIX"] = os.environ["TESSDATA_PREFIX"]
        p = subprocess.Popen(
            [sys.executable, "-I", "-B", os.path.join(PASTA, "leitor.py"), "--entrada", entrada, "--saida", pasta, "--tipo", tipo, "--extensao", extensao],
            cwd=pasta, env=ambiente, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True,
        )
        try:
            saida, _ = p.communicate(timeout=TEMPO)
        except subprocess.TimeoutExpired:
            raise Recusa(422, "tempo") from None
        finally:
            # O grupo inteiro: o Tesseract e qualquer filho que tenha sobrado.
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            p.wait()
        if p.returncode != 0:
            raise Recusa(422, "com_senha" if p.returncode == 3 else "nao_leu")
        if len(saida) > 10_000_000:
            raise Recusa(422, "grande")
        try:
            leitura = json.loads(saida)
        except ValueError:
            raise Recusa(422, "nao_leu") from None
        texto, miniatura = "", None
        if os.path.exists(t := os.path.join(pasta, "texto.txt")):
            with open(t, encoding="utf-8", errors="replace") as f:
                texto = f.read(TETO_TEXTO)
        if os.path.exists(m := os.path.join(pasta, "miniatura.webp")) and os.path.getsize(m) <= TETO_MINIATURA:
            with open(m, "rb") as f:
                miniatura = base64.b64encode(f.read()).decode()
        return {"leitura": leitura, "texto": texto, "miniatura": miniatura}


class Porta(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "leitor"
    sys_version = ""
    timeout = 30

    def responder(self, status: int, corpo: dict):
        b = json.dumps(corpo, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(b)))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(b)
        self.close_connection = True

    def do_GET(self):
        self.responder(200 if self.path == "/saude" else 404, {"ok": self.path == "/saude"})

    def do_POST(self):
        if self.path != "/v1/ler":
            return self.responder(404, {"motivo": "rota"})
        try:
            tamanho = int(self.headers.get("content-length", ""))
        except ValueError:
            return self.responder(411, {"motivo": "tamanho"})
        if not 0 < tamanho <= TETO_PEDIDO:
            return self.responder(413, {"motivo": "tamanho"})
        try:
            pedido = json.loads(self.rfile.read(tamanho))
        except ValueError:
            return self.responder(400, {"motivo": "json"})
        if not isinstance(pedido, dict):
            return self.responder(400, {"motivo": "json"})
        # Cheio: quem chamou põe de volta na fila, em vez de esperar aqui.
        if not VEZ.acquire(timeout=20):
            return self.responder(503, {"motivo": "ocupado"})
        try:
            r = ler(pedido)
        except Recusa as e:
            return self.responder(e.status, {"motivo": e.motivo})
        except Exception as e:  # noqa: BLE001 - o nome do erro basta; a mensagem poderia levar a URL.
            print(json.dumps({"nivel": "erro", "tipo": type(e).__name__}), file=sys.stderr, flush=True)
            return self.responder(500, {"motivo": "interno"})
        finally:
            VEZ.release()
        self.responder(200, r)

    def log_message(self, *a):
        """Sem log por pedido: a URL é uma credencial de 5 minutos."""


def principal():
    if not HOSTS:
        sys.exit("Defina HEILD_LEITOR_HOSTS com o host do armazenamento de objetos.")
    s = ThreadingHTTPServer((os.environ.get("HEILD_LEITOR_ENDERECO", "127.0.0.1"), int(os.environ.get("HEILD_LEITOR_PORTA", "8791"))), Porta)
    print(json.dumps({"nivel": "info", "ouvindo": s.server_address[1]}), flush=True)
    s.serve_forever()


if __name__ == "__main__":
    principal()
