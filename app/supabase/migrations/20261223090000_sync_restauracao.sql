-- BE-SYNC, segunda leva da revisão. Só do HEILD-BACKEND: no HEILD-PROD a tela restaura a demonstração
-- como `authenticated`, e esta migração tira isso dela.

-- 1. Os gatilhos trocam a marca pela função ------------------------------------------------
-- Pelo catálogo, para pegar todo módulo. As partições recebem o gatilho da tabela principal. É uma função
-- porque a migração de módulo que entrar depois pode trazer a marca de volta: `npm run migrar` e
-- `aplicar-projeto` a chamam de novo no fim. Forma que ela não conhece para tudo, em vez de passar.
create or replace function public.cartao_nao_se_apaga() returns trigger
language plpgsql as $$
begin
  if heild.em_restauracao() then return old; end if;
  raise exception 'Operação DELETE não permitida em cartao_aprovacao: o cartão de aprovação não se apaga' using errcode = '42501';
end $$;

create or replace function heild_interno.trocar_marca_da_restauracao() returns integer
language plpgsql set search_path = public, pg_temp as $troca$
declare
  g record;
  novo text;
  trocados integer := 0;
begin
  for g in
    select t.oid, t.tgname, t.tgenabled, t.tgrelid::regclass as tabela, pg_get_triggerdef(t.oid) as def
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and t.tgparentid = 0 and c.relnamespace = 'public'::regnamespace
      and pg_get_triggerdef(t.oid) like '%heild.restaurando%'
  loop
    novo := replace(g.def, '(current_setting(''heild.restaurando''::text, true) IS DISTINCT FROM ''sim''::text)', '(NOT heild.em_restauracao())');
    if novo like '%heild.restaurando%' then
      raise exception 'O gatilho % de % usa a marca de um jeito que esta troca não conhece: use heild.em_restauracao(). %', g.tgname, g.tabela, g.def;
    end if;
    execute format('drop trigger %I on %s', g.tgname, g.tabela);
    execute novo;
    if g.tgenabled = 'D' then execute format('alter table %s disable trigger %I', g.tabela, g.tgname); end if;
    trocados := trocados + 1;
  end loop;
  -- E dentro das funções de gatilho: a do Timesheet abria a competência fechada para quem ligasse a marca.
  for g in
    select distinct p.oid, p.proname, pg_get_functiondef(p.oid) as def
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal and p.pronamespace = 'public'::regnamespace and p.prosrc like '%heild.restaurando%'
  loop
    novo := replace(g.def, 'current_setting(''heild.restaurando'', true) = ''sim''', 'heild.em_restauracao()');
    if novo like '%heild.restaurando%' then
      raise exception 'A função % usa a marca de um jeito que esta troca não conhece: use heild.em_restauracao()', g.proname;
    end if;
    execute novo;
    trocados := trocados + 1;
  end loop;
  return trocados;
end $troca$;
revoke all on function heild_interno.trocar_marca_da_restauracao() from public;
select heild_interno.trocar_marca_da_restauracao();

-- 2. Restaurar só no banco de demonstração -------------------------------------------------
-- Quem diz que o banco é de demonstração é o dono dele: `npm run migrar` no ambiente local e
-- `aplicar-projeto --demonstracao` na nuvem. Sem a linha, não é.
create table if not exists heild_interno.ambiente (
  unico boolean primary key default true check (unico),
  demonstracao boolean not null default false
);
revoke all on heild_interno.ambiente from public;

create or replace function public.restaurar_demonstracao() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare alvo text := public.escritorio_atual();
begin
  if not exists (select 1 from heild_interno.ambiente where demonstracao) then
    raise exception 'Este banco não é de demonstração: nada foi apagado' using errcode = '42501';
  end if;
  if alvo is null then raise exception 'Sem escritório na sessão' using errcode = '42501'; end if;
  perform set_config('heild.restaurando', 'sim', true);
  alter table public.evento disable trigger so_insercao;
  alter table public.registro_entrega disable trigger so_insercao;
  alter table public.mensagem_interna disable trigger nunca_apagar;
  delete from public.escritorio where id = alvo;
  alter table public.evento enable trigger so_insercao;
  alter table public.registro_entrega enable trigger so_insercao;
  alter table public.mensagem_interna enable trigger nunca_apagar;
  perform set_config('heild.restaurando', 'nao', true);
end $$;
revoke all on function public.restaurar_demonstracao() from public, anon, authenticated, service_role;
grant execute on function public.restaurar_demonstracao() to api_executor;

-- 2b. A exclusão diz de que cliente era a linha -------------------------------------------
-- Sem isto, a pessoa do cliente só poderia receber a saída de todos, ou de nenhum. Nulo não vai a ela.
alter table public.remocao add column if not exists cliente_id text;

-- 3. O item da fila diz de que setor e cliente é -------------------------------------------
-- O banco preenche, então vale para quem escreve hoje e para quem vier: pela execução, pelo cartão ou,
-- sem os dois, pelo setor do integrante. O que atende o escritório inteiro fica sem setor.
alter table public.item_fila add column if not exists setor_id text;
alter table public.item_fila add column if not exists cliente_id text;

create or replace function public.item_fila_alvo() returns trigger
language plpgsql as $$
declare
  v_setor text := new.setor_id;
  v_cliente text := new.cliente_id;
begin
  if new.execucao_id is not null then
    select coalesce(v_setor, e.setor), coalesce(v_cliente, e.cliente_id) into v_setor, v_cliente
      from public.execucao e where e.escritorio_id = new.escritorio_id and e.id = new.execucao_id;
  elsif new.resumo ->> 'cartao_id' is not null then
    select coalesce(v_setor, c.argumentos -> 'alvo' ->> 'setor_id', c.argumentos ->> 'setor_id', c.extras ->> 'setor'),
           coalesce(v_cliente, c.argumentos -> 'alvo' ->> 'cliente_id', c.argumentos ->> 'cliente_id', c.extras ->> 'cliente_id')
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
drop trigger if exists alvo on public.item_fila;
create trigger alvo before insert or update of execucao_id, resumo, setor_id, cliente_id on public.item_fila
  for each row execute function public.item_fila_alvo();
update public.item_fila set setor_id = setor_id;

-- 4. O cartão decidido não se reescreve ----------------------------------------------------
-- A resposta guardada e a edição entram uma vez, na decisão, e ficam. A prévia do cartão que guarda uma
-- ação só muda por quem decide. Os argumentos seguem a regra de 20261222090000_sync_cartao.sql até a
-- edição guardada à parte (BE-MCP) entrar no motor.
create or replace function public.cartao_decidido_nao_muda() returns trigger
language plpgsql as $$
begin
  if (old.resposta is not null and new.resposta is distinct from old.resposta)
     or (old.argumentos_editados is not null and new.argumentos_editados is distinct from old.argumentos_editados)
     or ((old.argumentos_hash is not null or old.execucao_id is not null) and new.extras is distinct from old.extras
         and coalesce(current_setting('heild.cartao', true), '') <> 'decisao') then
    raise exception 'O cartão % já foi decidido: o que ficou guardado não muda', old.id using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists decidido_nao_muda on public.cartao_aprovacao;
create trigger decidido_nao_muda before update on public.cartao_aprovacao
  for each row when (old.status <> 'pendente') execute function public.cartao_decidido_nao_muda();

-- E a prévia (`extras`) do pendente fica parada: é o que a pessoa lê para aprovar, e está fora da assinatura.
-- A única mudança aceita é a do MCP aberto ao revogar a conexão: a data e o aviso na primeira linha,
-- com o texto exato, e o resto igual.
create or replace function public.cartao_previa_nao_muda() returns trigger
language plpgsql as $$
begin
  if new.extras -> 'mcp_aberto' ? 'conexao_revogada_em' and not old.extras -> 'mcp_aberto' ? 'conexao_revogada_em'
     and new.extras #- '{mcp_aberto,conexao_revogada_em}' #- '{argumentos_tela,0}' = jsonb_build_object('argumentos_tela', '[]'::jsonb) || old.extras
     and jsonb_typeof(new.extras #> '{mcp_aberto,conexao_revogada_em}') = 'string'
     and new.extras #> '{argumentos_tela,0}' = jsonb_build_object('rotulo', 'Atenção', 'valor',
           to_char((new.extras #>> '{mcp_aberto,conexao_revogada_em}')::timestamptz at time zone 'America/Sao_Paulo',
             '"Conexão revogada em "DD/MM/YYYY"; peça de novo ao assistente depois de reconectar. Só dá para recusar."')) then
    return new;
  end if;
  raise exception 'O cartão % guarda uma ação: a prévia dele não muda', old.id using errcode = '42501';
end $$;
drop trigger if exists previa_nao_muda on public.cartao_aprovacao;
create trigger previa_nao_muda before update on public.cartao_aprovacao
  for each row when (old.status = 'pendente' and new.status = 'pendente' and new.extras is distinct from old.extras
                     and (old.argumentos_hash is not null or old.execucao_id is not null or old.tipo = 'memoria'))
  execute function public.cartao_previa_nao_muda();
