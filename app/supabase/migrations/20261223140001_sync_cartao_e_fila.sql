-- BE-SYNC: duas regras do banco que a segunda leva deixou frouxas.

-- 1. Cartão que guarda uma ação: argumentos e hash não mudam nunca, nem na decisão ------------------------
-- A regra de 20261222090000_sync_cartao.sql deixava os dois mudarem juntos com a marca da decisão, porque
-- quem aprovava corrigia o pedido no lugar. Desde o BE-MCP a edição fica à parte (`argumentos_editados`):
-- ninguém mais precisa disso, e o que foi pedido fica como foi pedido.
create or replace function public.cartao_so_pela_decisao() returns trigger
language plpgsql as $$
declare
  marca text := coalesce(current_setting('heild.cartao', true), '');
  decisao boolean := marca = 'decisao';
begin
  if tg_op = 'INSERT' then
    if not decisao and (new.status <> 'pendente' or new.decidido_por is not null or new.decidido_em is not null
         or new.argumentos_editados is not null or new.resposta is not null) then
      raise exception 'O cartão % nasce pendente, sem decisão', new.id using errcode = '42501';
    end if;
    if marca = 'fechado' and (new.argumentos_hash is not null or new.execucao_id is not null or new.tipo <> 'aprovacao') then
      raise exception 'O cartão % guarda uma ação: só nasce no servidor', new.id using errcode = '42501';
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
  if (old.argumentos_hash is not null or old.execucao_id is not null) and (
       new.pode_aprovar is distinct from old.pode_aprovar or new.resumo_humano is distinct from old.resumo_humano
       or new.opcoes is distinct from old.opcoes or new.expira_em is distinct from old.expira_em
       or new.arquivado_em is distinct from old.arquivado_em
       or new.argumentos is distinct from old.argumentos or new.argumentos_hash is distinct from old.argumentos_hash) then
    raise exception 'O cartão % guarda uma ação: o que foi pedido e quem decide não mudam', old.id using errcode = '42501';
  end if;
  if new.status is distinct from old.status and old.status <> 'pendente' then
    raise exception 'O cartão % já foi decidido ou encerrado (%)', old.id, old.status using errcode = '42501';
  end if;
  if not decisao and (
       new.status is distinct from old.status or new.decidido_por is distinct from old.decidido_por
       or new.decidido_em is distinct from old.decidido_em or new.argumentos_editados is distinct from old.argumentos_editados
       or new.resposta is distinct from old.resposta) then
    raise exception 'O cartão % só muda de estado pela decisão', old.id using errcode = '42501';
  end if;
  return new;
end $$;

-- 2. O alvo do item da fila é o do trabalho, não o que veio na escrita ------------------------------------
-- Quem escrevia o item podia dizer outro setor, e o dele vencia o da execução e o do cartão.
create or replace function public.item_fila_alvo() returns trigger
language plpgsql as $$
declare
  v_setor text := new.setor_id;
  v_cliente text := new.cliente_id;
begin
  if new.execucao_id is not null then
    select coalesce(e.setor, v_setor), coalesce(e.cliente_id, v_cliente) into v_setor, v_cliente
      from public.execucao e where e.escritorio_id = new.escritorio_id and e.id = new.execucao_id;
  elsif new.resumo ->> 'cartao_id' is not null then
    select coalesce(c.argumentos -> 'alvo' ->> 'setor_id', c.argumentos ->> 'setor_id', c.extras ->> 'setor', v_setor),
           coalesce(c.argumentos -> 'alvo' ->> 'cliente_id', c.argumentos ->> 'cliente_id', c.extras ->> 'cliente_id', v_cliente)
      into v_setor, v_cliente
      from public.cartao_aprovacao c where c.escritorio_id = new.escritorio_id and c.id = new.resumo ->> 'cartao_id';
  end if;
  -- `select into` sem linha deixa nulo: volta ao que veio.
  v_setor := coalesce(v_setor, new.setor_id);
  if v_setor is null then
    select i.setor into v_setor from public.integrante i where i.escritorio_id = new.escritorio_id and i.id = new.integrante_id;
  end if;
  new.setor_id := case when v_setor in ('geral', 'consultor') then null when v_setor like 'bpo\_%' then 'bpo_financeiro' else v_setor end;
  new.cliente_id := coalesce(v_cliente, new.cliente_id);
  return new;
end $$;
