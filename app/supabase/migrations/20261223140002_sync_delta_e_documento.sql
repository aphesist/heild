-- BE-SYNC: o delta não perde a mudança que confirma fora de ordem, e o CNPJ é um só no cadastro.

-- 0. Dois clientes com o mesmo CNPJ ----------------------------------------------------------------------------
-- Se já houver repetidos, recusa antes de mudar qualquer coisa e diz em quais clientes (os ids, não o documento).
do $conferir$
declare repetidos text;
begin
  select string_agg(escritorio_id || ': ' || ids, '; ') into repetidos from (
    select escritorio_id, string_agg(id, ', ' order by id) as ids
    from public.cliente
    where upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) ~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$'
    group by escritorio_id, upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g'))
    having count(*) > 1
  ) r;
  if repetidos is not null then
    raise exception 'Há clientes com o mesmo CNPJ ou CPF no mesmo escritório: %. Junte ou corrija antes de aplicar esta migração. Nada foi mudado.', repetidos using errcode = '23505';
  end if;
end $conferir$;

-- 1. Quem gravou cada mudança ------------------------------------------------------------------------------
-- As versões saem de uma sequência, mas as transações confirmam em qualquer ordem: a de versão menor pode
-- aparecer depois que a tela já passou dela. Com a transação guardada, o delta pergunta ao banco o que a leitura
-- anterior ainda não enxergava, sem depender de quanto tempo cada uma levou.
alter table public.mudanca add column transacao xid8 not null default pg_current_xact_id();
alter table public.remocao add column transacao xid8 not null default pg_current_xact_id();
create index mudanca_transacao on public.mudanca (escritorio_id, transacao);
create index remocao_transacao on public.remocao (escritorio_id, transacao);

-- 2. O CNPJ (ou CPF) do cadastro, com qualquer pontuação -----------------------------------------------------
-- O índice comparava o texto: o mesmo CNPJ sem os pontos entrava de novo, e as notas dele iam aos dois clientes.
-- E o texto "CNPJ a confirmar" só cabia em um cliente. Agora só o que tem a forma de um documento é único,
-- inclusive entre os arquivados.
create unique index cliente_documento_unico on public.cliente (escritorio_id, upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')))
  where upper(regexp_replace(documento, '[^0-9A-Za-z]', '', 'g')) ~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$';
drop index public.cliente_documento_por_escritorio;
