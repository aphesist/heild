#!/usr/bin/env bash
# Modelo de HEILD_ASSINATURA_CMD, para quando o certificado existir. Recebe o arquivo e o
# assina no lugar. Nenhuma chave fica no repositório: tudo vem do ambiente de quem publica.
#
# Windows (.exe): osslsigncode com o certificado em token/HSM (PKCS#11).
# Linux (.deb): dpkg-sig ou assinatura do repositório APT com GPG.
set -euo pipefail
arquivo="${1:?arquivo}"
case "$arquivo" in
  *.exe)
    : "${HEILD_PKCS11_MODULO:?}" "${HEILD_PKCS11_CHAVE:?}" "${HEILD_CERTIFICADO:?}"
    osslsigncode sign -pkcs11module "$HEILD_PKCS11_MODULO" -key "$HEILD_PKCS11_CHAVE" -certs "$HEILD_CERTIFICADO" \
      -h sha256 -n "Agente Heild" -ts http://timestamp.digicert.com -in "$arquivo" -out "$arquivo.assinado"
    mv "$arquivo.assinado" "$arquivo"
    ;;
  *.deb)
    : "${HEILD_GPG_CHAVE:?}"
    dpkg-sig --sign builder -k "$HEILD_GPG_CHAVE" "$arquivo"
    ;;
  *) echo "sem assinatura de código para $arquivo (o manifesto de atualização é assinado à parte)" >&2 ;;
esac
