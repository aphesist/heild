-- O mesmo intervalo não vira duas perguntas "sem registro" abertas da mesma pessoa. A derivação já
-- desconta o que está em outro item; aqui o banco garante, seja qual for a ordem das escritas.

-- O item que ficou "não era trabalho" depois de confirmado (o descarte aceitava item já respondido):
-- a sessão confirmada segue contando, então o item volta a dizer isso. Nenhuma hora muda.
update public.item_confirmacao i set situacao = 'confirmado', resultado = concat_ws(' ', s.atividade_id, s.rotulo)
from public.sessao_trabalho s
where i.situacao = 'descartado' and s.escritorio_id = i.escritorio_id and s.id = i.sessao_id
  and s.confianca = 'confirmada' and s.substituida_por is distinct from 'descartada';

-- A pergunta que ficou aberta com a sessão dela já confirmada não tinha como ser respondida: fecha como
-- o app passa a fechar na hora da confirmação.
update public.item_confirmacao i set situacao = 'confirmado', resultado = 'confirmado pela sessão', sessao_id = n.id
from public.sessao_trabalho s
join public.sessao_trabalho n on n.escritorio_id = s.escritorio_id and n.id = s.substituida_por and n.origem = 'confirmacao'
where i.situacao in ('pendente','marcado') and s.escritorio_id = i.escritorio_id and s.id = i.sessao_ref_id
  and s.cortada_por_sessao_id is null;

-- Antes da restrição, as repetidas que já existam. Daqui para baixo só item aberto muda (vence, o que
-- não muda hora de ninguém): o respondido fica como está, com a sessão que a pessoa gravou.

-- 1. A pergunta aberta que outra, já respondida, cobre por inteiro.
update public.item_confirmacao a set situacao = 'expirado'
where a.tipo in ('buraco','sem_pista') and a.situacao in ('pendente','marcado') and a.fim > a.inicio and exists (
  select 1 from public.item_confirmacao r
  where r.escritorio_id = a.escritorio_id and r.usuario_id = a.usuario_id and r.id <> a.id
    and r.tipo in ('buraco','sem_pista') and r.situacao in ('confirmado','descartado') and r.fim > r.inicio
    and tstzrange(r.inicio, r.fim) @> tstzrange(a.inicio, a.fim));

-- 2. Entre as abertas que se cruzam, fica uma: a que a pessoa marcou; depois, a que não veio da
-- derivação; entre iguais, a mais antiga.
do $$
declare
  r record;
begin
  for r in
    select escritorio_id, id, usuario_id, inicio, fim, criado_em, chave_derivacao, situacao from public.item_confirmacao
    where tipo in ('buraco','sem_pista') and situacao in ('pendente','marcado') and usuario_id is not null and fim > inicio
    order by escritorio_id, usuario_id, (situacao <> 'marcado'), (chave_derivacao is not null), criado_em, id
  loop
    update public.item_confirmacao set situacao = 'expirado'
    where escritorio_id = r.escritorio_id and id = r.id and exists (
      select 1 from public.item_confirmacao o
      where o.escritorio_id = r.escritorio_id and o.usuario_id = r.usuario_id and o.id <> r.id
        and o.tipo in ('buraco','sem_pista') and o.situacao in ('pendente','marcado') and o.fim > o.inicio
        and tstzrange(o.inicio, o.fim) && tstzrange(r.inicio, r.fim)
        and (o.situacao <> 'marcado', o.chave_derivacao is not null, o.criado_em, o.id)
          < (r.situacao <> 'marcado', r.chave_derivacao is not null, r.criado_em, r.id));
  end loop;
end $$;

-- Adiada até o fim da transação: a derivação grava o pedaço novo e encurta o antigo em qualquer ordem.
alter table public.item_confirmacao add constraint e7a_sem_registro_uma_vez
  exclude using gist (escritorio_id with =, usuario_id with =, tstzrange(inicio, fim) with &&)
  where (tipo in ('buraco','sem_pista') and situacao in ('pendente','marcado') and usuario_id is not null and fim > inicio)
  deferrable initially deferred;
