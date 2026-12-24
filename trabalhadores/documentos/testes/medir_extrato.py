"""
A medida do extrato, que preenche as tabelas de `docs/backend/entregas/BE-E2.md` (seção 2.15).

Sorteia extratos de um razão conhecido, estraga cada um de um jeito só, lê e compara. Conta o que sai SEM marca e não é do
razão, separando o que está entre dois saldos (ali a conta tem de ver) do que está fora deles; quanto do que estava certo
foi marcado, separando o intervalo do estrago do resto do extrato; e se algo sumiu ou o saldo final saiu errado calado.

    python3 testes/medir_extrato.py                    # 2.000 extratos por casa, em todos os núcleos
    python3 testes/medir_extrato.py --extratos 8000 --semente 500000
    python3 testes/medir_extrato.py --danos sinal,digito --mostrar 5   # imprime os primeiros que escaparam

As sementes do teste são de 0 a 9.999. Para medir, use sempre uma faixa que não serviu para acertar a regra.
"""
import argparse
import os
import random
import re
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from itertools import product

sys.path[:0] = [os.path.join(os.path.dirname(__file__), ".."), os.path.dirname(__file__)]

from heild_leitor.extrato import avisos_do_extrato, ler_texto

LIXO = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/^*'`~_:;|!#%&=\"-.,"
DANOS = ["nenhum", "sinal", "digito", "digito_saldo", "caractere", "comida", "dobrada", "dois"]
# `(onde está o saldo, como o valor traz o lado, como o saldo traz o lado, se há saldo anterior)`.
FORMATOS = [f for f in product(["linha", "dia", "propria"], ["dc", "menos"], ["dc", "menos"], [True, False])] + [("nada", "dc", "dc", False), ("nada", "menos", "menos", False)]


def um_caractere(n: str, r: random.Random) -> str:
    """Letra ou símbolo no lugar, antes ou depois de um algarismo, um que some ou um espaço no meio."""
    i, c = r.randrange(len(n)), r.choice(LIXO)
    return n[:i] + r.choice([c, c, c + " ", c + " ", " " + c, "", " " + n[i], " "]) + n[i + 1 :]


def outro_algarismo(n: str, r: random.Random) -> str:
    """Um algarismo por outro: o valor continua com cara de valor."""
    i = r.choice([i for i, c in enumerate(n) if c.isdigit()])
    return n[:i] + r.choice([c for c in "0123456789" if c != n[i]]) + n[i + 1 :]


def _virar(v: str) -> str:
    """O sinal errado: `10,00 D` por `10,00 C`, `-10,00` por `10,00` e o contrário."""
    if v[-1] in "CD":
        return v[:-1] + ("C" if v[-1] == "D" else "D")
    return v[1:] if v[0] == "-" else "-" + v


def estragar(texto: str, ls: list, valor: str, saldo: str, dano: str, r: random.Random):
    """`(texto, as linhas do razão que foram mexidas, os dias em que a conta deixa de fechar)`."""
    from test_extrato_gerador import escrito

    linhas, mexidas, dias = texto.splitlines(), [], set()
    onde = {x[1]: next(i for i, l in enumerate(linhas) if f" {x[1]} " in l) for x in ls}
    for qual in r.sample([d for d in DANOS[1:-1]], 2) if dano == "dois" else [] if dano == "nenhum" else [dano]:
        x = r.choice([x for x in ls if x[1] not in {m[1] for m in mexidas}])
        i, certo = onde[x[1]], f"{x[1]} {escrito(x[2], valor)}"
        mexidas.append(x)
        dias.add(x[0])
        if qual == "comida":
            linhas[i] = ""
        elif qual == "dobrada":
            linhas[i] = linhas[i] + "\n" + linhas[i]
        elif qual == "digito_saldo":
            com = [k for k, l in enumerate(linhas) if re.search(r"SALDO| \S*\d,\d\d(?: [CD])? \S*\d,\d\d", l) and l and k > 3]
            if com:
                k = r.choice(com)
                achado = re.search(r"(-?)([\d.]+,\d\d)((?: [CD])?)$", linhas[k])
                if achado:
                    linhas[k] = linhas[k][: achado.start(2)] + outro_algarismo(achado[2], r) + achado[3]
                    # Nenhuma linha mudou, e o que deixa de fechar é o intervalo de antes e o de depois daquele saldo.
                    mexidas.pop()
                    dia = int(re.match(r"\d\d", linhas[k])[0])
                    todos = [0, *sorted({y[0] for y in ls}), 99]
                    perto = min(range(len(todos)), key=lambda j: abs(todos[j] - dia))
                    dias |= {dia, *todos[max(0, perto - 1) : perto + 2]}
        else:
            v = escrito(x[2], valor)
            n = re.search(r"[\d.]+,\d\d", v)[0]
            novo = _virar(v) if qual == "sinal" else v.replace(n, (outro_algarismo if qual == "digito" else um_caractere)(n, r))
            linhas[i] = linhas[i].replace(certo, f"{x[1]} {novo}", 1)
    return "\n".join(linhas) + "\n", mexidas, dias


def sortear(formato, dano: str, semente: int):
    from test_extrato_gerador import pdf, razao

    onde, valor, saldo, abre = formato
    r = random.Random(f"{formato}{dano}{semente}")
    inicial, ls = razao(r.choice(["positiva", "positiva", "cruza", "negativa"]), semente, r.choice([6, 12, 20, 30]))
    # Uma palavra só dela em cada linha, sem algarismo e sem letra que pareça um: o leitor não a estranha.
    ls = [(d, f"{x} V{'AEMNRTPV'[i // 8]}{'AEMNRTPV'[i % 8]}VA", v, s) for i, (d, x, v, s) in enumerate(ls)]
    # `dias`: do dia mais novo ao mais velho, com as linhas de cada dia na ordem em que aconteceram.
    ordem = r.choice(["antigo", "novo", "dias"])
    texto, mexidas, dias = estragar(pdf(inicial, ls, valor, saldo, onde, ordem, "toda", abre), ls, valor, saldo, dano, r)
    return ls, texto, mexidas, dias, ordem


def medir_um(formato, dano: str, semente: int):
    ls, texto, mexidas, dias, ordem = sortear(formato, dano, semente)
    e = ler_texto(texto)
    c = Counter(extratos=1, linhas=len(ls))
    livres = Counter((x["data"], x["valor_centavos"], re.sub(r"(V[A-Z]{2}VA).*", r"\1", x["descricao"])) for x in e["lancamentos"] if not x["conferir"])
    razao_ = Counter((f"2026-10-{d:02d}", v, x) for d, x, v, _ in ls)
    erradas = list((livres - razao_).elements())
    # Entre dois saldos: no tempo, há um saldo escrito antes da linha e outro nela ou depois dela.
    escritas = {x[1]: any(x[1] in l and len(re.findall(r"\d,\d\d(?!\d)", l)) > 1 for l in texto.splitlines()) for x in ls}
    tem = [escritas[x[1]] or (formato[0] == "propria" and (i + 1 == len(ls) or ls[i + 1][0] != x[0])) for i, x in enumerate(ls)]
    for _, _, nome in erradas:
        i = next(i for i, x in enumerate(ls) if x[1] == nome or nome.startswith(x[1]))
        antes, depois = formato[3] or any(tem[:i]), any(tem[i:])
        c["erradas_entre_saldos" if antes and depois else "erradas_fora"] += 1
    avisa = avisos_do_extrato(e)
    # Dois erros que se compensam ao centavo, ou o valor e o saldo errados juntos: a conta fecha, e é o limite dela.
    certo = {x[1]: x[2] for x in ls}
    juntos = dano == "dois" and (len(mexidas) < 2 or not sum(v - certo.get(nome, 0) for _, v, nome in erradas))
    c["erradas_sem_aviso_nenhum"] += bool(erradas) and not avisa
    c["compensadas"] += bool(erradas) and not avisa and juntos
    # As certas que foram marcadas: no dia do estrago (o intervalo que não fecha) ou longe dele.
    for nome, dia in ((x[1], x[0]) for x in ls if x not in mexidas):
        c["certas"] += 1
        lida = next((x for x in e["lancamentos"] if nome in x["descricao"]), None)
        if lida is None or lida["conferir"]:
            perto = dia in dias
            c["certas_marcadas_perto" if perto else "certas_marcadas_longe"] += 1
            c["longe_" + (lida["conferir"] if lida else "sumiu")] += not perto
    # Se a linha comida levou com ela o último saldo, o arquivo acaba no de antes, e não há como saber.
    c["saldo_final_errado"] += e["saldo_final_centavos"] not in (None, ls[-1][3]) and not (ls[-1] in mexidas and formato[0] != "propria" and ls[-1][1] not in texto)
    c["sumiu_calada"] += dano != "nenhum" and len(e["lancamentos"]) + sum(x["linhas"] for x in e["descartadas"]) < len(ls) and not avisa and not any(x["conferir"] for x in e["lancamentos"])
    return c, (texto, erradas) if erradas else None


def medir(casa):
    formato, dano, de, ate, mostrar = casa
    soma, vistos = Counter(), []
    for semente in range(de, ate):
        c, visto = medir_um(formato, dano, semente)
        soma += c
        if visto and len(vistos) < mostrar:
            vistos.append((semente, *visto))
    return formato, dano, soma, vistos


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--extratos", type=int, default=2_000)
    a.add_argument("--semente", type=int, default=1_000_000)
    a.add_argument("--danos", default=",".join(DANOS))
    a.add_argument("--mostrar", type=int, default=0)
    a = a.parse_args()
    danos = a.danos.split(",")
    with ProcessPoolExecutor() as nucleos:
        saidas = {(f, d): (c, v) for f, d, c, v in nucleos.map(medir, [(f, d, a.semente, a.semente + a.extratos, a.mostrar) for f in FORMATOS for d in danos])}
    nomes = {"linha": "Em cada linha", "dia": "No fim do dia, na linha", "propria": "No fim do dia, em linha própria", "nada": "Nenhum"}
    lado = {"dc": "D/C", "menos": "só o menos"}
    cabecalho = lambda t: print(f"\n{t}\n\n| Saldo | Valor | Lado do saldo | Saldo anterior | " + " | ".join(danos) + " |\n|" + " --- |" * (4 + len(danos)))
    quadro = {
        f"Erradas sem marca, entre dois saldos / fora deles, em {a.extratos} extratos por casa": lambda c: f"{c['erradas_entre_saldos']} / {c['erradas_fora']}",
        "Certas que foram marcadas, em por cento: no dia do estrago / no resto do extrato": lambda c: f"{100 * c['certas_marcadas_perto'] / max(1, c['certas']):.1f} / {100 * c['certas_marcadas_longe'] / max(1, c['certas']):.1f}",
        "Extratos com errada sem marca e sem aviso / com saldo final errado / com linha que sumiu calada": lambda c: f"{c['erradas_sem_aviso_nenhum']} / {c['saldo_final_errado']} / {c['sumiu_calada']}",
    }
    for titulo, casa in quadro.items():
        cabecalho(titulo)
        for f in FORMATOS:
            print(f"| {nomes[f[0]]} | {lado[f[1]]} | {lado[f[2]] if f[0] != 'nada' else '—'} | {'sim' if f[3] else 'não'} | " + " | ".join(casa(saidas[f, d][0]) for d in danos) + " |")
    print(f"\n{sum(c['linhas'] for c, _ in saidas.values()):,} linhas em {sum(c['extratos'] for c, _ in saidas.values()):,} extratos".replace(",", "."))
    for (f, d), (_, vistos) in saidas.items():
        for semente, texto, erradas in vistos:
            print(f"\n==== {f} {d} semente {semente}\n{erradas}\n{texto}")


if __name__ == "__main__":
    main()
