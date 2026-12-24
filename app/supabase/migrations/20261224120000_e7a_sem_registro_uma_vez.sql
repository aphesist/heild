-- O mesmo intervalo não vira duas perguntas "sem registro" abertas da mesma pessoa. A derivação já
-- desconta o que está em outro item; aqui o banco garante, seja qual for a ordem das escritas.

-- Os quatro acertos de item abaixo não tocam mês fechado e não mudam hora nenhuma.

-- O item que ficou "não era trabalho" depois de confirmado (o descarte aceitava item já respondido):
-- se o tempo dele segue confirmado (a sessão, ou quem a substituiu), o item volta a dizer isso.
with recursive cadeia as (
  select i.escritorio_id, i.id as item_id, s.substituida_por, s.confianca, s.cortada_por_sessao_id, s.atividade_id, s.rotulo, 0 as passo
  from public.item_confirmacao i
  join public.sessao_trabalho s on s.escritorio_id = i.escritorio_id and s.id = i.sessao_id
  where i.situacao = 'descartado'
  union all
  select c.escritorio_id, c.item_id, s.substituida_por, s.confianca, s.cortada_por_sessao_id, s.atividade_id, s.rotulo, c.passo + 1
  from cadeia c
  join public.sessao_trabalho s on s.escritorio_id = c.escritorio_id and s.id = c.substituida_por
  where c.cortada_por_sessao_id is null and c.passo < 50
)
update public.item_confirmacao i set situacao = 'confirmado', resultado = concat_ws(' ', c.atividade_id, c.rotulo)
from cadeia c
where c.escritorio_id = i.escritorio_id and c.item_id = i.id and c.substituida_por is null and c.confianca = 'confirmada'
  and not exists (select 1 from public.fechamento_timesheet f where f.escritorio_id = i.escritorio_id and f.competencia = to_char(i.dia, 'YYYY-MM'));

-- A pergunta que ficou aberta com a sessão dela já confirmada não tinha como ser respondida: fecha como
-- o app passa a fechar na hora da confirmação. Só se a confirmação ainda vale.
with recursive cadeia as (
  select i.escritorio_id, i.id as item_id, s.id as sessao, s.substituida_por, s.confianca, s.origem, s.cortada_por_sessao_id, 0 as passo
  from public.item_confirmacao i
  join public.sessao_trabalho s on s.escritorio_id = i.escritorio_id and s.id = i.sessao_ref_id
  where i.situacao in ('pendente','marcado')
  union all
  select c.escritorio_id, c.item_id, s.id, s.substituida_por, s.confianca, s.origem, s.cortada_por_sessao_id, c.passo + 1
  from cadeia c
  join public.sessao_trabalho s on s.escritorio_id = c.escritorio_id and s.id = c.substituida_por
  where c.cortada_por_sessao_id is null and c.passo < 50
)
update public.item_confirmacao i set situacao = 'confirmado', resultado = 'confirmado pela sessão', sessao_id = c.sessao
from cadeia c
where c.escritorio_id = i.escritorio_id and c.item_id = i.id and c.passo > 0 and c.substituida_por is null and c.confianca = 'confirmada' and c.origem = 'confirmacao'
  and not exists (select 1 from public.fechamento_timesheet f where f.escritorio_id = i.escritorio_id and f.competencia = to_char(i.dia, 'YYYY-MM'));

-- Contestação recusada: a sessão fica como está e só o Gestor a muda; a pergunta sobre ela fecha junto.
update public.item_confirmacao i set situacao = 'confirmado', sessao_id = s.id,
  resultado = 'mantido pela gestão' || coalesce(': ' || nullif(s.contestacao ->> 'motivo_recusa', ''), '')
from public.sessao_trabalho s
where i.situacao in ('pendente','marcado') and s.escritorio_id = i.escritorio_id and s.id = i.sessao_ref_id
  and s.substituida_por is null and s.contestacao ->> 'status' = 'recusada'
  and not exists (select 1 from public.fechamento_timesheet f where f.escritorio_id = i.escritorio_id and f.competencia = to_char(i.dia, 'YYYY-MM'));

-- A derivação antiga vencia a pergunta que ela trocava sem dizer por quê, e com a chave presa. Com o
-- prazo ainda no futuro, não foi o prazo: passa a dizer "recalculado", para não contar como vencida
-- quando o prazo chegar (e retirar antes da hora a pergunta que sobrou) e para a chave voltar a valer.
update public.item_confirmacao i set resultado = 'recalculado', chave_derivacao = null
where i.situacao = 'expirado' and i.resultado is distinct from 'recalculado' and i.expira_em > now()
  and not exists (select 1 from public.fechamento_timesheet f where f.escritorio_id = i.escritorio_id and f.competencia = to_char(i.dia, 'YYYY-MM'));

-- Antes da restrição, as repetidas que já existam. Daqui para baixo só item aberto muda (vence, o que
-- não muda hora de ninguém): o respondido fica como está, com a sessão que a pessoa gravou. Vale também
-- em mês fechado, sem o que a restrição não nasceria. A repetida vence como recalculada, não por prazo,
-- e solta a chave: o pedaço que ela cobria e a outra não cobre volta a ser perguntado.

-- 1. A pergunta aberta que outra, já respondida, cobre por inteiro.
update public.item_confirmacao a set situacao = 'expirado', resultado = 'recalculado', chave_derivacao = null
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
    update public.item_confirmacao set situacao = 'expirado', resultado = 'recalculado', chave_derivacao = null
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
