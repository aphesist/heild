-- E7-B · Financeiro do escritório no servidor (subplano 09; docs/backend/entregas/BE-E7B.md).
-- Por cima das migrações anteriores, sem editá-las. Só para o Postgres local e o projeto do backend:
-- NÃO aplicar no projeto do wireframe (HEILD-PROD), que grava pelo navegador.
--
--   1. Colunas novas nas tabelas da S07 (as antigas seguem em numeric(14,2), em reais).
--   2. Tabelas novas, sempre em centavos inteiros (numeric(14,0)) com a moeda explícita.
--   3. Invariantes do dinheiro no banco: mês fechado não muda, extrato não muda, conta aprovada
--      não muda de valor nem de beneficiário, quem deu a primeira aprovação não dá a segunda.
--   4. Webhook sem sessão: a função que acha a conexão pelo endereço secreto.
--   5. Índices das consultas novas.

-- 1. Colunas novas ------------------------------------------------------------------------

alter table public.politica_financeira
  add column segregacao_contas_pagar boolean not null default true,
  -- A régua só age sozinha depois de aprovada uma vez (09, 5.2). Nulo: nada sai.
  add column regua_aprovada_em timestamptz,
  add column regua_aprovada_por text;

alter table public.cobranca
  add column moeda text not null default 'BRL' check (moeda = 'BRL'),
  add column contrato_id text,
  add column valor_pago numeric(14,2) not null default 0 check (valor_pago >= 0),
  add column solicitada_por text,
  -- A contestação do cliente, para o app dele e a lista da gestão: { em, motivo, resposta?, valor? }. Só a gestão a encerra.
  add column contestacao jsonb,
  -- A cobrança que ficou no lugar desta (substituição ou acordo): quem se cobra é ela, e pagamento desta segue para ela.
  add column sucessora_id text;

-- 13º no ano em que o cliente entrou: inteiro (padrão, como sempre foi) ou por avos, por escolha no contrato.
alter table public.contrato_honorarios
  add column decimo_na_entrada text not null default 'integral' check (decimo_na_entrada in ('proporcional','integral'));

alter table public.parcela
  add column valor_pago numeric(14,2) not null default 0 check (valor_pago >= 0);

alter table public.recebimento
  add column moeda text not null default 'BRL' check (moeda = 'BRL'),
  -- O id do crédito na fonte, com o provedor na frente: o mesmo dinheiro nunca entra duas vezes.
  add column id_externo text,
  -- Os ids como a fonte escreve (do pagamento no provedor e o endToEndId do Pix): são eles que aparecem no extrato.
  add column id_fonte text,
  add column e2e_id text,
  add column cliente_id text,
  add column conexao_id text,
  add column emissao_id text,
  add column lancamento_id text,
  -- O que passou do devido (com juros e multa): fica à vista, para devolver ou abater.
  add column excedente numeric(14,2) not null default 0 check (excedente >= 0),
  -- Por onde o dinheiro entrou: pelo boleto ou Pix do provedor, ou por fora dele (TED, Pix na conta, dinheiro). Nulo: baixa antiga, sem a informação.
  add column entrou_por text check (entrou_por in ('provedor','fora')),
  -- O provedor avisou um pagamento que pode ser o desta baixa manual: enquanto uma pessoa não responde, ele não conta no caixa.
  add column talvez_igual_a text,
  -- O que sobrou de outro recebimento e virou crédito do cliente: abate-se ou devolve-se sozinho. O dinheiro é o do recebimento de origem, e só ele soma no caixa.
  add column parte_de text,
  -- Do crédito deste recebimento, quanto só existia por uma marca em dinheiro que o provedor desfez: não abate nem se devolve até a gestão decidir.
  add column credito_retido numeric(14,2) not null default 0 check (credito_retido >= 0),
  -- O que a gestão disse que nunca entrou já saiu de `valor`. Aqui fica quanto foi, porque o mês em que contou não muda.
  add column nao_entrou numeric(14,2) not null default 0 check (nao_entrou >= 0),
  -- No registro próprio de cada decisão dessas (arquivado, preso ao recebimento por `parte_de`): o dia em que saiu do caixa. Não é estorno, e ninguém o devolveu.
  add column nao_entrou_em date,
  -- Quanto saiu no estorno, quando não foi tudo: o que tinha sobrado já havia sido devolvido antes. Nulo: o valor inteiro.
  add column valor_estornado numeric(14,2) check (valor_estornado > 0),
  -- Mês em que o dinheiro conta no caixa: o de `pago_em`, ou o primeiro aberto depois dele.
  add column competencia_caixa text,
  add column estornado_em date,
  add column motivo text;
-- O mês do caixa que espera a resposta (`talvez_igual_a`): é por aqui que o fechamento acha as pendências.
alter table public.recebimento add column a_confirmar_em text
  generated always as (case when talvez_igual_a is not null and arquivado_em is null then competencia_caixa end) stored;

alter table public.recebimento add constraint parte_do_recebimento foreign key (escritorio_id, parte_de) references public.recebimento (escritorio_id, id);
alter table public.recebimento add constraint nao_entrou_a_parte check (nao_entrou_em is null or (parte_de is not null and arquivado_em is not null and cobranca_id is null));
alter table public.recebimento add constraint parte_sem_dinheiro_proprio check (parte_de is null or (id_externo is null and lancamento_id is null and talvez_igual_a is null and tarifa = 0));

alter table public.nota_servico_escritorio
  add column moeda text not null default 'BRL' check (moeda = 'BRL'),
  -- Chave natural da emissão (cobrança e serviço): nunca duas notas para o mesmo pedido.
  add column chave_emissao text,
  add column emissao text check (emissao in ('pendente','emitindo','emitida','rejeitada','em_duvida','cancelando','cancelada')),
  add column id_externo text,
  add column tentativas integer not null default 0;

alter table public.lancamento add column id_externo text;

alter table public.conta_pagar
  add column moeda text not null default 'BRL' check (moeda = 'BRL'),
  add column criado_por_id text,
  add column primeiro_aprovador_id text,
  add column aprovado_em timestamptz,
  add column hash_duplicidade text,
  -- O nome do fornecedor, sem acento nem pontuação: com o documento e a janela de dias, acha as contas que somam para a alçada.
  add column grupo_alcada text,
  -- A raiz do CNPJ (matriz e filial são o mesmo fornecedor) ou o CPF. Quem preenche é o gatilho.
  add column fornecedor_raiz text,
  add column pago_em date,
  add column lancamento_id text,
  -- O mês fechado de que a conta é, enquanto uma pessoa não diz em que mês ela fica.
  add column competencia_fechada text check (competencia_fechada ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  add constraint conta_pagar_dois_aprovadores check (primeiro_aprovador_id is null or aprovador_id is null or primeiro_aprovador_id <> aprovador_id);

-- O retrato dos números no fechamento: o que o mês fechado diz não depende de cálculo novo.
alter table public.fechamento_financeiro
  add column retrato jsonb,
  add column fechado_por_id text;

-- 2. Tabelas novas ------------------------------------------------------------------------

-- Conta de cobrança do escritório num provedor. Nunca guarda segredo: a chave mora no cofre
-- (E4-A), ligada por `conexao_ref`; do webhook só fica o hash do segredo combinado.
create table public.conexao_cobranca (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  provedor text not null check (provedor in ('asaas','efi','inter')),
  nome text not null,
  ambiente text not null check (ambiente in ('teste','producao')),
  situacao text not null default 'teste_pendente' check (situacao in ('teste_pendente','ativa','pausada','desligada')),
  configuracao jsonb not null default '{}',
  conta_bancaria_id text,
  -- A conexão correspondente na estrutura de conectores (E4-A).
  conexao_ref text,
  webhook_endereco text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  webhook_segredo_hash text check (webhook_segredo_hash ~ '^[0-9a-f]{64}$'),
  primary key (escritorio_id, id)
);

-- Pedido de emissão no provedor (boleto e Pix de uma parcela). `chave` é a referência que vai ao
-- provedor: a mesma chave nunca vira duas cobranças, nem com queda no meio.
create table public.emissao_cobranca (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  cobranca_id text not null,
  parcela_id text not null,
  cliente_id text not null,
  conexao_id text,
  chave text not null check (chave ~ '^[a-z0-9]{26,35}$'),
  via integer not null default 1 check (via > 0),
  meio text not null,
  valor_centavos numeric(14,0) not null check (valor_centavos > 0),
  moeda text not null default 'BRL' check (moeda = 'BRL'),
  vencimento date not null,
  situacao text not null default 'pendente' check (situacao in ('pendente','emitindo','em_duvida','emitida','falhou','cancelar','cancelada','paga')),
  id_externo text,
  nosso_numero text,
  linha_digitavel text,
  pix_copia_cola text,
  url text,
  erro_codigo text,
  erro text,
  tentativas integer not null default 0,
  emitida_em timestamptz,
  -- Há uma chamada de emissão no ar desde este instante. Nulo: ninguém está falando com o provedor.
  reivindicada_em timestamptz,
  -- Desde quando espera o cancelamento no provedor: depois de algumas horas, uma pessoa é avisada.
  cancelar_desde timestamptz,
  primary key (escritorio_id, id)
);

-- Caixa de entrada dos webhooks: o que chegou, como chegou, antes de processar.
create table public.evento_provedor (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  conexao_id text not null,
  id_externo text not null,
  tipo text not null,
  corpo jsonb not null,
  vezes integer not null default 1,
  situacao text not null default 'recebido' check (situacao in ('recebido','processado','ignorado','falhou')),
  resultado text,
  processado_em timestamptz,
  -- O pagamento que este aviso marcou (ou desmarcou) como recebido em dinheiro. Coluna, e não `extras`: com RLS, índice sobre `->>` não é usado.
  marca_de text,
  primary key (escritorio_id, id)
);

-- Item do lote de faturamento: o que cada cliente vai pagar, como a pessoa viu e aprovou.
create table public.lote_item (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  lote_id text not null,
  cliente_id text not null,
  contrato_id text,
  vencimento date,
  meio text,
  linhas jsonb not null default '[]',
  valor_centavos numeric(14,0) not null default 0 check (valor_centavos >= 0),
  moeda text not null default 'BRL' check (moeda = 'BRL'),
  situacao text not null check (situacao in ('incluido','excecao','emitido')),
  motivo text,
  cobranca_id text,
  primary key (escritorio_id, id)
);

-- Passo da régua dado para uma cobrança: cada passo sai uma vez por vencimento.
create table public.passo_regua (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  cobranca_id text not null,
  cliente_id text not null,
  passo text not null,
  dias integer not null,
  vencimento date not null,
  -- `enviado` saiu ao cliente pela régua. `avisado` é o passo que só avisa a gestão. `a_escrever`: a gestão foi avisada, o cliente não;
  -- uma pessoa escreve (`escrito`) ou dispensa (`dispensado`). O texto que devia sair fica em `extras`.
  situacao text not null check (situacao in ('enviado','cartao','avisado','a_escrever','escrito','dispensado','sem_conversa','desligado','recusado','cancelado','expirado')),
  cartao_id text,
  mensagem_id text,
  primary key (escritorio_id, id)
);

-- Pausa da régua: cada uma tem dono e motivo, e soltar uma não solta as outras. `marca` vale para o cliente inteiro, inclusive para a
-- cobrança que nascer depois; `informado` e `pessoa`, para a cobrança. `cobranca.regua_pausada_ate` é só o resumo que a tela mostra.
create table public.pausa_regua (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  cliente_id text not null,
  cobranca_id text not null,
  dono text not null check (dono in ('marca','informado','contestada','pessoa')),
  motivo text not null,
  -- O pagamento no provedor (marca) ou o recebimento informado.
  ref text,
  ate date not null,
  encerrada_em timestamptz,
  encerrada_por text,
  primary key (escritorio_id, id)
);

-- Numeração sem buraco nem repetição (a linha travada serializa quem numera).
create table public.numerador (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  ultimo integer not null default 0 check (ultimo >= 0),
  primary key (escritorio_id, id)
);

-- Orçamento (FIN-007): montado e desligado até haver meses fechados (09, 13.5).
create table public.orcamento (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  ano integer not null check (ano between 2000 and 2200),
  versao integer not null default 1,
  situacao text not null default 'rascunho' check (situacao in ('rascunho','aprovado','revisado')),
  premissas text,
  primary key (escritorio_id, id)
);
create table public.orcamento_linha (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  orcamento_id text not null,
  competencia text not null check (competencia ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  categoria text not null,
  centro_custo_id text,
  valor_centavos numeric(14,0) not null check (valor_centavos >= 0),
  moeda text not null default 'BRL' check (moeda = 'BRL'),
  primary key (escritorio_id, id)
);

-- Custo variável por cliente (GES-010): absorver ou repassar na próxima fatura.
create table public.repasse_custo (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  arquivado_em timestamptz,
  ordem double precision,
  extras jsonb,
  cliente_id text not null,
  competencia text not null check (competencia ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  origem text not null,
  descricao text not null,
  valor_centavos numeric(14,0) not null check (valor_centavos > 0),
  moeda text not null default 'BRL' check (moeda = 'BRL'),
  decisao text not null default 'pendente' check (decisao in ('pendente','absorver','repassar')),
  decidido_por text,
  avulso_id text,
  primary key (escritorio_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['conexao_cobranca','emissao_cobranca','evento_provedor','lote_item','passo_regua','pausa_regua','numerador','orcamento','orcamento_linha','repasse_custo'] loop
    execute format('alter table public.%I add column versao_linha bigint not null default nextval(''public.versao_linha'')', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select using (escritorio_id = public.escritorio_atual())', t || '_ler', t);
    execute format('create policy %I on public.%I for insert with check (escritorio_id = public.escritorio_atual())', t || '_inserir', t);
    execute format('create policy %I on public.%I for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual())', t || '_atualizar', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('revoke delete, truncate on public.%I from api_executor', t);
    execute format('grant select, insert, update on public.%I to api_executor', t);
    execute format('create trigger tocar before update on public.%I for each row execute function public.tocar_atualizado_em()', t);
    execute format('create trigger versao_linha before update on public.%I for each row execute function public.marcar_versao()', t);
    execute format('create trigger nunca_apagar before delete on public.%I for each row when (not heild.em_restauracao()) execute function public.recusar_operacao(''nada se apaga no financeiro (09, 3.3)'')', t);
    execute format('create index %I on public.%I (escritorio_id, versao_linha)', t || '_versao_linha', t);
  end loop;
end $$;

-- 3. Invariantes ---------------------------------------------------------------------------

-- O mês fechado e quem grava nele disputam a mesma trava: fechar espera quem está gravando, e
-- quem grava depois já vê o mês fechado.
create or replace function public.mes_financeiro_fechado(esc text, comp text) returns boolean
language plpgsql volatile as $$
begin
  if comp is null then return false; end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('mes_financeiro|' || esc || '|' || comp, 0));
  return exists (select 1 from public.fechamento_financeiro f where f.escritorio_id = esc and f.competencia = comp and f.situacao = 'fechado');
end $$;

create or replace function public.recusar_mes_fechado(comp text) returns void
language plpgsql as $$
begin
  raise exception 'A competência % está fechada. Lance no mês aberto, ou reabra este com motivo.', comp using errcode = '42501';
end $$;

-- O resultado gerencial do mês, em centavos (09, 8.4). Uma conta só: a leitura do mês aberto e o
-- retrato do mês fechado saem daqui. Roda com o papel de quem chama (RLS do escritório).
create or replace function public.financeiro_resultado(esc text, comp text) returns jsonb
language sql stable set search_path = public as $$
  with linhas as (
    select coalesce(l->>'tipo', 'item') as tipo, coalesce(l->>'servico', '') as servico, round((l->>'valor')::numeric * 100) as c
    from cobranca b cross join lateral jsonb_array_elements(b.linhas) l
    where b.escritorio_id = esc and b.competencia = comp and b.situacao not in ('rascunho','aguardando_aprovacao','cancelada','substituida')
  -- O saldo renegociado já é receita da cobrança de origem: na cobrança do acordo só contam encargos e desconto.
  ), receita as (
    select case servico when 'contabil' then 'contabil' when 'fiscal' then 'fiscal' when 'dp' then 'dp' when 'societario' then 'societario'
             when 'consultoria' then 'consultor' when 'atendimento' then 'gestao_atendimento' when 'bpo_financeiro' then 'bpo_financeiro'
             when 'emissao_nfse' then 'notas' else 'sem_setor' end as setor, sum(c) as c
    from linhas where tipo not in ('reembolso','acordo') group by 1
  ), gastos as (
    select categoria, centro_custo_id, round(valor * 100) as c from conta_pagar
    where escritorio_id = esc and competencia = comp and titular_tipo = 'escritorio' and situacao not in ('cancelada','contestada')
    union all
    -- Gasto que só existe no extrato (tarifa, assinatura no cartão) e os ajustes de conciliação.
    select coalesce(categoria, 'Sem categoria'), centro_custo_id, round(-valor * 100) from lancamento
    where escritorio_id = esc and data >= (comp || '-01')::date and data < (comp || '-01')::date + interval '1 month'
      and titular_tipo = 'escritorio' and situacao = 'conciliado'
      and ((ajuste_de is null and valor < 0 and coalesce(vinculo->>'tipo', '') not in ('cobranca','conta_pagar','transferencia','ajuste')) or ajuste_de is not null)
  ), classificados as (
    select g.categoria, g.c, coalesce(k.natureza, 'despesa') as natureza, coalesce(k.entra_no_custo_hora, false) as no_custo_hora
    from gastos g left join lateral (select natureza, entra_no_custo_hora from categoria_gerencial k where k.escritorio_id = esc and k.nome = g.categoria order by k.id limit 1) k on true
  ), natureza as (select natureza, sum(c) as c from classificados group by 1),
  caixa as (
    -- Caixa é o que entrou, na data em que entrou, ligado a uma cobrança ou não. Ligar depois muda o
    -- contas a receber, nunca o caixa. O pagamento só informado não entrou, e o que talvez já esteja
    -- registrado à mão fica à parte até alguém responder.
    select coalesce(sum(round((valor + nao_entrou) * 100)) filter (where talvez_igual_a is null), 0) as recebido,
           coalesce(sum(round(valor * 100)) filter (where situacao = 'nao_localizado' and talvez_igual_a is null), 0) as nao_identificado,
           coalesce(sum(round(valor * 100)) filter (where talvez_igual_a is not null), 0) as a_confirmar,
           coalesce(sum(round(tarifa * 100)) filter (where talvez_igual_a is null), 0) as tarifas
    from recebimento where escritorio_id = esc and competencia_caixa = comp and situacao in ('confirmado','estornado','nao_localizado') and arquivado_em is null and parte_de is null
  ), estornos as (
    -- O que espera resposta não entrou nem saiu: as duas pontas contam juntas, depois dela.
    -- O provedor devolve sempre o pagamento inteiro, mesmo que o escritório já tenha devolvido uma parte: as duas saídas contam.
    select coalesce(sum(round(coalesce(valor_estornado, valor) * 100)), 0) as c from recebimento
    where escritorio_id = esc and situacao = 'estornado' and talvez_igual_a is null and arquivado_em is null
      and estornado_em >= (comp || '-01')::date and estornado_em < (comp || '-01')::date + interval '1 month'
  ), nunca as (
    -- O que contou num mês e a gestão disse depois que nunca entrou: sai no mês da resposta, à parte das devoluções.
    select coalesce(sum(round(r.valor * 100)), 0) as c from recebimento r join recebimento o on o.escritorio_id = r.escritorio_id and o.id = r.parte_de
    where r.escritorio_id = esc and o.arquivado_em is null
      and r.nao_entrou_em >= (comp || '-01')::date and r.nao_entrou_em < (comp || '-01')::date + interval '1 month'
  )
  select jsonb_build_object(
    'competencia', comp, 'moeda', 'BRL',
    'receita_centavos', coalesce((select sum(c) from receita), 0),
    'receita_por_setor', coalesce((select jsonb_object_agg(setor, c) from receita), '{}'::jsonb),
    'reembolsos_centavos', coalesce((select sum(c) from linhas where tipo = 'reembolso'), 0),
    'por_natureza', coalesce((select jsonb_object_agg(natureza, c) from natureza), '{}'::jsonb),
    'por_categoria', coalesce((select jsonb_object_agg(categoria, c) from (select categoria, sum(c) as c from classificados group by 1) x), '{}'::jsonb),
    'gastos_no_custo_hora_centavos', coalesce((select sum(c) from classificados where no_custo_hora), 0),
    'recebido_centavos', (select recebido from caixa) - (select c from estornos) - (select c from nunca),
    'nao_identificado_centavos', (select nao_identificado from caixa),
    'a_confirmar_centavos', (select a_confirmar from caixa),
    'estornado_centavos', (select c from estornos),
    'nao_entrou_centavos', (select c from nunca),
    'tarifas_centavos', (select tarifas from caixa),
    'resultado_centavos', coalesce((select sum(c) from receita), 0) - coalesce((select sum(c) from natureza where natureza not in ('receita','distribuicao')), 0)
  )
$$;

-- Só a API chama: nada disto fica ao alcance de quem entra direto no banco.
do $$
declare f text;
begin
  foreach f in array array['mes_financeiro_fechado(text, text)', 'recusar_mes_fechado(text)', 'financeiro_resultado(text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to api_executor', f);
  end loop;
end $$;

create or replace function public.fechar_mes_com_trava() returns trigger
language plpgsql as $$
begin
  if new.situacao = 'fechado' then
    perform pg_advisory_xact_lock(hashtextextended('mes_financeiro|' || new.escritorio_id || '|' || new.competencia, 0));
    if tg_op = 'INSERT' or old.situacao <> 'fechado' then new.retrato := public.financeiro_resultado(new.escritorio_id, new.competencia); end if;
  end if;
  return new;
end $$;
create trigger fechar_com_trava before insert or update on public.fechamento_financeiro for each row execute function public.fechar_mes_com_trava();

create or replace function public.cobranca_mes_aberto() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.valor is not distinct from old.valor and new.competencia = old.competencia and new.linhas = old.linhas
     and (new.situacao = old.situacao or (new.situacao not in ('cancelada','substituida') and old.situacao not in ('cancelada','substituida'))) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.competencia <> old.competencia and public.mes_financeiro_fechado(old.escritorio_id, old.competencia) then perform public.recusar_mes_fechado(old.competencia); end if;
  if public.mes_financeiro_fechado(new.escritorio_id, new.competencia) then perform public.recusar_mes_fechado(new.competencia); end if;
  return new;
end $$;

create or replace function public.lancamento_do_extrato() returns trigger
language plpgsql as $$
begin
  -- Só o extrato do escritório: o da empresa (BPO) tem o fechamento dele.
  if new.titular_tipo <> 'escritorio' then return new; end if;
  if tg_op = 'UPDATE' then
    if new.valor <> old.valor or new.data <> old.data or new.conta_id <> old.conta_id or new.descricao_extrato <> old.descricao_extrato then
      raise exception 'O lançamento do extrato é imutável: a correção é um lançamento de ajuste.' using errcode = '42501';
    end if;
    if new.categoria is not distinct from old.categoria and new.centro_custo_id is not distinct from old.centro_custo_id and new.situacao = old.situacao then return new; end if;
  end if;
  if public.mes_financeiro_fechado(new.escritorio_id, to_char(new.data, 'YYYY-MM')) then perform public.recusar_mes_fechado(to_char(new.data, 'YYYY-MM')); end if;
  return new;
end $$;

create or replace function public.conta_pagar_protegida() returns trigger
language plpgsql as $$
begin
  if new.titular_tipo <> 'escritorio' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.situacao in ('aprovada','agendada','paga') and (new.valor <> old.valor or new.fornecedor <> old.fornecedor
       or new.fornecedor_documento is distinct from old.fornecedor_documento or new.codigo_barras is distinct from old.codigo_barras) then
      raise exception 'Conta aprovada não muda de valor nem de beneficiário: descarte com motivo e lance outra.' using errcode = '42501';
    end if;
    if new.valor = old.valor and new.competencia = old.competencia and new.categoria = old.categoria and new.centro_custo_id is not distinct from old.centro_custo_id
       and new.rateio is not distinct from old.rateio and (new.situacao = old.situacao or new.situacao <> 'cancelada') then
      return new;
    end if;
    if new.competencia <> old.competencia and public.mes_financeiro_fechado(old.escritorio_id, old.competencia) then perform public.recusar_mes_fechado(old.competencia); end if;
  end if;
  if public.mes_financeiro_fechado(new.escritorio_id, new.competencia) then perform public.recusar_mes_fechado(new.competencia); end if;
  return new;
end $$;

-- O dinheiro que chega de verdade nunca é recusado: se o mês do crédito já fechou, ele conta no
-- primeiro mês aberto depois dele (`pago_em` guarda a data real).
create or replace function public.recebimento_no_mes() returns trigger
language plpgsql as $$
declare
  comp text;
begin
  if heild.em_restauracao() then
    new.competencia_caixa := coalesce(new.competencia_caixa, to_char(new.pago_em, 'YYYY-MM'));
    return new;
  end if;
  if new.cobranca_id is not null then
    new.cliente_id := (select c.cliente_id from public.cobranca c where c.escritorio_id = new.escritorio_id and c.id = new.cobranca_id);
  end if;
  if tg_op = 'UPDATE' then
    -- A única exceção: a baixa manual que o provedor confirma passa a valer pelo bruto do aviso, com o mês dela aberto; separada dele, volta ao que era.
    -- O id só se solta (o provedor desfez um recebimento em dinheiro), nunca se troca.
    -- E o que a gestão diz que nunca entrou sai do valor para `nao_entrou`, ao centavo: o mês em que contou não muda.
    -- A parte separada não é dinheiro novo: ela diminui quando uma nova parte sai dela, ou quando o aviso muda o que sobrou.
    if (new.valor <> old.valor and new.parte_de is null and not ((old.id_externo is null) <> (new.id_externo is null) and not public.mes_financeiro_fechado(old.escritorio_id, old.competencia_caixa))
         and not (new.nao_entrou > old.nao_entrou and new.valor + new.nao_entrou = old.valor + old.nao_entrou))
       or (new.nao_entrou <> old.nao_entrou and new.valor + new.nao_entrou <> old.valor + old.nao_entrou) or new.nao_entrou < old.nao_entrou
       or new.parte_de is distinct from old.parte_de
       or (new.id_externo <> old.id_externo) then
      raise exception 'O valor de um recebimento não muda: estorne e registre de novo.' using errcode = '42501';
    end if;
    if new.competencia_caixa is not distinct from old.competencia_caixa then return new; end if;
    if public.mes_financeiro_fechado(old.escritorio_id, old.competencia_caixa) then perform public.recusar_mes_fechado(old.competencia_caixa); end if;
  end if;
  comp := coalesce(new.competencia_caixa, to_char(new.pago_em, 'YYYY-MM'));
  while public.mes_financeiro_fechado(new.escritorio_id, comp) loop
    comp := to_char((comp || '-01')::date + interval '1 month', 'YYYY-MM');
  end loop;
  new.competencia_caixa := comp;
  return new;
end $$;

-- A mesma conta de `raizDoDocumento` (pacotes/financeiro/src/regras.ts).
create or replace function public.conta_pagar_raiz() returns trigger
language plpgsql as $$
declare
  d text := upper(regexp_replace(coalesce(new.fornecedor_documento, ''), '[^0-9A-Za-z]', '', 'g'));
begin
  new.fornecedor_raiz := case when length(d) = 14 then left(d, 8) when length(d) = 11 then d end;
  return new;
end $$;
create trigger fornecedor_raiz before insert or update of fornecedor_documento on public.conta_pagar for each row execute function public.conta_pagar_raiz();

-- O que já estava pago antes desta coluna: a parcela e a cobrança pagas, pelo valor delas; a que recebeu em parte (ou virou acordo), pelo que entrou.
-- Sem isto, "paga" com zero pago. Antes dos gatilhos do mês: não é lançamento novo, e o mês fechado também se preenche.
update public.parcela p set valor_pago = case when p.situacao = 'paga' then p.valor else least(p.valor, r.entrou) end
  from (select x.escritorio_id, x.id, coalesce((select sum(y.valor) from public.recebimento y where y.escritorio_id = x.escritorio_id and y.parcela_id = x.id and y.situacao = 'confirmado' and y.arquivado_em is null), 0) as entrou from public.parcela x) r
  where r.escritorio_id = p.escritorio_id and r.id = p.id and p.valor_pago = 0 and (p.situacao = 'paga' or r.entrou > 0);
update public.cobranca c set valor_pago = case when c.situacao = 'paga' then c.valor else least(c.valor, greatest(r.entrou, r.parcelas)) end
  from (select x.escritorio_id, x.id,
    coalesce((select sum(y.valor) from public.recebimento y where y.escritorio_id = x.escritorio_id and y.cobranca_id = x.id and y.situacao = 'confirmado' and y.arquivado_em is null), 0) as entrou,
    coalesce((select sum(p.valor_pago) from public.parcela p where p.escritorio_id = x.escritorio_id and p.cobranca_id = x.id), 0) as parcelas from public.cobranca x) r
  where r.escritorio_id = c.escritorio_id and r.id = c.id and c.valor_pago = 0 and (c.situacao = 'paga' or r.entrou > 0 or r.parcelas > 0);
-- Fim do valor pago.
create trigger mes_aberto before insert or update on public.cobranca for each row
  when (not heild.em_restauracao()) execute function public.cobranca_mes_aberto();
create trigger mes_aberto before insert or update on public.lancamento for each row
  when (not heild.em_restauracao()) execute function public.lancamento_do_extrato();
create trigger mes_aberto before insert or update on public.conta_pagar for each row
  when (not heild.em_restauracao()) execute function public.conta_pagar_protegida();
-- O que já existia conta no mês em que entrou.
update public.recebimento set competencia_caixa = to_char(pago_em, 'YYYY-MM') where competencia_caixa is null;
create trigger mes_aberto before insert or update on public.recebimento for each row execute function public.recebimento_no_mes();

-- 4. Webhook sem sessão --------------------------------------------------------------------

-- O provedor chama sem token da Heild. O endereço é um segredo de 64 caracteres; esta função só
-- devolve a conexão daquele endereço. O segredo do cabeçalho é conferido depois, pelo hash.
create or replace function heild_interno.conexao_do_webhook(endereco text)
returns table (escritorio_id text, id text, provedor text, ambiente text, situacao text, webhook_segredo_hash text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id, c.provedor, c.ambiente, c.situacao, c.webhook_segredo_hash
  from public.conexao_cobranca c where c.webhook_endereco = endereco and c.arquivado_em is null
$$;
revoke all on function heild_interno.conexao_do_webhook(text) from public;
grant execute on function heild_interno.conexao_do_webhook(text) to api_executor;

-- O worker precisa saber em que escritórios há trabalho de rotina (régua, emissão parada), e só isso.
create or replace function heild_interno.escritorios_do_financeiro() returns table (escritorio_id text)
language sql stable security definer set search_path = public as $$
  select e.id from public.escritorio e where
    exists (select 1 from public.cobranca c where c.escritorio_id = e.id and c.situacao in ('emitida','paga_parcial','em_acordo'))
    or exists (select 1 from public.emissao_cobranca m where m.escritorio_id = e.id and m.situacao in ('pendente','emitindo','em_duvida','cancelar'))
    or exists (select 1 from public.emissao_cobranca m where m.escritorio_id = e.id and m.extras ? 'sobrando')
    or exists (select 1 from public.recebimento r where r.escritorio_id = e.id and r.a_confirmar_em is not null)
    or exists (select 1 from public.recebimento r where r.escritorio_id = e.id and r.entrou_por = 'provedor' and r.id_externo is null and r.situacao = 'confirmado' and r.parte_de is null and r.arquivado_em is null)
    or exists (select 1 from public.evento_provedor v where v.escritorio_id = e.id and v.situacao in ('recebido','falhou'))
    or exists (select 1 from public.nota_servico_escritorio n where n.escritorio_id = e.id and n.emissao in ('pendente','emitindo','cancelando'))
$$;
revoke all on function heild_interno.escritorios_do_financeiro() from public;
grant execute on function heild_interno.escritorios_do_financeiro() to api_executor;

-- 5. Unicidade e índices -------------------------------------------------------------------

create unique index conexao_cobranca_endereco on public.conexao_cobranca (webhook_endereco);
create unique index conexao_cobranca_ativa on public.conexao_cobranca (escritorio_id) where situacao = 'ativa';
-- Um pedido de emissão valendo por parcela; a chave nunca se repete no escritório. `cancelar` fica de fora: o boleto
-- que chega depois de a via ser encerrada volta a `cancelar`, e a que a sucedeu já pode estar valendo.
create unique index emissao_cobranca_chave on public.emissao_cobranca (escritorio_id, chave);
create unique index emissao_cobranca_viva on public.emissao_cobranca (escritorio_id, parcela_id) where situacao in ('pendente','emitindo','em_duvida','emitida');
create index emissao_cobranca_por_conexao on public.emissao_cobranca (escritorio_id, conexao_id) where situacao in ('emitindo','em_duvida','emitida','cancelar');
create unique index emissao_cobranca_externa on public.emissao_cobranca (escritorio_id, conexao_id, id_externo) where id_externo is not null;
create index emissao_cobranca_por_cobranca on public.emissao_cobranca (escritorio_id, cobranca_id);
create index emissao_cobranca_a_fazer on public.emissao_cobranca (escritorio_id, situacao, criado_em) where situacao in ('pendente','emitindo','em_duvida','cancelar');
create index emissao_cobranca_paradas on public.emissao_cobranca (escritorio_id, criado_em desc, id desc) where situacao in ('pendente','emitindo','em_duvida','cancelar','falhou');
create index emissao_cobranca_sobrando on public.emissao_cobranca (escritorio_id, criado_em) where extras ? 'sobrando';
create index emissao_cobranca_por_parcela on public.emissao_cobranca (escritorio_id, parcela_id, via);
create unique index evento_provedor_unico on public.evento_provedor (escritorio_id, conexao_id, id_externo);
create index evento_provedor_marca on public.evento_provedor (escritorio_id, marca_de) where marca_de is not null;
create index evento_provedor_a_fazer on public.evento_provedor (escritorio_id, criado_em) where situacao in ('recebido','falhou');
create unique index lote_item_unico on public.lote_item (escritorio_id, lote_id, cliente_id);
create index lote_item_recentes on public.lote_item (escritorio_id, lote_id, criado_em desc, id desc);
create index passo_regua_do_cliente on public.passo_regua (escritorio_id, cliente_id);
create unique index passo_regua_unico on public.passo_regua (escritorio_id, cobranca_id, passo, vencimento) where situacao <> 'expirado';
create index pausa_regua_do_cliente on public.pausa_regua (escritorio_id, cliente_id);
create unique index pausa_regua_viva on public.pausa_regua (escritorio_id, dono, cobranca_id, coalesce(ref, '')) where encerrada_em is null;
-- A pausa que já existia passa a ter dono.
insert into public.pausa_regua (escritorio_id, cliente_id, cobranca_id, dono, motivo, ate)
  select escritorio_id, cliente_id, id, case when regua_pausa_motivo = 'pagamento informado' then 'informado' else 'pessoa' end, coalesce(regua_pausa_motivo, 'sem motivo'), regua_pausada_ate
  from public.cobranca where regua_pausada_ate is not null and situacao in ('emitida','paga_parcial') and arquivado_em is null;
create unique index orcamento_unico on public.orcamento (escritorio_id, ano, versao);
create unique index orcamento_linha_unica on public.orcamento_linha (escritorio_id, orcamento_id, competencia, categoria, coalesce(centro_custo_id, ''));
create unique index repasse_custo_unico on public.repasse_custo (escritorio_id, competencia, cliente_id, origem, descricao);

create unique index cobranca_do_lote_unica on public.cobranca (escritorio_id, cliente_id, competencia) where origem = 'lote' and situacao not in ('cancelada','substituida');
create index cobranca_aberta_por_vencimento on public.cobranca (escritorio_id, vencimento, id) where situacao in ('emitida','paga_parcial','em_acordo');
create index cobranca_por_competencia on public.cobranca (escritorio_id, competencia);
create index cobranca_recentes on public.cobranca (escritorio_id, criado_em desc, id desc);
create unique index recebimento_externo_unico on public.recebimento (escritorio_id, id_externo) where id_externo is not null and arquivado_em is null;
create index recebimento_a_confirmar on public.recebimento (escritorio_id, a_confirmar_em) where a_confirmar_em is not null;
create index recebimento_credito on public.recebimento (escritorio_id, cliente_id) where arquivado_em is null and ((situacao = 'confirmado' and excedente > 0) or situacao = 'nao_localizado');
create index recebimento_partes on public.recebimento (escritorio_id, parte_de) where parte_de is not null;
create index recebimento_por_lancamento on public.recebimento (escritorio_id, lancamento_id) where lancamento_id is not null;
create index recebimento_sem_aviso on public.recebimento (escritorio_id, criado_em) where entrou_por = 'provedor' and id_externo is null and situacao = 'confirmado' and parte_de is null and arquivado_em is null;
create index recebimento_por_cobranca on public.recebimento (escritorio_id, cobranca_id);
create index recebimento_por_cliente on public.recebimento (escritorio_id, cliente_id) where cliente_id is not null;
create index recebimento_sem_extrato on public.recebimento (escritorio_id, pago_em) where lancamento_id is null;
create index recebimento_dia_no_provedor on public.recebimento (escritorio_id, (extras->>'pago_no_provedor')) where lancamento_id is null and extras->>'pago_no_provedor' is not null;
-- Outros recebimentos e cobranças do valor de um crédito que o extrato não diz de quem é.
create index recebimento_por_valor on public.recebimento (escritorio_id, valor, pago_em) where lancamento_id is null;
create index cobranca_aberta_por_valor on public.cobranca (escritorio_id, situacao, valor) where sucessora_id is null;
create index recebimento_por_caixa on public.recebimento (escritorio_id, competencia_caixa);
create index recebimento_nao_entrou on public.recebimento (escritorio_id, nao_entrou_em) where nao_entrou_em is not null;
create index recebimento_estornado on public.recebimento (escritorio_id, estornado_em) where estornado_em is not null;
create index recebimento_recentes on public.recebimento (escritorio_id, criado_em desc, id desc);
create unique index nota_escritorio_chave on public.nota_servico_escritorio (escritorio_id, chave_emissao) where chave_emissao is not null;
create index nota_escritorio_a_fazer on public.nota_servico_escritorio (escritorio_id, emissao, criado_em) where emissao in ('pendente','emitindo','em_duvida','cancelando');
create index nota_escritorio_recentes on public.nota_servico_escritorio (escritorio_id, criado_em desc, id desc);
create unique index lancamento_externo_unico on public.lancamento (escritorio_id, conta_id, id_externo) where id_externo is not null;
create index lancamento_por_data on public.lancamento (escritorio_id, data);
create index lancamento_recentes on public.lancamento (escritorio_id, criado_em desc, id desc);
create index conta_pagar_por_competencia on public.conta_pagar (escritorio_id, competencia);
create index conta_pagar_duplicada on public.conta_pagar (escritorio_id, hash_duplicidade) where hash_duplicidade is not null;
create index conta_pagar_por_raiz on public.conta_pagar (escritorio_id, fornecedor_raiz) where fornecedor_raiz is not null;
create index conta_pagar_grupo on public.conta_pagar (escritorio_id, grupo_alcada) where grupo_alcada is not null;
create index conta_pagar_recentes on public.conta_pagar (escritorio_id, criado_em desc, id desc);
create index contrato_honorarios_recentes on public.contrato_honorarios (escritorio_id, criado_em desc, id desc);
create index servico_avulso_por_cliente on public.servico_avulso (escritorio_id, cliente_id, situacao);
create index despesa_adiantada_por_cliente on public.despesa_adiantada (escritorio_id, cliente_id, situacao);
create index servico_avulso_por_cobranca on public.servico_avulso (escritorio_id, cobranca_id) where cobranca_id is not null;
create index despesa_adiantada_por_cobranca on public.despesa_adiantada (escritorio_id, cobranca_id) where cobranca_id is not null;
create index aditivo_por_contrato on public.aditivo (escritorio_id, contrato_id);
