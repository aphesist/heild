"""
O conjunto da revisão de 23/12/2026, congelado como veio (`conjunto_pessoal_5.json`): o texto que o leitor viu, o que
se esperava e o que o leitor do `36668fcc` respondeu (`obtido`). Tudo inventado. Quem escreveu tinha lido a regra:
serve de regressão, e não de medida do que esperar de papel novo.
"""
import json
import pathlib

_TUDO = json.loads((pathlib.Path(__file__).parent / "conjunto_pessoal_5.json").read_text("utf-8"))
# No PDF em que a linha passou da margem, o texto lido difere do escrito: gera-se de novo com o que foi escrito.
_casos = lambda chave: {x["nome"]: (x["formato"], (x.get("linhas_de_origem") or x["texto"]).splitlines()) for x in _TUDO[chave]}
DE_PESSOAL, COMUM, ITEM1 = _casos("pessoal"), _casos("comuns"), _casos("item1")
ANTES = {x["nome"]: x["obtido"] for chave in ("pessoal", "comuns", "item1") for x in _TUDO[chave]}
