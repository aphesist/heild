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
    # No contêiner de produção, o CI diz o modo que tem de valer (testes/conteiner.sh).
    if esperado := os.environ.get("HEILD_TESTE_ISOLAMENTO"):
        assert servico.escolher_isolamento() == esperado and esperado in MODOS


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

    def encerrou(codigo):
        raise AssertionError(f"o serviço se encerrou com {codigo}: sobrou processo da leitura")

    monkeypatch.setattr(servico.os, "_exit", encerrou)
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
    rodar.modo = request.param
    yield rodar
    s.shutdown()


def test_cada_leitura_tem_um_usuario_so_dela(leitor):
    quem = "import json; print(json.dumps({'uid': os.getuid(), 'gid': os.getgid(), 'grupos': os.getgroups(), 'dono': os.stat(pasta).st_uid}))"
    vistos = [leitor(quem)["leitura"] for _ in range(3)]
    if leitor.modo == "espacos":
        # Sem root não há outro usuário a dar: a leitura é "root" só no espaço dela, e a pasta é de quem roda o serviço.
        assert all(v["uid"] == v["gid"] == v["dono"] == 0 for v in vistos)
        return
    assert len({v["uid"] for v in vistos}) == 3, "duas leituras com o mesmo usuário"
    assert all(servico.UIDS[0] <= v["uid"] < servico.UIDS[1] and v["uid"] == v["gid"] == v["dono"] and set(v["grupos"]) <= {v["uid"]} for v in vistos)


def test_leitura_que_mata_todo_mundo_nao_derruba_o_servico(leitor):
    """O processo tomado repete `kill(-1)`: quem tentasse matá-lo com o mesmo usuário morreria antes."""
    marca = leitor.publica / "vivo"
    with pytest.raises(servico.Recusa) as e:
        leitor(f"""
if os.fork() == 0:
    os.setsid()
    while True:
        try: open({str(marca)!r}, "w").write(str(time.time()))
        except OSError: pass
        for _ in range(5000):
            try: os.kill(-1, 9)
            except OSError: pass
time.sleep(20)""", tempo=5)
    assert e.value.motivo in ("nao_leu", "tempo") and marca.exists()
    antes = marca.read_text()
    assert leitor(n=1)["leitura"]["tipo"] == "extrato"
    assert marca.read_text() == antes, "continuou vivo"


@pytest.mark.skipif(os.getuid() != 0, reason="trocar de usuário pede root")
def test_quem_ja_estava_com_o_usuario_da_leitura_sai_antes(leitor):
    if leitor.modo == "espacos":
        return
    uid = servico.UIDS[0] + 11
    p = subprocess.Popen([*servico._usuario(uid), sys.executable, "-I", "-S", "-c", "import time; print('pronto', flush=True); time.sleep(30)"], stdout=subprocess.PIPE)
    try:
        assert p.stdout.readline() == b"pronto\n"
        servico._uid_da_vez, original = lambda: uid, servico._uid_da_vez
        try:
            # A própria leitura olha: quando ela começa, o outro já não roda (morto, talvez ainda sem ser recolhido).
            r = leitor(f"""
try: estado = [x for x in open('/proc/{p.pid}/status') if x.startswith('State')][0]
except OSError: estado = 'sumiu'
print('{{"ok": %s}}' % ('true' if 'Z' in estado or 'X' in estado or estado == 'sumiu' else 'false'))""")
            assert r["leitura"] == {"ok": True}
        finally:
            servico._uid_da_vez = original
        assert p.wait(5) == -9
    finally:
        p.kill()
        p.stdout.close()


@pytest.mark.skipif(os.getuid() != 0, reason="trocar de usuário pede root")
def test_a_leitura_nao_tem_como_matar_o_matador():
    uid = servico.UIDS[0] + 7
    parado = servico.MATADOR.replace("os.kill(-1, 9)", "print('pronto', flush=True); import time; time.sleep(30)")
    assert parado != servico.MATADOR
    p = subprocess.Popen([sys.executable, "-I", "-S", "-c", parado, str(uid)], stdout=subprocess.PIPE)
    try:
        assert p.stdout.readline() == b"pronto\n"
        r = subprocess.run([*servico._usuario(uid), sys.executable, "-I", "-S", "-c", f"import os; os.kill({p.pid}, 9)"], capture_output=True, text=True, check=False)
        assert "PermissionError" in r.stderr and p.poll() is None
    finally:
        p.kill()
        p.wait()
        p.stdout.close()


def test_matador_que_nao_nasce_conta_como_nao_agiu(monkeypatch):
    """Sem processo ou memória para o matador, tenta até o prazo; depois, encerra. Nunca segue como se tivesse limpado."""
    class Encerrou(BaseException):
        pass

    def encerrar(codigo):
        raise Encerrou(codigo)

    original, faltam = subprocess.run, [2]

    def sem_recurso(*a, **k):
        if faltam[0]:
            faltam[0] -= 1
            raise BlockingIOError(11, "Resource temporarily unavailable")
        return original([sys.executable, "-c", "raise SystemExit(3)"], check=False)

    monkeypatch.setattr(servico.os, "_exit", encerrar)
    monkeypatch.setattr(servico.subprocess, "run", sem_recurso)
    servico.acabar_com(servico.UIDS[0] + 13)
    assert faltam == [0]
    relogio = iter(range(0, 1000, 4))
    monkeypatch.setattr(servico.time, "monotonic", lambda: next(relogio))
    for falha in (BlockingIOError(11, "x"), OSError(12, "Cannot allocate memory"), MemoryError(), subprocess.TimeoutExpired("x", 5)):
        def falhar(*a, falha=falha, **k):
            raise falha

        monkeypatch.setattr(servico.subprocess, "run", falhar)
        with pytest.raises(Encerrou) as e:
            servico.acabar_com(servico.UIDS[0] + 13)
        assert e.value.args == (70,)


def test_sem_memoria_para_colher_a_leitura_morre(leitor, monkeypatch):
    """A leitura já rodava quando a colheita não pôde começar: o pedido falha e nada fica para trás."""
    marca = leitor.publica / "vivo"
    original = threading.Thread.start

    def sem_thread(t):
        if t.name.startswith("colheita"):
            fim = time.monotonic() + 10
            # Por acréscimo, e só depois da primeira escrita: morrer entre abrir e escrever não deixa o arquivo vazio.
            while not (marca.exists() and marca.stat().st_size) and time.monotonic() < fim:
                time.sleep(0.02)
            raise RuntimeError("can't start new thread")
        return original(t)

    monkeypatch.setattr(threading.Thread, "start", sem_thread)
    with pytest.raises(RuntimeError):
        leitor(f"""
fim = time.time() + 20
while time.time() < fim:
    open({str(marca)!r}, "a").write(str(time.time())); time.sleep(0.01)""")
    antes = marca.read_text()
    time.sleep(0.3)
    assert antes and marca.read_text() == antes, "continuou vivo"


def test_quem_nao_para_de_criar_filho_tambem_morre(leitor):
    marca = leitor.publica / "vivo"
    r = leitor(f"""
if os.fork() == 0:
    os.setsid()
    while True:
        try:
            if os.fork(): os._exit(0)
            open({str(marca)!r}, "w").write(str(time.time()))
        except OSError: pass
time.sleep(0.5)
{OK}""")
    assert r["leitura"] == {"ok": True} and marca.exists()
    antes = marca.read_text()
    time.sleep(0.3)
    assert marca.read_text() == antes, "continuou vivo"


def test_arquivo_de_outro_dono_nao_e_lido(tmp_path):
    (tmp_path / "texto.txt").write_text("de outro")
    meu = os.getuid()
    assert servico.ler_do_filho(str(tmp_path), "texto.txt", 100, meu) == b"de outro"
    assert servico.ler_do_filho(str(tmp_path), "texto.txt", 100, meu + 1) is None


def test_o_que_o_leitor_deixa_tem_de_ser_dele(leitor, monkeypatch):
    """A conferência do dono está ligada na leitura de verdade, com o usuário daquela leitura."""
    donos = []
    original = servico.ler_do_filho
    monkeypatch.setattr(servico, "ler_do_filho", lambda pasta, nome, teto, dono: donos.append((dono, os.stat(pasta).st_uid)) or original(pasta, nome, teto, dono))
    leitor()
    assert donos and all(d == (None if leitor.modo == "espacos" else p) for d, p in donos)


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
