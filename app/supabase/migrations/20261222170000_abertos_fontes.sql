-- BE-ABERTOS · Fontes públicas e gratuitas (docs/backend/entregas/BE-ABERTOS.md). Só para o
-- Postgres local e o HEILD-BACKEND: NÃO aplicar no projeto do wireframe (HEILD-PROD).
--
-- Dado público, sem recorte de escritório: não há escritorio_id nem RLS. A proteção é por
-- privilégio: esquema à parte (fora da Data API), sem nada para anon e authenticated, e a API
-- (api_executor) só lê a base do CNPJ e só lê e grava o cache. A carga roda com o dono.

create schema if not exists fontes;
revoke all on schema fontes from public;
grant usage on schema fontes to api_executor;

create table fontes.cache (
  fonte text not null,
  chave text not null,
  dados jsonb not null,
  obtido_em timestamptz not null,
  expira_em timestamptz not null,
  primary key (fonte, chave)
);
grant select, insert, update on fontes.cache to api_executor;

create table fontes.cnpj_versao (
  unica boolean primary key default true check (unica),
  mes text not null,
  amostra boolean not null,
  publicada_em timestamptz not null
);
grant select on fontes.cnpj_versao to api_executor;

-- Quanto de cada arquivo já entrou (retomada) e qual era o arquivo (tamanho e CRC). Só a carga usa.
create table fontes.cnpj_carga (
  mes text not null,
  arquivo text not null,
  linhas bigint not null,
  descartadas bigint not null default 0,
  bytes bigint not null,
  crc bigint,
  -- Linhas por arquivo quando é amostra; nulo na carga completa.
  amostra integer,
  concluido_em timestamptz,
  primary key (mes, arquivo)
);

-- A carga monta cópias destas tabelas sem índice e troca tudo numa transação.
create table fontes.cnpj_empresa (
  cnpj_basico text collate "C" not null,
  razao_social text,
  natureza text,
  qualificacao_responsavel text,
  capital_social numeric(20, 2),
  porte text,
  ente_federativo text,
  constraint cnpj_empresa_pkey primary key (cnpj_basico)
);

create table fontes.cnpj_estabelecimento (
  cnpj_basico text collate "C" not null,
  cnpj_ordem text collate "C" not null,
  cnpj_dv text not null,
  matriz boolean not null,
  nome_fantasia text,
  situacao text,
  data_situacao date,
  motivo text,
  cidade_exterior text,
  pais text,
  data_inicio date,
  cnae_principal text,
  cnae_secundarios text,
  tipo_logradouro text,
  logradouro text,
  numero text,
  complemento text,
  bairro text,
  cep text,
  uf text,
  municipio text,
  telefone_1 text,
  telefone_2 text,
  fax text,
  email text,
  situacao_especial text,
  data_situacao_especial date,
  constraint cnpj_estabelecimento_pkey primary key (cnpj_basico, cnpj_ordem)
);

create table fontes.cnpj_socio (
  cnpj_basico text collate "C" not null,
  identificador smallint,
  nome text,
  documento text,
  qualificacao text,
  data_entrada date,
  pais text,
  representante_documento text,
  representante_nome text,
  representante_qualificacao text,
  faixa_etaria smallint
);
create index cnpj_socio_raiz on fontes.cnpj_socio (cnpj_basico);

create table fontes.cnpj_simples (
  cnpj_basico text collate "C" not null,
  simples boolean,
  data_opcao date,
  data_exclusao date,
  mei boolean,
  data_opcao_mei date,
  data_exclusao_mei date,
  constraint cnpj_simples_pkey primary key (cnpj_basico)
);

create table fontes.cnpj_dicionario (
  tipo text not null,
  codigo text not null,
  descricao text,
  constraint cnpj_dicionario_pkey primary key (tipo, codigo)
);

grant select on fontes.cnpj_empresa, fontes.cnpj_estabelecimento, fontes.cnpj_socio, fontes.cnpj_simples, fontes.cnpj_dicionario to api_executor;
