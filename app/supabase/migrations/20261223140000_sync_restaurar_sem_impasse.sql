-- BE-SYNC: a restauração da demonstração não entra em impasse com quem está gravando.
--
-- Ela apagava o escritório em cascata e, no caminho, esperava por uma linha (a sessão do Timesheet, um
-- item de confirmação) segurando o que o outro ainda ia pedir (a tabela de eventos, o próprio escritório).
-- Agora pega todas as tabelas de uma vez, antes de tocar em qualquer uma, e nunca espera segurando:
-- se falta uma, solta as que pegou e tenta de novo. A ordem de quem escreve deixa de importar. Ler continua podendo.

create or replace function heild_interno.travar_para_restaurar() returns void
language plpgsql set search_path = public, pg_temp as $travar$
declare
  tabelas text := (
    select string_agg(format('%I.%I', n.nspname, c.relname), ', ' order by c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
      and (c.relname = 'escritorio' or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'escritorio_id' and not a.attisdropped))
  );
begin
  -- Até 2 s (a consulta inteira tem 5 s). Depois disso desiste sem ter tocado em nada: seguir sem as travas traria o
  -- impasse de volta, e quem pagaria seria a pessoa que está gravando.
  for i in 1..40 loop
    begin
      execute format('lock table %s in exclusive mode nowait', tabelas);
      return;
    exception when lock_not_available then
      -- Sair do bloco já soltou as travas desta tentativa.
      null;
    end;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'O escritório está em uso: a restauração não conseguiu as travas, e nada foi mudado' using errcode = '55P03';
end $travar$;
revoke all on function heild_interno.travar_para_restaurar() from public;

create or replace function public.restaurar_demonstracao() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare alvo text := public.escritorio_atual();
begin
  if not exists (select 1 from heild_interno.ambiente where demonstracao) then
    raise exception 'Este banco não é de demonstração: nada foi apagado' using errcode = '42501';
  end if;
  if alvo is null then raise exception 'Sem escritório na sessão' using errcode = '42501'; end if;
  perform heild_interno.travar_para_restaurar();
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
