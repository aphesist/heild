-- E6 · CRM: número único compartilhado, WhatsApp (não oficial e oficial) e e-mail (fase F5).
-- Desenho: subplano 04, adendo A.1 a A.13; docs/planos/apis/WHATSAPP.md. Entrega: docs/backend/entregas/BE-E6.md.
--   1. Identidade: chave de busca normalizada, opt-in, opt-out e bloqueio; contato (pessoa) do cliente.
--   2. Canal do escritório (número ou caixa de e-mail), aceite de risco e ritmo de envio.
--   3. Fluxo de atendimento (chatbot sem IA) com versões, e a execução dele por conversa.
--   4. Colunas novas de conversa e mensagem; mensagem de cliente nunca se apaga.
--   5. Entrada (webhook bruto, com deduplicação) e saída (caixa de saída na transação da mensagem).
--   6. Funções do worker e do webhook que atravessam escritórios (só ids, `security definer`).
-- Gerado em 22/12/2026 pela trilha BE-E6 do backend.

-- 1. Identidade ---------------------------------------------------------------------------

-- Telefone: só dígitos, com 55 e sem o nono dígito (o WhatsApp devolve os dois formatos do mesmo
-- celular). E-mail: minúsculas. O resto (LID, id da Meta) fica como veio, sem espaços.
create or replace function public.identidade_chave(tipo text, valor text) returns text
language sql immutable parallel safe as $$
  select case
    when tipo = 'email' then lower(btrim(valor))
    when tipo in ('telefone', 'whatsapp_id') and valor !~ '@lid$' and valor !~ '^[A-Z]{2}\.' then (
      select case
        when n ~ '^55[1-9][0-9]9[0-9]{8}$' then substr(n, 1, 4) || substr(n, 6)
        when n ~ '^[1-9][0-9]9[0-9]{8}$' then '55' || substr(n, 1, 2) || substr(n, 4)
        when n ~ '^[1-9][0-9][2-9][0-9]{7}$' then '55' || n
        else n
      end
      from (select regexp_replace(split_part(valor, '@', 1), '[^0-9]', '', 'g') as n) d)
    else btrim(valor)
  end
$$;

alter table public.identidade
  add column opt_in_em timestamptz,
  add column opt_in_origem text,
  add column opt_out_em timestamptz,
  add column opt_out_texto text,
  add column bloqueada_em timestamptz,
  add column bloqueada_motivo text,
  add column bloqueada_por text;
create index identidade_por_chave on public.identidade (escritorio_id, public.identidade_chave(tipo, valor));

-- Quem fala por qual cliente (04, 5.4): a pessoa pode responder por várias empresas.
create table public.contato_cliente (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  pessoa_id text not null,
  cliente_id text not null,
  papel text,
  assuntos text[] not null default '{}',
  principal boolean not null default false,
  primary key (escritorio_id, id),
  unique (escritorio_id, pessoa_id, cliente_id)
);
create index contato_cliente_por_cliente on public.contato_cliente (escritorio_id, cliente_id) where arquivado_em is null;

-- 2. Canal --------------------------------------------------------------------------------

create table public.canal (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  nome text not null,
  conector text not null check (conector in ('whatsapp_web', 'whatsapp_cloud', 'gmail', 'graph', 'email_local')),
  -- Número em dígitos (com 55) ou endereço de e-mail.
  endereco text not null,
  modo text not null default 'compartilhado' check (modo in ('setor', 'compartilhado')),
  setores_atendidos text[] not null check (cardinality(setores_atendidos) >= 1),
  setor_entrada_id text not null default 'gestao_atendimento',
  -- Nulo: o padrão de A.12 (integrante, se houver integrante de Atendimento ativo; senão, menu).
  triagem text check (triagem in ('integrante', 'menu', 'manual')),
  quem_passa_pelo_menu text not null default 'por_contexto' check (quem_passa_pelo_menu in ('todos', 'desconhecidos', 'por_contexto')),
  fluxo_id text,
  -- Setor sem número próprio usa o principal (04, 3.1, regra 2).
  principal boolean not null default false,
  situacao text not null default 'nao_conectado' check (situacao in ('nao_conectado', 'conectando', 'aguardando_qr', 'conectado', 'caido', 'pausado', 'desligado')),
  situacao_desde timestamptz not null default now(),
  situacao_motivo text,
  alerta_queda_em timestamptz,
  -- Sinais 463 e 475 do WhatsApp: contatos novos parados até aqui; quem já conversa continua.
  restrito_ate timestamptz,
  restrito_codigo text,
  conectado_em timestamptz,
  -- Número novo: só receptivo até aqui (duas semanas; WHATSAPP.md, 3).
  aquecimento_ate timestamptz,
  -- Id do canal no fornecedor: nome da sessão no WAHA, `phone_number_id` na Meta, a caixa no e-mail.
  ref_externa text not null,
  -- Id da credencial no cofre (BE-E4A), escrito só pelo servidor; nunca o valor. Nulo: segredo do ambiente.
  segredo_ref text,
  -- Cursor da leitura de e-mail (historyId do Gmail, deltaLink do Graph).
  cursor_externo jsonb,
  -- Sessão recusada (número de outro escritório ou diferente do cadastro): o worker a encerra no gateway.
  sessao_a_encerrar boolean not null default false,
  proxima_leitura_em timestamptz,
  constraint canal_setor_unico check (modo = 'compartilhado' or cardinality(setores_atendidos) = 1),
  constraint canal_entrada_atendida check (modo = 'setor' or setor_entrada_id = any (setores_atendidos)),
  primary key (escritorio_id, id)
);
-- Um número (ou caixa) ligado uma vez só na plataforma: o webhook acha o canal por aqui.
-- Só vale para canal ligado (o conectar prova a posse): cadastrar o número de outro não o reserva.
create unique index canal_por_ref on public.canal (conector, ref_externa) where arquivado_em is null and situacao not in ('nao_conectado', 'desligado');
-- E o número em si, em qualquer escritório ou provedor, depois de provado (o celular leu o QR ou a
-- credencial é dele): `conectado_em` só nasce com a prova, então pedir para ligar não reserva nada.
create unique index canal_provado on public.canal (endereco) where arquivado_em is null and conectado_em is not null and situacao not in ('nao_conectado', 'desligado');
-- O mesmo número nunca nos dois provedores (WHATSAPP.md, resumo 7).
create unique index canal_por_endereco on public.canal (escritorio_id, endereco) where arquivado_em is null;
create unique index canal_principal on public.canal (escritorio_id, (conector in ('gmail', 'graph', 'email_local'))) where principal and arquivado_em is null;

create table public.aceite_risco_whatsapp (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  aceito_em timestamptz not null default now(),
  clausula_versao integer not null,
  clausula_hash text not null check (clausula_hash ~ '^[0-9a-f]{64}$'),
  usuario_id text not null,
  usuario_nome text not null,
  ip text,
  agente_navegador text,
  evento_id text,
  primary key (escritorio_id, id)
);
create index aceite_risco_recente on public.aceite_risco_whatsapp (escritorio_id, aceito_em desc);

-- Relógio do ritmo de envio de cada número. Uma linha por canal; só o worker mexe.
create table public.ritmo_canal (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  canal_id text not null,
  travado_ate timestamptz,
  travado_por text,
  -- Próxima mensagem iniciada pelo escritório (30 a 60 s entre elas, com pausa por bloco).
  proxima_iniciada_em timestamptz,
  no_bloco integer not null default 0,
  dia date,
  novos_no_dia integer not null default 0,
  primary key (escritorio_id, canal_id)
);

-- O contato visto de um número: o id de conversa lá fora e as datas que decidem janela e "contato novo".
create table public.contato_canal (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  canal_id text not null,
  chat_id text not null,
  identidade_id text not null,
  telefone text,
  nome_exibido text,
  primeira_entrada_em timestamptz,
  ultima_entrada_em timestamptz,
  primeira_saida_em timestamptz,
  ultima_saida_em timestamptz,
  primary key (escritorio_id, canal_id, chat_id)
);
create index contato_canal_por_identidade on public.contato_canal (escritorio_id, canal_id, identidade_id);

-- 3. Fluxo de atendimento -----------------------------------------------------------------

create table public.fluxo_atendimento (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  nome text not null,
  versao_publicada integer,
  primary key (escritorio_id, id)
);

create table public.fluxo_versao (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  fluxo_id text not null,
  versao integer not null check (versao >= 1),
  estado text not null check (estado in ('rascunho', 'publicado', 'arquivado')),
  definicao jsonb not null,
  hash text not null,
  editado_por text,
  publicado_por text,
  publicado_em timestamptz,
  primary key (escritorio_id, id),
  unique (escritorio_id, fluxo_id, versao)
);
create unique index fluxo_um_rascunho on public.fluxo_versao (escritorio_id, fluxo_id) where estado = 'rascunho';
create unique index fluxo_uma_publicada on public.fluxo_versao (escritorio_id, fluxo_id) where estado = 'publicado';

create or replace function public.versao_publicada_nao_muda() returns trigger
language plpgsql as $$
begin
  if old.estado <> 'rascunho' and (new.definicao is distinct from old.definicao or new.hash <> old.hash or new.versao <> old.versao or new.fluxo_id <> old.fluxo_id) then
    raise exception 'Versão publicada do fluxo não muda: edite o rascunho e publique de novo.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger publicada_nao_muda before update on public.fluxo_versao for each row execute function public.versao_publicada_nao_muda();

create table public.execucao_fluxo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  conversa_id text not null,
  canal_id text not null,
  fluxo_id text not null,
  versao integer not null,
  estado jsonb not null,
  lembrar_em timestamptz,
  lembrete_enviado_em timestamptz,
  expira_em timestamptz,
  resultado text check (resultado in ('roteado', 'pediu_pessoa', 'expirou', 'fim', 'fora_do_menu', 'interrompido')),
  bloco_final text,
  escolha text,
  setor_destino text,
  encerrado_em timestamptz,
  constraint execucao_encerrada check ((resultado is null) = (encerrado_em is null)),
  primary key (escritorio_id, id)
);
create unique index execucao_fluxo_ativa on public.execucao_fluxo (escritorio_id, conversa_id) where resultado is null;
create index execucao_fluxo_vence on public.execucao_fluxo (least(lembrar_em, expira_em)) where resultado is null;
create index execucao_fluxo_metricas on public.execucao_fluxo (escritorio_id, fluxo_id, criado_em desc);

-- Modelo de mensagem do escritório (régua e avisos). Na Cloud API, `nome_externo` é o modelo aprovado.
create table public.modelo_mensagem (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  -- O nome é da equipe; o assunto é o que o cliente lê no e-mail. Sem ele, vai o da categoria.
  nome text not null,
  assunto text,
  setor_id text not null,
  -- Redações equivalentes: o envio em lote alterna entre elas (WHATSAPP.md, 3, variação).
  textos text[] not null check (cardinality(textos) between 1 and 5),
  variaveis text[] not null default '{}',
  nome_externo text,
  -- Categoria do envio configurável (04, A.11): cartão, automático ou desligado para o integrante.
  categoria text,
  idioma text not null default 'pt_BR',
  primary key (escritorio_id, id)
);

-- 4. Conversa e mensagem ------------------------------------------------------------------

alter table public.conversa
  add column canal_id text,
  add column identidade_id text,
  add column assunto text,
  -- Fio do provedor de e-mail (threadId, conversationId).
  add column fio_externo text,
  add column no_fluxo boolean not null default false,
  add column origem_roteamento text check (origem_roteamento in ('menu', 'integrante', 'regra', 'pessoa')),
  add column escolha_cliente text,
  add column sugestao_integrante jsonb,
  add column aguardando_ate timestamptz,
  add column motivo_resolucao text,
  add column resolvida_em timestamptz,
  add column assumida_em timestamptz,
  add column cliente_inferido boolean not null default false;
alter table public.mensagem
  add column canal_id text,
  add column id_externo text,
  add column editada_em timestamptz,
  add column apagada_no_canal_em timestamptz;

-- A triagem (B3) grava a origem em `extras`; a coluna acompanha, para filtro e métrica.
create or replace function public.conversa_origem_da_triagem() returns trigger
language plpgsql as $$
begin
  if new.extras->>'origem_roteamento' in ('menu', 'integrante', 'regra', 'pessoa') and new.extras->>'origem_roteamento' is distinct from old.extras->>'origem_roteamento' then
    new.origem_roteamento := new.extras->>'origem_roteamento';
  end if;
  return new;
end $$;
create trigger origem_da_triagem before update of extras on public.conversa for each row execute function public.conversa_origem_da_triagem();

create index conversa_lista on public.conversa (escritorio_id, setor_id, ultima_mensagem_em desc, id desc) where arquivado_em is null;
create index conversa_recentes on public.conversa (escritorio_id, ultima_mensagem_em desc, id desc) where arquivado_em is null;
create index conversa_do_contato on public.conversa (escritorio_id, canal_id, identidade_id, ultima_mensagem_em desc) where canal_id is not null;
create index conversa_por_fio on public.conversa (escritorio_id, canal_id, fio_externo, ultima_mensagem_em desc) where fio_externo is not null;
create index conversa_do_responsavel on public.conversa (escritorio_id, responsavel_id, ultima_mensagem_em desc) where responsavel_id is not null and arquivado_em is null;
create index conversa_seguinte on public.conversa (escritorio_id, conversa_anterior_id) where conversa_anterior_id is not null;
create index conversa_do_lead on public.conversa (escritorio_id, lead_id) where lead_id is not null;
create index conversa_da_pessoa on public.conversa (escritorio_id, pessoa_id) where pessoa_id is not null;
create index conversa_da_tarefa on public.conversa (escritorio_id, tarefa_id) where tarefa_id is not null;
create index documento_da_mensagem on public.documento (escritorio_id, mensagem_id) where mensagem_id is not null;
create index conversa_aguardando on public.conversa (aguardando_ate) where aguardando_ate is not null;
create index mensagem_da_conversa on public.mensagem (escritorio_id, conversa_id, criado_em desc, id desc);
-- A mesma mensagem do provedor nunca entra duas vezes, venha por que evento vier.
create unique index mensagem_externa on public.mensagem (escritorio_id, canal_id, id_externo) where id_externo is not null;
create index lead_lista on public.lead (escritorio_id, etapa, criado_em desc, id desc) where arquivado_em is null;

-- A restauração da demonstração apaga o escritório inteiro, em cascata. Só ela passa por estes gatilhos.
create trigger nunca_apagar before delete on public.mensagem for each row when (not heild.em_restauracao())
  execute function public.recusar_operacao('mensagem do CRM nunca se apaga (decisão do dono)');
create trigger nunca_apagar before delete on public.conversa for each row when (not heild.em_restauracao())
  execute function public.recusar_operacao('conversa do CRM nunca se apaga (04, 4.4)');

-- O que foi dito não se reescreve: corpo, direção, autor e data ficam como nasceram. A edição feita no
-- aparelho entra só pelo CRM (a marca leva o id da mensagem), e o texto anterior vai para uma tabela em
-- que só se insere. Mudar de conversa também é só do CRM. A marca `heild.mensagem_do_crm` protege contra
-- engano de código, não contra quem tem a credencial do banco: qualquer SQL consegue ligá-la.
create table public.mensagem_versao (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id bigint generated always as identity,
  mensagem_id text not null,
  corpo text,
  valeu_ate timestamptz not null default clock_timestamp(),
  primary key (escritorio_id, id)
);
create index mensagem_versao_da_mensagem on public.mensagem_versao (escritorio_id, mensagem_id, id);

create or replace function public.mensagem_nao_se_reescreve() returns trigger
language plpgsql as $$
declare
  do_crm boolean := current_setting('heild.mensagem_do_crm', true) is not distinct from new.id;
  chave text;
begin
  if row(new.id, new.escritorio_id, new.direcao, new.autor_tipo, new.autor_id, new.criado_em) is distinct from row(old.id, old.escritorio_id, old.direcao, old.autor_tipo, old.autor_id, old.criado_em) then
    raise exception 'mensagem do CRM não muda de autor, direção nem data' using errcode = 'restrict_violation';
  end if;
  if new.corpo is distinct from old.corpo then
    if not do_crm then raise exception 'o texto de uma mensagem do CRM não se reescreve' using errcode = 'restrict_violation'; end if;
    insert into public.mensagem_versao (escritorio_id, mensagem_id, corpo) values (old.escritorio_id, old.id, old.corpo);
  end if;
  if new.conversa_id is distinct from old.conversa_id and not do_crm then
    raise exception 'mensagem só muda de conversa pela ferramenta mensagem.mover' using errcode = 'restrict_violation';
  end if;
  -- O que saiu, quem falou e quem aprovou: nem o CRM muda depois.
  foreach chave in array array['anexos', 'quem_fala', 'aprovada_por', 'categoria', 'modo', 'modelo', 'natureza', 'em_lote', 'assunto', 'responde_a', 'cliente_id', 'cliente_certo', 'identidade_id', 'registro'] loop
    if new.extras->chave is distinct from old.extras->chave then
      raise exception 'a mensagem do CRM não muda de % depois de gravada', chave using errcode = 'restrict_violation';
    end if;
  end loop;
  -- Por onde saiu, o que o áudio diz e quem provou o remetente: só pelo CRM.
  if not do_crm and (row(new.canal_id, new.id_externo, new.transcricao) is distinct from row(old.canal_id, old.id_externo, old.transcricao)
    or row(new.extras->'remetente_nao_confirmado', new.extras->'remetente_motivo', new.extras->'remetente_confirmado', new.extras->'conversa_em_duvida', new.extras->'cliente_anterior_id') is distinct from row(old.extras->'remetente_nao_confirmado', old.extras->'remetente_motivo', old.extras->'remetente_confirmado', old.extras->'conversa_em_duvida', old.extras->'cliente_anterior_id')) then
    raise exception 'canal, transcrição e remetente de uma mensagem só mudam pelas ferramentas do CRM' using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger nao_se_reescreve before update on public.mensagem for each row execute function public.mensagem_nao_se_reescreve();

-- O anexo de um e-mail sem prova de quem mandou não vira documento do cliente, por ferramenta nenhuma, até uma
-- pessoa confirmar o remetente (conversa.confirmar_remetente). Também não se solta da mensagem, nem ainda sem
-- cliente: senão bastaria soltar e, depois, pôr o cliente. `security definer`: a regra não depende de quem
-- chama enxergar a mensagem.
create or replace function public.documento_de_remetente_provado() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  soltou boolean := tg_op = 'UPDATE' and new.mensagem_id is distinct from old.mensagem_id;
begin
  if tg_op = 'UPDATE' and not soltou and new.cliente_id is not distinct from old.cliente_id then return new; end if;
  if exists (
    select 1 from public.mensagem m where m.escritorio_id = new.escritorio_id
      and ((new.cliente_id is not null and m.id = new.mensagem_id) or (soltou and m.id = old.mensagem_id))
      and m.extras ? 'remetente_nao_confirmado' and not m.extras ? 'remetente_confirmado'
  ) then
    raise exception 'o remetente do e-mail não foi confirmado: o anexo não entra no cliente nem se solta da mensagem' using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
revoke all on function public.documento_de_remetente_provado() from public;
create trigger remetente_provado before insert or update of cliente_id, mensagem_id on public.documento for each row execute function public.documento_de_remetente_provado();

-- 5. Entrada e saída ----------------------------------------------------------------------

-- O que chegou, como chegou (C5): gravado antes de processar; repetido conta e não entra.
create table public.webhook_recebido (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id bigint generated always as identity,
  recebido_em timestamptz not null default now(),
  canal_id text not null,
  conector text not null,
  id_externo text not null,
  tipo text not null,
  -- O que precisa entrar em ordem: o contato (ou o fio de e-mail) deste canal.
  chave_ordem text not null,
  ocorrido_em timestamptz not null,
  conteudo jsonb not null,
  repeticoes integer not null default 0,
  situacao text not null default 'pendente' check (situacao in ('pendente', 'processado', 'ignorado', 'falhou')),
  motivo text,
  tentativas integer not null default 0,
  processar_em timestamptz not null default now(),
  processado_em timestamptz,
  primary key (escritorio_id, id),
  unique (escritorio_id, canal_id, id_externo)
);
create index webhook_pendente on public.webhook_recebido (processar_em) where situacao = 'pendente';
create index webhook_em_ordem on public.webhook_recebido (escritorio_id, canal_id, chave_ordem, ocorrido_em, id) where situacao = 'pendente';

-- A caixa de saída: nasce por gatilho na mesma transação da mensagem. Só o CRM manda: ele confere
-- texto, descadastro, ritmo e quem fala, e marca a transação com o id da mensagem. Saída gravada por
-- outro caminho numa conversa ligada a um canal é recusada, para não ficar muda nem sair sem regra.
create table public.entrega_mensagem (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  mensagem_id text not null,
  criado_em timestamptz not null default now(),
  canal_id text not null,
  conversa_id text not null,
  -- `resposta`: a quem está conversando. `iniciada`: o escritório puxa a conversa (opt-out, ritmo e teto valem).
  natureza text not null default 'iniciada' check (natureza in ('resposta', 'iniciada')),
  em_lote boolean not null default false,
  estado text not null default 'na_fila' check (estado in ('na_fila', 'enviando', 'enviada', 'falhou', 'em_duvida')),
  sair_em timestamptz not null default now(),
  tentativas integer not null default 0,
  -- Vezes em que o fornecedor pediu para esperar: não gastam tentativa, mas têm limite.
  esperas_do_limite integer not null default 0,
  limite_desde timestamptz,
  -- Quem escreveu já soube que ela espera: um aviso só, mesmo que o número caia e volte no meio.
  limite_avisado_em timestamptz,
  enviando_desde timestamptz,
  erro_codigo text,
  erro_mensagem text,
  -- Cancelada pelo banco (cliente arquivado ou fundido): o worker ainda deve o aviso a quem escreveu.
  avisar_cancelada boolean not null default false,
  -- O cliente saiu com ela a caminho do fornecedor: se não tiver saído, não volta a sair, nem com ele de volta.
  cancelada_em timestamptz,
  primary key (escritorio_id, mensagem_id)
);
create index entrega_na_fila on public.entrega_mensagem (escritorio_id, canal_id, sair_em) where estado = 'na_fila';
-- A vez de cada conversa: nada passa na frente do que ainda não saiu.
create index entrega_da_conversa on public.entrega_mensagem (escritorio_id, conversa_id, criado_em) where estado in ('na_fila', 'enviando');
create index entrega_que_falhou on public.entrega_mensagem (escritorio_id, canal_id, criado_em) where estado = 'falhou';
create index entrega_a_avisar on public.entrega_mensagem (escritorio_id, mensagem_id) where avisar_cancelada;
create index entrega_presa on public.entrega_mensagem (enviando_desde) where estado in ('enviando', 'em_duvida');

create or replace function public.mensagem_para_a_caixa_de_saida() returns trigger
language plpgsql as $$
declare c record;
begin
  select canal_id into c from public.conversa where escritorio_id = new.escritorio_id and id = new.conversa_id;
  -- Sem conversa, ninguém a veria: nem a nota interna fica órfã.
  if not found then raise exception 'a conversa desta mensagem não existe' using errcode = 'restrict_violation'; end if;
  if new.direcao = 'nota_interna' then return new; end if;
  if c.canal_id is null then return new; end if;
  if current_setting('heild.mensagem_do_crm', true) is distinct from new.id then
    -- Nem a que diz já ter saído, nem a que diz ter chegado: o histórico com o cliente é só o que o canal provou.
    raise exception 'mensagem ao cliente só sai pelas ferramentas do CRM' using errcode = 'restrict_violation';
  end if;
  if new.direcao <> 'saida' or new.canal not in ('whatsapp', 'email') or new.status_entrega is not null or new.origem_externa then return new; end if;
  insert into public.entrega_mensagem (escritorio_id, mensagem_id, criado_em, canal_id, conversa_id, natureza, em_lote, sair_em)
  values (new.escritorio_id, new.id, new.criado_em, coalesce(new.canal_id, c.canal_id), new.conversa_id,
          case when new.extras->>'natureza' = 'resposta' then 'resposta' else 'iniciada' end,
          coalesce((new.extras->>'em_lote')::boolean, false),
          coalesce((new.extras->>'sair_em')::timestamptz, now()));
  return new;
end $$;
create trigger caixa_de_saida after insert on public.mensagem for each row execute function public.mensagem_para_a_caixa_de_saida();

-- O cliente saiu, arquivado ou fundido noutro, por qualquer caminho (ferramenta, tela, sincronização). O que
-- estava na fila ou agendado para ele é cancelado aqui, na mesma transação: desarquivar não solta mensagem
-- velha. Fundido, os contatos e as conversas seguem com o cliente que fica; o contato de um cliente ativo
-- não pode ficar preso ao cadastro arquivado.
create or replace function public.cliente_saiu() returns trigger
language plpgsql as $$
declare
  fundiu boolean := old.fundido_em is null and new.fundido_em is not null;
begin
  if fundiu then
    insert into public.contato_cliente (escritorio_id, pessoa_id, cliente_id, papel, assuntos, principal)
    select k.escritorio_id, k.pessoa_id, new.fundido_em, k.papel, k.assuntos,
      k.principal and not exists (select 1 from public.contato_cliente p where p.escritorio_id = k.escritorio_id and p.cliente_id = new.fundido_em and p.principal and p.arquivado_em is null)
    from public.contato_cliente k where k.escritorio_id = new.escritorio_id and k.cliente_id = new.id and k.arquivado_em is null
    -- O contato que alguém tinha tirado do cliente que fica continua tirado: quem decidiu foi uma pessoa.
    on conflict (escritorio_id, pessoa_id, cliente_id) do nothing;
    update public.contato_cliente set arquivado_em = now() where escritorio_id = new.escritorio_id and cliente_id = new.id and arquivado_em is null;
  elsif not (old.arquivado_em is null and new.arquivado_em is not null) then
    return new;
  end if;
  with paradas as (
    update public.entrega_mensagem e set cancelada_em = now(),
      -- A que já está com o fornecedor pode ter saído: só se marca, e quem confere não a repete.
      estado = case when e.estado = 'na_fila' then 'falhou' else e.estado end, avisar_cancelada = e.estado = 'na_fila',
      erro_codigo = case when e.estado <> 'na_fila' then e.erro_codigo when fundiu then 'CLIENTE_FUNDIDO' else 'CLIENTE_ARQUIVADO' end,
      erro_mensagem = case when e.estado <> 'na_fila' then e.erro_mensagem when fundiu then 'O cadastro deste cliente foi fundido em outro antes de a mensagem sair, e ela foi cancelada. Confira o texto e mande de novo.'
        else 'O cliente foi arquivado antes de a mensagem sair, e ela foi cancelada. Se ele ainda precisa saber, escreva de novo na conversa.' end
    from public.conversa c, public.mensagem m
    where c.escritorio_id = new.escritorio_id and e.escritorio_id = c.escritorio_id and e.conversa_id = c.id and e.estado in ('na_fila', 'enviando', 'em_duvida')
      and m.escritorio_id = e.escritorio_id and m.id = e.mensagem_id and m.criado_em = e.criado_em
      -- A conversa sem cliente, de quem só responde por clientes arquivados, segue a mesma regra.
      -- Quem funde pode ter levado a conversa antes: a mensagem ainda diz para quem foi escrita.
      and (c.cliente_id = new.id or (fundiu and m.extras->>'cliente_id' = new.id) or (c.cliente_id is null
        and exists (select 1 from public.contato_cliente k where k.escritorio_id = c.escritorio_id and k.pessoa_id = c.pessoa_id and k.cliente_id = new.id and k.arquivado_em is null)
        and not exists (select 1 from public.contato_cliente k join public.cliente a on a.escritorio_id = k.escritorio_id and a.id = k.cliente_id where k.escritorio_id = c.escritorio_id and k.pessoa_id = c.pessoa_id and k.arquivado_em is null and a.arquivado_em is null)))
    returning e.escritorio_id, e.mensagem_id, e.estado)
  update public.mensagem m set status_entrega = 'falhou' from paradas p where m.escritorio_id = p.escritorio_id and m.id = p.mensagem_id and p.estado = 'falhou';
  if fundiu then update public.conversa set cliente_id = new.fundido_em where escritorio_id = new.escritorio_id and cliente_id = new.id; end if;
  return new;
end $$;
create trigger saiu after update of arquivado_em, fundido_em on public.cliente for each row execute function public.cliente_saiu();

-- RLS, papéis e versão das tabelas novas --------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['contato_cliente', 'canal', 'aceite_risco_whatsapp', 'ritmo_canal', 'contato_canal', 'fluxo_atendimento', 'fluxo_versao', 'execucao_fluxo', 'modelo_mensagem', 'webhook_recebido', 'entrega_mensagem', 'mensagem_versao'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    if t in ('aceite_risco_whatsapp', 'mensagem_versao') then
      execute format('grant select, insert on public.%I to api_executor', t);
      execute format('create trigger so_insercao before update or delete on public.%I for each row when (not heild.em_restauracao()) execute function public.recusar_operacao(%L)', t, 'registro que só se insere: aceite de risco e versão de mensagem não se desfazem');
    else
      execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
      execute format('grant select, insert, update on public.%I to api_executor', t);
    end if;
  end loop;
  -- Nenhuma entra na cauda de mudanças (SSE e sincronização): a tela lê todas por ferramenta, com o corte
  -- de setor e carteira. O que ela sincroniza (`conversa`, `mensagem`, `lead`) já tem o gatilho.
  foreach t in array array['contato_cliente', 'canal', 'fluxo_atendimento', 'fluxo_versao', 'execucao_fluxo', 'modelo_mensagem'] loop
    execute format('create trigger tocar before update on public.%I for each row execute function public.tocar_atualizado_em()', t);
  end loop;
end $$;
-- As sequências também: nem todo banco chega aqui com o padrão do Supabase já desligado.
revoke all on sequence public.webhook_recebido_id_seq, public.mensagem_versao_id_seq from anon, authenticated;

-- 6. O que atravessa escritórios ----------------------------------------------------------
-- O webhook chega sem sessão e o worker cuida de todos os escritórios: estas funções devolvem só
-- ids (nunca conteúdo); o trabalho em si roda sob a RLS do escritório.

create or replace function heild_interno.crm_endereco_em_uso(p_endereco text, p_canal_id text) returns boolean
  language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.canal c where c.endereco = p_endereco and c.id <> p_canal_id and c.arquivado_em is null and c.conectado_em is not null and c.situacao not in ('nao_conectado', 'desligado'))
$$;
create or replace function heild_interno.crm_canal_por_ref(p_conector text, p_ref text)
returns table (escritorio_id text, canal_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.canal c where c.conector = p_conector and c.ref_externa = p_ref and c.arquivado_em is null and c.situacao not in ('nao_conectado', 'desligado')
    -- No número oficial, a referência é digitada: antes de o fornecedor provar de quem é, nada entra por ela.
    and (c.conector <> 'whatsapp_cloud' or c.conectado_em is not null) limit 1
$$;

create or replace function heild_interno.crm_entradas_pendentes(p_limite integer)
returns table (escritorio_id text, canal_id text, chave_ordem text)
language sql stable security definer set search_path = public as $$
  -- Só a primeira de cada chave: a que espera não esconde as outras. A mensagem que já foi tentada num
  -- número ainda sem prova sai da fila até a prova chegar, para não tomar a vez de quem pode entrar.
  select w.escritorio_id, w.canal_id, w.chave_ordem from public.webhook_recebido w
  join public.canal c on c.escritorio_id = w.escritorio_id and c.id = w.canal_id
  where w.situacao = 'pendente' and w.processar_em <= now() and c.arquivado_em is null
    and not (c.conector = 'whatsapp_web' and w.tipo = 'message' and w.tentativas > 0 and c.situacao not in ('nao_conectado', 'desligado') and (c.conectado_em is null or c.situacao in ('conectando', 'aguardando_qr')))
    and not exists (
      select 1 from public.webhook_recebido a where a.escritorio_id = w.escritorio_id and a.canal_id = w.canal_id and a.chave_ordem = w.chave_ordem and a.situacao = 'pendente' and (a.ocorrido_em, a.id) < (w.ocorrido_em, w.id))
  order by w.processar_em limit p_limite
$$;

create or replace function heild_interno.crm_canais_com_saida(p_limite integer)
returns table (escritorio_id text, canal_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.canal c
  left join public.ritmo_canal r on r.escritorio_id = c.escritorio_id and r.canal_id = c.id
  where c.arquivado_em is null and c.situacao = 'conectado' and (r.travado_ate is null or r.travado_ate < now())
    and exists (select 1 from public.entrega_mensagem e where e.escritorio_id = c.escritorio_id and e.canal_id = c.id and e.estado = 'na_fila' and e.sair_em <= now())
  limit p_limite
$$;

create or replace function heild_interno.crm_entregas_presas(p_limite integer)
returns table (escritorio_id text, mensagem_id text)
language sql stable security definer set search_path = public as $$
  select e.escritorio_id, e.mensagem_id from public.entrega_mensagem e
  where (e.estado = 'enviando' and e.enviando_desde < now() - interval '3 minutes') or (e.estado = 'em_duvida' and e.enviando_desde < now() - interval '15 minutes')
  order by e.enviando_desde limit p_limite
$$;

create or replace function heild_interno.crm_canceladas_a_avisar(p_limite integer)
returns table (escritorio_id text, mensagem_id text)
language sql stable security definer set search_path = public as $$
  select e.escritorio_id, e.mensagem_id from public.entrega_mensagem e where e.avisar_cancelada limit p_limite
$$;

create or replace function heild_interno.crm_fluxos_vencidos(p_limite integer)
returns table (escritorio_id text, execucao_id text)
language sql stable security definer set search_path = public as $$
  select x.escritorio_id, x.id from public.execucao_fluxo x
  where x.resultado is null and least(x.lembrar_em, x.expira_em) <= now()
    and exists (select 1 from public.conversa c where c.escritorio_id = x.escritorio_id and c.id = x.conversa_id and c.arquivado_em is null) order by least(x.lembrar_em, x.expira_em) limit p_limite
$$;

create or replace function heild_interno.crm_aguardando_vencidas(p_limite integer)
returns table (escritorio_id text, conversa_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.conversa c where c.aguardando_ate <= now() and c.arquivado_em is null order by c.aguardando_ate limit p_limite
$$;

create or replace function heild_interno.crm_canais(p_conectores text[])
returns table (escritorio_id text, canal_id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.canal c
  where c.arquivado_em is null and c.conector = any (p_conectores) and (c.situacao in ('conectando', 'aguardando_qr', 'conectado', 'caido') or c.sessao_a_encerrar)
    and (c.proxima_leitura_em is null or c.proxima_leitura_em <= now())
  order by c.proxima_leitura_em nulls first limit 500
$$;

do $$
declare f text;
begin
  foreach f in array array['crm_canal_por_ref(text, text)', 'crm_endereco_em_uso(text, text)', 'crm_entradas_pendentes(integer)', 'crm_canais_com_saida(integer)', 'crm_entregas_presas(integer)', 'crm_canceladas_a_avisar(integer)', 'crm_fluxos_vencidos(integer)', 'crm_aguardando_vencidas(integer)', 'crm_canais(text[])'] loop
    execute format('revoke all on function heild_interno.%s from public', f);
    execute format('grant execute on function heild_interno.%s to api_executor', f);
  end loop;
end $$;
