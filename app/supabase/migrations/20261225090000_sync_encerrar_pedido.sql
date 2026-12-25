-- BE-SYNC: o pedido encerrado (`POST /v1/pedidos/encerrar`) não fica guardado para sempre.
-- A API apaga só o registro do encerramento, e só depois de 7 dias, o prazo da fila da tela. A chave de um pedido que
-- gravou continua sem quem a apague.
create policy idempotencia_encerrados_excluir on public.idempotencia for delete to api_executor
  using (escritorio_id = public.escritorio_atual() and ferramenta = 'pedidos.encerrar' and criado_em < now() - interval '7 days');
