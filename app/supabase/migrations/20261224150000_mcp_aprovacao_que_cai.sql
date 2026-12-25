-- BE-MCP: a aprovação cai quando quem aprovou perde o acesso, e o envio sem autor fica como entregue.
--
-- 1. A aprovação que cai -------------------------------------------------------------------
-- Entre a decisão e o ato passa a fila, e às vezes um envio parado à espera de alguém. O motor confere de novo
-- se quem aprovou ainda pode, mas o cofre lê só o cartão, e não vai ler vínculo, setor, exceção nem carteira.
-- Então a perda se marca aqui, na origem: a mesma transação que tira o acesso marca as decisões da pessoa cujo
-- ato ainda não saiu. Só a redução marca; ganhar acesso não muda nada. Marcada, a decisão não volta a valer:
-- quem quer o ato pede de novo, e uma pessoa decide outro cartão.
-- O que tem data para acabar não tem escrita que o anuncie: `decisao_vale_ate` sai da decisão, dentro do selo.
alter table public.cartao_aprovacao add column decisao_revogada_em timestamptz;
alter table public.cartao_aprovacao add column decisao_revogada_motivo text;
alter table public.cartao_aprovacao add column decisao_vale_ate timestamptz;
create index cartao_decisao_a_cumprir on public.cartao_aprovacao (escritorio_id, decidido_por)
  where status in ('aprovado', 'editado_e_aprovado') and execucao_id is not null and decisao_revogada_em is null;

-- A marca só entra pelas funções abaixo, que rodam como o dono da tabela: nem a API, nem o worker, nem o cofre
-- a escrevem ou a tiram. O prazo entra uma vez, com a decisão, e depois do selo não muda.
create or replace function public.cartao_decisao_que_cai() returns trigger
language plpgsql as $$
declare
  antes public.cartao_aprovacao;
begin
  if tg_op = 'UPDATE' then antes := old; end if;
  if (new.decisao_revogada_em, new.decisao_revogada_motivo) is distinct from (antes.decisao_revogada_em, antes.decisao_revogada_motivo) then
    if antes.decisao_revogada_em is not null then
      raise exception 'A aprovação do cartão % caiu, e isso não se desfaz: peça de novo', new.id using errcode = '42501';
    end if;
    if current_user <> (select r.rolname from pg_catalog.pg_class t join pg_catalog.pg_roles r on r.oid = t.relowner where t.oid = tg_relid) then
      raise exception 'A aprovação do cartão % só cai quando muda o acesso de quem aprovou', new.id using errcode = '42501';
    end if;
  end if;
  if new.decisao_vale_ate is distinct from antes.decisao_vale_ate
     and (antes.decisao_vale_ate is not null or antes.selo_decisao is not null or coalesce(current_setting('heild.cartao', true), '') <> 'decisao') then
    raise exception 'O prazo da aprovação do cartão % só entra pela decisão, uma vez', new.id using errcode = '42501';
  end if;
  return new;
end $$;
create trigger decisao_que_cai before insert or update of decisao_revogada_em, decisao_revogada_motivo, decisao_vale_ate on public.cartao_aprovacao
  for each row execute function public.cartao_decisao_que_cai();

-- Liberado fora da carteira alcança: a liberação em vigor para o setor dispensa vínculo e carteira, como em
-- `autorizarPerfil`, que o motor chama antes do ato. Até quando ela vale (`infinity`, sem fim); nulo, não há, ou
-- outra exceção do mesmo setor restringe. Só `aba.<setor>` decide: nenhuma ferramenta com cartão tem tela própria.
create or replace function public.liberado_no_setor_ate(p_escritorio text, p_usuario text, p_setor text) returns date
language sql stable security definer set search_path = public, pg_temp as $$
  select case when pg_catalog.bool_and(x.efeito = 'liberar' and coalesce(x.nivel_max, 'executar') = 'executar') then pg_catalog.max(coalesce(x.vigente_ate, 'infinity')) end
  from public.excecao_tela x
  where x.escritorio_id = p_escritorio and x.usuario_id = p_usuario and x.tela_ou_ferramenta = 'aba.' || p_setor and x.arquivado_em is null
    and x.vigente_de <= current_date and coalesce(x.vigente_ate, 'infinity') >= current_date
$$;
revoke execute on function public.liberado_no_setor_ate(text, text, text) from public, anon, authenticated, service_role;

-- O setor que a ferramenta do cartão exige de quem aprova: o da execução, menos nas que servem a todos os setores.
create or replace function public.setor_do_ato(p_ferramenta text, p_setor text) returns text
language sql immutable as $$ select case when p_ferramenta = 'documento.atualizar' then null else p_setor end $$;

-- Marca as decisões do escritório cujo ato ainda não saiu. Nulo não limita. Quem decide segura a trava
-- compartilhada (`travarAcesso`, no motor): ou a perda vê a decisão gravada, ou a decisão vê a perda.
create or replace function public.derrubar_decisoes(p_escritorio text, p_usuario text, p_motivo text, p_setor text default null, p_cliente text default null, p_modulos text[] default null, p_fora_da_carteira boolean default false)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('heild.acesso:' || p_escritorio, 0));
  update public.cartao_aprovacao c set decisao_revogada_em = pg_catalog.now(), decisao_revogada_motivo = p_motivo
  from public.execucao e
  where c.escritorio_id = p_escritorio and (p_usuario is null or c.decidido_por = p_usuario)
    and c.status in ('aprovado', 'editado_e_aprovado') and c.tipo = 'aprovacao' and c.execucao_id is not null and c.decisao_revogada_em is null
    and e.escritorio_id = c.escritorio_id and e.id = c.execucao_id and e.estado not in ('concluida', 'cancelada')
    and (p_setor is null or e.setor = p_setor)
    and (p_cliente is null or e.cliente_id = p_cliente)
    and (p_modulos is null or coalesce(c.extras ->> 'modulo', p_modulos[1]) = any(p_modulos))
    and (not p_fora_da_carteira or (not public.e_administrador(c.escritorio_id, c.decidido_por) and e.cliente_id is not null and not exists (
      select 1 from public.carteira_cliente k where k.escritorio_id = c.escritorio_id and k.usuario_id = c.decidido_por and k.cliente_id = e.cliente_id and k.arquivado_em is null)))
    -- A carteira não tira nada de quem a liberação cobre pelo tempo todo da decisão.
    and (not (p_fora_da_carteira or p_cliente is not null)
         or coalesce(public.liberado_no_setor_ate(c.escritorio_id, c.decidido_por, public.setor_do_ato(c.ferramenta, e.setor)) + 1, '-infinity') < coalesce(c.decisao_vale_ate, 'infinity'))
    and not exists (select 1 from public.efeito_externo f where f.escritorio_id = c.escritorio_id and f.cartao_id = c.id and f.estado = 'confirmado');
end $$;
-- Ninguém a chama de fora: os gatilhos rodam como o dono.
revoke execute on function public.derrubar_decisoes(text, text, text, text, text, text[], boolean) from public, anon, authenticated, service_role;

-- A conta: bloqueada, desativada, arquivada ou apagada, e o papel que desce.
create or replace function public.acesso_da_conta_caiu() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.situacao <> 'ativo' or old.arquivado_em is not null then return null; end if;
  if tg_op = 'DELETE' or new.situacao <> 'ativo' or new.arquivado_em is not null then
    perform public.derrubar_decisoes(old.escritorio_id, old.id, 'A conta de quem aprovou não está mais ativa.');
  elsif pg_catalog.array_position(array['colaborador', 'gestor', 'administrador'], new.papel) < pg_catalog.array_position(array['colaborador', 'gestor', 'administrador'], old.papel) then
    perform public.derrubar_decisoes(old.escritorio_id, old.id, 'O papel de quem aprovou desceu.');
  end if;
  return null;
end $$;
create trigger decisao_cai_com_a_conta after update or delete on public.usuario for each row execute function public.acesso_da_conta_caiu();

-- O Administrador não depende de vínculo, exceção nem carteira.
create or replace function public.e_administrador(p_escritorio text, p_usuario text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.usuario u where u.escritorio_id = p_escritorio and u.id = p_usuario and u.papel = 'administrador')
$$;
revoke execute on function public.e_administrador(text, text) from public, anon, authenticated, service_role;

-- O setor: o vínculo tirado, que passa de gestão a execução, ou que ganha um fim mais cedo. Outro vínculo da
-- mesma pessoa que cubra o mesmo não deixa cair.
create or replace function public.acesso_ao_setor_caiu() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.arquivado_em is not null or old.vigente_ate < current_date or public.e_administrador(old.escritorio_id, old.usuario_id) then return null; end if;
  if tg_op = 'UPDATE' and new.arquivado_em is null and (new.usuario_id, new.setor_id) = (old.usuario_id, old.setor_id)
     and (new.modo = old.modo or new.modo = 'gestao') and coalesce(new.vigente_ate, 'infinity') >= coalesce(old.vigente_ate, 'infinity')
     and new.vigente_de <= greatest(old.vigente_de, current_date) then
    return null;
  end if;
  if exists (select 1 from public.vinculo_setor v where v.escritorio_id = old.escritorio_id and v.usuario_id = old.usuario_id and v.setor_id = old.setor_id and v.id <> old.id
             and v.arquivado_em is null and (v.modo = old.modo or v.modo = 'gestao') and coalesce(v.vigente_ate, 'infinity') >= coalesce(old.vigente_ate, 'infinity')
             and v.vigente_de <= greatest(old.vigente_de, current_date)) then
    return null;
  end if;
  perform public.derrubar_decisoes(old.escritorio_id, old.usuario_id, 'Quem aprovou perdeu o acesso ao setor, ou parte dele.', p_setor => (select s.codigo from public.setor s where s.escritorio_id = old.escritorio_id and s.id = old.setor_id));
  return null;
end $$;
create trigger decisao_cai_com_o_setor after update or delete on public.vinculo_setor for each row execute function public.acesso_ao_setor_caiu();

-- A exceção: a que libera e é tirada, encurtada ou passa a valer menos; e a que restringe e entra ou se estende.
create or replace function public.acesso_por_excecao_caiu() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.excecao_tela;
  d public.excecao_tela;
  liberava boolean;
  libera boolean;
  restringia boolean;
  restringe boolean;
begin
  if tg_op <> 'INSERT' then a := old; end if;
  if tg_op <> 'DELETE' then d := new; end if;
  if public.e_administrador(coalesce(a.escritorio_id, d.escritorio_id), coalesce(a.usuario_id, d.usuario_id)) then return null; end if;
  -- "Liberar só para ver" ou "só para preparar" restringe quem, pelo setor, aprovaria.
  liberava := a.id is not null and a.arquivado_em is null and coalesce(a.vigente_ate, 'infinity') >= current_date and a.efeito = 'liberar' and coalesce(a.nivel_max, 'executar') = 'executar';
  libera := d.id is not null and d.arquivado_em is null and coalesce(d.vigente_ate, 'infinity') >= current_date and d.efeito = 'liberar' and coalesce(d.nivel_max, 'executar') = 'executar';
  restringia := a.id is not null and a.arquivado_em is null and coalesce(a.vigente_ate, 'infinity') >= current_date and not (a.efeito = 'liberar' and coalesce(a.nivel_max, 'executar') = 'executar');
  restringe := d.id is not null and d.arquivado_em is null and coalesce(d.vigente_ate, 'infinity') >= current_date and not (d.efeito = 'liberar' and coalesce(d.nivel_max, 'executar') = 'executar');
  if liberava and not (libera and (d.usuario_id, d.tela_ou_ferramenta) = (a.usuario_id, a.tela_ou_ferramenta)
                       and coalesce(d.vigente_ate, 'infinity') >= coalesce(a.vigente_ate, 'infinity') and d.vigente_de <= greatest(a.vigente_de, current_date)) then
    perform public.derrubar_decisoes(a.escritorio_id, a.usuario_id, 'A liberação de quem aprovou foi retirada ou encurtada.', p_setor => pg_catalog.substring(a.tela_ou_ferramenta, '^aba\.(.+)$'));
  end if;
  if restringe and not (restringia and (d.usuario_id, d.tela_ou_ferramenta) = (a.usuario_id, a.tela_ou_ferramenta)
                        and coalesce(d.vigente_ate, 'infinity') <= coalesce(a.vigente_ate, 'infinity') and d.vigente_de >= a.vigente_de) then
    perform public.derrubar_decisoes(d.escritorio_id, d.usuario_id, 'Quem aprovou ganhou um bloqueio.', p_setor => pg_catalog.substring(d.tela_ou_ferramenta, '^aba\.(.+)$'));
  end if;
  return null;
end $$;
create trigger decisao_cai_com_a_excecao after insert or update or delete on public.excecao_tela for each row execute function public.acesso_por_excecao_caiu();

-- A carteira, com ela ligada: o cliente que sai, e o escritório que passa a limitar por carteira.
create or replace function public.acesso_ao_cliente_caiu() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.arquivado_em is not null or public.e_administrador(old.escritorio_id, old.usuario_id) then return null; end if;
  if not exists (select 1 from public.escritorio e where e.id = old.escritorio_id and e.carteira_ligada) then return null; end if;
  if exists (select 1 from public.carteira_cliente k where k.escritorio_id = old.escritorio_id and k.usuario_id = old.usuario_id and k.cliente_id = old.cliente_id and k.arquivado_em is null) then return null; end if;
  perform public.derrubar_decisoes(old.escritorio_id, old.usuario_id, 'O cliente saiu da carteira de quem aprovou.', p_cliente => old.cliente_id);
  return null;
end $$;
create trigger decisao_cai_com_a_carteira after update or delete on public.carteira_cliente for each row execute function public.acesso_ao_cliente_caiu();

create or replace function public.carteira_passou_a_limitar() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.derrubar_decisoes(new.id, null, 'O escritório passou a limitar por carteira, e o cliente não está na de quem aprovou.', p_fora_da_carteira => true);
  return null;
end $$;
create trigger decisao_cai_com_a_carteira_ligada after update of carteira_ligada on public.escritorio for each row
  when (new.carteira_ligada and not old.carteira_ligada) execute function public.carteira_passou_a_limitar();

-- A assinatura: o módulo que nenhuma outra em vigor cobre até o mesmo dia.
create or replace function public.modulo_saiu_da_assinatura() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  perdidos text[];
begin
  if old.dono_tipo <> 'escritorio' or old.arquivado_em is not null or old.vigente_ate < current_date then return null; end if;
  select pg_catalog.array_agg(m) into perdidos from pg_catalog.unnest(old.modulos) as m
  where not exists (select 1 from public.assinatura a where a.escritorio_id = old.escritorio_id and a.dono_tipo = 'escritorio' and a.arquivado_em is null and m = any(a.modulos)
                    and coalesce(a.vigente_ate, 'infinity') >= coalesce(old.vigente_ate, 'infinity') and a.vigente_de <= greatest(old.vigente_de, current_date));
  if perdidos is not null then
    perform public.derrubar_decisoes(old.escritorio_id, null, 'O módulo saiu da assinatura do escritório, ou passou a ter um fim mais cedo.', p_modulos => perdidos);
  end if;
  return null;
end $$;
create trigger decisao_cai_com_o_modulo after update or delete on public.assinatura for each row execute function public.modulo_saiu_da_assinatura();

-- Os gatilhos só veem a perda de agora em diante. Uma vez, ao entrar, a mesma marca vai nas decisões por cumprir de
-- quem já perdeu. A regra é a do motor antes do ato (`autorizarPerfil`), na mesma ordem: a conta não está ativa; o
-- módulo saiu da assinatura; há um bloqueio no setor; sem liberação, não há vínculo com o setor, ou o cliente está fora
-- da carteira, com ela ligada. Quem tem a liberação alcança também fora da carteira. A mais, só o bloqueio marcado
-- para começar: o cartão de antes não tem `decisao_vale_ate`. `queda.test.ts` compara as duas, caso a caso.
-- Papel: quem aplica é o dono das tabelas e ignora RLS (na nuvem, `postgres`). Com RLS por cima, a leitura e a
-- escrita viriam vazias, e a passada terminaria calada sem marcar ninguém: por isso ela confere antes e depois.
-- passada única: início
create function pg_temp.decisoes_perdidas() returns table (escritorio_id text, id text, motivo text) language sql stable as $$
  with por_cumprir as (
    select c.escritorio_id, c.id, c.decidido_por, public.setor_do_ato(c.ferramenta, e.setor) as setor, e.cliente_id, u.situacao, u.arquivado_em, u.papel,
      -- O cartão só guarda o módulo daqui em diante: o de antes, pela ferramenta.
      coalesce(c.extras ->> 'modulo', case when c.ferramenta like 'conversa.%' then 'crm' when c.ferramenta = 'documento.atualizar' then 'arquivos' else 'painel' end) as modulo
    from public.cartao_aprovacao c
    join public.execucao e on e.escritorio_id = c.escritorio_id and e.id = c.execucao_id and e.estado not in ('concluida', 'cancelada')
    left join public.usuario u on u.escritorio_id = c.escritorio_id and u.id = c.decidido_por
    where c.status in ('aprovado', 'editado_e_aprovado') and c.tipo = 'aprovacao' and c.decidido_por is not null and c.decisao_revogada_em is null
      and not exists (select 1 from public.efeito_externo f where f.escritorio_id = c.escritorio_id and f.cartao_id = c.id and f.estado = 'confirmado')
  ), perdida as (
    select p.escritorio_id, p.id, case
      when p.situacao is distinct from 'ativo' or p.arquivado_em is not null then 'A conta de quem aprovou não está mais ativa.'
      when not exists (select 1 from public.assinatura a where a.escritorio_id = p.escritorio_id and a.dono_tipo = 'escritorio' and a.arquivado_em is null and p.modulo = any(a.modulos)
                       and a.vigente_de <= current_date and coalesce(a.vigente_ate, 'infinity') >= current_date) then 'O módulo não está mais na assinatura do escritório.'
      when p.papel = 'administrador' then null
      when exists (select 1 from public.excecao_tela x where x.escritorio_id = p.escritorio_id and x.usuario_id = p.decidido_por and x.tela_ou_ferramenta = 'aba.' || p.setor
                   and x.arquivado_em is null and coalesce(x.vigente_ate, 'infinity') >= current_date
                   and not (x.efeito = 'liberar' and coalesce(x.nivel_max, 'executar') = 'executar')) then 'Quem aprovou ganhou um bloqueio.'
      when public.liberado_no_setor_ate(p.escritorio_id, p.decidido_por, p.setor) is not null then null
      when p.setor is not null and not exists (select 1 from public.vinculo_setor v join public.setor t on t.escritorio_id = v.escritorio_id and t.id = v.setor_id
                       where v.escritorio_id = p.escritorio_id and v.usuario_id = p.decidido_por and t.codigo = p.setor and v.arquivado_em is null
                         and v.vigente_de <= current_date and coalesce(v.vigente_ate, 'infinity') >= current_date) then 'Quem aprovou não tem mais o setor.'
      when p.cliente_id is not null and exists (select 1 from public.escritorio o where o.id = p.escritorio_id and o.carteira_ligada)
       and not exists (select 1 from public.carteira_cliente k where k.escritorio_id = p.escritorio_id and k.usuario_id = p.decidido_por and k.cliente_id = p.cliente_id and k.arquivado_em is null) then 'O cliente não está mais na carteira de quem aprovou.'
    end as motivo
    from por_cumprir p
  )
  select p.escritorio_id, p.id, p.motivo from perdida p where p.motivo is not null
$$;
do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['cartao_aprovacao', 'execucao', 'usuario', 'efeito_externo', 'excecao_tela', 'vinculo_setor', 'setor', 'escritorio', 'carteira_cliente', 'assinatura'] loop
    if pg_catalog.row_security_active('public.' || t) then
      raise exception 'A migração precisa do dono das tabelas, sem RLS por cima (na nuvem, postgres): % veria % só em parte, e nenhuma aprovação cairia', current_user, t using errcode = '42501';
    end if;
  end loop;
  update public.cartao_aprovacao c set decisao_revogada_em = pg_catalog.now(), decisao_revogada_motivo = p.motivo
  from pg_temp.decisoes_perdidas() p where c.escritorio_id = p.escritorio_id and c.id = p.id;
  select pg_catalog.count(*) into n from pg_temp.decisoes_perdidas();
  if n > 0 then raise exception 'Sobraram % aprovações de quem já perdeu o acesso, sem a marca', n; end if;
end $$;
drop function pg_temp.decisoes_perdidas();
-- passada única: fim

-- 2. O envio que está no órgão e não se sabe de quem é ----------------------------------------
-- A obrigação está entregue: ela não volta à fila e ninguém manda de novo. Falta a autoria, e quem responde
-- pela obrigação a confirma: um dos pedidos da Heild, ou feito por fora.
create table public.entrega_a_confirmar (
  escritorio_id text not null references public.escritorio (id) on delete cascade,
  id text not null default ('ec' || replace(gen_random_uuid()::text, '-', '')),
  criado_em timestamptz not null default now(),
  cliente_id text not null,
  setor text not null,
  obrigacao text not null,
  periodo text not null,
  recibo text not null,
  -- O hash do arquivo que o órgão mostrou, quando mostrou.
  hash_do_orgao text,
  -- Os pedidos que podem ser o dono: {execucao_id, cartao_id, hash_arquivo}.
  candidatos jsonb not null default '[]',
  -- Quem confirmou, e o que disse: o pedido (nulo, foi feito por fora).
  confirmada_em timestamptz,
  confirmada_por text,
  execucao_id text,
  observacao text,
  primary key (escritorio_id, id),
  unique (escritorio_id, cliente_id, obrigacao, periodo),
  check ((confirmada_em is null) = (confirmada_por is null))
);
alter table public.entrega_a_confirmar enable row level security;
alter table public.entrega_a_confirmar force row level security;
create policy entrega_a_confirmar_ler on public.entrega_a_confirmar for select using (escritorio_id = public.escritorio_atual());
create policy entrega_a_confirmar_inserir on public.entrega_a_confirmar for insert with check (escritorio_id = public.escritorio_atual());
create policy entrega_a_confirmar_atualizar on public.entrega_a_confirmar for update using (escritorio_id = public.escritorio_atual()) with check (escritorio_id = public.escritorio_atual());
revoke all on public.entrega_a_confirmar from anon, authenticated, api_executor;
grant select, insert, update (confirmada_em, confirmada_por, execucao_id, observacao) on public.entrega_a_confirmar to api_executor;
create or replace function public.entrega_confirmada_uma_vez() returns trigger language plpgsql as $$
begin
  if old.confirmada_em is not null then raise exception 'A autoria desta entrega já foi confirmada (%).', old.id using errcode = '42501'; end if;
  return new;
end $$;
create trigger confirmada_uma_vez before update on public.entrega_a_confirmar for each row execute function public.entrega_confirmada_uma_vez();

-- O órgão mostrou o recibo sem dizer qual arquivo tem, e só um pedido podia ter feito: a entrega é dele, sem prova.
alter table public.entrega_obrigacao add column autoria_sem_prova boolean not null default false;

-- A entrega que uma pessoa atestou diz quem foi. A que foi feita por fora não tem pedido, cartão nem quem aprovou.
alter table public.entrega_obrigacao add column atestada_por text;
alter table public.entrega_obrigacao alter column hash_arquivo drop not null;
alter table public.entrega_obrigacao alter column execucao_id drop not null;
alter table public.entrega_obrigacao alter column cartao_id drop not null;
alter table public.entrega_obrigacao alter column aprovado_por drop not null;
alter table public.entrega_obrigacao add constraint entrega_tem_autor
  check (atestada_por is not null or (hash_arquivo is not null and execucao_id is not null and cartao_id is not null and aprovado_por is not null));

-- O ato registrado com uma aprovação que não se garante ---------------------------------------------------
-- O ato está no órgão, e o selo do cartão não confere com nenhuma chave em uso (a que assinou saiu por vazamento, por
-- exemplo). O registro fica, e o motivo vai ao lado de quem aprovou em cada lugar que o diz: quem lê a coluna nunca
-- lê uma aprovação comum. Nulo, não é o caso. Na nota, é o da manifestação que vale, lido da linha do envio dela (o
-- evento é o que o órgão mandou, e não muda). Na execução, vai em `saida`. No cartão a marca não se tira nem muda.
alter table public.cartao_aprovacao add column aprovacao_a_conferir text;
alter table public.entrega_obrigacao add column aprovacao_a_conferir text;
alter table public.conexao_execucao add column aprovacao_a_conferir text;
create index conexao_execucao_a_conferir on public.conexao_execucao (escritorio_id, chave) where aprovacao_a_conferir is not null;
alter table public.nota add column aprovacao_a_conferir text;
create or replace function public.cartao_a_conferir_fica() returns trigger language plpgsql as $$
begin
  raise exception 'A aprovação do cartão % está a conferir, e essa marca não se tira', old.id using errcode = '42501';
end $$;
create trigger a_conferir_fica before update on public.cartao_aprovacao for each row
  when (old.aprovacao_a_conferir is not null and new.aprovacao_a_conferir is distinct from old.aprovacao_a_conferir)
  execute function public.cartao_a_conferir_fica();

-- O cartão que a execução espera ------------------------------------------------------------------------
-- Quem liga a execução a um cartão é o motor, ao criar o passo que espera por ele. O papel do worker grava
-- nas três tabelas, então o banco segura a troca: a execução não larga um cartão pendente, só passa a esperar
-- um cartão dela, pendente e citado pelo passo que espera, e esse passo não muda de cartão: nem direto, nem saindo
-- da espera e voltando a ela com outro (o passo nasce esperando, e nunca volta a esperar). O que a pessoa lê
-- é refeito e comparado pela API ao aprovar (`decidirCartao`), que não depende destas regras.
create or replace function public.execucao_liga_cartao() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.cartao_id is not distinct from old.cartao_id then return new; end if;
    if exists (select 1 from public.cartao_aprovacao c where c.escritorio_id = old.escritorio_id and c.id = old.cartao_id and c.status = 'pendente') then
      raise exception 'A execução % espera um cartão que ainda não foi decidido nem encerrado', old.id using errcode = '42501';
    end if;
  end if;
  if new.cartao_id is null then return new; end if;
  if not exists (
    select 1 from public.cartao_aprovacao c
    where c.escritorio_id = new.escritorio_id and c.id = new.cartao_id and c.execucao_id = new.id and c.status = 'pendente'
      and (c.tipo <> 'aprovacao' or exists (
        select 1 from public.passo_execucao p
        where p.escritorio_id = new.escritorio_id and p.execucao_id = new.id and p.ordem = new.passo_atual and p.tentativa = new.tentativa_passo
          and p.estado = 'aguardando' and p.saida ->> 'cartao_id' = c.id))) then
    raise exception 'A execução % só espera o cartão que o passo dela criou', new.id using errcode = '42501';
  end if;
  return new;
end $$;
create trigger liga_cartao before insert or update of cartao_id on public.execucao for each row execute function public.execucao_liga_cartao();

create or replace function public.passo_que_espera_nao_muda() returns trigger language plpgsql as $$
begin
  if old.estado <> 'aguardando' then raise exception 'O passo % já saiu da espera, e não volta a ela', old.id using errcode = '42501'; end if;
  raise exception 'O passo % espera um cartão: o que ele espera não muda', old.id using errcode = '42501';
end $$;
create trigger espera_nao_muda before update on public.passo_execucao for each row
  when ((new.estado = 'aguardando' and (old.estado <> 'aguardando' or new.saida is distinct from old.saida))
        or (old.estado = 'aguardando' and (new.execucao_id is distinct from old.execucao_id or new.ordem is distinct from old.ordem or new.tentativa is distinct from old.tentativa)))
  execute function public.passo_que_espera_nao_muda();

-- Os cartões de ato que esperam decisão, de todos os escritórios: o worker, ao subir, refaz o texto dos que
-- mudaram com a versão nova. Só diz quais são; ler e refazer é dentro do escritório de cada um.
create index cartao_de_ato_pendente on public.cartao_aprovacao (escritorio_id, id) where status = 'pendente' and tipo = 'aprovacao' and execucao_id is not null;
create or replace function heild_interno.cartoes_de_ato_pendentes(p_escritorio text, p_id text, p_limite integer)
returns table (escritorio_id text, id text)
language sql stable security definer set search_path = public as $$
  select c.escritorio_id, c.id from public.cartao_aprovacao c
  where c.status = 'pendente' and c.tipo = 'aprovacao' and c.execucao_id is not null and (c.escritorio_id, c.id) > (p_escritorio, p_id)
  order by c.escritorio_id, c.id limit p_limite
$$;
revoke all on function heild_interno.cartoes_de_ato_pendentes(text, text, integer) from public;
grant execute on function heild_interno.cartoes_de_ato_pendentes(text, text, integer) to worker_executor;

-- O aviso que ninguém podia receber ---------------------------------------------------------------------
-- Sem ninguém que alcance o assunto, o aviso do motor fica sem destinatário (`avisarPessoas`). Quando uma conta de
-- gestão passa a alcançá-lo, ele é dela: o Administrador, ou quem gere o setor e tem o cliente na carteira.
create index notificacao_sem_dono on public.notificacao (escritorio_id) where destinatario_tipo = 'usuario' and destinatario_ids = '{}';
create or replace function public.entregar_avisos_sem_dono() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  quem text := coalesce(pg_catalog.to_jsonb(new) ->> 'usuario_id', pg_catalog.to_jsonb(new) ->> 'id');
begin
  update public.notificacao n set destinatario_ids = array[quem]
  from public.usuario u
  where n.escritorio_id = new.escritorio_id and n.destinatario_tipo = 'usuario' and n.destinatario_ids = '{}' and n.arquivado_em is null
    and u.escritorio_id = n.escritorio_id and u.id = quem and u.situacao = 'ativo' and u.arquivado_em is null
    and (u.papel = 'administrador' or (
      exists (select 1 from public.vinculo_setor v
              where v.escritorio_id = n.escritorio_id and v.usuario_id = u.id and v.setor_id = n.setor_id and v.modo = 'gestao' and v.arquivado_em is null
                and v.vigente_de <= current_date and coalesce(v.vigente_ate, 'infinity') >= current_date)
      and (n.cliente_id is null or not exists (select 1 from public.escritorio e where e.id = n.escritorio_id and e.carteira_ligada)
           or exists (select 1 from public.carteira_cliente k where k.escritorio_id = n.escritorio_id and k.usuario_id = u.id and k.cliente_id = n.cliente_id and k.arquivado_em is null))));
  return null;
end $$;
create trigger avisos_sem_dono after insert or update of situacao, papel, arquivado_em on public.usuario for each row execute function public.entregar_avisos_sem_dono();
create trigger avisos_sem_dono after insert or update on public.vinculo_setor for each row execute function public.entregar_avisos_sem_dono();
create trigger avisos_sem_dono after insert or update on public.carteira_cliente for each row execute function public.entregar_avisos_sem_dono();
