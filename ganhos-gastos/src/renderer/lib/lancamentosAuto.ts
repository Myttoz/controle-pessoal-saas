/**
 * Cartões + token pessoal do mini-app de notificações.
 *
 * Acesso direto ao Supabase (RLS por usuário). A ingestão grava direto em
 * Lançamentos Mensais via RPC `ingerir_notificacao_auto` (validação por
 * token hasheado) — nunca service_role no cliente.
 */
import { supabase } from '@/lib/supabase';

export interface CartaoRow {
  id: string;
  apelido: string;
  banco: string;
  forma_pgto: string;
  tipo_padrao: string;
  categoria_padrao: string | null;
  quem_paga_padrao: string | null;
  ativo: boolean;
}

export interface CartaoDados {
  apelido: string;
  banco: string;
  forma_pgto: string;
  tipo_padrao: string;
  categoria_padrao: string | null;
  quem_paga_padrao: string | null;
  ativo: boolean;
}

async function userId(): Promise<string> {
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error('Sessão expirada — faça login de novo.');
  return data.user.id;
}

function garantirSemErro(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

export async function listarCartoes(): Promise<CartaoRow[]> {
  const uid = await userId();
  const { data, error } = await supabase
    .from('cartoes')
    .select('*')
    .eq('user_id', uid)
    .order('apelido', { ascending: true });
  garantirSemErro(error);
  return (data ?? []) as CartaoRow[];
}

export async function criarCartao(dados: CartaoDados): Promise<CartaoRow> {
  const uid = await userId();
  const { data, error } = await supabase
    .from('cartoes')
    .insert({ ...dados, user_id: uid })
    .select('*')
    .single();
  garantirSemErro(error);
  return data as CartaoRow;
}

export async function editarCartao(id: string, dados: Partial<CartaoDados>): Promise<void> {
  const uid = await userId();
  const { error } = await supabase.from('cartoes').update(dados).eq('id', id).eq('user_id', uid);
  garantirSemErro(error);
}

export async function removerCartao(id: string): Promise<void> {
  const uid = await userId();
  const { error } = await supabase.from('cartoes').delete().eq('id', id).eq('user_id', uid);
  garantirSemErro(error);
}

/**
 * Gera um token pessoal novo para o MacroDroid: guarda só o hash SHA-256
 * no banco e devolve o texto puro UMA vez (para colar no celular).
 */
export async function gerarTokenPessoal(): Promise<string> {
  const uid = await userId();
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  const { error } = await supabase.from('tokens_pessoais').insert({ user_id: uid, token_hash: hash });
  garantirSemErro(error);
  return token;
}
