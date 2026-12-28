/**
 * Lançamentos Automáticos (teste) + Cartões + token do celular.
 *
 * Acesso direto ao Supabase (RLS por usuário). A aba é independente dos
 * Lançamentos Mensais: nada aqui entra nos cálculos das outras abas.
 * A ingestão por notificação (MacroDroid) usa a RPC
 * `ingerir_notificacao_auto` com token pessoal — nunca service_role aqui.
 */
import { supabase } from '@/lib/supabase';

export interface LancamentoAutoRow {
  id: string;
  ano: number;
  mes: number;
  categoria: string | null;
  valor: number;
  descricao: string | null;
  forma_pgt: string | null;
  tipo: string | null;
  quem_paga: string | null;
  data: string | null;
  observacao: string | null;
  origem: string;
  texto_notificacao: string | null;
  cartao_id: string | null;
  created_at: string | null;
}

export interface LancamentoAutoDados {
  ano: number;
  mes: number;
  categoria: string | null;
  valor: number;
  descricao: string | null;
  forma_pgt: string | null;
  tipo: string | null;
  quem_paga: string | null;
  data: string | null;
  observacao: string | null;
}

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

export async function listarLancamentosAuto(ano: number): Promise<LancamentoAutoRow[]> {
  const uid = await userId();
  const { data, error } = await supabase
    .from('lancamentos_auto')
    .select('*')
    .eq('user_id', uid)
    .eq('ano', ano)
    .order('data', { ascending: true })
    .order('created_at', { ascending: true });
  garantirSemErro(error);
  return (data ?? []) as LancamentoAutoRow[];
}

export async function criarLancamentoAuto(dados: LancamentoAutoDados): Promise<LancamentoAutoRow> {
  const uid = await userId();
  const { data, error } = await supabase
    .from('lancamentos_auto')
    .insert({ ...dados, user_id: uid, origem: 'manual' })
    .select('*')
    .single();
  garantirSemErro(error);
  return data as LancamentoAutoRow;
}

export async function editarLancamentoAuto(id: string, dados: LancamentoAutoDados): Promise<void> {
  const uid = await userId();
  const { error } = await supabase
    .from('lancamentos_auto')
    .update(dados)
    .eq('id', id)
    .eq('user_id', uid);
  garantirSemErro(error);
}

export async function removerLancamentoAuto(id: string): Promise<void> {
  const uid = await userId();
  const { error } = await supabase.from('lancamentos_auto').delete().eq('id', id).eq('user_id', uid);
  garantirSemErro(error);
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
