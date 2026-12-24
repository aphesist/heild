-- O mesmo intervalo não vira duas perguntas "sem registro" abertas da mesma pessoa. A derivação já
-- desconta o que está em outro item; aqui o banco garante, seja qual for a ordem das escritas.

-- Antes da restrição: das repetidas que já existam, fica uma aberta (a que não veio da derivação;
-- entre iguais, a mais antiga) e as outras vencem. Item vencido não muda hora de ninguém.
do $$
declare
  r record;
begin
  for r in
    select escritorio_id, id, usuario_id, inicio, fim, criado_em, chave_derivacao from public.item_confirmacao
    where tipo in ('buraco','sem_pista') and situacao in ('pendente','marcado') and usuario_id is not null and fim > inicio
    order by escritorio_id, usuario_id, (chave_derivacao is not null), criado_em, id
  loop
    update public.item_confirmacao set situacao = 'expirado'
    where escritorio_id = r.escritorio_id and id = r.id and exists (
      select 1 from public.item_confirmacao o
      where o.escritorio_id = r.escritorio_id and o.usuario_id = r.usuario_id and o.id <> r.id
        and o.tipo in ('buraco','sem_pista') and o.situacao in ('pendente','marcado') and o.fim > o.inicio
        and tstzrange(o.inicio, o.fim) && tstzrange(r.inicio, r.fim)
        and (o.chave_derivacao is not null, o.criado_em, o.id) < (r.chave_derivacao is not null, r.criado_em, r.id));
  end loop;
end $$;

-- Adiada até o fim da transação: a derivação grava o pedaço novo e encurta o antigo em qualquer ordem.
alter table public.item_confirmacao add constraint e7a_sem_registro_uma_vez
  exclude using gist (escritorio_id with =, usuario_id with =, tstzrange(inicio, fim) with &&)
  where (tipo in ('buraco','sem_pista') and situacao in ('pendente','marcado') and usuario_id is not null and fim > inicio)
  deferrable initially deferred;
