-- E2 · Documentos, arquivos e app do cliente (docs/backend/entregas/BE-E2.md). Fase F2 da
-- ARQUITETURA e o "índice sem cópia" do ARMAZENAMENTO.md, seção 1. Por cima das migrações
-- anteriores, sem editá-las. Só para o Postgres local e o HEILD-BACKEND: NÃO aplicar no projeto
-- do wireframe (HEILD-PROD).
--
-- Os bytes ficam no armazenamento do escritório. Aqui ficam o índice (`documento`, que já existe,
-- mais `documento_arquivo`, a parte física que só o servidor vê), as origens, as pastas visíveis,
-- as contas do app do cliente, os links e as respostas de pendência.
--
-- `documento_arquivo`, `envio_arquivo` e as demais não têm repositório: a porta genérica
-- (/v1/operacoes) não as alcança. É de propósito: a URL de um arquivo sai só destas tabelas, nunca
-- de um campo de `documento` que alguém possa escrever.

create extension if not exists btree_gin;

-- 1. Origens: a conexão com o armazenamento do escritório e as pastas raiz -------------------

create table public.conexao_armazenamento (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  tipo text not null check (tipo in ('pasta_local','agente_local','google_drive','onedrive','dropbox','box','s3','webdav','sftp','plataforma')),
  nome text not null,
  situacao text not null default 'ativa' check (situacao in ('ativa','pausada','revogada')),
  -- A mesma coluna das outras tabelas: é por ela que o executor lista.
  ordem double precision,
  -- Referência no cofre (E4A). O segredo nunca fica aqui.
  credencial_ref text,
  principal boolean not null default false,
  ultimo_erro text,
  vista_em timestamptz,
  primary key (escritorio_id, id)
);
create unique index conexao_principal on public.conexao_armazenamento (escritorio_id) where principal;

create table public.raiz_armazenamento (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  ordem double precision,
  conexao_id text not null,
  localizacao text not null,
  nome text not null default '',
  -- Onde a Heild pode criar arquivo (relativo à raiz). O resto é só leitura.
  pasta_recebidos text not null default 'Heild/Recebidos',
  pasta_entregas text not null default 'Heild/Entregáveis',
  processar boolean not null default true,
  situacao text not null default 'ativa' check (situacao in ('ativa','pausada')),
  cursor_listagem text,
  cursor_mudancas text,
  varrida_em timestamptz,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, conexao_id) references public.conexao_armazenamento (escritorio_id, id)
);
create index raiz_por_conexao on public.raiz_armazenamento (escritorio_id, conexao_id);

-- De quem é cada pasta do primeiro nível, quando o nome não diz (raio-X: só nomes). Sem cliente:
-- a pessoa mandou ignorar.
create table public.pasta_cliente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  raiz_id text not null,
  pasta text not null,
  cliente_id text,
  decidida_por text not null,
  primary key (escritorio_id, id)
);

-- 2. A parte física do documento -----------------------------------------------------------

create table public.documento_arquivo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  -- O mesmo id do `documento`.
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text,
  estado text not null default 'aguardando_conferencia' check (estado in ('aguardando_conferencia','disponivel','recusado')),
  motivo_recusa text,
  -- Pasta lógica dentro da árvore do cliente (sem ano nem competência): é dela que vem a visibilidade.
  pasta text not null default '',
  -- Quem moveu na Heild fixa a pasta: a varredura não muda de volta.
  pasta_fixada boolean not null default false,
  visibilidade_forcada boolean,
  visibilidade_motivo text,
  visibilidade_por text,
  conferencia text check (conferencia in ('cliente_desconhecido','cliente_mudou','captura','conflito')),
  conferencia_detalhe jsonb,
  -- Falso no que a varredura achou e ligou ao cliente só pelo nome ou CNPJ da pasta: é palpite, e o
  -- cliente não vê até uma pessoa confirmar a pasta (`raiox.decidir`) ou o documento.
  dono_confirmado boolean not null default true,
  -- Onde está na origem.
  raiz_id text,
  id_externo text,
  caminho_origem text,
  versao_externa text,
  -- O hash que o conector informou: serve para notar mudança, nunca como prova. O de prova é
  -- `documento.hash_sha256`, calculado aqui sobre os bytes.
  sha256_origem text,
  modificado_em timestamptz,
  bytes_ausentes_desde timestamptz,
  gravacao text not null default 'nao_pedida' check (gravacao in ('nao_pedida','pendente','gravado','falhou')),
  gravacao_erro text,
  gravacao_falhou_em timestamptz,
  -- As cópias de vida curta e o que a Heild guarda (chaves no armazenamento de objetos).
  chave_processamento text,
  processamento_expira_em timestamptz,
  chave_entrega text,
  entrega_expira_em timestamptz,
  chave_texto text,
  chave_miniatura text,
  busca_erro text,
  busca_erro_em timestamptz,
  -- O que o worker de documentos leu.
  leitura_estado text not null default 'pendente' check (leitura_estado in ('pendente','lida','sem_leitor','falhou')),
  leitura jsonb,
  -- Quantas vezes a leitura começou: arquivo que derruba o leitor não é tentado para sempre.
  leitura_tentativas integer not null default 0,
  -- Quantas vezes ela foi adiada porque o serviço de leitura estava fora do ar (não gasta tentativa).
  leitura_adiada integer not null default 0,
  -- Desde quando ela está sendo adiada, e em quantas dessas vezes o leitor leu outros arquivos enquanto
  -- este falhava: aí a culpa é do arquivo.
  leitura_ciclo_em timestamptz,
  leitura_ciclos integer not null default 0,
  lida_em timestamptz,
  -- O e-mail de remetente não confirmado que trouxe estes mesmos bytes (remetente.ts).
  suspeita_mensagem_id text,
  texto_busca tsvector,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, id) references public.documento (escritorio_id, id) on delete cascade
);
-- Um arquivo da origem aponta para um documento só (o da versão atual).
create unique index documento_arquivo_origem on public.documento_arquivo (escritorio_id, raiz_id, id_externo) where id_externo is not null;
create index documento_arquivo_caminho on public.documento_arquivo (escritorio_id, raiz_id, caminho_origem) where raiz_id is not null;
create index documento_arquivo_gravar on public.documento_arquivo (escritorio_id, criado_em) where gravacao in ('pendente', 'falhou');
-- O escritório entra no índice: a busca de um não passa pelas linhas dos outros.
create index documento_arquivo_busca on public.documento_arquivo using gin (escritorio_id, texto_busca);
create index documento_arquivo_conferencia on public.documento_arquivo (escritorio_id, conferencia) where conferencia is not null;
create index documento_arquivo_processamento on public.documento_arquivo (processamento_expira_em) where chave_processamento is not null;
create index documento_arquivo_ler on public.documento_arquivo (atualizado_em) where estado = 'disponivel' and (leitura_estado = 'pendente' or (leitura_estado = 'falhou' and leitura @> '{"indisponivel": true}'));
create index documento_arquivo_lida on public.documento_arquivo (lida_em) where leitura_estado = 'lida';
create index documento_arquivo_entrega on public.documento_arquivo (entrega_expira_em) where chave_entrega is not null;

-- Listas de documento: (escritório, cliente, criado_em desc, id desc) e a do escritório inteiro.
create index documento_por_cliente_recente on public.documento (escritorio_id, cliente_id, criado_em desc, id desc);
create index documento_recente on public.documento (escritorio_id, criado_em desc, id desc);
create index documento_por_hash on public.documento (escritorio_id, cliente_id, hash_sha256);
-- "Este arquivo é igual ao anexo de algum e-mail?", pelo SHA-256.
create index documento_anexo_por_hash on public.documento (escritorio_id, hash_sha256) where mensagem_id is not null;
create index documento_por_tarefa on public.documento (escritorio_id, tarefa_id) where tarefa_id is not null;
-- A pessoa do cliente também pode recusar a ciência que o escritório pediu (com o motivo em `extras`).
alter table public.registro_entrega drop constraint registro_entrega_acao_check;
alter table public.registro_entrega add constraint registro_entrega_acao_check check (acao in ('visto','baixado','enviado_whatsapp','enviado_email','confirmado','ciencia_recusada'));
create index registro_entrega_por_documento on public.registro_entrega (escritorio_id, documento_id, em desc);

-- 3. Envio: o pedido de URL pré-assinada, antes do documento existir -------------------------

create table public.envio_arquivo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text,
  nome_arquivo text not null,
  tipo_conteudo text not null,
  tamanho_bytes bigint not null check (tamanho_bytes > 0),
  sha256_declarado text,
  chave text not null,
  origem text not null,
  pedido_por text not null,
  -- Só da captura de downloads: quem registra é o mesmo dispositivo que pediu a URL.
  dispositivo_id text,
  -- Pedido ou registrado sem uma pessoa na tela: integrante, MCP, job ou extensão.
  automatico boolean not null default false,
  -- Igual ao anexo deste e-mail de remetente não confirmado, pelo hash declarado.
  suspeita_mensagem_id text,
  expira_em timestamptz not null,
  documento_id text,
  primary key (escritorio_id, id)
);
create index envio_sem_documento on public.envio_arquivo (expira_em) where documento_id is null;

-- 4. Pastas visíveis (Fundações 7.8) -------------------------------------------------------

create table public.pasta_visivel (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  -- Nulo: a árvore-modelo do escritório. Preenchido: o ajuste daquele cliente, que vence o modelo.
  cliente_id text,
  pasta text not null,
  visivel boolean not null,
  area text,
  definida_por text not null,
  primary key (escritorio_id, id)
);
create unique index pasta_visivel_unica on public.pasta_visivel (escritorio_id, coalesce(cliente_id, ''), pasta);

-- 5. Contas do app do cliente (Fundações 2.3 e 2.4) ------------------------------------------

-- Uma pessoa, um login, em quantas empresas do escritório tiver conta.
create table public.login_cliente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  pessoa_id text not null,
  nome text not null,
  email text not null check (email = lower(email)),
  situacao text not null default 'convidado' check (situacao in ('convidado','ativo','revogado')),
  cliente_ativo_id text,
  termo_versao text,
  termo_aceito_em timestamptz,
  primary key (escritorio_id, id)
);
create unique index login_cliente_email on public.login_cliente (escritorio_id, email);
-- O cadastro diz quem decide no app: um acesso vivo por pessoa.
create unique index login_cliente_pessoa on public.login_cliente (escritorio_id, pessoa_id) where situacao <> 'revogado';

-- Uma linha por empresa e serviço contratado; o que a pessoa vê é a soma das áreas.
create table public.conta_cliente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  login_id text not null,
  cliente_id text not null,
  servico text not null default 'contabil' check (servico in ('contabil','bpo_financeiro')),
  papel_cliente text not null check (papel_cliente in ('socio','financeiro','rh','contador_interno')),
  areas text[] not null,
  situacao text not null default 'convidada' check (situacao in ('convidada','ativa','revogada')),
  primary key (escritorio_id, id),
  foreign key (escritorio_id, login_id) references public.login_cliente (escritorio_id, id)
);
create index conta_cliente_por_login on public.conta_cliente (escritorio_id, login_id, cliente_id);
create index conta_cliente_por_cliente on public.conta_cliente (escritorio_id, cliente_id);

-- O convite do app: a linha pública continua em `convite` (tipo conta_cliente); aqui, o token.
create table public.convite_cliente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  convite_id text not null,
  login_id text not null,
  cliente_id text not null,
  token_hash text not null unique,
  expira_em timestamptz not null,
  usado_em timestamptz,
  revogado_em timestamptz,
  primary key (escritorio_id, id)
);
create index convite_cliente_aberto on public.convite_cliente (escritorio_id, login_id) where usado_em is null and revogado_em is null;

-- 6. Pendências, links e pacotes -----------------------------------------------------------

-- A pendência é um item de `tarefa.aguardando_detalhe`; a resposta do cliente fica aqui.
create table public.pendencia_resposta (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text not null,
  tarefa_id text not null,
  item text not null,
  situacao text not null check (situacao in ('recebida','nao_tenho','ja_fiz','devolvida','validada')),
  documento_ids text[] not null default '{}',
  informacao text,
  justificativa text,
  devolvida_motivo text,
  protocolo text not null,
  respondida_por text not null,
  respondida_em timestamptz not null,
  primary key (escritorio_id, id)
);
create index pendencia_por_tarefa on public.pendencia_resposta (escritorio_id, tarefa_id);

create table public.link_compartilhado (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text not null,
  documento_ids text[] not null check (cardinality(documento_ids) between 1 and 20),
  destinatario_nome text not null,
  criado_por text not null,
  token_hash text not null unique,
  expira_em timestamptz not null,
  revogado_em timestamptz,
  acessos integer not null default 0,
  ultimo_acesso_em timestamptz,
  primary key (escritorio_id, id)
);
create index link_por_cliente on public.link_compartilhado (escritorio_id, cliente_id, criado_em desc);

create table public.pacote_documentos (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  -- Hash do conjunto de documentos: o mesmo pedido encontra o mesmo pacote.
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text not null,
  competencia text not null,
  documento_ids text[] not null,
  estado text not null default 'preparando' check (estado in ('preparando','pronto','falhou')),
  erro text,
  chave text,
  expira_em timestamptz not null,
  primary key (escritorio_id, id)
);
create index pacote_vencido on public.pacote_documentos (expira_em);

-- Todo e-mail que sai: o modelo e o assunto, sem o link nem o corpo.
create table public.email_enviado (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  modelo text not null,
  destinatario text not null,
  assunto text not null,
  referencia text not null,
  situacao text not null check (situacao in ('enviando','enviado','falhou')),
  id_provedor text,
  erro text,
  primary key (escritorio_id, id)
);

-- 7. O de sempre: versão de linha, hora, RLS forçada e só a API grava ---------------------------

do $$
declare t text;
begin
  foreach t in array array['conexao_armazenamento','raiz_armazenamento','pasta_cliente','documento_arquivo','envio_arquivo','pasta_visivel','login_cliente','conta_cliente',
                           'convite_cliente','pendencia_resposta','link_compartilhado','pacote_documentos','email_enviado']
  loop
    execute format('alter table public.%I add column versao_linha bigint not null default nextval(''public.versao_linha'')', t);
    execute format('create trigger versao_linha before update on public.%I for each row execute function public.marcar_versao()', t);
    execute format('create trigger tocar before update on public.%I for each row execute function public.tocar_atualizado_em()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('revoke delete on public.%I from api_executor', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
  end loop;
end $$;

-- 8. O que atravessa escritórios, e só por estas funções ----------------------------------------
-- Quem chega sem sessão (convite, link compartilhado) traz um token; a busca é pelo hash dele e
-- devolve só o escritório e o id. O resto é lido depois, sob a RLS daquele escritório.

create or replace function heild_interno.convite_cliente_por_hash(h text)
returns table (escritorio_id text, id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.convite_cliente c where c.token_hash = h
$$;
create or replace function heild_interno.link_por_hash(h text)
returns table (escritorio_id text, id text)
language sql stable security definer set search_path = public as $$
  select l.escritorio_id, l.id from public.link_compartilhado l where l.token_hash = h
$$;

-- O relógio dos trabalhadores: quais raízes varrer e quais cópias venceram (só ids). A cópia de
-- processamento do que ainda não chegou à pasta do escritório NÃO vence: seria o único exemplar.
create or replace function heild_interno.raizes_para_varrer(antes_de timestamptz)
returns table (escritorio_id text, id text)
language sql stable security definer set search_path = public as $$
  select r.escritorio_id, r.id from public.raiz_armazenamento r
  join public.conexao_armazenamento c on c.escritorio_id = r.escritorio_id and c.id = r.conexao_id
  where r.situacao = 'ativa' and c.situacao = 'ativa' and (r.varrida_em is null or r.varrida_em < antes_de)
  order by r.varrida_em nulls first limit 500
$$;
create or replace function heild_interno.copias_vencidas(agora timestamptz, maximo integer)
returns table (escritorio_id text, tipo text, id text, chave text)
language sql stable security definer set search_path = public as $$
  (select a.escritorio_id, 'processamento', a.id, a.chave_processamento from public.documento_arquivo a where a.chave_processamento is not null and a.processamento_expira_em < agora
     and (a.gravacao in ('nao_pedida','gravado') or a.estado = 'recusado') limit maximo)
  union all
  (select a.escritorio_id, 'entrega', a.id, a.chave_entrega from public.documento_arquivo a where a.chave_entrega is not null and a.entrega_expira_em < agora limit maximo)
  union all
  (select e.escritorio_id, 'envio', e.id, e.chave from public.envio_arquivo e where e.documento_id is null and e.expira_em < agora - interval '1 hour' and e.chave <> '' limit maximo)
  union all
  (select p.escritorio_id, 'pacote', p.id, p.chave from public.pacote_documentos p where p.chave is not null and p.expira_em < agora limit maximo)
$$;
-- Escritórios com arquivo recebido que não chega à pasta deles há mais de um dia: a cópia de
-- processamento é o único exemplar e não vence, então alguém precisa saber.
create or replace function heild_interno.gravacoes_paradas(antes_de timestamptz)
returns table (escritorio_id text, arquivos bigint)
language sql stable security definer set search_path = public as $$
  select a.escritorio_id, count(*) from public.documento_arquivo a
  where a.gravacao in ('pendente','falhou') and a.estado = 'disponivel' and a.criado_em < antes_de
  group by a.escritorio_id limit 500
$$;
-- Leituras que não terminaram: o pedido se perdeu ou esgotou as tentativas da fila (o leitor fora do
-- ar por horas, por exemplo), ou falhou só porque o leitor não respondia. O relógio pede de novo; quem conta as tentativas de verdade é a leitura.
create or replace function heild_interno.leituras_paradas(antes_de timestamptz, maximo integer)
returns table (escritorio_id text, id text)
language sql stable security definer set search_path = public as $$
  select a.escritorio_id, a.id from public.documento_arquivo a
  where a.estado = 'disponivel' and (a.leitura_estado = 'pendente' or (a.leitura_estado = 'falhou' and a.leitura @> '{"indisponivel": true}')) and a.atualizado_em < antes_de
  order by a.atualizado_em limit maximo
$$;
-- Escritórios com arquivo esperando o leitor desde antes daquela hora. O da pasta do escritório só conta se nada
-- foi lido depois dela: na primeira varredura a fila é longa, mas anda.
create or replace function heild_interno.leituras_esperando(antes_de timestamptz)
returns table (escritorio_id text, arquivos bigint)
language sql stable security definer set search_path = public as $$
  select a.escritorio_id, count(*) from public.documento_arquivo a join public.documento d on d.escritorio_id = a.escritorio_id and d.id = a.id
  where a.estado in ('aguardando_conferencia','disponivel') and (a.leitura_estado = 'pendente' or (a.leitura_estado = 'falhou' and a.leitura @> '{"indisponivel": true}'))
    and a.criado_em < antes_de and d.arquivado_em is null
    and (d.origem <> 'nuvem_escritorio' or not exists (select 1 from public.documento_arquivo x where x.leitura_estado = 'lida' and x.lida_em > antes_de))
  group by a.escritorio_id limit 500
$$;
-- O leitor é um só para todos os escritórios: responde sim ou não, sem dizer de quem é o outro arquivo.
create or replace function heild_interno.leitor_leu_outro(este text, desde timestamptz)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.documento_arquivo a where a.leitura_estado = 'lida' and a.lida_em > desde and not (a.escritorio_id = public.escritorio_atual() and a.id = este))
$$;
-- A busca no texto. Sob a RLS, o Postgres não leva o operador de busca para o índice (ele não é
-- `leakproof`) e lê a tabela inteira. Aqui o escritório é fixado por dentro, pelas claims da sessão,
-- e só saem ids: quem chama ainda passa pela RLS e pelo recorte de `documento`.
create or replace function heild_interno.documentos_com_texto(consulta text)
returns setof text
language sql stable security definer set search_path = public as $$
  select a.id from public.documento_arquivo a where a.escritorio_id = public.escritorio_atual() and a.texto_busca @@ websearch_to_tsquery('portuguese', consulta)
$$;
do $$
declare f text;
begin
  foreach f in array array['documentos_com_texto(text)','convite_cliente_por_hash(text)','link_por_hash(text)','raizes_para_varrer(timestamptz)','copias_vencidas(timestamptz, integer)','gravacoes_paradas(timestamptz)','leituras_paradas(timestamptz, integer)','leituras_esperando(timestamptz)','leitor_leu_outro(text, timestamptz)'] loop
    execute 'revoke all on function heild_interno.' || f || ' from public';
    execute 'grant execute on function heild_interno.' || f || ' to api_executor';
  end loop;
end $$;

-- 9. O login do cliente no token -----------------------------------------------------------------
-- `conta_auth` ganha o login do app; o gancho põe `login_id` e a empresa ativa nas claims. A API
-- confere a conta a cada pedido: revogar vale na hora, sem esperar o token vencer.

alter table public.conta_auth add column login_id text;
create unique index conta_auth_login on public.conta_auth (escritorio_id, login_id) where login_id is not null;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'create policy login_cliente_gancho on public.login_cliente for select to supabase_auth_admin using (true)';
    execute 'grant select on public.login_cliente to supabase_auth_admin';
  end if;
end $$;

create or replace function heild_interno.gancho_token(evento jsonb) returns jsonb
language plpgsql stable as $$
declare
  claims jsonb := coalesce(evento -> 'claims', '{}'::jsonb);
  meta jsonb := coalesce(claims -> 'app_metadata', '{}'::jsonb) - 'escritorio_id' - 'tipo' - 'usuario_id' - 'cliente_id' - 'login_id' - 'nome';
  c public.conta_auth;
  l public.login_cliente;
begin
  select * into c from public.conta_auth where auth_id = (evento ->> 'user_id')::uuid;
  if found then
    if c.login_id is not null then
      select * into l from public.login_cliente where escritorio_id = c.escritorio_id and id = c.login_id;
    end if;
    meta := meta || jsonb_strip_nulls(jsonb_build_object('escritorio_id', c.escritorio_id, 'tipo', c.tipo, 'usuario_id', c.usuario_id,
      'cliente_id', coalesce(l.cliente_ativo_id, c.cliente_id), 'login_id', c.login_id, 'nome', l.nome));
  end if;
  return jsonb_build_object('claims', jsonb_set(claims, '{app_metadata}', meta));
end $$;
