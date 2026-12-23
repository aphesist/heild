-- BE-E4A · Fase F4: cofre, estrutura de conectores e captura de notas (ARQUITETURA 7, F4; subplano 08).
-- Por cima das migrações anteriores, sem editá-las. NÃO aplicada em nuvem nesta entrega.
--
--   1. Credencial: só os metadados. O cifrado mora no depósito do cofre, fora deste banco.
--   2. Conector (catálogo publicado pelo worker), conexão, cursor, execução, item bruto, cache,
--      ritmo e consumo.
--   3. Nota fiscal e os eventos dela.
--   4. Funções do worker que atravessam escritórios (só devolvem quem está vencido, nunca dado).

-- 1. Credencial ---------------------------------------------------------------------------

create table public.credencial (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  tipo text not null check (tipo in ('ecnpj_escritorio','a1_cliente','procuracao_rfb','procuracao_estadual','token_api','oauth','chave_nuvem')),
  titular_tipo text not null check (titular_tipo in ('escritorio','cliente','usuario')),
  cliente_id text,
  usuario_id text,
  -- Rótulo do que a credencial abre, quando não é certificado (o id do conector: `asaas`, `waha`).
  destino text,
  titular_nome text,
  titular_documento text,
  emissor text,
  -- SHA-256 do certificado (dado público): reconhece o mesmo arquivo enviado de novo.
  impressao text,
  valido_de timestamptz,
  valido_ate timestamptz,
  -- `a_vincular`: o arquivo chegou ao cofre e ainda falta o aceite do termo (`credencial.vincular`).
  situacao text not null default 'a_vincular' check (situacao in ('a_vincular','ativa','vencida','revogada','substituida')),
  servicos_autorizados text[] not null default '{}',
  termo_versao text,
  termo_aceito_em timestamptz,
  compartilhada_com text[] not null default '{}',
  versao integer not null default 1,
  substituida_por text,
  revogada_em timestamptz,
  revogada_motivo text,
  -- Referência opaca do cifrado. Sem a chave do KMS e o depósito, não abre nada.
  cofre_ref text,
  avisos_enviados text[] not null default '{}',
  ultimo_uso_em timestamptz,
  usos bigint not null default 0,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id),
  constraint credencial_titular check ((titular_tipo = 'cliente') = (cliente_id is not null)),
  constraint credencial_a1_de_cliente check (tipo <> 'a1_cliente' or titular_tipo = 'cliente')
);
-- Uma credencial ativa por titular, tipo e destino: trocar substitui, não acumula.
create unique index credencial_ativa on public.credencial (escritorio_id, tipo, coalesce(cliente_id, ''), coalesce(usuario_id, ''), coalesce(destino, '')) where situacao = 'ativa';
create index credencial_por_cliente on public.credencial (escritorio_id, cliente_id, criado_em desc) where cliente_id is not null;
create index credencial_a_apagar on public.credencial (criado_em) where cofre_ref is not null and situacao in ('revogada','substituida','a_vincular');
create index credencial_validade on public.credencial (valido_ate) where situacao = 'ativa' and valido_ate is not null;

-- 2. Conectores ---------------------------------------------------------------------------

-- Catálogo global: o que o código deste worker sabe fazer. Sem dado de escritório.
create table public.conector (
  id text primary key,
  nome text not null,
  familia text not null,
  perfil text not null,
  setor text not null,
  versao_adaptador text not null,
  versao_api_externa text not null,
  risco_mudanca text not null,
  modo_teste text not null,
  credenciais_aceitas text[] not null,
  capacidades jsonb not null,
  -- `global`: fonte pública sem credencial. Não tem conexão por escritório, e a resposta guardada serve a todos.
  escopo text not null default 'escritorio' check (escopo in ('escritorio','global')),
  publicado_em timestamptz not null default now()
);

create table public.conexao (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  conector_id text not null references public.conector (id),
  -- Um escritório pode ter mais de uma conexão do mesmo conector (dois números de WhatsApp).
  apelido text not null default 'principal',
  situacao text not null default 'aguardando_credencial' check (situacao in ('nao_habilitada','aguardando_credencial','teste_pendente','ativa','pausada','erro_credencial','erro_fornecedor','desligada')),
  ambiente text not null default 'producao' check (ambiente in ('producao','teste')),
  configuracao jsonb not null default '{}',
  -- Credencial do escritório; quando é a do cliente (A1), acha-se pelo cliente da chamada.
  credencial_id text,
  teto_centavos integer check (teto_centavos is null or teto_centavos >= 0),
  termo_aceito_em timestamptz,
  termo_aceito_por text,
  webhook_chave text unique,
  motivo text,
  ultimo_sucesso_em timestamptz,
  ultima_falha_em timestamptz,
  ultima_falha_codigo text,
  ultima_falha_texto text,
  falhas_seguidas integer not null default 0,
  primary key (escritorio_id, id),
  unique (escritorio_id, conector_id, apelido),
  foreign key (escritorio_id, credencial_id) references public.credencial (escritorio_id, id)
);

-- A fila "itens a buscar": um cursor por cliente (ou um só, `alvo` vazio) e capacidade.
create table public.conexao_cursor (
  -- Direto do escritório (e não só pela conexão): sem isto, apagar o escritório esbarra no cliente.
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  conexao_id text not null,
  capacidade text not null,
  alvo text not null default '',
  cliente_id text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cursor jsonb not null default '{}',
  -- `morta`: esgotou as retentativas; segue com uma sondagem por dia até voltar.
  situacao text not null default 'ativo' check (situacao in ('ativo','pausado','morta')),
  -- Por que está pausado: `credencial` volta sozinho quando chega a nova; `escritorio`, só por pessoa.
  motivo text check (motivo is null or motivo in ('credencial','escritorio')),
  proxima_em timestamptz not null default now(),
  -- O órgão pediu para esperar até aqui (137, 656, 429): nem o pedido de uma pessoa consulta antes.
  nao_antes_de timestamptz,
  tentativas integer not null default 0,
  -- Quem está com o cursor agora e até quando (o processo que cai solta sozinho).
  execucao_id text,
  em_execucao_ate timestamptz,
  ultimo_sucesso_em timestamptz,
  ultima_falha_codigo text,
  ultima_falha_texto text,
  itens_total bigint not null default 0,
  primary key (escritorio_id, conexao_id, capacidade, alvo),
  foreign key (escritorio_id, conexao_id) references public.conexao (escritorio_id, id) on delete cascade,
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id)
);
create index conexao_cursor_vencidos on public.conexao_cursor (proxima_em) where situacao <> 'pausado';
create index conexao_cursor_cliente on public.conexao_cursor (escritorio_id, cliente_id) where cliente_id is not null;

create table public.conexao_execucao (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  -- Vazia só no conector global: a linha registra qual escritório perguntou.
  conexao_id text,
  conector_id text not null,
  capacidade text not null,
  tipo text not null check (tipo in ('consulta','envio','captura')),
  -- Respondida pela resposta guardada, sem ir à fonte (registrada só no conector global).
  do_cache boolean not null default false,
  versao_adaptador text not null,
  cliente_id text,
  -- Chave natural do envio: a mesma chave nunca sai duas vezes.
  chave text,
  entrada jsonb,
  situacao text not null check (situacao in ('na_fila','em_andamento','ok','falhou','em_duvida','morta')),
  tentativas integer not null default 0,
  proxima_em timestamptz,
  em_execucao_ate timestamptz,
  -- O efeito pode já ter chegado lá fora (queda, tempo esgotado): confere antes de repetir.
  pode_ter_saido boolean not null default false,
  resposta jsonb,
  custo_centavos numeric(14,4) not null default 0,
  tabela_ref text,
  erro_codigo text,
  erro_texto text,
  codigo_externo text,
  duracao_ms integer,
  paginas integer not null default 0,
  itens_novos integer not null default 0,
  itens_repetidos integer not null default 0,
  cartao_id text,
  pedido_por text,
  motivo text,
  terminado_em timestamptz,
  primary key (escritorio_id, id),
  check (conexao_id is not null or tipo = 'consulta'),
  foreign key (escritorio_id, conexao_id) references public.conexao (escritorio_id, id) on delete cascade
);
create unique index conexao_execucao_chave on public.conexao_execucao (escritorio_id, conexao_id, capacidade, chave) where chave is not null;
create index conexao_execucao_recentes on public.conexao_execucao (escritorio_id, conexao_id, criado_em desc, id desc);
create index conexao_execucao_na_fila on public.conexao_execucao (proxima_em) where situacao = 'na_fila';
create index conexao_execucao_caida on public.conexao_execucao (em_execucao_ate) where situacao = 'em_andamento' and tipo = 'envio';
create index conexao_execucao_parada on public.conexao_execucao (escritorio_id, criado_em desc, id desc) where situacao in ('morta','em_duvida');

-- A fila "itens a processar": o que chegou, como chegou, gravado antes de virar dado.
create table public.conexao_item (
  escritorio_id text not null,
  id text not null default gen_random_uuid()::text,
  ordem bigint generated always as identity,
  conexao_id text not null,
  capacidade text not null,
  alvo text not null default '',
  cliente_id text,
  id_externo text not null,
  tipo text not null,
  conteudo_gz bytea not null,
  hash_sha256 text not null,
  metadados jsonb not null default '{}',
  situacao text not null default 'recebido' check (situacao in ('recebido','processado','duplicado','ignorado','morta')),
  tentativas integer not null default 0,
  proxima_em timestamptz not null default now(),
  erro_codigo text,
  erro_texto text,
  ref text,
  recebido_em timestamptz not null default now(),
  processado_em timestamptz,
  primary key (escritorio_id, id),
  unique (escritorio_id, conexao_id, capacidade, alvo, id_externo),
  foreign key (escritorio_id, conexao_id) references public.conexao (escritorio_id, id) on delete cascade
);
create index conexao_item_pendente on public.conexao_item (proxima_em) where situacao = 'recebido';
create index conexao_item_fila on public.conexao_item (escritorio_id, conexao_id, capacidade, alvo, ordem) where situacao = 'recebido';
create index conexao_item_morta on public.conexao_item (escritorio_id, ordem desc) where situacao = 'morta';

create table public.conexao_cache (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  conector_id text not null,
  capacidade text not null,
  chave text not null,
  resposta jsonb not null,
  guardada_em timestamptz not null,
  expira_em timestamptz not null,
  -- Até quando pode ser servida, marcada como vencida, se a fonte cair. Igual a `expira_em` quando a consulta não deixa.
  servir_ate timestamptz not null,
  primary key (escritorio_id, conector_id, capacidade, chave)
);
create index conexao_cache_servir on public.conexao_cache (servir_ate);

-- As duas tabelas dos conectores globais. Sem escritório de propósito: o dado é público, e aqui não
-- fica quem perguntou (isso está em `conexao_execucao`, de cada escritório).
create table public.conector_cache_global (
  conector_id text not null references public.conector (id),
  capacidade text not null,
  chave text not null,
  resposta jsonb not null,
  guardada_em timestamptz not null,
  expira_em timestamptz not null,
  servir_ate timestamptz not null,
  primary key (conector_id, capacidade, chave)
);
create index conector_cache_global_servir on public.conector_cache_global (servir_ate);

-- O limite da fonte vale para a plataforma inteira, que sai pelo mesmo endereço.
create table public.conector_ritmo_global (
  chave text primary key,
  instantes timestamptz[] not null default '{}'
);

-- Janela deslizante: os instantes das chamadas dentro da janela, podados a cada consulta.
create table public.conexao_ritmo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  chave text not null,
  instantes timestamptz[] not null default '{}',
  primary key (escritorio_id, chave)
);

create table public.conexao_consumo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  conector_id text not null,
  -- Vazia no conector global.
  conexao_id text,
  cliente_id text not null default '',
  chamadas integer not null default 0,
  centavos numeric(14,4) not null default 0,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, conexao_id) references public.conexao (escritorio_id, id) on delete cascade
);
create unique index conexao_consumo_soma on public.conexao_consumo (escritorio_id, mes, conector_id, coalesce(conexao_id, ''), cliente_id);

-- Teto do escritório somando todas as conexões, e os avisos já dados no mês.
create table public.conector_teto (
  escritorio_id text primary key references public.escritorio (id) on delete cascade,
  teto_centavos integer check (teto_centavos is null or teto_centavos >= 0),
  avisos text[] not null default '{}'
);

-- 3. Notas --------------------------------------------------------------------------------

create table public.nota (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text not null,
  modelo text not null check (modelo in ('nfe','cte','nfse')),
  chave text not null,
  sentido text not null check (sentido in ('entrada','saida')),
  papel text not null,
  -- `resumo`: o órgão só entregou o resumo; o XML inteiro chega depois da ciência.
  completude text not null check (completude in ('resumo','completa')),
  situacao text not null default 'autorizada' check (situacao in ('autorizada','cancelada','denegada','substituida')),
  numero text,
  serie text,
  emitida_em timestamptz,
  competencia text check (competencia is null or competencia ~ '^\d{4}-\d{2}$'),
  emitente_documento text,
  emitente_nome text,
  destinatario_documento text,
  destinatario_nome text,
  valor_centavos bigint not null default 0,
  tributos jsonb not null default '{}',
  detalhe jsonb not null default '{}',
  protocolo text,
  manifestacao text not null default 'nenhuma' check (manifestacao in ('nenhuma','ciencia','confirmada','desconhecida','nao_realizada')),
  manifestacao_em timestamptz,
  -- Onde está o original (o item bruto) e, quando o armazenamento existir, o documento da plataforma.
  item_id text,
  hash_xml text,
  documento_id text,
  origem text not null,
  nsu text,
  primary key (escritorio_id, id),
  unique (escritorio_id, cliente_id, chave),
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id)
);
create index nota_lista on public.nota (escritorio_id, cliente_id, sentido, emitida_em desc, id desc);
create index nota_competencia on public.nota (escritorio_id, cliente_id, competencia, modelo, sentido);
create index nota_sequencia on public.nota (escritorio_id, cliente_id, modelo, serie, numero) where sentido = 'saida';
create index nota_resumo on public.nota (escritorio_id, cliente_id, emitida_em) where completude = 'resumo';

create table public.nota_evento (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  cliente_id text not null,
  chave text not null,
  tipo text not null,
  sequencia integer not null default 1,
  descricao text,
  registrado_em timestamptz,
  protocolo text,
  item_id text,
  primary key (escritorio_id, id),
  unique (escritorio_id, cliente_id, chave, tipo, sequencia),
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id)
);

-- RLS forçada e permissões ----------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['credencial','conexao','conexao_cursor','conexao_execucao','conexao_item','conexao_cache','conexao_ritmo','conexao_consumo','conector_teto','nota','nota_evento'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
  end loop;
  foreach t in array array['credencial','conexao','conexao_cursor','conexao_execucao','nota'] loop
    execute format('create trigger tocar before update on public.%I for each row execute function public.tocar_atualizado_em()', t);
  end loop;
end $$;

-- O evento de uma nota não muda depois de gravado.
revoke update on public.nota_evento from api_executor;

alter table public.conector enable row level security;
alter table public.conector force row level security;
create policy conector_ler on public.conector for select using (true);
create policy conector_publicar on public.conector for all to current_user using (true) with check (true);
revoke all on public.conector from anon, authenticated;
grant select on public.conector to api_executor;

do $$
declare t text;
begin
  foreach t in array array['conector_cache_global','conector_ritmo_global'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    -- Sem escritório não há recorte a fazer: a porta é só da API e do worker.
    execute format('create policy %I on public.%I for all to api_executor using (true) with check (true)', t || '_servico', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
  end loop;
end $$;

-- 4. Funções do worker ---------------------------------------------------------------------

-- Os cursores vencidos de todos os escritórios. Empurra `proxima_em` do que devolve, para a
-- varredura seguinte não pedir de novo o que já está na fila (a posse do cursor é a trava de verdade).
create or replace function heild_interno.capturas_vencidas(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, conexao_id text, capacidade text, alvo text)
language sql security definer set search_path = public as $$
  update public.conexao_cursor c set proxima_em = p_agora + interval '10 minutes'
  from (
    select k.escritorio_id, k.conexao_id, k.capacidade, k.alvo
    from public.conexao_cursor k
    join public.conexao x on x.escritorio_id = k.escritorio_id and x.id = k.conexao_id and x.situacao in ('ativa','erro_fornecedor')
    where k.situacao <> 'pausado' and k.proxima_em <= p_agora and (k.em_execucao_ate is null or k.em_execucao_ate <= p_agora)
    order by k.proxima_em
    limit least(p_limite, 1000)
    for update of k skip locked
  ) v
  where c.escritorio_id = v.escritorio_id and c.conexao_id = v.conexao_id and c.capacidade = v.capacidade and c.alvo = v.alvo
  returning c.escritorio_id, c.conexao_id, c.capacidade, c.alvo
$$;

create or replace function heild_interno.itens_vencidos(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, conexao_id text, capacidade text, alvo text)
language sql stable security definer set search_path = public as $$
  select distinct v.escritorio_id, v.conexao_id, v.capacidade, v.alvo from (
    select i.escritorio_id, i.conexao_id, i.capacidade, i.alvo from public.conexao_item i
    where i.situacao = 'recebido' and i.proxima_em <= p_agora order by i.proxima_em limit least(p_limite, 5000)
  ) v
$$;

create or replace function heild_interno.pedidos_vencidos(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, execucao_id text)
language sql stable security definer set search_path = public as $$
  (select e.escritorio_id, e.id from public.conexao_execucao e
    where e.situacao = 'na_fila' and e.proxima_em <= p_agora order by e.proxima_em limit least(p_limite, 1000))
  union all
  -- O envio cujo processo caiu no meio: alguém tem de conferir se saiu.
  (select e.escritorio_id, e.id from public.conexao_execucao e
    where e.situacao = 'em_andamento' and e.tipo = 'envio' and e.em_execucao_ate <= p_agora order by e.em_execucao_ate limit least(p_limite, 1000))
$$;

-- O webhook chega sem sessão: a chave opaca da URL diz de que conexão é, e só isso.
create or replace function heild_interno.conexao_do_webhook(p_conector text, p_chave text)
returns table (escritorio_id text, conexao_id text)
language sql stable security definer set search_path = public as $$
  select x.escritorio_id, x.id from public.conexao x where x.webhook_chave = p_chave and x.conector_id = p_conector and x.situacao not in ('desligada','nao_habilitada')
$$;

-- Escritórios com credencial vencendo ou vencida, para a ronda diária.
create or replace function heild_interno.escritorios_com_validade(p_ate timestamptz)
returns table (escritorio_id text)
language sql stable security definer set search_path = public as $$
  select distinct c.escritorio_id from public.credencial c where c.situacao = 'ativa' and c.valido_ate <= p_ate
$$;

-- O cifrado que já não serve a ninguém (revogada, substituída, ou enviada e nunca confirmada): o
-- cofre apaga o objeto e limpa a referência.
create or replace function heild_interno.cifrados_a_apagar(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, credencial_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.credencial c
  where c.cofre_ref is not null and (c.situacao in ('revogada','substituida') or (c.situacao = 'a_vincular' and c.criado_em < p_agora - interval '1 day'))
  limit least(p_limite, 1000)
$$;

-- Faxina diária: cache vencido e o miúdo das execuções de rotina com mais de 90 dias. Envio, falha e
-- item bruto ficam (são prova).
create or replace function heild_interno.limpar_conectores(p_agora timestamptz) returns void
language sql security definer set search_path = public as $$
  delete from public.conexao_cache where servir_ate < p_agora;
  delete from public.conector_cache_global where servir_ate < p_agora;
  delete from public.conexao_execucao where criado_em < p_agora - interval '90 days' and tipo <> 'envio' and situacao = 'ok';
  update public.conexao_execucao set situacao = 'falhou', erro_codigo = 'INDISPONIVEL', erro_texto = 'O processo caiu no meio.', terminado_em = p_agora
    where situacao = 'em_andamento' and tipo <> 'envio' and criado_em < p_agora - interval '1 day';
  update public.conexao_ritmo set instantes = '{}' where instantes <> '{}' and instantes[cardinality(instantes)] < p_agora - interval '40 days';
  delete from public.conector_ritmo_global where instantes[cardinality(instantes)] < p_agora - interval '40 days';
$$;

do $$
declare f text;
begin
  foreach f in array array['limpar_conectores(timestamptz)','cifrados_a_apagar(timestamptz, integer)','capturas_vencidas(timestamptz, integer)','itens_vencidos(timestamptz, integer)','pedidos_vencidos(timestamptz, integer)','conexao_do_webhook(text, text)','escritorios_com_validade(timestamptz)'] loop
    execute 'revoke all on function heild_interno.' || f || ' from public';
    execute 'grant execute on function heild_interno.' || f || ' to api_executor';
  end loop;
end $$;
grant usage on schema heild_interno to api_executor;
