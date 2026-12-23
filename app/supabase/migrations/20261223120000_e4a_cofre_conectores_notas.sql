-- BE-E4A · Fase F4: cofre, estrutura de conectores e captura de notas (ARQUITETURA 7, F4; subplano 08).
-- Por cima das migrações anteriores, sem editá-las. NÃO aplicada em nuvem nesta entrega.
--
--   1. Credencial: só os metadados. O cifrado mora no depósito do cofre, fora deste banco.
--   2. Conector (catálogo publicado pelo worker), conexão, cursor, execução, item bruto, cache,
--      ritmo e consumo.
--   3. Nota fiscal e os eventos dela.
--   4. Quem pode o quê: um papel para cada processo (API, worker e cofre).
--   5. Funções do worker e do cofre que atravessam escritórios (só devolvem quem está vencido, nunca dado).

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
  -- Quem aceitou: o que o cliente aceitou pelo app, a equipe não amplia.
  termo_aceito_por text check (termo_aceito_por is null or termo_aceito_por in ('pessoa','pessoa_cliente','sistema')),
  -- Outro sistema já consulta a distribuição (NF-e e CT-e) deste CNPJ? A fila do órgão é uma só por CNPJ.
  outro_sistema text check (outro_sistema is null or outro_sistema in ('nao','sim','nao_sei')),
  compartilhada_com text[] not null default '{}',
  versao integer not null default 1,
  substituida_por text,
  revogada_em timestamptz,
  revogada_motivo text,
  -- Se foi o próprio cliente, só um aceite novo dele religa.
  revogada_por text check (revogada_por is null or revogada_por in ('pessoa','pessoa_cliente','sistema')),
  -- Quando o cifrado do que saiu de uso pode ser apagado. Quem preenche é o gatilho: sair de uso vale na
  -- hora, apagar só depois da carência, para um engano (ou uma API tomada) não destruir os certificados.
  apagar_em timestamptz,
  -- Referência opaca do cifrado. Sem a chave do KMS e o depósito, não abre nada.
  cofre_ref text,
  avisos_enviados text[] not null default '{}',
  ultimo_uso_em timestamptz,
  usos bigint not null default 0,
  -- Primeira resposta boa, conferida por quem leu (a SEFAZ recusa com HTTP 200). Até lá, o cifrado da anterior não é apagado.
  confirmada_em timestamptz,
  primary key (escritorio_id, id),
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id),
  constraint credencial_titular check ((titular_tipo = 'cliente') = (cliente_id is not null)),
  constraint credencial_a1_de_cliente check (tipo <> 'a1_cliente' or titular_tipo = 'cliente'),
  -- A referência é sempre a da própria linha: apontar para o arquivo de outra faria a faxina apagá-lo.
  constraint credencial_ref_da_linha check (cofre_ref is null or (id ~ '^[A-Za-z0-9_-]{1,120}$' and cofre_ref = regexp_replace(escritorio_id, '[^A-Za-z0-9_-]', '_', 'g') || '/' || id))
);
-- Dois escritórios com nomes parecidos podem dar a mesma pasta: o mesmo arquivo nunca é de duas linhas.
create unique index credencial_ref_unica on public.credencial (cofre_ref) where cofre_ref is not null;
-- Uma credencial ativa por titular, tipo e destino: trocar substitui, não acumula.
create unique index credencial_ativa on public.credencial (escritorio_id, tipo, coalesce(cliente_id, ''), coalesce(usuario_id, ''), coalesce(destino, '')) where situacao = 'ativa';
create index credencial_por_cliente on public.credencial (escritorio_id, cliente_id, criado_em desc) where cliente_id is not null;
create index credencial_a_apagar on public.credencial (criado_em) where cofre_ref is not null and situacao in ('revogada','substituida','a_vincular','vencida');
create index credencial_validade on public.credencial (valido_ate) where situacao = 'ativa' and valido_ate is not null;

-- Cada uso do segredo, anotado ANTES de acontecer: `iniciado` sem fim é prova de que algo saiu e não
-- voltou. O desfecho também vira evento na cadeia do escritório; esta tabela fica fora dela para não
-- disputar a fila da cadeia a cada página de captura.
create table public.credencial_uso (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  ordem bigint generated always as identity,
  criado_em timestamptz not null default now(),
  -- Sem chave estrangeira: a tentativa com credencial que não existe também é registrada.
  credencial_id text not null,
  conector_id text not null,
  capacidade text not null,
  servico text,
  cliente_id text,
  uso text not null,
  -- O processo que pediu, pelo token dele.
  chamador text not null,
  host text,
  metodo text,
  cartao_id text,
  situacao text not null check (situacao in ('iniciado','ok','negado','erro','sem_desfecho')),
  codigo text,
  status_http integer,
  terminado_em timestamptz,
  -- Quem pediu leu a resposta e o órgão aceitou. Com cartão, é o que o torna gasto.
  aceito_em timestamptz,
  primary key (escritorio_id, id)
);
create index credencial_uso_cartao on public.credencial_uso (escritorio_id, cartao_id) where cartao_id is not null and aceito_em is not null;
create index credencial_uso_lista on public.credencial_uso (escritorio_id, credencial_id, ordem desc);
create index credencial_uso_aberto on public.credencial_uso (criado_em) where situacao = 'iniciado';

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
  -- A capacidade que recebe os avisos do fornecedor. Sem ela, a API não inclui documento deste conector.
  webhook text,
  -- Já funciona sem ninguém habilitar (o governo gratuito): tem uma conexão só por escritório, a principal.
  nasce_ligado boolean not null default false,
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
  -- Por que está pausado: `credencial` volta sozinho quando chega a nova; `escritorio`, só por pessoa;
  -- `outro_sistema`, quando alguém disser se outro sistema usa a mesma fila; `ensaio`, quando a
  -- configuração confirmar que o formato do serviço foi ensaiado.
  motivo text check (motivo is null or motivo in ('credencial','escritorio','outro_sistema','ensaio')),
  -- Fila única por CNPJ: `exclusiva` (só a Heild consulta) ou `compartilhada` (há outro sistema, e a
  -- pessoa quis ligar assim mesmo: o que ele pegar vira lacuna e é buscado um a um).
  convivencia text check (convivencia is null or convivencia in ('exclusiva','compartilhada')),
  -- Há uma página pedida e ainda não gravada. Se sobrar ligado, o órgão pode ter andado sem nós.
  pagina_em_voo boolean not null default false,
  -- Onde o órgão disse que a fila está, quando a captura parou por causa de outro sistema.
  cursor_do_orgao jsonb,
  proxima_em timestamptz not null default now(),
  -- O órgão pediu para esperar até aqui (137, 656, 429): nem o pedido de uma pessoa consulta antes.
  nao_antes_de timestamptz,
  -- O órgão bloqueou o CNPJ (656) até aqui, e quantas vezes seguidas: vale também para a busca por número.
  bloqueado_ate timestamptz,
  bloqueios_seguidos integer not null default 0,
  -- A primeira e a última vez que o órgão respondeu, e os trechos que ele apagou antes de alguém consultar.
  primeira_consulta_em timestamptz,
  ultima_consulta_em timestamptz,
  buracos jsonb not null default '[]',
  -- A resposta sobre outro sistema que já foi levada em conta (credencial e valor).
  resposta_ref text,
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

-- Trecho da fila externa que passou sem ser lido: buscado item a item, na fila própria, do mais novo
-- para o mais velho (o órgão guarda por prazo). Aberta, a captura não está em dia.
create table public.conexao_lacuna (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  conexao_id text not null,
  capacidade text not null,
  alvo text not null default '',
  cliente_id text,
  de bigint not null check (de >= 0),
  ate bigint not null,
  -- O próximo a buscar; anda para baixo até `de`.
  proximo bigint not null,
  motivo text not null check (motivo in ('pagina_perdida','outro_sistema')),
  -- `fechada`: tudo buscado. `expirada`: o órgão já não guarda o resto.
  situacao text not null default 'aberta' check (situacao in ('aberta','fechada','expirada')),
  achados integer not null default 0,
  vazios_seguidos integer not null default 0,
  tentativas integer not null default 0,
  proxima_em timestamptz not null default now(),
  em_execucao_ate timestamptz,
  execucao_id text,
  ultima_falha_codigo text,
  ultima_falha_texto text,
  terminada_em timestamptz,
  -- Até quando a captura estava em dia: diz que meses uma lacuna expirada atinge. Nulo: nunca esteve.
  em_dia_ate timestamptz,
  primary key (escritorio_id, id),
  check (ate >= de),
  foreign key (escritorio_id, conexao_id) references public.conexao (escritorio_id, id) on delete cascade,
  foreign key (escritorio_id, cliente_id) references public.cliente (escritorio_id, id)
);
create index conexao_lacuna_vencidas on public.conexao_lacuna (proxima_em) where situacao = 'aberta';
-- As que ainda pesam na completude: por buscar ou perdidas.
create index conexao_lacuna_faltantes on public.conexao_lacuna (escritorio_id, conexao_id, capacidade, alvo) where situacao in ('aberta', 'expirada');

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
  -- Envio em dúvida que uma pessoa conferiu lá fora: saiu (com o protocolo) ou não saiu. O worker conclui com isto.
  resolucao jsonb,
  -- Os registros contrários que alguém já viu neste envio e mandou passar por cima: somam até ele acabar.
  recusas_vistas text[] not null default '{}',
  -- A dúvida acabou pela palavra de uma pessoa e o órgão não mostrou o envio: não há prova de que não entrou.
  -- Fica à vista no histórico e no próximo cartão, até o órgão mostrar o que houve.
  duvida_encerrada jsonb,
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
-- Envio que pode ter saído e ainda não se sabe: trava outro do mesmo documento e cobra uma resposta.
create index conexao_execucao_duvida on public.conexao_execucao (escritorio_id, capacidade, cliente_id) where tipo = 'envio' and (pode_ter_saido or situacao = 'na_fila');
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
  -- Data da autorização de uso: é dela que correm os prazos da manifestação.
  autorizada_em timestamptz,
  -- Até quando cabe a conclusiva (autorização + 90 dias), só na NF-e em que o cliente é o destinatário. Depois, o silêncio confirma.
  conclusiva_ate timestamptz,
  -- O cliente disse que não reconhece a operação. Sem o evento registrado, o silêncio a confirma.
  nao_reconhecida_em timestamptz,
  nao_reconhecida_por text,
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

-- O "não reconheço" não sai da frente enquanto o desconhecimento não for registrado, nem depois do prazo.
create index nota_nao_reconhecida on public.nota (escritorio_id, conclusiva_ate, id) where nao_reconhecida_em is not null and situacao = 'autorizada' and manifestacao <> 'desconhecida';
create index nota_sem_conclusao on public.nota (escritorio_id, conclusiva_ate, id) where conclusiva_ate is not null and situacao = 'autorizada' and manifestacao in ('nenhuma','ciencia');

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
  foreach t in array array['credencial','credencial_uso','conexao','conexao_cursor','conexao_lacuna','conexao_execucao','conexao_item','conexao_cache','conexao_ritmo','conexao_consumo','conector_teto','nota','nota_evento'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    -- `api_executor` nasce com tudo em toda tabela nova (privilégio padrão da B1): aqui começa do zero.
    execute format('revoke all on public.%I from anon, authenticated, service_role, api_executor', t);
  end loop;
  foreach t in array array['credencial','conexao','conexao_cursor','conexao_lacuna','conexao_execucao','nota'] loop
    execute format('create trigger tocar before update on public.%I for each row execute function public.tocar_atualizado_em()', t);
  end loop;
end $$;


alter table public.conector enable row level security;
alter table public.conector force row level security;
create policy conector_ler on public.conector for select using (true);
create policy conector_publicar on public.conector for all to current_user using (true) with check (true);
revoke all on public.conector from anon, authenticated, service_role, api_executor;

do $$
declare t text;
begin
  foreach t in array array['conector_cache_global','conector_ritmo_global'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    -- Sem escritório não há recorte a fazer: a porta é só da API e do worker.
    execute format('create policy %I on public.%I for all to api_executor using (true) with check (true)', t || '_servico', t);
    execute format('revoke all on public.%I from anon, authenticated, service_role, api_executor', t);
  end loop;
end $$;

-- 4. Quem pode o quê ----------------------------------------------------------------------

-- Quatro processos, quatro papéis, cada um com o seu login (`app_api`, `app_worker`, `app_cofre`,
-- `app_deposito`). Quem toma a conexão de um não escreve o que é do outro:
--   * api_executor: aceita termo, revoga, liga captura, pergunta. Não anota uso de credencial, não cria
--     credencial, não muda nota e não põe envio na rua: só devolve à fila um pedido que já parou.
--   * worker_executor: o mesmo que a API, mais o que só a rotina grava (notas, envios, itens).
--   * cofre_executor (o que usa): não herda de ninguém. Lê o que precisa para decidir e grava a trilha do uso.
--   * deposito_executor (o que recebe arquivo de fora): também não herda. Só inclui credencial nova; não
--     lê as que existem, não muda nenhuma e não vê a trilha.
-- Ninguém apaga linha destas tabelas; o que se apaga sai pela faxina, em função própria.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'worker_executor') then create role worker_executor nologin nobypassrls inherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'cofre_executor') then create role cofre_executor nologin nobypassrls noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'deposito_executor') then create role deposito_executor nologin nobypassrls noinherit; end if;
end $$;
grant api_executor to worker_executor;
grant usage on schema public, heild_interno to api_executor, worker_executor, cofre_executor, deposito_executor;

-- A mesma regra de antes (o escritório das claims), sem passar pelo esquema `auth`: usá-lo obrigaria o
-- cofre a herdar de `authenticated`, que lê todas as tabelas.
create or replace function public.escritorio_atual() returns text
language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb -> 'app_metadata' ->> 'escritorio_id', '')
$$;

grant select on public.credencial, public.credencial_uso, public.conector, public.nota, public.nota_evento to api_executor;
grant update (situacao, servicos_autorizados, termo_versao, termo_aceito_em, termo_aceito_por, outro_sistema, compartilhada_com, substituida_por, versao, revogada_em, revogada_motivo, revogada_por) on public.credencial to api_executor;
grant select, insert, update on public.conexao, public.conexao_cursor, public.conexao_lacuna, public.conexao_execucao, public.conexao_cache, public.conexao_ritmo, public.conexao_consumo, public.conector_teto, public.conector_cache_global, public.conector_ritmo_global to api_executor;
grant select, insert on public.conexao_item to api_executor;
grant update (situacao, tentativas, proxima_em) on public.conexao_item to api_executor;
grant update (nao_reconhecida_em, nao_reconhecida_por) on public.nota to api_executor;

grant update (avisos_enviados) on public.credencial to worker_executor;
grant update on public.conexao_item to worker_executor;
grant insert, update on public.nota to worker_executor;
-- O evento de uma nota não muda depois de gravado; o que entrou sem data ganha a do órgão, uma vez (gatilho).
grant insert, update (registrado_em, protocolo, descricao, item_id) on public.nota_evento to worker_executor;

grant select on public.credencial to cofre_executor;
grant update (situacao, cofre_ref, ultimo_uso_em, usos, confirmada_em) on public.credencial to cofre_executor;
grant select, insert, update on public.credencial_uso to cofre_executor;
grant select (escritorio_id, id, conector_id, ambiente, situacao) on public.conexao to cofre_executor;
grant select (escritorio_id, id, nome, documento) on public.cliente to cofre_executor;
grant select on public.cartao_aprovacao to cofre_executor;
grant select (escritorio_id, id, estado) on public.execucao to cofre_executor;
-- Quem decidiu o cartão tem de existir no escritório.
grant select (escritorio_id, id) on public.usuario to cofre_executor;

-- O selo da decisão: a API assina (Ed25519) o que a pessoa decidiu, e o worker e o cofre conferem com a
-- chave pública. Como a decisão, só entra na escrita marcada; e entra uma vez.
alter table public.cartao_aprovacao add column selo_decisao text;
create or replace function public.cartao_selo_uma_vez() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.selo_decisao is not distinct from old.selo_decisao then return new; end if;
    if old.selo_decisao is not null then raise exception 'O selo do cartão % não muda', old.id using errcode = '42501'; end if;
  end if;
  if new.selo_decisao is not null and coalesce(current_setting('heild.cartao', true), '') <> 'decisao' then raise exception 'O selo do cartão % só entra pela decisão', new.id using errcode = '42501'; end if;
  return new;
end $$;
create trigger selo_uma_vez before insert or update of selo_decisao on public.cartao_aprovacao for each row execute function public.cartao_selo_uma_vez();

grant insert on public.credencial to deposito_executor;
grant select (escritorio_id, id, nome, documento) on public.cliente to deposito_executor;
-- O perfil de quem envia o certificado: a mesma conta da API.
grant select on public.escritorio, public.usuario, public.vinculo_setor, public.excecao_tela, public.carteira_cliente, public.assinatura to deposito_executor;

-- As duas metades gravam na cadeia do escritório, e só os eventos que são delas.
grant insert on public.evento to cofre_executor, deposito_executor;
grant usage on sequence public.versao_linha to cofre_executor, deposito_executor;
grant select, insert on public.mudanca to cofre_executor, deposito_executor;
grant select, insert, update on public.cadeia_evento to cofre_executor, deposito_executor;
-- O gatilho do Timesheet em `evento` marca o dia de quem agiu numa fila que é dele. Roda como o dono: o cofre
-- grava o próprio evento sem ganhar direito nenhum na fila nem no cadastro do escritório.
alter function public.marcar_timesheet_pendente() security definer set search_path = '';
-- Gatilho não pede este direito a quem escreve. Sem tirá-lo, qualquer papel penduraria a função numa tabela
-- temporária dele e gravaria na fila em nome de qualquer escritório.
revoke execute on function public.marcar_timesheet_pendente() from public, anon, authenticated, service_role;
-- E as travas do Timesheet (mês fechado não muda; o dia mexido volta à derivação) valem para quem escreve
-- pela API. O worker, que antes entrava com o papel dela, agora tem o próprio: valem para ele também.
do $$
declare
  f regprocedure;
  corpo text;
begin
  foreach f in array array['public.marcar_dia_da_sessao()', 'public.recusar_competencia_fechada()']::regprocedure[] loop
    corpo := pg_get_functiondef(f);
    if position('current_user <> ''api_executor''' in corpo) = 0 then raise exception 'A trava % do Timesheet mudou: confira se ela alcança o worker.', f; end if;
    execute replace(corpo, 'current_user <> ''api_executor''', 'current_user not in (''api_executor'', ''worker_executor'')');
  end loop;
end $$;
create policy evento_do_cofre on public.evento as restrictive for insert to cofre_executor with check (nome = 'credencial.usar');
create policy evento_do_deposito on public.evento as restrictive for insert to deposito_executor with check (nome = 'credencial.receber');

-- O caminho de uma credencial. Sair de uso vale na hora, mas o que a API ou o worker tiram de uso só é
-- apagado depois de sete dias: é o gatilho que marca a data, e nenhum dos dois pode mudá-la. Dentro dela
-- a revogada volta, com o termo que tinha; depois, nunca.
create or replace function public.credencial_ciclo() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.situacao <> 'a_vincular' or new.confirmada_em is not null or new.termo_aceito_em is not null or new.servicos_autorizados <> '{}' or new.apagar_em is not null then raise exception 'Credencial nasce sem termo e sem confirmação.' using errcode = '42501'; end if;
    if current_user = 'deposito_executor' then
      -- O depósito diz o que recebeu, e mais nada. A hora é a do banco: com uma data antiga, a faxina a levaria.
      new.criado_em := now();
      if new.versao <> 1 or new.usos <> 0 or new.avisos_enviados <> '{}' or new.compartilhada_com <> '{}'
        or num_nonnulls(new.termo_versao, new.termo_aceito_por, new.outro_sistema, new.substituida_por, new.revogada_em, new.revogada_motivo, new.revogada_por, new.ultimo_uso_em) > 0 then
        raise exception 'O depósito só diz o que recebeu.' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;
  if new.situacao = old.situacao then
    if old.situacao = 'revogada' and new.servicos_autorizados <> old.servicos_autorizados then raise exception 'Credencial revogada não muda (%).', old.id using errcode = '42501'; end if;
    return new;
  end if;
  if new.situacao = 'a_vincular' then raise exception 'Credencial aceita não volta a esperar o termo (%).', old.id using errcode = '42501'; end if;
  if old.situacao = 'revogada' then
    if new.situacao <> 'ativa' or old.cofre_ref is null or old.termo_aceito_em is null or old.apagar_em is null or old.apagar_em <= now() or new.servicos_autorizados <> old.servicos_autorizados or new.termo_versao is distinct from old.termo_versao then
      raise exception 'Credencial revogada só volta dentro da carência, com o mesmo termo (%).', old.id using errcode = '42501';
    end if;
  end if;
  if current_user = 'cofre_executor' and not (old.situacao = 'a_vincular' and new.situacao = 'revogada') then raise exception 'O cofre não aceita termo nem troca credencial.' using errcode = '42501'; end if;
  if new.situacao = 'ativa' then new.apagar_em := null;
  elsif current_user in ('api_executor', 'worker_executor') then new.apagar_em := greatest(coalesce(old.apagar_em, '-infinity'), now() + interval '7 days');
  end if;
  return new;
end $$;
create trigger ciclo before insert or update on public.credencial for each row execute function public.credencial_ciclo();

-- O uso fecha uma vez, e depois só ganha a hora em que o órgão aceitou.
create or replace function public.credencial_uso_so_fecha() returns trigger language plpgsql as $$
begin
  if old.situacao = 'iniciado' and new.situacao <> 'iniciado' and (to_jsonb(new) - array['situacao','codigo','status_http','terminado_em']) = (to_jsonb(old) - array['situacao','codigo','status_http','terminado_em']) then return new; end if;
  if old.situacao = 'ok' and old.aceito_em is null and (to_jsonb(new) - 'aceito_em') = (to_jsonb(old) - 'aceito_em') then return new; end if;
  raise exception 'O registro de uso não muda depois de fechado (%).', old.id using errcode = '42501';
end $$;
create trigger so_fecha before update on public.credencial_uso for each row execute function public.credencial_uso_so_fecha();

-- A fila é do worker: o que está nela sai com o certificado. A API faz e fecha a própria consulta, na
-- hora, e no que já parou só devolve à fila, com o que a pessoa decidiu, ou encerra o que não saiu e de que
-- alguém desistiu. Não põe nada novo na fila, não
-- troca o que vai sair, a chave, o cartão nem a resposta, e não apaga a dúvida de um envio.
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
  if old.situacao in ('morta', 'em_duvida') and new.situacao = 'na_fila' and (to_jsonb(new) - livres) = (to_jsonb(old) - livres) then return new; end if;
  if old.situacao = 'morta' and not old.pode_ter_saido and new.situacao = 'falhou' and (to_jsonb(new) - array['situacao','atualizado_em']) = (to_jsonb(old) - array['situacao','atualizado_em']) then return new; end if;
  raise exception 'A API só devolve à fila o que já parou (%).', old.id using errcode = '42501';
end $$;
create trigger da_api before insert or update on public.conexao_execucao for each row execute function public.conexao_execucao_da_api();

-- O documento capturado é do worker. A API só inclui o que chega por webhook, no conector e na capacidade
-- que o catálogo diz ter um (nenhum dos atuais tem), e do que parou só devolve à fila.
create or replace function public.conexao_item_da_api() returns trigger language plpgsql as $$
begin
  if current_user <> 'api_executor' then return new; end if;
  if tg_op = 'INSERT' then
    if new.situacao <> 'recebido' or new.ref is not null or not exists (select 1 from public.conexao x join public.conector c on c.id = x.conector_id where x.escritorio_id = new.escritorio_id and x.id = new.conexao_id and c.webhook = new.capacidade) then
      raise exception 'A API só inclui documento que chega por webhook.' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.situacao = 'morta' and new.situacao = 'recebido' then return new; end if;
  raise exception 'A API só devolve à fila o documento que parou (%).', old.id using errcode = '42501';
end $$;
create trigger da_api before insert or update on public.conexao_item for each row execute function public.conexao_item_da_api();

-- O conector e o apelido de uma conexão não mudam: é pelo apelido que se acha a principal, e trocá-lo poria
-- outra no lugar dela. O que nasce ligado só tem a principal. E o ambiente só muda enquanto ela não trouxe documento nem fez envio:
-- a numeração de um ambiente seria tomada pela do outro, e um envio de ensaio sairia valendo.
create or replace function public.conexao_ambiente_fixo() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.apelido <> 'principal' and exists (select 1 from public.conector c where c.id = new.conector_id and c.nasce_ligado) then
      raise exception 'Este conector tem uma conexão só, a principal.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.conector_id <> old.conector_id or new.apelido <> old.apelido then raise exception 'O conector e o apelido de uma conexão não mudam (%).', old.id using errcode = '42501'; end if;
  if new.ambiente <> old.ambiente and (
    exists (select 1 from public.conexao_item i where i.escritorio_id = old.escritorio_id and i.conexao_id = old.id)
    or exists (select 1 from public.conexao_execucao e where e.escritorio_id = old.escritorio_id and e.conexao_id = old.id and e.tipo = 'envio')) then
    raise exception 'A conexão já tem documento ou envio: o ambiente não muda (%).', old.id using errcode = '42501';
  end if;
  return new;
end $$;
create trigger ambiente_fixo before insert or update of conector_id, ambiente, apelido on public.conexao for each row execute function public.conexao_ambiente_fixo();

create or replace function public.nota_evento_so_completa() returns trigger language plpgsql as $$
begin
  if old.registrado_em is not null or new.registrado_em is null
    or (to_jsonb(new) - array['registrado_em','protocolo','descricao','item_id']) <> (to_jsonb(old) - array['registrado_em','protocolo','descricao','item_id']) then
    raise exception 'O evento de uma nota não muda depois de gravado (%).', old.id using errcode = '42501';
  end if;
  return new;
end $$;
create trigger so_completa before update on public.nota_evento for each row execute function public.nota_evento_so_completa();

-- 5. Funções do worker e do cofre ---------------------------------------------------------------------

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

create or replace function heild_interno.lacunas_vencidas(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, lacuna_id text)
language sql security definer set search_path = public as $$
  update public.conexao_lacuna l set proxima_em = p_agora + interval '10 minutes'
  from (
    select g.escritorio_id, g.id from public.conexao_lacuna g
    join public.conexao_cursor k on k.escritorio_id = g.escritorio_id and k.conexao_id = g.conexao_id and k.capacidade = g.capacidade and k.alvo = g.alvo and k.situacao <> 'pausado'
    join public.conexao x on x.escritorio_id = g.escritorio_id and x.id = g.conexao_id and x.situacao in ('ativa','erro_fornecedor')
    where g.situacao = 'aberta' and g.proxima_em <= p_agora and (g.em_execucao_ate is null or g.em_execucao_ate <= p_agora)
    order by g.proxima_em limit least(p_limite, 1000) for update of g skip locked
  ) v
  where l.escritorio_id = v.escritorio_id and l.id = v.id
  returning l.escritorio_id, l.id
$$;

-- O formato foi ensaiado e a configuração confirmou: as capturas que esperavam só isso voltam.
create or replace function heild_interno.religar_ensaiadas(p_agora timestamptz, p_quais text[]) returns integer
language sql security definer set search_path = public as $$
  with r as (
    update public.conexao_cursor k set situacao = 'ativo', motivo = null, proxima_em = p_agora
    from public.conexao x where x.escritorio_id = k.escritorio_id and x.id = k.conexao_id and k.situacao = 'pausado' and k.motivo = 'ensaio' and x.conector_id || '|' || k.capacidade = any(p_quais)
    returning 1)
  select count(*)::integer from r
$$;

-- Usos do cofre que começaram e não fecharam.
create or replace function heild_interno.usos_sem_desfecho(p_antes timestamptz, p_limite integer)
returns table (escritorio_id text, uso_id text)
language sql stable security definer set search_path = public as $$
  select u.escritorio_id, u.id from public.credencial_uso u where u.situacao = 'iniciado' and u.criado_em < p_antes order by u.criado_em limit least(p_limite, 1000)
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

-- Escritórios com captura, para a ronda diária dos prazos.
create or replace function heild_interno.escritorios_com_captura()
returns table (escritorio_id text)
language sql stable security definer set search_path = public as $$
  select distinct k.escritorio_id from public.conexao_cursor k
$$;

-- O envio que não terminou: a credencial morre na hora, sem carência (ninguém chegou a aceitar). O
-- depósito não muda credencial nenhuma por si; isto só alcança a que acabou de entrar, no escritório dele.
create or replace function heild_interno.desistir_do_deposito(p_id text) returns void
language sql security definer set search_path = public as $$
  update public.credencial set situacao = 'revogada', apagar_em = now()
  where escritorio_id = public.escritorio_atual() and id = p_id and situacao = 'a_vincular' and criado_em > now() - interval '1 hour'
$$;

-- O cifrado que já não serve a ninguém: revogada ou vencida com a carência cumprida, enviada e nunca
-- aceita, ou substituída por uma que já funcionou, esta ou uma posterior (antes disso a troca pode ser
-- desfeita, e revogar a nova que nunca funcionou não libera a antiga). O cofre apaga e limpa a referência.
create or replace function heild_interno.cifrados_a_apagar(p_agora timestamptz, p_limite integer)
returns table (escritorio_id text, credencial_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.credencial c
  where c.cofre_ref is not null and (
    (c.situacao in ('revogada','vencida') and c.apagar_em <= p_agora)
    or (c.situacao = 'a_vincular' and c.criado_em < p_agora - interval '1 day')
    or (c.situacao = 'substituida' and c.apagar_em <= p_agora and (c.valido_ate <= p_agora or exists (
      select 1 from public.credencial n where n.escritorio_id = c.escritorio_id and n.confirmada_em is not null and (n.id = c.substituida_por or (
        n.criado_em > c.criado_em and n.tipo = c.tipo and n.cliente_id is not distinct from c.cliente_id and n.usuario_id is not distinct from c.usuario_id and n.destino is not distinct from c.destino))))))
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
declare f text; papel text;
begin
  foreach f in array array['limpar_conectores(timestamptz)','lacunas_vencidas(timestamptz, integer)','religar_ensaiadas(timestamptz, text[])','usos_sem_desfecho(timestamptz, integer)','desistir_do_deposito(text)','cifrados_a_apagar(timestamptz, integer)','capturas_vencidas(timestamptz, integer)','itens_vencidos(timestamptz, integer)','pedidos_vencidos(timestamptz, integer)','conexao_do_webhook(text, text)','escritorios_com_validade(timestamptz)','escritorios_com_captura()'] loop
    papel := case when f like 'usos_sem%' or f like 'cifrados_a%' then 'cofre_executor' when f like 'desistir_do%' then 'deposito_executor' when f like 'conexao_do_webhook%' then 'api_executor' else 'worker_executor' end;
    execute 'revoke all on function heild_interno.' || f || ' from public';
    execute 'grant execute on function heild_interno.' || f || ' to ' || papel;
  end loop;
end $$;
