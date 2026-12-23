#!/usr/bin/env bash
# Constrói a imagem de produção do leitor e roda os testes dentro dela, com as capacidades, o disco só
# de leitura e o usuário que o nuvem.yaml declara: o que se prova aqui é o que roda lá. Depois sobe o
# serviço como a tarefa sobe, e confere o isolamento que ele escolheu e a resposta de /saude.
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
docker run -d --name "$nome" "${como_na_nuvem[@]}" -e HEILD_LEITOR_HOSTS=exemplo.invalid "$imagem" >/dev/null
for _ in $(seq 40); do
  docker exec "$nome" python3 -I -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8791/saude', timeout=3)" 2>/dev/null && break
  sleep 0.5
done
registro=$(docker logs "$nome" 2>&1)
echo "$registro"
grep -q '"isolamento": "usuario"' <<<"$registro"
docker exec "$nome" python3 -I -c "import urllib.request as u; assert u.urlopen('http://127.0.0.1:8791/saude', timeout=3).status == 200"
echo 'A imagem de produção isola as leituras e responde.'
