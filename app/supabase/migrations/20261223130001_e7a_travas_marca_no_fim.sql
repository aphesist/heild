-- BE-E7A · a marca do dia no fim da transação (impasse, leitura da coordenação em 23/12).
--
-- Quem grava um evento trava a cadeia do escritório e só então o gatilho marca o dia: cadeia,
-- depois marca. Quem escrevia no próprio tempo marcava o dia junto da linha e só depois gravava
-- o evento: marca, depois cadeia. Duas ações da mesma pessoa se esperavam (40P01). Adiados, os
-- gatilhos marcam no commit, depois de todas as outras travas, e a ordem é uma só.

drop trigger timesheet_pendente on public.sessao_trabalho;
create constraint trigger timesheet_pendente after insert or update on public.sessao_trabalho
  deferrable initially deferred for each row execute function public.marcar_dia_da_sessao();

drop trigger timesheet_pendente on public.evento;
create constraint trigger timesheet_pendente after insert on public.evento
  deferrable initially deferred for each row execute function public.marcar_timesheet_pendente();

drop trigger timesheet_pendente on public.execucao;
create constraint trigger timesheet_pendente after insert or update of concluida_em on public.execucao
  deferrable initially deferred for each row execute function public.marcar_timesheet_pendente();
