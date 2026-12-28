-- ---------------------------------------------------------------------------
-- Lançamentos Automáticos (teste via notificações do banco) + Cartões + token
-- Aba separada e independente dos Lançamentos Mensais: nada aqui entra nos
-- cálculos das outras abas. A ingestão pelo celular (MacroDroid) usa a RPC
-- ingerir_notificacao_auto com token pessoal (hash SHA-256 no banco);
-- NUNCA usar service_role no cliente.
-- ---------------------------------------------------------------------------
create table if not exists cartoes (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  apelido text not null,
  banco text not null default '',
  forma_pgto text not null default 'Pix',
  tipo_padrao text not null default 'PIX',
  categoria_padrao text,
  quem_paga_padrao text,
  ativo boolean not null default true,
  created_at timestamptz default now()
);
create index if not exists cartoes_user_idx on public.cartoes (user_id, ativo);
alter table public.cartoes enable row level security;
create policy "cartoes_select_own" on cartoes for select using (auth.uid() = user_id);
create policy "cartoes_insert_own" on cartoes for insert with check (auth.uid() = user_id);
create policy "cartoes_update_own" on cartoes for update using (auth.uid() = user_id);
create policy "cartoes_delete_own" on cartoes for delete using (auth.uid() = user_id);

create table if not exists lancamentos_auto (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ano integer not null,
  mes integer not null check (mes between 1 and 12),
  categoria text,
  valor numeric(12,2) not null default 0,
  descricao text,
  forma_pgt text,
  tipo text,
  quem_paga text,
  data date,
  observacao text,
  origem text not null default 'manual',
  texto_notificacao text,
  cartao_id uuid references cartoes(id) on delete set null,
  created_at timestamptz default now()
);
create index if not exists lancamentos_auto_user_ano_mes_idx on public.lancamentos_auto (user_id, ano, mes);
alter table public.lancamentos_auto enable row level security;
create policy "lancamentos_auto_select_own" on lancamentos_auto for select using (auth.uid() = user_id);
create policy "lancamentos_auto_insert_own" on lancamentos_auto for insert with check (auth.uid() = user_id);
create policy "lancamentos_auto_update_own" on lancamentos_auto for update using (auth.uid() = user_id);
create policy "lancamentos_auto_delete_own" on lancamentos_auto for delete using (auth.uid() = user_id);

-- Token pessoal do celular (MacroDroid): só o hash fica no banco.
create table if not exists tokens_pessoais (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  ativo boolean not null default true,
  criado_em timestamptz default now(),
  ultimo_uso timestamptz
);
alter table public.tokens_pessoais enable row level security;
create policy "tokens_pessoais_select_own" on tokens_pessoais for select using (auth.uid() = user_id);
create policy "tokens_pessoais_insert_own" on tokens_pessoais for insert with check (auth.uid() = user_id);
create policy "tokens_pessoais_update_own" on tokens_pessoais for update using (auth.uid() = user_id);
create policy "tokens_pessoais_delete_own" on tokens_pessoais for delete using (auth.uid() = user_id);

-- Ingestão via notificação: valida o token (hash), resolve forma/tipo pelo
-- cartão (ou pelos parâmetros) e grava em lancamentos_auto como 'notificacao'.
create or replace function public.ingerir_notificacao_auto(
  p_token text,
  p_cartao_id uuid default null,
  p_valor numeric default null,
  p_descricao text default '',
  p_data_hora timestamptz default now(),
  p_texto text default null,
  p_tipo text default null,
  p_forma text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid;
  v_hash text;
  v_cartao cartoes%rowtype;
  v_tipo text;
  v_forma text;
  v_data date;
  v_id uuid;
begin
  if p_token is null or p_token = '' or p_valor is null or p_valor = 0 then
    raise exception 'token/valor obrigatorios';
  end if;

  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  select user_id into v_user from tokens_pessoais where token_hash = v_hash and ativo;
  if v_user is null then
    raise exception 'token invalido';
  end if;
  update tokens_pessoais set ultimo_uso = now() where token_hash = v_hash;

  if p_cartao_id is not null then
    select * into v_cartao from cartoes
    where id = p_cartao_id and user_id = v_user and ativo;
  end if;

  v_tipo := coalesce(nullif(p_tipo, ''), v_cartao.tipo_padrao, 'PIX');
  v_forma := coalesce(nullif(p_forma, ''), v_cartao.forma_pgto, 'Pix');
  v_data := (coalesce(p_data_hora, now()) at time zone 'America/Sao_Paulo')::date;

  insert into lancamentos_auto (
    user_id, ano, mes, categoria, valor, descricao, forma_pgt, tipo, quem_paga,
    data, observacao, origem, texto_notificacao, cartao_id
  ) values (
    v_user,
    extract(year from v_data)::int,
    extract(month from v_data)::int,
    v_cartao.categoria_padrao,
    abs(p_valor),
    nullif(p_descricao, ''),
    v_forma,
    v_tipo,
    coalesce(v_cartao.quem_paga_padrao, 'Eu'),
    v_data,
    null,
    'notificacao',
    nullif(p_texto, ''),
    v_cartao.id
  ) returning id into v_id;

  return v_id;
end;
$$;

grant execute on function public.ingerir_notificacao_auto(text, uuid, numeric, text, timestamptz, text, text, text) to anon, authenticated;
