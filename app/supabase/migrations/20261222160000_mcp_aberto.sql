-- BE-MCP · O MCP aberto a assistentes de IA (E8; docs/planos/apis/API_INTERNA.md, seção 10).
-- Desenho e operação em docs/backend/entregas/BE-MCP.md. Por cima das migrações anteriores, sem
-- editá-las. Só para o Postgres local e o HEILD-BACKEND: NÃO aplicar no projeto do wireframe.
--
--   1. mcp_escritorio: a chave do escritório (desligada por padrão), com o aceite do Administrador
--      e os fornecedores aceitos. mcp_conector: os conectores que ele liberou, um a um.
--   2. mcp_cliente: os aplicativos de fora (documento de metadados ou registro dinâmico). É a
--      única tabela sem escritório: o aplicativo é o mesmo para todos e não guarda dado de ninguém.
--   3. mcp_conexao: a autorização que uma pessoa deu a um aplicativo, com o recorte.
--   4. mcp_codigo e mcp_token: só o hash, nunca o valor.
--   5. mcp_chamada: toda chamada (quem, qual aplicativo, qual ferramenta, quanto dado saiu). Só inserção.

-- 1. Chave do escritório -------------------------------------------------------------------

create table public.mcp_escritorio (
  escritorio_id text primary key references public.escritorio (id) on delete cascade,
  ligado boolean not null default false,
  fornecedores text[] not null default '{}',
  aceite_por text,
  aceite_em timestamptz,
  atualizado_em timestamptz not null default now(),
  constraint mcp_ligado_com_aceite check (not ligado or (aceite_por is not null and aceite_em is not null and cardinality(fornecedores) > 0))
);

-- O fornecedor aceito não basta: o endereço de retorno é compartilhado entre os clientes dele. Só
-- autoriza o conector que o Administrador cadastrou, pelo retorno exato ou pelo client_id.
create table public.mcp_conector (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  nome text not null check (length(nome) between 1 and 60),
  fornecedor text not null,
  tipo text not null check (tipo in ('retorno', 'aplicativo')),
  valor text not null check (length(valor) between 8 and 500),
  criado_por text not null,
  criado_em timestamptz not null default now(),
  removido_por text,
  removido_em timestamptz,
  primary key (escritorio_id, id)
);
create unique index mcp_conector_ativo on public.mcp_conector (escritorio_id, valor) where removido_em is null;
-- A limpeza dos registros pergunta, em todos os escritórios, se o aplicativo está liberado.
create index mcp_conector_por_aplicativo on public.mcp_conector (valor) where removido_em is null and tipo = 'aplicativo';

-- 2. Aplicativos ---------------------------------------------------------------------------

create table public.mcp_cliente (
  client_id text primary key check (length(client_id) between 8 and 500),
  tipo text not null check (tipo in ('documento', 'registro')),
  fornecedor text not null,
  nome text not null check (length(nome) between 1 and 80),
  redirecionamentos text[] not null check (cardinality(redirecionamentos) between 1 and 10),
  metodo_auth text not null check (metodo_auth in ('none', 'client_secret_post', 'client_secret_basic')),
  segredo_hash text,
  criado_em timestamptz not null default now(),
  -- Última autorização ou token emitido (precisão de um dia). Nulo: nunca foi usado.
  ultimo_uso_em timestamptz,
  valido_ate timestamptz,
  constraint mcp_segredo_so_confidencial check ((metodo_auth = 'none') = (segredo_hash is null))
);
create index mcp_cliente_registro on public.mcp_cliente ((coalesce(ultimo_uso_em, criado_em))) where tipo = 'registro';

-- 3. Conexões ------------------------------------------------------------------------------

create table public.mcp_conexao (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  usuario_id text not null,
  client_id text not null references public.mcp_cliente (client_id),
  conector_id text not null,
  -- O nome que o Administrador deu ao conector, nunca o que o aplicativo declara.
  aplicativo text not null,
  fornecedor text not null,
  destino text not null,
  escopos text[] not null check (cardinality(escopos) > 0),
  recurso text not null,
  aal text not null check (aal in ('aal1', 'aal2')),
  auth_id text,
  -- Milissegundo: a precisão do cursor da lista.
  criado_em timestamptz(3) not null default now(),
  expira_em timestamptz not null,
  ultimo_uso_em timestamptz,
  revogado_em timestamptz,
  revogado_por text,
  revogado_motivo text,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, conector_id) references public.mcp_conector (escritorio_id, id)
);
create index mcp_conexao_por_pessoa on public.mcp_conexao (escritorio_id, usuario_id, criado_em desc, id desc);
create index mcp_conexao_por_data on public.mcp_conexao (escritorio_id, criado_em desc, id desc);
create index mcp_conexao_por_cliente on public.mcp_conexao (client_id);
create index mcp_conexao_por_conector on public.mcp_conexao (escritorio_id, conector_id);

-- 4. Códigos e tokens (só hash) ------------------------------------------------------------

create table public.mcp_codigo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  codigo_hash text not null,
  usuario_id text not null,
  client_id text not null references public.mcp_cliente (client_id) on delete cascade,
  conector_id text not null,
  redirecionamento text not null,
  desafio text not null,
  recurso text not null,
  escopos text[] not null,
  aal text not null check (aal in ('aal1', 'aal2')),
  auth_id text,
  -- De onde a pessoa autorizou: vai no aviso da conexão nova. Sai com o código.
  endereco text,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null,
  usado_em timestamptz,
  conexao_id text,
  primary key (codigo_hash)
);
create index mcp_codigo_por_escritorio on public.mcp_codigo (escritorio_id, expira_em);
create index mcp_codigo_por_cliente on public.mcp_codigo (client_id);

create table public.mcp_token (
  escritorio_id text not null,
  token_hash text not null,
  conexao_id text not null,
  tipo text not null check (tipo in ('acesso', 'renovacao')),
  -- Renovação: a que foi trocada por esta (nulo na primeira). Acesso: a renovação que saiu junto.
  pai_hash text,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null,
  usado_em timestamptz,
  -- Renovação trocada ao mesmo tempo que outra, que foi a usada. Fica marcada: se voltar, alguém mais a tem.
  descartado_em timestamptz,
  reaparecido_em timestamptz,
  primary key (token_hash),
  foreign key (escritorio_id, conexao_id) references public.mcp_conexao (escritorio_id, id) on delete cascade
);
create index mcp_token_por_conexao on public.mcp_token (escritorio_id, conexao_id, tipo);
create index mcp_token_vencido on public.mcp_token (escritorio_id, expira_em);

-- 5. Registro de chamadas ------------------------------------------------------------------

create table public.mcp_chamada (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id bigint generated always as identity,
  em timestamptz not null default now(),
  conexao_id text not null,
  usuario_id text not null,
  client_id text not null,
  aplicativo text not null,
  metodo text not null,
  ferramenta text,
  resultado text not null check (resultado in ('ok', 'proposta', 'negado', 'erro', 'limite')),
  codigo text,
  linhas integer not null default 0,
  bytes integer not null default 0,
  duracao_ms integer not null default 0,
  cartao_id text,
  pedido_id text,
  primary key (escritorio_id, id)
);
create index mcp_chamada_por_conexao on public.mcp_chamada (escritorio_id, conexao_id, id desc);

-- Cartões pendentes de uma conexão (teto e pedido repetido) sem varrer a tabela.
create index cartao_por_conexao_mcp on public.cartao_aprovacao (escritorio_id, (extras -> 'mcp_aberto' ->> 'conexao_id')) where status = 'pendente' and extras ? 'mcp_aberto';

-- 6. RLS forçada e privilégios: só a API lê e grava ----------------------------------------

do $$
declare t text;
begin
  foreach t in array array['mcp_escritorio', 'mcp_conector', 'mcp_cliente', 'mcp_conexao', 'mcp_codigo', 'mcp_token', 'mcp_chamada'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated, api_executor', t);
  end loop;
  foreach t in array array['mcp_escritorio', 'mcp_conector', 'mcp_conexao', 'mcp_codigo', 'mcp_token', 'mcp_chamada'] loop
    execute format('create policy %I on public.%I for select to api_executor using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert to api_executor with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
  end loop;
  foreach t in array array['mcp_escritorio', 'mcp_conector', 'mcp_conexao', 'mcp_codigo', 'mcp_token'] loop
    execute format('create policy %I on public.%I for update to api_executor using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
  end loop;
  -- Token e código vencidos se apagam (não são trilha; a trilha é o evento e a mcp_chamada).
  foreach t in array array['mcp_codigo', 'mcp_token'] loop
    execute format('create policy %I on public.%I for delete to api_executor using (escritorio_id = public.escritorio_atual())', t || '_apagar', t);
    execute format('grant delete on public.%I to api_executor', t);
  end loop;
end $$;
grant select, insert on public.mcp_chamada to api_executor;

-- O aplicativo não é de escritório nenhum: a API lê e grava, o navegador não.
create policy mcp_cliente_api on public.mcp_cliente for all to api_executor using (true) with check (true);
grant select, insert, update, delete on public.mcp_cliente to api_executor;

-- 7. Achar pelo hash (o pedido chega sem escritório) ---------------------------------------
-- Atravessam escritórios só por estas funções, que devolvem a linha daquele hash e nada mais.

create or replace function heild_interno.mcp_escritorio_do_codigo(h text) returns text
language sql stable security definer set search_path = public as $$
  select c.escritorio_id from public.mcp_codigo c where c.codigo_hash = h
$$;

create or replace function heild_interno.mcp_escritorio_do_token(h text) returns text
language sql stable security definer set search_path = public as $$
  select t.escritorio_id from public.mcp_token t where t.token_hash = h
$$;

-- Tudo que a chamada precisa saber do token de acesso, numa ida só ao banco.
create or replace function heild_interno.mcp_acesso_por_hash(h text)
returns table (escritorio_id text, conexao_id text, usuario_id text, client_id text, aplicativo text, fornecedor text, escopos text[], recurso text, aal text, auth_id text,
               token_expira_em timestamptz, conexao_expira_em timestamptz, revogado_em timestamptz, ligado boolean, fornecedor_aceito boolean, conector_ativo boolean)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id, c.usuario_id, c.client_id, c.aplicativo, c.fornecedor, c.escopos, c.recurso, c.aal, c.auth_id,
         t.expira_em, c.expira_em, c.revogado_em, coalesce(e.ligado, false), coalesce(c.fornecedor = any (e.fornecedores), false), k.removido_em is null
  from public.mcp_token t
  join public.mcp_conexao c on c.escritorio_id = t.escritorio_id and c.id = t.conexao_id
  join public.mcp_conector k on k.escritorio_id = c.escritorio_id and k.id = c.conector_id
  left join public.mcp_escritorio e on e.escritorio_id = t.escritorio_id
  where t.token_hash = h and t.tipo = 'acesso'
$$;

-- O registro está em uso: tem conexão, ou um escritório o liberou pelo client_id (e a pessoa ainda
-- não se conectou). Não conta no teto nem sai na limpeza.
create or replace function heild_interno.mcp_registro_em_uso(aplicativo_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.mcp_conexao x where x.client_id = aplicativo_id)
      or exists (select 1 from public.mcp_conector k where k.valor = aplicativo_id and k.tipo = 'aplicativo' and k.removido_em is null)
$$;

-- Abre lugar para um registro dinâmico (o endpoint é aberto): sai o que não está em uso e passou 30
-- dias parado; no teto, sai o mais antigo que nunca foi usado e já passou de uma hora. Devolve se
-- cabe mais um. A conta olha todos os escritórios, por isso mora aqui.
create or replace function heild_interno.mcp_vaga_de_registro(teto integer) returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('heild-mcp-registro', 0));
  delete from public.mcp_cliente c
  where c.tipo = 'registro' and coalesce(c.ultimo_uso_em, c.criado_em) < now() - interval '30 days' and not heild_interno.mcp_registro_em_uso(c.client_id);
  select count(*) into n from public.mcp_cliente c where c.tipo = 'registro' and not heild_interno.mcp_registro_em_uso(c.client_id);
  if n < teto then return true; end if;
  delete from public.mcp_cliente where client_id in (
    select c.client_id from public.mcp_cliente c
    where c.tipo = 'registro' and c.ultimo_uso_em is null and c.criado_em < now() - interval '1 hour' and not heild_interno.mcp_registro_em_uso(c.client_id)
    order by c.criado_em limit n - teto + 1);
  return found and (select count(*) from public.mcp_cliente c where c.tipo = 'registro' and not heild_interno.mcp_registro_em_uso(c.client_id)) < teto;
end $$;

revoke all on function heild_interno.mcp_escritorio_do_codigo(text), heild_interno.mcp_escritorio_do_token(text), heild_interno.mcp_acesso_por_hash(text), heild_interno.mcp_registro_em_uso(text), heild_interno.mcp_vaga_de_registro(integer) from public;
grant execute on function heild_interno.mcp_escritorio_do_codigo(text), heild_interno.mcp_escritorio_do_token(text), heild_interno.mcp_acesso_por_hash(text), heild_interno.mcp_vaga_de_registro(integer) to api_executor;
