-- BE-E4B · Agente local do servidor do escritório (docs/backend/entregas/BE-E4B.md;
-- docs/planos/apis/ARMAZENAMENTO.md, seção 3, no `main`). Por cima das migrações anteriores,
-- sem editá-las. Só para o Postgres local e o projeto do backend: NÃO aplicar no HEILD-PROD.
--
--   1. `dispositivo_agente`: o servidor do escritório vinculado. Guarda só a chave PÚBLICA;
--      a privada nasce e fica na máquina. As pastas autorizadas (`raizes`) moram aqui.
--   2. `codigo_agente`: o código de instalação de uso único (1 h). Só o HMAC fica no banco.
--   3. `agente_arquivo`: o índice que o agente mandou (nome, tamanho, data, SHA-256). Nunca o
--      conteúdo. É o que o conector de armazenamento lista e do que tira as mudanças.
--   4. `agente_comando`: o que o servidor pede ao agente (buscar, gravar, varrer). A fila é no
--      banco porque quem pede (worker) e quem segura o canal (api) podem ser processos diferentes.
--   5. `agente_nonce`: o número de uso único dos pedidos assinados (vive 10 min).

create table public.dispositivo_agente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  nome text not null,
  sistema text not null check (sistema in ('windows', 'linux')),
  arquitetura text not null,
  versao_agente text not null,
  chave_publica text not null check (length(chave_publica) between 40 and 60),
  canal_atualizacao text not null default 'estavel' check (canal_atualizacao in ('estavel', 'piloto')),
  raizes jsonb not null default '[]'::jsonb,
  raizes_versao integer not null default 1,
  pareado_por text not null,
  pareado_em timestamptz not null default now(),
  ultimo_contato_em timestamptz,
  saude jsonb,
  saude_em timestamptz,
  revogado_em timestamptz,
  revogado_por text,
  versao_linha bigint not null default nextval('public.versao_linha'),
  primary key (escritorio_id, id)
);

create table public.codigo_agente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  codigo_hash text not null unique,
  expira_em timestamptz not null,
  usado_em timestamptz,
  revogado_em timestamptz,
  criado_por text not null,
  dispositivo_id text,
  versao_linha bigint not null default nextval('public.versao_linha'),
  primary key (escritorio_id, id)
);

create trigger versao_linha before update on public.dispositivo_agente for each row execute function public.marcar_versao();
create trigger versao_linha before update on public.codigo_agente for each row execute function public.marcar_versao();
-- O vínculo não se apaga: revoga (R7). Fica a trilha de quem instalou o quê.
create trigger nada_se_apaga before delete on public.dispositivo_agente for each row
  when (current_setting('heild.restaurando', true) is distinct from 'sim')
  execute function public.recusar_operacao('dispositivo do agente não se apaga: revogue');

-- A ordem das mudanças que o conector lê. A ingestão de um escritório é serializada por trava
-- de transação (`pg_advisory_xact_lock`), então os valores ficam visíveis em ordem.
create sequence public.agente_indice_versao;

-- O caminho pode passar do limite de uma entrada de índice (caminhos longos): a unicidade é
-- pelo SHA-256 da chave (colisão de md5 se fabrica, e travaria o índice do escritório). Fica
-- numa coluna gerada: calculado na consulta, o hash rodaria em cada linha a cada lote.
create or replace function public.agente_hash_chave(chave text) returns bytea
language sql immutable parallel safe set search_path = pg_catalog as $$ select sha256(convert_to(chave, 'UTF8')) $$;
grant execute on function public.agente_hash_chave(text) to api_executor;

create table public.agente_arquivo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  dispositivo_id text not null,
  raiz_id text not null,
  -- `chave`: o caminho relativo à raiz, com `/`, exatamente como o agente precisa dele de volta.
  -- `caminho`: o mesmo, para gente (bytes que não são UTF-8 viram o caractere de substituição).
  chave text not null check (length(chave) between 1 and 8000),
  chave_sha256 bytea not null generated always as (public.agente_hash_chave(chave)) stored,
  caminho text not null,
  tamanho_bytes bigint not null check (tamanho_bytes >= 0),
  modificado_em timestamptz not null,
  hash_sha256 text check (hash_sha256 is null or hash_sha256 ~ '^[0-9a-f]{64}$'),
  removido_em timestamptz,
  varredura_id text,
  versao bigint not null default nextval('public.agente_indice_versao'),
  primary key (escritorio_id, id),
  foreign key (escritorio_id, dispositivo_id) references public.dispositivo_agente (escritorio_id, id) on delete cascade
);
create unique index agente_arquivo_por_chave on public.agente_arquivo (escritorio_id, dispositivo_id, raiz_id, chave_sha256);
create index agente_arquivo_mudancas on public.agente_arquivo (escritorio_id, dispositivo_id, versao);
create index agente_arquivo_vivos on public.agente_arquivo (escritorio_id, dispositivo_id, raiz_id, id) where removido_em is null;

-- Pasta que deixa de ser compartilhada sai da busca (o índice fica no histórico). Vale para
-- qualquer caminho que mude `raizes`, na mesma transação, com a mesma trava da ingestão.
create or replace function public.agente_tirar_raizes() returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('agente-indice:' || new.escritorio_id, 0));
  update public.agente_arquivo a set removido_em = now(), atualizado_em = now(), versao = nextval('public.agente_indice_versao')
  where a.escritorio_id = new.escritorio_id and a.dispositivo_id = new.id and a.removido_em is null
    and a.raiz_id not in (select r ->> 'id' from jsonb_array_elements(new.raizes) r);
  return null;
end $$;
create trigger tirar_raizes after update of raizes on public.dispositivo_agente for each row
  when (old.raizes is distinct from new.raizes) execute function public.agente_tirar_raizes();

create table public.agente_comando (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  dispositivo_id text not null,
  tipo text not null check (tipo in ('buscar', 'gravar', 'varrer')),
  dados jsonb not null,
  estado text not null default 'pendente' check (estado in ('pendente', 'entregue', 'concluido', 'falhou', 'expirado')),
  resultado jsonb,
  expira_em timestamptz not null,
  entregue_em timestamptz,
  concluido_em timestamptz,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, dispositivo_id) references public.dispositivo_agente (escritorio_id, id) on delete cascade
);
create index agente_comando_abertos on public.agente_comando (escritorio_id, dispositivo_id, criado_em) where estado in ('pendente', 'entregue');

-- Número de uso único de cada pedido do agente: um pedido visto no caminho não vale de novo.
create table public.agente_nonce (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  dispositivo_id text not null,
  nonce text not null check (length(nonce) = 22),
  expira_em timestamptz not null,
  primary key (escritorio_id, dispositivo_id, nonce),
  foreign key (escritorio_id, dispositivo_id) references public.dispositivo_agente (escritorio_id, id) on delete cascade
);
alter table public.agente_nonce enable row level security;
alter table public.agente_nonce force row level security;
create policy agente_nonce_ler on public.agente_nonce for select using (escritorio_id = public.escritorio_atual());
create policy agente_nonce_inserir on public.agente_nonce for insert with check (escritorio_id = public.escritorio_atual());
create policy agente_nonce_excluir on public.agente_nonce for delete using (escritorio_id = public.escritorio_atual());
revoke all on public.agente_nonce from anon, authenticated;
grant select, insert, delete on public.agente_nonce to api_executor;

do $$
declare t text;
begin
  foreach t in array array['dispositivo_agente', 'codigo_agente', 'agente_arquivo', 'agente_comando'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
  end loop;
end $$;
-- O índice de arquivo removido há muito tempo pode sair (limpeza do worker, quando houver).
grant delete on public.agente_arquivo to api_executor;
create policy agente_arquivo_excluir on public.agente_arquivo for delete using (escritorio_id = public.escritorio_atual());
grant usage, select on sequence public.agente_indice_versao to api_executor;

-- O vínculo chega sem sessão (o agente ainda não existe no banco): achar o código pelo hash
-- atravessa escritórios, e só por esta função, que devolve a linha daquele hash e nada mais.
create or replace function heild_interno.codigo_agente_por_hash(h text)
returns table (escritorio_id text, id text, expira_em timestamptz, usado_em timestamptz, revogado_em timestamptz, criado_por text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id, c.expira_em, c.usado_em, c.revogado_em, c.criado_por
  from public.codigo_agente c where c.codigo_hash = h
$$;
revoke all on function heild_interno.codigo_agente_por_hash(text) from public;
grant usage on schema heild_interno to api_executor;
grant execute on function heild_interno.codigo_agente_por_hash(text) to api_executor;
