#!/usr/bin/env python3
"""Lê UM documento e devolve texto, campos, extrato e miniatura.

Uso: python3 -I leitor.py --entrada ARQUIVO --saida PASTA --tipo TIPO [--extensao pdf]

Um processo por documento, chamado pela ponte em TypeScript (pacotes/arquivos/src/trabalhador/
leitor.ts). Aqui não há banco, fila, credencial nem rede: entra um arquivo, sai JSON na saída
padrão, `texto.txt` e `miniatura.webp` na pasta. Nada do arquivo é executado: PDF vira texto e
imagem pelo pdfium, XML e OFX são lidos como texto, sem entidade externa.

Saída: 0 leu; 2 não deu para ler; 3 protegido por senha.
"""
import argparse
import json
import os
import resource
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def limitar():
    """Tetos do próprio processo (e dos filhos): memória, CPU, tamanho de arquivo, núcleo morto e quantos processos."""
    giga = 1024**3
    tetos = [(resource.RLIMIT_AS, 3 * giga), (resource.RLIMIT_CPU, 110), (resource.RLIMIT_FSIZE, 200 * 1024**2), (resource.RLIMIT_CORE, 0)]
    # O teto de processos conta por usuário: só vale quando o usuário é da leitura.
    if os.getuid() >= 20_000:
        tetos.append((resource.RLIMIT_NPROC, 256))
    for qual, teto in tetos:
        _, maximo = resource.getrlimit(qual)
        novo = teto if maximo == resource.RLIM_INFINITY else min(teto, maximo)
        resource.setrlimit(qual, (novo, novo))


def limpo(v):
    if isinstance(v, str):
        return v.replace("\0", "").encode("utf-8", "replace").decode("utf-8")
    if isinstance(v, list):
        return [limpo(x) for x in v]
    return {k: limpo(x) for k, x in v.items()} if isinstance(v, dict) else v


def principal() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--entrada", required=True)
    p.add_argument("--saida", required=True)
    p.add_argument("--tipo", required=True)
    p.add_argument("--extensao", default="")
    a = p.parse_args()
    limitar()
    from heild_leitor.ler import ComSenha, NaoLeu, ler

    try:
        r = ler(a.entrada, a.saida, a.tipo, a.extensao.lower())
    except ComSenha:
        return 3
    except (NaoLeu, MemoryError, RecursionError, ValueError, OSError):
        return 2
    # Byte nulo e metade de par não cabem no banco, e viriam do arquivo.
    sys.stdout.write(json.dumps(limpo(r)))
    return 0


if __name__ == "__main__":
    sys.exit(principal())
