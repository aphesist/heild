-- BE-SYNC: o cartão de aprovação só muda pela decisão. A regra inteira está no executor
-- (servidor/src/executor/cartao.ts); aqui fica a defesa do banco, que vale para qualquer caminho:
--   * quem pediu, a ferramenta, o dono, a execução e o tipo não mudam depois de criado;
--   * no cartão que guarda uma ação, os argumentos só mudam junto com o hash, e a lista de quem decide não muda;
--   * numa escrita que o executor marcou como fora da decisão (heild.cartao = 'fechado'), o estado não muda,
--     o cartão com ação não muda nem os argumentos, e cartão novo só nasce pendente e sem ação guardada.
-- O motor de processos decide em SQL próprio e não usa a marca: segue como está.
create or replace function public.cartao_so_pela_decisao() returns trigger
language plpgsql as $$
declare fechado boolean := coalesce(current_setting('heild.cartao', true), '') = 'fechado';
begin
  if tg_op = 'INSERT' then
    if fechado and (new.status <> 'pendente' or new.decidido_por is not null or new.decidido_em is not null
         or new.argumentos_hash is not null or new.execucao_id is not null or new.tipo <> 'aprovacao') then
      raise exception 'O cartão % nasce pendente, e o que guarda uma ação só nasce no servidor', new.id using errcode = '42501';
    end if;
    return new;
  end if;
  if new.ferramenta is distinct from old.ferramenta or new.pedido_por_tipo is distinct from old.pedido_por_tipo
     or new.pedido_por_id is distinct from old.pedido_por_id or new.usuario_dono_id is distinct from old.usuario_dono_id
     or new.execucao_id is distinct from old.execucao_id or new.tipo is distinct from old.tipo then
    raise exception 'O pedido do cartão % não muda depois de criado', old.id using errcode = '42501';
  end if;
  if old.argumentos_hash is null and new.argumentos_hash is not null then
    raise exception 'O cartão % não passa a guardar uma ação depois de criado', old.id using errcode = '42501';
  end if;
  if old.argumentos_hash is not null and (
       new.pode_aprovar is distinct from old.pode_aprovar
       or (fechado and new.argumentos is distinct from old.argumentos)
       or (new.argumentos is distinct from old.argumentos) <> (new.argumentos_hash is distinct from old.argumentos_hash)) then
    raise exception 'O cartão % guarda uma ação: o que foi pedido e quem decide não mudam', old.id using errcode = '42501';
  end if;
  if fechado and (
       new.status is distinct from old.status or new.decidido_por is distinct from old.decidido_por
       or new.decidido_em is distinct from old.decidido_em) then
    raise exception 'O cartão % só muda de estado pela decisão', old.id using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists so_pela_decisao on public.cartao_aprovacao;
create trigger so_pela_decisao before insert or update on public.cartao_aprovacao for each row execute function public.cartao_so_pela_decisao();
