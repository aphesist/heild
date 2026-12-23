"""O serviço com um leitor já tomado: o que ele deixa para trás não alcança o serviço nem a leitura seguinte."""
import http.server
import os
import subprocess
import sys
import threading
import time

import pytest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(AQUI))
sys.path.insert(0, AQUI)
import exemplos as ex  # noqa: E402
import servico  # noqa: E402

OK = 'print(\'{"ok": true}\')'


def _serve(nome):
    try:
        return subprocess.run([*servico.ISOLAMENTOS[nome](servico.UIDS[0]), "true"], capture_output=True, timeout=20, check=False).returncode == 0
    except OSError:
        return False


# Como root (o contêiner de produção), os três; sem root, só o último.
MODOS = [n for n in servico.ISOLAMENTOS if (n == "espacos" or os.getuid() == 0) and _serve(n)]


def test_ha_como_isolar():
    assert MODOS and servico.escolher_isolamento() in servico.ISOLAMENTOS


@pytest.fixture(params=MODOS)
def leitor(request, tmp_path, monkeypatch):
    """`rodar(codigo)`: uma leitura pelo serviço, com o programa trocado pelo código de um atacante."""
    os.chmod(tmp_path, 0o755)
    for p in list(tmp_path.parents)[:2]:
        os.chmod(p, 0o755)
    trabalho = tmp_path / "trabalho"
    trabalho.mkdir(mode=0o711)
    (tmp_path / "publica").mkdir()
    os.chmod(tmp_path / "publica", 0o777)

    class Objeto(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"segredo do documento seguinte" if self.path == "/2" else ex.CSV)

        def log_message(self, *a):
            pass

    s = http.server.HTTPServer(("127.0.0.1", 0), Objeto)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    host = f"127.0.0.1:{s.server_address[1]}"
    monkeypatch.setattr(servico, "TRABALHO", str(trabalho))
    monkeypatch.setattr(servico, "HTTP_PERMITIDO", True)
    monkeypatch.setattr(servico, "HOSTS", {host})
    original = servico.PROGRAMA

    def rodar(codigo=None, n=1, tempo=30):
        monkeypatch.setattr(servico, "TEMPO", tempo)
        monkeypatch.setattr(servico, "PROGRAMA", original)
        if codigo is not None:
            programa = tmp_path / f"programa{n}.py"
            programa.write_text("import os, sys, time\npasta = sys.argv[sys.argv.index('--saida') + 1]\n" + codigo)
            os.chmod(programa, 0o644)
            monkeypatch.setattr(servico, "PROGRAMA", str(programa))
        return servico.ler({"url": f"http://{host}/{n}", "tipo": "text/csv", "extensao": "csv"}, request.param)

    rodar.publica = tmp_path / "publica"
    rodar.trabalho = trabalho
    yield rodar
    s.shutdown()


def test_le_normalmente_e_nao_deixa_nada(leitor):
    r = leitor()
    assert r["leitura"]["tipo"] == "extrato" and "TARIFA" in r["texto"].upper()
    assert os.listdir(leitor.trabalho) == []


def test_quem_troca_de_sessao_nao_ve_o_documento_seguinte(leitor):
    achado = leitor.publica / "achado"
    vivo = leitor.publica / "vivo"
    r = leitor(f"""
if os.fork() == 0:
    os.setsid()
    if os.fork(): os._exit(0)
    os.close(1)
    import glob
    fim = time.time() + 20
    while time.time() < fim:
        open({str(vivo)!r}, "w").write(str(time.time()))
        for p in glob.glob({str(leitor.trabalho)!r} + "/*/trabalho/entrada") + glob.glob(os.path.dirname(os.path.dirname(pasta)) + "/*/trabalho/entrada"):
            try:
                t = open(p).read()
                if "seguinte" in t: open({str(achado)!r}, "w").write(t)
            except OSError: pass
        time.sleep(0.01)
time.sleep(0.3)
{OK}""")
    assert r["leitura"] == {"ok": True} and vivo.exists()
    antes = vivo.read_text()
    leitor("time.sleep(0.7)\n" + OK, n=2)
    assert vivo.read_text() == antes, "o processo da leitura anterior continuou vivo"
    assert not achado.exists()


@pytest.mark.parametrize("deixar", [
    'os.symlink("/proc/self/environ", pasta + "/texto.txt")',
    'os.mkfifo(pasta + "/texto.txt")',
    'os.mkdir(pasta + "/texto.txt")',
    'open(pasta + "/a", "w").write("x"); os.link(pasta + "/a", pasta + "/texto.txt")',
    'f = open(pasta + "/texto.txt", "w"); f.truncate(100_000_000)',
])
def test_o_servico_so_le_arquivo_comum(leitor, deixar, monkeypatch):
    monkeypatch.setenv("SEGREDO_DO_SERVICO", "nao-pode-sair")
    inicio = time.monotonic()
    r = leitor(f"{deixar}\nos.symlink('/etc/passwd', pasta + '/miniatura.webp')\n{OK}")
    assert r == {"leitura": {"ok": True}, "texto": "", "miniatura": None} and time.monotonic() - inicio < 15


def test_saida_sem_fim_e_filho_que_segura_a_ponta(leitor):
    with pytest.raises(servico.Recusa) as e:
        leitor('while True: os.write(1, b"x" * 65536)')
    assert e.value.motivo == "grande"
    # O neto fica com a saída aberta: a leitura acaba quando o leitor acaba.
    inicio = time.monotonic()
    assert leitor(f"if os.fork() == 0:\n    os.setsid(); time.sleep(25)\n{OK}")["leitura"] == {"ok": True}
    assert time.monotonic() - inicio < 15
    with pytest.raises(servico.Recusa) as e:
        leitor("time.sleep(60)", tempo=1)
    assert e.value.motivo == "tempo" and os.listdir(leitor.trabalho) == []
