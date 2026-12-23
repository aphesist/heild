-- BE-SYNC: a restauração da demonstração deixa de ser uma marca que qualquer sessão liga.
-- `heild.restaurando` é um parâmetro de sessão: todo papel escreve. Sozinha, ela abria os gatilhos de
-- "nada se apaga" e "só de inserção". A função só diz sim quando quem executa é o dono das tabelas, que é
-- como roda a exclusão em cascata de `restaurar_demonstracao()`. Os papéis da API e da tela não são o dono.
--
-- Gatilho novo usa a função, nunca a marca:  ... for each row when (not heild.em_restauracao()) ...
-- Os que já existiam trocam em 20261223090000_sync_restauracao.sql.
create schema if not exists heild;
grant usage on schema heild to public;

create or replace function heild.em_restauracao() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('heild.restaurando', true), '') = 'sim'
     and current_user = (select r.rolname from pg_class t join pg_roles r on r.oid = t.relowner where t.oid = 'public.escritorio'::regclass)
$$;
grant execute on function heild.em_restauracao() to public;
