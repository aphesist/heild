/** Clientes para escolher numa lista: o valor é o id, porque dois podem ter o mesmo nome. O homônimo leva o CNPJ junto, para a pessoa saber qual é. */
export function opcoesDeCliente(clientes: readonly { id: string; nome: string; cnpj?: string }[]) {
  const vezes = new Map<string, number>()
  for (const c of clientes) vezes.set(c.nome, (vezes.get(c.nome) ?? 0) + 1)
  return clientes.map((c) => ({ valor: c.id, rotulo: vezes.get(c.nome)! > 1 && c.cnpj ? `${c.nome} · ${c.cnpj}` : c.nome }))
}
