#!/usr/bin/env python3
"""O leitor de documentos como serviço: `POST /v1/ler` com a URL pré-assinada do arquivo, volta o JSON.

É o que roda em produção (docs/backend/entregas/BE-E2.md, "O leitor em produção"). O contêiner não
tem segredo no ambiente, papel da nuvem nem rota para o banco: só alcança o armazenamento de
objetos, pela URL que veio no pedido e só nos hosts de `HEILD_LEITOR_HOSTS`.

Conta-se com um documento tomar o programa que o lê. Por isso cada leitura tem um usuário só dela,
uma pasta só dela e um fim: antes de o resultado ser lido, morre tudo o que rodou com aquele usuário,
inclusive o que tiver trocado de sessão. Nenhum processo de uma leitura encontra o arquivo da
seguinte. Sem como isolar, o serviço não sobe; se um processo sobreviver, o serviço se encerra e o
contêiner é trocado.

Pedido:   {"url": "...", "tipo": "application/pdf", "extensao": "pdf"}
Resposta: 200 {"leitura": {...}, "texto": "...", "miniatura": "<base64>" | null}
          422 {"motivo": "com_senha" | "nao_leu" | "tempo" | "grande"}  o arquivo não serve
          503 {"motivo": "ocupado"}  outra leitura está em curso: tente de novo em instantes
          4xx/5xx: o pedido está errado ou o arquivo não chegou (quem chamou tenta de novo)
"""
import base64
import http.client
import itertools
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

PASTA = os.path.dirname(os.path.abspath(__file__))
PROGRAMA = os.path.join(PASTA, "leitor.py")
# Onde ficam as pastas de trabalho. Em produção, um volume em que só o serviço escreve.
TRABALHO = os.environ.get("HEILD_LEITOR_PASTA") or tempfile.gettempdir()
TETO_ENTRADA = 50 * 1024 * 1024
TETO_PEDIDO = 16 * 1024
TETO_SAIDA = 10_000_000
TETO_TEXTO = 5_000_000
TETO_MINIATURA = 2_000_000
TEMPO = int(os.environ.get("HEILD_LEITOR_TEMPO_S", "120"))
HOSTS = {h.strip().lower() for h in os.environ.get("HEILD_LEITOR_HOSTS", "").split(",") if h.strip()}
# Só fora de produção: o armazenamento local de teste não tem TLS.
HTTP_PERMITIDO = os.environ.get("HEILD_LEITOR_PERMITE_HTTP") == "1"
# O mesmo padrão do worker (`HEILD_LEITURAS_SIMULTANEAS`): um pedido por vez de cada lado.
SIMULTANEAS = max(1, int(os.environ.get("HEILD_LEITURAS_SIMULTANEAS", "1")))
ESPERA_VEZ = 5

UIDS = 20_000, 40_000
_volta = itertools.count()
_trava = threading.Lock()


class Recusa(Exception):
    def __init__(self, status, motivo):
        self.status, self.motivo = status, motivo


class SemRedirecionar(HTTPRedirectHandler):
    def redirect_request(self, *a):
        return None


ABRIR = build_opener(ProxyHandler({}), SemRedirecionar())


# ---------- Isolamento ----------


def _usuario(uid):
    return ["setpriv", f"--reuid={uid}", f"--regid={uid}", "--clear-groups", "--inh-caps=-all", "--no-new-privs", "--"]


ESPACOS = ["--net", "--ipc", "--pid", "--fork", "--mount-proc", "--kill-child"]
# Do mais forte ao mais simples. Contêiner sem privilégio não deixa criar espaços do Linux: lá, o que
# separa as leituras é o usuário de cada uma.
ISOLAMENTOS = {
    "usuario_e_espacos": lambda uid: ["unshare", *ESPACOS, *_usuario(uid)],
    "usuario": _usuario,
    # Sem root (a máquina de quem desenvolve): o espaço de processos morre inteiro com a leitura.
    "espacos": lambda uid: ["unshare", "--user", "--map-root-user", *ESPACOS, "--"],
}


def escolher_isolamento():
    for nome, prefixo in ISOLAMENTOS.items():
        if nome != "espacos" and os.getuid() != 0:
            continue
        try:
            # O programa também tem de ser legível para o outro usuário.
            if subprocess.run([*prefixo(UIDS[0]), "test", "-r", PROGRAMA], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20, check=False).returncode == 0:
                return nome
        except (OSError, subprocess.TimeoutExpired):
            continue
    return None


def _uid_da_vez():
    with _trava:
        return UIDS[0] + next(_volta) % (UIDS[1] - UIDS[0])


def _vivos(uid: int) -> list:
    r = []
    for p in os.listdir("/proc"):
        if not p.isdigit():
            continue
        try:
            with open(f"/proc/{p}/status", encoding="ascii", errors="replace") as f:
                t = f.read()
        except OSError:
            continue
        u = re.search(r"^Uid:\s+(.*)$", t, re.M)
        if u and str(uid) in u[1].split() and not re.search(r"^State:\s+[ZX]", t, re.M):
            r.append(int(p))
    return r


# Roda como root e troca de identidade antes de matar. O usuário efetivo é o da leitura: o sinal chega
# a tudo o que é dela, e a mais ninguém. O real e o salvo são um número que não é de leitura nenhuma:
# ela não tem como matar o matador antes. `kill(-1)` pega todos de uma vez, até quem está se recriando.
MATADOR = """
import os, sys
u = int(sys.argv[1])
os.setgroups([])
os.setresgid(u, u, u)
os.setresuid(u + 20_000, u, u + 20_000)
try: os.kill(-1, 9)
except ProcessLookupError: sys.exit(3)
"""


def acabar_com(uid: int):
    """Mata tudo o que roda com o usuário da leitura, em qualquer grupo ou sessão. Só volta com todos mortos."""
    fim = time.monotonic() + 10
    while True:
        # 0: matou; 3: não havia ninguém. Outro código: o matador nem chegou a agir, e a lista sozinha não
        # basta, porque quem se recria sem parar escapa dela.
        try:
            agiu = subprocess.run([sys.executable, "-I", "-S", "-c", MATADOR, str(uid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=False).returncode
            sobraram = len(_vivos(uid))
        except (OSError, MemoryError, subprocess.SubprocessError) as e:
            # A máquina no limite (processos ou memória) não deixou nem criar o matador: também não agiu.
            agiu, sobraram = type(e).__name__, None
        if agiu in (0, 3) and not sobraram:
            return
        if time.monotonic() > fim:
            # Não dá para garantir o próximo documento: este contêiner não serve mais.
            try:
                print(json.dumps({"nivel": "erro", "tipo": "processo_sobrevivente", "sobraram": sobraram, "matador": agiu}), file=sys.stderr, flush=True)
            finally:
                os._exit(70)
        time.sleep(0.02)


def ler_do_filho(pasta: str, nome: str, teto: int, dono):
    """
    Um arquivo que o leitor deixou, ou None. A pasta é de quem não se confia: sem seguir atalho, sem
    travar em FIFO, só arquivo comum, do próprio usuário da leitura, com um nome só, até o teto.
    """
    try:
        onde = os.open(pasta, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            fd = os.open(nome, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=onde)
        finally:
            os.close(onde)
    except OSError:
        return None
    i = os.fstat(fd)
    if not stat.S_ISREG(i.st_mode) or i.st_nlink != 1 or i.st_size > teto or (dono is not None and i.st_uid != dono):
        os.close(fd)
        return None
    with os.fdopen(fd, "rb") as f:
        return f.read(teto)


def rodar(comando: list, pasta: str, ambiente: dict, uid, isolamento: str) -> bytes:
    """Roda o leitor com teto de tempo e de saída. Quando devolve, nada da leitura está mais rodando."""
    p = subprocess.Popen([*ISOLAMENTOS[isolamento](uid), *comando], cwd=pasta, env=ambiente, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    saida, passou = bytearray(), threading.Event()

    def matar():
        # Depois de colhido, o número do grupo pode ser de outro.
        if p.returncode is not None:
            return
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    def colher():
        while parte := os.read(p.stdout.fileno(), 1 << 16):
            if len(saida) + len(parte) > TETO_SAIDA:
                passou.set()
                matar()
                return
            saida.extend(parte)

    colheita = threading.Thread(target=colher, name="colheita", daemon=True)
    try:
        # Aqui dentro: sem memória para a colheita, a leitura já está rodando e tem de morrer do mesmo jeito.
        colheita.start()
        p.wait(timeout=TEMPO)
        demorou = False
    except subprocess.TimeoutExpired:
        demorou = True
    finally:
        matar()
        p.wait()
        if isolamento != "espacos":
            acabar_com(uid)
        # Com todos mortos, ninguém segura a outra ponta: a colheita acaba.
        if colheita.ident is not None:
            colheita.join(10)
        if not colheita.is_alive():
            p.stdout.close()
    if passou.is_set():
        raise Recusa(422, "grande")
    if demorou or colheita.is_alive():
        raise Recusa(422, "tempo")
    if p.returncode != 0:
        raise Recusa(422, "com_senha" if p.returncode == 3 else "nao_leu")
    return bytes(saida)


# ---------- Leitura ----------


def baixar(url: str, destino: str):
    u = urlsplit(url)
    if u.scheme != "https" and not (HTTP_PERMITIDO and u.scheme == "http"):
        raise Recusa(400, "url")
    if u.username or u.password or u.netloc.lower() not in HOSTS:
        raise Recusa(400, "host")
    try:
        with ABRIR.open(url, timeout=60) as r, open(destino, "xb") as f:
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


def ler(pedido: dict, isolamento: str) -> dict:
    url, tipo, extensao = pedido.get("url"), pedido.get("tipo"), pedido.get("extensao", "")
    if not (isinstance(url, str) and isinstance(tipo, str) and re.fullmatch(r"[a-z]+/[a-z0-9.+-]{1,80}", tipo) and isinstance(extensao, str) and re.fullmatch(r"[A-Za-z0-9]{0,8}", extensao)):
        raise Recusa(400, "pedido")
    uid = None if isolamento == "espacos" else _uid_da_vez()
    # A de fora é do serviço: o leitor não a renomeia nem a troca por outra coisa.
    fora = tempfile.mkdtemp(prefix="leitor-", dir=TRABALHO)
    try:
        os.chmod(fora, 0o711)
        pasta = os.path.join(fora, "trabalho")
        os.mkdir(pasta, 0o700)
        entrada = os.path.join(pasta, "entrada")
        baixar(url, entrada)
        if uid is not None:
            # Ninguém espera a leitura chegar com o usuário dela.
            acabar_com(uid)
            for x in (entrada, pasta):
                os.chown(x, uid, uid)
        ambiente = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LANG": "C.UTF-8", "HOME": pasta, "TMPDIR": pasta, "OMP_THREAD_LIMIT": "1"}
        if os.environ.get("TESSDATA_PREFIX"):
            ambiente["TESSDATA_PREFIX"] = os.environ["TESSDATA_PREFIX"]
        saida = rodar([sys.executable, "-I", "-B", PROGRAMA, "--entrada", entrada, "--saida", pasta, "--tipo", tipo, "--extensao", extensao], pasta, ambiente, uid, isolamento)
        try:
            leitura = json.loads(saida)
        except (ValueError, RecursionError):
            raise Recusa(422, "nao_leu") from None
        texto = ler_do_filho(pasta, "texto.txt", TETO_TEXTO * 4, uid) or b""
        miniatura = ler_do_filho(pasta, "miniatura.webp", TETO_MINIATURA, uid)
        return {"leitura": leitura, "texto": texto.decode("utf-8", "replace")[:TETO_TEXTO], "miniatura": base64.b64encode(miniatura).decode() if miniatura else None}
    finally:
        shutil.rmtree(fora, ignore_errors=True)


# ---------- HTTP ----------


class Porta(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "leitor"
    sys_version = ""
    timeout = 30

    def responder(self, status: int, corpo: dict):
        b = json.dumps(corpo, ensure_ascii=False).encode("utf-8", "replace")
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
        if not self.server.vez.acquire(timeout=ESPERA_VEZ):
            return self.responder(503, {"motivo": "ocupado"})
        try:
            r = ler(pedido, self.server.isolamento)
        except Recusa as e:
            return self.responder(e.status, {"motivo": e.motivo})
        except Exception as e:  # noqa: BLE001 - o nome do erro basta; a mensagem poderia levar a URL.
            print(json.dumps({"nivel": "erro", "tipo": type(e).__name__}), file=sys.stderr, flush=True)
            return self.responder(500, {"motivo": "interno"})
        finally:
            self.server.vez.release()
        self.responder(200, r)

    def log_message(self, *a):
        """Sem log por pedido: a URL é uma credencial de 5 minutos."""


def principal():
    if not HOSTS:
        sys.exit("Defina HEILD_LEITOR_HOSTS com o host do armazenamento de objetos.")
    isolamento = escolher_isolamento()
    if not isolamento:
        sys.exit("Esta máquina não isola uma leitura da outra: rode como root (com setpriv) ou libere os espaços de usuário do Linux.")
    if os.environ.get("HEILD_LEITOR_PASTA"):
        # O volume pode chegar com a permissão do provedor: as leituras passam por aqui, e só o serviço escreve.
        os.chmod(TRABALHO, 0o711)
    s = ThreadingHTTPServer((os.environ.get("HEILD_LEITOR_ENDERECO", "127.0.0.1"), int(os.environ.get("HEILD_LEITOR_PORTA", "8791"))), Porta)
    s.isolamento = isolamento
    # Sem usuário por leitura, duas ao mesmo tempo se enxergariam no disco: uma por vez.
    s.vez = threading.BoundedSemaphore(1 if isolamento == "espacos" else SIMULTANEAS)
    print(json.dumps({"nivel": "info", "ouvindo": s.server_address[1], "isolamento": isolamento}), flush=True)
    s.serve_forever()


if __name__ == "__main__":
    principal()
