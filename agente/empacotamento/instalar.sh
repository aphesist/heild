#!/bin/sh
# Instala e vincula o agente no Linux. Rodar na pasta do pacote, como root:
#   sudo ./instalar.sh https://api.exemplo.com.br XXXX-XXXX --pasta-permitida /srv/contabilidade
set -eu
[ "$#" -ge 3 ] || { echo "uso: sudo ./instalar.sh URL_DA_API CODIGO --pasta-permitida /srv/x [--pasta-permitida /srv/y]" >&2; exit 2; }
url="$1" codigo="$2"
shift 2
cd "$(dirname "$0")"
./agente-heild vincular --servidor "$url" --codigo "$codigo" "$@"
./agente-heild instalar
