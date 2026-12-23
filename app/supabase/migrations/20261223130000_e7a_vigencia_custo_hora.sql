-- BE-E7A · custo-hora com vigência em mês fechado (decisão da coordenação, 23/12).
--
-- Uma definição nova pode valer desde um mês já fechado: a fotografia do mês
-- (fechamento_timesheet) guarda o custo-hora que usou, e nenhum relatório de mês fechado
-- recalcula pelo vigente. Muda só o que ainda está aberto. O que já foi definido continua
-- sem alteração nem exclusão pela API quando a vigência é de mês fechado.

drop trigger competencia_fechada on public.custo_hora;
create trigger competencia_fechada before update or delete on public.custo_hora for each row execute function public.recusar_competencia_fechada();
