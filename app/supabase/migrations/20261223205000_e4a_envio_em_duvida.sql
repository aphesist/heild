-- BE-E4A: o envio em dúvida pergunta ao órgão, e o recibo fica com o pedido que enviou.

-- Cada envio que foi para fora deixa aqui, antes de sair, o que o identifica no órgão (na NF-e, o digest do
-- evento assinado), o cartão que o autorizou e a entrada. A consulta devolve a mesma marca: é assim que se
-- sabe qual deles chegou, quando um antigo aparece depois de um novo. Só o worker escreve: a guarda da API
-- (`conexao_execucao_da_api`) já recusa qualquer coluna fora da lista dela.
alter table public.conexao_execucao
  add column saidas jsonb not null default '[]',
  add column perguntado_em timestamptz,
  add column ultima_resposta jsonb;
comment on column public.conexao_execucao.saidas is 'O que saiu, na ordem: [{ marca, cartao_id, entrada, em }]. Marca nula: saiu antes de haver esta coluna.';
comment on column public.conexao_execucao.perguntado_em is 'A última vez que o órgão foi perguntado sobre este envio, depois que ele saiu.';
comment on column public.conexao_execucao.ultima_resposta is 'O que o órgão respondeu à última pergunta, se nada saiu depois: { em, codigo, texto, codigo_externo }. Código nulo: ele não mostra o envio.';

-- O cofre só deixa perguntar sem cartão sobre um envio que está registrado e pode ter saído, e confere ele
-- mesmo de que cliente e de que documento.
grant select (escritorio_id, conexao_id, capacidade, tipo, cliente_id, cartao_id, pode_ter_saido, entrada) on public.conexao_execucao to cofre_executor;

-- A pergunta que a Heild pôs na fila sozinha não tira de ninguém o direito de responder: a API também devolve
-- à fila, com a decisão da pessoa, a dúvida que só esperava essa pergunta. O resto da guarda fica como era.
create or replace function public.conexao_execucao_da_api() returns trigger language plpgsql as $$
declare
  livres text[] := array['situacao','tentativas','proxima_em','em_execucao_ate','terminado_em','motivo','resolucao','atualizado_em'];
  -- A recusa do órgão que a pessoa viu fica como o worker gravou: é com ela que a decisão é comparada.
  do_fecho text[] := livres || array['erro_codigo','erro_texto','codigo_externo','do_cache','custo_centavos','duracao_ms'];
begin
  if current_user <> 'api_executor' then return new; end if;
  if tg_op = 'INSERT' then
    if new.tipo <> 'consulta' or new.situacao not in ('em_andamento', 'ok') then raise exception 'A API não põe nada na fila: isso é do worker.' using errcode = '42501'; end if;
    return new;
  end if;
  if old.tipo = 'consulta' and old.situacao = 'em_andamento' and new.situacao in ('ok', 'falhou') and (to_jsonb(new) - do_fecho) = (to_jsonb(old) - do_fecho) then return new; end if;
  if (old.situacao in ('morta', 'em_duvida') or (old.situacao = 'na_fila' and old.pode_ter_saido and coalesce((old.resolucao ->> 'so_perguntar')::boolean, false))) and new.situacao = 'na_fila' and (to_jsonb(new) - livres) = (to_jsonb(old) - livres) then return new; end if;
  if old.situacao = 'morta' and not old.pode_ter_saido and new.situacao = 'falhou' and (to_jsonb(new) - array['situacao','atualizado_em']) = (to_jsonb(old) - array['situacao','atualizado_em']) then return new; end if;
  raise exception 'A API só devolve à fila o que já parou (%).', old.id using errcode = '42501';
end $$;
