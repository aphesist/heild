-- BE-E7A · custo-hora que vale em mês fechado não muda (decisão da coordenação, 23/12).
--
-- A definição de um mês aberto continua em vigor nos meses fechados depois dela, até haver outra,
-- e há relatório que lê dela mais que o valor (as horas produtivas). Alterar ou apagar passa a ser
-- recusado quando existe mês fechado igual ou posterior ao da definição. Erra para o lado seguro:
-- quem precisa corrigir cria uma definição nova (custo_hora.definir só cria).
--
-- Função própria: a `recusar_competencia_fechada` olha só o mês da própria linha.
-- Gatilho não valida dado existente: a migração não falha pelo que já está gravado.

create or replace function public.recusar_custo_hora_usado() returns trigger
language plpgsql as $$
declare
  desde text;
  ultimo text;
begin
  if current_user not in ('api_executor', 'worker_executor') or current_setting('heild.restaurando', true) = 'sim' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  desde := old.competencia;
  if tg_op = 'UPDATE' then desde := least(old.competencia, new.competencia); end if;
  -- Não se sabe qual mês está fechando agora: espera o fechamento do escritório terminar.
  perform pg_advisory_xact_lock_shared(hashtextextended('timesheet:fechar:' || old.escritorio_id, 0));
  select max(f.competencia) into ultimo from public.fechamento_timesheet f where f.escritorio_id = old.escritorio_id;
  if ultimo >= desde then
    raise exception using errcode = 'HE001', message = format('Este custo-hora já foi usado num mês fechado; defina um novo a partir de %s.',
      to_char(to_date(ultimo || '-01', 'YYYY-MM-DD') + interval '1 month', 'MM/YYYY'));
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger competencia_fechada on public.custo_hora;
create trigger competencia_fechada before update or delete on public.custo_hora for each row execute function public.recusar_custo_hora_usado();
