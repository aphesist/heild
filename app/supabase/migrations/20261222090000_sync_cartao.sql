-- BE-SYNC: o cartão de aprovação só muda pela decisão. A regra inteira está no executor
-- (servidor/src/executor/cartao.ts); aqui fica a defesa do banco, que vale para qualquer caminho.
-- A escrita que decide, expira ou cancela marca a transação com heild.cartao = 'decisao' (o executor,
-- o motor de processos e a memória do setor marcam). Sem a marca:
--   * cartão novo só nasce pendente e sem decisão;
--   * estado, quem decidiu, quando, a edição e a resposta guardada não mudam.
-- Com ou sem ela:
--   * quem pediu, a ferramenta, o dono, a execução e o tipo não mudam depois de criado;
--   * no cartão que guarda uma ação (hash ou execução), a lista de quem decide, o resumo, as opções e o
--     prazo não mudam, e os argumentos só mudam junto com o hash e depois de decidido;
--   * o que já saiu de pendente não volta nem muda de estado;
--   * cartão não se apaga, a não ser quando a restauração da demonstração apaga o escritório.
-- heild.cartao = 'fechado' é a escrita do executor fora da decisão: nela também não nasce cartão com ação.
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
       or ((new.argumentos is distinct from old.argumentos or new.argumentos_hash is distinct from old.argumentos_hash)
           and (not decisao or old.status = 'pendente'
                or (new.argumentos is distinct from old.argumentos) <> (new.argumentos_hash is distinct from old.argumentos_hash)))) then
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
drop trigger if exists so_pela_decisao on public.cartao_aprovacao;
create trigger so_pela_decisao before insert or update on public.cartao_aprovacao for each row execute function public.cartao_so_pela_decisao();

-- Apagar: a marca heild.restaurando qualquer sessão escreve, então ela sozinha não basta. A exclusão em
-- cascata da restauração roda como o dono da tabela; o papel da API e o da tela não são o dono.
create or replace function public.cartao_nao_se_apaga() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('heild.restaurando', true), '') = 'sim'
     and current_user = (select r.rolname from pg_catalog.pg_class t join pg_catalog.pg_roles r on r.oid = t.relowner where t.oid = tg_relid) then
    return old;
  end if;
  raise exception 'Operação DELETE não permitida em cartao_aprovacao: o cartão de aprovação não se apaga' using errcode = '42501';
end $$;
drop trigger if exists nada_se_apaga on public.cartao_aprovacao;
create trigger nada_se_apaga before delete on public.cartao_aprovacao for each row execute function public.cartao_nao_se_apaga();
