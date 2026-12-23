#!/usr/bin/env bash
# Compila o agente para Windows e Linux, assina (se houver como) e monta os pacotes.
#
#   VERSAO=1.0.0 ./construir.sh
#
# Variáveis:
#   VERSAO                    obrigatória (ex.: 1.0.0)
#   SAIDA                     pasta de saída (padrão: agente/dist)
#   HEILD_CHAVE_ATUALIZACAO   chave PÚBLICA de publicação (sem ela, o agente não se atualiza)
#   HEILD_ASSINATURA_CMD      programa que assina um arquivo no lugar; recebe o caminho.
#                             É onde entra o certificado de assinatura de código.
#   HEILD_EXIGIR_ASSINATURA=1 falha se não houver HEILD_ASSINATURA_CMD (para publicar)
set -euo pipefail

aqui="$(cd "$(dirname "$0")" && pwd)"
: "${VERSAO:?informe VERSAO (ex.: VERSAO=1.0.0)}"
[[ "$VERSAO" =~ ^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}(-[0-9A-Za-z.]{1,20})?$ ]] || { echo "VERSAO inválida: $VERSAO" >&2; exit 1; }
saida="${SAIDA:-$aqui/../dist}"
pacote=github.com/aphesist/heild/agente/interno/versao

if [[ -z "${HEILD_ASSINATURA_CMD:-}" && "${HEILD_EXIGIR_ASSINATURA:-}" == 1 ]]; then
  echo "Publicação exige HEILD_ASSINATURA_CMD (certificado de assinatura de código)." >&2
  exit 1
fi
# A chave pública de publicação são 32 bytes em base64url. Errada, o agente nunca se atualiza e
# não há como consertar à distância (a troca de chave é declarada pela anterior: ver BE-E4B.md).
if [[ -n "${HEILD_CHAVE_ATUALIZACAO:-}" ]]; then
  [[ "$HEILD_CHAVE_ATUALIZACAO" =~ ^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$ ]] || { echo "HEILD_CHAVE_ATUALIZACAO malformada: informe a chave pública que o heild-assinar mostrou." >&2; exit 1; }
elif [[ "${HEILD_EXIGIR_ASSINATURA:-}" == 1 ]]; then
  echo "Publicação exige HEILD_CHAVE_ATUALIZACAO: sem ela o agente nunca aceita atualização." >&2
  exit 1
else
  echo "AVISO: sem HEILD_CHAVE_ATUALIZACAO, este build não aceita atualização." >&2
fi

rm -rf "$saida"
mkdir -p "$saida"
saida="$(cd "$saida" && pwd)"

assinar() {
  if [[ -n "${HEILD_ASSINATURA_CMD:-}" ]]; then
    "$HEILD_ASSINATURA_CMD" "$1"
  else
    echo "AVISO: $(basename "$1") SEM assinatura de código." >&2
  fi
}

for alvo in linux/amd64 linux/arm64 windows/amd64 windows/arm64; do
  so="${alvo%/*}" arq="${alvo#*/}" ext=""
  [[ "$so" == windows ]] && ext=.exe
  dir="$saida/$so-$arq"
  mkdir -p "$dir"
  (cd "$aqui/.." && CGO_ENABLED=0 GOOS="$so" GOARCH="$arq" go build -trimpath \
    -ldflags "-s -w -X $pacote.Marca=heild-versao{$VERSAO} -X $pacote.ChaveAtualizacao=${HEILD_CHAVE_ATUALIZACAO:-}" \
    -o "$dir/agente-heild$ext" ./cmd/agente-heild)
  assinar "$dir/agente-heild$ext"
  if [[ "$so" == windows ]]; then
    cp "$aqui/instalar.ps1" "$dir/"
    (cd "$dir" && zip -q "$saida/agente-heild-$VERSAO-$so-$arq.zip" agente-heild.exe instalar.ps1)
  else
    cp "$aqui/instalar.sh" "$dir/"
    tar -C "$dir" --owner=0 --group=0 -czf "$saida/agente-heild-$VERSAO-$so-$arq.tar.gz" agente-heild instalar.sh
    if command -v dpkg-deb >/dev/null; then
      raiz="$(mktemp -d)"
      chmod 755 "$raiz"
      install -D -m 755 "$dir/agente-heild" "$raiz/usr/lib/heild-agente/agente-heild"
      mkdir -p "$raiz/DEBIAN"
      cat > "$raiz/DEBIAN/control" <<CONTROLE
Package: heild-agente
Version: ${VERSAO/-/\~}
Architecture: $arq
Maintainer: Heild
Depends: systemd, passwd
Section: admin
Priority: optional
Description: Agente local da Heild
 Mantém o índice dos arquivos do escritório na Heild. Só conexões de saída.
CONTROLE
      cat > "$raiz/DEBIAN/postinst" <<'POS'
#!/bin/sh
set -e
/usr/lib/heild-agente/agente-heild instalar
echo "Falta vincular: sudo /usr/local/lib/heild-agente/agente-heild vincular --servidor URL --codigo CÓDIGO --pasta-permitida PASTA"
POS
      cat > "$raiz/DEBIAN/prerm" <<'PRE'
#!/bin/sh
set -e
[ "$1" = remove ] && /usr/lib/heild-agente/agente-heild desinstalar || true
PRE
      chmod 755 "$raiz/DEBIAN/postinst" "$raiz/DEBIAN/prerm"
      dpkg-deb --root-owner-group --build "$raiz" "$saida/heild-agente_${VERSAO}_$arq.deb" >/dev/null
      assinar "$saida/heild-agente_${VERSAO}_$arq.deb"
      rm -rf "$raiz"
    fi
  fi
done

(cd "$saida" && sha256sum ./*.zip ./*.tar.gz $(ls ./*.deb 2>/dev/null) */agente-heild* > SHA256SUMS)
echo "Pronto em $saida"
