-- BE-E7A · Timesheet no servidor (subplano 05; Fundações 5.4; EXTENSAO.md).
-- Migração nova: não edita nenhuma anterior. Convive com a s06b do wireframe
-- (20261115180000_s06b_lancamento_manual.sql) em qualquer ordem: as colunas usam
-- `if not exists`, a origem é recriada com a mesma lista e a regra do lançamento manual
-- tem nome próprio aqui.

-- 1. Sessão de trabalho: lançamento manual (s06b) e marca da derivação --------------------

alter table public.sessao_trabalho drop constraint if exists sessao_trabalho_origem_check;
alter table public.sessao_trabalho add constraint sessao_trabalho_origem_check
  check (origem in ('plataforma','core','extensao','artefato','confirmacao','manual'));
alter table public.sessao_trabalho add column if not exists descricao text;
alter table public.sessao_trabalho add column if not exists faturavel boolean;
alter table public.sessao_trabalho add column if not exists lancamento_de text;
alter table public.sessao_trabalho add column if not exists versoes jsonb;
alter table public.sessao_trabalho add constraint e7a_manual_confirmada
  check (origem <> 'manual' or confianca in ('confirmada','contestada'));

-- `eventos`: derivada dos eventos e pulsos; `execucao:<id>`: trabalho de integrante.
-- Nulo: registrada por outra via (semente, confirmação, lançamento).
alter table public.sessao_trabalho add column if not exists derivacao text;
create unique index if not exists sessao_trabalho_execucao on public.sessao_trabalho (escritorio_id, derivacao) where derivacao like 'execucao:%';
create index if not exists sessao_trabalho_por_periodo on public.sessao_trabalho (escritorio_id, inicio);
create index if not exists sessao_trabalho_recentes on public.sessao_trabalho (escritorio_id, criado_em desc, id desc);

-- As horas que contam de uma pessoa nunca se sobrepõem, e quem garante é o banco (05, adendo de
-- 23/12; Fundações 5.4, regra 4). Contam: a confirmada, a manual, a contestada sem decisão ou já
-- recusada e a medida que a derivação grava. Ficam de fora a estimada, a substituída ou
-- descartada (registro que não conta) e a automática de outra origem (a semente, sem derivação).
-- Adiada até o fim da transação: quem corta ou substitui grava as linhas em qualquer ordem.
create extension if not exists btree_gist;
alter table public.sessao_trabalho add constraint e7a_horas_sem_sobreposicao
  exclude using gist (escritorio_id with =, usuario_dono_id with =, tstzrange(inicio, fim) with &&)
  where (ator_tipo = 'pessoa' and substituida_por is null
    and (confianca in ('confirmada','contestada') or (confianca = 'automatica' and (derivacao = 'eventos' or contestacao is not null))))
  deferrable initially deferred;

alter table public.item_confirmacao add column if not exists chave_derivacao text;
create unique index if not exists item_confirmacao_chave on public.item_confirmacao (escritorio_id, usuario_id, chave_derivacao) where chave_derivacao is not null;
create index if not exists item_confirmacao_recentes on public.item_confirmacao (escritorio_id, criado_em desc, id desc);
-- A janela da sincronização: os abertos e os dos últimos dias.
create index if not exists item_confirmacao_por_dia on public.item_confirmacao (escritorio_id, dia);
create index if not exists item_confirmacao_abertos on public.item_confirmacao (escritorio_id) where situacao in ('pendente','marcado');

-- A derivação lê os eventos de uma pessoa numa janela de dias.
create index if not exists evento_por_ator_tempo on public.evento (escritorio_id, ator_id, criado_em);
-- ... e procura o encerramento da tarefa que vinha aberta.
create index if not exists evento_por_resultado on public.evento (escritorio_id, resultado_ref, criado_em) where resultado_ref is not null;

-- O evento que nasce de um dispositivo tem origem própria (EXTENSAO.md, 4).
alter table public.evento drop constraint if exists evento_origem_check;
alter table public.evento add constraint evento_origem_check
  check (origem in ('tela','chat','job','evento','core','api_externa','migracao','extensao'));

-- 2. Sinais de presença (plataforma e extensão) -------------------------------------------
-- Fora da cadeia de eventos: a cadeia é imutável e o pulso cru some em 90 dias (05, retenção).
-- Só o identificador do que se trabalha: nunca URL, título ou conteúdo (05, 3.5).

create table public.atividade_pulso (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  usuario_id text not null,
  dispositivo_id text not null,
  minuto timestamptz not null,
  em timestamptz not null,
  fonte text not null check (fonte in ('plataforma','extensao')),
  tela text,
  portal text,
  cliente_id text,
  tarefa_id text,
  conversa_id text,
  metodo text check (metodo in ('url','titulo','identificacao','nenhum')),
  recebido_em timestamptz not null default now(),
  -- O portal mostrou um identificador que não é de cliente do recorte: só a marca, nunca o número.
  cliente_nao_resolvido boolean not null default false,
  -- Um pulso por minuto por dispositivo: reenviar o buffer não duplica.
  primary key (escritorio_id, usuario_id, dispositivo_id, minuto)
);
create index atividade_pulso_por_pessoa on public.atividade_pulso (escritorio_id, usuario_id, em);
create index atividade_pulso_por_hora on public.atividade_pulso (escritorio_id, em);

-- 3. O que falta derivar (fila da derivação) ----------------------------------------------

create table public.derivacao_pendente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  -- O id da pessoa, ou `integrante:<id>`.
  usuario_id text not null,
  dia date not null,
  marcado_em timestamptz not null default now(),
  primary key (escritorio_id, usuario_id, dia)
);

-- 4. Dispositivos da extensão (credencial própria, revogável) -----------------------------

create table public.extensao_codigo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  codigo_hash text not null unique,
  usuario_id text not null,
  navegador text not null check (navegador in ('chrome','edge')),
  termo_versao text not null,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null,
  usado_em timestamptz,
  primary key (escritorio_id, codigo_hash)
);

create table public.extensao_dispositivo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  usuario_id text not null,
  nome text,
  navegador text not null check (navegador in ('chrome','edge')),
  versao_extensao text,
  criado_em timestamptz not null default now(),
  ultimo_uso timestamptz,
  -- O token de renovação gira a cada uso. `refresh_hash` é o último emitido; o anterior continua
  -- valendo enquanto esse sucessor nunca for usado (resposta que se perde não derruba o vínculo).
  refresh_hash text not null unique,
  refresh_anterior_hash text unique,
  refresh_expira timestamptz not null,
  -- Quando girou pela última vez: o mesmo anterior logo em seguida é renovação em paralelo.
  girado_em timestamptz,
  revogado_em timestamptz,
  revogado_por text,
  primary key (escritorio_id, id)
);
create index extensao_dispositivo_por_pessoa on public.extensao_dispositivo (escritorio_id, usuario_id);

-- Conta que deixa de estar ativa leva os dispositivos junto: reativar não ressuscita o vínculo.
create or replace function public.revogar_dispositivos_da_conta() returns trigger
language plpgsql as $$
begin
  if old.situacao = 'ativo' and new.situacao is distinct from 'ativo' then
    update public.extensao_dispositivo set revogado_em = now(), revogado_por = 'conta_inativa'
    where escritorio_id = new.escritorio_id and usuario_id = new.id and revogado_em is null;
  end if;
  return null;
end $$;
create trigger revogar_dispositivos after update of situacao on public.usuario for each row execute function public.revogar_dispositivos_da_conta();

-- Os tokens que já morreram: um deles apresentado de novo revoga o dispositivo.
create table public.extensao_token_morto (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  hash text not null unique,
  dispositivo_id text not null,
  morto_em timestamptz not null default now(),
  primary key (escritorio_id, hash)
);

-- A ciência individual da captura de downloads (EXTENSAO 3.7): uma linha por aceite, com a
-- versão do termo; retirar marca a linha, nunca apaga.
create table public.extensao_ciencia (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  usuario_id text not null,
  termo_versao text not null,
  aceito_em timestamptz not null default now(),
  retirado_em timestamptz,
  primary key (escritorio_id, id)
);
create index extensao_ciencia_por_pessoa on public.extensao_ciencia (escritorio_id, usuario_id);

-- Quantas buscas de clientes a extensão fez por pessoa, no dia e na janela de um minuto: o limite é do banco, não
-- de um processo (um token roubado não enumera a carteira).
create table public.extensao_busca (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  usuario_id text not null,
  dia date not null,
  no_dia integer not null,
  minuto timestamptz not null,
  no_minuto integer not null,
  primary key (escritorio_id, usuario_id, dia)
);

do $$
declare t text;
begin
  foreach t in array array['atividade_pulso','derivacao_pendente','extensao_codigo','extensao_dispositivo','extensao_token_morto','extensao_ciencia','extensao_busca'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('create policy %I on public.%I for delete using (escritorio_id = public.escritorio_atual())', t || '_excluir', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to api_executor', t);
  end loop;
end $$;

-- As únicas leituras sem escritório: achar o dono de um código ou de um refresh pelo hash
-- (quem chama não tem sessão) e saber que escritórios têm derivação pendente.
create or replace function heild_interno.extensao_codigo_por_hash(h text)
returns table (escritorio_id text) language sql security definer set search_path = '' as $$
  select c.escritorio_id from public.extensao_codigo c where c.codigo_hash = h
$$;
create or replace function heild_interno.extensao_refresh_por_hash(h text)
returns table (escritorio_id text) language sql security definer set search_path = '' as $$
  select d.escritorio_id from public.extensao_dispositivo d where d.refresh_hash = h or d.refresh_anterior_hash = h
  union
  select m.escritorio_id from public.extensao_token_morto m where m.hash = h
$$;
create or replace function heild_interno.timesheet_pendentes(limite integer)
returns table (escritorio_id text) language sql security definer set search_path = '' as $$
  select p.escritorio_id from public.derivacao_pendente p group by p.escritorio_id order by min(p.marcado_em) limit limite
$$;
create or replace function heild_interno.timesheet_escritorios()
returns table (escritorio_id text) language sql security definer set search_path = '' as $$
  select e.id from public.escritorio e
$$;
do $$
declare f text;
begin
  foreach f in array array['extensao_codigo_por_hash(text)','extensao_refresh_por_hash(text)','timesheet_pendentes(integer)','timesheet_escritorios()'] loop
    execute format('revoke all on function heild_interno.%s from public', f);
    execute format('grant execute on function heild_interno.%s to api_executor', f);
  end loop;
end $$;

-- 5. Todo evento de trabalho de uma pessoa (e toda execução de integrante concluída) deixa o dia pendente.

create or replace function public.marcar_timesheet_pendente() returns trigger
language plpgsql as $$
declare
  quem text;
  quando timestamptz;
begin
  if tg_table_name = 'evento' then
    if new.ator_tipo <> 'pessoa' or new.ator_id is null or new.resultado <> 'ok' or new.origem not in ('tela','chat','api_externa','extensao')
       or new.ferramenta like 'timesheet.%' or new.ferramenta like 'extensao.%' then
      return null;
    end if;
    quem := new.ator_id;
    quando := new.criado_em;
  else
    if new.integrante_id is null or new.concluida_em is null then return null; end if;
    quem := 'integrante:' || new.integrante_id;
    quando := new.concluida_em;
  end if;
  insert into public.derivacao_pendente (escritorio_id, usuario_id, dia)
  values (new.escritorio_id, quem, (quando at time zone coalesce((select e.fuso_horario from public.escritorio e where e.id = new.escritorio_id), 'America/Sao_Paulo'))::date)
  on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now();
  return null;
end $$;

create trigger timesheet_pendente after insert on public.evento for each row execute function public.marcar_timesheet_pendente();
create trigger timesheet_pendente after insert or update of concluida_em on public.execucao for each row execute function public.marcar_timesheet_pendente();

-- A escrita de uma pessoa no próprio tempo (lançar, confirmar, descartar, contestar) também deixa o
-- dia pendente: a derivação desconta o que passou a valer. O que a própria derivação grava não conta.
create or replace function public.marcar_dia_da_sessao() returns trigger
language plpgsql as $$
declare
  fuso text;
  um_dia date;
  momentos timestamptz[];
begin
  if current_user <> 'api_executor' or new.ator_tipo <> 'pessoa' or new.usuario_dono_id is null then return null; end if;
  if tg_op = 'INSERT' then
    if new.origem not in ('manual','confirmacao') then return null; end if;
  elsif new.substituida_por is not distinct from old.substituida_por and new.confianca is not distinct from old.confianca
    and (new.origem <> 'manual' or (new.inicio = old.inicio and new.fim = old.fim)) then
    return null;
  end if;
  select coalesce((select e.fuso_horario from public.escritorio e where e.id = new.escritorio_id), 'America/Sao_Paulo') into fuso;
  -- Quem mudou de dia deixa dois para rever: o de onde saiu e o de onde chegou.
  momentos := array[new.inicio];
  if tg_op = 'UPDATE' then momentos := momentos || old.inicio; end if;
  for um_dia in select distinct (m at time zone fuso)::date from unnest(momentos) as m order by 1 loop
    -- Dia cujos sinais já foram apagados (90 dias) não se deriva de novo: a medida gravada fica.
    continue when um_dia <= (now() at time zone fuso)::date - 90;
    insert into public.derivacao_pendente (escritorio_id, usuario_id, dia)
    values (new.escritorio_id, new.usuario_dono_id, um_dia)
    on conflict (escritorio_id, usuario_id, dia) do update set marcado_em = now();
  end loop;
  return null;
end $$;
create trigger timesheet_pendente after insert or update on public.sessao_trabalho for each row execute function public.marcar_dia_da_sessao();

-- 6. Período fechado não muda --------------------------------------------------------------
-- Vale para qualquer caminho de escrita da API (ferramenta, operação genérica, derivação).
-- A semente e a restauração da demonstração rodam como dono do banco e passam.

create or replace function public.recusar_competencia_fechada() returns trigger
language plpgsql as $$
declare
  fuso text;
  meses text[];
  linha record;
begin
  if current_user <> 'api_executor' or current_setting('heild.restaurando', true) = 'sim' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then linha := old; else linha := new; end if;
  select coalesce(e.fuso_horario, 'America/Sao_Paulo') into fuso from public.escritorio e where e.id = linha.escritorio_id;
  if tg_table_name = 'sessao_trabalho' then
    meses := array[to_char(linha.inicio at time zone fuso, 'YYYY-MM')];
    if tg_op = 'UPDATE' then meses := meses || to_char(old.inicio at time zone fuso, 'YYYY-MM'); end if;
  elsif tg_table_name = 'item_confirmacao' then
    meses := array[left(linha.dia::text, 7)];
    if tg_op = 'UPDATE' then
      -- Só vencer um item antigo não muda hora nenhuma; qualquer outra mudança junto, muda.
      if new.situacao = 'expirado' and old.situacao in ('pendente','marcado')
         and to_jsonb(new) - '{situacao,atualizado_em,versao_linha}'::text[] = to_jsonb(old) - '{situacao,atualizado_em,versao_linha}'::text[] then
        return new;
      end if;
      meses := meses || left(old.dia::text, 7);
    end if;
  else
    meses := array[linha.competencia];
    if tg_op = 'UPDATE' then meses := meses || old.competencia; end if;
  end if;
  -- Quem escreve e quem fecha o mês se esperam (o fechamento pega a mesma trava, exclusiva).
  for i in 1 .. array_length(meses, 1) loop
    perform pg_advisory_xact_lock_shared(hashtextextended('timesheet:competencia:' || linha.escritorio_id || ':' || meses[i], 0));
  end loop;
  if exists (select 1 from public.fechamento_timesheet f where f.escritorio_id = linha.escritorio_id and f.competencia = any (meses)) then
    raise exception using errcode = 'HE001', message = format('A competência %s está fechada: o que foi fechado não muda.', meses[1]);
  end if;
  return linha;
end $$;

create trigger competencia_fechada before insert or update or delete on public.sessao_trabalho for each row execute function public.recusar_competencia_fechada();
create trigger competencia_fechada before insert or update or delete on public.item_confirmacao for each row execute function public.recusar_competencia_fechada();
create trigger competencia_fechada before insert or update or delete on public.custo_hora for each row execute function public.recusar_competencia_fechada();
