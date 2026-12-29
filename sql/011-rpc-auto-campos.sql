-- ---------------------------------------------------------------------------
-- RPC de ingestão com campos do formulário (quem paga, categoria, observação)
-- Recria ingerir_notificacao_auto aceitando os campos editados no popup do
-- mini-app; chamadas antigas (MacroDroid, sem os novos parâmetros) seguem
-- funcionando porque os novos têm default null.
-- ---------------------------------------------------------------------------
drop function if exists public.ingerir_notificacao_auto(text, uuid, numeric, text, timestamptz, text, text, text);

create function public.ingerir_notificacao_auto(
  p_token text,
  p_cartao_id uuid default null,
  p_valor numeric default null,
  p_descricao text default '',
  p_data_hora timestamptz default now(),
  p_texto text default null,
  p_tipo text default null,
  p_forma text default null,
  p_quem text default null,
  p_categoria text default null,
  p_observacao text default null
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
    coalesce(nullif(p_categoria, ''), v_cartao.categoria_padrao),
    abs(p_valor),
    nullif(p_descricao, ''),
    v_forma,
    v_tipo,
    coalesce(nullif(p_quem, ''), v_cartao.quem_paga_padrao, 'Eu'),
    v_data,
    nullif(p_observacao, ''),
    'notificacao',
    nullif(p_texto, ''),
    v_cartao.id
  ) returning id into v_id;

  return v_id;
end;
$$;

grant execute on function public.ingerir_notificacao_auto(text, uuid, numeric, text, timestamptz, text, text, text, text, text, text) to anon, authenticated;
