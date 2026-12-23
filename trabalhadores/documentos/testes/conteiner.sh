#!/usr/bin/env bash
# Constrói a imagem de produção do leitor e roda os testes dentro dela, com as capacidades, o disco só
# de leitura e o usuário que o nuvem.yaml declara: o que se prova aqui é o que roda lá. Depois sobe o
# serviço como a tarefa sobe, confere o isolamento que ele escolheu e lê uma guia por ele.
# Uso: bash testes/conteiner.sh [opções a mais do docker build]
set -euo pipefail
cd "$(dirname "$0")/.."
sufixo="$$-$RANDOM"
imagem="heild-leitor:prova-$sufixo"; provas="heild-leitor-testes:prova-$sufixo"; nome="heild-leitor-$sufixo"
limpar() {
  docker rm -f "$nome" >/dev/null 2>&1 || true
  docker image rm "$provas" "$imagem" >/dev/null 2>&1 || true
}
trap limpar EXIT

docker build -q "$@" -t "$imagem" .
docker build -q "$@" -t "$provas" -f - . <<FIM
FROM $imagem
RUN pip install --no-cache-dir -r requirements.txt
COPY testes ./testes
FIM

retirar=$(sed -n 's/^ *Drop: \[\(.*\)\]$/\1/p' nuvem.yaml | tr -d ' ' | tr ',' '\n')
[ -n "$retirar" ] || { echo 'Não achei as capacidades retiradas no nuvem.yaml.' >&2; exit 1; }
grep -q '^ *ReadonlyRootFilesystem: true$' nuvem.yaml && grep -q '^ *User: root$' nuvem.yaml && grep -q '^ *InitProcessEnabled: true$' nuvem.yaml || { echo 'O nuvem.yaml mudou: acerte as opções deste roteiro.' >&2; exit 1; }
como_na_nuvem=(--init --read-only --user root)
for c in $retirar; do como_na_nuvem+=("--cap-drop=$c"); done

echo '== os testes, dentro da imagem'
# /tmp gravável é só dos testes; a tarefa não tem.
docker run --rm "${como_na_nuvem[@]}" --tmpfs /tmp:exec,mode=1777 -e HEILD_TESTE_ISOLAMENTO=usuario "$provas" python3 -B -m pytest -q -p no:cacheprovider testes

echo '== o serviço, como a tarefa o sobe'
docker run -d --name "$nome" "${como_na_nuvem[@]}" -e HEILD_LEITOR_HOSTS=127.0.0.1:9100 -e HEILD_LEITOR_PERMITE_HTTP=1 "$imagem" >/dev/null
for _ in $(seq 40); do
  docker exec "$nome" python3 -I -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8791/saude', timeout=3)" 2>/dev/null && break
  sleep 0.5
done
registro=$(docker logs "$nome" 2>&1)
echo "$registro"
grep -q '"isolamento": "usuario"' <<<"$registro"
docker exec "$nome" python3 -I -c "import urllib.request as u; assert u.urlopen('http://127.0.0.1:8791/saude', timeout=3).status == 200"

echo '== uma guia lida pelo serviço, do pedido à resposta'
# O armazenamento de mentira roda ao lado do serviço, no endereço que HEILD_LEITOR_HOSTS libera.
docker run --rm "$provas" python3 -B -c "import sys; sys.path.insert(0, 'testes'); import exemplos as e; sys.stdout.buffer.write(e.pdf(e.GUIA))" |
  docker exec -i "$nome" python3 -I -c "
import base64, http.server, json, os, sys, threading, urllib.error, urllib.request
guia = sys.stdin.buffer.read()
class Objeto(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path == '/guia' else 404); self.end_headers(); self.wfile.write(guia)
    def log_message(self, *a): pass
threading.Thread(target=http.server.HTTPServer(('127.0.0.1', 9100), Objeto).serve_forever, daemon=True).start()
def pedir(url):
    p = urllib.request.Request('http://127.0.0.1:8791/v1/ler', json.dumps({'url': url, 'tipo': 'application/pdf', 'extensao': 'pdf'}).encode(), {'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(p, timeout=150) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e: return e.code, json.load(e)
for volta in range(2):
    status, r = pedir('http://127.0.0.1:9100/guia')
    assert status == 200 and r['leitura']['tipo'] == 'guia' and r['leitura']['campos']['valor_centavos'] == 123456 and r['leitura']['campos']['valor_conferir'] is None, r
    assert 'Simples Nacional' in r['texto'] and base64.b64decode(r['miniatura'])[8:12] == b'WEBP'
assert pedir('http://127.0.0.1:9100/sumiu')[0] == 502 and pedir('http://outro.invalid/x') == (400, {'motivo': 'host'})
pasta = os.environ['HEILD_LEITOR_PASTA']
assert os.listdir(pasta) == [], os.listdir(pasta)
"
echo 'A imagem de produção isola as leituras, responde e lê.'
