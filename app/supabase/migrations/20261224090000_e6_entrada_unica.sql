-- BE-E6, segunda parte do CRM: o nome da pessoa na conversa, a conversa religada, de quem é cada mensagem que
-- chega, o cartão que segue a conversa e o interesse em serviço extra.

-- 1. Conversa -----------------------------------------------------------------------------
-- `pessoa_nome` é o nome de quem fala do outro lado, para a equipe. `religada` diz que a conversa já foi de outro
-- cliente: o que se escreveu antes não é de quem está ligado a ela agora. `pessoa_nome_cliente` é o nome que pode
-- chegar a um login do cliente (seção 2), e nulo na dúvida. `transferida_de` é a conversa de onde esta veio por
-- transferência: o histórico segue por ela, e não por `motivo_resolucao`, que a reabertura da antiga zera. As quatro
-- são do banco; quem grava a linha não as escolhe.
alter table public.conversa
  add column pessoa_nome text,
  add column pessoa_nome_cliente text,
  add column transferida_de text,
  add column religada boolean not null default false;
create index conversa_transferida_de on public.conversa (escritorio_id, transferida_de) where transferida_de is not null;

-- O elo das de antes: a antiga ainda diz que foi transferida ou, se já reabriu, o evento da transferência diz para qual.
update public.conversa c set transferida_de = c.conversa_anterior_id from public.conversa a
where a.escritorio_id = c.escritorio_id and a.id = c.conversa_anterior_id and (a.motivo_resolucao = 'transferida' or exists (
  select 1 from public.evento v where v.escritorio_id = a.escritorio_id and v.nome = 'conversa.transferir' and v.resultado = 'ok' and v.resultado_ref = a.id and v.argumentos_resumo->>'conversa_nova_id' = c.id));

-- As religadas de antes se reconhecem pelo registro de eventos (`de` e `para`) e pela mensagem que guarda outro
-- cliente. Religar leva junto as que foram transferidas até ela, e a que nasce da religada por transferência herda a
-- marca: vale para a cadeia inteira. A troca feita por fora das ferramentas do CRM, antes desta migração, pode não
-- ter deixado nenhum sinal.
with recursive religadas as (
  select c.escritorio_id, c.id, c.transferida_de from public.conversa c
  where exists (select 1 from public.evento v where v.escritorio_id = c.escritorio_id and v.nome = 'conversa.ligar_cliente' and v.resultado = 'ok' and v.resultado_ref = c.id
      and v.argumentos_resumo->>'de' is not null and v.argumentos_resumo->>'de' is distinct from v.argumentos_resumo->>'para')
    or exists (select 1 from public.mensagem m left join public.cliente a on a.escritorio_id = m.escritorio_id and a.id = m.extras->>'cliente_id'
      where m.escritorio_id = c.escritorio_id and m.conversa_id = c.id
        and (m.extras ? 'cliente_anterior_id' or (m.extras->>'cliente_id' is distinct from c.cliente_id and m.extras->>'cliente_id' is not null and a.fundido_em is distinct from c.cliente_id)))
  union
  select v.escritorio_id, v.id, v.transferida_de from religadas r join public.conversa v on v.escritorio_id = r.escritorio_id and (v.id = r.transferida_de or v.transferida_de = r.id)
)
update public.conversa c set religada = true from religadas r where c.escritorio_id = r.escritorio_id and c.id = r.id;

-- O número com "+" ou com "@" já traz o país: só o que alguém digitou sem ele ganha o 55. Sem isto, um número do Peru
-- (51 987 654 321) se lia como celular de Porto Alegre, e a mensagem dele caía no contato de outro cliente.
create or replace function public.identidade_chave(tipo text, valor text) returns text
language sql immutable parallel safe as $$
  select case
    when tipo = 'email' then lower(btrim(valor))
    when tipo in ('telefone', 'whatsapp_id') and valor !~ '@lid$' and valor !~ '^[A-Z]{2}\.' then (
      select case
        when n ~ '^55[1-9][0-9]9[0-9]{8}$' then substr(n, 1, 4) || substr(n, 6)
        when com_pais then n
        when n ~ '^[1-9][0-9]9[0-9]{8}$' then '55' || substr(n, 1, 2) || substr(n, 4)
        when n ~ '^[1-9][0-9][2-9][0-9]{7}$' then '55' || n
        else n
      end
      from (select regexp_replace(split_part(valor, '@', 1), '[^0-9]', '', 'g') as n, valor ~ '^\s*\+|@' as com_pais) d)
    else btrim(valor)
  end
$$;
reindex index public.identidade_por_chave;

-- 2. O nome que o cliente pode ler --------------------------------------------------------
-- O cadastro de contato é da equipe e dos integrantes, e nada do que só um integrante escreveu chega ao cliente. O
-- nome só vai a um login do cliente quando alguém da equipe o escreveu ou confirmou, a pessoa é contato daquele
-- cliente porque alguém da equipe disse que é, a conversa não é religada nem está com o cliente por confirmar, e o
-- valor não é um telefone nem um e-mail. Quem, entre os logins, o recebe é o servidor que diz (`leitura.ts`).

-- O nome exato que uma pessoa da equipe escreveu ou confirmou. Outro texto no cadastro já não é ele.
create table public.pessoa_nome_confirmado (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  pessoa_id text not null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  nome text not null,
  primary key (escritorio_id, pessoa_id)
);
alter table public.pessoa_nome_confirmado enable row level security;
alter table public.pessoa_nome_confirmado force row level security;
create policy pessoa_nome_confirmado_ler on public.pessoa_nome_confirmado for select using (escritorio_id = public.escritorio_atual());
create policy pessoa_nome_confirmado_inserir on public.pessoa_nome_confirmado for insert with check (escritorio_id = public.escritorio_atual());
create policy pessoa_nome_confirmado_atualizar on public.pessoa_nome_confirmado for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual());
revoke all on public.pessoa_nome_confirmado from anon, authenticated;
grant select, insert, update on public.pessoa_nome_confirmado to api_executor;
create trigger tocar before update on public.pessoa_nome_confirmado for each row execute function public.tocar_atualizado_em();

-- Alguém da equipe disse que a pessoa fala por este cliente? O contato que só um integrante ligou não conta.
alter table public.contato_cliente add column confirmado boolean not null default false;

-- Os de antes, pelo registro de eventos. Sem registro, não estão confirmados.
insert into public.pessoa_nome_confirmado (escritorio_id, pessoa_id, nome)
select p.escritorio_id, p.id, p.nome from public.pessoa p join (
  select v.escritorio_id, v.resultado_ref,
    max(v.seq) filter (where v.ator_tipo = 'pessoa' and v.origem <> 'api_externa' and (v.nome in ('pessoa.criar', 'pessoa.confirmar') or (v.nome = 'pessoa.atualizar' and v.argumentos_resumo ? 'nome'))
      and exists (select 1 from public.usuario u where u.escritorio_id = v.escritorio_id and u.id = v.ator_id)) as pessoa,
    max(v.seq) filter (where (v.ator_tipo <> 'pessoa' or v.origem = 'api_externa') and (v.nome <> 'pessoa.atualizar' or v.argumentos_resumo is null or v.argumentos_resumo ? 'nome')) as outro
  from public.evento v where v.nome like 'pessoa.%' and v.resultado = 'ok' group by 1, 2
) q on q.escritorio_id = p.escritorio_id and q.resultado_ref = p.id
where q.pessoa > coalesce(q.outro, -1);

update public.contato_cliente k set confirmado = true
where k.arquivado_em is null and exists (
  select 1 from public.evento v where v.escritorio_id = k.escritorio_id and v.cliente_id = k.cliente_id and v.resultado = 'ok'
    and ((v.ator_tipo = 'pessoa' and v.origem <> 'api_externa') or v.aprovacao_id is not null)
    and ((v.nome = 'conversa.ligar_cliente' and coalesce((v.argumentos_resumo->>'contato')::boolean, false) and exists (select 1 from public.conversa c where c.escritorio_id = v.escritorio_id and c.id = v.resultado_ref and c.pessoa_id = k.pessoa_id))
      or (v.nome = 'conversa.adicionar_contato' and v.argumentos_resumo->>'pessoa_id' = k.pessoa_id)
      or (v.nome in ('lead.fechar_contrato', 'lead.fundir_com_cliente') and exists (select 1 from public.lead l where l.escritorio_id = v.escritorio_id and l.id = v.resultado_ref and l.pessoa_id = k.pessoa_id))));

create or replace function public.conversa_nome_para_o_cliente(c public.conversa) returns text
language sql stable as $$
  select p.nome from public.pessoa p
    join public.pessoa_nome_confirmado n on n.escritorio_id = p.escritorio_id and n.pessoa_id = p.id and n.nome = p.nome
    join public.contato_cliente k on k.escritorio_id = p.escritorio_id and k.pessoa_id = p.id and k.cliente_id = c.cliente_id and k.confirmado and k.arquivado_em is null
  where p.escritorio_id = c.escritorio_id and p.id = c.pessoa_id and not c.religada and not coalesce(c.cliente_inferido, false)
    and p.nome !~ '@' and length(regexp_replace(p.nome, '[^0-9]', '', 'g')) < 8
$$;

create or replace function public.conversa_de_quem_e() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.transferida_de := old.transferida_de;
    -- Fundir dois cadastros da mesma empresa leva a conversa junto, e não a religa: `cliente_saiu` roda depois de `fundido_em`.
    new.religada := old.religada or (old.cliente_id is not null and new.cliente_id is distinct from old.cliente_id
      and not exists (select 1 from public.cliente a where a.escritorio_id = old.escritorio_id and a.id = old.cliente_id and a.fundido_em = new.cliente_id));
  elsif not heild.em_restauracao() then
    new.transferida_de := (select v.id from public.conversa v where v.escritorio_id = new.escritorio_id and v.id = new.conversa_anterior_id and v.motivo_resolucao = 'transferida');
    new.religada := exists (select 1 from public.conversa v where v.escritorio_id = new.escritorio_id and v.id = new.transferida_de and v.religada);
  end if;
  new.religada := coalesce(new.religada, false);
  -- Na restauração da demonstração, o que veio na cópia fica; o que ela não tinha se preenche.
  new.pessoa_nome := coalesce(case when heild.em_restauracao() then new.pessoa_nome end, (select p.nome from public.pessoa p where p.escritorio_id = new.escritorio_id and p.id = new.pessoa_id),
    nullif(new.extras->>'pessoa_nome', ''), nullif(new.extras->'tela'->'pessoa'->>'nome', ''));
  new.pessoa_nome_cliente := public.conversa_nome_para_o_cliente(new);
  return new;
end $$;
create trigger de_quem_e before insert or update on public.conversa for each row execute function public.conversa_de_quem_e();

-- O nome confirmado, o contato ligado ou tirado: a conversa muda na mesma transação, e o cliente recebe ou perde o nome na sincronização seguinte.
create or replace function public.refazer_nome_para_o_cliente() returns trigger
language plpgsql as $$
begin
  update public.conversa c set pessoa_nome = c.pessoa_nome where c.escritorio_id = new.escritorio_id and c.pessoa_id = new.pessoa_id and c.pessoa_nome_cliente is distinct from public.conversa_nome_para_o_cliente(c);
  return null;
end $$;
create trigger refazer_nome after insert or update on public.pessoa_nome_confirmado for each row execute function public.refazer_nome_para_o_cliente();
create trigger refazer_nome after insert or update of confirmado, arquivado_em on public.contato_cliente for each row execute function public.refazer_nome_para_o_cliente();

-- O contato que veio de um cadastro fundido neste segue confirmado.
create or replace function public.contato_veio_da_fusao() returns trigger
language plpgsql as $$
begin
  new.confirmado := new.confirmado or exists (select 1 from public.contato_cliente k join public.cliente a on a.escritorio_id = k.escritorio_id and a.id = k.cliente_id
    where k.escritorio_id = new.escritorio_id and k.pessoa_id = new.pessoa_id and k.confirmado and k.arquivado_em is null and a.fundido_em = new.cliente_id);
  return new;
end $$;
create trigger veio_da_fusao before insert on public.contato_cliente for each row execute function public.contato_veio_da_fusao();

-- Quem confirma sai do registro de eventos: alguém da equipe, nunca um integrante nem o assistente externo de alguém.
create or replace function public.evento_confirma_o_nome() returns trigger
language plpgsql as $$
begin
  insert into public.pessoa_nome_confirmado as n (escritorio_id, pessoa_id, nome)
  -- O texto que ela escreveu está no evento; o do cadastro pode ainda não ter mudado.
  select p.escritorio_id, p.id, case when new.nome = 'pessoa.atualizar' and jsonb_typeof(new.argumentos_resumo->'nome') = 'string' then new.argumentos_resumo->>'nome' else p.nome end from public.pessoa p
  where p.escritorio_id = new.escritorio_id and p.id = new.resultado_ref and exists (select 1 from public.usuario u where u.escritorio_id = new.escritorio_id and u.id = new.ator_id)
  on conflict (escritorio_id, pessoa_id) do update set nome = excluded.nome where n.nome is distinct from excluded.nome;
  return null;
end $$;
create trigger confirma_o_nome after insert on public.evento for each row
  when (new.resultado = 'ok' and new.ator_tipo = 'pessoa' and new.origem <> 'api_externa' and (new.nome in ('pessoa.criar', 'pessoa.confirmar') or (new.nome = 'pessoa.atualizar' and new.argumentos_resumo ? 'nome')) and not heild.em_restauracao())
  execute function public.evento_confirma_o_nome();

create or replace function public.pessoa_mudou_de_nome() returns trigger
language plpgsql as $$
begin
  update public.conversa set pessoa_nome = new.nome where escritorio_id = new.escritorio_id and pessoa_id = new.id and pessoa_nome is distinct from new.nome;
  return new;
end $$;
create trigger mudou_de_nome after update of nome on public.pessoa for each row when (new.nome is distinct from old.nome) execute function public.pessoa_mudou_de_nome();

-- O gatilho preenche o nome das que já existem.
update public.conversa set pessoa_nome = null;

-- 3. Mensagem -----------------------------------------------------------------------------
-- `autor_nome` é quem fala, no dia em que falou, sem a marcação do WhatsApp. Sai do cadastro ou, na saída que o próprio
-- CRM grava, de quem assinou o texto (`do_crm`). Um nome mandado de fora na linha não vale: sem autor conhecido, fica
-- nulo. Nas mensagens de antes desta migração, o nome é o de hoje: o da época não foi guardado.
-- A mensagem que chega guarda de qual cliente a conversa era naquela hora (nulo: de nenhum), como a que sai já guarda.
-- Os dois são do banco e não mudam depois.
alter table public.mensagem add column autor_nome text;

create or replace function public.mensagem_quem_fala(m public.mensagem, do_crm boolean) returns text
language sql stable as $$
  select nullif(btrim(replace(coalesce(
    case when m.direcao = 'saida' and do_crm then nullif(m.extras->>'quem_fala', '') end,
    case m.autor_tipo
      when 'pessoa' then (select p.nome from public.pessoa p where p.escritorio_id = m.escritorio_id and p.id = m.autor_id)
      when 'usuario' then (select u.nome from public.usuario u where u.escritorio_id = m.escritorio_id and u.id = m.autor_id)
      when 'integrante' then (select i.nome_exibido from public.integrante i where i.escritorio_id = m.escritorio_id and i.id = m.autor_id)
    end), '*', '')), '')
$$;
update public.mensagem m set autor_nome = public.mensagem_quem_fala(m, m.canal in ('whatsapp', 'email')) where m.direcao <> 'nota_interna';

create or replace function public.mensagem_ao_nascer() returns trigger
language plpgsql as $$
declare c record;
begin
  if new.direcao = 'entrada' and not (heild.em_restauracao() and coalesce(new.extras ? 'cliente_id', false)) then
    select cliente_id, cliente_inferido into c from public.conversa where escritorio_id = new.escritorio_id and id = new.conversa_id;
    new.extras := coalesce(new.extras, '{}'::jsonb) || jsonb_build_object('cliente_id', c.cliente_id, 'cliente_certo', c.cliente_id is not null and not c.cliente_inferido);
  end if;
  new.autor_nome := coalesce(case when heild.em_restauracao() then new.autor_nome end, public.mensagem_quem_fala(new, coalesce(current_setting('heild.mensagem_do_crm', true), '') = new.id));
  return new;
end $$;
create trigger ao_nascer before insert on public.mensagem for each row execute function public.mensagem_ao_nascer();

create or replace function public.mensagem_guarda_quem_falou() returns trigger
language plpgsql as $$
begin
  new.autor_nome := old.autor_nome;
  -- A tela regrava a linha com os `extras` que ela conhece: a chave que falta volta. A que vem mudada, `nao_se_reescreve` recusa.
  if new.direcao = 'entrada' and old.extras ? 'cliente_id' and not coalesce(new.extras ? 'cliente_id', false) then
    new.extras := coalesce(new.extras, '{}'::jsonb) || jsonb_build_object('cliente_id', old.extras->'cliente_id', 'cliente_certo', old.extras->'cliente_certo');
  end if;
  return new;
end $$;
create trigger guarda_quem_falou before update on public.mensagem for each row execute function public.mensagem_guarda_quem_falou();

-- 4. O cartão segue a conversa ------------------------------------------------------------
-- A lista de quem aprova é assinada no dia do pedido. Se a conversa muda de setor com o cartão esperando, quem a
-- atende agora precisa vê-lo e decidi-lo. As duas colunas dizem isso à tela e à leitura; não são assinadas, e
-- quem decide no CRM refaz a conta com a mesma função. No cartão que não é do CRM elas não valem nada.
alter table public.cartao_aprovacao
  add column setor_agora text,
  add column decide_agora text[];
create index cartao_do_crm_pendente on public.cartao_aprovacao (escritorio_id, (argumentos->'entrada'->>'conversa_id')) where status = 'pendente' and argumentos ? 'crm';

-- Quem decide um cartão do CRM (04, A.10): quem atende a conversa agora, quem gere o setor, o Administrador e o dono do
-- integrante que pediu. Quem gere entra sempre: com o responsável bloqueado, ou fora do setor, o cartão não fica preso.
create or replace function public.crm_quem_decide(p_escritorio text, p_responsavel text, p_setor text, p_dono text) returns text[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(id order by direto desc, id), '{}') from (
    select u.id, coalesce(u.id in (p_responsavel, p_dono), false) as direto from public.usuario u
    where u.escritorio_id = p_escritorio and u.situacao = 'ativo' and u.arquivado_em is null and (u.id = p_responsavel or u.id = p_dono or u.papel = 'administrador' or exists (
      select 1 from public.vinculo_setor v where v.escritorio_id = p_escritorio and v.usuario_id = u.id and v.setor_id = p_setor and v.modo = 'gestao' and v.arquivado_em is null
        and v.vigente_de <= current_date and (v.vigente_ate is null or v.vigente_ate >= current_date)))
    order by direto desc, u.id limit 50) x
$$;

create or replace function public.refazer_quem_decide(c public.conversa) returns void
language sql as $$
  update public.cartao_aprovacao k set
    setor_agora = case when k.argumentos->'alvo'->>'setor_id' is distinct from c.setor_id then c.setor_id end,
    decide_agora = case when k.argumentos->'alvo'->>'setor_id' is distinct from c.setor_id or not (q.ids @> k.pode_aprovar and q.ids <@ k.pode_aprovar) then q.ids end
  from (select p.id, public.crm_quem_decide(c.escritorio_id, c.responsavel_id, c.setor_id, p.usuario_dono_id) as ids from public.cartao_aprovacao p
    where p.escritorio_id = c.escritorio_id and p.status = 'pendente' and p.argumentos ? 'crm' and p.argumentos->'entrada'->>'conversa_id' = c.id) q
  where k.escritorio_id = c.escritorio_id and k.id = q.id
$$;
create or replace function public.cartao_segue_a_conversa() returns trigger
language plpgsql as $$
begin
  perform public.refazer_quem_decide(new);
  return null;
end $$;
create trigger cartao_segue after update of setor_id, responsavel_id on public.conversa for each row
  when (new.setor_id is distinct from old.setor_id or new.responsavel_id is distinct from old.responsavel_id) execute function public.cartao_segue_a_conversa();
-- Os que já esperavam seguem a mesma regra.
select public.refazer_quem_decide(c) from public.conversa c
where exists (select 1 from public.cartao_aprovacao k where k.escritorio_id = c.escritorio_id and k.status = 'pendente' and k.argumentos ? 'crm' and k.argumentos->'entrada'->>'conversa_id' = c.id);

-- 5. Interesse em serviço extra -----------------------------------------------------------
-- O cliente disse no app que quer um serviço que não tem. Não é lead (já é cliente) nem contratação: um registro
-- por serviço, aberto até alguém do escritório dizer no que deu.
create table public.interesse_servico (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default gen_random_uuid()::text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  cliente_id text not null,
  -- Da lista fechada do catálogo de serviços; o servidor confere.
  servico_id text not null,
  pessoa_id text,
  pessoa_nome text not null,
  desfecho text check (desfecho in ('contratado', 'sem_interesse')),
  encerrado_em timestamptz,
  encerrado_por text,
  primary key (escritorio_id, id),
  check ((desfecho is null) = (encerrado_em is null) and (desfecho is null) = (encerrado_por is null))
);
create unique index interesse_aberto on public.interesse_servico (escritorio_id, cliente_id, servico_id) where desfecho is null;

alter table public.interesse_servico enable row level security;
alter table public.interesse_servico force row level security;
create policy interesse_servico_ler on public.interesse_servico for select using (escritorio_id = public.escritorio_atual());
create policy interesse_servico_inserir on public.interesse_servico for insert with check (escritorio_id = public.escritorio_atual());
create policy interesse_servico_atualizar on public.interesse_servico for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual());
revoke all on public.interesse_servico from anon, authenticated;
grant select, insert, update on public.interesse_servico to api_executor;
create trigger tocar before update on public.interesse_servico for each row execute function public.tocar_atualizado_em();

-- 6. Perguntas frequentes -----------------------------------------------------------------
-- A aprovação passou a guardar o hash do texto que a pessoa leu. A de antes não diz que texto era: não vale, e a
-- pergunta volta a rascunho. Quem gere o setor é avisado uma vez, aqui, com a contagem.
insert into public.notificacao (escritorio_id, destinatario_tipo, destinatario_ids, setor_id, categoria, prioridade, titulo, corpo, acao, publicada_por_tipo, quando)
select b.escritorio_id, 'usuario', q.ids, 'gestao_atendimento', 'conversa', 'alta',
  case when b.perguntas = 1 then '1 pergunta frequente voltou a rascunho' when b.perguntas > 1 then b.perguntas || ' perguntas frequentes voltaram a rascunho'
    when b.redacoes = 1 then '1 redação de pergunta frequente voltou a rascunho' else b.redacoes || ' redações de perguntas frequentes voltaram a rascunho' end,
  'A aprovação agora vale para o texto exato que a pessoa leu, e a de antes não guardava qual era.'
    || case when b.perguntas > 0 and b.redacoes > 0 then ' ' || b.redacoes || case when b.redacoes = 1 then ' redação aprovada também voltou.' else ' redações aprovadas também voltaram.' end else '' end
    || ' Leia e aprove de novo. Até lá, uma pessoa responde a quem perguntar.',
  '{"tela": "crm.perguntas"}'::jsonb, 'sistema', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
from (
  select m.escritorio_id,
    jsonb_array_length(jsonb_path_query_array(m.valor, '$[*] ? (exists(@.aprovada.em) && !exists(@.aprovada.hash))')) as perguntas,
    jsonb_array_length(jsonb_path_query_array(m.valor, '$[*].variantes[*] ? (exists(@.aprovada.em) && !exists(@.aprovada.hash))')) as redacoes
  from public.memoria_setor m where m.setor = 'gestao_atendimento' and m.chave = 'faq' and jsonb_typeof(m.valor) = 'array'
) b
cross join lateral (
  select array_agg(u.id order by u.id) as ids from public.usuario u where u.escritorio_id = b.escritorio_id and u.situacao = 'ativo' and u.arquivado_em is null
    and (u.papel = 'administrador' or exists (select 1 from public.vinculo_setor v where v.escritorio_id = u.escritorio_id and v.usuario_id = u.id and v.setor_id = 'gestao_atendimento' and v.modo = 'gestao' and v.arquivado_em is null
      and v.vigente_de <= current_date and (v.vigente_ate is null or v.vigente_ate >= current_date)))
) q
where b.perguntas + b.redacoes > 0 and q.ids is not null;

-- 7. Nada se esvazia ----------------------------------------------------------------------
-- O histórico com o cliente não se apaga, e `truncate` passava por fora da trava de linha.
create trigger nao_se_esvazia before truncate on public.mensagem for each statement execute function public.recusar_operacao('o histórico de mensagens não se apaga');
create trigger nao_se_esvazia before truncate on public.conversa for each statement execute function public.recusar_operacao('a conversa e o histórico dela não se apagam');
